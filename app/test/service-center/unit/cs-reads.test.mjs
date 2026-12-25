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
// The customer service app's reads in om-core.js (/api/cs/*), against the fake org. The fake fails any POST, so these
// also prove the reads stay read-only; writes live in om-actions.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg } from "../../support/fake-org.mjs";
import { createCore } from "../../../public/composition/om-core.js";
import { REASON_FALLBACK, REASON_HIDDEN, REASONS_BY_ACTION, reasonsFor } from "../../../public/shared/data/om-reads.js";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const ACC = id18('001', 1), PC = id18('003', 1), OS = id18('1Os', 1), WS = id18('0ZE', 1), L1 = id18('10u', 1), L2 = id18('10u', 2), L3 = id18('10u', 3), DG = id18('0ag', 1);
const CASE1 = id18('500', 1), CHAT = id18('570', 1), MSG = id18('0Mw', 1), MAIL = id18('02s', 1), PB = id18('01s', 1);
const iso = (d) => `2026-10-${String(d).padStart(2, '0')}T10:00:00.000+0000`;

const SCHEMA = {
  OrderSummary: [...f('Id', 'OrderNumber', 'Status', 'OrderLifeCycleType', 'CurrencyIsoCode', 'OrderedDate', 'GrandTotalAmount', 'TotalTaxAmount'), ref('AccountId', 'Account', 'Account'), ref('SalesStoreId', 'SalesStore', 'WebStore'), ref('Pricebook2Id', 'Pricebook2', 'Pricebook2')],
  OrderItemSummary: [...f('Id', 'Name', 'ProductCode', 'TypeCode', 'Status', 'Quantity', 'QuantityOrdered', 'QuantityCanceled', 'QuantityFulfilled', 'QuantityAvailableToCancel', 'QuantityAvailableToReturn', 'UnitPrice', 'ListPrice', 'TotalLineAmount', 'AdjustedLineAmount', 'TotalPrice'),
    ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('Product2Id', 'Product2', 'Product2'), ref('OrderDeliveryGroupSummaryId', 'OrderDeliveryGroupSummary', 'OrderDeliveryGroupSummary')],
  OrderDeliveryGroupSummary: [...f('Id', 'DeliverToName', 'DeliverToStreet', 'DeliverToCity', 'DeliverToState', 'DeliverToPostalCode', 'DeliverToCountry', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('OrderDeliveryMethodId', 'OrderDeliveryMethod', 'OrderDeliveryMethod')],
  OrderItemSummaryChange: [...f('Id', 'ChangeType', 'Reason', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
  OrderPaymentSummary: [...f('Id', 'Method', 'AuthorizationAmount', 'CapturedAmount'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
  Account: [...f('Id', 'Name', 'IsPersonAccount', 'PersonContactId', 'PersonEmail', 'Phone', 'ShippingStreet', 'ShippingCity', 'ShippingState', 'ShippingPostalCode', 'ShippingCountry', 'BillingStreet', 'BillingCity', 'BillingState', 'BillingPostalCode', 'BillingCountry')],
  Case: [...f('Id', 'CaseNumber', 'Subject', 'Status', 'Origin', 'Type', 'Priority', 'IsClosed', 'CreatedDate', 'Description'), ref('AccountId', 'Account', 'Account'), ref('ContactId', 'Contact', 'Contact')],
  LiveChatTranscript: [...f('Id', 'Name', 'Status', 'StartTime', 'CreatedDate'), ref('AccountId', 'Account', 'Account'), ref('CaseId', 'Case', 'Case')],
  MessagingSession: [...f('Id', 'Name', 'Status', 'StartTime', 'CreatedDate'), ref('EndUserAccountId', 'EndUserAccount', 'Account'), ref('CaseId', 'Case', 'Case'), ref('MessagingChannelId', 'MessagingChannel', 'MessagingChannel')],
  EmailMessage: [...f('Id', 'Subject', 'FromName', 'FromAddress', 'Incoming', 'MessageDate', 'Status', 'TextBody', 'CreatedDate'), ref('ParentId', 'Parent', 'Case')],
  WebStore: [...f('Id', 'Name', 'Type', 'SupportedCurrencies')],
  PricebookEntry: [...f('Id', 'UnitPrice', 'CurrencyIsoCode'), ref('Pricebook2Id', 'Pricebook2', 'Pricebook2'), ref('Product2Id', 'Product2', 'Product2')],
  ContactPointAddress: [...f('Id', 'Name', 'Street', 'City', 'State', 'PostalCode', 'Country', 'AddressType', 'IsDefault'), ref('ParentId', 'Parent', 'Account')],
  WebCart: [...f('Id', 'Name', 'Status', 'GrandTotalAmount', 'TotalProductAmount')],
  CartItem: [...f('Id', 'Name', 'Quantity', 'SalesPrice', 'TotalPrice', 'Type'), ref('CartId', 'Cart', 'WebCart'), ref('Product2Id', 'Product2', 'Product2')],
};
const objects = Object.keys(SCHEMA);
const ORDER = { Id: OS, OrderNumber: '00035540', Status: 'Approved', OrderLifeCycleType: 'MANAGED', CurrencyIsoCode: 'USD', AccountId: ACC, SalesStoreId: WS, SalesStore: { Name: 'Alpine' }, GrandTotalAmount: 116.06, Pricebook2Id: PB };
const LINES = [
  { Id: L1, Name: 'Chai 12 Pack', TypeCode: 'Product', Status: 'ORDERED', Quantity: 2, QuantityOrdered: 2, QuantityCanceled: 0, QuantityFulfilled: 0, QuantityAvailableToCancel: 2, QuantityAvailableToReturn: 0, UnitPrice: 38.5, ListPrice: 38.5, TotalLineAmount: 77, AdjustedLineAmount: 77, Product2Id: id18('01t', 1), OrderDeliveryGroupSummaryId: DG },
  { Id: L2, Name: 'Eco Pod', TypeCode: 'Product', Status: 'FULFILLED', Quantity: 1, QuantityOrdered: 1, QuantityCanceled: 0, QuantityFulfilled: 1, QuantityAvailableToCancel: 0, QuantityAvailableToReturn: 1, UnitPrice: 21.5, TotalLineAmount: 21.5, AdjustedLineAmount: 21.5 },
  { Id: L3, Name: 'Delivery', TypeCode: 'Charge', Status: 'ORDERED', Quantity: 1, UnitPrice: 7.99, TotalLineAmount: 7.99, AdjustedLineAmount: 7.99 },
];
const orderQueries = (over = {}) => [
  [/FROM OrderSummary WHERE Id/, over.order ?? [ORDER]],
  [/FROM OrderItemSummary WHERE OrderSummaryId/, over.lines ?? LINES],
  [/FROM OrderDeliveryGroupSummary WHERE OrderSummaryId/, [{ Id: DG, DeliverToName: 'Terrance', DeliverToStreet: '1 Main', DeliverToCity: 'New York', DeliverToState: 'NY', DeliverToCountry: 'US', OrderDeliveryMethodId: id18('2Dm', 1), OrderDeliveryMethod: { Name: 'Ground' } }]],
  [/FROM OrderPaymentSummary/, [{ attributes: { type: 'OrderPaymentSummary' }, Id: id18('0bM', 1), Method: 'Visa - 1111', AuthorizationAmount: 116.06, CapturedAmount: 0 }]],
  [/FROM OrderItemSummaryChange/, []],
  [/FROM OrderDeliveryMethod/, [{ Id: id18('2Dm', 1), Name: 'Ground' }]],
  [/FROM WebStore WHERE Id/, over.store ?? [{ Id: WS, Name: 'Alpine', Type: 'B2C' }]],
];

test('order detail distinguishes an unreadable adjustment history from an empty one', async (t) => {
  const schema = { ...SCHEMA,
    OrderItemSummary: [...SCHEMA.OrderItemSummary, ref('OriginalOrderItemId', 'OriginalOrderItem', 'OrderItem')],
    OrderItemAdjustmentLineSummary: [...f('Id', 'Amount', 'CreatedDate'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary')],
    OrderItemTaxLineItemSummary: [...f('Id', 'Amount'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary'),
      ref('OriginalOrderItemTaxLineItemId', 'OriginalOrderItemTaxLineItem', 'OrderItemTaxLineItem')],
    OrderItemTaxLineItem: f('Id', 'Amount') };
  const lines = LINES.map((l) => ({ ...l, OriginalOrderItem: { UnitPrice: l.UnitPrice, Quantity: l.Quantity, TotalLineAmount: l.TotalLineAmount } }));
  const queries = [...orderQueries({ lines }), [/FROM OrderItemTaxLineItemSummary/, []]];
  const warn = t.mock.method(console, 'warn', () => {});
  const read = (rows) => fakeOrg({ objects: Object.keys(schema), schema, queries: rows }).core.route(`/api/cs/order/${OS}`);
  const unreadable = await read(queries);
  assert.equal(unreadable.discounted.unavailable, true);
  assert.equal(warn.mock.calls[0].arguments[1].orderSummaryId, OS);
  const complete = await read([...queries, [/FROM OrderItemAdjustmentLineSummary/, []]]);
  assert.equal(complete.discounted.unavailable, undefined);
});

test('an order for the action panels: lines with what each allows, charges apart, and what each action can do', async () => {
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: orderQueries() });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(r.lines.map((l) => [l.id, l.cancelable, l.editable]), [[L1, 2, true], [L2, 0, false]]);
  assert.deepEqual(r.charges.map((l) => l.id), [L3]);
  assert.deepEqual(r.can, { cancel: true, adjust: true, edit: true, reprice: true, return: true, rma: false, exchange: false, focreate: false, reship: false, credit: true, settle: false, pay: false },
    'no ReturnOrder or FulfillmentOrder object in this org: no return orders, exchanges or fulfillment actions');
  assert.deepEqual(r.store, { id: WS, name: 'Alpine', type: 'B2C' });
  assert.equal(r.groups[0].city, 'New York');
  assert.equal(r.payments[0].attributes, undefined);
  assert.ok(r.reasons.includes('Wrong Quantity') && !r.reasons.some((x) => /fee/i.test(x)));
  // With no picklists to read, OM Service Console offers the standard lists, which om-reads.js shares with the plugin's skills.
  assert.deepEqual(r.reasons, REASON_FALLBACK.change.filter((x) => !REASON_HIDDEN.test(x)));
  assert.deepEqual(r.reasonsFor, reasonsFor(r.reasons));
  assert.deepEqual(r.returnReasons, REASON_FALLBACK.return);
  assert.deepEqual(r.rejectReasons, REASON_FALLBACK.reject);
  assert.equal(r.carriers, null, 'no Shipment object: Mark fulfilled offers no shipment');
});

test('the order context read starts while an independent detail read is pending', async () => {
  const schema = { ...SCHEMA, FulfillmentOrder: [...f('Id', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')] };
  const org = fakeOrg({ objects: Object.keys(schema), schema, queries: [...orderQueries(), [/FROM FulfillmentOrder WHERE OrderSummaryId/, []]] });
  const detail = Promise.withResolvers();
  const request = async (path, post) => {
    const response = await org.request(path, post);
    if (decodeURIComponent(path).includes('FROM FulfillmentOrder WHERE OrderSummaryId')) await detail.promise;
    return response;
  };
  const core = createCore({ request, instanceUrl: () => 'https://test.my.salesforce.com' });
  const pending = core.route(`/api/cs/order/${OS}`);
  await new Promise(setImmediate);
  const beforeRelease = org.soql();
  detail.resolve();
  const result = await pending;
  assert.ok(beforeRelease.some((query) => query.includes('FROM FulfillmentOrder WHERE OrderSummaryId')));
  assert.ok(beforeRelease.some((query) => query.includes('FROM WebStore WHERE Id')));
  assert.equal(result.store.id, WS);
});

test('an order for Mark fulfilled: the carriers a shipment can name, and each fulfillment order’s products, as the relay ships them', async () => {
  const FO = id18('0a3', 1), provider = { name: 'Provider', picklistValues: [{ value: 'UPS', active: true }, { value: 'FedEx', active: true }, { value: 'DHL', active: false }] };
  const schema = { ...SCHEMA, Shipment: [...f('Id', 'CreatedDate', 'ActualDeliveryDate'), provider, ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
    FulfillmentOrder: [...f('Id', 'FulfillmentOrderNumber', 'Status', 'StatusCategory', 'Type', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
    FulfillmentOrderLineItem: [...f('Id', 'Quantity', 'OriginalQuantity', 'Type', 'TypeCode'), ref('FulfillmentOrderId', 'FulfillmentOrder', 'FulfillmentOrder'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary')] };
  // Like most of the demo org's open fulfillment orders, this one has a delivery charge line next to its product. The relay
  // (SomServiceActions.fulfil) ships the Product lines alone, all of each, so the page must never send the charge.
  const folis = [{ Id: id18('0a4', 1), FulfillmentOrderId: FO, OrderItemSummaryId: L1, Quantity: 2, Type: 'Order Product', TypeCode: 'Product' },
    { Id: id18('0a4', 2), FulfillmentOrderId: FO, OrderItemSummaryId: L3, Quantity: 1, Type: 'Delivery Charge', TypeCode: 'Charge' }];
  const { core } = fakeOrg({ objects: Object.keys(schema), schema, queries: [...orderQueries(), [/FROM Shipment/, []],
    [/FROM FulfillmentOrderLineItem/, (q) => folis.filter((r) => !/TypeCode = 'Product'/.test(q) || r.TypeCode === 'Product')],
    [/FROM FulfillmentOrder WHERE/, [{ Id: FO, FulfillmentOrderNumber: 'FO-1', Status: 'Allocated', StatusCategory: 'ACTIVATED', OrderSummaryId: OS }]]] });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(r.carriers, ['UPS', 'FedEx'], 'the active values of the Shipment Provider picklist');
  assert.deepEqual(r.fulfillment.map((x) => x.lines.map((l) => [l.orderItemSummaryId, l.qty])), [[[L1, 2]]], 'its product, not its delivery charge');
});

test('the order uses the fulfillment category when present and the status otherwise', async () => {
  const schema = { ...SCHEMA, FulfillmentOrder: [...f('Id', 'Status', 'StatusCategory'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')] };
  const statuses = ['Fulfilled', 'Picked Up', 'Canceled', 'Rejected', 'Allocated', 'Fulfilled'];
  const rows = statuses.map((Status, i) => ({ Id: id18('0a3', i + 1), Status }));
  rows.at(-1).StatusCategory = 'Fulfilling';
  const { core } = fakeOrg({ objects: Object.keys(schema), schema, queries: [...orderQueries(), [/FROM FulfillmentOrder WHERE/, rows]] });
  const { fulfillment } = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(fulfillment.map((x) => [x.category, x.closed]), [
    ['CLOSED', true], ['CLOSED', true], ['CANCELLED', false], ['REJECTED', false], ['ACTIVATED', false], ['FULFILLING', false],
  ]);
});

// Rows as Salesforce pages them: after the Id in `Id > '…'`, in Id order, at most LIMIT of them.
const paged = (rows) => (q) => { const after = q.match(/Id > '(\w+)'/)?.[1], n = Number(q.match(/LIMIT (\d+)/)[1]); return rows.filter((r) => !after || r.Id > after).slice(0, n); };
const bigOrder = (n) => Array.from({ length: n }, (_, i) => ({ Id: id18('10u', i + 10), Name: `Line ${i + 1}`, TypeCode: 'Product', Status: 'ORDERED', Quantity: 1, QuantityOrdered: 1, QuantityAvailableToCancel: 1, UnitPrice: 5, TotalLineAmount: 5 }));
const withLines = (rows) => [[/FROM OrderItemSummary WHERE OrderSummaryId/, paged(rows)], ...orderQueries().filter(([re]) => !/OrderItemSummary WHERE/.test(String(re)))];

test('a big order reads every line, page by page past the 2,000 one query returns', async () => {
  const many = bigOrder(2300), { core, soql } = fakeOrg({ objects, schema: SCHEMA, queries: withLines(many) });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([r.lines.length, r.lines.at(-1).name, r.truncated], [2300, 'Line 2300', false]);
  assert.equal(r.discounted.linesIncomplete, true, 'all 2300 lines are displayed, but the policy limit is 2000');
  const qs = soql().filter((q) => q.includes('FROM OrderItemSummary WHERE'));
  assert.equal(qs.length, 2);
  assert.ok(qs[0].endsWith(`OrderSummaryId = '${OS}' ORDER BY Id LIMIT 2000`) && qs[1].endsWith(`AND Id > '${many[1999].Id}' ORDER BY Id LIMIT 2000`));
});

test('an order past 10,000 lines stops there and says so', async () => {
  const { core, soql } = fakeOrg({ objects, schema: SCHEMA, queries: withLines(bigOrder(10500)) });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([r.lines.length, r.truncated], [10000, true]);
  assert.equal(soql().filter((q) => q.includes('FROM OrderItemSummary WHERE')).length, 5);
});

test('an order’s fulfillment orders, return orders and locations, and what each allows', async () => {
  const FO1 = id18('0a3', 1), FO2 = id18('0a3', 2), FL1 = id18('0a4', 1), FL2 = id18('0a4', 2), RO = id18('0RO', 1), RL1 = id18('0RL', 1), RL2 = id18('0RL', 2), RL3 = id18('0RL', 3), LOC = id18('131', 1);
  const pl = (name, ...values) => ({ name, picklistValues: values.map((value) => ({ value, active: true })) });
  const schema = { ...SCHEMA,
    OrderItemSummary: [...SCHEMA.OrderItemSummary, ...f('Type', 'QuantityAllocated', 'QuantityAvailableToFulfill', 'QuantityAvailableToReship', 'QuantityReturnInitiated')],
    FulfillmentOrder: [...f('Id', 'FulfillmentOrderNumber', 'Status', 'StatusCategory', 'Type', 'IsReship', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('FulfilledFromLocationId', 'FulfilledFromLocation', 'Location'), ref('DeliveryMethodId', 'DeliveryMethod', 'OrderDeliveryMethod')],
    FulfillmentOrderLineItem: [...f('Id', 'Quantity', 'OriginalQuantity', 'RejectedQuantity', 'Type', 'TypeCode'), ref('FulfillmentOrderId', 'FulfillmentOrder', 'FulfillmentOrder'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary')],
    ReturnOrder: [...f('Id', 'ReturnOrderNumber', 'Status', 'LifeCycleType', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
    ReturnOrderLineItem: [...f('Id', 'QuantityExpected', 'QuantityReceived', 'QuantityRejected', 'QuantityReturned', 'Type', 'TypeCode', 'ChangeOrderItemId'), pl('ReasonForReturn', 'Damaged', 'Wrong Item'), pl('ReasonForRejection', 'Damaged Item'),
      ref('ReturnOrderId', 'ReturnOrder', 'ReturnOrder'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary')],
    Location: [...f('Id', 'Name', 'LocationType', 'ExternalReference', 'IsInventoryLocation')] };
  const lines = LINES.map((l) => (l.Id === L1 ? { ...l, Type: 'Order Product', QuantityAllocated: 1, QuantityAvailableToFulfill: 1, QuantityAvailableToReship: 0 } : l.Id === L2 ? { ...l, Type: 'Order Product', QuantityAllocated: 1, QuantityAvailableToReship: 1, QuantityReturnInitiated: 1 } : l));
  const { core } = fakeOrg({ objects: Object.keys(schema), schema, queries: [
    [/FROM OrderItemSummary WHERE OrderSummaryId/, lines], ...orderQueries().filter(([re]) => !/OrderItemSummary WHERE/.test(String(re))),
    [/FROM FulfillmentOrderLineItem/, [{ Id: FL1, FulfillmentOrderId: FO1, OrderItemSummaryId: L1, Quantity: 1, OriginalQuantity: 1, Type: 'Order Product', TypeCode: 'Product' },
      { Id: FL2, FulfillmentOrderId: FO2, OrderItemSummaryId: L2, Quantity: 1, OriginalQuantity: 1, Type: 'Order Product', TypeCode: 'Product' }]],
    [/FROM FulfillmentOrder WHERE/, [{ Id: FO1, FulfillmentOrderNumber: 'FO-1', Status: 'Allocated', StatusCategory: 'ACTIVATED', Type: 'Warehouse', FulfilledFromLocationId: LOC, FulfilledFromLocation: { Name: 'Reno NV Warehouse' }, IsReship: false },
      { Id: FO2, FulfillmentOrderNumber: 'FO-2', Status: 'Fulfilled', StatusCategory: 'CLOSED', FulfilledFromLocationId: LOC, IsReship: false }]],
    [/FROM ReturnOrderLineItem/, [{ Id: RL1, ReturnOrderId: RO, OrderItemSummaryId: L2, QuantityExpected: 1, QuantityReceived: 0, Type: 'Order Product', ReasonForReturn: 'Damaged' },
      { Id: RL2, ReturnOrderId: RO, Type: 'Delivery Charge', QuantityExpected: 1 }, { Id: RL3, ReturnOrderId: RO, OrderItemSummaryId: L2, QuantityExpected: 1, ChangeOrderItemId: id18('10u', 9), Type: 'Order Product' }]],
    [/FROM ReturnOrder WHERE/, [{ Id: RO, ReturnOrderNumber: 'RO-1', Status: 'Submitted', LifeCycleType: 'MANAGED' }]],
    [/FROM Location WHERE ExternalReference/, [{ Id: LOC, Name: 'Reno NV Warehouse', LocationType: 'Warehouse', ExternalReference: 'reno' }, { Id: id18('131', 2), Name: 'Miami Wynwood', LocationType: 'Store', ExternalReference: '0240' }]]] });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(r.fulfillment.map((x) => [x.number, x.open, x.closed, x.location, x.lines.map((l) => [l.name, l.qty])]), [['FO-1', true, false, 'Reno NV Warehouse', [['Chai 12 Pack', 1]]], ['FO-2', false, true, null, [['Eco Pod', 1]]]]);
  assert.equal(r.returns[0].receivable, true);
  assert.deepEqual(r.returns[0].lines.map((l) => [l.id, l.name, l.done]), [[RL1, 'Eco Pod', false], [RL2, 'Delivery charge', false], [RL3, 'Eco Pod', true]]);
  assert.deepEqual(r.locations.map((l) => [l.name, l.foType]), [['Reno NV Warehouse', 'Warehouse'], ['Miami Wynwood', 'Retail Store']]);
  assert.deepEqual(r.returnReasons, ['Damaged', 'Wrong Item']);
  assert.deepEqual(r.rejectReasons, ['Damaged Item']);
  assert.deepEqual([r.lines[0].toFulfill, r.lines[1].toReship, r.lines[1].returnInitiated, r.lines[0].lineType], [1, 1, 1, 'Order Product']);
  assert.deepEqual([r.can.rma, r.can.exchange, r.can.focreate, r.can.reship], [true, true, true, true]);
});

test('what’s being returned leaves out what’s already returned, which Order Management counts in QuantityReturnInitiated', async () => {
  const schema = { ...SCHEMA, OrderItemSummary: [...SCHEMA.OrderItemSummary, ...f('QuantityReturned', 'QuantityReturnInitiated')] };
  // As the demo org's 00035908 (2 of 4 returned with no return order) and 00011108 (3 of 4 returned, 1 more on RO-0095).
  const lines = LINES.map((l) => (l.Id === L1 ? { ...l, Status: 'FULFILLED', QuantityFulfilled: 4, QuantityReturned: 2, QuantityReturnInitiated: 2, QuantityAvailableToReturn: 2 }
    : l.Id === L2 ? { ...l, Status: 'RETURNINITIATED', QuantityFulfilled: 4, QuantityReturned: 3, QuantityReturnInitiated: 4, QuantityAvailableToReturn: 0 } : l));
  const { core } = fakeOrg({ objects, schema, queries: [[/FROM OrderItemSummary WHERE OrderSummaryId/, lines], ...orderQueries().filter(([re]) => !/OrderItemSummary WHERE/.test(String(re)))] });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(r.lines.map((l) => [l.returned, l.returnInitiated]), [[2, 0], [3, 1]]);
});

test('a B2C Commerce (B2CE) order can be edited and repriced through a cart; a B2B one reprices but has no exchange', async () => {
  let { core } = fakeOrg({ objects, schema: SCHEMA, queries: orderQueries({ store: [{ Id: WS, Name: 'Correct Alpine WebStore', Type: 'B2CE' }] }) });
  let r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([r.can.edit, r.can.reprice], [true, true]);
  ({ core } = fakeOrg({ objects, schema: SCHEMA, queries: orderQueries({ store: [{ Id: WS, Name: 'Alpine B2B', Type: 'B2B' }] }) }));
  r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([r.can.reprice, r.can.exchange], [true, false], 'a B2B cart needs a buyer user to own it');
});

test('an order a warehouse already has reprices wherever Edit can add to it: the store prices what’s added', async () => {
  const lines = LINES.map((l) => (l.Id === L1 ? { ...l, Status: 'ALLOCATED' } : l));
  const at = (store) => fakeOrg({ objects, schema: SCHEMA, queries: [[/FROM OrderItemSummary WHERE OrderSummaryId/, lines], ...orderQueries({ store }).filter(([re]) => !/OrderItemSummary WHERE/.test(String(re)))] }).core;
  let r = await at([{ Id: WS, Name: 'Correct Alpine WebStore', Type: 'B2CE' }]).route(`/api/cs/order/${OS}`);
  assert.ok(!r.lines.some((l) => l.editable));
  assert.deepEqual([r.can.edit, r.can.reprice], [true, true]);
  r = await at([{ Id: WS, Name: 'Alpine', Type: 'B2C' }]).route(`/api/cs/order/${OS}`);
  assert.deepEqual([r.can.edit, r.can.reprice], [true, true]);
  const closed = fakeOrg({ objects, schema: SCHEMA, queries: [[/FROM OrderItemSummary WHERE OrderSummaryId/, lines], ...orderQueries({ order: [{ ...ORDER, Status: 'Closed' }] }).filter(([re]) => !/OrderItemSummary WHERE/.test(String(re)))] }).core;
  r = await closed.route(`/api/cs/order/${OS}`);
  assert.deepEqual([r.can.edit, r.can.reprice], [false, false], 'nothing to edit, nothing to reprice');
});

test('an unmanaged order allows no action; a missing order is 404 and a bad Id 400', async () => {
  let o = fakeOrg({ objects, schema: SCHEMA, queries: orderQueries({ order: [{ ...ORDER, OrderLifeCycleType: 'UNMANAGED' }] }) });
  assert.deepEqual((await o.core.route(`/api/cs/order/${OS}`)).can, { cancel: false, adjust: false, edit: false, reprice: false, return: false, rma: false, exchange: false, focreate: false, reship: false, credit: false, settle: false, pay: false });
  o = fakeOrg({ objects, schema: SCHEMA, queries: orderQueries({ order: [] }) });
  await assert.rejects(o.core.route(`/api/cs/order/${OS}`), { code: 404 });
  await assert.rejects(o.core.route("/api/cs/order/x'or'1"), { code: 400 });
  await assert.rejects(o.core.route(`/api/cs/products?q=tea&store=bad'`), { code: 400 });
  await assert.rejects(o.core.route('/api/cs/placed?ref=a%27b'), { code: 400 });
});

test('conversations: cases, chats, messaging and email in one newest-first list, reaching the customer through their cases', async () => {
  const { core, soql } = fakeOrg({ objects, schema: SCHEMA, queries: [
    [/FROM Account WHERE Id/, [{ Id: ACC, PersonContactId: PC }]],
    [/FROM Case WHERE/, [{ Id: CASE1, CaseNumber: '00001042', Subject: 'Where is my order?', Status: 'New', Origin: 'Web', IsClosed: false, CreatedDate: iso(1) }]],
    [/FROM LiveChatTranscript/, [{ Id: CHAT, Name: '00000812', Status: 'Completed', StartTime: iso(3), CaseId: CASE1 }]],
    [/FROM MessagingSession/, [{ Id: MSG, Name: '00000301', Status: 'Ended', StartTime: iso(5), MessagingChannel: { MasterLabel: 'WhatsApp' } }]],
    [/FROM EmailMessage/, [{ Id: MAIL, Subject: 'Re: your order', FromName: 'Terrance', Incoming: true, MessageDate: iso(2), TextBody: 'x'.repeat(400), ParentId: CASE1 }]]] });
  const r = await core.route(`/api/cs/conversations/${ACC}`);
  assert.deepEqual(r.items.map((x) => x.kind), ['messaging', 'chat', 'email', 'case']); // newest first: Oct 5, 3, 2, 1
  assert.deepEqual(r.items.find((x) => x.kind === 'chat').case, { id: CASE1, number: '00001042' });
  assert.equal(r.items.find((x) => x.kind === 'messaging').title, 'WhatsApp');
  assert.ok(r.items.find((x) => x.kind === 'email').snippet.length <= 220);
  assert.equal(r.objects.VoiceCall, false);
  const q = soql();
  assert.ok(q.find((s) => s.includes('FROM Case')).includes(`ContactId = '${PC}'`));
  assert.ok(q.find((s) => s.includes('FROM EmailMessage')).includes(`ParentId IN ('${CASE1}')`));
  assert.ok(q.find((s) => s.includes('FROM MessagingSession')).includes(`EndUserAccountId = '${ACC}'`));
});

test('products: the lowest price per product across the store price books, with LIKE input escaped', async () => {
  const { core, soql } = fakeOrg({ objects, schema: SCHEMA, queries: [
    [/FROM WebStorePricebook/, [{ Pricebook2Id: PB }, { Pricebook2Id: id18('01s', 2) }]],
    [/FROM PricebookEntry/, [{ Id: 'e1', UnitPrice: 40, Product2Id: 'p1', Product2: { Name: 'Chai' } }, { Id: 'e2', UnitPrice: 36, Product2Id: 'p1', Product2: { Name: 'Chai' } }, { Id: 'e3', UnitPrice: 12, Product2Id: 'p2', Product2: { Name: 'Chai pod' } }]]] });
  const r = await core.route(`/api/cs/products?q=${encodeURIComponent("50%_o'k")}&store=${WS}`);
  assert.deepEqual(r.list.map((x) => [x.productId, x.price, x.pricebookEntryId]), [['p1', 36, 'e2'], ['p2', 12, 'e3']]);
  assert.ok(soql().find((s) => s.includes('FROM PricebookEntry')).includes("LIKE '%50\\%\\_o\\'k%'"));
  assert.deepEqual((await core.route('/api/cs/products?q=a')).list, []);
});

test('addresses: saved ones first, then the account and recent ship-tos, each address once', async () => {
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: [
    [/FROM ContactPointAddress/, [{ Id: 'cp1', Name: 'Home', Street: '1 Main', City: 'Austin', PostalCode: '78704', Country: 'US', AddressType: 'Shipping', IsDefault: true }]],
    [/FROM Account WHERE Id/, [{ Id: ACC, Name: 'Avery', ShippingStreet: '1 MAIN ', ShippingCity: 'austin', ShippingPostalCode: '78704', BillingStreet: '9 Elm', BillingCity: 'Austin', PersonEmail: 'a@example.com' }]],
    [/FROM OrderDeliveryGroupSummary/, [{ DeliverToStreet: '9 Elm', DeliverToCity: 'Austin' }, { DeliverToStreet: '5 Oak', DeliverToCity: 'Dallas', DeliverToName: 'Office' }]]] });
  const r = await core.route(`/api/cs/addresses/${ACC}`);
  assert.deepEqual(r.addresses.map((a) => [a.source, a.street]), [['Shipping', '1 Main'], ['Billing', '9 Elm'], ['Recent order', '5 Oak']]);
  assert.equal(r.contact.email, 'a@example.com');
});

test('a cart with its items, and the pricing operation status when asked', async () => {
  const CART = id18('0a6', 1), OP = id18('0Ba', 1);
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: [
    [/FROM WebCart WHERE Id/, [{ Id: CART, Status: 'Active', GrandTotalAmount: 99 }]], [/FROM CartItem/, [{ Id: 'ci1', Name: 'Chai', Quantity: 2, SalesPrice: 36, TotalPrice: 72 }]],
    [/FROM BackgroundOperation/, [{ Id: OP, Status: 'Complete' }]]] });
  const r = await core.route(`/api/cs/cart/${CART}?op=${OP}`);
  assert.deepEqual([r.cart.GrandTotalAmount, r.items.length, r.pricing.status], [99, 1, 'Complete']);
});

const PE_SCHEMA = { ...SCHEMA,
  ProcessException: [...f('Id', 'ProcessExceptionNumber', 'Category', 'Status', 'Severity', 'Priority', 'Message', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('AttachedToId', 'AttachedTo', 'FulfillmentOrder'), ref('CaseId', 'Case', 'Case')],
  Case: [...SCHEMA.Case, ref('Order_Summary__c', 'Order_Summary__r', 'OrderSummary')] };
const OS2 = id18('1Os', 2);

test("exceptions: grouped by order, category and status with each group's newest rows, open first, counts added up", async () => {
  const { core, soql } = fakeOrg({ objects: Object.keys(PE_SCHEMA), schema: PE_SCHEMA, queries: [
    [/COUNT\(Id\) c, MAX\(CreatedDate\) l FROM ProcessException/, [
      { o: OS2, n: '00000002', k: 'Payment', s: 'Resolved', c: 1, l: iso(9) },
      { o: OS, n: '00035540', k: 'Transfer Reservation', s: 'New', c: 412, l: iso(5) }]],
    [/FROM ProcessException WHERE/, [
      { Id: id18('0Pe', 1), ProcessExceptionNumber: 'PE-1', OrderSummaryId: OS, Category: 'Transfer Reservation', Status: 'New', Message: 'Transfer failed', CreatedDate: iso(5), AttachedToId: id18('0a3', 1), AttachedTo: { Name: 'FO-1' } },
      { Id: id18('0Pe', 2), ProcessExceptionNumber: 'PE-2', OrderSummaryId: OS2, Category: 'Payment', Status: 'Resolved', Message: 'Declined', CreatedDate: iso(9) }]]] });
  const r = await core.route(`/api/cs/exceptions/${ACC}`);
  assert.deepEqual(r.groups.map((g) => [g.category, g.open, g.count, g.rows.length]), [['Transfer Reservation', true, 412, 1], ['Payment', false, 1, 1]]);
  assert.deepEqual([r.open, r.total], [412, 413]);
  assert.deepEqual(r.groups[0].rows[0].attachedTo, { id: id18('0a3', 1), name: 'FO-1', type: null });
  assert.ok(soql().every((q) => !q.includes('FROM ProcessException') || q.includes(`OrderSummary.AccountId = '${ACC}'`)));
});

test('cases: by account, person contact or the order lookup, open first', async () => {
  const { core, soql } = fakeOrg({ objects: Object.keys(PE_SCHEMA), schema: PE_SCHEMA, queries: [
    [/FROM Account WHERE Id/, [{ Id: ACC, PersonContactId: PC }]],
    [/FROM Case WHERE/, [{ Id: CASE1, CaseNumber: '00001402', Subject: 'Routing failed', Status: 'New', IsClosed: false, CreatedDate: iso(1), Order_Summary__c: OS, Order_Summary__r: { OrderNumber: '00035540' } }]]] });
  const r = await core.route(`/api/cs/cases/${ACC}`);
  assert.deepEqual([r.open, r.closed, r.cases[0].order], [1, 0, { id: OS, number: '00035540' }]);
  assert.equal(r.cases[0].Order_Summary__r, undefined);
  const q = soql().find((x) => x.includes('FROM Case WHERE'));
  assert.ok(q.includes(`AccountId = '${ACC}'`) && q.includes(`ContactId = '${PC}'`) && q.includes(`Order_Summary__r.AccountId = '${ACC}'`) && q.includes('ORDER BY IsClosed ASC, CreatedDate DESC'));
});

// ---------- where the money goes: refundable amounts, open credit memos, payment credits ----------
const MEMO = id18('50g', 1), PCR = id18('0Pc', 1), OPS = id18('0bM', 1);
const pl = (name, ...values) => ({ name, picklistValues: values.map((value) => ({ value, active: true })) });
const MONEY_SCHEMA = {
  ...SCHEMA,
  OrderPaymentSummary: [...f('Id', 'Method', 'Type', 'Status', 'AuthorizationAmount', 'CapturedAmount', 'RefundedAmount', 'BalanceAmount', 'AvailableToRefundAmount', 'FullName'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
  CreditMemo: [...f('Id', 'DocumentNumber', 'TotalAmountWithTax', 'Balance'), ref('ReferenceEntityId', 'ReferenceEntity', 'OrderSummary')],
  PaymentCredit: [...f('Id', 'PaymentCreditNumber', 'Amount', 'Balance', 'CreatedDate'), pl('CreditType', 'Credit', 'Gift Card'), ref('CreditMemoId', 'CreditMemo', 'CreditMemo'), ref('OrderPaymentSummaryId', 'OrderPaymentSummary', 'OrderPaymentSummary')],
};
const moneyQueries = () => [
  [/FROM CreditMemo WHERE ReferenceEntityId/, [{ Id: MEMO, DocumentNumber: 'CM-7', TotalAmountWithTax: 40, Balance: 40 }, { Id: id18('50g', 2), DocumentNumber: 'CM-8', TotalAmountWithTax: 10, Balance: 10 }]],
  [/FROM PaymentCredit WHERE/, [{ Id: PCR, PaymentCreditNumber: 'PC-1', CreditType: 'Credit', Amount: 40, Balance: 15, CreditMemoId: MEMO, OrderPaymentSummaryId: OPS }]],
  ...orderQueries().map(([re, rows]) => (String(re) === String(/FROM OrderPaymentSummary/) ? [re, [{ Id: OPS, Method: 'Visa - 1111', CapturedAmount: 100, RefundedAmount: 20, AvailableToRefundAmount: 80, FullName: 'Terrance Somebody' }]] : [re, rows])),
];

test('the order read has refundable amounts, open memos, payment credits and credit types, and no FullName', async () => {
  const { core, soql } = fakeOrg({ objects: Object.keys(MONEY_SCHEMA), schema: MONEY_SCHEMA, queries: moneyQueries() });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.equal(r.payments[0].AvailableToRefundAmount, 80);
  assert.ok(!soql().some((q) => /FROM OrderPaymentSummary/.test(q) && /FullName/.test(q)), 'the payer’s name is not asked for');
  assert.deepEqual(r.memos, [{ id: MEMO, number: 'CM-7', total: 40, balance: 40, credited: true }, { id: id18('50g', 2), number: 'CM-8', total: 10, balance: 10, credited: false }]);
  assert.deepEqual(r.credits, [{ id: PCR, number: 'PC-1', type: 'Credit', amount: 40, balance: 15, memoId: MEMO, paymentSummaryId: OPS }]);
  assert.deepEqual(r.creditTypes, ['Credit', 'Gift Card']);
  assert.equal(r.can.credit, true, 'Eco Pod is fulfilled and not returned');
  assert.equal(r.can.settle, true);
  assert.ok(soql().some((q) => q.includes(`FROM CreditMemo WHERE ReferenceEntityId = '${OS}'`) && q.includes('Balance > 0')));
  assert.ok(soql().some((q) => q.includes(`OrderPaymentSummary.OrderSummaryId = '${OS}'`)));
});

test('an org without PaymentCredit reads the order with no credits and no credit types', async () => {
  const objs = Object.keys(MONEY_SCHEMA).filter((o) => o !== 'PaymentCredit' && o !== 'CreditMemo');
  const { core, soql } = fakeOrg({ objects: objs, schema: MONEY_SCHEMA, queries: moneyQueries() });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([r.memos, r.credits, r.creditTypes, r.can.settle], [[], [], [], false]);
  assert.ok(!soql().some((q) => /FROM (PaymentCredit|CreditMemo) /.test(q)));
});

test('a payment credit on an open memo marks it credited even with no payment summary of its own', async () => {
  const qs = moneyQueries().map(([re, rows]) => (String(re) === String(/FROM PaymentCredit WHERE/) ? [re, (q) => (q.includes(`CreditMemoId IN ('${MEMO}'`) ? [{ Id: PCR, PaymentCreditNumber: 'PC-9', CreditType: 'Credit', Amount: 40, Balance: 40, CreditMemoId: MEMO }] : [])] : [re, rows]));
  const { core, soql } = fakeOrg({ objects: Object.keys(MONEY_SCHEMA), schema: MONEY_SCHEMA, queries: qs });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(r.memos.map((m) => m.credited), [true, false]);
  assert.ok(soql().some((q) => q.includes('FROM PaymentCredit') && q.includes(`OrderPaymentSummary.OrderSummaryId = '${OS}' OR CreditMemoId IN`)));
});

test('when the payment credits read fails, no memo reads as not credited: it is unknown (null)', async () => {
  const qs = moneyQueries().map(([re, rows]) => (String(re) === String(/FROM PaymentCredit WHERE/) ? [re, () => { throw new Error('boom'); }] : [re, rows]));
  const { core } = fakeOrg({ objects: Object.keys(MONEY_SCHEMA), schema: MONEY_SCHEMA, queries: qs });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([r.memos.map((m) => m.credited), r.credits], [[null, null], []]);
  const none = fakeOrg({ objects: Object.keys(MONEY_SCHEMA).filter((o) => o !== 'PaymentCredit'), schema: MONEY_SCHEMA, queries: moneyQueries() });
  assert.deepEqual((await none.core.route(`/api/cs/order/${OS}`)).memos.map((m) => m.credited), [false, false], 'no PaymentCredit object: nothing can be credited');
});

test('Give a credit needs a line with nothing left to ship: a partly shipped order has none', async () => {
  const schema = { ...SCHEMA, OrderItemSummary: [...SCHEMA.OrderItemSummary, ...f('QuantityAllocated', 'QuantityAvailableToFulfill', 'QuantityReturned')] };
  const read = async (l2) => {
    const lines = LINES.map((l) => (l.Id === L2 ? { ...l, ...l2 } : l.Id === L1 ? { ...l, QuantityAllocated: 0, QuantityAvailableToFulfill: 2 } : l));
    const { core } = fakeOrg({ objects: Object.keys(schema), schema, queries: [[/FROM OrderItemSummary WHERE OrderSummaryId/, lines], ...orderQueries().filter(([re]) => !/OrderItemSummary WHERE/.test(String(re)))] });
    return (await core.route(`/api/cs/order/${OS}`)).can.credit;
  };
  assert.equal(await read({ QuantityAllocated: 1, QuantityAvailableToFulfill: 0 }), true, 'Eco Pod has shipped in full');
  assert.equal(await read({ Quantity: 2, QuantityOrdered: 2, QuantityFulfilled: 1, QuantityAllocated: 2, QuantityAvailableToFulfill: 0, AdjustedLineAmount: 43 }), false, 'one of two shipped, one still at the warehouse');
  assert.equal(await read({ Quantity: 2, QuantityOrdered: 2, QuantityFulfilled: 1, QuantityAllocated: 1, QuantityAvailableToFulfill: 1, AdjustedLineAmount: 43 }), false, 'one of two shipped, one not yet allocated');
  assert.equal(await read({ QuantityAllocated: 1, QuantityAvailableToFulfill: 0, QuantityReturned: 1 }), false, 'shipped in full, and all of it came back');
});

test('each action offers its own change reasons from the org’s picklist, and keeps the ones the org added', () => {
  const all = REASON_FALLBACK.change.filter((x) => !REASON_HIDDEN.test(x));
  const std = reasonsFor(all);
  for (const [action, own] of Object.entries(REASONS_BY_ACTION)) assert.deepEqual(std[action], all.filter((r) => own.includes(r)), action);
  assert.ok(!std.cancel.includes('Damaged') && !std.adjust.includes('Duplicate Order') && !std.return.includes('Unknown') && !std.edit.includes('Defective'));
  // Picklist order, a value the org added that no action lists goes to all four, and a fee reason never gets here.
  const org = reasonsFor(['pretty', 'Other', 'Damaged', 'Wrong Item']);
  assert.deepEqual(org.cancel, ['pretty', 'Other', 'Wrong Item']);
  assert.deepEqual(org.return, ['pretty', 'Other', 'Damaged', 'Wrong Item']);
  for (const list of Object.values(org)) assert.ok(list.includes('pretty'));
  // An org with none of an action's reasons offers it all of them.
  assert.deepEqual(reasonsFor(['Damaged']).cancel, ['Damaged']);
});
