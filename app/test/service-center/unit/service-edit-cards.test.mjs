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
// Edit's lines laid out as New order's (service/edit-view.js): Product, Qty, Price, Discounts, Tax, They pay, every amount a
// field in its row. A line with several tax lines or discounts shows their sum and opens into a row for each; the old Taxes
// and Discounts sections are gone. On the sample orders, taxed at Sales tax 8.25% on the amount after discounts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

const dom = installDom();
const { S, hooks, money, moneyRows } = await import("../../../public/service-center/ui.js");
const { productSearch } = await import("../../../public/service-center/panel-kit.js");
const { renderWork, openPanel, panelRequest, panelMissing, availableActions } = await import("../../../public/service-center/order.js");
const { editTotals } = await import("../../../public/service-center/edit-view.js");
const { canAddMoney } = await import("../../../public/service-center/edit-extras.js");
const { createDemo } = await import("../../../public/service-center/demo.js");

const AVERY = 'DACC00000000001', RATE = 0.0825;
const r2 = (n) => Math.round(n * 100) / 100;
const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const drawn = () => { const el = dom.root(); renderWork(el); return el.all(); };
const labelled = (els, label) => els.find((e) => (e.tagName === 'INPUT' || e.tagName === 'BUTTON') && e.getAttribute('aria-label') === label);
const cellOf = (e) => { let x = e; while (x && x.tagName !== 'TD') x = x.parentNode; return x; };
const rowOf = (e) => { let x = e; while (x && x.tagName !== 'TR') x = x.parentNode; return x; };
const type = (input, v) => input.listeners.input[0]({ target: { value: v } });
const done = () => { S.order = null; S.panel = null; };

// Edit open on the first sample order with a line of 2 and no bundle. `before(submit, line, order)` changes the order first,
// through a submitted change order, and the order is read again; `tweak(d)` changes what was read.
async function editOn({ before = null, tweak = () => {} } = {}) {
  const demo = createDemo({ latency: false });
  hooks.j = (url, opts) => demo.route(url, opts);
  hooks.render = () => {};
  hooks.go = () => {};
  const svc = await demo.route(`/api/service/customer/${AVERY}`);
  S.cust = { id: AVERY, svc, err: {} };
  for (const o of svc.orders) {
    let d = await demo.route(`/api/cs/order/${o.Id}`);
    const two = d.lines.find((x) => x.editable && x.qty > 1 && !x.bundleId);
    if (!availableActions(d).order.includes('edit') || d.bundles.length || !two) continue;
    if (before) {
      await before((b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify({ op: 'change.submit', orderSummaryId: d.order.Id, reason: d.reasons[0], confirm: true, ...b }) }), two, d);
      d = await demo.route(`/api/cs/order/${o.Id}`);
    }
    tweak(d);
    S.order = { id: d.order.Id, data: d, error: null }; S.panel = null; openPanel('edit');
    return { d, p: S.panel, l: d.lines.find((x) => x.id === two.id) };
  }
  throw new Error('no sample order to edit');
}
// Edit open on the first of Avery's sample orders that `pick` takes.
async function editWhere(pick) {
  const demo = createDemo({ latency: false });
  hooks.j = (url, opts) => demo.route(url, opts);
  hooks.render = () => {};
  hooks.go = () => {};
  const svc = await demo.route(`/api/service/customer/${AVERY}`);
  S.cust = { id: AVERY, svc, err: {} };
  for (const o of svc.orders) {
    const d = await demo.route(`/api/cs/order/${o.Id}`);
    if (!availableActions(d).order.includes('edit') || !pick(d)) continue;
    S.order = { id: d.order.Id, data: d, error: null }; S.panel = null; openPanel('edit');
    return { d, p: S.panel };
  }
  throw new Error('no sample order to edit');
}
async function addHoodie(p, d) {
  productSearch(p, d, 'hoodie');
  await wait();
  drawn().find((e) => e.className.split(' ').includes('presult') && e.textContent.includes('Sun hoodie')).listeners.click[0]();
}
const cityTax = (submit, l) => submit({ newTaxes: [{ lineId: l.id, name: 'City tax', rate: 1, amount: r2(l.lineAmount * 0.01) }] });

