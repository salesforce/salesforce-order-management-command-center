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
// Where the money goes: the gate's destination input (checks.where), allocate() and settle(), on every op that refunds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActions, allowed, permitted, allocate } from "../../../public/service-center/actions/om-actions.js";
import { relayChecked } from "../../support/apex-source.mjs";

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const OS = id18('1Os', 1), L1 = id18('10u', 1), FO = id18('0a3', 1), CM = id18('50C', 1), PC = id18('0Pc', 1), OPS1 = id18('0Pz', 1), OPS2 = id18('0Pz', 2);
const BASE = `/commerce/order-management/order-summaries/${OS}`;

function fake(answers = []) {
  const calls = [];
  const send = async (method, path, body) => {
    assert.ok(permitted(method, path, body), `not on the allowlist: ${method} ${path}`);
    calls.push({ method, path, body });
    const hit = answers.find(([re]) => re.test(`${method} ${path}`));
    if (!hit) throw new Error(`Unexpected call ${method} ${path}`);
    const a = typeof hit[1] === 'function' ? hit[1]({ method, path, body }) : hit[1];
    return a && typeof a.status === 'number' ? a : { status: 200, body: a };
  };
  return { actions: createActions({ send: relayChecked(send), paylinks: { active: async () => false } }), calls };
}
const adjustAnswers = (credit = { success: true, paymentCredits: [{ paymentCreditId: PC, amount: 1 }] }) => [
  [/adjust-item-submit$/, { success: true, postFulfillmentChangeOrderId: id18('2z9', 1), changeBalances: { grandTotalAmount: 2.1, totalRefundableAmount: 2.1 } }],
  [/create-credit-memo$/, { success: true, creditMemoId: CM }],
  [/ensure-payment-credit$/, credit],
  [/ensure-refunds-async$/, { success: true, backgroundOperationId: '0Zz' }],
];
const ADJ = { op: 'adjust.submit', orderSummaryId: OS, reason: 'Other', kind: 'amount', lines: [{ id: L1, value: 2 }], confirm: true };
const CRED = { paymentSummaryId: OPS1, amount: 1, creditType: 'Credit' };

test('ensure-payment-credit is on the allowlist and nothing near it is', () => {
  assert.ok(allowed('POST', `${BASE}/actions/ensure-payment-credit`));
  assert.ok(!allowed('POST', `${BASE}/actions/ensure-payment-credits`));
  assert.ok(!allowed('POST', `${BASE}/actions/ensure-payment-credit?x=1`));
});

test('where is checked before anything is sent', async () => {
  const { actions, calls } = fake();
  const base = { op: 'adjust.preview', orderSummaryId: OS, reason: 'Other', kind: 'amount', lines: [{ id: L1, value: 2 }] };
  const bad = (where, re, op = base.op) => assert.rejects(actions.run({ ...base, op, where }), re);
  await bad({ cash: [] }, /credits and refunds only/);
  await bad({ refunds: Array.from({ length: 11 }, (_, i) => ({ paymentSummaryId: id18('0Pz', i + 1), amount: 1 })) }, /At most 10/);
  await bad({ refunds: [{ paymentSummaryId: 'x', amount: 1 }] }, /Bad payment method Id/);
  await bad({ refunds: [{ paymentSummaryId: OPS1, amount: 0 }] }, /more than 0/);
  await bad({ refunds: [{ paymentSummaryId: OPS1, amount: -1 }] }, /more than 0/);
  await bad({ credits: [{ ...CRED, creditType: 'x'.repeat(41) }] }, /too long/);
  await bad({ refunds: [{ paymentSummaryId: OPS1, amount: 1 }, { paymentSummaryId: OPS1, amount: 2 }] }, /appears twice/);
  await assert.rejects(actions.run({ op: 'cancel.preview', orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1 }], where: { credits: [CRED] } }), /needs a credit memo/);
  assert.equal(calls.length, 0);
});

test('allocate clips to the real total and the last refund takes the rest, up to its cap', () => {
  const w = { credits: [CRED], refunds: [{ paymentSummaryId: OPS1, amount: 0.5, cap: 5 }] };
  const a = allocate(w, 2.10);
  assert.deepEqual([a.credits.map((c) => c.amount), a.refunds.map((r) => r.amount), a.rest], [[1], [1.1], 0]);
  const b = allocate(w, 0.8);
  assert.deepEqual([b.credits.map((c) => c.amount), b.refunds, b.rest], [[0.8], [], 0]);
  assert.equal(allocate({ credits: [CRED], refunds: [] }, 2.1).rest, 1.1);
});

