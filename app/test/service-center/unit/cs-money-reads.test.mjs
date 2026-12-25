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
// What each order is missing or owed back, as the read model gathers it (moneyFacts in om-core-facts.js) for the order page
// (csOrder), the customer's list of orders (serviceCustomer) and the write gate (paymentFacts). Against the fake org, which
// fails any POST: these reads stay read-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionFacts } from '../../../public/service-center/data/action-facts.js';
import { fakeOrg, SCHEMA as BASE } from "../../support/fake-org.mjs";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const ACC = id18('001', 1), OS = id18('1Os', 1), WS = id18('0ZE', 1), OPS1 = id18('0bM', 1), OPS2 = id18('0bM', 2);
const PM1 = id18('03O', 1), PM2 = id18('03O', 2), GW1 = id18('0b0', 1), GW2 = id18('0b0', 2), ORIG = id18('801', 1);
const OLD = '2026-09-01T10:00:00.000+0000';

const SCHEMA = {
  ...BASE,
  OrderSummary: [...f('Id', 'OrderNumber', 'Status', 'OrderLifeCycleType', 'CurrencyIsoCode', 'GrandTotalAmount', 'OrderedDate', 'CreatedDate', 'LastModifiedDate'),
    ref('AccountId', 'Account', 'Account'), ref('SalesStoreId', 'SalesStore', 'WebStore'), ref('OriginalOrderId', 'OriginalOrder', 'Order')],
  OrderPaymentSummary: [...f('Id', 'Method', 'Type', 'AvailableToCaptureAmount', 'AvailableToRefundAmount', 'CapturedAmount'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('PaymentMethodId', 'PaymentMethod', 'CardPaymentMethod')],
  PaymentAuthorization: [...f('Id', 'PaymentAuthorizationNumber', 'Amount', 'Balance', 'ExpirationDate', 'CreatedDate'), ref('OrderPaymentSummaryId', 'OrderPaymentSummary', 'OrderPaymentSummary'), ref('AccountId', 'Account', 'Account')],
  CardPaymentMethod: [...f('Id', 'Status'), ref('PaymentGatewayId', 'PaymentGateway', 'PaymentGateway')],
  StoreIntegratedService: [...f('Id', 'ServiceProviderType', 'Integration'), ref('StoreId', 'Store', 'WebStore')],
  CreditMemo: [...f('Id', 'DocumentNumber', 'TotalAmountWithTax', 'Balance'), ref('ReferenceEntityId', 'ReferenceEntity', 'OrderSummary'), ref('BillingAccountId', 'BillingAccount', 'Account')],
  Invoice: [...f('Id', 'DocumentNumber', 'Balance', 'CreatedDate'), ref('ReferenceEntityId', 'ReferenceEntity', 'OrderSummary')],
};
// Only what the money reads need: the order read skips every object the org doesn't have.
const objects = ['Account', 'OrderSummary', 'OrderPaymentSummary', 'PaymentAuthorization', 'CardPaymentMethod', 'StoreIntegratedService', 'CreditMemo', 'Invoice'];
const ORDER = { Id: OS, OrderNumber: 'S2L67', Status: 'Approved', OrderLifeCycleType: 'MANAGED', CurrencyIsoCode: 'EUR', GrandTotalAmount: 25.49, AccountId: ACC, SalesStoreId: WS, OriginalOrderId: ORIG, LastModifiedDate: OLD };
const OPS_ROWS = [{ Id: OPS1, OrderSummaryId: OS, Method: 'Visa - 4242', Type: 'Credit Card', PaymentMethodId: PM1, AvailableToCaptureAmount: 24.49, AvailableToRefundAmount: 0 },
  { Id: OPS2, OrderSummaryId: OS, Method: 'Visa - 1111', Type: 'Credit Card', PaymentMethodId: PM2, AvailableToCaptureAmount: 0, AvailableToRefundAmount: 0 }];
const queries = (over = {}) => [
  [/FROM OrderSummary WHERE Id/, [over.order ?? ORDER]],
  [/FROM OrderPaymentSummary WHERE OrderSummaryId IN/, over.ops ?? OPS_ROWS],
  [/FROM PaymentAuthorization WHERE AccountId/, over.loose ?? []],
  [/FROM PaymentAuthorization WHERE/, over.auths ?? []],
  [/FROM CardPaymentMethod WHERE Id IN/, [{ Id: PM1, PaymentGatewayId: GW2, Status: 'Active' }, { Id: PM2, PaymentGatewayId: GW2, Status: 'InActive' }]],
  [/FROM StoreIntegratedService WHERE StoreId/, [{ Id: id18('0ns', 1), StoreId: WS, ServiceProviderType: 'Payment', Integration: GW1 }]],
  [/FROM CreditMemo WHERE ReferenceEntityId/, []],
  [/FROM Invoice WHERE ReferenceEntityId/, over.inv ?? []],
];

test('the order read says what’s missing, from its payment summaries, holds and invoices', async () => {
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: queries() });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.equal(r.money.missing, 1);
  assert.deepEqual(r.money.flags, [{ kind: 'missing', amount: 1 }]);
  assert.equal(r.payGateway, true);
  assert.equal(r.can.pay, true);
  assert.equal(r.excess, 0);
  assert.equal(r.moneyFailed, false);
});

