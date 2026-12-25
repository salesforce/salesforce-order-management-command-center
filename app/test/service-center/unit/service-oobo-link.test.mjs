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
// Leaving New order, or starting over, never drops the cart a customer may be paying on: a link that's active, or being made
// right now, keeps its cart; one that has ended, or never was, lets it go.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { S, hooks } = await import("../../../public/service-center/ui.js");
const { closeNew, usesPayNow } = await import("../../../public/service-center/oobo.js");

const ACC = '001000000000007AAA', CART = '0a6000000000001AAA';
function leave(extra) {
  const sent = [];
  Object.assign(hooks, { j: async (url, opts) => { sent.push(JSON.parse(opts.body)); return {}; }, inOrg: false, apiAccess: false, render: () => {}, go: () => {} });
  S.oobo = { acc: ACC, storeId: 'S', cart: { id: CART }, timer: null, ...extra };
  closeNew();
  return sent.filter((b) => b.op === 'cart.discard');
}

test('leaving drops a cart with no link, and keeps one with a link or one being made', () => {
  assert.equal(leave({}).length, 1, 'no link: the cart goes');
  assert.equal(leave({ link: { id: 'L', status: 'Active' } }).length, 0, 'a link: the cart stays');
  assert.equal(leave({ creating: true }).length, 0, 'a link being made: the cart stays until the answer is in');
  assert.equal(leave({ placed: {} }).length, 0, 'placed: nothing to drop');
  assert.equal(S.oobo, null);
});

// The whole screen, in the sample org: choose the link, make it, copy it, disable it and make another, pay it on the stand-in
// page, and start over; with the pieces locked while a link is active.
const { focusIn } = await import("../../support/fake-dom.mjs");
const { dom } = await import("../../support/edit-ships-kit.mjs");
const { counted, until, calls, fast } = await import("../../support/store-asks.mjs");
const { createDemo } = await import("../../../public/service-center/demo.js");
const { openNew, renderNew } = await import("../../../public/service-center/oobo.js");

// New order in the sample org up to Create payment link: the Summit camp kit, a checkout, the link chosen and agreed to.
// `through` stands between the page and the sample org, to hold or lose an answer.
async function upToLink(through = (send) => send) {
  fast(); globalThis.location ??= { href: 'http://localhost/' };
  const demo = createDemo({ latency: false }), root = dom.root(), AVERY = 'DACC00000000001';
  const sent = [];
  hooks.j = counted(through((url, opts) => { if (opts?.body) sent.push(JSON.parse(opts.body)); return demo.route(url, opts); }));
  Object.assign(hooks, { go: () => {}, inOrg: false, apiAccess: false });
  S.cust = { id: AVERY, svc: await demo.route(`/api/service/customer/${AVERY}`), err: {} };
  S.order = null; S.panel = null;
  openNew(AVERY);
  const o = S.oobo;
  hooks.render = () => renderNew(root); focusIn(root);
  const toastEl = document.createElement('div'), find = document.querySelector; // the page's toast, which the fake page lacks
  document.querySelector = (q) => (q === '#toast' ? toastEl : find(q));
  await until(() => o.stores && !calls(), 'the stores');
  hooks.render();
  const all = () => root.all(), btn = (re) => all().find((e) => e.tagName === 'BUTTON' && re.test(e.textContent));
  const byKey = (k) => all().find((e) => e.dataset.key === k);
  const q = byKey('oq'); q.focus(); q.listeners.input[0]({ target: { value: 'kit' } });
  await until(() => o.presults && !calls(), 'the search');
  const hit = all().find((e) => e.tagName === 'BUTTON' && e.className.split(' ').includes('presult') && e.textContent.includes('Summit camp kit'));
  hit.listeners.click[0]();
  await until(() => o.co?.data && o.co.methodId !== undefined && !calls() && !o.running, 'the checkout', 20000);
  hooks.render();
  const radios = all().filter((e) => e.tagName === 'INPUT' && e.getAttribute('name') === 'payhow');
  assert.equal(radios.length, 2, 'card or link');
  radios[1].listeners.change[0]({ target: { checked: true } });
  assert.equal(o.pay, 'link');
  const tick = () => all().find((e) => e.tagName === 'INPUT' && e.getAttribute('type') === 'checkbox' && /works once/.test(e.parentNode.textContent));
  tick().listeners.change[0]({ target: { checked: true } });
  assert.equal(o.confirm, true);
  return { o, root, demo, all, btn, byKey, tick, sent, discards: () => sent.filter((b) => b.op === 'cart.discard') };
}

