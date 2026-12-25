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
// Adding a hit from the product search (productResults in service/panel-kit.js, and New order's own in oobo.js) takes the hit
// off the page, so focus goes on to the quantity of the row the product is on where the panel has one (Edit's, in an order's
// card or a new ship-to's, and "Add more"; Exchange's replacements; New order's lines), else back to the search (Swap's one
// replacement): never to the page (CLAUDE.md, "Focus is never lost"). Each hit is keyed, so a redraw while it has focus gives
// it back, and a hit whose products are being made stays enabled until they are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { focusIn } from "../../support/fake-dom.mjs";
import { dom, editB2C, done } from "../../support/edit-ships-kit.mjs";
import { counted, until, calls } from "../../support/store-asks.mjs";

const { S, hooks, rerender } = await import("../../../public/service-center/ui.js");
const { renderWork, openPanel, availableActions } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
const { openNew, closeNew, renderNew } = await import("../../../public/service-center/oobo.js");

// The page, drawn where focus is kept as a browser keeps it.
const root = dom.root();
const page = () => { hooks.render = () => renderWork(root); focusIn(root); hooks.render(); };
const byKey = (key) => root.all().find((e) => e.dataset.key === key);
const hitOf = (name) => root.all().find((e) => e.tagName === 'BUTTON' && e.className.split(' ').includes('presult') && e.textContent.includes(name));
const focused = () => document.activeElement.dataset.key ?? document.activeElement.tagName;
// Tab to a control, then Enter on it (a button's click).
function press(el) {
  el.focus();
  assert.equal(document.activeElement, el, 'it takes focus');
  el.listeners.click[0]();
}
// Typing into the search field, then the store's answer and its stock.
async function find(p, text) {
  const q = byKey('pq'), was = p.f.presults;
  q.focus();
  q.listeners.input[0]({ target: { value: text } });
  await until(() => p.f.presults !== was && !calls(), `the search for ${text}`);
}
// A sample order in the Lightning B2C store with `kind` open on it, the panel open.
async function orderWith(kind) {
  const demo = createDemo({ latency: false });
  hooks.j = counted((url, opts) => demo.route(url, opts));
  Object.assign(hooks, { go: () => {}, inOrg: false, apiAccess: false });
  const svc = await demo.route('/api/service/customer/DACC00000000001');
  S.cust = { id: 'DACC00000000001', svc, err: {} };
  for (const o of svc.orders) {
    const d = await demo.route(`/api/cs/order/${o.Id}`);
    if (d.store?.type === 'B2C' && availableActions(d).order.includes(kind)) { S.order = { id: d.order.Id, data: d, error: null }; S.panel = null; openPanel(kind); return { d, p: S.panel }; }
  }
  throw new Error(`no sample order has ${kind} open in a B2C store`);
}

test('Edit: a hit added in an order’s card hands focus to its new row’s quantity, and one already added to that row', async () => {
  const { p, d } = await editB2C();
  page();
  press(byKey(`pq:${d.groups[0].id}`));
  assert.equal(focused(), 'pq', '+ Add a product opens the search, focused');
  await find(p, 'hoodie');
  const hit = hitOf('Sun hoodie');
  hit.focus();
  rerender();
  assert.equal(focused(), hit.dataset.key, 'a redraw while a hit has focus gives it back');
  assert.match(hit.dataset.key, /^hit:/);
  press(hitOf('Sun hoodie'));
  const a = p.f.add.find((x) => x.name === 'Sun hoodie');
  assert.ok(a, 'the hoodie is added');
  assert.equal(focused(), `nq:${a.productId}`, 'focus is on its quantity');
  // The same product again is refused: focus goes to the quantity of the row it's on, where the message says to change it.
  await find(p, 'hoodie');
  press(hitOf('Sun hoodie'));
  assert.match(p.error, /already added/);
  assert.equal(p.f.add.length, 1);
  assert.equal(focused(), `nq:${a.productId}`);
  done();
});

test('Edit: a hit added in a new ship-to’s card hands focus to its new row’s quantity', async () => {
  const { p } = await editB2C();
  page();
  press(byKey('addship'));
  const ref = p.f.newShips[0].ref;
  press(byKey(`pq:${ref}`));
  assert.equal(focused(), 'pq');
  await find(p, 'hoodie');
  press(hitOf('Sun hoodie'));
  const a = p.f.add.find((x) => x.name === 'Sun hoodie');
  assert.equal(a?.ship, ref, 'it goes to the new ship-to');
  assert.equal(focused(), `nq:${a.productId}`);
  done();
});

test('Edit: Add more on a line a warehouse has hands focus to the new row’s quantity', async () => {
  const more = (d) => d.lines.find((l) => !l.editable && l.productId && l.qty > 0 && !l.bundleId);
  const { p, d } = await editB2C({ pick: (x) => !!more(x) });
  page();
  const l = more(d);
  press(root.all().find((e) => e.tagName === 'TR' && e.textContent.includes(l.name) && e.all().some((b) => b.tagName === 'BUTTON' && b.textContent === 'Add more'))
    .all().find((b) => b.tagName === 'BUTTON' && b.textContent === 'Add more'));
  assert.deepEqual(p.f.add.map((a) => a.productId), [l.productId]);
  assert.equal(focused(), `nq:${l.productId}`);
  done();
});

