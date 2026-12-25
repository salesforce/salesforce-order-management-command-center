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
// The money flags (spec section 5), against the sample org: the order page's Money card at the top of its right-hand column
// (what's missing or owed back, the numbers, and the fix), What they paid's rows per card, the Details tab's count, and the
// tags on the customer's list of orders. A failed money read draws no flag, never a wrong one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

const dom = installDom();
const { S, hooks, money } = await import("../../../public/service-center/ui.js");
const { renderWork, loadOrder } = await import("../../../public/service-center/order.js");
const { MONEY_PANELS } = await import("../../../public/service-center/money.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
const { hashOf } = await import("../../../public/service-center/routes.js");

const ACCOUNTS = ['DACC00000000001', 'DACC00000000002', 'DACC00000000003', 'DACC00000000004', 'DACC00000000005', 'DACC00000000006'];
const kinds = (d) => (d.money?.flags || []).map((f) => f.kind);
let went = null;
async function setup() {
  const demo = createDemo({ latency: false });
  hooks.j = (url, opts) => demo.route(url, opts); hooks.render = () => {}; hooks.go = (h) => { went = h; };
  const all = [];
  for (const acc of ACCOUNTS) {
    const svc = await demo.route(`/api/service/customer/${acc}`).catch(() => null);
    for (const o of svc?.orders || []) all.push({ acc, svc, o, d: await demo.route(`/api/cs/order/${o.Id}`) });
  }
  const by = (k) => all.find((x) => kinds(x.d).includes(k));
  return { all, short: by('missing'), over: by('excess'), memo: by('memo'), uncollected: by('uncollected') };
}
// The order page as it reads with no action open.
function page({ acc, svc, d }) {
  S.cust = { id: acc, svc, err: {} }; S.order = { id: d.order.Id, data: d, error: null, view: 'details' }; S.panel = null; went = null;
  const el = dom.root();
  renderWork(el);
  return el;
}
const side = (el) => el.all().find((e) => e.classList.contains('ov-side'));
const moneyCard = (el) => el.all().find((e) => e.tagName === 'SECTION' && e.classList.contains('ov-money')) || null;
const buttons = (el) => el.all().filter((e) => e.tagName === 'BUTTON');
const press = (b) => b.listeners.click[0]();
const done = () => Object.assign(S, { cust: null, order: null, panel: null });

test('a short order’s page leads its right column with Money: what’s missing, and Take the payment', async () => {
  const { short } = await setup();
  const el = page(short), card = moneyCard(el), m = short.d.money;
  assert.ok(card, 'there is a Money card');
  assert.equal(side(el).children[0], card, 'first in the right-hand column');
  assert.equal(card.getAttribute('aria-labelledby'), 'ov-money');
  assert.equal(card.all().find((e) => e.tagName === 'H3').textContent, 'Money');
  assert.match(card.textContent, /Money missing/);
  assert.ok(card.textContent.includes(money(m.missing)), 'the amount');
  assert.ok(card.textContent.includes(`The total is ${money(m.total)}, and the payments on it cover ${money(m.paid + m.held)}.`), card.textContent);
  const [b] = buttons(card);
  assert.equal(b.textContent, 'Take the payment');
  press(b);
  assert.equal(went, hashOf.action(short.acc, short.d.order.Id, 'pay'));
  done();
});

test('charged too much and an open memo read as Refund needed, with Finish a refund', async () => {
  const { over, memo } = await setup();
  for (const x of [over, memo]) {
    const card = moneyCard(page(x)), amount = x.d.money.flags[0].amount;
    assert.ok(card, x.d.order.OrderNumber);
    assert.match(card.textContent, /Refund needed/);
    assert.ok(card.textContent.includes(money(amount)));
    const [b] = buttons(card);
    assert.equal(b.textContent, 'Finish a refund');
    press(b);
    assert.equal(went, hashOf.action(x.acc, x.d.order.Id, 'settle'));
  }
  assert.ok(moneyCard(page(over)).textContent.includes(`The payments on it cover ${money(over.d.money.paid)}, ${money(over.d.money.excess)} more than its total of ${money(over.d.money.total)}.`));
  assert.match(moneyCard(page(memo)).textContent, /open credit memo/);
  done();
});

test('not collected links to its invoice’s Collect the balance', async () => {
  const { uncollected } = await setup();
  const card = moneyCard(page(uncollected)), [inv] = uncollected.d.money.uncollected;
  assert.match(card.textContent, /Money missing/);
  assert.ok(card.textContent.includes(`${money(inv.balance)} billed on ${inv.number} and not charged yet.`), card.textContent);
  const a = card.all().find((e) => e.tagName === 'A');
  assert.equal(a.textContent, 'Collect the balance');
  assert.equal(a.getAttribute('href'), hashOf.record(uncollected.acc, 'Invoice', inv.id, 'collect'));
  assert.equal(buttons(card).length, 0);
  done();
});

test('a refund on its way has no button', async () => {
  const { over } = await setup();
  const d = { ...over.d, money: { ...over.d.money, excess: 0, refunding: true, flags: [{ kind: 'refunding', amount: 15 }] }, can: { ...over.d.can, settle: false } };
  const card = moneyCard(page({ ...over, d }));
  assert.match(card.textContent, /Refund in progress/);
  assert.ok(card.textContent.includes(money(15)));
  assert.equal(buttons(card).length, 0);
  done();
});

test('a short order whose store can’t take a card says to pay through the store, with no button', async () => {
  const { short } = await setup();
  const d = { ...short.d, cards: [], payGateway: false, can: { ...short.d.can, pay: false } };
  const card = moneyCard(page({ ...short, d }));
  assert.match(card.textContent, /Money missing/);
  assert.match(card.textContent, /Ask the customer to pay the difference through the store\./);
  assert.equal(buttons(card).length, 0);
  done();
});

test('the customer’s list tags short and owed orders and nothing else', async () => {
  const { all } = await setup();
  const seen = new Set();
  for (const acc of ACCOUNTS) {
    const x = all.find((y) => y.acc === acc);
    if (!x) continue;
    S.cust = { id: acc, svc: x.svc, err: {} }; S.order = null; S.tab = 'orders'; S.panel = null;
    const el = dom.root();
    renderWork(el);
    for (const o of x.svc.orders) {
      const card = el.all().find((e) => e.tagName === 'BUTTON' && e.classList.contains('ocard') && e.textContent.includes(o.OrderNumber));
      const tags = card.all().filter((e) => e.tagName === 'SPAN' && e.classList.contains('kind') && /Money missing|Refund needed/.test(e.textContent));
      const f = Object.fromEntries((o.money?.flags || []).map((y) => [y.kind, y.amount])), owed = (f.memo || 0) + (f.excess || 0), short = f.missing || f.uncollected;
      const want = [short ? `Money missing · ${money(short)}` : null, owed ? `Refund needed · ${money(owed)}` : null].filter(Boolean);
      assert.deepEqual(tags.map((e) => e.textContent), want, o.OrderNumber);
      if (short) { assert.ok(tags[0].classList.contains('warn')); seen.add('short'); }
      if (owed) { assert.ok(!tags.at(-1).classList.contains('warn')); seen.add('owed'); }
      if (want.length) assert.ok(card.classList.contains('flag'), `${o.OrderNumber} is flagged`);
    }
  }
  assert.deepEqual([...seen].sort(), ['owed', 'short'], 'the sample org has both');
  const tagged = all.filter((x) => x.o.money?.flags.length).map((x) => x.d.order.OrderNumber).sort();
  assert.equal(tagged.length, 4, `only the four sample orders with money to sort out: ${tagged}`);
  done();
});

test('the Details tab counts money', async () => {
  const { short, over } = await setup();
  const count = (x, d = x.d) => {
    const tab = page({ ...x, d }).all().find((e) => e.getAttribute('role') === 'tab' && e.textContent.startsWith('Details'));
    return Number(tab.all().find((e) => e.classList.contains('tab-n'))?.textContent || 0);
  };
  const open = (d) => (d.exceptions?.groups?.filter((g) => g.open).length || 0) + (d.cases?.filter((c) => !c.IsClosed).length || 0);
  assert.equal(count(short), open(short.d) + 1);
  assert.equal(count(over, { ...over.d, money: { ...over.d.money, flags: [{ kind: 'refunding', amount: 15 }] } }), open(over.d), 'a refund on its way isn’t counted');
  done();
});

test('What they paid shows paid, held and still owed', async () => {
  const { short, over } = await setup();
  const paid = (x, d = x.d) => page({ ...x, d }).all().find((e) => e.tagName === 'SECTION' && e.classList.contains('ov-paid')).textContent;
  const label = short.d.money.methods[0].label;
  const s = paid(short);
  assert.ok(s.includes(`Held on ${label}`) && s.includes(money(short.d.money.held)), s);
  assert.ok(s.includes('Still owed') && s.includes(money(short.d.money.missing)), s);
  assert.ok(!s.includes('To refund'));
  const o = paid(over);
  assert.ok(o.includes(`Paid on ${over.d.money.methods[0].label}`) && o.includes(money(over.d.money.paid)), o);
  assert.ok(o.includes('To refund') && o.includes(money(over.d.money.excess)), o);
  assert.ok(!o.includes('Still owed'));
  done();
});

test('a failed money read says so and draws no flags', async () => {
  const { short } = await setup();
  const d = { ...short.d, money: null, moneyFailed: true, can: { ...short.d.can, pay: false } };
  const el = page({ ...short, d }), card = moneyCard(el);
  assert.ok(card, 'the card says so');
  assert.match(card.textContent, /couldn’t be read/);
  assert.doesNotMatch(card.textContent, /Money missing|Refund needed/);
  assert.equal(buttons(card).length, 0);
  assert.doesNotMatch(el.textContent, /Still owed|To refund/);
  const fine = { ...short.d, money: { ...short.d.money, missing: 0, flags: [] }, can: { ...short.d.can, pay: false } };
  assert.equal(moneyCard(page({ ...short, d: fine })), null, 'nothing to sort out: no card');
  done();
});

test('after Finish a refund sends what was charged too much, the order shows it on its way, with no button', async () => {
  const { over } = await setup();
  // Order Management takes minutes to refund it: the order still reads as charged too much when it's read again.
  MONEY_PANELS.settle.after({ submitted: true, amount: 15 }, over.d, { op: 'settle.preview', orderSummaryId: over.d.order.Id, excess: 15, amount: 15 });
  hooks.j = async () => structuredClone(over.d);
  S.cust = { id: over.acc, svc: over.svc, err: {} }; S.panel = null;
  await loadOrder(over.d.order.Id);
  const d = S.order.data;
  assert.deepEqual(d.money.flags, [{ kind: 'refunding', amount: 15 }]);
  assert.equal(d.can.settle, false, 'nothing else to finish on it');
  const card = moneyCard(page({ ...over, d }));
  assert.match(card.textContent, /Refund in progress/);
  assert.equal(buttons(card).length, 0);
  done();
});
