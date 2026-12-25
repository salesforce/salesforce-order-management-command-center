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
// Edit's tax rule (service/edit-tax.js): each tax line follows what it is on after the change. Then Edit's request with
// "Keep prices", on the sample orders (taxed at Sales tax 8.25% on the amount after discounts): each changed line's tax lines,
// an added product's, and what moves to a new ship-to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";
import { fast, counted, idle } from "../../support/store-asks.mjs";

const dom = installDom();
const { followTax, lineRate, sharedRate, taxedLinesIn, addedTax, storeRates, taxAt, spreadTax, moveShare } = await import("../../../public/service-center/edit-tax.js");
const { S, hooks, money } = await import("../../../public/service-center/ui.js");
const { productSearch } = await import("../../../public/service-center/panel-kit.js");
const { renderWork, openPanel, panelRequest, availableActions } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
fast();

const tl = (id, name, rate, amount, adjustmentId = null) => ({ id, name, type: 'Actual', rate, amount, adjustmentId });
const LA = { id: 'LA', qty: 2, unitPrice: 14.5, lineAmount: 29, adjusted: 27, groupId: 'G1', adjustments: [{ id: 'AA', amount: -2 }], taxLines: [tl('TA', 'Sales tax', 8.25, 2.23)] };
const LB = { id: 'LB', qty: 2, unitPrice: 20, lineAmount: 40, adjusted: 36, groupId: 'G2', adjustments: [{ id: 'AB', amount: -4 }],
  taxLines: [tl('TB1', 'State tax', 6.5, 2.6), tl('TB2', 'City tax', 3.75, 1.5), tl('TB3', 'Product Adjustment Tax', 10.25, -0.41, 'AB')] };
const LC = { id: 'LC', lineAmount: 10, adjusted: 10, groupId: 'G3', adjustments: [], taxLines: [tl('TC', 'Sales tax', null, 1)] };
const LD = { id: 'LD', lineAmount: 5, adjusted: 5, groupId: 'G4', adjustments: [], taxLines: [] };
const LE = { id: 'LE', lineAmount: 50, adjusted: 50, groupId: 'G5', adjustments: [], taxLines: [tl('TE', 'Sales tax', 0.08, 4)] };
const LF = { id: 'LF', lineAmount: 27, adjusted: 27, groupId: 'G6', adjustments: [], taxLines: [tl('TF', 'Sales tax', 8.25, 9.99)] };
const LA2 = { ...LA, id: 'LA2', taxLines: [tl('TA2', 'Sales tax', 8.25, 2.23)] };
const LA3 = { ...LA, id: 'LA3', groupId: null, taxLines: [tl('TA3', 'Sales tax', 8.25, 2.23)] };
const by = (r) => Object.fromEntries(r.map((x) => [x.id, x.amount]));

