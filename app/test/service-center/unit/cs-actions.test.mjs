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
// om-actions.js, the customer service app's write layer, against a fake transport. Every call it sends must be on its
// allowlist (the fake checks), bad input must fail before anything is sent, and submits must run the flows' follow-ups.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActions, allowed, OPERATIONS, CANCEL_LINES } from "../../../public/service-center/actions/om-actions.js";
import { changeLineTotal } from "../../../public/shared/data/om-rules.js";
import { errorBody } from "../../../public/shared/transport/om-http.js";
import { relayChecked } from "../../support/apex-source.mjs";

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const OS = id18('1Os', 1), L1 = id18('10u', 1), L2 = id18('10u', 2), DG = id18('0ag', 1), P1 = id18('01t', 1), P2 = id18('01t', 2);
const WS = id18('0ZE', 1), ACC = id18('001', 1), CART = id18('0a6', 1), CO = id18('2z9', 1), USER = id18('005', 1), DM = id18('2Dm', 1);
const BAL = (o = {}) => ({ grandTotalAmount: 40.43, totalAmount: 38.5, totalTaxAmount: 1.93, totalExcessFundsAmount: 0, totalRequiredFundsAmount: 0, ...o });

// answers: [regex on "METHOD path", body | (call) => body | { status, body }]
function fake(answers = [], version, paylinks = { active: async () => false }) {
  const calls = [];
  const send = async (method, path, body) => {
    assert.ok(allowed(method, path), `not on the allowlist: ${method} ${path}`);
    calls.push({ method, path, body });
    const hit = answers.find(([re]) => re.test(`${method} ${path}`));
    if (!hit) throw new Error(`Unexpected call ${method} ${path}`);
    const a = typeof hit[1] === 'function' ? hit[1]({ method, path, body }) : hit[1];
    return a && typeof a.status === 'number' ? a : { status: 200, body: a };
  };
  return { actions: createActions({ send: relayChecked(send), version, paylinks }), calls };
}
const inv = (outputValues, isSuccess = true, errors = null) => ({ isSuccess, outputValues, errors });

test('change line totals require whole quantities, cent prices and a bounded derived total', () => {
  assert.equal(changeLineTotal(3, '0.07'), 0.21);
  assert.equal(changeLineTotal(10, 100_000_000), 1_000_000_000);
  assert.throws(() => changeLineTotal(11, 100_000_000), { code: 400 });
  assert.throws(() => changeLineTotal(11, 100_000_000, 1_100_000_000), { code: 400 });
  assert.throws(() => changeLineTotal(1.5, 10, 15), { code: 400 });
  assert.throws(() => changeLineTotal(3, 1.005, 3.02), { code: 400 });
});

test('bundle components must fit the same line-total limit after their quantity expands', async () => {
  const { actions, calls } = fake([[/preview-change$/, { changeBalances: BAL() }]], '68.0');
  const part = { productId: P2, name: 'Part', quantity: 100, unitPrice: 100_000 };
  const add = { productId: P1, name: 'Bundle', groupId: DG, quantity: 100, unitPrice: 10, parts: [part] };
  const body = { op: 'change.preview', orderSummaryId: OS, reason: 'Other', add: [add] };
  await assert.rejects(actions.run({ ...body, add: [{ ...add, quantity: 101 }] }), { code: 400 });
  assert.equal(calls.length, 0);
  await actions.run(body);
  assert.equal(calls[0].body.orderItemSummaries[1].orderItemSummary.TotalLineAmount, 1_000_000_000);
});

test('unknown operations and paths outside the allowlist are refused', async () => {
  const { actions, calls } = fake();
  await assert.rejects(actions.run({ op: 'delete.everything' }), { code: 400 });
  await assert.rejects(actions.run({}), /Unknown action/);
  assert.equal(calls.length, 0);
  assert.ok(!allowed('POST', '/sobjects/Account'));
  assert.ok(!allowed('DELETE', `/commerce/order-management/order-summaries/${OS}`));
  assert.ok(!allowed('POST', `/commerce/order-management/order-summaries/${OS}/actions/submit-nonsense`));
  assert.ok(!allowed('POST', '/actions/standard/createReturnOrder'));
  assert.ok(!allowed('POST', `/commerce/order-management/order-summaries/${OS}/actions/preview-cancel?x=1`));
  assert.ok(allowed('POST', `/commerce/order-management/order-summaries/${OS}/actions/preview-cancel`));
  assert.ok(OPERATIONS.includes('cancel.submit') && OPERATIONS.includes('checkout.place'));
});

test('cancel preview sends the Cancel Item flow input and returns the balances', async () => {
  const { actions, calls } = fake([[/preview-cancel$/, { success: true, changeBalances: BAL() }]]);
  const r = await actions.run({ op: 'cancel.preview', orderSummaryId: OS, reason: 'Wrong Quantity', shippingReduction: true, lines: [{ id: L1, quantity: '1' }] });
  assert.deepEqual(calls[0].body, { changeItems: [{ orderItemSummaryId: L1, quantity: 1, reason: 'Wrong Quantity', shippingReductionFlag: true }] });
  assert.equal(r.preview.grandTotal, 40.43);
  assert.equal(r.preview.tax, 1.93);
});