test('Edit’s columns are New order’s', async () => {
  await editOn();
  const table = drawn().find((e) => e.tagName === 'TABLE' && e.classList.contains('lines'));
  assert.deepEqual(table.all().filter((e) => e.tagName === 'TH').map((e) => e.textContent), ['Product', 'Qty', 'Price', 'Discounts', 'Tax', 'They pay']);
  done();
});

test('the tax follows in its row', async () => {
  const { p, l } = await editOn(), tl = l.taxLines[0];
  p.f.qty[l.id] = String(l.qty - 1);
  const els = drawn(), input = labelled(els, `Tax on ${l.name}`), now = r2(l.unitPrice * (l.qty - 1) * RATE);
  assert.equal(Number(input.value), now, 'the followed amount');
  const cell = cellOf(input).textContent;
  assert.ok(cell.includes('8.25%'), `its rate under it: ${cell}`);
  assert.ok(cell.includes(`was ${money(tl.amount)}`), `what it was: ${cell}`);
  const pays = cellOf(input).parentNode.children.at(-1).textContent;
  assert.ok(pays.includes(money(r2(l.unitPrice * (l.qty - 1) + now))) && pays.includes(`was ${money(r2(l.lineAmount + tl.amount))}`), `They pay, with what it was: ${pays}`);
  done();
});

test('several tax lines open into rows', async () => {
  const { d, p, l } = await editOn({ before: cityTax });
  assert.equal(l.taxLines.length, 2, 'the line has a City tax too');
  const [sales, city] = l.taxLines, toggle = (els) => els.find((e) => e.tagName === 'BUTTON' && e.textContent.includes('2 tax lines'));
  let els = drawn();
  assert.equal(toggle(els)?.getAttribute('aria-expanded'), 'false', 'its Tax cell says how many, closed');
  assert.equal(toggle(els).getAttribute('aria-label'), `2 tax lines on ${l.name}`, 'the toggle names its line');
  assert.equal(Number(labelled(els, `Tax on ${l.name}`).value), r2(sales.amount + city.amount), 'their sum is a field');
  assert.ok(cellOf(labelled(els, `Tax on ${l.name}`)).textContent.includes('9.25%'), 'the line’s rate: both of them');
  assert.ok(!labelled(els, `Rate of Sales tax on ${l.name}`));
  toggle(els).listeners.click[0]();
  els = drawn();
  assert.equal(toggle(els).getAttribute('aria-expanded'), 'true');
  assert.equal(labelled(els, `Rate of Sales tax on ${l.name}`).value, '8.25');
  assert.equal(labelled(els, `Rate of City tax on ${l.name}`).value, '1');
  assert.equal(Number(labelled(els, `Amount of City tax on ${l.name}`).value), city.amount);

  // The sum typed on the line is spread over its tax lines, by their amounts; a tax line typed on its own wins over it.
  type(labelled(els, `Tax on ${l.name}`), String(r2(2 * (sales.amount + city.amount))));
  assert.deepEqual(panelRequest(p, d).taxes, [{ id: sales.id, amount: r2(2 * sales.amount) }, { id: city.id, amount: r2(2 * city.amount) }]);
  type(labelled(drawn(), `Amount of City tax on ${l.name}`), '1');
  assert.deepEqual(panelRequest(p, d).taxes, [{ id: sales.id, amount: r2(2 * (sales.amount + city.amount) - 1) }, { id: city.id, amount: 1 }]);

  // A rate typed on its own takes the amount with it, at that rate on what the tax line is on.
  p.f.x.taxSum = {}; p.f.x.tax = {};
  type(labelled(drawn(), `Rate of City tax on ${l.name}`), '2');
  assert.deepEqual(panelRequest(p, d).taxes, [{ id: city.id, amount: r2(l.lineAmount * 0.02), rate: 2 }]);
  assert.equal(Number(labelled(drawn(), `Amount of City tax on ${l.name}`).value), r2(l.lineAmount * 0.02), 'the amount field shows it');
  done();
});

