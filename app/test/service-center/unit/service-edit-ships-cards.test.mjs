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
// Edit's new ship-to cards (service/ship-cards.js): a new ship-to's card has its address (typed, or a saved one), the store's
// answer for it (its methods and fees, when it arrives, why not), a table with Edit's columns (what's added to it, what moves
// there, its delivery charge), and its subtotal. On the sample org, as service-edit-ships.test.mjs describes it; what the
// files share is edit-ships-kit.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AVERY, DENVER_RATES, CO, ON, r2, drawn, settle, done, sum, editB2C, hoodie, methodId, cardsOf, card1, inputIn, labelled, buttonIn, type, choose, chargeRow, focusOf, addAnother, addresses, denver } from "../../support/edit-ships-kit.mjs";

const { S, hooks, money } = await import("../../../public/service-center/ui.js");
const { panelRequest, panelMissing } = await import("../../../public/service-center/order.js");
const { addShip, SHIP_MAX } = await import("../../../public/service-center/ship-tos.js");
const { applyFill } = await import("../../../public/service-center/agent-fill.js");
const { lv } = await import("../../../public/service-center/lines-table.js");
const { taxAt } = await import("../../../public/service-center/edit-tax.js");

test('Add another ship-to opens a card', async () => {
  const { demo, d, p } = await editB2C();
  await addresses();
  let els = drawn();
  assert.equal(cardsOf(els).length, 0);
  const add = els.find((e) => e.tagName === 'BUTTON' && e.textContent.includes('Add another ship-to'));
  assert.equal(add?.dataset.key, 'addship');
  assert.equal(focusOf(() => add.listeners.click[0]()), 'ns:g1:from', 'focus goes into the new card');
  els = drawn();
  const [card] = cardsOf(els);
  assert.equal(card.getAttribute('aria-label'), 'Ship-to: New ship-to 1');
  assert.deepEqual(card.all().filter((e) => e.tagName === 'H5').map((e) => e.textContent), ['New ship-to 1']);
  for (const [label, k] of [['Name', 'name'], ['Street', 'street'], ['City', 'city'], ['State', 'state'], ['Postal code', 'postalCode'], ['Country', 'country']]) {
    assert.equal(inputIn(card, label)?.dataset.key, `ns:g1:${k}`, label);
    assert.equal(inputIn(card, label).value, p.f.newShips[0].ship[k], `${label}: as addShip() left it`);
  }
  const saved = labelled(card, 'SELECT', 'Use a saved address'), list = (await demo.route(`/api/cs/addresses/${AVERY}`)).addresses;
  assert.equal(saved.dataset.key, 'ns:g1:from');
  assert.deepEqual(saved.children.map((o) => o.textContent), ['Type an address', ...list.map((a) => `${a.source} · ${a.street}`)]);
  assert.ok(card.textContent.includes('New ship-to 1 needs a name, street, city, postal code and country.'), 'what it still needs');
  assert.ok(card.textContent.includes('Nothing ships here yet.'), 'its table, empty');
  assert.ok(!card.textContent.includes('No lines'), 'none of the order’s lines');

  // While the addresses are read, it says so.
  const addr = S.cust.addr;
  delete S.cust.addr;
  assert.ok(card1().textContent.includes('Reading saved addresses…'));
  S.cust.addr = addr;

  // Up to SHIP_MAX, and Remove takes the card away, focus going on to "+ Add another ship-to".
  for (let i = 1; i < SHIP_MAX; i++) addShip(p, d);
  assert.equal(cardsOf(drawn()).length, SHIP_MAX);
  assert.ok(!drawn().some((e) => e.dataset?.key === 'addship'), `no more than ${SHIP_MAX}`);
  const remove = labelled(cardsOf(drawn())[1], 'BUTTON', 'Remove New ship-to 2');
  assert.equal(remove.textContent, 'Remove');
  assert.equal(focusOf(() => remove.listeners.click[0]()), 'addship');
  assert.ok(drawn().some((e) => e.tagName === 'BUTTON' && e.dataset?.key === 'addship'), '“+ Add another ship-to” is back');
  assert.deepEqual(p.f.newShips.map((s) => s.ref), ['g1', 'g3', 'g4', 'g5']);
  assert.deepEqual(cardsOf(drawn()).map((c) => c.getAttribute('aria-label')), [1, 2, 3, 4].map((n) => `Ship-to: New ship-to ${n}`));
  done();
});

