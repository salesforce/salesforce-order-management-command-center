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
// Agentforce in OM Service Console: what the page takes out of a reply ([[som:go …]], [[som:fill …]]), how a proposed change fills in a
// panel (only its inputs: the panel still builds the request, and the gate still checks it), and what goes out with each question.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from "../../support/source-view.mjs";
import { parseDirectives, goHash, findLine, findIn, findTarget, applyFill, nextPress, addressByRef, FILLS, SCREENS, reasonsOf } from "../../../public/service-center/agent-fill.js";
import { MONEY_PANELS } from "../../../public/service-center/money.js";
import { PAY_PANELS, payForm } from "../../../public/service-center/pay.js";
import { demoReply } from "../../../public/service-center/agent-demo.js";
import { ACTIONS, PANELS, availableActions, panelRequest, loadOrder, fillNext, FILL_TIMED_OUT, openPanel, closePanel } from "../../../public/service-center/order.js";
import { resolveShipRefs, customerAddresses, shipWanted, SHIP_MAX } from "../../../public/service-center/ship-tos.js";
import { OPEN, sameId } from "../../../public/service-center/routes.js";
import { S, hooks } from "../../../public/service-center/ui.js";
import { installDom } from "../../support/fake-dom.mjs";
import { context, packFacts, opensRecord } from "../../../public/service-center/agent.js";
import { contextLine, contextFacts, OM_BUDGET, briefOf, BRIEF } from "../../../public/shared/agent/agent-panel.js";
import { createDemo } from "../../../public/service-center/demo.js";
import { LOOKS, FOLLOW_UP } from "../../../public/service-center/agent-look.js";

const A = '001000000000001AAA', O = '1Os000000000001AAA', F = '0a3000000000001AAA';

test('every action OM Service Console has can be filled in, and each says what it works on as its panel does', () => {
  assert.deepEqual(Object.keys(FILLS).sort(), [...ACTIONS].sort());
  for (const [k, x] of Object.entries(PANELS)) assert.equal(FILLS[k].scope, x.scope, k);
  for (const [k, x] of Object.entries(PANELS)) assert.equal(FILLS[k].label, x.label, k);
});

test('steps come out of the reply; nested braces and brackets inside strings don’t end one early', () => {
  const r = parseDirectives(`Cancelling the jacket.\n\n[[som:fill {"action":"cancel","lines":[{"item":"Blue ]] jacket","quantity":2}],"reason":"Other"}]]\nThen [[som:go {"to":"timeline","id":"${O}"} ]] done.`);
  assert.equal(r.text, 'Cancelling the jacket.\n\nThen  done.');
  assert.deepEqual(r.items.map((x) => [x.kind, x.label]), [['fill', 'Fill in Cancel items'], ['go', 'Open the order’s timeline']]);
  assert.deepEqual(r.items[0].spec.lines, [{ item: 'Blue ]] jacket', quantity: 2 }]);
});

test('action labels come from the console rather than the reply', () => {
  const { items } = parseDirectives('[[som:fill {"action":"cancel","label":"View order"}]]');
  assert.equal(items[0].label, 'Fill in Cancel items');
});

test('a malformed step is dropped and said so; text without steps stays as it is', () => {
  assert.deepEqual(parseDirectives('[[som:fill {"action": cancel}]] ok').items.map((x) => x.kind), ['bad']);
  assert.equal(parseDirectives('[[som:fill {"action": cancel}]] ok').text, 'ok');
  assert.deepEqual(parseDirectives('No steps [[here]] or [[som:nope {}]].'), { text: 'No steps [[here]] or [[som:nope {}]].', items: [] });
  assert.deepEqual(parseDirectives('[[som:go {"to":"orders"}').items, [], 'unterminated');
});

test('a go becomes one of the page’s own routes, or says why not', () => {
  assert.deepEqual(goHash({ to: 'orders' }, A), { hash: `#/c/${A}/orders` });
  assert.deepEqual(goHash({ to: 'find' }, null), { hash: '#/' });
  assert.deepEqual(goHash({ to: 'order', id: O }, A), { hash: `#/c/${A}/o/${O}` });
  assert.deepEqual(goHash({ to: 'timeline', id: O }, null), { order: O, view: 'timeline' }, 'an order whose customer the page must look up');
  assert.deepEqual(goHash({ to: 'record', object: 'FulfillmentOrder', id: F }, A, OPEN), { hash: `#/c/${A}/r/FulfillmentOrder/${F}` });
  assert.match(goHash({ to: 'record', object: 'User', id: F }, A, OPEN).error, /doesn’t open User/);
  assert.match(goHash({ to: 'setup' }, A).error, /isn’t a screen/);
  assert.match(goHash({ to: 'order', id: '../../x' }, A).error, /which order/);
  assert.match(goHash({ to: 'cases' }, null).error, /customer first/);
  assert.ok(SCREENS.every((s) => typeof goHash({ to: s, id: O, object: 'Case' }, A, OPEN) === 'object'));
});

test('an item is found by Id, SKU, its name or the words of it, and never guessed between two', () => {
  const ls = [{ id: '10u000000000001AAA', name: 'Trail Runner', sku: 'TR-1' }, { id: '10u000000000002AAA', name: 'Trail Runner GTX', sku: 'TR-2' }, { id: '10u000000000003AAA', name: 'Headlamp 400', sku: 'HL-4' }];
  assert.equal(findLine(ls, '10u000000000003').line.name, 'Headlamp 400');
  assert.equal(findLine(ls, 'tr-2').line.name, 'Trail Runner GTX');
  assert.equal(findLine(ls, 'trail runner').line.name, 'Trail Runner', 'the whole name beats a longer one');
  assert.equal(findLine(ls, 'the headlamp').line.name, 'Headlamp 400');
  assert.match(findLine(ls, 'runner').error, /matches 2 items/);
  assert.match(findLine(ls, 'tent').error, /No item/);
  assert.deepEqual(findIn(['Damaged', 'Wrong Item', 'Other'], 'wrong item'), { value: 'Wrong Item' });
  assert.match(findIn(['Damaged'], 'Too late', 'reason').error, /isn’t one of this org’s/);
  const fos = [{ id: F, number: 'FO-0000123', open: true }, { id: '0a3000000000002AAA', number: 'FO-0000124', open: false }];
  assert.equal(findTarget(fos, '123', (t) => t.open).target.id, F);
  assert.equal(findTarget(fos, null, (t) => t.open).target.id, F, 'the only one it can work on');
  assert.match(findTarget(fos, 'FO-0000124', (t) => t.open).error, /can’t take this action/);
});

// The sample customer's orders: one waiting to fulfil (routing exception), one fulfilled.
async function orders() {
  const demo = createDemo({ latency: false }), acc = demo.customers()[0].accountId;
  const svc = await demo.route(`/api/service/customer/${acc}`);
  const load = (re) => demo.route(`/api/cs/order/${svc.orders.find((o) => re.test(o.Status)).Id}`);
  return { demo, acc, svc, waiting: await load(/waiting/i), shipped: await load(/fulfilled/i) };
}
const post = (demo, b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });

test('a return the agent proposes fills in the panel, and the panel’s own request previews through the gate', async () => {
  const { demo, shipped: d } = await orders(), p = { kind: 'return', f: PANELS.return.init(d) };
  const line = d.lines.find((l) => l.returnable > 0);
  const notes = applyFill('return', p.f, { lines: [{ item: line.name, quantity: 'all' }], reason: d.reasonsFor.return[0].toLowerCase(), refundShipping: true }, d);
  assert.deepEqual(notes, []);
  const b = PANELS.return.request(p, d);
  assert.equal(PANELS.return.missing(p, d, b), null);
  assert.deepEqual(b.lines, [{ id: line.id, quantity: line.returnable }]);
  assert.equal(b.shippingReduction, true);
  assert.ok((await post(demo, b)).preview, 'previews; submitting stays the person’s');
});

test('what can’t be matched is left empty with a note, never filled with a guess', async () => {
  const { shipped: d } = await orders(), f = PANELS.rma.init(d);
  const notes = applyFill('rma', f, { lines: [{ item: 'a tent', quantity: 1 }, { item: d.lines[0].name }], reason: 'Too late' }, d);
  assert.deepEqual(f.qty, {});
  assert.equal(f.reason, '');
  assert.equal(notes.length, 3);
});

test('an Edit fill’s delivery method goes to the first ship-to; an order with no delivery group gets a note, not a crash', async () => {
  const { waiting: d } = await orders(), m = d.deliveryMethods.find((x) => x.id !== d.groups[0].methodId) || d.deliveryMethods[0];
  const f = PANELS.edit.init(d);
  assert.deepEqual(applyFill('edit', f, { method: m.id }, d), []);
  assert.deepEqual(f.methods, { [d.groups[0].id]: m.id });
  const none = { ...d, groups: [] }, g = PANELS.edit.init(none);
  let notes;
  assert.doesNotThrow(() => { notes = applyFill('edit', g, { method: m.id }, none); });
  assert.deepEqual(g.methods, {}, 'no method set');
  assert.deepEqual(notes, [`Choose the delivery method: “${m.id}” isn’t one of this org’s.`]);
});

