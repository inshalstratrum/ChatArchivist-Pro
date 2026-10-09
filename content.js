// content.js - ChatArchivist Pro Content Script
let messageBuffer = [];
let observer = null;
let isRecording = false;

// Generate Session ID (e.g., S-4A2F) so grouped files match
const sessionId = "S-" + Math.random().toString(36).substr(2, 4).toUpperCase();

// 1. Initialize State and Load Memory
chrome.storage.local.get(['chat_backup', 'is_recording'], (res) => {
  if (res.chat_backup) messageBuffer = res.chat_backup;
  isRecording = res.is_recording ?? false;
  if (isRecording) startObserver();
});

// 2. Listen for Popup Commands
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'toggleSession') {
    isRecording = request.state;
    chrome.storage.local.set({ is_recording: isRecording });
    if (isRecording) startObserver(); else stopObserver();
    sendResponse({ status: 'ok' });
  } 
  else if (request.action === 'clearBuffer') {
    messageBuffer = [];
    chrome.storage.local.set({ chat_backup: [] });
    sendResponse({ status: 'cleared' });
  } 
  else if (request.action === 'getBuffer') {
    if (isRecording) scrapeMessages();
    const fixedName = getFixedName();
    sendResponse({ 
      data: messageBuffer,
      filename: `${fixedName}_${sessionId}`
    });
  }
  return true;
});

function startObserver() {
  if (observer) return;
  scrapeMessages(); // Initial scrape
  observer = new MutationObserver((mutations) => {
    let hasAddedNodes = false;
    for (const m of mutations) {
      if (m.addedNodes.length > 0) {
        hasAddedNodes = true;
        break;
      }
    }
    if (hasAddedNodes) setTimeout(scrapeMessages, 600);
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

function stopObserver() {
  if (observer) observer.disconnect();
  observer = null;
}

function scrapeMessages() {
  const url = window.location.hostname;
  const now = new Date();

  // 1. Google AI Studio
  if (url.includes('aistudio')) {
    const turns = document.querySelectorAll('ms-chat-chunk, ms-prompt-chunk, .chat-turn, .chat-container .turn');
    if (turns.length > 0) {
      turns.forEach(chunk => {
        const isUser = chunk.querySelector('.user-query, .turn-user, [data-role="user"]') || chunk.classList.contains('user');
        const textElem = chunk.querySelector('.text-chunk, .chat-text, markdown-view') || chunk;
        const text = textElem.innerText?.trim();
        if (text && text.length > 1) {
          processMessage(isUser ? "User" : "AI Assistant", text, now);
        }
      });
    } else {
      // Fallback selector for alternative AI Studio layouts
      document.querySelectorAll('[role="listitem"], .turn-content').forEach(chunk => {
        const text = chunk.innerText?.trim();
        if (text && text.length > 1) {
          const isUser = chunk.querySelector('.user') || chunk.innerText.startsWith("User:");
          processMessage(isUser ? "User" : "AI Assistant", text, now);
        }
      });
    }
  }
  // 2. Google Gemini
  else if (url.includes('gemini')) {
    document.querySelectorAll('message-content, [data-message-author-role], .user-query, .model-response').forEach(msg => {
      const text = msg.innerText?.trim();
      if (!text || text.length < 2) return;
      
      let sender = "Gemini";
      if (msg.getAttribute('data-message-author-role') === 'user' || msg.classList.contains('user-query')) {
        sender = "User";
      }
      processMessage(sender, text, now);
    });
  }
  // 3. ChatGPT
  else if (url.includes('chatgpt')) {
    document.querySelectorAll('article').forEach(art => {
      const isUser = art.querySelector('[data-message-author-role="user"]');
      const isAssistant = art.querySelector('[data-message-author-role="assistant"]');
      if (isUser) {
        const text = isUser.innerText?.trim();
        if (text) processMessage("User", text, now);
      } else if (isAssistant) {
        const text = isAssistant.innerText?.trim();
        if (text) processMessage("ChatGPT", text, now);
      }
    });
  }
  // 4. Claude
  else if (url.includes('claude')) {
    document.querySelectorAll('.font-claude-message, [data-testid="user-message"]').forEach(elem => {
      const isUser = elem.getAttribute('data-testid') === 'user-message';
      const text = elem.innerText?.trim();
      if (text) processMessage(isUser ? "User" : "Claude", text, now);
    });
  }
  
  // Auto-save silently to background memory
  chrome.storage.local.set({ chat_backup: messageBuffer });
}

function processMessage(sender, text, dateObj) {
  // Prevent duplicate text grabs
  const exists = messageBuffer.some(m => m.text === text && m.sender === sender);
  
  if (!exists) {
    messageBuffer.push({
      sender: sender,
      text: text,
      timeMs: dateObj.getTime(),
      timestampStr: dateObj.toTimeString().split(' ')[0], // HH:MM:SS
      dateStr: dateObj.toLocaleDateString()
    });
  }
}

// Generate sensible, clean filename from context
function getFixedName() {
  const url = window.location.hostname;
  let rawTitle = "";

  if (url.includes('aistudio')) {
    rawTitle = document.querySelector('h1, .prompt-title, .app-title')?.innerText || "ai_studio_chat";
  } else if (url.includes('gemini')) {
    rawTitle = document.title.replace(/\s*-\s*Gemini/i, '').trim() || "gemini_chat";
  } else if (url.includes('chatgpt')) {
    rawTitle = document.title.replace(/\s*-\s*ChatGPT/i, '').trim() || "chatgpt_chat";
  } else if (url.includes('claude')) {
    rawTitle = document.title.replace(/\s*-\s*Claude/i, '').trim() || "claude_chat";
  } else {
    rawTitle = document.title || "chat_archive";
  }

  // Clean filename of invalid filesystem characters
  const cleanTitle = rawTitle.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();
  return cleanTitle || "chat_archive";
}