test('a cancel takes up to 2,000 lines in one call; every other action still stops at 100', async () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => ({ id: id18('10u', i + 1), quantity: 1, value: 1 }));
  const { actions, calls } = fake([[/preview-cancel$/, { success: true, changeBalances: BAL() }]]);
  await actions.run({ op: 'cancel.preview', orderSummaryId: OS, reason: 'Other', lines: lines(CANCEL_LINES) });
  assert.deepEqual([CANCEL_LINES, calls.length, calls[0].body.changeItems.length], [2000, 1, 2000]);
  await assert.rejects(actions.run({ op: 'cancel.preview', orderSummaryId: OS, reason: 'Other', lines: lines(2001) }), /At most 2000 lines/);
  await assert.rejects(actions.run({ op: 'adjust.preview', orderSummaryId: OS, reason: 'Other', kind: 'amount', lines: lines(101) }), /At most 100 lines/);
  await assert.rejects(actions.run({ op: 'return.preview', orderSummaryId: OS, reason: 'Other', lines: lines(101) }), /At most 100 lines/);
  assert.equal(calls.length, 1);
});

test('bad input fails before anything is sent', async () => {
  const { actions, calls } = fake();
  const base = { op: 'cancel.preview', orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1 }] };
  await assert.rejects(actions.run({ ...base, orderSummaryId: "x' OR 1" }), /Bad order Id/);
  await assert.rejects(actions.run({ ...base, reason: '  ' }), /Reason is required/);
  await assert.rejects(actions.run({ ...base, lines: [] }), /at least one line/);
  await assert.rejects(actions.run({ ...base, lines: [{ id: L1, quantity: 1.5 }] }), /whole number/);
  await assert.rejects(actions.run({ ...base, lines: [{ id: L1, quantity: 0 }] }), /whole number/);
  await assert.rejects(actions.run({ ...base, lines: [{ id: L1, quantity: 1 }, { id: L1, quantity: 1 }] }), /appears twice/);
  await assert.rejects(actions.run({ ...base, op: 'adjust.preview', lines: [{ id: L1, value: -3 }] }), /amount of 0 or more/);
  await assert.rejects(actions.run({ ...base, op: 'adjust.preview', kind: 'percent', lines: [{ id: L1, value: 120 }] }), /at most 100%/);
  assert.equal(calls.length, 0);
});

test('a submit needs confirm: true', async () => {
  const { actions, calls } = fake();
  await assert.rejects(actions.run({ op: 'cancel.submit', orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1 }] }), /confirm/);
  await assert.rejects(actions.run({ op: 'change.submit', orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 2, unitPrice: 5 }] }), /confirm/);
  await assert.rejects(actions.run({ op: 'checkout.place', storeId: WS, accountId: ACC, checkoutId: CO }), /confirm/);
  assert.equal(calls.length, 0);
});

test('a cancel that leaves excess funds starts the refund, as the flow does', async () => {
  const { actions, calls } = fake([
    [/submit-cancel$/, { success: true, changeOrderId: id18('801', 1), changeBalances: BAL({ totalExcessFundsAmount: 40.43 }) }],
    [/ensure-refunds-async$/, { backgroundOperationId: id18('0Ba', 1) }]]);
  const r = await actions.run({ op: 'cancel.submit', confirm: true, orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1 }] });
  assert.equal(r.changeOrderId, id18('801', 1));
  assert.deepEqual(calls[1].body, { excessFundsAmount: 40.43 });
  assert.equal(r.refund.started, true);
});

test('no excess funds, no refund call; a refund that fails is reported next to the done cancel', async () => {
  let f = fake([[/submit-cancel$/, { success: true, changeBalances: BAL() }]]);
  let r = await f.actions.run({ op: 'cancel.submit', confirm: true, orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1 }] });
  assert.equal(f.calls.length, 1); assert.equal(r.refund, null);
  f = fake([[/submit-cancel$/, { success: true, changeBalances: BAL({ totalExcessFundsAmount: 10 }) }], [/ensure-refunds/, { status: 400, body: [{ errorCode: 'X', message: 'No payment to refund' }] }]]);
  r = await f.actions.run({ op: 'cancel.submit', confirm: true, orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1 }] });
  assert.equal(r.submitted, true);
  assert.deepEqual([r.refund.started, r.refund.error], [false, 'No payment to refund']);
});

test("Order Management's errors come back as the message, wherever it puts them", async () => {
  const run = (answer) => fake([[/preview-cancel$/, answer]]).actions.run({ op: 'cancel.preview', orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1 }] });
  await assert.rejects(run({ status: 400, body: { output: { errors: [{ message: 'An Order Product Summary has an invalid field: TotalPrice.' }] } } }), { code: 422, message: /invalid field: TotalPrice/ });
  await assert.rejects(run({ status: 200, body: { success: false, errors: [{ message: 'Quantity is too high' }] } }), /Quantity is too high/);
  await assert.rejects(run({ status: 404, body: [{ errorCode: 'NOT_FOUND', message: 'The requested resource does not exist' }] }), /does not exist/);
  await assert.rejects(run({ status: 401, body: {} }), { code: 401 });
});

