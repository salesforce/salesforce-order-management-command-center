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
// Where the money goes (service/money.js): the order's payment methods a change can send money back to, the agent's choice as
// the gate takes it (om-actions.js `where`), what's still missing from that choice, and the lines the preview's block shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { destinations, whereRequest, whereMissing, moneyLines, whereOptions, whereTotal, whereMoved, besideExcess, CREDIT_KINDS, WHERE_KINDS, refundedAmount, MONEY_PANELS, settleHeadline, roomOf } from "../../../public/service-center/money.js";
import { refundNext } from "../../../public/service-center/panel-kit.js";
import { FULFILLMENT_PANELS } from "../../../public/service-center/fulfillment.js";

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const V = id18('0aP', 1), M = id18('0aP', 2), G = id18('0aP', 3);
const visa = (o = {}) => ({ Id: V, Method: 'Visa - 1111', Type: 'Credit Card', AuthorizationAmount: 50, CapturedAmount: 30, RefundedAmount: 0, AvailableToRefundAmount: 30, ...o });
const order = (payments, more = {}) => ({ order: { Id: id18('1Os', 1) }, payments, creditTypes: ['Credit', 'Gift Card'], ...more });
const panel = (where, preview = null) => ({ f: { where }, preview });

test('destinations leave out summaries with nothing refundable', () => {
  const d = order([visa(), visa({ Id: M, Method: 'Mastercard - 4444', AvailableToRefundAmount: 0 }),
    { Id: G, Method: null, Type: 'Gift Card', CapturedAmount: 20, RefundedAmount: 5 }]);
  assert.deepEqual(destinations(d).map((x) => [x.id, x.label, x.refundable]), [[V, 'Visa - 1111', 30], [G, 'Gift Card', 15]],
    'Method, else Type; without AvailableToRefundAmount it is captured less refunded');
  assert.deepEqual(destinations({}), []);
});

test('whereRequest is null for the default', () => {
  assert.equal(whereRequest(panel({ mode: 'back' })), null);
  assert.equal(whereRequest(panel(undefined)), null);
  const d = order([visa(), visa({ Id: M, Method: 'Mastercard - 4444', AvailableToRefundAmount: 20 })]);
  assert.equal(whereRequest(panel({ mode: 'back', order: [V, M], amounts: {} }), d), null, 'the default order is still the default');
  assert.deepEqual(whereRequest(panel({ mode: 'back', order: [M, V], amounts: {} }), d), { refunds: [{ paymentSummaryId: M, amount: 20, cap: 20 }, { paymentSummaryId: V, amount: 30, cap: 30 }] },
    'the agent’s order, each up to what it can take, with that cap');
  assert.deepEqual(whereRequest(panel({ mode: 'split', creditType: 'Gift Card', creditAmount: '10', amounts: {} }), d),
    { credits: [{ paymentSummaryId: V, amount: 10, creditType: 'Gift Card' }], refunds: [{ paymentSummaryId: V, amount: 20, cap: 20 }, { paymentSummaryId: M, amount: 20, cap: 20 }] },
    'a credit uses up what a summary can take back, as a refund does');
  assert.deepEqual(whereRequest(panel({ mode: 'credit', creditType: 'Credit' }), d).credits.map((c) => c.amount), [30, 20]);
});

test('whereMissing refuses more than a summary can take', () => {
  const d = order([visa()]);
  assert.equal(whereMissing(d, panel({ mode: 'back', amounts: { [V]: '40' } }), null, 'return'), 'Visa - 1111 can take at most $30.00 back.');
  assert.equal(whereMissing(d, panel({ mode: 'back' }), 25, 'return'), null);
});

test('whereMissing refuses a credit where there’s no credit memo', () => {
  const d = order([visa()]);
  for (const k of ['cancel', 'edit', 'swap', 'focancel']) assert.equal(whereMissing(d, panel({ mode: 'credit', creditType: 'Credit' }), 25, k), 'A credit needs a credit memo: this change can only refund.');
  assert.equal(whereMissing(d, panel({ mode: 'credit', creditType: 'Credit' }, { raw: { preview: { refundable: 0, excess: 5 } } }), 5, 'adjust'),
    'A credit needs a credit memo: this change can only refund.', 'a discount before shipping makes no credit memo');
  assert.equal(whereMissing(d, panel({ mode: 'credit', creditType: 'Credit' }, { raw: { preview: { refundable: 5 } } }), 5, 'adjust'), null);
  assert.equal(whereMissing(d, panel({ mode: 'credit', creditType: '' }), null, 'return'), 'Choose a credit type.');
  assert.ok(CREDIT_KINDS.has('rma') && !CREDIT_KINDS.has('cancel'));
});

