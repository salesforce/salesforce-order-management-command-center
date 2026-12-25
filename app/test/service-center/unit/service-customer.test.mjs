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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg, SCHEMA } from "../../support/fake-org.mjs";

const iso = (d) => `2026-09-${String(d).padStart(2, '0')}T10:00:00.000+0000`;
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const ACC = id18('001', 1), PC = id18('003', 1), OS1 = id18('1Os', 1), OS2 = id18('1Os', 2), OLD = id18('1Os', 9), OTHER = id18('1Os', 8);
const FO1 = id18('0a3', 1), OI1 = id18('10u', 1), CASE1 = id18('500', 1), CASE2 = id18('500', 2), CASE3 = id18('500', 3);
const ACCOUNT = { Id: ACC, Name: 'Avery Chen', IsPersonAccount: true, PersonContactId: PC, PersonEmail: 'avery@example.com', BillingCity: 'Austin', BillingState: 'TX' };
const ORDERS = [
  { Id: OS1, OrderNumber: '00001001', Status: 'Waiting to Fulfill', GrandTotalAmount: 328, OrderedDate: iso(28) },
  { Id: OS2, OrderNumber: '00001002', Status: 'Fulfilled', GrandTotalAmount: 99, OrderedDate: iso(20) },
];
const C1 = { Id: CASE1, CaseNumber: '00001042', Subject: 'Where is my order?', Status: 'New', Priority: 'High', IsClosed: false, CreatedDate: iso(26) };
const C2 = { Id: CASE2, CaseNumber: '00001040', Subject: 'Sizing', Status: 'Closed', Priority: 'Low', IsClosed: true, CreatedDate: iso(15), Order_Summary__c: OS2, Order_Summary__r: { OrderNumber: '00001002' } };
const C3 = { Id: CASE3, CaseNumber: '00001041', Subject: 'Damaged', Status: 'Working', Priority: 'Medium', IsClosed: false, CreatedDate: iso(22), Order_Summary__c: OS2, Order_Summary__r: { OrderNumber: '00001002' } };
const queries = (over = {}) => [
  [/FROM Account WHERE Id =/, over.account ?? [ACCOUNT]],
  [/FROM OrderSummary WHERE Id = /, (q) => (q.includes(OLD) && q.includes(`AccountId = '${ACC}'`) ? [{ Id: OLD, OrderNumber: '00000900', Status: 'Fulfilled', GrandTotalAmount: 10, OrderedDate: iso(1) }] : [])],
  [/FROM OrderSummary WHERE AccountId/, ORDERS],
  [/FROM Case WHERE AccountId/, [C1, C2]],
  [/FROM Case WHERE Order_Summary__c IN/, [C2, C3]],
  [/FROM ReturnOrder/, [{ Id: id18('0RO', 1), ReturnOrderNumber: 'RO-1', Status: 'Submitted', GrandTotalAmount: 40, CreatedDate: iso(25) }]],
  [/FROM Refund/, [{ s: 120 }]],
  [/FROM CreditMemo/, [{ s: 45 }]],
  [/FROM OrderItemSummary/, [{ Id: OI1, OrderSummaryId: OS1, Name: 'Rain shell', Product2: { Name: 'Rain shell (M)' }, ProductCode: 'NW-1', TypeCode: 'Product', Status: 'ORDERED', QuantityOrdered: 2, QuantityFulfilled: 0, QuantityCanceled: 1, QuantityReturned: 0, TotalPrice: 189 }]],
  [/FROM OrderDeliveryGroupSummary/, [{ Id: id18('0ag', 1), OrderSummaryId: OS1, DeliverToName: 'Avery Chen', DeliverToCity: 'Austin', DeliverToState: 'TX', OrderDeliveryMethod: { Name: 'Ground' } }]],
  [/FROM FulfillmentOrderLineItem/, [{ Id: id18('0a4', 1), FulfillmentOrderId: FO1, OrderItemSummaryId: OI1, Quantity: 1, OriginalQuantity: 2, TypeCode: 'Product' }]],
  [/FROM FulfillmentOrder/, [{ Id: FO1, FulfillmentOrderNumber: 'FO-1', Status: 'Allocated', OrderSummaryId: OS1 }]],
  [/FROM Shipment/, [{ Id: id18('0OB', 1), ShipmentNumber: 'SH-1', Status: 'In Transit', Provider: 'UPS', TrackingNumber: '1Z999', FulfillmentOrderId: FO1, OrderSummaryId: OS1 }]],
  [/COUNT\(Id\) c, MAX\(CreatedDate\) l FROM ProcessException/, [{ o: OS1, k: 'Transfer Reservation', c: 40, l: iso(28) }]],
  [/FROM ProcessException WHERE OrderSummaryId IN/, [{ Id: id18('0Pe', 1), ProcessExceptionNumber: 'PE-1', OrderSummaryId: OS1, Category: 'Transfer Reservation', Message: 'Transfer failed', Priority: 'Low', CreatedDate: iso(28) }]],
  [/FROM LiveChatTranscript/, [{ Id: id18('570', 1), Name: '00000812', Status: 'Completed', CreatedDate: iso(24), CaseId: CASE1, Case: { CaseNumber: '00001042' } }]],
];
const open = async (url = `/api/service/customer/${ACC}`, opts = {}) => {
  const org = fakeOrg({ queries: queries(opts.over), ...opts.org });
  return { ...org, r: await org.core.route(url) };
};

