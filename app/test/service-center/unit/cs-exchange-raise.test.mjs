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
// An exchange carries the agent's changes to its replacements (om-actions-returns.js): each one checked, only going up, and
// only once the store has priced the replacements. A submit is held to the changes its preview told, the hold at placing stays
// at the store's prices, and the result carries the raise. Through the gate, against a fake transport that refuses anything
// the gate or the relay wouldn't permit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActions, permitted } from "../../../public/service-center/actions/om-actions.js";
import { fakeOrg } from "../../support/fake-org.mjs";
import { relayChecked } from "../../support/apex-source.mjs";
import { installDom } from "../../support/fake-dom.mjs";

installDom();
// The page's figures, for what it tells the customer and sends (service/exchange-figures.js).
const { goingOut, changesOf } = await import("../../../public/service-center/exchange-figures.js");

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const OS = id18('1Os', 1), EXO = id18('1Os', 2), L1 = id18('10u', 1), RO = id18('0RO', 1), ACC = id18('001', 1), WS = id18('0ZE', 1), CART = id18('0a6', 1);
const P1 = id18('01t', 1), P2 = id18('01t', 2), OPS1 = id18('0bM', 1), PM1 = id18('03O', 1), GW1 = id18('0b0', 1), GW2 = id18('0b0', 2), PA1 = id18('0Xc', 1), LOG1 = id18('0Xt', 1);
const BAL = (o = {}) => ({ grandTotalAmount: 24.0, totalAmount: 22.17, totalTaxAmount: 1.83, totalExcessFundsAmount: 0, totalRequiredFundsAmount: 0, ...o });
// The order (its card on file), and the exchange order it placed: no card of its own, and a "missing" for the whole order
// (30.49) well above the raise's 6.49.
const FACTS = { [OS]: { orderSummaryId: OS, accountId: ACC, currency: 'USD', originalOrderId: null, storeId: WS, gatewayId: GW1,
  cards: [{ paymentSummaryId: OPS1, paymentMethodId: PM1, gatewayId: GW2, label: 'Visa - 4242' }], money: { missing: 0, flags: [] } },
  [EXO]: { accountId: ACC, currency: 'USD', cards: [], money: { missing: 30.49 }, gatewayId: GW1, looseHolds: [] } };

// `facts` is read at each call, so a test can change one order's after the exchange is placed.
function fake(answers, facts = FACTS, policy, raiseLines) {
  const calls = [];
  const send = async (method, path, body, scope) => {
    assert.ok(permitted(method, path, body), `not permitted: ${method} ${path} ${JSON.stringify(body)}`);
    calls.push({ method, path, body, scope });
    const hit = answers.find(([re]) => re.test(`${method} ${path}`));
    if (!hit) throw new Error(`Unexpected call ${method} ${path}`);
    const a = typeof hit[1] === 'function' ? hit[1]({ method, path, body }) : hit[1];
    return a && typeof a.status === 'number' ? a : { status: 200, body: a };
  };
  return { actions: createActions({ send: relayChecked(send), version: '68.0', payments: async (id) => facts[id], policy, raiseLines, paylinks: { active: async () => false } }), calls };
}
const inv = (outputValues, isSuccess = true, errors = null) => [{ isSuccess, outputValues, errors }];
const route = (calls) => calls.map((c) => `${c.method} ${c.path.replace(/\b[A-Za-z0-9]{3}0{3,}[A-Za-z0-9]*\b/g, ':id')}`);
const HELD = { paymentAuthorization: { id: PA1, status: 'Processed', amount: 20 }, gatewayResponse: { salesforceResultCode: 'Success' }, paymentGatewayLogs: [{ id: LOG1 }], paymentMethod: { id: PM1 } };
// The raise's own hold (6.49), its payment summary on the exchange order, a hold released, and a new card's token.
const PA2 = id18('0Xc', 2), OPS9 = id18('0bM', 9), PMNEW = id18('03O', 7);
const HELD2 = { ...HELD, paymentAuthorization: { id: PA2, status: 'Processed', amount: 6.49 } };
const ATTACHED = { success: true, orderPaymentSummaryId: OPS9 }, REVERSED = { paymentAuthAdjustment: { id: id18('9Lv', 1) }, gatewayResponse: { salesforceResultCode: 'Success' } };
const TOKEN = { paymentMethod: { id: PMNEW, status: 'Active' }, gatewayResponse: { salesforceResultCode: 'Success' } };
// The flow's steps, with Order Management's exchange preview asking `required` more at the store's prices. What comes back
// (preview-return) is worth 24.00.
const steps = (required = 0, more = []) => [[/preview-return$/, { changeBalances: BAL() }], [/return-orders$/, { returnOrderId: RO }], [/createInvRsvForCart$/, inv({})],
  [/previewCartToExchangeOrder$/, inv({ previewCartToExchangeOrderOutput: { changeBalances: BAL({ totalRequiredFundsAmount: required }) } })], ...more,
  [/submitCartToExchangeOrder$/, inv({ submitCartToExchangeOrderOutput: { exchangeOrderSummaryId: EXO } })], [/ReturnOrder/, { status: 204, body: null }],
  [/deleteInvRsvForCart$/, inv({})], [/deleteCart$/, inv({})]];

const EX = { orderSummaryId: OS, storeId: WS, accountId: ACC, cartId: CART, reason: 'Wrong Item', changeReason: 'Wrong Item', lines: [{ id: L1, quantity: 1 }] };
// One replacement, two of it, raised from 12.00 to 15.00 a unit, its tax from 1.58 to 2.07: 6.49 more.
const CHG = [{ productId: P1, quantity: 2, fromUnit: 12, unitPrice: 15, fromTax: 1.58, tax: 2.07 }];
// The cart at the store's prices is 14.00 and 24.00 comes back, so 10.00 is left over before the raise. The page sends what
// the changes add (`raise`) with them.
const RAISED = { ...EX, cartTotal: 14, changes: CHG, raise: 6.49 };
const UP_ONLY = 'A replacement’s price and tax only go up for now: a lower one waits until it’s known where its money goes';

