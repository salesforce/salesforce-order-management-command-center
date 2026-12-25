/*
 * Copyright (c) 2026, Salesforce, Inc.
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keptMethod, shownTotals, checkoutAmount, offeredStores, estimateText, cartMismatch, totalsRows, promoRows, orderSpread, receiptRows, savedOf, promoCount } from "../../../public/service-center/oobo.js";
import { whyNot, optionVariant, priceRange } from "../../../public/service-center/panel-kit.js";

const UPS = { id: '2Dm000000000000001', name: 'UPS 2-Day Delivery' }, FEDEX = { id: '2Dm000000000000002', name: 'FedEx Same Day Delivery' };
const view = (selected, methods = [UPS, FEDEX]) => ({ checkoutId: 'c1', groups: [{ id: 'g1', selected, methods }] });

test('the checkout confirmation shows the amount using the quoted currency precision', () => {
  const display = new Intl.NumberFormat('en', { style: 'currency', currency: 'KWD' });
  assert.equal(checkoutAmount(42.124, 'KWD'), display.format(42.124));
  assert.notEqual(checkoutAmount(42.124, 'KWD'), checkoutAmount(42.123, 'KWD'));
});

test('a new cart or address keeps the delivery method the agent chose, when the store still offers it', () => {
  assert.equal(keptMethod(view(UPS.id), FEDEX), FEDEX.id, 'the store fell back to its default: send the agent’s choice again');
  assert.equal(keptMethod(view(FEDEX.id), FEDEX), null, 'already selected: nothing to send');
  assert.equal(keptMethod(view(UPS.id, [UPS]), FEDEX), null, 'not offered any more: the store’s choice stands');
  assert.equal(keptMethod(view(UPS.id), null), null, 'the agent hasn’t chosen: the store’s default stands');
  assert.equal(keptMethod(view(UPS.id, [UPS, { ...FEDEX, id: '2Dm000000000000009' }]), FEDEX), '2Dm000000000000009', 'the same method by name in another checkout');
  assert.equal(keptMethod({ groups: [] }, FEDEX), null);
});

test('while the store re-prices, the last totals stay on screen, marked as updating, instead of blinking out', () => {
  const t = { products: 155.99, charges: 12.99, tax: 0, total: 168.98 }, cart = { TotalProductAmount: 71.99 };
  assert.deepEqual(shownTotals({ t, cart, last: null, working: false }), { kind: 'checkout', t, stale: false });
  assert.deepEqual(shownTotals({ t: null, cart: null, last: t, working: true }), { kind: 'checkout', t, stale: true }, 'the cart is being rebuilt');
  assert.deepEqual(shownTotals({ t: null, cart, last: t, working: true }), { kind: 'checkout', t, stale: true }, 'the checkout is catching up');
  assert.deepEqual(shownTotals({ t: null, cart, last: null, working: true }), { kind: 'cart', cart, stale: false }, 'nothing older to show');
  assert.deepEqual(shownTotals({ t: null, cart, last: t, working: false }), { kind: 'cart', cart, stale: false }, 'no ship-to yet: the cart’s own total');
  assert.deepEqual(shownTotals({ t: null, cart: null, last: null, working: true }), { kind: 'none', stale: false });
});

test('a new order is offered only in stores that can take it: a Lightning store’s site must be live', () => {
  const s = (id, type, o = {}) => ({ id, name: id, type, pricebooks: type === 'B2CE' ? [] : ['01s'], member: false, live: type === 'B2CE' ? null : true, ...o });
  const st = { buyer: null, recent: null, stores: [s('Alpine', 'B2C'), s('a', 'B2C', { live: false }), s('Unknown', 'B2C', { live: null }), s('Correct Alpine', 'B2CE'), s('Wholesale', 'B2B', { member: true, live: false })] };
  assert.deepEqual(offeredStores(st, false).map((x) => x.id), ['Alpine', 'Correct Alpine', 'Unknown'], 'not a site that is down; unknown is kept');
  assert.deepEqual(offeredStores(st, true).map((x) => x.id), [], 'a business buys through a live B2B store only');
});

test('a B2C Commerce store is offered when it took an order in the last 12 months, or it’s where this customer last ordered', () => {
  const s = (id, ordered) => ({ id, name: id, type: 'B2CE', pricebooks: [], member: false, live: null, ordered });
  const st = { buyer: null, recent: 'Theirs', stores: [s('Busy', true), s('Idle', false), s('Theirs', false), s('Unknown', null)] };
  assert.deepEqual(offeredStores(st, false).map((x) => x.id), ['Theirs', 'Busy', 'Unknown']);
});

test('a delivery estimate reads as when it arrives, when and where it ships from, and each shipment when it splits', () => {
  const day = (s) => s.slice(5, 10), names = { A: 'Eco Pod Chai', B: 'Kwurreeg Pod Coffee' }, nameOf = (sku) => names[sku];
  const ship = (location, name, skus, from, shipBy) => ({ location, name, skus: skus.map((sku) => ({ sku, quantity: 1 })), from, to: from, shipBy });
  assert.deepEqual(estimateText({ from: '2026-10-15T23:00', to: '2026-10-15T23:00', shipBy: '2026-10-13T19:00', shipments: [ship('W001', 'Reno NV Warehouse', ['A', 'B'], '2026-10-15T23:00', '2026-10-13T19:00')] }, nameOf, day),
    { main: 'Arrives 10-15', detail: ['Ships 10-13 from Reno NV Warehouse'] });
  assert.deepEqual(estimateText({ from: '2026-10-15T23:00', to: '2026-10-20T23:00', shipBy: '2026-10-13T19:00', shipments: [ship('W001', 'Reno NV Warehouse', ['A'], '2026-10-15T23:00', '2026-10-13T19:00'),
    ship('0240', null, ['B'], '2026-10-20T23:00', '2026-10-16T19:00')] }, nameOf, day),
  { main: 'Arrives 10-15 to 10-20, in 2 shipments', detail: ['Eco Pod Chai from Reno NV Warehouse, arrives 10-15', 'Kwurreeg Pod Coffee from 0240, arrives 10-20'] }, 'a location with no name shows its reference');
  assert.equal(estimateText(null, nameOf, day), null);
});

test('a store cart that doesn’t hold what the agent entered is called out: another quantity, or a product they didn’t add', () => {
  const line = (productId, name, quantity) => ({ productId, name, quantity: String(quantity) }), bd = (...ls) => ({ lines: ls.map(([productId, name, quantity]) => ({ productId, name, quantity })) });
  assert.deepEqual(cartMismatch([line('A', 'Green Tea', 2), line('B', 'YetiBar', 1)], bd(['A', 'Green Tea', 4], ['B', 'YetiBar', 1], ['C', 'Leftover', 3])),
    [{ name: 'Green Tea', want: 2, got: 4 }, { name: 'Leftover', want: 0, got: 3 }]);
  assert.deepEqual(cartMismatch([line('A', 'Green Tea', 2), line('R', 'Refused', 1)], bd(['A', 'Green Tea', 2])), [], 'a product the store refused is told about elsewhere');
  assert.deepEqual(cartMismatch([line('A', 'x', 1)], null), []);
});

test('the order’s totals read top to bottom and add up: list price, savings, products, each promotion, shipping and its promotions, tax, total', () => {
  const bd = { lines: [{ promotions: [{ name: '10% off Eco Pods', amount: -2.3 }] }, { promotions: [{ name: '10% off Eco Pods', amount: -1.15 }] }],
    shipping: [{ name: 'Shipping', fee: 5.99, promotions: [{ name: 'free shipping over 50', amount: -5.99 }] }],
    totals: { list: 40, products: 34.5, savings: 5.5, promotions: -3.45, shippingFee: 5.99, shippingPromotions: -5.99, shipping: 0, tax: 1.55, total: 32.6 } };
  assert.deepEqual(totalsRows(bd), [['List price', 40], ['Savings', -5.5, 'good'], ['Products', 34.5], ['10% off Eco Pods', -3.45, 'good'], ['Shipping', 5.99],
    ['free shipping over 50', -5.99, 'good'], ['Tax', 1.55], ['Total', 32.6, 'total']]);
  assert.deepEqual(totalsRows({ ...bd, order: [{ name: '$15 off over $100', amount: -15, code: 'SAVE15' }] }).slice(3, 5), [['10% off Eco Pods', -3.45, 'good'], ['$15 off over $100 (code SAVE15), on the order', -15, 'good']]);
  assert.deepEqual(totalsRows({ lines: [], shipping: [], totals: { list: 10, products: 10, savings: 0, promotions: 0, shippingFee: 0, shippingPromotions: 0, shipping: 0, tax: 0, total: 10 } }),
    [['Products', 10], ['Shipping', 0], ['Tax', 0], ['Total', 10, 'total']], 'no savings or promotion rows when there are none');
});

test('a line’s promotions are rows of their own: its own first, then its share of each promotion on the order, with how big a part it got', () => {
  const order = [{ name: '$20 off orders over $300', amount: -20, code: 'TRAIL20' }, { name: 'Gold member, 5% off', amount: -39.29, code: null }];
  const line = { promotions: [{ name: 'Fall sale, 20% off', amount: -9.6 }], orderShare: [{ name: '$20 off orders over $300', amount: -2.15 }, { name: 'Gold member, 5% off', amount: -1.92 }] };
  assert.deepEqual(promoRows(line, order), [
    { name: 'Fall sale, 20% off', amount: -9.6, level: 'item' },
    { name: '$20 off orders over $300', amount: -2.15, level: 'order', code: 'TRAIL20', of: -20, share: 0.1075 },
    { name: 'Gold member, 5% off', amount: -1.92, level: 'order', code: null, of: -39.29, share: 0.0489 }]);
  assert.deepEqual(promoRows({ promotions: [], orderShare: [{ name: 'Unknown', amount: -1 }] }, []), [{ name: 'Unknown', amount: -1, level: 'order', code: null, of: null, share: null }], 'a share whose promotion isn’t listed still shows');
  assert.deepEqual(promoRows({ promotions: [{ name: 'free shipping over 50', amount: -5.99 }] }, order, 'shipping'), [{ name: 'free shipping over 50', amount: -5.99, level: 'shipping' }]);
});

test('each promotion on the order says which lines it reached', () => {
  const bd = { order: [{ name: '$25 off outerwear', amount: -25, code: null }, { name: 'Nothing reached', amount: -5, code: 'X' }],
    lines: [{ name: 'Jacket', orderShare: [{ name: '$25 off outerwear', amount: -12.98 }] }, { name: 'Socks', orderShare: [] }, { name: 'Shell', orderShare: [{ name: '$25 off outerwear', amount: -12.02 }] }] };
  assert.deepEqual(orderSpread(bd), [{ name: '$25 off outerwear', amount: -25, code: null, lines: ['Jacket', 'Shell'], all: false }, { name: 'Nothing reached', amount: -5, code: 'X', lines: [], all: false }]);
  assert.equal(orderSpread({ order: [{ name: 'A', amount: -1 }], lines: [{ name: 'x', orderShare: [{ name: 'A', amount: -1 }] }] })[0].all, true);
  assert.deepEqual(orderSpread(null), []);
});

// The B2C Commerce cart from Correct Alpine WebStore: no list-price saving, no item promotion, free shipping over 50.
const ALPINE = { lines: [{ name: 'GoBar', promotions: [], orderShare: [], tax: [{ rate: 0.05, amount: 3.38 }] }, { name: 'Eco Pod', promotions: [], orderShare: [], tax: [{ rate: 0.05, amount: 0.58 }] }],
  shipping: [{ name: 'Shipping', fee: 5.99, promotions: [{ name: 'free shipping over 50', amount: -5.99 }], tax: [] }], order: [],
  totals: { list: 79, products: 79, savings: 0, promotions: 0, orderPromotions: 0, shippingFee: 5.99, shippingPromotions: -5.99, shipping: 0, tax: 3.96, total: 82.96 } };
const NORTHWIND = { lines: [{ name: 'Daypack', promotions: [], orderShare: [{ name: 'TRAIL20', amount: -6.68 }], tax: [{ rate: 0.0825, amount: 9.27 }] },
  { name: 'Socks', promotions: [{ name: 'Fall sale', amount: -9.6 }], orderShare: [{ name: 'TRAIL20', amount: -13.32 }], tax: [{ rate: 0.0825, amount: 18.49 }] }],
  shipping: [{ name: 'Shipping', fee: 7.99, promotions: [], tax: [{ rate: 0.07, amount: 0.56 }] }], order: [{ name: 'TRAIL20', amount: -20, code: 'TRAIL20' }],
  totals: { list: 376, products: 366, savings: 10, promotions: -9.6, orderPromotions: -20, shippingFee: 7.99, shippingPromotions: 0, shipping: 7.99, tax: 28.32, total: 372.71 } };

test('under the lines, the order reads as a receipt: products, item promotions, shipping, tax at its rate, total', () => {
  assert.deepEqual(receiptRows(NORTHWIND), [
    { kind: 'products', label: 'Products at their prices', note: '$10.00 below list', amount: 366 },
    { kind: 'item', label: 'Promotions on items', amount: -9.6 },
    { kind: 'order' },
    { kind: 'shipping', label: 'Shipping', was: null, amount: 7.99 },
    { kind: 'tax', label: 'Tax', amount: 28.32 },
    { kind: 'total', label: 'Total', amount: 372.71 }], 'two tax rates: no single rate to name; the order’s promotions go where { kind: order } is');
  assert.deepEqual(receiptRows(ALPINE), [
    { kind: 'products', label: 'Products at their prices', note: null, amount: 79 },
    { kind: 'shipping', label: 'Shipping', was: 5.99, amount: 0 },
    { kind: 'tax', label: 'Tax 5%', amount: 3.96 },
    { kind: 'total', label: 'Total', amount: 82.96 }], 'no item or order promotions: no rows for them; free shipping shows the fee it would have been');
  assert.deepEqual(receiptRows(null), []);
});

test('what the customer saves counts the list-price saving and every promotion, and how many promotions there are counts each once', () => {
  assert.equal(savedOf(NORTHWIND), 39.6);
  assert.equal(savedOf(ALPINE), 5.99);
  assert.equal(savedOf(null), 0);
  assert.equal(promoCount(NORTHWIND), 2, 'TRAIL20 on two lines is one promotion');
  assert.equal(promoCount(ALPINE), 1);
});

test('a product Salesforce has no product for says why it can’t be added, and its options lead only to variants that can', () => {
  const B2CE = { type: 'B2CE' }, B2C = { type: 'B2C' };
  assert.equal(whyNot({ productId: '01t000000000001AAA', error: null }, B2CE), null);
  assert.equal(whyNot({ productId: '01t000000000001AAA', error: 'Price not found.' }, B2C), 'Not sold to them: Price not found.');
  assert.equal(whyNot({ productId: null, error: null }, B2CE), 'B2C Commerce sells it, but there’s no Salesforce product for it, so it can’t go in a cart.');
  assert.equal(whyNot({ productId: null, error: null }, B2C), 'There’s no Salesforce product for it, so it can’t go in a cart.');
  const V12 = '01t000000000012AAA', V24 = '01t000000000024AAA';
  const l = { productId: V12, values: { Count: '12', Flavor: 'Chai' }, variants: [{ productId: null, sku: 'P-6', price: 11.5, values: { Count: '6', Flavor: 'Chai' } },
    { productId: V12, sku: 'P-12', price: 21.5, values: { Count: '12', Flavor: 'Chai' } }, { productId: null, sku: 'P-24-C', price: 40.5, values: { Count: '24', Flavor: 'Chai' } },
    { productId: V24, sku: 'P-24-T', price: 40.5, values: { Count: '24', Flavor: 'Tea' } }] };
  assert.equal(optionVariant(l, 'Count', '6'), null, 'no 6 pack Salesforce has');
  assert.equal(optionVariant(l, 'Count', '24')?.productId, V24, 'the Chai 24 pack has no product, so the Tea one');
  assert.equal(optionVariant(l, 'Count', '12')?.productId, V12);
  assert.equal(priceRange({ price: 21.5, variants: l.variants }), '$21.50–$40.50', 'only what can be ordered');
  assert.equal(priceRange({ price: 45, variants: [{ productId: null, price: 45 }, { productId: null, price: 50 }] }), '$45.00–$50.00', 'nothing can: every option’s price');
});
