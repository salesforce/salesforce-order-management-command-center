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
// The sample data behind OM Service Console's money panels (?demo=1): Give a credit and Finish a refund preview and submit with the
// requests their panels build, through the same gate the org gets (om-actions.js), and every refunding action honours where
// the agent sends the money. The order the page reads afterwards shows what changed: payment credits, what's left to refund.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from "../../../public/service-center/demo.js";
import { MONEY_PANELS, whereRequest, whereMissing, whereOptions, moneyLines } from "../../../public/service-center/money.js";

const ACC = 'DACC00000000001', JORDAN = 'DACC00000000002';
async function setup() {
  const demo = createDemo({ latency: false });
  const act = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  const read = (id) => demo.route(`/api/cs/order/${id}`);
  const all = async (a) => Promise.all((await demo.route(`/api/service/customer/${a}`)).orders.map((o) => read(o.Id)));
  return { demo, act, read, all };
}
// A panel as order.js holds it: its own inputs, and Where it goes (WHERE_KINDS) added to the request.
const panel = (kind, d) => ({ kind, f: { ...MONEY_PANELS[kind].init(d), where: { mode: 'back' } }, preview: null });
const request = (p, d) => { const b = MONEY_PANELS[p.kind].request(p, d), w = whereRequest(p, d); return w ? { ...b, where: w } : b; };
const avail = (d) => Object.fromEntries(d.payments.map((x) => [x.Method, x.AvailableToRefundAmount]));

test('a shipped order offers Give a credit; it previews the spread, and submits to a credit memo and a split', async () => {
  const { act, read, all } = await setup();
  const d = (await all(ACC)).find((x) => x.payments.length === 2), x = MONEY_PANELS.credit;
  assert.deepEqual(d.payments.map((y) => y.Method), ['Visa - 4242', 'Mastercard - 5454'], 'one order is paid with two cards');
  assert.deepEqual(d.creditTypes, ['Credit', 'Gift Card', 'Gift Certificate']);
  assert.ok(d.can.credit && x.can(d));
  const p = panel('credit', d);
  assert.equal(x.missing(p, d, x.request(p, d)), 'Enter the amount of the credit.');
  Object.assign(p.f, { amount: '10', reason: 'Not Satisfied', note: 'Late delivery' });
  let b = request(p, d);
  assert.equal(x.missing(p, d, b), null);
  assert.ok(b.lines.length >= 2 && b.lines.every((l) => l.room >= 0.01), 'the shipped lines, each with what’s left on it');
  const pv = await act(b);
  assert.equal(Math.round(pv.spread.reduce((n, s) => n + s.value, 0) * 100), 1000, 'the $10 shared over the lines to the cent');
  assert.ok(pv.preview.refundable > 10, 'with tax, it’s what the customer gets');
  p.preview = { key: JSON.stringify(b), raw: pv };
  assert.deepEqual(whereOptions(d, p, 'credit').map(([k]) => k), ['back', 'credit', 'split']);
  // Part as a gift card, the rest back: the credit and the refunds go to the cards in the agent's order.
  const [visa, mc] = d.payments.map((y) => y.Id);
  Object.assign(p.f.where, { mode: 'split', creditType: 'Gift Card', creditAmount: '4', order: [visa, mc] });
  b = request(p, d);
  assert.deepEqual(b.where, { credits: [{ paymentSummaryId: visa, amount: 4, creditType: 'Gift Card' }], refunds: [{ paymentSummaryId: visa, amount: Math.round((avail(d)['Visa - 4242'] - 4) * 100) / 100, cap: Math.round((avail(d)['Visa - 4242'] - 4) * 100) / 100 }, { paymentSummaryId: mc, amount: avail(d)['Mastercard - 5454'], cap: avail(d)['Mastercard - 5454'] }] });
  Object.assign(p.f.where, { order: [mc, visa] }); // the Mastercard first: it takes the credit, and the refund
  b = request(p, d);
  assert.equal(whereMissing(d, p, pv.preview.refundable, 'credit'), null);
  // The $4 is before tax, as the $10 is: the preview says what it comes to, and that's what the block shows.
  const pv2 = await act(b), gross = Math.round(4 * pv.preview.refundable * 10) / 100;
  assert.equal(pv2.where.credits[0].amount, gross);
  const lines = moneyLines(d, 'credit', pv2.preview, pv2.where).map((r) => r[0]);
  assert.deepEqual(lines.slice(0, 2), [`$${gross.toFixed(2)} as store credit (Gift Card)`, `$${(pv.preview.refundable - gross).toFixed(2)} back to Mastercard - 5454`]);
  await assert.rejects(act({ ...b, op: 'credit.submit' }), /confirm/);
  const r = await act({ ...b, op: 'credit.submit', confirm: true });
  assert.ok(r.creditMemo.id, 'a credit memo for the discount');
  assert.deepEqual([r.credit.started, r.credit.amount, r.credit.paymentCreditIds.length], [true, gross, 1]);
  assert.ok(r.refund.started && r.refund.creditMemoId === r.creditMemo.id);
  assert.deepEqual(r.refund.sequences.map((s) => s.orderPaymentSummaryId), [mc, visa].slice(0, r.refund.sequences.length));
  const after = await read(d.order.Id), pc = after.credits.find((c) => c.id === r.credit.paymentCreditIds[0]);
  assert.deepEqual([pc.type, pc.amount, pc.memoId, pc.paymentSummaryId], ['Gift Card', gross, r.creditMemo.id, mc]);
  assert.ok(!after.memos.some((m) => m.id === r.creditMemo.id), 'the memo is dealt with: nothing left on it');
  const before = avail(d), now = avail(after), moved = Math.round((before['Visa - 4242'] - now['Visa - 4242'] + before['Mastercard - 5454'] - now['Mastercard - 5454']) * 100) / 100;
  assert.equal(moved, pv.preview.refundable, 'a payment credit uses up refundable funds, as a refund does');
  assert.ok(now['Mastercard - 5454'] < before['Mastercard - 5454'], 'the refund went to the Mastercard first');
});

