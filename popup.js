// popup.js - ChatArchivist Pro v5.0 UI Controller
document.addEventListener("DOMContentLoaded", async () => {
  const els = {
    masterToggle: document.getElementById("masterToggle"),
    appendName: document.getElementById("appendName"),
    format: document.getElementById("formatSelect"),
    includeAttachments: document.getElementById("includeAttachments"),
    encryptToggle: document.getElementById("encryptToggle"),
    encryptPwd: document.getElementById("encryptPassword"),
    autoSumToggle: document.getElementById("autoSumToggle"),
    aiConfigSection: document.getElementById("aiConfigSection"),
    orKey: document.getElementById("orKey"),
    orModelSelect: document.getElementById("orModelSelect"),
    saveBtn: document.getElementById("saveNow"),
    updateBtn: document.getElementById("updateBtn"),
    fallbackFileInput: document.getElementById("fallbackFileInput"),
    decryptBtn: document.getElementById("decryptBtn"),
    clearBtn: document.getElementById("clearBuffer"),
    statusUI: document.getElementById("statusUI"),
    statusText: document.getElementById("statusText"),
    decryptContainer: document.getElementById("decryptContainer"),
    decryptResultArea: document.getElementById("decryptResultArea"),
    closeDecryptBtn: document.getElementById("closeDecryptBtn"),
    copyDecryptedBtn: document.getElementById("copyDecryptedBtn")
  };

  // Load Persisted States
  const store = await chrome.storage.local.get([
    "is_recording",
    "append_name",
    "format",
    "include_attachments",
    "orKey",
    "orModel",
    "auto_sum",
    "last_export_time"
  ]);

  els.masterToggle.checked = store.is_recording || false;
  els.appendName.value = store.append_name || "";
  els.format.value = store.format || "md";
  if (els.includeAttachments) {
    els.includeAttachments.checked = store.include_attachments !== false;
  }
  els.orKey.value = store.orKey || "";
  if (store.orModel && els.orModelSelect) els.orModelSelect.value = store.orModel;
  els.autoSumToggle.checked = store.auto_sum || false;
  els.aiConfigSection.style.display = els.autoSumToggle.checked ? "block" : "none";

  let lastExportTime = store.last_export_time || 0;
  updateStatusUI();

  // Helper: safely message the active tab's content script
  function sendTabMessage(tabId, payload) {
    return new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, payload, (response) => {
        if (chrome.runtime.lastError) {
          resolve({
            __error:
              "Could not connect to this chat tab. Please refresh the page once and try again."
          });
        } else {
          resolve(response);
        }
      });
    });
  }

  function sendBackgroundMessage(payload) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(payload, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          resolve(response || { ok: false, error: "No response from background service." });
        }
      });
    });
  }

  function sanitizeFilename(name) {
    return String(name || "file")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/\s+/g, "_")
      .trim() || "file";
  }

  // Listeners for UI state changes
  els.masterToggle.addEventListener("change", () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]?.id) {
        sendTabMessage(tabs[0].id, {
          action: "toggleSession",
          state: els.masterToggle.checked
        });
      }
    });
    chrome.storage.local.set({ is_recording: els.masterToggle.checked });
    updateStatusUI();
  });

  els.appendName.addEventListener("input", () =>
    chrome.storage.local.set({ append_name: els.appendName.value })
  );
  els.format.addEventListener("change", () =>
    chrome.storage.local.set({ format: els.format.value })
  );
  if (els.includeAttachments) {
    els.includeAttachments.addEventListener("change", () =>
      chrome.storage.local.set({ include_attachments: els.includeAttachments.checked })
    );
  }
  els.orKey.addEventListener("input", () =>
    chrome.storage.local.set({ orKey: els.orKey.value })
  );
  if (els.orModelSelect) {
    els.orModelSelect.addEventListener("change", () =>
      chrome.storage.local.set({ orModel: els.orModelSelect.value })
    );
  }

  els.autoSumToggle.addEventListener("change", () => {
    els.aiConfigSection.style.display = els.autoSumToggle.checked ? "block" : "none";
    chrome.storage.local.set({ auto_sum: els.autoSumToggle.checked });
  });

  els.encryptToggle.addEventListener("change", () => {
    els.encryptPwd.style.display = els.encryptToggle.checked ? "block" : "none";
  });

  // ---------------------------------------------------------
  // ACTION 1: FULL CHAT EXPORT (TOP TO BOTTOM + ATTACHMENTS)
  // ---------------------------------------------------------
  els.saveBtn.addEventListener("click", async () => {
    if (els.encryptToggle.checked && !els.encryptPwd.value) {
      alert("Please enter a password for encryption.");
      return;
    }

    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const activeTab = tabs[0];
    if (!activeTab?.id) {
      alert("No active chat tab detected.");
      return;
    }

    els.statusText.textContent = "Reading full conversation...";
    els.saveBtn.disabled = true;

    try {
      const includeAttachments = els.includeAttachments ? els.includeAttachments.checked : true;
      const resp = await sendTabMessage(activeTab.id, {
        action: "captureFullChat",
        includeAttachments
      });

      if (resp?.__error) {
        alert(resp.__error);
        return;
      }

      if (!resp || !resp.ok || !Array.isArray(resp.data) || resp.data.length === 0) {
        alert(
          resp?.error ||
            "No messages found on this page. Make sure a chat conversation is open."
        );
        return;
      }

      // Build clean attachment manifest & relative paths
      const attachmentsToDownload = [];
      let attIndex = 0;

      const enrichedMessages = resp.data.map((msg) => {
        const msgAttachments = (msg.attachments || []).map((att) => {
          attIndex++;
          const prefix = String(attIndex).padStart(2, "0");
          const safeName = sanitizeFilename(att.filename || `attachment_${prefix}`);
          const localPath = `assets/${prefix}_${safeName}`;

          if (includeAttachments && att.downloadUrl) {
            attachmentsToDownload.push({
              downloadUrl: att.downloadUrl,
              localPath
            });
          }

          return {
            ...att,
            localPath: includeAttachments && att.downloadUrl ? localPath : null
          };
        });

        return { ...msg, attachments: msgAttachments };
      });

      let formattedText = formatBuffer(enrichedMessages, els.format.value, {
        isUpdate: false,
        title: resp.title || "Chat Transcript",
        sourceUrl: resp.sourceUrl || activeTab.url || "",
        captureMethod: resp.captureMethod || ""
      });

      if (els.encryptToggle.checked) {
        formattedText = "ENC:" + xorEncrypt(formattedText, els.encryptPwd.value);
      }

      let finalName = resp.filename || "chat_export";
      if (els.appendName.value.trim()) {
        finalName += ` - ${els.appendName.value.trim()}`;
      }

      els.statusText.textContent =
        attachmentsToDownload.length > 0
          ? `Saving .${els.format.value} + ${attachmentsToDownload.length} file(s)...`
          : `Saving .${els.format.value}...`;

      // Delegate downloads to background.js so closing the popup won't cancel them
      const folderName = attachmentsToDownload.length > 0 ? finalName : "";
      const dlResp = await sendBackgroundMessage({
        action: "exportTranscript",
        content: formattedText,
        filename: `${finalName}.${els.format.value}`,
        format: els.format.value,
        folderName,
        attachments: attachmentsToDownload
      });

      if (!dlResp.ok) {
        alert(`Download failed: ${dlResp.error || "Unknown error"}`);
        return;
      }

      lastExportTime = Date.now();
      await chrome.storage.local.set({ last_export_time: lastExportTime });

      // Trigger Auto-Summarizer in background.js if enabled
      if (els.autoSumToggle.checked && els.orKey.value.trim()) {
        els.statusText.textContent = "Auto-Summarizing via OpenRouter...";
        const rawTextForAI = formatBuffer(enrichedMessages, "txt", { isUpdate: false });
        const model = els.orModelSelect?.value || "google/gemini-2.0-flash-exp:free";
        const sumResp = await sendBackgroundMessage({
          action: "summarizeTranscript",
          text: rawTextForAI,
          apiKey: els.orKey.value.trim(),
          baseName: finalName,
          folderName,
          model
        });
        if (!sumResp.ok) {
          alert(`Summarization failed: ${sumResp.error}`);
        }
      }

      const attNote =
        dlResp.attachmentsDownloaded > 0
          ? ` + ${dlResp.attachmentsDownloaded} attachment(s)`
          : "";
      els.statusText.textContent = `Exported ${resp.data.length} msgs${attNote}!`;
      setTimeout(updateStatusUI, 3500);
    } finally {
      els.saveBtn.disabled = false;
    }
  });

  // ---------------------------------------------------------
  // ACTION 2: UPDATE / APPEND EXISTING FILE
  // ---------------------------------------------------------
  let pendingAppendText = "";

  els.updateBtn.addEventListener("click", async () => {
    els.statusText.textContent = "Preparing update...";

    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tabs[0]?.id) return;

    const resp = await sendTabMessage(tabs[0].id, { action: "getBuffer" });
    if (resp?.__error) {
      alert(resp.__error);
      updateStatusUI();
      return;
    }

    if (!resp || !resp.data || resp.data.length === 0) {
      alert("No messages captured in current session.");
      updateStatusUI();
      return;
    }

    const newMessages = resp.data.filter((msg) => (msg.timeMs || 0) > lastExportTime);
    if (newMessages.length === 0) {
      els.statusText.textContent = "All messages already exported!";
      setTimeout(updateStatusUI, 3000);
      return;
    }

    pendingAppendText = formatBuffer(newMessages, els.format.value, { isUpdate: true });

    if (window.showOpenFilePicker) {
      try {
        const [fileHandle] = await window.showOpenFilePicker({
          types: [
            {
              description: "Transcript Files",
              accept: { "text/plain": [".txt", ".md", ".srt"] }
            }
          ],
          multiple: false
        });

        const file = await fileHandle.getFile();
        const existingContent = await file.text();

        if (existingContent.trim().startsWith("ENC:")) {
          alert("Cannot directly append plain text to an encrypted (ENC:) file. Use Full Chat Export instead.");
          updateStatusUI();
          return;
        }

        const writable = await fileHandle.createWritable();
        await writable.write(existingContent + "\n\n" + pendingAppendText);
        await writable.close();

        lastExportTime = Date.now();
        await chrome.storage.local.set({ last_export_time: lastExportTime });
        els.statusText.textContent = "File Updated Successfully!";
        setTimeout(updateStatusUI, 3000);
        return;
      } catch (e) {
        console.log("File picker cancelled or unavailable:", e);
      }
    }

    els.fallbackFileInput.click();
  });

  els.fallbackFileInput.addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (!file || !pendingAppendText) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      const existingContent = e.target.result || "";
      if (String(existingContent).trim().startsWith("ENC:")) {
        alert("Cannot directly append plain text to an encrypted (ENC:) file.");
        els.fallbackFileInput.value = "";
        updateStatusUI();
        return;
      }
      const combined = existingContent + "\n\n" + pendingAppendText;
      await sendBackgroundMessage({
        action: "exportTranscript",
        content: combined,
        filename: file.name,
        format: els.format.value
      });

      lastExportTime = Date.now();
      await chrome.storage.local.set({ last_export_time: lastExportTime });
      els.statusText.textContent = "Updated File Saved!";
      setTimeout(updateStatusUI, 3000);
      els.fallbackFileInput.value = "";
    };
    reader.readAsText(file);
  });

  // ---------------------------------------------------------
  // DECRYPT & VIEWER
  // ---------------------------------------------------------
  els.decryptBtn.addEventListener("click", () => {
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
    } catch {
      alert("Decryption failed. Please verify your password.");
    }
  });

  els.closeDecryptBtn.addEventListener("click", () => {
    els.decryptContainer.style.display = "none";
    els.decryptResultArea.value = "";
  });

  els.copyDecryptedBtn.addEventListener("click", () => {
    navigator.clipboard.writeText(els.decryptResultArea.value);
    alert("Decrypted transcript copied to clipboard!");
  });

  // ---------------------------------------------------------
  // SESSION WIPE
  // ---------------------------------------------------------
  els.clearBtn.addEventListener("click", () => {
    if (!confirm("Are you sure you want to clear current session memory?")) return;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]?.id) {
        sendTabMessage(tabs[0].id, { action: "clearBuffer" });
      }
      lastExportTime = 0;
      chrome.storage.local.set({ last_export_time: 0, chat_backup: [] });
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
      els.statusText.textContent = "Ready (Click Export anytime)";
    }
  }

  // ---------------------------------------------------------
  // CLEAN MARKDOWN / TXT / SRT FORMATTER
  // ---------------------------------------------------------
  function formatBuffer(data, format, opts = {}) {
    const isUpdate = Boolean(opts.isUpdate);

    if (format === "srt") {
      let srtOut = "";
      data.forEach((msg, index) => {
        const d = new Date(msg.timeMs || Date.now());
        const dEnd = new Date((msg.timeMs || Date.now()) + 4000);
        const t1 = `${d.toTimeString().split(" ")[0]},000`;
        const t2 = `${dEnd.toTimeString().split(" ")[0]},000`;
        srtOut += `${index + 1}\n${t1} --> ${t2}\n[${msg.sender}]: ${msg.text}\n\n`;
      });
      return srtOut.trim();
    }

    if (format === "md") {
      const lines = [];
      if (!isUpdate) {
        lines.push(`# ${opts.title || "Chat Transcript"}`);
        lines.push("");
        lines.push(`- **Exported:** ${new Date().toLocaleString()}`);
        if (opts.sourceUrl) lines.push(`- **Source:** ${opts.sourceUrl}`);
        lines.push(`- **Messages:** ${data.length}`);
        lines.push("");
      } else {
        lines.push("## Incremental Append");
        lines.push("");
      }

      data.forEach((msg, idx) => {
        const tsParts = [msg.dateStr, msg.timestampStr].filter(Boolean).join(" ");
        const tsBadge = tsParts ? ` *(${tsParts})*` : "";
        lines.push(`## ${idx + 1}. ${msg.sender}${tsBadge}`);
        lines.push("");

        if (msg.text) {
          lines.push(msg.text);
          lines.push("");
        }

        if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
          msg.attachments.forEach((att) => {
            if (att.localPath) {
              if (att.isImage) {
                lines.push(`![${att.filename}](${att.localPath})`);
              } else {
                lines.push(`📎 [${att.filename}](${att.localPath})`);
              }
            } else {
              lines.push(
                `📎 **Attachment:** \`${att.filename}\` *(download link unavailable or expired)*`
              );
            }
          });
          lines.push("");
        }
      });

      return lines.join("\n").trim();
    }

    // Plain text (.txt)
    let txtOut = isUpdate ? "\n\n=== INCREMENTAL TRANSCRIPT APPEND ===\n\n" : "";
    let lastDate = "";
    data.forEach((msg) => {
      if (msg.dateStr && msg.dateStr !== lastDate && !isUpdate) {
        txtOut += `\n========== [ DATE: ${msg.dateStr} ] ==========\n\n`;
        lastDate = msg.dateStr;
      }
      txtOut += `[${msg.timestampStr || ""}] ${msg.sender}:\n${msg.text}\n`;
      if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
        msg.attachments.forEach((att) => {
          txtOut += `[Attachment: ${att.filename}${att.localPath ? ` -> ${att.localPath}` : ""}]\n`;
        });
      }
      txtOut += "\n";
    });
    return txtOut.trim();
  }

  function xorEncrypt(text, pwd) {
    let res = "";
    for (let i = 0; i < text.length; i++) {
      res += String.fromCharCode(text.charCodeAt(i) ^ pwd.charCodeAt(i % pwd.length));
    }
    return btoa(unescape(encodeURIComponent(res)));
  }

  function xorDecrypt(b64, pwd) {
    const text = decodeURIComponent(escape(atob(b64)));
    let res = "";
    for (let i = 0; i < text.length; i++) {
      res += String.fromCharCode(text.charCodeAt(i) ^ pwd.charCodeAt(i % pwd.length));
    }
    return res;
  }
});
