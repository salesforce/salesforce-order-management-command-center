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
// The sample data behind OM Service Console's record pages (?demo=1): every record a page links to opens, has fields, and has the same
// shape as om-core's csRecord() answers, so the screens can be tried end to end without an org.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from "../../../public/service-center/demo.js";
import { CS_RECORDS } from "../../../public/composition/om-core.js";

const open = (demo, obj, id) => demo.route(`/api/cs/record/${obj}/${id}`);
// Follow every link from every customer's page, once each.
async function crawl(demo) {
  const seen = new Map(), dangling = [];
  const visit = async (obj, id, from) => {
    const key = `${obj}/${id}`;
    if (seen.has(key)) return;
    seen.set(key, null);
    let r;
    try { r = await open(demo, obj, id); } catch (e) { dangling.push(`${key} from ${from}: ${e.message}`); return; }
    seen.set(key, r);
    const links = [...r.fields.filter((f) => f.kind === 'ref' && f.obj).map((f) => [f.obj, f.id]), ...r.related.flatMap((l) => l.rows).filter((x) => x.open).map((x) => [x.open.obj, x.open.id]),
      ...(r.up ? [[r.up.obj, r.up.id]] : []), ...(r.order && obj !== 'OrderSummary' ? [['OrderSummary', r.order.id]] : [])];
    for (const [o, i] of links) await visit(o, i, key);
  };
  for (const c of demo.customers()) await visit('Account', c.accountId, 'start');
  return { seen, dangling };
}

test('every record the sample pages link to opens, and every allowed kind of record is among them', async () => {
  const { seen, dangling } = await crawl(createDemo({ latency: false }));
  assert.deepEqual(dangling, []);
  assert.deepEqual([...new Set([...seen.keys()].map((k) => k.split('/')[0]))].sort(), Object.keys(CS_RECORDS).sort());
});

test('each sample record has fields, and each kind that has related lists has rows in at least one', async () => {
  const { seen } = await crawl(createDemo({ latency: false }));
  const by = {};
  for (const [k, r] of seen) (by[k.split('/')[0]] ||= []).push(r);
  for (const [obj, list] of Object.entries(by)) {
    assert.ok(list.every((r) => r.fields.length && r.title), `${obj}: every record has a title and fields`);
    if (CS_RECORDS[obj].related.length) assert.ok(list.some((r) => r.related.some((l) => l.rows.length)), `${obj}: some record has related rows`);
  }
});

test('the sample answers have the shape the real read does, so the page cannot tell them apart', async () => {
  const demo = createDemo({ latency: false }), keys = (o) => Object.keys(o).sort();
  const acc = demo.customers()[0].accountId, a = await open(demo, 'Account', acc), svc = await demo.route(`/api/service/customer/${acc}`);
  const o = await open(demo, 'OrderSummary', svc.orders.find((x) => x.Status === 'Fulfilled').Id), fo = await open(demo, 'FulfillmentOrder', o.related.find((l) => l.key === 'fulfillment').rows[0].open.id);
  const base = ['accountId', 'at', 'currency', 'fields', 'id', 'label', 'obj', 'order', 'recordUrl', 'related', 'status', 'title', 'up'];
  for (const r of [a, o]) assert.deepEqual(keys(r), base);
  // A record with actions (a fulfillment order) also carries what they go by.
  assert.deepEqual(keys(fo), [...base, 'edit'].sort());
  assert.deepEqual([keys(fo.edit), keys(fo.edit.values)], [['statuses', 'values'], ['Status', 'StatusCategory', 'Type']]);
  for (const l of [...a.related, ...o.related]) assert.deepEqual(keys(l), ['key', 'label', 'more', 'obj', 'rows']);
  // Payment records also say which payment summary they belong to (`parent`), and a summary carries its Id, as the real read does.
  const extra = { payments: ['parent'], refunds: ['parent'], authorizations: ['parent'], paymentSummaries: ['id'] };
  for (const l of [...a.related, ...o.related]) for (const row of l.rows) assert.deepEqual(keys(row), ['amount', 'at', 'cur', 'open', 'qty', 'status', 'sub', 'title', ...(extra[l.key] || [])].sort(), l.key);
  for (const f of fo.fields) assert.ok(['text', 'money', 'date', 'time', 'num', 'yes', 'url', 'ref'].includes(f.kind ?? 'text'), f.label);
});

