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
// A Pay Now link for a cart (om-actions.js paylink.create and paylink.disable): the create is one record in one shape, field by
// field; it's made only for a cart the gate's own read says is this customer's, at the exact total the page showed,
// in a store that offers links, with no link already active on it; and disabling is Status to Disabled, from Active, nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActions, permitted, recordWrite, OPERATIONS, PAYLINK_FIELDS, EXPIRES } from "../../../public/service-center/actions/om-actions.js";

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const STORE = id18('0ZE', 1), ACC = id18('001', 7), CART = id18('0a6', 1), CHECKOUT = id18('2Hk', 1), LINK = id18('0pl', 1);
const body = (o = {}) => ({ Type: 'CheckoutWithOrder', CartId: CART, AccountId: ACC, UsageType: 'SingleUse', Status: 'Active', ExpiryTime: new Date(Date.now() + 864e5).toISOString(),
  CurrencyIsoCode: 'USD', IsBusinessAccountPayment: false, ...o });
const FACTS = { storeOffers: true, cartAccountId: ACC, total: 112.4, currency: 'USD', business: false, active: false, paymentMethodSetId: null };

function fake({ facts = FACTS, link = { id: LINK, number: 'PL-1', url: 'https://pay.example/x', status: 'Active', expires: 'soon' } } = {}) {
  const calls = [], asked = [];
  const send = async (method, path, b, scope) => {
    assert.ok(permitted(method, path, b), `not permitted: ${method} ${path} ${JSON.stringify(b)}`);
    calls.push({ method, path, body: b, scope });
    return { status: 200, body: method === 'POST' ? { id: LINK, success: true } : {} };
  };
  const paylinks = facts === null ? null : { facts: async (...a) => { asked.push(a); return facts; }, get: async () => link };
  return { actions: createActions({ send, version: '68.0', paylinks }), calls, asked };
}
const create = (actions, b = {}) => actions.run({ op: 'paylink.create', storeId: STORE, accountId: ACC, cartId: CART, checkoutId: CHECKOUT, expires: '24h', total: 112.4, currency: 'USD', confirm: true, ...b });

test('recordWrite takes the link, field by field, and Disabled alone', () => {
  assert.ok(OPERATIONS.includes('paylink.create') && OPERATIONS.includes('paylink.disable'));
  assert.deepEqual(Object.keys(EXPIRES), ['24h', '3d', '7d']);
  assert.ok(PAYLINK_FIELDS.includes('Type') && !PAYLINK_FIELDS.includes('Amount') && !PAYLINK_FIELDS.includes('TaxAmount') && !PAYLINK_FIELDS.includes('PaymentUrl'));
  assert.ok(recordWrite('POST', '/sobjects/PaymentLink', body()));
  assert.ok(recordWrite('POST', '/sobjects/PaymentLink', body({ PaymentMethodSetId: id18('0Pm', 1), IsBusinessAccountPayment: true })));
  const no = (b) => assert.equal(recordWrite('POST', '/sobjects/PaymentLink', b), false, JSON.stringify(b));
  no(body({ Amount: 10 })); no(body({ TaxAmount: 1 })); no(body({ PaymentUrl: 'https://x' })); // an amount is the cart's, never the page's
  no(body({ Type: 'Standalone' })); no(body({ UsageType: 'MultiUse' })); no(body({ Status: 'Disabled' }));
  no(body({ CartId: 'nope' })); no(body({ AccountId: '' })); no(body({ CurrencyIsoCode: 'usd' })); no(body({ IsBusinessAccountPayment: 'no' }));
  no(body({ ExpiryTime: new Date(Date.now() - 1000).toISOString() })); // already over
  no(body({ ExpiryTime: new Date(Date.now() + 8 * 864e5).toISOString() })); // longer than a week
  no(body({ ExpiryTime: 'tomorrow' }));
  const { Type, ...noType } = body(); no(noType);
  assert.equal(recordWrite('POST', '/composite', { allOrNone: true, compositeRequest: [] }), false);
  assert.ok(recordWrite('PATCH', `/sobjects/PaymentLink/${LINK}`, { Status: 'Disabled' }));
  for (const b of [{ Status: 'Active' }, { Status: 'Disabled', ExpiryTime: '2030-01-01T00:00:00Z' }, { ExpiryTime: '2030-01-01T00:00:00Z' }, {}]) assert.equal(recordWrite('PATCH', `/sobjects/PaymentLink/${LINK}`, b), false);
  assert.equal(recordWrite('DELETE', `/sobjects/PaymentLink/${LINK}`, {}), false);
});

test('paylink.create makes one single-use link for the cart, then reads it back for its address', async () => {
  const { actions, calls, asked } = fake();
  const r = await create(actions, { expires: '3d' });
  assert.deepEqual(asked, [[STORE, ACC, CART]]);
  assert.equal(calls.length, 1);
  const { path, body: w, scope } = calls[0];
  assert.equal(path, '/sobjects/PaymentLink');
  assert.deepEqual(Object.keys(w).sort(), ['AccountId', 'CartId', 'CurrencyIsoCode', 'ExpiryTime', 'IsBusinessAccountPayment', 'Status', 'Type', 'UsageType']);
  assert.ok(Math.abs(Date.parse(w.ExpiryTime) - (Date.now() + EXPIRES['3d'])) < 5000);
  assert.deepEqual(scope, { store: STORE, account: ACC });
  assert.equal(r.created, true);
  assert.equal(r.link.url, 'https://pay.example/x');
});

