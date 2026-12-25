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
// Right after an exchange is placed, the agent's agreed raise goes on the exchange order (service/exchange-raise.js), inside
// the same submit, against the sample org: as differences on the exchange order's own lines, each at its own quantity. The
// result says what came of it. The warehouse already having the replacements (Review Focus 1) is said as that, with nothing
// sent, and the exchange stands whatever happens after it's placed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

const dom = installDom();
// The page's toast, which the fake DOM has none of: with it, a submit runs to its end (the order read again) as on the page.
const toastEl = document.createElement('div'), querySelector = document.querySelector;
document.querySelector = (sel) => (sel === '#toast' ? toastEl : querySelector.call(document, sel));
const { S, hooks, act, r2, rowsTable } = await import("../../../public/service-center/ui.js");
const { renderWork, openPanel, panelRequest, approval } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
const { priceReplacements, EXCHANGE_PANELS } = await import("../../../public/service-center/exchange.js");
const { raiseBody, raiseRows } = await import("../../../public/service-center/exchange-raise.js");
const { taxNameOf } = await import("../../../public/service-center/panel-kit.js");
const { hashOf } = await import("../../../public/service-center/routes.js");

const tick = () => new Promise((r) => setTimeout(r, 5));
const until = async (f, n = 300) => { for (let i = 0; i < n && !f(); i++) await tick(); };
const ACC = 'DACC00000000001';
const bodyOf = (opts) => (opts?.body ? JSON.parse(opts.body) : null);
const done = () => Object.assign(S, { cust: null, order: null, panel: null });
const draw = () => { const el = dom.root(); renderWork(el); return el; };
const hrefs = (el) => el.all().filter((e) => e.tagName === 'A').map((e) => e.getAttribute('href'));
// A failure row's link: the exchange order's own page, never Edit on it (Edit's pay-after and Take the payment hold what the
// whole exchange order is missing, not what the customer agreed to).
const linksIt = (el, acc, eo) => {
  const a = el.all().filter((e) => e.tagName === 'A' && e.textContent === 'Open the exchange order');
  assert.deepEqual(a.map((e) => e.getAttribute('href')), [hashOf.order(acc, eo)], 'the row opens the exchange order');
  assert.ok(!hrefs(el).includes(hashOf.action(acc, eo, 'edit')), 'and offers no Edit on it');
};

// Every call goes through `through(ctx, url, opts, body)` (the sample org when there's none). `ctx.sent` keeps each action
// posted, `ctx.eo` the exchange order once one is placed, and `ctx.gated` each time the page showed the sign-in screen. A
// failure's code becomes its status, as app.js does it, so the page tells a sign-in failure as it would there.
const exchangeRead = (ctx, url) => !!ctx.eo && String(url).split('?')[0] === `/api/cs/order/${ctx.eo}`;
// The exchange order as the page reads it, with its lines already at a warehouse (no longer editable).
const atWarehouse = async (ctx, url, opts) => {
  const res = await ctx.demo.route(url, opts);
  return exchangeRead(ctx, url) ? { ...res, lines: res.lines.map((l) => ({ ...l, editable: false })) } : res;
};

