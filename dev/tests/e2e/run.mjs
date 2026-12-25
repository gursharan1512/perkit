// PerkIt end to end: the real extension in a throwaway headless Chrome, with made-up offers, on
// fake bank and store websites served at their real addresses (server.mjs; pages/).
// Part 1, as a new user, each bank's whole run, the way you'd use PerkIt:
//   - Chase: popup → Add all offers (Fast mode) → Chase signs you out partway → you sign in → it finishes
//   - Amex: the new-offers box on Amex's page → Add (Fast mode)
//   - Citi: popup → Add (Fast mode), Citi's add service is down → PerkIt clicks instead
//   - Wells Fargo: popup → Add (Fast mode)
//   each: what the bank's server got (adds, clicks, bad requests), the run's message, the popup after
//   (My offers, search, My cards) and the store box for that bank's offers
// Part 2, with made-up offers of every kind, every place you'd look for an offer:
//   - a bank page saves offers (fake Capital One Offers page, PerkIt's real scripts)
//   - My offers: the list, its count, search (by store, bank, card), used and ended offers hidden
//   - My cards: every bank and card
//   - Add offers: every bank's tile
//   - the popup on a bank page (Capital One view)
//   - store websites: the icon number, the box on the page (and its text), the popup's store section
// Run from the PerkIt folder:  node dev/tests/e2e/run.mjs [folder for screenshots]
// Prints each check, then "E2E: N passed, M failed". Exit code 1 if any failed.
// Chrome 137+ ignores --load-extension, so this loads PerkIt through the DevTools pipe, from a copy
// whose manifest already has all-sites access (only a person can grant it in Chrome's prompt).
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { start as startServer, banks, reset as resetBanks } from './server.mjs';

const ROOT = process.cwd();
const OUT = resolve(process.argv[2] || mkdtempSync(join(tmpdir(), 'perkit-e2e-out-')));
mkdirSync(OUT, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'perkit-e2e-'));
const ext = join(tmp, 'ext');
// PERKIT_EXT=<folder>: test that folder instead, e.g. the unzipped store upload (dev/store/zip.sh).
const SRC = resolve(process.env.PERKIT_EXT || ROOT);
cpSync(SRC, ext, { recursive: true, filter: (p) => !/\/(dev|\.git)(\/|$)/.test(p.slice(SRC.length)) });
const man = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
man.host_permissions = [...man.host_permissions, 'https://*/*', 'http://*/*'];
writeFileSync(join(ext, 'manifest.json'), JSON.stringify(man));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(tmp, 'k.pem'), '-out', join(tmp, 'c.pem'), '-days', '1', '-subj', '/CN=test'], { stdio: 'ignore' });
const PORT = 18453;
const srv = startServer({ cert: join(tmp, 'c.pem'), key: join(tmp, 'k.pem'), port: PORT });