test('an expired hold is read and left out', async () => {
  const { core, soql } = fakeOrg({ objects, schema: SCHEMA, queries: queries({ order: { ...ORDER, GrandTotalAmount: 50 }, ops: [{ ...OPS_ROWS[0], AvailableToCaptureAmount: 50 }],
    auths: [{ Id: id18('0Xc', 1), OrderPaymentSummaryId: OPS1, Balance: 30, ExpirationDate: OLD }] }) });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.equal(r.money.held, 20);
  assert.equal(r.money.missing, 30);
  const q = soql().find((x) => x.includes('FROM PaymentAuthorization'));
  assert.match(q, /ExpirationDate < \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/);
  assert.match(q, /OrderPaymentSummary\.OrderSummaryId IN \('/);
});

test('only the order’s active card payment methods are offered', async () => {
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: queries() });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(r.cards, [{ paymentSummaryId: OPS1, paymentMethodId: PM1, gatewayId: GW2, label: 'Visa - 4242' }]);
});

test('a payment that isn’t a card (no CardPaymentMethod) isn’t offered as the card on file', async () => {
  const gift = [{ ...OPS_ROWS[0], Method: 'Gift Card', Type: 'Gift Card', PaymentMethodId: id18('0aY', 1) }];
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: queries({ ops: gift }).map(([re, rows]) => (String(re).includes('CardPaymentMethod') ? [re, []] : [re, rows])) });
  assert.deepEqual((await core.route(`/api/cs/order/${OS}`)).cards, []);
});

test('the gate’s payment facts read the account, currency, original order and the store’s gateway', async () => {
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: queries() });
  const p = await core.paymentFacts(OS);
  assert.deepEqual({ ...p, money: p.money.flags }, { orderSummaryId: OS, accountId: ACC, currency: 'EUR', originalOrderId: ORIG, storeId: WS, gatewayId: GW1,
    cards: [{ paymentSummaryId: OPS1, paymentMethodId: PM1, gatewayId: GW2, label: 'Visa - 4242' }], money: [{ kind: 'missing', amount: 1 }], looseHolds: [] });
  await assert.rejects(core.paymentFacts("x'--"), { code: 400 });
});

test('payment facts use the organization currency when the order has no currency', async () => {
  const { core } = fakeOrg({
    objects, schema: SCHEMA, queries: queries({ order: { ...ORDER, CurrencyIsoCode: null } }),
    gets: [[/\/connect\/organization$/, { features: { multiCurrency: false, defaultCurrencyIsoCode: 'USD' } }]],
  });
  const payment = await core.paymentFacts(OS);
  assert.equal(payment.currency, 'USD');
  assert.equal(payment.gatewayId, GW1);
});