test('bad account or order ids are rejected with 400', async () => {
  const { core } = fakeOrg();
  await assert.rejects(core.route('/api/service/customer/nope'), { code: 400 });
  await assert.rejects(core.route(`/api/service/customer/${ACC}?order=x'--`), { code: 400 });
});

test('an unknown account is 404', async () => {
  await assert.rejects(open(undefined, { over: { account: [] } }), { code: 404 });
});

test('orders nest fulfilment orders and shipments', async () => {
  const { r } = await open();
  assert.deepEqual(r.orders.map((o) => o.Id), [OS1, OS2]);
  assert.equal(r.orders[0].fulfillmentOrders[0].FulfillmentOrderNumber, 'FO-1');
  assert.equal(r.orders[0].fulfillmentOrders[0].shipments[0].TrackingNumber, '1Z999');
  assert.deepEqual(r.orders[1].fulfillmentOrders, []);
  assert.equal(r.recordUrl, `https://test.my.salesforce.com/lightning/r/Account/${ACC}/view`);
});

test('orders carry product lines, ship-to and per-FO items', async () => {
  const { r, soql } = await open();
  const [o1, o2] = r.orders;
  assert.deepEqual(o1.shipTo, { name: 'Avery Chen', city: 'Austin', state: 'TX', method: 'Ground', latest: null });
  assert.deepEqual(o1.items, [{ id: OI1, name: 'Rain shell (M)', code: 'NW-1', status: 'ORDERED', ordered: 2, fulfilled: 0, canceled: 1, returned: 0, total: 189 }]);
  assert.deepEqual(o1.fulfillmentOrders[0].items, [{ id: OI1, name: 'Rain shell (M)', quantity: 1, original: 2 }]);
  assert.deepEqual([o2.shipTo, o2.items], [null, []]);
  // Delivery charges are filtered out in SOQL, and FO lines are read through the order, not per FO.
  assert.ok(soql().find((q) => q.includes('FROM OrderItemSummary')).includes("TypeCode = 'Product'"));
  assert.ok(soql().find((q) => q.includes('FROM FulfillmentOrderLineItem')).includes('FulfillmentOrder.OrderSummaryId IN ('));
});

test('without line-item objects, items are null and nothing is queried', async () => {
  const gone = ['OrderItemSummary', 'OrderDeliveryGroupSummary', 'FulfillmentOrderLineItem'];
  const { r, soql } = await open(undefined, { org: { objects: Object.keys(SCHEMA).filter((o) => !gone.includes(o)) } });
  assert.deepEqual([r.orders[0].items, r.orders[0].shipTo, r.orders[0].fulfillmentOrders[0].items], [null, null, null]);
  assert.ok(!soql().some((q) => gone.some((o) => q.includes(`FROM ${o}`))));
});

test('exception groups count from the aggregate and fetch at most 50 rows', async () => {
  const { r, soql } = await open();
  const g = r.attention.exceptions[0];
  assert.equal(g.count, 40);
  assert.equal(g.message, 'Transfer failed');
  assert.deepEqual(g.order, { id: OS1, number: '00001001' });
  assert.equal(r.orders[0].exceptions.length, 1);
  assert.ok(soql().find((q) => q.includes('FROM ProcessException WHERE OrderSummaryId IN') && !q.includes('COUNT')).includes('LIMIT 50'));
});

test('cases by account and by order merge, open first then newest', async () => {
  const { r } = await open();
  assert.deepEqual(r.cases.map((c) => c.Id), [CASE1, CASE3, CASE2]);
  assert.deepEqual(r.cases[1].order, { id: OS2, number: '00001002' });
  assert.equal(r.cases[0].order, null);
  assert.deepEqual(r.attention.cases.map((c) => c.Id), [CASE1, CASE3]);
});

