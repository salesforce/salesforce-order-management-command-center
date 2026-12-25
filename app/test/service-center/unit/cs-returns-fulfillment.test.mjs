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
// Returns, exchanges and fulfillment orders (om-actions-returns.js, om-actions-fulfillment.js) through the gate, against a fake
// transport that refuses anything the gate wouldn't permit. Each submit must run its flow's steps in order, bad input must
// fail before anything is sent, the two record writes must keep their one shape, and the area modules must import nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from "../../support/source-view.mjs";
import { createActions, permitted, recordWrite, allowed } from "../../../public/service-center/actions/om-actions.js";
import { relayChecked } from "../../support/apex-source.mjs";
import { fakeOrg } from "../../support/fake-org.mjs";

const id18 = (p, n) => p + String(n).padStart(15 - p.length, '0') + 'AAA';
const OS = id18('1Os', 1), L1 = id18('10u', 1), L2 = id18('10u', 2), RO = id18('0RO', 1), RL1 = id18('0RL', 1), RL2 = id18('0RL', 2), RC = id18('0RL', 9);
const FO = id18('0a3', 1), FL1 = id18('0a4', 1), FL2 = id18('0a4', 2), DG = id18('0ag', 1), LOC = id18('131', 1), LOC2 = id18('131', 2), ACC = id18('001', 1), DM = id18('2Dm', 1);
const WS = id18('0ZE', 1), CART = id18('0a6', 1), CHG = id18('801', 1), CM = id18('50g', 1), NEWFO = id18('0a3', 2);
const BAL = (o = {}) => ({ grandTotalAmount: 24.0, totalAmount: 22.17, totalTaxAmount: 1.83, totalExcessFundsAmount: 0, totalRequiredFundsAmount: 0, ...o });

function fake(answers = [], { policy, reshipFacts = async (ids) => ids.map((id) => ({ id, order: OS, account: ACC, ordered: id === L1 ? 2 : 1, available: 1 })) } = {}) {
  const calls = [];
  const send = async (method, path, body) => {
    assert.ok(permitted(method, path, body), `not permitted: ${method} ${path} ${JSON.stringify(body)}`);
    calls.push({ method, path, body });
    const hit = answers.find(([re]) => re.test(`${method} ${path}`));
    if (!hit) throw new Error(`Unexpected call ${method} ${path}`);
    const a = typeof hit[1] === 'function' ? hit[1]({ method, path, body }) : hit[1];
    return a && typeof a.status === 'number' ? a : { status: 200, body: a };
  };
  return { actions: createActions({ send: relayChecked(send), version: '68.0', policy, reshipFacts, paylinks: { active: async () => false } }), calls };
}
const inv = (outputValues, isSuccess = true, errors = null) => [{ isSuccess, outputValues, errors }];
const route = (calls) => calls.map((c) => `${c.method} ${c.path.replace(/\b[A-Za-z0-9]{3}0{3,}[A-Za-z0-9]*\b/g, ':id')}`);

test('the new calls are on the allowlist, and nothing near them is', () => {
  assert.ok(allowed('POST', `/commerce/order-management/order-summaries/${OS}/actions/preview-return`));
  assert.ok(allowed('POST', `/commerce/order-management/order-summaries/${OS}/actions/submit-return`));
  assert.ok(allowed('POST', '/commerce/returns/return-orders'));
  assert.ok(allowed('POST', `/commerce/returns/return-orders/${RO}/actions/return-items`));
  assert.ok(allowed('POST', '/commerce/fulfillment/fulfillment-orders'));
  assert.ok(allowed('POST', `/commerce/fulfillment/fulfillment-orders/${FO}/actions/cancel-item`));
  assert.ok(allowed('POST', '/actions/standard/previewCartToExchangeOrder') && allowed('POST', '/actions/standard/createInvRsvForCart'));
  assert.ok(!allowed('POST', '/actions/standard/createReturnOrder'), 'the REST resource is used, not the invocable');
  assert.ok(!allowed('POST', `/commerce/fulfillment/fulfillment-orders/${FO}/actions/create-invoice`));
  assert.ok(!allowed('PATCH', `/sobjects/FulfillmentOrder/${FO}`) && !permitted('PATCH', `/sobjects/FulfillmentOrder/${FO}`, { Status: 'Fulfilled' }));
  assert.ok(!permitted('POST', '/sobjects/Account', {}));
  assert.ok(!permitted('DELETE', `/sobjects/ReturnOrder/${RO}`));
});

test('a return order’s status never goes to Closed or Pending Exchange, and only a note can come with it', () => {
  assert.ok(recordWrite('PATCH', `/sobjects/ReturnOrder/${RO}`, { Status: 'Submitted' }));
  assert.ok(recordWrite('PATCH', `/sobjects/ReturnOrder/${RO}`, { Status: 'Canceled' }));
  assert.ok(!recordWrite('PATCH', `/sobjects/ReturnOrder/${RO}`, { Status: 'Closed' }), 'closing runs the org’s refund flow');
  assert.ok(!recordWrite('PATCH', `/sobjects/ReturnOrder/${RO}`, { Status: 'Pending Exchange' }), 'an exchange’s own');
  assert.ok(recordWrite('PATCH', `/sobjects/ReturnOrder/${RO}`, { Status: 'Submitted', Description: 'x' }), 'a note on the end of its description');
  assert.ok(!recordWrite('PATCH', `/sobjects/ReturnOrder/${RO}`, { Status: 'Submitted', ExpectedArrivalDate: '2026-11-01' }));
  assert.ok(!recordWrite('PATCH', `/sobjects/ReturnOrder/${RO}`, {}));
  assert.ok(!recordWrite('PATCH', '/sobjects/ReturnOrder/x', { Status: 'Submitted' }));
  assert.ok(!recordWrite('POST', `/sobjects/ReturnOrder/${RO}`, { Status: 'Submitted' }));
});

test('Return Item previews, then submits, makes a credit memo for its change order and refunds it, as the flow does', async () => {
  const { actions, calls } = fake([[/preview-return$/, { changeBalances: BAL() }], [/submit-return$/, { changeOrderId: CHG, changeBalances: BAL() }],
    [/create-credit-memo$/, { creditMemoId: CM }], [/ensure-refunds-async$/, { backgroundOperationId: 'op1' }]]);
  const base = { orderSummaryId: OS, reason: 'Damaged', shippingReduction: true, lines: [{ id: L1, quantity: 2 }] };
  const p = await actions.run({ op: 'return.preview', ...base });
  assert.deepEqual(calls[0].body, { changeItems: [{ orderItemSummaryId: L1, quantity: 2, reason: 'Damaged', shippingReductionFlag: true }] });
  assert.equal(p.preview.grandTotal, 24);
  await assert.rejects(actions.run({ op: 'return.submit', ...base }), /confirm/);
  const r = await actions.run({ op: 'return.submit', ...base, confirm: true });
  assert.deepEqual(route(calls.slice(1)), ['POST /commerce/order-management/order-summaries/:id/actions/submit-return', 'POST /commerce/order-management/order-summaries/:id/actions/create-credit-memo',
    'POST /commerce/order-management/order-summaries/:id/async-actions/ensure-refunds-async']);
  assert.deepEqual(calls[2].body, { changeOrderIds: [CHG] });
  assert.deepEqual(calls[3].body, { creditMemoId: CM });
  assert.equal(r.creditMemo.id, CM);
  assert.equal(r.refund.started, true);
});

test('a return order previews as a return, then is made Submitted with the expected quantities, reason and reduce-shipping flag', async () => {
  const { actions, calls } = fake([[/preview-return$/, { changeBalances: BAL() }], [/return-orders$/, { returnOrderId: RO }]]);
  const base = { orderSummaryId: OS, reason: 'Wrong Item', changeReason: 'Wrong Item', note: 'Sent the blue one', lines: [{ id: L1, quantity: 1 }, { id: L2, quantity: 3 }] };
  await actions.run({ op: 'rma.preview', ...base });
  assert.equal(calls[0].body.changeItems[1].quantity, 3);
  const r = await actions.run({ op: 'rma.submit', ...base, confirm: true });
  assert.deepEqual(calls[1].body, { orderSummaryId: OS, status: 'Submitted', returnOrderLifeCycleType: 'MANAGED', returnOrderLineItems: [
    { orderItemSummaryId: L1, quantityExpected: 1, reasonForReturn: 'Wrong Item', canReduceShipping: false, reasonForChangeText: 'Sent the blue one' },
    { orderItemSummaryId: L2, quantityExpected: 3, reasonForReturn: 'Wrong Item', canReduceShipping: false, reasonForChangeText: 'Sent the blue one' }] });
  assert.equal(r.returnOrderId, RO);
});

