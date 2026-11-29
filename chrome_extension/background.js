importScripts("transcript-format.js", "transcript-storage.js");

const TAB_PREFIX = "meetTranscriberTab:";
const CLEANUP_ALARM = "meetTranscriberCleanup";
let pendingOperation = Promise.resolve();

function serialize(operation) {
  const result = pendingOperation.then(operation);
  pendingOperation = result.catch(() => {});
  return result;
}

async function pruneHistory() {
  const { history, expired } = collectTranscriptHistory(await chrome.storage.local.get(null));
  if (expired.length) await chrome.storage.local.remove(expired);
  return history;
}

async function readRecord(key) {
  const record = (await chrome.storage.local.get(key))[key];
  if (!Array.isArray(record?.entries)) return null;
  if (expiresAt(record) <= Date.now()) {
    await chrome.storage.local.remove(key);
    return null;
  }
  return record;
}

async function newSession(tabKey, room) {
  const id = RECORD_PREFIX + crypto.randomUUID();
  await chrome.storage.session.set({ [tabKey]: { id, room } });
  return id;
}

async function loadSession(tabKey, room) {
  const active = (await chrome.storage.session.get(tabKey))[tabKey];
  if (active?.room === room) {
    return { id: active.id, record: await readRecord(active.id) };
  }
  return { id: await newSession(tabKey, room), record: null };
}

async function saveSession(tabKey, room, { id, record }, archive) {
  const active = (await chrome.storage.session.get(tabKey))[tabKey];
  if (active?.id !== id || active.room !== room) {
    throw new Error("目前的逐字稿已切換，請重新整理 Meet 分頁。");
  }

  if (expiresAt(record) <= Date.now()) {
    throw new Error("逐字稿已超過七天保存期限。");
  }

  try {
    await chrome.storage.local.set({ [id]: { ...record, room } });
  } catch {
    await pruneHistory();
    try {
      await chrome.storage.local.set({ [id]: { ...record, room } });
    } catch {
      throw new Error("無法儲存逐字稿，瀏覽器空間可能已滿。請先下載副本。");
    }
  }

  // Only switch the active session after its transcript has been saved.
  return archive ? { id: await newSession(tabKey, room) } : {};
}

async function getHistoryTranscript(id) {
  return historyTranscriptFile(isTranscriptKey(id) && await readRecord(id));
}

async function handleMessage(message, sender) {
  switch (message.type) {
    case "DOWNLOAD_TRANSCRIPT":
      return downloadTranscript(message.markdown || "", message.filename || "meet-transcription.md");
    case "LIST_TRANSCRIPTS":
      return { history: await serialize(pruneHistory) };
    case "PREVIEW_TRANSCRIPT":
      return serialize(() => getHistoryTranscript(message.id));
    case "DOWNLOAD_HISTORY_TRANSCRIPT": {
      const { markdown, filename } = await serialize(() => getHistoryTranscript(message.id));
      return downloadTranscript(markdown, filename);
    }
    case "LOAD_TRANSCRIPT":
    case "SAVE_TRANSCRIPT":
    case "ARCHIVE_TRANSCRIPT": {
      if (!sender.tab || !sender.url?.startsWith("https://meet.google.com/")) {
        throw new Error("找不到 Meet 分頁。");
      }
      const tabKey = TAB_PREFIX + sender.tab.id;
      const room = message.room;
      return serialize(() => message.type === "LOAD_TRANSCRIPT"
        ? loadSession(tabKey, room)
        : saveSession(tabKey, room, message, message.type === "ARCHIVE_TRANSCRIPT"));
    }
    default:
      return {};
  }
}

const messageTypes = new Set([
  "DOWNLOAD_TRANSCRIPT", "LIST_TRANSCRIPTS", "PREVIEW_TRANSCRIPT",
  "DOWNLOAD_HISTORY_TRANSCRIPT", "LOAD_TRANSCRIPT", "SAVE_TRANSCRIPT", "ARCHIVE_TRANSCRIPT",
]);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!messageTypes.has(message?.type)) return;

  handleMessage(message, sender)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  serialize(() => chrome.storage.session.remove(TAB_PREFIX + tabId))
    .catch(console.error);
});

function runCleanup() {
  serialize(pruneHistory).catch(console.error);
}

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm.name === CLEANUP_ALARM) runCleanup();
});
chrome.runtime.onStartup.addListener(runCleanup);
chrome.runtime.onInstalled.addListener(runCleanup);

async function ensureCleanupAlarm() {
  if (chrome.alarms && !await chrome.alarms.get(CLEANUP_ALARM)) {
    await chrome.alarms.create(CLEANUP_ALARM, { periodInMinutes: 60 });
  }
}

ensureCleanupAlarm().catch(console.error);