// A B2C Commerce product Salesforce has no product for is offered in a new ship-to's search as in the order's own cards':
// enabled, and a click makes its products (panel-kit.js makeAt).
test('a new ship-to’s product search makes a B2C Commerce product, as the order’s own cards’ does', async () => {
  const { d, p } = await editB2C({ tweak: (x) => { x.store = { ...x.store, type: 'B2CE' }; } });
  const s = addShip(p, d), hit = { productId: null, name: 'Women’s Ridge bib', parentName: 'Women’s Ridge bib', sku: 'NW-5120-XS', price: 229, listPrice: 229, variants: [] };
  for (const where of [d.groups[0].id, s.ref]) {
    Object.assign(p.f, { searchIn: where, pq: 'ridge', presults: [hit] });
    const rows = drawn().filter((e) => e.tagName === 'BUTTON' && /\bpresult\b/.test(e.className));
    assert.equal(rows.length, 1, where);
    assert.deepEqual([/\bunsold\b/.test(rows[0].className), !!rows[0].disabled], [false, false], `${where}: it can be clicked`);
  }
  done();
});

// Without "+ Add another ship-to" (an order with no web store, where only Agentforce adds one), Remove hands focus to the card
// before, else to the screen.
test('Remove on an order with no web store hands focus to the card before', async () => {
  const { d, p } = await editB2C({ tweak: (d) => { d.store = null; } });
  addShip(p, d); addShip(p, d);
  assert.ok(!drawn().some((e) => e.dataset?.key === 'addship'));
  assert.equal(focusOf(() => labelled(cardsOf(drawn())[1], 'BUTTON', 'Remove New ship-to 2').listeners.click[0]()), 'nsh:g1', 'the heading of the card before');
  assert.equal(focusOf(() => labelled(card1(), 'BUTTON', 'Remove New ship-to 1').listeners.click[0]()), `sch:${d.groups.at(-1).id}`, 'the order’s last card’s heading');
  assert.deepEqual(p.f.newShips, []);
  done();
});

test('a saved address fills the card, and the store answers it', async () => {
  const { d, p } = await editB2C();
  await addresses();
  addAnother();
  const s = p.f.newShips[0], spot = S.cust.addr.list.find((a) => a.street === '1600 Glenarm Pl');
  choose(labelled(card1(), 'SELECT', 'Use a saved address'), spot.ref);
  let card = card1();
  assert.deepEqual(['Street', 'City', 'State', 'Postal code', 'Country'].map((k) => inputIn(card, k).value), ['1600 Glenarm Pl', 'Denver', 'CO', '80202', 'US']);
  assert.equal(inputIn(card, 'Name').value, d.groups[0].name, 'the name it had stays');
  assert.equal(s.from, spot.ref);
  assert.equal(labelled(card, 'SELECT', 'Use a saved address').children.find((o) => o.selected)?.textContent, `${spot.source} · ${spot.street}`);

  // "+ Add a product" opens the search in this card.
  buttonIn(card, 'Add a product').listeners.click[0]();
  assert.equal(p.f.searchIn, 'g1');
  assert.ok(card1().all().some((e) => e.tagName === 'INPUT' && e.getAttribute('type') === 'search'), 'the search box is in the card');
  await hoodie(p, d, 'g1');
  assert.ok(card1().textContent.includes('Asking the store about New ship-to 1…'));
  await settle();
  card = card1();
  const method = labelled(card, 'SELECT', 'Delivery method for New ship-to 1');
  assert.ok(method, 'the store’s methods');
  assert.equal(method.dataset.key, 'ns:g1:method');
  assert.ok(method.children.some((o) => o.textContent === 'Ground · ships free'), method.textContent);
  assert.ok(method.children.some((o) => o.textContent === `2-Day Express · ${money(14.99)}`), method.textContent);
  assert.ok(card.textContent.includes('Arrives'), 'when it arrives');
  const added = card.all().find((e) => e.tagName === 'TR' && e.classList.contains('added') && e.textContent.includes('Sun hoodie'));
  assert.ok(added, 'its product’s row');
  assert.ok(added.children[4].textContent.includes('7.71%'), `its tax at Denver’s rates, with them under it: ${added.children[4].textContent}`);

  // Typed over, it's no longer the saved address.
  type(inputIn(card1(), 'Street'), '1601 Glenarm Pl');
  assert.equal(s.from, null);
  assert.equal(labelled(card1(), 'SELECT', 'Use a saved address').children.find((o) => o.selected)?.textContent ?? 'Type an address', 'Type an address');
  // With no name yet, a saved address brings its own.
  type(inputIn(card1(), 'Name'), '');
  choose(labelled(card1(), 'SELECT', 'Use a saved address'), spot.ref);
  assert.deepEqual([s.ship.name, s.ship.street, s.from], [spot.name, spot.street, spot.ref]);
  done();
});

