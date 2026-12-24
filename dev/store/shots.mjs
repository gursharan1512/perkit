// Chrome Web Store screenshots (1280x800) from made-up data: the real popup and store box, each in
// a frame with one headline. Run: node dev/store/shots.mjs [out dir]  (default: store/screenshots)
// Uses the e2e fake bank server; nothing real is opened. Store names, cards and digits are made up.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { start as startServer } from '../tests/e2e/server.mjs';

const ROOT = process.cwd();
const OUT = resolve(process.argv[2] || 'store/screenshots');
mkdirSync(OUT, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'perkit-shots-'));
const ext = join(tmp, 'ext');
cpSync(ROOT, ext, { recursive: true, filter: (p) => !/\/(dev|store|\.git)(\/|$)/.test(p.slice(ROOT.length)) });
const man = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
man.host_permissions = [...man.host_permissions, 'https://*/*', 'http://*/*']; // as if "Offers on store sites" is on
writeFileSync(join(ext, 'manifest.json'), JSON.stringify(man));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(tmp, 'k.pem'), '-out', join(tmp, 'c.pem'), '-days', '1', '-subj', '/CN=test'], { stdio: 'ignore' });
const PORT = 18767;
const srv = startServer({ cert: join(tmp, 'c.pem'), key: join(tmp, 'k.pem'), port: PORT });
const ch = spawn(
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', `--user-data-dir=${join(tmp, 'profile')}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', `--host-resolver-rules=MAP * 127.0.0.1:${PORT}`, '--ignore-certificate-errors', '--window-size=1280,800', '--hide-scrollbars', 'about:blank'],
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
const ev = async (sid, expr) => {
  const r = (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sid)).result;
  if (r?.exceptionDetails) throw new Error(`${expr.slice(0, 60)}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r?.result?.value;
};
const target = async (url, background = false) => {
  const { targetId } = (await send('Target.createTarget', { url, background })).result;
  const sid = (await send('Target.attachToTarget', { targetId, flatten: true })).result.sessionId;
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, sid);
  return { targetId, sid };
};
const close = (t) => send('Target.closeTarget', { targetId: t.targetId });
const finish = (code) => {
  try { ch.kill(); srv.close(); rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exit(code);
};
setTimeout(() => (console.log('shots: timed out'), finish(1)), 300000);

// ---------- made-up data ----------
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const card = (bank, idn, product, last4) => ({ id: `${bank}-${idn}`, bank, label: last4 ? `${product} …${last4}` : product, product, ...(last4 && { last4 }) });
const C = {
  'cards:chase': { 'chase-1234': card('chase', '1234', 'Freedom Unlimited', '1234'), 'chase-5678': card('chase', '5678', 'Sapphire Preferred', '5678') },
  'cards:amex': { 'amex-31005': card('amex', '31005', 'Gold Card', '31005'), 'amex-42009': card('amex', '42009', 'Blue Cash Everyday®', '42009') },
  'cards:citi': { 'citi-2468': card('citi', '2468', 'Custom Cash', '2468') },
  'cards:wellsfargo': { 'wellsfargo-card': card('wellsfargo', 'card', 'Active Cash') },
};
const o = (bank, cardId, id, merchant, deal, days, extra = {}) => ({ key: `${bank}|${cardId}|${id}`, bank, cardId, bankOfferId: id, merchant, status: 'added', addedByPerkIt: true, deal, firstSeenAt: day(-6), lastSeenAt: day(0), expiry: { date: day(days), source: 'exact' }, ...extra });
const list = [
  o('chase', 'chase-1234', 'N1', 'Northline Outfitters', '$15 cash back', 9, { bankSite: 'northlineoutfitters.com', terms: { minSpend: 75 } }),
  o('amex', 'amex-31005', 'N2', 'Northline Outfitters', 'Earn $20 back', 21, { bankSite: 'northlineoutfitters.com', terms: { minSpend: 100 } }),
  o('chase', 'chase-1234', 'H1', 'Harbor Coffee Co.', '10% cash back', 4, { bankSite: 'harborcoffee.com', terms: { maxReward: 8 } }),
  o('amex', 'amex-42009', 'P1', 'Pine & Pantry', 'Earn $10 back', 30, { bankSite: 'pineandpantry.com', terms: { minSpend: 50 } }),
  o('citi', 'citi-2468', 'L1', 'Lumen Electronics', '$40 cash back', 45, { bankSite: 'lumenelectronics.com', terms: { minSpend: 300 } }),
  o('chase', 'chase-5678', 'F1', 'Fieldday Shoes', '8% cash back', 18, { bankSite: 'fielddayshoes.com' }),
  o('wellsfargo', 'wellsfargo-card', 'B1', 'Bright Pet Supply', '12% cash back', 26, { bankSite: 'brightpet.com' }),
  o('amex', 'amex-31005', 'M1', 'Maple Street Books', 'Earn $5 back', 12, { bankSite: 'maplestreetbooks.com', terms: { minSpend: 25 } }),
  o('citi', 'citi-2468', 'S1', 'Summit Fitness', '$25 cash back', 60, { bankSite: 'summitfitness.com' }),
  o('chase', 'chase-5678', 'C1', 'Cedar Home Goods', '5% cash back', 33, { bankSite: 'cedarhomegoods.com' }),
  o('amex', 'amex-42009', 'T1', 'Coastline Travel', 'Earn $50 back', 52, { bankSite: 'coastlinetravel.com', terms: { minSpend: 250 } }),
  o('wellsfargo', 'wellsfargo-card', 'G1', 'Greenleaf Market', '6% cash back', 15, { bankSite: 'greenleafmarket.com' }),
];
const offers = {};
for (const x of list) (offers[`offers:${x.bank}`] ||= {})[x.key] = x;
// Activity: each bank's last run went fine.
const run = (added, cards, hoursAgo) => ({ added, at: Date.now() - hoursAgo * 36e5, cards, click: 0, fast: added, fastTried: true, mode: 'add', ms: 40000 + added * 1500, notes: 0, result: 'done' });
const health = {
  'health:chase': { counts: {}, events: [], runs: [run(7, 2, 3)] },
  'health:amex': { counts: {}, events: [], runs: [run(9, 2, 26)] },
  'health:citi': { counts: {}, events: [], runs: [run(4, 1, 50)] },
  'health:wellsfargo': { counts: {}, events: [], runs: [run(6, 1, 74)] },
};
const seed = { meta: { schemaVersion: 4, banks: ['chase', 'amex', 'citi', 'wellsfargo'] }, prefs: { siteBox: true, remind: true }, ...C, ...offers, ...health };
const reseed = () => ev(sw, `chrome.storage.local.clear().then(() => chrome.storage.local.set(${JSON.stringify(seed)}))`);
// The fake test sites have no icons: hide the empty bank icons rather than show grey globes.
const NO_ICONS = `document.head.insertAdjacentHTML('beforeend', '<style>.bank-icon { display: none !important; }</style>')`;

// ---------- captures ----------
// The popup at its real size (380 wide), sharp (2x), as tall as its content.
async function popupShot(file, prep) {
  const p = await target(`chrome-extension://${extId}/popup/popup.html`, true);
  await send('Emulation.setDeviceMetricsOverride', { width: 380, height: 600, deviceScaleFactor: 2, mobile: false }, p.sid);
  await sleep(1800);
  if (prep) await ev(p.sid, prep), await sleep(700);
  const h = Math.min(760, await ev(p.sid, 'Math.ceil(Math.max(document.body.getBoundingClientRect().height, document.querySelector("dialog[open]")?.getBoundingClientRect().bottom || 0))'));
  await send('Emulation.setDeviceMetricsOverride', { width: 380, height: h, deviceScaleFactor: 2, mobile: false }, p.sid);
  await sleep(300);
  const png = (await send('Page.captureScreenshot', { format: 'png' }, p.sid)).result.data;
  writeFileSync(join(tmp, file), Buffer.from(png, 'base64'));
  await close(p);
  return h;
}
// A 1280x800 frame: headline and one line on the left, the popup on the right.
async function frame(file, img, h, title, line) {
  const k = Math.min(1.18, 740 / h); // as large as fits
  const html = `<!doctype html><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; }
  html, body { width: 1280px; height: 800px; overflow: hidden; }
  body { display: grid; grid-template-columns: 560px 1fr; align-items: center; padding: 0 88px 0 96px;
    background: #dfe9e6; color: #0d2f2c; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
  .mark { display: flex; align-items: center; gap: 10px; margin-bottom: 40px; font-size: 20px; font-weight: 700; letter-spacing: -0.01em; }
  .mark img { width: 30px; height: 30px; border-radius: 8px; }
  h1 { font-size: 54px; line-height: 1.04; font-weight: 750; letter-spacing: -0.03em; max-width: 13ch; }
  p { margin-top: 22px; font-size: 22px; line-height: 1.45; color: #3c5a56; max-width: 25em; }
  .shot { justify-self: end; width: ${Math.round(380 * k)}px; height: ${Math.round(h * k)}px; border-radius: 16px; overflow: hidden;
    box-shadow: 0 1px 0 rgba(255,255,255,.6) inset, 0 30px 60px -20px rgba(8, 40, 36, .45), 0 0 0 1px rgba(8, 40, 36, .12); }
  .shot img { width: 100%; height: 100%; display: block; }
</style><body><div><div class="mark"><img src="${join(ext, 'icons/icon128.png')}">PerkIt</div><h1>${title}</h1><p>${line}</p></div><div class="shot"><img src="${join(tmp, img)}"></div></body>`;
  writeFileSync(join(tmp, 'frame.html'), html);
  const t = await target(`file://${join(tmp, 'frame.html')}`);
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, t.sid);
  await sleep(800);
  const png = (await send('Page.captureScreenshot', { format: 'png' }, t.sid)).result.data;
  writeFileSync(join(OUT, file), Buffer.from(png, 'base64'));
  await close(t);
  console.log('saved', file);
}

