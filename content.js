// content.js - ChatArchivist Pro v5.0 Content Script
// Supports full top-to-bottom ChatGPT capture (API-first + DOM auto-scroll fallback),
// clean HTML-to-Markdown conversion, attached image/document extraction, and
// per-conversation scoped storage across ChatGPT, Gemini, Google AI Studio, and Claude.

let messageBuffer = [];
let messageMap = new Map();
let observer = null;
let scrapeDebounceTimer = null;
let isRecording = false;
let maxBufferSize = 5000;
let activeStorageKey = getStorageKey();

const sessionId = "S-" + Math.random().toString(36).substring(2, 6).toUpperCase();

function getConversationIdFromUrl() {
  const path = window.location.pathname || "";
  const chatgptMatch = path.match(/\/c\/([a-zA-Z0-9-]+)/);
  if (chatgptMatch) return chatgptMatch[1];
  const shareMatch = path.match(/\/share\/([a-zA-Z0-9-]+)/);
  if (shareMatch) return `share_${shareMatch[1]}`;
  return path.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "root";
}

function getStorageKey() {
  const host = (window.location.hostname || "chat").replace(/[^a-zA-Z0-9_-]/g, "_");
  return `chat_backup_${host}_${getConversationIdFromUrl()}`;
}

function isChatGPTHost() {
  const host = window.location.hostname || "";
  return host.includes("chatgpt.com") || host.includes("chat.openai.com");
}

function syncBufferArrayFromMap() {
  let arr = Array.from(messageMap.values());
  if (arr.length > maxBufferSize) {
    arr = arr.slice(arr.length - maxBufferSize);
    messageMap = new Map(arr.map((m) => [m.id, m]));
  }
  messageBuffer = arr;
}

function loadCurrentConversationState() {
  activeStorageKey = getStorageKey();
  chrome.storage.local.get([activeStorageKey, "is_recording", "max_buffer_size"], (res) => {
    maxBufferSize = parseInt(res.max_buffer_size, 10) || 5000;
    const saved = Array.isArray(res[activeStorageKey]) ? res[activeStorageKey] : [];
    messageBuffer = saved;
    messageMap = new Map(
      saved.map((m, idx) => [m.id || `legacy_${idx}`, { ...m, id: m.id || `legacy_${idx}` }])
    );
    isRecording = res.is_recording ?? false;
    if (isRecording) startObserver();
  });
}

loadCurrentConversationState();

// Handle SPA navigation between different chats
let lastKnownHref = window.location.href;
setInterval(() => {
  if (window.location.href !== lastKnownHref) {
    lastKnownHref = window.location.href;
    const nextKey = getStorageKey();
    if (nextKey !== activeStorageKey) {
      messageBuffer = [];
      messageMap = new Map();
      loadCurrentConversationState();
    }
  }
}, 1000);

// ---------------------------------------------------------
// POPUP MESSAGE HANDLER
// ---------------------------------------------------------
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "toggleSession") {
    isRecording = Boolean(request.state);
    chrome.storage.local.set({ is_recording: isRecording });
    if (isRecording) startObserver();
    else stopObserver();
    sendResponse({ status: "ok" });
    return true;
  }

  if (request.action === "clearBuffer") {
    activeStorageKey = getStorageKey();
    messageBuffer = [];
    messageMap = new Map();
    chrome.storage.local.set({ [activeStorageKey]: [], chat_backup: [] });
    sendResponse({ status: "cleared" });
    return true;
  }

  if (request.action === "getBuffer") {
    activeStorageKey = getStorageKey();
    scrapeMessages();
    const fixedName = getFixedName();
    sendResponse({
      data: messageBuffer,
      title: fixedName,
      filename: `${fixedName}_${sessionId}`,
      sourceUrl: window.location.href
    });
    return true;
  }

  if (request.action === "captureFullChat") {
    (async () => {
      try {
        activeStorageKey = getStorageKey();
        const includeAttachments = request.includeAttachments !== false;
        const result = await captureCompleteConversation(includeAttachments);
        sendResponse({
          ok: true,
          data: result.messages,
          title: result.title || getFixedName(),
          filename: `${sanitizeTitle(result.title || getFixedName())}_${sessionId}`,
          sourceUrl: window.location.href,
          captureMethod: result.method
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err.message || String(err)
        });
      }
    })();
    return true;
  }

  return true;
});