test('an exchange takes its changes only going up', async () => {
  const { actions, calls } = fake(steps());
  await assert.rejects(actions.run({ op: 'exchange.preview', ...RAISED, changes: [{ ...CHG[0], unitPrice: 11 }] }), (e) => e.message === UP_ONLY);
  await assert.rejects(actions.run({ op: 'exchange.preview', ...RAISED, changes: [{ ...CHG[0], tax: 1 }] }), /only go up/);
  await assert.rejects(actions.run({ op: 'exchange.submit', ...RAISED, changes: [{ ...CHG[0], unitPrice: 11 }], confirm: true }), /only go up/);
  assert.equal(calls.length, 0);
  // The store's own figure, to the cent, isn't lower: the price kept and only the tax raised goes.
  const p = await actions.run({ op: 'exchange.preview', ...RAISED, changes: [{ ...CHG[0], unitPrice: 11.999, tax: 2.07 }], raise: 0.49 });
  assert.ok(p.preview);
});

test('each change is checked before anything is sent', async () => {
  const { actions, calls } = fake(steps());
  const at = (c) => actions.run({ op: 'exchange.preview', ...RAISED, changes: c });
  await assert.rejects(at([{ ...CHG[0], productId: 'x' }]), /Bad product Id/);
  await assert.rejects(at([{ ...CHG[0], quantity: 0 }]), /whole number/);
  await assert.rejects(at([{ ...CHG[0], unitPrice: -1 }]), /amount of 0 or more/);
  await assert.rejects(at([{ ...CHG[0], tax: 'lots' }]), /amount of 0 or more/);
  await assert.rejects(at([{ ...CHG[0], fromUnit: null }]), /amount of 0 or more/);
  await assert.rejects(at([CHG[0], { ...CHG[0], quantity: 1 }]), /appears twice/);
  await assert.rejects(at(Array.from({ length: 21 }, (_, i) => ({ ...CHG[0], productId: id18('01t', i + 1) }))), /20 at most/);
  await assert.rejects(at({ ...CHG[0] }), /20 at most/);
  assert.equal(calls.length, 0);
});

test('changes need the store’s prices', async () => {
  const { actions, calls } = fake(steps());
  await assert.rejects(actions.run({ op: 'exchange.preview', ...EX, changes: CHG }), /Price the replacements in the store first/);
  await assert.rejects(actions.run({ op: 'exchange.submit', ...EX, changes: CHG, confirm: true }), /Price the replacements/);
  assert.equal(calls.length, 0);
});

test('a submit whose changes weren’t previewed is refused before anything is made', async () => {
  const refused = (e) => e.message === 'Preview the exchange again with the customer: its changes aren’t the ones previewed' && e.code === 422;
  const { actions, calls } = fake(steps());
  await actions.run({ op: 'exchange.preview', ...RAISED });
  const n = calls.length;
  await assert.rejects(actions.run({ op: 'exchange.submit', ...RAISED, changes: [{ ...CHG[0], unitPrice: 16 }], raise: 8.49, confirm: true }), refused);
  await assert.rejects(actions.run({ op: 'exchange.submit', ...RAISED, changes: [{ ...CHG[0], productId: P2 }], confirm: true }), refused);
  // Previewed with changes, submitted without them.
  await assert.rejects(actions.run({ op: 'exchange.submit', ...RAISED, changes: undefined, raise: undefined, confirm: true }), refused);
  assert.equal(calls.length, n, 'nothing sent after the preview');
  // Never previewed here (or the page started again in between).
  const cold = fake(steps());
  await assert.rejects(cold.actions.run({ op: 'exchange.submit', ...RAISED, confirm: true }), refused);
  assert.equal(cold.calls.length, 0);
  // Previewed again without the changes: a submit without them goes.
  const again = fake(steps());
  await again.actions.run({ op: 'exchange.preview', ...RAISED });
  await again.actions.run({ op: 'exchange.preview', ...RAISED, changes: [], raise: undefined });
  assert.equal((await again.actions.run({ op: 'exchange.submit', ...RAISED, changes: [], raise: undefined, confirm: true })).raise, 0);
});

// What the page told the customer the changes add goes with them, and the gate works it out again from the changes: a request
// whose `raise` is another figure (a page that rounded otherwise, or none sent with changes) is refused before anything is sent.
test('a request whose raise isn’t what its changes add is refused before anything is sent', async () => {
  const refused = (e) => e.message === 'Preview the exchange again with the customer: its changes aren’t the ones previewed' && e.code === 422;
  const { actions, calls } = fake(steps());
  for (const raise of [6.33, 6.5, undefined, 0])
    for (const op of ['exchange.preview', 'exchange.submit']) await assert.rejects(actions.run({ op, ...RAISED, raise, confirm: true }), refused, `${op} ${raise}`);
  // Changes that add nothing, with a raise said.
  await assert.rejects(actions.run({ op: 'exchange.preview', ...RAISED, changes: [], raise: 6.49 }), refused);
  assert.equal(calls.length, 0, 'nothing sent');
  // Previewed as told, then submitted with another figure.
  await actions.run({ op: 'exchange.preview', ...RAISED });
  const n = calls.length;
  await assert.rejects(actions.run({ op: 'exchange.submit', ...RAISED, raise: 6.33, confirm: true }), refused);
  assert.equal(calls.length, n, 'nothing sent after the preview');
  // Within half a cent it's the same figure.
  assert.equal((await actions.run({ op: 'exchange.submit', ...RAISED, raise: 6.494, confirm: true })).raise, 6.49);
});

test('the result carries the raise', async () => {
  const { actions, calls } = fake(steps());
  await actions.run({ op: 'exchange.preview', ...RAISED });
  calls.length = 0;
  const r = await actions.run({ op: 'exchange.submit', ...RAISED, confirm: true });
  assert.deepEqual(route(calls), ['POST /commerce/returns/return-orders', 'POST /actions/standard/createInvRsvForCart', 'POST /actions/standard/previewCartToExchangeOrder',
    'POST /actions/standard/submitCartToExchangeOrder', 'PATCH /sobjects/ReturnOrder/:id']);
  assert.equal(r.raise, 6.49);
  assert.equal(r.exchangeOrderId, EXO);
  assert.equal(r.paid, null, 'no hold: what comes back covers the store’s prices');
  assert.ok(!calls.some((c) => /authorizations$/.test(c.path)));
  assert.ok(!JSON.stringify(calls.map((c) => c.body)).includes('6.49'), 'the raise isn’t sent with the exchange');
  // Without changes, 0.
  const plain = fake(steps());
  assert.equal((await plain.actions.run({ op: 'exchange.submit', ...EX, confirm: true })).raise, 0);
});