test('receiving counts as the org’s flow does: returned is received minus rejected, and the rejected quantity is cancelled', async () => {
  const { actions, calls } = fake([[/return-items$/, { changeOrderId: CHG }], [/create-credit-memo$/, { creditMemoId: CM }], [/ensure-refunds-async$/, {}]]);
  const base = { returnOrderId: RO, orderSummaryId: OS, reason: 'Damaged', deliveryCharges: [RC],
    lines: [{ id: RL1, orderItemSummaryId: L1, received: 3, rejected: 1, rejectReason: 'Damaged Item' }, { id: RL2, orderItemSummaryId: L2, received: 1 }] };
  const r = await actions.run({ op: 'receive.submit', ...base, confirm: true });
  assert.deepEqual(calls[0].body, { returnOrderItems: [
    { returnOrderLineItemId: RL1, quantityReceived: 3, quantityRejected: 1, quantityReturned: 2, quantityToCancel: 1, reasonForRejection: 'Damaged Item' },
    { returnOrderLineItemId: RL2, quantityReceived: 1, quantityRejected: 0, quantityReturned: 1, quantityToCancel: 0 }], returnOrderItemDeliveryCharges: [{ returnOrderLineItemId: RC }] });
  assert.deepEqual(calls[1].body, { changeOrderIds: [CHG] });
  assert.deepEqual(calls[2].body, { creditMemoId: CM });
  assert.equal(r.changeOrderId, CHG);
  await assert.rejects(actions.run({ op: 'receive.preview', ...base, lines: [{ id: RL1, orderItemSummaryId: L1, received: 1, rejected: 2, rejectReason: 'x' }] }), /more than what was received/);
  await assert.rejects(actions.run({ op: 'receive.preview', ...base, lines: [{ id: RL1, orderItemSummaryId: L1, received: 2, rejected: 1 }] }), /Rejection reason is required/);
});

test('a receive preview falls back to the panel’s estimate when Order Management won’t preview what a return order holds', async () => {
  const { actions } = fake([[/preview-return$/, { status: 400, body: [{ errorCode: 'INVALID', message: 'Quantity is more than available to return' }] }]]);
  const r = await actions.run({ op: 'receive.preview', returnOrderId: RO, orderSummaryId: OS, reason: 'Damaged', lines: [{ id: RL1, orderItemSummaryId: L1, received: 1 }] });
  assert.equal(r.estimate, true);
  assert.equal(r.preview, null);
  const none = await fake().actions.run({ op: 'receive.preview', returnOrderId: RO, orderSummaryId: OS, reason: 'Damaged', lines: [{ id: RL1, orderItemSummaryId: L1, received: 1, rejected: 1, rejectReason: 'Wrong Item' }] });
  assert.equal(none.nothingBack, true, 'all rejected: nothing to preview, nothing sent');
});

const EX = { orderSummaryId: OS, storeId: WS, accountId: ACC, cartId: CART, reason: 'Wrong Item', changeReason: 'Wrong Item', lines: [{ id: L1, quantity: 1 }] };
test('an exchange runs the flow’s steps: pending return order, stock hold, exchange preview, exchange order, return order live', async () => {
  const { actions, calls } = fake([[/return-orders$/, { returnOrderId: RO }], [/createInvRsvForCart$/, inv({})],
    [/previewCartToExchangeOrder$/, inv({ previewCartToExchangeOrderOutput: { changeBalances: BAL({ totalRequiredFundsAmount: 0 }) } })],
    [/submitCartToExchangeOrder$/, inv({ submitCartToExchangeOrderOutput: { exchangeOrderSummaryId: id18('1Os', 2) } })], [/ReturnOrder/, { status: 204, body: null }]]);
  const r = await actions.run({ op: 'exchange.submit', ...EX, confirm: true });
  assert.deepEqual(route(calls), ['POST /commerce/returns/return-orders', 'POST /actions/standard/createInvRsvForCart', 'POST /actions/standard/previewCartToExchangeOrder',
    'POST /actions/standard/submitCartToExchangeOrder', 'PATCH /sobjects/ReturnOrder/:id']);
  assert.equal(calls[0].body.status, 'Pending Exchange');
  assert.deepEqual(calls[2].body.inputs[0], { previewCartToExchangeOrderInput: { exchangeCartId: CART, orderSummaryId: OS, referenceId: RO } });
  assert.equal(calls[3].body.inputs[0].submitCartToExchangeOrderInput.reservationType, 'FULL');
  assert.deepEqual(calls[4].body, { Status: 'Submitted' });
  assert.equal(r.returnOrderLive.ok, true);
  assert.equal(r.exchangeOrderId, id18('1Os', 2));
});

test('an exchange that costs more stops before the exchange order and undoes what it made', async () => {
  const { actions, calls } = fake([[/return-orders$/, { returnOrderId: RO }], [/createInvRsvForCart$/, inv({})],
    [/previewCartToExchangeOrder$/, inv({ previewCartToExchangeOrderOutput: { changeBalances: BAL({ totalRequiredFundsAmount: 12.5 }) } })],
    [/ReturnOrder/, { status: 204, body: null }], [/deleteInvRsvForCart$/, inv({})], [/deleteCart$/, inv({})]]);
  await assert.rejects(actions.run({ op: 'exchange.submit', ...EX, confirm: true }), /cost 12\.50 more.*Take the payment to place the exchange.*return order made for it was cancelled/s);
  assert.deepEqual(route(calls).slice(3), ['PATCH /sobjects/ReturnOrder/:id', 'POST /actions/standard/deleteInvRsvForCart', 'POST /actions/standard/deleteCart']);
  assert.deepEqual(calls[3].body, { Status: 'Canceled' });
  assert.ok(!calls.some((c) => /submitCartToExchangeOrder/.test(c.path)));
});

test('an exchange with an unreadable amount due stops and releases its return and reservation', async () => {
  for (const amount of ['unavailable', '', null, undefined]) {
    const { actions, calls } = fake([[/return-orders$/, { returnOrderId: RO }], [/createInvRsvForCart$/, inv({})],
      [/previewCartToExchangeOrder$/, inv({ previewCartToExchangeOrderOutput: { changeBalances: BAL({ totalRequiredFundsAmount: amount }) } })],
      [/ReturnOrder/, { status: 204, body: null }], [/deleteInvRsvForCart$/, inv({})], [/deleteCart$/, inv({})]]);
    await assert.rejects(actions.run({ op: 'exchange.submit', ...EX, confirm: true }), /said nothing about what it costs.*was cancelled/s);
    assert.deepEqual(route(calls).slice(3), ['PATCH /sobjects/ReturnOrder/:id', 'POST /actions/standard/deleteInvRsvForCart', 'POST /actions/standard/deleteCart']);
  }
});

// ---------- an exchange that costs more takes the payment (om-actions-payments.js), inside its submit ----------
const OPS1 = id18('0bM', 1), PM1 = id18('03O', 1), GW2 = id18('0b0', 2), PA1 = id18('0Xc', 1), LOG1 = id18('0Xt', 1);
const PAY_FACTS = { orderSummaryId: OS, accountId: ACC, currency: 'USD', originalOrderId: null, storeId: WS, gatewayId: id18('0b0', 1),
  cards: [{ paymentSummaryId: OPS1, paymentMethodId: PM1, gatewayId: GW2, label: 'Visa - 4242' }], money: { missing: 0, flags: [] } };
function fakePay(answers) {
  const calls = [];
  const send = async (method, path, body, scope) => {
    assert.ok(permitted(method, path, body), `not permitted: ${method} ${path}`);
    calls.push({ method, path, body, scope });
    const hit = answers.find(([re]) => re.test(`${method} ${path}`));
    if (!hit) throw new Error(`Unexpected call ${method} ${path}`);
    const a = typeof hit[1] === 'function' ? hit[1]({ method, path, body }) : hit[1];
    return a && typeof a.status === 'number' ? a : { status: 200, body: a };
  };
  return { actions: createActions({ send: relayChecked(send), version: '68.0', payments: async () => PAY_FACTS, paylinks: { active: async () => false } }), calls };
}
const HELD = { paymentAuthorization: { id: PA1, status: 'Processed', amount: 20 }, gatewayResponse: { salesforceResultCode: 'Success' }, paymentGatewayLogs: [{ id: LOG1 }], paymentMethod: { id: PM1 } };
const costsMore = (more = [], required = 20) => [[/preview-return$/, { changeBalances: BAL() }], [/return-orders$/, { returnOrderId: RO }], [/createInvRsvForCart$/, inv({})],
  [/previewCartToExchangeOrder$/, inv({ previewCartToExchangeOrderOutput: { changeBalances: BAL({ totalRequiredFundsAmount: required }) } })], ...more,
  [/ReturnOrder/, { status: 204, body: null }], [/deleteInvRsvForCart$/, inv({})], [/deleteCart$/, inv({})], [/reversals$/, { gatewayResponse: { salesforceResultCode: 'Success' } }]];
