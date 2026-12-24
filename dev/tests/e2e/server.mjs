// Fake bank and store websites for the end-to-end test (made-up data only). One HTTPS server;
// Chrome maps every host name to it (--host-resolver-rules), so each fake page is served at the
// bank's real address and the real PerkIt runs on it, with the bank's own services answered here.
// Each bank's state is a plain object (banks.chase …), so the test can set modes and read what
// happened: requests PerkIt sent, clicks, offers added.
import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const page = (name) => readFileSync(join(HERE, 'pages', name), 'utf8');
const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

// ---------- state ----------
export const banks = {};
export function reset() {
  // Each bank: 6 offers, 2 already added (A, B). mode: 'ok' | 'broken' (its add service fails: PerkIt must click).
  banks.chase = { mode: 'ok', enrolled: ['A', 'B'], reco: 0, bad: 0, clicks: 0, loads: 0, session: 0, signOutAfter: null, signedOut: false };
  banks.amex = { mode: 'ok', enrolled: ['A', 'B'], enroll: 0, bad: 0, clicks: 0, loads: 0 };
  banks.citi = { mode: 'ok', enrolled: ['A', 'B'], enroll: 0, bad: 0, clicks: 0, loads: 0 };
  banks.wellsfargo = { mode: 'ok', activated: [], calls: 0, bad: 0, clicks: 0, loads: 0 };
  banks.c1 = { feeds: 0, details: [], block: false };
  banks.log = []; // every request PerkIt or a page made: "host path"
}
reset();

// ---------- Chase ----------
const chaseId = (x) => `CDLX:100${x.charCodeAt(0)}:100${x.charCodeAt(0)}-c`;
const chaseSession = () => `SESS/${banks.chase.session}+x=`;
const chaseList = () => ({
  primaryIndividualEnterprisePartyIdentifier: 'ECI1',
  digitalProfileAccounts: [{ accountNickname: 'SECRET' }],
  customerOffers: [{
    digitalAccountIdentifier: 111, customerOfferSessionTokenIdentifier: chaseSession(), totalAvailableOfferCount: 6,
    offers: LETTERS.map((x) => ({
      offerIdentifier: chaseId(x), offerStatusName: banks.chase.enrolled.includes(x) ? 'ACTIVATED' : 'SERVED', recommendationIdentifier: 'rec_' + x,
      // One offer's token is long (real Chase sends some over 400 characters).
      offerImpressionTokenIdentifier: `IMP:${x}/${banks.chase.session}` + (x === 'C' ? '~'.repeat(900) : ''), merchantDetails: { merchantName: 'Chase Store ' + x },
      offerDetails: { offerEndTimestamp: '2027-01-31T04:59:59Z', offerOptions: [{ offerRewardTypeCode: 'DOLLAR', offerAmount: 5, minimumSpendingAmount: 40 }] },
    })),
  }],
});
function chaseReco(q) {
  const c = banks.chase;
  c.reco++;
  const x = LETTERS.find((i) => chaseId(i) === q.get('offer-identifier'));
  if (q.get('recommendation-event-type-code') !== 'CLICK' || q.get('enterprise-party-identifier') !== 'ECI1' || q.get('offer-session-token-identifier') !== chaseSession() ||
    q.get('offer-impression-token-identifier') !== `IMP:${x}/${c.session}` + (x === 'C' ? '~'.repeat(900) : '') || q.get('digital-account-identifier') !== '111') c.bad++;
  if (c.mode === 'broken') return 500;
  if (x && !c.enrolled.includes(x)) c.enrolled.push(x);
  if (c.signOutAfter && c.reco >= c.signOutAfter) c.signedOut = true; // the next page load is the sign-in page
  return 200;
}

// ---------- Amex ----------
const amexId = (x) => (x === 'D' ? `AMX${x}.&1 2:3` : `AMX${x}.12:3`); // like Amex's real ids: dots, colons, a space and "&"
const amexFull = (x) => ({ offerId: amexId(x), offerType: 'MERCHANT', title: 'Amex Store ' + x, shortDescription: 'Spend $40 or more, get $5 back',
  longDescription: 'Get a one-time $5 statement credit.', terms: { details: 'Valid online only.' }, expiration: { text: 'Expires 1/31/27', highlight: '' },
  applicableCategories: [{ icon: 'IconDining', text: 'Dining', optionType: 'DINING' }] });