test('organization currency starts before the order payment facts finish', async () => {
  let finishFacts;
  let currencyRequested = false;
  const pendingFacts = new Promise((resolve) => { finishFacts = resolve; });
  const { paymentFacts } = actionFacts({
    pick: async (object) => object === 'OrderSummary' ? ['Id', 'AccountId', 'SalesStoreId'] : [],
    soql: async () => [{ ...ORDER, CurrencyIsoCode: null }],
    moneyFacts: () => pendingFacts,
    currencyContext: async () => { currencyRequested = true; return { defaultCurrency: 'USD' }; },
  });
  const result = paymentFacts(OS);
  await new Promise((resolve) => setImmediate(resolve));
  const startedWhilePending = currencyRequested;
  finishFacts(new Map());
  assert.equal((await result).currency, 'USD');
  assert.ok(startedWhilePending, 'currency was requested while the payment reads were pending');
});

test('the gate’s payment facts fail when a read fails, so the gate refuses', async () => {
  const qs = queries().map(([re, rows]) => (String(re).includes('OrderPaymentSummary') ? [re, () => { throw new Error('boom'); }] : [re, rows]));
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: qs });
  await assert.rejects(core.paymentFacts(OS), /boom/);
});

// ---------- the customer's list of orders ----------
const ORDERS = Array.from({ length: 10 }, (_, i) => ({ Id: id18('1Os', i + 1), OrderNumber: `0000${i}`, Status: 'Approved', OrderLifeCycleType: 'MANAGED', GrandTotalAmount: 80, OrderedDate: OLD, CreatedDate: OLD, LastModifiedDate: OLD }));
const listQueries = (ops) => [
  [/FROM Account WHERE Id/, [{ Id: ACC, Name: 'Avery Chen', IsPersonAccount: true }]],
  [/FROM OrderSummary WHERE AccountId/, ORDERS],
  [/FROM OrderPaymentSummary WHERE OrderSummaryId IN/, ops],
  [/FROM CreditMemo WHERE ReferenceEntityId IN/, [{ Id: id18('50g', 1), DocumentNumber: 'CM-1', Balance: 15, ReferenceEntityId: ORDERS[2].Id }]],
  [/FROM Invoice WHERE ReferenceEntityId IN/, []],
];
const LIST_OPS = ORDERS.map((o, i) => ({ Id: id18('0bM', i + 1), OrderSummaryId: o.Id, Method: 'Visa - 4242', AvailableToCaptureAmount: i === 0 ? 70 : 0, AvailableToRefundAmount: i === 0 ? 0 : i === 1 ? 95 : i === 2 ? 95 : 80 }));

test('the list of orders tags each order from three queries for all of them', async () => {
  const { core, soql } = fakeOrg({ objects, schema: SCHEMA, queries: listQueries(LIST_OPS) });
  const r = await core.route(`/api/service/customer/${ACC}`);
  const ids = ORDERS.map((o) => `'${o.Id}'`).join(', ');
  for (const obj of ['OrderPaymentSummary', 'CreditMemo', 'Invoice']) {
    const qs = soql().filter((q) => q.includes(`FROM ${obj} WHERE`) && q.includes('IN ('));
    assert.equal(qs.length, 1, `one ${obj} query`);
    assert.ok(qs[0].includes(ids), `${obj} asks for all ten orders`);
  }
  assert.ok(!soql().some((q) => q.includes('FROM PaymentAuthorization')), 'the list doesn’t read holds');
  assert.deepEqual(r.orders.map((o) => o.money.flags), [[{ kind: 'missing', amount: 10 }], [{ kind: 'excess', amount: 15 }], [{ kind: 'memo', amount: 15 }], [], [], [], [], [], [], []]);
});

test('a failed money read leaves the list without tags, and the order page loads without money', async () => {
  const boom = () => { throw new Error('boom'); };
  const list = fakeOrg({ objects, schema: SCHEMA, queries: listQueries(boom) });
  const r = await list.core.route(`/api/service/customer/${ACC}`);
  assert.equal(r.orders.length, 10);
  assert.ok(r.orders.every((o) => o.money === null));
  const page = fakeOrg({ objects, schema: SCHEMA, queries: queries({ ops: boom }) });
  const d = await page.core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([d.money, d.moneyFailed, d.can.pay, d.order.Id], [null, true, false, OS]);
});

