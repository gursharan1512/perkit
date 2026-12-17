// PerkIt: the small "your offers here" box on a store's website.
//
// Only used if you turned on "Show offers on store sites". src/background.js runs
// perkitShowBox(data) inside the store's tab (Chrome's scripting API) and ONLY when you have an
// offer for that store, so on every other site PerkIt runs nothing. The box is drawn in a closed
// shadow root: the site can't style it or read it, and PerkIt doesn't read the site's page.
// Everything it shows comes from `data`; it never sends anything anywhere.
//
// data = { site, open, logo, maybe, offers: [{ merchant, deal, card, colors, expires, soon, added, bank }] }
// open = true: the full box (first page on this site); false: just the small tab.
// maybe = true: offers whose store has the same name as this site, but PerkIt isn't sure it's the
// same store: the box asks "Same store?" Yes (remembered: a sure match from now on) / No (not again here).

function perkitShowBox(data) {
  const ID = 'perkit-site-box';
  document.getElementById(ID)?.remove();
  const host = document.createElement('div');
  host.id = ID;
  host.style.cssText = 'all: initial; position: fixed; top: 16px; right: 16px; z-index: 2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  const n = data.offers.length;

  root.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  /* Same look as PerkIt's boxes on bank pages (src/core/runner.js) and the popup's colours. */
  .box, .pill {
    --bg: #ffffff; --fg: #14161a; --muted: #6b7280; --line: #e5e7eb; --soft: #f1f2f4;
    --accent: #0b7a72; --accent-fg: #ffffff; --accent-soft: #e2f3f1; --warn: #b45309;
    --shadow: 0 10px 30px rgba(16, 24, 40, 0.18);
    font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; color: var(--fg);
    -webkit-font-smoothing: antialiased;
  }
  @media (prefers-color-scheme: dark) {
    .box, .pill { --bg: #1b1d21; --fg: #f3f4f6; --muted: #9ca3af; --line: #2a2d33; --soft: #2a2d33;
      --accent: #2fbfae; --accent-fg: #04231f; --accent-soft: #11302c; --warn: #fbbf24; --shadow: 0 10px 30px rgba(0, 0, 0, 0.45); }
  }
  .box {
    width: 312px; max-height: calc(100vh - 32px); display: flex; flex-direction: column; background: var(--bg);
    border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow); overflow: hidden;
  }
  @media (prefers-reduced-motion: no-preference) { .box { animation: in .18s ease-out; } }
  @keyframes in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
  button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; padding: 0; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .brand { display: flex; align-items: center; gap: 7px; padding: 12px 14px 0; font-weight: 700; font-size: 14px; }
  .brand img { width: 18px; height: 18px; border-radius: 4px; }
  .store { padding: 8px 14px 10px; }
  .store h2 { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: -0.01em; line-height: 1.25; overflow-wrap: anywhere; }
  .store p { margin: 1px 0 0; color: var(--muted); font-size: 12px; }
  ul { list-style: none; margin: 0 10px; padding: 0; overflow-y: auto; flex-shrink: 0; max-height: 46vh; min-height: 64px; border: 1px solid var(--line); border-radius: 10px; }
  li { display: grid; grid-template-columns: 30px 1fr auto; column-gap: 10px; padding: 10px 10px 10px 8px; align-items: start; }
  li + li { border-top: 1px solid var(--line); }
  .art {
    width: 30px; height: 20px; margin-top: 1px; border-radius: 3.5px; position: relative; overflow: hidden;
    background: linear-gradient(135deg, var(--c1), var(--c2)); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.18);
  }
  .art::before { content: ""; position: absolute; left: 4px; top: 7px; width: 6px; height: 4.5px; border-radius: 1px; background: rgba(255, 220, 140, 0.85); }
  .g { min-width: 0; }
  .card { font-weight: 700; font-size: 13.5px; line-height: 1.3; }
  .not .card { font-weight: 600; color: var(--muted); }
  .d { margin-top: 1px; }
  .m { color: var(--muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .warn { margin-top: 2px; color: var(--warn); font-size: 12px; }
  .e { font-size: 12px; font-weight: 600; color: var(--muted); white-space: nowrap; line-height: 1.6; }
  .e.soon { color: var(--warn); }
  .ask { display: flex; align-items: center; gap: 8px; margin: 10px 10px 0; padding: 9px 10px; border-radius: 10px; background: var(--accent-soft); }
  .ask span { flex: 1; font-weight: 600; font-size: 12.5px; }
  .btn { padding: 7px 12px; border-radius: 8px; font-weight: 600; font-size: 13px; line-height: 1.2; }
  .primary { background: var(--accent); color: var(--accent-fg); }
  .secondary { background: var(--soft); color: var(--fg); }
  .foot { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 10px 10px 14px; }
  .off { color: var(--muted); font-size: 12px; text-decoration: underline; }
  .off:hover { color: var(--fg); }
  .pill {
    display: flex; align-items: center; background: var(--bg);
    border: 1px solid var(--line); border-radius: 999px; box-shadow: var(--shadow); font-weight: 600;
  }
  .open { display: flex; align-items: center; gap: 7px; padding: 7px 4px 7px 8px; }
  .pill img { width: 18px; height: 18px; border-radius: 4px; }
  .pill .dot { width: 7px; height: 7px; border-radius: 50%; background: #16a34a; }
  .x { width: 24px; height: 24px; margin-right: 4px; font-size: 16px; line-height: 24px; border-radius: 50%; color: var(--muted); text-align: center; }
  .x:hover { background: var(--soft); color: var(--fg); }
</style>
<div class="box" hidden role="dialog" aria-label="PerkIt offers for this store">
  <div class="brand"><img alt="" />PerkIt</div>
  <div class="store"><h2></h2><p></p></div>
  <ul></ul>
  <div class="ask" hidden><span></span><button class="btn primary yes" type="button">Yes</button><button class="btn secondary no" type="button">No</button></div>
  <div class="foot"><button class="off" type="button">Don't show on this site</button><button class="btn secondary hide" type="button">Hide for now</button></div>
</div>
<div class="pill" hidden>
  <button class="open" type="button" title="Show your PerkIt offers for this store"><img alt="" /><span class="dot"></span><span class="pt"></span></button>
  <button class="x" type="button" aria-label="Close until you restart Chrome" title="Close (until you restart Chrome)">×</button>
</div>`;

  const $ = (s) => root.querySelector(s);
  const box = $('.box');
  const pill = $('.pill');
  root.querySelectorAll('img').forEach((i) => (i.src = data.logo));
  // The store's name once, at the top (the shortest name the bank uses for it).
  const store = data.offers.map((o) => o.merchant).sort((a, b) => a.length - b.length)[0] || data.site;
  $('h2').textContent = store;
  const label = (maybe) => {
    $('.store p').textContent = maybe ? `Maybe for ${data.site}` : `${n === 1 ? '1 offer' : `${n} offers`} on ${data.site}`;
    $('.pt').textContent = (n === 1 ? '1 offer here' : `${n} offers here`) + (maybe ? '?' : '');
    $('.ask').hidden = !maybe;
  };
  if (data.maybe) $('.ask span').textContent = `Is this ${store}'s website?`;
  label(!!data.maybe);

  // One row per offer, card first: which card to pay with is the point.
  for (const o of data.offers) {
    const li = document.createElement('li');
    if (!o.added) li.className = 'not';
    li.innerHTML = '<span class="art"></span><div class="g"><div class="card"></div><div class="d"></div></div><div class="e"></div>';
    const art = li.querySelector('.art');
    art.style.setProperty('--c1', o.colors?.[0] || '#8a94a3');
    art.style.setProperty('--c2', o.colors?.[1] || '#4b5563');
    li.querySelector('.card').textContent = o.card;
    li.querySelector('.d').textContent = o.deal;
    const g = li.querySelector('.g');
    if (o.merchant !== store) {
      const m = document.createElement('div');
      m.className = 'm';
      m.textContent = o.merchant;
      g.append(m);
    }
    if (!o.added) {
      const w = document.createElement('div');
      w.className = 'warn';
      w.textContent = `Not added yet: add it on ${o.bank} first`;
      g.append(w);
    }
    const e = li.querySelector('.e');
    e.textContent = o.expires || '';
    if (o.soon) e.classList.add('soon');
    $('ul').append(li);
  }

  let timer = null;
  const show = (open) => {
    box.hidden = !open;
    pill.hidden = open;
    clearTimeout(timer);
    // The full box folds into the small tab after a while (hovering keeps it open).
    if (open) timer = setTimeout(() => show(false), 30000);
  };
  box.addEventListener('mouseenter', () => clearTimeout(timer));
  box.addEventListener('mouseleave', () => (timer = setTimeout(() => show(false), 10000)));
  $('.open').onclick = () => show(true);
  $('.hide').onclick = () => show(false); // just folds it into the small tab
  const tell = (action) => {
    try {
      chrome.runtime.sendMessage({ cmd: 'siteBox', action, site: data.site });
    } catch {}
  };
  $('.yes').onclick = () => {
    tell('yes'); // remembered: shows like any other offer from now on
    label(false);
  };
  $('.no').onclick = () => {
    host.remove();
    tell('no'); // not this store: never shown here again
  };
  $('.off').onclick = () => {
    host.remove();
    tell('off'); // never on this site (turn it back on from the PerkIt popup on this site)
  };
  $('.x').onclick = () => {
    host.remove();
    tell('closed'); // not again on this site until you restart Chrome
  };

  (document.body || document.documentElement).append(host);
  show(!!data.open);
}