const AMEX_TOKEN = 'TOK1TOK1TOK1ABC';
function amexService(path, b, h) {
  const a = banks.amex;
  if (/ReadOffersHubPresentation/.test(path)) {
    if (b.accountNumberProxy !== AMEX_TOKEN) a.bad++;
    if (b.requestType === 'ADDEDTOCARD_LANDING') return [200, { status: { purpose: 'SUCCESS' }, addedToCardViewAll: { title: `Added to Card (${a.enrolled.length})`, offersList: { page1: a.enrolled.map(amexFull) } } }];
    return [200, { status: { purpose: 'SUCCESS' }, recommendedOffers: { offersList: { page1: LETTERS.filter((x) => !a.enrolled.includes(x)).map((x) => ({ ...amexFull(x), enrollmentDetails: { status: 'NOT_ENROLLED' } })) } } }];
  }
  if (/CreateOffersHubEnrollment/.test(path)) {
    a.enroll++;
    const x = LETTERS.find((i) => amexId(i) === b.offerId);
    if (h['ce-source'] !== 'WEB' || b.accountNumberProxy !== AMEX_TOKEN || b.requestType !== 'OFFERSHUB_ENROLLMENT' || !x) a.bad++;
    if (a.mode === 'broken') return [500, {}];
    if (!a.enrolled.includes(x)) a.enrolled.push(x);
    return [200, { status: { purpose: 'SUCCESS' }, responseType: 'UPDATE', addedToCard: { offersList: { page1: a.enrolled.map(amexFull) } } }];
  }
  return [200, {}];
}

// ---------- Citi ----------
const CITI_API = '/gcgapi/prod/public/v1/digital/customers/creditCards/';
const citiOffers = () => LETTERS.map((id) => ({ offerId: id, merchantName: 'Citi Store ' + id, offerTitle: '$5 Back', offerEndDate: 'Jan 31, 2027', redemptionType: 'Online',
  offerStatus: banks.citi.enrolled.includes(id) ? 'ENROLLED' : 'AVAILABLE' }));
function citiService(path, b, h) {
  const c = banks.citi;
  if (path === CITI_API + 'merchantOffers/retrieve') return [200, { cardArtDetails: [{ accountId: 'ACC1', displayProductName: 'Citi Custom Cash® Card - 1234' }], merchantOffers: [{ displayOffersCategory: 'Shopping', offers: citiOffers() }] }];
  if (path === CITI_API + 'accounts/rewards/specialOffers/enrollMerchantOffer') {
    c.enroll++;
    if (h.client_id !== 'CLIENT' || h.tmxsessionid !== 'TMX' || b.accountId !== 'ACC1') c.bad++;
    if (c.mode === 'broken') return [500, { error: 'down' }];
    if (!c.enrolled.includes(b.offerId)) c.enrolled.push(b.offerId);
    return [200, { status: 'ENROLLED' }];
  }
  if (path === CITI_API + 'geolocation/merchantOffers/offerDetails') {
    return [200, { MerchantOfferDetails: { offerEndDate: 'Jan 31, 2027', merchantOfferText: [{ offerDescription: 'Earn $5 Back on a purchase of $40 or more.', offerLongDescription: 'Max award is a $5 statement credit.', termsAndConditionsText: 'Valid online only.' }] } }];
  }
  return [404, {}];
}

// ---------- Wells Fargo ----------
function wfActivate(url, b, h) {
  const w = banks.wellsfargo;
  w.calls++;
  const id = Object.keys(b.offerIdCheckSumMap || {})[0];
  if (!/token=TOK123$/.test(url) || h.adrum !== 'isAjax:true' || b.activityCode !== 'ENROLL') w.bad++;
  if (w.mode === 'broken') return [500, { status: 'ERROR' }];
  if (id && !w.activated.includes(id)) w.activated.push(id);
  return [200, { status: 'SUCCESS' }];
}

// ---------- server ----------
const CORS = (origin) => ({ 'Access-Control-Allow-Origin': origin || '*', 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' });
const withState = (html, bank) => html.replace('/*STATE*/', `window.__SRV = ${JSON.stringify(banks[bank])};`);

export function start({ cert, key, port }) {
  const srv = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const host = (req.headers.host || '').split(':')[0];
      const url = new URL(req.url, `https://${host}`);
      const path = url.pathname;
      const origin = req.headers.origin;
      const json = (status, obj, extra = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json', ...extra });
        res.end(JSON.stringify(obj));
      };
      const html = (text) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(text);
      };
      let b = {};
      try { b = body ? JSON.parse(body) : {}; } catch {}
      if (/\.(ico|png|svg)$/.test(path)) return res.writeHead(404).end(); // site icons: not a page load
      banks.log.push(`${req.method} ${host}${path}`);
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...CORS(origin), 'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || '*' });
        return res.end();
      }
      // A tile clicked on a fake bank page (the bank's own add request).
      if (path === '/__fake/click') {
        const x = url.searchParams.get('x');
        const bank = { 'secure.chase.com': 'chase', 'global.americanexpress.com': 'amex', 'online.citi.com': 'citi', 'web.secure.wellsfargo.com': 'wellsfargo' }[host];
        const st = banks[bank];
        st.clicks++;
        const list = bank === 'wellsfargo' ? st.activated : st.enrolled;
        if (x && !list.includes(x)) list.push(x);
        return json(200, { ok: true });
      }
      switch (host) {
        case 'secure.chase.com':
          if (path.includes('/customer-offers')) return json(200, chaseList());
          banks.chase.loads++;
          banks.chase.session++;
          return html(banks.chase.signedOut ? page('chase-signin.html') : withState(page('chase.html'), 'chase'));
        case 'reco.chase.com':
          return json(chaseReco(url.searchParams), {}, CORS(origin));
        case 'global.americanexpress.com':
          banks.amex.loads++;
          return html(withState(page('amex.html'), 'amex'));
        case 'functions.americanexpress.com': {
          const [status, out] = amexService(path, b, req.headers);
          return json(status, out, CORS(origin));
        }
        case 'online.citi.com':
          if (path.startsWith('/gcgapi/')) {
            const [status, out] = citiService(path, b, req.headers);
            return json(status, out);
          }
          banks.citi.loads++;
          return html(withState(page('citi.html'), 'citi'));
        case 'web.secure.wellsfargo.com':
          if (path.startsWith('/deals-portal/as/activateCLDeal')) {
            const [status, out] = wfActivate(req.url, b, req.headers);
            return json(status, out);
          }
          if (path.startsWith('/deals-portal/as/')) return json(200, {});
          banks.wellsfargo.loads++;
          return html(withState(page('wellsfargo.html'), 'wellsfargo'));
        case 'capitaloneoffers.com':
          if (/^\/xhr\/feed\/REF1\/offers\//.test(path)) {
            if (banks.c1.block) {
              // Capital One's firewall (Cloudflare 1015): blocked, try again in an hour.
              banks.c1.details.push({ blocked: true });
              return json(429, { title: 'Error 1015: You are being rate limited', status: 429, retry_after: 30 }, { 'Retry-After': '3600' });
            }
            const [status, out] = c1Details(path.split('/offers/')[1], req.headers);
            return json(status, out);
          }
          if (path.startsWith('/feed/')) {
            banks.c1.feeds++;
            return json(200, url.searchParams.get('cursor') === 'NEXT' ? C1_PAGE2 : C1_PAGE1);
          }
          if (path === '/login') return html(page('c1-login.html'));
          return html(page('c1.html'));
        default:
          return html(page('store.html'));
      }
    });
  });
  srv.listen(port, '127.0.0.1');
  return srv;
}