test('whereMissing refuses amounts that don’t add up', () => {
  const d = order([visa()]);
  assert.equal(whereMissing(d, panel({ mode: 'back', amounts: { [V]: '10' } }), 25, 'return'), 'The amounts add up to $10.00; this change moves $25.00.');
  assert.equal(whereMissing(d, panel({ mode: 'back', amounts: { [V]: '10' } }), null, 'return'), null, 'before a preview, the sum isn’t known');
  assert.equal(whereMissing(d, panel({ mode: 'split', creditType: 'Credit', creditAmount: '30' }), 25, 'return'), 'The amounts add up to $30.00; this change moves $25.00.');
  assert.equal(whereMissing(d, panel({ mode: 'split', creditType: 'Credit', creditAmount: '10' }), 25, 'return'), null, 'the rest goes back');
});

test('a credit’s store credit is before tax, as its amount is: at most the credit, and with tax in the sum', () => {
  const d = order([visa()]), credit = (where, amount = '10') => ({ f: { amount, where }, preview: null });
  assert.equal(whereMissing(d, credit({ mode: 'split', creditType: 'Credit', creditAmount: '12' }), null, 'credit'), 'At most $10.00, the credit before tax, can go on as store credit.');
  assert.equal(whereMissing(d, credit({ mode: 'split', creditType: 'Credit', creditAmount: '10' }), 10.8, 'credit'), null, 'all of it, which comes to $10.80 with tax');
  // $5 before tax is $5.40 of the $10.80: with $5.40 typed for the card, that's all of it.
  assert.equal(whereMissing(d, credit({ mode: 'split', creditType: 'Credit', creditAmount: '5', amounts: { [V]: '5.4' } }), 10.8, 'credit'), null);
  assert.equal(whereMissing(d, credit({ mode: 'split', creditType: 'Credit', creditAmount: '5', amounts: { [V]: '5' } }), 10.8, 'credit'), 'The amounts add up to $10.40; this change moves $10.80.');
});

test('moneyLines with no payment summary says so and offers no choice', () => {
  const d = order([]);
  assert.deepEqual(moneyLines(d, 'cancel', { grandTotal: 25 }, null).map((x) => x[0]), ['No payment on file for this order']);
  assert.deepEqual(whereOptions(d, panel({ mode: 'back' }), 'return'), []);
  assert.deepEqual(whereOptions(order([visa()], { creditTypes: [] }), panel({ mode: 'back' }), 'return').map((x) => x[0]), ['back'], 'no credit types, no credit');
  assert.deepEqual(whereOptions(order([visa()]), panel({ mode: 'back' }), 'return').map((x) => x[0]), ['back', 'credit', 'split']);
  assert.deepEqual(whereOptions(order([visa()]), panel({ mode: 'back' }), 'cancel').map((x) => x[0]), ['back']);
  assert.deepEqual(whereOptions(order([visa()]), panel({ mode: 'back' }), 'adjust').map((x) => x[0]), ['back'], 'a discount offers credit only after a preview with a credit memo');
});

test('moneyLines splits a lower total into refund and released hold', () => {
  const lines = moneyLines(order([visa()]), 'cancel', { grandTotal: 25, excess: 0 }, null);
  assert.deepEqual(lines.map((x) => x.slice(0, 2)), [['$5.00 back to Visa - 1111', 'usually shows in 3–5 business days'], ['$20.00 of the hold on Visa - 1111 released', 'never charged']]);
  assert.deepEqual(moneyLines(order([visa()]), 'cancel', { grandTotal: 25, excess: 12 }, null)[0][0], '$12.00 back to Visa - 1111', 'Order Management’s excess wins');
  const two = order([visa(), visa({ Id: M, Method: 'Mastercard - 4444' })]);
  assert.equal(moneyLines(two, 'return', { refundable: 24.1 }, null)[0][1], 'Order Management splits this over the order’s payment methods');
  assert.deepEqual(moneyLines(two, 'return', { refundable: 24.1 }, { credits: [{ paymentSummaryId: V, amount: 10, creditType: 'Gift Card' }], refunds: [{ paymentSummaryId: M, amount: 30 }] }).map((x) => x[0]),
    ['$10.00 as store credit (Gift Card)', '$14.10 back to Mastercard - 4444']);
  assert.equal(whereTotal('return', { refundable: 24.1 }), 24.1);
  assert.equal(whereTotal('cancel', { excess: 5, grandTotal: 25 }), 5);
});

