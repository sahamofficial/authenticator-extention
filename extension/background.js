// Service worker: forgets the vault key when the auto-lock timer fires, and runs Google Drive syncs
// (here rather than in the popup, so an upload finishes even if the popup is closed straight away).
import { syncSoon } from './lib/sync.js';

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'autolock') {
    chrome.storage.session.remove(['vaultKey', 'lastActivity']);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.type !== 'keyfort-sync') return false;
  syncSoon().then(sendResponse, (err) => sendResponse({ enabled: true, status: 'error', error: err.message }));
  return true; // respond asynchronously
});
