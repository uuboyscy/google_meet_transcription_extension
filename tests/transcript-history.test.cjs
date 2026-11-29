const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-11-07T04:00:00Z");
const LEGACY_KEY = "meetTranscriberSession";

function createEvent() {
  const listeners = [];
  return {
    addListener(listener) { listeners.push(listener); },
    fire(...args) { return listeners.map((listener) => listener(...args)); },
  };
}

function createStorage(initial = {}) {
  const items = new Map(Object.entries(initial));
  return {
    rejectWrites: false,
    async get(key) {
      const entries = key === null ? [...items] : [[key, items.get(key)]];
      return structuredClone(Object.fromEntries(entries));
    },
    async set(values) {
      if (this.rejectWrites) throw new Error("QUOTA_BYTES exceeded");
      for (const [key, value] of Object.entries(values)) items.set(key, structuredClone(value));
    },
    async remove(keys) {
      for (const key of [keys].flat()) items.delete(key);
    },
  };
}

function setup(initial) {
  let now = NOW;
  const downloads = [];
  const chrome = {
    runtime: { onMessage: createEvent(), onInstalled: createEvent(), onStartup: createEvent() },
    storage: { local: createStorage(initial), session: createStorage() },
    tabs: { onRemoved: createEvent() },
    alarms: { onAlarm: createEvent(), async get() {}, async create() {} },
    downloads: { async download(options) { return downloads.push(options); } },
  };
  const directory = path.join(__dirname, "../chrome_extension");
  const context = vm.createContext({
    chrome, console, crypto: { randomUUID },
    Date: class extends Date { static now() { return now; } },
    importScripts(...filenames) {
      for (const filename of filenames) {
        vm.runInContext(fs.readFileSync(path.join(directory, filename), "utf8"), context);
      }
    },
  });
  vm.runInContext(fs.readFileSync(path.join(directory, "background.js"), "utf8"), context);

  function send(type, data = {}, tabId = 1) {
    const sender = { url: "https://meet.google.com/abc-defg-hij", tab: { id: tabId } };
    return new Promise((resolve) => {
      assert.deepEqual(chrome.runtime.onMessage.fire({ type, room: "abc-defg-hij", ...data }, sender, resolve), [true]);
    });
  }
  return {
    chrome, downloads, send,
    advance(ms) { now += ms; },
    drain() { return vm.runInContext("pendingOperation", context); },
  };
}

function transcript(text, capturedAt = NOW) {
  return {
    startedAt: new Date(capturedAt - DAY).toISOString(),
    entries: [{ id: "caption", speaker: "Speaker", text, capturedAt: new Date(capturedAt).toISOString() }],
  };
}

test("keeps separate histories across rooms and tabs and restores the same meeting after reload", async () => {
  const { send } = setup();
  const { id } = await send("LOAD_TRANSCRIPT");
  assert.equal((await send("SAVE_TRANSCRIPT", { id, record: transcript("First meeting") })).ok, true);

  const reload = await send("LOAD_TRANSCRIPT");
  assert.equal(reload.id, id);
  assert.equal(reload.record.entries[0].text, "First meeting");

  const otherTab = await send("LOAD_TRANSCRIPT", {}, 2);
  const otherRoom = await send("LOAD_TRANSCRIPT", { room: "xyz-uvwx-yza" });
  assert.notEqual(otherTab.id, id);
  assert.notEqual(otherRoom.id, id);
  assert.equal(otherRoom.record, null);
  assert.equal((await send("SAVE_TRANSCRIPT", { id, record: transcript("Stale write") })).ok, false);

  const { history } = await send("LIST_TRANSCRIPTS");
  assert.equal(history.length, 1);
  assert.equal(history[0].room, "abc-defg-hij");
});