test('Finish a refund lists a memo that wasn’t refunded, and refunds it to the chosen card', async () => {
  const { act, read, all } = await setup(JORDAN);
  const d = (await all(JORDAN)).find((x) => x.can.settle), x = MONEY_PANELS.settle;
  assert.ok(d, 'one shipped order has a credit memo whose refund didn’t start');
  const m = d.memos[0];
  assert.deepEqual([m.balance > 0, m.credited], [true, false]);
  const p = panel('settle', d);
  assert.equal(p.f.pick, m.id, 'the first memo is picked');
  let b = request(p, d);
  assert.deepEqual(b, { op: 'settle.preview', orderSummaryId: d.order.Id, creditMemoId: m.id, amount: m.balance, existingCredit: false });
  assert.equal(x.previewTitle(), 'The app’s estimate');
  // Credit is offered only on a memo that has none yet; one whose credit can't be read is refund only.
  assert.ok(whereOptions(d, p, 'settle').some(([k]) => k === 'credit'));
  const unknown = { ...d, memos: [{ ...m, credited: null }] };
  assert.deepEqual(whereOptions(unknown, p, 'settle').map(([k]) => k), ['back']);
  assert.equal(request(p, unknown).existingCredit, true, 'unknown counts as credited, so a retry never doubles a credit');
  assert.match(whereMissing(unknown, { f: { ...p.f, where: { mode: 'credit', creditType: 'Credit' } } }, null, 'settle'), /only a refund can finish it/);
  const visa = d.payments[0];
  Object.assign(p.f.where, { mode: 'back', amounts: { [visa.Id]: String(m.balance) } });
  b = request(p, d);
  assert.deepEqual(b.where, { refunds: [{ paymentSummaryId: visa.Id, amount: m.balance, cap: visa.AvailableToRefundAmount }] });
  const pv = await act(b);
  assert.deepEqual(pv.preview, { amount: m.balance });
  assert.equal(whereMissing(d, { ...p, preview: { key: JSON.stringify(b), raw: pv } }, m.balance, 'settle'), null);
  const r = await act({ ...b, op: 'settle.submit', confirm: true });
  assert.deepEqual([r.amount, r.credit, r.refund.started, r.refund.creditMemoId, r.refund.sequences], [m.balance, null, true, m.id, [{ orderPaymentSummaryId: visa.Id, amount: m.balance }]]);
  const after = await read(d.order.Id);
  assert.deepEqual([after.memos.length, after.can.settle], [0, false], 'nothing left to finish');
  assert.equal(Math.round((visa.AvailableToRefundAmount - after.payments[0].AvailableToRefundAmount) * 100) / 100, m.balance);
  const again = await act({ ...b, op: 'settle.submit', confirm: true });
  assert.deepEqual([again.refund.started, /Nothing left to refund/.test(again.refund.error)], [false, true], 'and it can’t be refunded twice');
});

