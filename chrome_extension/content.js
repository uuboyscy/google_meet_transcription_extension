(() => {
  const UI_VERSION = 2;
  const STABLE_DELAY_MS = 1200;
  const FILE_WRITE_DELAY_MS = 500;
  const MAX_VISIBLE_ENTRIES = 200;
  const QUICK_LANGUAGES = {
    "zh-TW": {
      label: "繁體中文",
      shortLabel: "繁中",
      patterns: [
        /^(?=[\s\S]*\bChinese\b)(?=[\s\S]*\bMandarin\b)(?=[\s\S]*\bTraditional\b)(?![\s\S]*\bCantonese\b)[\s\S]*$/i,
        /^(?=[\s\S]*中文)(?=[\s\S]*(?:國語|普通話|華語))(?=[\s\S]*繁體)(?![\s\S]*(?:廣東話|粵語))[\s\S]*$/i,
      ],
    },
    en: {
      label: "English",
      shortLabel: "EN",
      patterns: [
        /^English(?:\s+(?:English|BETA))*$/i,
        /^(?=[\s\S]*\bEnglish\b)(?=[\s\S]*(?:United States|\bUS\b))(?![\s\S]*(?:India|Philippines|United Kingdom|\bUK\b))[\s\S]*$/i,
      ],
    },
  };

  const rowIds = new WeakMap();
  let rowState = new WeakMap();
  const entries = new Map();

  let nextRowId = 1;
  let startedAt = new Date().toISOString();
  let isRecording = true;
  let isMinimized = true;
  let captionLanguage = null;
  let isChangingLanguage = false;
  let enableCaptionsPromise = null;
  let fileHandle = null;
  let fileWriteTimer = null;
  let pendingFileWrite = Promise.resolve();
  let transcriptId = null;
  let useLocalTranscript = false;
  let transcriptRoom = null;
  let lastCaptionAt = 0;
  let isLoadingTranscript = false;
  let isArchiving = false;
  let persistenceError = "";
  let persistenceRequest = 0;
  const captionsDuringArchive = new Map();
  let layoutTimer = null;
  let host = null;
  let panel = null;
  let entryList = null;
  let launcherButton = null;
  let launcherCount = null;
  let recordButton = null;
  let minimizeButton = null;
  let fileStatus = null;
  let countLabel = null;
  let languageStatus = null;
  const languageButtons = new Map();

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

  function markdownText() {
    return formatTranscriptMarkdown({ ...sessionData(), updatedAt: new Date().toISOString() });
  }

  function sessionData() {
    return {
      uiVersion: UI_VERSION,
      startedAt,
      isRecording,
      isMinimized,
      captionLanguage,
      entries: Array.from(entries.values()),
    };
  }

  async function requestTranscript(type, data = {}) {
    let response;
    try {
      response = await chrome.runtime.sendMessage({ type, room: transcriptRoom, ...data });
    } catch (error) {
      console.warn("[meet-transcriber] background message failed", error);
    }
    if (!response) return null;
    if (!response.ok) throw new Error(response.error || "逐字稿儲存失敗。");
    return response;
  }

  function startLocalTranscript() {
    useLocalTranscript = true;
    transcriptId = RECORD_PREFIX + crypto.randomUUID();
  }

  async function saveLocalTranscript() {
    if (!entries.size) return;
    const record = sessionData();
    if (expiresAt(record) <= Date.now()) throw new Error("逐字稿已超過七天保存期限。");
    try {
      await chrome.storage.local.set({ [transcriptId]: { ...record, room: transcriptRoom } });
    } catch (error) {
      console.warn("[meet-transcriber] local write failed", error);
      throw new Error("無法儲存在此瀏覽器，請在關閉 Meet 前另存副本。");
    }
  }

  async function persistTranscript() {
    if (!transcriptId || isArchiving || isLoadingTranscript) return;
    const request = ++persistenceRequest;
    let errorMessage = "";
    try {
      if (!useLocalTranscript) {
        const response = await requestTranscript("SAVE_TRANSCRIPT", {
          id: transcriptId,
          record: sessionData(),
        });
        if (!response) {
          if (request !== persistenceRequest) return;
          startLocalTranscript();
        }
      }
      if (useLocalTranscript) await saveLocalTranscript();
    } catch (error) {
      errorMessage = error.message;
    }
    if (request !== persistenceRequest || errorMessage === persistenceError) return;
    persistenceError = errorMessage;
    updateFileStatus();
  }

  function currentRoom() {
    return location.pathname.replace(/^\/+|\/+$/g, "");
  }

  function resetTranscript() {
    entries.clear();
    startedAt = new Date().toISOString();
    lastCaptionAt = 0;
    window.clearTimeout(fileWriteTimer);
    fileHandle = null;
  }

  async function restoreSession() {
    isLoadingTranscript = true;
    transcriptRoom = currentRoom();
    transcriptId = null;
    useLocalTranscript = false;
    rowState = new WeakMap();
    persistenceRequest++;
    persistenceError = "";
    resetTranscript();
    try {
      if (!transcriptRoom) return;
      const session = await requestTranscript("LOAD_TRANSCRIPT");
      if (!session) {
        startLocalTranscript();
        return;
      }
      const { id, record } = session;
      transcriptId = id;
      if (!record) return;

      startedAt = record.startedAt || startedAt;
      isRecording = record.isRecording !== false;
      isMinimized = record.uiVersion === UI_VERSION ? Boolean(record.isMinimized) : true;
      captionLanguage = Object.hasOwn(QUICK_LANGUAGES, record.captionLanguage)
        ? record.captionLanguage
        : null;
      for (const entry of record.entries) {
        if (entry?.id && entry?.text) {
          entries.set(entry.id, entry);
          lastCaptionAt = Math.max(lastCaptionAt, Date.parse(entry.capturedAt) || 0);
        }
      }
    } catch (error) {
      console.warn("[meet-transcriber] could not load background session", error);
      startLocalTranscript();
    } finally {
      isLoadingTranscript = false;
    }
  }

  function updateFileStatus() {
    if (!fileStatus) return;
    fileStatus.textContent = persistenceError || (fileHandle
      ? `即時寫入：${fileHandle.name}`
      : "內容自動保存在此瀏覽器七天");
  }

  function updateStatus() {
    if (!panel || !launcherButton) {
      return;
    }

    panel.classList.toggle("is-open", !isMinimized);
    panel.setAttribute("aria-hidden", String(isMinimized));
    launcherButton.classList.toggle("is-active", !isMinimized);
    launcherButton.classList.toggle("is-paused", !isRecording);
    launcherButton.setAttribute("aria-expanded", String(!isMinimized));
    launcherButton.setAttribute(
      "aria-label",
      isMinimized ? "展開 Meet 逐字稿" : "縮小 Meet 逐字稿"
    );
    launcherButton.title = isMinimized ? "展開 Meet 逐字稿" : "縮小 Meet 逐字稿";
    recordButton.textContent = isRecording ? "暫停" : "繼續";
    recordButton.classList.toggle("is-paused", !isRecording);
    minimizeButton.setAttribute("aria-label", "縮小逐字稿");
    countLabel.textContent = `${entries.size} 則`;
    launcherCount.textContent = entries.size > 99 ? "99+" : String(entries.size);
    launcherCount.hidden = entries.size === 0;
    updateFileStatus();

    for (const [code, button] of languageButtons) {
      const isSelected = captionLanguage === code;
      button.classList.toggle("is-selected", isSelected);
      button.setAttribute("aria-pressed", String(isSelected));
      button.disabled = isChangingLanguage;
    }

    if (!isMinimized) {
      scheduleLayout();
    }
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
        time.textContent = formatTranscriptTime(entry.capturedAt);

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

  function writeSelectedFile() {
    const handle = fileHandle;
    if (!handle) return pendingFileWrite;
    const markdown = markdownText();
    pendingFileWrite = pendingFileWrite.then(() => writeFile(handle, markdown));
    return pendingFileWrite;
  }

  async function writeFile(handle, markdown) {
    try {
      const writable = await handle.createWritable();
      await writable.write(markdown);
      await writable.close();
      if (fileHandle === handle && !persistenceError) {
        fileStatus.textContent = `已儲存：${handle.name}`;
      }
    } catch (error) {
      console.warn("[meet-transcriber] could not write selected file", error);
      if (fileHandle !== handle) return;
      fileHandle = null;
      fileStatus.textContent = "無法寫入檔案，請重新選擇";
    }
  }

  function upsertCaption(caption) {
    if (isArchiving) {
      captionsDuringArchive.set(caption.id, caption);
      return;
    }
    if (lastCaptionAt && lastCaptionAt + TRANSCRIPT_RETENTION_MS <= Date.now()) {
      resetTranscript();
    }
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

    lastCaptionAt = Math.max(lastCaptionAt, Date.parse(caption.capturedAt));
    renderEntries();
    void persistTranscript();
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

    const captionState = rowState;
    const timer = window.setTimeout(() => {
      if (captionState !== rowState) return;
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
    if (isLoadingTranscript) return;
    if (transcriptRoom !== currentRoom()) {
      if (!isArchiving) void restoreSession().then(() => {
        renderEntries();
        scanCaptions();
      });
      return;
    }
    if (!isRecording || !transcriptRoom) {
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
      const sessionId = transcriptId;
      const date = new Date().toISOString().slice(0, 10);
      const handle = await window.showSaveFilePicker({
        suggestedName: `meet-transcription-${date}.md`,
        types: [
          {
            description: "Markdown",
            accept: { "text/markdown": [".md"] },
          },
        ],
      });
      if (sessionId !== transcriptId || isArchiving || isLoadingTranscript) return;
      fileHandle = handle;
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
    const markdown = markdownText();
    const filename = `meet-transcription-${date}.md`;
    try {
      const response = await requestTranscript("DOWNLOAD_TRANSCRIPT", { markdown, filename });
      if (response) return response;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
      link.download = filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      return { ok: true };
    } catch (error) {
      fileStatus.textContent = `另存失敗：${error.message}`;
      return { ok: false, error: error.message };
    }
  }

  async function archiveTranscript(confirmArchive = true) {
    if (!entries.size || isArchiving || isLoadingTranscript) return;
    if (confirmArchive && !window.confirm("將目前的逐字稿移到歷史清單並清空面板？")) return;

    isArchiving = true;
    persistenceRequest++;
    try {
      const response = useLocalTranscript ? null : await requestTranscript("ARCHIVE_TRANSCRIPT", {
        id: transcriptId,
        record: sessionData(),
      });
      if (response) {
        transcriptId = response.id;
      } else {
        if (!useLocalTranscript) startLocalTranscript();
        await saveLocalTranscript();
        startLocalTranscript();
      }
      // Finish the old live file before detaching it from the new transcript.
      window.clearTimeout(fileWriteTimer);
      void writeSelectedFile();
      resetTranscript();
      persistenceError = "";
      renderEntries();
      fileStatus.textContent = "已移到歷史逐字稿";
    } catch (error) {
      persistenceError = error.message;
      updateFileStatus();
    } finally {
      isArchiving = false;
      for (const caption of captionsDuringArchive.values()) upsertCaption(caption);
      captionsDuringArchive.clear();
    }
  }

  function handleLeaveMeeting(event) {
    const button = event.target.closest?.('button, [role="button"]');
    const label = cleanText(button?.getAttribute("aria-label"));
    if (/^(?:Leave (?:call|meeting)\b|離開(?:通話|會議)|离开(?:通话|会议))/i.test(label)) {
      void archiveTranscript(false);
    }
  }

  function toggleRecording() {
    isRecording = !isRecording;
    updateStatus();
    void persistTranscript();
    if (isRecording) {
      scanCaptions();
    }
  }

  function togglePanel() {
    isMinimized = !isMinimized;
    updateStatus();
    void persistTranscript();
    if (!isMinimized) {
      ensureMeetCaptionsEnabled().then((result) => {
        if (result === "enabled" && !isChangingLanguage) {
          languageStatus.textContent = "已自動開啟 Meet CC";
        } else if (result !== "already-enabled" && result !== "enabled" && !isChangingLanguage) {
          languageStatus.textContent = "無法自動開啟 CC，請按 Meet 的字幕按鈕";
        }
      });
      window.requestAnimationFrame(() => {
        entryList?.lastElementChild?.scrollIntoView({ block: "end" });
      });
    }
  }

  function createButton(label, className, handler) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    button.addEventListener("click", handler);
    return button;
  }

  function isVisibleElement(element) {
    if (!(element instanceof Element)) {
      return false;
    }

    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      style.display !== "none" &&
      style.visibility !== "hidden"
    );
  }

  function accessibleText(element) {
    return cleanText(
      [
        element?.getAttribute?.("aria-label"),
        element?.getAttribute?.("data-tooltip"),
        element?.getAttribute?.("title"),
        element?.textContent,
      ]
        .filter(Boolean)
        .join(" ")
    );
  }

  function matchesAny(value, patterns) {
    return patterns.some((pattern) => pattern.test(value));
  }

  function visibleInteractiveElements(scope = document) {
    return Array.from(
      scope.querySelectorAll(
        'button, select, [role="button"], [role="menuitem"], [role="tab"], ' +
          '[role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], ' +
          '[role="radio"], [role="switch"], [role="combobox"], [aria-haspopup="listbox"], ' +
          '[aria-checked], [data-value]'
      )
    ).filter(isVisibleElement);
  }

  function findInteractive(patterns, scope = document, filter = null) {
    return (
      visibleInteractiveElements(scope).find((element) => {
        const description = accessibleText(element);
        return matchesAny(description, patterns) && (!filter || filter(element));
      }) || null
    );
  }

  function waitForElement(find, timeoutMs = 1800) {
    const started = Date.now();
    return new Promise((resolve) => {
      const check = () => {
        const result = find();
        if (result || Date.now() - started >= timeoutMs) {
          resolve(result || null);
          return;
        }
        window.setTimeout(check, 80);
      };
      check();
    });
  }

  function languageCodeForText(value) {
    const text = cleanText(value);
    for (const [code, language] of Object.entries(QUICK_LANGUAGES)) {
      if (matchesAny(text, language.patterns)) {
        return code;
      }
    }
    return null;
  }

  function findMatchingOption(options, code) {
    const patterns = QUICK_LANGUAGES[code]?.patterns || [];
    return (
      options.find((option) => matchesAny(accessibleText(option), patterns)) || null
    );
  }

  function selectNativeCaptionLanguage(code, scope = document) {
    const selects = Array.from(scope.querySelectorAll("select")).filter(isVisibleElement);
    for (const select of selects) {
      const options = Array.from(select.options || []);
      const option = findMatchingOption(options, code);
      if (!option) {
        continue;
      }

      const context = cleanText(select.parentElement?.parentElement?.textContent || "");
      const hasBothQuickLanguages =
        Boolean(findMatchingOption(options, "zh-TW")) &&
        Boolean(findMatchingOption(options, "en"));
      if (!hasBothQuickLanguages && !/(caption|subtitle|language|字幕|語言)/i.test(context)) {
        continue;
      }

      const valueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLSelectElement.prototype,
        "value"
      )?.set;
      if (valueSetter) {
        valueSetter.call(select, option.value);
      } else {
        select.value = option.value;
      }
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
    return false;
  }

  function isLanguageOptionElement(element) {
    const role = element.getAttribute("role");
    return (
      ["option", "menuitem", "menuitemradio", "menuitemcheckbox", "radio"].includes(
        role
      ) ||
      element.hasAttribute("aria-checked") ||
      (element.hasAttribute("data-value") &&
        Boolean(element.closest('[role="listbox"], [role="menu"]')))
    );
  }

  function visibleLanguageOptions(scope = document) {
    return visibleInteractiveElements(scope).filter(isLanguageOptionElement);
  }

  function findVisibleLanguageOption(code, scope = document) {
    const patterns = QUICK_LANGUAGES[code]?.patterns || [];
    const candidates = visibleLanguageOptions(scope);
    return (
      candidates.find((element) => matchesAny(accessibleText(element), patterns)) ||
      null
    );
  }

  function findLanguageOptionsScroller() {
    const options = visibleLanguageOptions();
    const candidates = [];
    const seen = new Set();

    for (const option of options) {
      let current = option.parentElement;
      for (let depth = 0; current && depth < 8; depth += 1) {
        if (current === document.body || current === document.documentElement) {
          break;
        }
        if (!seen.has(current)) {
          seen.add(current);
          const style = window.getComputedStyle(current);
          const canScroll = current.scrollHeight > current.clientHeight + 8;
          const isScrollContainer = /(auto|scroll)/i.test(style.overflowY);
          const isPopup = ["listbox", "menu"].includes(current.getAttribute("role"));
          if (
            canScroll &&
            isVisibleElement(current) &&
            (isScrollContainer || isPopup)
          ) {
            candidates.push(current);
          }
        }
        current = current.parentElement;
      }
    }

    return candidates[0] || null;
  }

  async function findLanguageOptionByScrolling(code) {
    let option = findVisibleLanguageOption(code);
    if (option) {
      return option;
    }

    const scroller = await waitForElement(() => findLanguageOptionsScroller(), 1000);
    if (!scroller) {
      return null;
    }

    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise((resolve) => window.setTimeout(resolve, 120));
    option = findVisibleLanguageOption(code);
    if (option) {
      return option;
    }

    for (let attempt = 0; attempt < 12; attempt += 1) {
      const maximum = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const next = Math.min(
        maximum,
        scroller.scrollTop + Math.max(120, Math.floor(scroller.clientHeight * 0.7))
      );
      if (next <= scroller.scrollTop + 1) {
        break;
      }

      scroller.scrollTop = next;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      await new Promise((resolve) => window.setTimeout(resolve, 120));
      option = findVisibleLanguageOption(code);
      if (option) {
        return option;
      }
    }

    return null;
  }

  function findLanguageField(scope = document) {
    const fieldPatterns = [
      /language of (?:the )?(?:meeting|call)/i,
      /meeting language/i,
      /caption language/i,
      /spoken language/i,
      /language you speak/i,
      /字幕語言/i,
      /會議語言/i,
      /通話語言/i,
      /語音語言/i,
    ];

    const candidates = visibleInteractiveElements(scope).filter(
      (element) => element.tagName !== "SELECT"
    );
    const directlyLabelled = candidates.find((element) =>
      matchesAny(accessibleText(element), fieldPatterns)
    );
    if (directlyLabelled) {
      return directlyLabelled;
    }

    return (
      candidates.find((element) => {
        const role = element.getAttribute("role");
        const popupType = element.getAttribute("aria-haspopup");
        const canOpenList =
          role === "combobox" ||
          popupType === "listbox" ||
          popupType === "menu" ||
          element.tagName === "BUTTON" ||
          role === "button";
        if (!canOpenList) {
          return false;
        }

        const ownText = accessibleText(element);
        const context = cleanText(element.parentElement?.textContent || "");
        return (
          matchesAny(context, fieldPatterns) ||
          (/(caption|subtitle|字幕)/i.test(context) &&
            (/(language|語言)/i.test(context) || Boolean(languageCodeForText(ownText))))
        );
      }) || null
    );
  }

  async function chooseLanguageFromOpenSurface(code, scope = document) {
    if (selectNativeCaptionLanguage(code, scope)) {
      return "changed";
    }

    let option = findVisibleLanguageOption(code, scope);
    if (option) {
      option.click();
      return "changed";
    }

    const field = findLanguageField(scope);
    if (!field) {
      return "no-surface";
    }

    field.click();
    await new Promise((resolve) => window.setTimeout(resolve, 140));
    option = await findLanguageOptionByScrolling(code);
    if (!option) {
      return selectNativeCaptionLanguage(code) ? "changed" : "target-not-found";
    }
    option.click();
    return "changed";
  }

  function findBottomControl(patterns) {
    const candidates = visibleInteractiveElements().filter((element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.top > window.innerHeight * 0.55 &&
        rect.width <= 180 &&
        rect.height <= 100 &&
        matchesAny(accessibleText(element), patterns)
      );
    });
    return candidates.sort(
      (a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top
    )[0] || null;
  }

  async function openMeetCaptionSettings() {
    const moreButton = findBottomControl([
      /^More options/i,
      /^More controls/i,
      /^更多選項/i,
      /^更多控制/i,
      /^其他選項/i,
    ]);
    if (!moreButton) {
      return null;
    }

    moreButton.click();
    const settingsButton = await waitForElement(
      () =>
        findInteractive([
          /^Settings(?:\s+Settings)?$/i,
          /^Settings 設定$/i,
          /^設定(?:\s+設定)?$/i,
          /^設定 Settings$/i,
        ]),
      1200
    );

    if (settingsButton) {
      settingsButton.click();
      const dialog = await waitForElement(
        () =>
          Array.from(document.querySelectorAll('[role="dialog"]')).find(isVisibleElement) ||
          null,
        1800
      );
      if (!dialog) {
        return null;
      }

      const captionsTab = findInteractive(
        [
          /^Captions(?:\s+Captions)?$/i,
          /^Captions 字幕$/i,
          /^字幕(?:\s+字幕)?$/i,
          /^字幕 Captions$/i,
        ],
        dialog
      );
      captionsTab?.click();
      if (captionsTab) {
        await new Promise((resolve) => window.setTimeout(resolve, 180));
      }
      return dialog;
    }

    const captionsMenuItem = findInteractive([
      /^Captions(?:\s+Captions)?$/i,
      /^Captions 字幕$/i,
      /^字幕(?:\s+字幕)?$/i,
      /^字幕 Captions$/i,
    ]);
    if (captionsMenuItem) {
      captionsMenuItem.click();
      await new Promise((resolve) => window.setTimeout(resolve, 180));
      return document;
    }

    document.body.click();
    return null;
  }

  function applyAndCloseMeetSettings(scope) {
    const applyButton = findInteractive(
      [
        /^Apply(?:\s+Apply)?$/i,
        /^Apply 套用$/i,
        /^套用(?:\s+套用)?$/i,
        /^套用 Apply$/i,
      ],
      scope
    );
    applyButton?.click();

    if (scope instanceof Element && scope.getAttribute("role") === "dialog") {
      window.setTimeout(() => {
        const closeButton = findInteractive(
          [
            /^Close(?:\s+Close)?$/i,
            /^Close 關閉$/i,
            /^關閉(?:\s+關閉)?$/i,
            /^關閉 Close$/i,
            /^Done(?:\s+Done)?$/i,
            /^完成(?:\s+完成)?$/i,
          ],
          scope
        );
        closeButton?.click();
      }, applyButton ? 180 : 0);
    }
  }

  async function setMeetCaptionLanguage(code) {
    const openSurfaceResult = await chooseLanguageFromOpenSurface(code);
    if (openSurfaceResult === "changed") {
      return true;
    }
    if (openSurfaceResult === "target-not-found") {
      return false;
    }

    const settingsScope = await openMeetCaptionSettings();
    if (!settingsScope) {
      return false;
    }

    const settingsResult = await chooseLanguageFromOpenSurface(code, settingsScope);
    if (settingsResult === "changed") {
      applyAndCloseMeetSettings(settingsScope);
      return true;
    }
    return false;
  }

  async function chooseQuickLanguage(code) {
    if (isChangingLanguage || !Object.hasOwn(QUICK_LANGUAGES, code)) {
      return;
    }

    isChangingLanguage = true;
    languageStatus.textContent = `正在同步 ${QUICK_LANGUAGES[code].label}…`;
    updateStatus();
    try {
      const changed = await setMeetCaptionLanguage(code);
      if (changed) {
        captionLanguage = code;
        languageStatus.textContent = `已同步 Meet CC · ${QUICK_LANGUAGES[code].label}`;
        void persistTranscript();
      } else {
        languageStatus.textContent = "找不到字幕語言選單，請先開啟 Meet 的 CC 設定";
      }
    } catch (error) {
      console.warn("[meet-transcriber] could not change caption language", error);
      languageStatus.textContent = "語言同步失敗，請從 Meet 的 CC 設定選擇";
    } finally {
      isChangingLanguage = false;
      updateStatus();
    }
  }

  function syncLanguageFromMeetSettings() {
    if (isChangingLanguage) {
      return;
    }

    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(
      (dialog) =>
        isVisibleElement(dialog) && /(caption|subtitle|字幕)/i.test(textOf(dialog))
    );
    for (const dialog of dialogs) {
      const selected =
        dialog.querySelector('select option:checked') ||
        dialog.querySelector('[role="option"][aria-selected="true"]') ||
        dialog.querySelector('[role="radio"][aria-checked="true"]');
      if (!selected) {
        continue;
      }

      const detected = languageCodeForText(selected.textContent);
      if (captionLanguage !== detected) {
        captionLanguage = detected;
        languageStatus.textContent = detected
          ? `Meet CC · ${QUICK_LANGUAGES[detected].label}`
          : "Meet CC 使用其他語言";
        updateStatus();
        void persistTranscript();
      }
      return;
    }
  }

  function findMeetCaptionControl() {
    const candidates = visibleInteractiveElements().filter((element) => {
      const rect = element.getBoundingClientRect();
      const label = cleanText(element.getAttribute("aria-label")) || textOf(element);
      const isCaptionAction = /^(?:(?:turn\s+(?:on|off)|enable|disable|show|hide)\s+(?:closed\s+)?captions?\b|(?:開啟|關閉|啟用|停用|顯示|隱藏|开启|关闭|启用|显示|隐藏)\s*字幕)/i.test(label);
      // The new expanded toolbar has wide caption actions, sometimes in a dialog.
      if ((!isCaptionAction && (rect.top <= window.innerHeight * 0.55 || rect.width > 180 ||
          element.closest('[role="dialog"], [role="menu"]'))) || rect.height > 100 ||
          element.disabled || element.getAttribute("aria-disabled") === "true" ||
          /translation|translate|翻譯|翻译/i.test(label)) {
        return false;
      }

      // Match each label separately: icon text can be prepended to the label.
      const labels = ["aria-label", "data-tooltip", "title"].map((name) =>
        cleanText(element.getAttribute(name))
      );
      labels.push(textOf(element));
      const isSettings = /(?:caption|subtitle|字幕).*(?:settings|options|設定|设置|選項|选项)/i;
      const popup = element.getAttribute("aria-haspopup");
      if (labels.some((label) => isSettings.test(label)) || (popup && popup !== "false")) {
        return false;
      }
      return labels.some((label) =>
        /\b(?:(?:turn\s+(?:on|off)|enable|disable|show|hide|toggle)\s+(?:closed\s+)?captions?|(?:closed\s+)?captions?|subtitles?|CC)\b|字幕/i.test(label)
      ) || Array.from(element.querySelectorAll("span, i, [data-icon-name]")).some((icon) =>
        /^(?:closed_caption|closed_caption_off|closed_caption_disabled|subtitles)$/.test(
          icon.getAttribute("data-icon-name") || textOf(icon)
        )
      );
    });
    return candidates.sort(
      (a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top
    )[0] || null;
  }

  function findMeetCaptionLauncher() {
    return findBottomControl([
      /^Captions and translation\b/i,
      /^(?:字幕與翻譯|字幕和翻譯|字幕及翻譯|字幕和翻译)/,
      /^translate_cc$/,
    ]);
  }

  async function revealMeetCaptionControl() {
    const launcher = findMeetCaptionLauncher();
    if (!launcher) return null;

    // Meet listens for mouseenter on the toolbar group, not just the button.
    const group = launcher.closest('[data-content-type]') || launcher.parentElement || launcher;
    group.dispatchEvent(new MouseEvent("mouseenter", { view: window }));
    launcher.dispatchEvent(new MouseEvent("mouseenter", { view: window }));
    let control = await waitForElement(findMeetCaptionControl, 500);
    if (!control && launcher.getAttribute("aria-expanded") !== "true") {
      launcher.click();
      control = await waitForElement(findMeetCaptionControl, 1600);
    }
    return control;
  }

  function captionControlState(control) {
    if (!control) {
      return "unknown";
    }

    const description = accessibleText(control);
    // Action labels describe what clicking will do, so "Turn off" means on.
    if (/\b(?:turn off|disable|hide)\s+(?:closed\s+)?captions?\b|(?:關閉|关闭|停用|隱藏|隐藏)\s*字幕/i.test(description)) {
      return "enabled";
    }
    if (/\b(?:turn on|enable|show)\s+(?:closed\s+)?captions?\b|(?:開啟|开启|啟用|启用|顯示|显示)\s*字幕/i.test(description)) {
      return "disabled";
    }
    for (const attribute of ["aria-pressed", "aria-checked", "data-is-on"]) {
      const value = control.getAttribute(attribute);
      if (value === "true") return "enabled";
      if (value === "false") return "disabled";
    }
    return "unknown";
  }

  async function enableMeetCaptions() {
    if (findMeetCaptionLauncher()?.getAttribute("aria-pressed") === "true") {
      return "already-enabled";
    }
    const control =
      findMeetCaptionControl() ||
      (await revealMeetCaptionControl()) ||
      (await waitForElement(() => findMeetCaptionControl(), 1600));
    if (!control) {
      return "not-found";
    }
    if (captionControlState(control) === "enabled") {
      return "already-enabled";
    }

    control.click();
    const enabled = await waitForElement(() => {
      const current = findMeetCaptionControl();
      if (captionControlState(current) === "enabled") return current;
      // Meet can collapse the expanded toolbar after clicking the action.
      const launcher = findMeetCaptionLauncher();
      return launcher?.getAttribute("aria-pressed") === "true" ? launcher : null;
    }, 1800);
    return enabled ? "enabled" : "unconfirmed";
  }

  function ensureMeetCaptionsEnabled() {
    // A second panel click must not toggle CC off while the first is pending.
    if (!enableCaptionsPromise) {
      enableCaptionsPromise = enableMeetCaptions().finally(() => {
        enableCaptionsPromise = null;
      });
    }
    return enableCaptionsPromise;
  }

  function findMeetControlBar(control) {
    let current = control?.parentElement;
    while (current && current !== document.body) {
      const rect = current.getBoundingClientRect();
      if (
        rect.top > window.innerHeight - 180 &&
        rect.height >= 44 &&
        rect.height <= 110 &&
        rect.width < window.innerWidth * 0.9
      ) {
        const visibleButtons = Array.from(
          current.querySelectorAll('button, [role="button"]')
        ).filter(isVisibleElement);
        if (visibleButtons.length >= 4) {
          return current;
        }
      }
      current = current.parentElement;
    }
    return null;
  }

  function updateLayout() {
    if (!host || !launcherButton) {
      return;
    }

    const captionControl = findMeetCaptionLauncher() || findMeetCaptionControl();
    const controlBar = findMeetControlBar(captionControl);
    if (controlBar) {
      const barRect = controlBar.getBoundingClientRect();
      const buttonSize = 48;
      const gap = 12;
      const maximumPanelWidth = Math.min(420, window.innerWidth - 32);
      const minimumPanelWidth = Math.min(320, maximumPanelWidth);
      const rightOpeningLeft = barRect.right + gap;
      const hasRightOpeningSpace =
        window.innerWidth - rightOpeningLeft - 16 >= minimumPanelWidth;
      const left = hasRightOpeningSpace
        ? rightOpeningLeft
        : Math.max(
            12,
            Math.min(
              barRect.left - buttonSize - gap,
              window.innerWidth - minimumPanelWidth - 16
            )
          );
      const top = Math.min(
        window.innerHeight - buttonSize - 8,
        Math.max(8, barRect.top + (barRect.height - buttonSize) / 2)
      );
      host.style.left = `${Math.round(left)}px`;
      host.style.top = `${Math.round(top)}px`;
      host.dataset.aligned = "true";
    } else {
      host.style.left = "";
      host.style.top = "";
      host.dataset.aligned = "false";
    }

    if (!isMinimized) {
      const launcherRect = launcherButton.getBoundingClientRect();
      const maximumPanelWidth = Math.min(420, window.innerWidth - 32);
      const availableRight = window.innerWidth - launcherRect.left - 16;
      const canOpenRight = availableRight >= Math.min(320, maximumPanelWidth);
      const panelWidth = canOpenRight
        ? Math.min(maximumPanelWidth, availableRight)
        : maximumPanelWidth;
      const panelLeft = canOpenRight
        ? Math.max(16, launcherRect.left)
        : window.innerWidth - panelWidth - 16;
      panel.style.width = `${Math.round(panelWidth)}px`;
      const panelBottom = Math.max(76, window.innerHeight - launcherRect.top + 12);
      panel.style.left = `${Math.round(panelLeft)}px`;
      panel.style.bottom = `${Math.round(panelBottom)}px`;
      panel.dataset.openDirection = canOpenRight ? "right" : "edge";
    }
  }

  function scheduleLayout() {
    window.clearTimeout(layoutTimer);
    layoutTimer = window.setTimeout(updateLayout, 40);
  }

  function createPanel() {
    host = document.createElement("div");
    host.id = "meet-transcriber-root";
    const shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
        position: fixed;
        right: 214px;
        bottom: 16px;
        width: 48px;
        height: 48px;
        z-index: 2147483647;
        color: #f8fafd;
        color-scheme: dark;
        font-family: "Google Sans", Roboto, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      * { box-sizing: border-box; }
      button { font: inherit; }
      .launcher {
        position: relative;
        width: 48px;
        height: 48px;
        display: grid;
        place-items: center;
        padding: 0;
        border: 0;
        border-radius: 50%;
        outline: 0;
        background: rgba(60, 64, 67, .96);
        color: #f8fafd;
        box-shadow: 0 4px 14px rgba(0, 0, 0, .28);
        cursor: pointer;
        transition: background .16s ease, border-radius .16s ease, color .16s ease,
          transform .16s ease;
      }
      .launcher:hover { background: #4a4e52; transform: translateY(-1px); }
      .launcher:focus-visible { outline: 3px solid rgba(168, 199, 250, .72); outline-offset: 2px; }
      .launcher.is-active {
        border-radius: 16px;
        background: #a8c7fa;
        color: #062e6f;
      }
      .launcher.is-active:hover { background: #b7d1fb; }
      .launcher-icon { width: 24px; height: 24px; }
      .recording-dot {
        position: absolute;
        right: 7px;
        bottom: 7px;
        width: 7px;
        height: 7px;
        border: 1.5px solid #3c4043;
        border-radius: 50%;
        background: #f28b82;
        box-shadow: 0 0 0 2px rgba(242, 139, 130, .15);
        animation: recording-pulse 2s ease-out infinite;
      }
      .launcher.is-active .recording-dot { border-color: #a8c7fa; }
      .launcher.is-paused .recording-dot {
        background: #9aa0a6;
        box-shadow: none;
        animation: none;
      }
      .launcher-count {
        position: absolute;
        top: -5px;
        right: -7px;
        min-width: 20px;
        height: 20px;
        display: grid;
        place-items: center;
        padding: 0 5px;
        border: 2px solid #202124;
        border-radius: 10px;
        background: #c5221f;
        color: #fff;
        font-size: 10px;
        font-weight: 700;
        line-height: 1;
      }
      .launcher-count[hidden] { display: none; }
      .panel {
        position: fixed;
        left: max(16px, calc(100vw - 436px));
        bottom: 82px;
        width: min(420px, calc(100vw - 32px));
        height: min(620px, calc(100vh - 120px));
        display: none;
        flex-direction: column;
        overflow: hidden;
        border: 1px solid rgba(255, 255, 255, .28);
        border-radius: 28px;
        background:
          radial-gradient(circle at 12% -8%, rgba(168, 199, 250, .2), transparent 42%),
          linear-gradient(145deg, rgba(46, 49, 55, .7), rgba(20, 22, 26, .54));
        box-shadow:
          0 24px 64px rgba(0, 0, 0, .48),
          inset 0 1px 0 rgba(255, 255, 255, .22),
          inset 0 -1px 0 rgba(255, 255, 255, .06);
        -webkit-backdrop-filter: blur(30px) saturate(180%);
        backdrop-filter: blur(30px) saturate(180%);
        isolation: isolate;
        transform-origin: 24px 100%;
        animation: glass-enter .18s cubic-bezier(.2, .8, .2, 1);
      }
      .panel.is-open { display: flex; }
      .panel::before {
        position: absolute;
        z-index: -1;
        inset: 0;
        border-radius: inherit;
        background: linear-gradient(120deg, rgba(255, 255, 255, .08), transparent 35% 72%, rgba(168, 199, 250, .06));
        content: "";
        pointer-events: none;
      }
      .header {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 64px;
        padding: 12px 14px 10px 18px;
        border-bottom: 1px solid rgba(255, 255, 255, .11);
        color: #f8fafd;
      }
      .title {
        min-width: 0;
        flex: 1;
        font-size: 16px;
        font-weight: 700;
        letter-spacing: -.15px;
        white-space: nowrap;
      }
      .count {
        margin-inline-start: 5px;
        color: rgba(232, 234, 237, .68);
        font-size: 12px;
        font-weight: 500;
      }
      button {
        border: 1px solid rgba(255, 255, 255, .2);
        border-radius: 12px;
        background: rgba(255, 255, 255, .09);
        color: #f8fafd;
        font-size: 12px;
        cursor: pointer;
        transition: background .14s ease, border-color .14s ease, transform .14s ease;
      }
      button:hover { background: rgba(255, 255, 255, .16); }
      button:active { transform: scale(.97); }
      button:focus-visible { outline: 2px solid #a8c7fa; outline-offset: 2px; }
      button:disabled { opacity: .62; cursor: wait; }
      .header button {
        min-height: 36px;
        padding: 0 12px;
      }
      .header .record {
        border-color: rgba(168, 199, 250, .56);
        background: rgba(168, 199, 250, .13);
        color: #c2e7ff;
      }
      .header .record.is-paused {
        border-color: rgba(242, 139, 130, .58);
        background: rgba(242, 139, 130, .12);
        color: #f2b8b5;
      }
      .header .minimize {
        width: 36px;
        padding: 0;
        border-radius: 50%;
      }
      .header .minimize svg { display: block; margin: auto; }
      .language-bar {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 11px 14px 12px 18px;
        border-bottom: 1px solid rgba(255, 255, 255, .1);
        background: rgba(0, 0, 0, .08);
      }
      .language-copy { min-width: 0; flex: 1; }
      .language-title {
        color: rgba(248, 250, 253, .92);
        font-size: 12px;
        font-weight: 650;
      }
      .language-status {
        margin-top: 2px;
        overflow: hidden;
        color: rgba(232, 234, 237, .58);
        font-size: 10px;
        line-height: 1.3;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .language-options {
        flex: none;
        display: flex;
        gap: 3px;
        padding: 3px;
        border: 1px solid rgba(255, 255, 255, .12);
        border-radius: 13px;
        background: rgba(7, 9, 12, .28);
        box-shadow: inset 0 1px 2px rgba(0, 0, 0, .18);
      }
      .language-option {
        min-height: 32px;
        padding: 0 11px;
        border: 0;
        border-radius: 9px;
        background: transparent;
        color: rgba(248, 250, 253, .78);
        font-size: 11px;
        font-weight: 650;
      }
      .language-option.is-selected {
        background: #a8c7fa;
        color: #062e6f;
        box-shadow: 0 2px 8px rgba(0, 0, 0, .24), inset 0 1px 0 rgba(255, 255, 255, .4);
      }
      .entries {
        flex: 1;
        overflow-y: auto;
        padding: 4px 16px 14px;
        overscroll-behavior: contain;
        scrollbar-color: rgba(255, 255, 255, .25) transparent;
        scrollbar-width: thin;
      }
      .entry {
        padding: 13px 2px;
        border-bottom: 1px solid rgba(255, 255, 255, .09);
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
        color: #a8c7fa;
        font-size: 12.5px;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .entry-meta time {
        flex: none;
        color: rgba(232, 234, 237, .5);
        font-size: 11px;
      }
      .entry-text {
        color: rgba(248, 250, 253, .94);
        font-size: 14px;
        line-height: 1.5;
        overflow-wrap: anywhere;
      }
      .empty {
        padding: 46px 24px;
        color: rgba(232, 234, 237, .62);
        font-size: 13px;
        line-height: 1.5;
        text-align: center;
      }
      .footer {
        flex: none;
        padding: 12px 14px 13px;
        border-top: 1px solid rgba(255, 255, 255, .11);
        background: rgba(0, 0, 0, .1);
      }
      .actions {
        display: grid;
        grid-template-columns: 1fr 1fr 68px;
        gap: 6px;
      }
      .actions button { min-height: 34px; }
      .actions .primary {
        border-color: rgba(168, 199, 250, .58);
        background: #a8c7fa;
        color: #062e6f;
        font-weight: 650;
      }
      .actions .primary:hover { background: #b7d1fb; }
      .file-status {
        margin-top: 7px;
        overflow: hidden;
        color: rgba(232, 234, 237, .52);
        font-size: 11px;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      @supports not ((backdrop-filter: blur(2px)) or (-webkit-backdrop-filter: blur(2px))) {
        .panel { background: rgba(31, 33, 38, .96); }
      }
      @keyframes glass-enter {
        from { opacity: 0; transform: translateY(8px) scale(.98); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      @keyframes recording-pulse {
        0%, 50% { box-shadow: 0 0 0 2px rgba(242, 139, 130, .12); }
        80%, 100% { box-shadow: 0 0 0 6px rgba(242, 139, 130, 0); }
      }
      @media (max-width: 560px) {
        :host { right: 16px; }
        .panel { height: min(560px, calc(100vh - 112px)); border-radius: 22px; }
        .language-bar { align-items: stretch; flex-direction: column; gap: 8px; }
        .language-options { align-self: stretch; }
        .language-option { flex: 1; }
      }
      @media (prefers-reduced-motion: reduce) {
        .launcher, button { transition: none; }
        .panel, .recording-dot { animation: none; }
      }
    `;

    launcherButton = document.createElement("button");
    launcherButton.type = "button";
    launcherButton.className = "launcher";
    launcherButton.innerHTML = `
      <svg class="launcher-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="currentColor" d="M5 3.75A2.75 2.75 0 0 1 7.75 1h6.84c.73 0 1.43.29 1.94.81l1.66 1.66c.52.51.81 1.21.81 1.94v12.84A2.75 2.75 0 0 1 16.25 21h-8.5A2.75 2.75 0 0 1 5 18.25V3.75Zm2.75-.75c-.41 0-.75.34-.75.75v14.5c0 .41.34.75.75.75h8.5c.41 0 .75-.34.75-.75V6h-2.25A1.75 1.75 0 0 1 13 4.25V3H7.75Zm1.5 6.25a1 1 0 0 1 1-1h3.5a1 1 0 1 1 0 2h-3.5a1 1 0 0 1-1-1Zm0 4a1 1 0 0 1 1-1h3.5a1 1 0 1 1 0 2h-3.5a1 1 0 0 1-1-1Z"/>
      </svg>
      <span class="recording-dot" aria-hidden="true"></span>
    `;
    launcherButton.addEventListener("click", togglePanel);

    launcherCount = document.createElement("span");
    launcherCount.className = "launcher-count";
    launcherCount.hidden = true;
    launcherButton.append(launcherCount);

    panel = document.createElement("section");
    panel.className = "panel";
    panel.setAttribute("aria-label", "Google Meet 逐字稿");
    panel.setAttribute("aria-hidden", "true");

    const header = document.createElement("header");
    header.className = "header";

    const title = document.createElement("div");
    title.className = "title";
    title.append("Meet 逐字稿 ");

    countLabel = document.createElement("span");
    countLabel.className = "count";
    title.append(countLabel);

    recordButton = createButton("暫停", "record", toggleRecording);
    minimizeButton = createButton("", "minimize", togglePanel);
    minimizeButton.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="currentColor" d="M6.7 5.3a1 1 0 0 0-1.4 1.4l5.3 5.3-5.3 5.3a1 1 0 1 0 1.4 1.4l5.3-5.3 5.3 5.3a1 1 0 0 0 1.4-1.4L13.4 12l5.3-5.3a1 1 0 0 0-1.4-1.4L12 10.6 6.7 5.3Z"/>
      </svg>
    `;
    header.append(title, recordButton, minimizeButton);

    const languageBar = document.createElement("div");
    languageBar.className = "language-bar";
    const languageCopy = document.createElement("div");
    languageCopy.className = "language-copy";
    const languageTitle = document.createElement("div");
    languageTitle.className = "language-title";
    languageTitle.textContent = "字幕語言";
    languageStatus = document.createElement("div");
    languageStatus.className = "language-status";
    languageStatus.textContent = "快速同步 Meet 原生 CC";
    languageCopy.append(languageTitle, languageStatus);

    const languageOptions = document.createElement("div");
    languageOptions.className = "language-options";
    languageOptions.setAttribute("role", "group");
    languageOptions.setAttribute("aria-label", "快速選擇 Meet 字幕語言");
    for (const [code, language] of Object.entries(QUICK_LANGUAGES)) {
      const button = createButton(language.label, "language-option", () =>
        chooseQuickLanguage(code)
      );
      button.setAttribute("aria-pressed", "false");
      button.dataset.language = code;
      languageButtons.set(code, button);
      languageOptions.append(button);
    }
    languageBar.append(languageCopy, languageOptions);

    entryList = document.createElement("main");
    entryList.className = "entries";

    const footer = document.createElement("footer");
    footer.className = "footer";
    const actions = document.createElement("div");
    actions.className = "actions";
    actions.append(
      createButton("選擇即時檔案", "primary", selectLiveFile),
      createButton("另存副本", "", downloadCopy),
      createButton("移到歷史", "", () => archiveTranscript())
    );

    fileStatus = document.createElement("div");
    fileStatus.className = "file-status";
    footer.append(actions, fileStatus);
    panel.append(header, languageBar, entryList, footer);
    shadow.append(style, launcherButton, panel);
    document.documentElement.append(host);
    window.addEventListener("resize", scheduleLayout, { passive: true });
    scheduleLayout();
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "GET_TRANSCRIBER_STATE") {
      sendResponse({
        ok: true,
        entries: entries.size,
        isRecording,
        isMinimized,
        hasLiveFile: Boolean(fileHandle),
        persistenceError,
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
        persistenceError,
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
    document.addEventListener("click", handleLeaveMeeting, true);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[transcriptId]?.oldValue || changes[transcriptId].newValue) {
        return;
      }
      if (!isArchiving && lastCaptionAt && lastCaptionAt + TRANSCRIPT_RETENTION_MS <= Date.now()) {
        resetTranscript();
        renderEntries();
      }
    });

    const observer = new MutationObserver(() => {
      scanCaptions();
      scheduleLayout();
      syncLanguageFromMeetSettings();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    scanCaptions();
    syncLanguageFromMeetSettings();
    console.info("[meet-transcriber] watching captions without a local server");
  }

  initialize().catch((error) => {
    console.error("[meet-transcriber] failed to initialize", error);
  });
})();
