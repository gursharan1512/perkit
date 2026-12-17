// PerkIt: runs inside the Wells Fargo Deals page and reads the deal list the page already keeps
// in memory (its own app state). It never sends, changes or delays any request, and never
// changes the page's state: it only reads it.
//
// Only deal fields are kept (PerkWFData.slim); customer and card details in the same state are
// dropped here and never reach PerkIt. Nothing is logged or stored by this script.
// The results go to PerkIt's content script (src/banks/wellsfargo.js) as a small text event,
// each time the page's deal list changes (e.g. a deal you activated) and when PerkIt asks.

(() => {
  if (window.__perkitWFListen) return;
  Object.defineProperty(window, '__perkitWFListen', { value: true });

  const D = PerkWFData;
  const EVENT = 'perkit:wf-data';
  let store = null;
  let latest = null; // last message (kept so PerkIt can ask for it after it starts)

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
  })();
})();
