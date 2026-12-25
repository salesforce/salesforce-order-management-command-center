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
// Undo the change (service/undo.js): after an Edit or Swap that left money owed and a declined card, the reverse change, an
// Edit the app fills in from what the panel sent and the order as it was read before and after. Then, against the sample org,
// the payment step that follows such a change: Take, Later, and Undo after a decline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";
import { undoRequest } from "../../../public/service-center/undo.js";

const dom = installDom();
const { S, hooks, money } = await import("../../../public/service-center/ui.js");
const { renderWork, openPanel, approval } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
const { payAfterActions } = await import("../../../public/service-center/pay.js");

const OS = '1Os000000000001AAA', L1 = '10u000000000001AAA', L2 = '10u000000000002AAA', L9 = '10u000000000009AAA', C1 = '10u000000000005AAA', G1 = '0ag000000000001AAA';
const T1 = '0Ll000000000001AAA', T9 = '0Ll000000000009AAA', A1 = '0Lm000000000001AAA', A9 = '0Lm000000000009AAA';
const line = (id, qty, unit, more = {}) => ({ id, qty, unitPrice: unit, lineAmount: qty * unit, editable: true, taxLines: [], adjustments: [], ...more });
const ADDR = { name: 'Avery Chen', street: '1 Main', city: 'Austin', state: 'TX', postalCode: '78701', country: 'US' };
const order = (lines, more = {}) => ({ order: { Id: OS }, lines, charges: [line(C1, 1, 7.99)], groups: [{ id: G1, ...ADDR, methodId: 'M1' }], ...more });

test('undo puts changed lines back and takes added lines to 0', () => {
  const before = order([line(L1, 2, 10), line(L2, 1, 5)]);
  const after = order([line(L1, 3, 10), line(L2, 1, 5), line(L9, 1, 24)]);
  const sent = { op: 'change.preview', orderSummaryId: OS, reason: 'Unknown', lines: [{ id: L1, quantity: 3, unitPrice: 10, lineAmount: 30 }], add: [{ productId: 'P9', quantity: 1, unitPrice: 24 }] };
  assert.deepEqual(undoRequest(sent, before, after), { op: 'change.preview', orderSummaryId: OS, reason: 'Unknown',
    lines: [{ id: L1, quantity: 2, unitPrice: 10, lineAmount: 20 }, { id: L9, quantity: 0, unitPrice: 24, lineAmount: 0 }] });
  // A swap sends the line it takes down as `line`, and its replacement as `add`.
  const swapped = order([line(L1, 1, 10), line(L2, 1, 5), line(L9, 1, 24)]);
  assert.deepEqual(undoRequest({ op: 'swap.preview', reason: 'Wrong Item', line: { id: L1, quantity: 1, from: 2, unitPrice: 10 }, add: {} }, before, swapped).lines,
    [{ id: L1, quantity: 2, unitPrice: 10, lineAmount: 20 }, { id: L9, quantity: 0, unitPrice: 24, lineAmount: 0 }]);
});

test('undo puts a ship-to’s address and method back', () => {
  const before = order([line(L1, 2, 10)]);
  const after = order([line(L1, 2, 10)], { groups: [{ id: G1, ...ADDR, street: '9 Elm', methodId: 'M2' }] });
  const sent = { reason: 'Unknown', lines: [], groups: [{ id: G1, address: { ...ADDR, street: '9 Elm' }, methodId: 'M2' }] };
  assert.deepEqual(undoRequest(sent, before, after).groups, [{ id: G1, address: ADDR, methodId: 'M1' }]);
  assert.deepEqual(undoRequest({ reason: 'Unknown', groups: [{ id: G1, methodId: 'M2' }] }, before, after).groups, [{ id: G1, methodId: 'M1' }], 'only what the change set');
});

