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
// A ship-to's checkout (service/ship-checkout.js): one temporary cart in the store, built, priced, checked out at the address,
// read and estimated, then deleted, answering what the store said for that address. Run on the sample org (service/demo.js),
// whose store taxes Colorado at two rates and ships Ground free there, taxes nothing in Oregon, and doesn't deliver outside
// the United States. Every action is recorded as it goes through hooks.j.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

installDom();
const { S, hooks } = await import("../../../public/service-center/ui.js");
const { askShip, askLater, SHIP_WAIT, keptMethod } = await import("../../../public/service-center/ship-checkout.js");
const oobo = await import("../../../public/service-center/oobo.js");
const { holdCart, dropCart, discardCart } = await import("../../../public/service-center/panel-kit.js");
const { createDemo } = await import("../../../public/service-center/demo.js");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DENVER = { name: 'Avery Chen', street: '1600 Glenarm Pl', city: 'Denver', state: 'CO', postalCode: '80202', country: 'US' };
const PORTLAND = { name: 'Avery Chen', street: '1120 NW Couch St', city: 'Portland', state: 'OR', postalCode: '97209', country: 'US' };
const TORONTO = { name: 'Avery Chen', street: '290 Bremner Blvd', city: 'Toronto', state: 'ON', postalCode: 'M5V 3L9', country: 'CA' };
const OUTSIDE = ['This store doesn’t deliver outside the United States.'];

// The first sample order's store and customer, and its first product. `answer(b, org)` can stand in for the org on an action
// (it may throw, or call `org()` for the sample org's answer); `after(b, r)` runs once the org has answered one; `slow` holds
// an action's delay by op. `log` says when each action was sent and answered.
async function setup({ answer = null, after = null, slow = {} } = {}) {
  const demo = createDemo({ latency: false }), ops = [], urls = [], log = [];
  hooks.j = async (url, opts) => {
    const b = opts?.method === 'POST' ? JSON.parse(opts.body) : null;
    if (!b) urls.push(url);
    else { ops.push(b); log.push(`sent ${b.op}`); }
    if (b && slow[b.op]) await wait(slow[b.op]);
    const r = await ((b && answer?.(b, () => demo.route(url, opts))) || demo.route(url, opts));
    if (b) { log.push(`answered ${b.op}`); after?.(b, r); }
    return r;
  };
  hooks.render = () => {};
  const svc = await demo.route('/api/service/customer/DACC00000000001');
  const d = await demo.route(`/api/cs/order/${svc.orders[0].Id}`);
  const at = { storeId: d.store.id, accountId: d.order.AccountId, type: d.store.type };
  return { demo, ops, urls, log, d, at, products: [{ productId: d.lines[0].productId, quantity: d.lines[0].qty }] };
}
const built = (ops) => ops.find((b) => b.op === 'cart.build');
const discards = (ops) => ops.filter((b) => b.op === 'cart.discard').map((b) => b.cartId);

test('New order’s checkout steps live here now, and New order still offers keptMethod', () => {
  assert.equal(oobo.keptMethod, keptMethod);
  assert.equal(SHIP_WAIT, 800);
});

