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
// Exchange's figures (service/exchange-figures.js): what comes back with its tax and discounts, and what goes out as the store
// priced it, with the agent's price or tax typed over it and what that raises.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

installDom();
const { comingBack, goingOut, changesOf, lowered, freshBreakdown, cartKey } = await import("../../../public/service-center/exchange-figures.js");

const P1 = 'P1';
const mkD = (rate = 8) => ({ lines: [{ id: 'L1', name: 'Merino tee', qty: 2, unitPrice: 20, lineAmount: 40, adjusted: 36, returnable: 2,
  adjustments: [{ id: 'A1', name: 'Promo', amount: -4 }], taxLines: [{ id: 'T1', name: 'Sales tax', rate, amount: 2.88 }] }], bundles: [] });
const mkBd = (taxed = true) => ({ lines: [{ id: 'C1', productId: P1, sku: 'S1', name: 'Trek socks', quantity: 2, unit: 12, subtotal: 24, promotions: [{ name: 'Fall sale', amount: -4.8 }], orderShare: [],
  tax: taxed ? [{ rate: 0.0825, amount: 1.58 }] : [], total: 19.2 }], totals: { total: taxed ? 20.78 : 19.2 } });
const mkF = (chg = {}) => ({ repl: [{ productId: P1, name: 'Trek socks', quantity: '2' }], chg });

test('comingBack: a part of a line takes its share of discount and tax', () => {
  const one = comingBack(mkD(), { L1: '1' });
  assert.equal(one.worth, 19.44);
  assert.deepEqual({ ...one.rows[0] }, { id: 'L1', name: 'Merino tee', max: 2, qty: 1, unit: 20, gross: 20, disc: 2, tax: 1.44, rate: 8, worth: 19.44 });
  const all = comingBack(mkD(), { L1: '2' }).rows[0];
  assert.deepEqual([all.tax, all.disc, all.worth], [2.88, 4, 38.88]);
});
test('comingBack: nothing picked is zero; a fraction rate reads as a percent', () => {
  const r = comingBack(mkD(), {});
  assert.equal(r.rows.length, 1);
  const x = r.rows[0];
  assert.deepEqual([x.qty, x.gross, x.disc, x.tax, x.worth, r.worth], [0, 0, 0, 0, 0, 0]);
  assert.equal(comingBack(mkD(0.08), { L1: '1' }).rows[0].rate, 8);
});
test('comingBack: a bundle comes back whole', () => {
  const d = { lines: [
    { id: 'B', name: 'Kit', qty: 1, unitPrice: 30, lineAmount: 30, adjusted: 30, returnable: 1, bundleId: 'B', taxLines: [{ id: 'T', rate: 10, amount: 3 }], adjustments: [] },
    { id: 'Q', name: 'Part', qty: 1, unitPrice: 0, lineAmount: 0, adjusted: 0, returnable: 1, bundleId: 'B', taxLines: [], adjustments: [] }],
  bundles: [{ id: 'B', name: 'Kit', role: 'Bundle', returnable: 1, parts: [{ id: 'Q', per: 1 }], priced: ['B'], lines: ['B', 'Q'] }] };
  const r = comingBack(d, { B: '1' });
  assert.equal(r.rows.length, 1);
  assert.deepEqual([r.rows[0].gross, r.rows[0].tax, r.worth], [30, 3, 33]);
});