// The cart as the panel priced it: 44.00, and 24.00 comes back, so the customer was told 20.00. A submit follows a preview.
const PAID = { ...EX, cartTotal: 44, pay: { use: { paymentSummaryId: OPS1 } } };
const previewed = async (actions, b = PAID) => { await actions.run({ op: 'exchange.preview', ...b }); return actions; };

test('an exchange that costs more takes the payment and places the exchange order with it', async () => {
  const { actions, calls } = fakePay(costsMore([[/authorizations$/, HELD], [/submitCartToExchangeOrder$/, inv({ submitCartToExchangeOrderOutput: { exchangeOrderSummaryId: id18('1Os', 2) } })]]));
  await previewed(actions); calls.length = 0;
  const r = await actions.run({ op: 'exchange.submit', ...PAID, confirm: true });
  assert.deepEqual(route(calls), ['POST /commerce/returns/return-orders', 'POST /actions/standard/createInvRsvForCart', 'POST /actions/standard/previewCartToExchangeOrder',
    'POST /commerce/payments/authorizations', 'POST /actions/standard/submitCartToExchangeOrder', 'PATCH /sobjects/ReturnOrder/:id']);
  const hold = calls[3];
  assert.equal(hold.body.amount, 20, 'exactly what the exchange preview says it costs more');
  assert.deepEqual(hold.body.paymentMethod, { id: PM1 });
  assert.equal(hold.body.paymentGatewayId, GW2);
  assert.deepEqual(hold.scope, { orderSummaryId: OS, exchange: { cartId: CART, returnOrderId: RO } });
  assert.deepEqual(calls[4].body.inputs[0].submitCartToExchangeOrderInput.paymentInfoList, [{ paymentAuthorizationId: PA1, paymentMethodId: PM1, lastPaymentGatewayLogId: LOG1 }]);
  assert.deepEqual(calls[5].body, { Status: 'Submitted' });
  assert.deepEqual(r.paid, { amount: 20, on: { label: 'Visa - 4242' } });
});

test('a declined card cancels the return order and keeps the cart for another card', async () => {
  const { actions, calls } = fakePay(costsMore([[/authorizations$/, { gatewayResponse: { salesforceResultCode: 'Decline', gatewayMessage: 'Do not honor' } }]]));
  await previewed(actions); calls.length = 0;
  await assert.rejects(actions.run({ op: 'exchange.submit', ...PAID, confirm: true }), (e) => e.declined === true && /Do not honor/.test(e.message));
  assert.deepEqual(route(calls).slice(3), ['POST /commerce/payments/authorizations', 'PATCH /sobjects/ReturnOrder/:id', 'POST /actions/standard/deleteInvRsvForCart']);
  assert.deepEqual(calls[4].body, { Status: 'Canceled' });
  assert.ok(!calls.some((c) => /deleteCart$|submitCartToExchangeOrder/.test(c.path)), 'the cart stays for another card');
});

test('the exchange order failing releases the hold', async () => {
  const { actions, calls } = fakePay(costsMore([[/authorizations$/, HELD], [/submitCartToExchangeOrder$/, inv({}, false, [{ message: 'boom' }])]]));
  await previewed(actions); calls.length = 0;
  await assert.rejects(actions.run({ op: 'exchange.submit', ...PAID, confirm: true }), /boom.*hold was released.*return order made for it was cancelled/s);
  const rev = calls.find((c) => /reversals$/.test(c.path));
  assert.equal(rev.path, `/commerce/payments/authorizations/${PA1}/reversals`);
  assert.equal(rev.body.amount, 20);
  assert.ok(calls.some((c) => /deleteCart$/.test(c.path)));
});

test('an exchange’s payment is checked before anything is sent', async () => {
  const { actions, calls } = fakePay(costsMore());
  await assert.rejects(actions.run({ op: 'exchange.preview', ...EX, pay: { use: { card: { holder: 'A', number: '4111 1111 1111 1112', cvv: '123', month: 12, year: new Date().getFullYear() + 2 }, billing: { street: '1 Main', city: 'Austin', country: 'US' } } } }), /card number/);
  await assert.rejects(actions.run({ op: 'exchange.preview', ...EX, pay: { use: {} } }), /Choose the card/);
  assert.equal(calls.length, 0);
});

test('an exchange a few cents over (tax rounding) is placed, and the cents come off the exchange order through Adjust', async () => {
  const EXO = id18('1Os', 2), XL = id18('10u', 7);
  const steps = (required, options, adjustResult = { changeBalances: BAL({ grandTotalAmount: 0.01, totalAmount: 0.01, totalTaxAmount: 0 }) }) => fake([[/return-orders$/, { returnOrderId: RO }], [/createInvRsvForCart$/, inv({})],
    [/previewCartToExchangeOrder$/, inv({ previewCartToExchangeOrderOutput: { changeBalances: BAL({ totalRequiredFundsAmount: required }) } })],
    [/submitCartToExchangeOrder$/, inv({ submitCartToExchangeOrderOutput: { exchangeOrderSummaryId: EXO } })], [/ReturnOrder/, { status: 204, body: null }],
    [/deleteInvRsvForCart$/, inv({})], [/deleteCart$/, inv({})], [/adjust-item-(preview|submit)$/, adjustResult]], options);
  const fix = { op: 'rounding.submit', exchangeOrderId: EXO, lineId: XL, amount: 0.01, reason: 'Other', confirm: true };
  let { actions, calls } = steps(0.01);
  await assert.rejects(actions.run(fix), /No matching tax rounding/);
  assert.equal(calls.length, 0);
  const r = await actions.run({ op: 'exchange.submit', ...EX, confirm: true });
  assert.deepEqual([r.exchangeOrderId, r.rounding], [EXO, 0.01]);
  await assert.rejects(actions.run({ ...fix, exchangeOrderId: OS }), /No matching tax rounding/);
  await assert.rejects(actions.run({ ...fix, amount: 0.02 }), /No matching tax rounding/);
  await actions.run({ ...fix, op: 'rounding.preview' });
  const attempts = await Promise.allSettled([actions.run(fix), actions.run(fix)]);
  assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1);
  assert.match(attempts.find((a) => a.status === 'rejected').reason.message, /No matching tax rounding/);
  assert.equal(calls.filter((c) => c.path.endsWith('adjust-item-submit')).length, 1);
  assert.equal(calls.at(-1).path, `/commerce/order-management/order-summaries/${EXO}/actions/adjust-item-submit`);
  assert.deepEqual(calls.at(-1).body.adjustItems, [{ orderItemSummaryId: XL, adjustmentType: 'AmountWithTax', amount: -0.01, reason: 'Other', description: 'Tax rounding on an exchange' }]);
  await assert.rejects(actions.run({ op: 'rounding.submit', exchangeOrderId: EXO, lineId: XL, amount: 0.06, reason: 'Other', confirm: true }), /Only a rounding difference/);
  await assert.rejects(actions.run({ op: 'rounding.submit', exchangeOrderId: EXO, lineId: XL, amount: 0.01, reason: 'Other' }), /confirm/);
  await assert.rejects(actions.run(fix), /No matching tax rounding/);
  let blocked = true;
  ({ actions, calls } = steps(0.01, { policy: async (order) => order === EXO && blocked
    ? { policy: { adjust: { enforce: 'block', maxAmount: 0 } } } : {} }, () => { throw new Error('Connection lost'); }));
  await actions.run({ op: 'exchange.submit', ...EX, confirm: true });
  await assert.rejects(actions.run({ ...fix, orderSummaryId: OS }), /Refused by policy/);
  assert.ok(!calls.some((c) => c.path.includes('adjust-item')));
  blocked = false;
  await assert.rejects(actions.run(fix), /Connection lost/);
  await assert.rejects(actions.run(fix), /No matching tax rounding/);
  assert.equal(calls.filter((c) => c.path.endsWith('adjust-item-submit')).length, 1);
  ({ actions, calls } = steps(0.06));
  await assert.rejects(actions.run({ op: 'exchange.submit', ...EX, confirm: true }), /cost 0\.06 more/);
  assert.ok(!calls.some((c) => /submitCartToExchangeOrder/.test(c.path)), 'more than rounding needs a payment: not placed');
});

