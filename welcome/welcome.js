// PerkIt welcome page: opened once, right after install (src/background.js).
const $ = (id) => document.getElementById(id);
const ALL_SITES = { origins: ['https://*/*', 'http://*/*'] };

// on = the box is on; off = you said no (Not now, or no in Chrome's prompt); null = not chosen yet.
function show(state) {
  $('turnOn').parentElement.hidden = state !== null;
  $('onMsg').hidden = state !== 'on';
  $('noMsg').hidden = state !== 'off';
  $('fine').hidden = state !== null; // what Chrome will ask: only while you're choosing
}

$('turnOn').onclick = async () => {
  // Chrome's prompt must open straight from the click, so this comes first.
  const ok = await chrome.permissions.request(ALL_SITES).catch(() => false);
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  await chrome.storage.local.set({ prefs: { ...prefs, siteBox: ok } });
  show(ok ? 'on' : 'off');
};
$('notNow').onclick = () => show('off'); // nothing to save: the box is off unless turned on

for (const b of Object.values(PerkBanks)) {
  if (typeof b !== 'object') continue;
  const a = document.createElement('a');
  a.className = 'bank';
  a.href = b.offersUrl;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = `Open ${b.name}`; // no icons: on a new computer Chrome has none yet (all grey globes)
  $('banks').append(a);
}

(async () => {
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  if (prefs.siteBox === true && (await chrome.permissions.contains(ALL_SITES))) show('on');
})();