test('the hold at placing is what the preview told at the store’s prices, without the raise', async () => {
  // The cart at the store's prices is 44.00 and 24.00 comes back: the customer was told 20.00, and the raise comes after.
  const b = { ...RAISED, cartTotal: 44, pay: { use: { paymentSummaryId: OPS1 } } };
  const { actions, calls } = fake(steps(20, [[/authorizations$/, HELD]]));
  await actions.run({ op: 'exchange.preview', ...b });
  const r = await actions.run({ op: 'exchange.submit', ...b, confirm: true });
  assert.equal(calls.find((c) => /authorizations$/.test(c.path)).body.amount, 20);
  assert.deepEqual([r.paid.amount, r.raise], [20, 6.49]);
  // Order Management asking more than the store's prices told is still refused, the raise or not.
  const more = fake(steps(26.49, [[/authorizations$/, HELD]]));
  await more.actions.run({ op: 'exchange.preview', ...b });
  await assert.rejects(more.actions.run({ op: 'exchange.submit', ...b, confirm: true }), /26\.49.*20\.00/s);
  assert.ok(!more.calls.some((c) => /authorizations$|submitCartToExchangeOrder/.test(c.path)));
});

test('a price mismatch keeps the cart for retry and an aborted preview discards it', async () => {
  const retry = fake(steps(26.49));
  const input = { ...RAISED, cartTotal: 44, pay: { use: { paymentSummaryId: OPS1 } } };
  await retry.actions.run({ op: 'exchange.preview', ...input });
  await assert.rejects(retry.actions.run({ op: 'exchange.submit', ...input, confirm: true }), /Preview it again/);
  assert.equal(retry.calls.filter((c) => c.path.endsWith('/deleteCart')).length, 0);

  const abort = fake(steps().map(([path, answer]) => path.source === 'previewCartToExchangeOrder$'
    ? [path, inv(null, false, [{ message: 'The preview was refused' }])] : [path, answer]));
  await assert.rejects(abort.actions.run({ op: 'exchange.submit', ...EX, confirm: true }), /preview was refused/);
  assert.deepEqual(abort.calls.filter((c) => c.path.endsWith('/deleteCart')).map((c) => c.body.inputs[0].cartStateOrId), [CART]);
});

// ---------- the raise after placing (raise.preview / raise.submit) ----------
// Right after an exchange is placed, the agreed raise goes on the exchange order as a change order, and only when Order
// Management's preview says what the customer agreed to. The exchange order's replacement line, two of it, from 12.00 to 15.00
// a unit with a new tax line of 0.49: 6.49 more.
const XL = id18('10u', 7), CO = id18('801', 9);
const osp = (id) => `/commerce/order-management/order-summaries/${id}`;
const RAISE = { exchangeOrderId: EXO, reason: 'Other', lines: [{ id: XL, quantity: 2, unitPrice: 15, lineAmount: 30 }], newTaxes: [{ lineId: XL, name: 'Sales tax', amount: 0.49 }] };
const UP = BAL({ grandTotalAmount: -6.49, totalAmount: -6, totalTaxAmount: -0.49, totalAdjustedProductAmount: -6, totalRequiredFundsAmount: 30.49 });
// An exchange placed with the raise, then the raise's own answers. "Costs more" by default: the cart at the store's prices is
// 44.00 and 24.00 comes back, so the customer owes 20.00, Order Management asks 20.00, and 20.00 is held.
async function placed({ cartTotal = 44, required = 20, changes = CHG, preview = { changeBalances: UP }, submit = { preFulfillmentChangeOrderId: CO, changeBalances: UP },
  hold = HELD2, attach = ATTACHED, reverse = REVERSED, facts = FACTS, policy, raiseLines } = {}) {
  const b = { ...RAISED, cartTotal, changes, ...(required > 0.05 && { pay: { use: { paymentSummaryId: OPS1 } } }) };
  const f = fake(steps(required, [[/authorizations$/, ({ body }) => (body.amount === required ? HELD : typeof hold === 'function' ? hold() : hold)], [/preview-change$/, preview], [/submit-change$/, submit],
    [/payment-methods$/, TOKEN], [/order-payment-summaries$/, attach], [/reversals$/, reverse]]), facts, policy, raiseLines);
  await f.actions.run({ op: 'exchange.preview', ...b });
  const r = await f.actions.run({ op: 'exchange.submit', ...b, confirm: true });
  assert.deepEqual([r.exchangeOrderId, r.raise, r.paid?.amount ?? 0], [EXO, 6.49, required > 0.05 ? required : 0]);
  f.calls.length = 0;
  return f;
}
const submits = (calls) => calls.filter((c) => /submit-change$/.test(c.path)).length;

test('the raise reads only product lines of the placed order, with its actual unit and total', async () => {
  const row = { Id: XL, Product2Id: P1, Quantity: 2, UnitPrice: 12, TotalLineAmount: 18.01 };
  const { core, soql } = fakeOrg({ queries: [[/FROM OrderItemSummary/, [row]]] });
  assert.deepEqual(await core.raiseLines(EXO, [XL]), [{ id: XL, productId: P1, qty: 2, unitPrice: 12, lineAmount: 18.01 }]);
  assert.deepEqual(soql(), [`SELECT Id, Product2Id, Quantity, UnitPrice, TotalLineAmount FROM OrderItemSummary WHERE OrderSummaryId = '${EXO}' AND TypeCode = 'Product' AND Id IN ('${XL}') LIMIT 20`]);
  for (const [orderId, ids] of [[EXO, ['bad']], ['bad', [XL]], [EXO, []], [EXO, Array(21).fill(XL)]]) {
    await assert.rejects(core.raiseLines(orderId, ids), /Bad exchange order or line Id/);
  }
  assert.equal(soql().length, 1);
});