test('a ship-to’s checkout says its methods, fees, rates and arrival, and its cart is gone', async () => {
  let cartId = null;
  const { demo, ops, urls, at, products } = await setup({ after: (b, r) => { if (b.op === 'cart.build') cartId = r.cartId; } });
  assert.equal(at.type, 'B2C');
  const f = await askShip(at, { products, address: DENVER, contact: { lastName: 'Chen', email: 'avery.chen@example.com' }, method: { name: '2-Day Express' } });
  const id = (n) => f.methods.find((m) => m.name === n).id;
  assert.deepEqual(f.methods.map(({ name, fee }) => [name, fee]), [['Ground', 0], ['2-Day Express', 14.99], ['Overnight', 29.99]], 'Colorado ships Ground free');
  assert.deepEqual(Object.keys(f.methods[0]).sort(), ['fee', 'id', 'name']);
  assert.equal(f.selected, id('2-Day Express'), 'the wanted method, sent again where it’s offered');
  assert.deepEqual(f.rates.products[products[0].productId], [0.029, 0.0481], 'two rates on the product');
  assert.deepEqual(f.rates.charge, [0.029, 0.0481], 'and on the shipping charge');
  assert.equal(f.rates.taxed, true);
  assert.deepEqual(f.errors, []);
  assert.deepEqual(Object.keys(f.est).sort(), [id('Ground'), id('2-Day Express')].sort(), 'an arrival for each method the setup offers');
  assert.deepEqual(Object.keys(f.estMissing), [id('Overnight')], 'and why not for the one it doesn’t');
  assert.equal(f.estNote, null);
  assert.deepEqual(ops.map((b) => b.op), ['cart.build', 'cart.price', 'checkout.start', 'checkout.update', 'checkout.update', 'cart.discard']);
  assert.ok(!ops.some((b) => /^checkout\.(pay|place)$/.test(b.op)), 'nothing is paid or placed');
  const [withAddress, withMethod] = ops.filter((b) => b.op === 'checkout.update');
  assert.deepEqual(withAddress.address, DENVER);
  assert.equal(withAddress.contact, undefined, 'a Lightning store takes no contact');
  assert.equal(withMethod.deliveryMethodId, id('2-Day Express'));
  assert.deepEqual(built(ops).lines, products);
  assert.deepEqual(discards(ops), [cartId], 'the cart it built is deleted');
  await assert.rejects(demo.route(`/api/cs/cart/${cartId}`), (e) => e.code === 404);
  assert.ok(urls.some((u) => u.startsWith(`/api/cs/estimates?cart=${cartId}&`)), 'estimates go by cart');
  assert.ok(!urls.some((u) => /Glenarm|80202|Denver/.test(u)), 'no address in a URL');
});

test('a wanted method goes by its Id first: a checkout that names it otherwise still takes it; by name only where no Id matches', async () => {
  // A demo org: a Lightning store's checkout names a method by its CartDeliveryGroupMethod.Name ("UPS 2-Day Delivery" for
  // 2DmB0000000HegAKAS), which the order calls by its OrderDeliveryMethod's ("Order Delivery Method2").
  const view = (selected) => ({ groups: [{ selected, methods: [{ id: 'M1', name: 'UPS Ground' }, { id: 'M2', name: 'UPS 2-Day Delivery' }] }] });
  assert.equal(keptMethod(view('M1'), { id: 'M2', name: 'Order Delivery Method2' }), 'M2');
  assert.equal(keptMethod(view('M2'), { id: 'M2', name: 'Order Delivery Method2' }), null, 'already the one picked');
  assert.equal(keptMethod(view('M1'), { name: 'UPS 2-Day Delivery' }), 'M2', 'by name, as in another checkout');
  assert.equal(keptMethod(view('M1'), { id: 'M9', name: 'UPS 2-Day Delivery' }), 'M2', 'an Id it doesn’t offer: by name');
  assert.equal(keptMethod(view('M1'), { id: 'M9', name: 'Order Delivery Method2' }), null);
  assert.equal(keptMethod({ groups: [{ selected: 'M1', methods: [{ name: 'UPS Ground' }, { id: 'M2', name: 'UPS 2-Day Delivery' }] }] }, { name: 'UPS 2-Day Delivery' }), 'M2', 'no Id wanted matches no method without one');
  // The store's checkout calls each method otherwise than the org does: the one wanted is still sent again, by its Id.
  const renamed = (r) => (r?.groups ? { ...r, groups: r.groups.map((g) => ({ ...g, methods: (g.methods || []).map((m) => ({ ...m, name: `UPS ${m.name}` })) })) } : r);
  const { d, ops, at, products } = await setup({ answer: (b, org) => (/^checkout\./.test(b.op) ? org().then(renamed) : null) }), two = d.deliveryMethods.find((m) => m.name === '2-Day Express');
  const f = await askShip(at, { products, address: DENVER, method: { id: two.id, name: two.name } });
  assert.deepEqual(f.methods.map((m) => m.name), ['UPS Ground', 'UPS 2-Day Express', 'UPS Overnight']);
  assert.equal(f.selected, two.id);
  assert.equal(ops.filter((b) => b.op === 'checkout.update').at(-1).deliveryMethodId, two.id);
});