test('refunds count only processed ones; credit memos use the with-tax total', async () => {
  const { r, soql } = await open();
  assert.deepEqual({ refunded: r.returns.refunded, credited: r.returns.credited }, { refunded: 120, credited: 45 });
  assert.ok(soql().some((q) => q.includes('FROM Refund') && q.includes("Status = 'Processed'")));
  assert.ok(soql().some((q) => q.includes('SUM(TotalAmountWithTax)')));
  assert.equal(r.returns.list.length, 1);
});

test('chats match by account, person contact, case and both order id lengths', async () => {
  const { r, soql } = await open();
  const q = soql().find((x) => x.includes('FROM LiveChatTranscript'));
  for (const s of [`AccountId = '${ACC}'`, `ContactId = '${PC}'`, `CaseId IN (`, `'${CASE3}'`, `'${OS1}'`, `'${OS1.slice(0, 15)}'`]) assert.ok(q.includes(s), s);
  assert.equal(r.chats.length, 1);
});

test('a focus order older than the last 10 is appended; another account\'s order is not', async () => {
  const a = await open(`/api/service/customer/${ACC}?order=${OLD}`);
  assert.deepEqual(a.r.orders.map((o) => [o.Id, o.focus]), [[OS1, false], [OS2, false], [OLD, true]]);
  const b = await open(`/api/service/customer/${ACC}?order=${OTHER}`);
  assert.deepEqual(b.r.orders.map((o) => o.focus), [false, false]);
  const c = await open(`/api/service/customer/${ACC}?order=${OS2}`);
  assert.deepEqual(c.r.orders.map((o) => o.focus), [false, true]);
});

test('missing LiveChatTranscript and Shipment degrade to null', async () => {
  const { r, soql } = await open(undefined, { org: { objects: Object.keys(SCHEMA).filter((o) => o !== 'LiveChatTranscript' && o !== 'Shipment') } });
  assert.equal(r.chats, null);
  assert.equal(r.orders[0].fulfillmentOrders[0].shipments, null);
  assert.ok(!soql().some((q) => q.includes('LiveChatTranscript') || q.includes('FROM Shipment')));
});

test('without a case-to-order lookup, cases come from AccountId only', async () => {
  const cs = SCHEMA.Case.filter((f) => f.name !== 'Order_Summary__c');
  const { r, soql } = await open(undefined, { org: { schema: { Case: cs } } });
  assert.ok(!soql().some((q) => q.includes('Order_Summary__c')));
  assert.deepEqual(r.cases.map((c) => [c.Id, c.order]), [[CASE1, null], [CASE2, null]]);
});

test('a customer created on this call shows as such, with no link to Find', async () => {
  const { idChip } = await import("../../../public/service-center/customer.js");
  assert.deepEqual(idChip('created'), { cls: 'ok', text: 'Created on this call', link: false });
  assert.deepEqual(idChip('checked'), { cls: 'ok', text: 'Identity confirmed', link: false });
  assert.deepEqual(idChip('skipped'), { cls: 'warn', text: 'Opened without checking', link: true });
  assert.deepEqual(idChip(null), { cls: 'warn', text: 'Identity not checked', link: true });
});

test('order cards name a bundle once', async () => {
  const kit = { Id: OI1, OrderSummaryId: OS1, Name: 'Summit camp kit', ProductCode: 'NW-KIT1', TypeCode: 'Product', Status: 'ORDERED', QuantityOrdered: 1, QuantityFulfilled: 0, QuantityCanceled: 0, QuantityReturned: 0, TotalPrice: 249 };
  const tent = { ...kit, Id: id18('10u', 2), Name: 'Trailhead 2 tent', ProductCode: 'NW-TENT', TotalPrice: 0, MainOrderItemSummaryId: OI1 };
  const schema = { OrderItemSummary: [...SCHEMA.OrderItemSummary, { name: 'MainOrderItemSummaryId', relationshipName: 'MainOrderItemSummary', referenceTo: ['OrderItemSummary'] }] };
  const qs = queries().map(([re, v]) => (String(re) === String(/FROM OrderItemSummary/) ? [re, [kit, tent]] : [re, v]));
  const r = await fakeOrg({ queries: qs, schema }).core.route(`/api/service/customer/${ACC}`);
  assert.deepEqual(r.orders.find((o) => o.Id === OS1).items.map((i) => i.name), ['Summit camp kit']);
});
