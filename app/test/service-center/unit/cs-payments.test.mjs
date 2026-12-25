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
// Taking what an order is missing (pay.preview / pay.submit in om-actions-payments.js): a hold on the card on file or on a
// new card, added to the order as a new order payment summary. The gate reads the order's payment facts itself (what's
// missing, its cards, its store's gateway) and sends a card's details to the tokenizer only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActions, allowed } from "../../../public/service-center/actions/om-actions.js";
import { relayChecked } from "../../support/apex-source.mjs";
import { readFileSync } from "../../support/source-view.mjs";
import { errorBody, errorFrom } from "../../../public/shared/transport/om-http.js";

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const OS = id18('1Os', 1), ACC = id18('001', 1), WS = id18('0ZE', 1), OPS1 = id18('0bM', 1), OPS9 = id18('0bM', 9), PM1 = id18('03O', 1), PMNEW = id18('03O', 7);
const GW1 = id18('0b0', 1), GW2 = id18('0b0', 2), PA1 = id18('0Xc', 1), LOG1 = id18('0Xt', 1), ORIG = id18('801', 1);
const PAY = '/commerce/payments';
const FACTS = { orderSummaryId: OS, accountId: ACC, currency: 'USD', originalOrderId: ORIG, storeId: WS, gatewayId: GW1,
  cards: [{ paymentSummaryId: OPS1, paymentMethodId: PM1, gatewayId: GW2, label: 'Visa - 4242' }], money: { missing: 26.4, flags: [{ kind: 'missing', amount: 26.4 }] } };
const YEAR = new Date().getFullYear();
const CARD = { holder: 'Avery Chen', number: '4111 1111 1111 1111', cvv: '123', month: 12, year: YEAR + 2 };
const BILL = { street: '1 Main', city: 'Austin', state: 'TX', postalCode: '78701', country: 'US' };
const OK = {
  auth: { paymentAuthorization: { id: PA1, status: 'Processed', amount: 26.4 }, gatewayResponse: { salesforceResultCode: 'Success', gatewayMessage: 'Approved' }, paymentGatewayLogs: [{ id: LOG1 }], paymentMethod: { id: PM1 } },
  token: { paymentMethod: { id: PMNEW, status: 'Active' }, gatewayResponse: { salesforceResultCode: 'Success' } },
  attach: { success: true, orderPaymentSummaryId: OPS9 },
  reverse: { paymentAuthAdjustment: { id: id18('9Lv', 1) }, gatewayResponse: { salesforceResultCode: 'Success' } },
};
const STD = [[/payment-methods$/, OK.token], [/authorizations$/, OK.auth], [/order-payment-summaries$/, OK.attach], [/reversals$/, OK.reverse]];

function fake(answers = STD, facts = FACTS) {
  const calls = [];
  const send = async (method, path, body, scope) => {
    calls.push({ method, path, body, scope });
    const hit = answers.find(([re]) => re.test(`${method} ${path}`));
    if (!hit) throw new Error(`Unexpected call ${method} ${path}`);
    const a = typeof hit[1] === 'function' ? hit[1]({ method, path, body }) : hit[1];
    return a && typeof a.status === 'number' ? a : { status: 200, body: a };
  };
  return { actions: createActions({ send: relayChecked(send), payments: async () => (typeof facts === 'function' ? facts() : facts) }), calls };
}
const onFile = (more = {}) => ({ op: 'pay.submit', orderSummaryId: OS, amount: 26.4, use: { paymentSummaryId: OPS1 }, confirm: true, ...more });
const newCard = (card = CARD, more = {}) => ({ op: 'pay.submit', orderSummaryId: OS, amount: 26.4, use: { card, billing: BILL }, confirm: true, ...more });

test('the four payment calls are on the allowlist and nothing near them is', () => {
  for (const p of [`${PAY}/payment-methods`, `${PAY}/authorizations`, `${PAY}/authorizations/${PA1}/reversals`, '/commerce/order-management/order-payment-summaries']) assert.ok(allowed('POST', p), p);
  for (const p of [`${PAY}/payment-methods/x`, `${PAY}/authorizations?x=1`, `${PAY}/authorizations/${PA1}/captures`, `${PAY}/sales`, '/commerce/order-management/order-payment-summaries/x']) assert.ok(!allowed('POST', p), p);
  assert.ok(!allowed('GET', `${PAY}/authorizations`));
});

