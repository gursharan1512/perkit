// Capital One Offers (capitaloneoffers.com): saves the offers the page shows, quietly, on this
// computer. Nothing to add here (see src/banks/capitalone-data.js): online offers work through
// Capital One's own link each time, in-store offers are activated on Capital One's page (3 at a time).
// Registered by src/background.js only if you allowed PerkIt on capitaloneoffers.com.
// Reads only what the page itself downloaded (src/page/capitalone-listen.js). No clicks, no requests.
(() => {
  const BANK = 'capitalone';
  const seen = new Map(); // bankOfferId -> record, everything seen on this page so far
  let timer = null;
  let saves = 0;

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
    await PerkStore.applyScan({ bank: BANK, cardId, records, complete: false });
    saves++;
    PerkLog.count(BANK, 'silentSave.ok');
  }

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
    };
    document.dispatchEvent(new CustomEvent('perkit:self-check-result', { detail: JSON.stringify(out) }));
  });
})();