test('Oregon: methods and fees, no tax', async () => {
  const { ops, at, products } = await setup();
  const f = await askShip(at, { products, address: PORTLAND });
  assert.equal(f.rates.taxed, false);
  assert.deepEqual(f.rates, { products: {}, charge: [], taxed: false });
  assert.deepEqual(f.methods.map((m) => m.fee), [7.99, 14.99, 29.99], 'three methods at their own fees');
  assert.equal(f.selected, f.methods[0].id, 'no method wanted: the store’s own pick');
  assert.deepEqual(ops.map((b) => b.op), ['cart.build', 'cart.price', 'checkout.start', 'checkout.update', 'cart.discard']);
});

test('outside the US: no method, and the store’s own words', async () => {
  const { demo, ops, at, products } = await setup();
  const f = await askShip(at, { products, address: TORONTO, method: { name: 'Ground' } });
  assert.deepEqual(f.methods, []);
  assert.deepEqual(f.errors, OUTSIDE);
  assert.equal(f.selected, null);
  assert.equal(f.rates.taxed, false);
  assert.deepEqual(f.est, {});
  const cartId = built(ops) && discards(ops)[0];
  assert.ok(cartId, 'its cart is deleted');
  await assert.rejects(demo.route(`/api/cs/cart/${cartId}`), (e) => e.code === 404);
});

test('given a cart, it checks that one out and builds none', async () => {
  const { demo, ops, at, products } = await setup();
  const { cartId } = await demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify({ op: 'cart.build', storeId: at.storeId, accountId: at.accountId, lines: products }) });
  const f = await askShip(at, { cartId, products, address: DENVER });
  assert.deepEqual(f.rates.products[products[0].productId], [0.029, 0.0481]);
  assert.deepEqual(ops.map((b) => b.op), ['checkout.start', 'checkout.update', 'cart.discard'], 'no cart.build, no cart.price');
  assert.equal(ops[0].cartId, cartId);
  assert.deepEqual(discards(ops), [cartId], 'the given cart is deleted too');
  await assert.rejects(demo.route(`/api/cs/cart/${cartId}`), (e) => e.code === 404);
});

test('a B2C Commerce store’s checkout carries the customer’s contact', async () => {
  const { ops, at, products } = await setup();
  const contact = { firstName: 'Avery', lastName: 'Chen', email: 'avery.chen@example.com', phone: '' };
  await askShip({ ...at, type: 'B2CE' }, { products, address: DENVER, contact });
  assert.deepEqual(ops.find((b) => b.op === 'checkout.update').contact, contact);
});

test('without API access inside Salesforce it says so', async () => {
  const no = () => { throw Object.assign(new Error('Allow OM Service Console to work as you first.'), { code: 403, authorize: true }); };
  const { demo, ops, at, products } = await setup({ answer: (b) => (b.op === 'checkout.start' ? no() : null) });
  const f = await askShip(at, { products, address: DENVER });
  assert.deepEqual(f, { error: 'Allow OM Service Console to work as you first.', authorize: true });
  assert.deepEqual(ops.map((b) => b.op), ['cart.build', 'cart.price', 'checkout.start', 'cart.discard']);
  await assert.rejects(demo.route(`/api/cs/cart/${discards(ops)[0]}`), (e) => e.code === 404);

  // Any other failure is said in its own words, and the cart still goes.
  const other = await setup();
  const g = await askShip(other.at, { products: other.products, address: { ...DENVER, street: '' } });
  assert.deepEqual(g, { error: 'Street, city and country are required' });
  assert.equal(other.ops.at(-1).op, 'cart.discard');
});