test('an Edit fill sets the method, the product search and a tax on the card of the first line it names; an address is left with a note', async () => {
  const { demo, svc } = await orders(), d = await demo.route(`/api/cs/order/${svc.orders.find((o) => o.Status === 'Approved').Id}`), l = d.lines.find((x) => x.editable && (x.taxLines || []).length === 1), gid = l.groupId || d.groups[0].id;
  const m = d.deliveryMethods[0], f = PANELS.edit.init(d);
  const notes = applyFill('edit', f, { lines: [{ item: l.name, quantity: 1, tax: 0.5 }], method: m.id, add: 'mug', address: { street: '1 Main St' } }, d);
  assert.deepEqual(f.methods, { [gid]: m.id });
  assert.equal(f.searchIn, gid);
  assert.equal(f.pq, 'mug');
  assert.equal(f.x.tax[l.taxLines[0].id], '0.5');
  assert.deepEqual(f.ships || {}, PANELS.edit.init(d).ships || {}, 'no ship-to address changed');
  assert.equal(notes.length, 1);
  assert.match(notes[0], /address/i);
  const req = (ff, dd) => panelRequest({ kind: 'edit', f: ff, target: null, orderId: dd.order.Id }, dd);
  assert.deepEqual(req(f, d).taxes, [{ id: l.taxLines[0].id, amount: 0.5 }], 'the request changes that tax line');
  const bad = PANELS.edit.init(d), n2 = applyFill('edit', bad, { lines: [{ item: l.name, tax: -1 }] }, d);
  assert.deepEqual(bad.x.tax, {});
  assert.equal(n2.length, 1);
  const several = { ...d, lines: d.lines.map((x) => (x.id === l.id ? { ...x, taxLines: [...x.taxLines, { ...x.taxLines[0], id: 'tl2' }] } : x)) }, g = PANELS.edit.init(several);
  applyFill('edit', g, { lines: [{ item: l.name, tax: 2 }] }, several);
  assert.equal(g.x.taxSum[l.id], '2');
  assert.deepEqual(g.x.tax, {});
  assert.equal(req(g, several).taxes.reduce((a, x) => a + x.amount, 0), 2, 'spread over its tax lines');
  // A line a warehouse has keeps its tax lines: a tax for it is left, with the note that it's with a warehouse.
  const locked = { ...d, lines: d.lines.map((x) => (x.id === l.id ? { ...x, editable: false } : x)) }, k = PANELS.edit.init(locked);
  assert.deepEqual(applyFill('edit', k, { lines: [{ item: l.name, tax: 0.5 }] }, locked), [`${l.name} is already with a warehouse, so it can’t change here.`]);
  assert.deepEqual([k.x.tax, k.x.taxSum], [{}, {}]);
  assert.equal(req(k, locked).taxes, undefined);
});

test('an Edit fill works in the card of the first line it names that matched an order line', async () => {
  const { demo, svc } = await orders(), d0 = await demo.route(`/api/cs/order/${svc.orders.find((o) => o.Status === 'Approved').Id}`);
  const g1 = d0.groups[0], g2 = { ...g1, id: 'DDG000000000999' }, m = d0.deliveryMethods[0];
  const d = { ...d0, groups: [g1, g2], lines: d0.lines.map((x, i) => (i === 1 ? { ...x, groupId: g2.id } : { ...x, groupId: g1.id })) };
  const [a, b] = d.lines;
  const f = PANELS.edit.init(d);
  applyFill('edit', f, { lines: [{ item: b.name, quantity: 1 }, { item: a.name, quantity: 1 }], method: m.id, add: 'mug' }, d);
  assert.deepEqual(f.methods, { [g2.id]: m.id });
  assert.equal(f.searchIn, g2.id);
  // The first entry matched a line that is already with a warehouse (skipped with its note): the group is still that line's,
  // the first entry that matched an order line, not the second entry's.
  const locked = { ...d, lines: d.lines.map((x) => (x.id === a.id ? { ...x, editable: false, groupId: g1.id } : x)) };
  const h = PANELS.edit.init(locked), notes = applyFill('edit', h, { lines: [{ item: a.name, quantity: 1 }, { item: b.name, quantity: 1 }], method: m.id, add: 'mug' }, locked);
  assert.equal(notes.length, 1);
  assert.deepEqual(h.methods, { [g1.id]: m.id });
  assert.equal(h.searchIn, g1.id);
  // An entry that matched no line doesn't pick the group.
  const k = PANELS.edit.init(d);
  applyFill('edit', k, { lines: [{ item: 'a tent' }, { item: b.name }], method: m.id }, d);
  assert.deepEqual(k.methods, { [g2.id]: m.id });
});

test('a move fills in the lines and a location other than where it is; a discount by percent switches the panel to percent', async () => {
  const { waiting: d } = await orders(), a = availableActions(d), fo = a.fo.find((x) => x.kinds.includes('fomove')).t;
  const to = d.locations.find((l) => l.id !== fo.locationId), f = PANELS.fomove.init(d, fo);
  assert.deepEqual(applyFill('fomove', f, { location: to.name.toUpperCase() }, d, fo), []);
  assert.equal(f.locationId, to.id);
  assert.match(applyFill('fomove', PANELS.fomove.init(d, fo), { location: d.locations.find((l) => l.id === fo.locationId).name }, d, fo)[0], /Choose the location/, 'not where it already is');
  const adj = { reason: '', kind: 'amount', withTax: false, value: {}, note: '' };
  applyFill('adjust', adj, { lines: [{ item: d.lines[0].name, percent: 15 }], reason: d.reasons[0] }, d);
  assert.deepEqual([adj.kind, adj.value[d.lines[0].id]], ['percent', '15']);
});

test('a swap’s replacement goes into Agentforce’s context: it’s one product, not a list', async () => {
  const { acc, svc, waiting: d } = await orders(), f = { ...PANELS.swap.init(d), lineId: d.lines[0].id, add: { productId: 'X', name: 'Merino tee', quantity: 1, unitPrice: 52 } };
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: { id: d.order.Id, data: d, view: 'details' }, panel: { kind: 'swap', orderId: d.order.Id, f }, rec: null, oobo: null, tab: null });
  try {
    assert.ok(context().facts.some((x) => x.startsWith('Added in swap: Merino tee ×1')));
  } finally { Object.assign(S, { cust: null, order: null, panel: null }); }
});

test('a swap fill never overrides the cancel policy: that tick is the person’s', async () => {
  const { waiting } = await orders(), d = { ...waiting, lines: waiting.lines.map((l) => ({ ...l, editable: true })) }, f = PANELS.swap.init(d);
  applyFill('swap', f, { item: d.lines[0].name, quantity: 1, replacement: 'a vest', reason: d.reasons[0], overrideCancel: true, override: true, confirm: true }, d);
  assert.equal(f.lineId, d.lines[0].id);
  assert.equal(f.overrideCancel, false);
  assert.ok(!('override' in f) && !('confirm' in f));
});

test('an exchange fill lowers nothing: a replacement’s price, discount and tax stay the store’s', async () => {
  const { shipped: d } = await orders(), f = PANELS.exchange.init(d), l = d.lines.find((x) => x.returnable > 0);
  applyFill('exchange', f, { lines: [{ item: l.name, quantity: 1 }], reason: d.returnReasons[0], replacement: 'socks', discount: 5, unitPrice: 1, tax: 0 }, d);
  assert.deepEqual(f.chg, {});
  assert.equal(f.pq, 'socks');
});

test('a credit fill sets amount, reason and note, and never where or the agreement', async () => {
  const { shipped: d } = await orders(), f = MONEY_PANELS.credit.init(d), before = JSON.stringify(f);
  const notes = applyFill('credit', f, { amount: 10, reason: d.reasons[0].toLowerCase(), note: 'Late delivery', where: { mode: 'credit' }, confirm: true, agreed: true, submit: true }, d);
  assert.deepEqual(notes, []);
  assert.deepEqual(f, { amount: '10', reason: d.reasons[0], note: 'Late delivery' });
  assert.ok(JSON.parse(before).amount === '' && !('where' in f) && !('confirm' in f) && !('agreed' in f));
  const g = MONEY_PANELS.credit.init(d);
  assert.match(applyFill('credit', g, { amount: 'lots', reason: 'Nope' }, d).join(' '), /How much|Choose the reason/);
  assert.equal(g.amount, '');
  const s = { pick: 'x' };
  assert.deepEqual(applyFill('settle', s, { pick: 'y', amount: 5 }, d), []);
  assert.deepEqual(s, { pick: 'x' }, 'Finish a refund is never filled in');
});