test('adjust: percent and tax-inclusive amounts are negative adjustments of the right type', async () => {
  const { actions, calls } = fake([[/adjust-item-preview$/, { success: true, changeBalances: BAL() }]]);
  await actions.run({ op: 'adjust.preview', orderSummaryId: OS, reason: 'Damaged', description: 'Appeasement', kind: 'percent', lines: [{ id: L1, value: 12.5 }] });
  await actions.run({ op: 'adjust.preview', orderSummaryId: OS, reason: 'Damaged', withTax: true, lines: [{ id: L2, value: '5' }] });
  assert.deepEqual(calls[0].body, { adjustItems: [{ orderItemSummaryId: L1, adjustmentType: 'Percentage', amount: -12.5, reason: 'Damaged', description: 'Appeasement' }], allocatedItemsChangeOrderType: 'InFulfillment' });
  assert.deepEqual(calls[1].body.adjustItems[0], { orderItemSummaryId: L2, adjustmentType: 'AmountWithTax', amount: -5, reason: 'Damaged' });
});

test('adjust after fulfilment: credit memo for the post-fulfilment change order, then the refund', async () => {
  const POST = id18('801', 9), CM = id18('50g', 1);
  const { actions, calls } = fake([
    [/adjust-item-submit$/, { success: true, postFulfillmentChangeOrderId: POST, changeBalances: BAL({ totalExcessFundsAmount: 5.25 }) }],
    [/create-credit-memo$/, { creditMemoId: CM }], [/ensure-refunds-async$/, { backgroundOperationId: id18('0Ba', 2) }]]);
  const r = await actions.run({ op: 'adjust.submit', confirm: true, orderSummaryId: OS, reason: 'Damaged', lines: [{ id: L1, value: 5 }] });
  assert.deepEqual(calls.map((c) => c.path.split('/').pop()), ['adjust-item-submit', 'create-credit-memo', 'ensure-refunds-async']);
  assert.deepEqual(calls[1].body, { changeOrderIds: [POST] });
  assert.deepEqual(calls[2].body, { creditMemoId: CM, excessFundsAmount: 5.25 });
  assert.deepEqual([r.creditMemo.id, r.changeOrderIds.post, r.refund.started], [CM, POST, true]);
});

test('edit: updates, new lines and a new ship-to become one change order input', async () => {
  const { actions, calls } = fake([[/preview-change$/, { success: true, changeBalances: BAL({ grandTotalAmount: -38.5, totalTaxAmount: 0, totalRequiredFundsAmount: 38.5 }) }]]);
  const r = await actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Wrong Quantity',
    lines: [{ id: L1, quantity: 3, unitPrice: 38.5 }, { id: L2, quantity: 3, unitPrice: 5.76, lineAmount: 17.28 }],
    add: [{ productId: P1, name: 'Chai 12 Pack', groupId: DG, quantity: 2, unitPrice: 38.5 }],
    groups: [{ id: DG, address: { name: 'Avery Chen', street: '1 Market St', city: 'San Francisco', state: 'CA', postalCode: '94105', country: 'US' }, methodId: DM }] });
  const b = calls[0].body;
  assert.equal(b.changeReason, 'Wrong Quantity');
  assert.deepEqual(b.orderItemSummaries[0], { changeType: 'Update', orderItemSummary: { attributes: { type: 'OrderItemSummary' }, Id: L1, Quantity: 3, UnitPrice: 38.5, TotalLineAmount: 115.5 } });
  assert.equal(b.orderItemSummaries[1].orderItemSummary.TotalLineAmount, 17.28);
  assert.deepEqual(b.orderItemSummaries[2], { changeType: 'New', referenceId: 'new1', orderItemSummary: { attributes: { type: 'OrderItemSummary' }, Name: 'Chai 12 Pack', Product2Id: P1,
    OrderDeliveryGroupSummaryId: DG, Quantity: 2, UnitPrice: 38.5, ListPrice: 38.5, TotalLineAmount: 77, Type: 'Order Product', TypeCode: 'Product' } });
  assert.deepEqual(b.orderDeliveryGroupSummaries[0].orderDeliveryGroupSummary, { attributes: { type: 'OrderDeliveryGroupSummary' }, Id: DG, DeliverToName: 'Avery Chen', DeliverToStreet: '1 Market St',
    DeliverToCity: 'San Francisco', DeliverToState: 'CA', DeliverToPostalCode: '94105', DeliverToCountry: 'US', OrderDeliveryMethodId: DM });
  assert.deepEqual([r.preview.grandTotal, r.preview.required], [-38.5, 38.5]);
});

test('edit preview and submit check supplied totals on both existing and new lines before sending anything', async () => {
  const { actions, calls } = fake();
  const product = { productId: P1, name: 'Chai', groupId: DG, quantity: 2, unitPrice: 12.34 };
  for (const op of ['change.preview', 'change.submit']) {
    for (const lineAmount of [0, 24.67, 24.69, 24.681]) {
      const b = { op, orderSummaryId: OS, reason: 'Other', confirm: true };
      await assert.rejects(actions.run({ ...b, lines: [{ id: L1, quantity: 2, unitPrice: 12.34, lineAmount }] }), /Line amount must equal/);
      await assert.rejects(actions.run({ ...b, add: [{ ...product, lineAmount }] }), /Line amount must equal/);
    }
  }
  assert.equal(calls.length, 0);
});