test('New order: the Pay Now link is made, shown, disabled, made again, paid, and the screen starts over', async () => {
  const { o, all, btn, byKey, tick, demo } = await upToLink();
  btn(/Create payment link/).listeners.click[0]();
  assert.equal(o.creating, true);
  await until(() => o.link, 'the link');
  assert.equal(o.creating, false);
  assert.equal(o.error, null, 'nothing went wrong');
  assert.equal(o.link.status, 'Active');
  assert.ok(byKey('link:url').attributes.value ?? true);
  assert.equal(btn(/Start over/), undefined, 'not while the link is active');
  const locked = () => all().filter((e) => e.tagName === 'FIELDSET' && e.disabled);
  assert.equal(locked().length, 4, 'the products, store, ship-to and delivery sections are locked');
  assert.ok(locked().every((e) => e.parentNode.tagName === 'SECTION'));
  assert.equal(all().filter((e) => e.getAttribute('inert') !== null).length, 0, 'locked, not hidden: what’s held is still read out');
  // Disable it, asking first.
  btn(/Disable/).listeners.click[0]();
  assert.equal(o.askDisable, true);
  hooks.render();
  all().filter((e) => e.tagName === 'BUTTON' && /Disable/.test(e.textContent)).at(-1).listeners.click[0]();
  await until(() => o.link === null, 'the link disabled');
  hooks.render();
  assert.equal(locked().length, 0, 'the sections are open again once the link is gone');
  tick().listeners.change[0]({ target: { checked: true } });
  btn(/Create payment link/).listeners.click[0]();
  await until(() => o.link, 'the second link');
  assert.equal(o.error, null, 'nothing went wrong');
  // The customer pays it on the stand-in page; the screen sees it, then can start over.
  await demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify({ op: 'paylink.demopay', linkId: o.link.id }) });
  await until(() => o.link.status === 'Paid', 'the poll to see the payment', 15000); // the screen asks every 5 seconds
  hooks.render();
  btn(/Start over/).listeners.click[0]();
  assert.notEqual(S.oobo, o);
  closeNew();
});

// The answer to paylink.create held back, or lost, while the agent is still on New order (review of PR 108).
const op = (opts) => (opts?.body ? JSON.parse(opts.body).op : null);
const linksOn = async (demo, o, cart) => (await demo.route(`/api/cs/paylinks/${o.acc}`)).links.filter((l) => l.cartId === cart && l.status === 'Active');

test('while the link is being made, the order is locked: changing the store sends no discard, and the link is for the cart kept', async () => {
  let release; const hold = new Promise((r) => { release = r; });
  const { o, all, btn, demo, discards } = await upToLink((send) => async (url, opts) => { const r = await send(url, opts); if (op(opts) === 'paylink.create') await hold; return r; });
  const cart = o.cart.id, from = o.storeId;
  btn(/Create payment link/).listeners.click[0]();
  hooks.render();
  assert.equal(o.creating, true);
  assert.equal(all().filter((e) => e.tagName === 'FIELDSET' && e.disabled).length, 4, 'the products, store, ship-to and delivery sections are locked at once');
  assert.ok(all().filter((e) => e.getAttribute('name') === 'payhow').every((e) => e.disabled), 'card or link can’t be switched');
  const sel = all().find((e) => e.tagName === 'SELECT' && e.getAttribute('aria-label') === 'Store');
  const other = [...sel.children].map((x) => x.value).find((v) => v !== from);
  assert.ok(other, 'another store to choose');
  sel.listeners.change[0]({ target: { value: other } }); // what a change would do if it got past the lock
  assert.equal(o.storeId, from, 'the store stays');
  assert.equal(o.cart.id, cart);
  release();
  await until(() => o.link, 'the link');
  assert.equal(discards().length, 0, 'the cart was never dropped');
  assert.equal(o.link.cartId, cart);
  assert.equal((await linksOn(demo, o, cart)).length, 1, 'the link is there, on the cart the page shows');
  closeNew();
  assert.equal(discards().length, 0, 'leaving keeps the link’s cart');
});

