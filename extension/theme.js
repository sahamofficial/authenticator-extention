// Applies the saved theme before the first paint so there's no flash of the wrong colours.
// Preference: 'system' (follow the OS), 'light' or 'dark'. Stored in localStorage (not sensitive),
// which is shared by the popup and the full-tab page.
(() => {
  const media = matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;

  function preference() {
    const p = localStorage.getItem('theme');
    return p === 'light' || p === 'dark' ? p : 'system';
  }

  function apply() {
    const pref = preference();
    root.dataset.themePref = pref;
    root.dataset.theme = pref === 'system' ? (media.matches ? 'dark' : 'light') : pref;
    window.dispatchEvent(new Event('themechange'));
  }

  function set(pref) {
    if (pref === 'system') localStorage.removeItem('theme');
    else localStorage.setItem('theme', pref);
    apply();
  }

  apply();
  media.addEventListener('change', apply); // OS theme changed while following the system
  window.addEventListener('storage', (e) => {
    if (e.key === 'theme') apply(); // changed in another open OTP Vault page
  });
  window.otpTheme = { apply, set, preference };
})();
