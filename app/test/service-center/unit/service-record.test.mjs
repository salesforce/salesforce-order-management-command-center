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
// OM Service Console's record pages: GET /api/cs/record/<object>/<id> in om-core.js, against the fake org. A record's key fields,
// the records it links to, and its related lists, each row openable in turn. The fake fails any POST, so these also prove the
// route stays read-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg, SCHEMA } from "../../support/fake-org.mjs";
import { CS_RECORDS } from "../../../public/composition/om-core.js";
import { OPEN } from "../../../public/service-center/routes.js";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const iso = (d) => `2026-09-${String(d).padStart(2, '0')}T10:00:00.000+0000`;
const ACC = id18('001', 1), OS1 = id18('1Os', 1), FO1 = id18('0a3', 1), SH1 = id18('0Cj', 1), OI1 = id18('10u', 1), RO1 = id18('0Ri', 1), CASE1 = id18('500', 1);
const OPS1 = id18('0bM', 1), PA1 = id18('0Ph', 1), PAY1 = id18('0Pm', 1), REF1 = id18('0Rf', 1), INV1 = id18('3tt', 1), CM1 = id18('50g', 1), PE1 = id18('0Pe', 1), CH1 = id18('0Pq', 1);

// Fuller shapes than the shared fake org's, for the objects a record page reads. Spread over the shared ones so other tests are unaffected.
const SCH = {
  ...SCHEMA,
  Account: [...SCHEMA.Account, ...f('Rating'), ref('OwnerId', 'Owner', 'User')],
  OrderSummary: [...f('Id', 'OrderNumber', 'Status', 'GrandTotalAmount', 'TotalAdjustedProductAmount', 'TotalTaxAmount', 'OrderedDate', 'CreatedDate', 'CurrencyIsoCode'), ref('AccountId', 'Account', 'Account'), ref('SalesChannelId', 'SalesChannel', 'SalesChannel')],
  FulfillmentOrder: [...f('Id', 'FulfillmentOrderNumber', 'Status', 'Type', 'GrandTotalAmount', 'TotalDeliveryAmount', 'FulfilledToCity', 'FulfilledToState', 'ItemCount', 'IsReship', 'CreatedDate', 'LastModifiedDate'),
    ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('AccountId', 'Account', 'Account'), ref('FulfilledFromLocationId', 'FulfilledFromLocation', 'Location'), ref('DeliveryMethodId', 'DeliveryMethod', 'OrderDeliveryMethod'), ref('InvoiceId', 'Invoice', 'Invoice')],
  FulfillmentOrderLineItem: [...f('Id', 'Quantity', 'TotalPrice', 'Description', 'CreatedDate'), ref('FulfillmentOrderId', 'FulfillmentOrder', 'FulfillmentOrder'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary'), ref('Product2Id', 'Product2', 'Product2')],
  Shipment: [...f('Id', 'ShipmentNumber', 'Status', 'Provider', 'TrackingNumber', 'TrackingUrl', 'ShipToCity', 'ShipToState', 'ExpectedDeliveryDate', 'ActualDeliveryDate', 'CreatedDate'),
    ref('FulfillmentOrderId', 'FulfillmentOrder', 'FulfillmentOrder'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('ReturnOrderId', 'ReturnOrder', 'ReturnOrder')],
  ShipmentItem: [...f('Id', 'Quantity', 'Description', 'CreatedDate'), ref('ShipmentId', 'Shipment', 'Shipment'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary'), ref('Product2Id', 'Product2', 'Product2')],
  ReturnOrder: [...f('Id', 'ReturnOrderNumber', 'Status', 'Description', 'GrandTotalAmount', 'CreatedDate'), ref('AccountId', 'Account', 'Account'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('CaseId', 'Case', 'Case')],
  OrderItemSummary: [...f('Id', 'Name', 'ProductCode', 'StockKeepingUnit', 'Status', 'TypeCode', 'QuantityOrdered', 'QuantityFulfilled', 'QuantityCanceled', 'QuantityReturned', 'UnitPrice', 'TotalPrice', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('Product2Id', 'Product2', 'Product2')],
  OrderItemSummaryChange: [...f('Id', 'OrderItemSummaryChangeNumber', 'ChangeType', 'Reason', 'ReasonText', 'IsPreFulfillment', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary')],
  Case: [...SCHEMA.Case, ...f('Reason', 'Origin', 'ClosedDate', 'LastModifiedDate')],
  ProcessException: [...SCHEMA.ProcessException, ...f('LastModifiedDate'), ref('AttachedToId', 'AttachedTo', 'FulfillmentOrder', 'Invoice')],
  OrderPaymentSummary: [...f('Id', 'Method', 'Type', 'AuthorizationAmount', 'CapturedAmount', 'RefundedAmount', 'BalanceAmount', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
  PaymentAuthorization: [...f('Id', 'PaymentAuthorizationNumber', 'Status', 'Amount', 'Date', 'Balance', 'TotalPaymentCaptureAmount', 'GatewayRefNumber', 'CreatedDate'), ref('AccountId', 'Account', 'Account'), ref('OrderPaymentSummaryId', 'OrderPaymentSummary', 'OrderPaymentSummary')],
  Payment: [...f('Id', 'PaymentNumber', 'Status', 'Type', 'Amount', 'Date', 'Balance', 'TotalRefundApplied', 'GatewayResultCode', 'GatewayResultCodeDescription', 'IpAddress', 'Email', 'CreatedDate'),
    ref('AccountId', 'Account', 'Account'), ref('PaymentAuthorizationId', 'PaymentAuthorization', 'PaymentAuthorization'), ref('OrderPaymentSummaryId', 'OrderPaymentSummary', 'OrderPaymentSummary')],
  Refund: [...f('Id', 'RefundNumber', 'Status', 'Type', 'Amount', 'Date', 'Balance', 'CreatedDate'), ref('AccountId', 'Account', 'Account'), ref('OrderPaymentSummaryId', 'OrderPaymentSummary', 'OrderPaymentSummary')],
  Invoice: [...f('Id', 'DocumentNumber', 'Status', 'InvoiceDate', 'DueDate', 'TotalAmountWithTax', 'TotalTaxAmount', 'Balance', 'NetPaymentsApplied', 'CreatedDate'), ref('BillingAccountId', 'BillingAccount', 'Account'), ref('ReferenceEntityId', 'ReferenceEntity', 'OrderSummary', 'CreditMemo', 'Order')],
  InvoiceLine: [...f('Id', 'Name', 'Quantity', 'LineAmount', 'CreatedDate'), ref('InvoiceId', 'Invoice', 'Invoice')],
  CreditMemo: [...f('Id', 'DocumentNumber', 'Status', 'CreditDate', 'TotalAmountWithTax', 'TotalTaxAmount', 'Balance', 'Category', 'ReasonCode', 'CreatedDate'), ref('BillingAccountId', 'BillingAccount', 'Account'), ref('ReferenceEntityId', 'ReferenceEntity', 'OrderSummary', 'Invoice')],
  CreditMemoLine: [...f('Id', 'Name', 'LineAmount', 'CreatedDate'), ref('CreditMemoId', 'CreditMemo', 'CreditMemo')],
  PaymentLineInvoice: [...f('Id', 'PaymentLineInvoiceNumber', 'Amount', 'Type', 'CreatedDate'), ref('InvoiceId', 'Invoice', 'Invoice'), ref('PaymentId', 'Payment', 'Payment')],
  RefundLinePayment: [...f('Id', 'RefundLinePaymentNumber', 'Amount', 'CreatedDate'), ref('PaymentId', 'Payment', 'Payment'), ref('RefundId', 'Refund', 'Refund')],
  ReturnOrderLineItem: [...f('Id', 'QuantityReturned', 'ReasonForReturn', 'TotalLineAmount', 'CreatedDate'), ref('ReturnOrderId', 'ReturnOrder', 'ReturnOrder'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary'), ref('Product2Id', 'Product2', 'Product2')],
  Product2: f('Id', 'Name', 'ProductCode'),
  Location: f('Id', 'Name'),
  SalesChannel: f('Id', 'SalesChannelName'),
};
const objects = Object.keys(SCH);

const ORDER = { Id: OS1, OrderNumber: '00001001', Status: 'Waiting to Fulfill', GrandTotalAmount: 328, AccountId: ACC, OrderedDate: iso(28), CreatedDate: iso(28), SalesChannel: { SalesChannelName: 'Web' } };
const FO = { Id: FO1, FulfillmentOrderNumber: 'FO-1', Status: 'Allocated', Type: 'Warehouse', GrandTotalAmount: 328, FulfilledToCity: 'Austin', FulfilledToState: 'TX', ItemCount: 2, IsReship: false, CreatedDate: iso(27),
  OrderSummaryId: OS1, FulfilledFromLocation: { Name: 'Dallas DC' }, DeliveryMethod: { Name: 'Ground' }, Invoice: null, InvoiceId: null };
const SH = { Id: SH1, ShipmentNumber: 'SH-1', Status: 'In Transit', Provider: 'UPS', TrackingNumber: '1Z999', TrackingUrl: 'https://ups.example/track/1Z999', ShipToCity: 'Austin', ShipToState: 'TX',
  ExpectedDeliveryDate: iso(30), ActualDeliveryDate: null, CreatedDate: iso(28), FulfillmentOrderId: FO1, FulfillmentOrder: { FulfillmentOrderNumber: 'FO-1', Status: 'Allocated', OrderSummaryId: OS1 }, OrderSummaryId: OS1, ReturnOrderId: null };
const IT = { Id: id18('0Sh', 1), Quantity: 1, Product2: { Name: 'Rain shell' }, OrderItemSummaryId: OI1 };
const PAY = { Id: PAY1, PaymentNumber: '00000321', Status: 'Processed', Type: 'Sale', Amount: 328, Date: iso(28), Balance: 0, TotalRefundApplied: 40, IpAddress: '10.0.0.7', Email: 'avery@example.com', CreatedDate: iso(28),
  AccountId: ACC, PaymentAuthorizationId: PA1, PaymentAuthorization: { PaymentAuthorizationNumber: 'PA-1', Status: 'Processed' }, OrderPaymentSummaryId: OPS1, OrderPaymentSummary: { Method: 'Visa', OrderSummaryId: OS1 } };

const rec = (obj, id, { q = [], ...org } = {}) => {
  const o = fakeOrg({ objects, schema: SCH, queries: [...q, ...BASE], ...org });
  return o.core.route(`/api/cs/record/${obj}/${id}`).then((r) => ({ ...o, r }), (e) => { throw Object.assign(e, { org: o }); });
};
const field = (r, label) => r.fields.find((x) => x.label === label);
const list = (r, key) => r.related.find((x) => x.key === key);
// Answers for every query a record page runs, newest rule first; a test puts its own in front to override.
const BASE = [
  [/FROM OrderSummary WHERE Id = /, [ORDER]],
  [/FROM Account WHERE Id = /, [{ Id: ACC, Name: 'Avery Chen', CreatedDate: iso(1), PersonContactId: id18('003', 1), Owner: { Name: 'Dana Agent' } }]],
  [/FROM FulfillmentOrder WHERE Id = /, [FO]],
  [/FROM FulfillmentOrder WHERE/, [FO]],
  [/FROM FulfillmentOrderLineItem WHERE OrderItemSummaryId/, [{ Id: id18('0a4', 2), Quantity: 1, FulfillmentOrderId: FO1, FulfillmentOrder: { FulfillmentOrderNumber: 'FO-1', Status: 'Allocated' } }]],
  [/FROM ShipmentItem WHERE OrderItemSummaryId/, [{ Id: id18('0Sh', 2), Quantity: 1, ShipmentId: SH1, Shipment: { ShipmentNumber: 'SH-1', Status: 'In Transit' } }]],
  [/FROM ReturnOrderLineItem WHERE OrderItemSummaryId/, [{ Id: id18('0Rj', 2), QuantityReturned: 1, ReasonForReturn: 'Wrong size', ReturnOrderId: RO1, ReturnOrder: { ReturnOrderNumber: 'RO-1' } }]],
  [/FROM FulfillmentOrderLineItem WHERE FulfillmentOrderId/, [{ Id: id18('0a4', 1), Quantity: 1, TotalPrice: 189, Product2: { Name: 'Rain shell' }, OrderItemSummaryId: OI1 }]],
  [/FROM Shipment WHERE Id = /, [SH]],
  [/FROM Shipment WHERE FulfillmentOrderId/, [SH]],
  [/FROM Shipment WHERE OrderSummaryId/, [SH]],
  [/FROM ShipmentItem WHERE ShipmentId/, [IT]],
  [/FROM ReturnOrder WHERE Id = /, [{ Id: RO1, ReturnOrderNumber: 'RO-1', Status: 'Submitted', GrandTotalAmount: 40, OrderSummaryId: OS1, CaseId: CASE1, Case: { CaseNumber: '00001042', Status: 'New' }, CreatedDate: iso(29) }]],
  [/FROM ReturnOrder WHERE (OrderSummaryId|AccountId|CaseId)/, [{ Id: RO1, ReturnOrderNumber: 'RO-1', Status: 'Submitted', GrandTotalAmount: 40, CreatedDate: iso(29) }]],
  [/FROM ReturnOrderLineItem WHERE ReturnOrderId/, [{ Id: id18('0Rj', 1), QuantityReturned: 1, ReasonForReturn: 'Wrong size', TotalLineAmount: 40, Product2: { Name: 'Rain shell' }, OrderItemSummaryId: OI1 }]],
  [/FROM OrderItemSummary WHERE Id = /, [{ Id: OI1, Name: 'Rain shell', ProductCode: 'NW-1', Status: 'ORDERED', QuantityOrdered: 2, QuantityFulfilled: 0, UnitPrice: 189, TotalPrice: 378, OrderSummaryId: OS1, Product2: { Name: 'Rain shell (M)' } }]],
  [/FROM OrderPaymentSummary WHERE Id = /, [{ Id: OPS1, Method: 'Visa', Type: 'Card', AuthorizationAmount: 328, CapturedAmount: 328, RefundedAmount: 40, BalanceAmount: 288, OrderSummaryId: OS1 }]],
  [/FROM OrderPaymentSummary WHERE OrderSummaryId/, [{ Id: OPS1, Method: 'Visa', Type: 'Card', AuthorizationAmount: 328, CreatedDate: iso(28) }]],
  [/FROM PaymentAuthorization WHERE Id = /, [{ Id: PA1, PaymentAuthorizationNumber: 'PA-1', Status: 'Processed', Amount: 328, OrderPaymentSummaryId: OPS1, OrderPaymentSummary: { Method: 'Visa', OrderSummaryId: OS1 }, AccountId: ACC }]],
  [/FROM PaymentAuthorization WHERE/, [{ Id: PA1, PaymentAuthorizationNumber: 'PA-1', Status: 'Processed', Amount: 328, Date: iso(28) }]],
  [/FROM Payment WHERE Id = /, [PAY]],
  [/FROM Payment WHERE/, [{ Id: PAY1, PaymentNumber: '00000321', Status: 'Processed', Amount: 328, Date: iso(28) }]],
  [/FROM Refund WHERE Id = /, [{ Id: REF1, RefundNumber: 'R-1', Status: 'Processed', Amount: 40, OrderPaymentSummaryId: OPS1, OrderPaymentSummary: { Method: 'Visa', OrderSummaryId: OS1 } }]],
  [/FROM Refund WHERE/, [{ Id: REF1, RefundNumber: 'R-1', Status: 'Processed', Amount: 40, Type: 'Referenced', Date: iso(29) }]],
  [/FROM Invoice WHERE Id = /, [{ Id: INV1, DocumentNumber: 'INV-1', Status: 'Posted', InvoiceDate: '2026-09-28', DueDate: '2026-10-28', TotalAmountWithTax: 328, Balance: 0, ReferenceEntityId: OS1 }]],
  [/FROM Invoice WHERE/, [{ Id: INV1, DocumentNumber: 'INV-1', Status: 'Posted', TotalAmountWithTax: 328, InvoiceDate: '2026-09-28' }]],
  [/FROM InvoiceLine WHERE InvoiceId/, [{ Id: id18('3ti', 1), Name: 'Rain shell', Quantity: 1, LineAmount: 189 }]],
  [/FROM CreditMemo WHERE Id = /, [{ Id: CM1, DocumentNumber: 'CM-1', Status: 'Posted', TotalAmountWithTax: 40, ReferenceEntityId: OS1 }]],
  [/FROM CreditMemo WHERE/, [{ Id: CM1, DocumentNumber: 'CM-1', Status: 'Posted', TotalAmountWithTax: 40, CreditDate: '2026-09-29' }]],
  [/FROM CreditMemoLine WHERE CreditMemoId/, []],
  [/FROM PaymentLineInvoice WHERE/, [{ Id: id18('0Pl', 1), Amount: 328, Invoice: { DocumentNumber: 'INV-1' }, InvoiceId: INV1, Payment: { PaymentNumber: '00000321' }, PaymentId: PAY1 }]],
  [/FROM RefundLinePayment WHERE/, [{ Id: id18('0Rl', 1), Amount: 40, Payment: { PaymentNumber: '00000321' }, PaymentId: PAY1, Refund: { RefundNumber: 'R-1' }, RefundId: REF1 }]],
  [/FROM OrderItemSummaryChange WHERE Id = /, [{ Id: CH1, OrderItemSummaryChangeNumber: 'C-1', ChangeType: 'Cancel', Reason: 'Damaged', IsPreFulfillment: true, OrderSummaryId: OS1, OrderItemSummaryId: OI1, OrderItemSummary: { Name: 'Rain shell' }, CreatedDate: iso(29) }]],
  [/FROM OrderItemSummaryChange WHERE/, [{ Id: CH1, OrderItemSummaryChangeNumber: 'C-1', ChangeType: 'Cancel', Reason: 'Damaged', CreatedDate: iso(29) }]],
  [/FROM ProcessException WHERE Id = /, [{ Id: PE1, ProcessExceptionNumber: 'PE-1', Category: 'Fulfillment', Status: 'New', Severity: 'High', Message: 'Could not allocate', AttachedToId: FO1, AttachedTo: { Name: 'FO-1', Type: 'FulfillmentOrder' }, OrderSummaryId: OS1, CreatedDate: iso(28) }]],
  [/FROM ProcessException WHERE AttachedToId/, [{ Id: PE1, ProcessExceptionNumber: 'PE-1', Category: 'Fulfillment', Status: 'New', Severity: 'High', CreatedDate: iso(28) }]],
  [/FROM ProcessException WHERE CaseId/, []],
  [/FROM Case WHERE Id = /, [{ Id: CASE1, CaseNumber: '00001042', Subject: 'Where is my order?', Status: 'New', Priority: 'High', Origin: 'Web', IsClosed: false, CreatedDate: iso(26), Order_Summary__c: OS1, Order_Summary__r: { OrderNumber: '00001001', Status: 'Waiting to Fulfill' } }]],
  [/FROM Case WHERE/, [{ Id: CASE1, CaseNumber: '00001042', Subject: 'Where is my order?', Status: 'New', Priority: 'High', IsClosed: false, CreatedDate: iso(26) }]],
  [/FROM OrderSummary WHERE (AccountId|Id IN)/, [ORDER]],
];

// ---------- the route ----------
test('a shipment: key fields, the order and fulfillment order it belongs to, and its items', async () => {
  const { r } = await rec('Shipment', SH1);
  assert.deepEqual([r.obj, r.label, r.id, r.title, r.status], ['Shipment', 'Shipment', SH1, 'SH-1', 'In Transit']);
  assert.deepEqual(r.order, { id: OS1, number: '00001001', status: 'Waiting to Fulfill' });
  assert.equal(r.accountId, ACC);
  assert.deepEqual(r.up, { obj: 'FulfillmentOrder', id: FO1, title: 'FO-1', label: 'Fulfillment order' });
  assert.deepEqual([field(r, 'Carrier').value, field(r, 'Tracking number').value, field(r, 'Tracking link').kind, field(r, 'Expected delivery').kind], ['UPS', '1Z999', 'url', 'date']);
  assert.equal(field(r, 'Delivered'), undefined); // empty fields are left out
  assert.deepEqual(field(r, 'Fulfillment order'), { label: 'Fulfillment order', kind: 'ref', value: 'FO-1', obj: 'FulfillmentOrder', id: FO1, status: 'Allocated' });
  assert.equal(r.recordUrl, `https://test.my.salesforce.com/lightning/r/Shipment/${SH1}/view`);
  // Items are lines, not records: a row links to the order item it ships.
  assert.deepEqual(list(r, 'items').rows, [{ title: 'Rain shell', sub: [], status: null, amount: null, qty: 1, at: null, cur: null, open: { obj: 'OrderItemSummary', id: OI1 } }]);
});

test('a fulfillment order lists its lines, its shipments and its exceptions, each openable', async () => {
  const { r } = await rec('FulfillmentOrder', FO1);
  assert.deepEqual(r.related.map((x) => x.key), ['lines', 'shipments', 'exceptions']);
  assert.equal(list(r, 'lines').rows[0].open.obj, 'OrderItemSummary');
  assert.deepEqual(list(r, 'shipments').rows.map((x) => [x.title, x.status, x.open]), [['SH-1', 'In Transit', { obj: 'Shipment', id: SH1 }]]);
  assert.deepEqual(list(r, 'exceptions').rows.map((x) => [x.title, x.open]), [['Fulfillment', { obj: 'ProcessException', id: PE1 }]]);
  assert.deepEqual(field(r, 'Ship to'), { label: 'Ship to', kind: 'text', value: 'Austin, TX' });
  assert.equal(field(r, 'Reship'), undefined); // a false flag says nothing
  assert.equal(field(r, 'Items').value, 2);
});

test('an order lists the records around it: fulfillment, shipments, returns, payments, invoices, credit memos', async () => {
  const { r, soql } = await rec('OrderSummary', OS1);
  assert.deepEqual([r.title, r.status, r.order.number, r.accountId], ['00001001', 'Waiting to Fulfill', '00001001', ACC]);
  assert.deepEqual(r.related.map((x) => x.key), ['fulfillment', 'shipments', 'returns', 'paymentSummaries', 'authorizations', 'payments', 'refunds', 'invoices', 'creditMemos']);
  assert.deepEqual(r.related.map((x) => x.rows.length), [1, 1, 1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(r.related.map((x) => x.rows[0].open.obj), ['FulfillmentOrder', 'Shipment', 'ReturnOrder', 'OrderPaymentSummary', 'PaymentAuthorization', 'Payment', 'Refund', 'Invoice', 'CreditMemo']);
  // Money records reach the order through its payment summary; documents through the reference entity.
  const q = soql().join('\n');
  assert.match(q, /FROM Payment WHERE OrderPaymentSummary\.OrderSummaryId = '1Os0+1'/);
  assert.match(q, /FROM Invoice WHERE ReferenceEntityId = '1Os0+1'/);
  assert.ok(soql().every((x) => !/INSERT|UPDATE|DELETE/i.test(x)));
});

test('payments: a payment points at its authorization and payment summary, and lists the invoices and refunds it was applied to', async () => {
  const { r } = await rec('Payment', PAY1);
  assert.deepEqual(r.up, { obj: 'PaymentAuthorization', id: PA1, title: 'PA-1', label: 'Payment authorization' });
  assert.deepEqual(r.order, { id: OS1, number: '00001001', status: 'Waiting to Fulfill' });
  assert.deepEqual(list(r, 'invoices').rows.map((x) => [x.title, x.amount, x.open]), [['INV-1', 328, { obj: 'Invoice', id: INV1 }]]);
  assert.deepEqual(list(r, 'refunds').rows.map((x) => [x.title, x.open]), [['R-1', { obj: 'Refund', id: REF1 }]]);
  assert.deepEqual(r.fields.map((x) => x.label).filter((x) => /address|email|phone/i.test(x)), []); // nothing personal
  assert.ok(!JSON.stringify(r).includes('10.0.0.7') && !JSON.stringify(r).includes('avery@example.com'));
});

test('invoices and credit memos link back to the order and list their lines', async () => {
  const inv = (await rec('Invoice', INV1)).r;
  assert.deepEqual(field(inv, 'Billed for'), { label: 'Billed for', kind: 'ref', value: '00001001', obj: 'OrderSummary', id: OS1, status: 'Waiting to Fulfill' });
  assert.deepEqual([inv.order.id, list(inv, 'lines').rows[0].title, field(inv, 'Invoice date').kind], [OS1, 'Rain shell', 'date']);
  const cm = (await rec('CreditMemo', CM1)).r;
  assert.deepEqual([cm.title, cm.order.id, cm.related.map((x) => x.key)], ['CM-1', OS1, ['lines', 'exceptions']]);
});

test('a return order shows its Description as Notes, not as a reason: the org fills it with free text (a name, the app\'s notes)', async () => {
  const { r } = await rec('ReturnOrder', RO1, { q: [[/FROM ReturnOrder WHERE Id = /, [{ Id: RO1, ReturnOrderNumber: 'RO-1', Status: 'Submitted', Description: 'Sent the blue one', GrandTotalAmount: 40, OrderSummaryId: OS1, CreatedDate: iso(29) }]]] });
  assert.deepEqual(field(r, 'Notes'), { label: 'Notes', kind: 'text', value: 'Sent the blue one' });
  assert.equal(field(r, 'Reason'), undefined); // each line's reason for return is on its row
});

test('an exception attached to a record opens it when the type is one the app shows, and names it when not', async () => {
  const { r } = await rec('ProcessException', PE1);
  assert.deepEqual(field(r, 'Attached to'), { label: 'Attached to', kind: 'ref', value: 'FO-1', obj: 'FulfillmentOrder', id: FO1, status: null });
  assert.equal(r.up.obj, 'FulfillmentOrder');
  const other = await rec('ProcessException', PE1, { q: [[/FROM ProcessException WHERE Id = /, [{ Id: PE1, ProcessExceptionNumber: 'PE-1', Category: 'Sync', Status: 'New', AttachedToId: id18('a0B', 1), AttachedTo: { Name: 'Sync job', Type: 'AsyncOperationTracker' }, OrderSummaryId: OS1 }]]] });
  assert.deepEqual(field(other.r, 'Attached to'), { label: 'Attached to', kind: 'ref', value: 'Sync job', obj: null, id: null, status: null });
  assert.equal(other.r.up, null);
});

test('a case reaches its order through whichever lookup the org has', async () => {
  const { r } = await rec('Case', CASE1);
  assert.deepEqual([r.title, r.status, r.order.id, field(r, 'Order').obj], ['00001042', 'New', OS1, 'OrderSummary']);
  assert.deepEqual(r.related.map((x) => x.key), ['exceptions', 'returns']);
  assert.equal(list(r, 'returns').rows[0].open.obj, 'ReturnOrder');
});

test('an order item lists where it went: fulfillment, shipments, returns, changes', async () => {
  const { r } = await rec('OrderItemSummary', OI1);
  assert.deepEqual([r.title, r.order.id, field(r, 'Ordered').value], ['Rain shell (M)', OS1, 2]);
  assert.deepEqual(r.related.map((x) => [x.key, x.rows[0].open?.obj]), [['fulfillment', 'FulfillmentOrder'], ['shipments', 'Shipment'], ['returns', 'ReturnOrder'], ['changes', 'OrderItemSummaryChange'], ['exceptions', 'ProcessException']]);
});

test('a customer lists their orders, cases, returns, fulfillment, shipments, payments, refunds, invoices and credit memos', async () => {
  const { r, soql } = await rec('Account', ACC);
  assert.deepEqual([r.title, r.accountId, r.order], ['Avery Chen', ACC, null]);
  assert.deepEqual(r.related.map((x) => x.key), ['orders', 'cases', 'returns', 'fulfillment', 'shipments', 'payments', 'refunds', 'invoices', 'creditMemos']);
  assert.deepEqual(list(r, 'cases').rows.map((x) => [x.title, x.open]), [['Where is my order?', { obj: 'Case', id: CASE1 }]]);
  assert.ok(soql().filter((x) => /^SELECT .* FROM (OrderSummary|Payment|Invoice) WHERE (AccountId|BillingAccountId)/.test(x)).every((x) => /LIMIT 11$/.test(x)), 'the newest ten of each, one more to know there are more');
});

test('more rows than fit are cut and flagged', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ Id: id18('0a3', 50 + i), FulfillmentOrderNumber: `FO-${i}`, Status: 'Allocated' }));
  const { r } = await rec('OrderSummary', OS1, { q: [[/FROM FulfillmentOrder WHERE/, many]] });
  assert.deepEqual([list(r, 'fulfillment').rows.length, list(r, 'fulfillment').more], [12, false]);
  const all = Array.from({ length: 30 }, (_, i) => ({ Id: id18('0a3', 50 + i), FulfillmentOrderNumber: `FO-${i}`, Status: 'Allocated' }));
  const big = (await rec('OrderSummary', OS1, { q: [[/FROM FulfillmentOrder WHERE/, all]] })).r;
  assert.deepEqual([list(big, 'fulfillment').rows.length, list(big, 'fulfillment').more], [25, true]);
});

// ---------- what may be opened, and with what ----------
test('only listed objects open, and only with a real Id: anything else is 400 before a query runs', async () => {
  const { core, calls } = fakeOrg({ objects, schema: SCH, queries: BASE });
  for (const bad of ['User', 'Contact', 'LiveChatTranscript', 'OrderItemSummaryChange%27', {}, undefined, undefined, undefined, 'Shipment%3BDROP', 'shipment'])
    await assert.rejects(core.route(`/api/cs/record/${bad}/${SH1}`), { code: 400 }, bad);
  for (const bad of ['nope', "x'or'1", 'a'.repeat(19), '00000000000000', encodeURIComponent(`${SH1}' OR Id != '`)])
    await assert.rejects(core.route(`/api/cs/record/Shipment/${bad}`), { code: 400 }, bad);
  assert.deepEqual(calls, []);
  await assert.rejects(core.route(`/api/cs/record/Shipment`), { code: 404 }); // not a route at all
  await assert.rejects(core.route(`/api/cs/record/Shipment/${SH1}/extra`), { code: 404 });
});

test('the page shows the same objects the route allows', () => {
  assert.deepEqual([...OPEN].sort(), Object.keys(CS_RECORDS).sort());
  for (const [obj, cfg] of Object.entries(CS_RECORDS)) assert.ok(cfg.label && cfg.title.length, obj);
});

test('a record the id points at but the org does not have is 404, and a wrong-object Id finds nothing', async () => {
  await assert.rejects(rec('Shipment', SH1, { q: [[/FROM Shipment WHERE Id = /, []]] }), { code: 404 });
  await assert.rejects(rec('Shipment', SH1, { objects: objects.filter((o) => o !== 'Shipment') }), { code: 404 });
});

// ---------- orgs differ ----------
test('an org without Shipments, Invoices or payments still opens an order and leaves those lists out', async () => {
  const gone = ['Shipment', 'ShipmentItem', 'Invoice', 'InvoiceLine', 'CreditMemo', 'CreditMemoLine', 'Payment', 'PaymentAuthorization', 'Refund', 'OrderPaymentSummary', 'ReturnOrder', 'ReturnOrderLineItem'];
  const { r, soql } = await rec('OrderSummary', OS1, { objects: objects.filter((o) => !gone.includes(o)) });
  assert.deepEqual(r.related.map((x) => x.key), ['fulfillment']);
  assert.ok(r.related.every((x) => !x.error));
  assert.ok(!soql().some((q) => gone.some((o) => q.includes(`FROM ${o} `))), 'nothing is queried from an object the org lacks');
});

test('a fulfillment order opens without Shipments, and without Invoice or Location on it', async () => {
  const schema = { ...SCH, FulfillmentOrder: SCH.FulfillmentOrder.filter((x) => !['InvoiceId', 'FulfilledFromLocationId', 'DeliveryMethodId'].includes(x.name)) };
  const { r, soql } = await rec('FulfillmentOrder', FO1, { schema, objects: objects.filter((o) => o !== 'Shipment') });
  assert.deepEqual(r.related.map((x) => x.key), ['lines', 'exceptions']);
  const q = soql().find((x) => /FROM FulfillmentOrder WHERE Id = /.test(x)); // the fake org answers whole rows, so look at what was asked for
  assert.ok(q && !/FulfilledFromLocation|DeliveryMethod|Invoice/.test(q));
});

test('a shipment that is not tied to an order directly is found through its fulfillment order', async () => {
  const schema = { ...SCH, Shipment: SCH.Shipment.filter((x) => x.name !== 'OrderSummaryId') };
  const { r, soql } = await rec('OrderSummary', OS1, { schema });
  assert.ok(list(r, 'shipments'));
  assert.ok(soql().some((x) => /FROM Shipment WHERE FulfillmentOrder\.OrderSummaryId = /.test(x)));
});

test('one related list failing shows its error and leaves the rest alone', async () => {
  const { r } = await rec('OrderSummary', OS1, { q: [[/FROM Invoice WHERE/, () => { throw new Error('Invoices are down'); }]] });
  assert.deepEqual(list(r, 'invoices'), { key: 'invoices', label: 'Invoices', error: 'Invoices are down' });
  assert.equal(list(r, 'shipments').rows.length, 1);
});

test('a record whose order cannot be read still opens, without a breadcrumb order', async () => {
  const { r } = await rec('Payment', PAY1, { objects: objects.filter((o) => o !== 'OrderSummary') });
  assert.deepEqual([r.title, r.order, r.accountId], ['00000321', null, ACC]); // the payment's own account stands in
});

test('every field goes through pick(): a field the org lacks is never selected', async () => {
  const schema = { ...SCH, Payment: SCH.Payment.filter((x) => x.name !== 'GatewayResultCode') };
  const { soql } = await rec('Payment', PAY1, { schema });
  const q = soql().find((x) => /FROM Payment WHERE Id = /.test(x));
  assert.ok(q && !q.includes('GatewayResultCode,') && q.includes('GatewayResultCodeDescription'));
});

test('no query names a field twice (Salesforce refuses it), whichever page the field is shared across', async () => {
  for (const [obj, id] of [['Account', ACC], ['OrderSummary', OS1], ['OrderItemSummary', OI1], ['FulfillmentOrder', FO1], ['Shipment', SH1], ['Payment', PAY1], ['Invoice', INV1], ['Case', CASE1]]) {
    const { soql } = await rec(obj, id);
    for (const q of soql()) { const cols = q.match(/^SELECT (.+?) FROM /)?.[1].split(', ') ?? []; assert.equal(new Set(cols).size, cols.length, `${obj}: ${q}`); }
  }
});

test('reading a record sends only GETs: no POST, no DML', async () => {
  const { calls } = await rec('Account', ACC);
  assert.ok(calls.every((c) => !c.startsWith('POST')));
});