test('Edit, in a B2C Commerce store: a hit whose products are being made keeps focus, then hands it to the new row', async () => {
  const { p } = await editB2C({ tweak: (d) => { d.store = { ...d.store, id: 'D0ZE00000000003', type: 'B2CE' }; } });
  page();
  press(byKey(`pq:${p.f.searchIn ?? S.order.data.groups[0].id}`));
  await find(p, 'ridge');
  press(hitOf('Women’s Ridge bib'));
  const making = hitOf('Women’s Ridge bib');
  assert.equal(document.activeElement, making, 'while its products are made, the hit keeps focus');
  assert.equal(making.getAttribute('aria-disabled'), 'true');
  assert.ok(!making.disabled, 'it stays enabled, so it can keep focus');
  await until(() => p.f.add.length && !calls(), 'the bib’s products');
  assert.equal(focused(), `nq:${p.f.add[0].productId}`);
  done();
});

test('Swap: a hit added as the replacement hands focus back to the search', async () => {
  const { p } = await orderWith('swap');
  page();
  await find(p, 'hoodie');
  press(hitOf('Sun hoodie'));
  assert.equal(p.f.add?.name, 'Sun hoodie');
  assert.equal(focused(), 'pq', 'Swap has no quantity of its own to type');
  S.order = null; S.panel = null;
});

// New order (oobo.js) has its own search, and the same rule: an added hit hands focus to its line's quantity.
test('New order: a hit added hands focus to its line’s quantity, a new line or the one it’s already on', async () => {
  const demo = createDemo({ latency: false });
  hooks.j = counted((url, opts) => demo.route(url, opts));
  Object.assign(hooks, { go: () => {}, inOrg: false, apiAccess: false });
  S.cust = { id: 'DACC00000000001', svc: await demo.route('/api/service/customer/DACC00000000001'), err: {} };
  S.order = null; S.panel = null;
  openNew('DACC00000000001');
  const o = S.oobo;
  hooks.render = () => renderNew(root); focusIn(root);
  await until(() => o.stores && !calls(), 'the stores');
  hooks.render();
  const search = async (text) => {
    const q = byKey('oq'), was = o.presults;
    q.focus();
    q.listeners.input[0]({ target: { value: text } });
    await until(() => o.presults !== was && !calls(), `the search for ${text}`);
  };
  await search('hoodie');
  const hit = hitOf('Sun hoodie');
  hit.focus();
  rerender();
  assert.equal(focused(), hit.dataset.key, 'a redraw while a hit has focus gives it back');
  press(hitOf('Sun hoodie'));
  const l = o.lines.find((x) => x.name === 'Sun hoodie');
  assert.ok(l, 'the hoodie is a line');
  assert.equal(focused(), `ol:${l.productId}`);
  await search('hoodie');
  press(hitOf('Sun hoodie'));
  assert.deepEqual([o.lines.length, l.quantity], [1, '2'], 'the same product again is one more on its line');
  assert.equal(focused(), `ol:${l.productId}`);
  // In a B2C Commerce store, a hit whose products are being made keeps focus until they are, then hands it to its line.
  const b2ce = root.all().find((e) => e.tagName === 'SELECT' && e.getAttribute('aria-label') === 'Store');
  b2ce.listeners.change[0]({ target: { value: 'D0ZE00000000003' } });
  assert.equal(o.storeId, 'D0ZE00000000003');
  await until(() => !calls(), 'the store’s stock');
  hooks.render();
  await search('ridge');
  press(hitOf('Women’s Ridge bib'));
  const making = hitOf('Women’s Ridge bib');
  assert.equal(document.activeElement, making, 'while its products are made, the hit keeps focus');
  assert.equal(making.getAttribute('aria-disabled'), 'true');
  await until(() => o.lines.some((x) => x.name === 'Women’s Ridge bib') && !calls(), 'the bib’s products');
  assert.equal(focused(), `ol:${o.lines.find((x) => x.name === 'Women’s Ridge bib').productId}`);
  closeNew();
});

test('Exchange: a hit added as a replacement hands focus to its row’s quantity', async () => {
  const { p } = await orderWith('exchange');
  page();
  await find(p, 'hoodie');
  press(hitOf('Sun hoodie'));
  const x = p.f.repl.find((y) => y.name === 'Sun hoodie');
  assert.ok(x, 'the hoodie is a replacement');
  assert.equal(focused(), `rq:${x.productId}`);
  // Again: it's on the list once, and focus goes to its quantity.
  await find(p, 'hoodie');
  press(hitOf('Sun hoodie'));
  assert.equal(p.f.repl.length, 1);
  assert.equal(focused(), `rq:${x.productId}`);
  S.order = null; S.panel = null;
});
