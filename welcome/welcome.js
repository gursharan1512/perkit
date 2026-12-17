// PerkIt welcome page: opened once, right after install (src/background.js).
const $ = (id) => document.getElementById(id);
const ALL_SITES = { origins: ['https://*/*', 'http://*/*'] };

function show(on) {
  $('turnOn').hidden = on;
  $('onMsg').hidden = !on;
}

$('turnOn').onclick = async () => {
  // Chrome's prompt must open straight from the click, so this comes first.
  const ok = await chrome.permissions.request(ALL_SITES).catch(() => false);
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  await chrome.storage.local.set({ prefs: { ...prefs, siteBox: ok } });
  show(ok);
  $('noMsg').hidden = ok;
};

for (const b of Object.values(PerkBanks)) {
  if (typeof b !== 'object') continue;
  const a = document.createElement('a');
  a.className = 'bank';
  a.href = b.offersUrl;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = `Open ${b.name}`;
  $('banks').append(a);
}

(async () => {
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  show(prefs.siteBox === true && (await chrome.permissions.contains(ALL_SITES)));
})();