test('edit: the store’s tax goes on the order’s tax lines, and an added product’s on its new line by reference', async () => {
  const T1 = id18('0ai', 1), { actions, calls } = fake([[/preview-change$/, { success: true, changeBalances: BAL() }]]);
  await actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 1, unitPrice: 38.5 }], taxes: [{ id: T1, amount: 3.18 }],
    newTaxes: [{ lineId: L2, amount: 1.2 }],
    add: [{ productId: P1, name: 'Chai 12 Pack', groupId: DG, quantity: 2, unitPrice: 38.5, tax: { amount: 6.35, name: 'Sales tax' } }, { productId: P2, name: 'Tea', groupId: DG, quantity: 1, unitPrice: 9 }] });
  const tx = calls[0].body.orderItemTaxLineItemSummaries.map((x) => [x.changeType, x.referenceId ?? null, x.orderItemTaxLineItemSummary]);
  const today = new Date().toISOString().slice(0, 10), T = { attributes: { type: 'OrderItemTaxLineItemSummary' } };
  assert.deepEqual(tx, [['Update', null, { ...T, Id: T1, Amount: 3.18 }],
    ['New', 'tax1', { ...T, OrderItemSummaryId: L2, Name: 'Tax', Type: 'Estimated', Amount: 1.2, TaxEffectiveDate: today }],
    ['New', 'tax2', { ...T, OrderItemSummaryId: '@{new1}', Name: 'Sales tax', Type: 'Estimated', Amount: 6.35, TaxEffectiveDate: today }]], 'a tax line with no name is named Tax; the product with none gets none');
  await assert.rejects(actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', add: [{ productId: P1, name: 'Chai', groupId: DG, quantity: 1, unitPrice: 9, tax: [1] }] }), /A new line’s tax is a tax line or a list of up to 5/);
  await assert.rejects(actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', add: [{ productId: P1, name: 'Chai', groupId: DG, quantity: 1, unitPrice: 9, tax: Array.from({ length: 6 }, () => ({ amount: 1 })) }] }), /A new line’s tax is a tax line or a list of up to 5/);
  await assert.rejects(actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', add: [{ productId: P1, name: 'Chai', groupId: DG, quantity: 1, unitPrice: 9, tax: { amount: -1 } }] }), /Tax amount/);
});

test('edit: two tax lines on one new line go as two New tax lines on it', async () => {
  const { actions, calls } = fake([[/preview-change$/, { success: true, changeBalances: BAL() }]]);
  await actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', add: [{ productId: P1, name: 'Chai', groupId: DG, quantity: 1, unitPrice: 11.5,
    tax: [{ name: 'State tax', rate: 2.9, amount: 0.33 }, { name: 'City tax', rate: 4.81, amount: 0.55 }] }] });
  assert.deepEqual(calls[0].body.orderItemTaxLineItemSummaries.map((x) => { const t = x.orderItemTaxLineItemSummary; return [x.changeType, x.referenceId, t.OrderItemSummaryId, t.Name, t.Rate, t.Amount]; }),
    [['New', 'tax1', '@{new1}', 'State tax', 2.9, 0.33], ['New', 'tax2', '@{new1}', 'City tax', 4.81, 0.55]]);
});