test('taxed after discounts: the tax follows the net', () => {
  assert.deepEqual(followTax(LA, { lineAmount: 14.5, off: { AA: 1 } }), [{ id: 'TA', amount: 1.11 }]);
  assert.deepEqual(followTax(LA, { lineAmount: 14.5, off: { AA: 1 }, added: 2 }), [{ id: 'TA', amount: 0.95 }]);
  assert.deepEqual(followTax(LA, { lineAmount: 0 }), [{ id: 'TA', amount: 0 }]);
  assert.deepEqual(followTax(LA, { lineAmount: 29 }), [{ id: 'TA', amount: 2.23 }]);
});
test('taxed before discounts: the discount has its own tax line', () => {
  assert.deepEqual(by(followTax(LB, { lineAmount: 20, off: { AB: 3 } })), { TB1: 1.3, TB2: 0.75, TB3: -0.31 });
  assert.deepEqual(by(followTax(LB, { lineAmount: 40, added: 4 })), { TB1: 2.34, TB2: 1.35, TB3: -0.41 });
});
// An org where OrderItemAdjustmentLineSummaryId can't be read (csOrder tolerates it) gives the discount's own tax line no
// adjustmentId: a negative tax line on a line with discounts is still theirs, on what they come to, and keeps its sign.
const LBX = { ...LB, id: 'LBX', taxLines: LB.taxLines.map((x) => ({ ...x, adjustmentId: null })) };
test('a negative tax line with no discount named is the discounts’, on what they come to', () => {
  assert.deepEqual(by(followTax(LBX, { lineAmount: 20, off: { AB: 3 } })), { TB1: 1.3, TB2: 0.75, TB3: -0.31 });
  for (const next of [{ lineAmount: 20 }, { lineAmount: 40, off: { AB: 2 } }, { lineAmount: 40, added: 4 }]) assert.deepEqual(by(followTax(LBX, next)), by(followTax(LB, next)), JSON.stringify(next));
  assert.equal(followTax(LBX, { lineAmount: 20 }).find((x) => x.id === 'TB3').amount, -0.41, 'only the line changed: its discounts’ tax stays');
  assert.equal(lineRate(LBX), 10.25, 'the discounts’ tax isn’t the line’s rate');
  assert.equal(sharedRate({ groups: [{ id: 'G2' }], lines: [LBX] }, 'G2').rate, 10.25);
});
test('a negative tax line on a line with no discounts keeps its sign, and scales with the line', () => {
  const LN = { id: 'LN', lineAmount: 40, adjusted: 40, adjustments: [], taxLines: [tl('TN1', 'Sales tax', 8, 3.2), tl('TN2', 'Tax credit', 1, -0.4)] };
  assert.deepEqual(by(followTax(LN, { lineAmount: 20 })), { TN1: 1.6, TN2: -0.2 });
  assert.equal(lineRate(LN), 7);
});
test('a discount above its line taxes nothing, never less than nothing', () => {
  assert.deepEqual(followTax(LA, { lineAmount: 14.5, off: { AA: 20 } }), [{ id: 'TA', amount: 0 }]);
  assert.deepEqual(by(followTax(LB, { lineAmount: 20, added: 25 })), { TB1: 0, TB2: 0, TB3: -0.41 });
});
test('a rate that is not kept comes from the amount; none to know stays as it is', () => {
  assert.deepEqual(followTax(LC, { lineAmount: 20 }), [{ id: 'TC', amount: 2 }]);
  assert.deepEqual(followTax(LD, { lineAmount: 5 }), []);
  const Z = { ...LC, lineAmount: 0, adjusted: 0 };
  assert.deepEqual(followTax(Z, { lineAmount: 5 }), [{ id: 'TC', amount: 1 }]);
  assert.deepEqual(followTax(Z, { lineAmount: 0 }), [{ id: 'TC', amount: 0 }]);
});
test('a rate kept as a fraction is read as one', () => {
  assert.deepEqual(followTax(LE, { lineAmount: 25 }), [{ id: 'TE', amount: 2 }]);
  assert.equal(lineRate(LE), 8);
});
test('when neither reading of the rate agrees, amount over base is the rate', () => {
  // 9.99 / 27 on 13.5 net is 4.995, which rounds to 5.00
  assert.deepEqual(followTax(LF, { lineAmount: 13.5 }), [{ id: 'TF', amount: 5 }]);
});
test('lineRate', () => {
  assert.equal(lineRate(LA), 8.25);
  assert.equal(lineRate(LB), 10.25);
  assert.equal(lineRate(LC), 10);
  assert.equal(lineRate(LD), null);
});
test('sharedRate, taxedLinesIn and addedTax', () => {
  const o = { groups: [{ id: 'G1' }, { id: 'G2' }, { id: 'G3' }, { id: 'G4' }], lines: [LA, LA2, LA3, LB, LD] };
  assert.deepEqual(sharedRate({ ...o, lines: [LA, LA2] }, 'G1'), { name: 'Sales tax', rate: 8.25 });
  assert.deepEqual(sharedRate({ ...o, lines: [LA, LA3] }, 'G1'), { name: 'Sales tax', rate: 8.25 });
  assert.equal(sharedRate({ ...o, lines: [LA, { ...LB, groupId: 'G1' }] }, 'G1'), null);
  assert.equal(sharedRate(o, 'G4'), null);
  assert.equal(taxedLinesIn(o, 'G4'), 0);
  assert.equal(taxedLinesIn(o, 'G1'), 3);
  assert.deepEqual(addedTax(o, 'G1', 24), { name: 'Sales tax', rate: 8.25, amount: 1.98 });
  assert.equal(addedTax(o, 'G4', 24), null);
});

// ---------- Edit's request, prices kept ----------
const AVERY = 'DACC00000000001', RATE = 0.0825;
const r2 = (n) => Math.round(n * 100) / 100;
const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const drawn = () => { const el = dom.root(); renderWork(el); return el.all(); };
const offOf = (l) => (l.adjustments || []).reduce((s, a) => s + a.amount, 0); // negative, as Order Management keeps them
// Edit open on the first sample order `pick` takes (`tweak` changes it before the panel opens).
async function editOn(pick, tweak = () => {}) {
  const demo = createDemo({ latency: false });
  hooks.j = counted((url, opts) => demo.route(url, opts));
  hooks.render = () => {};
  hooks.go = () => {};
  const svc = await demo.route(`/api/service/customer/${AVERY}`);
  S.cust = { id: AVERY, svc, err: {} };
  for (const o of svc.orders) {
    const d = await demo.route(`/api/cs/order/${o.Id}`);
    if (!availableActions(d).order.includes('edit') || !pick(d)) continue;
    tweak(d);
    S.order = { id: d.order.Id, data: d, error: null }; S.panel = null; openPanel('edit');
    return { d, p: S.panel };
  }
  throw new Error('no sample order to edit');
}
const twoOf = (d) => d.lines.find((l) => l.editable && l.qty > 1 && !l.bundleId);
const plain = (d) => !d.bundles.length && !!twoOf(d);
async function addHoodie(p, d) {
  productSearch(p, d, 'hoodie');
  await wait();
  drawn().find((e) => e.className.split(' ').includes('presult') && e.textContent.includes('Sun hoodie')).listeners.click[0]();
}
const done = () => { S.order = null; S.panel = null; };