test("closing a tab keeps its history available for preview and Markdown download", async () => {
  const { chrome, downloads, send } = setup();
  const { id } = await send("LOAD_TRANSCRIPT");
  await send("SAVE_TRANSCRIPT", { id, record: transcript("Content before closing Meet") });
  chrome.tabs.onRemoved.fire(1);
  const next = await send("LOAD_TRANSCRIPT");
  assert.notEqual(next.id, id);
  assert.equal(next.record, null);
  const { markdown } = await send("PREVIEW_TRANSCRIPT", { id });
  assert.match(markdown, /Content before closing Meet/);
  assert.equal((await send("DOWNLOAD_HISTORY_TRANSCRIPT", { id })).ok, true);
  assert.equal(decodeURIComponent(downloads[0].url.split(",")[1]), markdown);
  assert.match(downloads[0].filename, /abc-defg-hij.*\.md$/);
});

test("archive retains the latest caption and rejects writes to the old session after the switch", async () => {
  const { send } = setup();
  const { id } = await send("LOAD_TRANSCRIPT");
  await send("SAVE_TRANSCRIPT", { id, record: transcript("Original") });
  const archive = send("ARCHIVE_TRANSCRIPT", { id, record: transcript("Latest before archive") });
  const staleWrite = send("SAVE_TRANSCRIPT", { id, record: transcript("Late write") });
  const next = await archive;
  assert.equal(next.ok, true);
  assert.notEqual(next.id, id);
  assert.equal((await staleWrite).ok, false);
  const active = await send("LOAD_TRANSCRIPT");
  assert.equal(active.id, next.id);
  assert.equal(active.record, null);
  assert.match((await send("PREVIEW_TRANSCRIPT", { id })).markdown, /Latest before archive/);
});

test("a failed archive keeps the original session and the last saved copy", async () => {
  const { chrome, send } = setup();
  const { id } = await send("LOAD_TRANSCRIPT");
  await send("SAVE_TRANSCRIPT", { id, record: transcript("Saved copy") });
  chrome.storage.local.rejectWrites = true;
  const archived = await send("ARCHIVE_TRANSCRIPT", { id, record: transcript("Unsaved changes") });
  assert.equal(archived.ok, false);
  assert.match(archived.error, /下載副本/);
  const active = await send("LOAD_TRANSCRIPT");
  assert.equal(active.id, id);
  assert.equal(active.record.entries[0].text, "Saved copy");
});

test("legacy data remains downloadable until exactly seven days after the last caption", async () => {
  const { chrome, send, advance } = setup({
    [LEGACY_KEY]: transcript("Previously stored", NOW - 7 * DAY + 1),
    otherSetting: { enabled: true },
  });
  const { history } = await send("LIST_TRANSCRIPTS");
  assert.equal(history.length, 1);
  assert.equal(history[0].id, LEGACY_KEY);
  assert.equal(history[0].expiresAt, NOW + 1);
  assert.match((await send("PREVIEW_TRANSCRIPT", { id: LEGACY_KEY })).markdown, /Previously stored/);
  advance(1);
  assert.equal((await send("DOWNLOAD_HISTORY_TRANSCRIPT", { id: LEGACY_KEY })).ok, false);
  assert.equal((await chrome.storage.local.get(LEGACY_KEY))[LEGACY_KEY], undefined);
  assert.deepEqual((await chrome.storage.local.get("otherSetting")).otherSetting, { enabled: true });
});

test("background alarm physically removes expired transcripts and retains newer ones", async () => {
  const { chrome, send, advance, drain } = setup();
  const { id } = await send("LOAD_TRANSCRIPT");
  await send("SAVE_TRANSCRIPT", { id, record: transcript("Expires", NOW - 7 * DAY + 1) });
  const newer = await send("LOAD_TRANSCRIPT", {}, 2);
  await send("SAVE_TRANSCRIPT", { id: newer.id, record: transcript("Still retained") }, 2);
  advance(1);
  chrome.alarms.onAlarm.fire({ name: "meetTranscriberCleanup" });
  await drain();
  assert.equal((await chrome.storage.local.get(id))[id], undefined);
  assert.equal((await chrome.storage.local.get(newer.id))[newer.id].entries[0].text, "Still retained");
});