test('an org whose payment summaries lack the available amounts works nothing out', async () => {
  const schema = { ...SCHEMA, OrderPaymentSummary: [...f('Id', 'Method'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')] };
  const { core } = fakeOrg({ objects, schema, queries: queries() });
  const d = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([d.money, d.can.pay], [null, false]);
});

test('an invoice whose money was captured isn’t "not collected", though its balance stays', async () => {
  const order = { ...ORDER, GrandTotalAmount: 100 }, ops = [{ ...OPS_ROWS[0], AvailableToCaptureAmount: 40, AvailableToRefundAmount: 60, CapturedAmount: 60 }];
  const inv = [{ Id: id18('3tt', 1), DocumentNumber: 'DOC-1', Balance: 60, CreatedDate: OLD, ReferenceEntityId: OS }];
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: queries({ order, ops, inv }) });
  assert.deepEqual((await core.paymentFacts(OS)).money.flags, []);
});

test('the gate’s payment facts name a hold from the last minutes that isn’t on any order', async () => {
  const PA9 = id18('0Xc', 9), at = new Date(Date.now() - 3 * 60e3).toISOString();
  const loose = [{ Id: PA9, PaymentAuthorizationNumber: 'PA-0009', Amount: 26.4, Balance: 26.4, CreatedDate: at, AccountId: ACC }];
  const { core, soql } = fakeOrg({ objects, schema: SCHEMA, queries: queries({ loose }) });
  assert.deepEqual((await core.paymentFacts(OS)).looseHolds, [{ id: PA9, number: 'PA-0009', amount: 26.4, at }]);
  const q = soql().find((x) => /FROM PaymentAuthorization WHERE AccountId/.test(x));
  assert.ok(q.includes(`AccountId = '${ACC}'`) && /OrderPaymentSummaryId = null/.test(q) && /Balance > 0/.test(q), q);
  assert.match(q, /CreatedDate > \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/);
});

// ---------- exchange orders ----------
// A demo org's VWTCS-3V6GO-2VDAS-63W7T (2026-10-28): $42.52, a $13.65 hold of its own, and RO-0200 ($28.87) on the order it
// came from, tied to it by its Exchange OrderSummaryRelationship. Order Management counts the $28.87 as still owed.
const RO1 = id18('2oN', 1), OSR1 = id18('20s', 1), MAIN = id18('1Os', 9);
const EX_SCHEMA = {
  ...SCHEMA,
  Order: f('Id', 'GrandTotalAmount'),
  OrderSummaryRelationship: [...f('Id', 'AssociatedRelationshipType'), ref('AssociatedOrderSummaryId', 'AssociatedOrderSummary', 'OrderSummary'),
    ref('MainOrderSummaryId', 'MainOrderSummary', 'OrderSummary'), ref('MainAttachedToId', 'MainAttachedTo', 'ReturnOrder')],
  ReturnOrder: [...f('Id', 'ReturnOrderNumber', 'Status', 'StatusCategory', 'GrandTotalAmount'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
};
const exObjects = [...objects, 'OrderSummaryRelationship', 'ReturnOrder', 'Order'];
const EXCHANGE = { ...ORDER, GrandTotalAmount: 42.52, CurrencyIsoCode: 'USD' };
const EX_OPS = [{ ...OPS_ROWS[0], AvailableToCaptureAmount: 13.65 }];
const LINK = { Id: OSR1, AssociatedOrderSummaryId: OS, MainOrderSummaryId: MAIN, MainAttachedToId: RO1, AssociatedRelationshipType: 'Exchange' };
const placedOrder = (total, id = OS) => ({ Id: id, OriginalOrder: { GrandTotalAmount: total } });
const RETURN = { Id: RO1, ReturnOrderNumber: 'RO-0200', Status: 'Submitted', StatusCategory: 'Activated', GrandTotalAmount: 28.87, OrderSummaryId: MAIN };
const exQueries = ({ order = EXCHANGE, ops = EX_OPS, links = [LINK], returns = [RETURN], placed = [placedOrder(42.52)] } = {}) => [
  [/FROM OrderSummaryRelationship WHERE/, links], [/FROM ReturnOrder WHERE Id IN/, returns],
  [/^SELECT Id, OriginalOrder\.GrandTotalAmount FROM OrderSummary WHERE Id IN/, placed], ...queries({ order, ops })];
const exchangeOrg = (over) => fakeOrg({ objects: exObjects, schema: EX_SCHEMA, queries: exQueries(over) });

test('an exchange order isn’t missing what its return pays for, and Take the payment isn’t offered for it', async () => {
  const { core, soql } = exchangeOrg();
  const d = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([d.money.missing, d.money.flags, d.can.pay], [0, [], false]);
  assert.deepEqual(d.money.exchange, { returnOrderId: RO1, number: 'RO-0200', covers: 28.87 });
  const link = soql().find((q) => q.includes('FROM OrderSummaryRelationship'));
  assert.ok(link.includes(`AssociatedOrderSummaryId IN ('${OS}')`) && link.includes("AssociatedRelationshipType = 'Exchange'"), link);
  assert.doesNotMatch(link, /GrandTotalAmount/);
  const placed = soql().find((q) => q.startsWith('SELECT Id, OriginalOrder.GrandTotalAmount'));
  assert.ok(placed.includes(`FROM OrderSummary WHERE Id IN ('${OS}')`), placed);
  assert.match(soql().find((q) => q.includes('FROM ReturnOrder WHERE Id IN')), new RegExp(`Id IN \\('${RO1}'\\)`));
  assert.equal((await core.paymentFacts(OS)).money.missing, 0);
});

test('the gate takes only what an exchange order is short beyond its return, and never the return’s value', async () => {
  // "Exchange order before fix ERR": $29.34, $2.09 held, a $15.60 return: $11.65 short, where Order Management says $27.25.
  const order = { ...EXCHANGE, GrandTotalAmount: 29.34 }, ops = [{ ...OPS_ROWS[0], AvailableToCaptureAmount: 2.09 }];
  const returns = [{ ...RETURN, GrandTotalAmount: 15.6 }];
  const { core } = exchangeOrg({ order, ops, placed: [placedOrder(29.34)], returns });
  const d = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([d.money.missing, d.can.pay], [11.65, true]);
  const { createActions } = await import("../../../public/service-center/actions/om-actions.js");
  const actions = createActions({ send: async () => { throw new Error('nothing is sent'); }, payments: (id) => core.paymentFacts(id) });
  const use = { paymentSummaryId: OPS1 };
  await assert.rejects(actions.run({ op: 'pay.preview', orderSummaryId: OS, amount: 27.25, use }), /Take exactly what’s missing: 11\.65/);
  assert.deepEqual((await actions.run({ op: 'pay.preview', orderSummaryId: OS, amount: 11.65, use })).preview, { amount: 11.65, on: { label: 'Visa - 4242' } });
  // VWTCS, paid by its hold and its return: nothing to take.
  const paid = createActions({ send: async () => { throw new Error('nothing is sent'); }, payments: (id) => exchangeOrg().core.paymentFacts(id) });
  await assert.rejects(paid.run({ op: 'pay.preview', orderSummaryId: OS, amount: 28.87, use }), /Nothing is missing on this order/);
});

test('an even exchange has no payment of its own and isn’t missing anything; a canceled return is missing all of it', async () => {
  // J64XR-OGH23-QJESH-4CDW4: $23.62, no payment summary, RO-0198 ($76.65).
  const order = { ...EXCHANGE, GrandTotalAmount: 23.62 }, placed = [placedOrder(23.62)];
  const even = await exchangeOrg({ order, ops: [], placed, returns: [{ ...RETURN, ReturnOrderNumber: 'RO-0198', GrandTotalAmount: 76.65 }] }).core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([even.money.missing, even.money.exchange.covers, even.money.flags, even.can.pay], [0, 23.62, [], false]);
  const gone = await exchangeOrg({ order, ops: [], placed, returns: [{ ...RETURN, Status: 'Canceled', StatusCategory: 'Canceled', GrandTotalAmount: 76.65 }] }).core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(gone.money.flags, [{ kind: 'missing', amount: 23.62 }]);
});

test('an exchange order whose return order can’t be read gets no money, so nothing is offered or taken', async () => {
  const { core } = exchangeOrg({ returns: [] });
  const d = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([d.money, d.can.pay], [null, false]);
  assert.equal((await core.paymentFacts(OS)).money, null);
  // An org without the relationship (before Order Management had exchanges) reads every order as it always has.
  const old = await fakeOrg({ objects, schema: SCHEMA, queries: queries({ order: EXCHANGE, ops: EX_OPS }) }).core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(old.money.flags, [{ kind: 'missing', amount: 28.87 }]);
});

test('the customer’s list reads the exchange orders among them in one query', async () => {
  const links = [{ ...LINK, AssociatedOrderSummaryId: ORDERS[0].Id }], returns = [{ ...RETURN, GrandTotalAmount: 10 }];
  const { core, soql } = fakeOrg({ objects: exObjects, schema: EX_SCHEMA, queries: [[/FROM OrderSummaryRelationship WHERE/, links], [/FROM ReturnOrder WHERE Id IN/, returns],
    [/^SELECT Id, OriginalOrder\.GrandTotalAmount FROM OrderSummary WHERE Id IN/, [placedOrder(80, ORDERS[0].Id)]], ...listQueries(LIST_OPS)] });
  const r = await core.route(`/api/service/customer/${ACC}`);
  assert.deepEqual(r.orders[0].money.flags, [], 'the first order’s $10 short is what its return pays for');
  assert.equal(soql().filter((q) => q.includes('FROM OrderSummaryRelationship')).length, 1);
});

test('an ordinary OMS-only order still shows money when Order lacks the original total field', async () => {
  const schema = { ...EX_SCHEMA, Order: f('Id', 'TotalAmount') };
  const { core, soql } = fakeOrg({ objects: exObjects, schema, queries: [
    [/FROM OrderSummaryRelationship WHERE/, (q) => {
      if (q.includes('GrandTotalAmount')) throw new Error("No such column 'GrandTotalAmount' on entity 'Order'");
      return [];
    }], ...queries()] });
  const d = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([d.money.missing, d.moneyFailed], [1, false]);
  assert.equal((await core.paymentFacts(OS)).money.missing, 1);
  assert.ok(soql().every((q) => !q.includes('OriginalOrder.GrandTotalAmount')));
});

test('a missing or failed exchange total read only hides money for the exchange', async () => {
  const links = [[/FROM OrderSummaryRelationship WHERE/, [LINK]]];
  const returns = [[/FROM ReturnOrder WHERE Id IN/, [RETURN]]];
  for (const [schema, placed] of [
    [{ ...EX_SCHEMA, Order: f('Id', 'TotalAmount') }, []],
    [EX_SCHEMA, [[/^SELECT Id, OriginalOrder\.GrandTotalAmount/, () => { throw new Error('cannot read placed total'); }]]],
  ]) {
    const { core } = fakeOrg({ objects: exObjects, schema, queries: [...links, ...returns, ...placed, ...listQueries(LIST_OPS)] });
    const data = await core.route(`/api/service/customer/${ACC}`);
    assert.deepEqual(data.orders[0].money.flags, [], 'no inferred money flags for the exchange');
    assert.deepEqual(data.orders[1].money.flags, [{ kind: 'excess', amount: 15 }]);
  }
  const { core } = exchangeOrg({ placed: [] });
  const d = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([d.money, d.moneyFailed, d.can.pay], [null, true, false]);
  assert.equal((await core.paymentFacts(OS)).money, null);
});

test('an exchange return read error surfaces the Money warning and blocks payment', async () => {
  const { core } = exchangeOrg({ returns: () => { throw new Error('return read failed'); } });
  const d = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([d.money, d.moneyFailed, d.can.pay], [null, true, false]);
  assert.equal((await core.paymentFacts(OS)).money, null);
});