test('adjust after shipping credits $1 and refunds the rest, as a demo org did', async () => {
  const { actions, calls } = fake(adjustAnswers());
  const r = await actions.run({ ...ADJ, where: { credits: [CRED], refunds: [{ paymentSummaryId: OPS1, amount: 5 }] } });
  const credit = calls.find((c) => /ensure-payment-credit$/.test(c.path)), refund = calls.find((c) => /ensure-refunds-async$/.test(c.path));
  assert.deepEqual(credit.body, { creditMemo: { id: CM, amount: 1 }, paymentCreditSequence: [{ orderPaymentSummaryId: OPS1, amount: 1, creditType: 'Credit' }] });
  assert.deepEqual(refund.body, { creditMemoId: CM, sequences: [{ orderPaymentSummaryId: OPS1, amount: 1.1 }] });
  assert.equal(r.credit.started, true);
  assert.deepEqual(r.credit.paymentCreditIds, [PC]);
  assert.equal(r.refund.started, true);
});

test('a failed payment credit sends no refund', async () => {
  const { actions, calls } = fake(adjustAnswers({ success: false, errors: [{ message: 'No credit today' }] }));
  const r = await actions.run({ ...ADJ, where: { credits: [CRED], refunds: [{ paymentSummaryId: OPS1, amount: 1 }] } });
  assert.ok(!calls.some((c) => /ensure-refunds-async$/.test(c.path)));
  assert.equal(r.credit.started, false);
  assert.equal(r.refund, null);
});

test('credits with no credit memo still refund the excess, to the refunds chosen', async () => {
  const { actions, calls } = fake([[/adjust-item-submit$/, { success: true, preFulfillmentChangeOrderId: id18('2z9', 2), changeBalances: { grandTotalAmount: 2.1, totalExcessFundsAmount: 2.1 } }],
    [/ensure-refunds-async$/, { success: true, backgroundOperationId: '0Zz' }]]);
  const r = await actions.run({ ...ADJ, where: { credits: [CRED], refunds: [{ paymentSummaryId: OPS1, amount: 1, cap: 1.5 }] } });
  assert.equal(r.credit.started, false);
  assert.equal(r.credit.error, 'No credit memo was made, so nothing went on as credit.');
  assert.deepEqual(calls.map((c) => c.path.split('/').pop()), ['adjust-item-submit', 'ensure-refunds-async']);
  assert.deepEqual(calls[1].body, { excessFundsAmount: 2.1, sequences: [{ orderPaymentSummaryId: OPS1, amount: 1.5 }] }, 'the excess alone, the last refund up to its cap');
  assert.equal(r.refund.started, true);
  const none = fake([[/adjust-item-submit$/, { success: true, preFulfillmentChangeOrderId: id18('2z9', 2), changeBalances: { grandTotalAmount: 2.1, totalExcessFundsAmount: 2.1 } }], [/ensure-refunds-async$/, {}]]);
  await none.actions.run({ ...ADJ, where: { credits: [CRED] } });
  assert.deepEqual(none.calls.at(-1).body, { excessFundsAmount: 2.1 }, 'no refunds chosen: Order Management’s way');
});

test('a cancel refunds the excess to the chosen card', async () => {
  const { actions, calls } = fake([[/submit-cancel$/, { success: true, changeOrderId: id18('2z9', 3), changeBalances: { totalExcessFundsAmount: 12 } }], [/ensure-refunds-async$/, { success: true }]]);
  await actions.run({ op: 'cancel.submit', orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1 }], confirm: true,
    where: { refunds: [{ paymentSummaryId: OPS2, amount: 5 }, { paymentSummaryId: OPS1, amount: 3, cap: 10 }] } });
  assert.deepEqual(calls.at(-1).body, { excessFundsAmount: 12, sequences: [{ orderPaymentSummaryId: OPS2, amount: 5 }, { orderPaymentSummaryId: OPS1, amount: 7 }] });
});

test('with no where, every path sends what it sends today', async () => {
  const { actions, calls } = fake([
    [/submit-cancel$/, { success: true, changeOrderId: id18('2z9', 3), changeBalances: { totalExcessFundsAmount: 12 } }],
    [/submit-return$/, { success: true, changeOrderId: id18('2z9', 4), changeBalances: { totalRefundableAmount: 9 } }],
    ...adjustAnswers(),
  ]);
  const c = await actions.run({ op: 'cancel.submit', orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1 }], confirm: true });
  const rt = await actions.run({ op: 'return.submit', orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1 }], confirm: true });
  const a = await actions.run(ADJ);
  assert.deepEqual(calls.filter((x) => /ensure-refunds/.test(x.path)).map((x) => x.body), [{ excessFundsAmount: 12 }, { creditMemoId: CM }, { creditMemoId: CM }]);
  assert.ok(!calls.some((x) => /ensure-payment-credit/.test(x.path)));
  assert.deepEqual([c.credit, rt.credit, a.credit], [null, null, null]);
});

