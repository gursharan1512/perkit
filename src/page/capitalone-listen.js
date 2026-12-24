// Runs in the page's own world on capitaloneoffers.com (only if you allowed PerkIt there: it's
// registered by src/background.js, not in the manifest). Reads a copy of the offer list the page
// itself downloads and hands PerkIt only store name, website, reward and online/in-store
// (PerkC1Data.slim). Then it reads each offer's terms (minimum spend, new customers only, end
// date): the same details request the page makes when you open an offer, one every 4-5 seconds,
// at most PerkC1Data.PER_DAY a day, only for dollar offers PerkIt has no terms for (the content script asks, 'perkit:c1-want'). It changes no
// links, clicks nothing and never opens "Shop now", so it can't get in the way of Capital One's
// tracking of your purchases.
(() => {
  if (window.__perkitC1) return;
  window.__perkitC1 = true;
  const EVENT = 'perkit:c1-offers';
  // The feed: /feed/<account ref>?numberOfColumnsInGrid=…; more pages: the same with a cursor.
  const learnView = (url) => {
    try {
      const u = new URL(url, location.href);
      const r = u.pathname.split('/')[2];
      if (r && ref && r !== ref) {
        // Another card's list: what was queued belongs to the old card (its offers get asked again).
        queue.length = 0;
        asked.clear();
        template = null;
      }
      ref = r || ref;
      const id = u.searchParams.get('viewInstanceId');
      if (id) view = { id, slug: u.searchParams.get('contentSlug') || u.searchParams.get('initialContentSlug') };
    } catch {}
  };
  const isFeed = (url) => {
    try {
      const u = new URL(url, location.href);
      return u.origin === location.origin && /^\/feed\/[^/]+$/.test(u.pathname);
    } catch {
      return false;
    }
  };
  const send = (j) => {
    const offers = PerkC1Data.fromFeed(j);
    if (!offers) return;
    document.dispatchEvent(new CustomEvent(EVENT, { detail: JSON.stringify({ offers, more: !!j.cursor }) }));
  };

  // One offer's details: /xhr/feed/<account ref>/offers/<token>, token = base64 of
  // { v, viewContext, inventory: { source, merchantTLD }, offers: ['affiliate' | 'cardLinked'] }.
  const DETAILS = /^\/xhr\/feed\/([^/]+)\/offers\/([A-Za-z0-9_-]+=*)$/;
  let ref = null; // the account ref, from the page's own feed request
  let view = null; // { id, slug }: the page's view id, from that request's address (?viewInstanceId=…&contentSlug=…)
  let template = null; // a token the page itself used (decoded), if you opened an offer
  const path = (url) => {
    try {
      const u = new URL(url, location.href);
      return u.origin === location.origin ? u.pathname : null;
    } catch {
      return null;
    }
  };
  const unb64 = (t) => {
    try {
      return JSON.parse(atob(t.replace(/-/g, '+').replace(/_/g, '/')));
    } catch {
      return null;
    }
  };
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const sendDetails = (j, kind) => {
    const now = new Date(); // the local date: a "Use by" date without a year is judged against today here
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const d = PerkC1Data.details(j, today);
    if (d) document.dispatchEvent(new CustomEvent('perkit:c1-details', { detail: JSON.stringify({ ...d, kind }) }));
  };
  // The page's own details reply (you opened an offer): kept too, and teaches the token's shape.
  const seeDetails = (url, p) => {
    const m = (path(url) || '').match(DETAILS);
    if (!m) return;
    const t = unb64(m[2]);
    if (t && typeof t.viewContext === 'string') template = t;
    ref = ref || m[1];
    p.then((j) => sendDetails(j, Array.isArray(t?.offers) && t.offers[0] === 'cardLinked' ? 'cardLinked' : 'affiliate')).catch(() => {});
  };
  const token = (site, kind) => {
    let base = template;
    if (!base) {
      // The page's own view id: from its feed request, else its address (feed?viewInstanceId=…).
      const q = new URLSearchParams(location.search);
      const id = view?.id || q.get('viewInstanceId');
      const src = view?.slug || q.get('initialContentSlug') || q.get('contentSlug') || 'ease-web-l1';
      if (!id || !/^[\w-]{8,64}$/.test(id) || !/^[\w-]{1,40}$/.test(src)) return null;
      base = { v: 1, viewContext: JSON.stringify({ id, org: 'capitaloneoffers', src, rwd: 'feed' }) };
    }
    return b64({ v: base.v ?? 1, viewContext: base.viewContext, inventory: { source: 'standard', merchantTLD: site }, offers: [kind] });
  };

  // Read the terms PerkIt asks for, one at a time, 4-5 seconds apart, at most `max` (the content
  // script's daily allowance: Capital One's firewall blocks a browser for a day after ~50 quick
  // requests). Stops at the first block and says for how long (retry-after), or when told to stop.
  const queue = [];
  const asked = new Set();
  let running = false;
  let stopNow = false;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const progress = (state, extra = {}) => document.dispatchEvent(new CustomEvent('perkit:c1-progress', { detail: JSON.stringify({ state, ...extra }) }));
  // -> 'ok' | 'fail' | { blocked: seconds } | 'stop'
  async function readOne({ site, kind }) {
    const t = ref && token(site, kind);
    if (!t) return 'stop';
    try {
      const r = await realFetch(`/xhr/feed/${ref}/offers/${t}`, { credentials: 'include', headers: { Accept: 'application/json' } });
      if (r.status === 429) {
        const sec = Number(r.headers.get('retry-after'));
        return { blocked: Number.isFinite(sec) && sec > 0 ? Math.min(sec, 2 * 86400) : 86400 };
      }
      if (r.status === 401 || r.status === 403) return 'stop';
      const j = r.ok ? await r.json() : null;
      if (j?.success && j.offer) {
        sendDetails(j, kind);
        return 'ok';
      }
      // Capital One answered but has no details for this offer (its own page gets the same error,
      // e.g. 500 for some sign-up offers): PerkIt notes it and doesn't ask again for a while.
      // Only a plain 500: gateway errors (502-504) and bad requests (400) are passing problems.
      if (r.status === 500) document.dispatchEvent(new CustomEvent('perkit:c1-none', { detail: JSON.stringify({ site, kind }) }));
    } catch {}
    return 'fail';
  }
  async function readTerms(max) {
    if (running) return;
    running = true;
    stopNow = false;
    await pause(2000); // let the page finish loading first
    let n = 0;
    let fails = 0;
    let end = 'done';
    let extra = {};
    while (queue.length && n < max && !stopNow) {
      const got = await readOne(queue.shift());
      n++;
      progress('asked');
      if (got?.blocked) {
        end = 'blocked';
        extra = { retryAfter: got.blocked };
        break;
      }
      if (got === 'stop') {
        end = 'stopped';
        break;
      }
      fails = got === 'ok' ? 0 : fails + 1;
      if (fails >= 3) {
        end = 'stopped';
        break;
      }
      if (queue.length && n < max) await pause(4000 + Math.random() * 1000);
    }
    if (stopNow) end = 'paused';
    progress(end, extra);
    queue.length = 0;
    running = false;
  }
  document.addEventListener('perkit:c1-stop', () => {
    stopNow = true;
  });
  document.addEventListener('perkit:c1-want', (e) => {
    let msg;
    try {
      msg = JSON.parse(e.detail);
    } catch {
      return;
    }
    const max = Number.isInteger(msg?.max) ? Math.min(Math.max(msg.max, 0), 50) : 0;
    for (const it of Array.isArray(msg?.items) ? msg.items.slice(0, 500) : []) {
      const site = PerkC1Data.site(it?.site);
      const kind = it?.kind === 'cardLinked' ? 'cardLinked' : 'affiliate';
      if (!site || asked.has(`${site}|${kind}`)) continue;
      asked.add(`${site}|${kind}`);
      queue.push({ site, kind });
    }
    if (queue.length && max) {
      progress('reading', { total: Math.min(queue.length, max) });
      readTerms(max);
    } else if (!running) progress('done'); // nothing new to ask: say so (the content script is waiting)
  });

  const realFetch = window.fetch;
  if (typeof realFetch === 'function') {
    window.fetch = function (input, init) {
      const p = realFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
        if (isFeed(url)) {
          learnView(url);
          p.then((r) => r.clone().json()).then(send).catch(() => {});
        } else if (DETAILS.test(path(url) || '')) seeDetails(url, p.then((r) => r.clone().json()));
      } catch {}
      return p;
    };
  }
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      if (!isFeed(url) && DETAILS.test(path(url) || '')) {
        const xhr = this;
        seeDetails(url, new Promise((res) => xhr.addEventListener('load', () => {
          try {
            res(xhr.responseType === 'json' ? xhr.response : JSON.parse(xhr.responseText));
          } catch {}
        })));
      }
      if (isFeed(url)) {
        learnView(url);
        this.addEventListener('load', () => {
          try {
            send(this.responseType === 'json' ? this.response : JSON.parse(this.responseText));
          } catch {}
        });
      }
    } catch {}
    return open.apply(this, arguments);
  };
})();