test('a panel closed while its cart is out deletes it and writes nothing', async () => {
  // still() turns false once the cart is built: it stops there, and deletes it.
  let open = true;
  const one = await setup({ after: (b) => { if (b.op === 'cart.build') open = false; } });
  assert.equal(await askShip(one.at, { products: one.products, address: DENVER, still: () => open }), null);
  const cartId = discards(one.ops)[0];
  assert.deepEqual(one.ops.map((b) => b.op), ['cart.build', 'cart.discard']);
  await assert.rejects(one.demo.route(`/api/cs/cart/${cartId}`), (e) => e.code === 404);

  // The panel holds its cart while it's out, so closing it (discardCart) deletes it at once, and only once.
  const p = { kind: 'edit', f: {} };
  const two = await setup({ after: (b) => { if (b.op === 'checkout.start') { discardCart(p, two.d); S.panel = null; } } });
  S.panel = p;
  const f = await askShip(two.at, { products: two.products, address: DENVER, p, still: () => S.panel === p });
  assert.equal(f, null);
  assert.deepEqual(two.ops.map((b) => b.op), ['cart.build', 'cart.price', 'checkout.start', 'cart.discard'], 'stopped at the step that answered, and nothing more sent');
  assert.equal(p.carts.size, 0);
  assert.deepEqual(Object.keys(p).sort(), ['carts', 'dropping', 'f', 'kind'], 'nothing written to the closed panel but its carts');
  assert.deepEqual(p.f, {});
  assert.equal(p.dropping.size, 0, 'the delete has answered');
  await assert.rejects(two.demo.route(`/api/cs/cart/${discards(two.ops)[0]}`), (e) => e.code === 404);
});

test('a panel that lets go of its cart while it stays open (a fill, a submit, Keep prices) gets no answer from it', async () => {
  const p = { kind: 'edit', f: {} };
  S.panel = p;
  const s = await setup({ slow: { 'cart.discard': 30 }, after: (b) => { if (b.op === 'checkout.start') discardCart(p, s.d); } });
  const f = await askShip(s.at, { products: s.products, address: DENVER, p, still: () => S.panel === p });
  assert.equal(f, null, 'no facts and no error from a cart it let go of');
  const cartId = built(s.ops) && discards(s.ops)[0];
  assert.deepEqual(s.ops.map((b) => b.op), ['cart.build', 'cart.price', 'checkout.start', 'cart.discard'], 'nothing more for that cart, and one delete');
  assert.ok(s.log.indexOf('answered cart.discard') > -1, 'it answers once the delete has');
  await assert.rejects(s.demo.route(`/api/cs/cart/${cartId}`), (e) => e.code === 404);
  S.panel = null;
});

test('one cart at a time: the next cart is built only once the last one’s delete has answered', async () => {
  const s = await setup({ slow: { 'cart.discard': 40 } });
  await askShip(s.at, { products: s.products, address: DENVER });
  await askShip(s.at, { products: s.products, address: PORTLAND });
  const builds = s.log.flatMap((x, i) => (x === 'sent cart.build' ? [i] : [])), answered = s.log.indexOf('answered cart.discard');
  assert.equal(builds.length, 2);
  assert.ok(answered > -1 && answered < builds[1], `the second cart.build waits for the first delete: ${s.log.join(', ')}`);

  // And a cart the panel let go of (discardCart) is deleted before the panel's next one is built.
  const p = { kind: 'edit', f: {} };
  S.panel = p;
  const t2 = await setup({ slow: { 'cart.discard': 40 } });
  holdCart(p, 'D0a600000000905'); p.cart = { id: 'D0a600000000906' };
  discardCart(p, t2.d);
  await askShip(t2.at, { products: t2.products, address: DENVER, p });
  const first = t2.log.indexOf('sent cart.build'), drops = t2.log.slice(0, first).filter((x) => x === 'answered cart.discard').length;
  assert.equal(drops, 2, `both of the panel’s carts were deleted before it built another: ${t2.log.join(', ')}`);
  S.panel = null;
});

test('a product the store won’t put in the cart is named, and nothing is quoted without it', async () => {
  const no = (b, org) => (b.op === 'cart.build' ? org().then((r) => ({ ...r, failed: [{ productId: b.lines[0].productId, error: 'This product isn’t sold in this store' }] })) : null);
  const s = await setup({ answer: no });
  const products = [{ ...s.products[0], name: s.d.lines[0].name }];
  const f = await askShip(s.at, { products, address: DENVER });
  assert.deepEqual(f, { error: `The store won’t sell ${s.d.lines[0].name}: This product isn’t sold in this store` });
  assert.deepEqual(s.ops.map((b) => b.op), ['cart.build', 'cart.discard'], 'no pricing, no checkout');
  await assert.rejects(s.demo.route(`/api/cs/cart/${discards(s.ops)[0]}`), (e) => e.code === 404);
});