// ---------- run ----------
await sleep(1500);
const extId = (await send('Extensions.loadUnpacked', { path: ext })).result?.id;
await sleep(2500);
const swT = (await send('Target.getTargets')).result.targetInfos.find((x) => x.type === 'service_worker' && x.url.includes(extId));
const sw = (await send('Target.attachToTarget', { targetId: swT.targetId, flatten: true })).result.sessionId;
for (const t of (await send('Target.getTargets')).result.targetInfos.filter((t) => t.url.includes('/welcome/'))) await send('Target.closeTarget', { targetId: t.targetId });
await reseed();

// 1. Add offers, on a (fake) bank offers page.
const bank = await target('https://secure.chase.com/web/auth/dashboard#/dashboard/merchantOffers/offer-hub');
await sleep(4000);
let h = await popupShot('add.png');
await frame('1-add-offers.png', 'add.png', h, 'Adds every card offer for you', 'Open your bank’s offers page and press Add offers. PerkIt adds each one, on every card, while you do something else.');
await close(bank);
await reseed(); // the fake bank page saved offers and a card menu of its own

// 2. My offers, 3. My cards, 5. Activity: on a page that isn't a bank or a store.
const blank = await target('https://www.nothing-here.com/');
await sleep(2000);
h = await popupShot('list.png', `document.getElementById('tabList').click()`);
await frame('2-my-offers.png', 'list.png', h, 'One list of every offer you’ve added', 'Search by store and see which card has it, when it ends and how much you need to spend.');
h = await popupShot('cards.png', `${NO_ICONS}; document.getElementById('tabCards').click()`);
await frame('4-my-cards.png', 'cards.png', h, 'All your cards, across banks', 'Chase, American Express, Citi and Wells Fargo in one place, with how many offers each card has.');
h = await popupShot('private.png', `document.getElementById('healthBtn').click()`);
await frame('5-private.png', 'private.png', h, 'Private by design', 'No account, no server, no analytics. Your offers, and even this activity log, stay on your computer. PerkIt never sees your password.');
await close(blank);

