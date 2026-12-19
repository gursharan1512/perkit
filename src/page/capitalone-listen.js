// Runs in the page's own world on capitaloneoffers.com (only if you allowed PerkIt there: it's
// registered by src/background.js, not in the manifest). Reads a copy of the offer list the page
// itself downloads and hands PerkIt only store name, website, reward and online/in-store
// (PerkC1Data.slim). It makes no requests of its own, changes no links and clicks nothing, so it
// can't get in the way of Capital One's tracking of your purchases.
(() => {
  if (window.__perkitC1) return;
  window.__perkitC1 = true;
  const EVENT = 'perkit:c1-offers';
  // The feed: /feed/<account ref>?numberOfColumnsInGrid=…; more pages: the same with a cursor.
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

  const realFetch = window.fetch;
  if (typeof realFetch === 'function') {
    window.fetch = function (input, init) {
      const p = realFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
        if (isFeed(url)) p.then((r) => r.clone().json()).then(send).catch(() => {});
      } catch {}
      return p;
    };
  }
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      if (isFeed(url)) {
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
