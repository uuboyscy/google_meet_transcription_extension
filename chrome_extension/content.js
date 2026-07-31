(() => {
  const STORAGE_KEY = "meetTranscriberSession";
  const STABLE_DELAY_MS = 1200;
  const FILE_WRITE_DELAY_MS = 500;
  const MAX_VISIBLE_ENTRIES = 200;

  const rowIds = new WeakMap();
  const rowState = new WeakMap();
  const entries = new Map();

  let nextRowId = 1;
  let startedAt = new Date().toISOString();
  let isRecording = true;
  let isMinimized = false;
  let fileHandle = null;
  let fileWriteTimer = null;
  let persistTimer = null;
  let panel = null;
  let entryList = null;
  let recordButton = null;
  let minimizeButton = null;
  let fileStatus = null;
  let countLabel = null;

  function cleanText(value) {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  }

  function captionRegion() {
    return (
      document.querySelector('[aria-label="Captions"]') ||
      document.querySelector('[role="region"][aria-label*="Caption"]') ||
      document.body
    );
  }

  function textOf(element) {
    return cleanText(element?.textContent || "");
  }

  function getRowId(row) {
    if (!rowIds.has(row)) {
      rowIds.set(row, `meet-caption-${Date.now()}-${nextRowId}`);
      nextRowId += 1;
    }
    return rowIds.get(row);
  }

  function findCaptionRows() {
    const region = captionRegion();
    const knownRows = Array.from(region.querySelectorAll(".nMcdL"));
    if (knownRows.length) {
      return knownRows;
    }

    const textBlocks = Array.from(
      region.querySelectorAll(".ygicle, [class*='ygicle']")
    );
    return textBlocks
      .map((block) => block.closest("div"))
      .filter((row, index, rows) => row && rows.indexOf(row) === index);
  }

  function parseRow(row) {
    const speakerElement =
      row.querySelector(".NWpY1d") ||
      row.querySelector('[class*="speaker" i]') ||
      row.querySelector("span");
    const textElement =
      row.querySelector(".ygicle.VbkSUe") ||
      row.querySelector(".ygicle") ||
      row.querySelector('[class*="caption" i]');

    const speaker = textOf(speakerElement) || "Unknown speaker";
    const text = textOf(textElement);
    if (!text || text === speaker) {
      return null;
    }

    return {
      id: getRowId(row),
      speaker,
      text,
      capturedAt: new Date().toISOString(),
    };
  }

  function formatTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return value;
    }
    return new Intl.DateTimeFormat(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date);
  }

  function markdownText() {
    const lines = [
      "# Google Meet Transcription",
      "",
      `Started: \`${startedAt}\``,
      `Updated: \`${new Date().toISOString()}\``,
      "",
      "## Transcript",
      "",
    ];

    for (const entry of entries.values()) {
      lines.push(`### [${formatTime(entry.capturedAt)}] ${entry.speaker}`);
      lines.push("");
      lines.push(entry.text);
      lines.push("");
    }

    return `${lines.join("\n").trimEnd()}\n`;
  }

  function sessionData() {
    return {
      startedAt,
      isRecording,
      isMinimized,
      entries: Array.from(entries.values()),
    };
  }

  function schedulePersist() {
    window.clearTimeout(persistTimer);
    persistTimer = window.setTimeout(() => {
      chrome.storage.local.set({ [STORAGE_KEY]: sessionData() });
    }, 250);
  }

  async function restoreSession() {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    const stored = result[STORAGE_KEY];
    if (!stored || !Array.isArray(stored.entries)) {
      return;
    }

    startedAt = stored.startedAt || startedAt;
    isRecording = stored.isRecording !== false;
    isMinimized = Boolean(stored.isMinimized);
    for (const entry of stored.entries) {
      if (entry?.id && entry?.text) {
        entries.set(entry.id, entry);
      }
    }
  }

  function updateStatus() {
    if (!panel) {
      return;
    }

    panel.classList.toggle("is-minimized", isMinimized);
    recordButton.textContent = isRecording ? "暫停" : "繼續";
    recordButton.classList.toggle("is-paused", !isRecording);
    minimizeButton.textContent = isMinimized ? "展開" : "縮小";
    minimizeButton.setAttribute("aria-label", isMinimized ? "展開逐字稿" : "縮小逐字稿");
    countLabel.textContent = `${entries.size} 則`;
    fileStatus.textContent = fileHandle
      ? `即時寫入：${fileHandle.name}`
      : "內容已保存在此瀏覽器";
  }

  function renderEntries() {
    if (!entryList) {
      return;
    }

    const visibleEntries = Array.from(entries.values()).slice(-MAX_VISIBLE_ENTRIES);
    entryList.replaceChildren();

    if (!visibleEntries.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "開啟 Google Meet 字幕後，逐字稿會顯示在這裡。";
      entryList.append(empty);
    } else {
      for (const entry of visibleEntries) {
        const item = document.createElement("article");
        item.className = "entry";

        const meta = document.createElement("div");
        meta.className = "entry-meta";

        const speaker = document.createElement("strong");
        speaker.textContent = entry.speaker;

        const time = document.createElement("time");
        time.textContent = formatTime(entry.capturedAt);

        const text = document.createElement("div");
        text.className = "entry-text";
        text.textContent = entry.text;

        meta.append(speaker, time);
        item.append(meta, text);
        entryList.append(item);
      }
      entryList.lastElementChild?.scrollIntoView({ block: "end" });
    }

    updateStatus();
  }

  function scheduleFileWrite() {
    if (!fileHandle) {
      return;
    }

    window.clearTimeout(fileWriteTimer);
    fileWriteTimer = window.setTimeout(writeSelectedFile, FILE_WRITE_DELAY_MS);
  }

  async function writeSelectedFile() {
    if (!fileHandle) {
      return;
    }

    try {
      const writable = await fileHandle.createWritable();
      await writable.write(markdownText());
      await writable.close();
      fileStatus.textContent = `已儲存：${fileHandle.name}`;
    } catch (error) {
      console.warn("[meet-transcriber] could not write selected file", error);
      fileHandle = null;
      fileStatus.textContent = "無法寫入檔案，請重新選擇";
    }
  }

  function upsertCaption(caption) {
    const existing = entries.get(caption.id);
    if (
      existing &&
      existing.speaker === caption.speaker &&
      existing.text === caption.text
    ) {
      return;
    }

    if (existing) {
      entries.set(caption.id, {
        ...existing,
        speaker: caption.speaker,
        text: caption.text,
        capturedAt: caption.capturedAt,
      });
    } else {
      entries.set(caption.id, caption);
    }

    renderEntries();
    schedulePersist();
    scheduleFileWrite();
  }

  function scheduleCaption(row, caption) {
    const previous = rowState.get(row) || {};
    if (previous.text === caption.text && previous.speaker === caption.speaker) {
      return;
    }

    if (previous.timer) {
      window.clearTimeout(previous.timer);
    }

    const timer = window.setTimeout(() => {
      if (isRecording) {
        upsertCaption(caption);
      }
      rowState.set(row, {
        speaker: caption.speaker,
        text: caption.text,
        timer: null,
      });
    }, STABLE_DELAY_MS);

    rowState.set(row, {
      speaker: caption.speaker,
      text: caption.text,
      timer,
    });
  }

  function scanCaptions() {
    if (!isRecording) {
      return;
    }

    for (const row of findCaptionRows()) {
      const caption = parseRow(row);
      if (caption) {
        scheduleCaption(row, caption);
      }
    }
  }

  async function selectLiveFile() {
    if (typeof window.showSaveFilePicker !== "function") {
      fileStatus.textContent = "瀏覽器不支援即時檔案寫入，請使用「另存副本」";
      return;
    }

    try {
      const date = new Date().toISOString().slice(0, 10);
      fileHandle = await window.showSaveFilePicker({
        suggestedName: `meet-transcription-${date}.md`,
        types: [
          {
            description: "Markdown",
            accept: { "text/markdown": [".md"] },
          },
        ],
      });
      await writeSelectedFile();
      updateStatus();
    } catch (error) {
      if (error?.name !== "AbortError") {
        console.warn("[meet-transcriber] file picker failed", error);
        fileStatus.textContent = "無法選擇檔案，請使用「另存副本」";
      }
    }
  }

  async function downloadCopy() {
    const date = new Date().toISOString().replace(/[:.]/g, "-");
    const response = await chrome.runtime.sendMessage({
      type: "DOWNLOAD_TRANSCRIPT",
      markdown: markdownText(),
      filename: `meet-transcription-${date}.md`,
    });
    if (!response?.ok && response?.error) {
      fileStatus.textContent = `另存失敗：${response.error}`;
    }
    return response;
  }

  async function clearTranscript() {
    if (entries.size && !window.confirm("確定要清除目前的逐字稿嗎？")) {
      return;
    }

    entries.clear();
    startedAt = new Date().toISOString();
    renderEntries();
    schedulePersist();
    scheduleFileWrite();
  }

  function toggleRecording() {
    isRecording = !isRecording;
    updateStatus();
    schedulePersist();
    if (isRecording) {
      scanCaptions();
    }
  }

  function togglePanel() {
    isMinimized = !isMinimized;
    updateStatus();
    schedulePersist();
  }

  function createButton(label, className, handler) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    button.addEventListener("click", handler);
    return button;
  }

  function createPanel() {
    const host = document.createElement("div");
    host.id = "meet-transcriber-root";
    const shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
        position: fixed;
        right: 18px;
        bottom: 82px;
        z-index: 2147483647;
        color: #202124;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      * { box-sizing: border-box; }
      .panel {
        width: min(380px, calc(100vw - 36px));
        height: min(560px, calc(100vh - 120px));
        display: flex;
        flex-direction: column;
        overflow: hidden;
        border: 1px solid rgba(255, 255, 255, .16);
        border-radius: 14px;
        background: #fff;
        box-shadow: 0 8px 28px rgba(0, 0, 0, .34);
      }
      .header {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 52px;
        padding: 10px 12px;
        background: #202124;
        color: #fff;
      }
      .title {
        min-width: 0;
        flex: 1;
        font-size: 14px;
        font-weight: 650;
        white-space: nowrap;
      }
      .count {
        color: #bdc1c6;
        font-size: 12px;
        font-weight: 400;
      }
      button {
        border: 1px solid #dadce0;
        border-radius: 7px;
        background: #fff;
        color: #3c4043;
        font: inherit;
        font-size: 12px;
        cursor: pointer;
      }
      button:hover { background: #f1f3f4; }
      .header button {
        min-height: 30px;
        border-color: #5f6368;
        background: transparent;
        color: #fff;
      }
      .header button:hover { background: #3c4043; }
      .header .record {
        border-color: #8ab4f8;
        color: #8ab4f8;
      }
      .header .record.is-paused {
        border-color: #f28b82;
        color: #f28b82;
      }
      .entries {
        flex: 1;
        overflow-y: auto;
        padding: 4px 14px 14px;
        overscroll-behavior: contain;
      }
      .entry {
        padding: 11px 0;
        border-bottom: 1px solid #eceff1;
      }
      .entry-meta {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 4px;
      }
      .entry-meta strong {
        min-width: 0;
        overflow: hidden;
        color: #1a73e8;
        font-size: 12px;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .entry-meta time {
        flex: none;
        color: #80868b;
        font-size: 11px;
      }
      .entry-text {
        color: #202124;
        font-size: 14px;
        line-height: 1.45;
        overflow-wrap: anywhere;
      }
      .empty {
        padding: 32px 16px;
        color: #5f6368;
        font-size: 13px;
        line-height: 1.5;
        text-align: center;
      }
      .footer {
        flex: none;
        padding: 10px 12px;
        border-top: 1px solid #dadce0;
        background: #f8f9fa;
      }
      .actions {
        display: grid;
        grid-template-columns: 1fr 1fr 68px;
        gap: 6px;
      }
      .actions button { min-height: 34px; }
      .actions .primary {
        border-color: #1a73e8;
        background: #1a73e8;
        color: #fff;
      }
      .actions .primary:hover { background: #1765cc; }
      .file-status {
        margin-top: 7px;
        overflow: hidden;
        color: #5f6368;
        font-size: 11px;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .panel.is-minimized {
        width: auto;
        height: 44px;
        border-radius: 22px;
      }
      .panel.is-minimized .header {
        min-height: 44px;
        padding: 6px 8px 6px 14px;
      }
      .panel.is-minimized .entries,
      .panel.is-minimized .footer,
      .panel.is-minimized .record {
        display: none;
      }
    `;

    panel = document.createElement("section");
    panel.className = "panel";
    panel.setAttribute("aria-label", "Google Meet 逐字稿");

    const header = document.createElement("header");
    header.className = "header";

    const title = document.createElement("div");
    title.className = "title";
    title.append("Meet 逐字稿 ");

    countLabel = document.createElement("span");
    countLabel.className = "count";
    title.append(countLabel);

    recordButton = createButton("暫停", "record", toggleRecording);
    minimizeButton = createButton("縮小", "minimize", togglePanel);
    header.append(title, recordButton, minimizeButton);

    entryList = document.createElement("main");
    entryList.className = "entries";

    const footer = document.createElement("footer");
    footer.className = "footer";
    const actions = document.createElement("div");
    actions.className = "actions";
    actions.append(
      createButton("選擇即時檔案", "primary", selectLiveFile),
      createButton("另存副本", "", downloadCopy),
      createButton("清除", "", clearTranscript)
    );

    fileStatus = document.createElement("div");
    fileStatus.className = "file-status";
    footer.append(actions, fileStatus);
    panel.append(header, entryList, footer);
    shadow.append(style, panel);
    document.documentElement.append(host);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "GET_TRANSCRIBER_STATE") {
      sendResponse({
        ok: true,
        entries: entries.size,
        isRecording,
        isMinimized,
        hasLiveFile: Boolean(fileHandle),
      });
      return;
    }

    if (message?.type === "TOGGLE_TRANSCRIBER_PANEL") {
      togglePanel();
      sendResponse({ ok: true, isMinimized });
      return;
    }

    if (message?.type === "TOGGLE_TRANSCRIBER_RECORDING") {
      toggleRecording();
      sendResponse({
        ok: true,
        entries: entries.size,
        isRecording,
        isMinimized,
        hasLiveFile: Boolean(fileHandle),
      });
      return;
    }

    if (message?.type === "DOWNLOAD_TRANSCRIPT_FROM_PAGE") {
      downloadCopy().then(sendResponse);
      return true;
    }
  });

  async function initialize() {
    await restoreSession();
    createPanel();
    renderEntries();

    const observer = new MutationObserver(scanCaptions);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    scanCaptions();
    console.info("[meet-transcriber] watching captions without a local server");
  }

  initialize().catch((error) => {
    console.error("[meet-transcriber] failed to initialize", error);
  });
})();