// 3. The box on a (made-up) store's website.
const store = await target('https://www.northlineoutfitters.com/');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, store.sid);
await sleep(4000);
await ev(store.sid, `(() => {
  for (const c of [...document.body.children]) if (c.id !== 'perkit-site-box') c.remove();
  document.title = 'Northline Outfitters';
  const st = document.createElement('style');
  st.textContent = \`body { margin: 0; background: #f6f4ef; color: #1d1f1c; font-family: Georgia, 'Times New Roman', serif; }
    header { display: flex; align-items: center; gap: 36px; padding: 22px 48px; background: #fff; border-bottom: 1px solid #e4e0d6; font: 15px -apple-system, system-ui, sans-serif; }
    header b { font: 700 24px Georgia, serif; letter-spacing: .02em; margin-right: auto; }
    .hero { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; padding: 48px; }
    .hero h1 { font-size: 58px; line-height: 1.02; margin: 40px 0 18px; font-weight: 400; }
    .hero p { font: 18px/1.5 -apple-system, system-ui, sans-serif; color: #55584f; max-width: 30em; }
    .hero a { display: inline-block; margin-top: 18px; padding: 14px 26px; background: #2f4a3a; color: #fff; text-decoration: none; font: 600 15px -apple-system, system-ui, sans-serif; }
    .ph { background: linear-gradient(135deg, #c9b99a, #8d7b5c); min-height: 330px; }
    .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 20px; padding: 0 48px; }
    .grid div { height: 150px; background: #e7e1d4; }
    .grid div:nth-child(2) { background: #cfd8cc; } .grid div:nth-child(3) { background: #d9cfc4; } .grid div:nth-child(4) { background: #c8cfd6; }\`;
  document.head.append(st);
  const page = document.createElement('div');
  page.innerHTML = '<header><b>Northline</b><span>New</span><span>Jackets</span><span>Boots</span><span>Packs</span><span>Bag (1)</span></header>' +
    '<section class="hero"><div><h1>Made for the long way round.</h1><p>Weatherproof jackets, boots and packs, built to last and easy to fix.</p><a>Shop jackets</a></div><div class="ph"></div></section>' +
    '<section class="grid"><div></div><div></div><div></div><div></div></section>';
  document.body.prepend(page);
})()`);
await sleep(800);
const png = (await send('Page.captureScreenshot', { format: 'png' }, store.sid)).result.data;
writeFileSync(join(OUT, '3-store-sites.png'), Buffer.from(png, 'base64'));
console.log('saved 3-store-sites.png');
await close(store);
finish(0);