test('moneyLines says how much more is needed when the total goes up', () => {
  const [line] = moneyLines(order([visa()]), 'edit', { grandTotal: -12.3, required: 12.3 }, null);
  assert.equal(line[0], 'This change costs $12.30 more than the customer has paid');
  assert.match(line[1], /You’ll take the payment right after you submit\.$/);
  assert.equal(line[2], 'warn');
  assert.match(moneyLines(order([visa()]), 'exchange', { required: 8 }, null)[0][1], /taken on the card chosen above/);
  // With the agent's changes, part of it is taken after the exchange is placed.
  assert.match(moneyLines(order([visa()]), 'exchange', { required: 8, raise: 6 }, null)[0][1], /when it’s placed, and the rest right after the changes go on\.$/);
  assert.match(moneyLines(order([visa()]), 'exchange', { required: 8, raise: 0 }, null)[0][1], /taken on the card chosen above/);
});

test('a split stays within each card: a refund and a credit on one summary together are capped', () => {
  const d = order([visa()]);
  assert.equal(whereMissing(d, panel({ mode: 'split', creditType: 'Credit', creditAmount: '10', amounts: { [V]: '30' } }), null, 'return'),
    'Visa - 1111 can take at most $20.00 back after $10.00 as store credit.');
  assert.equal(whereMissing(d, panel({ mode: 'split', creditType: 'Credit', creditAmount: '10', amounts: { [V]: '20' } }), null, 'return'), null);
});

test('the block never says more goes back than a card can take', () => {
  const two = order([visa(), visa({ Id: M, Method: 'Mastercard - 4444', AvailableToRefundAmount: 20 })]);
  // The last refund takes what's left only up to its cap; the rest is Order Management's to place.
  assert.deepEqual(moneyLines(two, 'return', { refundable: 45 }, { refunds: [{ paymentSummaryId: V, amount: 10 }, { paymentSummaryId: M, amount: 10 }] }).map((x) => x.slice(0, 2)),
    [['$10.00 back to Visa - 1111', 'usually shows in 3–5 business days'], ['$20.00 back to Mastercard - 4444', 'usually shows in 3–5 business days'], ['$15.00 more', 'Order Management places the rest']]);
  // All as credit, past what the credits can take: the rest isn't said to go back.
  assert.deepEqual(moneyLines(two, 'return', { refundable: 60 }, { credits: [{ paymentSummaryId: V, amount: 30, creditType: 'Credit' }, { paymentSummaryId: M, amount: 20, creditType: 'Credit' }] }).map((x) => x[0]),
    ['$30.00 as store credit (Credit)', '$20.00 as store credit (Credit)', '$10.00 more']);
});

test('a payment captured past its authorization holds nothing back for another', () => {
  const d = order([visa({ AuthorizationAmount: 10, CapturedAmount: 30 }), visa({ Id: M, Method: 'Mastercard - 4444', AuthorizationAmount: 20, CapturedAmount: 0, AvailableToRefundAmount: 0 })]);
  assert.deepEqual(moneyLines(d, 'cancel', { grandTotal: 25 }, null).map((x) => x[0]), ['$5.00 back to Visa - 1111', '$20.00 of the hold on Mastercard - 4444 released']);
});

test('a result never shows store credit as refunded: what the change moved, less the credit, and nothing when it can’t be known', () => {
  const credit = { started: true, amount: 4 }, refund = { started: true, creditMemoId: id18('50g', 1) };
  assert.equal(refundedAmount('adjust', { balances: { refundable: 4.2, excess: 0, grandTotal: 4.2 }, refund, credit }), 0.2, 'after fulfillment, the memo’s refundable, not the excess');
  assert.equal(refundedAmount('adjust', { balances: { refundable: 4.2, excess: 0 }, refund, credit: { started: true, amount: 5 } }), null, 'never below 0');
  assert.equal(refundedAmount('adjust', { refund, credit }), null, 'no balances: no amount');
  assert.equal(refundedAmount('cancel', { balances: { excess: 12, grandTotal: 12 }, refund: { started: true, excessFundsAmount: 12 } }), 12);
  assert.equal(refundedAmount('return', { balances: { refundable: 30, excess: 0, grandTotal: 30 }, refund, credit: { started: false, error: 'x' } }), 30, 'a failed credit took nothing');
});

