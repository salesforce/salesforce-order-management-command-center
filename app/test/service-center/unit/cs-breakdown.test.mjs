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
// What a new order costs, line by line (cartBreakdown in om-core-commerce.js): the store's price against the list price, each
// promotion by name, each tax with its rate, the shipping charge with its own promotion and tax, and totals that add up to
// the cart's. The cart here is the demo org's B2C Commerce store as it answered on 2026-10-13.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg } from "../../support/fake-org.mjs";
import { cartBreakdown } from "../../../public/composition/om-core.js";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const CART = id18('0a6', 1), TEA = id18('0a9', 1), BAR = id18('0a9', 2), SHIP = id18('0a9', 3), POD = id18('0a9', 4);
const item = (Id, o) => ({ Id, Type: 'Product', ...o });

const B2CE = {
  cart: { TotalProductAmount: 98.5, TotalChargeAmount: 5.99, TotalTaxAmount: 4.93, TotalPromoAdjustmentAmount: -5.99, GrandTotalAmount: 103.43, CurrencyIsoCode: 'USD' },
  items: [
    item(TEA, { Name: 'Green Tea Pre 6 Pack', Product2Id: id18('01t', 1), Sku: '6010013-6', Quantity: 4, ListPrice: 20.5, SalesPrice: 20.5, TotalListPrice: 82, TotalPrice: 82, TotalPromoAdjustmentAmount: 0, TotalPriceAfterAllAdjustments: 82, TotalTaxAmount: 4.1 }),
    item(BAR, { Name: 'YetiBar 6 Pack', Product2Id: id18('01t', 2), Sku: '6010051-6', Quantity: 1, ListPrice: 16.5, SalesPrice: 16.5, TotalListPrice: 16.5, TotalPrice: 16.5, TotalPromoAdjustmentAmount: 0, TotalPriceAfterAllAdjustments: 16.5, TotalTaxAmount: 0.83 }),
    { Id: SHIP, Type: 'Charge', Name: 'Shipping', Quantity: 1, ListPrice: 5.99, SalesPrice: 5.99, TotalPrice: 5.99, TotalPromoAdjustmentAmount: -5.99, TotalPriceAfterAllAdjustments: null, TotalTaxAmount: 0 }],
  taxes: [{ CartItemId: TEA, Name: 'Tax-6010013-6', TaxType: 'Estimated', TaxRate: 0.05, Amount: 4.1 }, { CartItemId: BAR, Name: 'Tax-6010051-6', TaxType: 'Estimated', TaxRate: 0.05, Amount: 0.83 },
    { CartItemId: SHIP, Name: 'Tax-01tB0000002gX7NIAU-free shipping over 50', TaxRate: 0.05, Amount: -0.3, AdjustmentTargetType: 'Item' }, { CartItemId: SHIP, Name: 'Tax-01tB0000002gX7NIAU', TaxRate: 0.05, Amount: 0.3 }],
  adjustments: [{ CartItemId: SHIP, Name: 'Adjustment-01tB0000002gX7NIAU-free shipping over 50', AdjustmentSource: 'Promotion', TotalAmount: -5.99, PriceAdjustmentCause: { Name: 'free shipping over 50' } }],
};

test('each line says its price, quantity, promotions and tax; shipping is a line of its own; the totals add up to the cart’s', () => {
  const b = cartBreakdown(B2CE);
  assert.deepEqual(b.lines.map((l) => [l.name, l.quantity, l.unit, l.list, l.subtotal, l.promotions, l.tax, l.total]), [
    ['Green Tea Pre 6 Pack', 4, 20.5, null, 82, [], [{ rate: 0.05, amount: 4.1 }], 82],
    ['YetiBar 6 Pack', 1, 16.5, null, 16.5, [], [{ rate: 0.05, amount: 0.83 }], 16.5]], 'no list price shown when it’s the same as theirs');
  assert.deepEqual(b.shipping, [{ name: 'Shipping', fee: 5.99, promotions: [{ name: 'free shipping over 50', amount: -5.99 }], tax: [], total: 0 }],
    'the promotion’s tax cancels the shipping tax out');
  assert.deepEqual(b.totals, { list: 98.5, products: 98.5, savings: 0, promotions: 0, orderPromotions: 0, shippingFee: 5.99, shippingPromotions: -5.99, shipping: 0, tax: 4.93, total: 103.43 });
  assert.deepEqual(b.order, []);
  const cents = (n) => Math.round(n * 100);
  assert.equal(cents(b.totals.products + b.totals.promotions + b.totals.shipping + b.totals.tax), cents(b.totals.total));
});