test('a memo refunded from its own page is finished too, and a credit on it says so', async () => {
  const { demo, act, read, all } = await setup(JORDAN);
  const d = (await all(JORDAN)).find((x) => x.can.settle), m = d.memos[0];
  const page = await demo.route(`/api/cs/record/CreditMemo/${m.id}`);
  assert.equal(page.edit.values.Balance, m.balance);
  await act({ op: 'memorefund.submit', orderSummaryId: d.order.Id, creditMemoId: m.id, balance: m.balance, confirm: true });
  assert.equal((await demo.route(`/api/cs/record/CreditMemo/${m.id}`)).edit.values.Balance, 0);
  assert.equal((await read(d.order.Id)).can.settle, false);
  // A credit on a memo that has one already is refused, as the gate refuses it.
  await assert.rejects(act({ op: 'settle.preview', orderSummaryId: d.order.Id, creditMemoId: m.id, amount: 1, existingCredit: true, where: { credits: [{ paymentSummaryId: d.payments[0].Id, amount: 1, creditType: 'Credit' }] } }), /already has a payment credit/);
});

test('an order with nothing shipped doesn’t offer Give a credit, and says why', async () => {
  const { act, all } = await setup();
  const d = (await all(ACC)).find((x) => x.order.Status === 'Approved'), x = MONEY_PANELS.credit;
  assert.deepEqual([d.can.credit, x.can(d), x.request(panel('credit', d), d).lines], [false, false, []]);
  assert.match(x.why, /Nothing has shipped/);
  assert.equal(MONEY_PANELS.settle.can(d), false);
  await assert.rejects(act({ op: 'credit.preview', orderSummaryId: d.order.Id, amount: 5, reason: 'Other', lines: [] }), /line/);
});