const ch = spawn(
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', `--user-data-dir=${join(tmp, 'profile')}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', `--host-resolver-rules=MAP * 127.0.0.1:${PORT}`, '--ignore-certificate-errors', '--window-size=1200,760', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }
);
const out = ch.stdio[3], inp = ch.stdio[4];
let buf = '';
const waiters = new Map();
let id = 0;
inp.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\0')) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.id && waiters.has(m.id)) (waiters.get(m.id)(m), waiters.delete(m.id));
  }
});
const send = (method, params = {}, sessionId) =>
  new Promise((r) => {
    const n = ++id;
    waiters.set(n, r);
    out.write(JSON.stringify({ id: n, method, params, ...(sessionId && { sessionId }) }) + '\0');
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ev = async (sid, expr, userGesture = false) => {
  const r = (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture }, sid)).result;
  if (r?.exceptionDetails) throw new Error(`${expr.slice(0, 60)}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r?.result?.value;
};
const results = [];
const check = (name, ok, got) => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  (got: ${JSON.stringify(got)})`}`);
};
const finish = (code) => {
  try { ch.kill(); srv.close(); rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exit(code);
};
setTimeout(() => (console.log('E2E: timed out'), finish(1)), 900000);

// ---------- made-up data: every kind of offer ----------
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const cards = {
  'cards:chase': { 'chase-1111': { id: 'chase-1111', bank: 'chase', label: 'Freedom Unlimited …1111', product: 'Freedom Unlimited', last4: '1111' } },
  'cards:amex': {
    'amex-11001': { id: 'amex-11001', bank: 'amex', label: 'Gold Card …11001', product: 'Gold Card', last4: '11001' },
    'amex-22002': { id: 'amex-22002', bank: 'amex', label: 'Blue Cash Everyday® …22002', product: 'Blue Cash Everyday®', last4: '22002' },
  },
  'cards:citi': { 'citi-3333': { id: 'citi-3333', bank: 'citi', label: 'Custom Cash …3333', product: 'Custom Cash', last4: '3333' } },
  'cards:wellsfargo': { 'wellsfargo-card': { id: 'wellsfargo-card', bank: 'wellsfargo', label: 'Wells Fargo card', product: 'Wells Fargo card' } },
};
const o = (bank, cardId, id, merchant, status, deal, extra = {}) => ({ key: `${bank}|${cardId}|${id}`, bank, cardId, bankOfferId: id, merchant, status, deal, firstSeenAt: day(-3), lastSeenAt: day(0), ...extra });
const list = [
  o('chase', 'chase-1111', 'A1', 'Store Alpha', 'added', '$10 cash back', { bankSite: 'alphaone.com', expiry: { date: day(30), source: 'exact' }, terms: { minSpend: 50 } }),
  o('chase', 'chase-1111', 'B1', 'Store Beta', 'available', '5% cash back', { bankSite: 'betatwo.com', expiry: { date: day(20), source: 'exact' } }),
  o('amex', 'amex-11001', 'G1', 'Store Gamma', 'added', 'Earn $15 back', { bankSite: 'gammathree.com', expiry: { date: day(40), source: 'exact' }, terms: { minSpend: 75 } }),
  o('amex', 'amex-22002', 'G2', 'Store Gamma', 'added', 'Earn $15 back', { bankSite: 'gammathree.com', expiry: { date: day(40), source: 'exact' }, terms: { minSpend: 75 } }),
  o('amex', 'amex-11001', 'D1', 'Store Delta', 'added', 'Earn $5 back', { bankSite: 'deltafour.com', expiry: { date: day(10), source: 'exact' } }), // marked used
  o('citi', 'citi-3333', 'E1', 'Store Epsilon', 'added', '$20 cash back', { bankSite: 'epsilonfive.com', expiry: { date: day(-2), source: 'exact' } }), // ended
  o('wellsfargo', 'wellsfargo-card', 'Z1', 'Store Zeta', 'added', '10% cash back', { expiry: { date: day(25), source: 'exact' } }), // no website known
];
const offers = {};
for (const x of list) (offers[`offers:${x.bank}`] ||= {})[x.key] = x;
const seed = { meta: { schemaVersion: 4, banks: [] }, prefs: { siteBox: true }, ...cards, ...offers, usedOffers: { 'amex|amex-11001|D1': day(10) } };

// ---------- helpers ----------
const target = async (url, background = false) => {
  const { targetId } = (await send('Target.createTarget', { url, background })).result;
  const sid = (await send('Target.attachToTarget', { targetId, flatten: true })).result.sessionId;
  return { targetId, sid };
};
const close = (t) => send('Target.closeTarget', { targetId: t.targetId });
const shot = async (t, file) => {
  const png = (await send('Page.captureScreenshot', { format: 'png' }, t.sid)).result?.data;
  if (png) writeFileSync(join(OUT, file), Buffer.from(png, 'base64'));
};
// Text of PerkIt's box on a store page (it's in a closed shadow root: DevTools can still read it).
// Text of a box in a closed shadow root, by its host's id.
const shadowText = async (t, id) => {
  await send('DOM.disable', {}, t.sid); // a fresh copy of the page, not the one read last time
  await send('DOM.enable', {}, t.sid);
  const { root } = (await send('DOM.getDocument', { depth: -1, pierce: true }, t.sid)).result;
  let host = null;
  const find = (n) => {
    if (host) return;
    if (n.attributes && n.attributes.includes('id') && n.attributes[n.attributes.indexOf('id') + 1] === id) host = n;
    for (const k of [...(n.children || []), ...(n.shadowRoots || [])]) find(k);
  };
  find(root);
  if (!host?.shadowRoots?.[0]) return host ? '' : null;
  // The text you'd see (innerText skips hidden parts), read from the closed shadow root through CDP.
  const { object } = (await send('DOM.resolveNode', { backendNodeId: host.shadowRoots[0].backendNodeId }, t.sid)).result;
  const r = await send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { return (this.querySelector(".box") || {}).innerText || ""; }', returnByValue: true }, t.sid);
  return String(r.result?.result?.value || '').replace(/\s+/g, ' ').trim();
};
const boxText = async (t) => {
  await send('DOM.enable', {}, t.sid);
  const { root } = (await send('DOM.getDocument', { depth: -1, pierce: true }, t.sid)).result;
  let box = null;
  const find = (n) => {
    if (box) return;
    if (n.attributes && n.attributes[n.attributes.indexOf('id') + 1] === 'perkit-site-box' && n.attributes.includes('id')) box = n;
    for (const k of [...(n.children || []), ...(n.shadowRoots || [])]) find(k);
  };
  find(root);
  if (!box) return null;
  const parts = [];
  const walk = (n) => {
    if (n.nodeType === 3) parts.push(n.nodeValue);
    if (n.nodeName === 'STYLE') return;
    for (const k of [...(n.shadowRoots || []), ...(n.children || [])]) walk(k);
  };
  walk(box);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
};
// The popup, as a tab behind the active one (so "the tab you're on" is that one).
const popup = async () => {
  const t = await target(`chrome-extension://${extId}/popup/popup.html`, true);
  await sleep(1500);
  return t;
};
const rows = (t) => ev(t.sid, `[...document.querySelectorAll('#list > li.offer')].map((li) => li.textContent.replace(/\\s+/g, ' ').trim())`);
const search = async (t, q) => {
  await ev(t.sid, `(() => { const s = document.getElementById('search'); s.value = ${JSON.stringify(q)}; s.dispatchEvent(new Event('input')); })()`);
  await sleep(400);
  return rows(t);
};
const has = (arr, ...words) => (arr || []).some((r) => words.every((w) => r.includes(w)));

// ---------- run ----------
await sleep(1500);
const extId = (await send('Extensions.loadUnpacked', { path: ext })).result?.id;
if (!extId) (console.log('E2E: could not load PerkIt'), finish(1));
await sleep(2500);
const swT = (await send('Target.getTargets')).result.targetInfos.find((x) => x.type === 'service_worker' && x.url.includes(extId));
const sw = (await send('Target.attachToTarget', { targetId: swT.targetId, flatten: true })).result.sessionId;
// Close the welcome page a first install opens.
const welcome = (await send('Target.getTargets')).result.targetInfos.filter((t) => t.url.includes('/welcome/'));
check('First install opens the welcome page', welcome.length === 1, welcome.map((t) => t.url));
for (const t of welcome) await send('Target.closeTarget', { targetId: t.targetId });
// ================= Part 1: each bank's whole run, as a new user =================
const store1 = (k) => ev(sw, `chrome.storage.local.get(${JSON.stringify(k)}).then((s) => s[${JSON.stringify(k)}] ?? null)`);
const waitFor = async (fn, ms, every = 1000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(every);
  }
};
// The run's last message, once it's finished ('done' or 'stopped'), or what it is after ms.
const runEnds = (bank, ms = 120000) => waitFor(async () => { const st = await store1(`status:${bank}`); return st && (st.state === 'done' || st.state === 'stopped') && !(await store1(`run:${bank}`)) ? st : null; }, ms).then(async (st) => st || store1(`status:${bank}`));
const bankOffers = (bank) => ev(sw, `chrome.storage.local.get('offers:${bank}').then((s) => Object.values(s['offers:${bank}'] || {}).map((o) => ({ m: o.merchant, s: o.status, by: !!o.addedByPerkIt, via: o.addedVia || null, min: o.terms?.minSpend ?? null })))`);
const navigate = (t, url) => send('Page.navigate', { url }, t.sid);
// Open PerkIt on a bank's tab, check its Add offers view, press Add.
async function popupAdd(name, bank, expectCard) {
  const p = await popup();
  const v = await waitFor(() => ev(p.sid, `document.getElementById('buttons').hidden || /Reading your cards/.test(document.getElementById('cards').textContent) ? null : ({ cards: document.getElementById('cards').textContent.replace(/\\s+/g, ' ').trim(), noSwitch: !document.getElementById('fastMode') && !document.getElementById('fastRow'), button: document.getElementById('addAll').textContent, disabled: document.getElementById('addAll').disabled })`), 15000);
  check(`${name}: popup on its offers page shows the card and Add`, v && v.cards.includes(expectCard) && !v.disabled, v);
  check(`${name}: no Fast mode switch (always on)`, v?.noSwitch, v);
  await ev(p.sid, `document.getElementById('addAll').click()`);
  await sleep(1500);
  const running = await ev(p.sid, `({ status: !document.getElementById('statusBox').hidden && document.getElementById('status').textContent, stop: !document.getElementById('stop').hidden })`);
  check(`${name}: popup shows progress and Stop after Add`, running?.stop || /Adding|Saving|Added/.test(running?.status || ''), running);
  await close(p);
}
// After a run: the popup lists the added offers, search finds them, My cards has the card.
async function afterRun(name, prefix, n, card) {
  const blank = await target('https://www.nothing-here.com/');
  await sleep(1500);
  const p = await popup();
  await ev(p.sid, `document.getElementById('tabList').click()`);
  await sleep(600);
  const r = await search(p, prefix);
  check(`${name}: My offers lists all ${n} added offers`, r?.length === n && r.every((x) => x.includes(card)), r);
  await ev(p.sid, `document.getElementById('tabCards').click()`);
  await sleep(600);
  const mc = await ev(p.sid, `document.getElementById('myCards').textContent.replace(/\\s+/g, ' ')`);
  check(`${name}: My cards shows ${card} with ${n} offers added`, mc?.includes(card) && mc.includes(`${n} offers added`), mc);
  await close(p);
  await close(blank);
}

