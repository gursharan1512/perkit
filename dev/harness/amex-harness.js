window.PerkRunner={api:{sleep:(ms)=>new Promise(r=>setTimeout(r,ms)),waitFor:async(c,t=10000)=>{const e=Date.now()+t;while(Date.now()<e){if(c())return true;await new Promise(r=>setTimeout(r,250));}return !!c();}}};
window.PerkStore={ymd(d){d=d||new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`}};

window.PerkOffers = {
  num: (s) => parseFloat(String(s).replace(/,/g, '')),
  parseReward(text) {
    const t = String(text || '');
    let m;
    if ((m = t.match(/earn\s+(\d+(?:\.\d+)?)\s*%/i))) return { kind: 'percent', value: this.num(m[1]) };
    if ((m = t.match(/earn\s+\$\s?(\d[\d,]*(?:\.\d+)?)/i))) return { kind: 'fixed', value: this.num(m[1]) };
    if ((m = t.match(/earn\s+(\d[\d,]*)\s+(?:membership rewards®?\s+|bonus\s+)?(points|miles)\b/i)))
      return { kind: m[2].toLowerCase(), value: this.num(m[1]) };
    if (/points? per (eligible )?dollar/i.test(t)) return null; // "+5 points per dollar": no fixed value
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*%/))) return { kind: 'percent', value: this.num(m[1]) };
    if ((m = t.match(/\$\s?(\d[\d,]*(?:\.\d+)?)/))) return { kind: 'fixed', value: this.num(m[1]) };
    if ((m = t.match(/(\d[\d,]*)\s*(points|miles)/i))) return { kind: m[2].toLowerCase(), value: this.num(m[1]) };
    return null;
  },
  parseTerms({ limitations = '', restriction = '', description = '' }) {
    const text = `${limitations} ${description}`;
    const money = '\\$\\s?(\\d[\\d,]*(?:\\.\\d+)?)';
    const pick = (...res) => {
      for (const re of res) {
        const m = text.match(re);
        if (m) return this.num(m[1]);
      }
      return null;
    };
    const minSpend = pick(
      new RegExp(`spend\\s+${money}\\s+or\\s+more`, 'i'),
      new RegExp(`(?:minimum|min\\.?)\\s+(?:purchase|spend)\\s+(?:of\\s+)?${money}`, 'i'),
      new RegExp(`purchases?\\s+of\\s+${money}\\s+or\\s+more`, 'i')
    );
    const maxReward = pick(
      new RegExp(`up\\s+to\\s+(?:a\\s+total\\s+of\\s+)?${money}`, 'i'),
      new RegExp(`\\(total\\s+of\\s+${money}\\)`, 'i'),
      new RegExp(`${money}\\s+cash\\s+back\\s+maximum`, 'i'),
      new RegExp(`maximum\\s+(?:of\\s+)?${money}`, 'i')
    );
    let channel = null;
    let place = null;
    if (/online only/i.test(restriction)) channel = 'online';
    else if (/use only at\s+(.+)/i.test(restriction)) {
      channel = 'in-store';
      place = restriction.match(/use only at\s+(.+)/i)[1].trim();
    } else if (/gas pump/i.test(restriction)) channel = 'in-store';
    else if (/in-store or online/i.test(description)) channel = 'any';
    return { minSpend, maxReward, channel, place };
  },
  merchantKey(name) {
    return String(name || '')
      .toLowerCase()
      .split(/\s+[-–|]\s+/)[0]
      .replace(/^www\./, '')
      .replace(/\.(com|net|org|co|us)\b/g, '')
      .replace(/[^a-z0-9]/g, '');
  },
  reward: (o) => o.reward || PerkOffers.parseReward(o.deal),
  valueAt(o, spend) {
    const r = this.reward(o);
    if (!r) return null;
    const min = o.terms?.minSpend || 0;
    if (spend < min) return 0;
    if (r.kind === 'fixed') return r.value;
    if (r.kind === 'percent') return Math.min((spend * r.value) / 100, o.terms?.maxReward ?? Infinity);
    return null; // points/miles: value depends on the program
  },
  money: (n) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`),
  describe(o) {
    const r = this.reward(o);
    if (!r) return o.deal || '';
    const t = o.terms || {};
    let s =
      r.kind === 'fixed'
        ? `${this.money(r.value)} back`
        : r.kind === 'percent'
          ? `${r.value}% back`
          : `${r.value.toLocaleString()} ${r.kind}`;
    if (r.kind === 'percent' && t.maxReward) s += ` up to ${this.money(t.maxReward)}`;
    if (t.minSpend) s += ` on ${this.money(t.minSpend)}+`;
    return s;
  },
};