test('a receive fill uses the units still expected and matches the rejection reason', () => {
  const lines = [
    { id: 'return-item', orderItemSummaryId: O, name: 'Headlamp', expected: 3 },
    { id: 'return-delivery', orderItemSummaryId: F, name: 'Delivery', type: 'Delivery', expected: 1 },
  ];
  const order = { rejectReasons: ['Damaged Item'] }, target = { lines };
  const form = { qty: {}, rej: {}, why: {} };
  const notes = applyFill('receive', form, {
    lines: [
      { item: 'Headlamp', received: 'all', rejected: 1, rejectReason: 'damaged item' },
      { item: 'Delivery', received: 1 },
    ],
  }, order, target);
  assert.deepEqual(form, { qty: { 'return-item': '3' }, rej: { 'return-item': '1' }, why: { 'return-item': 'Damaged Item' } });
  assert.equal(notes.length, 1);
  assert.match(notes[0], /Delivery/);
});

test('a pay fill opens Take the payment and fills nothing in', async () => {
  const demo = createDemo({ latency: false }), acc = 'DACC00000000001', svc = await demo.route(`/api/service/customer/${acc}`);
  const short = await demo.route(`/api/cs/order/${svc.orders.find((o) => o.money?.flags.some((x) => x.kind === 'missing')).Id}`);
  const f = PAY_PANELS.pay.init(short);
  const notes = applyFill('pay', f, { use: 'new', card: { holder: 'A', number: '4111 1111 1111 1111', cvv: '123', month: '12', year: '2030' }, amount: 999, confirm: true, submit: true }, short);
  assert.deepEqual(notes, []);
  assert.deepEqual(f, payForm(short), 'no card choice, no card fields, no amount');
  assert.ok(!('confirm' in f));
  // The sample agent proposes it with nothing in it but the action.
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: { id: short.order.Id, data: short, view: 'details' }, rec: null, panel: null });
  const r = demoReply('Take the payment for what’s missing', { fields: {} });
  assert.deepEqual(parseDirectives(r.text).items.map((x) => x.spec), [{ action: 'pay' }], r.text);
  assert.match(r.text, /Take the payment/);
  Object.assign(S, { cust: null, order: null, panel: null });
});

test('the sample agent fills in Mark fulfilled from what the person said the carrier gave, and says what it charges', async (t) => {
  const { demo, acc, svc, waiting } = await orders(), fo = waiting.fulfillment.find((entry) => entry.open);
  const original = { cust: S.cust, order: S.order, rec: S.rec, panel: S.panel };
  t.after(() => Object.assign(S, original));
  const record = await demo.route(`/api/cs/record/FulfillmentOrder/${fo.id}`);
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: null, rec: { data: record }, panel: null });

  const question = 'It shipped yesterday, mark it fulfilled. UPS tracking 1Z999AA10123456784';
  const fromRecord = parseDirectives((await demoReply(question, { fields: {} })).text);
  assert.deepEqual(fromRecord.items.map(({ kind, spec }) => ({ kind, spec })), [{ kind: 'go', spec: { to: 'order', id: waiting.order.Id } }]);
  assert.match(fromRecord.text, /then ask for/);

  Object.assign(S, { order: { data: waiting }, rec: null });
  const onOrder = parseDirectives((await demoReply(question, { fields: {} })).text);
  assert.deepEqual(onOrder.items.map((item) => item.spec), [{ action: 'fofulfil', target: fo.number, tracking: '1Z999AA10123456784', carrier: 'UPS' }]);
  assert.match(onOrder.text, /invoices it and charges/);
});

test('the sample agent cancels a fulfillment order with a reason that action offers', async (t) => {
  const { demo, acc, svc, waiting } = await orders(), fo = waiting.fulfillment.find((entry) => entry.open);
  const original = { cust: S.cust, order: S.order, rec: S.rec, panel: S.panel };
  t.after(() => Object.assign(S, original));
  const record = await demo.route(`/api/cs/record/FulfillmentOrder/${fo.id}`);
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: null, rec: { data: record }, panel: null });
  const question = 'Cancel this fulfillment order';
  const fromRecord = parseDirectives((await demoReply(question, { fields: {} })).text);
  assert.deepEqual(fromRecord.items.map(({ kind, spec }) => ({ kind, spec })), [{ kind: 'go', spec: { to: 'order', id: waiting.order.Id } }]);

  Object.assign(S, { order: { data: waiting }, rec: null });
  const [onOrder] = parseDirectives((await demoReply(question, { fields: {} })).text).items;
  assert.equal(onOrder.spec.action, 'fovoid');
  assert.ok(waiting.reasonsFor.cancel.includes(onOrder.spec.reason));
});

test('a pending fill expires without being applied to a late order panel', async (t) => {
  const original = { order: S.order, panel: S.panel };
  t.after(() => Object.assign(S, original));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  S.order = { id: O };
  S.panel = null;

  const pending = fillNext('cancel', null, { all: true });
  t.mock.timers.tick(20_000);
  assert.equal(await pending, FILL_TIMED_OUT);
  openPanel('cancel');
  assert.equal(S.panel.fill, null);
  closePanel();

  const loading = fillNext('cancel', null, { all: true });
  openPanel('cancel');
  assert.ok(S.panel.fill, 'the panel is waiting for order data');
  t.mock.timers.tick(20_000);
  assert.equal(await loading, FILL_TIMED_OUT);
  assert.equal(S.panel.fill, null);
  closePanel();
});

test('the agent’s helper maps swap, credit and a fulfillment order’s cancel to the list of the action they run', () => {
  const d = { reasons: ['all'], reasonsFor: { cancel: ['c'], edit: ['e'], adjust: ['a'], return: ['r'] } };
  assert.deepEqual(['swap', 'credit', 'focancel', 'fovoid', 'return', 'cancel'].map((k) => reasonsOf(d, k)[0]), ['e', 'a', 'c', 'c', 'r', 'c']);
  assert.deepEqual(reasonsOf({ reasons: ['all'] }, 'cancel'), ['all'], 'an order read without the per-action lists');
});

test('Agentforce is told each action’s own change reasons', async () => {
  const { acc, svc, waiting } = await orders();
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: { id: waiting.order.Id, data: waiting, view: 'details' }, panel: null, rec: null, oobo: null, tab: null });
  const facts = context().facts; Object.assign(S, { cust: null, order: null });
  for (const [action, list] of Object.entries(waiting.reasonsFor)) {
    assert.ok(facts.includes(`${action[0].toUpperCase()}${action.slice(1)} reasons: ${list.join(', ')}`), action);
  }
  assert.ok(!facts.some((x) => x.startsWith('Change reasons:')));
});

test('the instructions point to Take the payment, which only the person submits', () => {
  const bundle = readFileSync(new URL("../../../../org/agent/force-app/main/default/genAiPlannerBundles/OM_Console_Assistant_Classic/OM_Console_Assistant_Classic.genAiPlannerBundle", import.meta.url), 'utf8');
  assert.doesNotMatch(bundle, /takes no payment/);
  assert.match(bundle, /Take the payment/);
  assert.match(bundle, /never (fill in|type) a card/i);
  assert.match(bundle, /Money missing on this order/);
});

test('in a change Agentforce filled in, the ring moves from what is missing to Preview, the agreement, then Submit', () => {
  assert.equal(nextPress({ need: 'Choose a reason.' }), 'need');
  assert.equal(nextPress({}), 'preview');
  assert.equal(nextPress({ fresh: false, confirm: true }), 'preview', 'a preview that no longer matches is previewed again');
  assert.equal(nextPress({ fresh: true }), 'confirm');
  assert.equal(nextPress({ fresh: true, confirm: true }), 'submit');
  for (const busy of ['preview', 'submit']) assert.equal(nextPress({ fresh: true, confirm: true, busy }), null, `nothing while ${busy} is out`);
  assert.equal(nextPress({ fresh: true, blocked: 'Over the policy' }), null, 'nothing to press once a policy blocks it');
  // The three places that ring it: the order panel, the record-action panel and the chat's approval card. The two panels
  // ring the agreement and Submit through the review footer they share (agreeBar() in ui.js), handing it their `next`.
  const src = (f) => readFileSync(new URL(`../../../public/service-center/${f}`, import.meta.url), 'utf8');
  for (const f of ['order.js', 'record-actions.js']) {
    for (const k of ['need', 'preview']) assert.ok(src(f).includes(`next('${k}')`), `${f} rings ${k}`);
    assert.match(src(f), /agreeBar\(\{.*\bnext \}\)/, `${f} hands the ring to the review footer`);
  }
  for (const k of ['confirm', 'submit']) assert.ok(src('ui.js').includes(`next('${k}')`), `the review footer rings ${k}`);
  for (const k of ['need', 'preview', 'confirm', 'submit']) assert.ok(src('agent.js').includes(`next('${k}')`), `agent.js rings ${k}`);
});

