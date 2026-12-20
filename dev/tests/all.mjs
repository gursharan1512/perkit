// Every PerkIt test, one command, from the PerkIt folder:   node dev/tests/all.mjs [--quick]
//   1. unit tests (Node)
//   2. fake-page tests: each page runs PerkIt's real code against a fake bank and puts its result in
//      <title> as JSON with "ok" (headless Chrome, --dump-dom; several at a time)
//   3. the end-to-end test (dev/tests/e2e/run.mjs: the real extension on fake bank and store sites)
// --quick skips 3. --only=<text> runs just the tests whose name has <text> (no end-to-end). Prints each failure in full, then one summary line. Exit code 1 if anything failed.
// Made-up data only. Needs Google Chrome and openssl.
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { mkdtempSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';

const ROOT = process.cwd();
if (!existsSync(join(ROOT, 'manifest.json'))) (console.error('Run from the PerkIt folder.'), process.exit(2));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7);
const quick = process.argv.includes('--quick') || !!only;
const tmp = mkdtempSync(join(tmpdir(), 'perkit-all-'));
const failures = [];
let passed = 0;
const result = (name, ok, detail = '') => {
  if (ok) passed++;
  else failures.push(`${name}${detail ? `\n    ${detail}` : ''}`);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
};

// ---------- 1. unit tests ----------
const UNIT = [
  ['storage', 'dev/tests/storage.test.js', 'src/storage.js'],
  ['offers', 'dev/tests/offers.test.js', 'src/offers.js'],
  ['cards', 'dev/tests/cards.test.js', 'src/cards.js'],
  ['chase data', 'dev/tests/chasedata.test.js', 'src/banks/chase-data.js', 'dev/tests/chasefix/svc/digital-customer-targeted-offers/v3/customer-offers'],
  ['citi data', 'dev/tests/citidata.test.js', 'src/banks/citi-data.js'],
  ['wells fargo data', 'dev/tests/wfdata.test.js', 'src/banks/wellsfargo-data.js', 'src/offers.js'],
  ['capital one data', 'dev/tests/c1data.test.js', 'src/banks/capitalone-data.js', 'src/offers.js', 'src/sites.js'],
  ['sites', 'dev/tests/sites.test.js', 'src/sites.js'],
  ['log', 'dev/tests/log.test.js', 'src/log.js'],
];
console.log('— unit tests');
for (const [name, ...args] of UNIT.filter(([n]) => !only || `unit: ${n}`.includes(only))) {
  const r = spawnSync('node', args, { cwd: ROOT, encoding: 'utf8' });
  const out = `${r.stdout}${r.stderr}`;
  result(`unit: ${name}`, r.status === 0 && !/FAIL/.test(out), out.trim().split('\n').slice(-6).join('\n    '));
}

// ---------- 2. fake-page tests ----------
// [address under the repo, how long the page's own clock may run (ms)]
const m = (page, modes, budget) => modes.map((x) => [`${page}${page.includes('?') ? '&' : '?'}m=${x}`, budget]);
const CHASE_HASH = '#/dashboard/merchantOffers/offer-hub?accountId=111';
const PAGES = [
  ['dev/tests/capitalone/index.html', 30000],
  ...m('dev/tests/reminder/index.html', ['on', 'later', 'off', 'grow', 'stale', 'live', 'other', 'others', 'both', 'late', 'nofast', 'switch', 'retry', 'slowothers', 'afterfail', 'afterok', 'afterold'], 150000),
  ...m('dev/tests/silent/index.html', ['save', 'busy'], 150000),
  ...m('dev/tests/parallel/index.html', ['two', 'signout'], 150000),
  ...m('dev/tests/cutoff/index.html', ['same', 'other'], 150000),
  ...['ok', 'ignored', 'broken', 'skip', 'others', 'selfcheck'].map((x) => [`dev/tests/chasefast/index.html?m=${x}${CHASE_HASH}`, 150000]),
  ...m('dev/tests/citifast/products-offers/merchantoffers/index.html', ['ok', 'broken', 'details', 'selfcheck'], 150000),
  ...m('dev/tests/wellsfargo/auth/deals-portal/index.html', ['ok', 'stay', 'timeout', 'nodata', 'remind', 'fail', 'badshape', 'fast', 'fastbroken', 'fastlimit', 'selfcheck'], 150000),
  ['dev/tests/wellsfargo/accounts/start/index.html', 60000],
  ['dev/tests/tabs/index.html', 150000],
  ['dev/tests/signin/index.html', 60000],
  ['dev/tests/session/finders.html', 60000],
  ['dev/tests/session/run.html', 150000],
  ['dev/tests/session/amex.html', 150000],
];
// Amex's fake page must be served at Amex's real address (its adapter checks the host name).
const AMEX = ['ok', 'broken', 'selfcheck', 'selfchecksaved'];

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png' };
const serveFile = (pathname, res, rewrite) => {
  const file = join(ROOT, decodeURIComponent(rewrite?.(pathname) || pathname));
  if (!file.startsWith(ROOT) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(readFileSync(file));
};
const http = createServer((req, res) => serveFile(new URL(req.url, 'http://x').pathname, res)).listen(18766, '127.0.0.1');
// The Chase listener test expects its own folder as the site root, with PerkIt's two Chase files beside it.
const CHASEFIX = { '/chase-data.js': '/src/banks/chase-data.js', '/chase-listen.js': '/src/page/chase-listen.js' };
const chasefix = createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  serveFile(p, res, () => CHASEFIX[p] || `/dev/tests/chasefix${p}`);
}).listen(18765, '127.0.0.1');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(tmp, 'k.pem'), '-out', join(tmp, 'c.pem'), '-days', '1', '-subj', '/CN=test'], { stdio: 'ignore' });
const amexPage = (p) => (p === '/offers/eligible' || p === '/offers' ? '/dev/tests/amexfast/page.html' : p);
const https = createHttps({ cert: readFileSync(join(tmp, 'c.pem')), key: readFileSync(join(tmp, 'k.pem')) }, (req, res) => serveFile(new URL(req.url, 'https://x').pathname, res, amexPage)).listen(18443, '127.0.0.1');