test('every refunding action takes where: credits only with a credit memo, refunds to the chosen card, exchange refuses it', async () => {
  const { act, read, all } = await setup();
  const os = await all(ACC), two = os.find((x) => x.payments.length === 2), [visa, mc] = two.payments.map((y) => y.Id);
  const l = two.lines.find((y) => y.returnable > 0);
  const credit = { credits: [{ paymentSummaryId: mc, amount: 1, creditType: 'Credit' }] };
  const waiting = os.find((x) => x.order.Status === 'Waiting to Fulfill'), wl = waiting.lines.find((y) => y.cancelable > 0);
  await assert.rejects(act({ op: 'cancel.preview', orderSummaryId: waiting.order.Id, reason: 'Other', lines: [{ id: wl.id, quantity: 1 }], where: { credits: [{ paymentSummaryId: waiting.payments[0].Id, amount: 1, creditType: 'Credit' }] } }),
    /A credit needs a credit memo: this change can only refund/);
  await assert.rejects(act({ op: 'exchange.preview', orderSummaryId: two.order.Id, storeId: two.store.id, accountId: two.order.AccountId, reason: 'Damaged', changeReason: 'Damaged', lines: [{ id: l.id, quantity: 1 }], where: credit }),
    /An exchange’s refund goes Order Management’s way/);
  // A return split: $1 as store credit on the Mastercard, the rest back to the Visa.
  const b = { op: 'return.preview', orderSummaryId: two.order.Id, reason: 'Damaged', lines: [{ id: l.id, quantity: 1 }], where: { ...credit, refunds: [{ paymentSummaryId: visa, amount: 30 }] } };
  const pv = await act(b);
  const r = await act({ ...b, op: 'return.submit', confirm: true });
  assert.deepEqual([r.credit.started, r.credit.amount, r.refund.started], [true, 1, true]);
  const after = await read(two.order.Id);
  assert.equal(after.credits.at(-1).paymentSummaryId, mc);
  assert.equal(Math.round((two.payments[0].AvailableToRefundAmount - after.payments[0].AvailableToRefundAmount) * 100) / 100, Math.round((pv.preview.refundable - 1) * 100) / 100, 'the last refund takes what’s left');
  // A return order keeps the choice as its hint, and receiving it applies it.
  const l2 = after.lines.find((y) => y.returnable > 0);
  const made = await act({ op: 'rma.submit', orderSummaryId: two.order.Id, reason: 'Defective', changeReason: 'Defective', lines: [{ id: l2.id, quantity: 1 }], where: { credits: [{ paymentSummaryId: mc, amount: 2, creditType: 'Gift Card' }] }, confirm: true });
  const ro = (await read(two.order.Id)).returns.find((x) => x.id === made.returnOrderId);
  const got = await act({ op: 'receive.submit', returnOrderId: ro.id, orderSummaryId: two.order.Id, reason: 'Defective', lines: [{ id: ro.lines[0].id, orderItemSummaryId: l2.id, received: 1 }], confirm: true });
  assert.deepEqual([got.credit.started, got.credit.amount], [true, 2]);
  assert.deepEqual((await read(two.order.Id)).credits.at(-1).type, 'Gift Card');
});

test('the demo never refunds more than was captured: what a payment can’t take stays on the credit memo', async () => {
  const { act, read, all } = await setup('DACC00000000003');
  const os = await Promise.all(['DACC00000000003', 'DACC00000000004', 'DACC00000000005', 'DACC00000000006'].map((a) => all(a)));
  const d = os.flat().find((x) => x.order.Status === 'Fulfilled' && x.payments[0].CapturedAmount === 0), l = d.lines.find((y) => y.returnable > 0);
  assert.ok(d, 'one shipped order hasn’t been captured');
  const r = await act({ op: 'return.submit', orderSummaryId: d.order.Id, reason: 'Damaged', lines: [{ id: l.id, quantity: 1 }], confirm: true });
  const after = await read(d.order.Id);
  assert.deepEqual([after.payments[0].RefundedAmount, after.payments[0].AvailableToRefundAmount], [0, 0], 'nothing was captured, so nothing is refunded');
  assert.ok(after.memos.some((m) => m.id === r.creditMemo.id && m.balance > 0), 'the memo keeps what’s owed, for Finish a refund');
});

// ---------- credits only on what shipped; the demo refuses what core refuses ----------
test('Give a credit leaves out lines with anything left to ship', async () => {
  const { all } = await setup('DACC00000000005');
  const d = (await all('DACC00000000005')).find((x) => x.lines.length > 100), x = MONEY_PANELS.credit;
  const partly = d.lines.filter((l) => l.fulfilled > 0 && l.fulfilled < l.qty);
  assert.ok(partly.length, 'the big order has partly shipped lines');
  const offered = x.request(panel('credit', d), d).lines.map((l) => l.id);
  assert.ok(offered.length && !partly.some((l) => offered.includes(l.id)), 'only the lines with nothing left to ship');
  assert.ok(offered.every((id) => { const l = d.lines.find((y) => y.id === id); return l.fulfilled === l.qty && l.toFulfill === 0; }));
});