test('a card on file is held on its own payment method and gateway, then added to the order', async () => {
  const { actions, calls } = fake();
  const r = await actions.run(onFile());
  assert.deepEqual(calls.map((c) => c.path), [`${PAY}/authorizations`, '/commerce/order-management/order-payment-summaries']);
  const { effectiveDate, idempotencyKey } = calls[0].body;
  assert.match(effectiveDate, /^\d{4}-\d\d-\d\dT/);
  assert.ok(typeof idempotencyKey === 'string' && idempotencyKey.length >= 16);
  assert.deepEqual(calls[0].body, { amount: 26.4, currencyIsoCode: 'USD', accountId: ACC, effectiveDate, paymentGatewayId: GW2, paymentMethod: { id: PM1 }, idempotencyKey });
  assert.deepEqual(calls[1].body, { orderSummaryId: OS, paymentAuthorizationId: PA1 });
  assert.deepEqual(calls.map((c) => c.scope), [{ orderSummaryId: OS }, { orderSummaryId: OS }], 'each call names the order it’s for, for the relay');
  assert.deepEqual(r, { op: 'pay.submit', submitted: true, amount: 26.4, paymentSummaryId: OPS9, authorizationId: PA1, on: { label: 'Visa - 4242' } });
});

test('a new card goes only to the tokenizer, and the hold is on the token', async () => {
  const { actions, calls } = fake();
  const r = await actions.run(newCard());
  assert.equal(calls[0].path, `${PAY}/payment-methods`);
  assert.equal(calls[0].body.cardPaymentMethod.cardNumber, '4111111111111111');
  assert.deepEqual(calls[0].body, { paymentGatewayId: GW1, cardPaymentMethod: { cardHolderName: 'Avery Chen', cardNumber: '4111111111111111', cvv: '123', expiryMonth: 12, expiryYear: YEAR + 2, accountId: ACC },
    address: { street: '1 Main', city: 'Austin', state: 'TX', postalCode: '78701', country: 'US' } });
  assert.equal(calls[1].path, `${PAY}/authorizations`);
  assert.equal(calls[1].body.cardPaymentMethod, undefined);
  assert.deepEqual(calls[1].body.paymentMethod, { id: PMNEW });
  assert.equal(calls[1].body.paymentGatewayId, GW1, 'a new card goes through the store’s gateway');
  assert.ok(!JSON.stringify(r).includes('4111111111111111'));
  assert.deepEqual(r.on, { last4: '1111' });
  const pv = await actions.run({ ...newCard(), op: 'pay.preview', confirm: undefined });
  assert.deepEqual(pv, { op: 'pay.preview', preview: { amount: 26.4, on: { last4: '1111' } } });
  assert.ok(!JSON.stringify(pv).includes('4111111111111111'));
});

test('more or less than what’s missing, a card not on the order, or no gateway is refused before anything is sent', async () => {
  const cases = [[onFile({ amount: 30 }), /exactly what’s missing: 26\.40/], [onFile({ amount: 20 }), /exactly what’s missing/],
    [onFile({ use: { paymentSummaryId: id18('0bM', 5) } }), /isn’t on this order/], [onFile({ use: {} }), /Choose the card/]];
  for (const [b, re] of cases) {
    const { actions, calls } = fake();
    await assert.rejects(actions.run(b), re);
    assert.equal(calls.length, 0);
  }
  const { actions, calls } = fake(STD, { ...FACTS, gatewayId: null });
  await assert.rejects(actions.run(newCard()), /no payment gateway/);
  assert.equal(calls.length, 0);
});

