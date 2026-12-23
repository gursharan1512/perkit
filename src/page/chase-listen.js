// PerkIt: runs inside the Chase page (before Chase's own code) and quietly reads the offer list
// Chase downloads for itself. It never changes, delays or adds any request.
//
// Only offer fields are kept (PerkChaseData.extract); account details in the same download are
// dropped here and never reach PerkIt. Nothing is logged or stored by this script.
// The results go to PerkIt's content script (src/banks/chase.js) as a small text event.
//
// Fast mode (opt-in, see the bottom): on request, sends Chase the same "click" event its "+"
// button sends (that event is what adds the offer), to Chase only. The offer tokens it needs
// come from the same download and stay in this page's memory; they never reach PerkIt.
// Also on request (new-offer reminder, Fast mode on): asks Chase for your OTHER cards' offer lists
// the same way the page asks for the card on screen (read-only), and passes back only which offers
// aren't added yet. The page's request headers it repeats stay in this page's memory.

(() => {
  if (window.__perkitChaseListen) return;
  Object.defineProperty(window, '__perkitChaseListen', { value: true });

  const D = PerkChaseData;
  const EVENT = 'perkit:chase-data';
  const latest = new Map(); // account -> last message (kept so PerkIt can ask for it after it starts)

  // Data in a shape PerkIt doesn't know: say so (a short code only) to PerkIt's health log
  // (src/log.js, this computer only). Kept so PerkIt can ask after it starts.
  const problems = new Set();
  const health = (code) => {
    problems.add(code);
    document.dispatchEvent(new CustomEvent('perkit:page-health', { detail: code }));
  };
  document.addEventListener('perkit:page-health-request', () => problems.forEach((c) => document.dispatchEvent(new CustomEvent('perkit:page-health', { detail: c }))));

  const absolute = (u) => {
    try {
      return new URL(String(u), location.href).href;
    } catch {
      return '';
    }
  };
  const wanted = (url) => D.URL_RE.test(url);
  const send = (msg) => document.dispatchEvent(new CustomEvent(EVENT, { detail: msg }));

  function handle(body, url) {
    try {
      const data = typeof body === 'string' ? JSON.parse(body) : body;
      noteTokens(data, url);
      for (const group of D.extract(data)) {
        const msg = JSON.stringify({ ...group, at: Date.now() });
        latest.delete(group.account);
        latest.set(group.account, msg);
        if (latest.size > 5) latest.delete(latest.keys().next().value);
        send(msg);
      }
    } catch {
      health('parse'); // not the format we know: PerkIt falls back to reading the screen
    }
  }

  // PerkIt's content script starts after the page; it asks for what was already seen.
  document.addEventListener(`${EVENT}-request`, () => latest.forEach(send));

  // XMLHttpRequest (what Chase uses today).
  const XHR = XMLHttpRequest.prototype;
  const open = XHR.open;
  const sendXhr = XHR.send;
  const setHeader = XHR.setRequestHeader;
  XHR.open = function (method, url) {
    try {
      this.__perkitUrl = absolute(url);
      this.__perkitGet = String(method).toUpperCase() === 'GET';
    } catch {}
    return open.apply(this, arguments);
  };
  // The headers of the page's own offers request (for asking about your other cards). Only for
  // that request; kept in this page's memory.
  XHR.setRequestHeader = function (k, v) {
    try {
      if (wanted(this.__perkitUrl || '')) (this.__perkitHeaders ||= {})[k] = String(v);
    } catch {}
    return setHeader.apply(this, arguments);
  };
  XHR.send = function () {
    try {
      if (wanted(this.__perkitUrl || '')) {
        noteListRequest(this);
        this.addEventListener('load', () => {
          try {
            if (this.status < 200 || this.status >= 300) return;
            const t = this.responseType;
            if (t === '' || t === 'text') handle(this.responseText, this.__perkitUrl);
            else if (t === 'json') handle(this.response, this.__perkitUrl);
          } catch {}
        });
      }
    } catch {}
    return sendXhr.apply(this, arguments);
  };

  // fetch (in case Chase switches to it). The page gets the original response untouched.
  const realFetch = window.fetch;
  if (typeof realFetch === 'function') {
    window.fetch = function (input) {
      const promise = realFetch.apply(this, arguments);
      try {
        const url = absolute(typeof input === 'string' || input instanceof URL ? input : input?.url);
        if (wanted(url)) {
          promise
            .then((r) => (r.ok ? r.clone().text().then((t) => handle(t, url)) : null))
            .catch(() => {});
        }
      } catch {}
      return promise;
    };
  }

  // ---------- Fast mode ----------

  const RECO =
    'https://reco.chase.com/events/recoengine/public/recommendation/ccb/sales-relationship/crm/personalization-recommendation-interactions/v2/customer-interaction';
  const FAST = 'perkit:chase-fast';
  const TOKEN_RE = /^[\x21-\x7e]{1,400}$/; // printable, no spaces
  const tok = (v) => (typeof v === 'string' && TOKEN_RE.test(v) ? v : null);
  // Impression tokens are sometimes longer (seen on a real offer, Dec 2026): allowed up to 2000.
  const LONG_RE = /^[\x21-\x7e]{1,2000}$/;
  const longTok = (v) => (typeof v === 'string' && LONG_RE.test(v) ? v : null);

  let eci = null; // the signed-in customer's id, as Chase's page sends it with each click
  const tokens = new Map(); // account -> Map(offer id -> { reco, impr, session, comp })
  const skipped = new Map(); // offer id -> why it has no tokens (no values, only a short reason)
  // A short reason, with the length bucket for long ones (no value): "long 2500+".
  const why = (v) => (v == null ? 'none' : typeof v !== 'string' ? 'type' : v.length > 2000 ? `long ${Math.floor(v.length / 500) * 500}+` : 'chars');

  function noteTokens(raw, url) {
    const id = tok(raw?.primaryIndividualEnterprisePartyIdentifier);
    if (id) eci = id;
    let comp = null;
    try {
      comp = new URL(url).searchParams.get('source-request-component-name');
    } catch {}
    if (!/^[A-Z_]{2,40}$/.test(comp || '')) comp = 'OFFERS_HUB_CAROUSELS';
    for (const g of Array.isArray(raw?.customerOffers) ? raw.customerOffers : []) {
      const account = String(g?.digitalAccountIdentifier ?? '');
      const session = tok(g?.customerOfferSessionTokenIdentifier);
      if (!/^\d{1,20}$/.test(account) || !session) continue;
      const known = tokens.get(account) || new Map();
      for (const o of Array.isArray(g.offers) ? g.offers.slice(0, D.MAX_OFFERS) : []) {
        const offerId = tok(o?.offerIdentifier);
        const impr = longTok(o?.offerImpressionTokenIdentifier);
        if (offerId && impr) {
          known.set(offerId, { reco: tok(o.recommendationIdentifier), impr, session, comp });
          skipped.delete(offerId);
        } else if (offerId && !known.has(offerId)) {
          skipped.set(offerId, `impr ${why(o?.offerImpressionTokenIdentifier)}`);
          if (skipped.size > 2000) skipped.delete(skipped.keys().next().value);
        }
      }
      tokens.delete(account);
      tokens.set(account, known);
      if (tokens.size > 5) tokens.delete(tokens.keys().next().value);
    }
  }

  // The click event, the way Chase's page sends it (same fields, same order). Resolves the status.
  function click(account, offerId, t) {
    const q = new URLSearchParams();
    q.set('recommendation-event-type-code', 'CLICK');
    if (t.reco) q.set('recommendation-identifier', t.reco);
    q.set('enterprise-party-identifier', eci);
    q.set('source-application-system-name', 'CHASE_WEB');
    q.set('source-request-component-name', t.comp);
    q.set('offer-identifier', offerId);
    q.set('offer-impression-token-identifier', t.impr);
    q.set('request-context', 'MERCHANT_OFFERS');
    q.set('offer-session-token-identifier', t.session);
    q.set('digital-account-identifier', account);
    q.set('offer-display-sequence-number', '0');
    const url = `${RECO}?${q.toString().replace(/%3A/gi, ':')}`;
    return new Promise((resolve) => {
      const x = new XMLHttpRequest();
      open.call(x, 'GET', url);
      x.setRequestHeader('Accept', 'application/json, text/plain, */*');
      x.timeout = 20000;
      x.onload = () => resolve(x.status);
      x.onerror = x.ontimeout = () => resolve(0);
      sendXhr.call(x);
    });
  }

  // ---------- your other cards' lists (new-offer reminder) ----------

  // The page's latest request for ONE card's whole list: path-params names the card's account,
  // e.g. {"...": "<customer>", "...": ["<account>"]}. Repeated with another account to ask about it.
  let listRequest = null; // { url, headers, key }
  function noteListRequest(x) {
    const h = x.__perkitHeaders;
    if (!x.__perkitGet || !h || !h['path-params'] || new URL(x.__perkitUrl).origin !== location.origin) return;
    try {
      const pp = JSON.parse(h['path-params']);
      const key = Object.keys(pp).find((k) => Array.isArray(pp[k]) && pp[k].length === 1 && /^\d{1,20}$/.test(String(pp[k][0])));
      if (key) listRequest = { url: x.__perkitUrl, headers: { ...h }, key };
    } catch {}
  }

  function readList(account) {
    const r = listRequest;
    const pp = JSON.parse(r.headers['path-params']);
    pp[r.key] = [account];
    return new Promise((resolve) => {
      const x = new XMLHttpRequest();
      open.call(x, 'GET', r.url);
      for (const [k, v] of Object.entries(r.headers)) {
        if (k === 'path-params') setHeader.call(x, k, JSON.stringify(pp));
        else if (/request-id/i.test(k)) setHeader.call(x, k, crypto.randomUUID());
        else setHeader.call(x, k, v);
      }
      x.timeout = 20000;
      x.onload = () => {
        try {
          if (x.status !== 200) return resolve(null);
          const group = D.extract(JSON.parse(x.responseText)).find((g) => g.account === account);
          // Only the whole list counts (as many offers as Chase says the card has).
          if (!group || !(group.total > 0) || group.offers.length < group.total) return resolve(null);
          resolve(group.offers.filter((o) => o.status === 'NEW' || o.status === 'SERVED').map((o) => o.id)); // not added yet
        } catch {
          resolve(null);
        }
      };
      x.onerror = x.ontimeout = () => resolve(null);
      sendXhr.call(x); // the original send: this answer isn't passed on as the page's own list
    });
  }

  const reply = (id, result) => document.dispatchEvent(new CustomEvent(`${FAST}-result`, { detail: JSON.stringify({ id, ...result }) }));

  document.addEventListener(FAST, async (e) => {
    let msg;
    try {
      msg = JSON.parse(e.detail);
    } catch {
      return;
    }
    const { id, cmd, account, offerId } = msg || {};
    if (cmd === 'listReady') return reply(id, { ok: !!listRequest });
    if (cmd === 'others') {
      const accounts = Array.isArray(msg.accounts) ? msg.accounts.filter((a) => typeof a === 'string' && /^\d{1,20}$/.test(a)).slice(0, 8) : [];
      if (!listRequest || !accounts.length) return reply(id, { ok: false });
      const out = [];
      for (const a of accounts) {
        const ids = await readList(a);
        if (ids) out.push({ account: a, ids });
        await new Promise((r) => setTimeout(r, 400 + Math.random() * 400));
      }
      return reply(id, { ok: true, cards: out });
    }
    const list = typeof account === 'string' ? tokens.get(account) : null;
    if (cmd === 'ready') return reply(id, { ok: !!eci && !!list?.size, canDry: true });
    if (cmd !== 'add') return;
    const t = typeof offerId === 'string' ? list?.get(offerId) : null;
    if (!eci || !t) {
      // No tokens for this offer: PerkIt clicks it instead. The reason helps us fix it later.
      const reason = !eci ? 'no eci' : !list ? 'no account' : skipped.get(offerId) || 'not in list';
      return reply(id, { ok: false, missing: true, reason });
    }
    // Dry run (PerkIt's self-check): everything up to here, but nothing is sent.
    if (msg.dry === true) return reply(id, { ok: true, dry: true });
    try {
      const status = await click(account, offerId, t);
      // Chase answers an empty 200 either way; the list after the reload is the real proof.
      return reply(id, { ok: status >= 200 && status < 300, status });
    } catch {
      return reply(id, { ok: false, error: 'failed' });
    }
  });
})();
