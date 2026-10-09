// options.js
class OptionsController {
  constructor() {
    this.elements = {};
    this.init();
  }

  init() {
    this.cacheElements();
    this.bindEvents();
    this.loadSettings();
  }

  cacheElements() {
    this.elements = {
      maxBufferSize: document.getElementById('maxBufferSize'),
      whisperEndpoint: document.getElementById('whisperEndpoint'),
      whisperToken: document.getElementById('whisperToken'),
      encryptionKey: document.getElementById('encryptionKey'),
      saveBtn: document.getElementById('saveSettings'),
      closeBtn: document.getElementById('closeSettings'),
      status: document.getElementById('status'), // Added missing comma here
      saveDirectory: document.getElementById('saveDirectory')
    };
  }

  bindEvents() {
    this.elements.saveBtn.addEventListener('click', () => this.saveSettings());
    this.elements.closeBtn.addEventListener('click', () => window.close());
  }

  async loadSettings() {
    // 1. First, ask Chrome for all the keys we need
    const result = await chrome.storage.local.get([
      'max_buffer_size',
      'api_endpoints',
      'save_directory' // Added this key to the request
    ]);

    // 2. Then, apply those values to our HTML elements
    this.elements.maxBufferSize.value = result.max_buffer_size || 1000;
    this.elements.saveDirectory.value = result.save_directory || 'ChatArchives'; // Moved outside the array
    
    if (result.api_endpoints) {
      this.elements.whisperEndpoint.value = result.api_endpoints.whisper || '';
      this.elements.whisperToken.value = result.api_endpoints.whisperToken || '';
    }
  }

  async saveSettings() {
    const settings = {
      max_buffer_size: parseInt(this.elements.maxBufferSize.value) || 1000,
      save_directory: this.elements.saveDirectory.value.trim(), // Placed at the top level
      api_endpoints: {
        whisper: this.elements.whisperEndpoint.value,
        whisperToken: this.elements.whisperToken.value
      }
    };

    await chrome.storage.local.set(settings);
    this.showMessage('Settings saved!', 'success');
  }

  showMessage(text, type = 'success') {
    this.elements.status.textContent = text;
    this.elements.status.className = `status-panel ${type}`;
  }
}

new OptionsController();