test('a fulfilled order reaches its fulfillment order, shipment, payment and invoice, and a drill goes one level further', async () => {
  const demo = createDemo({ latency: false }), svc = await demo.route(`/api/service/customer/${demo.customers()[0].accountId}`);
  const order = svc.orders.find((x) => x.Status === 'Fulfilled'), r = await open(demo, 'OrderSummary', order.Id);
  const first = (rec, key) => rec.related.find((l) => l.key === key).rows[0].open;
  const ship = await open(demo, 'Shipment', first(r, 'shipments').id), fo = await open(demo, 'FulfillmentOrder', ship.up.id);
  assert.deepEqual([ship.status, fo.up, ship.fields.find((f) => f.label === 'Tracking link').kind], ['Delivered', null, 'url']);
  const pay = await open(demo, 'Payment', first(r, 'payments').id), auth = await open(demo, 'PaymentAuthorization', pay.up.id);
  assert.deepEqual([pay.up.obj, auth.up.obj, auth.related.find((l) => l.key === 'payments').rows[0].open.id], ['PaymentAuthorization', 'OrderPaymentSummary', pay.id]);
  const inv = await open(demo, 'Invoice', pay.related.find((l) => l.key === 'invoices').rows[0].open.id), item = await open(demo, 'OrderItemSummary', fo.related.find((l) => l.key === 'lines').rows[0].open.id);
  assert.ok(inv.related.find((l) => l.key === 'lines').rows.length && item.related.find((l) => l.key === 'shipments').rows[0].open.obj === 'Shipment');
});

test('approved bundle-order items open even when the order has no fulfillment', async () => {
  const demo = createDemo({ latency: false });
  const order = await demo.route('/api/cs/order/DOS000000002073');
  const bundle = order.bundles.find((entry) => entry.id === 'DOI000000002075');
  assert.ok(bundle, 'the approved sample order has the Summit camp kit');
  for (const id of bundle.lines) {
    const item = await open(demo, 'OrderItemSummary', id);
    assert.equal(item.order.id, order.order.Id);
    assert.ok(item.fields.length, `${id} keeps its item fields`);
    assert.ok(item.related.some((list) => list.key === 'fulfillment'));
  }
});

test('only listed objects and real Ids open; an Id that belongs to nothing is 404', async () => {
  const demo = createDemo({ latency: false });
  for (const [o, i] of [['User', 'DACC00000000001'], ['Shipment', 'nope'], [{}, 'DACC00000000001']]) await assert.rejects(open(demo, o, i), { code: 400 });
  await assert.rejects(open(demo, 'Shipment', 'DSH999999999999'), { code: 404 });
  await assert.rejects(open(demo, 'Account', 'DACC99999999999'), { code: 404 });
});

test('an adjustment made after shipping makes a credit memo the page can open', async () => {
  const demo = createDemo({ latency: false }), acc = demo.customers()[0].accountId;
  const svc = await demo.route(`/api/service/customer/${acc}`), order = svc.orders.find((x) => x.Status === 'Fulfilled');
  const full = await demo.route(`/api/cs/order/${order.Id}`), line = full.lines.find((l) => l.adjusted > 20);
  const post = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  const body = { op: 'adjust.preview', orderSummaryId: order.Id, reason: 'Damaged', description: '', kind: 'amount', withTax: false, lines: [{ id: line.id, value: 10 }] };
  await post(body);
  const done = await post({ ...body, op: 'adjust.submit', confirm: true });
  assert.ok(done.creditMemo.id);
  const memo = await open(demo, 'CreditMemo', done.creditMemo.id), after = await open(demo, 'OrderSummary', order.Id);
  assert.deepEqual([memo.order.id, after.related.find((l) => l.key === 'creditMemos').rows.some((x) => x.open.id === memo.id)], [order.Id, true]);
  assert.ok(after.related.find((l) => l.key === 'refunds').rows.length, 'the refund shows too');
});

test('a payment credit made with Give a credit opens from the order, and links to its payment summary and credit memo', async () => {
  const demo = createDemo({ latency: false }), acc = demo.customers()[0].accountId, post = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  const svc = await demo.route(`/api/service/customer/${acc}`), order = svc.orders.find((x) => x.Status === 'Fulfilled'), full = await demo.route(`/api/cs/order/${order.Id}`);
  const lines = full.lines.filter((l) => l.fulfilled > l.returned).map((l) => ({ id: l.id, room: l.adjusted }));
  const r = await post({ op: 'credit.submit', orderSummaryId: order.Id, amount: 5, reason: 'Other', lines, where: { credits: [{ paymentSummaryId: full.payments[0].Id, amount: 5, creditType: 'Credit' }] }, confirm: true });
  const [id] = r.credit.paymentCreditIds, after = await open(demo, 'OrderSummary', order.Id);
  assert.ok(after.related.find((l) => l.key === 'paymentCredits').rows.some((x) => x.open.id === id));
  const pc = await open(demo, 'PaymentCredit', id), refs = Object.fromEntries(pc.fields.filter((f) => f.kind === 'ref').map((f) => [f.obj, f.id]));
  assert.deepEqual([pc.up.obj, refs.OrderPaymentSummary, refs.CreditMemo], ['OrderPaymentSummary', full.payments[0].Id, r.creditMemo.id]);
  // The $5 of store credit is before tax, as the credit is: all of it, so the payment credit is the whole memo.
  assert.deepEqual([pc.fields.find((f) => f.label === 'Credit type').value, pc.fields.find((f) => f.label === 'Amount').value], ['Credit', r.credit.amount]);
  assert.ok(r.credit.amount > 5 && !r.refund, 'with its tax, and nothing left to refund');
});