test('Give a credit stops when, with tax, the customer would get more than they’ve paid and not had back', () => {
  const d = order([visa({ AvailableToRefundAmount: 10 })]), x = MONEY_PANELS.credit;
  assert.equal(x.block(d, {}, { preview: { refundable: 10.83, excess: 10.83, grandTotal: 10.83, tax: 0.83 } }),
    'With tax the customer gets $10.83, more than the $10.00 they’ve paid and not had back. Lower the credit.');
  assert.equal(x.block(d, {}, { preview: { refundable: 9.5, excess: 9.5, grandTotal: 9.5 } }), null);
  assert.equal(x.block(order([]), {}, { preview: { refundable: 9.5 } }), null, 'no payment on file: nothing to check against');
});

test('Finish a refund says it’s finished only when the credit and the refund both went', () => {
  const d = { order: { OrderNumber: '00000001' } };
  assert.equal(settleHeadline({ amount: 8.5, credit: null, refund: { started: true } }, d), '$8.50 finished on order 00000001.');
  assert.equal(settleHeadline({ amount: 8.5, credit: { started: true, amount: 3 }, refund: { started: false, error: 'x' } }, d), 'Not finished on order 00000001: the refund didn’t start. Finish a refund again for what’s left.');
  assert.equal(settleHeadline({ amount: 8.5, credit: { started: false, error: 'x' }, refund: null }, d), 'Not finished on order 00000001: the store credit wasn’t made, so nothing was refunded. Finish a refund again for what’s left.');
});

// ---------- excess beside a credit memo; credits only on what shipped; what a failed refund needs ----------
const BESIDE = { refundable: 10.7, excess: 10, grandTotal: 10.7 };
test('the block shows a discount’s excess beside its credit memo going back, never as credit', () => {
  const d = order([visa({ AvailableToRefundAmount: 30 })]);
  for (const k of ['adjust', 'credit']) {
    assert.deepEqual([besideExcess(k, BESIDE), whereTotal(k, BESIDE), whereMoved(k, BESIDE)], [10, 10.7, 20.7]);
    assert.deepEqual(moneyLines(d, k, BESIDE, null).map((x) => x[0]), ['$20.70 back to Visa - 1111'], 'the memo’s refund and the excess together');
    assert.deepEqual(moneyLines(d, k, BESIDE, { credits: [{ paymentSummaryId: V, amount: 30, creditType: 'Credit' }] }).map((x) => x[0]),
      ['$10.70 as store credit (Credit)', '$10.00 back to Visa - 1111'], 'All as store credit: the excess still goes back, as settle sends it');
    assert.deepEqual(moneyLines(d, k, BESIDE, { credits: [{ paymentSummaryId: V, amount: 5, creditType: 'Credit' }], refunds: [{ paymentSummaryId: V, amount: 25, cap: 25 }] }).map((x) => x[0]),
      ['$5.00 as store credit (Credit)', '$15.70 back to Visa - 1111'], 'the refunds share what’s left of the memo and the excess');
  }
  const two = order([visa(), visa({ Id: M, Method: 'Mastercard - 4444' })]);
  assert.deepEqual(moneyLines(two, 'adjust', BESIDE, { credits: [{ paymentSummaryId: V, amount: 30, creditType: 'Credit' }] }).map((x) => x.slice(0, 2)),
    [['$10.70 as store credit (Credit)', 'on the customer’s account'], ['$10.00 back', 'Order Management splits this over the order’s payment methods']]);
  assert.equal(besideExcess('return', BESIDE), 0, 'a return refunds through its memo only');
  assert.equal(besideExcess('adjust', { excess: 10, refundable: 0 }), 0, 'with no memo, the excess is the whole of it');
});

test('a split can’t put the excess on as credit, and the amounts are checked against all of it', () => {
  const d = order([visa({ AvailableToRefundAmount: 30 })]), pv = { raw: { preview: BESIDE } };
  assert.equal(whereMissing(d, panel({ mode: 'split', creditType: 'Credit', creditAmount: '12' }, pv), 20.7, 'adjust', 10.7), 'At most $10.70 can go on as credit: the other $10.00 is excess funds, and goes back.');
  assert.equal(whereMissing(d, panel({ mode: 'split', creditType: 'Credit', creditAmount: '10' }, pv), 20.7, 'adjust', 10.7), null);
  assert.equal(whereMissing(d, panel({ mode: 'back', amounts: { [V]: '20.70' } }, pv), 20.7, 'adjust', 10.7), null);
});

test('a result counts the excess it refunded beside the memo', () => {
  const memo = id18('50g', 1);
  assert.equal(refundedAmount('adjust', { balances: BESIDE, refund: { started: true, excessFundsAmount: 10 }, credit: { started: true, amount: 10.7 } }), 10, 'the credit took the memo: only the excess');
  assert.equal(refundedAmount('adjust', { balances: BESIDE, refund: { started: true, excessFundsAmount: 10 }, credit: { started: false, error: 'x' } }), 10, 'a failed credit: only the excess');
  assert.equal(refundedAmount('credit', { balances: BESIDE, refund: { started: true, creditMemoId: memo, excessFundsAmount: 10 }, credit: { started: true, amount: 4 } }), 16.7);
});