test('a refund never asks a card for more than it can take, with its cap or without, so core never refuses it', async () => {
  const run = async (cap) => {
    const { act, read, all } = await setup();
    const d = (await all(ACC)).find((x) => x.payments.length === 2), mc = d.payments[1];
    const r = await act({ op: 'return.submit', orderSummaryId: d.order.Id, reason: 'Damaged', confirm: true, lines: d.lines.filter((l) => l.returnable > 0).map((l) => ({ id: l.id, quantity: l.returnable })),
      where: { refunds: [{ paymentSummaryId: mc.Id, amount: mc.AvailableToRefundAmount, ...(cap && { cap: mc.AvailableToRefundAmount }) }] } });
    return { r, after: await read(d.order.Id), d };
  };
  // With or without its cap, the Mastercard takes only what it can (65.41), never the rest, which core would refuse.
  for (const cap of [false, true]) {
    const { r, after, d } = await run(cap);
    assert.equal(r.refund.started, true);
    assert.deepEqual(r.refund.sequences, [{ orderPaymentSummaryId: d.payments[1].Id, amount: 65.41 }], 'the Mastercard up to what it can take; Order Management places the rest');
    assert.equal(after.payments[1].AvailableToRefundAmount, 0);
  }
});

test('a memo with nothing left is refused, and a credit that takes it all sends no refund', async () => {
  const { act, read, all } = await setup(JORDAN);
  const d = (await all(JORDAN)).find((x) => x.can.settle), m = d.memos[0], visa = d.payments[0];
  const r = await act({ op: 'settle.submit', orderSummaryId: d.order.Id, creditMemoId: m.id, amount: m.balance, existingCredit: false, confirm: true,
    where: { credits: [{ paymentSummaryId: visa.Id, amount: m.balance, creditType: 'Credit' }] } });
  assert.deepEqual([r.credit.started, r.refund], [true, null]);
  assert.ok(!(await read(d.order.Id)).memos.some((x) => x.id === m.id));
  const again = await act({ op: 'settle.submit', orderSummaryId: d.order.Id, creditMemoId: m.id, amount: m.balance, existingCredit: true, confirm: true });
  assert.deepEqual([again.refund.started, /INVALID_API_INPUT/.test(again.refund.error)], [false, true]);
});

// ---------- what an order is missing or owed back (moneyState) ----------
test('the sample orders include one short, one charged too much, one with a memo and one not collected', async () => {
  const demo = createDemo({ latency: false });
  const accs = Array.from({ length: 8 }, (_, i) => `DACC0000000000${i + 1}`);
  const seen = new Map(), tags = new Map();
  for (const a of accs) {
    const c = await demo.route(`/api/service/customer/${a}`).catch(() => null);
    for (const o of c?.orders || []) {
      const d = await demo.route(`/api/cs/order/${o.Id}`);
      for (const fl of d.money?.flags || []) if (!seen.has(fl.kind)) seen.set(fl.kind, { d, fl });
      tags.set(o.Id, o.money);
    }
  }
  assert.deepEqual([...seen.keys()].sort(), ['excess', 'memo', 'missing', 'uncollected']);
  const short = seen.get('missing').d;
  assert.equal(short.money.missing, 26.4);
  assert.equal(short.can.pay, true);
  assert.deepEqual(short.cards.map((x) => x.label), ['Visa - 4242']);
  assert.ok(short.cards.every((x) => x.paymentMethodId && x.gatewayId));
  assert.equal(short.payGateway, true);
  const over = seen.get('excess').d;
  assert.equal(over.excess, 15);
  assert.equal(over.can.settle, true);
  assert.deepEqual(tags.get(short.order.Id), { flags: short.money.flags }, 'the list tags the order as its page flags it');
});