test('a placed exchange still has its rounding adjustment when the return status update fails', async () => {
  const exchangeOrderId = id18('1Os', 2);
  const { actions, calls } = fake([
    [/return-orders$/, { returnOrderId: RO }], [/createInvRsvForCart$/, inv({})],
    [/previewCartToExchangeOrder$/, inv({ previewCartToExchangeOrderOutput: { changeBalances: BAL({ totalRequiredFundsAmount: 0.01 }) } })],
    [/submitCartToExchangeOrder$/, inv({ submitCartToExchangeOrderOutput: { exchangeOrderSummaryId: exchangeOrderId } })],
    [/ReturnOrder/, { status: 422, body: [{ message: 'Return still pending' }] }],
    [/adjust-item-submit$/, { changeBalances: BAL() }],
  ]);
  const placed = await actions.run({ op: 'exchange.submit', ...EX, confirm: true });
  assert.equal(placed.exchangeOrderId, exchangeOrderId);
  assert.equal(placed.rounding, 0.01);
  assert.deepEqual(placed.returnOrderLive, { ok: false, error: 'Return still pending' });
  const applyRounding = { op: 'rounding.submit', exchangeOrderId, lineId: L1, amount: 0.01, reason: 'Other', confirm: true };
  await actions.run(applyRounding);
  await assert.rejects(actions.run(applyRounding), /No matching tax rounding/);
  assert.equal(calls.filter((c) => c.path.endsWith('adjust-item-submit')).length, 1);
});

test('an explicit pre-write refusal releases the rounding claim for a corrected submission', async () => {
  const exchangeOrderId = id18('1Os', 2);
  let refused = true;
  const { actions, calls } = fake([
    [/return-orders$/, { returnOrderId: RO }], [/createInvRsvForCart$/, inv({})],
    [/previewCartToExchangeOrder$/, inv({ previewCartToExchangeOrderOutput: { changeBalances: BAL({ totalRequiredFundsAmount: 0.01 }) } })],
    [/submitCartToExchangeOrder$/, inv({ submitCartToExchangeOrderOutput: { exchangeOrderSummaryId: exchangeOrderId } })],
    [/ReturnOrder/, { status: 204, body: null }],
    [/adjust-item-submit$/, () => refused ? { status: 400, body: [{ errorCode: 'BAD_REQUEST', message: 'Choose an eligible line' }] } : { changeBalances: BAL() }],
  ]);
  await actions.run({ op: 'exchange.submit', ...EX, confirm: true });
  const applyRounding = { op: 'rounding.submit', exchangeOrderId, lineId: L1, amount: 0.01, reason: 'Other', confirm: true };
  await assert.rejects(actions.run(applyRounding), /Choose an eligible line/);
  refused = false;
  assert.equal((await actions.run({ ...applyRounding, lineId: L2 })).submitted, true);
  await assert.rejects(actions.run(applyRounding), /No matching tax rounding/);
  assert.equal(calls.filter((c) => c.path.endsWith('adjust-item-submit')).length, 2);
});

test('a swap is one change order: the line down by what’s swapped, the replacement as a new line', async () => {
  const P2 = id18('01t', 2);
  const { actions, calls } = fake([[/preview-change$/, { changeBalances: BAL({ grandTotalAmount: 0 }) }], [/submit-change$/, { changeOrderId: CHG, changeBalances: BAL({ grandTotalAmount: 0, totalExcessFundsAmount: 0 }) }]]);
  const b = { orderSummaryId: OS, reason: 'Wrong Item', line: { id: L1, quantity: 2, from: 3, unitPrice: 24 }, add: { productId: P2, name: 'Chai 12 Pack', groupId: DG, quantity: 2, unitPrice: 24 } };
  await actions.run({ op: 'swap.preview', ...b });
  assert.deepEqual(calls[0].body.orderItemSummaries.map((x) => [x.changeType, x.orderItemSummary.Quantity, x.orderItemSummary.TotalLineAmount]), [['Update', 1, 24], ['New', 2, 48]]);
  const r = await actions.run({ op: 'swap.submit', ...b, confirm: true });
  assert.deepEqual(route(calls), ['POST /commerce/order-management/order-summaries/:id/actions/preview-change', 'POST /commerce/order-management/order-summaries/:id/actions/submit-change']);
  assert.deepEqual([r.changeOrderId, r.due, r.refund], [CHG, 0, null]);
  await assert.rejects(actions.run({ op: 'swap.preview', ...b, line: { ...b.line, quantity: 4 } }), /no more than is on the line/);
  const all = await actions.run({ op: 'swap.preview', ...b, line: { ...b.line, quantity: 3 } });
  assert.ok(all.preview);
  assert.equal(calls.at(-1).body.orderItemSummaries[0].orderItemSummary.Quantity, 0, 'all of it: the line goes to 0');
});

test('a swap takes the item’s tax and discount down with it, and the replacement brings its own on its new line', async () => {
  const P2 = id18('01t', 2), T1 = id18('0ai', 1), T2 = id18('0ai', 2), A1 = id18('0ah', 1);
  const { actions, calls } = fake([[/preview-change$/, { changeBalances: BAL() }]]);
  await actions.run({ op: 'swap.preview', orderSummaryId: OS, reason: 'Wrong Item', line: { id: L1, quantity: 1, from: 2, unitPrice: 24 },
    taxes: [{ id: T1, amount: 1.98 }, { id: T2, amount: -0.17 }], adjustments: [{ id: A1, amount: 2 }],
    add: { productId: P2, name: 'Chai 12 Pack', groupId: DG, quantity: 1, unitPrice: 30, lineAmount: 30, tax: { name: 'Sales tax', amount: 2.23 }, adjustments: [{ name: 'Fall sale', amount: 3 }] } });
  const body = calls[0].body, ref = body.orderItemSummaries.find((x) => x.changeType === 'New').referenceId;
  assert.deepEqual(body.orderItemTaxLineItemSummaries.map((x) => [x.changeType, x.orderItemTaxLineItemSummary.Id ?? x.orderItemTaxLineItemSummary.OrderItemSummaryId, x.orderItemTaxLineItemSummary.Amount]),
    [['Update', T1, 1.98], ['Update', T2, -0.17], ['New', `@{${ref}}`, 2.23]], 'a discount’s own tax line is negative, and stays so');
  assert.deepEqual(body.orderItemAdjustmentLineSummaries.map((x) => [x.changeType, x.orderItemAdjustmentLineSummary.Id ?? x.orderItemAdjustmentLineSummary.OrderItemSummaryId, x.orderItemAdjustmentLineSummary.Amount]),
    [['Update', A1, -2], ['New', `@{${ref}}`, -3]]);
  await assert.rejects(actions.run({ op: 'swap.preview', orderSummaryId: OS, reason: 'Other', line: { id: L1, quantity: 1, from: 2, unitPrice: 24 },
    add: { productId: P2, name: 'Chai', groupId: DG, quantity: 1, unitPrice: 30, adjustments: [{ name: 'Off', amount: 0 }] } }), /discount is an amount above 0/);
  await assert.rejects(actions.run({ op: 'swap.preview', orderSummaryId: OS, reason: 'Other', line: { id: L1, quantity: 1, from: 2, unitPrice: 24 },
    add: { productId: P2, name: 'Chai', groupId: DG, quantity: 1, unitPrice: 30, adjustments: { name: 'Off', amount: 1 } } }), /list of 10 at most/);
});

test('a swap at the store’s price takes the store’s tax: the item’s tax lines, and the replacement’s on its new line', async () => {
  const P2 = id18('01t', 2), T1 = id18('0ai', 1);
  const { actions, calls } = fake([[/preview-change$/, { changeBalances: BAL({ grandTotalAmount: 0 }) }]]);
  const b = { orderSummaryId: OS, reason: 'Wrong Item', line: { id: L1, quantity: 2, from: 3, unitPrice: 24 }, add: { productId: P2, name: 'Chai 12 Pack', groupId: DG, quantity: 2, unitPrice: 22, tax: { amount: 3.63 } },
    taxes: [{ id: T1, amount: 1.98 }] };
  await actions.run({ op: 'swap.preview', ...b });
  assert.deepEqual(calls[0].body.orderItemTaxLineItemSummaries.map((x) => [x.changeType, x.orderItemTaxLineItemSummary.Id ?? x.orderItemTaxLineItemSummary.OrderItemSummaryId, x.orderItemTaxLineItemSummary.Amount]),
    [['Update', T1, 1.98], ['New', '@{new1}', 3.63]]);
  await assert.rejects(actions.run({ op: 'swap.preview', ...b, newTaxes: [{ lineId: L2, amount: 1 }] }), /only on the item it swaps/);
  await actions.run({ op: 'swap.preview', ...b, taxes: undefined, newTaxes: [{ lineId: L1, amount: 1 }] });
  assert.equal(calls.at(-1).body.orderItemTaxLineItemSummaries[0].orderItemTaxLineItemSummary.OrderItemSummaryId, L1, 'a new tax line on the item it swaps');
});