const promoted = { ...RAISE, lines: [{ id: XL, quantity: 2, unitPrice: 15, lineAmount: 24.01 }] };
const stored = { id: XL, productId: P1, qty: 2, unitPrice: 12, lineAmount: 18.01 };
test('a promoted exchange keeps its nominal unit and exact odd-cent line total under a zero discount limit', async () => {
  const firstRead = Promise.withResolvers();
  const reads = [];
  const raiseLines = async (id, ids) => {
    reads.push([id, ids]);
    if (reads.length === 1) await firstRead.promise;
    return [stored];
  };
  const policyReads = [];
  const policy = async (id) => {
    if (id !== EXO) return {};
    policyReads.push(id);
    return { lines: [stored], policy: { adjust: { enforce: 'block', maxAmount: 0 } } };
  };
  const { actions, calls } = await placed({ policy, raiseLines });
  const pending = actions.run({ op: 'raise.submit', ...promoted, confirm: true });
  await new Promise(setImmediate);
  const readsBeforeRelease = [...policyReads], callsBeforeRelease = calls.length;
  firstRead.resolve();
  const result = await pending;
  assert.deepEqual(readsBeforeRelease, [EXO], 'the policy check starts while the first line read is pending');
  assert.equal(callsBeforeRelease, 0, 'Order Management waits for both checks');
  assert.deepEqual([result.raised, result.due], [6.49, 6.49]);
  assert.deepEqual(reads, [[EXO, [XL]], [EXO, [XL]]]);
  assert.equal(submits(calls), 1);
  for (const call of calls) {
    const line = call.body.orderItemSummaries[0].orderItemSummary;
    assert.deepEqual([line.Id, line.Quantity, line.UnitPrice, line.TotalLineAmount], [XL, 2, 15, 24.01]);
  }
});

test('a promoted raise needs a matching current line and agreement, including at submit', async () => {
  const badTotal = /Line amount must equal/;
  for (const baseline of [null, [], [{ ...stored, productId: P2 }], [{ ...stored, qty: 3 }], [{ ...stored, lineAmount: 18 }]]) {
    const { actions, calls } = await placed({ raiseLines: baseline && (async () => baseline) });
    await assert.rejects(actions.run({ op: 'raise.submit', ...promoted, previous: stored, confirm: true }), badTotal);
    assert.equal(calls.length, 0);
  }
  let reads = 0;
  const { actions, calls } = await placed({ raiseLines: async () => ++reads === 1 ? [stored] : [{ ...stored, lineAmount: 18 }] });
  await assert.rejects(actions.run({ op: 'change.submit', ...promoted, orderSummaryId: EXO, previous: stored, confirm: true }), badTotal);
  assert.equal(reads, 0, 'ordinary Edit cannot acquire this exception');
  await assert.rejects(actions.run({ op: 'raise.submit', ...promoted, confirm: true }), badTotal);
  assert.equal(reads, 2);
  assert.equal(submits(calls), 0, 'a line changed since its preview');
  const fresh = await placed({ raiseLines: async () => [stored] });
  const wrongAgreement = { ...promoted, lines: [{ ...promoted.lines[0], unitPrice: 16, lineAmount: 26.01 }] };
  await assert.rejects(fresh.actions.run({ op: 'raise.submit', ...wrongAgreement, confirm: true }), /unit price increase agreed/);
  assert.equal(fresh.calls.length, 0);
});

test('the exchange order policy governs the tax and price changes in a raise', async () => {
  const policy = async (id) => id === EXO ? { policyState: 'hidden' } : {};
  const { actions, calls } = await placed({ policy });
  for (const op of ['raise.preview', 'raise.submit']) {
    await assert.rejects(actions.run({ ...RAISE, op, confirm: true }), /Refused by policy/);
  }
  assert.equal(calls.length, 0);
});

// The page and the gate both work in cents: 40 pairs typed at 12.346 over the store's 12.00 are 12.35 a pair, 14.00 more, on
// the page, in the gate, on the exchange order and in what's left owed. What comes back (480.00) covers the store's prices,
// so nothing is held at placing and what's owed after is what the raise adds.
test('a price typed to a fraction of a cent: the page, the gate and what’s owed agree', async () => {
  const bd = { lines: [{ id: 'C1', productId: P1, quantity: 40, unit: 12, subtotal: 480, promotions: [], orderShare: [], tax: [], total: 480 }], totals: { total: 480 } };
  const out = goingOut(bd, { repl: [{ productId: P1, name: 'Trek socks', quantity: '40' }], chg: { [P1]: { price: '12.346' } } });
  const back = BAL({ grandTotalAmount: 480, totalAmount: 480, totalTaxAmount: 0 }), up = BAL({ grandTotalAmount: -14, totalAmount: -14, totalTaxAmount: 0, totalAdjustedProductAmount: -14 });
  const { actions } = fake([[/preview-return$/, { changeBalances: back }], ...steps(0, [[/preview-change$/, { changeBalances: up }], [/submit-change$/, { preFulfillmentChangeOrderId: CO, changeBalances: up }]])]);
  const b = { ...EX, cartTotal: out.cost, changes: changesOf(out), raise: out.raise };
  await actions.run({ op: 'exchange.preview', ...b });
  const r = await actions.run({ op: 'exchange.submit', ...b, confirm: true });
  assert.equal(r.paid, null, 'nothing held at placing');
  const done = await actions.run({ op: 'raise.submit', exchangeOrderId: EXO, reason: 'Other', lines: [{ id: XL, quantity: 40, unitPrice: 12.35, lineAmount: 494 }], confirm: true });
  assert.deepEqual([out.raise, r.raise, done.raised, done.due], [14, 14, 14, 14]);
});

test('the raise goes on the exchange order, and leaves owed exactly what it adds', async () => {
  const { actions, calls } = await placed();
  const p = await actions.run({ op: 'raise.preview', ...RAISE });
  assert.deepEqual([p.raise, p.agreed, p.fits, p.preview.grandTotal], [6.49, 6.49, true, -6.49]);
  calls.length = 0;
  const r = await actions.run({ op: 'raise.submit', ...RAISE, confirm: true });
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), [`POST ${osp(EXO)}/actions/preview-change`, `POST ${osp(EXO)}/actions/submit-change`]);
  assert.deepEqual(calls[1].body, calls[0].body, 'the submit sends what was previewed');
  const [line] = calls[1].body.orderItemSummaries, [tax] = calls[1].body.orderItemTaxLineItemSummaries;
  assert.deepEqual([line.changeType, line.orderItemSummary.Id, line.orderItemSummary.Quantity, line.orderItemSummary.UnitPrice, line.orderItemSummary.TotalLineAmount], ['Update', XL, 2, 15, 30]);
  assert.equal(tax.changeType, 'New');
  const t = tax.orderItemTaxLineItemSummary;
  assert.deepEqual([t.OrderItemSummaryId, t.Name, t.Amount], [XL, 'Sales tax', 0.49]);
  assert.ok(!('Rate' in t), 'a new tax line a raise adds carries no rate');
  assert.deepEqual([r.submitted, r.changeOrderId, r.raised, r.due], [true, CO, 6.49, 6.49], 'what it adds, not Order Management’s 30.49');
  assert.equal(r.balances.grandTotal, -6.49);
});