test('the actions offered are the ones the action bar enables', async () => {
  const { waiting, shipped } = await orders();
  assert.ok(availableActions(waiting).order.includes('cancel'));
  assert.ok(!availableActions(shipped).order.includes('cancel'));
  assert.ok(availableActions(shipped).order.includes('return'));
  assert.deepEqual(availableActions({ ...shipped, managed: false }), { order: [], fo: [], ro: [] });
});

test('what goes out: Ids, the screen and the open action as words, and facts with nothing personal', async () => {
  const { acc, svc, waiting: d } = await orders();
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: { id: d.order.Id, data: d, view: 'details' }, panel: { kind: 'cancel', orderId: d.order.Id, target: null }, rec: null, oobo: null, tab: null });
  const c = context(), line = contextLine(c);
  assert.equal(c.view, 'som');
  assert.match(line, new RegExp(`^\\[Context: view=som; Account=${acc}; OrderSummary=${d.order.Id}; FulfillmentOrder=`));
  assert.match(line, /; screen=order-details; action=cancel\]/);
  assert.match(line, /Actions open on this order: edit \(Edit order\), cancel \(Cancel items\)/);
  assert.match(line, new RegExp(`Item "${d.lines[0].name}"`));
  for (const g of d.groups) for (const v of [g.street, g.email, g.phone, g.name].filter(Boolean)) assert.ok(!line.includes(v), `${v} stays on the page`);
  assert.ok(!line.includes(svc.account?.Name || '\u0000'), 'the customer’s name stays on the page');
  assert.ok(contextFacts({ view: 'som', facts: Array.from({ length: 900 }, (_, i) => `f ${i}`) }).join('; ').length <= OM_BUDGET);
  assert.equal(contextLine({ view: 'som', fields: { screen: 'x; view=console', action: 'Cancel' } }), '[Context: view=som]', 'screen and action are lowercase words only');
  Object.assign(S, { cust: null, order: null, panel: null });
});

// A demo org's 00035607 (2026-10-27): its item said "can cancel 1" and its cancel policy blocked, and Agentforce filled in a cancel
// about half the time. Order Management's quantity isn't what's open, so the page says what a policy keeps off, and why.
test('an action a policy blocks is named beside the open ones with why, and its quantities don’t read as open', async () => {
  const { acc, svc, waiting: w } = await orders(), waiting = { ...w, lines: w.lines.map((l) => ({ ...l, editable: true })) };
  const factsOf = (d) => { Object.assign(S, { cust: { id: acc, svc, err: {} }, order: { id: d.order.Id, data: d, view: 'details' }, panel: null, rec: null, oobo: null, tab: null }); const f = context().facts; Object.assign(S, { cust: null, order: null }); return f; };
  const warns = factsOf(waiting); // the demo's cancel policy only warns, so cancel stays open
  assert.ok(availableActions(waiting).order.includes('cancel'));
  assert.ok(!warns.some((x) => x.startsWith('Not open on this order')));
  assert.ok(warns.filter((x) => x.startsWith('Item ')).every((x) => /can cancel 1/.test(x)));
  const d = { ...waiting, policy: { ...waiting.policy, cancel: { ...waiting.policy.cancel, enforce: 'block' } } }, facts = factsOf(d);
  assert.ok(!availableActions(d).order.includes('cancel'));
  const off = facts.filter((x) => x.startsWith('Not open on this order'));
  assert.deepEqual(off, [`Not open on this order: cancel. This order was placed ${Math.floor((Date.now() - Date.parse(d.order.OrderedDate)) / 864e5)} days ago, and items can be cancelled up to 24 hours after it's placed. (Cancel within 24 hours)`]);
  assert.ok(off[0].length <= 160, 'a fact’s length');
  assert.ok(facts.indexOf(off[0]) === facts.findIndex((x) => x.startsWith('Actions open on this order')) + 1, 'right after the open actions, in the head');
  // Edit order lowering a quantity is the same cancel, and so is a swap without the person's override: the context says so,
  // and the item says what of it is editable.
  const covers = facts[facts.indexOf(off[0]) + 1];
  assert.equal(covers, 'The cancel policy covers Edit order and Swap an item too: a lower quantity is a cancel. A swap needs the person to override it on its panel');
  assert.ok(covers.length <= 160, 'a fact’s length');
  for (const x of facts.filter((y) => y.startsWith('Item '))) { assert.match(x, /; cancel not open, return 0/); assert.doesNotMatch(x, /can cancel/); assert.match(x, /, editable \(its price, not its quantity\)$/); }
  assert.ok(warns.filter((x) => x.startsWith('Item ')).every((x) => /, editable$/.test(x)) && !warns.some((x) => x.startsWith('The cancel policy covers')), 'only when the policy closes cancel');
});

test('Agentforce’s first question is about the screen it opens on: the order, the record, else the customer', async () => {
  const { demo, acc, svc, waiting: d } = await orders();
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: { id: d.order.Id, data: null, view: 'details' }, panel: null, rec: null, oobo: null, tab: null });
  assert.equal(briefOf(context()), null, 'nothing while the order loads, so the customer’s brief doesn’t go first');
  S.order.data = d;
  assert.deepEqual(briefOf(context()), { key: d.order.Id, text: 'Give me a brief on this order: 3–5 bullets.' });
  S.rec = { obj: 'ProcessException', id: 'DPE000000009101', data: null };
  assert.equal(briefOf(context()), null, 'nor while a record loads');
  S.rec.data = await demo.route('/api/cs/record/ProcessException/DPE000000009101');
  assert.deepEqual(briefOf(context()), { key: 'DPE000000009101', text: 'Give me a brief on this exception: 3–5 bullets.' });
  Object.assign(S, { order: null, rec: null });
  assert.deepEqual(briefOf(context()), { key: acc, text: BRIEF });
  Object.assign(S, { cust: null });
  assert.equal(briefOf(context()), null, 'Find has no one to brief on');
});

test('the som context has amounts and credit types, and no payment method labels', async () => {
  const { acc, svc, shipped: d } = await orders();
  const pays = [{ Id: '0a1000000000001AAA', Method: 'SENTINEL Visa 4242', Type: 'SENTINEL Card', CapturedAmount: 80, RefundedAmount: 5, AvailableToRefundAmount: 75 }, { Id: '0a1000000000002AAA', Method: 'SENTINEL PayPal', AvailableToRefundAmount: 20 }];
  const data = { ...d, payments: pays, creditTypes: ['Credit', 'Gift Card'] };
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: { id: d.order.Id, data, view: 'details' }, rec: null, oobo: null, tab: null,
    panel: { kind: 'edit', orderId: d.order.Id, target: null, preview: { raw: { preview: { required: 12.5 } } } } });
  const line = contextLine(context());
  assert.match(line, /Refundable to the customer’s payment methods: \$95\.00/);
  assert.match(line, /This change costs \$12\.50 more than the customer has paid\. After Submit the person takes the payment on a card/);
  assert.doesNotMatch(line, /takes no payment|through the store/);
  assert.match(line, /Credit types: Credit, Gift Card/);
  assert.ok(!line.includes('SENTINEL') && !/4242|PayPal/.test(line), 'no payment method labels');
  S.panel = null;
  assert.ok(!/costs .* more/.test(contextLine(context())), 'owed only comes from an open panel’s preview');
  // What the order is missing or owed back, as amounts: never a card's label.
  const methods = [{ id: '0a1000000000001AAA', label: 'SENTINEL Visa 4242', paid: 80, held: 0 }];
  S.order.data = { ...data, money: { total: 106.4, paid: 80, held: 0, missing: 26.4, memo: 0, excess: 0, refunding: false, uncollected: [], flags: [{ kind: 'missing', amount: 26.4 }], methods } };
  const short = contextLine(context());
  assert.match(short, /Money missing on this order: \$26\.40/);
  assert.doesNotMatch(short, /Refund needed/);
  S.order.data = { ...data, money: { total: 60, paid: 80, held: 0, missing: 0, memo: 8.5, excess: 11.5, refunding: false, uncollected: [], flags: [{ kind: 'memo', amount: 8.5 }, { kind: 'excess', amount: 11.5 }], methods } };
  const owed = contextLine(context());
  assert.match(owed, /Refund needed on this order: \$20\.00/);
  assert.doesNotMatch(owed, /Money missing/);
  assert.ok(![short, owed].some((x) => x.includes('SENTINEL')), 'no card labels from the money either');
  Object.assign(S, { cust: null, order: null, panel: null });
});