test('a line below its list price shows the saving, and a promotion is named by what caused it', () => {
  const b = cartBreakdown({ cart: { TotalProductAmount: 23, TotalPromoAdjustmentAmount: -2.3, TotalTaxAmount: 0, GrandTotalAmount: 20.7 },
    items: [item(POD, { Name: 'Eco Pod, Chai', Sku: '6010018', Quantity: 2, ListPrice: 12.99, SalesPrice: 11.5, TotalListPrice: 25.98, TotalPrice: 23, TotalPromoAdjustmentAmount: -2.3, TotalPriceAfterAllAdjustments: 20.7 })],
    taxes: [], adjustments: [{ CartItemId: POD, Name: 'Adjustment-0c8000000000005', TotalAmount: -2.3, PriceAdjustmentCause: { Name: '10% off Eco Pods (OM Service Console test)', DisplayName: '10% off Eco Pods' } }] });
  assert.deepEqual(b.lines[0], { id: POD, productId: null, sku: '6010018', name: 'Eco Pod, Chai', quantity: 2, unit: 11.5, list: 12.99, subtotal: 23, promotions: [{ name: '10% off Eco Pods', amount: -2.3 }], orderShare: [], tax: [], total: 20.7 });
  assert.deepEqual(b.totals, { list: 25.98, products: 23, savings: 2.98, promotions: -2.3, orderPromotions: 0, shippingFee: 0, shippingPromotions: 0, shipping: 0, tax: 0, total: 20.7 });
});

test('an adjustment with no cause is named by its own name, without the Ids in it; the line’s promotion total stands in when there are no rows', () => {
  const b = cartBreakdown({ cart: { GrandTotalAmount: 9 }, items: [item(POD, { Name: 'Pod', Quantity: 1, SalesPrice: 10, TotalPrice: 10, TotalPromoAdjustmentAmount: -1, TotalPriceAfterAllAdjustments: 9 }),
    item(TEA, { Name: 'Tea', Quantity: 1, SalesPrice: 5, TotalPrice: 5, TotalPromoAdjustmentAmount: -1, TotalPriceAfterAllAdjustments: 4 })],
  adjustments: [{ CartItemId: POD, Name: 'Adjustment-01tB0000002gX7NIAU-free pod', TotalAmount: -1 }] });
  assert.deepEqual(b.lines.map((l) => l.promotions), [[{ name: 'free pod', amount: -1 }], [{ name: 'Promotion', amount: -1 }]]);
});

test('the cart read carries the breakdown, from the cart’s tax and adjustment rows; an org without them gets each line’s own tax total', async () => {
  const schema = {
    WebCart: [...f('Id', 'Name', 'Status', 'CurrencyIsoCode', 'TotalProductAmount', 'TotalChargeAmount', 'TotalTaxAmount', 'TotalPromoAdjustmentAmount', 'GrandTotalAmount'), ref('WebStoreId', 'WebStore', 'WebStore'), ref('AccountId', 'Account', 'Account')],
    CartItem: [...f('Id', 'Name', 'Sku', 'Type', 'Quantity', 'ListPrice', 'SalesPrice', 'TotalListPrice', 'TotalPrice', 'TotalPromoAdjustmentAmount', 'TotalPriceAfterAllAdjustments', 'TotalTaxAmount'), ref('CartId', 'Cart', 'WebCart'), ref('Product2Id', 'Product2', 'Product2')],
    CartTax: [...f('Id', 'Name', 'TaxType', 'TaxRate', 'Amount', 'AdjustmentTargetType'), ref('CartId', 'Cart', 'WebCart'), ref('CartItemId', 'CartItem', 'CartItem')],
    CartItemPriceAdjustment: [...f('Id', 'Name', 'AdjustmentSource', 'TotalAmount'), ref('CartId', 'Cart', 'WebCart'), ref('CartItemId', 'CartItem', 'CartItem'), ref('PriceAdjustmentCauseId', 'PriceAdjustmentCause', 'Promotion')],
    Promotion: [...f('Id', 'Name', 'DisplayName')] };
  const queries = [[/FROM WebCart WHERE Id/, [B2CE.cart]], [/FROM CartItem WHERE CartId/, B2CE.items], [/FROM CartTax WHERE CartId/, B2CE.taxes], [/FROM CartItemPriceAdjustment WHERE CartId/, B2CE.adjustments]];
  const o = fakeOrg({ schema, objects: Object.keys(schema), queries });
  const r = await o.core.route(`/api/cs/cart/${CART}`);
  assert.deepEqual(r.breakdown.totals, cartBreakdown(B2CE).totals);
  assert.match(o.soql().find((q) => /FROM CartItemPriceAdjustment/.test(q)), /PriceAdjustmentCause\.Name/);
  const bare = fakeOrg({ schema: { WebCart: schema.WebCart, CartItem: schema.CartItem }, objects: ['WebCart', 'CartItem'], queries });
  const b = (await bare.core.route(`/api/cs/cart/${CART}`)).breakdown;
  assert.deepEqual(b.lines.map((l) => [l.name, l.tax]), [['Green Tea Pre 6 Pack', [{ rate: null, amount: 4.1 }]], ['YetiBar 6 Pack', [{ rate: null, amount: 0.83 }]]]);
  assert.equal(bare.soql().some((q) => /CartTax|CartItemPriceAdjustment/.test(q)), false);
});