test('left over covers it', async () => {
  // The cart at the store's prices is 14.00 and 24.00 comes back: 10.00 is left over, nothing was held, and the raise is less.
  const { actions } = await placed({ cartTotal: 14, required: 0 });
  const r = await actions.run({ op: 'raise.submit', ...RAISE, confirm: true });
  assert.deepEqual([r.raised, r.due], [6.49, 0]);
});

test('the rounding cents go with it', async () => {
  // 0.03 over at the store's prices (tax rounding), so nothing was held: the raise owes those cents too.
  const { actions } = await placed({ cartTotal: 24.03, required: 0.03 });
  const r = await actions.run({ op: 'raise.submit', ...RAISE, confirm: true });
  assert.deepEqual([r.raised, r.due], [6.49, 6.52]);
});

test('never more than agreed', async () => {
  const { actions } = await placed({ submit: { preFulfillmentChangeOrderId: CO, changeBalances: { ...UP, grandTotalAmount: -6.52 } } });
  const r = await actions.run({ op: 'raise.submit', ...RAISE, confirm: true });
  assert.deepEqual([r.raised, r.due], [6.52, 6.49]);
});

test('a different figure changes nothing', async () => {
  const { actions, calls } = await placed({ preview: { changeBalances: { ...UP, grandTotalAmount: -8 } } });
  const p = await actions.run({ op: 'raise.preview', ...RAISE });
  assert.deepEqual([p.raise, p.agreed, p.fits], [8, 6.49, false]);
  await assert.rejects(actions.run({ op: 'raise.submit', ...RAISE, confirm: true }),
    (e) => e.message === 'Order Management’s preview puts 8.00 on the exchange order, not the 6.49 the customer agreed to, so nothing was changed' && e.code === 422);
  await assert.rejects(actions.run({ op: 'raise.submit', ...RAISE, confirm: true }), /8\.00.*6\.49/);
  assert.equal(submits(calls), 0);
});

test('a preview that lowers any part is refused', async () => {
  const { actions, calls } = await placed({ preview: { changeBalances: { ...UP, totalTaxAmount: 0.2 } } });
  assert.equal((await actions.run({ op: 'raise.preview', ...RAISE })).fits, false);
  await assert.rejects(actions.run({ op: 'raise.submit', ...RAISE, confirm: true }),
    (e) => e.message === 'Order Management’s preview takes something off the exchange order, so nothing was changed' && e.code === 422);
  assert.equal(submits(calls), 0);
  // Money it would give back is a part going down too.
  for (const k of ['totalExcessFundsAmount', 'totalRefundableAmount', 'totalAdjustedDeliveryAmount']) {
    const f = await placed({ preview: { changeBalances: { ...UP, [k]: 1 } } });
    await assert.rejects(f.actions.run({ op: 'raise.submit', ...RAISE, confirm: true }), /takes something off/, k);
    assert.equal(submits(f.calls), 0, k);
  }
  // A figure that doesn't fit says so, whatever else goes down with it.
  const both = await placed({ preview: { changeBalances: { ...UP, grandTotalAmount: -8, totalTaxAmount: 0.2 } } });
  await assert.rejects(both.actions.run({ op: 'raise.submit', ...RAISE, confirm: true }), /puts 8\.00 on the exchange order, not the 6\.49/);
});

test('product off overall is refused, even at the agreed total', async () => {
  // The gate holds each line's quantity to an agreed change's, and Order Management's preview to no part going down overall:
  // product off (+12.00) is refused even when the total comes out as agreed.
  const { actions, calls } = await placed({ preview: { changeBalances: { ...UP, totalAdjustedProductAmount: 12 } } });
  await assert.rejects(actions.run({ op: 'raise.submit', ...RAISE, confirm: true }), /takes something off/);
  assert.equal(submits(calls), 0);
});

test('each line keeps an agreed change’s quantity', async () => {
  const ONLY = (e) => e.message === 'A raise changes only the replacements’ prices and tax';
  // Two at 12.00 cut to one at 30.00 adds the same 6.00 of product (and the preview would say -6.49 as agreed): refused, unsent.
  const cut = await placed();
  await assert.rejects(cut.actions.run({ op: 'raise.submit', ...RAISE, lines: [{ id: XL, quantity: 1, unitPrice: 30, lineAmount: 30 }], confirm: true }), ONLY);
  await assert.rejects(cut.actions.run({ op: 'raise.preview', ...RAISE, lines: [{ id: XL, quantity: 1, unitPrice: 30, lineAmount: 30 }] }), ONLY);
  assert.equal(cut.calls.length, 0);
  // Two replacements agreed (two of one, one of the other, the second at the store's price): each change goes with one line.
  const XL2 = id18('10u', 8), XL3 = id18('10u', 9);
  const two = [...CHG, { productId: P2, quantity: 1, fromUnit: 10, unitPrice: 10, fromTax: 0.83, tax: 0.83 }];
  const line = (id, quantity, unitPrice) => ({ id, quantity, unitPrice, lineAmount: quantity * unitPrice });
  const f = await placed({ changes: two });
  await assert.rejects(f.actions.run({ op: 'raise.submit', ...RAISE, lines: [line(XL, 2, 15), line(XL2, 2, 10)], confirm: true }), ONLY, 'a change used twice');
  await assert.rejects(f.actions.run({ op: 'raise.submit', ...RAISE, lines: [line(XL, 2, 15), line(XL2, 1, 10), line(XL3, 1, 10)], confirm: true }), ONLY, 'a third line beyond the changes');
  assert.equal(f.calls.length, 0);
  const r = await f.actions.run({ op: 'raise.submit', ...RAISE, lines: [line(XL2, 1, 10), line(XL, 2, 15)], confirm: true });
  assert.deepEqual([r.raised, r.due], [6.49, 6.49]);
});