// What the row's sum field shows is what goes for its tax lines; a sum they can't come to is refused before Preview, and its
// row says what they come to.
test('a sum its tax lines can’t come to is refused, and its row says what they come to', async () => {
  const { d, p, l } = await editOn({ before: cityTax }), [sales, city] = l.taxLines, label = `Tax on ${l.name}`;
  p.f.reason = d.reasons[0];
  const sent = () => { const b = panelRequest(p, d); return r2(l.taxLines.reduce((s, tl) => s + (b.taxes?.find((x) => x.id === tl.id)?.amount ?? tl.amount), 0)); };
  const shown = () => Number(labelled(drawn(), label).value), missing = () => panelMissing(p, d, panelRequest(p, d));
  labelled(drawn(), `2 tax lines on ${l.name}`).listeners.click[0]();
  type(labelled(drawn(), label), '5');
  assert.deepEqual([shown(), sent(), missing()], [5, 5, null]);
  type(labelled(drawn(), `Amount of Sales tax on ${l.name}`), '3');
  assert.deepEqual([shown(), sent(), missing()], [5, 5, null], 'City takes the rest');
  type(labelled(drawn(), `Amount of City tax on ${l.name}`), '1');
  assert.equal(shown(), 5);
  assert.equal(sent(), 4, 'both typed on their own: they come to 4');
  assert.equal(missing(), `The tax lines on ${l.name} come to $4.00, not the $5.00 typed for them: change the sum or a tax line.`);
  assert.ok(cellOf(labelled(drawn(), label)).textContent.includes('Its tax lines come to $4.00.'), 'its row says so');
  type(labelled(drawn(), label), '4');
  assert.deepEqual([shown(), sent(), missing()], [4, 4, null], 'a sum they come to holds');

  p.f.x.tax = {}; p.f.x.taxSum = {};
  type(labelled(drawn(), `Amount of City tax on ${l.name}`), '4');
  type(labelled(drawn(), label), '2');
  assert.equal(sent(), r2(sales.amount + 4), 'below City’s own, the sum holds nothing back: Sales stays as it is');
  assert.equal(missing(), `The tax lines on ${l.name} come to ${money(r2(sales.amount + 4))}, not the $2.00 typed for them: change the sum or a tax line.`);
  assert.ok(city);
  done();
});

// A cleared field goes as if nothing were typed: its placeholder is what goes.
test('a cleared tax field shows what goes for it', async () => {
  const { d, p, l } = await editOn(), tl = l.taxLines[0], label = `Tax on ${l.name}`;
  p.f.qty[l.id] = String(l.qty - 1);
  type(labelled(drawn(), label), '');
  const input = labelled(drawn(), label), b = panelRequest(p, d);
  assert.equal(input.value, '');
  assert.equal(Number(input.getAttribute('placeholder')), b.taxes.find((x) => x.id === tl.id).amount);
  assert.equal(b.taxes.find((x) => x.id === tl.id).amount, r2(l.unitPrice * (l.qty - 1) * RATE));
  await addHoodie(p, d);
  const a = p.f.add[0];
  type(labelled(drawn(), `Tax on ${a.name}`), '');
  assert.equal(Number(labelled(drawn(), `Tax on ${a.name}`).getAttribute('placeholder')), panelRequest(p, d).add[0].tax.amount);
  done();

  const two = await editOn({ before: cityTax });
  two.p.f.qty[two.l.id] = String(two.l.qty - 1);
  type(labelled(drawn(), `Tax on ${two.l.name}`), '');
  const sum = labelled(drawn(), `Tax on ${two.l.name}`), sb = panelRequest(two.p, two.d);
  assert.equal(Number(sum.getAttribute('placeholder')), r2(two.l.taxLines.reduce((s, x) => s + (sb.taxes.find((y) => y.id === x.id)?.amount ?? x.amount), 0)), 'the sum’s too');
  done();
});

test('the old sections are gone', async () => {
  await editOn();
  const els = drawn(), tog = (text) => els.find((e) => e.tagName === 'BUTTON' && e.classList.contains('ex-tog') && e.textContent.startsWith(text));
  assert.equal(tog('Taxes'), undefined);
  assert.equal(tog('Discounts'), undefined);
  assert.equal(tog('Ship some elsewhere'), undefined, 'new ship-tos take its place (service-edit-ships.test.mjs)');
  done();
});