test('undo takes a new discount and a new tax line to 0, and puts changed ones back', () => {
  const before = order([line(L1, 2, 10, { taxLines: [{ id: T1, amount: 1.65, rate: 8.25 }], adjustments: [{ id: A1, amount: -2 }] })]);
  const after = order([line(L1, 2, 10, { taxLines: [{ id: T1, amount: 2, rate: 10 }, { id: T9, amount: 0.5, rate: null }], adjustments: [{ id: A1, amount: -3 }, { id: A9, amount: -1 }] })]);
  const sent = { reason: 'Unknown', taxes: [{ id: T1, amount: 2, rate: 10 }], adjustments: [{ id: A1, amount: 3 }], newTaxes: [{}], newAdjustments: [{}] };
  const r = undoRequest(sent, before, after);
  assert.deepEqual(r.taxes, [{ id: T1, amount: 1.65, rate: 8.25 }, { id: T9, amount: 0 }]);
  assert.deepEqual(r.adjustments, [{ id: A1, amount: 2 }, { id: A9, amount: 0 }], 'a discount is sent as what comes off, as Edit sends it');
});

test('undo is off when a line it needs has left Ordered', () => {
  const before = order([line(L1, 2, 10)]);
  const after = order([line(L1, 3, 10, { editable: false }), line(L9, 1, 24)]);
  assert.equal(undoRequest({ reason: 'Unknown', lines: [{ id: L1, quantity: 3, unitPrice: 10 }] }, before, after), null);
  const added = order([line(L1, 2, 10), line(L9, 1, 24, { editable: false })]);
  assert.equal(undoRequest({ reason: 'Unknown', add: [{}] }, before, added), null, 'the added line went to a warehouse');
  assert.equal(undoRequest({ reason: 'Unknown' }, before, before), null, 'nothing to put back');
});

// ---------- after an Edit that leaves money owed (sample org) ----------
const tick = () => new Promise((r) => setTimeout(r, 5));
const until = async (f) => { for (let i = 0; i < 300 && !f(); i++) await tick(); };
const YEAR = String(new Date().getFullYear() + 2);
async function edited() {
  const demo = createDemo({ latency: false });
  hooks.j = (url, opts) => demo.route(url, opts); hooks.render = () => {}; hooks.go = () => {};
  const acc = 'DACC00000000001', svc = await demo.route(`/api/service/customer/${acc}`);
  const plain = (l) => l.editable && !l.bundleId && !l.partOf;
  let d = null;
  for (const o of svc.orders) { const x = await demo.route(`/api/cs/order/${o.Id}`); if (!d && x.lines.some(plain) && !x.money?.flags.length && x.payments.length === 1 && x.payments[0].CapturedAmount === 0) d = x; }
  S.cust = { id: acc, svc, err: {} }; S.order = { id: d.order.Id, data: d, error: null }; S.panel = null;
  openPanel('edit'); S.panel.fillId = 'f1';
  const l = d.lines.find(plain);
  S.panel.f.qty[l.id] = String(l.qty + 1);
  S.panel.f.reason = d.reasons[0];
  approval('f1').preview();
  await until(() => S.panel.preview || S.panel.error);
  assert.ok(S.panel.preview, `the edit previewed: ${S.panel.error}`);
  S.panel.confirm = true;
  approval('f1').submit();
  await until(() => S.panel.result || S.panel.error);
  assert.ok(S.panel.result, `the edit went in: ${S.panel.error}`);
  await until(() => S.order.data.money?.missing > 0);
  return { demo, d, total: d.order.GrandTotalAmount };
}
const done = () => Object.assign(S, { cust: null, order: null, panel: null });

test('after an edit that leaves money owed, the result asks for the payment; Later closes it; a decline offers Undo', async () => {
  const { d } = await edited();
  const p = S.panel;
  assert.ok(p.result.due > 0, 'the edit left money owed');
  const el = dom.root();
  renderWork(el);
  assert.match(el.textContent, /Take the payment/);
  const a = payAfterActions(p, S.order.data);
  a.later();
  assert.equal(p.pay.later, true);
  const later = dom.root(); renderWork(later);
  assert.match(later.textContent, /Left for later/);
  // Back, and a declined card: Try another card and Undo the change are offered.
  p.pay.later = false;
  Object.assign(p.pay.f, { use: 'new', card: { holder: 'Avery Chen', number: '4000 0000 0000 0002', month: '12', year: YEAR, cvv: '123' } });
  await payAfterActions(p, S.order.data).preview();
  p.pay.confirm = true;
  await payAfterActions(p, S.order.data).take();
  assert.ok(p.pay.declined, `declined: ${p.pay.error}`);
  assert.deepEqual([p.pay.f.card.number, p.pay.f.card.cvv], ['', '']);
  const shown = dom.root(); renderWork(shown);
  assert.match(shown.textContent, /Try another card/);
  assert.match(shown.textContent, /Undo the change/);
  assert.equal(S.order.data.order.Id, d.order.Id);
  done();
});

