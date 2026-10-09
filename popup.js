// popup.js - ChatArchivist Pro UI Controller
document.addEventListener('DOMContentLoaded', async () => {
  const els = {
    masterToggle: document.getElementById('masterToggle'),
    appendName: document.getElementById('appendName'),
    format: document.getElementById('formatSelect'),
    encryptToggle: document.getElementById('encryptToggle'),
    encryptPwd: document.getElementById('encryptPassword'),
    autoSumToggle: document.getElementById('autoSumToggle'),
    aiConfigSection: document.getElementById('aiConfigSection'),
    orKey: document.getElementById('orKey'),
    orModelSelect: document.getElementById('orModelSelect'),
    saveBtn: document.getElementById('saveNow'),
    updateBtn: document.getElementById('updateBtn'),
    fallbackFileInput: document.getElementById('fallbackFileInput'),
    decryptBtn: document.getElementById('decryptBtn'),
    clearBtn: document.getElementById('clearBuffer'),
    statusUI: document.getElementById('statusUI'),
    statusText: document.getElementById('statusText'),
    decryptContainer: document.getElementById('decryptContainer'),
    decryptResultArea: document.getElementById('decryptResultArea'),
    closeDecryptBtn: document.getElementById('closeDecryptBtn'),
    copyDecryptedBtn: document.getElementById('copyDecryptedBtn')
  };

  // Load Persisted States
  const store = await chrome.storage.local.get([
    'is_recording',
    'append_name',
    'format',
    'orKey',
    'orModel',
    'auto_sum',
    'last_export_time'
  ]);

  els.masterToggle.checked = store.is_recording || false;
  els.appendName.value = store.append_name || '';
  els.format.value = store.format || 'md';
  els.orKey.value = store.orKey || '';
  if (store.orModel && els.orModelSelect) els.orModelSelect.value = store.orModel;
  els.autoSumToggle.checked = store.auto_sum || false;
  els.aiConfigSection.style.display = els.autoSumToggle.checked ? 'block' : 'none';

  let lastExportTime = store.last_export_time || 0;
  updateStatusUI();

  // Listeners for UI state changes
  els.masterToggle.addEventListener('change', () => {
    chrome.tabs.query({active: true, currentWindow: true}, (tabs) => {
      if(tabs[0]?.id) {
        chrome.tabs.sendMessage(tabs[0].id, {action: 'toggleSession', state: els.masterToggle.checked});
      }
    });
    chrome.storage.local.set({is_recording: els.masterToggle.checked});
    updateStatusUI();
  });

  els.appendName.addEventListener('input', () => chrome.storage.local.set({append_name: els.appendName.value}));
  els.format.addEventListener('change', () => chrome.storage.local.set({format: els.format.value}));
  els.orKey.addEventListener('input', () => chrome.storage.local.set({orKey: els.orKey.value}));
  if (els.orModelSelect) {
    els.orModelSelect.addEventListener('change', () => chrome.storage.local.set({orModel: els.orModelSelect.value}));
  }
  
  els.autoSumToggle.addEventListener('change', () => {
    els.aiConfigSection.style.display = els.autoSumToggle.checked ? 'block' : 'none';
    chrome.storage.local.set({auto_sum: els.autoSumToggle.checked});
  });
  
  els.encryptToggle.addEventListener('change', () => {
    els.encryptPwd.style.display = els.encryptToggle.checked ? 'block' : 'none';
  });

  // ---------------------------------------------------------
  // ACTION 1: NEW MASTER EXPORT
  // ---------------------------------------------------------
  els.saveBtn.addEventListener('click', () => {
    if (els.encryptToggle.checked && !els.encryptPwd.value) {
      alert("Please enter a password for encryption.");
      return;
    }
    els.statusText.textContent = "Processing Full Export...";
    
    chrome.tabs.query({active: true, currentWindow: true}, (tabs) => {
      if(!tabs[0]?.id) {
        alert("No active chat tab detected.");
        return;
      }
      chrome.tabs.sendMessage(tabs[0].id, {action: 'getBuffer'}, async (resp) => {
        if (!resp || !resp.data || resp.data.length === 0) {
          alert("No chat data captured yet. Ensure Master Recording Switch is ON.");
          updateStatusUI();
          return;
        }

        let formattedText = formatBuffer(resp.data, els.format.value);
        if (els.encryptToggle.checked) {
          formattedText = "ENC:" + xorEncrypt(formattedText, els.encryptPwd.value);
        }

        let finalName = resp.filename;
        if (els.appendName.value) {
          finalName += ` - ${els.appendName.value.trim()}`;
        }
        
        // Trigger file download
        downloadFile(formattedText, `${finalName}.${els.format.value}`);

        // Update timestamp for incremental updates
        lastExportTime = Date.now();
        chrome.storage.local.set({last_export_time: lastExportTime});

        // Trigger Auto-Summarizer
        if (els.autoSumToggle.checked && els.orKey.value) {
          els.statusText.textContent = "Auto-Summarizing with OpenRouter...";
          let rawTextForAI = formatBuffer(resp.data, 'txt');
          const model = els.orModelSelect?.value || "google/gemini-flash-1.5";
          await triggerSummarizer(rawTextForAI, els.orKey.value, finalName, model);
        }
        
        els.statusText.textContent = "Export Complete!";
        setTimeout(updateStatusUI, 3000);
      });
    });
  });

  // ---------------------------------------------------------
  // ACTION 2: UPDATE / APPEND EXISTING FILE
  // ---------------------------------------------------------
  let pendingAppendText = "";
  let pendingFilename = "";

  els.updateBtn.addEventListener('click', async () => {
    els.statusText.textContent = "Preparing update...";
    
    chrome.tabs.query({active: true, currentWindow: true}, async (tabs) => {
      if (!tabs[0]?.id) return;
      chrome.tabs.sendMessage(tabs[0].id, {action: 'getBuffer'}, async (resp) => {
        if (!resp || !resp.data || resp.data.length === 0) {
          alert("No messages recorded in current session.");
          updateStatusUI();
          return;
        }

        const newMessages = resp.data.filter(msg => msg.timeMs > lastExportTime);
        if (newMessages.length === 0) {
          els.statusText.textContent = "All messages already exported!";
          setTimeout(updateStatusUI, 3000);
          return;
        }

        pendingAppendText = formatBuffer(newMessages, els.format.value, true);
        pendingFilename = resp.filename;

        // Try modern File System Access API
        if (window.showOpenFilePicker) {
          try {
            const [fileHandle] = await window.showOpenFilePicker({
              types: [{ description: 'Transcript Files', accept: {'text/plain': ['.txt', '.md', '.srt']} }],
              multiple: false
            });

            const file = await fileHandle.getFile();
            let existingContent = await file.text();

            const writable = await fileHandle.createWritable();
            await writable.write(existingContent + "\n\n" + pendingAppendText);
            await writable.close();

            lastExportTime = Date.now();
            chrome.storage.local.set({last_export_time: lastExportTime});
            els.statusText.textContent = "File Updated Successfully!";
            setTimeout(updateStatusUI, 3000);
            return;
          } catch (e) {
            console.log("File picker cancelled or unavailable:", e);
          }
        }

        // Fallback: trigger file input
        els.fallbackFileInput.click();
      });
    });
  });

  // Fallback file picker change handler
  els.fallbackFileInput.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file || !pendingAppendText) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      const existingContent = e.target.result;
      const combined = existingContent + "\n\n" + pendingAppendText;
      downloadFile(combined, file.name);

      lastExportTime = Date.now();
      chrome.storage.local.set({last_export_time: lastExportTime});
      els.statusText.textContent = "Updated File Saved!";
      setTimeout(updateStatusUI, 3000);
      els.fallbackFileInput.value = "";
    };
    reader.readAsText(file);
  });

  // ---------------------------------------------------------
  // DECRYPT & VIEWER (Modal without document.write)
  // ---------------------------------------------------------
  els.decryptBtn.addEventListener('click', () => {
    const input = prompt("Paste the ENC: encrypted text here:");
    if (!input || !input.trim()) return;
    if (!input.startsWith("ENC:")) {
      alert("Invalid encrypted format. Encrypted transcripts begin with 'ENC:'.");
      return;
    }
    const pwd = prompt("Enter decryption password:");
    if (!pwd) return;

    try {
      const decrypted = xorDecrypt(input.replace("ENC:", "").trim(), pwd);
      els.decryptResultArea.value = decrypted;
      els.decryptContainer.style.display = "block";
    } catch (e) {
      alert("Decryption failed. Please verify your password.");
    }
  });

  els.closeDecryptBtn.addEventListener('click', () => {
    els.decryptContainer.style.display = "none";
    els.decryptResultArea.value = "";
  });

  els.copyDecryptedBtn.addEventListener('click', () => {
    navigator.clipboard.writeText(els.decryptResultArea.value);
    alert("Decrypted transcript copied to clipboard!");
  });

  // ---------------------------------------------------------
  // SESSION WIPE
  // ---------------------------------------------------------
  els.clearBtn.addEventListener('click', () => {
    if (!confirm("Are you sure you want to clear current session memory?")) return;
    chrome.tabs.query({active: true, currentWindow: true}, (tabs) => {
      if (tabs[0]?.id) {
        chrome.tabs.sendMessage(tabs[0].id, {action: 'clearBuffer'});
      }
      lastExportTime = 0;
      chrome.storage.local.set({last_export_time: 0, chat_backup: []});
      els.statusText.textContent = "Memory Cleared";
      setTimeout(updateStatusUI, 2000);
    });
  });

  function updateStatusUI() {
    if (els.masterToggle.checked) {
      els.statusUI.className = "status-indicator listening";
      els.statusText.textContent = "Recording Active";
    } else {
      els.statusUI.className = "status-indicator";
      els.statusText.textContent = "Offline";
    }
  }

  function formatBuffer(data, format, isUpdate = false) {
    let output = isUpdate ? `\n\n**[ --- INCREMENTAL TRANSCRIPT APPEND --- ]**\n\n` : "";
    if (format === 'srt') {
      data.forEach((msg, index) => {
        let d = new Date(msg.timeMs || Date.now());
        let dEnd = new Date((msg.timeMs || Date.now()) + 4000); 
        let t1 = `${d.toTimeString().split(' ')[0]},000`;
        let t2 = `${dEnd.toTimeString().split(' ')[0]},000`;
        output += `${index + 1}\n${t1} --> ${t2}\n[${msg.sender}]: ${msg.text}\n\n`;
      });
    } else {
      let lastDate = "";
      data.forEach(msg => {
        if (msg.dateStr && msg.dateStr !== lastDate && !isUpdate) {
          output += `\n\n**========== [ DATE: ${msg.dateStr} ] ==========**\n\n`;
          lastDate = msg.dateStr;
        }
        if (format === 'md') {
          output += `**[${msg.timestampStr || ''}] ${msg.sender}:**\n> ${msg.text.replace(/\n/g, '\n> ')}\n\n`;
        } else {
          output += `[${msg.timestampStr || ''}] ${msg.sender}:\n${msg.text}\n\n`;
        }
      });
    }
    return output.trim();
  }

  async function triggerSummarizer(text, key, baseName, model = "google/gemini-flash-1.5") {
    try {
      const prompt = "Summarize this AI chat transcript into a dense, structured, professional brief. Preserve software instructions, context, and key parameters:\n\n" + text;
      const response = await fetch("https://api.openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.trim()}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "https://github.com/inshalstratrum/ChatArchivist-Pro",
          "X-Title": "ChatArchivist Pro"
        },
        body: JSON.stringify({
          model: model,
          messages: [{role: "user", content: prompt}]
        })
      });

      const json = await response.json();
      if (json.choices?.[0]?.message?.content) {
        const summaryFileName = `SUMMARY - ${baseName}.md`;
        downloadFile(json.choices[0].message.content, summaryFileName);
      } else {
        const errorMsg = json.error?.message || "Invalid response from OpenRouter.";
        alert(`Summarization failed: ${errorMsg}`);
      }
    } catch (e) {
      alert(`Summarization request failed: ${e.message}`);
    }
  }

  function downloadFile(content, filename) {
    const blob = new Blob([content], {type: 'text/plain;charset=utf-8'});
    chrome.downloads.download({
      url: URL.createObjectURL(blob),
      filename: `ChatArchivist/${filename}`,
      saveAs: false
    });
  }

  function xorEncrypt(text, pwd) {
    let res = '';
    for(let i=0; i<text.length; i++) {
      res += String.fromCharCode(text.charCodeAt(i) ^ pwd.charCodeAt(i % pwd.length));
    }
    return btoa(unescape(encodeURIComponent(res)));
  }

  function xorDecrypt(b64, pwd) {
    let text = decodeURIComponent(escape(atob(b64)));
    let res = '';
    for(let i=0; i<text.length; i++) {
      res += String.fromCharCode(text.charCodeAt(i) ^ pwd.charCodeAt(i % pwd.length));
    }
    return res;
  }
});