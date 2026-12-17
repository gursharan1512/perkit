// PerkIt: the small "your offers here" box on a store's website.
//
// Only used if you turned on "Show offers on store sites". src/background.js runs
// perkitShowBox(data) inside the store's tab (Chrome's scripting API) and ONLY when you have an
// offer for that store, so on every other site PerkIt runs nothing. The box is drawn in a closed
// shadow root: the site can't style it or read it, and PerkIt doesn't read the site's page.
// Everything it shows comes from `data`; it never sends anything anywhere.
//
// data = { site, open, logo, maybe, offers: [{ merchant, deal, card, expires, soon, added, bank }] }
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
  .box, .pill {
    --bg: #ffffff; --fg: #14161a; --muted: #6b7280; --line: #e5e7eb; --accent: #0b7a72; --soft: #e2f3f1; --warn: #b45309;
    font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif; color: var(--fg);
    -webkit-font-smoothing: antialiased;
  }
  @media (prefers-color-scheme: dark) {
    .box, .pill { --bg: #1b1d21; --fg: #f3f4f6; --muted: #9ca3af; --line: #2a2d33; --accent: #2fbfae; --soft: #11302c; --warn: #fbbf24; }
  }
  .box {
    width: 320px; max-height: 70vh; display: flex; flex-direction: column; background: var(--bg);
    border: 1px solid var(--line); border-radius: 14px; box-shadow: 0 12px 32px rgba(16, 24, 40, 0.18);
    overflow: hidden; animation: in .18s ease-out;
  }
  @keyframes in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
  .head { display: flex; align-items: center; gap: 8px; padding: 12px 12px 8px 14px; }
  .head img { width: 20px; height: 20px; border-radius: 5px; }
  .head .t { flex: 1; font-weight: 700; font-size: 13.5px; }
  .head .t span { color: var(--muted); font-weight: 500; }
  button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; padding: 0; }
  .x { color: var(--muted); text-align: center; }
  .x:hover { background: var(--line); color: var(--fg); }
  ul { list-style: none; margin: 0; padding: 0 8px; overflow-y: auto; }
  li { display: flex; gap: 10px; padding: 9px 6px; }
  li + li { border-top: 1px solid var(--line); }
  .g { flex: 1; min-width: 0; }
  .m { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .card { margin-top: 2px; font-size: 12px; color: var(--muted); }
  .card b { color: var(--fg); font-weight: 600; }
  .not { color: var(--warn); font-size: 12px; }
  .e { flex: none; font-size: 12px; font-weight: 600; color: var(--muted); white-space: nowrap; }
  .e.soon { color: var(--warn); }
  .foot { display: flex; justify-content: space-between; align-items: center; padding: 8px 14px 11px; font-size: 11.5px; color: var(--muted); }
  .hide { padding: 6px 12px; border-radius: 8px; background: var(--soft); color: var(--accent); font-weight: 650; font-size: 12.5px; }
  .hide:hover { filter: brightness(0.96); }
  .ask { display: flex; align-items: center; gap: 8px; margin: 2px 12px 4px; padding: 9px 10px; border-radius: 10px; background: var(--soft); }
  .ask span { flex: 1; font-weight: 600; font-size: 12.5px; }
  .ask button { padding: 5px 12px; border-radius: 8px; font-weight: 650; font-size: 12.5px; }
  .yes { background: var(--accent); color: var(--bg); }
  .no { border: 1px solid var(--line); background: var(--bg); }
  .pill {
    display: flex; align-items: center; background: var(--bg);
    border: 1px solid var(--line); border-radius: 999px; box-shadow: 0 6px 18px rgba(16, 24, 40, 0.16); font-weight: 600;
  }
  .open { display: flex; align-items: center; gap: 7px; padding: 7px 4px 7px 8px; }
  .pill img { width: 18px; height: 18px; border-radius: 5px; }
  .pill .dot { width: 7px; height: 7px; border-radius: 50%; background: #16a34a; }
  .pill .x { width: 24px; height: 24px; margin-right: 4px; font-size: 16px; line-height: 24px; border-radius: 50%; }
</style>
<div class="box" hidden>
  <div class="head"><img alt="" /><div class="t">Your offers <span></span></div></div>
  <ul></ul>
  <div class="ask" hidden><span></span><button class="yes" type="button">Yes</button><button class="no" type="button">No</button></div>
  <div class="foot"><span>Private · PerkIt</span><button class="hide" type="button">Hide for now</button></div>
</div>
<div class="pill" hidden>
  <button class="open" type="button" title="Show your PerkIt offers for this store"><img alt="" /><span class="dot"></span><span class="pt"></span></button>
  <button class="x" type="button" aria-label="Close until you restart Chrome" title="Close (until you restart Chrome)">×</button>
</div>`;

  const $ = (s) => root.querySelector(s);
  const box = $('.box');
  const pill = $('.pill');
  root.querySelectorAll('img').forEach((i) => (i.src = data.logo));
  const label = (maybe) => {
    $('.t').firstChild.textContent = maybe ? 'Maybe your offers ' : 'Your offers ';
    $('.t span').textContent = `for ${data.site}`;
    $('.pt').textContent = (n === 1 ? '1 offer here' : `${n} offers here`) + (maybe ? '?' : '');
    $('.ask').hidden = !maybe;
  };
  if (data.maybe) $('.ask span').textContent = `Is this ${data.offers[0]?.merchant || 'the store'}'s website?`;
  label(!!data.maybe);

  for (const o of data.offers) {
    const li = document.createElement('li');
    li.innerHTML = '<div class="g"><div class="m"></div><div class="d"></div><div class="card"></div></div><div class="e"></div>';
    li.querySelector('.m').textContent = o.merchant;
    li.querySelector('.d').textContent = o.deal;
    const card = li.querySelector('.card');
    if (o.added) {
      card.append('Use ');
      const b = document.createElement('b');
      b.textContent = o.card;
      card.append(b);
    } else {
      card.className = 'not';
      card.textContent = `Not added yet on ${o.card}: add it on ${o.bank} first`;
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
  $('.x').onclick = () => {
    host.remove();
    tell('closed'); // not again on this site until you restart Chrome
  };

  (document.body || document.documentElement).append(host);
  show(!!data.open);
}
