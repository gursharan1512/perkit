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
  const PER_DAY = 15; // Capital One's firewall blocks a browser for a day after ~50 quick detail requests
  // Terms reading, shared with the popup: { day, used, state, at, blockedUntil }.
  const termsState = async () => {
    const { c1Terms: t = {} } = await chrome.storage.local.get('c1Terms');
    // A new day: a fresh allowance (a block keeps its own end time).
    return t.day === PerkStore.ymd() ? t : { day: PerkStore.ymd(), used: 0, ...(t.blockedUntil && { blockedUntil: t.blockedUntil }) };
  };
  const pageId = Math.random().toString(36).slice(2); // this tab, for "one tab reads at a time"
  let reading = false; // this tab's page script is reading terms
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
    const old = new Date(Date.now() - TERMS_DAYS * 864e5).toISOString();
    const items = records
      .filter((r) => r.bankSite && PerkC1Data.dollar(r.deal) && !(offers[r.key]?.terms?.at > old))
      .map((r) => ({ site: r.bankSite, kind: r.status === 'instore' ? 'cardLinked' : 'affiliate' }));
    const max = PER_DAY - (t.used || 0);
    if (!items.length || max <= 0) return;
    reading = true;
    await setTerms((s) => ({ ...s, state: 'reading', owner: pageId })); // claim it before asking
    document.dispatchEvent(new CustomEvent('perkit:c1-want', { detail: JSON.stringify({ items, max }) }));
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
      setTerms((t) => end(t, state)).catch(() => {});
    } else if (state === 'blocked') {
      reading = false;
      const sec = Number.isFinite(m.retryAfter) && m.retryAfter > 0 ? Math.min(m.retryAfter, 2 * 86400) : 86400;
      setTerms((t) => ({ ...t, state, blockedUntil: Date.now() + sec * 1000 })).catch(() => {});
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