test('a warehouse cancel passes where through to the cancel', async () => {
  const { actions, calls } = fake([[/cancel-item$/, { success: true }], [/submit-cancel$/, { success: true, changeOrderId: id18('2z9', 3), changeBalances: { totalExcessFundsAmount: 4 } }], [/ensure-refunds-async$/, { success: true }]]);
  await actions.run({ op: 'focancel.submit', fulfillmentOrderId: FO, orderSummaryId: OS, reason: 'Other', confirm: true,
    lines: [{ id: id18('0a4', 1), orderItemSummaryId: L1, quantity: 1 }], where: { refunds: [{ paymentSummaryId: OPS2, amount: 4 }] } });
  assert.deepEqual(calls.at(-1).body, { excessFundsAmount: 4, sequences: [{ orderPaymentSummaryId: OPS2, amount: 4 }] });
  await assert.rejects(actions.run({ op: 'focancel.submit', fulfillmentOrderId: FO, orderSummaryId: OS, reason: 'Other', confirm: true,
    lines: [{ id: id18('0a4', 1), orderItemSummaryId: L1, quantity: 1 }], where: { credits: [CRED] } }), /needs a credit memo/);
});

test('credits with a memo but no money to credit send no refund', async () => {
  const { actions, calls } = fake([[/adjust-item-submit$/, { success: true, postFulfillmentChangeOrderId: id18('2z9', 1) }], [/create-credit-memo$/, { success: true, creditMemoId: CM }]]);
  const r = await actions.run({ ...ADJ, where: { credits: [CRED] } });
  assert.equal(r.credit.started, false);
  assert.equal(r.refund, null);
  assert.ok(!calls.some((c) => /ensure-/.test(c.path)));
});

test('credits that cover the whole memo send no refund', async () => {
  const { actions, calls } = fake(adjustAnswers());
  const r = await actions.run({ ...ADJ, where: { credits: [{ ...CRED, amount: 5 }] } });
  assert.deepEqual(calls.find((c) => /ensure-payment-credit$/.test(c.path)).body.creditMemo, { id: CM, amount: 2.1 });
  assert.equal(r.credit.started, true);
  assert.equal(r.refund, null);
  assert.ok(!calls.some((c) => /ensure-refunds-async$/.test(c.path)));
});

// ---------- return orders carry the choice, and receiving applies it ----------
const RO = id18('0RO', 1), RL1 = id18('0RL', 1), CHG = id18('2z9', 7);
const ROLINE = { id: L1, quantity: 1 };

test('a return order carries the agent’s split as a refund instructions hint', async () => {
  const { actions, calls } = fake([[/preview-return$/, { changeBalances: { totalRefundableAmount: 20 } }], [/return-orders$/, { returnOrderId: RO }]]);
  const base = { op: 'rma.submit', orderSummaryId: OS, reason: 'Wrong Item', lines: [ROLINE], confirm: true };
  await actions.run({ ...base, where: { credits: [{ paymentSummaryId: OPS1, amount: 5, creditType: 'Gift Card' }], refunds: [{ paymentSummaryId: OPS1, amount: 3, cap: 50 }] } });
  assert.deepEqual(calls.at(-1).body.refundInstructionsHint, {
    refundSequenceItems: [{ orderPaymentSummaryId: OPS1, amount: 15, rank: 1 }],
    paymentCreditSequenceItems: [{ orderPaymentSummaryId: OPS1, amount: 5, rank: 1, creditType: 'Gift Card' }] });
  calls.length = 0;
  await actions.run({ ...base, where: { refunds: [{ paymentSummaryId: OPS1, amount: 3, cap: 50 }] } });
  assert.deepEqual(calls.at(-1).body.refundInstructionsHint, { refundSequenceItems: [{ orderPaymentSummaryId: OPS1, amount: 20, rank: 1 }] });
  calls.length = 0;
  await actions.run({ ...base, where: { refunds: [{ paymentSummaryId: OPS1, amount: 3 }] } });
  assert.deepEqual(calls.at(-1).body.refundInstructionsHint, { refundSequenceItems: [{ orderPaymentSummaryId: OPS1, amount: 3, rank: 1 }] }, 'no cap: only its own amount');
  calls.length = 0;
  await actions.run(base);
  assert.ok(!('refundInstructionsHint' in calls.at(-1).body));
});