// ---------- Capital One ----------
const c1 = (site, name, where, deal, sources) => ({ merchantTLD: site, merchantDisplayName: name, type: 'Standard', id: 'ID'.repeat(150), imageSrc: 'x', text: where, buttonText: deal, offerSources: sources });
const C1_PAGE1 = { cursor: 'NEXT', accountRef: 'SECRETREF', data: [
  c1('storeaaa.com', 'Store A', 'Online', '2% back', ['affiliate']),
  c1('storebbb.com', 'Store B', 'In-Store & Online', 'Up to $50 back', ['affiliate', 'cardLinked']),
  c1('coffeeplace.com', 'Coffee Place', 'In-Store & In-App', 'Spend $5, earn $5', ['cardLinked']),
  c1('gammathree.com', 'Store Gamma', 'Online', '$15 back', ['affiliate']),
] };
const C1_PAGE2 = { cursor: null, data: [
  c1('storeddd.com', 'Store D', 'Online', '6% back', ['affiliate']),
  // "New Offers Revealed Daily" teaser: no reward yet, must not be saved.
  c1('teaserstore.com', 'Teaser Store', 'Online', 'Shop Now', ['affiliate']),
] };
// One offer's details (what the page gets when you open an offer). Records each request.
function c1Details(tok, headers) {
  let t = null;
  try {
    t = JSON.parse(Buffer.from(tok.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
  } catch {}
  const site = t?.inventory?.merchantTLD;
  const kind = t?.offers?.[0];
  let view = null;
  try {
    view = JSON.parse(t.viewContext).id;
  } catch {}
  banks.c1.details.push({ site, kind, view, cookie: /c1session=ok/.test(headers.cookie || '') });
  const d = new Date(Date.now() + 60 * 864e5);
  const end = `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`;
  const terms = {
    'gammathree.com|affiliate': [`Only eligible for the first purchase to new customers. Not eligible for gift cards.`, `Purchase of $10 or more required. Offer ends ${end}.`],
    'storebbb.com|cardLinked': [``, `Pay with the card you activated this offer on.`],
  }[`${site}|${kind}`] || [``, `To earn the rebate you must make an eligible purchase.`];
  if (!site) return [400, { success: false }];
  if (site === 'nodetails.com') return [500, { message: 'Internal Server Error' }]; // as for some real sign-up offers
  return [200, { success: true, offer: { id: 'ID'.repeat(100), merchantTLD: site, merchantDisplayName: site, rewardDisplayText: 'x', accountRef: 'SECRETREF',
    termsAndConditions: [{ title: 'How to receive the payout', markdownTextSections: [terms[1]] }], disclaimer: 'Payouts are usually issued within 45 days.',
    ...(kind === 'cardLinked'
      ? { cardLinked: { header: 'Shop In-Store', displayAmount: 'Up to $5 back',
          categories: site === 'storebbb.com' ? [{ name: 'Purchases $25 and up', displayAmount: '$5 back' }] : [],
          callouts: [{ type: 'duration', markdownText: `**Use by** ${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}th` }] } }
      : { affiliate: { callouts: terms[0] ? [{ type: 'exclusion', markdownText: `**Review exclusions:** ${terms[0]}` }] : [] } }) } }];
}
