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
// OM Service Console's record pages (GET /api/cs/record/<object>/<id>): CS_RECORDS says which objects open and how each one reads,
// and recordReads() turns an entry into queries. Part of the read model (om-core.js); nothing here writes.
import { ID_RE, relField } from '../../shared/data/om-reads.js';
import { bundlesOf, groupFoLines } from '../../shared/data/om-bundles.js';
import { idList, notFound, bad } from '../../shared/data/om-core-util.js';

// ---------- OM Service Console record pages ----------
// The records an agent can open inside OM Service Console (GET /api/cs/record/<object>/<id>), and how each one is read: key fields,
// the records it points at, and the lists that hang off it. Anything not listed here is refused, and csRecord() in createCore()
// turns the rest into queries that select only the fields the org has. It is plain data: a new object is a new entry. Personal
// data stays out (no emails, phones, IP addresses or street addresses); the order page shows those to the agent who needs them.
//   field [label, path | [paths joined with ', '], kind]: kind is text (default), money, date, time, num, yes (shown when true) or url.
//   refTo(label, idPath, object, namePath, statusPath, up): a link to another record. `object` is a name, or { type: path } /
//     { prefix: { '1Os': 'OrderSummary' } } for a polymorphic lookup. `up` marks the parent the breadcrumb shows.
//   relList(key, label, object, by, row, opts): `by(id, describe)` makes the WHERE from the child's fields (null: this org cannot relate them,
//     so the list is left out); `row` says how a row reads; `opts.open = [field, object]` makes a line open the record it names.
export const getPath = (rec, path) => String(path).split('.').reduce((v, k) => v?.[k], rec);
const refTo = (label, id, obj, name = null, status = null, up = false) => ({ label, id, obj, name, status, up });
const whereEq = (f) => (id, d) => (d.fields.has(f) ? `${f} = '${id}'` : null);
const whereVia = (rel, f) => (id, d) => (d.rels.has(rel) ? `${rel}.${f} = '${id}'` : null);
const firstBy = (...bys) => (id, d) => { for (const by of bys) { const w = by(id, d); if (w) return w; } return null; };
const relList = (key, label, obj, by, row, o = {}) => ({ key, label, obj, by, row, n: 25, order: ['CreatedDate DESC'], ...o });
const ORD = ['OrderedDate DESC', 'CreatedDate DESC'];
const ROWS = {
  order: { title: ['OrderNumber'], sub: ['SalesChannel.SalesChannelName'], status: ['Status'], amount: ['GrandTotalAmount'], at: ['OrderedDate', 'CreatedDate'] },
  fo: { title: ['FulfillmentOrderNumber'], sub: ['FulfilledFromLocation.Name', 'DeliveryMethod.Name'], status: ['Status'], amount: ['GrandTotalAmount'], at: ['CreatedDate'] },
  shipment: { title: ['ShipmentNumber'], sub: ['Provider', 'TrackingNumber'], status: ['Status'], at: ['CreatedDate'] },
  ret: { title: ['ReturnOrderNumber'], status: ['Status'], amount: ['GrandTotalAmount', 'TotalAmount'], at: ['CreatedDate'] },
  ops: { title: ['Method', 'Type'], sub: ['Type'], amount: ['AuthorizationAmount'], at: ['CreatedDate'] },
  // `parent`: the payment summary a payment record belongs to, so the order page can group them under it.
  auth: { title: ['PaymentAuthorizationNumber'], status: ['Status'], amount: ['Amount'], at: ['Date', 'CreatedDate'], parent: ['OrderPaymentSummaryId'] },
  payment: { title: ['PaymentNumber'], sub: ['Type'], status: ['Status'], amount: ['Amount'], at: ['Date', 'CreatedDate'], parent: ['OrderPaymentSummaryId'] },
  refund: { title: ['RefundNumber'], sub: ['Type'], status: ['Status'], amount: ['Amount'], at: ['Date', 'CreatedDate'], parent: ['OrderPaymentSummaryId'] },
  invoice: { title: ['DocumentNumber', 'InvoiceNumber'], status: ['Status'], amount: ['TotalAmountWithTax', 'TotalAmount'], at: ['InvoiceDate', 'CreatedDate'] },
  memo: { title: ['DocumentNumber', 'CreditMemoNumber'], status: ['Status'], amount: ['TotalAmountWithTax', 'TotalAmount'], at: ['CreditDate', 'CreatedDate'] },
  credit: { title: ['PaymentCreditNumber'], sub: ['CreditType'], amount: ['Amount'], at: ['EffectiveDate', 'CreatedDate'] },
  exception: { title: ['Category'], sub: ['ProcessExceptionNumber', 'Severity'], status: ['Status'], at: ['CreatedDate'] },
  change: { title: ['OrderItemSummaryChangeNumber', 'ChangeType'], sub: ['ChangeType', 'Reason'], at: ['CreatedDate'] },
};
const ITEM = ['Product2.Name', 'OrderItemSummary.Name', 'Description']; // what a line item is called, by whichever the org fills in
const PE_BY = (id, d) => (d.fields.has('AttachedToId') ? `AttachedToId = '${id}'` : null);
const exceptions = () => relList('exceptions', 'Exceptions', 'ProcessException', PE_BY, ROWS.exception);
// Money records belong to an order through its payment summary.
const viaPayments = whereVia('OrderPaymentSummary', 'OrderSummaryId');
const ORDER_REF = refTo('Order', 'OrderSummaryId', 'OrderSummary', 'OrderSummary.OrderNumber', 'OrderSummary.Status');
const PAY_RESULT = ['Gateway result', ['GatewayResultCode', 'GatewayResultCodeDescription']];

