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
// ---------- when each card's items arrive ----------
// Every card says when its items arrive. The order's own ship-tos ask Order Management's Estimate Delivery Date by order and
// delivery group (GET /api/cs/delivery/<order>?group=&methods=, at the method on the card), so the server reads the address
// and none goes in a URL; what ships there goes as `skus` only once the edit changes it (or another of the order's ship-tos
// would be in the server's list). A new ship-to's comes from its checkout. On the sample org Ground and 2-Day Express have
// an arrival, and the setup's locations don't offer Overnight. What the service-edit-ships*.test.mjs files share is
// edit-ships-kit.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CO, r2, drawn, settle, done, editB2C, hoodie, methodId, card1, labelled, buttonIn, choose, denver, ownCards, ownCard, deliveries, skusOf, stillThere, NO_DATE } from "../../support/edit-ships-kit.mjs";
import { slow, until, answered, idle } from "../../support/store-asks.mjs";

const { hooks } = await import("../../../public/service-center/ui.js");
const { panelRequest } = await import("../../../public/service-center/order.js");
const { addShip, estWanted } = await import("../../../public/service-center/ship-tos.js");
const { orderEstimate } = await import("../../../public/service-center/ship-checkout.js");

test('an existing card shows when its items arrive', async () => {
  const { d, urls } = await editB2C(), g = d.groups[0];
  await settle();
  assert.ok(ownCard().textContent.includes('Arrives'), ownCard().textContent);
  assert.deepEqual(deliveries(urls), [`/api/cs/delivery/${d.order.Id}?group=${g.id}&methods=${g.methodId}`], 'by order and group, at its method, and no skus: nothing changed there');
  await settle();
  assert.equal(deliveries(urls).length, 1, 'nothing changed since: not asked again');
  done();
});

test('a changed quantity asks again for what still ships there', async () => {
  const { d, p, L, urls } = await editB2C(), g = d.groups[0];
  await settle();
  p.f.qty[L.id] = String(L.qty - 1);
  assert.ok(!ownCard().textContent.includes('Arrives'), 'the answer for the quantities before isn’t shown');
  await settle();
  let last = deliveries(urls).at(-1);
  assert.equal(deliveries(urls).length, 2);
  assert.ok(last.startsWith(`/api/cs/delivery/${d.order.Id}?group=${g.id}&methods=${g.methodId}&skus=`), last);
  assert.ok(skusOf(last).split(',').includes(`${L.sku}:${L.qty - 1}`), last);
  assert.deepEqual(skusOf(last).split(',').sort(), stillThere(d, g, (l) => (l.id === L.id ? L.qty - 1 : l.cancelable)), 'and the rest still to ship there');
  assert.ok(ownCard().textContent.includes('Arrives'), ownCard().textContent);

  // What moves to a new ship-to doesn't ship here; a product added here does.
  p.f.qty[L.id] = String(L.qty);
  Object.assign(addShip(p, d).ship, CO);
  p.f.newShips[0].move[L.id] = '1';
  const a = await hoodie(p, d, g.id);
  await settle();
  last = deliveries(urls).at(-1);
  assert.deepEqual(skusOf(last).split(',').sort(), [...stillThere(d, g, (l) => (l.id === L.id ? L.qty - 1 : l.cancelable)), `${a.sku}:1`].sort(), last);
  done();
});

// At the page's own wait, which outlasts the first answer: it comes back before the change is asked about.
test('an answer for the edit before is dropped', () => slow(async () => {
  const { d, p, L, urls } = await editB2C({ slow: { '/api/cs/delivery/': 400 } }), g = d.groups[0];
  drawn();
  await until(() => deliveries(urls).length, 'the arrival');
  assert.equal(p.est[g.id].busy, true, 'being asked');
  p.f.qty[L.id] = String(L.qty - 1);
  drawn();
  await answered();
  assert.equal(deliveries(urls).length, 1, 'the first answer is back');
  assert.ok(p.est[g.id].busy && skusOf(deliveries(urls)[0]) === null, 'and never kept');
  assert.ok(!ownCard().textContent.includes('Arrives'), ownCard().textContent);
  await idle(p);
  drawn();
  assert.equal(deliveries(urls).length, 2);
  assert.ok(!p.est[g.id].busy && p.est[g.id].est, 'the answer for the edit as it is now');
  assert.ok(ownCard().textContent.includes('Arrives'));
  done();
}));