test('after the sample edit, what’s missing is what its preview said the customer owes', async () => {
  const { total } = await edited();
  const due = S.panel.result.due;
  assert.ok(due > 0);
  assert.equal(S.order.data.money.missing, due, 'a change order keeps the tax lines, so the order is short by exactly the preview’s amount');
  assert.equal(S.order.data.order.GrandTotalAmount, Math.round((total + due) * 100) / 100);
  done();
});

test('undoing the sample edit puts the order’s total back', async () => {
  const { total } = await edited();
  const p = S.panel;
  p.pay = { ...p.pay, declined: { message: 'x' } };
  const a = payAfterActions(p, S.order.data);
  a.undoOpen();
  assert.ok(p.pay.undo?.request, 'there is a reverse change to preview');
  await payAfterActions(p, S.order.data).undoPreview();
  assert.ok(p.pay.undo.preview, `previewed: ${p.pay.undo.error}`);
  p.pay.undo.confirm = true;
  await payAfterActions(p, S.order.data).undoSubmit();
  assert.ok(p.pay.undo.result, `undone: ${p.pay.undo.error}`);
  await until(() => S.order.data.order.GrandTotalAmount === total);
  assert.equal(S.order.data.order.GrandTotalAmount, total);
  assert.deepEqual(S.order.data.money.flags, []);
  done();
});

test('an order already short before the change is asked for all of it, and the step says what the order is short', async () => {
  await edited();
  const due = S.panel.result.due, missing = Math.round((due + 26.4) * 100) / 100;
  S.order.data = { ...S.order.data, money: { ...S.order.data.money, missing } };
  const el = dom.root();
  renderWork(el);
  const step = el.all().find((e) => e.classList.contains('pay-after')).textContent;
  assert.ok(step.includes(`The order is now ${money(missing)} short.`), step);
  assert.doesNotMatch(step, /This change costs/, 'the change cost less than that');
  done();
});

test('a swap that costs more asks for the payment the same way', async () => {
  const { d } = await edited();
  S.panel = { kind: 'swap', target: null, orderId: d.order.Id, f: null, result: { submitted: true, changeOrderId: '801000000000001AAA', due: 5 }, sent: { reason: 'Unknown', line: {}, add: {} }, before: d };
  const el = dom.root();
  renderWork(el);
  assert.match(el.textContent, /Take the payment/);
  done();
});

test('after the payment is taken, or left for later, the card number is nowhere on the page', async () => {
  const card = { holder: 'Avery Chen', number: '4111 1111 1111 1111', month: '12', year: YEAR, cvv: '123' };
  const gone = () => { const kept = JSON.stringify({ panel: S.panel, order: S.order }); return !kept.includes('4111 1111 1111 1111') && !kept.includes('4111111111111111'); };
  await edited();
  const p = S.panel;
  payAfterActions(p, S.order.data);
  Object.assign(p.pay.f, { use: 'new', card: { ...card } });
  await payAfterActions(p, S.order.data).preview();
  assert.ok(p.pay.preview, `previewed: ${p.pay.error}`);
  p.pay.confirm = true;
  await payAfterActions(p, S.order.data).take();
  assert.ok(p.pay.result, `taken: ${p.pay.error}`);
  assert.ok(gone(), 'not after it was taken');
  done();
  await edited();
  const q = S.panel;
  payAfterActions(q, S.order.data);
  Object.assign(q.pay.f, { use: 'new', card: { ...card } });
  await payAfterActions(q, S.order.data).preview();
  payAfterActions(q, S.order.data).later();
  assert.ok(gone(), 'not after Later');
  done();
});
