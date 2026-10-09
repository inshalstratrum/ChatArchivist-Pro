// background.js
// Minimal service worker to keep the extension registered and active
chrome.runtime.onInstalled.addListener(() => {
  console.log("ChatArchivist Pro successfully installed and ready.");
});