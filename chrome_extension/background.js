chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "DOWNLOAD_TRANSCRIPT") {
    return;
  }

  const url = `data:text/markdown;charset=utf-8,${encodeURIComponent(
    message.markdown || ""
  )}`;

  chrome.downloads
    .download({
      url,
      filename: message.filename || "meet-transcription.md",
      saveAs: true,
    })
    .then((downloadId) => sendResponse({ ok: true, downloadId }))
    .catch((error) => sendResponse({ ok: false, error: error.message }));

  return true;
});