test('keeping prices, a lower quantity lowers its tax', async () => {
  const { d, p } = await editOn(plain), l = twoOf(d);
  p.f.qty[l.id] = String(l.qty - 1);
  const b = panelRequest(p, d);
  assert.deepEqual(b.taxes, [{ id: l.taxLines[0].id, amount: r2((l.unitPrice * (l.qty - 1) + offOf(l)) * RATE) }]);
  assert.ok(drawn().some((e) => e.tagName === 'TH' && e.textContent === 'Tax'), 'the Tax column shows it before Preview');
  done();
});

test('an added product takes its ship-to’s rate', async () => {
  const { d, p } = await editOn(plain);
  await addHoodie(p, d);
  const a = p.f.add[0];
  assert.deepEqual(panelRequest(p, d).add[0].tax, { amount: r2(a.unitPrice * RATE), name: 'Sales tax', rate: 8.25 });
  done();
});

test('to 0 and back sends no tax', async () => {
  const { d, p } = await editOn(plain), l = twoOf(d);
  p.f.qty[l.id] = '0';
  assert.deepEqual(panelRequest(p, d).taxes, [{ id: l.taxLines[0].id, amount: 0 }], 'a line coming off takes its tax with it');
  p.f.qty[l.id] = String(l.qty);
  assert.equal(panelRequest(p, d).taxes, undefined);
  done();
});

test('what’s typed stays', async () => {
  const { d, p } = await editOn(plain), l = twoOf(d), tl = l.taxLines[0];
  p.f.x.tax[tl.id] = '5';
  p.f.qty[l.id] = String(l.qty - 1);
  assert.equal(panelRequest(p, d).taxes.find((x) => x.id === tl.id).amount, 5);
  done();
});

test('an untaxed order gets no tax', async () => {
  const { d, p } = await editOn(plain, (d) => { for (const l of [...d.lines, ...(d.charges || [])]) l.taxLines = []; }), l = twoOf(d);
  await addHoodie(p, d);
  p.f.qty[l.id] = String(l.qty - 1);
  const b = panelRequest(p, d);
  assert.deepEqual([b.taxes, b.newTaxes, b.add[0].tax], [undefined, undefined, undefined]);
  const els = drawn();
  assert.ok(!els.some((e) => e.tagName === 'INPUT' && e.getAttribute('aria-label') === `Tax on ${l.name}`), 'a line with no tax line has none to type');
  assert.ok(!els.some((e) => e.tagName === 'DIV' && e.textContent.includes('No rate the other lines share')), 'no note asks for a tax: the order has none');
  done();
});

test('a bundle’s priced parts follow', async () => {
  const kitOf = (d) => d.bundles.find((b) => b.name === 'Summit camp kit' && b.editable);
  const { d, p } = await editOn((d) => !!kitOf(d)), kit = kitOf(d), byId = new Map(d.lines.map((l) => [l.id, l])), main = byId.get(kit.id);
  assert.equal(kit.priced.length, 2, 'the kit and its chair have prices of their own');
  p.f.qty[kit.id] = String(main.qty - 1);
  const b = panelRequest(p, d), sent = new Map(b.taxes.map((x) => [x.id, x.amount])), after = new Map(b.lines.map((x) => [x.id, x.lineAmount]));
  for (const id of kit.priced) {
    const l = byId.get(id);
    assert.ok(after.get(id) < l.lineAmount, `${l.name} is lowered`);
    assert.equal(sent.get(l.taxLines[0].id), r2(after.get(id) * RATE), `${l.name}: its tax follows its new amount`);
  }
  for (const l of d.lines.filter((x) => x.bundleId === kit.id && !kit.priced.includes(x.id))) assert.ok(!sent.has(l.taxLines[0].id), `${l.name} is $0: no tax line goes`);
  assert.equal(sent.size, kit.priced.length);
  const tax = (ls) => r2(ls.reduce((s, l) => s + (sent.get(l.taxLines[0].id) ?? l.taxLines[0].amount), 0)), all = kit.lines.map((id) => byId.get(id));
  const input = drawn().find((e) => e.tagName === 'INPUT' && e.getAttribute('aria-label') === `Tax on ${main.name}`), was = `was ${money(r2(all.reduce((s, l) => s + l.taxLines[0].amount, 0)))}`;
  assert.equal(Number(input.value), tax(all), 'the bundle’s row shows its tax, all of its lines’');
  assert.ok(input.parentNode.textContent.includes(was), `with what it was: ${was}`);
  done();
});