const receiveBase = { op: 'receive.submit', returnOrderId: RO, orderSummaryId: OS, reason: 'Damaged', lines: [{ id: RL1, orderItemSummaryId: L1, received: 1 }], confirm: true };
test('receiving runs the hint’s payment credit, then refunds the rest in its order', async () => {
  const { actions, calls } = fake([
    [/return-items$/, { changeOrderId: CHG, changeBalances: { totalRefundableAmount: 20 }, refundInstructionsHint: {
      paymentCreditSequence: [{ orderPaymentSummaryId: OPS1, amount: 5, creditType: 'Gift Card', rank: 1 }],
      refundSequence: [{ orderPaymentSummaryId: OPS2, amount: 4, rank: 2 }, { orderPaymentSummaryId: OPS1, amount: 11, rank: 1 }] } }],
    [/create-credit-memo$/, { creditMemoId: CM }], [/ensure-payment-credit$/, { success: true, paymentCredits: [{ paymentCreditId: PC }] }], [/ensure-refunds-async$/, {}]]);
  const r = await actions.run(receiveBase);
  assert.deepEqual(calls.find((c) => /ensure-payment-credit$/.test(c.path)).body, { creditMemo: { id: CM, amount: 5 }, paymentCreditSequence: [{ orderPaymentSummaryId: OPS1, amount: 5, creditType: 'Gift Card' }] });
  assert.deepEqual(calls.at(-1).body, { creditMemoId: CM, sequences: [{ orderPaymentSummaryId: OPS1, amount: 11 }, { orderPaymentSummaryId: OPS2, amount: 4 }] });
  assert.equal(r.credit.started, true);
  assert.equal(r.refund.started, true);
  assert.ok(!('paymentCredit' in r));
});

test('receiving with no hint refunds as today', async () => {
  const { actions, calls } = fake([[/return-items$/, { changeOrderId: CHG, refundInstructionsHint: { paymentCreditSequence: [], refundSequence: [] } }], [/create-credit-memo$/, { creditMemoId: CM }], [/ensure-refunds-async$/, {}]]);
  const r = await actions.run(receiveBase);
  assert.deepEqual(calls.at(-1).body, { creditMemoId: CM });
  assert.ok(!calls.some((c) => /ensure-payment-credit/.test(c.path)));
  assert.equal(r.credit, null);
  assert.equal(r.refund.started, true);
});

// ---------- receiving reads its hint safely; an exchange takes none ----------
const inv = (outputValues) => [{ isSuccess: true, outputValues, errors: null }];
const GC = { orderPaymentSummaryId: OPS1, amount: 5, creditType: 'Gift Card', rank: 1 };
const received = (ret, extra = []) => fake([[/return-items$/, ret], [/create-credit-memo$/, { creditMemoId: CM }], [/ensure-payment-credit$/, { success: true, paymentCredits: [{ paymentCreditId: PC }] }], [/ensure-refunds-async$/, {}], ...extra]);

test('an exchange refuses where, and without it sends no hint', async () => {
  const EX = { op: 'exchange.submit', orderSummaryId: OS, storeId: id18('0ZE', 1), accountId: id18('001', 1), cartId: id18('0a6', 1), reason: 'Wrong Item', changeReason: 'Wrong Item', lines: [ROLINE], confirm: true };
  const make = () => fake([[/preview-return$/, { changeBalances: { totalRefundableAmount: 20 } }], [/return-orders$/, { returnOrderId: RO }], [/createInvRsvForCart$/, inv({})],
    [/previewCartToExchangeOrder$/, inv({ previewCartToExchangeOrderOutput: { changeBalances: { totalRequiredFundsAmount: 0 } } })],
    [/submitCartToExchangeOrder$/, inv({ submitCartToExchangeOrderOutput: { exchangeOrderSummaryId: id18('1Os', 2) } })], [/ReturnOrder/, { status: 204, body: null }]]);
  for (const op of ['exchange.preview', 'exchange.submit']) for (const w of [{ credits: [{ paymentSummaryId: OPS1, amount: 5, creditType: 'Gift Card' }] }, { refunds: [{ paymentSummaryId: OPS1, amount: 5 }] }]) {
    const a = make();
    await assert.rejects(a.actions.run({ ...EX, op, where: w }), /An exchange’s refund goes Order Management’s way: the return pays for the replacements first/);
    assert.equal(a.calls.length, 0, 'nothing is sent');
  }
  const n = make();
  await n.actions.run(EX);
  assert.deepEqual(n.calls.map((c) => c.path.replace(/\/sobjects\/ReturnOrder\/\w+/, '/sobjects/ReturnOrder/:id')), ['/commerce/returns/return-orders', '/actions/standard/createInvRsvForCart', '/actions/standard/previewCartToExchangeOrder', '/actions/standard/submitCartToExchangeOrder', '/sobjects/ReturnOrder/:id']);
  assert.ok(!('refundInstructionsHint' in n.calls[0].body));
});

test('receiving with no changeBalances uses the hinted sum', async () => {
  const { actions, calls } = received({ changeOrderId: CHG, refundInstructionsHint: { paymentCreditSequence: [GC], refundSequence: [{ orderPaymentSummaryId: OPS1, amount: 15, rank: 1 }] } });
  await actions.run(receiveBase);
  assert.deepEqual(calls.find((c) => /ensure-payment-credit$/.test(c.path)).body.creditMemo, { id: CM, amount: 5 });
  assert.deepEqual(calls.at(-1).body, { creditMemoId: CM, sequences: [{ orderPaymentSummaryId: OPS1, amount: 15 }] });
});