test('a changed address shows no estimate', async () => {
  const { d, p, L, urls } = await editB2C(), g = d.groups[0];
  await settle();
  buttonIn(ownCard(), 'Change address').listeners.click[0]();
  assert.ok(p.f.ships[g.id]);
  await settle();
  let card = ownCard();
  assert.ok(card.textContent.includes('No arrival estimate for a changed address until the change is made.'), card.textContent);
  assert.ok(!card.textContent.includes('Arrives'), 'not the old address’s');
  p.f.qty[L.id] = String(L.qty - 1);
  await settle();
  assert.equal(deliveries(urls).length, 1, 'no new delivery URL is asked');
  // Kept as it is, it's asked for the order's address again.
  buttonIn(ownCard(), 'Keep this address').listeners.click[0]();
  await settle();
  card = ownCard();
  assert.equal(deliveries(urls).length, 2);
  assert.ok(card.textContent.includes('Arrives') && !card.textContent.includes('No arrival estimate'), card.textContent);
  done();
});

test('a method the setup doesn’t offer says why', async () => {
  // A new ship-to's comes from its checkout.
  const { d, urls } = await denver(), g = d.groups[0], night = methodId(d, 'Overnight');
  choose(labelled(card1(), 'SELECT', 'Delivery method for New ship-to 1'), night);
  await settle();
  assert.ok(card1().textContent.includes(NO_DATE), card1().textContent);
  // One of the order's own, asked by order and group at the method on its card.
  choose(ownCard().all().find((e) => e.tagName === 'SELECT' && e.dataset?.key === `method:${g.id}`), night);
  await settle();
  assert.equal(deliveries(urls).at(-1), `/api/cs/delivery/${d.order.Id}?group=${g.id}&methods=${night}`);
  assert.ok(ownCard().textContent.includes(NO_DATE), ownCard().textContent);
  assert.ok(!ownCard().textContent.includes('Arrives'), ownCard().textContent);
  done();
});

test('no address goes in a URL', async () => {
  const { d, p, L, urls } = await denver(), g = d.groups[0];
  buttonIn(ownCard(), 'Change address').listeners.click[0]();
  Object.assign(p.f.ships[g.id], CO);
  p.f.qty[L.id] = String(L.qty - 1);
  await settle();
  buttonIn(ownCard(), 'Keep this address').listeners.click[0]();
  await settle();
  assert.ok(deliveries(urls).length >= 2 && urls.some((u) => u.startsWith('/api/cs/estimates?')), urls.join('\n'));
  for (const u of urls) assert.doesNotMatch(decodeURIComponent(u), /Glenarm|80202|Denver/, u);
  done();
});

// The server's list, with no skus, is everything on the order still to ship: with another ship-to on the order, each card
// sends its own.
test('each of the order’s ship-tos asks for its own items', async () => {
  const BOULDER = { name: 'Sam Rivera', street: '500 Oak St', city: 'Boulder', state: 'CO', postalCode: '80302', country: 'US' };
  const second = (submit, l, d) => {
    const c = d.charges.find((x) => x.productId);
    return submit({ lines: [{ id: l.id, quantity: l.qty - 1, unitPrice: l.unitPrice, lineAmount: r2((l.qty - 1) * l.unitPrice) }],
      newGroups: [{ ref: 'g1', methodId: methodId(d, 'Overnight'), address: BOULDER }],
      add: [{ productId: l.productId, name: l.name, newGroup: 'g1', quantity: 1, unitPrice: l.unitPrice, listPrice: l.unitPrice, lineAmount: l.unitPrice },
        { kind: 'charge', productId: c.productId, name: c.name, newGroup: 'g1', quantity: 1, unitPrice: 5.99, listPrice: 5.99, lineAmount: 5.99 }] });
  };
  const { d, urls } = await editB2C({ before: second }), [g1, g2] = d.groups;
  assert.equal(d.groups.length, 2);
  await settle();
  assert.deepEqual(deliveries(urls).map((u) => [new URLSearchParams(u.split('?')[1]).get('group'), skusOf(u).split(',').sort()]), [[g1.id, stillThere(d, g1)], [g2.id, stillThere(d, g2)]]);
  const [c1, c2] = ownCards();
  assert.ok(c1.textContent.includes('Arrives'), c1.textContent);
  assert.ok(c2.textContent.includes(NO_DATE), 'the second ships Overnight');
  done();
});

