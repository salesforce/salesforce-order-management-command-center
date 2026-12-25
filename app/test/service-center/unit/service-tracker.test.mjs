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
// The Tracker's rules (service/track.js): stages and "in flight" from packages, late, which order leads, exception
// wording, folded cases and tracking links. Then the customer read's new fields, and an org without them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packagesOf, orderState, pickOrder, daysLate, reasonOf, failed, foldCases, trackingUrl, trend, usual, contact } from "../../../public/service-center/track.js";
import { fakeOrg, SCHEMA } from "../../support/fake-org.mjs";
import { lineMoney, lineStatus, moneyRows } from "../../../public/service-center/order-view.js";

const NOW = new Date('2026-10-23T15:00:00Z');
const item = (id, ordered, extra = {}) => ({ id, name: `Item ${id}`, ordered, canceled: 0, ...extra });
const fo = (id, extra = {}) => ({ Id: id, FulfillmentOrderNumber: `FO-${id}`, Status: 'Allocated', StatusCategory: 'ACTIVATED', FulfilledFromLocation: { Name: 'Reno NV Warehouse' }, shipments: [], items: [], ...extra });
const ship = (id, extra = {}) => ({ Id: id, ShipmentNumber: `SP-${id}`, Status: 'In Transit', Provider: 'UPS', TrackingNumber: '1Z1', CreatedDate: '2026-10-01T00:00:00Z', ...extra });

test('a split order: one box delivered, one in transit, reads as in transit, not stuck', () => {
  const o = { Id: 'o1', Status: 'Approved', items: [item('i1', 4)],
    fulfillmentOrders: [fo('f1', { Status: 'Fulfilled', StatusCategory: 'CLOSED', items: [{ id: 'i1', quantity: 4 }],
      shipments: [ship('s1', { Status: 'Delivered', ActualDeliveryDate: '2026-10-06T02:42:13Z' }), ship('s2', { Provider: 'FedEx', ExpectedDeliveryDate: '2026-10-08T12:00:00Z' })] })] };
  const st = orderState(o, [], NOW);
  assert.deepEqual(st.packages.map((p) => [p.kind, p.stage, p.done]), [['shipment', 4, true], ['shipment', 3, false]]);
  assert.equal(st.stage, 3);
  assert.equal(st.inFlight, true);
  assert.equal(st.split, '1 of 2 packages delivered');
  assert.equal(st.late.length, 1);
  assert.equal(st.late[0].late, 15);
  assert.deepEqual(st.pill, ['warn', 'Late']);
});

test('an order stuck at Approved whose fulfillment orders all closed is not in flight', () => {
  const o = { Id: 'o2', Status: 'Approved', items: [item('i1', 2)], fulfillmentOrders: [fo('f1', { Status: 'Fulfilled', StatusCategory: 'CLOSED', items: [{ id: 'i1', quantity: 2 }] })] };
  const st = orderState(o, [], NOW);
  assert.equal(st.inFlight, false);
  assert.equal(st.packages[0].noTracking, true);
  assert.deepEqual(st.pill, ['ok', 'Sent']);
});

test('an open exception or an open case keeps a finished order in flight', () => {
  const o = { Id: 'o3', Status: 'Fulfilled', items: null, fulfillmentOrders: [], exceptions: [] };
  assert.equal(orderState(o, [], NOW).inFlight, false);
  assert.equal(orderState({ ...o, exceptions: [{ category: 'Payment' }] }, [], NOW).inFlight, true);
  const st = orderState(o, [{ IsClosed: false, order: { id: 'o3' } }, { IsClosed: false, order: { id: 'other' } }], NOW);
  assert.equal(st.inFlight, true);
  assert.equal(st.cases.length, 1);
  assert.deepEqual(st.pill, ['run', 'Case open']);
});

test('lines no warehouse has yet are a Placed package; cancelled fulfillment orders are not packages', () => {
  const o = { Id: 'o4', Status: 'Approved', items: [item('i1', 3, { canceled: 1 }), item('i2', 1)],
    fulfillmentOrders: [fo('f1', { items: [{ id: 'i1', quantity: 1 }] }), fo('f2', { StatusCategory: 'CANCELLED', items: [{ id: 'i2', quantity: 1 }] })] };
  const ps = packagesOf(o, NOW);
  assert.deepEqual(ps.map((p) => [p.kind, p.stage]), [['fo', 1], ['unrouted', 0]]);
  assert.deepEqual(ps[1].items.map((i) => [i.id, i.quantity]), [['i1', 1], ['i2', 1]]);
  assert.deepEqual(orderState(o, [], NOW).pill, ['', 'Being prepared']);
  const sent = { ...o, fulfillmentOrders: [fo('f1', { Status: 'Fulfilled', StatusCategory: 'CLOSED', items: [{ id: 'i1', quantity: 1 }] })] };
  assert.equal(orderState(sent, [], NOW).split, '1 of 2 packages sent');
});