const goodwill = (submit, l) => submit({ newAdjustments: [{ lineId: l.id, name: 'Goodwill', amount: 2 }] });
test('a discount in the row', async () => {
  const { d, p, l } = await editOn({ before: goodwill });
  assert.equal(l.adjustments.length, 1);
  const input = labelled(drawn(), `Discount on ${l.name}`);
  assert.equal(Number(input.value), 2);
  type(input, '3');
  assert.deepEqual(panelRequest(p, d).adjustments, [{ id: l.adjustments[0].id, amount: 3 }]);
  assert.ok(cellOf(labelled(drawn(), `Discount on ${l.name}`)).textContent.includes(`was ${money(2)}`));
  // Cleared, the discount stays as it is, which its placeholder says.
  type(labelled(drawn(), `Discount on ${l.name}`), '');
  const cleared = labelled(drawn(), `Discount on ${l.name}`);
  assert.deepEqual([cleared.value, cleared.getAttribute('placeholder'), panelRequest(p, d).adjustments], ['', '2.00', undefined]);
  done();
});

// As Adjust refuses a discount above its line: its They pay and its tax would go below 0. A line taken off isn't refused.
test('a discount above its line is refused, and its tax goes no lower than 0', async () => {
  const { d, p, l } = await editOn({ before: goodwill }), tl = l.taxLines[0];
  p.f.reason = d.reasons[0];
  type(labelled(drawn(), `Discount on ${l.name}`), String(l.lineAmount + 5));
  const b = panelRequest(p, d);
  assert.equal(panelMissing(p, d, b), `The discount on ${l.name} is more than its ${money(l.lineAmount)}.`);
  assert.equal(b.taxes.find((x) => x.id === tl.id).amount, 0, 'its tax goes to 0, not below');
  const els = drawn(), pays = cellOf(labelled(els, `Tax on ${l.name}`)).parentNode.children.at(-1).textContent;
  assert.ok(!pays.includes('-'), `They pay stays at 0 or more: ${pays}`);
  p.f.qty[l.id] = '1';
  assert.match(panelMissing(p, d, panelRequest(p, d)), /The discount on .* is more than its/, 'at the lower quantity too');
  p.f.qty[l.id] = '0';
  type(labelled(drawn(), `Discount on ${l.name}`), '');
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null, 'taken off, with its discount as it was');
  done();
});

test('a new discount and a new tax line open in rows under their line', async () => {
  const { d, p, l } = await editOn();
  labelled(drawn(), `Add a discount to ${l.name}`).listeners.click[0]();
  let els = drawn();
  type(labelled(els, `Name of the new discount on ${l.name}`), 'Goodwill');
  type(labelled(drawn(), `Amount off ${l.name}`), '4');
  type(labelled(drawn(), `Note on the new discount on ${l.name}`), 'Late');
  assert.deepEqual(panelRequest(p, d).newAdjustments, [{ lineId: l.id, name: 'Goodwill', amount: 4, note: 'Late' }]);
  labelled(drawn(), `Add a tax line to ${l.name}`).listeners.click[0]();
  type(labelled(drawn(), `Name of the new tax on ${l.name}`), 'City tax');
  type(labelled(drawn(), `Amount of the new tax on ${l.name}`), '0.5');
  assert.deepEqual(panelRequest(p, d).newTaxes, [{ lineId: l.id, name: 'City tax', amount: 0.5 }]);
  els = drawn();
  assert.ok(els.some((e) => e.tagName === 'TR' && e.classList.contains('esub') && e.textContent.includes('Rate')), 'the new tax’s row');
  labelled(els, 'Remove this tax line').listeners.click[0]();
  assert.equal(panelRequest(p, d).newTaxes, undefined);
  done();
});