test('a change order changes taxes, adjustments and delivery groups, and a new ship-to gets new lines of its own', async () => {
  const { actions, calls } = fake([[/preview-change$/, { changeBalances: BAL() }]]);
  const T1 = id18('0ai', 1), A1 = id18('0ah', 1), M1 = id18('2Dm', 1), P2 = id18('01t', 2);
  await actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other',
    lines: [{ id: L1, quantity: 1, unitPrice: 24 }], add: [{ productId: P2, name: 'Chai', newGroup: 'g1', quantity: 1, unitPrice: 24 }],
    newGroups: [{ ref: 'g1', methodId: M1, address: { name: 'Avery Chen', street: '1 Main', city: 'Austin', state: 'TX', postalCode: '78701', country: 'US' } }],
    taxes: [{ id: T1, amount: 0, rate: 0 }], newTaxes: [{ lineId: L1, name: 'City tax', rate: 1, amount: 0.24, date: '2026-10-14' }],
    adjustments: [{ id: A1, amount: 3 }], newAdjustments: [{ lineId: L2, name: 'Goodwill', amount: 2, note: 'Late' }] });
  const b = calls[0].body;
  assert.equal(b.orderItemSummaries[1].orderItemSummary.OrderDeliveryGroupSummaryId, '@{grp1}', 'a new group is named @{ref}');
  assert.deepEqual(b.orderDeliveryGroupSummaries.map((g) => [g.changeType, g.referenceId ?? null]), [['New', 'grp1']]);
  assert.deepEqual(b.orderItemTaxLineItemSummaries.map((t) => [t.changeType, t.orderItemTaxLineItemSummary.Amount, t.orderItemTaxLineItemSummary.Rate]), [['Update', 0, 0], ['New', 0.24, 1]]);
  assert.deepEqual(b.orderItemAdjustmentLineSummaries.map((a) => [a.changeType, a.orderItemAdjustmentLineSummary.Amount]), [['Update', -3], ['New', -2]], 'discounts go as negative amounts');
  await assert.rejects(actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1, unitPrice: 24 }],
    newGroups: [{ ref: 'g1', methodId: M1, address: { name: 'A', street: '1 Main', city: 'Austin', country: 'US' } }] }), /needs at least one product going to it/);
  await assert.rejects(actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', newTaxes: [{ lineId: L1, name: 'Tax', type: 'Made up', amount: 1 }] }), /Estimated or Actual/);
  await assert.rejects(actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', newAdjustments: [{ lineId: L1, name: 'Free', amount: 0 }] }), /amount above 0/);
});

const FOL = { fulfillmentOrderId: FO, orderSummaryId: OS, reason: 'Customer changed mind', lines: [{ id: FL1, orderItemSummaryId: L1, quantity: 1 }, { id: FL2, orderItemSummaryId: L1, quantity: 2 }] };
test('cancelling what a warehouse holds releases it from the fulfillment order, then cancels it on the order and refunds', async () => {
  const { actions, calls } = fake([[/cancel-item$/, {}], [/submit-cancel$/, { changeOrderId: CHG, changeBalances: BAL({ totalExcessFundsAmount: 24 }) }], [/ensure-refunds-async$/, {}]]);
  const p = await actions.run({ op: 'focancel.preview', ...FOL });
  assert.equal(p.estimate, true);
  assert.equal(calls.length, 0, 'the preview is the panel’s own: nothing is sent');
  const r = await actions.run({ op: 'focancel.submit', ...FOL, confirm: true });
  assert.deepEqual(calls[0].body, { fulfillmentOrderLineItemsToCancel: [{ fulfillmentOrderLineItemId: FL1, quantity: 1 }, { fulfillmentOrderLineItemId: FL2, quantity: 2 }] });
  assert.deepEqual(calls[1].body.changeItems, [{ orderItemSummaryId: L1, quantity: 3, reason: 'Customer changed mind', shippingReductionFlag: false }], 'one order line, its quantities added up');
  assert.equal(r.cancelled, true);
  assert.equal(r.refund.started, true);
});

test('when the order refuses the cancel after the warehouse let go, the result says what to do', async () => {
  const { actions } = fake([[/cancel-item$/, {}], [/submit-cancel$/, { status: 400, body: [{ message: 'Not available to cancel' }] }]]);
  const r = await actions.run({ op: 'focancel.submit', ...FOL, confirm: true });
  assert.equal(r.released, true);
  assert.equal(r.cancelled, false);
  assert.match(r.error, /Not available to cancel.*Cancel them from the order/s);
});

test('moving releases the items, then makes a fulfillment order at the new location; the same location is refused', async () => {
  const { actions, calls } = fake([[/cancel-item$/, {}], [/fulfillment-orders$/, { fulfillmentOrderIds: [NEWFO] }]]);
  const base = { ...FOL, orderDeliveryGroupSummaryId: DG, fromLocationId: LOC, locationId: LOC2, locationType: 'Warehouse' };
  await assert.rejects(actions.run({ op: 'fomove.preview', ...base, locationId: LOC }), /already there/);
  const r = await actions.run({ op: 'fomove.submit', ...base, confirm: true });
  assert.deepEqual(calls[1].body, { orderSummaryId: OS, orderDeliveryGroupSummaryId: DG, fulfillmentGroups: [{ fulfilledFromLocationId: LOC2, fulfillmentType: 'Warehouse', orderItemSummaries: [{ orderItemSummaryId: L1, quantity: 3 }] }] });
  assert.deepEqual(r.fulfillmentOrderIds, [NEWFO]);
});

test('moving items to two locations makes a fulfillment order at each, in one call; none may stay where it is', async () => {
  const { actions, calls } = fake([[/cancel-item$/, {}], [/fulfillment-orders$/, { fulfillmentOrderIds: [NEWFO, id18('0a3', 3)] }]]);
  const base = { fulfillmentOrderId: FO, orderSummaryId: OS, orderDeliveryGroupSummaryId: DG, fromLocationId: LOC, locationId: LOC2, locationType: 'Warehouse',
    lines: [{ id: FL1, orderItemSummaryId: L1, quantity: 1 }, { id: FL2, orderItemSummaryId: L2, quantity: 2, locationId: id18('131', 3), locationType: 'Retail Store' }] };
  await assert.rejects(actions.run({ op: 'fomove.preview', ...base, lines: [base.lines[0], { ...base.lines[1], locationId: LOC }] }), /already there/);
  assert.equal(calls.length, 0);
  const r = await actions.run({ op: 'fomove.submit', ...base, confirm: true });
  assert.deepEqual(route(calls), ['POST /commerce/fulfillment/fulfillment-orders/:id/actions/cancel-item', 'POST /commerce/fulfillment/fulfillment-orders']);
  assert.deepEqual(calls[1].body.fulfillmentGroups, [
    { fulfilledFromLocationId: LOC2, fulfillmentType: 'Warehouse', orderItemSummaries: [{ orderItemSummaryId: L1, quantity: 1 }] },
    { fulfilledFromLocationId: id18('131', 3), fulfillmentType: 'Retail Store', orderItemSummaries: [{ orderItemSummaryId: L2, quantity: 2 }] }]);
  assert.deepEqual(r.fulfillmentOrderIds, [NEWFO, id18('0a3', 3)]);
});

test('a fulfillment order where routing didn’t make one', async () => {
  const { actions, calls } = fake([[/fulfillment-orders$/, { fulfillmentOrderIds: [NEWFO] }]]);
  const r = await actions.run({ op: 'focreate.submit', orderSummaryId: OS, orderDeliveryGroupSummaryId: DG, locationId: LOC, locationType: 'Retail Store', lines: [{ id: L2, quantity: 1 }], confirm: true });
  assert.deepEqual(calls[0].body.fulfillmentGroups[0], { fulfilledFromLocationId: LOC, fulfillmentType: 'Retail Store', orderItemSummaries: [{ orderItemSummaryId: L2, quantity: 1 }] });
  assert.equal(r.created, true);
});