test('a charge of 0 says it ships free; a fee is its charge, with its discount and tax as fields', async () => {
  const { d, p, s } = await denver();
  let row = chargeRow(card1());
  assert.ok(row && row.textContent.includes('Ground') && row.textContent.includes('Ships free'), row?.textContent);
  choose(labelled(card1(), 'SELECT', 'Delivery method for New ship-to 1'), methodId(d, '2-Day Express'));
  assert.equal(s.methodId, methodId(d, '2-Day Express'));
  await settle();
  const card = card1();
  row = chargeRow(card);
  assert.ok(row.textContent.includes('2-Day Express') && row.textContent.includes(money(14.99)), row.textContent);
  const tax = labelled(row, 'INPUT', 'Tax on 2-Day Express');
  assert.equal(tax.dataset.key, 'sn:charge:g1');
  assert.equal(Number(tax.value), 1.15);
  const disc = labelled(row, 'INPUT', 'Discount on delivery to New ship-to 1');
  assert.equal(disc.dataset.key, 'ndc:g1');
  type(disc, '5');
  const b = panelRequest(p, d), charge = b.add.find((x) => x.kind === 'charge');
  assert.deepEqual(charge.adjustments, [{ name: 'Discount', amount: 5 }]);
  row = chargeRow(card1());
  const pays = r2(charge.lineAmount - 5 + sum([].concat(charge.tax)));
  assert.ok(row.children.at(-1).textContent.includes(money(pays)), `They pay: ${row.children.at(-1).textContent}`);
  // The card's subtotal is what its rows send.
  const mine = b.add.filter((x) => x.newGroup === 'g1');
  const subtotal = r2(mine.reduce((t, x) => t + x.lineAmount - (x.adjustments || []).reduce((u, y) => u + y.amount, 0) + sum([].concat(x.tax || [])), 0));
  assert.ok(card1().all().find((e) => e.classList.contains('sc-sub')).textContent.includes(money(subtotal)));
  done();
});

// The method the request sends is the one picked only where the store offers it; otherwise the store's pick, else its
// first. The card shows that one.
test('the card shows the method that’s sent', async () => {
  const { d, p, s } = await denver();
  s.methodId = 'D2Dm00000000099';
  drawn();
  const card = card1(), sel = labelled(card, 'SELECT', 'Delivery method for New ship-to 1');
  assert.equal(sel.children.find((o) => o.selected)?.textContent, 'Ground · ships free');
  assert.ok(chargeRow(card).textContent.includes('Ground') && chargeRow(card).textContent.includes('Ships free'));
  assert.equal(panelRequest(p, d).newGroups[0].methodId, methodId(d, 'Ground'));
  done();
});