test('edit with nothing to change, or a half-filled address, is refused', async () => {
  const { actions, calls } = fake();
  await assert.rejects(actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other' }), /Nothing to change/);
  await assert.rejects(actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', groups: [{ id: DG, address: { street: '1 Main', city: '', country: 'US' } }] }), /City is required/);
  await assert.rejects(actions.run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', groups: [{ id: DG }] }), /address or the delivery method/);
  assert.equal(calls.length, 0);
});

test('edit submit reports what the customer owes, and refunds what they overpaid', async () => {
  let f = fake([[/submit-change$/, { success: true, changeOrderId: id18('801', 3), changeBalances: BAL({ grandTotalAmount: -38.5, totalRequiredFundsAmount: 38.5 }) }]]);
  let r = await f.actions.run({ op: 'change.submit', confirm: true, orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 3, unitPrice: 38.5 }] });
  assert.deepEqual([r.due, r.refund, f.calls.length], [38.5, null, 1]);
  f = fake([[/submit-change$/, { success: true, changeBalances: BAL({ grandTotalAmount: 17, totalExcessFundsAmount: 17 }) }], [/ensure-refunds/, {}]]);
  await f.actions.run({ op: 'change.submit', confirm: true, orderSummaryId: OS, reason: 'Other', lines: [{ id: L1, quantity: 2, unitPrice: 30 }] });
  assert.deepEqual(f.calls[1].body, { excessFundsAmount: 17 });
});

test('cart build follows the Order on Behalf Of flow: drop the old cart, guest buyer, create, then add each product', async () => {
  const { actions, calls } = fake([
    [/deleteCart$/, [inv({})]], [/registerGuestBuyer$/, [inv({})]],
    [/createCart$/, [inv({ cartSummary: { cartId: CART } })]],
    [/addCartItem$/, ({ body }) => body.inputs.map((x) => (x.cartItemInput.productId === P2 ? inv(null, false, [{ message: 'Product not entitled' }]) : inv({ cartItem: {} })))]]);
  const r = await actions.run({ op: 'cart.build', storeId: WS, accountId: ACC, guest: true, replaceCartId: id18('0a6', 9), lines: [{ productId: P1, quantity: 2 }, { productId: P2, quantity: 1 }] });
  assert.deepEqual(calls.map((c) => c.path.split('/').pop()), ['deleteCart', 'registerGuestBuyer', 'createCart', 'addCartItem', 'addCartItem']);
  assert.deepEqual(calls[2].body, { inputs: [{ webStoreId: WS, cartInput: { effectiveAccountId: ACC } }] });
  assert.deepEqual(calls[3].body.inputs[0], { webStoreId: WS, effectiveAccountId: ACC, cartStateOrId: CART, cartItemInput: { productId: P1, quantity: '2', type: 'Product' } });
  assert.deepEqual(r, { op: 'cart.build', cartId: CART, failed: [{ productId: P2, error: 'Product not entitled' }] });
});

test('explicit cart mutations check persisted Pay Now state before sending any writes', async () => {
  const previous = id18('0a6', 9), checked = [];
  let active = true;
  const { actions, calls } = fake([
    [/deleteCart$/, [inv({})]], [/updateCartItem$/, [inv({})]], [/priceCart$/, [inv({})]],
    [/createCart$/, [inv({ cartSummary: { cartId: CART } })]], [/addCartItem$/, [inv({})]],
  ], '68.0', { active: async (id) => { checked.push(id); return active; } });
  const scope = { storeId: WS, accountId: ACC, cartId: CART };
  const update = { ...scope, op: 'cart.update', items: [{ cartItemId: id18('0a7', 1), quantity: 2 }] };
  const discard = { ...scope, op: 'cart.discard' };
  const replace = { ...scope, op: 'cart.build', replaceCartId: previous, lines: [{ productId: P1, quantity: 1 }] };
  for (const op of [update, discard, replace]) {
    await assert.rejects(actions.run(op), { code: 409, message: 'This cart already has an active link. Disable it first.' });
  }
  assert.deepEqual(checked, [CART, CART, previous]);
  assert.deepEqual(calls, []);
  active = false;
  await actions.run(update);
  assert.equal((await actions.run(discard)).deleted, true);
  assert.equal((await actions.run(replace)).cartId, CART);
  assert.deepEqual(checked, [CART, CART, previous, CART, CART, CART, previous, CART]);
  assert.deepEqual(calls.map((c) => c.path.split('/').pop()), ['updateCartItem', 'priceCart', 'deleteCart', 'deleteCart', 'createCart', 'addCartItem']);
});

test('cart edits fail closed on unavailable link state and preserve session and authorization errors', async () => {
  const action = { op: 'cart.discard', storeId: WS, accountId: ACC, cartId: CART };
  for (const paylinks of [null, { active: async () => null }]) {
    const { actions, calls } = fake([], '68.0', paylinks);
    await assert.rejects(actions.run(action), { code: 503, message: 'Couldn’t verify whether the cart has an active Pay Now link. Try again.' });
    assert.deepEqual(calls, []);
  }
  const cause = new Error('provider details');
  const unverified = fake([], '68.0', { active: async () => { throw cause; } });
  await assert.rejects(unverified.actions.run(action), (error) => {
    assert.equal(error.code, 503);
    assert.equal(error.cause, cause);
    assert.deepEqual(errorBody(error), { error: 'Couldn’t verify whether the cart has an active Pay Now link. Try again.' });
    return true;
  });
  assert.deepEqual(unverified.calls, []);
  for (const props of [{ code: 401 }, { httpStatus: 401 }, { code: 409, orgBlocked: true }, { code: 403, authorize: true }]) {
    const original = Object.assign(new Error('Existing transport refusal'), props);
    const { actions, calls } = fake([], '68.0', { active: async () => { throw original; } });
    await assert.rejects(actions.run(action), (error) => error === original);
    assert.deepEqual(calls, []);
  }
});

test('each product goes into the cart in a call of its own, and none is ever sent twice', async () => {
  // A B2C Commerce store refuses all but the first input of one call ("Uncommitted Changes"), and an input it reports as
  // failed can already be in its basket, so resending it would add it twice.
  const P3 = id18('01t', 3);
  const { actions, calls } = fake([[/createCart$/, [inv({ cartSummary: { cartId: CART } })]],
    [/addCartItem$/, ({ body }) => body.inputs.map((x) => (x.cartItemInput.productId === P3 ? inv(null, false, [{ message: 'Product not entitled' }]) : inv({ cartItem: {} })))]]);
  const r = await actions.run({ op: 'cart.build', storeId: WS, accountId: ACC, lines: [{ productId: P1, quantity: 1 }, { productId: P2, quantity: 2 }, { productId: P3, quantity: 1 }] });
  assert.deepEqual(calls.filter((c) => c.path.endsWith('addCartItem')).map((c) => c.body.inputs.map((x) => x.cartItemInput.productId)), [[P1], [P2], [P3]]);
  assert.deepEqual(r.failed, [{ productId: P3, error: 'Product not entitled' }]);
});

test('a pricing cart sends the requested order currency through the action gate', async () => {
  const { actions, calls } = fake([[/createCart$/, [inv({ cartSummary: { cartId: CART, currencyIsoCode: 'EUR' } })]], [/addCartItem$/, [inv({})]]]);
  const body = { op: 'cart.build', storeId: WS, accountId: ACC, lines: [{ productId: P1, quantity: 1 }] };
  await assert.rejects(actions.run({ ...body, currencyIsoCode: 'euros' }), /Bad cart currency/);
  assert.equal(calls.length, 0);
  await actions.run({ ...body, currencyIsoCode: 'EUR' });
  assert.deepEqual(calls[0].body.inputs[0].cartInput, { effectiveAccountId: ACC, currencyIsoCode: 'EUR' });
});

test('a B2B buyer user owns the cart and skips guest registration', async () => {
  const { actions, calls } = fake([[/createCart$/, [inv({ cartSummary: { cartId: CART } })]], [/addCartItem$/, [inv({})]]]);
  await actions.run({ op: 'cart.build', storeId: WS, accountId: ACC, ownerId: USER, guest: true, lines: [{ productId: P1, quantity: 1 }] });
  assert.deepEqual(calls.map((c) => c.path.split('/').pop()), ['createCart', 'addCartItem']);
  assert.deepEqual(calls[0].body.inputs[0].cartInput, { effectiveAccountId: ACC, orderOwnerId: USER });
});

test('repricing copies the order into a cart and prices it', async () => {
  const { actions, calls } = fake([[/orderToCartAction$/, [inv({ cartID: CART, totalFailedProductCount: 0 })]], [/priceCart$/, [inv({ backgroundOperationId: id18('0Ba', 3) })]]]);
  const r = await actions.run({ op: 'reprice.start', orderSummaryId: OS });
  assert.deepEqual(calls[0].body, { inputs: [{ orderSummaryID: OS }] });
  assert.deepEqual([r.cartId, r.pricingOp], [CART, id18('0Ba', 3)]);
});

test('checkout: address and delivery method go to the checkout; card numbers are checked and never returned', async () => {
  const view = { checkoutId: CO, checkoutStatus: 200, cartSummary: { cartId: CART, currencyIsoCode: 'USD', totalProductAmount: 100, totalChargeAmount: 7.99, totalTaxAmount: 8.9, grandTotalAmount: 116.89 },
    deliveryGroups: { items: [{ id: 'g1', availableDeliveryMethods: [{ id: DM, name: 'Ground', shippingFee: 7.99 }], selectedDeliveryMethod: { id: DM } }] } };
  const { actions, calls } = fake([[/GET .*checkouts/, view], [/PATCH .*checkouts/, view], [/payments\/token\?/, { token: 'tok_1', errors: [] }], [/checkouts\/\w+\/payments\?/, {}], [/checkouts\/\w+\/orders\?/, { orderReferenceNumber: 'REF-1' }]]);
  await assert.rejects(actions.run({ op: 'checkout.update', storeId: WS, checkoutId: CO, address: { street: '1 Main', city: 'Austin', country: 'US' } }), /Bad account Id/);
  const v = await actions.run({ op: 'checkout.update', storeId: WS, accountId: ACC, checkoutId: CO, address: { name: 'Avery Chen', street: '1 Main', city: 'Austin', state: 'TX', postalCode: '78704', country: 'US' } });
  assert.deepEqual(calls.find(({ method }) => method === 'PATCH').body, { deliveryAddress: { name: 'Avery Chen', street: '1 Main', city: 'Austin', region: 'TX', postalCode: '78704', country: 'US' } });
  assert.deepEqual([v.totals.total, v.groups[0].methods[0].name, v.groups[0].selected], [116.89, 'Ground', DM]);
  const card = { holder: 'Avery Chen', number: '4111 1111 1111 1112', cvv: '123', month: 12, year: new Date().getFullYear() + 2 };
  await assert.rejects(actions.run({ op: 'checkout.pay', storeId: WS, accountId: ACC, checkoutId: CO, card, billing: { street: '1 Main', city: 'Austin', country: 'US' } }), /card number/);
  const proof = { confirm: true, total: 116.89, currency: 'USD' };
  const paid = await actions.run({ op: 'checkout.pay', storeId: WS, accountId: ACC, checkoutId: CO, ...proof, card: { ...card, number: '4111 1111 1111 1111' }, billing: { street: '1 Main', city: 'Austin', country: 'US' } });
  assert.deepEqual(paid, { op: 'checkout.pay', paid: true, last4: '1111' });
  assert.equal(calls.find(({ path }) => path.includes('/payments/token')).body.cardPaymentMethod.cardNumber, '4111111111111111');
  assert.deepEqual(calls.find(({ path }) => /\/payments\?/.test(path)).body.paymentToken, 'tok_1');
  const placed = await actions.run({ op: 'checkout.place', storeId: WS, accountId: ACC, checkoutId: CO, ...proof });
  assert.equal(placed.orderReferenceNumber, 'REF-1');
  // Every checkout call names the customer, or Commerce can't see their cart (CART_NOT_FOUND).
  assert.ok(calls.filter((c) => /checkouts|payments\/token/.test(c.path)).every((c) => c.path.endsWith(`?effectiveAccountId=${ACC}`)), calls.map((c) => c.path).join(' '));
});

test('a B2CE checkout carries the contact B2C Commerce takes the order for; a bad email is refused before anything is sent', async () => {
  const view = { checkoutId: CO, cartSummary: { cartId: CART, grandTotalAmount: '24.49' }, deliveryGroups: { items: [] } };
  const { actions, calls } = fake([[/(GET|PATCH) .*checkouts/, view]]);
  const address = { street: '123 4th street', city: 'Deerfield Beach', state: 'FL', postalCode: '33442', country: 'US' };
  await assert.rejects(actions.run({ op: 'checkout.update', storeId: WS, accountId: ACC, checkoutId: CO, address, contact: { email: 'suzy at example', lastName: 'General' } }), /email/);
  await assert.rejects(actions.run({ op: 'checkout.update', storeId: WS, accountId: ACC, checkoutId: CO, address, contact: { email: 'suzy@example.com' } }), /Last name is required/);
  assert.equal(calls.length, 0);
  await actions.run({ op: 'checkout.update', storeId: WS, accountId: ACC, checkoutId: CO, address, contact: { firstName: 'Test', lastName: 'General', email: 'suzy@example.com', phone: '15615615611' } });
  assert.deepEqual(calls.filter(({ method }) => method === 'PATCH')[0].body.contactInfo, { email: 'suzy@example.com', phoneNumber: '15615615611', firstName: 'Test', lastName: 'General' });
  // A Lightning store's checkout gets no contactInfo: Commerce refuses it from a signed-in agent.
  await actions.run({ op: 'checkout.update', storeId: WS, accountId: ACC, checkoutId: CO, address });
  assert.equal('contactInfo' in calls.filter(({ method }) => method === 'PATCH')[1].body, false);
});

test('checkout updates and cart pricing use the persisted cart lock', async () => {
  const supplied = id18('0a6', 2), checked = [];
  const view = { checkoutId: CO, cartSummary: { cartId: CART } };
  const { actions, calls } = fake([[/GET .*checkouts/, view]], '68.0', { active: async (cart) => { checked.push(cart); return true; } });
  const scope = { storeId: WS, accountId: ACC, checkoutId: CO };
  await assert.rejects(actions.run({ ...scope, op: 'checkout.update', cartId: supplied, deliveryMethodId: DM }), /active link/);
  await assert.rejects(actions.run({ ...scope, op: 'checkout.start', cartId: CART }), /active link/);
  await assert.rejects(actions.run({ ...scope, op: 'cart.price', cartId: CART }), /active link/);
  assert.deepEqual(checked, [CART, CART, CART]);
  assert.deepEqual(calls.map(({ method }) => method), ['GET']);
});

test('checkout refuses a changed quote before card authorization or order placement', async () => {
  let amount = 42.123, currency = 'KWD';
  const view = () => ({ checkoutId: CO, cartSummary: { cartId: CART, grandTotalAmount: amount, currencyIsoCode: currency } });
  const { actions, calls } = fake([[/GET .*checkouts/, view], [/payments\/token\?/, () => { amount = 42.124; return { token: 'fixture-token' }; }]]);
  const proof = { storeId: WS, accountId: ACC, checkoutId: CO, confirm: true, total: 42.123, currency: 'KWD' };
  const card = { holder: 'Avery Chen', number: '4111 1111 1111 1111', cvv: '123', month: 12, year: new Date().getFullYear() + 2 };
  await assert.rejects(actions.run({ ...proof, op: 'checkout.pay', card, billing: { street: '1 Main', city: 'Austin', country: 'US' } }), /total or currency changed/);
  assert.deepEqual(calls.map(({ method }) => method), ['GET', 'POST', 'GET']);
  amount = 42.123;
  currency = 'EUR';
  await assert.rejects(actions.run({ ...proof, op: 'checkout.place' }), /total or currency changed/);
  assert.equal(calls.filter(({ method }) => method === 'POST').length, 1);
});

test('a checkout whose tax or shipping integration failed (422 with the checkout) is shown with its errors; 202 means still working', async () => {
  const co = { checkoutId: CO, cartSummary: { grandTotalAmount: '24.49' }, deliveryGroups: { items: [{ id: 'g1', availableDeliveryMethods: [{ id: DM, name: 'UPS 2-Day', shippingFee: '12.99' }], selectedDeliveryMethod: { id: DM } }] },
    errors: [{ title: 'One or more checkout integrations didn&#39;t work as expected.', detail: 'An exception of type System.CalloutException has occurred', type: '/commerce/integrations/tax' }] };
  let f = fake([[/GET .*checkouts/, { status: 422, body: co }]]);
  const v = await f.actions.run({ op: 'checkout.get', storeId: WS, accountId: ACC, checkoutId: CO });
  assert.deepEqual([v.total ?? v.totals.total, v.groups[0].methods.length, v.working], [24.49, 1, false]);
  assert.match(v.errors[0], /integrations didn’t work as expected\. An exception of type System\.CalloutException/);
  f = fake([[/GET .*checkouts/, { ...co, cartSummary: { cartId: CART, grandTotalAmount: '24.49', currencyIsoCode: 'USD' }, errors: [] }],
    [/orders\?/, { status: 422, body: { errors: [{ title: 'We can&#39;t place the order because of integration issues.', detail: 'Error: 404', type: '/commerce/integrations/tax' }] } }]]);
  await assert.rejects(f.actions.run({ op: 'checkout.place', storeId: WS, accountId: ACC, checkoutId: CO, total: 24.49, currency: 'USD', confirm: true }), /We can’t place the order because of integration issues\. Error: 404/);
  f = fake([[/GET .*checkouts/, { status: 202, body: { checkoutId: CO } }]]);
  assert.equal((await f.actions.run({ op: 'checkout.get', storeId: WS, accountId: ACC, checkoutId: CO })).working, true);
  f = fake([[/GET .*checkouts/, { status: 422, body: [{ errorCode: 'CART_NOT_FOUND', message: 'Something’s not right with the cart' }] }]]);
  await assert.rejects(f.actions.run({ op: 'checkout.get', storeId: WS, accountId: ACC, checkoutId: CO }), /not right with the cart/);
});

test('a cart left by an earlier attempt is dropped (the agent’s current one) and the cart made again', async () => {
  let made = 0;
  const previous = id18('0a6', 9);
  const { actions, calls } = fake([[/createCart$/, () => (made++ ? [inv({ cartSummary: { cartId: CART } })] : [{ isSuccess: false, errors: [{ message: 'A new cart can be created only when there are no current carts.' }] }])],
    [/carts\/current\?/, { cartId: previous }], [/deleteCart$/, [inv({})]], [/addCartItem$/, [inv({})]]]);
  const r = await actions.run({ op: 'cart.build', storeId: WS, accountId: ACC, lines: [{ productId: P1, quantity: 1 }] });
  assert.equal(r.cartId, CART);
  assert.deepEqual(calls.map((c) => c.path.split('/').pop().split('?')[0]), ['createCart', 'current', 'deleteCart', 'createCart', 'addCartItem']);
  assert.deepEqual(calls[2].body.inputs[0], { webStoreId: WS, effectiveAccountId: ACC, cartStateOrId: previous });
});

test('current cart recovery preserves a cart with an active Pay Now link', async () => {
  const { actions, calls } = fake([
    [/createCart$/, [inv(null, false, [{ message: 'A new cart can be created only when there are no current carts.' }])]],
    [/carts\/current\?/, { cartId: CART }],
  ], '68.0', { active: async (cart) => cart === CART });
  await assert.rejects(actions.run({ op: 'cart.build', storeId: WS, accountId: ACC, lines: [{ productId: P1, quantity: 1 }] }), /active link/);
  assert.deepEqual(calls.map(({ method }) => method), ['POST', 'GET']);
});

test('a request-level error from a standard action is the message, not a silent failed row', async () => {
  let f = fake([[/createCart$/, { status: 400, body: [{ errorCode: 'INVALID_INPUT', message: 'Webstore is inactive' }] }]]);
  await assert.rejects(f.actions.run({ op: 'cart.build', storeId: WS, accountId: ACC, lines: [{ productId: P1, quantity: 1 }] }), /Webstore is inactive/);
  // The relay answers 200 with the error array in the body: same result.
  f = fake([[/createCart$/, [inv({ cartSummary: { cartId: CART } })]], [/addCartItem$/, [{ errorCode: 'ACTION_FAILED', message: 'Cart is locked' }]]]);
  await assert.rejects(f.actions.run({ op: 'cart.build', storeId: WS, accountId: ACC, lines: [{ productId: P1, quantity: 1 }, { productId: P2, quantity: 1 }] }), /Cart is locked/);
  // One answer per input, or it's not trusted.
  f = fake([[/createCart$/, [inv({ cartSummary: { cartId: CART } })]], [/addCartItem$/, [inv({}), inv({})]]]);
  await assert.rejects(f.actions.run({ op: 'cart.build', storeId: WS, accountId: ACC, lines: [{ productId: P1, quantity: 1 }] }), /answered 2 of 1/);
});

test('a line can carry its own reason; the rest take the action’s, and a bad one is refused before anything is sent', async () => {
  const { actions, calls } = fake([[/preview-cancel$/, { success: true, changeBalances: BAL() }], [/adjust-item-preview$/, { success: true, changeBalances: BAL() }]]);
  await actions.run({ op: 'cancel.preview', orderSummaryId: OS, reason: 'Wrong Quantity', lines: [{ id: L1, quantity: '1', reason: 'Damaged' }, { id: L2, quantity: '1' }] });
  assert.deepEqual(calls[0].body.changeItems.map((c) => c.reason), ['Damaged', 'Wrong Quantity']);
  await actions.run({ op: 'adjust.preview', orderSummaryId: OS, reason: 'Other', kind: 'amount', lines: [{ id: L1, value: '2', reason: 'Late delivery' }] });
  assert.equal(calls[1].body.adjustItems[0].reason, 'Late delivery');
  await assert.rejects(actions.run({ op: 'cancel.preview', orderSummaryId: OS, reason: 'Wrong Quantity', lines: [{ id: L1, quantity: '1', reason: 'x'.repeat(300) }] }), { code: 400 });
  assert.equal(calls.length, 2);
});
