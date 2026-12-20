// background.js - ChatArchivist Pro v5.0 Service Worker
// Handles reliable background downloads (transcripts + attachments) and OpenRouter summarization

chrome.runtime.onInstalled.addListener(() => {
  console.log("ChatArchivist Pro v5.0 installed and ready.");
});

function sanitizePathSegment(name, fallback = "ChatArchivist") {
  const cleaned = String(name || "")
    .replace(/[\\:*?"<>|]/g, "_")
    .replace(/\.\.+/g, "_")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback;
}

function textToDataUrl(text, mimeType = "text/markdown;charset=utf-8") {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

function downloadUrl(url, filename) {
  return new Promise((resolve) => {
    chrome.downloads.download(
      {
        url,
        filename,
        saveAs: false,
        conflictAction: "uniquify"
      },
      (downloadId) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, filename, error: chrome.runtime.lastError.message });
        } else {
          resolve({ ok: true, filename, downloadId });
        }
      }
    );
  });
}

async function getSaveDirectory() {
  const res = await chrome.storage.local.get(["save_directory"]);
  const raw = (res.save_directory || "ChatArchivist").trim();
  const parts = raw
    .split(/[\\/]+/)
    .map((p) => sanitizePathSegment(p, ""))
    .filter(Boolean);
  return parts.length > 0 ? parts.join("/") : "ChatArchivist";
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "exportTranscript") {
    (async () => {
      try {
        const baseDir = await getSaveDirectory();
        const folderName = request.folderName
          ? sanitizePathSegment(request.folderName, "chat_export")
          : "";
        const targetPrefix = folderName ? `${baseDir}/${folderName}` : baseDir;

        const safeFileName = sanitizePathSegment(request.filename, "transcript.md");
        const mimeType =
          request.format === "md"
            ? "text/markdown;charset=utf-8"
            : "text/plain;charset=utf-8";

        const mainDataUrl = textToDataUrl(request.content || "", mimeType);
        const mainResult = await downloadUrl(mainDataUrl, `${targetPrefix}/${safeFileName}`);

        let attachmentsDownloaded = 0;
        const attachmentErrors = [];

        if (Array.isArray(request.attachments) && request.attachments.length > 0) {
          for (const att of request.attachments) {
            if (!att || !att.downloadUrl || !att.localPath) continue;
            const safeRelPath = att.localPath
              .split("/")
              .map((seg) => sanitizePathSegment(seg, "file"))
              .join("/");
            const dlRes = await downloadUrl(att.downloadUrl, `${targetPrefix}/${safeRelPath}`);
            if (dlRes.ok) {
              attachmentsDownloaded++;
            } else {
              attachmentErrors.push(`${safeRelPath}: ${dlRes.error}`);
            }
          }
        }

        sendResponse({
          ok: mainResult.ok,
          error: mainResult.error || null,
          savedPath: `${targetPrefix}/${safeFileName}`,
          attachmentsDownloaded,
          attachmentErrors
        });
      } catch (err) {
        sendResponse({ ok: false, error: err.message || String(err) });
      }
    })();
    return true;
  }

  if (request.action === "summarizeTranscript") {
    (async () => {
      try {
        const baseDir = await getSaveDirectory();
        const folderName = request.folderName
          ? sanitizePathSegment(request.folderName, "")
          : "";
        const targetPrefix = folderName ? `${baseDir}/${folderName}` : baseDir;

        const prompt =
          "Summarize this AI chat transcript into a dense, structured, professional brief. Preserve software instructions, context, and key parameters:\n\n" +
          (request.text || "");

        const response = await fetch("https://api.openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${(request.apiKey || "").trim()}`,
            "Content-Type": "application/json",
            "HTTP-Referer": "https://github.com/inshalstratrum/ChatArchivist-Pro",
            "X-Title": "ChatArchivist Pro"
          },
          body: JSON.stringify({
            model: request.model || "google/gemini-2.0-flash-exp:free",
            messages: [{ role: "user", content: prompt }]
          })
        });

        const json = await response.json();
        const summaryText = json.choices?.[0]?.message?.content;
        if (!summaryText) {
          sendResponse({
            ok: false,
            error: json.error?.message || "Invalid response from OpenRouter."
          });
          return;
        }

        const safeSummaryName = sanitizePathSegment(
          `SUMMARY - ${request.baseName || "chat"}.md`,
          "SUMMARY.md"
        );
        const dlRes = await downloadUrl(
          textToDataUrl(summaryText, "text/markdown;charset=utf-8"),
          `${targetPrefix}/${safeSummaryName}`
        );

        sendResponse({ ok: dlRes.ok, error: dlRes.error || null });
      } catch (err) {
        sendResponse({ ok: false, error: err.message || String(err) });
      }
    })();
    return true;
  }
});
