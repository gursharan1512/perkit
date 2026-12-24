// Capital One Offers (capitaloneoffers.com): saves the offers the page shows, quietly, on this
// computer. Nothing to add here (see src/banks/capitalone-data.js): online offers work through
// Capital One's own link each time, in-store offers are activated on Capital One's page (3 at a time).
// Registered by src/background.js only if you allowed PerkIt on capitaloneoffers.com.
// Reads what the page itself downloaded, and each offer's terms (src/page/capitalone-listen.js). No clicks.
(() => {
  const BANK = 'capitalone';
  const seen = new Map(); // bankOfferId -> record, everything seen on this page so far
  let timer = null;
  let saves = 0;
  let lastCard = null;
  let termsSaved = 0;
  // Saves one at a time: each rewrites the whole offers list, so two at once would lose one.
  let chain = Promise.resolve();
  const serial = (fn) => {
    const p = chain.then(fn);
    chain = p.catch(() => {});
    return p;
  };
  const PER_DAY = PerkC1Data.PER_DAY;
  // Terms reading, shared with the popup: { day, used, state, at, blockedUntil }.
  const termsState = async () => {
    const { c1Terms: t = {} } = await chrome.storage.local.get('c1Terms');
    // A new day: a fresh allowance (a block keeps its own end time).
    return t.day === PerkStore.ymd() ? t : { day: PerkStore.ymd(), used: 0, ...(t.blockedUntil && { blockedUntil: t.blockedUntil }) };
  };
  const pageId = Math.random().toString(36).slice(2); // this tab, for "one tab reads at a time"
  let reading = false; // this tab's page script is reading terms
  const wanted = new Set(); // offers this page already sent to the page script (it asks each once)
  const setTerms = (fn) => serial(async () => chrome.storage.local.set({ c1Terms: { ...fn(await termsState()), at: new Date().toISOString() } }));

  // The card shown at the top of the page ("Savor...1234"), from the page's text.
  function cardLabel() {
    for (const el of document.querySelectorAll('body *')) {
      if (el.children.length > 2) continue;
      const t = el.textContent;
      if (!t || t.length > 50) continue;
      const l = PerkC1Data.cardLabel(t);
      if (l) return l;
    }
    return null;
  }

  async function save() {
    timer = null;
    const label = cardLabel() || 'Capital One card';
    const { product, last4 } = PerkStore.parseCardLabel(label);
    const cardId = await PerkStore.resolveCard({ bank: BANK, label, product, last4 });
    const records = [...seen.values()].map((r) => ({
      ...r,
      merchantKey: PerkOffers.merchantKey(r.merchant),
      // "Up to 15% back" stays words (PerkOffers.describe shows o.deal); a plain "2% back" is a fact.
      ...(!/^up to\b/i.test(r.deal) && { reward: PerkOffers.parseReward(r.deal) || undefined }),
      bank: BANK,
      cardId,
      key: `${BANK}|${cardId}|${r.bankOfferId}`,
    }));
    // Never "complete": the list comes in pages, so offers not seen are left alone (they age out).
    await serial(() => PerkStore.applyScan({ bank: BANK, cardId, records, complete: false }));
    saves++;
    lastCard = cardId;
    PerkLog.count(BANK, 'silentSave.ok');
    // Ask the page script to read terms for dollar offers ("$30 back", "Up to $50 back": where a
    // minimum or "new customers only" matters) that have none, within today's allowance.
    const t = await termsState();
    if (t.blockedUntil > Date.now() || t.state === 'paused' || t.state === 'stopping') return; // Stop = no more today
    // Another Capital One tab is reading (it updates `at` every few seconds): one at a time.
    if (t.state === 'reading' && t.owner && t.owner !== pageId && Date.now() - Date.parse(t.at || 0) < 30000) return;
    if (reading) return; // this tab's reader picks up new offers on its own next visit
    const { offers } = await PerkStore.getAll();
    // Every saved dollar offer on this card, not only the ones this page has loaded so far
    // (Capital One loads its list in parts as you scroll).
    const items = Object.values(offers)
      .filter((o) => o.bank === BANK && o.cardId === cardId && PerkStore.isLive(o) && o.bankSite && PerkC1Data.dollar(o.deal) && !PerkC1Data.hasTerms(o, PerkStore.ymd()) && !PerkC1Data.noTerms(o, PerkStore.ymd()))
      .map((o) => ({ site: o.bankSite, kind: o.status === 'instore' ? 'cardLinked' : 'affiliate' }))
      .filter((it) => !wanted.has(`${cardId}|${it.site}|${it.kind}`)); // the page script skips those: nothing would answer
    const max = PER_DAY - (t.used || 0);
    if (!items.length || max <= 0) return;
    for (const it of items) wanted.add(`${cardId}|${it.site}|${it.kind}`);
    reading = true;
    await setTerms((s) => ({ ...s, state: 'reading', owner: pageId })); // claim it before asking
    document.dispatchEvent(new CustomEvent('perkit:c1-want', { detail: JSON.stringify({ items, max }) }));
    showStrip().catch(() => {});
  }

  // Terms reading progress from the page script (the popup shows it). Only known words are kept.
  document.addEventListener('perkit:c1-progress', (e) => {
    let m = null;
    try {
      m = JSON.parse(e.detail);
    } catch {}
    const state = m?.state;
    if (!reading) return; // only this tab's own reader (another script could send these)
    // Stop in the popup ('stopping') ends as 'paused', whatever the reader says last.
    const end = (t, s) => ({ ...t, state: t.state === 'stopping' ? 'paused' : s });
    if (state === 'asked') setTerms((t) => ({ ...t, used: (t.used || 0) + 1 })).catch(() => {});
    else if (state === 'reading') setTerms((t) => ({ ...t, state: t.state === 'stopping' ? 'stopping' : 'reading', owner: pageId })).catch(() => {});
    else if (['done', 'stopped', 'paused'].includes(state)) {
      reading = false;
      setTerms((t) => end(t, state))
        .then(() => termsState())
        .then((t) => showStrip(t.state))
        .catch(() => {});
    } else if (state === 'blocked') {
      reading = false;
      const sec = Number.isFinite(m.retryAfter) && m.retryAfter > 0 ? Math.min(m.retryAfter, 2 * 86400) : 86400;
      setTerms((t) => ({ ...t, state, blockedUntil: Date.now() + sec * 1000 }))
        .then(() => showStrip('blocked'))
        .catch(() => {});
    }
  });
  // Stop button in the popup: it sets state 'stopping'. This tab's reader stops; if no tab is
  // reading any more, it becomes 'paused' right away (nobody else would answer).
  chrome.storage.onChanged.addListener((ch) => {
    const v = ch.c1Terms?.newValue;
    if (v?.state !== 'stopping') return;
    if (reading) document.dispatchEvent(new CustomEvent('perkit:c1-stop'));
    else if (!v.owner || v.owner === pageId || Date.now() - Date.parse(v.at || 0) > 30000) {
      setTimeout(() => setTerms((t) => (t.state === 'stopping' ? { ...t, state: 'paused' } : t)).catch(() => {}), 1500);
    }
  });

  // Capital One had no details for an offer PerkIt asked about (only while this tab reads).
  document.addEventListener('perkit:c1-none', (e) => {
    let d = null;
    try {
      d = typeof e.detail === 'string' && e.detail.length < 500 ? JSON.parse(e.detail) : null;
    } catch {}
    const site = PerkC1Data.site(d?.site);
    if (!reading || !site || !lastCard) return;
    const key = `${BANK}|${lastCard}|${site}|${d.kind === 'cardLinked' ? 'instore' : 'online'}`;
    serial(() => PerkStore.noteNoTerms(key)).catch(() => {});
  });

  // One offer's terms, from the page script. Any script on the page can send this: re-checked.
  document.addEventListener('perkit:c1-details', async (e) => {
    let d;
    try {
      d = typeof e.detail === 'string' && e.detail.length < 20000 ? JSON.parse(e.detail) : null;
    } catch {
      return;
    }
    const site = PerkC1Data.site(d?.key);
    if (!site || !lastCard) return;
    const clean = {
      catch: d.newOnly === true ? 'New customers only' : null,
      exclusions: PerkC1Data.str(d.exclusions, 300) || null,
      newOnly: d.newOnly === true,
      minSpend: Number.isFinite(d.minSpend) && d.minSpend > 0 && d.minSpend < 100000 ? d.minSpend : null,
      tiers: (Array.isArray(d.tiers) ? d.tiers : [])
        .filter((t) => Number.isFinite(t?.min) && t.min > 0 && t.min < 100000 && /\d/.test(PerkC1Data.str(t.reward, 40)))
        .slice(0, 5)
        .map((t) => ({ min: t.min, reward: PerkC1Data.str(t.reward, 40) })),
      endDate: typeof d.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.endDate) && d.endDate >= PerkStore.ymd() ? d.endDate : null,
    };
    const inStore = d.kind === 'cardLinked';
    const key = `${BANK}|${lastCard}|${site}|${inStore ? 'instore' : 'online'}`;
    try {
      if (await serial(() => PerkStore.saveDetails(key, PerkC1Data.saved(clean, inStore)))) termsSaved++;
    } catch (err) {
      PerkLog.daily(BANK, 'warn', 'terms.fail', err?.message);
    }
  });

  document.addEventListener('perkit:c1-offers', (e) => {
    let msg;
    try {
      msg = typeof e.detail === 'string' && e.detail.length < 2_000_000 ? JSON.parse(e.detail) : null;
    } catch {
      return;
    }
    // Any script on the page can send this event: take only well-formed, re-checked offers.
    const offers = Array.isArray(msg?.offers) ? msg.offers.slice(0, 500) : [];
    for (const o of offers) {
      const s = PerkC1Data.slim({
        merchantDisplayName: o?.name,
        merchantTLD: o?.site,
        text: o?.where,
        buttonText: o?.deal,
        offerSources: [o?.online && 'affiliate', o?.inStore && 'cardLinked'].filter(Boolean),
      });
      if (s) for (const r of PerkC1Data.records(s)) seen.set(r.bankOfferId, r);
    }
    if (!seen.size) return;
    clearTimeout(timer);
    timer = setTimeout(() => save().catch((err) => PerkLog.daily(BANK, 'warn', 'silentSave.fail', err?.message)), 1500);
  });

  // Look shared by PerkIt's boxes on this site (same tokens as the store box and the popup).
  const BOX_CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  .box {
    --bg: #ffffff; --fg: #14161a; --muted: #6b7280; --line: #e5e7eb; --soft: #f4f5f7;
    --accent: #0b7a72; --accent-fg: #ffffff; --shadow: 0 10px 30px rgba(16, 24, 40, 0.18);
    width: min(320px, calc(100vw - 32px)); padding: 10px 14px 14px; background: var(--bg); color: var(--fg);
    border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow);
    font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing: antialiased;
  }
  @media (prefers-color-scheme: dark) {
    .box { --bg: #1b1d21; --fg: #f3f4f6; --muted: #9ca3af; --line: #2a2d33; --soft: #24272c; --accent: #2fbfae; --accent-fg: #04231f; --shadow: 0 10px 30px rgba(0, 0, 0, 0.45); }
  }
  @media (prefers-reduced-motion: no-preference) { .box { animation: in .18s ease-out; } }
  @keyframes in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
  .brand { display: flex; align-items: center; gap: 7px; font-weight: 700; font-size: 14px; }
  .brand img { width: 18px; height: 18px; border-radius: 4px; }
  .brand .x { margin-left: auto; width: 26px; height: 26px; border: 0; border-radius: 8px; background: none; color: var(--muted); font-family: inherit; font-size: 19px; line-height: 26px; cursor: pointer; }
  .brand .x:hover { background: var(--soft); color: var(--fg); }
`;
  const boxHost = (id) => {
    const host = document.createElement('div');
    host.id = id;
    host.style.cssText = 'all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;';
    return host;
  };

  // While this tab reads offer terms: a small strip at the bottom right, so you can see it
  // without opening the popup. It says how far it got, then goes away by itself.
  const STRIP = 'perkit-c1-strip';
  let strip = null;
  let stripGone = null;
  // One at a time: two calls close together would otherwise both draw a strip.
  let stripChain = Promise.resolve();
  const showStrip = (end) => (stripChain = stripChain.then(() => drawStrip(end)).catch(() => {}));
  async function drawStrip(end) {
    if (sessionStorage.getItem(STRIP)) return; // closed with × in this tab
    const { offers } = await PerkStore.getAll();
    const dollar = Object.values(offers).filter((o) => o.bank === BANK && PerkStore.isLive(o) && o.bankSite && PerkC1Data.dollar(o.deal));
    const n = dollar.length;
    const known = dollar.filter((o) => PerkC1Data.hasTerms(o, PerkStore.ymd())).length;
    const none = dollar.filter((o) => PerkC1Data.noTerms(o, PerkStore.ymd())).length;
    if (!n) return;
    if (!strip) {
      const host = boxHost(STRIP);
      const root = host.attachShadow({ mode: 'closed' });
      root.innerHTML = `
<style>
${BOX_CSS}
  .box { width: min(300px, calc(100vw - 32px)); padding: 10px 10px 11px 12px; transition: opacity .4s ease; }
  .box.gone { opacity: 0; }
  .row { display: flex; align-items: center; gap: 8px; }
  .row img { width: 16px; height: 16px; border-radius: 4px; flex: none; }
  .title { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; font-weight: 650; }
  /* Live dot while reading (each offer takes a few seconds; it shows PerkIt is still at it). */
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); flex: none; }
  .dot[hidden] { display: none; }
  @media (prefers-reduced-motion: no-preference) { .dot { animation: pulse 1.2s ease-in-out infinite; } }
  @keyframes pulse { 50% { opacity: .25; } }
  .count { color: var(--muted); font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .x { width: 24px; height: 24px; margin: -2px -2px -2px 0; border: 0; border-radius: 7px; background: none; color: var(--muted); font-family: inherit; font-size: 18px; line-height: 24px; cursor: pointer; flex: none; }
  .x:hover { background: var(--soft); color: var(--fg); }
  .track { display: flex; align-items: center; gap: 10px; margin: 8px 2px 0 24px; } /* under the title, past the logo */
  .track[hidden] { display: none; }
  .bar { flex: 1; height: 4px; border-radius: 999px; background: var(--soft); overflow: hidden; }
  .bar span { display: block; height: 100%; width: 0; min-width: 6px; border-radius: inherit; background: var(--accent); transition: width .4s ease; }
  /* Same Stop as the popup's: a small ringed pill. */
  .stop { padding: 1px 10px; border: 0; border-radius: 999px; background: none; color: var(--muted); font: inherit; font-size: 11.5px; font-weight: 600; line-height: 18px; cursor: pointer; box-shadow: inset 0 0 0 1px var(--line); }
  .stop:hover { color: var(--fg); }
  .stop[hidden] { display: none; }
  .note { margin: 5px 0 0; padding-left: 24px; color: var(--muted); font-size: 12px; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { .box, .bar span { transition: none; } }
</style>
<div class="box" role="region" aria-label="PerkIt">
  <div class="row"><img alt="PerkIt" title="PerkIt" src="${PerkLogo}"><span class="title" aria-live="polite"><span class="dot"></span><span class="title-text"></span></span><span class="count"></span><button class="x" type="button" aria-label="Close">×</button></div>
  <div class="track"><span class="bar" role="progressbar" aria-label="Offer terms saved" aria-valuemin="0"><span></span></span><button class="stop" type="button">Stop</button></div>
  <p class="note"></p>
</div>`;
      root.querySelector('.x').onclick = () => {
        sessionStorage.setItem(STRIP, '1');
        host.remove();
        strip = null;
      };
      root.querySelector('.stop').onclick = () => setTerms((t) => ({ ...t, state: 'stopping' })).catch(() => {});
      document.documentElement.append(host);
      strip = { host, root };
    }
    const { root } = strip;
    const { c1Terms: t = {} } = await chrome.storage.local.get('c1Terms');
    const at = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    // Same words as the popup's pill ("Stopped", "Resumes tomorrow", "Resumes 3:40 PM").
    const stopping = !end && t.state === 'stopping';
    const [title, note] = stopping
      ? ['Stopping', 'PerkIt stops after this offer.']
      : !end
        ? ['Reading offer terms', 'Keep this tab open.']
        : known + none >= n
          ? [none ? 'All terms read' : 'All terms saved', none ? `Capital One has no terms for ${none}.` : 'Minimum spends and catches show on store sites.']
          : end === 'blocked' && t.blockedUntil > Date.now()
            ? ['Paused by Capital One', `Resumes ${new Date(t.blockedUntil).toDateString() === new Date().toDateString() ? at(t.blockedUntil) : 'tomorrow'}.`]
            : end === 'paused'
              ? ['Stopped', 'Resumes tomorrow.']
              : (t.used || 0) >= PER_DAY
                ? ['Done for today', 'Resumes tomorrow. Capital One allows only a few a day.']
                : ['Done for now', 'PerkIt reads the rest next time you open your offers.'];
    root.querySelector('.title-text').textContent = title;
    root.querySelector('.dot').hidden = !!end;
    root.querySelector('.count').textContent = `${known} of ${n} saved`;
    root.querySelector('.note').textContent = note;
    root.querySelector('.stop').hidden = !!end || stopping;
    root.querySelector('.track').hidden = !!end;
    const bar = root.querySelector('.bar');
    bar.setAttribute('aria-valuemax', String(n));
    bar.setAttribute('aria-valuenow', String(known));
    bar.firstElementChild.style.width = `${Math.round((known / n) * 100)}%`;
    clearTimeout(stripGone);
    root.querySelector('.box').classList.remove('gone');
    if (end) {
      // Gone after a few seconds (it's only news), unless the mouse is on it.
      const box = root.querySelector('.box');
      const fade = () => {
        if (box.matches(':hover')) return (stripGone = setTimeout(fade, 2000));
        box.classList.add('gone');
        stripGone = setTimeout(() => {
          strip?.host.remove();
          strip = null;
        }, 500);
      };
      stripGone = setTimeout(fade, 8000);
    }
  }
  // Each saved offer (and Stop) updates it. Every Capital One offers tab shows it, not only the one
  // reading (one tab reads at a time; you may be looking at another).
  chrome.storage.onChanged.addListener((ch) => {
    if (!(ch['offers:capitalone'] || ch.c1Terms) || /^\/login\b/.test(location.pathname)) return;
    termsState()
      .then((t) => {
        const live = ['reading', 'stopping'].includes(t.state) && Date.now() - Date.parse(t.at || 0) < 30000;
        if (live) return showStrip();
        if (strip && ch.c1Terms && ['done', 'stopped', 'paused', 'blocked'].includes(t.state)) return showStrip(t.state);
      })
      .catch(() => {});
  });

  // Capital One's offers login page links only to capitalone.com, which lands on your account
  // page, not back here. A small tip says the one click that brings you back: "View all offers".
  function loginTip() {
    const ID = 'perkit-c1-login-tip';
    if (!/^\/login\b/.test(location.pathname) || document.getElementById(ID) || sessionStorage.getItem(ID)) return;
    const host = boxHost(ID);
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
<style>
${BOX_CSS}
  h2 { margin: 8px 0 10px; font-size: 15px; font-weight: 700; letter-spacing: -0.01em; line-height: 1.3; }
  ol { margin: 0; padding: 0; list-style: none; counter-reset: s; display: grid; gap: 10px; }
  li { counter-increment: s; display: grid; grid-template-columns: 20px 1fr; gap: 8px; align-items: start; }
  li::before { content: counter(s); width: 20px; height: 20px; border-radius: 50%; background: var(--soft); color: var(--muted); font-size: 11px; font-weight: 700; line-height: 20px; text-align: center; }
  /* The button's label as it looks on Capital One's page, inline (a picture of a label, not a button). */
  .label { display: inline-block; padding: 0 7px; border: 1.25px solid currentColor; border-radius: 5px; font-size: 12px; font-weight: 600; line-height: 18px; white-space: nowrap; }
  .where { color: var(--muted); }
  .go { display: block; margin-top: 14px; padding: 8px 12px; border-radius: 8px; background: var(--accent); color: var(--accent-fg); font-weight: 600; text-align: center; text-decoration: none; }
  .go:hover { filter: brightness(1.06); }
  a:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
<div class="box" role="dialog" aria-label="PerkIt: how to get to your offers">
  <div class="brand"><img alt="" src="${PerkLogo}">PerkIt<button class="x" type="button" aria-label="Close">×</button></div>
  <h2>Offers open from your account page</h2>
  <ol>
    <li><span>Sign in to Capital One.</span></li>
    <li><span>Press <span class="label">View all offers</span> <span class="where">under "Activate shopping offers"</span>. You'll be back here.</span></li>
  </ol>
  <a class="go" href="https://www.capitalone.com/">Sign in to Capital One</a>
</div>`;
    root.querySelector('.x').onclick = () => {
      sessionStorage.setItem(ID, '1'); // not again in this tab
      host.remove();
    };
    document.documentElement.append(host);
  }
  loginTip();
  // The site can move to /login without a page load: look again for a little while.
  let looks = 0;
  const look = setInterval(() => (++looks > 20 ? clearInterval(look) : loginTip()), 1000);

  // PerkIt's read-only self-check (see dev/README.md): what this page has seen and saved.
  document.addEventListener('perkit:self-check', () => {
    const recs = [...seen.values()];
    const out = {
      bank: BANK,
      version: chrome.runtime.getManifest().version,
      card: (cardLabel() || '').replace(/\d{4}/g, '#') || null,
      seen: recs.length,
      online: recs.filter((r) => r.status === 'link').length,
      inStore: recs.filter((r) => r.status === 'instore').length,
      withSite: recs.filter((r) => r.bankSite).length,
      saves,
      termsSaved,
    };
    document.dispatchEvent(new CustomEvent('perkit:self-check-result', { detail: JSON.stringify(out) }));
  });
})();
