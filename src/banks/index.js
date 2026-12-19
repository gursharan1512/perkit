// Banks PerkIt supports, for the popup. Adding a bank = a file in src/banks/,
// an entry here, and a content_scripts entry in manifest.json.
// saveOnly (Capital One): PerkIt only saves its offers (nothing to add); its page scripts are
// registered by src/background.js once you allow capitaloneoffers.com (permission: PerkBanks.C1).

const PerkBanks = {
  chase: {
    id: 'chase',
    name: 'Chase',
    offersUrl: 'https://secure.chase.com/web/auth/dashboard#/dashboard/merchantOffers/offer-hub',
    matches: (host) => host === 'chase.com' || host.endsWith('.chase.com'),
    fast: true, // has Fast mode (src/banks/chase.js step_fastAdd)
    orderHint: '',
  },
  amex: {
    id: 'amex',
    name: 'Amex',
    offersUrl: 'https://global.americanexpress.com/offers/eligible',
    matches: (host) => host === 'americanexpress.com' || host.endsWith('.americanexpress.com'),
    fast: true, // has Fast mode (src/banks/amex.js step_fastAdd)
    orderHint: 'Amex usually lets an offer go on only one card. Drag to set order: the top card gets first pick.',
  },
  citi: {
    id: 'citi',
    name: 'Citi',
    offersUrl: 'https://online.citi.com/US/nga/products-offers/merchantoffers',
    matches: (host) => host === 'online.citi.com',
    fast: true, // has Fast mode (src/banks/citi.js step_fastAdd)
    orderHint: '',
  },
  wellsfargo: {
    id: 'wellsfargo', // same id as the Wells Fargo entry in src/cards.js
    name: 'Wells Fargo',
    // The account summary: PerkIt goes on to the Deals page through its "More Deals" button
    // (opening the Deals page by its address signs you out).
    offersUrl: 'https://connect.secure.wellsfargo.com/accounts/start',
    matches: (host) => host === 'web.secure.wellsfargo.com' || host === 'connect.secure.wellsfargo.com',
    fast: true, // has Fast mode (src/banks/wellsfargo.js step_fastAdd)
    orderHint: '',
  },
  capitalone: {
    id: 'capitalone',
    name: 'Capital One',
    offersUrl: 'https://capitaloneoffers.com/feed',
    matches: (host) => host === 'capitaloneoffers.com',
    saveOnly: true,
    orderHint: '',
  },
};
Object.defineProperty(PerkBanks, 'C1', { value: { origins: ['https://capitaloneoffers.com/*'] } }); // not a bank (not listed)

PerkBanks.forUrl = (url) => {
  try {
    const host = new URL(url).hostname;
    return Object.values(PerkBanks).find((b) => typeof b === 'object' && b.matches(host)) || null;
  } catch {
    return null;
  }
};