test('an estimate sends at most 50 SKUs, and says why when it can’t be had', async () => {
  const { d, urls } = await editB2C(), g = d.groups[0];
  const r = await orderEstimate(d, g.id, g.methodId, Array.from({ length: 60 }, (_, i) => ({ sku: `NW-${1000 + i}`, quantity: 1 })));
  assert.equal(skusOf(urls.at(-1)).split(',').length, 50);
  assert.ok(r.est?.from && r.missing === null && r.note === null, JSON.stringify(r));
  assert.deepEqual(await orderEstimate(d, g.id, methodId(d, 'Overnight')), { est: null, missing: 'None of the setup’s locations offers this method. Assign it to them in Delivery Estimation’s location assignments, then sync the setup.', note: null });
  hooks.j = async () => { throw new Error('Bad input'); };
  assert.deepEqual(await orderEstimate(d, g.id, g.methodId), { est: null, missing: null, note: 'Bad input' });
  done();
});

// With prices kept, the method picked on the card goes; with "Reprice in store", once the ship-to's checkout has answered,
// the one picked where the store offers it, else its own (ship-tos.js groupPick). The arrival is always for the one that goes.
test('the arrival is for the method the change order sends', async () => {
  let express = null;
  const noExpress = (url, r) => (express && r?.groups?.[0]?.methods ? { ...r, groups: [{ ...r.groups[0], methods: r.groups[0].methods.filter((m) => m.id !== express),
    selected: r.groups[0].selected === express ? r.groups[0].methods.find((m) => m.id !== express).id : r.groups[0].selected }] } : r);
  const { d, p, urls } = await editB2C({ reply: noExpress }), g = d.groups[0], asked = () => new URLSearchParams(deliveries(urls).at(-1).split('?')[1]).get('methods');
  express = methodId(d, '2-Day Express');
  assert.equal(g.methodId, methodId(d, 'Ground'));
  p.f.methods[g.id] = express;
  await settle();
  assert.deepEqual(panelRequest(p, d).groups, [{ id: g.id, methodId: express }], 'prices kept: the one picked goes');
  assert.equal(asked(), express);
  drawn().find((e) => e.tagName === 'BUTTON' && e.textContent.trim() === 'Reprice through cart').listeners.click[0]();
  await settle(); await settle();
  assert.ok(ownCard().textContent.includes('The store doesn’t offer 2-Day Express here, so it stays as it is.'), ownCard().textContent);
  assert.deepEqual(panelRequest(p, d).groups, [], 'the store doesn’t offer it: the ship-to keeps its own');
  assert.equal(asked(), g.methodId, 'so its arrival is its own method’s');
  assert.ok(ownCard().textContent.includes('in 2 shipments'), `Ground’s, which ships in two: ${ownCard().textContent}`);
  done();
});

// A SKU the route refuses would fail the whole estimate, and it takes 50 at most: what's left out is said on the card.
test('an arrival says how many items it leaves out', async () => {
  let odd = null;
  const { d, p, L, urls } = await editB2C({ tweak: (d) => { odd = d.lines.find((l) => l.editable && l.qty === 1); odd.sku = `${odd.sku} B/2`; } }), g = d.groups[0];
  await settle();
  assert.ok(ownCard().textContent.includes('Arrives') && !ownCard().textContent.includes('leaves out'), 'nothing changed: the server reads every line itself');
  p.f.qty[L.id] = String(L.qty - 1);
  await settle();
  assert.ok(!decodeURIComponent(deliveries(urls).at(-1)).includes(odd.sku), 'never sent');
  assert.ok(ownCard().textContent.includes('Arrives') && ownCard().textContent.includes('The arrival leaves out 1 item it can’t estimate.'), ownCard().textContent);
  // Past 50: the first 50 go, and the rest are counted with the refused one.
  const extra = Array.from({ length: 55 }, (_, i) => ({ id: `DOIX${String(i).padStart(11, '0')}`, name: `Part ${i}`, sku: `NW-${2000 + i}`, qty: 1, cancelable: 1, editable: false, groupId: g.id }));
  const many = { ...d, lines: [...d.lines, ...extra] }, valid = d.lines.filter((l) => l !== odd && l.sku && l.cancelable > 0).length + extra.length;
  const w = estWanted(p, many, g, (l) => (p.f.qty[l.id] != null ? Number(p.f.qty[l.id]) : l.qty));
  assert.deepEqual([w.skus.length, w.left], [50, valid - 50 + 1]);
  done();
});
