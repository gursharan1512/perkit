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
  const TERMS_DAYS = 30; // read an offer's terms again after this long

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
    // Ask the page script to read terms for offers that have none (or old ones).
    const { offers } = await PerkStore.getAll();
    const old = new Date(Date.now() - TERMS_DAYS * 864e5).toISOString();
    const items = records
      .filter((r) => r.bankSite && !(offers[r.key]?.terms?.at > old))
      .map((r) => ({ site: r.bankSite, kind: r.status === 'instore' ? 'cardLinked' : 'affiliate' }));
    if (items.length) document.dispatchEvent(new CustomEvent('perkit:c1-want', { detail: JSON.stringify({ items }) }));
  }

  // Reading terms: started / done / stopped (the popup shows it). Only these three words are kept.
  document.addEventListener('perkit:c1-progress', (e) => {
    let state = null;
    try {
      state = JSON.parse(e.detail).state;
    } catch {}
    if (['reading', 'done', 'stopped'].includes(state)) chrome.storage.local.set({ c1Terms: { state, at: new Date().toISOString() } }).catch(() => {});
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