// What moves to a new ship-to is taxed at the store's rates there (service/ship-tos.js), from its checkout: the sample store
// taxes Denver at two rates.
test('a moved line takes its destination’s rates, and what stays follows on its own line', async () => {
  const { addShip } = await import("../../../public/service-center/ship-tos.js");
  const { d, p } = await editOn(plain), l = twoOf(d), s = addShip(p, d);
  Object.assign(s.ship, { name: 'Avery Chen', street: '1600 Glenarm Pl', city: 'Denver', state: 'CO', postalCode: '80202', country: 'US' });
  s.move[l.id] = '1';
  drawn(); await idle(p);
  const b = panelRequest(p, d), moved = b.add.find((a) => a.newGroup === 'g1' && a.kind !== 'charge');
  assert.deepEqual(moved.tax, taxAt([0.029, 0.0481], r2(l.unitPrice), 'Sales tax'));
  assert.deepEqual(b.taxes, [{ id: l.taxLines[0].id, amount: r2((l.unitPrice * (l.qty - 1) + offOf(l)) * RATE) }], 'what stays follows on its own line');
  done();
});

test('the charge’s tax follows its discount', async () => {
  const { d, p } = await editOn((d) => (d.charges || []).some((c) => c.editable && c.taxLines?.length)), c = d.charges.find((y) => y.editable && y.taxLines.length);
  p.f.x.newAdj.push({ lineId: c.id, name: 'Goodwill', amount: '1', note: '' });
  const b = panelRequest(p, d);
  assert.deepEqual(b.newAdjustments, [{ lineId: c.id, name: 'Goodwill', amount: 1 }]);
  assert.deepEqual(b.taxes, [{ id: c.taxLines[0].id, amount: r2(((c.adjusted ?? c.lineAmount) - 1) * RATE) }]);
  done();
});

test('storeRates reads a checkout\'s rates by product and for shipping', () => {
  const bd = {
    lines: [
      { productId: 'P1', total: 20, tax: [{ rate: 0.029, amount: 0.58 }, { rate: 0.0481, amount: 0.96 }] },
      { productId: 'P2', total: 10, tax: [{ rate: null, amount: 0.8 }] },
      { productId: 'P3', partOf: 'X', total: 0, tax: [] },
      { productId: 'P4', total: 5, tax: [] },
    ],
    shipping: [{ fee: 14.99, total: 14.99, tax: [{ rate: 0.029, amount: 0.43 }] }],
  };
  assert.deepEqual(storeRates(bd), { products: { P1: [0.029, 0.0481], P2: [0.08] }, charge: [0.029], taxed: true });
  assert.deepEqual(storeRates({ lines: [], shipping: [] }), { products: {}, charge: [], taxed: false });
});

test('taxAt makes one tax line per rate', () => {
  assert.deepEqual(taxAt([0.029, 0.0481], 11.5, 'Sales tax'), [{ name: 'Sales tax', rate: 2.9, amount: 0.33 }, { name: 'Sales tax', rate: 4.81, amount: 0.55 }]);
  assert.deepEqual(taxAt([], 10), []);
  assert.deepEqual(taxAt([0.08], 0), []);
});

test('spreadTax shares a typed sum over the tax lines', () => {
  const ls = [{ rate: 2.9, amount: 0.33 }, { rate: 4.81, amount: 0.55 }];
  assert.deepEqual(spreadTax(ls, 1).map((x) => x.amount), [0.38, 0.62]);
  assert.deepEqual(spreadTax(ls, 0).map((x) => x.amount), [0, 0]);
  assert.deepEqual(spreadTax([{ rate: 5, amount: 0 }, { rate: 3, amount: 0 }], 2).map((x) => x.amount), [2, 0]);
});

test('moveShare takes its share of the line\'s discounts', () => {
  const l = { adjustments: [{ id: 'A1', name: 'Promo', amount: -4 }] };
  assert.deepEqual(moveShare(l, 2, 1), { off: { A1: 2 }, moved: [{ name: 'Promo', amount: 2 }] });
  assert.deepEqual(moveShare(l, 3, 1), { off: { A1: 2.67 }, moved: [{ name: 'Promo', amount: 1.33 }] });
  assert.deepEqual(moveShare({ adjustments: [] }, 2, 1), { off: {}, moved: [] });
});