test('receiving with a credit-only hint credits, then Order Management refunds the rest', async () => {
  const { actions, calls } = received({ changeOrderId: CHG, changeBalances: { totalRefundableAmount: 20 }, refundInstructionsHint: { paymentCreditSequence: [GC] } });
  const r = await actions.run(receiveBase);
  assert.equal(r.credit.started, true);
  assert.deepEqual(calls.at(-1).body, { creditMemoId: CM });
});

test('receiving with no change order but a credit hint starts no credit and no refund', async () => {
  const { actions, calls } = received({ refundInstructionsHint: { paymentCreditSequence: [GC] } });
  const r = await actions.run(receiveBase);
  assert.equal(r.credit.started, false);
  assert.equal(r.refund, null);
  assert.ok(!calls.some((c) => /ensure-|create-credit-memo/.test(c.path)));
});

test('receiving with a malformed hint never throws and ignores the bad parts', async () => {
  const bad = received({ changeOrderId: CHG, changeBalances: { totalRefundableAmount: 20 }, refundInstructionsHint: { paymentCreditSequence: { 0: GC }, refundSequence: [null, 'x', { orderPaymentSummaryId: 'bad', amount: 3 }, { orderPaymentSummaryId: OPS2, amount: 'abc' }] } });
  const r = await bad.actions.run(receiveBase);
  assert.equal(r.credit, null);
  assert.deepEqual(bad.calls.at(-1).body, { creditMemoId: CM });
  const part = received({ changeOrderId: CHG, changeBalances: { totalRefundableAmount: 20 }, refundInstructionsHint: { paymentCreditSequence: [GC, null], refundSequence: { a: 1 } } });
  const p = await part.actions.run(receiveBase);
  assert.equal(p.credit.started, true);
});

// ---------- Give a credit and Finish a refund ----------
const CREDIT = { op: 'credit.preview', orderSummaryId: OS, amount: 15, reason: 'Other', lines: [{ id: L1, room: 20 }, { id: id18('10u', 2), room: 10 }] };

test('a credit spreads over shipped lines by what’s left on them', async () => {
  const L2 = id18('10u', 2), L3 = id18('10u', 3);
  const ans = [[/adjust-item-preview$/, { changeBalances: { grandTotalAmount: 15 } }]];
  const a = fake(ans);
  const r = await a.actions.run(CREDIT);
  assert.deepEqual(r.spread, [{ id: L1, value: 10 }, { id: L2, value: 5 }]);
  assert.deepEqual(a.calls[0].body.adjustItems.map((x) => [x.adjustmentType, x.amount]), [['AmountWithoutTax', -10], ['AmountWithoutTax', -5]]);
  assert.equal(a.calls[0].body.allocatedItemsChangeOrderType, 'InFulfillment');
  const c = fake(ans);
  const r2 = await c.actions.run({ ...CREDIT, amount: 10, lines: [{ id: L1, room: 5 }, { id: L2, room: 5 }, { id: L3, room: 5 }] });
  assert.deepEqual(r2.spread.map((s) => s.value), [3.34, 3.33, 3.33]);
});

test('a credit over what’s left, or under a cent, is refused before anything is sent', async () => {
  const { actions, calls } = fake();
  await assert.rejects(actions.run({ ...CREDIT, amount: 30.01 }), /more than what is left/);
  await assert.rejects(actions.run({ ...CREDIT, amount: 0.001 }), /at least 0.01/);
  await assert.rejects(actions.run({ ...CREDIT, amount: 0 }), /at least 0.01/);
  await assert.rejects(actions.run({ ...CREDIT, lines: [{ id: L1, room: 0 }] }), /no room/);
  await assert.rejects(actions.run({ ...CREDIT, lines: [] }), /./);
  await assert.rejects(actions.run({ ...CREDIT, op: 'credit.submit' }), /confirm/);
  assert.equal(calls.length, 0);
});

test('a credit submits as a discount, then a credit memo, then where it goes', async () => {
  const { actions, calls } = fake(adjustAnswers());
  const r = await actions.run({ ...CREDIT, op: 'credit.submit', amount: 2, lines: [{ id: L1, room: 5 }], where: { credits: [CRED], refunds: [{ paymentSummaryId: OPS2, amount: 1 }] }, confirm: true });
  assert.deepEqual(calls.map((c) => c.path.split('/').pop()), ['adjust-item-submit', 'create-credit-memo', 'ensure-payment-credit', 'ensure-refunds-async']);
  assert.equal(r.credit.started, true);
  assert.equal(r.refund.started, true);
});