test('a declined card places no hold and says so', async () => {
  for (const auth of [{ ...OK.auth, gatewayResponse: { salesforceResultCode: 'Decline', gatewayMessage: 'Do not honor' } }, { error: { message: 'Card declined', errorCode: 'DECLINED' } }]) {
    const { actions, calls } = fake([[/authorizations$/, auth], [/order-payment-summaries$/, OK.attach]]);
    await assert.rejects(actions.run(onFile()), (e) => e.declined === true && e.code === 402 && /Do not honor|declined/i.test(e.message));
    assert.ok(!calls.some((c) => /order-payment-summaries/.test(c.path)));
  }
  const tokenDeclined = fake([[/payment-methods$/, { gatewayResponse: { salesforceResultCode: 'Decline', gatewayMessage: 'Invalid card 4111111111111111' } }]]);
  await assert.rejects(tokenDeclined.actions.run(newCard()), (e) => e.declined === true && !e.message.includes('4111111111111111'));
  assert.deepEqual(tokenDeclined.calls.map((c) => c.path), [`${PAY}/payment-methods`]);
});

test('a hold that can’t be added to the order is released', async () => {
  const { actions, calls } = fake([[/authorizations$/, OK.auth], [/order-payment-summaries$/, { success: false, errors: [{ message: 'x' }] }], [/reversals$/, OK.reverse]]);
  await assert.rejects(actions.run(onFile()), (e) => e.declined === true && e.released === true && /wasn’t added to the order/.test(e.message));
  const rev = calls.find((c) => /reversals$/.test(c.path));
  assert.equal(rev.path, `${PAY}/authorizations/${PA1}/reversals`);
  const { effectiveDate, idempotencyKey } = rev.body;
  assert.deepEqual(rev.body, { amount: 26.4, accountId: ACC, effectiveDate, idempotencyKey });
});

test('a hold that can’t be added or released says which hold it is', async () => {
  const { actions } = fake([[/authorizations$/, OK.auth], [/order-payment-summaries$/, { success: false, errors: [{ message: 'x' }] }], [/reversals$/, { status: 500, body: [{ message: 'down' }] }]]);
  await assert.rejects(actions.run(onFile()), (e) => e.released === false && e.message.includes(PA1) && e.declined !== true, 'a hold still live is never offered another card');
});

test('a failed payment facts read refuses with nothing sent', async () => {
  const { actions, calls } = fake(STD, () => { throw new Error('boom'); });
  await assert.rejects(actions.run(onFile()), (e) => e.code === 503 && /couldn’t be checked, so nothing was sent/.test(e.message));
  assert.equal(calls.length, 0);
  const none = createActions({ send: async () => { throw new Error('sent'); } });
  await assert.rejects(none.run(onFile()), (e) => e.code === 503);
});

test('a submit without confirm is refused', async () => {
  const { actions, calls } = fake();
  await assert.rejects(actions.run(onFile({ confirm: false })), /confirm/);
  assert.equal(calls.length, 0);
});

test('a second Take after the first is refused because nothing is missing', async () => {
  const { actions, calls } = fake(STD, { ...FACTS, money: { missing: 0, flags: [] } });
  await assert.rejects(actions.run(onFile()), /Nothing is missing on this order/);
  assert.equal(calls.length, 0);
});

test('a submit whose amount no longer matches what’s missing is refused', async () => {
  let n = 0;
  const { actions, calls } = fake(STD, () => (n++ === 0 ? FACTS : { ...FACTS, money: { missing: 10, flags: [{ kind: 'missing', amount: 10 }] } }));
  await actions.run({ ...onFile(), op: 'pay.preview', confirm: undefined });
  await assert.rejects(actions.run(onFile()), /exactly what’s missing: 10\.00/);
  assert.equal(calls.length, 0);
});

test('a card typed with spaces is sent as digits, and an expired one is refused', async () => {
  const { actions, calls } = fake();
  await actions.run(newCard({ ...CARD, number: '4111-1111 1111-1111' }));
  assert.equal(calls[0].body.cardPaymentMethod.cardNumber, '4111111111111111');
  const month = new Date().getMonth(); // last month, 1-based
  const expired = month === 0 ? { ...CARD, month: 12, year: YEAR - 1 } : { ...CARD, month, year: YEAR };
  const b = fake();
  await assert.rejects(b.actions.run(newCard(expired)), /expir/i);
  assert.equal(b.calls.length, 0);
  await assert.rejects(b.actions.run(newCard({ ...CARD, number: '4111 1111 1111 1112' })), /card number/);
  await assert.rejects(b.actions.run(newCard({ ...CARD, cvv: '12' })), /security code/);
  assert.equal(b.calls.length, 0);
});