(() => {
  const ORIGIN = 'https://global.americanexpress.com';
  const SELECTORS = {
    addButton: '[data-testid="merchantOfferListAddButton"]', // "+" on an offer row
    detailsLink: '[data-testid="merchantOfferDetailsLink"]', // "View Details" (one per offer row)
    addedStrip: '[data-testid="scroll-container"]', // "Added to Card (N)" strip at the top
    addedTile: '[data-testid^="added-offer-tile-"]', // one offer in that strip
    cardMenu: '[data-testid="simple_switcher_combobox"]',
    cardOption: '[data-testid^="simple_switcher_product_option_"]', // cards only (not "Overview")
  };
  const TEXT = {
    noise: /^(new|terms apply|view details|learn more|scroll (left|right)|view all( offers)?)$/i,
    expires: /^expires\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i,
    addedCount: /Added to Card \((\d+)\)/,
    signIn: /log ?in/i,
  };
  const { sleep, waitFor } = PerkRunner.api;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const page = () => location.pathname.replace(/\/+$/, '');
  const onEligible = () => page() === '/offers' || page() === '/offers/eligible';
  const onEnrolled = () => page() === '/offers/enrolled';
  const tokenFromUrl = () => new URLSearchParams(location.search).get('opaqueAccountId');
  const signedOut = () =>
    /login/i.test(location.pathname) || !!document.querySelector('input[type="password"]') || TEXT.signIn.test(document.title);
  const isOffersPage = () => location.hostname === 'global.americanexpress.com' && page().startsWith('/offers');
  const addedCount = () => {
    const m = document.body.innerText.match(TEXT.addedCount);
    return m ? parseInt(m[1], 10) : null;
  };
  function rowOf(link) {
    let r = link;
    while (r.parentElement && r.parentElement.querySelectorAll(SELECTORS.detailsLink).length === 1) r = r.parentElement;
    return r;
  }
  const rows = () =>
    [...document.querySelectorAll(SELECTORS.detailsLink)].filter((l) => !l.closest(SELECTORS.addedStrip)).map(rowOf);
  const lines = (el) =>
    el.innerText
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s && !TEXT.noise.test(s));
  function parseExpiry(line) {
    const m = line && line.match(TEXT.expires);
    if (!m) return null;
    const year = m[3].length === 2 ? 2000 + parseInt(m[3], 10) : parseInt(m[3], 10);
    const d = new Date(year, parseInt(m[1], 10) - 1, parseInt(m[2], 10));
    return isNaN(d) ? null : { date: PerkStore.ymd(d), source: 'exact', raw: line, seenAt: PerkStore.ymd() };
  }
  const makeId = (merchant, expiry) => `${PerkOffers.merchantKey(merchant)}|${expiry?.date || 'no-date'}`;
  function readOffer(row) {
    const ls = lines(row);
    const merchant = ls[0] || '';
    const expLine = ls.find((l) => TEXT.expires.test(l));
    const deal = ls.find((l, i) => i > 0 && l !== expLine) || '';
    const expiry = parseExpiry(expLine);
    return {
      bankOfferId: makeId(merchant, expiry),
      merchant,
      deal,
      status: row.querySelector(SELECTORS.addButton) ? 'available' : 'added',
      expiry,
      terms: { ...PerkOffers.parseTerms({ description: deal }), text: deal, at: new Date().toISOString() },
      rawText: ls.join(' | ').slice(0, 300),
    };
  }
  const offerId = (row) => readOffer(row).bankOfferId;
  const canAdd = (row) => !!row.querySelector(SELECTORS.addButton);
  function extraRecords() {
    if (!onEligible()) return [];
    return [...document.querySelectorAll(SELECTORS.addedTile)].map((tile) => {
      const ls = lines(tile);
      const expiry = parseExpiry(ls.find((l) => TEXT.expires.test(l)));
      return { bankOfferId: makeId(ls[0], expiry), merchant: ls[0] || '', status: 'added', expiry };
    });
  }
  async function loadAll(ctx, card, api) {
    let last = -1;
    let stable = 0;
    for (let i = 0; i < 40 && stable < 3; i++) {
      await api.checkpoint(ctx, card);
      window.scrollTo(0, document.body.scrollHeight);
      await sleep(800);
      const n = rows().length;
      stable = n === last ? stable + 1 : 0;
      last = n;
    }
    window.scrollTo(0, 0);
    const strip = document.querySelectorAll(SELECTORS.addedTile).length;
    const count = addedCount();
    return { complete: stable >= 3 && (count == null ? strip === 0 : strip === count) };
  }
  async function closeSuccessPopup() {
    const d = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].find(
      (x) => x.innerText.trim() && /added|enrolled|success/i.test(x.innerText) && x.getClientRects().length
    );
    const close = d && [...d.querySelectorAll('button')].find((b) => /close|ok|got it|done/i.test(b.getAttribute('aria-label') || b.textContent));
    if (close) {
      close.click();
      await sleep(500);
    }
  }
  async function addOne(row) {
    const rec = readOffer(row);
    const btn = row.querySelector(SELECTORS.addButton);
    if (!btn) return null;
    const before = addedCount() ?? 0;
    btn.click();
    const ok = await waitFor(() => (addedCount() ?? 0) > before || !btn.isConnected || !row.isConnected, 10000);
    await closeSuccessPopup();
    return ok ? { ...rec, status: 'added' } : null;
  }
  const cardLabel = (text) =>
    norm(text)
      .replace(/\s*•+\s*(\d+)\s*$/, ' …$1')
      .replace(/\s*ending in\s*(\d+)\.?\s*$/i, ' …$1')
      .trim();
  const currentCard = () => {
    const el = document.querySelector(SELECTORS.cardMenu);
    return el ? cardLabel(el.innerText) : null;
  };
  async function listCards() {
    const menu = document.querySelector(SELECTORS.cardMenu);
    if (!menu) {
      const l = currentCard();
      return l ? [{ label: l, index: -1, token: tokenFromUrl() }] : [];
    }
    if (menu.getAttribute('aria-expanded') !== 'true') menu.click();
    await waitFor(() => document.querySelectorAll(SELECTORS.cardOption).length > 0, 4000);
    const cards = [...document.querySelectorAll(SELECTORS.cardOption)].map((o, index) => ({
      label: cardLabel(o.getAttribute('aria-label') || o.innerText),
      index,
      token: (o.id || '').replace(/^combo-/, '') || null,
    }));
    await closeMenu();
    return cards;
  }
  async function closeMenu() {
    const menu = document.querySelector(SELECTORS.cardMenu);
    if (menu?.getAttribute('aria-expanded') !== 'true') return;
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(400);
    if (menu.getAttribute('aria-expanded') === 'true') menu.click();
  }
  function onCard(card) {
    const shown = currentCard();
    if (card.index >= 0 && shown && shown !== card.label) return false;
    const urlToken = tokenFromUrl();
    if (card.token && urlToken && urlToken !== card.token) return false;
    return true;
  }
  const ready = () =>
    waitFor(() => signedOut() || rows().length > 0 || addedCount() != null, 20000).then(() => sleep(1500));
  const urlFor = (path, card) => `${ORIGIN}${path}${card.token ? `?opaqueAccountId=${encodeURIComponent(card.token)}` : ''}`;
  async function step_open(ctx, card, api) {
    await api.checkpoint(ctx);
    const here = onEligible() && (!card.token || tokenFromUrl() === card.token || (!tokenFromUrl() && currentCard() === card.label));
    if (here) {
      await ready();
      return true;
    }
    await api.report('running', `${ctx.prefix}Opening this card's offers…`);
    location.href = urlFor('/offers/eligible', card);
    return 'navigating';
  }
  async function step_enrolled(ctx, card, api) {
    await api.report('running', `${ctx.prefix}Opening added offers to read their terms…`);
    location.href = urlFor('/offers/enrolled', card);
    return 'navigating';
  }
  async function step_readEnrolled(ctx, card, api, run) {
    await ready();
    await api.checkpoint(ctx, card);
    if (!onEnrolled()) return;
    await loadAll(ctx, card, api);
    const list = rows().map((r) => ({ ...readOffer(r), status: 'added' }));
    await api.saveRecords(card, list);
    run.detailsRead = list.length;
  }
  window.__ax={rows,readOffer,extraRecords,listCards,currentCard,addedCount,onEligible,canAdd,signedOut,isOffersPage,loadAll};})();