test('Fulfil sends each item from its own location: one fulfillment group per location, in one call', async () => {
  const { actions, calls } = fake([[/fulfillment-orders$/, { fulfillmentOrderIds: [NEWFO, id18('0a3', 3)] }]]);
  const base = { orderSummaryId: OS, orderDeliveryGroupSummaryId: DG, locationId: '', locationType: '' };
  const lines = [{ id: L1, quantity: 2, locationId: LOC, locationType: 'Warehouse' }, { id: L2, quantity: 1, locationId: LOC2, locationType: 'Retail Store' }];
  await assert.rejects(actions.run({ op: 'focreate.preview', ...base, lines: [lines[0], { id: L2, quantity: 1 }] }), /location/i, 'a line with no location of its own needs the request’s');
  await assert.rejects(actions.run({ op: 'focreate.preview', ...base, lines: [lines[0], { ...lines[1], locationId: LOC }] }), /two location types/);
  const r = await actions.run({ op: 'focreate.submit', ...base, lines, confirm: true });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, { orderSummaryId: OS, orderDeliveryGroupSummaryId: DG, fulfillmentGroups: [
    { fulfilledFromLocationId: LOC, fulfillmentType: 'Warehouse', orderItemSummaries: [{ orderItemSummaryId: L1, quantity: 2 }] },
    { fulfilledFromLocationId: LOC2, fulfillmentType: 'Retail Store', orderItemSummaries: [{ orderItemSummaryId: L2, quantity: 1 }] }] });
  assert.deepEqual(r.fulfillmentOrderIds, [NEWFO, id18('0a3', 3)]);
});

const RS = { orderSummaryId: OS, accountId: ACC, deliveryMethodId: DM, locationId: LOC, locationType: 'Warehouse', email: 'avery@example.com',
  address: { name: 'Avery Chen', street: '1408 Barton Springs Rd', city: 'Austin', state: 'TX', postalCode: '78704', country: 'US' }, lines: [{ id: L1, quantity: 1, ordered: 2 }] };
test('a reship is one all-or-nothing request: a Draft reship fulfillment order, its $0 lines, then Allocated', async () => {
  const { actions, calls } = fake([[/composite$/, { compositeResponse: [{ referenceId: 'fo', httpStatusCode: 201, body: { id: NEWFO } }, { referenceId: 'l1', httpStatusCode: 201, body: { id: id18('0a4', 9) } },
    { referenceId: 'alloc', httpStatusCode: 204, body: null }] }]]);
  const r = await actions.run({ op: 'reship.submit', ...RS, confirm: true });
  const [fo, line, alloc] = calls[0].body.compositeRequest;
  assert.equal(calls[0].body.allOrNone, true);
  assert.deepEqual(fo, { method: 'POST', url: '/services/data/v68.0/sobjects/FulfillmentOrder', referenceId: 'fo', body: { AccountId: ACC, OrderSummaryId: OS, DeliveryMethodId: DM, FulfilledFromLocationId: LOC,
    Type: 'Warehouse', Status: 'Draft', IsReship: true, FulfilledToName: 'Avery Chen', FulfilledToStreet: '1408 Barton Springs Rd', FulfilledToCity: 'Austin', FulfilledToState: 'TX', FulfilledToPostalCode: '78704',
    FulfilledToCountry: 'US', FulfilledToEmailAddress: 'avery@example.com' } });
  assert.deepEqual(line.body, { FulfillmentOrderId: '@{fo.id}', OrderItemSummaryId: L1, OriginalQuantity: 2, Quantity: 1, TotalLineAmount: 0, Type: 'Order Product', TypeCode: 'Product' });
  assert.deepEqual(alloc, { method: 'PATCH', url: '/services/data/v68.0/sobjects/FulfillmentOrder/@{fo.id}', referenceId: 'alloc', body: { Status: 'Allocated' } });
  assert.equal(r.fulfillmentOrderId, NEWFO);
  await assert.rejects(actions.run({ op: 'reship.preview', ...RS, lines: [{ id: L1, quantity: 3, ordered: 2 }] }), /more than was ordered/);
});

test('the reship shape refuses any other field, value or step', async () => {
  const { actions, calls } = fake([[/composite$/, { compositeResponse: [] }]]);
  await actions.run({ op: 'reship.submit', ...RS, confirm: true });
  const good = calls[0].body, copy = () => structuredClone(good);
  assert.ok(recordWrite('POST', '/composite', good));
  const bad = [
    (b) => { b.allOrNone = false; }, (b) => { b.compositeRequest[0].body.Status = 'Fulfilled'; }, (b) => { b.compositeRequest[0].body.IsReship = false; },
    (b) => { b.compositeRequest[0].body.InvoiceId = id18('3tt', 1); }, (b) => { b.compositeRequest[1].body.TotalLineAmount = 10; }, (b) => { b.compositeRequest[1].body.UnitPrice = 1; },
    (b) => { b.compositeRequest[1].url = '/services/data/v68.0/sobjects/Account'; }, (b) => { b.compositeRequest.at(-1).body.Status = 'Fulfilled'; },
    (b) => { b.compositeRequest.splice(1, 1); }, (b) => { b.compositeRequest.push({ method: 'DELETE', url: '/services/data/v68.0/sobjects/Account/x', referenceId: 'z' }); },
    (b) => { b.compositeRequest[0].method = 'PATCH'; }, (b) => { b.extra = 1; }];
  for (const f of bad) { const b = copy(); f(b); assert.ok(!recordWrite('POST', '/composite', b), f.toString()); }
});

test('a reship from two locations is one request: a reship from each, the second as fo_2, l1_2, alloc_2', async () => {
  const LOC3 = id18('131', 3), FO2 = id18('0a3', 3);
  const { actions, calls } = fake([[/composite$/, { compositeResponse: [{ referenceId: 'fo', httpStatusCode: 201, body: { id: NEWFO } }, { referenceId: 'l1', httpStatusCode: 201, body: { id: id18('0a4', 8) } },
    { referenceId: 'alloc', httpStatusCode: 204, body: null }, { referenceId: 'fo_2', httpStatusCode: 201, body: { id: FO2 } }, { referenceId: 'l1_2', httpStatusCode: 201, body: { id: id18('0a4', 9) } },
    { referenceId: 'alloc_2', httpStatusCode: 204, body: null }] }]]);
  const lines = [{ id: L1, quantity: 1, ordered: 2 }, { id: L2, quantity: 1, ordered: 1, locationId: LOC3, locationType: 'Retail Store' }];
  const r = await actions.run({ op: 'reship.submit', ...RS, lines, confirm: true });
  const steps = calls[0].body.compositeRequest;
  assert.deepEqual(steps.map((x) => `${x.method} ${x.referenceId}`), ['POST fo', 'POST l1', 'PATCH alloc', 'POST fo_2', 'POST l1_2', 'PATCH alloc_2']);
  assert.deepEqual([steps[0].body.FulfilledFromLocationId, steps[0].body.Type, steps[3].body.FulfilledFromLocationId, steps[3].body.Type], [LOC, 'Warehouse', LOC3, 'Retail Store']);
  const { FulfilledFromLocationId: _a, Type: _b, ...one } = steps[0].body, { FulfilledFromLocationId: _c, Type: _d, ...two } = steps[3].body;
  assert.deepEqual(two, one, 'the same reship, split by location');
  assert.deepEqual([steps[4].body.FulfillmentOrderId, steps[4].body.OrderItemSummaryId, steps[5].url], ['@{fo_2.id}', L2, '/services/data/v68.0/sobjects/FulfillmentOrder/@{fo_2.id}']);
  assert.deepEqual([r.fulfillmentOrderId, r.fulfillmentOrderIds], [NEWFO, [NEWFO, FO2]]);
  // The shape holds the blocks to one reship: anything else between them is refused.
  const good = calls[0].body, copy = () => structuredClone(good);
  assert.ok(recordWrite('POST', '/composite', good));
  const bad = [
    (b) => { b.compositeRequest[3].body.FulfilledToCity = 'Dallas'; }, (b) => { b.compositeRequest[3].body.OrderSummaryId = id18('1Os', 2); },
    (b) => { b.compositeRequest[3].body.FulfilledFromLocationId = LOC; }, (b) => { b.compositeRequest[3].referenceId = 'fo_3'; },
    (b) => { b.compositeRequest[4].body.FulfillmentOrderId = '@{fo.id}'; }, (b) => { b.compositeRequest[4].referenceId = 'l2'; },
    (b) => { b.compositeRequest[5].url = '/services/data/v68.0/sobjects/FulfillmentOrder/@{fo.id}'; }, (b) => { b.compositeRequest.pop(); },
    (b) => { b.compositeRequest.splice(4, 1); }, (b) => { b.compositeRequest[3].body.Status = 'Allocated'; }];
  for (const f of bad) { const b = copy(); f(b); assert.ok(!recordWrite('POST', '/composite', b), f.toString()); }
  const many = copy(), line = many.compositeRequest[4];
  many.compositeRequest.splice(4, 1, ...Array.from({ length: 100 }, (_, i) => ({ ...structuredClone(line), referenceId: `l${i + 1}_2` })));
  assert.ok(!recordWrite('POST', '/composite', many), 'at most 100 lines in all');
});