test('a credit’s store credit is before tax, as its amount is: Order Management’s tax grows it by the same share', async () => {
  // $10 before tax comes to $10.80: all $10 of it as store credit is all $10.80, and nothing is refunded.
  const TAXED = { grandTotalAmount: 10.8, totalRefundableAmount: 10.8 }, base = { ...CREDIT, op: 'credit.submit', amount: 10, lines: [{ id: L1, room: 20 }], confirm: true };
  const all = fake(adjustWith(TAXED));
  await all.actions.run({ ...base, where: { credits: [{ ...CRED, amount: 10 }], refunds: [{ paymentSummaryId: OPS1, amount: 40, cap: 40 }] } });
  assert.deepEqual(all.calls.find((c) => /ensure-payment-credit$/.test(c.path)).body.creditMemo, { id: CM, amount: 10.8 });
  assert.ok(!all.calls.some((c) => /ensure-refunds-async$/.test(c.path)), 'nothing left on the memo to refund');
  // $4 of it is $4.32 of store credit, and the card it came from can take $4.32 less back.
  const part = fake(adjustWith(TAXED));
  await part.actions.run({ ...base, where: { credits: [{ ...CRED, amount: 4 }], refunds: [{ paymentSummaryId: OPS1, amount: 46, cap: 46 }] } });
  assert.equal(part.calls.find((c) => /ensure-payment-credit$/.test(c.path)).body.creditMemo.amount, 4.32);
  assert.deepEqual(part.calls.at(-1).body, { creditMemoId: CM, sequences: [{ orderPaymentSummaryId: OPS1, amount: 6.48 }] });
  // The preview says the same, so the page shows what will go on as credit.
  const pv = fake([[/adjust-item-preview$/, { changeBalances: TAXED }]]);
  const r = await pv.actions.run({ ...CREDIT, amount: 10, lines: [{ id: L1, room: 20 }], where: { credits: [{ ...CRED, amount: 4 }], refunds: [{ paymentSummaryId: OPS1, amount: 46, cap: 46 }] } });
  assert.deepEqual(r.where, { credits: [{ ...CRED, amount: 4.32 }], refunds: [{ paymentSummaryId: OPS1, amount: 45.68, cap: 45.68 }] });
  // A discount's store credit is the memo's own money, as before.
  const adj = fake(adjustWith(TAXED));
  await adj.actions.run({ ...ADJ, where: { credits: [{ ...CRED, amount: 4 }] } });
  assert.equal(adj.calls.find((c) => /ensure-payment-credit$/.test(c.path)).body.creditMemo.amount, 4);
});

test('settle skips the credit when the memo already has one', async () => {
  const { actions, calls } = fake([[/ensure-refunds-async$/, { backgroundOperationId: '0Zz' }]]);
  const base = { op: 'settle.submit', orderSummaryId: OS, creditMemoId: CM, amount: 5, existingCredit: true, confirm: true };
  await assert.rejects(actions.run({ ...base, where: { credits: [CRED] } }), /already has a payment credit/);
  assert.equal(calls.length, 0);
  const r = await actions.run({ ...base, where: { refunds: [{ paymentSummaryId: OPS1, amount: 5 }] } });
  assert.equal(r.credit, null);
  assert.deepEqual(calls.map((c) => c.path.split('/').pop()), ['ensure-refunds-async']);
  assert.deepEqual(calls[0].body, { creditMemoId: CM, sequences: [{ orderPaymentSummaryId: OPS1, amount: 5 }] });
});

test('settle checks its inputs and previews without sending', async () => {
  const { actions, calls } = fake();
  const base = { orderSummaryId: OS, creditMemoId: CM, amount: 5, existingCredit: false };
  assert.deepEqual((await actions.run({ ...base, op: 'settle.preview' })).preview, { amount: 5 });
  await assert.rejects(actions.run({ ...base, op: 'settle.preview', amount: 0 }), /above 0/);
  await assert.rejects(actions.run({ ...base, op: 'settle.preview', excess: 5 }), /credit memo or what was charged too much, not both/);
  await assert.rejects(actions.run({ ...base, op: 'settle.preview', creditMemoId: undefined }), /Bad credit memo Id/);
  await assert.rejects(actions.run({ ...base, op: 'settle.preview', existingCredit: undefined }), /already has a payment credit/);
  await assert.rejects(actions.run({ ...base, op: 'settle.submit' }), /confirm/);
  assert.equal(calls.length, 0);
  // What was charged too much is finished only against the order's own payment facts, read in the gate: with none, nothing.
  await assert.rejects(actions.run({ orderSummaryId: OS, op: 'settle.submit', excess: 4, amount: 4, existingCredit: true, confirm: true }), (e) => e.code === 503);
  assert.equal(calls.length, 0);
});

// ---------- excess is never stranded; the last refund stops at its cap ----------
const adjustWith = (bal, credit = { success: true, paymentCredits: [{ paymentCreditId: PC }] }) => [
  [/adjust-item-submit$/, { success: true, postFulfillmentChangeOrderId: id18('2z9', 1), changeBalances: bal }],
  [/create-credit-memo$/, { success: true, creditMemoId: CM }],
  [/ensure-payment-credit$/, credit],
  [/ensure-refunds-async$/, { success: true, backgroundOperationId: '0Zz' }],
];
const MEMO_AND_EXCESS = { grandTotalAmount: 10.7, totalRefundableAmount: 10.7, totalExcessFundsAmount: 10 };