test('native Pay Now passes the original cart and confirmed checkout for Apex to prepare', async () => {
  const paymentMethodSetId = id18('0WN', 3);
  const { actions, calls } = fake({ facts: { ...FACTS, paymentMethodSetId } });
  await create(actions, { paymentMethodSetId: id18('0WN', 4), cartType: 'PayNowReadOnly' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.CartId, CART);
  assert.equal(calls[0].body.Type, 'CheckoutWithOrder');
  assert.ok(!Object.hasOwn(calls[0].body, 'cartType'));
  assert.equal(calls[0].body.PaymentMethodSetId, paymentMethodSetId);
  assert.deepEqual(calls[0].scope, { store: STORE, account: ACC, checkout: CHECKOUT, total: 112.4 });
});

test('native Pay Now requires the exact approved amount in a three-decimal currency', async () => {
  const { actions, calls } = fake({ facts: { ...FACTS, paymentMethodSetId: id18('0WN', 3), total: 42.124, currency: 'KWD' } });
  await assert.rejects(create(actions, { total: 42.123, currency: 'KWD' }), { code: 409 });
  assert.equal(calls.length, 0);
  await create(actions, { total: 42.124, currency: 'KWD' });
  assert.equal(calls[0].body.CurrencyIsoCode, 'KWD');
  assert.equal(calls[0].scope.total, 42.124);
});

test('paylink.create checks its inputs, needs the tick, and is refused where the org says no', async () => {
  const { actions, calls, asked } = fake();
  await assert.rejects(create(actions, { confirm: undefined }), /^Error: Preview the change and confirm it before submitting$/);
  await assert.rejects(create(actions, { expires: '30d' }), /Choose when the link expires/);
  await assert.rejects(create(actions, { expires: undefined }), /Choose when the link expires/);
  await assert.rejects(create(actions, { cartId: 'x' }), /Bad cart Id/);
  await assert.rejects(create(actions, { total: -1 }), /Total must be/);
  assert.equal(calls.length + asked.length, 0);
  const refuse = (facts, re, b) => assert.rejects(create(fake({ facts }).actions, b), re);
  await refuse({ ...FACTS, storeOffers: false }, /doesn’t offer Pay Now links/);
  await refuse({ ...FACTS, cartAccountId: id18('001', 8) }, /isn’t this customer’s/);
  await refuse({ ...FACTS, active: true }, /already has an active link/);
  await refuse({ ...FACTS, total: 120 }, /The cart’s total changed\. Preview again\./);
  for (const total of [0, NaN, undefined]) {
    await refuse({ ...FACTS, total }, /The cart’s total changed/, { total: 0 });
  }
  await refuse({ ...FACTS, currency: null }, /no currency/);
  await assert.rejects(create(actions, { total: 112.43 }), /total changed/);
  await assert.rejects(create(actions, { currency: 'EUR' }), /currency changed/);
  assert.equal(calls.length, 0);
  const none = fake({ facts: null });
  await assert.rejects(create(none.actions), /aren’t available here/);
  assert.equal(none.calls.length, 0);
});

test('paylink.disable stops an active link, only from Active', async () => {
  const on = fake();
  const r = await on.actions.run({ op: 'paylink.disable', linkId: LINK });
  assert.deepEqual(on.calls.map((c) => [c.method, c.path, c.body]), [['PATCH', `/sobjects/PaymentLink/${LINK}`, { Status: 'Disabled' }]]);
  assert.equal(r.disabled, true);
  for (const status of ['Paid', 'Expired', 'Disabled']) {
    const f = fake({ link: { id: LINK, status } });
    await assert.rejects(f.actions.run({ op: 'paylink.disable', linkId: LINK }), /nothing to disable/);
    assert.equal(f.calls.length, 0);
  }
  await assert.rejects(on.actions.run({ op: 'paylink.disable', linkId: 'x' }), /Bad link Id/);
});

test('a link made but not read back still comes back with its id, so the page can protect and disable it', async () => {
  const calls = [];
  const send = async (method, path) => { calls.push({ method, path }); return { status: 200, body: method === 'POST' ? { id: LINK, success: true } : {} }; };
  const lost = createActions({ send, version: '68.0', paylinks: { facts: async () => FACTS, get: async () => { throw new Error('read failed'); } } });
  const r = await create(lost);
  assert.equal(r.created, true);
  assert.deepEqual([r.link.id, r.link.status, r.link.url], [LINK, 'Active', null]);
  assert.equal(calls.length, 1, 'one write, however the read goes');
});

test('a facts read that fails refuses the create: not knowing is not "no active link"', async () => {
  const { calls } = fake();
  const lost = createActions({ send: async (...a) => { calls.push(a); return { status: 200, body: {} }; }, version: '68.0', paylinks: { facts: async () => { throw new Error('query failed'); }, get: async () => null } });
  await assert.rejects(create(lost), /query failed/);
  assert.equal(calls.length, 0);
});

test('a create that answers 5xx is unsure, as it may have been saved; a 4xx is a refusal', async () => {
  const answering = (status) => createActions({ send: async () => ({ status, body: [{ message: 'Bad gateway', errorCode: 'X' }] }), version: '68.0', paylinks: { facts: async () => FACTS, get: async () => null } });
  for (const status of [500, 502, 503]) await assert.rejects(create(answering(status)), (e) => e.unsure === true, `HTTP ${status}`);
  await assert.rejects(create(answering(400)), (e) => e.unsure !== true);
});