test('a reship sends one order line from one location', async () => {
  const { actions, calls } = fake([[/composite$/, { compositeResponse: [] }]]);
  await assert.rejects(actions.run({ op: 'reship.preview', ...RS, lines: [{ id: L1, quantity: 1, ordered: 2 }, { id: L1, quantity: 1, ordered: 2, locationId: LOC2, locationType: 'Warehouse' }] }), /same line appears twice/);
  await assert.rejects(actions.run({ op: 'reship.preview', ...RS, lines: [...RS.lines, { id: L2, quantity: 1, locationId: LOC, locationType: 'Retail Store' }] }), /One location can’t have two location types/);
  assert.equal(calls.length, 0);
});

test('reship checks fresh ownership and available quantity before preview and submit', async () => {
  let row = { Id: L1, OrderSummaryId: OS, OrderSummary: { AccountId: ACC }, QuantityOrdered: 2, QuantityAvailableToReship: 1 };
  const { core, soql } = fakeOrg({ queries: [[/FROM OrderItemSummary WHERE Id IN/, () => [row]]] });
  for (const ids of [null, [], ['bad-id']]) await assert.rejects(core.reshipFacts(ids), { code: 400 });
  assert.deepEqual(soql(), [], 'invalid line sets never query Salesforce');
  const { actions, calls } = fake([], { reshipFacts: core.reshipFacts });
  await actions.run({ op: 'reship.preview', ...RS });
  row = { ...row, QuantityAvailableToReship: 0 };
  await assert.rejects(actions.run({ op: 'reship.submit', ...RS, confirm: true }), { code: 409, message: /available to reship/ });
  row = { ...row, OrderSummary: { AccountId: id18('001', 2) }, QuantityAvailableToReship: 1 };
  await assert.rejects(actions.run({ op: 'reship.submit', ...RS, confirm: true }), { code: 409, message: /order and customer/ });
  row = { ...row, OrderSummary: { AccountId: ACC }, QuantityAvailableToReship: null };
  await assert.rejects(actions.run({ op: 'reship.submit', ...RS, confirm: true }), { code: 503 });
  assert.equal(soql().length, 4);
  assert.deepEqual(calls, []);
});

test('a composite step that fails is the answer, and the reship reports it', async () => {
  const { actions } = fake([[/composite$/, { compositeResponse: [{ referenceId: 'fo', httpStatusCode: 400, body: [{ errorCode: 'REQUIRED_FIELD_MISSING', message: 'Required fields are missing: [Type]' }] },
    { referenceId: 'l1', httpStatusCode: 400, body: [{ errorCode: 'PROCESSING_HALTED', message: 'The transaction was rolled back since another operation in the same transaction failed.' }] }] }]]);
  await assert.rejects(actions.run({ op: 'reship.submit', ...RS, confirm: true }), (e) => e.code === 422 && /Required fields are missing/.test(e.message) && !/rolled back/.test(e.message));
});

// Mark fulfilled: the fulfillment order read, its shipment and the shipment's items, then Fulfilled; or Fulfilled alone.
const P1 = id18('01t', 1), SH = id18('0OB', 1);
const FF = { fulfillmentOrderId: FO, orderSummaryId: OS, lines: [{ id: FL1, orderItemSummaryId: L1, productId: P1, quantity: 2 }, { id: FL2, orderItemSummaryId: L2, quantity: 1 }],
  shipment: { trackingNumber: '1Z999AA10123456784', carrier: 'UPS', trackingUrl: 'https://www.ups.com/track?tracknum=1Z999AA10123456784', expectedDelivery: '2026-11-03' } };
const FF_DONE = { compositeResponse: [{ referenceId: 'fo', httpStatusCode: 200, body: {} }, { referenceId: 'ship', httpStatusCode: 201, body: { id: SH } },
  { referenceId: 'i1', httpStatusCode: 201, body: { id: id18('0OC', 1) } }, { referenceId: 'i2', httpStatusCode: 201, body: { id: id18('0OC', 2) } }, { referenceId: 'done', httpStatusCode: 204, body: null }] };
const V = '/services/data/v68.0/sobjects';
test('Mark fulfilled is one all-or-nothing request: the fulfillment order read, its shipment and items, then Fulfilled', async () => {
  const { actions, calls } = fake([[/composite$/, FF_DONE]]);
  assert.deepEqual(await actions.run({ op: 'fofulfil.preview', ...FF }), { op: 'fofulfil.preview', preview: null, estimate: true });
  assert.equal(calls.length, 0, 'the preview is the panel’s own');
  await assert.rejects(actions.run({ op: 'fofulfil.submit', ...FF }), /confirm/);
  const r = await actions.run({ op: 'fofulfil.submit', ...FF, confirm: true });
  assert.deepEqual(r, { op: 'fofulfil.submit', submitted: true, shipmentId: SH });
  const [read, ship, i1, i2, done] = calls[0].body.compositeRequest;
  assert.equal(calls[0].body.allOrNone, true);
  assert.deepEqual(read, { method: 'GET', url: `${V}/FulfillmentOrder/${FO}?fields=OrderSummaryId,FulfilledFromLocationId,DeliveryMethodId,FulfilledToName,FulfilledToStreet,FulfilledToCity,FulfilledToState,FulfilledToPostalCode,FulfilledToCountry`, referenceId: 'fo' });
  // The ship-to, order, location and delivery method are the org's to copy from the fulfillment order: none is in the request.
  assert.deepEqual(ship, { method: 'POST', url: `${V}/Shipment`, referenceId: 'ship', body: { FulfillmentOrderId: FO, Status: 'Shipped', OrderSummaryId: '@{fo.OrderSummaryId}', SourceLocationId: '@{fo.FulfilledFromLocationId}',
    DeliveryMethodId: '@{fo.DeliveryMethodId}', ShipToName: '@{fo.FulfilledToName}', ShipToStreet: '@{fo.FulfilledToStreet}', ShipToCity: '@{fo.FulfilledToCity}', ShipToState: '@{fo.FulfilledToState}',
    ShipToPostalCode: '@{fo.FulfilledToPostalCode}', ShipToCountry: '@{fo.FulfilledToCountry}', TrackingNumber: '1Z999AA10123456784', Provider: 'UPS',
    TrackingUrl: 'https://www.ups.com/track?tracknum=1Z999AA10123456784', ExpectedDeliveryDate: '2026-11-03T12:00:00.000Z' } });
  assert.deepEqual(i1.body, { ShipmentId: '@{ship.id}', FulfillmentOrderLineItemId: FL1, OrderItemSummaryId: L1, Product2Id: P1, Quantity: 2 });
  assert.deepEqual(i2.body, { ShipmentId: '@{ship.id}', FulfillmentOrderLineItemId: FL2, OrderItemSummaryId: L2, Quantity: 1 });
  assert.deepEqual(done, { method: 'PATCH', url: `${V}/FulfillmentOrder/${FO}`, referenceId: 'done', body: { Status: 'Fulfilled' } });
  assert.ok(!JSON.stringify(calls[0].body).match(/Austin|Barton/), 'no address in it');
});

test('Mark fulfilled surfaces the relay’s transaction error with or without a shipment', async () => {
  for (const [shipment, referenceId] of [[FF.shipment, 'ship'], [null, 'done']]) {
    const failure = { referenceId, httpStatusCode: 400, body: [{ errorCode: 'ACTION_FAILED', message: 'The fulfillment was rejected' }] };
    const { actions, calls } = fake([[/composite$/, { compositeResponse: [failure] }]]);
    await assert.rejects(actions.run({ op: 'fofulfil.submit', ...FF, shipment, confirm: true }),
      (error) => error.code === 422 && /The fulfillment was rejected/.test(error.message));
    assert.equal(calls.length, 1);
  }
});