await ev(sw, `chrome.storage.local.clear().then(() => 'set')`);
resetBanks();

// --- Chase: popup → Add → signed out partway → sign in → finishes ---
banks.chase.signOutAfter = 2;
const CHASE = 'https://secure.chase.com/web/auth/dashboard#/dashboard/merchantOffers/offer-hub?accountId=111';
const chase = await target(CHASE);
await sleep(5000);
await popupAdd('Chase', 'chase', 'Freedom Unlimited');
const waiting = await waitFor(async () => { const st = await store1('status:chase'); return st?.state === 'waiting' ? st : null; }, 60000);
check('Chase: signed out partway → "sign in again and PerkIt will continue"', /signed you out\. Sign in again/.test(waiting?.text || ''), waiting || (await store1('status:chase')));
banks.chase.signedOut = false; // you sign in; Chase takes you back to the offers page
await send('Page.reload', { ignoreCache: true }, chase.sid);
let st = await runEnds('chase');
check('Chase: after signing in, the run finishes: "Added 4 offers."', /^Added 4 offers\./.test(st?.text || ''), st);
check('Chase: server got 4 adds, no clicks, no bad requests', banks.chase.reco === 4 && banks.chase.clicks === 0 && banks.chase.bad === 0 && banks.chase.enrolled.length === 6, { reco: banks.chase.reco, clicks: banks.chase.clicks, bad: banks.chase.bad, enrolled: banks.chase.enrolled });
let got = await bankOffers('chase');
check('Chase: all 6 got as added, 4 by PerkIt, with min spend', got?.length === 6 && got.every((o) => o.s === 'added' && o.min === 40) && got.filter((o) => o.by).length === 4, got);
await close(chase);
await afterRun('Chase', 'chase store', 6, 'Freedom Unlimited');

// --- Amex: the new-offers box on its page → Add ---
const amex = await target('https://global.americanexpress.com/offers/eligible?opaqueAccountId=TOK1TOK1TOK1ABC');
const remindText = await waitFor(() => ev(amex.sid, `(() => { const b = [...document.querySelectorAll('[data-perkit]')].find((x) => /not added yet/.test(x.innerText)); return b ? b.innerText.replace(/\\s+/g, ' ') : null; })()`), 30000);
check('Amex: new-offers box on its page: "4 offers not added yet on Gold Card"', /4 offers not added yet on Gold Card/.test(remindText || ''), remindText);
await shot(amex, 'amex-reminder.png');
const pressed = await ev(amex.sid, `(() => { const b = [...document.querySelectorAll('[data-perkit] button')].find((x) => /^add/i.test(x.textContent.trim())); if (b) b.click(); return b?.textContent.trim() || null; })()`);
check('Amex: the box has an Add button', !!pressed, pressed);
st = await runEnds('amex');
check('Amex: run from the box: "Added 4 offers."', /^Added 4 offers\./.test(st?.text || ''), st);
check('Amex: server got 4 adds, no clicks, no bad requests', banks.amex.enroll === 4 && banks.amex.clicks === 0 && banks.amex.bad === 0 && banks.amex.enrolled.length === 6, { enroll: banks.amex.enroll, clicks: banks.amex.clicks, bad: banks.amex.bad });
got = await bankOffers('amex');
check('Amex: all 6 got as added', got?.length === 6 && got.every((o) => o.s === 'added'), got);
await sleep(3000);
const remindAfter = await ev(amex.sid, `[...document.querySelectorAll('[data-perkit]')].some((x) => /not added yet/.test(x.innerText))`);
check('Amex: no new-offers box right after a clean run', remindAfter === false, remindAfter);
await close(amex);
await afterRun('Amex', 'amex store', 6, 'Gold Card');

// --- Citi: popup → Add, its add service is down → PerkIt clicks instead ---
banks.citi.mode = 'broken';
const citi = await target('https://online.citi.com/US/ag/products-offers/merchantoffers');
await sleep(5000);
// First with the hidden developer switch: Fast mode fails → PerkIt stops, clicks nothing.
await ev(sw, `chrome.storage.local.set({ dev: { fastOnly: true } })`);
await popupAdd('Citi', 'citi', 'Custom Cash');
st = await runEnds('citi');
check('Citi (developer switch): Fast mode failed → stopped instead of clicking, says why', /Developer test: Fast mode left 4 offers/.test(st?.text || '') && /3 adds failed/.test(st?.text || ''), st);
check('Citi (developer switch): no clicks, the 4 offers stay', banks.citi.clicks === 0 && banks.citi.enrolled.length === 2, { clicks: banks.citi.clicks, enrolled: banks.citi.enrolled.length });
await ev(sw, `chrome.storage.local.remove('dev')`);
banks.citi.enroll = 0;
await send('Page.reload', { ignoreCache: true }, citi.sid);
await sleep(5000);
// Then as users get it: Fast mode fails → PerkIt clicks the rest.
await popupAdd('Citi', 'citi', 'Custom Cash');
st = await runEnds('citi');
check(`Citi: Fast mode failed → added by clicking, says "Added 4 offers." (no Fast mode talk)`, /^Added 4 offers\./.test(st?.text || '') && !/Fast mode/.test(st?.text || ''), st);
check('Citi: server got 3 failed adds, then 4 clicks', banks.citi.enroll === 3 && banks.citi.clicks === 4 && banks.citi.enrolled.length === 6 && banks.citi.bad === 0, { enroll: banks.citi.enroll, clicks: banks.citi.clicks, bad: banks.citi.bad });
got = await bankOffers('citi');
check('Citi: all 6 got as added', got?.length === 6 && got.every((o) => o.s === 'added'), got);
await close(citi);
await afterRun('Citi', 'citi store', 6, 'Custom Cash');