test('the delivery charge has its own Discounts and Tax cells', async () => {
  const { d, p } = await editOn(), c = d.charges.find((x) => x.editable);
  const els = drawn(), tax = labelled(els, `Tax on ${c.name}`);
  assert.equal(Number(tax.value), c.taxLines[0].amount);
  assert.ok(labelled(els, `Price of ${c.name}`), 'its price field stays');
  labelled(els, `Add a discount to ${c.name}`).listeners.click[0]();
  type(labelled(drawn(), `Name of the new discount on ${c.name}`), 'Goodwill');
  type(labelled(drawn(), `Amount off ${c.name}`), '1');
  const b = panelRequest(p, d);
  assert.deepEqual(b.newAdjustments, [{ lineId: c.id, name: 'Goodwill', amount: 1 }]);
  assert.equal(Number(labelled(drawn(), `Tax on ${c.name}`).value), r2((c.lineAmount - 1) * RATE), 'its tax follows its discount, in its row');
  done();
});

// A line a warehouse has can't change: Order Management refuses a tax line update on a line on a fulfillment order (probe 3),
// and one refused part fails the whole Preview. Its row and its delivery charge's show their tax and rate as text, with no
// field and no "+ Add a tax", and nothing typed for them goes.
test('a line the warehouse has shows its tax as text, with nothing to type or add', async () => {
  const lockedLine = (d) => d.lines.find((x) => !x.editable && !x.bundleId && x.taxLines.length);
  const { d, p } = await editWhere((d) => !!lockedLine(d)), l = lockedLine(d), c = d.charges.find((x) => !x.editable && x.taxLines.length);
  assert.ok(c, 'and its delivery charge, which the warehouse has too');
  const els = drawn(), x = p.f.x;
  for (const y of [l, c]) {
    const tl = y.taxLines[0], row = els.find((e) => e.tagName === 'TR' && e.classList.contains('locked') && e.children[0].textContent.includes(y.name));
    assert.ok(row, `${y.name}: its row`);
    assert.ok(!els.some((e) => e.tagName === 'INPUT' && e.getAttribute('aria-label') === `Tax on ${y.name}`), `${y.name}: no tax field`);
    assert.ok(!els.some((e) => e.tagName === 'BUTTON' && e.getAttribute('aria-label') === `Add a tax line to ${y.name}`), `${y.name}: no “+ Add a tax”`);
    const tax = row.children[4];
    assert.ok(!tax.all().some((e) => e.tagName === 'INPUT'), `${y.name}: nothing to type in its Tax cell`);
    assert.ok(tax.textContent.includes(money(tl.amount)) && tax.textContent.includes('8.25%'), `${y.name}: its tax and rate as text: ${tax.textContent}`);
    assert.equal(canAddMoney(d, y, 'tax'), false);
    x.tax[tl.id] = '0'; x.rate[tl.id] = '5'; x.taxSum[y.id] = '0';
    x.newTax.push({ lineId: y.id, name: 'City tax', rate: '', amount: '1' });
  }
  const b = panelRequest(p, d);
  assert.deepEqual([b.taxes, b.newTaxes], [undefined, undefined], 'what’s typed for them goes nowhere');
  // With two tax lines, it opens into a row for each, as text too.
  l.taxLines = [...l.taxLines, { ...l.taxLines[0], id: 'DTX000000000999', name: 'City tax', rate: 1, amount: r2(l.lineAmount * 0.01) }];
  drawn().find((e) => e.tagName === 'BUTTON' && e.getAttribute('aria-label')?.includes(l.name) && e.textContent.includes('2 tax lines')).listeners.click[0]();
  const subs = drawn().filter((e) => e.tagName === 'TR' && e.classList.contains('esub'));
  assert.equal(subs.length, 2);
  assert.ok(subs.every((r) => !r.all().some((e) => e.tagName === 'INPUT')), 'nothing to type in them');
  assert.ok(subs[1].textContent.includes('City tax') && subs[1].textContent.includes(money(r2(l.lineAmount * 0.01))) && subs[1].textContent.includes('1%'), subs[1].textContent);
  done();
});