test('a credit that takes the whole memo still refunds the excess, without naming the memo', async () => {
  const { actions, calls } = fake(adjustWith(MEMO_AND_EXCESS));
  const r = await actions.run({ ...ADJ, where: { credits: [{ ...CRED, amount: 20 }] } });
  assert.deepEqual(calls.find((c) => /ensure-payment-credit$/.test(c.path)).body.creditMemo, { id: CM, amount: 10.7 });
  assert.deepEqual(calls.find((c) => /ensure-refunds-async$/.test(c.path)).body, { excessFundsAmount: 10 }, 'core refuses a memo with no balance, and the whole call with it');
  assert.equal(r.refund.started, true);
  // With refunds chosen, they share the excess.
  const b = fake(adjustWith(MEMO_AND_EXCESS));
  await b.actions.run({ ...ADJ, where: { credits: [{ ...CRED, amount: 20 }], refunds: [{ paymentSummaryId: OPS2, amount: 4, cap: 50 }] } });
  assert.deepEqual(b.calls.at(-1).body, { excessFundsAmount: 10, sequences: [{ orderPaymentSummaryId: OPS2, amount: 10 }] });
  // A part credit leaves the memo named, and the refunds share what's left of it and the excess.
  const c = fake(adjustWith(MEMO_AND_EXCESS));
  await c.actions.run({ ...ADJ, where: { credits: [{ ...CRED, amount: 0.7 }], refunds: [{ paymentSummaryId: OPS2, amount: 4, cap: 50 }] } });
  assert.deepEqual(c.calls.at(-1).body, { creditMemoId: CM, excessFundsAmount: 10, sequences: [{ orderPaymentSummaryId: OPS2, amount: 20 }] });
});

test('a failed credit still refunds the excess, to the refunds chosen, and keeps its error', async () => {
  const { actions, calls } = fake(adjustWith(MEMO_AND_EXCESS, { success: false, errors: [{ message: 'No credit today' }] }));
  const r = await actions.run({ ...ADJ, where: { credits: [{ ...CRED, amount: 5 }], refunds: [{ paymentSummaryId: OPS2, amount: 5.7, cap: 30 }] } });
  assert.deepEqual([r.credit.started, r.credit.error], [false, 'No credit today']);
  assert.deepEqual(calls.at(-1).body, { excessFundsAmount: 10, sequences: [{ orderPaymentSummaryId: OPS2, amount: 10 }] }, 'the excess alone: the memo’s money stays for Finish a refund');
  assert.equal(r.refund.started, true);
  const none = fake(adjustWith(MEMO_AND_EXCESS, { success: false, errors: [{ message: 'No credit today' }] }));
  await none.actions.run({ ...ADJ, where: { credits: [{ ...CRED, amount: 5 }] } });
  assert.deepEqual(none.calls.at(-1).body, { excessFundsAmount: 10 }, 'no refunds chosen: Order Management’s way');
});

test('a credit memo left with no money to credit still refunds the excess', async () => {
  const { actions, calls } = fake([[/adjust-item-submit$/, { success: true, postFulfillmentChangeOrderId: id18('2z9', 1), changeBalances: { totalExcessFundsAmount: 3 } }],
    [/create-credit-memo$/, { success: true, creditMemoId: CM }], [/ensure-refunds-async$/, {}]]);
  const r = await actions.run({ ...ADJ, where: { credits: [CRED] } });
  assert.equal(r.credit.started, false);
  assert.ok(!calls.some((c) => /ensure-payment-credit$/.test(c.path)));
  assert.deepEqual(calls.at(-1).body, { excessFundsAmount: 3 });
});

test('allocate stops the last refund at its cap and leaves the rest unsequenced', () => {
  const w = { refunds: [{ paymentSummaryId: OPS1, amount: 5, cap: 5 }, { paymentSummaryId: OPS2, amount: 3, cap: 4 }] };
  const a = allocate(w, 12);
  assert.deepEqual([a.refunds, a.rest], [[{ paymentSummaryId: OPS1, amount: 5 }, { paymentSummaryId: OPS2, amount: 4 }], 3]);
  const uncapped = allocate({ refunds: [{ paymentSummaryId: OPS1, amount: 5 }] }, 12);
  assert.deepEqual([uncapped.refunds, uncapped.rest], [[{ paymentSummaryId: OPS1, amount: 5 }], 7], 'no cap: the last takes only its own amount, and Order Management places the rest');
  assert.deepEqual(allocate({ credits: [CRED], refunds: [{ paymentSummaryId: OPS1, amount: 9, cap: 9 }] }, 2, 10), { credits: [{ paymentSummaryId: OPS1, amount: 1, creditType: 'Credit' }], refunds: [{ paymentSummaryId: OPS1, amount: 9 }], rest: 2 },
    'credits come only from the memo’s total; refunds from what’s left of it and the excess');
});

