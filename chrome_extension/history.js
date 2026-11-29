const list = document.getElementById("transcripts");
const status = document.getElementById("status");
const preview = document.getElementById("preview");
const download = document.getElementById("download");
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
let selectedId = null;
let expiryTimer;
let listRequest = 0;

async function readTranscriptFile(id) {
  const stored = await chrome.storage.local.get(id);
  return historyTranscriptFile(stored[id]);
}

async function showPreview(id) {
  selectedId = id;
  for (const button of list.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.id === id));
  }
  download.disabled = true;
  preview.textContent = "正在讀取預覽…";
  try {
    const result = await readTranscriptFile(id);
    if (selectedId !== id) return;
    preview.textContent = result.markdown;
    download.disabled = false;
  } catch (error) {
    if (selectedId === id) preview.textContent = error.message;
  }
}

async function refreshHistory() {
  const requestId = ++listRequest;
  try {
    const { history } = collectTranscriptHistory(await chrome.storage.local.get(null));
    if (requestId !== listRequest) return;
    const items = history.map((transcript) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      const title = document.createElement("span");
      const metadata = document.createElement("span");
      const expiry = document.createElement("span");
      title.textContent = transcript.room || "先前的逐字稿";
      metadata.textContent = dateFormat.format(new Date(transcript.startedAt)) + " · " + transcript.count + " 則";
      expiry.textContent = "保留至 " + dateFormat.format(transcript.expiresAt);
      metadata.className = expiry.className = "meta";
      button.dataset.id = transcript.id;
      button.setAttribute("aria-pressed", String(selectedId === transcript.id));
      button.append(title, metadata, expiry);
      button.addEventListener("click", () => showPreview(transcript.id));
      item.append(button);
      return item;
    });
    list.replaceChildren(...items);
    status.textContent = history.length ? "共 " + history.length + " 筆逐字稿" : "最近七天沒有逐字稿。";

    if (selectedId && !history.some((entry) => entry.id === selectedId)) {
      selectedId = null;
      preview.textContent = "這筆逐字稿已到期。";
      download.disabled = true;
    }
    window.clearTimeout(expiryTimer);
    if (history.length) {
      const earliestExpiry = Math.min(...history.map((entry) => entry.expiresAt));
      expiryTimer = window.setTimeout(refreshHistory, Math.max(0, earliestExpiry - Date.now()));
    }
  } catch (error) {
    if (requestId === listRequest) status.textContent = "無法讀取本機逐字稿：" + error.message;
  }
}

download.addEventListener("click", async () => {
  const id = selectedId;
  if (!id) return;
  download.disabled = true;
  try {
    const { markdown, filename } = await readTranscriptFile(id);
    await downloadTranscript(markdown, filename);
  } catch (error) {
    if (id === selectedId) status.textContent = error.message;
  } finally {
    if (id === selectedId) download.disabled = false;
  }
});

window.addEventListener("focus", refreshHistory);
void refreshHistory();
