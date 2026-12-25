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
// A big order in OM Service Console: the Cancel panel takes as many lines as the action gate does, and the sample 2,000-line order
// (?demo=1) reads in full and cancels everything that can be in one go. Edit counts a change order's parts as the gate does,
// and says before Preview when an edit has too many.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

const dom = installDom();
const { CANCEL_LINES, CHANGE_PARTS_MAX, createActions } = await import("../../../public/service-center/actions/om-actions.js");
const { CANCEL_MAX, EDIT_MAX, editParts } = await import("../../../public/service-center/change.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
const { S, hooks } = await import("../../../public/service-center/ui.js");
const { renderWork, openPanel, panelRequest, panelMissing } = await import("../../../public/service-center/order.js");

test('the Cancel panel lets through as many lines as om-actions.js takes in one cancel', () => {
  assert.equal(CANCEL_MAX, CANCEL_LINES);
});

test('the sample 2,000-line order reads in full, each line findable by its own SKU, and cancels in one go', async () => {
  const demo = createDemo({ latency: false }), post = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  const svc = await demo.route(`/api/service/customer/${demo.customers()[4].accountId}`), big = svc.orders.find((o) => o.items.length === 2000);
  const d = await demo.route(`/api/cs/order/${big.Id}`), open = d.lines.filter((l) => l.cancelable > 0);
  assert.equal(d.lines.length, 2000);
  assert.equal(new Set(d.lines.map((l) => l.sku)).size, 2000);
  assert.deepEqual([open.length, d.lines.filter((l) => l.fulfilled > 0 && l.cancelable > 0).length], [1920, 40], 'some lines have shipped, some partly');
  const b = { orderSummaryId: d.order.Id, reason: 'Other', shippingReduction: false, lines: open.map((l) => ({ id: l.id, quantity: l.cancelable })) };
  assert.ok((await post({ op: 'cancel.preview', ...b })).preview.grandTotal > 0);
  assert.ok((await post({ op: 'cancel.submit', ...b, confirm: true })).changeOrderId);
  const after = await demo.route(`/api/cs/order/${big.Id}`);
  assert.deepEqual([after.lines.filter((l) => l.cancelable > 0).length, after.can.cancel], [0, false]);
});

// Edit on a big order with two ship-tos: one search above the cards filters both, each card pages on its own (its pages named
// for its ship-to), and a card the search leaves empty says so. The second ship-to has the first's name, at another street.
test('a big order on two ship-tos searches once and pages each card', async () => {
  const demo = createDemo({ latency: false }), account = demo.customers()[4].accountId;
  hooks.j = (url, opts) => demo.route(url, opts);
  hooks.render = () => {};
  hooks.go = () => {};
  const svc = await demo.route(`/api/service/customer/${account}`), big = svc.orders.find((o) => o.items.length === 2000);
  const d = await demo.route(`/api/cs/order/${big.Id}`), g1 = d.groups[0], g2 = { ...g1, id: 'DDG000000000999', street: '9 Harbor Rd' };
  d.groups.push(g2);
  for (const l of d.lines.slice(-500)) l.groupId = g2.id;
  S.cust = { id: account, svc, err: {} };
  S.order = { id: d.order.Id, data: d, error: null }; S.panel = null; openPanel('edit');
  const drawn = () => { const el = dom.root(); renderWork(el); return el.all(); };
  const cards = (els) => els.filter((e) => e.tagName === 'SECTION' && e.classList.contains('shipcard'));
  const nav = (card) => card.all().find((e) => e.tagName === 'NAV' && e.classList.contains('pager'));
  const range = (card) => nav(card)?.children[0].textContent;
  const inCard = (e) => { for (let x = e.parentNode; x; x = x.parentNode) if (x.classList?.contains('shipcard')) return true; return false; };
  let els = drawn();
  const searches = els.filter((e) => e.dataset?.key === 'lq');
  assert.equal(searches.length, 1, 'one search');
  assert.ok(!inCard(searches[0]), 'above the cards, not in the first');
  assert.ok(els.indexOf(searches[0]) < els.indexOf(cards(els)[0]));
  assert.deepEqual(cards(els).map(range), ['1–100 of 1,500', '1–100 of 500']);
  const names = cards(els).map((c) => nav(c).getAttribute('aria-label'));
  assert.deepEqual(names, [`Pages of lines: ${g1.name}, ${g1.street}`, `Pages of lines: ${g1.name}, 9 Harbor Rd`], 'each card’s pages are named for its ship-to');

  // Paging one card leaves the other where it was.
  cards(els)[0].all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Next')).listeners.click[0]();
  els = drawn();
  assert.deepEqual(cards(els).map(range), ['101–200 of 1,500', '1–100 of 500']);
  assert.notEqual(nav(cards(els)[0]).getAttribute('aria-label'), nav(cards(els)[1]).getAttribute('aria-label'));

  // A search for a line in the first ship-to: the second card has none.
  const sku = d.lines[0].sku;
  searches[0].listeners.input[0]({ target: { value: sku } });
  els = drawn();
  const [c1, c2] = cards(els);
  assert.ok(c1.textContent.includes(d.lines[0].name), 'the first card shows the line');
  assert.ok(c2.textContent.includes(`No line matches “${sku}”.`), 'the second says none matches');

  // Outside Edit, the order page's own table keeps its one set of pages, named as before.
  S.panel = null; S.order.lv.q = '';
  assert.deepEqual(drawn().filter((e) => e.tagName === 'NAV' && e.classList.contains('pager')).map((e) => e.getAttribute('aria-label')), ['Pages of lines']);
  S.order = null; S.panel = null;
});

// Each changed line sends its tax line too (it follows the new price), so 50 changed lines are the 100 parts one change order
// takes, and one more discount is too many: Edit says so before Preview, where the gate would refuse it.
test('Edit counts its change order’s parts as the gate does, and says before Preview when there are too many', async () => {
  assert.equal(EDIT_MAX, CHANGE_PARTS_MAX);
  const demo = createDemo({ latency: false });
  hooks.j = (url, opts) => demo.route(url, opts); hooks.render = () => {}; hooks.go = () => {};
  const acc = demo.customers()[4].accountId, svc = await demo.route(`/api/service/customer/${acc}`), big = svc.orders.find((o) => o.items.length === 2000);
  const d = await demo.route(`/api/cs/order/${big.Id}`), open = d.lines.filter((l) => l.editable && l.taxLines.length);
  S.cust = { id: acc, svc, err: {} }; S.order = { id: d.order.Id, data: d, error: null }; S.panel = null; openPanel('edit');
  const p = S.panel, sent = [], gate = createActions({ version: '68.0', send: async (method, path, body) => { sent.push(body); return { changeBalances: { grandTotalAmount: 1 } }; } });
  p.f.reason = d.reasons[0];
  for (const l of open.slice(0, 50)) p.f.price[l.id] = String(l.unitPrice + 1); // a higher price: a lower one counts toward the discount policy
  let b = panelRequest(p, d);
  assert.deepEqual([b.lines.length, b.taxes.length, editParts(b)], [50, 50, 100]);
  assert.equal(panelMissing(p, d, b), null);
  await gate.run(b);
  const parts = (x) => Object.values(x).filter(Array.isArray).reduce((s, v) => s + v.length, 0);
  assert.equal(parts(sent[0]), editParts(b), 'the gate sends as many parts as Edit counts');
  p.f.x.newAdj.push({ lineId: open[0].id, name: 'Goodwill', amount: '2', note: '' }); // its tax still changes
  b = panelRequest(p, d);
  assert.equal(editParts(b), 101);
  assert.equal(panelMissing(p, d, b), 'One edit makes 100 changes at most, and this one makes 101: each line, tax line, discount and ship-to it changes or adds counts. Change fewer lines, and the rest in another edit.');
  await assert.rejects(gate.run(b), /At most 100 changes at a time/);
  S.order = null; S.panel = null;
});

test('an added bundle counts each part twice: its line and its relationship', () => {
  assert.equal(editParts({ lines: [{}], add: [{ parts: [{}, {}], tax: {} }, { adjustments: [{}] }], groups: [{}], newGroups: [{}], taxes: [{}], newTaxes: [{}], adjustments: [{}], newAdjustments: [{}] }), 1 + (1 + 4 + 1) + (1 + 1) + 1 + 1 + 1 + 1 + 1 + 1);
});
