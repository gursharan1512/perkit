// PerkIt: the small "your offers here" box on a store's website.
//
// Only used if you turned on "Show offers on store sites". src/background.js runs
// perkitShowBox(data) inside the store's tab (Chrome's scripting API) and ONLY when you have an
// offer for that store, so on every other site PerkIt runs nothing. The box is drawn in a closed
// shadow root: the site can't style it or read it, and PerkIt doesn't read the site's page.
// Everything it shows comes from `data`; it never sends anything anywhere.
//
// data = { site, open, logo, maybe, stores: [{ name, offers: [{ deal, expires, soon, cards: [{ name, colors, added, bank }] }] }] }
// (grouped by PerkSites.group: each store once, each offer once with every card it's on)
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
  const stores = data.stores || [];
  const n = stores.reduce((k, st) => k + st.offers.length, 0); // offers, not cards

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
    width: min(344px, calc(100vw - 32px)); max-height: calc(100vh - 32px); display: flex; flex-direction: column; background: var(--bg);
    border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow); overflow: hidden;
  }
  @media (prefers-reduced-motion: no-preference) { .box { animation: in .18s ease-out; } }
  @keyframes in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
  button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; padding: 0; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .brand { display: flex; align-items: center; gap: 7px; padding: 10px 8px 0 14px; font-weight: 700; font-size: 14px; }
  .brand .sp { flex: 1; }
  .brand .x { width: 26px; height: 26px; margin: 0; font-size: 19px; line-height: 26px; border-radius: 8px; }
  .brand img { width: 18px; height: 18px; border-radius: 4px; }
  .store { padding: 8px 14px 10px; }
  .store h2 { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: -0.01em; line-height: 1.25; overflow-wrap: anywhere; }
  .store p { margin: 1px 0 0; color: var(--muted); font-size: 12px; }
  ul { list-style: none; margin: 0 10px; padding: 0; overflow-y: auto; flex-shrink: 0; max-height: 52vh; min-height: 64px; border: 1px solid var(--line); border-radius: 10px; }
  li { padding: 10px 10px 11px 12px; }
  li + li { border-top: 1px solid var(--line); }
  .sn { display: flex; align-items: baseline; gap: 10px; margin-bottom: 3px; color: var(--muted); font-size: 12px; font-weight: 600; }
  .snt { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .top { display: flex; align-items: baseline; gap: 10px; }
  .d { flex: 1; min-width: 0; font-size: 14px; font-weight: 650; line-height: 1.35; letter-spacing: -0.005em; }
  .e { flex: none; font-size: 12px; font-weight: 600; color: var(--muted); white-space: nowrap; }
  .e.soon { color: var(--warn); }
  .u { flex: none; align-self: center; margin-left: auto; padding: 1px 8px; border: 1px solid var(--line); border-radius: 999px; background: none; color: var(--muted); font: inherit; font-size: 11.5px; font-weight: 500; line-height: 16px; white-space: nowrap; cursor: pointer; }
  .u:hover { color: var(--fg); border-color: var(--muted); background: var(--soft); }
  .pick { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-top: 7px; color: var(--muted); font-size: 12px; }
  .pick button { padding: 3px 8px; border: 1px solid var(--line); border-radius: 7px; background: none; color: var(--fg); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
  .pick button.cancel { border: 0; padding: 3px 4px; color: var(--muted); font-weight: 500; text-decoration: underline; }
  .cards { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
  .chip { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; padding: 3px 7px 3px 4px; border-radius: 7px; background: var(--soft); font-size: 12px; font-weight: 600; line-height: 1.3; }
  .chip span:last-child { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cards.one-line { flex-wrap: nowrap; }
  .cards.one-line .chip { min-width: 0; flex: 0 1 auto; }
  .chip.more { flex: none !important; padding: 3px 8px; color: var(--muted); }
  .chip.more:hover { color: var(--fg); }
  .chip.not { background: none; box-shadow: inset 0 0 0 1px var(--line); color: var(--muted); }
  .art {
    flex: none; width: 20px; height: 13px; border-radius: 2.5px; position: relative; overflow: hidden;
    background: linear-gradient(135deg, var(--c1), var(--c2)); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.18);
  }
  .art::before { content: ""; position: absolute; left: 3px; top: 4.5px; width: 4px; height: 3px; border-radius: 1px; background: rgba(255, 220, 140, 0.85); }
  .chip.not .art { opacity: 0.55; }
  .warn { margin-top: 5px; color: var(--warn); font-size: 12px; }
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
  <div class="brand"><img alt="" />PerkIt<span class="sp"></span><button class="x" type="button" aria-label="Close until you restart Chrome" title="Close (until you restart Chrome)">×</button></div>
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
  // Heading: the store's name; for several stores on one site, what their names share
  // ("YouTube" for YouTube TV and YouTube Premium), else the site.
  const names = stores.map((st) => st.name);
  const shared = (() => {
    const words = names.map((x) => x.split(/\s+/));
    const out = [];
    for (let i = 0; words.every((w) => w[i] && w[i].toLowerCase() === words[0][i].toLowerCase()); i++) out.push(words[0][i]);
    return out.join(' ');
  })();
  const heading = names.length === 1 ? names[0] : shared || data.site;
  $('h2').textContent = heading;
  const label = (maybe) => {
    $('.store p').textContent = maybe ? `Maybe for ${data.site}` : `${n === 1 ? '1 offer' : `${n} offers`} on ${data.site}`;
    $('.pt').textContent = (n === 1 ? '1 offer here' : `${n} offers here`) + (maybe ? '?' : '');
    $('.ask').hidden = !maybe;
  };
  if (data.maybe) $('.ask span').textContent = `Is this ${heading}'s website?`;
  label(!!data.maybe);

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  // One row per offer: the deal and when it ends, then every card it's on (the cards to pay with).
  for (const st of stores) {
    st.offers.forEach((o, i) => {
      const li = el('li');
      if (names.length > 1 && i === 0) {
        const sn = el('div', 'sn');
        sn.append(el('span', 'snt', st.name));
        li.append(sn);
      }
      const top = el('div', 'top');
      top.append(el('div', 'd', o.deal));
      const e = el('div', 'e', o.expires || '');
      if (o.soon) e.classList.add('soon');
      top.append(e);
      li.append(top);
      const cards = el('div', 'cards');
      const chipOf = new Map(); // card -> its chip (to take it away after "Used it")
      const chip = (c) => {
        const ch = el('span', c.added ? 'chip' : 'chip not');
        chipOf.set(c, ch);
        const art = el('span', 'art');
        art.style.setProperty('--c1', c.colors?.[0] || '#8a94a3');
        art.style.setProperty('--c2', c.colors?.[1] || '#4b5563');
        ch.append(art, el('span', '', c.name));
        return ch;
      };
      // Cards the offer isn't added to yet, by bank: "Not added yet on Gold Card: add it on Amex first"
      const notes = [];
      const byBank = new Map();
      for (const c of o.cards.filter((c) => !c.added)) byBank.set(c.bank, [...(byBank.get(c.bank) || []), c.name]);
      for (const [bank, cs] of byBank) notes.push(el('div', 'warn', `Not added yet on ${cs.join(' and ')}: add it on ${bank} first`));
      // Many cards with the same offer: the first 2 (added ones first) and "+N", so each offer
      // stays two lines. Any of them works; the rest (and what isn't added yet) one click away.
      const anyAdded = o.cards.some((c) => c.added);
      const few = o.cards.length <= 3;
      cards.append(...(few ? o.cards : o.cards.slice(0, 2)).map(chip));
      li.append(cards);
      if (few || !anyAdded) li.append(...notes);
      if (!few) {
        cards.classList.add('one-line'); // the 2 names shorten with "…" if needed: "+N" always fits
        const more = el('button', 'chip more', `+${o.cards.length - 2}`);
        more.type = 'button';
        more.title = `Also on ${o.cards.slice(2).map((c) => c.name).join(', ')}`;
        more.setAttribute('aria-label', `Show ${o.cards.length - 2} more cards`);
        more.onclick = () => {
          cards.classList.remove('one-line');
          more.replaceWith(...o.cards.slice(2).map(chip));
          if (anyAdded) li.append(...notes);
        };
        cards.append(more);
      }
      // "Used it": most offers work once. Hides it on that card (from the box, the icon and My offers;
      // "Show" next to "used offers hidden" in the PerkIt popup brings it back).
      const usable = o.cards.filter((c) => c.ref);
      const usedOn = (c) => {
        tell('used', c.ref);
        usable.splice(usable.indexOf(c), 1);
        chipOf.get(c)?.remove();
        li.querySelector('.pick')?.remove();
        if (!usable.length) li.remove();
        if (!$('ul').children.length) host.remove();
      };
      if (usable.length) {
        const u = el('button', 'u', 'Used it');
        u.type = 'button';
        u.title = 'Already used this offer? Hide it';
        u.onclick = () => {
          if (usable.length === 1) return usedOn(usable[0]);
          if (li.querySelector('.pick')) return;
          const pick = el('div', 'pick', 'Used on:');
          for (const c of usable) {
            const b = el('button', '', c.name);
            b.type = 'button';
            b.onclick = () => usedOn(c);
            pick.append(b);
          }
          const cancel = el('button', 'cancel', 'Cancel');
          cancel.type = 'button';
          cancel.onclick = () => pick.remove();
          pick.append(cancel);
          li.append(pick);
          pick.querySelector('button').focus();
        };
        // On the first line: the store name's line if there is one, else after the date.
        (li.querySelector('.sn') || top).append(u);
      }
      $('ul').append(li);
    });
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
  const tell = (action, ref) => {
    try {
      chrome.runtime.sendMessage({ cmd: 'siteBox', action, site: data.site, ...(ref && { ref }) });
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
  root.querySelectorAll('.x').forEach((x) => (x.onclick = () => {
    host.remove();
    tell('closed'); // not again on this site until you restart Chrome
  }));

  (document.body || document.documentElement).append(host);
  show(!!data.open);
}