export const CS_RECORDS = {
  Account: { label: 'Customer', title: ['Name'], account: ['Id'],
    fields: [['Customer since', 'CreatedDate', 'date'], ['Account type', 'Type'], ['Rating', 'Rating'], ['Account owner', 'Owner.Name']],
    related: [
      relList('orders', 'Orders', 'OrderSummary', whereEq('AccountId'), ROWS.order, { n: 10, order: ORD }),
      { key: 'cases', label: 'Cases', obj: 'Case', custom: 'cases' }, // read like the Cases tab, so the two agree
      relList('returns', 'Returns', 'ReturnOrder', whereEq('AccountId'), ROWS.ret, { n: 10 }),
      relList('fulfillment', 'Fulfillment orders', 'FulfillmentOrder', whereVia('OrderSummary', 'AccountId'), ROWS.fo, { n: 10 }),
      relList('shipments', 'Shipments', 'Shipment', whereVia('OrderSummary', 'AccountId'), ROWS.shipment, { n: 10 }),
      relList('payments', 'Payments', 'Payment', whereEq('AccountId'), ROWS.payment, { n: 10 }),
      relList('refunds', 'Refunds', 'Refund', whereEq('AccountId'), ROWS.refund, { n: 10 }),
      relList('invoices', 'Invoices', 'Invoice', whereEq('BillingAccountId'), ROWS.invoice, { n: 10 }),
      relList('creditMemos', 'Credit memos', 'CreditMemo', whereEq('BillingAccountId'), ROWS.memo, { n: 10 })] },

  OrderSummary: { label: 'Order', title: ['OrderNumber'], status: 'Status', account: ['AccountId'],
    fields: [['Placed', 'OrderedDate', 'time'], ['Channel', 'SalesChannel.SalesChannelName'], ['Products', 'TotalAdjustedProductAmount', 'money'], ['Delivery', 'TotalAdjustedDeliveryAmount', 'money'], ['Tax', 'TotalTaxAmount', 'money'], ['Total', 'GrandTotalAmount', 'money']],
    related: [
      relList('fulfillment', 'Fulfillment orders', 'FulfillmentOrder', whereEq('OrderSummaryId'), ROWS.fo),
      relList('shipments', 'Shipments', 'Shipment', firstBy(whereEq('OrderSummaryId'), whereVia('FulfillmentOrder', 'OrderSummaryId')), ROWS.shipment),
      relList('returns', 'Returns', 'ReturnOrder', whereEq('OrderSummaryId'), ROWS.ret),
      relList('paymentSummaries', 'Payment summaries', 'OrderPaymentSummary', whereEq('OrderSummaryId'), ROWS.ops),
      relList('authorizations', 'Payment authorizations', 'PaymentAuthorization', viaPayments, ROWS.auth),
      relList('payments', 'Payments', 'Payment', viaPayments, ROWS.payment),
      relList('refunds', 'Refunds', 'Refund', viaPayments, ROWS.refund),
      relList('invoices', 'Invoices', 'Invoice', whereEq('ReferenceEntityId'), ROWS.invoice),
      relList('creditMemos', 'Credit memos', 'CreditMemo', whereEq('ReferenceEntityId'), ROWS.memo),
      relList('paymentCredits', 'Payment credits', 'PaymentCredit', viaPayments, ROWS.credit)] },

  OrderItemSummary: { label: 'Order item', title: ['Product2.Name', 'Name', 'ProductCode'], status: 'Status', order: ['OrderSummaryId'],
    fields: [ORDER_REF, ['SKU', 'StockKeepingUnit'], ['Product code', 'ProductCode'], ['Ordered', 'QuantityOrdered', 'num'], ['Fulfilled', 'QuantityFulfilled', 'num'], ['Cancelled', 'QuantityCanceled', 'num'], ['Returned', 'QuantityReturned', 'num'],
      ['Unit price', 'UnitPrice', 'money'], ['List price', 'ListPrice', 'money'], ['Adjustments', 'TotalAdjustmentAmount', 'money'], ['Tax', 'TotalTaxAmount', 'money'], ['Total', 'TotalPrice', 'money'],
      ['Earliest delivery', 'EarliestEstimatedDeliveryDate', 'date'], ['Latest delivery', 'LatestEstimatedDeliveryDate', 'date']],
    related: [
      relList('fulfillment', 'Fulfillment', 'FulfillmentOrderLineItem', whereEq('OrderItemSummaryId'), { title: ['FulfillmentOrder.FulfillmentOrderNumber'], sub: ['FulfillmentOrder.Status'], qty: ['Quantity'] }, { open: ['FulfillmentOrderId', 'FulfillmentOrder'] }),
      relList('shipments', 'Shipments', 'ShipmentItem', whereEq('OrderItemSummaryId'), { title: ['Shipment.ShipmentNumber'], sub: ['Shipment.Status'], qty: ['Quantity'] }, { open: ['ShipmentId', 'Shipment'] }),
      relList('returns', 'Returns', 'ReturnOrderLineItem', whereEq('OrderItemSummaryId'), { title: ['ReturnOrder.ReturnOrderNumber'], sub: ['ReasonForReturn'], qty: ['QuantityReturned'], amount: ['TotalLineAmount'] }, { open: ['ReturnOrderId', 'ReturnOrder'] }),
      relList('changes', 'Changes', 'OrderItemSummaryChange', whereEq('OrderItemSummaryId'), ROWS.change),
      exceptions()] },

  OrderItemSummaryChange: { label: 'Order change', title: ['OrderItemSummaryChangeNumber'], order: ['OrderSummaryId'],
    fields: [ORDER_REF, refTo('Order item', 'OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary.Name', null, true), ['Change type', 'ChangeType'], ['Reason', 'Reason'], ['Details', 'ReasonText'], ['Before fulfillment', 'IsPreFulfillment', 'yes'], ['Made', 'CreatedDate', 'time']],
    related: [] },

  FulfillmentOrder: { label: 'Fulfillment order', title: ['FulfillmentOrderNumber'], status: 'Status', order: ['OrderSummaryId'], account: ['AccountId'],
    fields: [ORDER_REF, ['Type', 'Type'], ['Fulfilled from', 'FulfilledFromLocation.Name'], ['Delivery method', 'DeliveryMethod.Name'], ['Ship to', ['FulfilledToCity', 'FulfilledToState']], ['Items', 'ItemCount', 'num'],
      ['Products', 'TotalProductAmount', 'money'], ['Delivery', 'TotalDeliveryAmount', 'money'], ['Tax', 'TotalTaxAmount', 'money'], ['Total', 'GrandTotalAmount', 'money'],
      refTo('Invoice', 'InvoiceId', 'Invoice', 'Invoice.DocumentNumber', 'Invoice.Status'), ['Reship', 'IsReship', 'yes'], ['On hold', 'IsSuspended', 'yes'],
      ['Created', 'CreatedDate', 'time'], ['Activated', 'ActivatedDate', 'time'], ['Delivered', 'DeliveryDate', 'date'], ['Closed', 'ClosedDate', 'time'], ['Last updated', 'LastModifiedDate', 'time']],
    related: [
      relList('lines', 'Items', 'FulfillmentOrderLineItem', whereEq('FulfillmentOrderId'), { title: ITEM, qty: ['Quantity'], amount: ['TotalPrice'] }, { open: ['OrderItemSummaryId', 'OrderItemSummary'] }),
      relList('shipments', 'Shipments', 'Shipment', whereEq('FulfillmentOrderId'), ROWS.shipment),
      exceptions()] },

  Shipment: { label: 'Shipment', title: ['ShipmentNumber'], status: 'Status', order: ['OrderSummaryId', 'FulfillmentOrder.OrderSummaryId'],
    fields: [ORDER_REF, refTo('Fulfillment order', 'FulfillmentOrderId', 'FulfillmentOrder', 'FulfillmentOrder.FulfillmentOrderNumber', 'FulfillmentOrder.Status', true),
      refTo('Return', 'ReturnOrderId', 'ReturnOrder', 'ReturnOrder.ReturnOrderNumber', 'ReturnOrder.Status'),
      ['Carrier', 'Provider'], ['Tracking number', 'TrackingNumber'], ['Tracking link', 'TrackingUrl', 'url'], ['Ship from', ['ShipFromCity', 'ShipFromState']], ['Ship to', ['ShipToCity', 'ShipToState']],
      ['Items', 'TotalItemsQuantity', 'num'], ['Expected delivery', 'ExpectedDeliveryDate', 'date'], ['Delivered', 'ActualDeliveryDate', 'date'], ['Created', 'CreatedDate', 'time'], ['Last updated', 'LastModifiedDate', 'time']],
    related: [relList('items', 'Items', 'ShipmentItem', whereEq('ShipmentId'), { title: ITEM, qty: ['Quantity'] }, { open: ['OrderItemSummaryId', 'OrderItemSummary'] })] },

  ReturnOrder: { label: 'Return', title: ['ReturnOrderNumber'], status: 'Status', order: ['OrderSummaryId'], account: ['AccountId'],
    fields: [ORDER_REF, refTo('Case', 'CaseId', 'Case', 'Case.CaseNumber', 'Case.Status'), ['Notes', 'Description'], ['Products', 'TotalProductAmount', 'money'], ['Tax', 'TotalTaxAmount', 'money'], ['Total', 'GrandTotalAmount', 'money'],
      ['Expected back', 'ExpectedArrivalDate', 'date'], ['Created', 'CreatedDate', 'time'], ['Last updated', 'LastModifiedDate', 'time']],
    related: [
      relList('lines', 'Items', 'ReturnOrderLineItem', whereEq('ReturnOrderId'), { title: ITEM, sub: ['ReasonForReturn'], qty: ['QuantityReturned', 'QuantityExpected'], amount: ['TotalLineAmount'] }, { open: ['OrderItemSummaryId', 'OrderItemSummary'] }),
      relList('shipments', 'Return shipments', 'Shipment', whereEq('ReturnOrderId'), ROWS.shipment),
      exceptions()] },

  Case: { label: 'Case', title: ['CaseNumber'], status: 'Status', account: ['AccountId'], order: (x) => [x.caseField],
    fields: (x) => [['Subject', 'Subject'], x.caseRel && refTo('Order', x.caseField, 'OrderSummary', `${x.caseRel}.OrderNumber`, `${x.caseRel}.Status`), ['Type', 'Type'], ['Priority', 'Priority'], ['Origin', 'Origin'], ['Reason', 'Reason'],
      ['Owner', 'Owner.Name'], ['Opened', 'CreatedDate', 'time'], ['Closed', 'ClosedDate', 'time'], ['Last updated', 'LastModifiedDate', 'time']].filter(Boolean),
    related: [
      relList('exceptions', 'Exceptions', 'ProcessException', whereEq('CaseId'), ROWS.exception),
      relList('returns', 'Returns', 'ReturnOrder', whereEq('CaseId'), ROWS.ret)] },

  ProcessException: { label: 'Exception', title: ['ProcessExceptionNumber'], status: 'Status', order: ['OrderSummaryId'],
    fields: [ORDER_REF, refTo('Case', 'CaseId', 'Case', 'Case.CaseNumber', 'Case.Status'), refTo('Attached to', 'AttachedToId', { type: 'AttachedTo.Type' }, 'AttachedTo.Name', null, true),
      ['Category', 'Category'], ['Severity', 'Severity'], ['Priority', 'Priority'], ['Message', 'Message'], ['Details', 'Description'], ['External reference', 'ExternalReference'], ['Owner', 'Owner.Name'],
      ['Raised', 'CreatedDate', 'time'], ['Last updated', 'LastModifiedDate', 'time']],
    related: [] },

  OrderPaymentSummary: { label: 'Payment summary', title: ['Method', 'Type'], order: ['OrderSummaryId'],
    fields: [ORDER_REF, ['Method', 'Method'], ['Type', 'Type'], ['Authorized', 'AuthorizationAmount', 'money'], ['Captured', 'CapturedAmount', 'money'], ['Refunded', 'RefundedAmount', 'money'], ['Balance', 'BalanceAmount', 'money'],
      ['Available to refund', 'AvailableToRefundAmount', 'money'], ['Last gateway message', 'LastPaymentGatewayMessage'], ['Created', 'CreatedDate', 'time']],
    related: [
      relList('authorizations', 'Payment authorizations', 'PaymentAuthorization', whereEq('OrderPaymentSummaryId'), ROWS.auth),
      relList('payments', 'Payments', 'Payment', whereEq('OrderPaymentSummaryId'), ROWS.payment),
      relList('refunds', 'Refunds', 'Refund', whereEq('OrderPaymentSummaryId'), ROWS.refund),
      exceptions()] },

  PaymentAuthorization: { label: 'Payment authorization', title: ['PaymentAuthorizationNumber'], status: 'Status', order: ['OrderPaymentSummary.OrderSummaryId'], account: ['AccountId'],
    fields: [refTo('Payment summary', 'OrderPaymentSummaryId', 'OrderPaymentSummary', 'OrderPaymentSummary.Method', null, true), ['Amount', 'Amount', 'money'], ['Captured', 'TotalPaymentCaptureAmount', 'money'], ['Reversed', 'TotalAuthReversalAmount', 'money'],
      ['Balance', 'Balance', 'money'], ['Authorized', 'Date', 'time'], ['Expires', 'ExpirationDate', 'time'], ['Processing mode', 'ProcessingMode'], ['Gateway reference', 'GatewayRefNumber'], PAY_RESULT, ['Created', 'CreatedDate', 'time']],
    related: [relList('payments', 'Payments', 'Payment', whereEq('PaymentAuthorizationId'), ROWS.payment), exceptions()] },

  Payment: { label: 'Payment', title: ['PaymentNumber'], status: 'Status', order: ['OrderPaymentSummary.OrderSummaryId'], account: ['AccountId'],
    fields: [refTo('Payment authorization', 'PaymentAuthorizationId', 'PaymentAuthorization', 'PaymentAuthorization.PaymentAuthorizationNumber', 'PaymentAuthorization.Status', true),
      refTo('Payment summary', 'OrderPaymentSummaryId', 'OrderPaymentSummary', 'OrderPaymentSummary.Method', null, true), ['Type', 'Type'], ['Amount', 'Amount', 'money'], ['Refunded', 'TotalRefundApplied', 'money'], ['Balance', 'Balance', 'money'],
      ['Paid', 'Date', 'time'], ['Processing mode', 'ProcessingMode'], ['Gateway reference', 'GatewayRefNumber'], PAY_RESULT, ['Created', 'CreatedDate', 'time']],
    related: [
      relList('invoices', 'Invoices paid', 'PaymentLineInvoice', whereEq('PaymentId'), { title: ['Invoice.DocumentNumber', 'PaymentLineInvoiceNumber'], sub: ['Type'], amount: ['Amount'], at: ['Date', 'CreatedDate'] }, { open: ['InvoiceId', 'Invoice'] }),
      relList('refunds', 'Refunds', 'RefundLinePayment', whereEq('PaymentId'), { title: ['Refund.RefundNumber', 'RefundLinePaymentNumber'], amount: ['Amount'], at: ['Date', 'CreatedDate'] }, { open: ['RefundId', 'Refund'] }),
      exceptions()] },

  Refund: { label: 'Refund', title: ['RefundNumber'], status: 'Status', order: ['OrderPaymentSummary.OrderSummaryId'], account: ['AccountId'],
    fields: [refTo('Payment summary', 'OrderPaymentSummaryId', 'OrderPaymentSummary', 'OrderPaymentSummary.Method', null, true), ['Type', 'Type'], ['Amount', 'Amount', 'money'], ['Balance', 'Balance', 'money'], ['Refunded', 'Date', 'time'],
      ['Processing mode', 'ProcessingMode'], PAY_RESULT, ['Created', 'CreatedDate', 'time']],
    related: [
      relList('payments', 'Payments refunded', 'RefundLinePayment', whereEq('RefundId'), { title: ['Payment.PaymentNumber', 'RefundLinePaymentNumber'], amount: ['Amount'], at: ['Date', 'CreatedDate'] }, { open: ['PaymentId', 'Payment'] }),
      exceptions()] },

  Invoice: { label: 'Invoice', title: ['DocumentNumber', 'InvoiceNumber'], status: 'Status', order: ['ReferenceEntityId'], account: ['BillingAccountId'],
    fields: [refTo('Billed for', 'ReferenceEntityId', { prefix: { '1Os': 'OrderSummary' } }), ['Invoice date', 'InvoiceDate', 'date'], ['Due', 'DueDate', 'date'], ['Total', 'TotalAmountWithTax', 'money'], ['Tax', 'TotalTaxAmount', 'money'],
      ['Payments applied', 'NetPaymentsApplied', 'money'], ['Credits applied', 'NetCreditsApplied', 'money'], ['Balance', 'Balance', 'money'], ['Notes', 'Description'], ['Created', 'CreatedDate', 'time']],
    related: [
      relList('lines', 'Lines', 'InvoiceLine', whereEq('InvoiceId'), { title: ['Name', 'Description'], qty: ['Quantity'], amount: ['LineAmount', 'ChargeAmount'] }),
      relList('payments', 'Payments', 'PaymentLineInvoice', whereEq('InvoiceId'), { title: ['Payment.PaymentNumber', 'PaymentLineInvoiceNumber'], sub: ['Type'], amount: ['Amount'], at: ['Date', 'CreatedDate'] }, { open: ['PaymentId', 'Payment'] }),
      relList('creditMemos', 'Credit memos', 'CreditMemo', whereEq('ReferenceEntityId'), ROWS.memo),
      exceptions()] },

  CreditMemo: { label: 'Credit memo', title: ['DocumentNumber', 'CreditMemoNumber'], status: 'Status', order: ['Order_Summary__c', 'ReferenceEntityId'], account: ['BillingAccountId'],
    fields: [refTo('Credit for', 'ReferenceEntityId', { prefix: { '1Os': 'OrderSummary' } }), ['Credit date', 'CreditDate', 'date'], ['Category', 'Category'], ['Reason', 'ReasonCode'], ['Total', 'TotalAmountWithTax', 'money'], ['Tax', 'TotalTaxAmount', 'money'],
      ['Applied', 'TotalCreditAmountApplied', 'money'], ['Balance', 'Balance', 'money'], ['Notes', 'Description'], ['Created', 'CreatedDate', 'time']],
    related: [relList('lines', 'Lines', 'CreditMemoLine', whereEq('CreditMemoId'), { title: ['Name', 'Description'], amount: ['LineAmount', 'ChargeAmount'] }), exceptions()] },

  // A refund kept as store credit. Its free-text comments are left out: they can hold personal data.
  PaymentCredit: { label: 'Payment credit', title: ['PaymentCreditNumber'], order: ['OrderPaymentSummary.OrderSummaryId'], account: ['AccountId'],
    fields: [refTo('Payment summary', 'OrderPaymentSummaryId', 'OrderPaymentSummary', 'OrderPaymentSummary.Method', null, true), refTo('Credit memo', 'CreditMemoId', 'CreditMemo', 'CreditMemo.DocumentNumber', 'CreditMemo.Status', true),
      refTo('Return', 'ReturnOrderId', 'ReturnOrder', 'ReturnOrder.ReturnOrderNumber', 'ReturnOrder.Status', true), ['Credit type', 'CreditType'], ['Amount', 'Amount', 'money'], ['Balance', 'Balance', 'money'],
      ['Applied', 'TotalApplied', 'money'], ['Effective', 'EffectiveDate', 'date'], ['Created', 'CreatedDate', 'time']],
    related: [] },
};