test('a new order with nothing loaded about its lines is one Placed package', () => {
  const ps = packagesOf({ Id: 'o5', Status: 'Created', items: null, fulfillmentOrders: [] }, NOW);
  assert.deepEqual(ps.map((p) => [p.kind, p.items]), [['unrouted', null]]);
});

test('late falls back to the delivery group estimate, and counts whole days', () => {
  const p = { done: false, due: null };
  assert.equal(daysLate(p, { shipTo: { latest: '2026-10-20' } }, NOW), 3);
  assert.equal(daysLate(p, { shipTo: { latest: '2026-10-23' } }, NOW), 0);
  assert.equal(daysLate({ ...p, done: true }, { shipTo: { latest: '2026-10-01' } }, NOW), 0);
  assert.equal(daysLate(p, {}, NOW), 0);
});

test('the tracker leads with a problem, then late, then a case, then the newest in flight, then the newest', () => {
  const s = (id, date, x = {}) => ({ order: { Id: id, OrderedDate: date }, exceptions: [], late: [], cases: [], inFlight: false, ...x });
  const quiet = s('a', '2026-10-20'), moving = s('b', '2026-10-01', { inFlight: true }), kase = s('c', '2026-09-01', { cases: [1] }),
    late = s('d', '2026-08-01', { late: [1] }), bad = s('e', '2026-07-01', { exceptions: [1] });
  assert.equal(pickOrder([quiet, moving, kase, late, bad]).order.Id, 'e');
  assert.equal(pickOrder([quiet, moving, kase, late]).order.Id, 'd');
  assert.equal(pickOrder([quiet, moving, kase]).order.Id, 'c');
  assert.equal(pickOrder([quiet, moving]).order.Id, 'b');
  assert.equal(pickOrder([s('x', '2026-01-01'), quiet]).order.Id, 'a');
  assert.equal(pickOrder([quiet, bad], 'a').order.Id, 'a');
  assert.equal(pickOrder([]), null);
});

test('an exception reads its Description when Message is a template or a pointer', () => {
  assert.equal(reasonOf({ message: '[SKU:  - ]', description: 'Transfer requests reached the limit.' }), 'Transfer requests reached the limit.');
  assert.equal(reasonOf({ message: 'The Create Invoice action returned one or more errors. The Description field contains the errors.', description: 'An invoice already exists.' }), 'An invoice already exists.');
  assert.equal(reasonOf({ message: '[SKU: 6010029-24 - Insufficient Quantity]', description: 'The Description field contains the errors.' }), '[SKU: 6010029-24 - Insufficient Quantity]');
  assert.equal(reasonOf({ message: '[SKU:  - ]', description: null }), null);
  assert.equal(reasonOf({}), null);
  assert.equal(failed('Release Reservation'), 'Release reservation failed');
  assert.equal(failed('Transfer Reservation'), 'Transfer Reservation failed');
});

test('three or more open cases alike fold into one row; fewer stay', () => {
  const c = (n, subject, owner, at) => ({ Id: `c${n}`, Subject: subject, Owner: { Name: owner }, CreatedDate: at });
  const out = foldCases([c(1, 'Where is my order?', 'Dana', '2026-10-20'), c(2, 'Can you help me place an order?', 'Automated Process', '2023-07-02'),
    c(3, 'can you help me place an order? ', 'Automated Process', '2023-07-01'), c(4, 'Can you help me place an order?', 'Automated Process', '2023-07-03'),
    c(5, 'Refund', 'Dana', '2026-10-01'), c(6, 'Refund', 'Dana', '2026-10-02')]);
  assert.deepEqual(out.map((x) => (x.fold ? `fold ${x.cases.length}` : x.Id)), ['c1', 'fold 3', 'c5', 'c6']);
  assert.equal(out[1].oldest, '2023-07-01');
  assert.equal(out[1].owner, 'Automated Process');
});

