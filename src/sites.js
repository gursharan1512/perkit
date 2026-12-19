// PerkIt: which of your saved offers belong to the website you're on.
//
// Runs only on your computer (popup + background). The site you visit is never saved or sent.
//
// Each offer gets its store's website from the most trusted source it has:
//   1. bank    the bank's own link to the store (Chase, Amex), saved as offer.bankSite
//   2. name    the store name is a website ("HEYDUDE.com - Shoes", "drunkelephant.com")
//   3. list    PerkSites.LIST below: big stores whose website isn't their name (checked by hand)
//   4. terms   a website in the offer's terms, ONLY if it looks like the store's name
//              (terms sometimes name other stores' sites)
// No source = no sure match. "Possible" matches (the site name equals the store name, e.g.
// nike.com and "Nike") are shown in the popup as possible only, never used to light the icon.
// You can also tell PerkIt "this store is this site" (taught), and hide a wrong match (hidden).

var PerkSites = {
  // Endings where the store name is one level deeper ("shop.co.uk" is not a store).
  MULTI: new Set(['co.uk', 'org.uk', 'me.uk', 'com.au', 'net.au', 'co.nz', 'co.jp', 'co.in', 'com.mx', 'com.br', 'co.kr', 'com.sg', 'com.hk', 'co.za', 'com.tr', 'com.cn', 'com.ar']),
  // Never a store: banks, card networks, offer networks, link trackers, image hosts, short links.
  NOT_STORE: new Set([
    'chase.com', 'jpmorgan.com', 'jpmorganchase.com', 'americanexpress.com', 'aexp.com', 'aexp-static.com', 'amex.com',
    'citi.com', 'citibank.com', 'citicards.com', 'cardlytics.com', 'visa.com', 'mastercard.com', 'discover.com',
    'capitalone.com', 'bankofamerica.com', 'wellsfargo.com', 'wf.com', 'wellsfargomedia.com', 'doubleclick.net', 'googleadservices.com', 'gstatic.com',
    'googleapis.com', 'cloudfront.net', 'akamaihd.net', 'akamaized.net', 'scene7.com', 'bit.ly', 'tinyurl.com',
    'ow.ly', 't.co', 'lnkd.in', 'linksynergy.com', 'awin1.com', 'anrdoezrs.net', 'dpbolvw.net', 'jdoqocy.com',
    'kqzyfj.com', 'tkqlhce.com', 'emjcd.com', 'sjv.io', 'pxf.io', 'impact.com', 'shareasale.com', 'rakuten.com',
  ]),
  // Website endings we accept in names and terms text.
  TLD: 'com|net|org|co|us|io|shop|store|ai|app|tv|me|biz|info|ca|uk|de|fr|it|jp|au|travel|club|fm|ly|gg|eu|ch|nl|se',

  // Big stores whose website isn't just their name. Key = PerkSites.key(store name).
  // Checked by hand. Add only stores you're sure of: a wrong entry shows a wrong offer.
  LIST: {
    outbacksteakhouse: 'outback.com',
    americaneagle: 'ae.com',
    americaneagleoutfitters: 'ae.com',
    marriottbonvoy: 'marriott.com',
    hintwater: 'drinkhint.com',
    josabank: 'josbank.com',
    thehomedepot: 'homedepot.com',
    sallybeautysupply: 'sallybeauty.com',
    chipotlemexicangrill: 'chipotle.com',
    barnesnoble: 'barnesandnoble.com',
    bathbodyworks: 'bathandbodyworks.com',
    cvspharmacy: 'cvs.com',
    zenni: 'zennioptical.com',
    burgerking: 'bk.com',
    ultabeauty: 'ulta.com',
    hiltonhotels: 'hilton.com',
    deltaairlines: 'delta.com',
    unitedairlines: 'united.com',
    americanairlines: 'aa.com',
    southwestairlines: 'southwest.com',
    avisrentacar: 'avis.com',
    sixtrentacar: 'sixt.com',
    enterpriserentacar: 'enterprise.com',
    thenewyorktimes: 'nytimes.com',
    newyorktimes: 'nytimes.com',
    thewallstreetjournal: 'wsj.com',
    wallstreetjournal: 'wsj.com',
    peetscoffee: 'peets.com',
    ubereats: 'ubereats.com',
  },

  // Words too common to prove a terms website belongs to this store.
  COMMON: new Set(('shop store stores online official market grill bar cafe restaurant kitchen company wine spirits hotel hotels travel ' +
    'beauty home pizza coffee food foods fitness club golf sports outlet supply direct care health pets auto cars gift gifts card cards ' +
    'plan plans delivery apparel clothing shoes jewelry water farm farms mexican thai indian american north south east west city new ' +
    'york premium luxury annual subscription membership service services express world brand brands group inc the and for with your').split(' ')),

  // "https://www.Shop.Nike.com/x" -> "shop.nike.com". Only real web addresses (no IPs, no localhost).
  host(url) {
    let h;
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      h = u.hostname.toLowerCase().replace(/\.$/, '');
    } catch {
      return null;
    }
    if (!h.includes('.') || /^[\d.]+$/.test(h) || h.includes(':')) return null;
    return h;
  },

  // "shop.nike.com" -> "nike.com"; "www.argos.co.uk" -> "argos.co.uk". The store's own address.
  base(host) {
    const parts = String(host || '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
    if (parts.length < 2 || parts.some((p) => !/^[a-z0-9-]{1,63}$/.test(p))) return null;
    const two = parts.slice(-2).join('.');
    if (this.MULTI.has(two)) return parts.length >= 3 ? parts.slice(-3).join('.') : null;
    return two;
  },

  // "nike.com" -> "nike"; "t-mobile.com" -> "tmobile" (for comparing with store names)
  label: (base) => String(base || '').split('.')[0].replace(/-/g, ''),

  // Website addresses written in text: "Shop at www.Nike.com/sale" -> ["nike.com"]
  domainsIn(text) {
    const re = new RegExp(`(?:https?://)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:${this.TLD}))(?![a-z0-9-])`, 'gi');
    const out = [];
    for (const m of String(text || '').slice(0, 5000).matchAll(re)) {
      if (m.index > 0 && /[@\w]/.test(text[m.index - 1])) continue; // part of an email or a longer word
      const b = this.base(m[1]);
      if (b && !this.NOT_STORE.has(b) && !out.includes(b)) out.push(b);
    }
    return out;
  },

  // A link or address from a bank -> the store's address, or null if it isn't a store.
  fromLink(link) {
    const s = String(link || '').trim();
    if (!s) return null;
    const h = this.host(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    const b = h && this.base(h);
    return b && !this.NOT_STORE.has(b) && new RegExp(`\\.(${this.TLD})$`).test(b) ? b : null;
  },

  // Store name -> words: "The Home Depot® - Tools" -> ["the","home","depot"]
  words(name) {
    const first = String(name || '').split(/\s+[-–|]\s+|\s*\(/)[0];
    return first
      .toLowerCase()
      .replace(/[®™©]/g, '')
      .replace(/&/g, ' and ')
      .replace(/['’]/g, '')
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
  },

  // Same idea as PerkOffers.merchantKey: "HP.com - Tech" -> "hp", "Barnes & Noble" -> "barnesnoble"
  key(name) {
    return String(name || '')
      .toLowerCase()
      .split(/\s+[-–|]\s+/)[0]
      .replace(/^www\./, '')
      .replace(/\.(com|net|org|co|us)\b/g, '')
      .replace(/[^a-z0-9]/g, '');
  },

  // The store name itself is a website: "HEYDUDE.com - Shoes" / "Total Wireless.com - Phones"
  nameSite(name) {
    const first = String(name || '').split(/\s+[-–|]\s+|\s+\(/)[0].trim().toLowerCase().replace(/^www\./, '');
    if (!new RegExp(`^[a-z0-9][a-z0-9 .-]*\\.(${this.TLD})(/\\S*)?$`).test(first)) return null;
    const b = this.base(first.replace(/\/.*$/, '').replace(/\s+/g, ''));
    return b && !this.NOT_STORE.has(b) ? b : null;
  },

  // Does this address look like this store's own? (used only for addresses found in terms)
  related(base, name) {
    const lab = this.label(base);
    const ws = this.words(name).filter((w) => w !== 'the');
    const squash = ws.join('');
    if (!lab || !squash) return false;
    if (lab === squash) return true;
    // "outback" for Outback Steakhouse, "mypiada" for Piada, "drinkhint" for Hint Water.
    // Only the store's FIRST word counts ("wireless.com" is not Total Wireless).
    if (lab.length >= 4 && (squash.startsWith(lab) || (squash.length >= 4 && lab.includes(squash)))) return true;
    const w = ws[0];
    return w.length >= 4 && !this.COMMON.has(w) && lab.includes(w);
  },

  // The store's website for one saved offer: { site, how } or null.
  siteOf(o) {
    const bank = this.fromLink(o.bankSite);
    if (bank) return { site: bank, how: 'bank' };
    const named = this.nameSite(o.merchant);
    if (named) return { site: named, how: 'name' };
    const listed = this.LIST[this.key(o.merchant)];
    if (listed) return { site: listed, how: 'list' };
    for (const d of this.domainsIn(o.terms?.text)) if (this.related(d, o.merchant)) return { site: d, how: 'terms' };
    return null;
  },

  // Fills in bankSite on offers that don't have one, from
  //   - store websites a bank sent apart from its offers (bankSites = { amex: { <merchantKey>: "nike.com" } });
  //     "?a.com b.com" = addresses named in the offer's text: used only if one fits the store's name
  //   - the same store's offer on another card of the same bank (the bank link was read on that card)
  withBankSites(offers, bankSites) {
    const lists = bankSites && typeof bankSites === 'object' ? bankSites : {};
    const fromCards = new Map();
    for (const o of offers) if (o.bankSite && o.merchantKey) fromCards.set(`${o.bank}|${o.merchantKey}`, o.bankSite);
    if (!fromCards.size && !Object.keys(lists).length) return offers;
    return offers.map((o) => {
      if (o.bankSite || !o.merchantKey) return o;
      let s = fromCards.get(`${o.bank}|${o.merchantKey}`) || lists[o.bank]?.[o.merchantKey];
      if (typeof s === 'string' && s.startsWith('?')) s = this.domainsIn(s.slice(1)).find((d) => this.related(d, o.merchant));
      return typeof s === 'string' ? { ...o, bankSite: s } : o;
    });
  },

  // The store part of a bank's offer name: "YouTube Premium: 50% off your…" -> "YouTube Premium",
  // "Nordstrom - Special Amex Offer" -> "Nordstrom".
  storeName(merchant) {
    const m = String(merchant || '').trim();
    return m.split(/\s*:\s+|\s+[-–—|]\s+/)[0].trim() || m;
  },

  // Rows for the box on a store's page, grouped: store -> offer (same deal and end date) -> the cards
  // it's on. rows = [{ merchant, deal, expires, soon, card, colors, added, bank }] (best first).
  // Offers you marked "Used it" (usedOffers = { offer key: end date }) are left out everywhere.
  withoutUsed: (offers, used) => (used ? offers.filter((o) => !(typeof o.key === 'string' && Object.hasOwn(used, o.key))) : offers), // '' = no end date

  group(rows) {
    const stores = new Map();
    for (const r of rows) {
      const name = this.storeName(r.merchant);
      const sk = name.toLowerCase();
      if (!stores.has(sk)) stores.set(sk, { name, offers: new Map() });
      const offers = stores.get(sk).offers;
      const ok = `${r.deal}|${r.expires || ''}|${r.link ? 'link' : ''}`; // a Capital One link offer is its own row
      if (!offers.has(ok)) offers.set(ok, { deal: r.deal, expires: r.expires || '', soon: !!r.soon, ...(r.link && { link: true }), cards: [] });
      const o = offers.get(ok);
      if (!o.cards.some((c) => c.name === r.card)) o.cards.push({ name: r.card, colors: r.colors, added: !!r.added, bank: r.bank, ...(r.ref && { ref: r.ref }) });
    }
    return [...stores.values()].map((s) => ({
      name: s.name,
      offers: [...s.offers.values()].map((o) => ({ ...o, cards: o.cards.sort((a, b) => b.added - a.added) })),
    }));
  },

  // Offers worth showing on a website: still running, and not in-store only.
  usable(o, today) {
    if (o.status !== 'added' && o.status !== 'available' && o.status !== 'link') return false; // 'link': Capital One online
    if (o.expiry?.date && o.expiry.date < today) return false;
    return o.terms?.channel !== 'in-store';
  },

  // Offers for the page at `url`.
  //   sure:     offers whose store website is this site (or you said so)
  //   possible: offers with no known website whose store name equals the site name
  // taught = { "nike.com": ["nike"] }, hidden = { "nike.com": ["nikestore"] } (store keys)
  match(url, offers, { today, taught = {}, hidden = {} } = {}) {
    const h = this.host(url);
    const site = h && this.base(h);
    if (!site || this.NOT_STORE.has(site)) return null;
    const lab = this.label(site);
    const told = new Set(taught[site] || []);
    const hide = new Set(hidden[site] || []);
    const sure = [];
    const possible = [];
    for (const o of offers) {
      if (!this.usable(o, today)) continue;
      const k = this.key(o.merchant);
      if (hide.has(k)) continue;
      const s = this.siteOf(o);
      if ((s && s.site === site) || told.has(k)) sure.push(o);
      else if (!s && lab.length >= 3 && k === lab) possible.push(o);
    }
    return { site, sure, possible };
  },

  // Every site with at least one sure offer (for lighting up PerkIt's icon).
  allSites(offers, { today, taught = {} } = {}) {
    const keys = new Set();
    const out = new Set();
    for (const o of offers) {
      if (!this.usable(o, today)) continue;
      const s = this.siteOf(o);
      if (s) out.add(s.site);
      keys.add(this.key(o.merchant));
    }
    for (const [site, ks] of Object.entries(taught)) if (ks.some((k) => keys.has(k)) && this.base(site) === site) out.add(site);
    return [...out].sort();
  },
};

if (typeof module !== 'undefined') module.exports = PerkSites;