test('an added product’s tax is a field in its row; with no rate the other lines share, a note asks for it', async () => {
  let { d, p } = await editOn();
  await addHoodie(p, d);
  const a = p.f.add[0], input = labelled(drawn(), `Tax on ${a.name}`);
  assert.equal(Number(input.value), r2(a.unitPrice * RATE));
  assert.ok(cellOf(input).textContent.includes('8.25%'));
  type(input, '5');
  assert.equal(panelRequest(p, d).add[0].tax.amount, 5);
  done();

  ({ d, p } = await editOn({ tweak: (d) => { const l = d.lines.find((x) => x.taxLines.length); l.taxLines = [{ ...l.taxLines[0], rate: null, amount: r2(l.taxLines[0].amount * 2) }]; } }));
  await addHoodie(p, d);
  const els = drawn(), none = labelled(els, `Tax on ${p.f.add[0].name}`);
  assert.equal(none.value, '', 'nothing follows');
  assert.ok(rowOf(none).textContent.includes('No rate the other lines share here: type the tax.'));
  assert.equal(panelRequest(p, d).add[0].tax, undefined);
  done();
});

// ---------- a card for each ship-to ----------
// One of the line goes to a second ship-to with its own delivery charge, through a submitted change order (as Ship elsewhere
// sends it), so the order has two delivery groups.
const SAM = { name: 'Sam Rivera', street: '500 Oak St', city: 'Denver', state: 'CO', postalCode: '80202', country: 'US' };
const secondShipTo = (submit, l, d) => {
  const c = d.charges.find((x) => x.productId);
  return submit({ lines: [{ id: l.id, quantity: l.qty - 1, unitPrice: l.unitPrice, lineAmount: r2((l.qty - 1) * l.unitPrice) }],
    newGroups: [{ ref: 'g1', methodId: d.deliveryMethods.at(-1).id, address: SAM }],
    add: [{ productId: l.productId, name: l.name, newGroup: 'g1', quantity: 1, unitPrice: l.unitPrice, listPrice: l.unitPrice, lineAmount: l.unitPrice },
      { kind: 'charge', productId: c.productId, name: c.name, newGroup: 'g1', quantity: 1, unitPrice: 5.99, listPrice: 5.99, lineAmount: 5.99 }] });
};
const cards = (els) => els.filter((e) => e.tagName === 'SECTION' && e.classList.contains('shipcard'));
const keyed = (el, key) => el.all().find((e) => e.dataset?.key === key);
const button = (el, text) => el.all().find((e) => e.tagName === 'BUTTON' && e.textContent.includes(text));
const qtyKeys = (card) => card.all().filter((e) => e.tagName === 'INPUT' && e.dataset?.key?.startsWith('q:')).map((e) => e.dataset.key.slice(2));
const lastRow = (card) => card.all().find((e) => e.tagName === 'TBODY').children.at(-1);

test('a card for each ship-to', async () => {
  const { d } = await editOn({ before: secondShipTo }), [g1, g2] = d.groups;
  assert.equal(d.groups.length, 2, 'the order ships to two addresses');
  const els = drawn(), cs = cards(els);
  assert.deepEqual(els.filter((e) => e.tagName === 'H5').map((e) => e.textContent), [g1.name, SAM.name]);
  assert.deepEqual(cs.map((c) => c.getAttribute('aria-label')), [`Ship-to: ${g1.name}`, `Ship-to: ${SAM.name}`]);
  assert.ok(cs[1].textContent.includes('500 Oak St') && cs[1].textContent.includes('Denver'), 'its address');
  for (const [c, g] of [[cs[0], g1], [cs[1], g2]]) {
    const mine = d.lines.filter((l) => l.editable && (l.groupId ?? g1.id) === g.id).map((l) => l.id);
    assert.ok(mine.length > 0);
    assert.deepEqual(qtyKeys(c), mine, `only ${g.name}’s lines`);
    const charge = d.charges.find((x) => x.groupId === g.id), last = lastRow(c);
    assert.ok(last.classList.contains('charge') && last.textContent.includes(charge.name), `${g.name}’s delivery charge is its last row`);
    const all = c.all(), add = button(c, 'Add a product');
    assert.ok(add && all.indexOf(add) > all.indexOf(last), '“+ Add a product” under it');
    assert.ok(c.textContent.includes('Subtotal'));
  }
  assert.ok(lastRow(cs[1]).textContent.includes(money(5.99)), 'the second ship-to’s own charge');
  done();
});

