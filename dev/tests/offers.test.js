const fs=require('fs'), assert=require('assert');
const P=new Function(fs.readFileSync(process.argv[2],'utf8')+'\nreturn PerkOffers;')();
// rewards
assert.deepEqual(P.parseReward('$10 cash back'),{kind:'fixed',value:10});
assert.deepEqual(P.parseReward('15% cash back'),{kind:'percent',value:15});
assert.deepEqual(P.parseReward('10% back'),{kind:'percent',value:10});
assert.deepEqual(P.parseReward('$1.50 cash back'),{kind:'fixed',value:1.5});
assert.deepEqual(P.parseReward('5,000 points'),{kind:'points',value:5000});
assert.equal(P.parseReward('Free shipping'),null);
// the minimum spend is not the reward
assert.deepEqual(P.parseReward('Spend $50 or more, get $10 back'),{kind:'fixed',value:10});
assert.deepEqual(P.parseReward('$15 back on a purchase of $75'),{kind:'fixed',value:15});
assert.deepEqual(P.parseReward('Get $25 statement credit after you spend $100'),{kind:'fixed',value:25});
assert.equal(P.parseReward('Spend $50 or more'),null);
// terms, from the real Chase details sections
const chewy=P.parseTerms({limitations:'$10 cash back Spend $50 or more', restriction:'Use online only', description:'Earn $10 cash back on your Chewy.com purchase when you spend $50 or more, including taxes and after any discounts.'});
assert.deepEqual(chewy,{minSpend:50,maxReward:null,channel:'online',place:null});
const terminix=P.parseTerms({limitations:'', restriction:'Cash back after valid transaction(s)', description:'Earn 15% cash back on your Terminix purchase, including taxes and after any discounts, with a $25 cash back maximum. ... Offer valid in-store or online.'});
assert.deepEqual(terminix,{minSpend:null,maxReward:25,channel:'any',place:null});
const hotcakes=P.parseTerms({limitations:'5% cash back Get up to $100 back', restriction:'Use only at 5427 Ballard Ave Nw Seattle, WA 98107', description:''});
assert.equal(hotcakes.maxReward,100); assert.equal(hotcakes.channel,'in-store'); assert.match(hotcakes.place,/Ballard/);
// merchant keys
assert.equal(P.merchantKey('HP.com - Tech for Work, Home & Gaming'),'hp');
assert.equal(P.merchantKey('Chewy.com'),'chewy'); assert.equal(P.merchantKey('Chewy'),'chewy');
assert.equal(P.merchantKey("Sam's Club"),'samsclub'); assert.equal(P.merchantKey('OXO - Kitchen Tools & Gadget'),'oxo');
// value + compare: $10 on $50 Chase beats $8 on $50 Amex
const chase={deal:'$10 cash back',terms:{minSpend:50}}, amex={deal:'$8 cash back',terms:{minSpend:50}};
assert.equal(P.valueAt(chase,50),10); assert.equal(P.valueAt(amex,50),8); assert.equal(P.valueAt(chase,40),0);
assert.equal(P.valueAt({deal:'15% cash back',terms:{maxReward:25}},100),15); assert.equal(P.valueAt({deal:'15% cash back',terms:{maxReward:25}},300),25);
assert.equal(P.valueAt({deal:'5,000 points'},50),null);
// wording
assert.equal(P.describe({deal:'$10 cash back',terms:{minSpend:50}}),'$10 back on $50+');
assert.equal(P.describe({deal:'15% cash back',terms:{maxReward:25}}),'15% back up to $25');
assert.equal(P.describe({deal:'5% cash back',terms:{maxReward:100,minSpend:20}}),'5% back up to $100 on $20+');
assert.equal(P.describe({deal:'$1.50 cash back'}),'$1.50 back');
assert.equal(P.describe({deal:'Free shipping'}),'Free shipping');
console.log('ALL OFFER TESTS PASSED');
// Amex wording (real lines from the user's Amex page)
const ax = (s) => ({ deal: s, terms: P.parseTerms({ description: s }) });
assert.deepEqual(P.parseReward('Spend $300 or more, earn $75 back'), { kind: 'fixed', value: 75 });
assert.deepEqual(P.parseReward('Spend $100 or more, earn $20'), { kind: 'fixed', value: 20 });
assert.deepEqual(P.parseReward('Earn 15% back on a single purchase, up to a total of $15'), { kind: 'percent', value: 15 });
assert.equal(P.parseReward('Earn +5 Membership Rewards® points per eligible dollar spent, up to 15,000 pts'), null);
assert.deepEqual(P.parseReward('Spend $50 or more, earn 2,500 Membership Rewards® points'), { kind: 'points', value: 2500 });
assert.equal(P.describe(ax('Spend $300 or more, earn $75 back')), '$75 back on $300+');
assert.equal(P.describe(ax('Earn 15% back on a single purchase, up to a total of $15')), '15% back up to $15');
assert.equal(P.describe(ax('Spend $1,000 or more, earn $200 back')), '$200 back on $1000+');
assert.equal(P.describe(ax('Spend $20 or more, earn $6 back, up to 2 times (total of $12).')), '$6 back on $20+');
assert.equal(P.valueAt(ax('Spend $300 or more, earn $75 back'), 50), 0);
assert.equal(P.valueAt(ax('Earn 25% back on purchases, up to a total of $25'), 50), 12.5);
// Chase + Amex compare on the same store
const c = { deal: '$10 cash back', terms: { minSpend: 50 } }, a = ax('Spend $50 or more, earn $8 back');
assert.ok(P.valueAt(c, 50) > P.valueAt(a, 50));
assert.equal(P.merchantKey('Walmart.com'), P.merchantKey('Walmart'));
// card names for people: all-capitals names get normal case, initials stay
assert.equal(P.cardName('TOTAL CHECKING'), 'Total Checking');
assert.equal(P.cardName('IHG ONE REWARDS PREMIER'), 'IHG One Rewards Premier');
assert.equal(P.cardName('Platinum Card®'), 'Platinum Card®');
assert.equal(P.cardName('AT&T ACCESS MORE'), 'AT&T Access More');
// categories: the bank's own first, pet stores win, store words when the bank sent none
assert.equal(P.category({ merchant: 'Panera', bankCategory: 'FOOD' }), 'dining');
assert.equal(P.category({ merchant: 'Nike', bankCategory: 'SHOPPING' }), 'shopping');
assert.equal(P.category({ merchant: 'Some Spa', bankCategory: 'Dining' }), 'dining');
assert.equal(P.category({ merchant: "The Farmer's Dog", bankCategory: 'HOME' }), 'pets');
assert.equal(P.category({ merchant: 'Chewy' }), 'pets');
assert.equal(P.category({ merchant: 'JustFoodForDogs', bankCategory: 'PET' }), 'pets');
assert.equal(P.category({ merchant: 'Hot Dog Stand', bankCategory: 'FOOD' }), 'dining');
assert.equal(P.category({ merchant: 'Hilton Hotels' }), 'travel');
assert.equal(P.category({ merchant: 'Massage Envy', bankCategory: 'OTHER' }), 'other');
assert.equal(P.category({ merchant: 'Acme' }), 'other');
// Gas and coffee chains filed elsewhere by the bank (Citi)
assert.equal(P.category({ merchant: 'Shell', bankCategory: 'Travel' }), 'gas');
assert.equal(P.category({ merchant: 'BP', bankCategory: 'LifeStyleOffers' }), 'gas');
assert.equal(P.category({ merchant: 'Starbucks', bankCategory: 'LifeStyleOffers' }), 'dining');
assert.equal(P.category({ merchant: 'marathonsports.com', bankCategory: 'Shopping' }), 'shopping');
assert.equal(P.category({ merchant: 'Mobile Pixels', bankCategory: 'Shopping' }), 'shopping');
assert.equal(P.category({ merchant: 'Shelly Cove', bankCategory: 'Shopping' }), 'shopping');
assert.equal(P.category({ merchant: 'Lucky Pizza', bankCategory: 'LifeStyleOffers' }), 'dining');
assert.equal(P.category({ merchant: 'Yoga Studio', bankCategory: 'LifeStyleOffers' }), 'other');
assert.ok(P.CATEGORIES.includes(P.category({ merchant: 'x', bankCategory: 'TRAVEL' })));
console.log('AMEX WORDING TESTS PASSED');