test('a method with a fee and no charge product says delivery goes out free', async () => {
  const noProduct = (d) => { for (const m of d.deliveryMethods) m.productId = null; for (const c of d.charges) c.productId = null; };
  const { d, p } = await denver({ tweak: noProduct });
  assert.ok(!card1().textContent.includes('has no charge product'), 'Ground ships free anyway');
  choose(labelled(card1(), 'SELECT', 'Delivery method for New ship-to 1'), methodId(d, '2-Day Express'));
  await settle();
  assert.ok(card1().textContent.includes('The store’s 2-Day Express has no charge product, so delivery here goes out free.'), card1().textContent);
  assert.ok(!panelRequest(p, d).add.some((x) => x.kind === 'charge'), 'and no charge goes');
  const row = chargeRow(card1());
  assert.equal(row.children[2].textContent, 'Ships free', 'its Price is what goes, not the store’s fee');
  assert.ok(!row.textContent.includes(money(14.99)), row.textContent);
  done();
});

// No charge goes there, so no discount on it does: there's no field for one, a discount typed before keeps nothing off, and
// focus in the field goes on to the method.
test('a method with a fee and no charge product has no delivery discount, and focus there goes to the method', async () => {
  const noProduct = (d) => { for (const m of d.deliveryMethods) m.productId = null; for (const c of d.charges) c.productId = null; };
  const { d, p, s } = await denver({ tweak: noProduct });
  s.disc = '20';
  choose(labelled(card1(), 'SELECT', 'Delivery method for New ship-to 1'), methodId(d, '2-Day Express'));
  await settle();
  assert.equal(labelled(chargeRow(card1()), 'INPUT', 'Discount on delivery to New ship-to 1'), undefined, 'no field');
  assert.equal(chargeRow(card1()).children[3].textContent, '—');
  const b = panelRequest(p, d);
  assert.ok(!b.add.some((x) => x.kind === 'charge'));
  assert.equal(panelMissing(p, d, b), null, 'more than the fee, but nothing goes');
  // The field had focus: once drawn, focus is on the method.
  const was = { a: document.activeElement, q: document.querySelector };
  let to = null;
  document.activeElement = { dataset: { key: 'ndc:g1' } };
  try {
    const els = drawn();
    document.querySelector = (sel) => { const k = /^\[data-key="(.+)"\]$/.exec(sel)?.[1]; return k && els.some((e) => e.dataset?.key === k) ? { focus: () => { to ??= k; } } : null; };
    await Promise.resolve();
  } finally { document.activeElement = was.a; document.querySelector = was.q; }
  assert.equal(to, 'ns:g1:method');
  done();
});

