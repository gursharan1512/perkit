// PerkIt: runs inside the Chase page (before Chase's own code) and quietly reads the offer list
// Chase downloads for itself. It never changes, delays or adds any request.
//
// Only offer fields are kept (PerkChaseData.extract); account details in the same download are
// dropped here and never reach PerkIt. Nothing is logged or stored by this script.
// The results go to PerkIt's content script (src/banks/chase.js) as a small text event.

(() => {
  if (window.__perkitChaseListen) return;
  Object.defineProperty(window, '__perkitChaseListen', { value: true });

  const D = PerkChaseData;
  const EVENT = 'perkit:chase-data';
  const latest = new Map(); // account -> last message (kept so PerkIt can ask for it after it starts)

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
      const data = typeof body === 'string' ? JSON.parse(body) : body;
      for (const group of D.extract(data)) {
        const msg = JSON.stringify({ ...group, at: Date.now() });
        latest.delete(group.account);
        latest.set(group.account, msg);
        if (latest.size > 5) latest.delete(latest.keys().next().value);
        send(msg);
      }
    } catch {
      // Not the format we know: PerkIt falls back to reading the screen.
    }
  }

  // PerkIt's content script starts after the page; it asks for what was already seen.
  document.addEventListener(`${EVENT}-request`, () => latest.forEach(send));

  // XMLHttpRequest (what Chase uses today).
  const XHR = XMLHttpRequest.prototype;
  const open = XHR.open;
  const sendXhr = XHR.send;
  XHR.open = function (method, url) {
    try {
      this.__perkitUrl = absolute(url);
    } catch {}
    return open.apply(this, arguments);
  };
  XHR.send = function () {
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

  // fetch (in case Chase switches to it). The page gets the original response untouched.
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
})();