test('a link made but its answer lost: leaving before the page knows keeps the cart', async () => {
  let reads = 0;
  const { o, btn, demo, discards } = await upToLink((send) => async (url, opts) => {
    if (op(opts) === 'paylink.create') { await send(url, opts); throw new TypeError('Failed to fetch'); }
    if (url.startsWith('/api/cs/paylinks/')) { reads++; throw new TypeError('Failed to fetch'); }
    return send(url, opts);
  });
  const cart = o.cart.id;
  btn(/Create payment link/).listeners.click[0]();
  await until(() => reads >= 1, 'a look at the customer’s links');
  assert.equal(o.creating, true, 'still held: there may be a link');
  assert.equal(o.link, null);
  closeNew();
  assert.equal(discards().length, 0, 'leaving keeps the cart');
  assert.equal((await linksOn(demo, o, cart)).length, 1, 'and the customer can still pay on the link');
});

test('a link made but its answer lost: the customer’s links show it, and the page takes it up', async () => {
  const { o, btn, discards } = await upToLink((send) => async (url, opts) => {
    if (op(opts) === 'paylink.create') { await send(url, opts); throw new TypeError('Failed to fetch'); }
    return send(url, opts);
  });
  const cart = o.cart.id;
  btn(/Create payment link/).listeners.click[0]();
  await until(() => o.link, 'the link, from the customer’s links');
  assert.deepEqual([o.link.cartId, o.link.status, o.creating, o.error], [cart, 'Active', false, null]);
  assert.ok(o.link.url, 'its address, from its own read');
  closeNew();
  assert.equal(discards().length, 0);
});

test('no answer and no link on the cart yet: the order stays held, says so, and leaving or starting over keeps the cart', async () => {
  const { o, all, btn, discards } = await upToLink((send) => async (url, opts) => {
    if (op(opts) === 'paylink.create') throw new TypeError('Failed to fetch');
    return send(url, opts);
  });
  btn(/Create payment link/).listeners.click[0]();
  await until(() => o.linkUnsure, 'the customer’s links read');
  hooks.render();
  assert.deepEqual([o.creating, o.link, o.placing], [true, null, false], 'an empty read isn’t proof: the create may still commit');
  assert.ok(all().some((e) => e.getAttribute('role') === 'alert' && /may already exist/.test(e.textContent)));
  assert.equal(all().filter((e) => e.tagName === 'FIELDSET' && e.disabled).length, 4, 'still locked');
  assert.equal(btn(/Create payment link/), undefined, 'not offered again');
  btn(/Start over/).listeners.click[0]();
  assert.notEqual(S.oobo, o);
  closeNew();
  assert.equal(discards().length, 0, 'the cart is kept for the link that may be on it');
});

test('no answer, an empty read, then the create commits: the page takes the link up', async () => {
  let made = false;
  const { o, btn, demo, discards } = await upToLink((send) => async (url, opts) => {
    if (op(opts) === 'paylink.create') { if (!made) throw new TypeError('Failed to fetch'); }
    return send(url, opts);
  });
  const cart = o.cart.id;
  btn(/Create payment link/).listeners.click[0]();
  await until(() => o.linkUnsure, 'an empty read');
  assert.equal((await linksOn(demo, o, cart)).length, 0);
  made = true; // the org commits it late, as the create the page sent
  await demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify({ op: 'paylink.create', storeId: o.storeId, accountId: o.acc, cartId: cart, checkoutId: o.co.data.checkoutId, expires: o.expires, total: o.co.data.totals.total, currency: 'USD', confirm: true }) });
  await until(() => o.link, 'the link, on the next read', 15000);
  assert.deepEqual([o.link.cartId, o.creating, o.linkUnsure], [cart, false, false]);
  closeNew();
  assert.equal(discards().length, 0);
});

test('a 502 to the create is no answer: the order stays held, and the link is taken up', async () => {
  const { o, btn, discards } = await upToLink((send) => async (url, opts) => {
    if (op(opts) === 'paylink.create') { await send(url, opts); throw Object.assign(new Error('Bad gateway'), { status: 502 }); }
    return send(url, opts);
  });
  btn(/Create payment link/).listeners.click[0]();
  assert.equal(o.creating, true);
  await until(() => o.link, 'the link, from the customer’s links');
  assert.equal(o.error, null, 'not shown as a refusal');
  closeNew();
  assert.equal(discards().length, 0);
});

test('a native Pay Now store uses the link as its only payment option', () => {
  assert.equal(usesPayNow({ payLink: true, payment: false }, 'card'), true);
  assert.equal(usesPayNow({ payLink: true, payment: true }, 'card'), false);
  assert.equal(usesPayNow({ payLink: true, payment: true }, 'link'), true);
  assert.equal(usesPayNow({ payLink: false, payment: false }, 'link'), false);
});