test('a refund that didn’t start says where to finish it, by what it was for', () => {
  const memo = id18('50g', 1);
  assert.equal(refundNext({ started: false, creditMemoId: memo }), 'Finish it with Finish a refund on this order.');
  assert.equal(refundNext({ started: false, excessFundsAmount: 12 }), 'Start it from the order in Salesforce.');
  assert.equal(refundNext({ started: false }), 'Start it from the order in Salesforce.', 'no memo was made: Finish a refund has nothing to finish');
  assert.match(refundNext({ started: false, creditMemoId: memo, excessFundsAmount: 3 }), /credit memo’s part with Finish a refund.*excess funds’ refund from the order in Salesforce/);
});

test('Give a credit offers only lines with nothing left to ship', () => {
  const line = (o) => ({ id: id18('10u', 1), name: 'Eco Pod', qty: 2, ordered: 2, canceled: 0, fulfilled: 2, returned: 0, allocated: 2, toFulfill: 0, adjusted: 40, lineAmount: 40, ...o });
  assert.equal(roomOf(line()), 40);
  assert.equal(roomOf(line({ returned: 1 })), 20, 'less what came back');
  assert.equal(roomOf(line({ fulfilled: 1 })), 0, 'partly shipped: core would put only the shipped part on the memo');
  assert.equal(roomOf(line({ fulfilled: 1, allocated: 2 })), 0, 'one still at the warehouse');
  assert.equal(roomOf(line({ fulfilled: 1, toFulfill: 1, allocated: 1 })), 0, 'one not yet allocated');
  assert.equal(roomOf(line({ qty: 1, canceled: 1, fulfilled: 1, allocated: 1, adjusted: 20 })), 20, 'a cancelled one doesn’t need to ship');
  assert.equal(roomOf(line({ adjusted: 10, returned: 1, qty: 3, ordered: 3, fulfilled: 3, allocated: 3 })), 6.66, 'to the cent below');
  const d = order([visa()], { lines: [line({ fulfilled: 1 }), line({ id: id18('10u', 2), name: 'Chai' })], can: { credit: true } });
  assert.deepEqual(MONEY_PANELS.credit.request({ f: { amount: '5', reason: 'Other', note: '' } }, d).lines, [{ id: id18('10u', 2), room: 40 }]);
});

test('Cancel fulfillment order chooses where its money goes, from Cancel here’s estimate', () => {
  assert.ok(WHERE_KINDS.has('fovoid') && WHERE_KINDS.has('focancel'));
  const lines = [{ id: id18('10u', 1), qty: 2, adjusted: 40, lineAmount: 40, tax: 0, unitPrice: 20 }];
  const d = order([visa()], { lines, charges: [] }), b = { lines: [{ orderItemSummaryId: id18('10u', 1), quantity: 1 }] };
  assert.deepEqual(FULFILLMENT_PANELS.fovoid.bal(d, {}, null, null, b), FULFILLMENT_PANELS.focancel.bal(d, {}, null, null, b));
  assert.equal(whereMissing(d, panel({ mode: 'credit', creditType: 'Credit' }), 20, 'fovoid'), 'A credit needs a credit memo: this change can only refund.');
});

test('the settle panel offers charged too much after the memos', () => {
  const x = MONEY_PANELS.settle, MEMO = id18('50g', 1);
  const d = order([visa()], { memos: [{ id: MEMO, number: 'CM-1', total: 10, balance: 10, credited: false }], excess: 15, can: { settle: true } });
  const p = { f: { ...x.init(d), where: { mode: 'back' } }, preview: null };
  assert.equal(p.f.pick, MEMO, 'the credit memos come first');
  p.f.pick = 'excess';
  const b = x.request(p, d);
  assert.deepEqual(b, { op: 'settle.preview', orderSummaryId: d.order.Id, excess: 15, amount: 15, existingCredit: true });
  assert.equal(x.missing(p, d, b), null);
  assert.deepEqual(whereOptions(d, p, 'settle').map(([k]) => k), ['back'], 'back to the cards only: store credit needs a credit memo');
  assert.equal(x.init(order([visa()], { memos: [], excess: 15 })).pick, 'excess');
  assert.equal(x.init(order([visa()], { memos: [], excess: 0 })).pick, '');
});