test('a panel’s carts: held while they’re out, dropped once read, and all of them when it closes', async () => {
  const { ops, d } = await setup();
  const p = { cart: { id: 'D0a600000000901', key: 'k' } };
  holdCart(p, 'D0a600000000902'); holdCart(p, 'D0a600000000903');
  assert.deepEqual([...p.carts], ['D0a600000000902', 'D0a600000000903']);
  dropCart(p, d, 'D0a600000000902');
  assert.deepEqual(discards(ops), ['D0a600000000902']);
  assert.deepEqual([...p.carts], ['D0a600000000903']);
  assert.equal(ops[0].storeId, d.store.id);
  assert.equal(ops[0].accountId, d.order.AccountId);
  let asked = false;
  p.askTimer = setTimeout(() => { asked = true; }, 20);
  discardCart(p, d);
  assert.deepEqual(discards(ops), ['D0a600000000902', 'D0a600000000903', 'D0a600000000901'], 'every held cart, and the price cart');
  assert.equal(p.carts.size, 0);
  assert.equal(p.cart, null);
  await wait(40);
  assert.equal(asked, false, 'nothing is asked once the panel lets go');

  // A price cart already deleted once read isn't deleted again.
  const q = { cart: { id: 'D0a600000000904', gone: true, prices: {} } };
  discardCart(q, d);
  assert.ok(!discards(ops).includes('D0a600000000904'));
  assert.equal(q.cart, null);
});

test('askLater runs once after the changes stop, and again for a change during a run', async () => {
  const p = {};
  S.panel = p;
  let runs = 0;
  const quick = async () => { runs++; };
  askLater(p, quick, 30); askLater(p, quick, 30); askLater(p, quick, 30);
  await wait(10);
  assert.equal(runs, 0, 'not while the changes keep coming');
  await wait(60);
  assert.equal(runs, 1, 'once, after they stop');

  // One run at a time: a change while one runs runs it again once more, when it's done.
  runs = 0;
  const gates = [], slow = () => { runs++; return new Promise((r) => gates.push(r)); };
  askLater(p, slow, 10);
  await wait(30);
  assert.equal(runs, 1);
  assert.equal(p.asking, true);
  askLater(p, slow, 10); await wait(20);
  askLater(p, slow, 10); await wait(20);
  assert.equal(runs, 1, 'not while one runs');
  gates.shift()();
  await wait(5);
  assert.equal(runs, 2, 'the changes made during it run it again, once');
  gates.shift()();
  await wait(5);
  assert.equal(runs, 2);
  assert.equal(p.asking, false);

  // Once the panel lets go of its carts (discardCart: a fill, a submit, Keep prices), nothing more is asked, queued or not.
  runs = 0;
  const { d } = await setup();
  askLater(p, slow, 10); await wait(30);
  askLater(p, slow, 10); await wait(20);
  discardCart(p, d);
  gates.shift()();
  await wait(5);
  assert.equal(runs, 1, 'the queued ask is dropped');
  assert.equal(p.asking, false);
  askLater(p, quick, 10);
  discardCart(p, d);
  await wait(30);
  assert.equal(runs, 1, 'and so is a pending one');

  // Nothing runs once the panel is closed.
  runs = 0;
  askLater(p, quick, 10);
  S.panel = null;
  await wait(30);
  assert.equal(runs, 0);
});

test('a run that throws is said on the panel, leaves no unhandled rejection, and what’s queued still runs', async () => {
  const p = {}, loose = [], onLoose = (e) => loose.push(e);
  S.panel = p;
  process.on('unhandledRejection', onLoose);
  try {
    let fail, ran = 0;
    askLater(p, () => new Promise((_, no) => { fail = () => no(new Error('The store didn’t answer')); }), 10);
    await wait(30);
    askLater(p, async () => { ran++; }, 10);
    await wait(30);
    fail();
    await wait(10);
    assert.equal(ran, 1, 'the queued ask ran');
    assert.equal(p.error, 'The store didn’t answer');
    assert.equal(p.asking, false);
    assert.equal(p.askAgain, null);
    assert.deepEqual(loose, []);
  } finally { process.off('unhandledRejection', onLoose); S.panel = null; }
});