// One item coming back, a pair of socks going out, priced in the store, and the socks' price typed 6 over the store's.
async function raising(through = null) {
  const demo = createDemo({ latency: false }), ctx = { demo, sent: [], eo: null, gated: [] };
  hooks.j = async (url, opts) => {
    const b = bodyOf(opts);
    if (b?.op) ctx.sent.push(b);
    let res;
    try { res = await (through ? through(ctx, url, opts, b) : demo.route(url, opts)); }
    catch (e) { throw Object.assign(e, { status: e.status ?? e.code }); }
    if (b?.op === 'exchange.submit') ctx.eo = res.exchangeOrderId;
    return res;
  };
  hooks.render = () => {}; hooks.go = () => {}; hooks.gate = (s) => { ctx.gated.push(s); };
  const svc = await demo.route(`/api/service/customer/${ACC}`);
  const d = await demo.route(`/api/cs/order/${svc.orders.find((o) => o.Status === 'Fulfilled').Id}`), l = d.lines.find((y) => y.returnable > 0);
  const socks = (await demo.route(`/api/cs/products?q=socks&store=${d.store.id}&account=${d.order.AccountId}`)).list.find((y) => y.productId);
  S.cust = { id: ACC, svc, err: {} }; S.order = { id: d.order.Id, data: d, error: null }; S.panel = null;
  openPanel('exchange'); const p = S.panel; p.fillId = 'x1';
  Object.assign(p.f, { reason: d.returnReasons[0], qty: { [l.id]: '1' }, repl: [{ productId: socks.productId, name: socks.name, sku: socks.sku, quantity: '1' }] });
  await priceReplacements(d, p);
  await until(() => p.cart?.done || p.cart?.error);
  assert.ok(p.cart?.done, `priced: ${p.cart?.error}`);
  const unit = p.cart.data.breakdown.lines.find((y) => y.productId === socks.productId && !y.partOf).unit;
  p.f.chg = { [socks.productId]: { price: String(r2(unit + 6)) } };
  return { ctx, d, p, socks };
}
// Preview, tick and Submit, as Agentforce's approval card runs them, and wait for the submit to finish (`n` ticks at most). The
// exchange is placed, and nothing after it fails the submit.
async function place(p, n = 300) {
  approval('x1').preview();
  await until(() => p.preview || p.error);
  assert.ok(p.preview, `previewed: ${p.error}`);
  p.confirm = true;
  approval('x1').submit();
  await until(() => !p.busy && (p.result || p.error), n);
  assert.ok(p.result, `placed: ${p.error}`);
  assert.ok(!p.error, `nothing failed after placing: ${p.error}`);
  return p.result;
}

test('right after it’s placed, the raise goes on the exchange order', async () => {
  let before = null;
  const { ctx, p, socks } = await raising(async (c, url, opts, b) => {
    if (b?.op === 'raise.preview') return { ...await c.demo.route(url, opts), approvalToken: 'reviewed-raise' };
    if (b?.op === 'raise.submit') {
      assert.equal(b.approvalToken, 'reviewed-raise');
      before = await c.demo.route(`/api/cs/order/${b.exchangeOrderId}`);
    }
    return c.demo.route(url, opts);
  });
  const r = await place(p);
  assert.ok(before, 'the raise was sent');
  const sent = ctx.sent.find((b) => b.op === 'raise.submit'), bl = before.lines.find((y) => y.productId === socks.productId && !y.partOf);
  const review = ctx.sent.find((b) => b.op === 'raise.preview');
  assert.deepEqual(sent, { ...review, op: 'raise.submit', confirm: true, approvalToken: 'reviewed-raise' });
  assert.equal(sent.exchangeOrderId, r.exchangeOrderId);
  assert.equal(sent.lines[0].id, bl.id);
  assert.equal(sent.lines[0].quantity, bl.qty, 'at the line’s own quantity');
  assert.equal(sent.lines[0].unitPrice, r2(bl.unitPrice + 6));
  assert.equal(sent.confirm, true);
  assert.deepEqual([r.raiseDone.ok, r.raiseDone.amount], [true, 6]);
  assert.equal(r.roundingDone, undefined, 'with a raise that lands, no rounding is taken off on its own');
  assert.equal((await ctx.demo.route(`/api/cs/order/${r.exchangeOrderId}`)).order.GrandTotalAmount, r2(before.order.GrandTotalAmount + 6));
  assert.match(draw().textContent, /\$6\.00 more is on the exchange order\./);
  done();
});

// The gate keeps the raise under the Id the placing answered with; the exchange order's read may give it in another form.
test('the raise names the exchange order by the Id it was placed with', async () => {
  const { ctx, p } = await raising(async (c, url, opts) => {
    const res = await c.demo.route(url, opts);
    return exchangeRead(c, url) ? { ...res, order: { ...res.order, Id: `${res.order.Id}AAA` } } : res;
  });
  const r = await place(p);
  assert.equal(ctx.sent.find((b) => b.op === 'raise.submit').exchangeOrderId, r.exchangeOrderId);
  assert.deepEqual([r.raiseDone.ok, r.raiseDone.amount], [true, 6]);
  done();
});