test('goingOut: the store\'s own figures', () => {
  const o = goingOut(mkBd(), mkF()), r = o.rows[0];
  assert.deepEqual({ ...r.store }, { unit: 12, gross: 24, disc: 4.8, promos: ['Fall sale'], tax: 1.58, rate: 8.25 });
  assert.deepEqual([r.raise, r.how, o.cost, o.raise, o.after], [0, 'store', 20.78, 0, 20.78]);
  assert.deepEqual(changesOf(o), []);
});
test('a raised price keeps the store\'s discount and its tax follows', () => {
  const o = goingOut(mkBd(), mkF({ [P1]: { price: '15' } })), r = o.rows[0];
  assert.deepEqual([r.unit, r.gross, r.tax, r.how, r.total, r.raise, o.after], [15, 30, 2.07, 'rate', 27.27, 6.49, 27.27]);
  assert.deepEqual(changesOf(o), [{ productId: P1, quantity: 2, fromUnit: 12, unitPrice: 15, fromTax: 1.58, tax: 2.07 }]);
});
test('a typed tax stands as typed', () => {
  const r = goingOut(mkBd(), mkF({ [P1]: { tax: '2' } })).rows[0];
  assert.deepEqual([r.how, r.tax, r.raise], ['typed', 2, 0.42]);
});
test('an untaxed cart: a raised price adds no tax; a typed tax is the raise', () => {
  const a = goingOut(mkBd(false), mkF({ [P1]: { price: '15' } })).rows[0];
  assert.deepEqual([a.tax, a.how, a.raise], [0, 'none', 6]);
  assert.equal(goingOut(mkBd(false), mkF({ [P1]: { tax: '1.5' } })).rows[0].raise, 1.5);
});
// The gate takes every amount in cents, so the page shows and sends them so: 40 pairs typed at 12.346 over the store's 12.00
// is 12.35 a pair, 14.00 more (not 13.84), and a tax typed to a fraction of a cent is in cents too.
test('typed amounts are in cents, as the gate takes them', () => {
  const bd = { lines: [{ id: 'C1', productId: P1, sku: 'S1', name: 'Trek socks', quantity: 40, unit: 12, subtotal: 480, promotions: [], orderShare: [], tax: [], total: 480 }], totals: { total: 480 } };
  const o = goingOut(bd, { repl: [{ productId: P1, name: 'Trek socks', quantity: '40' }], chg: { [P1]: { price: '12.346' } } }), r = o.rows[0];
  assert.deepEqual([r.unit, r.gross, r.total, r.raise, o.raise, o.after], [12.35, 494, 494, 14, 14, 494]);
  assert.deepEqual(changesOf(o), [{ productId: P1, quantity: 40, fromUnit: 12, unitPrice: 12.35, fromTax: 0, tax: 0 }]);
  const tx = goingOut(mkBd(), mkF({ [P1]: { tax: '2.004' } })).rows[0];
  assert.deepEqual([tx.tax, tx.total, tx.raise], [2, 21.2, 0.42]);
});
test('lowered names the first figure typed below the store\'s', () => {
  assert.deepEqual(lowered(goingOut(mkBd(), mkF({ [P1]: { price: '11' } }))), { name: 'Trek socks', what: 'price', store: 12 });
  assert.deepEqual(lowered(goingOut(mkBd(), mkF({ [P1]: { tax: '1' } }))), { name: 'Trek socks', what: 'tax', store: 1.58 });
  assert.equal(lowered(goingOut(mkBd(), mkF({ [P1]: { price: '15' } }))), null);
});
test('a bundle\'s part of the same product is not the row\'s line', () => {
  const bd = mkBd();
  bd.lines.unshift({ id: 'C0', partOf: 'X', productId: P1, quantity: 9, unit: 1, subtotal: 9, promotions: [], orderShare: [], tax: [], total: 9 });
  assert.equal(goingOut(bd, mkF()).rows[0].store.unit, 12);
});
test('no breakdown: unpriced rows and zero sums', () => {
  const o = goingOut(null, mkF());
  assert.equal(o.rows[0].priced, false);
  assert.deepEqual([o.cost, o.raise, o.after], [0, 0, 0]);
  assert.deepEqual(changesOf(o), []);
});
test('freshBreakdown only while the cart is for these replacements', () => {
  const f = mkF(), bd = mkBd();
  assert.equal(freshBreakdown({ f, cart: { key: cartKey(f), data: { breakdown: bd } } }), bd);
  assert.equal(freshBreakdown({ f, cart: { key: 'old', data: { breakdown: bd } } }), null);
  assert.equal(freshBreakdown({ f }), null);
});
