// The box on store sites, end to end, in a throwaway headless Chrome (made-up offers).
// Chrome 137+ ignores --load-extension, so this loads PerkIt through the DevTools pipe.
// The box needs Chrome's "all sites" permission, which only a person can grant in Chrome's prompt,
// so run it on a COPY of PerkIt whose manifest already has it:
//   rsync -a --exclude dev --exclude .git ./ /tmp/pk/ && (edit /tmp/pk/manifest.json: add "https://*/*","http://*/*" to host_permissions)
//   (cd dev/tests/sitebox/site && python3 -m http.server 8767 --bind 127.0.0.1 &)
//   node dev/tests/sitebox/run.mjs /tmp/pk /tmp
// Expect: first page box true, second page box true (small tab), other site box false; screenshots in /tmp.
// "Maybe" stores (same name as the site, no known website) get the box too, asking Yes / No (remembered in siteTeach).
// Buttons: "Hide for now" folds the box into the small tab; × on the tab closes it on that store until Chrome restarts.
// "Don't show on this site" turns it off there for good (siteBoxOff); the popup on that site offers "Show it again".
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'perkit-box-'));
const ch = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--user-data-dir=${dir}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--host-resolver-rules=MAP * 127.0.0.1', '--window-size=1200,700', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const out = ch.stdio[3], inp = ch.stdio[4];
let buf = ''; const waiters = new Map(); let id = 0;
inp.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\0')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); } } });
const send = (method, params = {}, sessionId) => new Promise((r) => { const n = ++id; waiters.set(n, r); out.write(JSON.stringify({ id: n, method, params, ...(sessionId && { sessionId }) }) + '\0'); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(1500);
const extId = (await send('Extensions.loadUnpacked', { path: process.argv[2] })).result.id;
await sleep(2500);
const sw = (await send('Target.getTargets')).result.targetInfos.find((x) => x.type === 'service_worker' && x.url.includes(extId));
const s1 = (await send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).result.sessionId;
const ev = async (sid, expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sid)).result?.result?.value;
await ev(s1, `chrome.storage.local.set({ prefs: { siteBox: true },
  'cards:chase': { 'chase-1': { id: 'chase-1', bank: 'chase', label: 'Freedom Unlimited …1234', product: 'Freedom Unlimited' } },
  'cards:amex': { 'amex-1': { id: 'amex-1', bank: 'amex', label: 'Gold Card …11001', product: 'Gold Card' } },
  'offers:chase': { a: { key: 'a', merchant: 'Fred Meyer', bank: 'chase', cardId: 'chase-1', status: 'added', deal: '$10 cash back', terms: { minSpend: 50 }, bankSite: 'fredmeyer.com', expiry: { date: '2099-01-31' } } },
  'offers:amex': { b: { key: 'b', merchant: 'Fred Meyer', bank: 'amex', cardId: 'amex-1', status: 'available', deal: 'Earn 5% back', terms: { maxReward: 20 }, bankSite: 'fredmeyer.com', expiry: { date: '2099-02-15' } } },
  'cards:capitalone': { 'capitalone-1': { id: 'capitalone-1', bank: 'capitalone', label: 'Savor …1234', product: 'Savor' } },
  'offers:capitalone': { c: { key: 'c', merchant: 'Fred Meyer', bank: 'capitalone', cardId: 'capitalone-1', status: 'link', deal: 'Up to 6% back', bankSite: 'fredmeyer.com', ageOut: true, lastSeenAt: new Date().toISOString().slice(0, 10) } } }).then(() => 'set')`);
// Capital One (link offer above): its row says to start from Capital One. With all-sites access,
// PerkIt's Capital One page scripts are registered (capitaloneoffers.com is covered).
await sleep(1500);
const shot = async (url, file) => {
  const { targetId } = (await send('Target.createTarget', { url })).result;
  await sleep(3500);
  const sid = (await send('Target.attachToTarget', { targetId, flatten: true })).result.sessionId;
  const present = await ev(sid, `!!document.getElementById('perkit-site-box')`);
  const png = (await send('Page.captureScreenshot', { format: 'png' }, sid)).result.data;
  writeFileSync(join(process.argv[3] || '.', file), Buffer.from(png, 'base64'));
  return present;
};
console.log('store first page box:', await shot('http://www.fredmeyer.com:8767/index.html', 'first.png'));
console.log('store second page box:', await shot('http://shop.fredmeyer.com:8767/index.html?p=2', 'second.png'));
console.log('other site box:', await shot('http://www.example-store.com:8767/index.html', 'other.png'));
console.log('capital one scripts:', JSON.stringify((await ev(s1, `chrome.scripting.getRegisteredContentScripts()`))?.map((x) => x.id)));
console.log('session:', JSON.stringify(await ev(s1, `chrome.storage.session.get('boxSeen')`)));
ch.kill(); process.exit(0);