test('a raise with no answer may have landed, and isn’t sent again', async () => {
  // A tax-only raise: a repeat would preview only its new tax line again, as agreed, so only the gate's mark stops it.
  const TAX_ONLY = { exchangeOrderId: EXO, reason: 'Other', newTaxes: [{ lineId: XL, name: 'Sales tax', amount: 6.49 }] };
  for (const slow of [Object.assign(new Error('Salesforce took too long to answer. Check the order before trying again.'), { code: 504 }), new TypeError('fetch failed')]) {
    const f = await placed({ submit: () => { throw slow; } });
    await assert.rejects(f.actions.run({ op: 'raise.submit', ...TAX_ONLY, confirm: true }),
      (e) => e.unsure === true && /may already have the agreed changes/.test(e.message) && e.code === 504, slow.message);
    for (const op of ['raise.submit', 'raise.preview'])
      await assert.rejects(f.actions.run({ op, ...TAX_ONLY, confirm: true }),
        (e) => e.message === 'The exchange order may already have the agreed changes: check it before trying again' && e.code === 422, op);
    assert.equal(submits(f.calls), 1, slow.message);
  }
});

test('a raise in flight goes once', async () => {
  const { actions, calls } = await placed();
  // Started together, without waiting: only the first goes; the second submit and a preview are refused and send nothing.
  const [first, second, preview] = await Promise.allSettled([actions.run({ op: 'raise.submit', ...RAISE, confirm: true }),
    actions.run({ op: 'raise.submit', ...RAISE, confirm: true }), actions.run({ op: 'raise.preview', ...RAISE })]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(first.value.raised, 6.49);
  for (const r of [second, preview]) {
    assert.equal(r.status, 'rejected');
    assert.match(r.reason.message, /already going on/);
    assert.deepEqual([r.reason.message, r.reason.code], ['The agreed changes are already going on this exchange order', 422]);
  }
  assert.equal(submits(calls), 1);
  assert.equal(calls.filter((c) => /preview-change$/.test(c.path)).length, 1);
  // A submit that fails leaves the raise to go again.
  let n = 0;
  const again = await placed({ submit: () => (n++ ? { preFulfillmentChangeOrderId: CO, changeBalances: UP } : { status: 500, body: [{ errorCode: 'UNKNOWN_EXCEPTION', message: 'Something went wrong' }] }) });
  await assert.rejects(again.actions.run({ op: 'raise.submit', ...RAISE, confirm: true }), /Something went wrong/);
  assert.equal((await again.actions.run({ op: 'raise.submit', ...RAISE, confirm: true })).raised, 6.49);
  assert.equal(submits(again.calls), 2);
});

test('the warehouse has it', async () => {
  const WAREHOUSE = 'You can\'t change items that are already associated with a fulfillment order';
  const { actions, calls } = await placed({ preview: { status: 400, body: [{ errorCode: 'INVALID_INPUT', message: WAREHOUSE }] } });
  await assert.rejects(actions.run({ op: 'raise.submit', ...RAISE, confirm: true }), (e) => e.message === WAREHOUSE);
  assert.equal(submits(calls), 0);
});

test('only once, only prices and tax, only with the tick', async () => {
  const { actions, calls } = await placed();
  await assert.rejects(actions.run({ op: 'raise.submit', ...RAISE }), /confirm/);
  for (const k of ['add', 'newGroups', 'groups', 'adjustments', 'newAdjustments'])
    await assert.rejects(actions.run({ op: 'raise.submit', ...RAISE, [k]: [{}], confirm: true }), (e) => e.message === 'A raise changes only the replacements’ prices and tax', k);
  await assert.rejects(actions.run({ op: 'raise.preview', ...RAISE, add: [{}] }), /only the replacements’ prices and tax/);
  assert.equal(calls.length, 0, 'nothing sent');
  await actions.run({ op: 'raise.submit', ...RAISE, confirm: true });
  await assert.rejects(actions.run({ op: 'raise.submit', ...RAISE, confirm: true }), (e) => /already/.test(e.message) && e.code === 422);
  await assert.rejects(actions.run({ op: 'raise.preview', ...RAISE }), /already on this exchange order/);
  assert.equal(submits(calls), 1);
});

test('a gate that didn\'t place it refuses', async () => {
  // The page reloaded between placing and the raise (or it was placed elsewhere): nothing is sent.
  const { actions, calls } = fake(steps());
  // It sends people to the exchange order's page, never to Edit on it (whose pay-after holds the order's "missing").
  const UNKNOWN = 'This exchange order’s agreed changes aren’t known here: the page was reloaded, or it was placed elsewhere. Open the exchange order to see it.';
  await assert.rejects(actions.run({ op: 'raise.submit', ...RAISE, confirm: true }), (e) => e.message === UNKNOWN && e.code === 422);
  await assert.rejects(actions.run({ op: 'raise.preview', ...RAISE }), /aren’t known here/);
  assert.equal(calls.length, 0);
  // Nor one this gate placed without a raise.
  await actions.run({ op: 'exchange.submit', ...EX, confirm: true });
  calls.length = 0;
  await assert.rejects(actions.run({ op: 'raise.submit', ...RAISE, confirm: true }), /aren’t known here/);
  assert.equal(calls.length, 0);
});

// ---------- the raise's payment (raisepay.preview / raisepay.submit) ----------
// What the raise left owed is held on one of the customer's cards (here the order's card on file, which the exchange order
// hasn't got) and added to the exchange order, once. Never the exchange order's "missing" (30.49), the whole order's.
const PAYRAISE = { exchangeOrderId: EXO, amount: 6.49, use: { paymentSummaryId: OPS1 } };
const CARD = { holder: 'Avery Chen', number: '4111 1111 1111 1111', cvv: '123', month: 12, year: new Date().getFullYear() + 2 };
const BILL = { street: '1 Main', city: 'Austin', state: 'TX', postalCode: '78701', country: 'US' };
const holds = (calls) => calls.filter((c) => /authorizations$/.test(c.path));
async function raisedUp(o) {
  const f = await placed(o);
  await f.actions.run({ op: 'raise.submit', ...RAISE, confirm: true });
  f.calls.length = 0;
  return f;
}

test('the raise\'s payment is exactly what it left owed, on the exchange order', async () => {
  const { actions, calls } = await raisedUp();
  assert.deepEqual(await actions.run({ op: 'raisepay.preview', ...PAYRAISE }), { op: 'raisepay.preview', preview: { amount: 6.49, on: { label: 'Visa - 4242' } } });
  assert.equal(calls.length, 0, 'a preview sends nothing');
  await assert.rejects(actions.run({ op: 'raisepay.submit', ...PAYRAISE }), /confirm/);
  assert.equal(calls.length, 0);
  const r = await actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true });
  assert.deepEqual(calls.map((c) => c.path), ['/commerce/payments/authorizations', '/commerce/order-management/order-payment-summaries']);
  const { effectiveDate, idempotencyKey } = calls[0].body;
  assert.deepEqual(calls[0].body, { amount: 6.49, currencyIsoCode: 'USD', accountId: ACC, effectiveDate, paymentGatewayId: GW2, paymentMethod: { id: PM1 }, idempotencyKey },
    'on the card’s own method and gateway');
  assert.deepEqual(calls[1].body, { orderSummaryId: EXO, paymentAuthorizationId: PA2 });
  assert.deepEqual(calls.map((c) => c.scope), [{ orderSummaryId: EXO }, { orderSummaryId: EXO }]);
  assert.deepEqual(r, { op: 'raisepay.submit', submitted: true, amount: 6.49, paymentSummaryId: OPS9, authorizationId: PA2, on: { label: 'Visa - 4242' } });
  // In the exchange order's currency, not the order's it came from.
  const eur = await raisedUp({ facts: { ...FACTS, [EXO]: { ...FACTS[EXO], currency: 'EUR' } } });
  await eur.actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true });
  assert.equal(holds(eur.calls)[0].body.currencyIsoCode, 'EUR');
});

