const LEGACY_KEY = "meetTranscriberSession";
const RECORD_PREFIX = "meetTranscriberRecord:";

function timestamp(value) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function lastCaptionTime(record) {
  return record.entries.reduce(
    (latest, entry) => Math.max(latest, timestamp(entry?.capturedAt)),
    0
  ) || timestamp(record.startedAt);
}

function isTranscriptKey(key) {
  return typeof key === "string" && (key === LEGACY_KEY || key.startsWith(RECORD_PREFIX));
}

function expiresAt(record) {
  return lastCaptionTime(record) + TRANSCRIPT_RETENTION_MS;
}

function collectTranscriptHistory(stored, now = Date.now()) {
  const expired = [];
  const history = [];
  for (const [key, record] of Object.entries(stored)) {
    if (!isTranscriptKey(key) || !Array.isArray(record?.entries)) continue;
    const expiry = expiresAt(record);
    if (expiry <= now) {
      expired.push(key);
    } else if (record.entries.length) {
      history.push({
        id: key,
        room: record.room || null,
        startedAt: timestamp(record.startedAt) || lastCaptionTime(record),
        updatedAt: lastCaptionTime(record),
        expiresAt: expiry,
        count: record.entries.length,
      });
    }
  }
  return { expired, history: history.sort((a, b) => b.updatedAt - a.updatedAt) };
}

async function downloadTranscript(markdown, filename) {
  const downloadId = await chrome.downloads.download({
    url: "data:text/markdown;charset=utf-8," + encodeURIComponent(markdown),
    filename,
    saveAs: true,
  });
  return { downloadId };
}

function historyTranscriptFile(record) {
  if (!record?.entries?.length || expiresAt(record) <= Date.now()) {
    throw new Error("找不到逐字稿，可能已到期。");
  }
  const updatedAt = new Date(lastCaptionTime(record)).toISOString();
  const room = typeof record.room === "string" ? record.room.replace(/[^a-z0-9-]/gi, "-") : "";
  return {
    markdown: formatTranscriptMarkdown({
      ...record,
      entries: record.entries.filter((entry) => entry?.text),
      updatedAt,
    }),
    filename: "meet-transcription-" + (room ? room + "-" : "") +
      updatedAt.replace(/[:.]/g, "-") + ".md",
  };
}