test('tracking links: the org’s own, else the carrier’s page, else none', () => {
  assert.equal(trackingUrl({ url: 'https://www.ups.com/track?tracknum=1', carrier: 'UPS', tracking: '1Z' }), 'https://www.ups.com/track?tracknum=1');
  assert.equal(trackingUrl({ url: 'http://www.ups.com/track', carrier: 'UPS', tracking: '1Z' }), 'https://www.ups.com/track?tracknum=1Z');
  assert.equal(trackingUrl({ url: 'https://tracking.example.test/parcel', carrier: 'Acme', tracking: '1' }), null);
  assert.equal(trackingUrl({ carrier: 'UPS', tracking: '1Z 99' }), 'https://www.ups.com/track?tracknum=1Z%2099');
  assert.equal(trackingUrl({ carrier: 'FedEx', tracking: '7946' }), 'https://www.fedex.com/fedextrack/?trknbr=7946');
  assert.equal(trackingUrl({ carrier: 'USPS', tracking: '9400' }), 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400');
  assert.equal(trackingUrl({ carrier: 'Acme Freight', tracking: '1' }), null);
  assert.equal(trackingUrl({ url: 'javascript:alert(1)', carrier: 'Acme', tracking: '1' }), null);
});

test('About: how spending has gone, where they order, how they get in touch', () => {
  const y = (year, amount) => ({ year, amount, orders: 1 });
  // The bars carry the amounts: the words name the years, and the peak, the low and this year are the labelled bars.
  assert.deepEqual(trend([y(2021, 2822), y(2022, 2375), y(2023, 2753), y(2024, 198), y(2025, 947), y(2026, 1132)]),
    { say: 'Peaked in 2021, lowest in 2024, picking up since.', marks: [2021, 2024, 2026] });
  assert.deepEqual(trend([y(2021, 2822), y(2022, 198), y(2026, 100)]), { say: 'Peaked in 2021, lowest in 2022.', marks: [2021, 2022, 2026] });
  assert.deepEqual(trend([y(2024, 1000), y(2025, 1200), y(2026, 300)]), { say: 'About $1,100 a year since 2024.', marks: [2025, 2026] });
  assert.equal(trend([y(2026, 300)]), null);
  const o = (name) => ({ SalesChannel: name ? { SalesChannelName: name } : null });
  assert.deepEqual(usual([o('alpine'), o('alpine'), o('Web')]), ['Mostly orders through alpine', '2 of their last 3 orders']);
  assert.deepEqual(usual([o('alpine'), o('alpine')]), ['Orders through alpine', 'All of their last 2 orders']);
  assert.deepEqual(usual([o('alpine')]), ['Orders through alpine', 'Their last order']);
  assert.equal(usual([o(null)]), null);
  assert.equal(contact([{ kind: 'email' }, { kind: 'email' }, { kind: 'chat' }, { kind: 'case' }]), 'Gets in touch mostly by email (2 of 3 conversations).');
  assert.equal(contact([{ kind: 'call' }]), 'Always gets in touch by phone (1 conversation).');
  assert.equal(contact([{ kind: 'case' }]), null);
  assert.equal(contact([{ kind: 'chat' }, { kind: 'email' }, { kind: 'call' }]), 'Gets in touch by chat, email and phone (3 conversations).');
});

test('an order line shows its own discounts and taxes, then its total with tax', () => {
  const l = { qty: 4, unitPrice: 21.5, lineAmount: 86, adjusted: 76, adjustments: [{ name: '10% off Eco Pods', amount: -10 }],
    taxLines: [{ name: '6010025-12 - Tax', rate: 5, amount: 4.3 }, { name: '6010025-12 - Adjustment Tax', rate: 5, amount: -0.5 }] };
  assert.deepEqual(lineMoney(l), [['4 × $21.50', '$86.00'], ['10% off Eco Pods', '-$10.00', 'off'], ['Tax 5%', '$4.30', 'tax'], ['Tax on discount 5%', '-$0.50', 'tax'], ['Total with tax', '$79.80', 'total']]);
  assert.equal(lineStatus('PARTIALLYFULFILLED'), 'Partly fulfilled');
  assert.equal(lineStatus('Something new'), 'Something new');
});

test('payment records sit under the payment summary they belong to; the rest follow', () => {
  const r = (title, x = {}) => ({ title, ...x });
  const lists = [
    { key: 'paymentSummaries', rows: [r('Visa', { id: 'ops1' }), r('Gift card', { id: 'ops2' })] },
    { key: 'payments', rows: [r('P-2', { parent: 'ops2', at: '2026-10-02' }), r('P-1', { parent: 'ops1', at: '2026-10-01' }), r('P-9', { parent: null, at: '2026-10-03' })] },
    { key: 'authorizations', rows: [r('PA-1', { parent: 'ops1', at: '2026-09-30' })] },
    { key: 'refunds', rows: [r('R-1', { parent: 'ops1', at: '2026-10-05' })] },
    { key: 'invoices', rows: [r('INV-1')] }];
  assert.deepEqual(moneyRows(lists).map((x) => `${x.under ? '  ' : ''}${x.row.title}`), ['Visa', '  PA-1', '  P-1', '  R-1', 'Gift card', '  P-2', 'P-9', 'INV-1']);
});

// ---------- the customer read ----------
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const ACC = id18('001', 1), OS1 = id18('1Os', 1), FO1 = id18('0a3', 1), OI1 = id18('10u', 1), FLI = id18('0a4', 1), SH1 = id18('0OB', 1), SH2 = id18('0OB', 2);
const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const RICH = {
  ProcessException: [...SCHEMA.ProcessException, ...f('Description')],
  FulfillmentOrder: [...SCHEMA.FulfillmentOrder, ...f('StatusCategory')],
  Shipment: [...SCHEMA.Shipment, ...f('ExpectedDeliveryDate', 'ActualDeliveryDate')],
  OrderDeliveryGroupSummary: [...SCHEMA.OrderDeliveryGroupSummary, ...f('LatestEstimatedDeliveryDate')],
  ShipmentItem: [...f('Id', 'Quantity'), ref('ShipmentId', 'Shipment', 'Shipment'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary'), ref('FulfillmentOrderLineItemId', 'FulfillmentOrderLineItem', 'FulfillmentOrderLineItem')],
};
const queries = [
  [/FROM Account WHERE Id =/, [{ Id: ACC, Name: 'Philip Egan', IsPersonAccount: true }]],
  [/FROM OrderSummary WHERE AccountId/, [{ Id: OS1, OrderNumber: '00035908', Status: 'Approved', GrandTotalAmount: 80.85, OrderedDate: '2026-09-28T10:00:00Z' }]],
  [/FROM OrderItemSummary/, [{ Id: OI1, OrderSummaryId: OS1, Name: 'Green tea', TypeCode: 'Product', QuantityOrdered: 4, QuantityCanceled: 0 }]],
  [/FROM OrderDeliveryGroupSummary/, [{ Id: id18('0ag', 1), OrderSummaryId: OS1, DeliverToCity: 'Burlington', DeliverToState: 'MA', LatestEstimatedDeliveryDate: '2026-10-09' }]],
  [/FROM FulfillmentOrderLineItem/, [{ Id: FLI, FulfillmentOrderId: FO1, OrderItemSummaryId: OI1, Quantity: 4, TypeCode: 'Product' }]],
  [/FROM FulfillmentOrder/, [{ Id: FO1, FulfillmentOrderNumber: 'FO-2092', Status: 'Fulfilled', StatusCategory: 'CLOSED', OrderSummaryId: OS1 }]],
  [/FROM ShipmentItem/, [{ Id: id18('0ob', 1), ShipmentId: SH1, OrderItemSummaryId: OI1, Quantity: 2 }, { Id: id18('0ob', 2), ShipmentId: SH2, FulfillmentOrderLineItemId: FLI, Quantity: 2 }]],
  [/FROM Shipment/, [{ Id: SH1, ShipmentNumber: 'SP-0074', Status: 'Delivered', FulfillmentOrderId: FO1, OrderSummaryId: OS1, ActualDeliveryDate: '2026-10-06T02:42:13Z' },
    { Id: SH2, ShipmentNumber: 'SP-0075', Status: 'In Transit', Provider: 'FedEx', FulfillmentOrderId: FO1, OrderSummaryId: OS1, ExpectedDeliveryDate: '2026-10-08T02:42:13Z' }]],
  [/COUNT\(Id\) c, MAX\(CreatedDate\) l FROM ProcessException/, [{ o: OS1, k: 'Release Reservation', c: 2, l: '2026-10-15T18:22:01Z' }]],
  [/FROM ProcessException WHERE OrderSummaryId IN/, [{ Id: id18('0Pe', 1), OrderSummaryId: OS1, Category: 'Release Reservation', Message: '[SKU:  - ]', Description: 'Transfer requests reached the limit.', CreatedDate: '2026-10-15T18:22:01Z' }]],
];

test('the customer read names what went in each box, and carries exception descriptions and estimates', async () => {
  const { core, soql } = fakeOrg({ schema: RICH, objects: [...Object.keys(SCHEMA), 'ShipmentItem'], queries });
  const r = await core.route(`/api/service/customer/${ACC}`);
  const [o] = r.orders, [f1] = o.fulfillmentOrders;
  assert.equal(f1.StatusCategory, 'CLOSED');
  assert.deepEqual(f1.shipments.map((s) => s.items), [[{ id: OI1, name: 'Green tea', quantity: 2 }], [{ id: OI1, name: 'Green tea', quantity: 2 }]]);
  assert.equal(o.shipTo.latest, '2026-10-09');
  assert.equal(o.exceptions[0].description, 'Transfer requests reached the limit.');
  assert.ok(soql().some((q) => /FROM ShipmentItem WHERE Shipment\.OrderSummaryId IN/.test(q)));
});

test('an org without ShipmentItem or the new fields still answers, with items left null', async () => {
  const { core, soql } = fakeOrg({ objects: Object.keys(SCHEMA), queries });
  const r = await core.route(`/api/service/customer/${ACC}`);
  const [f1] = r.orders[0].fulfillmentOrders;
  assert.equal(f1.shipments[0].items, null);
  assert.ok(!soql().some((q) => /ShipmentItem|StatusCategory|Description|LatestEstimated/.test(q)));
});