test('Move items here lists what can move, and only that', async () => {
  // A bundle stays whole on its ship-to.
  let run = await editB2C({ pick: (d) => d.bundles.some((b) => b.editable) && d.lines.some((l) => l.editable && !l.bundleId) });
  addShip(run.p, run.d);
  let tog = buttonIn(card1(), 'Move items here');
  assert.equal(tog.getAttribute('aria-expanded'), 'false');
  tog.listeners.click[0]();
  tog = buttonIn(card1(), 'Move items here');
  assert.equal(tog.getAttribute('aria-expanded'), 'true');
  const rowsOf = (card) => card.all().find((e) => e.tagName === 'TABLE' && e.classList.contains('sc-move')).all().filter((e) => e.tagName === 'TR' && e.parentNode.tagName === 'TBODY');
  assert.deepEqual(rowsOf(card1()).map((r) => r.children[0].textContent), run.d.lines.filter((l) => l.editable && !l.bundleId).map((l) => l.name), 'no bundle, nor any of its parts');
  done();

  // A line the warehouse has can't change.
  run = await editB2C({ tweak: (d) => { d.lines.find((l) => l.qty === 1).editable = false; } });
  const { d, p, L } = run, locked = d.lines.find((l) => !l.editable), s = addShip(p, d);
  Object.assign(s.ship, CO);
  buttonIn(card1(), 'Move items here').listeners.click[0]();
  const rows = rowsOf(card1());
  assert.deepEqual(rows.map((r) => r.children[0].textContent), d.lines.filter((l) => l.editable).map((l) => l.name));
  assert.ok(!rows.some((r) => r.textContent.includes(locked.name)));
  const row = rows.find((r) => r.children[0].textContent === L.name);
  assert.ok(row.children[1].textContent.includes(d.groups[0].name) && row.children[2].textContent.includes(String(L.qty)), 'where it is, and how many are on it');
  const how = labelled(row, 'INPUT', `How many ${L.name} go to New ship-to 1`);
  type(how, '1');
  assert.equal(s.move[L.id], '1');
  await settle();
  const b = panelRequest(p, d), a = b.add.find((x) => x.newGroup === 'g1');
  assert.equal(b.lines.find((x) => x.id === L.id).quantity, L.qty - 1, 'one fewer on its line');
  assert.deepEqual([a.productId, a.quantity, a.unitPrice, a.tax], [L.productId, 1, L.unitPrice, taxAt(DENVER_RATES, L.unitPrice, 'Sales tax')]);
  assert.equal(panelMissing(p, d, b), null);
  // In the card's own table: where it's from, how many, and its tax as a field.
  const moved = card1().all().find((e) => e.tagName === 'TR' && e.classList.contains('moved'));
  assert.ok(moved.textContent.includes(`From ${d.groups[0].name}`), moved.textContent);
  assert.equal(labelled(moved, 'INPUT', `How many ${L.name} go to New ship-to 1`).dataset.key, `mv:g1:${L.id}`);
  assert.equal(Number(labelled(moved, 'INPUT', `Tax on ${L.name}`).value), sum(a.tax));
  assert.equal(labelled(moved, 'INPUT', `Tax on ${L.name}`).dataset.key, `sn:move:g1:${L.id}`);
  // A line taken to 0 has nothing to move; a search that finds none of what can move says so.
  const tee = d.lines.find((l) => l.editable && l.id !== L.id);
  p.f.qty[tee.id] = '0';
  assert.ok(!rowsOf(card1()).some((r) => r.children[0].textContent === tee.name), `${tee.name}, taken off, isn’t listed`);
  lv().q = 'zzz';
  try { assert.ok(card1().textContent.includes('No line that can move matches “zzz”.'), card1().textContent); } finally { lv().q = ''; }
  // Cleared in "Move items here", the move goes with the tax typed for it: moved again, it takes the store's.
  type(labelled(card1(), 'INPUT', `Tax on ${L.name}`), '0.01');
  assert.equal(p.f.x.storeNew[`move:g1:${L.id}`], '0.01');
  const mvh = () => labelled(rowsOf(card1()).find((r) => r.children[0].textContent === L.name), 'INPUT', `How many ${L.name} go to New ship-to 1`);
  type(mvh(), '');
  assert.equal(s.move[L.id], undefined);
  assert.ok(!(`move:g1:${L.id}` in p.f.x.storeNew), 'its typed tax goes too');
  type(mvh(), '1');
  assert.deepEqual(panelRequest(p, d).add.find((x) => x.newGroup === 'g1').tax, taxAt(DENVER_RATES, L.unitPrice, 'Sales tax'));
  done();
});

test('a ship-to the store won’t deliver to says why in its card', async () => {
  const { d, p } = await editB2C(), s = addShip(p, d);
  Object.assign(s.ship, ON);
  await hoodie(p, d, 'g1');
  await settle();
  const card = card1();
  assert.ok(card.all().some((e) => e.classList.contains('err') && e.textContent.includes('This store doesn’t deliver outside the United States.')), card.textContent);
  assert.equal(labelled(card, 'SELECT', 'Delivery method for New ship-to 1'), undefined, 'no method to pick');
  assert.equal(chargeRow(card), undefined);
  done();
});

test('inside Salesforce without API access the card hands off', async () => {
  const { d, p, ops } = await editB2C(), s = addShip(p, d);
  Object.assign(hooks, { inOrg: true, apiAccess: false });
  try {
    Object.assign(s.ship, CO);
    await hoodie(p, d, 'g1');
    await settle();
    const card = card1();
    assert.ok(buttonIn(card, 'Check again') && card.all().some((e) => e.tagName === 'A' && e.textContent === 'Allow access'), card.textContent);
    assert.equal(buttonIn(card, 'Check again').dataset.key, 'nsc:g1', 'keyed in this card, so a redraw keeps focus on it');
    assert.ok(!ops.some((b) => b.op === 'cart.build'), 'the store is asked nothing');
    assert.equal(panelMissing(p, d, panelRequest(p, d)), 'New ship-to 1 is priced through the store’s checkout, which needs OM Service Console’s API access.');
  } finally { Object.assign(hooks, { inOrg: false, apiAccess: false }); }
  done();
});