test('an edit that raises the total leaves its hold where it was, so the difference is missing', async () => {
  const { act, read, all } = await setup();
  const plain = (l) => l.editable && !l.bundleId && !l.partOf;
  const d = (await all(ACC)).find((x) => x.lines.some(plain) && !x.money?.flags.length && x.payments.length === 1 && x.payments[0].CapturedAmount === 0);
  const l = d.lines.find(plain), held = d.payments[0].AuthorizationAmount;
  const b = { op: 'change.preview', orderSummaryId: d.order.Id, reason: 'Unknown', lines: [{ id: l.id, quantity: l.qty + 1, unitPrice: l.unitPrice, lineAmount: r2((l.qty + 1) * l.unitPrice) }] };
  const pv = await act(b);
  const r = await act({ ...b, op: 'change.submit', confirm: true });
  assert.ok(r.due > 0);
  const after = await read(d.order.Id);
  assert.equal(after.payments[0].AuthorizationAmount, held);
  // The sample org taxes what an edit adds in its totals, which its preview (like Order Management's) leaves out, so what's
  // missing is read from the order itself: its new total less the hold that stayed.
  assert.equal(after.money.missing, r2(after.order.GrandTotalAmount - held));
  assert.ok(after.money.missing >= r.due);
  assert.equal(pv.preview.required, r.due);
});
const r2 = (v) => Math.round(v * 100) / 100;

test('the sample org takes the payment on the short order and declines 4000 0000 0000 0002', async () => {
  const { act, read, demo } = await setup();
  let short = null;
  for (const a of ['DACC00000000001', 'DACC00000000002', 'DACC00000000003', 'DACC00000000004', 'DACC00000000005', 'DACC00000000006']) {
    const c = await demo.route(`/api/service/customer/${a}`);
    for (const o of c.orders) if (!short && o.money?.flags.some((f) => f.kind === 'missing')) short = await read(o.Id);
  }
  assert.ok(short, 'a sample order is short');
  const card = { holder: 'Avery Chen', number: '4000 0000 0000 0002', cvv: '123', month: 12, year: new Date().getFullYear() + 2 };
  const billing = { street: '1 Main', city: 'Austin', country: 'US' };
  const b = { op: 'pay.preview', orderSummaryId: short.order.Id, amount: short.money.missing, use: { card, billing } };
  assert.deepEqual((await act(b)).preview, { amount: short.money.missing, on: { last4: '0002' } });
  await assert.rejects(act({ ...b, op: 'pay.submit', confirm: true }), (e) => e.declined === true || /declined/i.test(e.message));
  assert.equal((await read(short.order.Id)).money.missing, short.money.missing, 'a declined card holds nothing');
  const r = await act({ op: 'pay.submit', orderSummaryId: short.order.Id, amount: short.money.missing, use: { paymentSummaryId: short.cards[0].paymentSummaryId }, confirm: true });
  assert.deepEqual([r.submitted, r.amount, r.on], [true, short.money.missing, { label: short.cards[0].label }]);
  const after = await read(short.order.Id);
  assert.deepEqual(after.money.flags, [], 'the hold covers what was missing');
  assert.equal(after.payments.length, short.payments.length + 1, 'a new payment summary');
  assert.equal(after.can.pay, false);
});

test('the sample order charged too much finishes as a direct refund', async () => {
  const { act, read, demo } = await setup();
  let over = null;
  for (let i = 1; i <= 8 && !over; i++) {
    const c = await demo.route(`/api/service/customer/DACC0000000000${i}`).catch(() => null);
    for (const o of c?.orders || []) if (!over && o.money?.flags.some((f) => f.kind === 'excess')) over = await read(o.Id);
  }
  assert.ok(over, 'a sample order was charged too much');
  const p = panel('settle', over);
  assert.equal(p.f.pick, 'excess', 'with no credit memo, that’s what Finish a refund offers');
  const b = request(p, over);
  assert.deepEqual((await act(b)).preview, { amount: 15 });
  const r = await act({ ...b, op: 'settle.submit', confirm: true });
  assert.equal(r.refund.started, true);
  assert.equal(r.refund.excessFundsAmount, 15);
  const after = await read(over.order.Id);
  assert.deepEqual([after.excess, after.money.flags, after.can.settle], [0, [], false]);
});