test('an order-level promotion shows once for the order, and each line shows its share of it apart from its own promotions', () => {
  const GROUP = id18('0zz', 1), cause = (Name) => ({ Name });
  const b = cartBreakdown({ cart: { TotalProductAmount: 150, TotalPromoAdjustmentAmount: -25, TotalTaxAmount: 0, GrandTotalAmount: 125 },
    items: [item(POD, { Name: 'Pod', Product2Id: 'P1', Quantity: 1, SalesPrice: 100, TotalPrice: 100, TotalPromoAdjustmentAmount: -18, TotalPriceAfterAllAdjustments: 82 }),
      item(TEA, { Name: 'Tea', Product2Id: 'P2', Quantity: 1, SalesPrice: 50, TotalPrice: 50, TotalPromoAdjustmentAmount: -7, TotalPriceAfterAllAdjustments: 43 })],
    adjustments: [{ CartItemId: POD, Name: 'Adjustment-x-10 off pods', TotalAmount: -10, AdjustmentTargetType: 'Item', PriceAdjustmentCause: cause('$10 off pods') },
      { CartItemId: POD, Name: 'Adjustment-y', TotalAmount: -8, AdjustmentTargetType: 'Cart', WebCartAdjustmentGroupId: GROUP, PriceAdjustmentCause: cause('$15 off over $100') },
      { CartItemId: TEA, Name: 'Adjustment-y', TotalAmount: -7, AdjustmentTargetType: 'Cart', WebCartAdjustmentGroupId: GROUP, PriceAdjustmentCause: cause('$15 off over $100') }],
    cartAdjustments: [{ Id: GROUP, Name: 'Group-y', TotalAmount: -15, AdjustmentTargetType: 'Cart', PriceAdjustmentCause: cause('$15 off over $100'), AdjustmentBasisReference: { CouponCode: 'SAVE15' } }] });
  assert.deepEqual(b.lines.map((l) => [l.name, l.promotions, l.orderShare, l.total]), [
    ['Pod', [{ name: '$10 off pods', amount: -10 }], [{ name: '$15 off over $100', amount: -8 }], 82],
    ['Tea', [], [{ name: '$15 off over $100', amount: -7 }], 43]]);
  assert.deepEqual(b.order, [{ name: '$15 off over $100', amount: -15, code: 'SAVE15' }]);
  assert.deepEqual([b.totals.promotions, b.totals.orderPromotions, b.totals.total], [-10, -15, 125]);
  const cents = (n) => Math.round(n * 100);
  assert.equal(cents(b.totals.products + b.totals.promotions + b.totals.orderPromotions + b.totals.shipping + b.totals.tax), cents(b.totals.total));
});

test('without the cart-level rows, an order-level promotion is still told once, from its shares', () => {
  const b = cartBreakdown({ cart: { GrandTotalAmount: 135 }, items: [item(POD, { Name: 'Pod', Quantity: 1, SalesPrice: 100, TotalPrice: 100, TotalPriceAfterAllAdjustments: 90 }), item(TEA, { Name: 'Tea', Quantity: 1, SalesPrice: 50, TotalPrice: 50, TotalPriceAfterAllAdjustments: 45 })],
    adjustments: [{ CartItemId: POD, TotalAmount: -10, AdjustmentTargetType: 'Cart', PriceAdjustmentCause: { Name: '10% off' } }, { CartItemId: TEA, TotalAmount: -5, AdjustmentTargetType: 'Cart', PriceAdjustmentCause: { Name: '10% off' } }] });
  assert.deepEqual(b.order, [{ name: '10% off', amount: -15, code: null }]);
  assert.deepEqual(b.lines.map((l) => l.promotions), [[], []]);
});