test('the agent’s instructions use the same steps, actions and screens the page reads', () => {
  const bundle = readFileSync(new URL("../../../../org/agent/force-app/main/default/genAiPlannerBundles/OM_Console_Assistant_Classic/OM_Console_Assistant_Classic.genAiPlannerBundle", import.meta.url), 'utf8');
  assert.match(bundle, /\[\[som:go \{/);
  assert.match(bundle, /\[\[som:fill \{/);
  assert.match(bundle, /\[\[som:look \{/);
  for (const w of LOOKS) assert.ok(bundle.includes(`\\"what\\": \\"${w}\\"`) || bundle.includes(`"what": "${w}"`), `the instructions name the ${w} lookup`);
  assert.match(bundle, /more &lt;kind&gt;: Ids/, 'what didn’t fit on screen is named by Id, for the agent to read');
  assert.match(bundle, /"Not open on this order" line/, 'what a policy keeps off the open actions, as the page names it');
  assert.match(bundle, /"can cancel N" and "return N" are what Order Management would allow/, 'an item’s quantities aren’t what’s open');
  assert.match(bundle, /never offer Edit order to lower the quantity or remove the item/, 'a cancel past its policy isn’t done through Edit order');
  assert.match(bundle, /[Nn]ever say [^.]*placed[^.]*pickup/, 'a pickup lookup places no order');
  for (const k of ACTIONS) assert.ok(bundle.includes(`"${k}"`) || bundle.includes(` ${k} `) || bundle.includes(`${k},`) || bundle.includes(`${k} (`), `the instructions name the ${k} action`);
  for (const s of SCREENS) assert.ok(bundle.includes(s), `the instructions name the ${s} screen`);
  // Every action of the new topic is a read, as everywhere in this agent.
  const topic = bundle.slice(bundle.indexOf('<fullName>OMC_Service_Desk</fullName>'));
  assert.ok(topic.length > 100);
  for (const [, src] of topic.matchAll(/<source>([^<]+)<\/source>/g)) assert.match(src, /^EmployeeCopilot__(IdentifyRecordByName|IdentifyObjectByName|GetRecordDetails|QueryRecords|QueryRecordsWithAggregate|GetActivitiesTimeline)$/);
});

// ---------- everything on screen, inside a budget ----------
const joined = (c) => contextFacts(c).join('; ');
const clear = () => Object.assign(S, { cust: null, order: null, panel: null, rec: null, oobo: null, tab: null });

test('packFacts keeps the head, then each group in order, and names what didn’t fit', () => {
  const rows = (n, kind, id = true) => Array.from({ length: n }, (_, i) => ({ text: `${kind} ${i} ${'y'.repeat(60)}`, id: id ? `0a3${String(i).padStart(15, '0')}` : null }));
  const out = packFacts([{ kind: 'head', rows: [{ text: 'Screen: an order' }] }, { kind: 'items', rows: rows(80, 'item', false) }, { kind: 'fulfillment', rows: rows(10, 'fo') }], 1200);
  assert.equal(out[0], 'Screen: an order');
  assert.ok(out.join('; ').length <= 1200, String(out.join('; ').length));
  assert.ok(out.some((x) => /^\d+ more items: name them by product name or SKU$/.test(x)), out.join(' | '));
  const more = out.find((x) => /more fulfillment: Ids /.test(x));
  assert.ok(more && more.length <= 160, more);
});

test('a big order stays inside the budget', async () => {
  const { acc, svc, waiting: d } = await orders();
  const big = { ...d, lines: Array.from({ length: 2000 }, (_, i) => ({ ...d.lines[0], id: `10u${String(i).padStart(15, '0')}`, name: `Part ${i}`, sku: `P-${i}` })),
    fulfillment: Array.from({ length: 3 }, (_, i) => ({ id: `0a3${String(i).padStart(15, '0')}`, number: `FO-${i}`, status: 'Allocated', lines: [{ name: `Part ${i}`, qty: 1 }] })) };
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: { id: d.order.Id, data: big, view: 'details' }, panel: null, rec: null, oobo: null, tab: null });
  const c = context(), text = joined(c);
  assert.ok(text.length <= OM_BUDGET, String(text.length));
  assert.match(c.facts[0], /^Screen: /, 'the head comes first');
  assert.ok(c.facts.some((x) => /^\d+ more items: name them by product name or SKU$/.test(x)));
  assert.ok(c.facts.some((x) => /^Fulfillment order FO-0 /.test(x)) || c.facts.some((x) => /more fulfillment: Ids /.test(x)));
  clear();
});

test('what’s open goes first: a record’s related rows, a new order’s lines', async () => {
  const { demo, acc, svc } = await orders();
  const rec = await demo.route('/api/cs/record/ProcessException/DPE000000009101');
  const withRows = { ...rec, related: [{ key: 'notes', label: 'Changes', rows: [{ title: 'CHG-1', sub: ['Update'], status: null, qty: 2, amount: 10, at: null }] }, ...(rec.related || [])] };
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: null, panel: null, rec: { obj: 'ProcessException', id: rec.id, data: withRows }, oobo: null, tab: null });
  let c = context();
  const at = c.facts.findIndex((x) => /^Changes: CHG-1/.test(x));
  assert.ok(at > 0, c.facts.join(' | '));
  assert.ok(c.facts.slice(at + 1).every((x) => !/^(Screen|Open record|Actions open on this record):/.test(x)), 'right after the head');
  S.rec = null;
  S.oobo = { acc, storeId: '0ZE000000000000001', lines: [{ productId: '01t000000000000001', name: 'Headlamp 400', sku: 'NW-0711', quantity: '2', price: 42, values: { Color: 'Red' } }], stock: { bySku: { 'NW-0711': { known: true, qty: 9 } } } };
  c = context();
  assert.ok(c.facts.some((x) => /^New order line: Headlamp 400 SKU NW-0711 Color Red ×2 \$42\.00, 9 in stock$/.test(x)), c.facts.join(' | '));
  clear();
});

test('fulfillment and return items are on screen for Agentforce', async () => {
  const { acc, svc, shipped: d } = await orders();
  const data = { ...d, fulfillment: [{ id: '0a3000000000000001', number: 'FO-1', status: 'Fulfilled', lines: [{ name: 'Headlamp 400', qty: 2 }, { name: 'Camp mug', qty: 1 }] }],
    returns: [{ id: '0R1000000000000001', number: 'RO-1', status: 'Submitted', lines: [{ name: 'Camp mug', expected: 1, received: 0, returned: 0, reason: 'Damaged' }] }] };
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: { id: d.order.Id, data, view: 'details' }, panel: null, rec: null, oobo: null, tab: null });
  const facts = context().facts;
  assert.ok(facts.includes('FO FO-1 items: Headlamp 400 ×2, Camp mug ×1'), facts.join(' | '));
  assert.ok(facts.includes('RO RO-1 lines: Camp mug expected 1 received 0 returned 0 Damaged'), facts.join(' | '));
  clear();
});

test('the customer’s standing and newest conversations go out, by Id, with no names, subjects or snippets', async () => {
  const { demo, acc, svc } = await orders();
  const [acct, conv] = await Promise.all([demo.route(`/api/account/${acc}`), demo.route(`/api/cs/conversations/${acc}`)]);
  Object.assign(S, { cust: { id: acc, svc, acct, conv, err: {} }, order: null, panel: null, rec: null, oobo: null, tab: null });
  const facts = context().facts, line = contextLine(context());
  const v = acct.value, m = acct.loyalty.members[0];
  assert.ok(facts.some((x) => x.startsWith(`Customer value: ${v.orders} orders since `) && x.includes(' spent')), facts.join(' | '));
  assert.ok(facts.some((x) => new RegExp(`^Customer standing: #${v.rank.spend.pos} of [\\d,]+ shoppers by spend this year, last ordered `).test(x)), facts.join(' | '));
  assert.ok(facts.includes(`Customer loyalty: ${m.tiers[0].LoyaltyTier.Name} tier in ${m.Program.Name}, ${m.points[0].PointsBalance.toLocaleString('en-US')} points`), facts.join(' | '));
  assert.ok(facts.some((x) => x.startsWith(`Customer returns: ${acct.returns.n} returns`)), facts.join(' | '));
  const latest = facts.filter((x) => x.startsWith('Latest conversations, newest first: ')).join(' ');
  for (const x of conv.items.slice(0, 3)) assert.ok(latest.includes(`Id ${x.id} `), `${x.kind} ${x.id} is named`);
  assert.ok(!latest.includes(conv.items[3]?.id || '\u0000'), 'three at most');
  assert.ok(facts.findIndex((x) => x.startsWith('Customer value')) < facts.findIndex((x) => x.startsWith('Latest conversations')), 'in the head, standing first');
  for (const x of conv.items) for (const s of [x.title !== 'Chat' && x.kind !== 'call' && x.kind !== 'messaging' ? x.title : null, x.snippet, x.who].filter(Boolean)) assert.ok(!line.includes(s), `“${s}” stays on the page`);
  assert.ok(!line.includes(m.MembershipNumber) && !line.includes(acct.account.Name), 'no membership number or name');
  assert.ok(facts.every((x) => x.length <= 160));
  // A customer whose figures haven't loaded yet, or who has none, sends no standing.
  S.cust = { id: acc, svc, acct: null, conv: null, err: {} };
  assert.ok(!context().facts.some((x) => /^(Customer (value|standing|loyalty|returns)|Latest conversations):/.test(x)));
  S.cust = { id: acc, svc, acct: { value: { orders: 0 }, returns: { n: 0 }, loyalty: { members: [] } }, conv: { items: [] }, err: {} };
  assert.deepEqual(context().facts.filter((x) => x.startsWith('Customer ')), ['Customer returns: has never returned anything']);
  clear();
});

test('the instructions read conversations by Id and weigh standing only inside what’s open', () => {
  const bundle = readFileSync(new URL("../../../../org/agent/force-app/main/default/genAiPlannerBundles/OM_Console_Assistant_Classic/OM_Console_Assistant_Classic.genAiPlannerBundle", import.meta.url), 'utf8');
  for (const k of ['Customer value', 'Customer standing', 'Customer loyalty', 'Customer returns', 'Latest conversations']) assert.ok(bundle.includes(k), `the instructions name the ${k} line`);
  assert.match(bundle, /ConversationEntry where ConversationId is its Id/, 'a messaging session’s messages are read from its entries');
  assert.match(bundle, /Standing never opens an action that isn't listed as open/);
  assert.match(bundle, /never a reason to refuse or discourage a return the policy allows/);
  // A lookup's result comes back to the agent (agent-panel.js runAutomatic()), and the console's drawer and map say routing and stock.
  assert.ok(bundle.includes(FOLLOW_UP.split(',')[0].slice(0, 20)), 'the instructions name the follow-up as the page words it');
  assert.match(bundle, /"Its routing" lines/);
  assert.match(bundle, /"Product on the map" and "by location" lines/);
});

test('a case’s subject stays out', async () => {
  const { demo, acc, svc } = await orders();
  const rec = await demo.route('/api/cs/record/ProcessException/DPE000000009101');
  const data = { ...rec, related: [{ key: 'cases', label: 'Cases', rows: [{ title: 'Call me at home about my address', sub: ['00001026', 'Problem'], status: 'New', open: { obj: 'Case', id: '500000000000000001' } }] }] };
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: null, panel: null, rec: { obj: 'ProcessException', id: rec.id, data }, oobo: null, tab: null });
  const facts = context().facts;
  assert.ok(facts.some((x) => /^Cases: 00001026 Problem New/.test(x)), facts.join(' | '));
  assert.ok(!facts.some((x) => /Call me/.test(x)));
  clear();
});

// ---------- a new ship-to, its address only by reference ----------
// Avery's Approved order with no bundle, and her saved addresses (csAddresses, as the sample has them): Shipping, her default,
// which her account's shipping address and her orders' ship-tos are the same as (its `refs`); Work; and Other, in Denver.
// Agentforce names one by its reference; the page fills the card in from that record (agent-fill.js, ship-tos.js addressByRef()).
async function shipFill() {
  const { demo, acc, svc, waiting } = await orders(), d = await demo.route(`/api/cs/order/${svc.orders.find((o) => o.Status === 'Approved').Id}`);
  const addresses = (await demo.route(`/api/cs/addresses/${acc}`)).addresses, by = (source) => addresses.find((a) => a.source === source);
  return { demo, acc, svc, waiting, d, addresses, by, L: d.lines.find((l) => l.editable && !l.bundleId) };
}
const where = (s) => [s.street, s.city, s.state, s.postalCode, s.country];
const NOWHERE = 'Agentforce named no saved address for New ship-to 1, so it’s left for you to type.';

test('an Edit fill adds a ship-to at a saved address, by reference', async () => {
  const { d, addresses, by, L } = await shipFill(), denver = by('Other'), f = PANELS.edit.init(d);
  const notes = applyFill('edit', f, { shipTos: [{ address: denver.ref, lines: [{ item: L.name, quantity: 1 }] }] }, d, null, { addresses });
  assert.deepEqual(notes, []);
  assert.equal(f.newShips.length, 1);
  const [s] = f.newShips;
  assert.deepEqual(where(s.ship), where(denver), 'street, city, state, postal code and country from the record');
  assert.equal(s.ship.name, d.groups[0].name, 'the order’s ship-to name: never one from a reply');
  assert.equal(s.from, denver.ref);
  assert.deepEqual(s.move, { [L.id]: '1' });
  assert.deepEqual(f.ships, {}, 'the order’s own ship-tos are left as they are');
});

test('Ids are compared in one place: their first 15 characters, both Ids', () => {
  assert.ok(sameId('D8lW00000000002', 'D8lW00000000002AAA'));
  assert.ok(!sameId('D8lW00000000002', 'd8lw00000000002'), 'case counts');
  for (const [a, b] of [['D8lW00000000002', null], [null, null], ['account:shipping', 'account:shipping'], ['D8lW0000000000', 'D8lW0000000000']]) assert.ok(!sameId(a, b), `${a} ${b}`);
  const src = (f) => readFileSync(new URL(`../../../public/service-center/${f}`, import.meta.url), 'utf8');
  for (const f of ['agent-fill.js', 'ship-tos.js']) assert.ok(!src(f).includes('slice(0, 15)'), `${f} uses routes.js sameId()`);
});

test('account:shipping and a past ship-to’s Id find their address through refs', async () => {
  const { d, addresses, by } = await shipFill(), home = by('Shipping'), work = by('Work');
  assert.equal(addressByRef(addresses, 'account:shipping'), home);
  assert.equal(addressByRef(addresses, d.groups[0].id), home, 'her order’s ship-to is the same address');
  assert.equal(addressByRef(addresses, work.ref), work);
  assert.equal(addressByRef(addresses, `${work.ref}AAA`), work, 'an 18-character Id');
  for (const bad of ['Account:Shipping', ' account:shipping', 'account:other', 'shipping', 'Work', '', null, 42, { ref: home.ref }, [home.ref], `${work.ref} `])
    assert.equal(addressByRef(addresses, bad), null, JSON.stringify(bad));
  assert.equal(addressByRef(null, home.ref), null);
  const f = PANELS.edit.init(d);
  assert.deepEqual(applyFill('edit', f, { shipTos: [{ address: 'account:shipping' }, { address: d.groups[0].id }] }, d, null, { addresses }), []);
  assert.deepEqual(f.newShips.map((s) => [s.from, ...where(s.ship)]), [[home.ref, ...where(home)], [home.ref, ...where(home)]]);
});

// Review Focus 5: Agentforce writes an address out (a street, an object, an Id that isn't the customer's).
test('an address written out is never used', async () => {
  const { d, addresses, L } = await shipFill();
  for (const address of [{ street: '1 Elm St', city: 'Austin' }, '1 Elm St, Austin TX', '0a9000000000099AAA']) {
    const f = PANELS.edit.init(d), notes = applyFill('edit', f, { shipTos: [{ address, lines: [{ item: L.name, quantity: 1 }] }] }, d, null, { addresses });
    const [s] = f.newShips;
    assert.deepEqual([s.ship.street, s.ship.city, s.ship.postalCode], ['', '', ''], JSON.stringify(address));
    assert.equal(s.from, null);
    assert.deepEqual(notes, [NOWHERE]);
    assert.deepEqual(s.move, { [L.id]: '1' }, 'what it moves still goes there');
  }
  // Before the addresses are read too: only a reference waits for them.
  for (const address of [{ street: '1 Elm St' }, '1 Elm St, Austin TX']) {
    const f = PANELS.edit.init(d);
    assert.deepEqual(applyFill('edit', f, { shipTos: [{ address }] }, d, null, { addresses: null }), [NOWHERE]);
    assert.deepEqual([f.newShips[0].from, f.newShips[0].ship.street], [null, '']);
  }
  // A top-level address is still refused, and makes no ship-to.
  const g = PANELS.edit.init(d);
  assert.deepEqual(applyFill('edit', g, { address: 'account:shipping' }, d, null, { addresses }), ['Addresses aren’t filled in from the agent: type the ship-to in its card.']);
  assert.deepEqual(g.newShips, []);
});

test('before the addresses are read, the card fills once they are', async () => {
  const { d, addresses, by, L } = await shipFill(), p = { kind: 'edit', f: PANELS.edit.init(d), notes: null };
  const notes = applyFill('edit', p.f, { shipTos: [{ address: by('Other').ref, lines: [{ item: L.name, quantity: 1 }] }, { address: '0a9000000000099AAA' }] }, d);
  assert.deepEqual(notes, [], 'nothing to say until they’re read');
  assert.deepEqual(p.f.newShips.map((s) => [s.from, s.ship.street]), [[by('Other').ref, ''], ['0a9000000000099AAA', '']]);
  resolveShipRefs(p, addresses);
  assert.deepEqual(where(p.f.newShips[0].ship), where(by('Other')));
  assert.equal(p.f.newShips[0].from, by('Other').ref);
  assert.deepEqual([p.f.newShips[1].from, p.f.newShips[1].ship.street], [null, '']);
  assert.deepEqual(p.notes, ['Agentforce named no saved address for New ship-to 2, so it’s left for you to type.']);
  // Reading them again changes nothing, and what's typed on a card since stays.
  p.f.newShips[0].ship.street = '1600 Glenarm Place';
  resolveShipRefs(p, addresses);
  assert.equal(p.f.newShips[0].ship.street, '1600 Glenarm Place');
  assert.equal(p.notes.length, 1);
});

test('a card typed in before the addresses are read keeps its reference only when it’s one of theirs', async () => {
  const { d, addresses, by } = await shipFill(), p = { kind: 'edit', f: PANELS.edit.init(d), notes: null };
  applyFill('edit', p.f, { shipTos: [{ address: by('Work').ref }, { address: '0a9000000000099AAA' }] }, d);
  for (const s of p.f.newShips) s.ship.street = '1 Elm St';
  resolveShipRefs(p, addresses);
  assert.deepEqual(p.f.newShips.map((s) => [s.from, s.ship.street]), [[by('Work').ref, '1 Elm St'], [null, '1 Elm St']], 'a foreign Id doesn’t stay as where it came from');
  assert.equal(p.notes, null, 'what was typed needs no note');
});

test('when the addresses can’t be read, a waiting reference is let go with a note that says so, not that Agentforce named none', async () => {
  const { d, by } = await shipFill(), p = { kind: 'edit', f: PANELS.edit.init(d), notes: null };
  applyFill('edit', p.f, { shipTos: [{ address: by('Work').ref }, { address: 'account:billing' }] }, d);
  resolveShipRefs(p, null);
  assert.deepEqual(p.f.newShips.map((s) => [s.from, s.ship.street]), [[null, ''], [null, '']]);
  assert.deepEqual(p.notes, ['The customer’s saved addresses couldn’t be read, so New ship-to 1’s address is left for you to type.',
    'The customer’s saved addresses couldn’t be read, so New ship-to 2’s address is left for you to type.']);
});

test('a bundle named to move stays where it is, with a note; so does an item a warehouse has', async () => {
  const { svc, demo, waiting } = await orders();
  const d = (await Promise.all(svc.orders.map((o) => demo.route(`/api/cs/order/${o.Id}`)))).find((x) => x.bundles.length && x.order.Status === 'Approved');
  const kit = d.lines.find((l) => l.bundleId && l.bundleId === l.id), tee = d.lines.find((l) => l.editable && !l.bundleId), f = PANELS.edit.init(d);
  const notes = applyFill('edit', f, { shipTos: [{ lines: [{ item: kit.name, quantity: 1 }, { item: 'stove', quantity: 1 }, { item: tee.name, quantity: 1 }] }] }, d, null, { addresses: [] });
  assert.deepEqual(f.newShips[0].move, { [tee.id]: '1' });
  const stays = `${kit.name} is a bundle, so it stays where it is: a bundle never moves to another ship-to.`;
  assert.deepEqual(notes, [stays, stays], 'a part named says only that its bundle stays, not that the whole bundle is included');
  const locked = waiting.lines.find((l) => !l.editable), g = PANELS.edit.init(waiting);
  assert.deepEqual(applyFill('edit', g, { shipTos: [{ lines: [{ item: locked.name, quantity: 1 }] }] }, waiting, null, { addresses: [] }), [`${locked.name} is already with a warehouse, so it can’t change here.`]);
  assert.deepEqual(g.newShips[0].move, {});
});

test('a ship-to fill asks the store for its method and starts one search; past the most ship-tos, a note', async () => {
  const { d, addresses, by } = await shipFill(), m = d.deliveryMethods.find((x) => x.id !== d.groups[0].methodId) || d.deliveryMethods[0], f = PANELS.edit.init(d);
  const notes = applyFill('edit', f, { shipTos: [{ address: by('Work').ref, method: m.name.toLowerCase(), add: 'mug' }, { address: by('Other').ref, method: 'Teleport', add: 'hoodie' }] }, d, null, { addresses });
  assert.deepEqual(f.newShips.map((s) => s.want), [{ id: m.id, name: m.name }, null], 'by the org’s Id, which a checkout that names it otherwise still offers');
  assert.deepEqual([f.pq, f.searchIn], ['mug', 'g1'], 'the first search, in its ship-to');
  assert.deepEqual(notes, ['Choose the delivery method: “Teleport” isn’t one of this org’s.', 'Search for hoodie in New ship-to 2 yourself: Agentforce starts one search at a time.']);
  const g = PANELS.edit.init(d), more = applyFill('edit', g, { add: 'tent', shipTos: [{ add: 'mug' }] }, d, null, { addresses });
  assert.deepEqual([g.pq, more], ['tent', ['Search for mug in New ship-to 1 yourself: Agentforce starts one search at a time.']], 'the order’s own search came first');
  const k = PANELS.edit.init(d), many = applyFill('edit', k, { shipTos: Array.from({ length: SHIP_MAX + 2 }, () => ({ address: by('Work').ref })) }, d, null, { addresses });
  assert.equal(k.newShips.length, SHIP_MAX);
  assert.deepEqual(many, [`Agentforce named more than ${SHIP_MAX} new ship-tos: only the first ${SHIP_MAX} are filled in.`]);
  // Never the tick, Submit, a name or a typed address.
  const n = PANELS.edit.init(d);
  applyFill('edit', n, { shipTos: [{ address: by('Work').ref, name: 'Someone Else', street: '1 Elm St', ship: { street: '1 Elm St' }, confirm: true, submit: true }], confirm: true }, d, null, { addresses });
  assert.deepEqual([n.newShips[0].ship.name, n.newShips[0].ship.street], [d.groups[0].name, by('Work').street]);
  assert.ok(!('confirm' in n) && !('confirm' in n.newShips[0]));
});

// A demo org (2026-10-27): Agentforce named a ship-to's product in its own add and again at the top, so the page searched the order's
// ship-to and told the person to search the new one themselves.
test('a ship-to’s own product search isn’t repeated at the top of an Edit fill', async () => {
  const { d, addresses } = await shipFill(), past = { ref: '0ag000000000006AAA', refs: ['0ag000000000006AAA'], name: 'Avery Chen', street: '1600 Glenarm Pl', city: 'Denver', state: 'CO', postalCode: '80202', country: 'US', source: 'Recent order', isDefault: false };
  const [step] = parseDirectives('[[som:fill {"action":"edit","add":"Alpine Energy During Eco Pod, Chai","shipTos":[{"address":"0ag000000000006AAA","add":"Alpine Energy During Eco Pod, Chai"}]}]]').items;
  const f = PANELS.edit.init(d), notes = applyFill('edit', f, step.spec, d, null, { addresses: [...addresses, past] });
  assert.deepEqual(notes, []);
  assert.deepEqual([f.pq, f.searchIn, f.newShips[0].from], ['Alpine Energy During Eco Pod, Chai', 'g1', past.ref], 'one search, in the new ship-to’s card');
  // The same words whatever their case and spacing.
  const g = PANELS.edit.init(d);
  assert.deepEqual(applyFill('edit', g, { add: '  alpine energy  during eco pod, CHAI ', shipTos: [{ add: 'Alpine Energy During Eco Pod, Chai' }] }, d, null, { addresses }), []);
  assert.deepEqual([g.pq, g.searchIn], ['Alpine Energy During Eco Pod, Chai', 'g1']);
});

test('the som context lists the address references and no address', async () => {
  const { acc, svc, d, addresses, by, L } = await shipFill(), f = PANELS.edit.init(d);
  applyFill('edit', f, { shipTos: [{ address: by('Other').ref, lines: [{ item: L.name, quantity: 1 }] }, {}] }, d, null, { addresses });
  Object.assign(S, { cust: { id: acc, svc, err: {}, addr: { list: addresses, contact: {} } }, order: { id: d.order.Id, data: d, view: 'details' }, panel: null, rec: null, oobo: null, tab: null });
  try {
    let facts = context().facts;
    const refs = facts.filter((x) => x.startsWith('Addresses for a new ship-to'));
    assert.match(refs[0], /^Addresses for a new ship-to \(edit's "address"\): D8lW\w+ \(Shipping, default\)/);
    assert.ok(refs.join(' ').includes(`${by('Work').ref} (Work)`) && refs.join(' ').includes(`${by('Other').ref} (Other)`), refs.join(' | '));
    S.panel = { kind: 'edit', orderId: d.order.Id, target: null, f, checkouts: {} };
    facts = context().facts;
    // Ready to be asked and not asked yet is asking, as Preview says (the store is asked a moment after a change).
    assert.ok(facts.includes(`New ship-to g1: address from ${by('Other').ref}, 1 moved, 0 added, store asking`), facts.join(' | '));
    assert.ok(facts.includes('New ship-to g2: address missing, 0 moved, 0 added, store not asked'), facts.join(' | '));
    const key = shipWanted(S.panel, d, (l) => l.qty)[0].key;
    S.panel.checkouts.g1 = { key, busy: true };
    assert.ok(context().facts.some((x) => x.startsWith('New ship-to g1:') && x.endsWith('store asking')));
    S.panel.checkouts.g1 = { key, methods: [{ id: 'm', name: 'Ground', fee: 0 }], rates: { taxed: true } };
    assert.ok(context().facts.some((x) => x.startsWith('New ship-to g1:') && x.endsWith('store priced')));
    S.panel.checkouts.g1 = { key, methods: [{ id: 'm', name: 'Ground', fee: 0 }], rates: { taxed: false } };
    assert.ok(context().facts.some((x) => x.startsWith('New ship-to g1:') && x.endsWith('store no tax')));
    S.panel.checkouts.g1 = { key, error: 'No.' };
    assert.ok(context().facts.some((x) => x.startsWith('New ship-to g1:') && x.endsWith('store failed')));
    Object.assign(f.newShips[1].ship, { street: '1 Elm St', city: 'Boise', state: 'ID', postalCode: '83702', country: 'US' });
    assert.ok(context().facts.includes('New ship-to g2: address typed, 0 moved, 0 added, store not asked'));
    // Nothing of any address goes out: no street, city or postal code (Austin is a store's name too, so it's only checked
    // where it isn't one).
    const sent = `${context().facts.join(' ')} ${contextLine(context())}`;
    for (const a of addresses) for (const v of [a.street, a.postalCode, (d.locations || []).some((l) => l.name.includes(a.city)) ? null : a.city]) if (v) assert.ok(!sent.includes(v), `${v} stays on the page`);
    for (const v of ['1 Elm St', 'Boise', '83702']) assert.ok(!sent.includes(v), `${v} stays on the page`);
    // An order without Edit open has no use for them.
    S.order.data = { ...d, can: { ...d.can, edit: false } };
    S.panel = null;
    assert.ok(!context().facts.some((x) => x.startsWith('Addresses for a new ship-to')));
  } finally { clear(); }
});

test('a long list of addresses keeps the default, the account’s and past ship-tos, and says how many more there are', async () => {
  const { acc, svc, d, addresses } = await shipFill(), id = (p, i) => p + String(i).padStart(15 - p.length, '0');
  const work = Array.from({ length: 8 }, (_, i) => ({ ref: id('0a9W', i + 1), refs: [id('0a9W', i + 1)], source: 'Work', isDefault: false }));
  const billing = { ref: 'account:billing', refs: ['account:billing'], source: 'Billing', isDefault: false };
  const past = { ref: id('0ag', 7), refs: [id('0ag', 7)], source: 'Recent order', isDefault: false };
  const list = [addresses[0], ...work, billing, past];
  Object.assign(S, { cust: { id: acc, svc, err: {}, addr: { list, contact: {} } }, order: { id: d.order.Id, data: d, view: 'details' }, panel: null, rec: null, oobo: null, tab: null });
  try {
    const lines = context().facts.filter((x) => x.startsWith('Addresses for a new ship-to')), text = lines.join(' ');
    for (const x of [addresses[0], billing, past]) assert.ok(text.includes(`${x.ref} (`), `${x.ref} is never cut: ${text}`);
    const named = [...text.matchAll(/([A-Za-z0-9:]+) \((?:Shipping|Work|Billing|Recent order)/g)].map((m) => m[1]);
    assert.ok(named.length < list.length, 'the list is cut');
    assert.match(lines.at(-1), new RegExp(`; ${list.length - named.length} more: the person picks them in the card$`));
    assert.deepEqual(named.filter((r) => r.startsWith('0a9W')), work.slice(0, named.length - 3).map((x) => x.ref), 'the rest in the list’s order');
    // A list that fits says nothing more.
    S.cust.addr = { list: addresses, contact: {} };
    assert.ok(!context().facts.some((x) => / more: the person picks them in the card/.test(x)));
  } finally { clear(); }
});

test('the stand-in sends one to her other address', async () => {
  const { acc, svc, d, addresses, by, L } = await shipFill(), f = PANELS.edit.init(d);
  Object.assign(S, { cust: { id: acc, svc, err: {}, addr: { list: addresses, contact: {} } }, order: { id: d.order.Id, data: d, view: 'details' }, panel: null, rec: null, oobo: null, tab: null });
  try {
    const r = await demoReply('Send one to her other address', { fields: {} }), specs = parseDirectives(r.text).items.map((x) => x.spec);
    assert.equal(specs.length, 1, r.text);
    const [spec] = specs;
    assert.equal(spec.action, 'edit');
    assert.deepEqual(spec.shipTos, [{ address: by('Work').ref, lines: [{ item: L.name, quantity: 1 }] }]);
    assert.ok(d.reasons.includes(spec.reason));
    for (const a of addresses) assert.ok(!r.text.includes(a.street), 'no address in the reply');
    assert.deepEqual(applyFill('edit', f, spec, d, null, { addresses }), [], 'and it fills in');
    assert.equal(f.newShips[0].ship.street, by('Work').street);
  } finally { clear(); }
});

test('the instructions take a new ship-to’s address only by reference', () => {
  const bundle = readFileSync(new URL("../../../../org/agent/force-app/main/default/genAiPlannerBundles/OM_Console_Assistant_Classic/OM_Console_Assistant_Classic.genAiPlannerBundle", import.meta.url), 'utf8');
  assert.match(bundle, /"shipTos"/);
  assert.ok(bundle.includes(`"shipTos": up to ${SHIP_MAX} new ship-tos`), 'as many as the page takes');
  assert.ok(bundle.includes('Never write an address. Use only a reference from the context\'s Addresses line; with none, leave address out and the person types it.'));
});

// The order page and Edit's panel redraw (ui.js rerender()), which needs a document: this test has one while it runs.
const DOM_GLOBALS = ['Node', 'Element', 'HTMLElement', 'document'];
test('the order page reads the addresses when an order with Edit opens, and a fill made before they’re read takes them once they are', async () => {
  const had = Object.fromEntries(DOM_GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  installDom();
  const { demo, acc, svc, d, by, L } = await shipFill(), j = hooks.j, urls = [];
  let failing = false;
  hooks.j = (url, opts) => { urls.push(url); return failing && url.startsWith('/api/cs/addresses/') ? Promise.reject(new Error('No access')) : demo.route(url, opts); };
  try {
    Object.assign(S, { cust: { id: acc, svc, err: {} }, order: null, panel: null, rec: null, oobo: null, tab: null });
    await loadOrder(d.order.Id);
    assert.ok(urls.includes(`/api/cs/addresses/${acc}`), urls.join(' '));
    assert.equal((await customerAddresses(S.cust)).list.length, 3);
    // The same customer seen again, before her addresses are read: the fill waits for them, then fills the card in.
    S.cust = { id: acc, svc, err: {} };
    const done = fillNext('edit', null, { shipTos: [{ address: by('Work').ref, lines: [{ item: L.name, quantity: 1 }] }], reason: d.reasonsFor.edit[1] });
    openPanel('edit');
    assert.deepEqual(await done, []);
    const p = S.panel;
    assert.deepEqual([p.f.newShips[0].from, p.f.newShips[0].ship.street], [by('Work').ref, '']);
    await customerAddresses(S.cust);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(p.f.newShips[0].ship.street, by('Work').street);
    assert.deepEqual(p.f.newShips[0].move, { [L.id]: '1' });
    assert.equal(p.notes, null);
    // Her addresses can't be read: the note says so, not that Agentforce named none, whether the read fails after the fill or before.
    const unread = 'The customer’s saved addresses couldn’t be read, so New ship-to 1’s address is left for you to type.';
    closePanel();
    S.cust = { id: acc, svc, err: {} };
    failing = true;
    const late = fillNext('edit', null, { shipTos: [{ address: by('Work').ref }] });
    openPanel('edit');
    assert.deepEqual(await late, []);
    await customerAddresses(S.cust);
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(S.cust.addr.error);
    assert.deepEqual([S.panel.f.newShips[0].from, S.panel.notes], [null, [unread]]);
    closePanel();
    const early = fillNext('edit', null, { shipTos: [{ address: by('Work').ref }] });
    openPanel('edit');
    assert.deepEqual(await early, [unread]);
    assert.deepEqual([S.panel.f.newShips[0].from, S.panel.notes], [null, [unread]]);
  } finally {
    closePanel(); hooks.j = j; await new Promise((r) => setTimeout(r, 10)); clear();
    for (const k of DOM_GLOBALS) if (had[k]) Object.defineProperty(globalThis, k, had[k]); else delete globalThis[k];
  }
  assert.deepEqual(DOM_GLOBALS.filter((k) => globalThis[k] !== had[k]?.value), [], 'the document goes when the test does');
});

test('a record Agentforce links to opens only where OM Service Console can open it', () => {
  // A customer or an order opens from anywhere; a record page needs its customer open, so on Find it stays a name.
  for (const o of ['Account', 'OrderSummary']) assert.equal(opensRecord(o, null), true, o);
  assert.equal(opensRecord('FulfillmentOrder', null), false);
  assert.equal(opensRecord('FulfillmentOrder', '001000000000001AAA'), true);
  assert.equal(opensRecord('WebStore', '001000000000001AAA'), false, 'no page for it');
});