// One page in its own throwaway headless Chrome: its <title> (JSON), or null.
function runPage(url, budget, flags = []) {
  return new Promise((resolve) => {
    const profile = mkdtempSync(join(tmp, 'p-'));
    const c = spawn(CHROME, ['--headless=new', `--user-data-dir=${profile}`, `--virtual-time-budget=${budget}`, ...flags, '--dump-dom', url], { stdio: ['ignore', 'pipe', 'ignore'] });
    let html = '';
    c.stdout.on('data', (d) => (html += d));
    const kill = setTimeout(() => c.kill('SIGKILL'), 240000);
    c.on('close', () => {
      clearTimeout(kill);
      rmSync(profile, { recursive: true, force: true });
      const t = (html.match(/<title>([^<]*)/) || [])[1];
      const text = t?.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve(text ? { ok: undefined, title: text.slice(0, 300) } : null);
      }
    });
  });
}
const jobs = [
  ...PAGES.map(([p, budget]) => ({ name: p, run: () => runPage(`http://127.0.0.1:18766/${p}`, budget) })),
  { name: 'dev/tests/chasefix/index.html', run: () => runPage('http://127.0.0.1:18765/index.html', 30000) },
  ...AMEX.map((x) => ({
    name: `amex fast page ?m=${x}`,
    run: () => runPage(`https://global.americanexpress.com/offers/eligible?m=${x}${x === 'selfchecksaved' ? '' : '&opaqueAccountId=TOK1TOK1TOK1ABC'}`, 150000, ['--host-resolver-rules=MAP global.americanexpress.com:443 127.0.0.1:18443', '--ignore-certificate-errors']),
  })),
];
const todo = jobs.filter((j) => !only || `page: ${j.name}`.includes(only));
console.log(`— fake-page tests (${todo.length})`);
let next = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (next < todo.length) {
    const j = todo[next++];
    const r = await j.run();
    result(`page: ${j.name}`, r?.ok === true, r ? JSON.stringify(r).slice(0, 700) : 'no result (page did not finish)');
  }
}));
http.close();
https.close();
chasefix.close();

// ---------- 3. end to end ----------
if (!quick) {
  console.log('— end to end (real extension; a few minutes)');
  const r = spawnSync('node', ['dev/tests/e2e/run.mjs', join(tmp, 'e2e')], { cwd: ROOT, encoding: 'utf8', timeout: 1000000 });
  const out = `${r.stdout}${r.stderr}`;
  const lines = out.split('\n').filter((l) => /^(ok|FAIL) /.test(l));
  for (const l of lines) result(`e2e: ${l.slice(5)}`, l.startsWith('ok'), '');
  if (!lines.length || r.status !== 0 && !lines.some((l) => l.startsWith('FAIL'))) result('e2e: finished', false, out.trim().split('\n').slice(-5).join('\n    '));
}

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${failures.length ? 'FAILED:\n  ' + failures.join('\n  ') + '\n' : ''}ALL TESTS: ${passed} passed, ${failures.length} failed.`);
process.exit(failures.length ? 1 : 0);