// --- Wells Fargo: popup → Add ---
const wf = await target('https://web.secure.wellsfargo.com/auth/deals-portal');
await sleep(5000);
await popupAdd('Wells Fargo', 'wellsfargo', 'Wells Fargo card');
st = await runEnds('wellsfargo');
check('Wells Fargo: "Added 3 offers."', /^Added 3 offers\./.test(st?.text || ''), st);
check('Wells Fargo: server got 3 activations, no tile clicks, no bad requests', banks.wellsfargo.calls === 3 && banks.wellsfargo.clicks === 0 && banks.wellsfargo.bad === 0, { calls: banks.wellsfargo.calls, clicks: banks.wellsfargo.clicks, bad: banks.wellsfargo.bad });
got = await bankOffers('wellsfargo');
check('Wells Fargo: 4 deals got as added', got?.filter((o) => o.s === 'added').length === 4, got);
await close(wf);
await afterRun('Wells Fargo', 'wf ', 4, 'Wells Fargo card');

// --- Health log: each run recorded ---
const health = await ev(sw, `chrome.storage.local.get(null).then((s) => Object.fromEntries(['chase', 'amex', 'citi', 'wellsfargo'].map((b) => [b, s['health:' + b]?.runs?.at(-1) || null])))`);
for (const b of ['chase', 'amex', 'citi', 'wellsfargo']) check(`Activity log has the ${b} run`, health?.[b]?.result === 'done', health?.[b]);

// ================= Part 2: every kind of offer, every place you'd look =================
await ev(sw, `chrome.storage.local.clear().then(() => chrome.storage.local.set(${JSON.stringify(seed)})).then(() => 'set')`);
await sleep(5000); // icon rules are rebuilt a few seconds after offers change

// 1. A bank page saves its offers (Capital One Offers: PerkIt's registered scripts, the page's own requests)
const regs = await ev(sw, `chrome.scripting.getRegisteredContentScripts().then((r) => r.map((x) => x.id))`);
check('Capital One: page scripts registered when allowed', regs?.includes('perkit-c1') && regs?.includes('perkit-c1-page'), regs);
// Like the real page: the address is just /feed; the view id is only in the page's own list request.
const c1 = await target('https://capitaloneoffers.com/feed');
await sleep(5000);
const saved = await ev(sw, `chrome.storage.local.get(['offers:capitalone', 'cards:capitalone']).then((s) => ({ offers: Object.values(s['offers:capitalone'] || {}), cards: Object.values(s['cards:capitalone'] || {}).map((c) => c.label), raw: JSON.stringify(s) }))`);
check('Capital One: saves all offers from both pages of its list', saved?.offers?.length === 6, saved?.offers?.length);
check('Capital One: card name read from the page', saved?.cards?.join() === 'Savor …1234', saved?.cards);
check('Capital One: online = link, in-store = instore', saved?.offers?.filter((x) => x.status === 'link').length === 4 && saved?.offers?.filter((x) => x.status === 'instore').length === 2, saved?.offers?.map((x) => x.status));
check('Capital One: no account fields or offer ids kept', !/SECRET|IDID/.test(saved?.raw || ''), 'leak');
const self = await ev(c1.sid, `new Promise((res) => { document.addEventListener('perkit:self-check-result', (e) => res(JSON.parse(e.detail)), { once: true }); document.dispatchEvent(new CustomEvent('perkit:self-check')); setTimeout(() => res(null), 3000); })`);
check('Capital One: self-check answers', self?.seen === 6 && self?.online === 4 && self?.inStore === 2, self);
check('Capital One: "Shop Now" teaser not saved', !saved?.offers?.some((x) => /Teaser/.test(x.merchant)), saved?.offers?.map((x) => x.merchant));
// Terms: only dollar offers ($15 back, Up to $50 back, Spend $5 earn $5), one at a time, 4-5 s apart.
let det = null;
for (let i = 0; i < 25 && !(det?.length >= 4); i++) {
  await sleep(2000);
  det = banks.c1.details;
}
await sleep(6000); // nothing more should come
det = banks.c1.details;
check('Capital One terms: one request per dollar offer (4), none for % offers or the teaser', det?.length === 4 && !det.some((d) => /storeaaa|storeddd|teaser/.test(d.site)), det);
check('Capital One terms: in-store offers asked as cardLinked, online as affiliate', det?.filter((d) => d.kind === 'cardLinked').map((d) => d.site).sort().join() === 'coffeeplace.com,storebbb.com', det);
check("Capital One terms: the page's own view id and cookies", det?.every((d) => d.view === 'v1-test-0001' && d.cookie), det);
const tsaved = await ev(sw, `chrome.storage.local.get('offers:capitalone').then((s) => Object.values(s['offers:capitalone'] || {}).map((o) => ({ id: o.bankOfferId, terms: o.terms, expiry: o.expiry })))`);
const tg = tsaved?.find((o) => o.id === 'gammathree.com|online');
const tb = tsaved?.find((o) => o.id === 'storebbb.com|instore');
check('Capital One terms: Store Gamma minimum $10, new customers only, end date', tg?.terms?.minSpend === 10 && tg.terms.newOnly && tg.terms.catch === 'New customers only' && /^\d{4}-\d{2}-\d{2}$/.test(tg.expiry?.date || ''), tg);
check('Capital One terms: Store B in store "$5 back on $25+" from its reward tier, use-by date, still in-store', tb?.terms?.minSpend === 25 && tb.terms.tiers?.[0]?.reward === '$5 back' && tb.terms.channel === 'in-store' && !tb.terms.newOnly && /^\d{4}-\d{2}-\d{2}$/.test(tb.expiry?.date || ''), tb);
check('Capital One terms: the 4 dollar offers have terms', tsaved?.filter((o) => o.terms?.at).map((o) => o.id).sort().join() === 'coffeeplace.com|instore,gammathree.com|online,storebbb.com|instore,storebbb.com|online', tsaved?.map((o) => o.id + ':' + !!o.terms?.at));
check('Capital One terms: no account fields or offer ids kept', !/SECRET|IDID/.test(JSON.stringify(tsaved || '')), 'leak');
const c1T = await ev(sw, `chrome.storage.local.get('c1Terms').then((s) => s.c1Terms)`);
check("Capital One terms: today's count is 4, reading done", c1T?.used === 4 && c1T.state === 'done', c1T);