// Review Focus 1: the exchange order reached a fulfillment order before the raise. Nothing is sent or charged, the result
// says the warehouse has it, and the exchange stands.
test('the warehouse has it: said as that, nothing sent', async () => {
  const { ctx, p } = await raising(atWarehouse);
  const r = await place(p);
  assert.equal(r.raiseDone.warehouse, true);
  assert.equal(r.raiseDone.ok, false);
  assert.equal(r.raiseDone.amount, 6);
  assert.deepEqual(ctx.sent.filter((b) => b.op.startsWith('raise')), [], 'no raise.* or raisepay.* POST');
  assert.ok(r.exchangeOrderId, 'the exchange stands');
  const el = draw();
  assert.match(el.textContent, /The warehouse already has the replacements, so the \$6\.00 of changes couldn’t go on\. Nothing more is charged/);
  assert.ok(hrefs(el).includes(hashOf.order(ACC, r.exchangeOrderId)), 'the result links the exchange order');
  done();
});

test('Order Management refusing it is said the same way', async () => {
  const { ctx, p } = await raising(async (c, url, opts, b) => {
    if (b?.op === 'raise.submit') throw Object.assign(new Error("You can't change items that are already associated with a fulfillment order"), { code: 422 });
    return c.demo.route(url, opts);
  });
  const r = await place(p);
  assert.equal(ctx.sent.filter((b) => b.op === 'raise.submit').length, 1);
  assert.equal(r.raiseDone.warehouse, true);
  assert.match(draw().textContent, /The warehouse already has the replacements/);
  done();
});

test('a raise that doesn’t land lets the rounding step run', async () => {
  const { ctx, d, p } = await raising(atWarehouse);
  const b = panelRequest(p, d);
  assert.ok(b.changes?.length, 'the request carries the changes');
  await act(b);
  const r = await act({ ...b, op: 'exchange.submit', confirm: true });
  const x = await EXCHANGE_PANELS.exchange.after({ ...r, rounding: 0.01 }, d, b);
  assert.equal(x.raiseDone.warehouse, true);
  assert.deepEqual(ctx.sent.filter((s) => s.op.startsWith('rounding')).map((s) => s.op), ['rounding.preview']);
  assert.match(x.roundingDone.error, /No matching tax rounding/, 'the exchange did not actually owe the cent passed to the panel');
  done();
});

// With a raise that lands, the cents are part of what the customer was told: they don't come off on their own.
test('a raise that lands takes no rounding off on its own', async () => {
  const { ctx, d, p } = await raising();
  const b = panelRequest(p, d);
  await act(b);
  const r = await act({ ...b, op: 'exchange.submit', confirm: true });
  const x = await EXCHANGE_PANELS.exchange.after({ ...r, rounding: 0.01 }, d, b);
  assert.equal(x.raiseDone.ok, true);
  assert.equal(x.roundingDone, undefined);
  assert.deepEqual(ctx.sent.filter((s) => s.op.startsWith('rounding')), [], 'no rounding.* POST');
  done();
});

// Every read of the exchange order fails. The org also answers that the taxes rounded a cent apart, so the rounding step runs
// after the raise that couldn't go on: it takes the read the raise made, so the order is read 4 times in all, not 8.
test('the exchange stands whatever happens', async () => {
  let reads = 0;
  const { ctx, p } = await raising(async (c, url, opts, b) => {
    if (exchangeRead(c, url)) { reads++; throw new Error('The order couldn’t be read'); }
    const res = await c.demo.route(url, opts);
    return b?.op === 'exchange.submit' ? { ...res, rounding: 0.01 } : res;
  });
  const r = await place(p, 3000); // the exchange order is read 4 times, 1.5 s apart
  assert.equal(r.raiseDone.ok, false);
  assert.ok(!r.raiseDone.warehouse);
  assert.deepEqual(r.roundingDone, { ok: false, amount: 0.01, error: 'the exchange order couldn’t be read' });
  assert.equal(reads, 4, 'read once over, not again for the rounding');
  assert.deepEqual(ctx.sent.filter((b) => b.op.startsWith('raise') || b.op.startsWith('rounding')), []);
  const el = draw();
  assert.match(el.textContent, /The \$6\.00 of changes didn’t go on \(the exchange order couldn’t be read\)\. Nothing more is charged\./);
  assert.ok(hrefs(el).includes(hashOf.order(ACC, r.exchangeOrderId)), 'the result still links the exchange order');
  linksIt(el, ACC, r.exchangeOrderId);
  done();
});