test('never the exchange order\'s "missing"', async () => {
  const { actions, calls } = await raisedUp();
  for (const amount of [30.49, 6, 6.5]) {
    await assert.rejects(actions.run({ op: 'raisepay.submit', ...PAYRAISE, amount, confirm: true }), (e) => /exactly.*6\.49/.test(e.message) && e.message === 'Take exactly what the change left owed: 6.49', String(amount));
    await assert.rejects(actions.run({ op: 'raisepay.preview', ...PAYRAISE, amount }), /exactly.*6\.49/);
  }
  assert.equal(calls.length, 0, 'nothing sent');
});

test('once', async () => {
  const { actions, calls } = await raisedUp();
  await actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true });
  await assert.rejects(actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true }), (e) => /already paid/.test(e.message) && e.message === 'The change is already paid for' && e.code === 422);
  await assert.rejects(actions.run({ op: 'raisepay.preview', ...PAYRAISE }), /already paid/);
  assert.equal(holds(calls).length, 1);
  // Started together, without waiting: only the first holds anything.
  const two = await raisedUp();
  const [first, second] = await Promise.allSettled([two.actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true }), two.actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true })]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(second.status, 'rejected');
  assert.deepEqual([second.reason.message, second.reason.code], ['The change is already being paid for', 422]);
  assert.equal(holds(two.calls).length, 1);
});

test('nothing owed, nothing taken', async () => {
  // The cart at the store's prices is 14.00 and 24.00 comes back: the 10.00 left over covers the raise.
  const { actions, calls } = await raisedUp({ cartTotal: 14, required: 0 });
  for (const amount of [0, 6.49]) {
    await assert.rejects(actions.run({ op: 'raisepay.submit', ...PAYRAISE, amount, confirm: true }), (e) => /Nothing is owed/.test(e.message) && e.message === 'Nothing is owed for the change');
    await assert.rejects(actions.run({ op: 'raisepay.preview', ...PAYRAISE, amount }), /Nothing is owed/);
  }
  assert.equal(calls.length, 0);
});

test('a hold that can\'t go on the exchange order is released', async () => {
  const { actions, calls } = await raisedUp({ attach: { status: 422, body: [{ errorCode: 'INVALID_INPUT', message: 'The payment authorization can’t be used here' }] } });
  await assert.rejects(actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true }),
    (e) => e.released === true && e.declined === true && /wasn’t added to the order/.test(e.message) && /The hold was released\./.test(e.message));
  const rev = calls.find((c) => /reversals$/.test(c.path));
  assert.equal(rev.path, `/commerce/payments/authorizations/${PA2}/reversals`);
  const { effectiveDate, idempotencyKey } = rev.body;
  assert.deepEqual(rev.body, { amount: 6.49, accountId: ACC, effectiveDate, idempotencyKey });
  assert.deepEqual(rev.scope, { orderSummaryId: EXO });
});

test('a gate that didn\'t place it refuses the payment', async () => {
  // The page reloaded between placing and the raise's payment (or it was placed elsewhere): nothing is held, least of all the
  // exchange order's "missing".
  const waiting = (e) => e.message === 'No agreed change on this exchange order is waiting for its payment' && e.code === 422;
  const { actions, calls } = fake(steps());
  await assert.rejects(actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true }), waiting);
  await assert.rejects(actions.run({ op: 'raisepay.submit', ...PAYRAISE, amount: 30.49, confirm: true }), /waiting for its payment/);
  await assert.rejects(actions.run({ op: 'raisepay.preview', ...PAYRAISE }), /waiting for its payment/);
  assert.equal(calls.length, 0);
  // Placed here, but the raise isn't on yet, or is still going on.
  const early = await placed();
  await assert.rejects(early.actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true }), waiting);
  const [raised, paid] = await Promise.allSettled([early.actions.run({ op: 'raise.submit', ...RAISE, confirm: true }), early.actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true })]);
  assert.equal(raised.status, 'fulfilled');
  assert.equal(paid.status, 'rejected');
  assert.ok(waiting(paid.reason), paid.reason.message);
  assert.equal(holds(early.calls).length, 0);
  // The card is checked before anything else.
  await assert.rejects(fake(steps()).actions.run({ op: 'raisepay.submit', ...PAYRAISE, use: {}, confirm: true }), /Choose the card/);
});

