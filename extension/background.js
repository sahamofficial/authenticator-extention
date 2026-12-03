// Service worker: its only job is to forget the vault key when the auto-lock timer fires.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'autolock') {
    chrome.storage.session.remove(['vaultKey', 'lastActivity']);
  }
});