// The gate refusing the raise is said as the gate's own words, never as a sign-in failure: here it's already on, because the
// same raise went on just before the page's.
test('a gate refusal of the raise is said in its words, and doesn’t show the sign-in screen', async () => {
  const { ctx, p } = await raising(async (c, url, opts, b) => {
    if (b?.op === 'raise.submit') await c.demo.route(url, opts);
    return c.demo.route(url, opts);
  });
  const r = await place(p);
  assert.equal(r.raiseDone.ok, false);
  assert.ok(!r.raiseDone.warehouse && !r.raiseDone.unsure);
  assert.equal(r.raiseDone.error, 'The agreed changes are already on this exchange order');
  assert.deepEqual(ctx.gated, [], 'hooks.gate isn’t called');
  assert.match(draw().textContent, /The \$6\.00 of changes didn’t go on \(The agreed changes are already on this exchange order\)/);
  done();
});

// With no answer, the raise may have gone on: it's said so, it isn't sent again, and no rounding comes off on its own.
test('a raise with no answer may or may not be on, and the rounding step doesn’t run', async () => {
  const { ctx, d, p } = await raising(async (c, url, opts, b) => {
    if (b?.op === 'raise.submit') throw Object.assign(new Error('Salesforce took too long to answer. The exchange order may already have the agreed changes: check it before trying again.'), { code: 504, unsure: true });
    return c.demo.route(url, opts);
  });
  const b = panelRequest(p, d);
  await act(b);
  const r = await act({ ...b, op: 'exchange.submit', confirm: true });
  const x = await EXCHANGE_PANELS.exchange.after({ ...r, rounding: 0.01 }, d, b);
  assert.deepEqual(x.raiseDone, { ok: false, unsure: true, amount: 6 });
  assert.equal(x.roundingDone, undefined);
  assert.deepEqual(ctx.sent.filter((s) => s.op.startsWith('rounding')), [], 'no rounding.* POST');
  assert.equal(ctx.sent.filter((s) => s.op === 'raise.submit').length, 1, 'sent once');
  assert.deepEqual(ctx.gated, []);
  const el = dom.root(); el.append(EXCHANGE_PANELS.exchange.result(x, d));
  assert.match(el.textContent, /Salesforce didn’t answer, so the \$6\.00 of changes may or may not be on the exchange order\. Check it in Salesforce before changing it: nothing more is charged until then\./);
  assert.doesNotMatch(el.textContent, /Edit the exchange order|Take the payment/);
  linksIt(el, ACC, r.exchangeOrderId);
  assert.ok(el.all().some((e) => e.classList.contains('err-inline') && /may or may not be on/.test(e.textContent)), 'said as a problem');
  done();
});

test('a typed tax with no tax line on the exchange order is one new tax line', async () => {
  const { d } = await raising();
  const pid = '01tDEMO00000099', lineId = 'DOI00000000099';
  const x = { order: { Id: 'DOS00000000099' }, reasons: ['Other'], charges: [],
    lines: [{ id: lineId, name: 'Socks', productId: pid, partOf: null, qty: 1, editable: true, unitPrice: 10, lineAmount: 10, taxLines: [] }] };
  // The gate knows the exchange order by the Id the placing answered with, so the raise names it by that, not by the Id its
  // read came back with (the two can differ in form: 15 or 18 characters).
  const { body } = raiseBody(x, [{ productId: pid, quantity: 1, fromUnit: 10, unitPrice: 10, fromTax: 0, tax: 0.5 }], d, 'DOS00000000098');
  assert.ok(taxNameOf(d), 'the order’s tax lines have a name');
  assert.deepEqual(body.newTaxes, [{ lineId, name: taxNameOf(d), amount: 0.5 }]);
  assert.ok(!('rate' in body.newTaxes[0]), 'a new tax line has no rate');
  assert.equal(body.lines, undefined, 'the price didn’t move');
  assert.deepEqual([body.op, body.exchangeOrderId, body.reason, body.confirm], ['raise.submit', 'DOS00000000098', 'Other', true]);
  done();
});