test('only on the exchange’s own customer’s orders', async () => {
  const other = id18('001', 2), refused = (e) => e.message === 'The exchange order and the order it came from aren’t both this customer’s, so nothing was taken' && e.code === 422;
  // The exchange order's customer, then the order's it came from, read after the exchange was placed.
  for (const id of [EXO, OS]) {
    const facts = { ...FACTS }, { actions, calls } = await raisedUp({ facts });
    facts[id] = { ...FACTS[id], accountId: other };
    for (const op of ['raisepay.submit', 'raisepay.preview']) await assert.rejects(actions.run({ op, ...PAYRAISE, confirm: true }), refused, `${id} ${op}`);
    assert.equal(calls.length, 0);
    // Refused, it can go again once they're the customer's.
    facts[id] = FACTS[id];
    assert.equal((await actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true })).amount, 6.49);
  }
});

// A hold from the last few minutes on no order refuses another, as Take the payment's does, but as the order's state (422):
// the page reads a 409 as the sign-in guard.
test('a loose hold on the customer refuses the raise’s payment with 422', async () => {
  const facts = { ...FACTS }, { actions, calls } = await raisedUp({ facts });
  facts[EXO] = { ...FACTS[EXO], looseHolds: [{ id: id18('0Xc', 9), number: 'PA-0009', amount: 26.4, at: new Date(Date.now() - 3 * 60e3).toISOString() }] };
  const LOOSE = 'A hold of 26.40 (PA-0009) was placed on this customer’s card in the last few minutes and isn’t on any order. Add it to the order or release it in Salesforce before taking another.';
  for (const op of ['raisepay.preview', 'raisepay.submit'])
    await assert.rejects(actions.run({ op, ...PAYRAISE, confirm: true }), (e) => e.message === LOOSE && e.code === 422, op);
  assert.equal(calls.length, 0, 'nothing sent');
  // Once it's dealt with, the payment goes.
  facts[EXO] = FACTS[EXO];
  assert.equal((await actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true })).amount, 6.49);
});

test('a card on both orders is taken by either one’s payment summary', async () => {
  // The exchange's own hold put the order's card on the exchange order too, under a payment summary of its own. The page
  // names the card by the order's summary; the exchange order's names the same card.
  const OPS2 = id18('0bM', 2), facts = { ...FACTS, [EXO]: { ...FACTS[EXO], cards: [{ paymentSummaryId: OPS2, paymentMethodId: PM1, gatewayId: GW2, label: 'Visa - 4242' }] } };
  for (const paymentSummaryId of [OPS1, OPS2]) {
    const { actions, calls } = await raisedUp({ facts }), use = { paymentSummaryId };
    assert.deepEqual((await actions.run({ op: 'raisepay.preview', ...PAYRAISE, use })).preview, { amount: 6.49, on: { label: 'Visa - 4242' } }, paymentSummaryId);
    const r = await actions.run({ op: 'raisepay.submit', ...PAYRAISE, use, confirm: true });
    assert.deepEqual([r.submitted, r.amount, r.paymentSummaryId], [true, 6.49, OPS9], paymentSummaryId);
    const [h] = holds(calls);
    assert.deepEqual([h.body.amount, h.body.paymentMethod, h.body.paymentGatewayId, h.scope], [6.49, { id: PM1 }, GW2, { orderSummaryId: EXO }], paymentSummaryId);
  }
});

test('a payment with no sure answer isn’t taken again', async () => {
  const unsure = 'The change’s payment may already be on the exchange order: check its payments before taking it again';
  const cases = {
    // Held, the attach's answer lost, and the release failed too: the hold may be live, or on the exchange order.
    'attach and release fail': { attach: { status: 500, body: [{ errorCode: 'UNKNOWN_EXCEPTION', message: 'down' }] }, reverse: { status: 500, body: [{ message: 'down' }] } },
    // The hold itself had no answer.
    'no answer to the hold': { hold: { status: 503, body: [{ errorCode: 'SERVER_UNAVAILABLE', message: 'Unavailable' }] } },
  };
  for (const [name, o] of Object.entries(cases)) {
    const { actions, calls } = await raisedUp(o);
    await assert.rejects(actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true }), (e) => e.unsure === true && e.declined !== true, name);
    calls.length = 0;
    for (const use of [PAYRAISE.use, { card: CARD, billing: BILL }])
      for (const op of ['raisepay.submit', 'raisepay.preview'])
        await assert.rejects(actions.run({ op, ...PAYRAISE, use, confirm: true }), (e) => /may already be on/.test(e.message) && e.message === unsure && e.code === 422, `${name} ${op}`);
    assert.equal(calls.length, 0, name);
  }
});

test('a definite failure leaves it to go again on another card', async () => {
  const once = (first, then) => { let n = 0; return () => (n++ ? then : first); };
  const cases = {
    'released': { attach: once({ status: 422, body: [{ errorCode: 'INVALID_INPUT', message: 'Not this one' }] }, ATTACHED) },
    'declined': { hold: once({ ...HELD2, gatewayResponse: { salesforceResultCode: 'Decline', gatewayMessage: 'Do not honor' } }, HELD2) },
  };
  for (const [name, o] of Object.entries(cases)) {
    const { actions, calls } = await raisedUp(o);
    await assert.rejects(actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true }), (e) => e.declined === true && !e.unsure, name);
    calls.length = 0;
    const r = await actions.run({ op: 'raisepay.submit', ...PAYRAISE, use: { card: CARD, billing: BILL }, confirm: true });
    assert.deepEqual([r.submitted, r.amount, r.on], [true, 6.49, { last4: '1111' }], name);
    assert.deepEqual(calls.map((c) => c.path), ['/commerce/payments/payment-methods', '/commerce/payments/authorizations', '/commerce/order-management/order-payment-summaries'], name);
    assert.equal(calls[0].body.paymentGatewayId, GW1, 'a new card goes through the store’s gateway');
    assert.ok(!JSON.stringify(r).includes('4111111111111111'));
    await assert.rejects(actions.run({ op: 'raisepay.submit', ...PAYRAISE, confirm: true }), /already paid/);
  }
});

test('a raise with no sure answer takes no payment', async () => {
  const { actions, calls } = await placed({ submit: () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(actions.run({ op: 'raise.submit', ...RAISE, confirm: true }), (e) => e.unsure === true);
  calls.length = 0;
  for (const op of ['raisepay.submit', 'raisepay.preview'])
    await assert.rejects(actions.run({ op, ...PAYRAISE, confirm: true }), (e) => e.message === 'The exchange order may already have the agreed changes: check it before trying again' && e.code === 422, op);
  assert.equal(calls.length, 0);
});