const ST = `document.querySelector('#c1Terms .state-text')?.textContent + ' | ' + document.querySelector('#c1Terms .words')?.textContent`;
// 1b. Capital One's offers login page (signed out): a tip with the one click that comes back here.
const c1login = await target('https://capitaloneoffers.com/login');
await sleep(3000);
const tip = await shadowText(c1login, 'perkit-c1-login-tip');
check('Capital One login page: tip says sign in, then press View all offers', /Offers open from your account page/.test(tip || '') && /Sign in to Capital One\./.test(tip) && /View all offers/.test(tip) && /Activate shopping offers/.test(tip), tip);
await shot(c1login, 'c1-login-tip.png');
await close(c1login);
const c1feedTip = await shadowText(c1, 'perkit-c1-login-tip');
check('Capital One offers page: no login tip', c1feedTip === null, c1feedTip);

// 2. The popup on that bank page
let p = await popup();
const c1View = await ev(p.sid, `({ shown: !document.getElementById('c1Box').hidden, text: document.getElementById('c1Text').textContent, allow: !document.getElementById('c1Allow').hidden, buttons: !document.getElementById('buttons').hidden })`);
check('Popup on Capital One: its own view, no Add buttons', c1View?.shown && !c1View?.buttons && !c1View?.allow, c1View);
check('Popup on Capital One: says what was saved', /^4 online, 2 in store, from your Savor card\./.test(c1View?.text || ''), c1View?.text);
const c1Terms = await ev(p.sid, `${ST} + ' | bar ' + document.querySelector('#c1Terms .bar').hidden`);
check('Popup on Capital One: "All saved", no bar', c1Terms === 'All saved | All 4 have their minimum spend and catches. | bar true', c1Terms);
await shot(p, 'popup-capitalone.png');
await close(p);

// 2b. Terms: Stop, the daily allowance, and Capital One's block. Forget the terms first (as if new offers).
const forget = `chrome.storage.local.get('offers:capitalone').then((s) => { for (const o of Object.values(s['offers:capitalone'])) delete o.terms; return chrome.storage.local.set({ 'offers:capitalone': s['offers:capitalone'], c1Terms: {} }); })`;
const reloadC1 = async () => {
  await send('Page.reload', { ignoreCache: true }, c1.sid);
  await sleep(3500); // the list is saved, reading starts
};
await ev(sw, forget);
let n0 = banks.c1.details.length;
await reloadC1();
const stripRead = await shadowText(c1, 'perkit-c1-strip');
check('Capital One page while reading: strip says "Reading offer terms", N of 4', /Reading offer terms [0-3] of 4 saved × Stop Keep this tab open\./.test(stripRead || ''), stripRead);
await shot(c1, 'c1-strip-reading.png');
p = await popup();
const readingText = await ev(p.sid, `({ s: ${ST}, stop: !document.getElementById('c1Stop').hidden, bar: !document.querySelector('#c1Terms .bar').hidden })`);
check('Popup while reading: "Reading" pill, live bar, Stop button', readingText?.bar && readingText.stop && /^Reading \| [0-3] of 4 saved\. Keep this tab open\.$/.test(readingText.s || ''), readingText);
await shot(p, 'popup-c1-reading.png');
await ev(p.sid, `document.getElementById('c1Stop').click(), true`);
await sleep(7000);
const afterStop = banks.c1.details.length - n0;
const stopText = await ev(p.sid, `${ST}`);
check('Stop: reading stops (fewer than 4 asked)', afterStop >= 1 && afterStop < 4, afterStop);
check('Stop: "Stopped" pill, more tomorrow', /^Stopped \| [1-3] of 4 saved\. More tomorrow\.$/.test(stopText || ''), stopText);
const stripStop = await shadowText(c1, 'perkit-c1-strip');
check('Stop: the strip on the page says Stopped, no Stop button', /Stopped [1-3] of 4 saved × Resumes tomorrow\.$/.test(stripStop || ''), stripStop);
await shot(c1, 'c1-strip-stopped.png');
await sleep(8000);
const stripGone = await shadowText(c1, 'perkit-c1-strip');
check('Stop: the strip goes away by itself', stripGone === null, stripGone);
await close(p);
n0 = banks.c1.details.length;
await reloadC1();
await sleep(6000);
check('Stop: a refresh the same day reads nothing more', banks.c1.details.length === n0, banks.c1.details.length - n0);

// Daily allowance used up: nothing asked.
await ev(sw, `chrome.storage.local.set({ c1Terms: { day: ${JSON.stringify(new Date().toISOString().slice(0, 10))}, used: 50, state: 'done', at: new Date().toISOString() } })`);
await ev(sw, `chrome.storage.local.get('c1Terms').then((s) => s.c1Terms.day)`).then(async (d) => {
  // PerkStore.ymd() is the local date: use the same in the test.
  const local = await ev(sw, `(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })()`);
  if (d !== local) await ev(sw, `chrome.storage.local.set({ c1Terms: { day: '${local}', used: 50, state: 'done', at: new Date().toISOString() } })`);
});
n0 = banks.c1.details.length;
await reloadC1();
await sleep(6000);
check('Daily allowance: all used today, nothing asked', banks.c1.details.length === n0, banks.c1.details.length - n0);
p = await popup();
const fullText = await ev(p.sid, `${ST}`);
check('Daily allowance: "Resumes tomorrow" pill', /^Resumes tomorrow \| \d of 4 saved\. Capital One allows only a few a day\.$/.test(fullText || ''), fullText);
await close(p);