test('a hold is in the order’s currency', async () => {
  const { actions, calls } = fake(STD, { ...FACTS, currency: 'EUR' });
  await actions.run(onFile());
  assert.equal(calls[0].body.currencyIsoCode, 'EUR');
});

test('a hold that took too long isn’t called declined, so it isn’t taken twice', async () => {
  // As the transports throw a write that timed out (slowWrite in om-http.js), and as Salesforce answers a gateway that did.
  const slow = () => { throw Object.assign(new Error('Salesforce took too long to answer. Check the order before trying again.'), { code: 504 }); };
  for (const answer of [slow, { status: 504, body: [{ message: 'timed out' }] }, { status: 500, body: [{ message: 'gateway error' }] }]) {
    const { actions, calls } = fake([[/authorizations$/, answer]]);
    await assert.rejects(actions.run(onFile()), (e) => e.declined !== true && (e.code === 504 || e.httpStatus >= 500) && /took too long|timed out|gateway error/.test(e.message));
    assert.ok(!calls.some((c) => /order-payment-summaries|reversals/.test(c.path)));
  }
});

test('an authorize with no answer, or one the relay couldn’t finish, is unsure, not declined', async () => {
  const dropped = () => { throw new TypeError('Failed to fetch'); };
  for (const answer of [dropped, { status: 400, body: [{ errorCode: 'ACTION_FAILED', message: 'Read timed out' }] }, { status: 429, body: [{ message: 'busy' }] }]) {
    const { actions, calls } = fake([[/authorizations$/, answer]]);
    await assert.rejects(actions.run(onFile()), (e) => e.declined !== true && e.unsure === true);
    assert.ok(!calls.some((c) => /order-payment-summaries|reversals/.test(c.path)));
  }
});

test('a refusal before the gateway says why, and isn’t offered as a decline', async () => {
  const { actions } = fake([[/authorizations$/, { status: 422, body: [{ errorCode: 'PAYMENT_REFUSED', message: 'Refused: that card isn’t the customer’s' }] }]]);
  await assert.rejects(actions.run(onFile()), (e) => e.declined !== true && e.unsure !== true && /isn’t the customer’s/.test(e.message));
});

test('a hold the gateway didn’t settle is released and named, and not offered as a decline', async () => {
  for (const code of ['Indeterminate', 'RequiresReview', 'SystemError']) {
    const { actions, calls } = fake([[/authorizations$/, { ...OK.auth, gatewayResponse: { salesforceResultCode: code } }], [/reversals$/, OK.reverse]]);
    await assert.rejects(actions.run(onFile()), (e) => e.declined !== true && e.unsure === true && e.released === true && e.message.includes(PA1), code);
    assert.ok(calls.some((c) => /reversals$/.test(c.path)) && !calls.some((c) => /order-payment-summaries/.test(c.path)));
  }
  const { actions } = fake([[/authorizations$/, { ...OK.auth, gatewayResponse: { salesforceResultCode: 'Indeterminate' } }], [/reversals$/, { status: 500, body: [{ message: 'down' }] }]]);
  await assert.rejects(actions.run(onFile()), (e) => e.released === false && e.message.includes(PA1) && /release it in Salesforce/.test(e.message));
});

test('a hold from the last minutes that isn’t on any order stops another, before anything is sent', async () => {
  const looseHolds = [{ id: id18('0Xc', 9), number: 'PA-0009', amount: 26.4, at: new Date(Date.now() - 3 * 60e3).toISOString() }];
  const { actions, calls } = fake(STD, { ...FACTS, looseHolds });
  for (const op of ['pay.preview', 'pay.submit']) await assert.rejects(actions.run(onFile({ op })), (e) => /isn’t on any order/.test(e.message) && e.message.includes('PA-0009') && e.declined !== true, op);
  assert.equal(calls.length, 0);
});