test('a refund’s cap is checked like its amount and never sent', async () => {
  const { actions, calls } = fake([[/submit-cancel$/, { success: true, changeOrderId: id18('2z9', 3), changeBalances: { totalExcessFundsAmount: 12 } }], [/ensure-refunds-async$/, { success: true }]]);
  const base = { op: 'cancel.submit', orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1 }], confirm: true };
  await assert.rejects(actions.run({ ...base, where: { refunds: [{ paymentSummaryId: OPS1, amount: 5, cap: 0 }] } }), /cap must be more than 0/);
  await assert.rejects(actions.run({ ...base, where: { refunds: [{ paymentSummaryId: OPS1, amount: 5, cap: 'x' }] } }), /cap must be more than 0/);
  await assert.rejects(actions.run({ ...base, where: { refunds: [{ paymentSummaryId: OPS1, amount: 5, cap: 4 }] } }), /at most what its payment method can take back/);
  assert.equal(calls.length, 0);
  await actions.run({ ...base, where: { refunds: [{ paymentSummaryId: OPS2, amount: 5, cap: 5 }, { paymentSummaryId: OPS1, amount: 3, cap: 6 }] } });
  assert.deepEqual(calls.at(-1).body, { excessFundsAmount: 12, sequences: [{ orderPaymentSummaryId: OPS2, amount: 5 }, { orderPaymentSummaryId: OPS1, amount: 6 }] }, 'the last stops at 6; Order Management places the last 1');
});

// ---------- Finish a refund: what was charged more than the order costs, with no credit memo ----------
function fakeExcess(answers, excess = 15) {
  const calls = [];
  const send = async (method, path, body) => {
    calls.push({ method, path, body });
    const hit = answers.find(([re]) => re.test(`${method} ${path}`));
    if (!hit) throw new Error(`Unexpected call ${method} ${path}`);
    return { status: 200, body: typeof hit[1] === 'function' ? hit[1]({ body }) : hit[1] };
  };
  const facts = { orderSummaryId: OS, accountId: id18('001', 1), currency: 'USD', cards: [], gatewayId: null, money: { missing: 0, excess, flags: excess ? [{ kind: 'excess', amount: excess }] : [] } };
  return { actions: createActions({ send: relayChecked(send), payments: async () => facts }), calls };
}
const EXCESS = { op: 'settle.submit', orderSummaryId: OS, excess: 15, amount: 15, existingCredit: true, confirm: true };

test('Finish a refund sends what was charged too much back with no credit memo', async () => {
  const { actions, calls } = fakeExcess([[/ensure-refunds-async$/, { backgroundOperationId: id18('0Ba', 1) }]]);
  const r = await actions.run(EXCESS);
  assert.deepEqual(calls.map((c) => c.body), [{ excessFundsAmount: 15 }]);
  assert.equal(r.refund.started, true);
  assert.equal(r.amount, 15);
  const pv = await fakeExcess([]).actions.run({ ...EXCESS, op: 'settle.preview', confirm: undefined });
  assert.deepEqual(pv.preview, { amount: 15 });
  const to = fakeExcess([[/ensure-refunds-async$/, {}]]);
  await to.actions.run({ ...EXCESS, where: { refunds: [{ paymentSummaryId: OPS1, amount: 15 }] } });
  assert.deepEqual(to.calls[0].body, { excessFundsAmount: 15, sequences: [{ orderPaymentSummaryId: OPS1, amount: 15 }] });
});

test('charged too much takes no store credit', async () => {
  const { actions, calls } = fakeExcess([]);
  await assert.rejects(actions.run({ ...EXCESS, where: { credits: [{ paymentSummaryId: OPS1, amount: 5, creditType: 'Credit' }] } }), /needs a credit memo/);
  await assert.rejects(actions.run({ ...EXCESS, creditMemoId: CM }), /credit memo or what was charged too much, not both/);
  assert.equal(calls.length, 0);
});

test('more than was charged too much is refused', async () => {
  const { actions, calls } = fakeExcess([], 10);
  await assert.rejects(actions.run(EXCESS), /more than was charged above the total/);
  await assert.rejects(actions.run({ ...EXCESS, amount: 12 }), /more than was charged above the total|excess and the amount/);
  assert.equal(calls.length, 0);
});

test('what was charged too much isn’t refunded again while the first refund is on its way', async () => {
  const { actions, calls } = fakeExcess([[/ensure-refunds-async$/, { backgroundOperationId: id18('0Ba', 1) }]]);
  await actions.run(EXCESS);
  await assert.rejects(actions.run(EXCESS), /already on its way/);
  await assert.rejects(actions.run({ ...EXCESS, op: 'settle.preview', confirm: undefined }), /already on its way/);
  assert.equal(calls.length, 1, 'one refund');
});