// Capital One blocks (429, retry in an hour): PerkIt stops at once and waits.
await ev(sw, `chrome.storage.local.set({ c1Terms: {} })`);
banks.c1.block = true;
n0 = banks.c1.details.length;
await reloadC1();
await sleep(5000);
const blk = await ev(sw, `chrome.storage.local.get('c1Terms').then((s) => ({ ...s.c1Terms, inMin: Math.round((s.c1Terms.blockedUntil - Date.now()) / 60000) }))`);
check('Block: one request, then stops', banks.c1.details.length - n0 === 1, banks.c1.details.length - n0);
check('Block: waits the time Capital One gives (about 60 min)', blk?.state === 'blocked' && blk.inMin >= 58 && blk.inMin <= 60, blk);
p = await popup();
const blkText = await ev(p.sid, `${ST} + ' | bar ' + document.querySelector('#c1Terms .bar').hidden`);
check('Block: popup says Capital One paused it, until when', /^Resumes .*\d:\d\d[\s\u202f]?[AP]M \| \d of 4 saved\. Capital One allows only a few a day\. \| bar true$/.test(blkText || ''), blkText);
await shot(p, 'popup-c1-blocked.png');
await close(p);
banks.c1.block = false;
n0 = banks.c1.details.length;
await reloadC1();
await sleep(6000);
check('Block: a refresh while blocked asks nothing', banks.c1.details.length === n0, banks.c1.details.length - n0);

// A dollar offer saved earlier that this page hasn't loaded yet (Capital One loads its list as you
// scroll): its terms are read too, not only the offers on screen.
await ev(sw, forget);
await ev(sw, `chrome.storage.local.get('offers:capitalone').then((s) => { const all = s['offers:capitalone']; const o = Object.values(all).find((x) => x.status === 'link' && /\\$/.test(x.deal)); for (const [site, name] of [['savedearlier.com', 'Saved Earlier'], ['nodetails.com', 'No Details']]) { const key = o.key.replace(o.bankSite, site); all[key] = { ...o, key, bankOfferId: o.bankOfferId.replace(o.bankSite, site), bankSite: site, merchant: name, merchantKey: name.toLowerCase() }; } return chrome.storage.local.set({ 'offers:capitalone': all }); })`);
n0 = banks.c1.details.length;
await reloadC1();
await sleep(26000);
const early = banks.c1.details.slice(n0);
const earlyTerms = await ev(sw, `chrome.storage.local.get('offers:capitalone').then((s) => !!Object.values(s['offers:capitalone']).find((o) => o.bankSite === 'savedearlier.com')?.terms?.at)`);
check('Saved earlier, not on screen: its terms are read too (6 asked)', early.length === 6 && early.some((d) => d.site === 'savedearlier.com') && earlyTerms, { asked: early.map((d) => d.site), earlyTerms });
// Capital One has no details for one (500, like some real sign-up offers): noted, not asked again.
const none = await ev(sw, `chrome.storage.local.get('offers:capitalone').then((s) => Object.values(s['offers:capitalone']).find((o) => o.bankSite === 'nodetails.com')?.termsNone || null)`);
check('No details from Capital One (500): PerkIt notes it', /^\d{4}-\d{2}-\d{2}$/.test(none || ''), none);
p = await popup();
const noneText = await ev(p.sid, `${ST}`);
check('Popup: "All read", says Capital One has no terms for 1', /^All read \| 5 of 6 saved\. Capital One has no terms for 1\.$/.test(noneText || ''), noneText);
await shot(p, 'popup-c1-none.png');
await close(p);
await ev(sw, `chrome.storage.local.set({ c1Terms: {} })`);
n0 = banks.c1.details.length;
await reloadC1();
await sleep(6000);
check('No details: not asked again on the next visit', !banks.c1.details.slice(n0).some((d) => d.site === 'nodetails.com'), banks.c1.details.slice(n0).map((d) => d.site));
await ev(sw, `chrome.storage.local.get('offers:capitalone').then((s) => { const all = s['offers:capitalone']; for (const k of Object.keys(all)) if (['savedearlier.com', 'nodetails.com'].includes(all[k].bankSite)) delete all[k]; return chrome.storage.local.set({ 'offers:capitalone': all }); })`);

// Two Capital One tabs: only one reads (the daily allowance isn't spent twice).
await ev(sw, forget);
n0 = banks.c1.details.length;
await send('Page.reload', { ignoreCache: true }, c1.sid);
await sleep(2500);
const c1b = await target('https://capitaloneoffers.com/feed');
await sleep(9000);
const [stripA, stripB] = [await shadowText(c1, 'perkit-c1-strip'), await shadowText(c1b, 'perkit-c1-strip')];
check('Two Capital One tabs: both show the reading strip', /Reading offer terms/.test(stripA || '') && /Reading offer terms/.test(stripB || ''), { stripA, stripB });
await sleep(16000);
const two = banks.c1.details.slice(n0);
check('Two Capital One tabs: one reads, each dollar offer asked once', two.length === 4 && new Set(two.map((d) => d.site + d.kind)).size === 4, two);
// Stop pressed when no tab is reading: it doesn't hang on "Stopping".
await ev(sw, `chrome.storage.local.get('c1Terms').then((s) => chrome.storage.local.set({ c1Terms: { ...s.c1Terms, state: 'stopping', at: new Date().toISOString() } }))`);
await sleep(3500);
const stopIdle = await ev(sw, `chrome.storage.local.get('c1Terms').then((s) => s.c1Terms.state)`);
check('Stop with no reader running: becomes stopped', stopIdle === 'paused', stopIdle);
await close(c1b);

// Signed out (the offers site shows its login page): the pill says to sign in, not to refresh.
await ev(sw, forget);
const c1out = await target('https://capitaloneoffers.com/login');
await sleep(2500);
p = await popup();
const outText = await ev(p.sid, `${ST} + ' | ' + document.getElementById('c1InStoreText').textContent`);
check('Signed out: pill says "Sign in to read"', /^Sign in to read \| \d of 4 saved\. PerkIt reads the rest once your offers are open\. \| Activate up to 3 on the offers page/.test(outText || ''), outText);
await shot(p, 'popup-c1-signed-out.png');
await close(p);
await close(c1out);