// A delivery discount typed on a ship-to that's removed goes with it: one that takes its ref again (a new form, as a fill
// makes, counts from 1 again) starts without the field on a method that ships free.
test('Remove lets go of the delivery discount typed there', async () => {
  const { d, p } = await denver();
  choose(labelled(card1(), 'SELECT', 'Delivery method for New ship-to 1'), methodId(d, '2-Day Express'));
  await settle();
  type(labelled(chargeRow(card1()), 'INPUT', 'Discount on delivery to New ship-to 1'), '5');
  labelled(card1(), 'BUTTON', 'Remove New ship-to 1').listeners.click[0]();
  p.f.shipSeq = 0;
  const s = addShip(p, d);
  assert.equal(s.ref, 'g1');
  Object.assign(s.ship, CO);
  await hoodie(p, d, 'g1');
  await settle();
  assert.equal(p.checkouts.g1.selected, methodId(d, 'Ground'), 'Ground ships free there');
  assert.ok(chargeRow(card1()), 'its charge row says it ships free');
  assert.equal(labelled(chargeRow(card1()), 'INPUT', 'Discount on delivery to New ship-to 1'), undefined, 'no discount field from the ship-to removed');
  done();
});

test('a discount typed on delivery stays a field on a method that ships free, cleared too; Agentforce rings it when it’s above the fee', async () => {
  const { d, p, s } = await denver();
  choose(labelled(card1(), 'SELECT', 'Delivery method for New ship-to 1'), methodId(d, '2-Day Express'));
  await settle();
  const disc = () => labelled(chargeRow(card1()), 'INPUT', 'Discount on delivery to New ship-to 1');
  type(disc(), '5');
  choose(labelled(card1(), 'SELECT', 'Delivery method for New ship-to 1'), methodId(d, 'Ground'));
  await settle();
  assert.equal(disc()?.value, '5', 'on Ground, which ships free');
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'The discount on New ship-to 1’s delivery is more than its fee.');
  p.fillId = 'f1';
  assert.deepEqual(card1().all().filter((e) => e.classList.contains('agent-next')).map((e) => e.dataset.key), ['ndc:g1'], 'the discount, not the method');
  p.fillId = null;
  type(disc(), '');
  assert.equal(s.disc, '');
  assert.ok(disc(), 'cleared, it stays where it was');
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
  done();
});

// In a change Agentforce filled in, what the new ship-to still needs is ringed while it's why Preview is off.
test('in a change Agentforce filled in, the card rings what it still needs', async () => {
  const { d, p } = await editB2C(), s = addShip(p, d);
  p.fillId = 'f1';
  const ringed = () => card1().all().filter((e) => e.classList.contains('agent-next')).map((e) => e.dataset.key);
  assert.deepEqual(ringed(), ['ns:g1:street'], 'its first empty address field: the name is filled in');
  Object.assign(s.ship, CO);
  await hoodie(p, d, 'g1');
  await settle();
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
  assert.deepEqual(ringed(), [], 'nothing once it’s ready');
  p.fillId = null;
  s.ship.city = '';
  assert.deepEqual(ringed(), [], 'only in a change Agentforce filled in');
  done();
});

// Agentforce's step names a new ship-to's items and no address: the card rings where the person types it.
test('a filled ship-to without an address rings its first empty field', async () => {
  const { d, p, L } = await editB2C();
  await addresses();
  applyFill('edit', p.f, { shipTos: [{ lines: [{ item: L.name, quantity: 1 }] }] }, d, null, { addresses: S.cust.addr.list });
  p.fillId = 'f1';
  assert.deepEqual([p.f.newShips[0].move, p.f.newShips[0].ship.street], [{ [L.id]: '1' }, '']);
  const street = inputIn(card1(), 'Street');
  assert.ok(street.classList.contains('agent-next'), street.className);
  assert.ok(!inputIn(card1(), 'Name').classList.contains('agent-next'), 'the name is the order’s ship-to’s');
  done();
});