test('the raise moves only the line’s own tax lines, at its own quantity; a line not there or at a warehouse sends nothing', async () => {
  const { d } = await raising();
  const pid = '01tDEMO00000099', line = { id: 'DOI00000000099', name: 'Socks', productId: pid, partOf: null, qty: 2, editable: true, unitPrice: 10, lineAmount: 18,
    taxLines: [{ id: 'DTX00000000001', name: 'State tax', amount: 1.2 }, { id: 'DTX00000000002', name: 'City tax', amount: 0.6 }, { id: 'DTX00000000003', name: 'Product Adjustment Tax', amount: -0.2, adjustmentId: 'DAJ00000000001' }] };
  const part = { ...line, id: 'DOI00000000098', partOf: line.id, qty: 2 };
  const x = { order: { Id: 'DOS00000000099' }, reasons: ['Damaged', 'Other'], charges: [], lines: [part, line] };
  const change = { productId: pid, quantity: 2, fromUnit: 10, unitPrice: 11.5, fromTax: 1.8, tax: 2.7 };
  const { body } = raiseBody(x, [change], d);
  assert.deepEqual(body.lines, [{ id: line.id, quantity: 2, unitPrice: 11.5, lineAmount: 21 }], 'the bundle’s promoted main line increases by exactly the agreed difference');
  const cents = raiseBody({ ...x, lines: [{ ...line, lineAmount: 18.01 }] }, [{ ...change, unitPrice: 10.5 }], d);
  assert.deepEqual(cents.body.lines, [{ id: line.id, quantity: 2, unitPrice: 10.5, lineAmount: 19.01 }], 'an odd-cent promotion survives the exact dollar raise');
  assert.deepEqual(body.taxes, [{ id: 'DTX00000000001', amount: 1.8 }, { id: 'DTX00000000002', amount: 0.9 }], 'the discount’s tax line stays');
  assert.equal(body.newTaxes, undefined);
  assert.equal(body.reason, 'Other');
  assert.deepEqual(raiseBody({ ...x, lines: [{ ...line, editable: false }] }, [change], d), { warehouse: 'Socks' });
  assert.deepEqual(raiseBody({ ...x, lines: [{ ...line, qty: 0 }] }, [change], d), { missing: 'Socks' });
  assert.equal(typeof raiseBody({ ...x, lines: [] }, [change], d).missing, 'string');
  done();
});

// An org that hides OrderItemAdjustmentLineSummaryId: a discount's own tax line (negative, on a line with discounts) comes
// with no adjustmentId. It's still the discount's (edit-tax.js discountTax), so only the line's own tax moves.
test('a discount’s tax line with no adjustmentId stays as it is', async () => {
  const { d } = await raising();
  const pid = '01tDEMO00000099', line = { id: 'DOI00000000099', name: 'Socks', productId: pid, partOf: null, qty: 1, editable: true, unitPrice: 10, lineAmount: 10, adjusted: 8,
    adjustments: [{ id: 'DAJ00000000001', name: 'Promo', amount: -2 }],
    taxLines: [{ id: 'DTX00000000001', name: 'Sales tax', amount: 0.5 }, { id: 'DTX00000000002', name: 'Product Adjustment Tax', amount: -0.2, adjustmentId: null }] };
  const x = { order: { Id: 'DOS00000000099' }, reasons: ['Other'], charges: [], lines: [line] };
  const { body } = raiseBody(x, [{ productId: pid, quantity: 1, fromUnit: 10, unitPrice: 10, fromTax: 0.3, tax: 0.8 }], d);
  assert.deepEqual(body.taxes, [{ id: 'DTX00000000001', amount: 1 }], 'the line’s own tax up by 0.50, the discount’s untouched');
  assert.equal(body.newTaxes, undefined);
  done();
});

// A failure's own closing period doesn't double up inside the parentheses.
test('a failure that ends in a period reads cleanly in the result', () => {
  const r = { exchangeOrderId: 'DOS00000000099', raiseDone: { ok: false, amount: 6, error: 'Order Management said no.' } };
  const el = rowsTable(raiseRows(r, { order: { AccountId: ACC } })), text = el.textContent;
  assert.match(text, /didn’t go on \(Order Management said no\)\. Nothing more is charged\. Open the exchange order$/);
  assert.doesNotMatch(text, /\.\)/);
  linksIt(el, ACC, r.exchangeOrderId);
});
