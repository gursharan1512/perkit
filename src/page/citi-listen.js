// PerkIt: runs inside the Citi page (before Citi's own code) and quietly reads the offer list
// Citi downloads for itself. It never changes, delays or adds any request.
// (Same approach as src/page/chase-listen.js.)
//
// Only offer fields are kept (PerkCitiData.extract); card details in the same download are
// dropped here and never reach PerkIt. Nothing is logged or stored by this script.
// The results go to PerkIt's content script (src/banks/citi.js) as a small text event.
//
// Fast mode (opt-in, see the bottom): on request, sends Citi the same "enroll" request its own
// "+" button sends, with the same headers Citi's page uses, to Citi only. The headers and the
// card's account id stay in this page's memory; they are never stored or passed to PerkIt.

(() => {
  if (window.__perkitCitiListen) return;
  Object.defineProperty(window, '__perkitCitiListen', { value: true });

  const D = PerkCitiData;
  const EVENT = 'perkit:citi-data';
  let latest = null; // last message (kept so PerkIt can ask for it after it starts)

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

  function handle(body) {
    try {
      const raw = typeof body === 'string' ? JSON.parse(body) : body;
      noteAccounts(raw);
      const data = D.extract(raw);
      if (!data) return Array.isArray(raw?.merchantOffers) ? undefined : health('unknown'); // no offers, or a shape PerkIt can't read
      latest = JSON.stringify({ ...data, at: Date.now() });
      send(latest);
    } catch {
      health('parse'); // not the format we know: PerkIt falls back to reading the screen
    }
  }

  // PerkIt's content script starts after the page; it asks for what was already seen.
  document.addEventListener(`${EVENT}-request`, () => latest && send(latest));

  // XMLHttpRequest (what Citi uses today).
  const XHR = XMLHttpRequest.prototype;
  const open = XHR.open;
  const sendXhr = XHR.send;
  const setHeader = XHR.setRequestHeader;
  XHR.open = function (method, url) {
    try {
      this.__perkitUrl = absolute(url);
      this.__perkitHeaders = [];
    } catch {}
    return open.apply(this, arguments);
  };
  XHR.setRequestHeader = function (name, value) {
    try {
      this.__perkitHeaders?.push([name, String(value)]);
    } catch {}
    return setHeader.apply(this, arguments);
  };
  XHR.send = function (body) {
    try {
      if (!this.__perkitOwn && /\/gcgapi\//.test(this.__perkitUrl || '')) noteCitiRequest(this.__perkitHeaders, body);
    } catch {}
    try {
      if (wanted(this.__perkitUrl || '')) {
        this.addEventListener('load', () => {
          try {
            if (this.status < 200 || this.status >= 300) return;
            const t = this.responseType;
            if (t === '' || t === 'text') handle(this.responseText);
            else if (t === 'json') handle(this.response);
          } catch {}
        });
      }
    } catch {}
    return sendXhr.apply(this, arguments);
  };

  // fetch (in case Citi switches to it). The page gets the original response untouched.
  const realFetch = window.fetch;
  if (typeof realFetch === 'function') {
    window.fetch = function (input) {
      const promise = realFetch.apply(this, arguments);
      try {
        const url = absolute(typeof input === 'string' || input instanceof URL ? input : input?.url);
        if (wanted(url)) {
          promise
            .then((r) => (r.ok ? r.clone().text().then(handle) : null))
            .catch(() => {});
        }
      } catch {}
      return promise;
    };
  }

  // ---------- Fast mode ----------

  const API = '/gcgapi/prod/public/v1/digital/customers/creditCards/';
  const ENROLL = API + 'accounts/rewards/specialOffers/enrollMerchantOffer';
  const DETAILS = API + 'geolocation/merchantOffers/offerDetails';
  const FAST = 'perkit:citi-fast';

  let headers = null; // the headers Citi's page last sent to its API (this page's memory only)
  let lastAccountId = null;
  let accounts = []; // [{ label: "Citi Custom Cash® Card …1234", accountId }]

  // "Citi Custom Cash® Card - 1234" -> "Citi Custom Cash® Card …1234" (same as src/banks/citi.js)
  const cardLabel = (t) => String(t || '').replace(/\s+/g, ' ').trim().replace(/\s*[-–]\s*(\d{3,6})\s*$/, ' …$1');

  function noteCitiRequest(list, body) {
    if (list?.some(([k]) => /^client_id$/i.test(k))) headers = list.filter(([k]) => !/^content-length$/i.test(k));
    try {
      const b = typeof body === 'string' ? JSON.parse(body) : null;
      if (b && typeof b.accountId === 'string') lastAccountId = b.accountId;
    } catch {}
  }

  function noteAccounts(raw) {
    const list = Array.isArray(raw?.cardArtDetails) ? raw.cardArtDetails : [];
    const found = list
      .filter((c) => typeof c?.accountId === 'string')
      .map((c) => ({ label: cardLabel(c.displayProductName), accountId: c.accountId }));
    if (found.length) accounts = found;
  }

  const accountFor = (label) =>
    accounts.find((a) => a.label === label)?.accountId || (accounts.length === 1 ? accounts[0].accountId : null) || lastAccountId;

  // One request the way Citi's page sends it. Resolves { status, json }.
  function post(path, body) {
    return new Promise((resolve) => {
      const x = new XMLHttpRequest();
      x.__perkitOwn = true;
      open.call(x, 'POST', path);
      for (const [k, v] of headers) setHeader.call(x, k, v);
      x.withCredentials = true;
      x.timeout = 20000;
      const done = () => {
        let json = null;
        try {
          json = JSON.parse(x.responseText || 'null');
        } catch {}
        resolve({ status: x.status, json });
      };
      x.onload = done;
      x.onerror = x.ontimeout = () => resolve({ status: 0, json: null });
      sendXhr.call(x, JSON.stringify(body));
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
    const { id, cmd, offerId, card } = msg || {};
    const accountId = accountFor(card);
    if (cmd === 'ready') return reply(id, { ok: !!headers && !!accountId, canDry: true });
    if (!headers || !accountId || typeof offerId !== 'string' || offerId.length > 120) return reply(id, { ok: false, error: 'not ready' });
    try {
      if (cmd === 'enroll') {
        // Dry run (PerkIt's self-check): everything up to here, but nothing is sent.
        if (msg.dry === true) return reply(id, { ok: true, dry: true });
        const r = await post(ENROLL, { accountId, offerId });
        const text = JSON.stringify(r.json || '');
        // 2xx without an error in the reply = enrolled. (The list after the run's reload is the final word.)
        const ok = r.status >= 200 && r.status < 300 && !/"(error|errors|failed|failure)"/i.test(text);
        return reply(id, { ok, status: r.status });
      }
      if (cmd === 'details') {
        const r = await post(DETAILS, { accountId, offerId });
        const d = r.json?.MerchantOfferDetails;
        const t = Array.isArray(d?.merchantOfferText) ? d.merchantOfferText[0] : null;
        const s = (v) => (typeof v === 'string' ? v : '');
        if (r.status < 200 || r.status >= 300 || !t) return reply(id, { ok: false, status: r.status });
        // The same words Citi's details pop-up shows, so PerkCitiData.details() reads min spend etc.
        const text = `Expires ${s(d.offerEndDate)} Offer Details ${s(t.offerDescription)} ${s(t.offerLongDescription)} Terms of Use ${s(t.termsAndConditionsText)}`;
        return reply(id, { ok: true, text: text.slice(0, 4000) });
      }
    } catch {
      return reply(id, { ok: false, error: 'failed' });
    }
  });
})();