test('each card changes its own ship-to', async () => {
  const { d, p } = await editOn({ before: secondShipTo }), [g1, g2] = d.groups, other = d.deliveryMethods.find((m) => m.id !== g2.methodId);
  p.f.reason = d.reasons[0];
  const method = keyed(cards(drawn())[1], `method:${g2.id}`);
  assert.equal(method.tagName, 'SELECT');
  method.listeners.change[0]({ target: { value: other.id } });
  assert.deepEqual(p.f.methods, { [g2.id]: other.id });
  assert.deepEqual(panelRequest(p, d).groups, [{ id: g2.id, methodId: other.id }], 'one entry, for that ship-to');

  // Its address: Change opens its fields, filled in with what it is now.
  button(cards(drawn())[1], 'Change address').listeners.click[0]();
  assert.deepEqual(Object.keys(p.f.ships), [g2.id]);
  type(keyed(cards(drawn())[1], `ship:${g2.id}:street`), '9 Elm St');
  assert.deepEqual(panelRequest(p, d).groups, [{ id: g2.id, address: { ...SAM, street: '9 Elm St' }, methodId: other.id }]);
  assert.equal(keyed(cards(drawn())[0], `ship:${g1.id}:street`), undefined, 'the other card’s address stays closed');
  type(keyed(cards(drawn())[1], `ship:${g2.id}:city`), '');
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'The new ship-to needs a street, city and country.');
  button(cards(drawn())[1], 'Keep this address').listeners.click[0]();
  assert.deepEqual(panelRequest(p, d).groups, [{ id: g2.id, methodId: other.id }]);
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
  done();
});

test('a product added in a card goes to its ship-to', async () => {
  const { d, p } = await editOn({ before: secondShipTo }), g2 = d.groups[1];
  button(cards(drawn())[1], 'Add a product').listeners.click[0]();
  assert.equal(p.f.searchIn, g2.id);
  productSearch(p, d, 'hoodie');
  await wait();
  let [c1, c2] = cards(drawn());
  const hit = (c) => c.all().find((e) => e.className.split(' ').includes('presult') && e.textContent.includes('Sun hoodie'));
  assert.ok(!hit(c1), 'the search is in the second card only');
  hit(c2).listeners.click[0]();
  assert.equal(panelRequest(p, d).add[0].groupId, g2.id);
  [c1, c2] = cards(drawn());
  const added = (c) => c.all().some((e) => e.tagName === 'TR' && e.classList.contains('added'));
  assert.deepEqual([added(c1), added(c2)], [false, true], 'its row is in that card');
  done();
});

test('a preview whose tax didn’t move says where to type it', () => {
  const row = moneyRows('edit', { grandTotal: 10, tax: 0, excess: 0, required: 0 }, 100).find((r) => r[2] === 'tax');
  assert.equal(row[1].textContent, 'Unchanged: a change order keeps the tax lines as they are. To change one, type a line’s tax in its row.');
});

test('the totals add up', async () => {
  const { d, p, l } = await editOn(), grand = Number(d.order.GrandTotalAmount);
  const fig = () => Object.fromEntries(editTotals(d, p, panelRequest(p, d)).map(([k, v]) => [k, v]));
  const totals = () => drawn().find((e) => e.classList.contains('etotals')).textContent;
  assert.deepEqual(editTotals(d, p, panelRequest(p, d)).map(([k]) => k), ['Products', 'Discounts', 'Shipping', 'Tax', 'Total']);
  assert.ok(Math.abs(fig().Total - grand) < 0.01, `nothing changed: the order’s total (${fig().Total} against ${grand})`);
  assert.ok(totals().includes('No change to the total'));
  p.f.qty[l.id] = String(l.qty - 1);
  const x = fig();
  assert.ok(Math.abs(x.Products - x.Discounts + x.Shipping + x.Tax - x.Total) < 0.01, JSON.stringify(x));
  assert.ok(Math.abs(x.Total - (grand - l.unitPrice * (1 + RATE))) < 0.02, 'one fewer, with its tax');
  const text = totals();
  assert.ok(text.includes(`About ${money(r2(grand - x.Total))} less`), text);
  assert.ok(text.includes(`was ${money(grand)}`), 'the total, with what it was');
  assert.ok(text.includes('Preview gives Order Management’s figure.'));
  done();
});