test('Mark fulfilled without a shipment sends Fulfilled alone, and its details are only what the agent typed', async () => {
  const { actions, calls } = fake([[/composite$/, { compositeResponse: [{ referenceId: 'done', httpStatusCode: 204, body: null }] }]]);
  const r = await actions.run({ op: 'fofulfil.submit', ...FF, shipment: null, confirm: true });
  assert.deepEqual(r.shipmentId, null);
  assert.deepEqual(calls[0].body, { allOrNone: true, compositeRequest: [{ method: 'PATCH', url: `${V}/FulfillmentOrder/${FO}`, referenceId: 'done', body: { Status: 'Fulfilled' } }] });
  // A shipment with nothing typed in is still a shipment: Shipped, from the fulfillment order.
  await actions.run({ op: 'fofulfil.submit', ...FF, shipment: {}, confirm: true });
  assert.deepEqual(Object.keys(calls[1].body.compositeRequest[1].body).filter((k) => !/^(ShipTo|Source|Delivery|OrderSummary)/.test(k)), ['FulfillmentOrderId', 'Status']);
  for (const [s, re] of [[{ trackingUrl: 'javascript:alert(1)' }, /tracking link/], [{ trackingUrl: 'ups.com/track' }, /tracking link/],
    [{ trackingUrl: 'http://www.ups.com/track' }, /tracking link/], [{ trackingUrl: 'https://tracking.example.test/parcel' }, /tracking link/], [{ expectedDelivery: '2026-02-30' }, /delivery date/],
    [{ expectedDelivery: 'next week' }, /delivery date/], [{ carrier: 'UPS; DROP' }, /carrier/], [{ trackingNumber: 'x'.repeat(256) }, /too long/], ['UPS', /shipment/]])
    await assert.rejects(actions.run({ op: 'fofulfil.preview', ...FF, shipment: s }), re, JSON.stringify(s));
  await assert.rejects(actions.run({ op: 'fofulfil.preview', ...FF, lines: [] }), /at least one line/);
  await assert.rejects(actions.run({ op: 'fofulfil.preview', ...FF, lines: [FF.lines[0], FF.lines[0]] }), /appears twice/);
  await assert.rejects(actions.run({ op: 'fofulfil.preview', ...FF, lines: [{ ...FF.lines[0], quantity: 0 }] }), /whole number/);
  assert.equal(calls.length, 2);
});

test('the Mark fulfilled shape refuses any other field, value or step', async () => {
  const { actions, calls } = fake([[/composite$/, FF_DONE]]);
  await actions.run({ op: 'fofulfil.submit', ...FF, confirm: true });
  const good = calls[0].body, copy = () => structuredClone(good);
  assert.ok(recordWrite('POST', '/composite', good));
  assert.ok(recordWrite('POST', '/composite', { allOrNone: true, compositeRequest: [good.compositeRequest.at(-1)] }), 'Fulfilled alone');
  const bad = [
    (b) => { b.allOrNone = false; }, (b) => { b.compositeRequest.at(-1).body.Status = 'Shipped'; }, (b) => { b.compositeRequest.at(-1).body.Type = 'Warehouse'; },
    (b) => { b.compositeRequest.at(-1).url = `${V}/FulfillmentOrder/${NEWFO}`; }, (b) => { b.compositeRequest[0].url += ',FulfilledToPhone'; },
    (b) => { b.compositeRequest[0].body = {}; }, (b) => { b.compositeRequest[0].method = 'PATCH'; },
    (b) => { b.compositeRequest[1].body.ShipToStreet = '1408 Barton Springs Rd'; }, (b) => { b.compositeRequest[1].body.OrderSummaryId = OS; },
    (b) => { b.compositeRequest[1].body.FulfillmentOrderId = NEWFO; }, (b) => { b.compositeRequest[1].body.Status = 'Delivered'; },
    (b) => { b.compositeRequest[1].body.ActualDeliveryDate = '2026-11-03T12:00:00.000Z'; }, (b) => { b.compositeRequest[1].body.TrackingUrl = 'javascript:alert(1)'; },
    (b) => { b.compositeRequest[1].body.ExpectedDeliveryDate = '2026-11-03'; }, (b) => { b.compositeRequest[2].body.ShipmentId = SH; },
    (b) => { b.compositeRequest[2].body.Quantity = 0; }, (b) => { b.compositeRequest[2].body.ReturnOrderLineItemId = RL1; }, (b) => { b.compositeRequest[3].referenceId = 'i3'; },
    (b) => { b.compositeRequest[3].body.FulfillmentOrderLineItemId = FL1; }, (b) => { b.compositeRequest.splice(2, 2); }, (b) => { b.compositeRequest.splice(0, 1); },
    (b) => { b.compositeRequest.push({ method: 'PATCH', url: `${V}/FulfillmentOrder/${FO}`, referenceId: 'done', body: { Status: 'Fulfilled' } }); }, (b) => { b.extra = 1; }];
  for (const f of bad) { const b = copy(); f(b); assert.ok(!recordWrite('POST', '/composite', b), f.toString()); }
  // A fulfillment order's own PATCH still never sets Fulfilled.
  assert.ok(!recordWrite('PATCH', `/sobjects/FulfillmentOrder/${FO}`, { Status: 'Fulfilled' }));
  await assert.rejects(actions.run({ op: 'fostatus.preview', fulfillmentOrderId: FO, from: { status: 'Allocated' }, status: 'Fulfilled' }), /warehouse/);
});

test('bad input fails before anything is sent', async () => {
  const { actions, calls } = fake();
  await assert.rejects(actions.run({ op: 'return.preview', orderSummaryId: OS, reason: 'Damaged', lines: [{ id: L1, quantity: 0 }] }), /whole number/);
  await assert.rejects(actions.run({ op: 'rma.preview', orderSummaryId: OS, reason: '', lines: [{ id: L1, quantity: 1 }] }), /Return reason is required/);
  await assert.rejects(actions.run({ op: 'receive.preview', returnOrderId: 'nope', orderSummaryId: OS, reason: 'x', lines: [{ id: RL1, orderItemSummaryId: L1, received: 1 }] }), /Bad return order Id/);
  await assert.rejects(actions.run({ op: 'focancel.preview', ...FOL, lines: [{ id: FL1, orderItemSummaryId: L1, quantity: 1 }, { id: FL1, orderItemSummaryId: L1, quantity: 1 }] }), /appears twice/);
  await assert.rejects(actions.run({ op: 'reship.preview', ...RS, address: { ...RS.address, name: '' } }), /needs a name/);
  await assert.rejects(actions.run({ op: 'exchange.preview', ...EX, cartId: 'x' }), /Bad cart Id/);
  assert.equal(calls.length, 0);
});

test('the area modules import nothing and reach the network only through the gate’s kit', () => {
  for (const f of ['om-actions-returns.js', 'om-actions-fulfillment.js', 'om-actions-money.js', 'om-actions-records.js', 'om-actions-payments.js']) {
    const src = readFileSync(new URL(`../../../public/${f}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
    assert.ok(!/^\s*import\b|\bimport\s*\(/m.test(src), `${f} imports something`);
    assert.ok(!/\b(fetch|XMLHttpRequest|WebSocket|globalThis|window|process|require)\b/.test(src), `${f} reaches outside the kit`);
  }
});

test('an exchange holds only what the customer was told they owe', async () => {
  const placed = [[/authorizations$/, HELD], [/submitCartToExchangeOrder$/, inv({ submitCartToExchangeOrderOutput: { exchangeOrderSummaryId: id18('1Os', 2) } })]];
  const same = fakePay(costsMore(placed));
  assert.equal((await (await previewed(same.actions)).run({ op: 'exchange.submit', ...PAID, confirm: true })).paid.amount, 20);
  const more = fakePay(costsMore(placed, 23.6));
  await assert.rejects((await previewed(more.actions)).run({ op: 'exchange.submit', ...PAID, confirm: true }), (e) => /23\.60/.test(e.message) && /20\.00/.test(e.message) && /preview/i.test(e.message));
  assert.ok(!more.calls.some((c) => /authorizations$|submitCartToExchangeOrder|deleteCart$/.test(c.path)), 'no hold, nothing placed, and the cart stays');
  // Not previewed here (or the page started again in between): it's previewed again first.
  const cold = fakePay(costsMore(placed));
  await assert.rejects(cold.actions.run({ op: 'exchange.submit', ...PAID, confirm: true }), /preview/i);
  assert.ok(!cold.calls.some((c) => /authorizations$/.test(c.path)));
});