export function recordReads(k) {
  const { soql, describe, readDescribe, pick, safe, instanceUrl, caseOrderRel } = k;
  const csCases = (...a) => k.csCases(...a);
  const relRows = (...a) => k.relRows(...a);
  const bundleLine = (...a) => k.bundleLine(...a);
  // ---------- record pages ----------
  // CS_RECORDS (top of this file) says what each page reads; this reads it. Every field goes through pick() and every object
  // through the describe cache, so an org without Shipments or Invoices, or without a field, has fewer lists and rows, not errors.
  const firstVal = (rec, paths) => { for (const p of paths || []) { const v = getPath(rec, p); if (v != null && v !== '') return v; } return null; };
  const present = (rec, paths) => (paths || []).map((p) => getPath(rec, p)).filter((v) => v != null && v !== '');
  function recField(rec, fl) {
    if (!Array.isArray(fl)) { // a link to another record
      const id = getPath(rec, fl.id), t = typeof fl.obj === 'string' ? fl.obj : fl.obj.type ? getPath(rec, fl.obj.type) : fl.obj.prefix[String(id).slice(0, 3)];
      const value = (fl.name && getPath(rec, fl.name)) || null, obj = ID_RE.test(id || '') && Object.hasOwn(CS_RECORDS, t) ? t : null;
      return value || obj ? { label: fl.label, kind: 'ref', value, obj, id: obj ? id : null, status: (fl.status && getPath(rec, fl.status)) || null } : null;
    }
    const [label, path, kind = 'text'] = fl, v = Array.isArray(path) ? present(rec, path).join(', ') : getPath(rec, path);
    return v == null || v === '' || (kind === 'yes' && v !== true) ? null : { label, value: v, kind };
  }
  const recRow = (x, r) => {
    const [obj, id] = r.open ? [r.open[1], getPath(x, r.open[0])] : Object.hasOwn(CS_RECORDS, r.obj) ? [r.obj, x.Id] : [], s = r.row;
    return { title: firstVal(x, s.title), sub: present(x, s.sub).map(String), status: firstVal(x, s.status), amount: firstVal(x, s.amount), qty: firstVal(x, s.qty), at: firstVal(x, s.at),
      cur: x.CurrencyIsoCode ?? null, open: ID_RE.test(id || '') ? { obj, id } : null, ...(s.parent ? { parent: firstVal(x, s.parent) ?? null } : {}), ...(r.key === 'paymentSummaries' ? { id: x.Id } : {}) };
  };
  // One related list: its own query, so one that fails (or an object the org lacks) takes out only itself. Null leaves it out.
  async function recList(r, id) {
    const out = await safe(async () => {
      if (r.custom === 'cases') { // the customer's cases as the Cases tab counts them (account, person contact, order)
        const cs = (await csCases(id)).cases;
        return cs && { rows: cs.slice(0, r.n ?? 10).map((k) => ({ title: k.Subject || null, sub: [k.CaseNumber, k.Type, k.Priority && `${k.Priority} priority`].filter(Boolean), status: k.Status ?? null, amount: null, qty: null,
          at: k.CreatedDate ?? null, cur: null, open: { obj: 'Case', id: k.Id } })), more: cs.length > (r.n ?? 10) };
      }
      const d = await readDescribe(r.obj), where = d && r.by(id, d);
      if (!where) return null;
      const s = r.row, f = await pick(r.obj, [...new Set(['Id', 'CurrencyIsoCode', ...[s.title, s.sub, s.status, s.amount, s.qty, s.at, s.parent].flatMap((p) => p || []), ...(r.open ? [r.open[0]] : [])])]); // twice in a SELECT is an error
      if (!f.includes('Id')) return null;
      const ord = r.order.find((o) => d.fields.has(o.split(' ')[0]));
      const rows = await soql(`SELECT ${f.join(', ')} FROM ${r.obj} WHERE ${where}${ord ? ` ORDER BY ${ord}` : ''} LIMIT ${r.n + 1}`);
      return { rows: rows.slice(0, r.n).map((x) => recRow(x, r)), more: rows.length > r.n };
    });
    return !out.ok ? { key: r.key, label: r.label, error: out.error } : out.data && { key: r.key, label: r.label, obj: r.obj, ...out.data };
  }
  // The order a record belongs to, for the breadcrumb: its number and status, and whose it is.
  async function recOrder(obj, rec, paths) {
    if (obj === 'OrderSummary') return { id: rec.Id, number: rec.OrderNumber ?? null, status: rec.Status ?? null, accountId: rec.AccountId ?? null };
    const oid = paths.map((p) => getPath(rec, p)).find((v) => ID_RE.test(v || '') && v.startsWith('1Os')); // 1Os: an Order Summary Id
    const f = oid ? await pick('OrderSummary', ['Id', 'OrderNumber', 'Status', 'AccountId']) : [];
    const [o] = f.includes('Id') ? await soql(`SELECT ${f.join(', ')} FROM OrderSummary WHERE Id = '${oid}'`).catch(() => []) : [];
    return o ? { id: o.Id, number: o.OrderNumber ?? null, status: o.Status ?? null, accountId: o.AccountId ?? null } : null;
  }
  // What a record page's actions need (service/record-actions.js): the record's own values they change or go by, and its
  // status picklist; a return order's lines; an exception's case priorities. Read with the record, so nothing more is asked.
  const REC_EDIT = { ProcessException: ['Status', 'Description', 'CaseId'], FulfillmentOrder: ['Status', 'StatusCategory', 'Type'], ReturnOrder: ['Status', 'Description'],
    Invoice: ['Balance', 'ReferenceEntityId'], CreditMemo: ['Balance', 'ReferenceEntityId'] };
  async function recEdit(obj, rec, d) {
    const values = Object.fromEntries(REC_EDIT[obj].map((f) => [f, getPath(rec, f) ?? null]));
    const out = { values, statuses: d.lists?.Status || [] };
    if (obj === 'ProcessException') out.priorities = (await describe('Case'))?.lists?.Priority || [];
    if (obj === 'ReturnOrder') {
      const f = await pick('ReturnOrderLineItem', ['Id', ...ITEM, 'Type', 'QuantityExpected', 'QuantityReceived', 'OrderItemSummaryId']);
      const rows = f.includes('QuantityExpected') ? await soql(`SELECT ${f.join(', ')} FROM ReturnOrderLineItem WHERE ReturnOrderId = '${rec.Id}' LIMIT 101`).catch(() => null) : null;
      out.lines = rows && rows.filter((x) => !/charge/i.test(x.Type || '')).slice(0, 100).map((x) => ({ id: x.Id, name: firstVal(x, ITEM), expected: x.QuantityExpected ?? 0, received: x.QuantityReceived ?? 0, orderItemSummaryId: x.OrderItemSummaryId ?? null }));
      const ids = idList([...new Set((out.lines || []).map((x) => x.orderItemSummaryId).filter(Boolean))]);
      const of = ids ? await pick('OrderItemSummary', ['Id', 'Name', 'Product2.Name', 'Quantity', 'QuantityOrdered', 'MainOrderItemSummaryId', 'OrderSummaryId']) : [];
      const ois = of.includes('MainOrderItemSummaryId') ? await soql(`SELECT ${of.join(', ')} FROM OrderItemSummary WHERE Id IN (${ids})`).catch(() => []) : [];
      if (ois.some((l) => l.MainOrderItemSummaryId)) {
        out.bundles = bundlesOf(ois.map(bundleLine), await relRows(ois[0].OrderSummaryId));
        out.units = groupFoLines(out.lines.map((x) => ({ id: x.id, orderItemSummaryId: x.orderItemSummaryId, qty: x.expected - x.received })), out.bundles).units;
      }
    }
    return out;
  }
  async function csRecord(obj, id) {
    const cfg = CS_RECORDS[obj];
    const desc = await readDescribe(obj);
    if (!desc) throw notFound(`${cfg.label} records are not available in this org`);
    // A Case reaches its order through a lookup the org names; the other objects' paths are fixed.
    const caseRel = obj === 'Case' ? await caseOrderRel() : null, x = { caseRel, caseField: caseRel && relField(caseRel) };
    const fields = typeof cfg.fields === 'function' ? cfg.fields(x) : cfg.fields, orderPaths = ((typeof cfg.order === 'function' ? cfg.order(x) : cfg.order) || []).filter(Boolean);
    const want = new Set(['Id', 'CurrencyIsoCode', ...cfg.title, cfg.status, ...orderPaths, ...(cfg.account || []), ...(REC_EDIT[obj] || [])].filter(Boolean));
    for (const fl of fields) for (const p of Array.isArray(fl) ? [].concat(fl[1]) : [fl.id, fl.name, fl.status, fl.obj.type]) if (p) want.add(p);
    const sel = await pick(obj, [...want]);
    if (!sel.includes('Id')) throw notFound(`${cfg.label} records are not available in this org`);
    const [rec] = await soql(`SELECT ${sel.join(', ')} FROM ${obj} WHERE Id = '${id}'`);
    if (!rec) throw notFound(`${cfg.label} not found`);
    const [order, edit, ...related] = await Promise.all([recOrder(obj, rec, orderPaths), REC_EDIT[obj] ? recEdit(obj, rec, desc) : null, ...cfg.related.map((r) => recList(r, id))]);
    const shown = fields.map((fl) => recField(rec, fl)), upRef = shown.find((v, i) => v?.obj && fields[i].up);
    // A link to the order the record belongs to is named by the order we already read, not by a second lookup.
    for (const v of shown) if (v?.obj === 'OrderSummary' && !v.value && v.id === order?.id) Object.assign(v, { value: order.number, status: order.status });
    return { obj, label: cfg.label, id: rec.Id, title: firstVal(rec, cfg.title), status: cfg.status ? getPath(rec, cfg.status) ?? null : null, currency: rec.CurrencyIsoCode ?? null,
      fields: shown.filter(Boolean), order: order && { id: order.id, number: order.number, status: order.status }, accountId: order?.accountId ?? firstVal(rec, cfg.account),
      up: upRef ? { obj: upRef.obj, id: upRef.id, title: upRef.value, label: CS_RECORDS[upRef.obj].label } : null, related: related.filter(Boolean), ...(edit && { edit }),
      recordUrl: `${instanceUrl()}/lightning/r/${obj}/${rec.Id}/view`, at: new Date().toISOString() };
  }

  // A record page: the object must be one CS_RECORDS lists (own keys only), and the Id a real one.
  const routes = [[/^\/api\/cs\/record\/([^/]+)\/([^/]+)$/, (m) => (Object.hasOwn(CS_RECORDS, m[1]) && ID_RE.test(m[2]) ? csRecord(m[1], m[2]) : bad('Bad record'))]];
  return { csRecord, routes };
}