test('what the local server answers keeps a decline, a released hold and an unsure outcome for the page', () => {
  const e = Object.assign(new Error('The card was declined'), { code: 402, declined: true, released: true, kind: 'x' });
  const b = errorBody(e);
  assert.deepEqual(b, { error: 'The card was declined', kind: 'x', declined: true, released: true });
  const back = errorFrom(b, 402);
  assert.deepEqual([back.message, back.status, back.declined, back.released], ['The card was declined', 402, true, true]);
  assert.equal(errorFrom({ error: 'x', unsure: true }, 502).unsure, true);
  assert.deepEqual(errorFrom({ error: 'x', duplicates: ['001'], allowSave: false }, 409).duplicates, ['001']);
  // Both ends use them: the server's error answer and the page's fetch.
  const src = (f) => readFileSync(new URL(f, new URL("../../", import.meta.url)), 'utf8');
  assert.match(src('../server.mjs'), /errorBody\(e\)/);
  assert.match(src('../public/service/app.js'), /errorFrom\(/);
});

test('an amount is held to the cent: rounding to what’s missing passes, a cent more or an unreadable amount is refused', async () => {
  for (const amount of [26.4, '26.40', 26.404, 26.395]) {
    const { actions, calls } = fake();
    const r = await actions.run(onFile({ amount }));
    assert.equal(r.amount, 26.4, `${amount} is taken as 26.40`);
    assert.equal(calls.find((c) => /authorizations$/.test(c.path)).body.amount, 26.4);
  }
  for (const [amount, re] of [[26.41, /exactly what’s missing: 26\.40/], [26.39, /exactly what’s missing/], [0, /exactly what’s missing|nothing to take/], [-26.4, /0 or more/], ['', /0 or more/], [null, /0 or more/], ['abc', /0 or more/], [NaN, /0 or more/], [1e10, /0 or more/]]) {
    const { actions, calls } = fake();
    await assert.rejects(actions.run(onFile({ amount })), re, `${amount} is refused`);
    assert.equal(calls.length, 0, `${amount} sends nothing`);
  }
});

test('a payment preview sends nothing to the gateway, and previews and submits take the same checks', async () => {
  const { actions, calls } = fake();
  const preview = await actions.run({ ...onFile(), op: 'pay.preview', confirm: undefined });
  assert.equal(calls.length, 0, 'a preview places no hold and tokenizes nothing');
  assert.deepEqual(preview, { op: 'pay.preview', preview: { amount: 26.4, on: { label: 'Visa - 4242' } } });
  const bad = fake();
  await assert.rejects(bad.actions.run({ ...onFile({ amount: 30 }), op: 'pay.preview', confirm: undefined }), /exactly what’s missing/);
  assert.equal(bad.calls.length, 0);
});

test('a card with a missing or malformed field, or a billing address without a country, is refused before the tokenizer', async () => {
  for (const [card, billing, re] of [
    [{ ...CARD, holder: '' }, BILL, /Name on card is required$/], [{ ...CARD, number: '' }, BILL, /Check the card number$/],
    [{ ...CARD, cvv: '' }, BILL, /Check the security code$/], [{ ...CARD, month: 13 }, BILL, /Expiry month must be a whole number from 1 to 12$/],
    [CARD, { ...BILL, country: '' }, /Country is required$/], [CARD, { ...BILL, street: '' }, /Street is required$/], [CARD, null, /Billing address is required$/]]) {
    const { actions, calls } = fake();
    await assert.rejects(actions.run(newCard(card, { use: { card, billing } })), re);
    assert.equal(calls.length, 0, 'nothing reached the tokenizer');
  }
});

test('a payment is never sent twice by the gate: a failed first send leaves the second to the person', async () => {
  const { actions, calls } = fake([[/payment-methods$/, OK.token], [/authorizations$/, () => ({ status: 504, body: { message: 'timed out' } })]]);
  await assert.rejects(actions.run(onFile()), (e) => e.unsure === true);
  assert.equal(calls.filter((c) => /authorizations$/.test(c.path)).length, 1, 'one authorization went out');
});

test('a hold without a verified currency stops before sending payment details', async () => {
  const { actions, calls } = fake(STD, { ...FACTS, currency: null });
  await assert.rejects(actions.run(onFile()), /currency couldn’t be verified/);
  assert.deepEqual(calls, []);
});
