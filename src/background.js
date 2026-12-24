// PerkIt background. No network, no data leaves your computer. It does two things:
//
// 1. Tells a bank page which browser tab it is in.
//    A run belongs to one tab. The page's own storage can't be trusted for that: banks often clear
//    it when they sign you out, and a sign-in page may be a different site. Chrome's tab id stays
//    the same through reloads and sign-ins.
//
// 2. Lights up PerkIt's icon on store websites you have an offer for (with how many).
//    PerkIt gives Chrome a list of those websites (declarativeContent). Chrome itself checks each
//    page you open and changes the icon; PerkIt is never told which sites you visit, and needs no
//    permission to see them. Click the icon to see the offers (popup, "Offers for this site").
//
// 3. Only if you turn on "Show offers on store sites" (and allow it in Chrome's prompt): when a
//    page finishes loading, PerkIt checks its site name against your offers, on this computer.
//    If you have an offer there, it shows a small box on that page (src/sitebox.js). Otherwise it
//    does nothing. Site names are never saved (only, until Chrome closes, which stores showed the box).
importScripts('log.js', 'sites.js', 'offers.js', 'cardart.js', 'sitebox.js');

// A crash in PerkIt's background goes to the health log (this computer only; see src/log.js).
self.addEventListener('error', (e) => PerkLog.crash(null, 'background', e.error || e.message));
self.addEventListener('unhandledrejection', (e) => PerkLog.crash(null, 'background', e.reason));

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.cmd === 'whoami') reply({ tabId: sender.tab?.id ?? null });
  // Health log lines from PerkIt's pages and popup: written here, one at a time (src/log.js).
  if (msg?.cmd === 'perkitLog' && sender.id === chrome.runtime.id) {
    PerkLog.apply(msg.bank, msg.op).then(() => reply({ ok: true }));
    return true; // the reply comes after the write
  }
  // One at a time, in order ("Mark used" then a quick "Undo" must end as not used).
  if (msg?.cmd === 'siteBox' && sender.tab && typeof msg.site === 'string')
    boxQueue = boxQueue.then(() => siteBoxChoice(msg.action, msg.site, sender.tab.url, msg.ref)).catch(() => {});
  // From the popup ("Show it again"): open the box on that tab now, without a reload.
  if (msg?.cmd === 'showSiteBox' && !sender.tab && Number.isInteger(msg.tabId)) {
    chrome.tabs
      .get(msg.tabId)
      .then((tab) => tab?.url && maybeShowBox(tab.id, tab.url, true))
      .catch(() => {});
  }
});

// ---------- icon light-up ----------

