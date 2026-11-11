const statusElement = document.getElementById("status");
const pageHintElement = document.getElementById("pageHint");
const togglePanelButton = document.getElementById("togglePanel");
const toggleRecordingButton = document.getElementById("toggleRecording");
const downloadButton = document.getElementById("download");
const historyButton = document.getElementById("history");

let meetTab = null;

function setControlsEnabled(enabled) {
  togglePanelButton.disabled = !enabled;
  toggleRecordingButton.disabled = !enabled;
  downloadButton.disabled = !enabled;
}

async function sendToMeet(type) {
  if (!meetTab?.id) {
    return null;
  }

  try {
    return await chrome.tabs.sendMessage(meetTab.id, { type });
  } catch {
    statusElement.textContent =
      "擴充套件尚未載入此分頁。重新整理 Google Meet 後再試一次。";
    return null;
  }
}

function showState(state) {
  statusElement.textContent =
    `${state.isRecording ? "正在擷取" : "已暫停"}，共 ${state.entries} 則字幕。` +
    (state.persistenceError ? " " + state.persistenceError :
      state.hasLiveFile ? " 已連接即時檔案。" : " 內容自動保存在瀏覽器七天。");
  toggleRecordingButton.textContent = state.isRecording ? "暫停擷取" : "繼續擷取";
}

async function initialize() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url?.startsWith("https://meet.google.com/")) {
    pageHintElement.textContent = "在 Google Meet 分頁可以擷取字幕。";
    statusElement.textContent = "逐字稿只會在 meet.google.com 上執行。";
    setControlsEnabled(false);
    return;
  }

  meetTab = tab;
  pageHintElement.textContent = "逐字稿直接顯示在 Meet 頁面右下角。";
  setControlsEnabled(true);
  const state = await sendToMeet("GET_TRANSCRIBER_STATE");
  if (state?.ok) {
    showState(state);
  }
}

togglePanelButton.addEventListener("click", async () => {
  await sendToMeet("TOGGLE_TRANSCRIBER_PANEL");
  window.close();
});

toggleRecordingButton.addEventListener("click", async () => {
  const state = await sendToMeet("TOGGLE_TRANSCRIBER_RECORDING");
  if (state?.ok) {
    showState(state);
  }
});

downloadButton.addEventListener("click", async () => {
  await sendToMeet("DOWNLOAD_TRANSCRIPT_FROM_PAGE");
});

historyButton.addEventListener("click", async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL("history.html") });
  window.close();
});

setControlsEnabled(false);
initialize();