// 3. My offers (popup on a page that isn't a bank or store)
const blank = await target('https://www.nothing-here.com/');
await sleep(2500);
p = await popup();
await ev(p.sid, `document.getElementById('tabList').click()`);
await sleep(600);
let r = await rows(p);
check('My offers: added offers listed', has(r, 'Store Alpha') && has(r, 'Store Gamma') && has(r, 'Store Zeta'), r);
check('My offers: same offer on 2 cards is one row', r?.filter((x) => x.includes('Store Gamma')).length === 1 && has(r, 'Store Gamma', 'Gold Card', 'Blue Cash'), r);
check('My offers: not-added, used and ended offers not listed', !has(r, 'Store Beta') && !has(r, 'Store Delta') && !has(r, 'Store Epsilon'), r);
check('My offers: Capital One offers not in the plain list', !has(r, 'Store A '), r);
const count = await ev(p.sid, `document.getElementById('count').textContent`);
check('My offers: tab count = rows', count === String(r?.length), { count, rows: r?.length });
const c1Line = await ev(p.sid, `document.getElementById('c1Line').hidden ? null : document.getElementById('c1Line').textContent`);
check('My offers: says Capital One offers show when you search', /^6 Capital One offers saved\. Search to see them\./.test(c1Line || ''), c1Line);
const usedLine = await ev(p.sid, `document.getElementById('usedLine').hidden ? null : document.getElementById('usedText').textContent`);
check('My offers: says 1 used offer is hidden', /^1 used offer/.test(usedLine || ''), usedLine);
await shot(p, 'popup-myoffers.png');
r = await search(p, 'store b');
check('Search "store b": Capital One online and in-store rows, with how to use them', r?.length === 2 && has(r, 'Store B', 'Online', "Start at Capital One's link") && has(r, 'Store B', 'In store', 'Activate it on Capital One, then pay with Savor'), r);
r = await search(p, 'gamma');
check('Search "gamma": Amex row and Capital One row', r?.length === 2 && has(r, 'Store Gamma', 'Gold Card') && has(r, 'Store Gamma', 'Savor', 'Online'), r);
r = await search(p, 'capital one');
check('Search by bank name "capital one": all 6', r?.length === 6, r?.length);
r = await search(p, 'custom cash');
check('Search by card name: ended Citi offer not shown', r?.length === 0, r);
const empty = await ev(p.sid, `document.getElementById('empty').hidden ? null : document.getElementById('empty').textContent.trim()`);
check('Search with no results says so', /Nothing matches/.test(empty || ''), empty);
r = await search(p, 'freedom');
check('Search by card name "freedom": Chase row', r?.length === 1 && has(r, 'Store Alpha'), r);
r = await search(p, 'store');
check('Search "store": 3 added offers, then 5 Capital One offers (the list scrolls)', r?.length === 8 && r.slice(0, 3).every((x) => !/Capital One/.test(x)) && r.slice(3).every((x) => /Savor/.test(x) && /Online|In store/.test(x)), r);
await shot(p, 'popup-search.png');

// Before its code runs, the popup shows no "Add all offers" (it flashed for a moment on every open).
{
  const pj = await target(`chrome-extension://${extId}/popup/popup.html`, true);
  await send('Emulation.setScriptExecutionDisabled', { value: true }, pj.sid);
  await send('Page.reload', {}, pj.sid);
  await sleep(1200);
  const flash = await send('Runtime.evaluate', { expression: '1' }, pj.sid).then(() => send('DOM.getDocument', { depth: -1 }, pj.sid)).then((r) => JSON.stringify(r.result.root).match(/"attributes":\["id","buttons"[^\]]*\]/)?.[0] || null);
  check('Popup before its code runs: the Add offers section is hidden', /"hidden"/.test(flash || ''), flash);
  await close(pj);
}

// Welcome page (opened once after install): the store-box choice, with "Not now", and the bank links with their icons.
{
  const setBox = (on) => ev(sw, `chrome.storage.local.get('prefs').then(({ prefs = {} }) => chrome.storage.local.set({ prefs: { ...prefs, siteBox: ${on} } })).then(() => 'ok')`);
  await setBox(false); // as on a first install
  const pw = await target(`chrome-extension://${extId}/welcome/welcome.html`, true);
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, pw.sid);
  await sleep(1500);
  const w0 = await ev(pw.sid, `({ banks: [...document.querySelectorAll('.bank')].map((a) => a.textContent).join(','), choice: !document.getElementById('turnOn').parentElement.hidden })`);
  check('Welcome: 5 bank links, the choice shown', w0?.banks === 'Open Chase,Open Amex,Open Citi,Open Wells Fargo,Open Capital One' && w0.choice, w0);
  await shot(pw, 'welcome.png');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1300, deviceScaleFactor: 1, mobile: true }, pw.sid);
  await sleep(500);
  const wn = await ev(pw.sid, `({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`);
  check('Welcome: fits a narrow window (no sideways scrolling)', wn && wn.sw <= wn.cw, wn);
  await shot(pw, 'welcome-narrow.png');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, pw.sid);
  await ev(pw.sid, `document.getElementById('notNow').click()`);
  await sleep(300);
  const w1 = await ev(pw.sid, `({ off: !document.getElementById('noMsg').hidden, buttons: !document.getElementById('turnOn').parentElement.hidden })`);
  check('Welcome: "Not now" says how to turn it on later, buttons gone', w1?.off && !w1.buttons, w1);
  await setBox(true); // already on (all-sites access is granted in this test copy): says so, no buttons
  await send('Page.reload', {}, pw.sid);
  await sleep(1200);
  const w2 = await ev(pw.sid, `({ on: !document.getElementById('onMsg').hidden, buttons: !document.getElementById('turnOn').parentElement.hidden, fine: !document.getElementById('fine').hidden })`);
  check('Welcome: with the box already on, says "On", no buttons, no Chrome note', w2?.on && !w2.buttons && !w2.fine, w2);
  await shot(pw, 'welcome-on.png');
  await close(pw);
}