const ymd = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Sites you have offers for -> how many (offers you marked "Not this store" don't count).
async function offerCounts() {
  const all = await chrome.storage.local.get(null);
  const offers = PerkSites.withBankSites(
    PerkSites.withoutUsed(
      Object.keys(all)
        .filter((k) => k.startsWith('offers:'))
        .flatMap((k) => Object.values(all[k] || {})),
      all.usedOffers
    ),
    all.bankSites
  );
  const { taught = {}, hidden = {} } = all.siteTeach || {};
  const today = ymd();
  const bySite = new Map(); // site -> offers there
  const add = (site, o) => (bySite.get(site) || bySite.set(site, new Set()).get(site)).add(o);
  const byKey = new Map(); // store key -> its offers
  for (const o of offers) {
    if (!PerkSites.usable(o, today)) continue;
    const k = PerkSites.key(o.merchant);
    (byKey.get(k) || byKey.set(k, []).get(k)).push(o);
    const s = PerkSites.siteOf(o);
    if (s) add(s.site, o);
  }
  for (const [site, ks] of Object.entries(taught)) {
    if (PerkSites.base(site) === site) for (const k of ks) for (const o of byKey.get(k) || []) add(site, o);
  }
  // Store names with no known website (a site with the same name is a "Maybe").
  nameOnly = new Set();
  for (const [k, os] of byKey) if (os.some((o) => !PerkSites.siteOf(o))) nameOnly.add(k);
  const counts = new Map();
  for (const [site, set] of bySite) {
    const n = [...set].filter((o) => !(hidden[site] || []).includes(PerkSites.key(o.merchant))).length;
    if (n) counts.set(site, n);
  }
  return counts;
}

// PerkIt's icon with a small green badge (bottom right) showing how many offers: 1-9, or "+" for 10 or more.
const iconCache = new Map();
async function countIcon(n) {
  const label = n > 9 ? '+' : String(n);
  if (iconCache.has(label)) return iconCache.get(label);
  const out = {};
  for (const size of [16, 32]) {
    const blob = await (await fetch(chrome.runtime.getURL(`icons/icon${size}.png`))).blob();
    const img = await createImageBitmap(blob);
    const c = new OffscreenCanvas(size, size);
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, size, size);
    const r = size * 0.3;
    const x = size - r;
    const y = size - r;
    g.beginPath();
    g.arc(x, y, r + size * 0.05, 0, Math.PI * 2);
    g.fillStyle = '#ffffff';
    g.fill();
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = '#16a34a';
    g.fill();
    g.fillStyle = '#ffffff';
    g.font = `bold ${Math.round(size * 0.46)}px -apple-system, "Segoe UI", Arial, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(label, x, y + size * 0.03);
    out[size] = g.getImageData(0, 0, size, size);
  }
  iconCache.set(label, out);
  return out;
}

const call = (fn) => new Promise((resolve) => fn(() => resolve(chrome.runtime.lastError?.message || null)));

let lastSig = null;
let siteSet = null; // sites with offers, for a quick check on each page load (rebuilt when offers change)
let siteDay = null; // the day siteSet was built
let nameOnly = new Set(); // store keys with no known website: "Maybe" on a site with the same name
async function updateIconRules() {
  const counts = await offerCounts();
  siteSet = new Set(counts.keys());
  siteDay = ymd();
  const sig = [...counts].map(([s, n]) => `${s}:${Math.min(n, 10)}`).sort().join(',');
  if (sig === lastSig) return; // nothing changed
  const dc = chrome.declarativeContent;
  const err0 = await call((done) => dc.onPageChanged.removeRules(undefined, done));
  // One group of rules per number shown on the icon.
  const groups = new Map(); // shown number -> sites
  for (const [site, n] of counts) {
    const k = Math.min(n, 10);
    (groups.get(k) || groups.set(k, []).get(k)).push(site);
  }
  const rules = [];
  for (const [n, sites] of [...groups].sort((a, b) => a[0] - b[0])) {
    const icon = await countIcon(n);
    const conditions = sites.sort().flatMap((s) => [
      new dc.PageStateMatcher({ pageUrl: { hostEquals: s, schemes: ['https', 'http'] } }),
      new dc.PageStateMatcher({ pageUrl: { hostSuffix: `.${s}`, schemes: ['https', 'http'] } }),
    ]);
    for (let i = 0; i < conditions.length; i += 200) {
      rules.push({ id: `perkit-sites-${n}-${i / 200}`, conditions: conditions.slice(i, i + 200), actions: [new dc.SetIcon({ imageData: icon })] });
    }
  }
  const err1 = rules.length ? await call((done) => dc.onPageChanged.addRules(rules, done)) : null;
  if (!err0 && !err1) lastSig = sig;
  else {
    console.warn('PerkIt: icon rules', err0 || err1);
    PerkLog.daily(null, 'warn', 'icon.rules', (err0 || err1)?.message || String(err0 || err1)); // health log
  }
}

// Offers change in bursts while a bank run adds them: wait for a quiet moment.
let timer = null;
// One update at a time: a newer one waits for the one in progress (two at once would clash on rule ids).
let iconRun = Promise.resolve();
const queueIconRules = () =>
  (iconRun = iconRun.then(() =>
    updateIconRules().catch((e) => {
      console.warn('PerkIt: icon rules', e);
      PerkLog.daily(null, 'warn', 'icon.rules', e?.message);
    })
  ));
function soon(ms = 4000) {
  clearTimeout(timer);
  timer = setTimeout(queueIconRules, ms);
}

// Offers end at midnight: rebuild the icon rules each new day (an alarm, so it works while Chrome stays open).
function nextMidnight() {
  const d = new Date();
  d.setHours(24, 1, 0, 0); // 00:01 tomorrow, local time
  chrome.alarms.create('perkit-new-day', { when: d.getTime() });
}
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name !== 'perkit-new-day') return;
  siteSet = null;
  soon(500);
  nextMidnight();
});

// "Offers on store sites" follows Chrome's all-sites access: granted from PerkIt's popup or welcome
// page (whose window may close while Chrome asks), or taken back in Chrome's settings.
const ALL_ORIGINS = ['https://*/*', 'http://*/*'];
const isAllSites = (p) => (p?.origins || []).some((o) => ALL_ORIGINS.includes(o));
async function setSiteBoxPref(on) {
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  if (prefs.siteBox !== on) await chrome.storage.local.set({ prefs: { ...prefs, siteBox: on } });
}
chrome.permissions.onAdded.addListener((p) => {
  if (isAllSites(p)) setSiteBoxPref(true);
  syncCapitalOne().catch(() => {});
});
chrome.permissions.onRemoved.addListener((p) => {
  if (isAllSites(p)) setSiteBoxPref(false);
  syncCapitalOne().catch(() => {});
});

// ---------- Capital One Offers (opt-in) ----------
// PerkIt reads capitaloneoffers.com only if you allowed it (its popup asks, or all-sites access
// covers it). The page scripts are registered then, not listed in the manifest, so turning
// Capital One on never makes Chrome ask existing users to approve PerkIt again.
const C1 = { origins: ['https://capitaloneoffers.com/*'] };
const C1_SCRIPTS = [
  {
    id: 'perkit-c1-page',
    matches: C1.origins,
    js: ['src/banks/capitalone-data.js', 'src/page/capitalone-listen.js'],
    runAt: 'document_start',
    world: 'MAIN',
  },
  {
    id: 'perkit-c1',
    matches: C1.origins,
    js: ['src/storage.js', 'src/log.js', 'src/offers.js', 'src/logo.js', 'src/banks/capitalone-data.js', 'src/banks/capitalone.js'],
    runAt: 'document_idle',
  },
];
let c1Queue = Promise.resolve();
function syncCapitalOne() {
  const p = c1Queue.then(async () => {
    const on = await chrome.permissions.contains(C1);
    const reg = await chrome.scripting.getRegisteredContentScripts({ ids: C1_SCRIPTS.map((x) => x.id) });
    const have = reg.map((x) => x.id);
    // Registered with another file list (an older PerkIt): register again.
    const same = C1_SCRIPTS.every((want) => reg.some((r) => r.id === want.id && (r.js || []).join() === want.js.join()));
    if (on && !same) {
      if (have.length) await chrome.scripting.unregisterContentScripts({ ids: have });
      await chrome.scripting.registerContentScripts(C1_SCRIPTS);
    } else if (!on && have.length) {
      await chrome.scripting.unregisterContentScripts({ ids: have });
    }
  });
  c1Queue = p.catch((e) => PerkLog.daily(null, 'warn', 'c1.scripts', e?.message));
  return p;
}
syncCapitalOne().catch(() => {});

chrome.runtime.onInstalled.addListener((details) => {
  soon(500);
  nextMidnight();
  // First install: a short welcome page (turn on offers on store sites, open your bank).
  if (details.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('welcome/welcome.html') });
});
chrome.runtime.onStartup.addListener(() => {
  soon(500);
  nextMidnight();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && Object.keys(changes).some((k) => k.startsWith('offers:') || k === 'siteTeach' || k === 'bankSites' || k === 'usedOffers')) {
    siteSet = null; // rebuilt on the next page load or icon update
    soon();
  }
});

// ---------- the box on store sites (opt-in) ----------

const ALL_SITES = { origins: ['https://*/*', 'http://*/*'] };
let logoUrl = null;
async function logo() {
  if (logoUrl) return logoUrl;
  const bytes = new Uint8Array(await (await fetch(chrome.runtime.getURL('icons/icon48.png'))).arrayBuffer());
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return (logoUrl = `data:image/png;base64,${btoa(bin)}`);
}

const cardName = (c, id) => PerkOffers.cardName(c?.product || String(c?.label || id || 'your card').replace(/\s*…\s*\d{3,6}\s*$/, ''));
function expiryText(o, today) {
  const date = o.expiry?.date;
  if (!date) return { expires: '', soon: false };
  const days = Math.round((new Date(date + 'T00:00') - new Date(today + 'T00:00')) / 86400000);
  const shown = new Date(date + 'T00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return { expires: days <= 0 ? 'Today' : days <= 7 ? `${shown} · ${days}d` : shown, soon: days <= 7 };
}

async function maybeShowBox(tabId, url, now = false) {
  const { prefs = {} } = await chrome.storage.local.get('prefs');
  if (!prefs.siteBox || !url) return;
  const h = PerkSites.host(url);
  const site = h && PerkSites.base(h);
  if (!site || PerkSites.NOT_STORE.has(site)) return;
  const { siteBoxOff = {} } = await chrome.storage.local.get('siteBoxOff');
  if (siteBoxOff[site]) return; // "Don't show on this site"
  if (siteDay !== ymd()) siteSet = null; // a new day: offers that ended yesterday no longer count
  if (!siteSet) {
    siteSet = new Set((await offerCounts()).keys());
    siteDay = ymd();
  }
  if (!siteSet.has(site) && !nameOnly.has(PerkSites.label(site))) return; // most pages stop here: no offer for this store
  if (!(await chrome.permissions.contains(ALL_SITES))) return;

  const all = await chrome.storage.local.get(null);
  const offers = PerkSites.withBankSites(
    PerkSites.withoutUsed(Object.keys(all).filter((k) => k.startsWith('offers:')).flatMap((k) => Object.values(all[k] || {})), all.usedOffers),
    all.bankSites
  );
  const cards = Object.assign({}, ...Object.keys(all).filter((k) => k.startsWith('cards:')).map((k) => all[k] || {}));
  const today = ymd();
  const m = PerkSites.match(url, offers, { today, ...(all.siteTeach || {}) });
  if (!m) return;
  const maybe = !m.sure.length; // only "Maybe" offers: the box asks if it's the same store
  const list = maybe ? m.possible : m.sure;
  if (!list.length) return;

  // First page on this site since Chrome started: the full box. Later pages: the small tab.
  // Closed with ×: nothing until Chrome restarts. (Kept in session storage: gone when Chrome closes.)
  const { boxSeen = {} } = await chrome.storage.session.get('boxSeen');
  if (boxSeen[site] === 'closed' && !now) return;
  const open = now || !boxSeen[site]; // now: you asked for it from the popup
  boxSeen[site] = 'seen';
  await chrome.storage.session.set({ boxSeen });

  // Ready to use first (added), then Capital One's link offers (ready once you start from their link),
  // then not added yet; within each, the best deal on a $100 order.
  const rank = (o) => (o.status === 'added' ? 0 : o.status === 'link' ? 1 : 2);
  const best = (a, b) => rank(a) - rank(b) || (PerkOffers.valueAt(b, 100) ?? 0) - (PerkOffers.valueAt(a, 100) ?? 0);
  const BANK = { chase: 'Chase', amex: 'Amex', citi: 'Citi', wellsfargo: 'Wells Fargo', capitalone: 'Capital One' };
  // "Mark used" in the box sends back a random ref, never the offer's key (which names the card).
  // One ref per offer for as long as Chrome is open (so an older box keeps working), saved one
  // update at a time (two pages loading together don't overwrite each other's refs).
  const shown = list.sort(best).slice(0, 40);
  const refs = await withBoxRefs((boxRefs) => {
    const byKey = new Map(Object.entries(boxRefs).map(([r, k]) => [k, r]));
    const out = new Map();
    for (const o of shown) {
      if (o.status !== 'added' || typeof o.key !== 'string') continue;
      let r = byKey.get(o.key);
      if (!r) {
        r = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
        boxRefs[r] = o.key;
      }
      out.set(o.key, r);
    }
    return out;
  });
  // Two of your cards with the same name ("Freedom Unlimited") get their last digits, so each has its own chip.
  const nameCount = new Map();
  for (const c of Object.values(cards)) nameCount.set(cardName(c), (nameCount.get(cardName(c)) || 0) + 1);
  const shownName = (c, id) => {
    const n = cardName(c, id);
    return nameCount.get(n) > 1 && c?.last4 ? `${n} …${c.last4}` : n;
  };
  const rows = shown.map((o) => ({
    ...(refs.has(o.key) && { ref: refs.get(o.key) }),
    merchant: o.merchant,
    deal: PerkOffers.describe(o) + (o.terms?.catch ? ` · ${o.terms.catch}` : ''),
    // Capital One online offers: not tied to a card here (sources disagree on that), so the chip
    // names the bank, and the box says how to use it.
    ...(o.status === 'link' && { link: true }),
    card: shownName(cards[o.cardId], o.cardId),
    colors: PerkArt.colors(cards[o.cardId]?.product || cards[o.cardId]?.label, o.bank || cards[o.cardId]?.bank),
    added: o.status === 'added',
    bank: BANK[o.bank || cards[o.cardId]?.bank] || 'your bank',
    ...expiryText(o, today),
  }));
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: perkitShowBox,
      args: [{ site: m.site, open, logo: await logo(), maybe, fromC1: rows.some((r) => r.link) && (await cameFromC1(tabId)), stores: PerkSites.group(rows).slice(0, 6) }],
    });
  } catch {} // pages Chrome doesn't let extensions touch (Web Store, settings)
}

// Was this store tab opened while on Capital One Offers (maybe its "Shop now" link, maybe a new tab
// you typed in: Chrome doesn't say)? The box then asks. Needs PerkIt to be allowed on capitaloneoffers.com.
async function cameFromC1(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!Number.isInteger(tab.openerTabId)) return false;
    const opener = await chrome.tabs.get(tab.openerTabId);
    return /^https:\/\/capitaloneoffers\.com\//.test(opener.url || '');
  } catch {
    return false;
  }
}

// Capital One Offers, for "Open Capital One" in the box (you then pick the store's "Shop now" there).
const C1_URL = 'https://capitaloneoffers.com/feed';

// boxRefs (session storage: random ref -> offer key), changed one update at a time.
let refQueue = Promise.resolve();
function withBoxRefs(change) {
  const p = refQueue.then(async () => {
    const { boxRefs = {} } = await chrome.storage.session.get('boxRefs');
    const result = change(boxRefs);
    const keys = Object.keys(boxRefs);
    for (const r of keys.slice(0, Math.max(0, keys.length - 3000))) delete boxRefs[r]; // a ceiling; one ref per offer
    await chrome.storage.session.set({ boxRefs });
    return result;
  });
  refQueue = p.catch(() => {});
  return p;
}

let boxQueue = Promise.resolve();
async function siteBoxChoice(action, site, tabUrl, ref) {
  if (PerkSites.base(site) !== site) return;
  if (action === 'openC1') return void chrome.tabs.create({ url: C1_URL });
  if (action === 'used' || action === 'unused') {
    // "Mark used" (or its Undo) on one card's offer, from the box on this store's site.
    const h = PerkSites.host(tabUrl);
    if (!h || PerkSites.base(h) !== site || typeof ref !== 'string') return;
    const { boxRefs = {} } = await chrome.storage.session.get('boxRefs');
    const key = boxRefs[ref];
    // A click the box made that PerkIt can't match to an offer (e.g. after Chrome restarted): nothing
    // happens on screen, so note it in the health log.
    if (typeof key !== 'string') return PerkLog.daily(null, 'warn', 'box.ref', 'Mark used: offer not found (box older than this Chrome session?)');
    const all = await chrome.storage.local.get(null);
    const offer = Object.keys(all).filter((k) => k.startsWith('offers:')).map((k) => all[k]?.[key]).find(Boolean);
    if (!offer || offer.status !== 'added') return PerkLog.daily(null, 'warn', 'box.ref', 'Mark used: offer gone or not added');
    if (action === 'unused') {
      const { usedOffers = {} } = await chrome.storage.local.get('usedOffers');
      if (key in usedOffers) {
        delete usedOffers[key];
        await chrome.storage.local.set({ usedOffers });
      }
      return;
    }
    // Only an offer this page's box shows (this store's site).
    const [o] = PerkSites.withBankSites([offer], all.bankSites);
    const m = PerkSites.match(tabUrl, [o], { today: ymd(), ...(all.siteTeach || {}) });
    if (!m || ![...m.sure, ...m.possible].includes(o)) return;
    await markUsed([key], { [key]: offer.expiry?.date || '' });
    return;
  }
  if (action === 'yes' || action === 'no') {
    // Only for the site of the tab that asked, and only for its "Maybe" offers.
    const h = PerkSites.host(tabUrl);
    if (!h || PerkSites.base(h) !== site) return;
    const all = await chrome.storage.local.get(null);
    const offers = PerkSites.withBankSites(
      Object.keys(all).filter((k) => k.startsWith('offers:')).flatMap((k) => Object.values(all[k] || {})),
      all.bankSites
    );
    const t = all.siteTeach || {};
    const m = PerkSites.match(tabUrl, offers, { today: ymd(), ...t });
    const keys = [...new Set((m?.possible || []).map((o) => PerkSites.key(o.merchant)))];
    if (!keys.length) return;
    const taught = { ...(t.taught || {}) };
    const hidden = { ...(t.hidden || {}) };
    const into = action === 'yes' ? taught : hidden;
    const from = action === 'yes' ? hidden : taught;
    into[site] = [...new Set([...(into[site] || []), ...keys])];
    if (from[site]) from[site] = from[site].filter((k) => !keys.includes(k));
    for (const o of [taught, hidden]) for (const s of Object.keys(o)) if (!o[s].length) delete o[s];
    await chrome.storage.local.set({ siteTeach: { taught, hidden } });
    return;
  }
  if (action === 'off') {
    // "Don't show on this site": only for the site of the tab that asked. Undo: the popup on that site.
    const h = PerkSites.host(tabUrl);
    if (!h || PerkSites.base(h) !== site) return;
    const { siteBoxOff = {} } = await chrome.storage.local.get('siteBoxOff');
    await chrome.storage.local.set({ siteBoxOff: { ...siteBoxOff, [site]: true } });
    return;
  }
  if (action === 'closed') {
    const { boxSeen = {} } = await chrome.storage.session.get('boxSeen');
    await chrome.storage.session.set({ boxSeen: { ...boxSeen, [site]: 'closed' } });
  }
}

// "Used it": { offer key: its end date } (the date lets PerkIt forget the mark once the offer ends).
async function markUsed(keys, dates) {
  const { usedOffers = {} } = await chrome.storage.local.get('usedOffers');
  for (const k of keys) usedOffers[k] = dates[k] ?? '';
  await chrome.storage.local.set({ usedOffers });
}

// Each finished page load in a normal tab (Chrome only tells PerkIt the address once you've allowed it).
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'complete' && /^https?:/.test(tab.url || '')) maybeShowBox(tabId, tab.url).catch(() => {});
});
