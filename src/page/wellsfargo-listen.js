// PerkIt: runs inside the Wells Fargo Deals page and reads the deal list the page already keeps
// in memory (its own app state). It never sends, changes or delays any request, and never
// changes the page's state: it only reads it.
//
// Only deal fields are kept (PerkWFData.slim); customer and card details in the same state are
// dropped here and never reach PerkIt. Nothing is logged or stored by this script.
// The results go to PerkIt's content script (src/banks/wellsfargo.js) as a small text event,
// each time the page's deal list changes (e.g. a deal you activated) and when PerkIt asks.
//
// Fast mode (opt-in, see the bottom): on request, sends Wells Fargo the same "activate" request a
// click on a deal sends (same address, body, headers and page token), to Wells Fargo only, one deal
// at a time. The headers and token stay in this page's memory; they are never stored or passed to PerkIt.

(() => {
  if (window.__perkitWFListen) return;
  Object.defineProperty(window, '__perkitWFListen', { value: true });

  const D = PerkWFData;
  const EVENT = 'perkit:wf-data';
  let store = null;
  let latest = null; // last message (kept so PerkIt can ask for it after it starts)

  // Data in a shape PerkIt doesn't know: say so (a short code only) to PerkIt's health log
  // (src/log.js, this computer only). Kept so PerkIt can ask after it starts.
  const problems = new Set();
  const health = (code) => {
    problems.add(code);
    document.dispatchEvent(new CustomEvent('perkit:page-health', { detail: code }));
  };
  document.addEventListener('perkit:page-health-request', () => problems.forEach((c) => document.dispatchEvent(new CustomEvent('perkit:page-health', { detail: c }))));

  // The page's app state lives in its React root. Find it by walking the page's own component tree
  // from #root (read-only), the way browser developer tools do.
  function findStore() {
    const root = document.getElementById('root');
    if (!root) return null;
    const key = Object.keys(root).find((k) => k.startsWith('__reactContainer$'));
    if (!key) return null;
    const stack = [root[key]];
    for (let seen = 0; stack.length && seen < 20000; seen++) {
      const n = stack.pop();
      if (!n) continue;
      const p = n.memoizedProps;
      if (p?.store && typeof p.store.getState === 'function' && typeof p.store.subscribe === 'function') return p.store;
      if (n.sibling) stack.push(n.sibling);
      if (n.child) stack.push(n.child);
    }
    return null;
  }

  function read() {
    try {
      const c = store?.getState?.()?.domain?.content;
      if (!c || !Array.isArray(c.sortedAvailableDeals)) return null;
      const seen = new Set();
      const out = [];
      const add = (list, activated) => {
        for (const d of Array.isArray(list) ? list : []) {
          if (out.length >= D.MAX_DEALS) return;
          const o = D.slim(d, activated);
          if (!o || seen.has(o.id)) continue;
          seen.add(o.id);
          out.push(o);
        }
      };
      add(c.activatedDeals, true);
      add(c.sortedAvailableDeals, false);
      const tab = typeof c.currentTab?.name === 'string' ? c.currentTab.name.slice(0, 20) : null;
      // "Showing N deals" counts the ones not activated yet (activated ones stay in the list, marked).
      const open = c.sortedAvailableDeals.filter((d) => d && d.isActivated !== true).length;
      return { deals: out, available: c.sortedAvailableDeals.length, open, tab };
    } catch {
      health('parse');
      return null; // not the format we know: PerkIt reads the screen instead
    }
  }

  const send = (msg) => document.dispatchEvent(new CustomEvent(EVENT, { detail: msg }));
  let timer = null;
  function push() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const data = read();
      if (!data) return;
      const msg = JSON.stringify({ ...data, at: Date.now() });
      if (msg === latest) return;
      latest = msg;
      send(latest);
    }, 150);
  }

  // PerkIt's content script starts after the page; it asks for what was already seen.
  document.addEventListener(`${EVENT}-request`, () => (latest ? send(latest) : push()));

  // ---------- Fast mode ----------

  const ACTIVATE = '/deals-portal/as/activateCLDeal';
  const FAST = 'perkit:wf-fast';
  let headers = null; // the headers the page last sent with its own POST to its deals service (this page's memory only)

  // Note the headers of the page's own POSTs to its deals service (e.g. its event log on load).
  const XHR = XMLHttpRequest.prototype;
  const xOpen = XHR.open;
  const xSend = XHR.send;
  const xHeader = XHR.setRequestHeader;
  XHR.open = function (method, url) {
    try {
      this.__perkitWF = /^post$/i.test(method) && /\/deals-portal\/as\//.test(String(url)) ? [] : null;
    } catch {}
    return xOpen.apply(this, arguments);
  };
  XHR.setRequestHeader = function (name, value) {
    try {
      this.__perkitWF?.push([String(name), String(value)]);
    } catch {}
    return xHeader.apply(this, arguments);
  };
  XHR.send = function () {
    try {
      if (!this.__perkitOwn && this.__perkitWF?.length) headers = this.__perkitWF.filter(([k]) => !/^content-length$/i.test(k));
    } catch {}
    return xSend.apply(this, arguments);
  };

  // The page's own activation token (state: "…?token=XYZ"), taken the way the page takes it.
  function token() {
    const a = store?.getState?.()?.domain?.content?.clDealsActivateAction;
    if (typeof a !== 'string') return null;
    const i = a.indexOf('token=');
    const t = i >= 0 ? a.slice(i + 'token='.length) : '';
    return t && t.length < 2000 ? t : null;
  }

  // The deal, as the page knows it right now (must be one a click would activate).
  function dealNow(id) {
    const c = store?.getState?.()?.domain?.content;
    const d = (c?.sortedAvailableDeals || []).find((x) => x?.merchantOfferId === id);
    const s = d && D.slim(d);
    return s && !s.activated && D.oneClick(s) ? s : null;
  }

  function post(path, body) {
    return new Promise((resolve) => {
      const x = new XMLHttpRequest();
      x.__perkitOwn = true;
      xOpen.call(x, 'POST', path);
      const hs = headers?.length ? headers : [['Accept', 'application/json'], ['Content-Type', 'application/json']];
      for (const [k, v] of hs) xHeader.call(x, k, v);
      x.withCredentials = true;
      x.timeout = 20000;
      x.onload = () => {
        let json = null;
        try {
          json = JSON.parse(x.responseText || 'null');
        } catch {}
        resolve({ status: x.status, json });
      };
      x.onerror = x.ontimeout = () => resolve({ status: 0, json: null });
      xSend.call(x, JSON.stringify(body));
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
    const { id, cmd, offerId } = msg || {};
    if (cmd === 'ready') return reply(id, { ok: !!store && !!token(), canDry: true });
    if (cmd !== 'activate') return;
    const t = token();
    if (!t || typeof offerId !== 'string' || offerId.length > 60) return reply(id, { ok: false, error: 'not ready' });
    if (!dealNow(offerId)) return reply(id, { ok: false, error: 'not addable' });
    // Dry run (PerkIt's self-check): everything up to here, but nothing is sent.
    if (msg.dry === true) return reply(id, { ok: true, dry: true });
    try {
      // Exactly what the page sends for a click on this deal.
      const r = await post(`${ACTIVATE}?token=${t}`, { offerIdCheckSumMap: { [offerId]: '' }, activityCode: 'ENROLL', displayType: 'Offer', sendEmailFlag: false });
      const ok = r.status >= 200 && r.status < 300 && String(r.json?.status || '').toUpperCase() === 'SUCCESS';
      return reply(id, { ok, status: r.status });
    } catch {
      return reply(id, { ok: false, error: 'failed' });
    }
  });

  // Wait for the page's app to start (up to 2 minutes), then follow its deal list.
  let tries = 0;
  (function look() {
    store = findStore();
    if (store) {
      store.subscribe(push);
      push();
      return;
    }
    if (++tries < 240) setTimeout(look, 500);
    else if (/\/deals-portal/.test(location.pathname)) health('noStore'); // the Deals page's app state wasn't found
  })();
})();