// ---------------------------------------------------------
// OBSERVER (DEBOUNCED, IN-PLACE UPDATES)
// ---------------------------------------------------------
function startObserver() {
  if (observer) return;
  scrapeMessages();
  observer = new MutationObserver((mutations) => {
    let hasRelevantChange = false;
    for (const m of mutations) {
      if (m.addedNodes.length > 0 || m.type === "characterData") {
        hasRelevantChange = true;
        break;
      }
    }
    if (hasRelevantChange) {
      clearTimeout(scrapeDebounceTimer);
      scrapeDebounceTimer = setTimeout(scrapeMessages, 700);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

function stopObserver() {
  if (observer) observer.disconnect();
  observer = null;
  clearTimeout(scrapeDebounceTimer);
}

// ---------------------------------------------------------
// FULL TOP-TO-BOTTOM CAPTURE PIPELINE
// ---------------------------------------------------------
async function captureCompleteConversation(includeAttachments = true) {
  if (isChatGPTHost()) {
    // Primary: ChatGPT authenticated conversation API (exact Markdown + full history + attachments)
    const apiResult = await captureChatGPTViaAPI(includeAttachments);
    if (apiResult && apiResult.messages.length > 0) {
      replaceBuffer(apiResult.messages);
      return apiResult;
    }

    // Fallback: Auto-scroll entire ChatGPT thread + DOM HTML-to-Markdown
    const domMessages = await captureChatGPTViaDOM(includeAttachments);
    if (domMessages.length > 0) {
      replaceBuffer(domMessages);
      return {
        title: getFixedName(),
        messages: domMessages,
        method: "chatgpt-dom-scroll"
      };
    }
  }

  // Other supported platforms (Gemini, Google AI Studio, Claude)
  scrapeMessages();
  return {
    title: getFixedName(),
    messages: messageBuffer,
    method: "dom-scrape"
  };
}

function replaceBuffer(messages) {
  messageMap = new Map();
  messages.forEach((m, idx) => {
    const id = m.id || `turn_${idx}`;
    messageMap.set(id, { ...m, id });
  });
  syncBufferArrayFromMap();
  chrome.storage.local.set({ [activeStorageKey]: messageBuffer });
}

// ---------------------------------------------------------
// CHATGPT STRATEGY 1: DIRECT SESSION API (COMPLETE THREAD)
// ---------------------------------------------------------
async function getChatGPTAccessToken() {
  try {
    const resp = await fetch("/api/auth/session", { credentials: "include" });
    if (!resp.ok) return null;
    const json = await resp.json();
    return json?.accessToken || null;
  } catch {
    return null;
  }
}

async function resolveChatGPTFileUrl(fileId, conversationId, accessToken) {
  if (!fileId || !accessToken) return null;
  const headers = { Authorization: `Bearer ${accessToken}` };

  const endpoints = [
    `/backend-api/files/${encodeURIComponent(fileId)}/download`,
    `/backend-api/files/download/${encodeURIComponent(fileId)}?conversation_id=${encodeURIComponent(conversationId)}&inline=false`
  ];

  for (const ep of endpoints) {
    try {
      const r = await fetch(ep, { credentials: "include", headers });
      if (!r.ok) continue;
      const data = await r.json();
      if (data?.download_url) return data.download_url;
    } catch {
      // Try next endpoint
    }
  }
  return null;
}

function extractFileIdFromPointer(pointer) {
  if (!pointer || typeof pointer !== "string") return null;
  const match = pointer.match(/(?:file-service:\/\/|sediment:\/\/)?(file[-_][a-zA-Z0-9]+)/);
  return match ? match[1] : null;
}

function inferExtensionFromMime(mimeType, isImage = false) {
  const map = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "application/pdf": ".pdf",
    "text/plain": ".txt",
    "text/markdown": ".md",
    "text/csv": ".csv",
    "application/json": ".json",
    "application/zip": ".zip",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx"
  };
  if (mimeType && map[mimeType.toLowerCase()]) return map[mimeType.toLowerCase()];
  return isImage ? ".png" : "";
}

async function captureChatGPTViaAPI(includeAttachments = true) {
  const match = (window.location.pathname || "").match(/\/c\/([a-zA-Z0-9-]+)/);
  if (!match) return null;
  const conversationId = match[1];

  const accessToken = await getChatGPTAccessToken();
  if (!accessToken) return null;

  let convData = null;
  try {
    const resp = await fetch(`/backend-api/conversation/${encodeURIComponent(conversationId)}`, {
      credentials: "include",
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!resp.ok) return null;
    convData = await resp.json();
  } catch {
    return null;
  }

  const mapping = convData?.mapping;
  if (!mapping || typeof mapping !== "object") return null;

  // Walk active branch from current_node back to root, then reverse
  let nodeId = convData.current_node;
  if (!nodeId || !mapping[nodeId]) {
    const ids = Object.keys(mapping);
    nodeId = ids[ids.length - 1];
  }

  const orderedNodes = [];
  const visited = new Set();
  while (nodeId && mapping[nodeId] && !visited.has(nodeId)) {
    visited.add(nodeId);
    orderedNodes.push(mapping[nodeId]);
    nodeId = mapping[nodeId].parent;
  }
  orderedNodes.reverse();

  const messages = [];
  let attachmentCounter = 0;

  for (const node of orderedNodes) {
    const msg = node?.message;
    if (!msg) continue;

    const role = msg.author?.role;
    if (role !== "user" && role !== "assistant" && role !== "tool") continue;
    if (msg.metadata?.is_visually_hidden_from_conversation) continue;

    const content = msg.content || {};
    const contentType = content.content_type || "text";

    // Skip internal non-visible system/model-set-context records
    if (contentType === "user_editable_context" || contentType === "model_editable_context") {
      continue;
    }

    const textPieces = [];
    const rawAttachments = [];
    const seenFileIds = new Set();

    // 1. Metadata attachments (uploaded docs, PDFs, images, code files)
    if (Array.isArray(msg.metadata?.attachments)) {
      for (const att of msg.metadata.attachments) {
        const fid = att.id || null;
        if (fid) seenFileIds.add(fid);
        const mime = att.mimeType || att.mime_type || "";
        const isImg = mime.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(att.name || "");
        rawAttachments.push({
          fileId: fid,
          filename: att.name || `attachment_${++attachmentCounter}${inferExtensionFromMime(mime, isImg)}`,
          mimeType: mime,
          isImage: isImg
        });
      }
    }

    // 2. Content parts (text + multimodal image pointers)
    if (Array.isArray(content.parts)) {
      for (const part of content.parts) {
        if (typeof part === "string") {
          const trimmed = part.trim();
          if (trimmed) textPieces.push(trimmed);
        } else if (part && typeof part === "object") {
          if (part.text && typeof part.text === "string") {
            textPieces.push(part.text.trim());
          }
          if (part.content_type === "image_asset_pointer" || part.asset_pointer) {
            const fid = extractFileIdFromPointer(part.asset_pointer);
            if (!fid || !seenFileIds.has(fid)) {
              if (fid) seenFileIds.add(fid);
              const name =
                part.metadata?.dalle?.prompt
                  ? `generated_image_${++attachmentCounter}.png`
                  : `image_${++attachmentCounter}.png`;
              rawAttachments.push({
                fileId: fid,
                filename: name,
                mimeType: "image/png",
                isImage: true
              });
            }
          }
        }
      }
    } else if (typeof content.text === "string" && content.text.trim()) {
      if (contentType === "code") {
        const lang = content.language && content.language !== "unknown" ? content.language : "";
        textPieces.push(`\`\`\`${lang}\n${content.text.trim()}\n\`\`\``);
      } else {
        textPieces.push(content.text.trim());
      }
    }

    // Skip empty tool turns unless they generated an image/attachment
    if (role === "tool" && rawAttachments.length === 0) continue;

    const finalText = textPieces.join("\n\n").trim();
    if (!finalText && rawAttachments.length === 0) continue;

    // Resolve downloadable URLs for attachments
    const resolvedAttachments = [];
    for (const att of rawAttachments) {
      let downloadUrl = null;
      if (includeAttachments && att.fileId) {
        downloadUrl = await resolveChatGPTFileUrl(att.fileId, conversationId, accessToken);
      }
      resolvedAttachments.push({
        id: att.fileId || `att_${messages.length}_${resolvedAttachments.length}`,
        filename: att.filename,
        mimeType: att.mimeType,
        isImage: att.isImage,
        downloadUrl
      });
    }

    const timeMs = msg.create_time ? Math.round(msg.create_time * 1000) : Date.now();
    const dateObj = new Date(timeMs);
    const senderLabel = role === "user" ? "User" : "ChatGPT";

    // Merge consecutive tool-generated images into the preceding assistant turn if applicable
    if (role === "tool" && messages.length > 0 && messages[messages.length - 1].sender === "ChatGPT") {
      messages[messages.length - 1].attachments.push(...resolvedAttachments);
      if (finalText) {
        messages[messages.length - 1].text = [messages[messages.length - 1].text, finalText]
          .filter(Boolean)
          .join("\n\n");
      }
      continue;
    }

    messages.push({
      id: msg.id || node.id,
      sender: senderLabel,
      text: finalText,
      attachments: resolvedAttachments,
      timeMs,
      timestampStr: dateObj.toTimeString().split(" ")[0],
      dateStr: dateObj.toLocaleDateString()
    });
  }

  return {
    title: convData.title || getFixedName(),
    messages,
    method: "chatgpt-api"
  };
}

// ---------------------------------------------------------
// CHATGPT STRATEGY 2: AUTO-SCROLL + DOM HTML-TO-MARKDOWN
// ---------------------------------------------------------
function findChatGPTScrollContainer() {
  const firstArticle = document.querySelector("article");
  let el = firstArticle ? firstArticle.parentElement : document.querySelector("main");
  while (el && el !== document.body) {
    const style = window.getComputedStyle(el);
    if (
      (style.overflowY === "auto" || style.overflowY === "scroll") &&
      el.scrollHeight > el.clientHeight + 20
    ) {
      return el;
    }
    el = el.parentElement;
  }
  return document.scrollingElement || document.documentElement;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function captureChatGPTViaDOM(includeAttachments = true) {
  const scroller = findChatGPTScrollContainer();
  const captured = new Map();

  const collectVisibleTurns = () => {
    const articles = document.querySelectorAll("article");
    articles.forEach((art, idx) => {
      const parsed = parseChatGPTArticle(art, idx, includeAttachments);
      if (parsed) {
        captured.set(parsed.id, parsed);
      }
    });
  };

  // Scroll to top repeatedly until older turns stop loading
  let stableTopCount = 0;
  let prevHeight = scroller.scrollHeight;
  for (let i = 0; i < 40; i++) {
    scroller.scrollTop = 0;
    await sleep(300);
    collectVisibleTurns();
    if (scroller.scrollHeight === prevHeight) {
      stableTopCount++;
      if (stableTopCount >= 3) break;
    } else {
      stableTopCount = 0;
      prevHeight = scroller.scrollHeight;
    }
  }

  // Walk top-to-bottom so every virtualized turn renders and is collected in order
  const step = Math.max(400, Math.floor((scroller.clientHeight || 700) * 0.75));
  let pos = 0;
  for (let i = 0; i < 150; i++) {
    scroller.scrollTop = pos;
    await sleep(180);
    collectVisibleTurns();
    if (pos + scroller.clientHeight >= scroller.scrollHeight - 10) break;
    pos += step;
  }
  scroller.scrollTop = scroller.scrollHeight;
  await sleep(250);
  collectVisibleTurns();

  return Array.from(captured.values());
}

function parseChatGPTArticle(art, fallbackIdx, includeAttachments = true) {
  const roleEl = art.querySelector('[data-message-author-role="user"], [data-message-author-role="assistant"]');
  if (!roleEl) return null;

  const role = roleEl.getAttribute("data-message-author-role");
  const sender = role === "user" ? "User" : "ChatGPT";
  const turnId =
    roleEl.getAttribute("data-message-id") ||
    art.getAttribute("data-testid") ||
    `chatgpt_turn_${fallbackIdx}`;

  // Prefer the markdown container inside assistant replies, or whitespace-pre-wrap in user prompts
  const contentRoot =
    roleEl.querySelector(".markdown, .prose") ||
    roleEl.querySelector(".whitespace-pre-wrap") ||
    roleEl;

  const text = htmlToMarkdown(contentRoot).trim();
  const attachments = [];

  if (includeAttachments) {
    // Capture images inside the turn
    art.querySelectorAll("img").forEach((img, i) => {
      const src = img.getAttribute("src") || "";
      if (!src || src.startsWith("data:image/svg") || img.width <= 32) return;
      const alt = (img.getAttribute("alt") || "").trim();
      const baseName = alt && alt.length < 40 ? alt.replace(/[^a-zA-Z0-9_-]/g, "_") : `image_${i + 1}`;
      attachments.push({
        id: `${turnId}_img_${i}`,
        filename: `${baseName}.png`,
        mimeType: "image/png",
        isImage: true,
        downloadUrl: src.startsWith("http") ? src : null
      });
    });

    // Capture visible document attachment cards (e.g. PDF, DOCX, CSV, ZIP)
    const filePattern = /\b[\w\-. ]+\.(pdf|docx?|xlsx?|pptx?|csv|txt|md|zip|json|py|js|ts|html|css)\b/i;
    art.querySelectorAll("a[href], button, [data-testid*='attachment'], [data-testid*='file']").forEach((el, i) => {
      const label = (el.innerText || el.getAttribute("aria-label") || "").trim();
      const m = label.match(filePattern);
      if (m) {
        const fname = m[0].trim();
        if (!attachments.some((a) => a.filename === fname)) {
          const href = el.tagName === "A" ? el.getAttribute("href") : null;
          attachments.push({
            id: `${turnId}_doc_${i}`,
            filename: fname,
            mimeType: "",
            isImage: false,
            downloadUrl: href && href.startsWith("http") ? href : null
          });
        }
      }
    });
  }

  if (!text && attachments.length === 0) return null;

  const now = new Date();
  return {
    id: turnId,
    sender,
    text,
    attachments,
    timeMs: now.getTime(),
    timestampStr: now.toTimeString().split(" ")[0],
    dateStr: now.toLocaleDateString()
  };
}

// ---------------------------------------------------------
// CLEAN HTML-TO-MARKDOWN CONVERTER (ZERO DEPENDENCIES)
// ---------------------------------------------------------
function htmlToMarkdown(rootEl) {
  if (!rootEl) return "";
  const clone = rootEl.cloneNode(true);

  // Strip ChatGPT/UI chrome buttons & hidden elements
  clone
    .querySelectorAll(
      "button, svg, style, script, [aria-label='Copy'], [aria-label='Copy code'], [data-testid*='copy'], .sr-only"
    )
    .forEach((n) => n.remove());

  function convertNode(node, listDepth = 0) {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue || "";
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";

    const tag = node.tagName.toLowerCase();
    const childrenText = () =>
      Array.from(node.childNodes)
        .map((c) => convertNode(c, listDepth))
        .join("");

    switch (tag) {
      case "br":
        return "\n";
      case "hr":
        return "\n\n---\n\n";
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        const level = parseInt(tag[1], 10);
        return `\n\n${"#".repeat(level)} ${childrenText().trim()}\n\n`;
      }
      case "p":
        return `\n\n${childrenText().trim()}\n\n`;
      case "strong":
      case "b": {
        const t = childrenText().trim();
        return t ? `**${t}**` : "";
      }
      case "em":
      case "i": {
        const t = childrenText().trim();
        return t ? `*${t}*` : "";
      }
      case "del":
      case "s": {
        const t = childrenText().trim();
        return t ? `~~${t}~~` : "";
      }
      case "a": {
        const href = node.getAttribute("href") || "";
        const label = childrenText().trim() || href;
        return href ? `[${label}](${href})` : label;
      }
      case "code": {
        if (node.parentElement && node.parentElement.tagName.toLowerCase() === "pre") {
          return node.textContent || "";
        }
        const codeTxt = (node.textContent || "").replace(/`/g, "\\`");
        return `\`${codeTxt}\``;
      }
      case "pre": {
        const codeEl = node.querySelector("code");
        let lang = "";
        if (codeEl) {
          const langMatch = (codeEl.className || "").match(/language-([a-zA-Z0-9_+-]+)/);
          if (langMatch) lang = langMatch[1];
        }
        const rawCode = (codeEl ? codeEl.textContent : node.textContent || "").replace(/\n$/, "");
        return `\n\n\`\`\`${lang}\n${rawCode}\n\`\`\`\n\n`;
      }
      case "blockquote": {
        const inner = childrenText()
          .trim()
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n");
        return `\n\n${inner}\n\n`;
      }
      case "ul": {
        const items = Array.from(node.children)
          .filter((c) => c.tagName.toLowerCase() === "li")
          .map((li) => `${"  ".repeat(listDepth)}- ${convertNode(li, listDepth + 1).trim()}`);
        return `\n${items.join("\n")}\n`;
      }
      case "ol": {
        const items = Array.from(node.children)
          .filter((c) => c.tagName.toLowerCase() === "li")
          .map((li, i) => `${"  ".repeat(listDepth)}${i + 1}. ${convertNode(li, listDepth + 1).trim()}`);
        return `\n${items.join("\n")}\n`;
      }
      case "li":
        return childrenText().trim();
      case "table": {
        const rows = Array.from(node.querySelectorAll("tr")).map((tr) =>
          Array.from(tr.querySelectorAll("th, td")).map((cell) =>
            convertNode(cell, listDepth).replace(/\s+/g, " ").trim().replace(/\|/g, "\\|")
          )
        );
        if (rows.length === 0) return "";
        const header = `| ${rows[0].join(" | ")} |`;
        const sep = `| ${rows[0].map(() => "---").join(" | ")} |`;
        const body = rows.slice(1).map((r) => `| ${r.join(" | ")} |`).join("\n");
        return `\n\n${header}\n${sep}${body ? "\n" + body : ""}\n\n`;
      }
      case "img":
        return ""; // Handled cleanly via structured attachments array
      default:
        return childrenText();
    }
  }

  return convertNode(clone)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------------------------------------------------------
// LIVE SCRAPER (ALL PLATFORMS)
// ---------------------------------------------------------
function scrapeMessages() {
  const url = window.location.hostname || "";
  const now = new Date();

  // 1. Google AI Studio
  if (url.includes("aistudio")) {
    const turns = document.querySelectorAll("ms-chat-chunk, ms-prompt-chunk, .chat-turn, .chat-container .turn");
    if (turns.length > 0) {
      turns.forEach((chunk, idx) => {
        const isUser =
          chunk.querySelector('.user-query, .turn-user, [data-role="user"]') ||
          chunk.classList.contains("user");
        const textElem = chunk.querySelector(".text-chunk, .chat-text, markdown-view") || chunk;
        const text = htmlToMarkdown(textElem) || textElem.innerText?.trim();
        if (text && text.length > 1) {
          upsertMessage(`aistudio_${idx}`, isUser ? "User" : "AI Assistant", text, now);
        }
      });
    } else {
      document.querySelectorAll('[role="listitem"], .turn-content').forEach((chunk, idx) => {
        const text = htmlToMarkdown(chunk) || chunk.innerText?.trim();
        if (text && text.length > 1) {
          const isUser = chunk.querySelector(".user") || text.startsWith("User:");
          upsertMessage(`aistudio_fb_${idx}`, isUser ? "User" : "AI Assistant", text, now);
        }
      });
    }
  }
  // 2. Google Gemini
  else if (url.includes("gemini")) {
    document
      .querySelectorAll("message-content, [data-message-author-role], .user-query, .model-response")
      .forEach((msg, idx) => {
        const text = htmlToMarkdown(msg) || msg.innerText?.trim();
        if (!text || text.length < 2) return;
        let sender = "Gemini";
        if (msg.getAttribute("data-message-author-role") === "user" || msg.classList.contains("user-query")) {
          sender = "User";
        }
        const id = msg.getAttribute("data-message-id") || `gemini_${idx}`;
        upsertMessage(id, sender, text, now);
      });
  }
  // 3. ChatGPT (DOM live scrape)
  else if (isChatGPTHost()) {
    document.querySelectorAll("article").forEach((art, idx) => {
      const parsed = parseChatGPTArticle(art, idx, true);
      if (parsed) {
        upsertMessage(parsed.id, parsed.sender, parsed.text, now, parsed.attachments);
      }
    });
  }
  // 4. Claude
  else if (url.includes("claude")) {
    document.querySelectorAll('.font-claude-message, [data-testid="user-message"]').forEach((elem, idx) => {
      const isUser = elem.getAttribute("data-testid") === "user-message";
      const text = htmlToMarkdown(elem) || elem.innerText?.trim();
      if (text) {
        upsertMessage(`claude_${idx}`, isUser ? "User" : "Claude", text, now);
      }
    });
  }

  syncBufferArrayFromMap();
  chrome.storage.local.set({ [activeStorageKey]: messageBuffer });
}

function upsertMessage(id, sender, text, dateObj, attachments = []) {
  const existing = messageMap.get(id);
  if (existing) {
    // Update in place (fixes streaming duplicates while keeping original timestamp)
    existing.text = text;
    if (attachments && attachments.length > 0) {
      existing.attachments = attachments;
    }
    messageMap.set(id, existing);
  } else {
    messageMap.set(id, {
      id,
      sender,
      text,
      attachments: attachments || [],
      timeMs: dateObj.getTime(),
      timestampStr: dateObj.toTimeString().split(" ")[0],
      dateStr: dateObj.toLocaleDateString()
    });
  }
}

function sanitizeTitle(rawTitle) {
  const cleanTitle = String(rawTitle || "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return cleanTitle || "chat_archive";
}

function getFixedName() {
  const url = window.location.hostname || "";
  let rawTitle = "";

  if (url.includes("aistudio")) {
    rawTitle = document.querySelector("h1, .prompt-title, .app-title")?.innerText || "ai_studio_chat";
  } else if (url.includes("gemini")) {
    rawTitle = document.title.replace(/\s*-\s*Gemini/i, "").trim() || "gemini_chat";
  } else if (isChatGPTHost()) {
    rawTitle = document.title.replace(/\s*[-|]\s*ChatGPT/i, "").trim() || "chatgpt_chat";
  } else if (url.includes("claude")) {
    rawTitle = document.title.replace(/\s*-\s*Claude/i, "").trim() || "claude_chat";
  } else {
    rawTitle = document.title || "chat_archive";
  }

  return sanitizeTitle(rawTitle);
}
