// Runs in the page's own world on capitaloneoffers.com (only if you allowed PerkIt there: it's
// registered by src/background.js, not in the manifest). Reads a copy of the offer list the page
// itself downloads and hands PerkIt only store name, website, reward and online/in-store
// (PerkC1Data.slim). Then it reads each offer's terms (minimum spend, new customers only, end
// date): the same details request the page makes when you open an offer, 3 at a time with a pause
// between (about a minute for 150 offers), only for offers PerkIt has no terms for (the content script asks, 'perkit:c1-want'). It changes no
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
      ref = ref || u.pathname.split('/')[2];
      const id = u.searchParams.get('viewInstanceId');
      if (id && !view) view = { id, slug: u.searchParams.get('contentSlug') || u.searchParams.get('initialContentSlug') };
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
    const d = PerkC1Data.details(j);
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

  // Read the terms PerkIt asks for: 3 at a time, a second or so apart; stop at the first sign
  // Capital One doesn't want it (signed out, refused, too many), at most 200 a visit.
  const queue = [];
  const asked = new Set();
  let running = false;
  let done = 0;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const progress = (state) => document.dispatchEvent(new CustomEvent('perkit:c1-progress', { detail: JSON.stringify({ state }) }));
  async function readOne({ site, kind }) {
    const t = ref && token(site, kind);
    if (!t) return 'stop';
    done++;
    try {
      const r = await realFetch(`/xhr/feed/${ref}/offers/${t}`, { credentials: 'include', headers: { Accept: 'application/json' } });
      if ([401, 403, 429].includes(r.status)) return 'stop';
      const j = r.ok ? await r.json() : null;
      if (j?.success && j.offer) {
        sendDetails(j, kind);
        return 'ok';
      }
    } catch {}
    return 'fail';
  }
  async function readTerms() {
    if (running) return;
    running = true;
    progress('reading');
    await pause(2000); // let the page finish loading first
    let fails = 0;
    let stopped = false;
    while (queue.length && done < 200) {
      const got = await Promise.all(queue.splice(0, Math.min(3, 200 - done)).map(readOne));
      if (got.includes('stop')) stopped = true;
      fails = got.includes('ok') ? 0 : fails + got.filter((x) => x === 'fail').length;
      if (stopped || fails >= 3) break;
      await pause(800 + Math.random() * 700);
    }
    progress(stopped || fails >= 3 ? 'stopped' : 'done');
    queue.length = 0;
    running = false;
  }
  document.addEventListener('perkit:c1-want', (e) => {
    let items;
    try {
      items = JSON.parse(e.detail).items;
    } catch {
      return;
    }
    for (const it of Array.isArray(items) ? items.slice(0, 500) : []) {
      const site = PerkC1Data.site(it?.site);
      const kind = it?.kind === 'cardLinked' ? 'cardLinked' : 'affiliate';
      if (!site || asked.has(`${site}|${kind}`)) continue;
      asked.add(`${site}|${kind}`);
      queue.push({ site, kind });
    }
    readTerms();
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