// 3b. Activity with many entries, in a window as tall as the real popup (Chrome sizes it to the page,
// at most 600): the panel's title and verdict are inside the window, not cut off above it.
await ev(sw, `chrome.storage.local.get('health:chase').then((s) => { const h = s['health:chase'] || { counts: {}, events: [], runs: [] }; for (let i = 0; i < 8; i++) h.events.push({ at: Date.now() - (i + 1) * 6e4, level: 'warn', code: i % 2 ? 'scan.odd' : 'fast.devStop', d: 'x' }); return chrome.storage.local.set({ 'health:chase': h }); })`);
{
  const pa = await popup();
  const fit = async () => {
    const hh = await ev(pa.sid, 'Math.min(600, Math.ceil(document.body.getBoundingClientRect().height))');
    await send('Emulation.setDeviceMetricsOverride', { width: 380, height: hh, deviceScaleFactor: 1, mobile: false }, pa.sid);
    await sleep(400);
    return hh;
  };
  await fit();
  await ev(pa.sid, `document.getElementById('healthBtn').click()`);
  await sleep(800);
  const winH = await fit(); // the popup grows to fit the panel, as Chrome does
  const box = await ev(pa.sid, `(() => { const d = document.getElementById('healthView').getBoundingClientRect(); const t = document.getElementById('healthTitle').getBoundingClientRect(); return { top: Math.round(d.top), bottom: Math.round(d.bottom), titleTop: Math.round(t.top), win: innerHeight, raw: /fast\.devStop/.test(document.getElementById('healthView').innerText) }; })()`);
  check('Activity: the panel fits in the popup window, its title shows', box && box.top >= 0 && box.titleTop >= 0 && box.bottom <= box.win && winH > 500, box);
  check('Activity: no bare codes like "fast.devStop"', box && !box.raw, box);
  await shot(pa, 'popup-activity.png');
  await close(pa);
}

// 4. My cards
await ev(p.sid, `document.getElementById('tabCards').click()`);
await sleep(600);
const myCards = await ev(p.sid, `[...document.querySelectorAll('#myCards .bank-group')].map((g) => g.textContent.replace(/\\s+/g, ' ').trim())`);
for (const [bank, card] of [['Chase', 'Freedom Unlimited'], ['American Express', 'Gold Card'], ['Citi', 'Custom Cash'], ['Wells Fargo', 'Wells Fargo card'], ['Capital One', 'Savor']]) {
  check(`My cards: ${bank} with ${card}`, has(myCards, bank, card), myCards);
}
check('My cards: Capital One card says how many offers are saved', has(myCards, 'Savor', '6 offers saved'), myCards);
check('My cards: other cards say how many are added', has(myCards, 'Gold Card', '2 offers added') && has(myCards, 'Freedom Unlimited', '1 offer added'), myCards);
await shot(p, 'popup-mycards.png');

// 5. Add offers: a tile for every bank
await ev(p.sid, `document.getElementById('tabAdd').click()`);
await sleep(600);
const tiles = await ev(p.sid, `document.getElementById('openBanks').textContent.replace(/\\s+/g, ' ')`);
for (const b of ['Chase', 'Amex', 'Citi', 'Wells Fargo', 'Capital One']) check(`Add offers: ${b} tile`, (tiles || '').includes(b), tiles);
await close(p);
await close(blank);

// 6. Store websites: icon number, box on the page and its text
const rules = await ev(sw, `new Promise((res) => chrome.declarativeContent.onPageChanged.getRules(undefined, (r) => res(r.flatMap((x) => x.conditions.map((c) => c.pageUrl?.hostEquals)).filter(Boolean))))`);
for (const s of ['alphaone.com', 'gammathree.com', 'storebbb.com', 'storeaaa.com', 'betatwo.com']) check(`Icon lights up on ${s}`, rules?.includes(s), rules);
for (const s of ['coffeeplace.com', 'deltafour.com', 'epsilonfive.com']) check(`Icon stays plain on ${s} (in-store only / used / ended)`, rules && !rules.includes(s), rules);

const store = async (url, file) => {
  const t = await target(url);
  await sleep(3500);
  const text = await boxText(t);
  await shot(t, file);
  return { t, text };
};
let s = await store('https://www.gammathree.com/', 'box-gamma.png');
check('Box on gammathree.com: Amex cards and a Capital One row', /Store Gamma/.test(s.text || '') && /Gold Card/.test(s.text) && /Savor Online/.test(s.text), s.text);
check('Box: Capital One row says start from Capital One, with the warning', /Start at Capital One's link, then buy in that tab\.|Came from Capital One's link\? Then buy in this tab\./.test(s.text || '') && /Open Capital One/.test(s.text) && /Rakuten, Honey/.test(s.text), s.text);
await close(s.t);
s = await store('https://www.alphaone.com/', 'box-alpha.png');
check('Box on alphaone.com: Chase card', /Store Alpha/.test(s.text || '') && /Freedom Unlimited/.test(s.text), s.text);
await close(s.t);
s = await store('https://www.betatwo.com/', 'box-beta.png');
check('Box on betatwo.com: not added yet, add it on Chase first', /Not added yet/.test(s.text || '') && /Chase/.test(s.text), s.text);
await close(s.t);
s = await store('https://www.nothing-here.com/', 'box-none.png');
check('No box on a site without offers', s.text === null, s.text);
await close(s.t);
// A store opened from the Capital One page (its "Shop now" opens a new tab)
await ev(c1.sid, `window.open('https://www.storeddd.com/', '_blank'), true`, true);
await sleep(4000);
const opened = (await send('Target.getTargets')).result.targetInfos.find((x) => x.url.startsWith('https://www.storeddd.com/'));
if (opened) {
  const t = { targetId: opened.targetId, sid: (await send('Target.attachToTarget', { targetId: opened.targetId, flatten: true })).result.sessionId };
  const text = await boxText(t);
  check('Box on a store opened from Capital One: asks if it came from "Shop now"', /Came from Capital One's link\? Then buy in this tab\./.test(text || ''), text);
  await shot(t, 'box-from-c1.png');
  await close(t);
} else check('Box on a store opened from Capital One', false, 'tab not opened');

// 7. The popup on a store site, with the box turned off: its store section
await ev(sw, `chrome.storage.local.get('prefs').then(({ prefs }) => chrome.storage.local.set({ prefs: { ...prefs, siteBox: false } }))`);
const storeTab = await target('https://www.gammathree.com/');
await sleep(2500);
p = await popup();
const site = await ev(p.sid, `({ shown: !document.getElementById('siteBox').hidden, rows: [...document.querySelectorAll('#siteList li')].map((li) => li.textContent.replace(/\\s+/g, ' ').trim()) })`);
check('Popup on gammathree.com (box off): store section shown', site?.shown, site);
check('Popup store section: Amex row and Capital One row with how to use it', has(site?.rows, 'Store Gamma', 'Gold Card') && has(site?.rows, 'Store Gamma', 'Savor', "Start at Capital One's link"), site?.rows);
await shot(p, 'popup-store.png');
await close(p);
await close(storeTab);
await close(c1);

const failed = results.filter((x) => !x.ok).length;
console.log(`E2E: ${results.length - failed} passed, ${failed} failed. Screenshots: ${OUT}`);
finish(failed ? 1 : 0);