function meetPanel(send, local) {
  const directory = path.join(__dirname, "../chrome_extension");
  const context = vm.createContext({
    console,
    crypto: { randomUUID },
    location: { pathname: "/abc-defg-hij" },
    window: { clearTimeout, setTimeout, confirm: () => true },
    chrome: {
      storage: { local },
      runtime: {
        onMessage: createEvent(),
        sendMessage: ({ type, ...message }) => send(type, message),
      },
    },
    Date: class extends Date { static now() { return NOW; } },
  });
  vm.runInContext(fs.readFileSync(path.join(directory, "transcript-format.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(directory, "transcript-storage.js"), "utf8"), context);
  const source = fs.readFileSync(path.join(directory, "content.js"), "utf8");
  vm.runInContext(source.replace(/  initialize\(\)\.catch\([\s\S]*$/, `
    fileStatus = { textContent: "" };
    globalThis.panel = {
      restoreSession, upsertCaption, archiveTranscript,
      state: () => ({ count: entries.size, status: fileStatus.textContent }),
    };
  })();`), context);
  return context.panel;
}

test("Meet panel keeps its contents on archive failure, then clears after a successful retry", async () => {
  const { chrome, send, drain } = setup();
  const panel = meetPanel(send);
  await panel.restoreSession();
  panel.upsertCaption(transcript("Can still be recovered").entries[0]);
  await drain();

  chrome.storage.local.rejectWrites = true;
  await panel.archiveTranscript();
  assert.equal(panel.state().count, 1);
  assert.match(panel.state().status, /下載副本/);

  chrome.storage.local.rejectWrites = false;
  await panel.archiveTranscript();
  assert.equal(panel.state().count, 0);
  assert.match(panel.state().status, /已移到歷史/);
  const { history } = await send("LIST_TRANSCRIPTS");
  assert.equal(history.length, 1);
  assert.match((await send("PREVIEW_TRANSCRIPT", { id: history[0].id })).markdown, /Can still be recovered/);
});

test("saves and archives captions locally when the background never responds", async () => {
  const local = createStorage();
  const panel = meetPanel(async () => undefined, local);
  await panel.restoreSession();
  panel.upsertCaption(transcript("Saved without background").entries[0]);

  const records = Object.values(await local.get(null));
  assert.equal(records.length, 1);
  assert.equal(records[0].entries[0].text, "Saved without background");
  await panel.archiveTranscript();
  assert.equal(panel.state().count, 0);
  assert.deepEqual(Object.values(await local.get(null)), records);
});

test("history page lists and previews existing records without a background worker", async () => {
  function element() {
    return {
      dataset: {},
      children: [],
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      querySelectorAll() { return this.children.flatMap((item) => item.children); },
      setAttribute() {},
      addEventListener(type, handler) { this[type] = handler; },
    };
  }

  const id = "meetTranscriberRecord:dia";
  const elements = Object.fromEntries(
    ["transcripts", "status", "preview", "download"].map((name) => [name, element()])
  );
  const context = vm.createContext({
    chrome: {
      storage: { local: createStorage({
        [id]: transcript("Previously saved in Dia"),
        "meetTranscriberRecord:expired": transcript("Expired", NOW - 7 * DAY),
      }) },
    },
    document: { getElementById: (name) => elements[name], createElement: element },
    window: { setTimeout() {}, clearTimeout() {}, addEventListener() {} },
    Date: class extends Date { static now() { return NOW; } },
  });
  for (const filename of ["transcript-format.js", "transcript-storage.js", "history.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../chrome_extension", filename), "utf8"), context);
  }
  await vm.runInContext("refreshHistory()", context);
  assert.equal(elements.transcripts.children.length, 1);
  await elements.transcripts.children[0].children[0].click();
  assert.match(elements.preview.textContent, /Previously saved in Dia/);
});
