// PerkIt: Amex Fast mode (opt-in). Runs inside the Amex page (before Amex's own code).
//
// It only watches which headers Amex's page sends to its own offers service, so the requests
// below look the same. It never changes, delays or adds any of the page's own requests.
//
// On request from PerkIt's content script (src/banks/amex.js), one at a time:
//   - list:   reads the card's offer list (the same request the Offers page makes)
//   - added:  reads the card's whole "Added to Card" list (the same request its "View All" page makes)
//   - enroll: adds one offer (the same request Amex's "+" button sends)
// Both go only to Amex, with your existing sign-in. Only offer fields are passed back to
// PerkIt; nothing is logged or stored by this script.
//
// Also (Fast mode or not): when the page loads its own offer list, PerkIt reads a copy of it
// for each store's website ("Offers for this site"). Only store name + website leave here.

(() => {
  if (window.__perkitAmexListen) return;
  Object.defineProperty(window, '__perkitAmexListen', { value: true });

  const HOST = 'https://functions.americanexpress.com/';
  const LIST = HOST + 'ReadOffersHubPresentation.web.v1';
  const ENROLL = HOST + 'CreateOffersHubEnrollment.web.v1';
  const FAST = 'perkit:amex-fast';

  let seen = false; // the page has talked to its offers service (so we're signed in and it's live)
  let ceSource = 'WEB';
  let locale = 'en-US';
  let lastProxy = null; // the card the page itself last asked about

  const realFetch = window.fetch;
  if (typeof realFetch === 'function') {
    window.fetch = function (input, init) {
      try {
        const url = String(typeof input === 'string' || input instanceof URL ? input : input?.url || '');
        if (url.startsWith(HOST)) note(init);
        if (url === LIST || url === ENROLL) {
          const p = realFetch.apply(this, arguments);
          // A copy of the reply (the page gets its own, untouched).
          p.then((r) => r.clone().json()).then(noteSites).catch(() => {});
          return p;
        }
      } catch {}
      return realFetch.apply(this, arguments);
    };
  }

  // Store websites from an offer list: Amex's "Shop now" link (merchantCtaDetails.link).
  const sites = new Map(); // store name (as Amex sends it) -> "nike.com"
  const SKIP = /(^|\.)(americanexpress|aexp|aexp-static|amex|cardlytics)\.com$/;
  function siteOf(o) {
    const l = o?.merchantCtaDetails?.link;
    const m = typeof l === 'string' && l.slice(0, 500).match(/^https?:\/\/([a-z0-9.-]{3,100})(?:[/?#:]|$)/i);
    const h = m && m[1].toLowerCase().replace(/^www\./, '');
    return h && h.includes('.') && !SKIP.test(h) ? h : null;
  }
  // No "Shop now" link: web addresses named in the offer's own text ("online at www.aldoshoes.com"),
  // sent as "?aldoshoes.com" = only candidates. PerkIt uses one only if it fits the store's name.
  function fromTerms(o) {
    const text = [o?.terms?.details, o?.longDescription, o?.shortDescription].map((t) => s(t, 3000)).join(' ');
    const found = [];
    for (const m of text.matchAll(/(?:^|[^@\w.-])(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,6})(?![\w-])/gi)) {
      const h = m[1].toLowerCase().replace(/^www\./, '');
      if (!SKIP.test(h) && !/(^|\.)(americanexpress|amex)\./.test(h) && !found.includes(h)) found.push(h);
      if (found.length >= 5) break;
    }
    return found.length ? '?' + found.join(' ') : null;
  }
  // Amex's category for the offer ("DINING", "SHOPPING").
  const catOf = (o) => {
    const c = Array.isArray(o?.applicableCategories) ? o.applicableCategories[0] : null;
    return s(c?.optionType, 40) || s(c?.text, 40) || null;
  };
  const cats = new Map(); // store name -> "DINING"
  function noteSites(j) {
    let added = 0;
    // Every list in the reply: recommendedOffers, addedToCard, addedToCardViewAll (the "View All" page)…
    const lists = Object.values(j && typeof j === 'object' ? j : {}).map((v) => v?.offersList).filter(Boolean);
    for (const list of lists) {
      for (const o of allPages(list)) {
        if (o?.offerType !== 'MERCHANT') continue;
        const site = siteOf(o) || fromTerms(o);
        const cat = catOf(o);
        const title = s(o?.title, 200);
        if (site && title && sites.get(title) !== site) {
          sites.set(title, site);
          added++;
        }
        if (cat && title && cats.get(title) !== cat) {
          cats.set(title, cat);
          added++;
        }
      }
    }
    while (sites.size > 3000) sites.delete(sites.keys().next().value);
    while (cats.size > 3000) cats.delete(cats.keys().next().value);
    if (added) sendSites();
  }
  // [{ title, site?, cat? }]: the store's website and Amex's category, by store name.
  const sendSites = () => {
    const out = new Map();
    for (const [title, site] of sites) out.set(title, { title, site });
    for (const [title, cat] of cats) out.set(title, { ...(out.get(title) || { title }), cat });
    document.dispatchEvent(new CustomEvent('perkit:amex-sites', { detail: JSON.stringify([...out.values()]) }));
  };
  document.addEventListener('perkit:amex-sites-request', () => (sites.size || cats.size) && sendSites());

  function note(init) {
    seen = true;
    let h = init?.headers;
    if (h instanceof Headers) h = Object.fromEntries(h.entries());
    const src = h && Object.entries(h).find(([k]) => /^ce-source$/i.test(k))?.[1];
    if (typeof src === 'string' && /^[A-Z_]{2,20}$/.test(src)) ceSource = src;
    try {
      const b = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      if (typeof b?.locale === 'string' && /^[a-z]{2}-[A-Z]{2}$/.test(b.locale)) locale = b.locale;
      if (typeof b?.accountNumberProxy === 'string' && /^[A-Z0-9]{8,40}$/i.test(b.accountNumberProxy)) lastProxy = b.accountNumberProxy;
    } catch {}
  }

  async function post(url, body) {
    const r = await realFetch(url, {
      method: 'POST',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'one-data-correlation-id': crypto.randomUUID(),
        'ce-source': ceSource,
      },
      body: JSON.stringify(body),
    });
    let json = null;
    try {
      json = await r.json();
    } catch {}
    return { status: r.status, json };
  }

  const s = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const allPages = (list) => (list && typeof list === 'object' ? Object.values(list).filter(Array.isArray).flat() : []);

  // Only these offer fields go back to PerkIt.
  const slim = (o) => ({
    id: s(o?.offerId, 200),
    type: s(o?.offerType, 20),
    status: s(o?.enrollmentDetails?.status, 20),
    title: s(o?.title, 200),
    short: s(o?.shortDescription, 400),
    long: s(o?.longDescription, 2000),
    terms: s(o?.terms?.details, 3000),
    expires: s(o?.expiration?.text, 60),
    site: siteOf(o),
    cat: catOf(o),
  });

  const reply = (id, result) => document.dispatchEvent(new CustomEvent(`${FAST}-result`, { detail: JSON.stringify({ id, ...result }) }));

  document.addEventListener(FAST, async (e) => {
    let msg;
    try {
      msg = JSON.parse(e.detail);
    } catch {
      return;
    }
    const { id, cmd, offerId } = msg || {};
    const proxy = typeof msg?.token === 'string' && /^[A-Z0-9]{8,40}$/i.test(msg.token) ? msg.token : lastProxy;
    // Reading a card's lists (read-only, e.g. the reminder asking about your other cards) needs only that
    // card's token: Amex's landing page often makes no offers request of its own for a while. Adding
    // waits until the page has talked to its offers service.
    const readOnly = cmd === 'list' || cmd === 'added' || ((cmd === 'ready' || cmd === 'enroll') && (msg.readOnly === true || msg.dry === true));
    if (cmd === 'ready') return reply(id, { ok: (seen || readOnly) && !!proxy, canDry: true });
    if ((!seen && !readOnly) || !proxy) return reply(id, { ok: false, error: 'not ready' });
    try {
      if (cmd === 'list') {
        const r = await post(LIST, { accountNumberProxy: proxy, locale, offerPage: 'page1', requestType: 'OFFERSHUB_LANDING' });
        const j = r.json;
        if (r.status !== 200 || j?.status?.purpose !== 'SUCCESS') return reply(id, { ok: false, status: r.status });
        // MERCHANT offers can be added; CARD ones are card benefits (no "+").
        const offers = allPages(j.recommendedOffers?.offersList)
          .map(slim)
          .filter((o) => o.id && o.type === 'MERCHANT' && o.status !== 'ENROLLED')
          .slice(0, 1000);
        return reply(id, { ok: true, offers });
      }
      if (cmd === 'added') {
        const r = await post(LIST, { accountNumberProxy: proxy, locale, offerPage: 'page1', requestType: 'ADDEDTOCARD_LANDING' });
        const j = r.json;
        const box = j?.addedToCardViewAll;
        if (r.status !== 200 || j?.status?.purpose !== 'SUCCESS' || !box) return reply(id, { ok: false, status: r.status });
        // "Added to Card (213)": how many Amex says there are, to check the list is whole.
        const total = Number(String(box.title || '').match(/\((\d{1,4})\)/)?.[1] ?? NaN);
        const offers = allPages(box.offersList).map(slim).filter((o) => o.id).slice(0, 2000);
        return reply(id, { ok: true, offers, total: Number.isFinite(total) ? total : null });
      }
      if (cmd === 'enroll') {
        // Any id without control characters (Amex's have dots, colons, "&" and spaces): it only goes into
        // the request body. If not, say its shape (letters as "a", digits as "9") so the health log shows why.
        if (typeof offerId !== 'string' || !/^[^\x00-\x1f\x7f]{1,300}$/.test(offerId)) {
          const shape = typeof offerId === 'string' ? offerId.slice(0, 40).replace(/[A-Za-z]/g, 'a').replace(/\d/g, '9') : typeof offerId;
          return reply(id, { ok: false, error: `bad id ${shape}` });
        }
        // Dry run (PerkIt's self-check): everything up to here, but nothing is sent.
        if (msg.dry === true) return reply(id, { ok: true, dry: true });
        const r = await post(ENROLL, {
          accountNumberProxy: proxy,
          locale,
          offerId,
          requestType: 'OFFERSHUB_ENROLLMENT',
          offerUnencrypted: false,
          synchronizeOnly: false,
          enrollmentTrigger: 'OFFERSHUB_TILE',
        });
        const j = r.json;
        const ok = r.status === 200 && j?.status?.purpose === 'SUCCESS';
        // Amex replies with the card's whole "added" list; send back just this offer.
        const offer = ok ? allPages(j.addedToCard?.offersList).find((o) => o?.offerId === offerId) : null;
        return reply(id, { ok, status: r.status, offer: offer ? slim(offer) : null });
      }
    } catch {
      return reply(id, { ok: false, error: 'failed' });
    }
  });
})();
