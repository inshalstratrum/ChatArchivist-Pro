# 📝 ChatArchivist Pro (Universal AI Transcript Studio)

[![Manifest V3](https://img.shields.io/badge/Chrome%20Extension-Manifest%20V3-blue.svg)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![Platforms](https://img.shields.io/badge/Supports-AI%20Studio%20%7C%20Gemini%20%7C%20ChatGPT%20%7C%20Claude-orange.svg)](#-supported-platforms)
[![AI Summarization](https://img.shields.io/badge/Powered%20By-OpenRouter-blueviolet.svg)](https://openrouter.ai/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**ChatArchivist Pro** is a high-performance browser extension designed to capture, archive, encrypt, and summarize AI conversations in real time across **Google AI Studio**, **Google Gemini**, **ChatGPT**, and **Claude**.

Never lose prompts, code snippets, or system iterations. Export to **Markdown (`.md`)**, **Plain Text (`.txt`)**, or **SubRip (`.srt`)**, with support for password encryption and incremental file updates.

---

## 🌟 Key Features

### 1. ⚡ Live Transcript Observer
* Silently tracks conversation turns using background `MutationObserver` listeners.
* Captures formatted prompt and assistant responses without page reloads or DOM lag.
* Preserves message timestamps, dates, and speaker roles.

### 2. 📝 Incremental "Update Existing File" Append
* Exported once and kept chatting? Click **Update / Append File** to select your existing transcript.
* ChatArchivist compares message timestamps and **only appends newly generated messages** to the bottom of your file without creating duplicates.

### 3. 🔒 Client-Side Password Encryption
* Toggle **Password Encrypt File** to obfuscate sensitive transcripts before saving.
* Built-in **🔓 Decrypt Transcript** utility decodes encrypted transcripts directly in the extension without sending data to third-party servers.

### 4. 🧠 Automatic AI Summaries via OpenRouter
* Enable **Auto-Summarize** to generate an executive brief alongside your raw transcript:
  - Supported models: **Gemini 2.0 Flash**, **Gemini 1.5 Flash**, **OpenAI GPT-4o Mini**, **Llama 3.3 70B**.
  - Produces a dedicated `SUMMARY - <filename>.md` file preserving technical parameters, steps, and decisions.

### 5. 🎯 Multi-Format Export
* **Markdown (`.md`)**: Formatted quotes, code blocks, bold speaker tags, and date dividers.
* **Plain Text (`.txt`)**: Clean text logs for notes and local LLM ingestion.
* **Subtitles (`.srt`)**: Timed subtitle blocks suitable for video voiceover workflows.

---

## 🌐 Supported Platforms

| Platform | URL Pattern | Detection Target |
|---|---|---|
| **Google AI Studio** | `https://aistudio.google.com/*` | System instructions, prompt chunks, model turns |
| **Google Gemini** | `https://gemini.google.com/*` | User queries, model responses, code blocks |
| **OpenAI ChatGPT** | `https://chatgpt.com/*` | Standard conversation articles |
| **Anthropic Claude** | `https://claude.ai/*` | User prompts and Claude artifact responses |

---

## 📂 Repository Structure

```
ChatArchivist-Pro/
├── manifest.json       # Manifest V3 extension configuration
├── background.js       # Background service worker
├── content.js          # In-page DOM observer and transcript parser
├── popup.html          # Extension popup UI
├── popup.js            # User interactions, formatters, encryption, OpenRouter client
├── options.html        # Extension settings page
├── options.js          # Storage preferences manager
├── styles.css          # Clean, modern extension styling
├── icons/              # Extension icon assets (16x16, 48x48, 128x128)
├── .gitignore
├── LICENSE             # MIT License
└── README.md
```

---

## 🚀 Installation Guide

### Google Chrome / Microsoft Edge / Brave / Opera

1. Download or clone this repository:
   ```bash
   git clone https://github.com/inshalstratrum/ChatArchivist-Pro.git
   ```
2. Open your browser's extension manager:
   - Chrome / Brave: `chrome://extensions`
   - Edge: `edge://extensions`
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** in the top-left corner.
5. Select the `ChatArchivist-Pro` folder.
6. Pin **ChatArchivist Pro** to your browser toolbar!

---

## 💡 How to Use

1. Open a conversation in **Google AI Studio**, **Gemini**, **ChatGPT**, or **Claude**.
2. Click the **ChatArchivist Pro** extension icon.
3. Switch on the **Live Recording Active** toggle.
4. When ready to save:
   - Click **💾 1. New Master Export** for a complete export.
   - Or click **📝 2. Update / Append File** to append new messages to an existing export.
5. Transcripts are automatically saved to your browser's default download folder under `ChatArchivist/`.

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).
