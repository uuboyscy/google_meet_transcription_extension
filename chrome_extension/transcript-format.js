const TRANSCRIPT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function formatTranscriptTime(value) {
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

function formatTranscriptMarkdown({ startedAt, updatedAt, entries }) {
  const lines = [
    "# Google Meet Transcription",
    "",
    "Started: `" + startedAt + "`",
    "Updated: `" + updatedAt + "`",
    "",
    "## Transcript",
    "",
  ];

  for (const entry of entries) {
    lines.push("### [" + formatTranscriptTime(entry.capturedAt) + "] " + entry.speaker);
    lines.push("", entry.text, "");
  }

  return lines.join("\n").trimEnd() + "\n";
}

