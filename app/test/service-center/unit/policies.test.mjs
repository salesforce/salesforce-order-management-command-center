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
// The order policies (org/policies): the read in om-core.js against the fake org, which store gets which policy, and what
// each policy says about a return, a cancel or a discount, as OM Service Console's panels ask before a preview.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from "../../support/source-view.mjs";
import { fakeOrg } from "../../support/fake-org.mjs";
import { policyFor, policyCheck, policyRule, deliveriesOf, discountedSince, createCore, POLICY_KINDS, POLICY_FIELDS } from "../../../public/composition/om-core.js";
import { createActions } from "../../../public/service-center/actions/om-actions.js";
import { createDemo } from "../../../public/service-center/demo.js";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(15 - p.length, '0') + 'AAA'; // the last three characters are only the case check
const WS1 = id18('0ZE', 1), WS2 = id18('0ZE', 2), R30 = id18('a01', 1), R60 = id18('a01', 2), C24 = id18('a02', 1), A20 = id18('a03', 1);
const COMMON = f('Id', 'Name', 'Active__c', 'Default__c', 'Enforcement__c', 'Description__c', 'LastModifiedDate');
const SCHEMA = {
  SOM_Return_Policy__c: [...COMMON, ...f('Return_Window_Days__c', 'Return_Window_Starts__c')],
  SOM_Cancel_Policy__c: [...COMMON, ...f('Cancel_Window_Hours__c')],
  SOM_Adjustment_Policy__c: [...COMMON, ...f('Max_Percent__c', 'Max_Amount__c')],
  SOM_Policy_Assignment__c: [...f('Id', 'LastModifiedDate'), ref('Store__c', 'Store__r', 'WebStore'), ref('Return_Policy__c', 'Return_Policy__r', 'SOM_Return_Policy__c'),
    ref('Cancel_Policy__c', 'Cancel_Policy__r', 'SOM_Cancel_Policy__c'), ref('Adjustment_Policy__c', 'Adjustment_Policy__r', 'SOM_Adjustment_Policy__c')],
  WebStore: f('Id', 'Name'),
};
const queries = [
  [/FROM SOM_Return_Policy__c/, [{ Id: R60, Name: 'Extended', Default__c: false, Enforcement__c: 'Warn', Return_Window_Days__c: 60 }, { Id: R30, Name: 'Standard', Default__c: true, Enforcement__c: 'Block', Return_Window_Days__c: 30, Description__c: '30 days.' }]],
  [/FROM SOM_Cancel_Policy__c/, [{ Id: C24, Name: '24 hours', Default__c: true, Enforcement__c: 'Block', Cancel_Window_Hours__c: 24 }]],
  [/FROM SOM_Adjustment_Policy__c/, [{ Id: A20, Name: 'Agents', Default__c: true, Enforcement__c: 'Block', Max_Percent__c: 20, Max_Amount__c: 50 }]],
  [/FROM SOM_Policy_Assignment__c/, [{ Id: id18('a04', 1), Store__c: WS1, Store__r: { Name: 'Alpine' }, Return_Policy__c: R60, Cancel_Policy__c: null, Adjustment_Policy__c: null }]],
];

test('the policy book reads only active policies, and the stores they are assigned to', async () => {
  const { core, soql } = fakeOrg({ objects: Object.keys(SCHEMA), schema: SCHEMA, queries });
  const b = await core.route('/api/policies');
  assert.equal(b.available, true);
  assert.deepEqual(b.return.map((p) => [p.name, p.isDefault, p.enforce, p.days]), [['Extended', false, 'warn', 60], ['Standard', true, 'block', 30]]);
  assert.deepEqual(b.cancel[0], { id: C24, kind: 'cancel', name: '24 hours', isDefault: true, enforce: 'block', description: null, hours: 24 });
  assert.deepEqual([b.adjust[0].maxPercent, b.adjust[0].maxAmount], [20, 50]);
  assert.deepEqual(b.assignments, [{ id: id18('a04', 1), storeId: WS1, store: 'Alpine', return: R60, cancel: null, adjust: null }]);
  for (const k of Object.values(POLICY_KINDS)) assert.ok(soql().some((q) => q.includes(`FROM ${k.object} WHERE Active__c = true`)), k.object);
});

test('an org without the policy objects has no policies, and runs no query for them', async () => {
  const { core, soql } = fakeOrg({ objects: [], schema: {}, queries: [] });
  const b = await core.route('/api/policies');
  assert.equal(b.available, false);
  assert.deepEqual([b.return, b.cancel, b.adjust, b.assignments], [null, null, null, []]);
  assert.equal(soql().length, 0);
  assert.equal(policyFor(b, WS1), null);
});

test('a store takes its assignment kind by kind, and the default for the rest; an unassigned store takes every default', async () => {
  const { core } = fakeOrg({ objects: Object.keys(SCHEMA), schema: SCHEMA, queries });
  const b = await core.route('/api/policies');
  const a = policyFor(b, WS1.slice(0, 15)); // a 15-character Id matches its 18-character form
  assert.deepEqual([a.return.name, a.return.via, a.cancel.name, a.cancel.via, a.adjust.via], ['Extended', 'store', '24 hours', 'default', 'default']);
  const other = policyFor(b, WS2);
  assert.deepEqual([other.return.name, other.return.via], ['Standard', 'default']);
  // An assigned policy that's no longer active (not in the book) falls back to the default.
  const gone = policyFor({ ...b, return: b.return.filter((p) => p.id !== R60) }, WS1);
  assert.equal(gone.return.name, 'Standard');
  // No default of a kind: a store without an assignment has no policy of it.
  assert.equal(policyFor({ ...b, cancel: [{ ...b.cancel[0], isDefault: false }] }, WS2).cancel, null);
});

const DAY = 864e5, NOW = Date.parse('2026-10-24T12:00:00Z');
const ago = (days) => new Date(NOW - days * DAY).toISOString();
const order = (daysAgo, policy, extra = {}) => ({ order: { OrderedDate: ago(daysAgo), TotalAdjustedProductAmount: 200 }, policy, policyState: 'ok', discounted: { total: 0 },
  lines: [{ id: 'L1', name: 'Fleece', adjusted: 80, unitPrice: 80, returnable: 1, deliveredAt: ago(10), delivery: 'delivered', adjustments: [{ id: 'A1', amount: -5 }] },
    { id: 'L2', name: 'Boots', adjusted: 120, unitPrice: 120, returnable: 1, deliveredAt: ago(40), delivery: 'fulfilled', adjustments: [] }], charges: [{ id: 'C1', unitPrice: 8 }], ...extra });
const P = {
  return: { kind: 'return', name: 'Standard', enforce: 'block', days: 30, from: 'delivery' },
  cancel: { kind: 'cancel', name: '24 hours', enforce: 'warn', hours: 24 },
  adjust: { kind: 'adjust', name: 'Agents', enforce: 'block', maxPercent: 20, maxAmount: 50 },
};
const at = { now: NOW };
const ret = (ids) => ({ lines: ids.map((id) => ({ id, quantity: 1 })) });

test('a return counts from each line’s delivery (or shipping) date; past it, it’s refused for return, return order and exchange', () => {
  for (const k of ['return', 'rma', 'exchange']) {
    assert.equal(policyCheck(k, order(90, P), ret(['L1']), at).breach, null, `${k}: delivered 10 days ago, ordered 90 days ago`);
    const v = policyCheck(k, order(90, P), ret(['L2']), at);
    assert.equal(v.block, true, k);
    assert.match(v.breach, /Boots was fulfilled 40 days ago, and returns are allowed for 30 days after delivery/);
  }
  // The action bar takes it away only when every returnable line is past it.
  assert.equal(policyCheck('return', order(90, P), null, at).breach, null);
  const old = order(90, P); old.lines[0].deliveredAt = ago(35);
  assert.match(policyCheck('return', old, null, at).breach, /Boots was fulfilled 40 days ago/); // the one furthest past it
  // No delivery or shipping date: from the order date. And a policy can count from the order date.
  const none = order(31, P); none.lines.forEach((l) => { l.deliveredAt = null; });
  assert.match(policyCheck('return', none, ret(['L1']), at).breach, /This order was placed 31 days ago/);
  assert.match(policyCheck('return', order(31, { ...P, return: { ...P.return, from: 'order' } }), ret(['L1']), at).breach, /placed 31 days ago, and returns are allowed for 30 days after the order/);
  assert.equal(policyCheck('return', order(400, { ...P, return: { ...P.return, days: null } }), ret(['L2']), at).breach, null); // blank: no limit
});

test('a late cancel under a policy that warns says so and doesn’t block', () => {
  const v = policyCheck('cancel', order(2, P), null, at);
  assert.equal(v.block, false);
  assert.match(v.breach, /placed 2 days ago|placed 48 hours ago/);
  assert.match(v.breach, /, and items can be cancelled up to 24 hours after it's placed\.$/);
  assert.equal(policyCheck('cancel', order(0.5, P), null, at).breach, null);
});

test('discounts add up over the order: what agents took off before counts, against the amount and the share', () => {
  const b = (kind, values) => ({ kind, lines: values.map(([id, value]) => ({ id, value })) });
  assert.equal(policyCheck('adjust', order(1, P), null, at).breach, null);
  assert.equal(policyCheck('adjust', order(1, P), b('amount', [['L1', 30]]), at).breach, null); // $30, 15%
  assert.match(policyCheck('adjust', order(1, P), b('amount', [['L1', 30], ['L2', 25]]), at).breach, /This takes \$55\.00 off, and an order can get at most \$50\.00/);
  const before = order(1, P, { discounted: { total: 30 } });
  assert.match(policyCheck('adjust', before, b('amount', [['L1', 25]]), at).breach, /With \$30\.00 already taken off this order, this \$25\.00 makes \$55\.00/);
  const pct = policyCheck('adjust', order(1, { ...P, adjust: { ...P.adjust, maxAmount: null } }, { discounted: { total: 10 } }), b('percent', [['L2', 30]]), at); // $10 + $36 = $46 of $210
  assert.equal(pct.block, true);
  assert.match(pct.breach, /21\.9% of the order's products, and an order can get at most 20%/);
});

test('a credit and an edit’s lower prices and discounts count as discounts too', () => {
  assert.match(policyCheck('credit', order(1, P), { amount: 60 }, at).breach, /\$60\.00 off/);
  assert.equal(policyCheck('credit', order(1, P), { amount: 20 }, at).breach, null);
  // $80 → $60 on one Fleece ($20), the delivery charge $8 → $0, a bigger existing discount ($5 → $12: $7), and a new $10 one.
  const edit = { lines: [{ id: 'L1', quantity: 1, unitPrice: 60 }, { id: 'C1', quantity: 1, unitPrice: 0 }, { id: 'L2', quantity: 2, unitPrice: 120 }], adjustments: [{ id: 'A1', amount: 12 }], newAdjustments: [{ lineId: 'L2', amount: 10 }] };
  assert.match(policyCheck('edit', order(1, P), edit, at).breach, /This takes \$45\.00 off/);
  assert.match(policyCheck('change', order(1, P), edit, at).breach, /\$45\.00/, 'the gate’s operation name');
  assert.equal(policyCheck('edit', order(1, P), { lines: [{ id: 'L2', quantity: 3, unitPrice: 130 }] }, at).breach, null, 'a higher price or quantity takes nothing off');
});

test('a swap’s replacement brings its discounts, and what the swap moves from the item counts only past what it takes off', () => {
  // The item's $5 discount down to $0 and $5 on the replacement: moved, nothing more off. $56 on it is $51 more.
  const swap = (off) => ({ line: { id: 'L1', quantity: 1, from: 1, unitPrice: 80 }, adjustments: [{ id: 'A1', amount: 0 }], add: { productId: 'P9', quantity: 1, unitPrice: 90, adjustments: [{ name: 'Sale', amount: off }] } });
  assert.equal(policyCheck('swap', order(1, P), swap(5), at).breach, null);
  assert.match(policyCheck('swap', order(1, P), swap(56), at).breach, /This takes \$51\.00 off, and an order can get at most \$50\.00/);
});

// An order 3 days old under a 24-hour cancel policy that blocks, its lines with their products and quantities.
const BLOCK = { ...P, cancel: { ...P.cancel, enforce: 'block' } };
const late = (extra = {}) => order(3, BLOCK, { lines: [{ id: 'L1', name: 'Fleece', productId: 'P1', type: 'Product', qty: 2, cancelable: 2, unitPrice: 80, adjusted: 160, adjustments: [] },
  { id: 'L2', name: 'Boots', productId: 'P2', type: 'Product', qty: 1, cancelable: 1, unitPrice: 120, adjusted: 120, adjustments: [] }], ...extra });
const edit = (lines, more = {}) => ({ lines: lines.map(([id, quantity, unitPrice = id === 'L1' ? 80 : 120]) => ({ id, quantity, unitPrice })), ...more });

test('an edit that lowers a quantity past the cancel window is a cancel: refused under Block, a warning under Warn', () => {
  for (const q of [1, 0]) {
    const v = policyCheck('edit', late(), edit([['L1', q]]), at);
    assert.equal(v.kind, 'cancel');
    assert.equal(v.block, true, `to ${q}`);
    assert.match(v.breach, new RegExp(`^Taking Fleece down by ${2 - q} is a cancel\\. This order was placed 3 days ago, and items can be cancelled up to 24 hours after it's placed\\.$`));
    assert.equal(policyCheck('change', late(), edit([['L1', q]]), at).block, true, 'the gate’s operation name');
  }
  const warn = policyCheck('edit', order(3, P, { lines: late().lines }), edit([['L1', 1]]), at);
  assert.deepEqual([warn.kind, warn.block, !!warn.breach], ['cancel', false, true]);
  // Inside the window, or nothing lower: the cancel policy has nothing to say, and the adjustment policy answers as before.
  assert.equal(policyCheck('edit', { ...late(), order: { OrderedDate: ago(0.5) } }, edit([['L1', 0]]), at).breach, null);
  for (const b of [edit([['L1', 3]]), edit([['L1', 2, 75]]), edit([], { groups: [{ id: 'G1', methodId: 'M1' }] }), edit([], { add: [{ productId: 'P9', quantity: 1, unitPrice: 5 }] })]) {
    const v = policyCheck('edit', late(), b, at);
    assert.equal(v.kind, 'adjust', JSON.stringify(b));
    assert.equal(v.block, false);
  }
  // A price taken down too far is still the adjustment policy's; when both policies block, the adjustment policy answers.
  assert.match(policyCheck('edit', late(), edit([['L2', 1, 20]]), at).breach, /This takes \$100\.00 off/);
  assert.match(policyCheck('edit', late(), edit([['L1', 1], ['L2', 1, 20]]), at).breach, /This takes \$100\.00 off/);
  assert.match(policyCheck('edit', late(), edit([['L1', 1], ['L2', 1, 110]]), at).breach, /^Taking Fleece down by 1 is a cancel/);
  // Without the inputs, Edit stays on the bar: it changes prices, addresses and added items too.
  assert.equal(policyCheck('edit', late(), null, at).block, false);
});

test('a move to a new ship-to isn’t a cancel: what the same change adds of the product nets out, bundles’ parts included', () => {
  const moved = edit([['L1', 1]], { add: [{ productId: 'P1', quantity: 1, unitPrice: 80, newGroup: 'n1' }] });
  assert.equal(policyCheck('edit', late(), moved, at).kind, 'adjust');
  // Another product in its place is a swap by hand: still a cancel.
  assert.equal(policyCheck('edit', late(), edit([['L1', 1]], { add: [{ productId: 'P9', quantity: 1, unitPrice: 80 }] }), at).block, true);
  // A bundle moved whole: its main line and its part go down, and the bundle comes back with its part.
  const kit = late({ lines: [{ id: 'K1', name: 'Kit', productId: 'PK', type: 'Product', qty: 2, unitPrice: 50, adjustments: [] }, { id: 'K2', name: 'Kit lid', productId: 'PL', type: 'Product', qty: 4, unitPrice: 0, partOf: 'K1', adjustments: [] }] });
  const whole = { lines: [{ id: 'K1', quantity: 1, unitPrice: 50 }, { id: 'K2', quantity: 2, unitPrice: 0 }], add: [{ productId: 'PK', quantity: 1, unitPrice: 50, parts: [{ productId: 'PL', quantity: 2 }] }] };
  assert.equal(policyCheck('edit', kit, whole, at).kind, 'adjust');
  const v = policyCheck('edit', kit, { ...whole, add: [] }, at);
  assert.match(v.breach, /^Taking Kit down by 1 is a cancel/, 'a bundle is named by its main line');
});

// Three of a $100 line, under a Block policy of at most 10%; what an edit or a swap adds is held to the order's price.
const TEN = { ...P, adjust: { ...P.adjust, maxPercent: 10, maxAmount: null } };
const fleece = (extra = {}) => ({ id: 'L1', name: 'Fleece', productId: 'P1', type: 'Product', qty: 3, cancelable: 3, unitPrice: 100, adjusted: 300, adjustments: [], ...extra });
const held = (lines = [fleece()]) => order(1, TEN, { order: { OrderedDate: ago(1), TotalAdjustedProductAmount: lines.reduce((s, l) => s + l.adjusted, 0) }, lines });
// What the adjustment policy says it takes off: 0 when it says nothing.
const off = (d, b, action = 'edit') => { const m = policyCheck(action, d, b, at)?.breach?.match(/This takes \$([\d.]+) off/); return m ? Number(m[1]) : 0; };

test('a product the order has is held to its price on the order, wherever it goes: a move at a typed price can’t get past the policy', () => {
  const o = held(), moved = (n, unit, more = {}) => ({ lines: [{ id: 'L1', quantity: 3 - n, unitPrice: unit }], add: [{ productId: 'P1', newGroup: 'g1', quantity: n, unitPrice: unit }], ...more });
  assert.match(policyCheck('edit', o, { lines: [{ id: 'L1', quantity: 3, unitPrice: 50 }] }, at).breach, /This takes \$150\.00 off, 50\.0%/, '$50 typed on the line');
  for (const [n, why] of [[3, 'all 3 moved'], [1, '1 moved: $100 off the 2 left, $50 off the one moved']]) {
    const v = policyCheck('edit', o, moved(n, 50), at);
    assert.deepEqual([v.block, off(o, moved(n, 50))], [true, 150], why);
    assert.equal(policyCheck('change', o, moved(n, 50), at).block, true, `the gate’s operation name: ${why}`);
  }
  assert.equal(off(o, moved(3, 100)), 0, 'moved at the line’s own price: nothing off');
  assert.equal(off(o, moved(3, 120)), 0, 'a higher price takes nothing off');
  // Re-added to its own ship-to after its line goes to 0: the same $150.
  const readd = (more = {}) => ({ lines: [{ id: 'L1', quantity: 0, unitPrice: 100 }], add: [{ productId: 'P1', groupId: 'G1', quantity: 3, unitPrice: 50 }], ...more });
  assert.equal(off(o, readd()), 150, 're-added to its own ship-to');
  assert.equal(policyCheck('change', o, readd(), at).block, true, 'the gate’s operation name');
  // A plain add, no line going down, to either ship-to, is held to the order's price: the first of two edits that would
  // otherwise take the line to 0 in the second.
  for (const where of [{ groupId: 'G1' }, { newGroup: 'g1' }]) {
    const plain = { lines: [], add: [{ productId: 'P1', ...where, quantity: 3, unitPrice: 50 }] };
    assert.deepEqual([policyCheck('edit', o, plain, at).block, off(o, plain)], [true, 150], `a plain add: ${JSON.stringify(where)}`);
    assert.equal(off(o, { lines: [{ id: 'L1', quantity: 3, unitPrice: 100 }], add: [{ productId: 'P1', ...where, quantity: 1, unitPrice: 60 }] }), 40, `its line unchanged: ${JSON.stringify(where)}`);
    for (const unit of [100, 120]) assert.equal(off(o, { lines: [], add: [{ productId: 'P1', ...where, quantity: 3, unitPrice: unit }] }), 0, `at the order’s price or dearer: ${unit}`);
  }
  // The cheapest adds use the taken-down units first, so a dear add can't soak them up; what's left is held to the order's price.
  assert.equal(off(o, readd({ add: [{ productId: 'P1', groupId: 'G1', quantity: 3, unitPrice: 100 }, { productId: 'P1', newGroup: 'g1', quantity: 3, unitPrice: 50 }] })), 150, 'the soak-up');
  assert.equal(off(o, readd({ lines: [{ id: 'L1', quantity: 1, unitPrice: 100 }], add: [{ productId: 'P1', groupId: 'G1', quantity: 5, unitPrice: 50 }] })), 250, '3 → 1 and 5 at $50: 2 units off the line, 3 more at the order’s price');
  assert.equal(off(o, { lines: [{ id: 'L1', quantity: 0, unitPrice: 100 }], add: [{ productId: 'P9', newGroup: 'g1', quantity: 3, unitPrice: 1 }] }), 0, 'a product the order doesn’t have');
  // A delivery charge never counts. A bundle's parts count as adds, each at its own price (else $0), its quantity scaled by
  // the bundle's (a Constant part's as it is), as the gate sends them.
  assert.equal(off(o, readd({ add: [{ kind: 'charge', productId: 'P1', newGroup: 'g1', quantity: 1, unitPrice: 1 }] })), 0, 'a charge');
  assert.equal(off(o, readd({ add: [{ productId: 'P9', groupId: 'G1', quantity: 1, unitPrice: 50, parts: [{ productId: 'P1', quantity: 3 }] }] })), 300, 'a part that re-adds the line at $0');
  assert.equal(off(o, readd({ add: [{ productId: 'P9', groupId: 'G1', quantity: 3, unitPrice: 50, parts: [{ productId: 'P1', quantity: 1, unitPrice: 80 }] }] })), 60, 'scaled by the bundle’s 3, at its own price');
  assert.equal(off(o, readd({ add: [{ productId: 'P9', groupId: 'G1', quantity: 3, unitPrice: 50, parts: [{ productId: 'P1', quantity: 1, scale: 'Constant' }] }] })), 100, 'a Constant part as it is: 1 unit');
  const kit = held([{ id: 'K1', name: 'Kit', productId: 'PK', type: 'Product', qty: 2, unitPrice: 50, adjusted: 100, adjustments: [] }, { id: 'K2', name: 'Kit lid', productId: 'PL', type: 'Product', qty: 4, unitPrice: 0, adjusted: 0, partOf: 'K1', adjustments: [] }]);
  assert.equal(off(kit, { lines: [{ id: 'K1', quantity: 1, unitPrice: 50 }, { id: 'K2', quantity: 2, unitPrice: 0 }], add: [{ productId: 'PK', newGroup: 'g1', quantity: 1, unitPrice: 50, parts: [{ productId: 'PL', quantity: 2 }] }] }), 0, 'a bundle moved whole');
  // The product on two lines: taken-down units dearest first, each used once over every add; the rest at the order's price,
  // its dearest line with some left (any of its lines once all are cancelled).
  const two = held([fleece(), fleece({ id: 'L9', qty: 1, cancelable: 1, unitPrice: 70, adjusted: 70 })]), both = [{ id: 'L9', quantity: 0, unitPrice: 70 }, { id: 'L1', quantity: 2, unitPrice: 100 }];
  assert.equal(off(two, { lines: both, add: [{ productId: 'P1', newGroup: 'g1', quantity: 2, unitPrice: 50 }] }), 70, '$50 off the $100 line’s unit, then $20 off the $70 line’s');
  assert.equal(off(two, { lines: both, add: [{ productId: 'P1', groupId: 'G1', quantity: 1, unitPrice: 50 }, { productId: 'P1', newGroup: 'g1', quantity: 1, unitPrice: 50 }] }), 70, 'over two adds');
  assert.equal(off(two, { lines: both, add: [{ productId: 'P1', newGroup: 'g1', quantity: 5, unitPrice: 50 }] }), 220, '2 units off their lines, 3 more at the order’s $100');
  assert.equal(off(two, { lines: [{ id: 'L9', quantity: 0, unitPrice: 70 }], add: [{ productId: 'P1', newGroup: 'g1', quantity: 1, unitPrice: 50 }] }), 0, 'held to the $70 line it comes off: $20, 5.4%');
  assert.equal(off(two, { lines: [], add: [{ productId: 'P1', groupId: 'G1', quantity: 1, unitPrice: 50 }] }), 50, 'a plain add: the dearest, $100');
  const gone = held([fleece({ qty: 0, adjusted: 0 }), fleece({ id: 'L9', qty: 1, cancelable: 1, unitPrice: 70, adjusted: 300 })]);
  assert.equal(policyCheck('edit', gone, { lines: [], add: [{ productId: 'P1', groupId: 'G1', quantity: 1, unitPrice: 50 }] }, at).breach, null, 'the $100 line is cancelled: held to the $70 one, $20');
  const allGone = held([fleece({ qty: 0, adjusted: 0 }), fleece({ id: 'L9', qty: 0, cancelable: 0, unitPrice: 70, adjusted: 300 })]);
  assert.equal(off(allGone, { lines: [], add: [{ productId: 'P1', groupId: 'G1', quantity: 1, unitPrice: 50 }] }), 50, 'every line cancelled: the dearest of them');
});

// Swap's replacement is an add like Edit's: its line goes down by what's swapped (`line`, or a bundle's `lines`).
test('a swap for the same product at a lower price counts, and so does a bundle’s, through its lines', () => {
  const o = held();
  assert.equal(off(o, { line: { id: 'L1', quantity: 1, from: 3, unitPrice: 100 }, add: { productId: 'P1', quantity: 1, unitPrice: 50 } }, 'swap'), 50);
  assert.equal(off(o, { line: { id: 'L1', quantity: 1, from: 3, unitPrice: 100 }, add: { productId: 'P1', quantity: 1, unitPrice: 100 } }, 'swap'), 0, 'at its own price');
  const kit = held([{ id: 'K1', name: 'Kit', productId: 'PK', type: 'Product', qty: 2, unitPrice: 50, adjusted: 100, adjustments: [] }, { id: 'K2', name: 'Kit lid', productId: 'PL', type: 'Product', qty: 4, unitPrice: 0, adjusted: 0, partOf: 'K1', adjustments: [] }]);
  const swapKit = (unit) => ({ lines: [{ id: 'K1', quantity: 1, from: 2, unitPrice: 50 }, { id: 'K2', quantity: 2, from: 4, unitPrice: 0 }], add: { productId: 'PK', quantity: 1, unitPrice: unit, parts: [{ productId: 'PL', quantity: 2 }] } });
  assert.equal(off(kit, swapKit(20), 'swap'), 30, 'the bundle for itself at $20: $30 off, its parts at $0 as they were');
  assert.equal(off(kit, swapKit(50), 'swap'), 0);
});

// The relay's rule exactly (SomServicePolicy.cls addedLower): a product is its Id's first 15 characters, so two Ids that
// differ only after them are the same product, and two that differ before are not; a line with no product matches nothing.
test('an add is held only to its own product: not one the order doesn’t have, nor a line with no product', () => {
  const A = id18('01t', 1), B = id18('01t', 2), o = (lines) => order(1, TEN, { order: { OrderedDate: ago(1), TotalAdjustedProductAmount: 300 }, lines });
  const line = (extra) => fleece({ productId: A, ...extra });
  const at1 = (productId, unitPrice = 1) => ({ lines: [{ id: 'L1', quantity: 2, unitPrice: 100 }], add: [{ productId, newGroup: 'g1', quantity: 1, unitPrice }] });
  assert.notEqual(A.slice(0, 15), B.slice(0, 15));
  assert.equal(off(o([line()]), at1(B)), 0, 'a product the order doesn’t have');
  assert.equal(off(o([line()]), at1(`${A.slice(0, 15)}ZZZ`)), 99, 'the same product by its first 15 characters');
  assert.equal(off(o([line()]), { lines: [], add: [{ productId: A.slice(0, 15), groupId: 'G1', quantity: 1, unitPrice: 50 }] }), 50, 'a 15-character add against its 18-character line');
  for (const none of [null, undefined, '', '   ']) {
    assert.equal(off(o([line({ productId: none })]), at1(B)), 0, `an order line with no product (${JSON.stringify(none)}) matches no product`);
    assert.equal(off(o([line({ productId: none })]), at1(none)), 0, `nor a line with none (${JSON.stringify(none)})`);
  }
  assert.equal(off(o([line()]), at1(null)), 0, 'a line with no product is held to nothing');
});

// A line's price, for what's added of its product, is the higher of its unit price now and its original one: an earlier edit's
// lower price doesn't lower what more of it is held to. Its price now when the original isn't known, or was lower.
test('an add is held to the higher of its line’s price now and its original price', () => {
  const ninety = (extra = {}) => held([fleece({ unitPrice: 90, originalUnit: 100, adjusted: 270, ...extra })]);
  assert.equal(off(ninety(), { lines: [], add: [{ productId: 'P1', groupId: 'G1', quantity: 10, unitPrice: 90 }] }), 100, 'now $90, $100 at first: 10 more at $90 is $100 off');
  // Units the change takes off the line are held to its price now: they come off at it, and its earlier discount is already
  // in what was taken off before. Only what's added beyond them is held to the original.
  for (const where of [{ newGroup: 'g1' }, { groupId: 'G1' }]) {
    assert.equal(policyCheck('edit', ninety(), { lines: [{ id: 'L1', quantity: 0, unitPrice: 90 }], add: [{ productId: 'P1', ...where, quantity: 3, unitPrice: 90 }] }, at).breach, null, `all 3 moved or re-added at $90: ${JSON.stringify(where)}`);
  }
  const ten = (lines) => ({ ...held(lines), policy: { ...TEN, adjust: { ...TEN.adjust, maxPercent: null, maxAmount: 10 } } });
  assert.match(policyCheck('edit', ten([fleece({ unitPrice: 90, originalUnit: 100, adjusted: 270 })]), { lines: [{ id: 'L1', quantity: 0, unitPrice: 90 }], add: [{ productId: 'P1', newGroup: 'g1', quantity: 5, unitPrice: 90 }] }, at).breach,
    /^This takes \$20\.00 off/, '3 → 0 and 5 at $90: 3 at its price now, 2 more at the original: 2 × $10');
  assert.equal(off(held([fleece({ unitPrice: 110, originalUnit: 100, adjusted: 330 })]), { lines: [], add: [{ productId: 'P1', groupId: 'G1', quantity: 10, unitPrice: 100 }] }), 100, 'a price that went up keeps its price now');
  for (const none of [null, undefined, '']) assert.equal(off(ninety({ originalUnit: none }), { lines: [], add: [{ productId: 'P1', groupId: 'G1', quantity: 10, unitPrice: 60 }] }), 300, `no original (${JSON.stringify(none)}): its price now`);
  // Two lines: the dearest by that price.
  const two = held([fleece({ unitPrice: 90, originalUnit: 120, adjusted: 270 }), fleece({ id: 'L9', qty: 1, unitPrice: 100, originalUnit: 100, adjusted: 100 })]);
  assert.equal(off(two, { lines: [], add: [{ productId: 'P1', groupId: 'G1', quantity: 1, unitPrice: 60 }] }), 60, 'held to $120, the first line’s original');
});

// A bundle's parts that are its real catalog components (ProductRelatedComponent: the main product as parent, the part's as
// child) never count, at any price; a part that isn't one is held as a plain add. `components` is what the gate read
// (policyFacts), or, on the page, the parts the catalog gave when the bundle was added; none known, every part counts.
// An edit that raises a line's quantity adds those units, as a New line of the product would: in the same pool as the adds,
// at the higher of its new unit price and its price now (`lower` already counts the difference on the whole line), held
// first to the product's taken-down units, then to the raised line's own held price (a bundle's $0 part line stays $0).
test('a raised quantity counts like an add', () => {
  const capped = (lines) => ({ ...held(lines), policy: { ...TEN, adjust: { ...TEN.adjust, maxPercent: null, maxAmount: 1 } } });
  const ninety = () => capped([fleece({ unitPrice: 90, originalUnit: 100, adjusted: 270 })]);
  assert.equal(off(ninety(), { lines: [{ id: 'L1', quantity: 13, unitPrice: 90 }] }), 100, '1. originally $100, now $90: 3 → 13 at $90');
  assert.equal(off(ninety(), { lines: [{ id: 'L1', quantity: 13, unitPrice: 85 }] }), 165, '2. → 13 at $85: $5 × 13 lower, and 10 raised at $90 against $100');
  assert.equal(off(ninety(), { lines: [], add: [{ productId: 'P1', groupId: 'G1', quantity: 10, unitPrice: 85 }] }) + 15, 165, 'what 10 New units at $85 and the 3 at $85 come to');
  const ab = capped([fleece(), fleece({ id: 'L9', qty: 2, unitPrice: 90, originalUnit: 90, adjusted: 180 })]);
  assert.equal(off(ab, { lines: [{ id: 'L1', quantity: 0, unitPrice: 100 }, { id: 'L9', quantity: 5, unitPrice: 90 }] }), 30, '3. A’s 3 units taken down are used first: $10 each');
  assert.equal(off(capped([fleece({ qty: 2, originalUnit: 100, adjusted: 200 })]), { lines: [{ id: 'L1', quantity: 5, unitPrice: 100 }] }), 0, '4. never discounted, raised at its price');
  const kit = capped([{ id: 'K1', name: 'Kit', productId: 'PK', type: 'Product', qty: 1, unitPrice: 50, adjusted: 50, adjustments: [] },
    { id: 'K2', name: 'Kit lid', productId: 'PL', type: 'Product', qty: 1, unitPrice: 0, adjusted: 0, partOf: 'K1', adjustments: [] },
    { id: 'S1', name: 'Lid', productId: 'PL', type: 'Product', qty: 1, unitPrice: 100, adjusted: 100, adjustments: [] }]);
  assert.equal(off(kit, { lines: [{ id: 'K1', quantity: 2, unitPrice: 50 }, { id: 'K2', quantity: 2, unitPrice: 0 }] }), 0, '5. a bundle raised whole: its $0 part line held to its own $0, not the $100 lid');
  // 6. A raise and an add of one product: the cheapest first, the taken-down units shared, each once. The $60 add uses
  // A's 2 units ($40 each); the $80 raise is held to its own line's $80. The other order would make $120.
  const six = capped([fleece(), fleece({ id: 'L9', qty: 1, unitPrice: 80, originalUnit: 80, adjusted: 80 })]);
  assert.equal(off(six, { lines: [{ id: 'L1', quantity: 1, unitPrice: 100 }, { id: 'L9', quantity: 3, unitPrice: 80 }], add: [{ productId: 'P1', groupId: 'G1', quantity: 2, unitPrice: 60 }] }), 80, '6. cheapest first');
  assert.equal(off(capped([fleece()]), { line: { id: 'L1', quantity: 1, from: 3, unitPrice: 100 }, add: { productId: 'P1', quantity: 1, unitPrice: 100 } }, 'swap'), 0, 'a swap has no raises');
});

test('a bundle’s real catalog components never count; a made-up part is held as a plain add', () => {
  const o = (components) => ({ ...held(), ...(components !== undefined && { components }) });
  const kit = (parts, lines = []) => ({ lines, add: [{ productId: 'P9', groupId: 'G1', quantity: 1, unitPrice: 50, parts }] });
  const real = [{ parentId: 'P9', childId: 'P1' }];
  assert.equal(policyCheck('edit', o(real), kit([{ productId: 'P1', quantity: 1 }]), at).breach, null, 'a real kit, its component on the order at $100');
  assert.equal(off(o(real), kit([{ productId: 'P1', quantity: 3, unitPrice: 1 }], [{ id: 'L1', quantity: 0, unitPrice: 100 }])), 0, 'at any price, its line taken down too');
  assert.equal(off(o([{ parentId: 'P9', childId: 'P7' }]), kit([{ productId: 'P1', quantity: 3 }], [{ id: 'L1', quantity: 0, unitPrice: 100 }])), 300, 'the fake part: P1 isn’t P9’s');
  assert.equal(off(o([{ parentId: 'P8', childId: 'P1' }]), kit([{ productId: 'P1', quantity: 1 }])), 100, 'another bundle’s component');
  assert.equal(off(o(undefined), kit([{ productId: 'P1', quantity: 1 }])), 100, 'no components known: every part counts');
  assert.equal(off(o([]), kit([{ productId: 'P1', quantity: 1 }])), 100, 'none in the catalog (the object isn’t there)');
  const A = id18('01t', 1), K = id18('01t', 9), long = { ...held([fleece({ productId: A })]), components: [{ parentId: K.slice(0, 15), childId: A }] };
  assert.equal(off(long, { lines: [], add: [{ productId: K, groupId: 'G1', quantity: 1, unitPrice: 50, parts: [{ productId: A.slice(0, 15), quantity: 1 }] }] }), 0, 'by their Ids’ first 15 characters');
  // A real kit moved whole: nothing, its parts as they were.
  const kitOrder = { ...held([{ id: 'K1', name: 'Kit', productId: 'PK', type: 'Product', qty: 2, unitPrice: 50, adjusted: 100, adjustments: [] }, { id: 'K2', name: 'Kit lid', productId: 'PL', type: 'Product', qty: 4, unitPrice: 0, adjusted: 0, partOf: 'K1', adjustments: [] }]),
    components: [{ parentId: 'PK', childId: 'PL' }] };
  assert.equal(off(kitOrder, { lines: [{ id: 'K1', quantity: 1, unitPrice: 50 }, { id: 'K2', quantity: 2, unitPrice: 0 }], add: [{ productId: 'PK', newGroup: 'g1', quantity: 1, unitPrice: 50, parts: [{ productId: 'PL', quantity: 2 }] }] }), 0, 'a real kit moved whole');
});

test('a line a change added counts from when it was added, so Undo can take it off again; the order’s own lines from the order', () => {
  const added = (hoursAgo) => late({ order: { OrderedDate: ago(3), CreatedDate: ago(3) }, lines: [...late().lines, { id: 'L3', name: 'Scarf', productId: 'P3', type: 'Product', qty: 1, cancelable: 1, unitPrice: 20, adjusted: 20, adjustments: [], createdAt: ago(hoursAgo / 24) }] });
  assert.equal(policyCheck('edit', added(0.2), edit([['L3', 0, 20]]), at).kind, 'adjust', 'added 12 minutes ago');
  assert.match(policyCheck('edit', added(30), edit([['L3', 0, 20]]), at).breach, /^Taking Scarf down by 1 is a cancel\. Scarf was added to the order 30 hours ago, and items can be cancelled up to 24 hours after they're ordered\.$/);
  assert.equal(policyCheck('edit', added(0.2), edit([['L1', 1]]), at).block, true, 'the order’s own lines still count from the order');
  // Lines the order was made with have a CreatedDate too, within minutes of it: they count from the order.
  const own = late({ order: { OrderedDate: ago(3), CreatedDate: ago(3) }, lines: late().lines.map((l) => ({ ...l, createdAt: new Date(Date.parse(ago(3)) + 60e3).toISOString() })) });
  assert.match(policyCheck('edit', own, edit([['L1', 1]]), at).breach, /This order was placed 3 days ago/);
  // Cancel follows the same windows: the added line can be cancelled, and keeps Cancel on the bar while it can.
  assert.equal(policyCheck('cancel', added(2), ret(['L3']), at).breach, null);
  assert.equal(policyCheck('cancel', added(2), ret(['L1']), at).block, true);
  assert.equal(policyCheck('cancel', added(2), null, at).breach, null);
  assert.equal(policyCheck('cancel', added(30), null, at).block, true);
  assert.equal(policyCheck('cancel', late(), { lines: [] }, at).block, true, 'no line named: the order’s window');
});

test('a swap past a Block cancel window is held until the agent overrides it; an edit can’t be overridden', () => {
  const swap = (more = {}) => ({ line: { id: 'L1', quantity: 1, from: 2, unitPrice: 80 }, add: { productId: 'P9', quantity: 1, unitPrice: 80 }, ...more });
  const v = policyCheck('swap', late(), swap(), at);
  assert.deepEqual([v.kind, v.block, v.overridable], ['cancel', true, true]);
  assert.match(v.breach, /^Swapping Fleece cancels it\. This order was placed 3 days ago/);
  const o = policyCheck('swap', late(), swap({ overrideCancel: true }), at);
  assert.deepEqual([o.kind, o.block, o.overridden, o.breach], ['cancel', false, true, v.breach]);
  assert.equal(policyCheck('swap', late(), swap({ overrideCancel: 'yes' }), at).block, true, 'only true overrides');
  const e = policyCheck('edit', late(), edit([['L1', 1]], { overrideCancel: true }), at);
  assert.deepEqual([e.block, e.overridable, e.overridden], [true, undefined, undefined]);
  // A swap for the same product cancels nothing; one a Warn policy covers only warns; and the bar keeps Swap.
  assert.equal(policyCheck('swap', late(), swap({ add: { productId: 'P1', quantity: 1, unitPrice: 80 } }), at).kind, 'adjust');
  assert.deepEqual([policyCheck('swap', order(3, P, { lines: late().lines }), swap(), at).block, policyCheck('swap', order(3, P, { lines: late().lines }), swap(), at).overridable], [false, undefined]);
  assert.equal(policyCheck('swap', late(), null, at).block, false);
  // An override doesn't reach the adjustment policy.
  assert.match(policyCheck('swap', late(), swap({ overrideCancel: true, add: { productId: 'P9', quantity: 1, unitPrice: 90, adjustments: [{ name: 'Sale', amount: 60 }] } }), at).breach, /This takes \$60\.00 off/);
});

test('policies that exist but can’t be read refuse what they govern; an org without them refuses nothing', () => {
  for (const k of ['return', 'cancel', 'adjust', 'credit', 'edit']) {
    const v = policyCheck(k, { ...order(1, null), policyState: 'hidden' }, null, at);
    assert.equal(v.block, true, k);
    assert.match(v.breach, /OM Policies Read/);
    assert.match(policyCheck(k, { ...order(1, null), policyState: 'error' }, null, at).breach, /couldn’t be read/);
    assert.equal(policyCheck(k, { ...order(1, null), policyState: 'none' }, null, at), null);
  }
  assert.equal(policyCheck('focancel', { ...order(1, null), policyState: 'hidden' }, null, at), null);
});

test('no policy, or an action no policy governs, is never checked', () => {
  assert.equal(policyCheck('return', order(400, null), ret(['L2']), at), null);
  assert.equal(policyCheck('settle', order(400, P), { amount: 1000 }, at), null);
  assert.equal(policyCheck('focancel', order(400, P), null, at), null);
});

test('each policy reads as one line', () => {
  assert.equal(policyRule(P.return), 'Returns within 30 days of delivery');
  assert.equal(policyRule({ ...P.return, from: 'order' }), 'Returns within 30 days of the order');
  assert.equal(policyRule(P.cancel), 'Cancellations within 24 hours of the order');
  assert.equal(policyRule({ ...P.cancel, hours: null }), 'Cancellations until items ship');
  assert.equal(policyRule(P.adjust), "Discounts up to 20% of the order's products or $50.00 per order, all discounts together, whichever is less");
  assert.equal(policyRule({ kind: 'adjust', maxPercent: null, maxAmount: null }), 'Discounts of any size');
});

test('delivery dates come from each fulfillment order’s shipments (the latest); without one, from when it was fulfilled', () => {
  const folis = [{ FulfillmentOrderId: 'F1', OrderItemSummaryId: 'L1' }, { FulfillmentOrderId: 'F2', OrderItemSummaryId: 'L1' }, { FulfillmentOrderId: 'F3', OrderItemSummaryId: 'L2' },
    { FulfillmentOrderId: 'F4', OrderItemSummaryId: 'L3' }, { FulfillmentOrderId: 'F9', OrderItemSummaryId: 'L4' }];
  const ships = [{ FulfillmentOrderId: 'F1', ActualDeliveryDate: '2026-10-01T00:00:00.000+0000' }, { FulfillmentOrderId: 'F2', ActualDeliveryDate: '2026-10-05T00:00:00.000+0000' },
    { FulfillmentOrderId: 'F3', ActualDeliveryDate: null, CreatedDate: '2026-10-02T00:00:00.000+0000' }];
  const fos = [{ Id: 'F1', StatusCategory: 'CLOSED', ClosedDate: '2026-09-29T00:00:00.000+0000' }, { Id: 'F3', StatusCategory: 'CLOSED', ClosedDate: '2026-10-01T00:00:00.000+0000' },
    { Id: 'F4', Status: 'Fulfilled', ClosedDate: '2026-09-20T00:00:00.000+0000' }, { Id: 'F9', StatusCategory: 'CANCELLED', ClosedDate: '2026-09-21T00:00:00.000+0000' }];
  assert.deepEqual(deliveriesOf(folis, ships, fos), {
    L1: { at: '2026-10-05T00:00:00.000+0000', how: 'delivered' },
    L2: { at: '2026-10-01T00:00:00.000+0000', how: 'fulfilled' }, // shipped with no delivery date: the fulfillment date, not the shipment's
    L3: { at: '2026-09-20T00:00:00.000+0000', how: 'fulfilled' }, // fulfilled with no shipment at all
  }); // L4's fulfillment order was cancelled: no date, so its returns count from the order
});

test('what agents took off counts adjustments made after the order, and prices lowered from the original order’s', () => {
  const o = { CreatedDate: '2026-09-01T10:00:00.000+0000' };
  const lines = [{ Id: 'L1', UnitPrice: 90, Quantity: 2, TotalLineAmount: 180, OriginalOrderItem: { UnitPrice: 100, Quantity: 2, TotalLineAmount: 200 } },
    { Id: 'L2', UnitPrice: 50, Quantity: 1, TotalLineAmount: 50, OriginalOrderItem: { UnitPrice: 50, Quantity: 1, TotalLineAmount: 50 } }, { Id: 'L3', Quantity: 0 }];
  const adjs = [{ Amount: -4, CreatedDate: '2026-09-01T10:00:20.000+0000' }, { Amount: -10, CreatedDate: '2026-09-03T00:00:00.000+0000' }, { Amount: 3, CreatedDate: '2026-09-04T00:00:00.000+0000' }]
    .map((row) => ({ ...row, OrderItemSummaryId: 'L1' }));
  assert.deepEqual(discountedSince(o, lines, adjs), { total: 30, adjustments: 10, prices: 20, taxes: 0 });
});

test('unavailable adjustment history blocks further capped discounts while an empty read is complete', () => {
  const o = { CreatedDate: '2026-09-01T10:00:00Z' };
  const lines = [{ Id: 'L1', Quantity: 1, UnitPrice: 10, TotalLineAmount: 10, OriginalOrderItem: { Quantity: 1, UnitPrice: 10, TotalLineAmount: 10 } }];
  const known = { OrderItemSummaryId: 'L1', Amount: -2, CreatedDate: '2026-09-03T00:00:00Z' };
  for (const rows of [null, [{ ...known, Amount: null }], [{ ...known, CreatedDate: null }], [{ ...known, OrderItemSummaryId: 'missing' }]]) {
    const d = order(1, P, { discounted: discountedSince(o, lines, rows) });
    assert.match(policyCheck('credit', d, { amount: 1 }).breach, /discount history could not be verified/);
  }
  assert.equal(discountedSince(o, lines, []).unavailable, undefined);
  assert.equal(discountedSince(o, lines, [known]).total, 2);
});

test('edit counts independent line and tax markdowns against the remaining amount', () => {
  const d = order(1, { adjust: { ...P.adjust, maxAmount: 9, maxPercent: null } }, { lines: [
    { id: 'L', qty: 2, unitPrice: 10, lineAmount: 20, taxLines: [{ id: 'T', amount: 4 }] }] });
  const check = (body) => policyCheck('change', d, body, at);
  assert.match(check({ lines: [{ id: 'L', quantity: 2, unitPrice: 10, lineAmount: 0 }] }).breach, /takes \$20.00 off/);
  assert.match(check({ lines: [{ id: 'L', quantity: 2, unitPrice: 5, lineAmount: 10 }] }).breach, /takes \$10.00 off/);
  assert.equal(check({ lines: [{ id: 'L', quantity: 1, unitPrice: 10 }], taxes: [{ id: 'T', amount: 2 }] }).breach, null);
  assert.match(check({ taxes: [{ id: 'T', amount: -6 }] }).breach, /takes \$10.00 off/);
  assert.equal(check({ taxes: [{ id: 'T', amount: -6 }], newTaxes: [{ lineId: 'L', amount: 4 }] }).breach, null);
  assert.equal(check({ taxes: [{ id: 'unknown', amount: 1 }] }).block, true);
  assert.equal(check({ taxes: [{ id: 'T', amount: 4 }, { id: 'T', amount: 4 }] }).block, true);
  assert.equal(check({ add: [{ quantity: 1, unitPrice: 10, lineAmount: 0 }] }).block, true);
  const swap = (from) => ({ line: { id: 'L', from, quantity: 1, unitPrice: 3 }, taxes: [{ id: 'T', amount: -1 }] });
  assert.match(policyCheck('swap', d, swap(2), at).breach, /takes \$10.00 off/);
  assert.equal(policyCheck('swap', d, swap(3), at).block, true);
});

test('a percentage-only cap allows no tax discount when the order has zero product value', () => {
  const d = { order: { TotalAdjustedProductAmount: 0 }, lines: [{ id: 'L', adjusted: 0, taxLines: [{ id: 'T', amount: 0 }] }],
    policy: { adjust: { enforce: 'block', maxPercent: 20 } } };
  assert.equal(policyCheck('change', d, { taxes: [{ id: 'T', amount: -1 }] }).block, true);
});

test('the policy accepts complete history at its exact row limits and identifies an extra row', () => {
  const o = { CreatedDate: '2026-09-01T10:00:00Z', OriginalOrderId: 'O' };
  const line = { Id: 'L', Quantity: 1, UnitPrice: 9, TotalLineAmount: 9, OriginalOrderItem: { Quantity: 1, UnitPrice: 10, TotalLineAmount: 10 } };
  const lines = [line, ...Array.from({ length: 1999 }, (_, i) => ({ Id: String(i), Quantity: 0 }))];
  const adjs = Array(6000).fill({ OrderItemSummaryId: 'L', CreatedDate: o.CreatedDate, Amount: 0 });
  const tax = { OrderItemSummaryId: 'L', Amount: 0, OriginalOrderItemTaxLineItem: { Amount: 1, OrderItem: { OrderId: 'O' } } };
  const taxes = [tax, ...Array(5999).fill({ ...tax, Amount: 1 })];
  assert.deepEqual(discountedSince(o, lines, adjs, taxes), { total: 2, prices: 1, adjustments: 0, taxes: 1 });
  for (const [ls, as, ts] of [[[...lines, { Id: 'extra', Quantity: 0 }], adjs, taxes], [lines, [...adjs, adjs[0]], taxes], [lines, adjs, [...taxes, tax]]]) {
    assert.equal(discountedSince(o, ls, as, ts).unavailable, true);
  }
  for (const missing of [{ Quantity: null }, { UnitPrice: null }, { TotalLineAmount: null }, { OriginalOrderItem: null },
    { OriginalOrderItem: { UnitPrice: 10, Quantity: 1 } }]) {
    assert.equal(discountedSince(o, [{ ...line, ...missing }], [], []).unavailable, true);
  }
  assert.equal(discountedSince(o, [{ Id: 'L', Quantity: 0 }], [], []).unavailable, undefined);
});

test('Warn permits incomplete history but a requested adjustment or percentage base must be verifiable', () => {
  const d = order(1, { adjust: { ...P.adjust, enforce: 'warn' } }, { discounted: { unavailable: true } });
  const warning = policyCheck('credit', d, { amount: 1 });
  assert.equal(warning.block, false);
  assert.match(warning.breach, /history could not be verified/);
  assert.equal(policyCheck('change', d, { adjustments: [{ id: 'missing', amount: 2 }] }).block, true);
  assert.equal(policyCheck('adjust', d, { kind: 'percent', lines: [{ id: 'missing', value: 10 }] }).block, true);
  assert.equal(policyCheck('adjust', d, { kind: 'amount', lines: [{ id: 'missing', value: 1 }] }).block, true);
  assert.equal(policyCheck('adjust', { ...d, lines: [{ id: 'L' }] }, { kind: 'percent', lines: [{ id: 'L', value: 10 }] }).block, true);
  const capped = { ...d, policy: { adjust: { maxAmount: 0, enforce: 'block' } }, discounted: {}, lines: [{ id: 'A', adjusted: 0.05 }, { id: 'B', adjusted: 0.05 }] };
  const two = policyCheck('adjust', capped, { kind: 'percent', lines: [{ id: 'A', value: 10 }, { id: 'B', value: 10 }] });
  assert.match(two.breach, /takes \$0.01 off/);
  assert.equal(policyCheck('adjust', capped, { kind: 'percent', lines: [{ id: 'A', value: 10 }] }).block, true);
  const noComparison = { ...d, discounted: { linesIncomplete: true, unavailable: true } };
  assert.equal(policyCheck('change', noComparison, { add: [{ productId: 'P', quantity: 1, unitPrice: 10 }] }).block, true);
});

test('an absolute cap compares amounts only in the same known currency', () => {
  const check = (policy, o) => policyCheck('credit', { policy: { adjust: { maxAmount: 10, enforce: 'block', ...policy } }, order: o }, { amount: 1 });
  assert.equal(check({}, {}).breach, null);
  assert.equal(check({ currency: ' usd ' }, { CurrencyIsoCode: 'USD' }).breach, null);
  for (const [p, o] of [[{ currency: 'USD' }, {}], [{}, { CurrencyIsoCode: 'CAD' }], [{ currency: 'USD' }, { CurrencyIsoCode: 'CAD' }], [{ currency: null }, { CurrencyIsoCode: null }]]) {
    assert.equal(check(p, o).block, true);
    const warn = check({ ...p, enforce: 'warn' }, o);
    assert.equal(warn.block, false);
    assert.match(warn.breach, /same currency/);
  }
  assert.equal(check({ currency: 'USD', maxAmount: null, maxPercent: 50 }, { TotalAdjustedProductAmount: 10, CurrencyIsoCode: 'CAD' }).breach, null);
  const warn = check({ currency: 'USD', maxPercent: 5, enforce: 'warn' }, { TotalAdjustedProductAmount: 10, CurrencyIsoCode: 'CAD' });
  assert.match(warn.breach, /same currency.*10.0%/);
});

test('a missing percentage denominator uses product amounts and excludes delivery charges', () => {
  const d = { policy: { adjust: { maxPercent: 10, enforce: 'block' } }, lines: [
    { type: 'Product', adjusted: 10 }, { type: 'Charge', lineAmount: 90 }] };
  const verdict = policyCheck('credit', d, { amount: 2 });
  assert.match(verdict.breach, /20.0%/);
});

test('earlier line and tax markdowns count on subsequent edits, without counting removed units', () => {
  const o = { OriginalOrderId: 'O1' };
  const lines = [{ Id: 'L', Quantity: 1, UnitPrice: 10, TotalLineAmount: 9,
    OriginalOrderItem: { Quantity: 2, UnitPrice: 10, TotalLineAmount: 20 } }];
  const tax = (Amount, original, order) => ({ OrderItemSummaryId: 'L', Amount,
    OriginalOrderItemTaxLineItem: { Amount: original, OrderItem: { OrderId: order } } });
  const discounted = discountedSince(o, lines, [], [tax(1, 8, 'O1'), tax(-2, -2, 'change')]);
  assert.deepEqual(discounted, { total: 6, prices: 1, taxes: 5, adjustments: 0 });
  const d = order(1, { adjust: { ...P.adjust, maxAmount: 7, maxPercent: null } }, { discounted,
    lines: [{ id: 'L', qty: 1, unitPrice: 10, lineAmount: 9, taxLines: [{ id: 'T', amount: 1 }] }] });
  assert.match(policyCheck('change', d, { taxes: [{ id: 'T', amount: -1 }] }).breach, /this \$2.00 makes \$8.00/);
});

test('unrelated new taxes never remove an earlier discount and missing tax history blocks a further discount', () => {
  const o = { OriginalOrderId: 'O' }, lines = ['A', 'B'].map((Id) => ({ Id, Quantity: 1 }));
  const original = { OrderItemSummaryId: 'A', Amount: 2, OriginalOrderItemTaxLineItem: { Amount: 5, OrderItem: { OrderId: 'O' } } };
  const added = { OrderItemSummaryId: 'B', Amount: 5, OriginalOrderItemTaxLineItem: { Amount: 5, OrderItem: { OrderId: 'Change' } } };
  assert.equal(discountedSince(o, lines, [], [original, added]).taxes, 3);
  const d = order(1, P, { discounted: discountedSince(o, lines, [], [{ ...original, OriginalOrderItemTaxLineItem: null }]) });
  assert.equal(policyCheck('credit', d, { amount: 1 }).block, true);
});

test('tax provenance uses the original order IDs even when the tax summary was created later', () => {
  const originalId = id18('801', 1), changeId = id18('801', 2);
  const placed = '2026-09-01T10:00:00Z', later = '2026-09-04T10:00:00Z';
  const history = (orderId, sourceId, created) => discountedSince({ OriginalOrderId: orderId, CreatedDate: placed },
    [{ Id: 'L', Quantity: 1 }], [], [{ OrderItemSummaryId: 'L', CreatedDate: created, Amount: -2,
      OriginalOrderItemTaxLineItem: { Amount: 4, OrderItem: { OrderId: sourceId } } }]);
  assert.equal(history(originalId, originalId.slice(0, 15), later).taxes, 6);
  assert.equal(history(originalId, changeId, placed).taxes, 2);
  for (const created of [placed, later]) {
    for (const [orderId, sourceId] of [[originalId, null], [null, originalId]]) {
      const discounted = history(orderId, sourceId, created);
      assert.equal(discounted.unavailable, true);
      assert.equal(policyCheck('credit', order(1, P, { discounted }), { amount: 1 }).block, true);
    }
  }
});

const GATE_OS = id18('1Os', 7), GATE_L = id18('10u', 7);
// The write gate checks against the real clock, so the delivery it judges is dated from now, not from NOW.
const facts = (over) => async (id) => { assert.equal(id, GATE_OS); return { ...order(90, P, { lines: [{ id: GATE_L, name: 'Fleece', adjusted: 100, unitPrice: 100, deliveredAt: new Date(Date.now() - 45 * DAY).toISOString(), delivery: 'delivered', adjustments: [] }] }), ...over }; };
const gate = (policy) => { const sent = []; return { sent, actions: createActions({ send: async (m, path) => { sent.push(path); return { status: 200, body: { changeBalances: {} } }; }, policy }) }; };

test('the write gate counts tax decreases per order line before preview or submit', async () => {
  const other = id18('10u', 8), tax = id18('0ai', 7), otherTax = id18('0ai', 8);
  const { actions, sent } = gate(facts({ policy: { adjust: { ...P.adjust, maxAmount: 9, maxPercent: null } },
    lines: [{ id: GATE_L, qty: 1, taxLines: [{ id: tax, amount: 4 }] },
      { id: other, qty: 1, taxLines: [{ id: otherTax, amount: 1 }] }] }));
  const discount = { id: tax, amount: -6 };
  for (const op of ['change.preview', 'change.submit']) {
    for (const fields of [
      { taxes: [discount] },
      { taxes: [discount, { id: otherTax, amount: 5 }] },
      { taxes: [discount], newTaxes: [{ lineId: other, amount: 4 }] },
      { taxes: [discount], add: [{ quantity: 1, unitPrice: 10, tax: { amount: 4 } }] },
    ]) {
      await assert.rejects(actions.run({ op, orderSummaryId: GATE_OS, reason: 'Other', confirm: true, ...fields }),
        (e) => e.code === 422 && /takes \$10.00 off/.test(e.message));
    }
  }
  assert.deepEqual(sent, []);
  await actions.run({ op: 'change.preview', orderSummaryId: GATE_OS, reason: 'Other', taxes: [discount],
    newTaxes: [{ lineId: GATE_L, amount: 4 }] });
  assert.equal(sent.length, 1, 'a replacement tax on the same line leaves a six-dollar decrease');
});

test('the write gate refuses what a Block policy forbids before sending anything, and lets the rest through', async () => {
  const { actions, sent } = gate(facts());
  await assert.rejects(actions.run({ op: 'return.preview', orderSummaryId: GATE_OS, reason: 'Other', lines: [{ id: GATE_L, quantity: 1 }] }), (e) => e.code === 422 && /Refused by policy: Fleece was delivered 45 days ago/.test(e.message));
  await assert.rejects(actions.run({ op: 'adjust.submit', orderSummaryId: GATE_OS, reason: 'Other', kind: 'amount', lines: [{ id: GATE_L, value: 60 }], confirm: true }), /Refused by policy: This takes \$60\.00 off/);
  await assert.rejects(actions.run({ op: 'credit.preview', orderSummaryId: GATE_OS, amount: 55, lines: [{ id: GATE_L, room: 100 }] }), /Refused by policy/);
  assert.deepEqual(sent, []);
  // A cancel past a Warn policy goes through to Order Management.
  await actions.run({ op: 'cancel.preview', orderSummaryId: GATE_OS, reason: 'Other', lines: [{ id: GATE_L, quantity: 1 }] });
  assert.equal(sent.length, 1);
});

test('the write gate holds an edit’s and a swap’s lower quantities to the cancel window, and a swap’s override rides to the relay', async () => {
  const lines = [{ id: GATE_L, name: 'Fleece', productId: id18('01t', 1), type: 'Product', qty: 2, unitPrice: 100, adjusted: 200, adjustments: [] }];
  const sent = [], scopes = [];
  const actions = createActions({ send: async (m, path, body, scope = null) => { sent.push(path); scopes.push(scope); return { status: 200, body: { changeBalances: {} } }; },
    policy: async () => ({ ...order(3, BLOCK, { lines }), policyState: 'ok' }) });
  await assert.rejects(actions.run({ op: 'change.preview', orderSummaryId: GATE_OS, reason: 'Other', lines: [{ id: GATE_L, quantity: 1, unitPrice: 100 }] }),
    (e) => e.code === 422 && /^Refused by policy: Taking Fleece down by 1 is a cancel\. This order was placed \d+ days ago/.test(e.message));
  await assert.rejects(actions.run({ op: 'change.submit', orderSummaryId: GATE_OS, reason: 'Other', lines: [{ id: GATE_L, quantity: 0, unitPrice: 100 }], overrideCancel: true, confirm: true }), /Refused by policy/);
  const swap = { op: 'swap.preview', orderSummaryId: GATE_OS, reason: 'Other', line: { id: GATE_L, quantity: 1, from: 2, unitPrice: 100 }, add: { productId: id18('01t', 2), name: 'Vest', groupId: id18('0ag', 1), quantity: 1, unitPrice: 100 } };
  await assert.rejects(actions.run(swap), /Refused by policy: Swapping Fleece cancels it/);
  assert.deepEqual(sent, []);
  // A price change goes through, and so does the swap the agent overrode, with the override in the call's scope.
  await actions.run({ op: 'change.preview', orderSummaryId: GATE_OS, reason: 'Other', lines: [{ id: GATE_L, quantity: 2, unitPrice: 95 }] });
  await actions.run({ ...swap, overrideCancel: true });
  assert.deepEqual(scopes, [null, { overrideCancel: true }]);
});

test('the write gate refuses when the policies can’t be read, or can’t be checked at all', async () => {
  const hidden = gate(facts({ policyState: 'hidden', policy: null }));
  await assert.rejects(hidden.actions.run({ op: 'cancel.preview', orderSummaryId: GATE_OS, reason: 'Other', lines: [{ id: GATE_L, quantity: 1 }] }), /OM Policies Read/);
  const down = gate(async () => { throw new Error('QUERY_TIMEOUT'); });
  await assert.rejects(down.actions.run({ op: 'cancel.preview', orderSummaryId: GATE_OS, reason: 'Other', lines: [{ id: GATE_L, quantity: 1 }] }), (e) => e.code === 503 && /couldn’t be checked, so nothing was sent/.test(e.message));
  assert.deepEqual([...hidden.sent, ...down.sent], []);
  // Operations no policy governs don't read the order at all.
  const free = gate(async () => { throw new Error('not read'); });
  await free.actions.run({ op: 'focancel.preview', orderSummaryId: GATE_OS, fulfillmentOrderId: id18('0a3', 1), lines: [{ id: id18('0a4', 1), quantity: 1 }] }).catch((e) => assert.doesNotMatch(e.message, /policies/));
});

test('policyFacts reads the order, its lines’ deliveries and discounts, and the store’s policies; a failed read throws', async () => {
  const schema = { ...SCHEMA,
    OrderSummary: [...f('Id', 'OriginalOrderId', 'CurrencyIsoCode', 'OrderedDate', 'CreatedDate', 'TotalAdjustedProductAmount'), ref('SalesStoreId', 'SalesStore', 'WebStore')],
    OrderItemSummary: [...f('Id', 'Name', 'TypeCode', 'Quantity', 'QuantityOrdered', 'QuantityAvailableToReturn', 'UnitPrice', 'TotalLineAmount', 'AdjustedLineAmount'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('OriginalOrderItemId', 'OriginalOrderItem', 'OrderItem')],
    OrderItemAdjustmentLineSummary: [...f('Id', 'Amount', 'CreatedDate'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary')],
    OrderItemTaxLineItemSummary: [...f('Id', 'Amount', 'CreatedDate'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary'), ref('OriginalOrderItemTaxLineItemId', 'OriginalOrderItemTaxLineItem', 'OrderItemTaxLineItem')],
    FulfillmentOrderLineItem: [f('Id')[0], ref('FulfillmentOrderId', 'FulfillmentOrder', 'FulfillmentOrder'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary')],
    Shipment: [...f('Id', 'ActualDeliveryDate', 'CreatedDate'), ref('FulfillmentOrderId', 'FulfillmentOrder', 'FulfillmentOrder'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
    FulfillmentOrder: [...f('Id', 'Status', 'StatusCategory', 'ClosedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')] };
  const OS = id18('1Os', 1), L1 = id18('10u', 1), FO = id18('0a3', 1), originalId = id18('801', 1);
  const q = [...queries,
    [/OriginalOrderId.*CurrencyIsoCode.*FROM OrderSummary WHERE Id/, [{ Id: OS, OriginalOrderId: originalId, CurrencyIsoCode: 'USD', OrderedDate: '2026-09-01T10:00:00.000+0000', CreatedDate: '2026-09-01T10:00:00.000+0000', SalesStoreId: WS1, TotalAdjustedProductAmount: 90 }]],
    [/FROM OrderItemSummary WHERE/, [{ Id: L1, Name: 'Fleece', TypeCode: 'Product', Quantity: 1, UnitPrice: 90, TotalLineAmount: 90, AdjustedLineAmount: 90, QuantityAvailableToReturn: 1, OriginalOrderItem: { UnitPrice: 100, TotalLineAmount: 100, Quantity: 1 } }]],
    [/FROM OrderItemAdjustmentLineSummary/, [{ Id: id18('0az', 1), OrderItemSummaryId: L1, Amount: -5, CreatedDate: '2026-09-04T00:00:00.000+0000' }]],
    [/OriginalOrderItemTaxLineItem\.OrderItem\.OrderId.*FROM OrderItemTaxLineItemSummary/, [{ Id: 'T', OrderItemSummaryId: L1, Amount: 2, OriginalOrderItemTaxLineItem: { Amount: 4, OrderItem: { OrderId: originalId } } }]],
    [/FROM FulfillmentOrderLineItem/, [{ Id: id18('0a4', 1), FulfillmentOrderId: FO, OrderItemSummaryId: L1 }]],
    [/FROM Shipment/, [{ Id: id18('0OB', 1), FulfillmentOrderId: FO, OrderSummaryId: OS, ActualDeliveryDate: '2026-09-06T00:00:00.000+0000', CreatedDate: '2026-09-03T00:00:00.000+0000' }]],
    [/FROM FulfillmentOrder WHERE/, [{ Id: FO, StatusCategory: 'CLOSED', ClosedDate: '2026-09-03T00:00:00.000+0000', OrderSummaryId: OS }]]];
  const { core } = fakeOrg({ objects: Object.keys(schema), schema, queries: q });
  const d = await core.policyFacts(OS);
  assert.equal(d.policyState, 'ok');
  assert.equal(d.order.CurrencyIsoCode, 'USD');
  assert.equal(d.discounted.unavailable, undefined);
  assert.deepEqual([d.policy.return.name, d.lines[0].deliveredAt, d.lines[0].delivery, d.discounted.total], ['Extended', '2026-09-06T00:00:00.000+0000', 'delivered', 17]);
  assert.deepEqual(d.lines[0].taxLines, [{ id: 'T', amount: 2 }]);
  assert.equal(d.lines[0].adjustments[0].amount, -5);
  const paged = (prefix, size, row) => {
    const rows = Array.from({ length: size }, (_, i) => ({ ...row, Id: id18(prefix, i + 1) }));
    return (query) => {
      const after = query.match(/AND Id > '([^']+)'/)?.[1], limit = Number(query.match(/LIMIT (\d+)$/)[1]);
      return rows.filter((r) => !after || r.Id > after).slice(0, limit);
    };
  };
  for (const extra of [0, 1]) {
    const reads = fakeOrg({ objects: Object.keys(schema), schema, queries: [
      [/FROM OrderItemSummary WHERE/, paged('10u', 2000 + extra, { Quantity: 1, UnitPrice: 1, TotalLineAmount: 1, OriginalOrderItem: { Quantity: 1, UnitPrice: 1, TotalLineAmount: 1 } })],
      [/FROM OrderItemAdjustmentLineSummary/, paged('0az', 6000 + extra, { OrderItemSummaryId: L1, Amount: 0, CreatedDate: '2026-09-01T10:00:00Z' })],
      [/FROM OrderItemTaxLineItemSummary/, paged('0aa', 6000 + extra, { OrderItemSummaryId: L1, Amount: 1, OriginalOrderItemTaxLineItem: { Amount: 1, OrderItem: { OrderId: originalId } } })],
      ...q] });
    const boundary = await reads.core.policyFacts(OS, { action: 'change' });
    assert.equal(!!boundary.discounted.unavailable, !!extra);
    assert.equal(reads.soql().filter((s) => /AND Id > .*LIMIT 1$/.test(s)).length, 3);
  }
  for (const action of ['return', 'cancel', 'exchange']) {
    const read = fakeOrg({ objects: Object.keys(schema), schema, queries: q });
    const facts = await read.core.policyFacts(OS, { action });
    assert.equal(facts.discounted, null);
    assert.ok(!read.soql().some((s) => /FROM OrderItem(AdjustmentLine|TaxLineItem)Summary/.test(s)));
  }
  const noAdjustmentPolicy = fakeOrg({ objects: Object.keys(schema), schema, queries: [[/FROM SOM_Adjustment_Policy__c/, []], ...q] });
  assert.equal((await noAdjustmentPolicy.core.policyFacts(OS, { action: 'change' })).discounted, null);
  assert.ok(!noAdjustmentPolicy.soql().some((s) => /FROM OrderItem(AdjustmentLine|TaxLineItem)Summary/.test(s)));
  const noTotal = { ...schema, OrderItemSummary: schema.OrderItemSummary.filter((f) => f.name !== 'TotalLineAmount') };
  const partial = await fakeOrg({ objects: Object.keys(schema), schema: noTotal, queries: q }).core.policyFacts(OS, { action: 'credit' });
  assert.equal(partial.discounted.unavailable, true);
  assert.equal(policyCheck('credit', partial, { amount: 1 }).block, true);
  const inaccessibleTaxes = fakeOrg({ objects: Object.keys(schema), schema, queries: q.filter(([re]) => !String(re).includes('FROM OrderItemTaxLineItemSummary')) });
  const missing = await inaccessibleTaxes.core.policyFacts(OS);
  assert.equal(missing.discounted.unavailable, true);
  assert.equal(policyCheck('change', missing, { taxes: [{ id: 'T', amount: 1 }] }).block, true);
  const missingAdjustmentAmount = { ...schema, OrderItemAdjustmentLineSummary: schema.OrderItemAdjustmentLineSummary.filter((field) => field.name !== 'Amount') };
  const unavailable = await fakeOrg({ objects: Object.keys(schema), schema: missingAdjustmentAmount, queries: q }).core.policyFacts(OS);
  assert.equal(unavailable.discounted.unavailable, true);
  assert.equal(policyCheck('credit', unavailable, { amount: 1 }).block, true);
  const broken = fakeOrg({ objects: Object.keys(schema), schema, queries: q.filter(([re]) => !String(re).includes('Shipment')) });
  await assert.rejects(broken.core.policyFacts(OS), /Unexpected query/);
});

// The facts the gate checks a bundle against: its catalog components, read for the main products the change adds with parts
// (ProductRelatedComponent, by ParentProductId), and only for them. An org without the object has none (every part counts);
// a read that fails throws, so the gate refuses.
test('policyFacts reads the catalog components of the bundles a change adds, and only those', async () => {
  const schema = { ...SCHEMA,
    OrderSummary: [...f('Id', 'OrderedDate', 'CreatedDate', 'TotalAdjustedProductAmount'), ref('SalesStoreId', 'SalesStore', 'WebStore')],
    OrderItemSummary: [...f('Id', 'Name', 'TypeCode', 'Quantity', 'UnitPrice', 'TotalLineAmount', 'AdjustedLineAmount'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('Product2Id', 'Product2', 'Product2'), ref('OriginalOrderItemId', 'OriginalOrderItem', 'OrderItem')],
    ProductRelatedComponent: [f('Id')[0], ref('ParentProductId', 'ParentProduct', 'Product2'), ref('ChildProductId', 'ChildProduct', 'Product2')] };
  const OS = id18('1Os', 3), KIT = id18('01t', 9), TENT = id18('01t', 1);
  const q = [...queries,
    [/FROM OrderSummary WHERE Id/, [{ Id: OS, OrderedDate: '2026-09-01T10:00:00.000+0000', CreatedDate: '2026-09-01T10:00:00.000+0000', SalesStoreId: WS1, TotalAdjustedProductAmount: 270 }]],
    [/FROM OrderItemSummary WHERE/, [{ Id: id18('10u', 9), Name: 'Tent', TypeCode: 'Product', Product2Id: TENT, Quantity: 3, UnitPrice: 90, TotalLineAmount: 270, AdjustedLineAmount: 270, OriginalOrderItem: { UnitPrice: 100 } }]],
    [/FROM ProductRelatedComponent WHERE ParentProductId IN \('01t000000000009AAA'\)/, [{ Id: id18('0dS', 1), ParentProductId: KIT, ChildProductId: TENT }]]];
  const run = (objects, extra = []) => fakeOrg({ objects, schema, queries: [...extra, ...q] });
  const { core, soql } = run(Object.keys(schema));
  const d = await core.policyFacts(OS, { bundles: [KIT, 'not an Id', KIT] });
  assert.deepEqual(d.components, [{ parentId: KIT, childId: TENT }]);
  assert.equal(d.lines[0].originalUnit, 100, 'each line’s original price comes with it');
  assert.equal(soql().filter((s) => s.includes('ProductRelatedComponent')).length, 1, 'one read, for the valid Ids');
  const none = run(Object.keys(schema));
  assert.deepEqual((await none.core.policyFacts(OS)).components, [], 'no bundle added: none read');
  assert.ok(!none.soql().some((s) => s.includes('ProductRelatedComponent')));
  const missing = run(Object.keys(schema).filter((o) => o !== 'ProductRelatedComponent'));
  assert.deepEqual((await missing.core.policyFacts(OS, { bundles: [KIT] })).components, [], 'the object isn’t there: no components, so every part counts');
  const broken = fakeOrg({ objects: Object.keys(schema), schema, queries: q.filter(([re]) => !String(re).includes('ProductRelatedComponent')) });
  await assert.rejects(broken.core.policyFacts(OS, { bundles: [KIT] }), /Unexpected query/);
});

test('the write gate checks a bundle’s parts against the catalog components it reads for them', async () => {
  const KIT = id18('01t', 9), TENT = id18('01t', 1), asked = [];
  const lines = [{ id: GATE_L, name: 'Tent', productId: TENT, type: 'Product', qty: 3, unitPrice: 100, adjusted: 300, adjustments: [] }];
  const kitAdd = (child) => ({ op: 'change.preview', orderSummaryId: GATE_OS, reason: 'Other', lines: [], add: [{ productId: KIT, name: 'Kit', groupId: id18('0ag', 1), quantity: 1, unitPrice: 50, parts: [{ productId: child, name: 'Tent', quantity: 1 }] }] });
  const run = (components) => createActions({ send: async () => ({ status: 200, body: { changeBalances: {} } }), version: '68.0',
    policy: async (id, o) => { asked.push(o); return { ...held(lines), order: { OrderedDate: new Date().toISOString(), TotalAdjustedProductAmount: 300 }, components }; } });
  await run([{ parentId: KIT, childId: TENT }]).run(kitAdd(TENT));
  assert.deepEqual(asked[0], { action: 'change', bundles: [KIT] }, 'the gate asks for the components of the bundles it adds');
  await assert.rejects(run([]).run(kitAdd(TENT)), /Refused by policy: This takes \$100\.00 off/, 'not a component: held as a plain add');
  await run(undefined).run({ op: 'change.preview', orderSummaryId: GATE_OS, reason: 'Other', lines: [{ id: GATE_L, quantity: 3, unitPrice: 100 }] });
  assert.deepEqual(asked.at(-1), { action: 'change', bundles: [] }, 'nothing added with parts: none asked for');
  const down = createActions({ send: async () => ({ status: 200, body: {} }), version: '68.0', policy: async () => { throw new Error('QUERY_TIMEOUT'); } });
  await assert.rejects(down.run(kitAdd(TENT)), (e) => e.code === 503, 'a failed read refuses, as any policy read does');
});

test('the policy objects there but unreadable are “hidden”; not there, “none”; unknowable (no Setup access), “unknown”', async () => {
  // Every describe is a 404 (the user can't see the objects); only the Tooling API knows whether they exist.
  const org = (tooling) => createCore({ instanceUrl: () => 'https://test.my.salesforce.com', request: async (p) => {
    if (p.startsWith('/tooling/query')) { assert.match(decodeURIComponent(p), /FROM CustomObject WHERE DeveloperName = 'SOM_Return_Policy'/); return tooling(); }
    throw Object.assign(new Error('NOT_FOUND'), { httpStatus: 404 });
  } });
  assert.equal((await org(() => ({ records: [{ DeveloperName: 'SOM_Return_Policy' }] })).route('/api/policies')).state, 'hidden');
  assert.equal((await org(() => ({ records: [] })).route('/api/policies')).state, 'none');
  assert.equal((await org(() => { throw Object.assign(new Error('INSUFFICIENT_ACCESS'), { httpStatus: 403 }); }).route('/api/policies')).state, 'unknown');
});

test('policy objects the user sees without their fields (field-level security) are “hidden”, not rules with no limits', async () => {
  const schema = { ...SCHEMA, SOM_Return_Policy__c: f('Id', 'Name') };
  const { core, soql } = fakeOrg({ objects: Object.keys(schema), schema, queries });
  const b = await core.route('/api/policies');
  assert.equal(b.state, 'hidden');
  assert.equal(b.available, false);
  assert.equal(soql().length, 0, 'nothing is read from objects whose rules can’t be seen');
});

test('the sample org: orders follow the store’s 60-day returns, so its 120-day-old order can’t be returned', async () => {
  const demo = createDemo({ latency: false }), acc = demo.customers()[0].accountId;
  const svc = await demo.route(`/api/service/customer/${acc}`);
  const full = await Promise.all(svc.orders.map((o) => demo.route(`/api/cs/order/${o.Id}`)));
  assert.ok(full.every((d) => d.policy.return.name === 'Extended returns: 60 days' && d.policy.return.via === 'store' && d.policy.adjust.via === 'default'));
  const age = (d) => (Date.now() - Date.parse(d.order.OrderedDate)) / 864e5;
  const old = full.find((d) => age(d) > 60), recent = full.find((d) => age(d) < 60 && d.can.return);
  assert.ok(old && recent);
  assert.equal(policyCheck('return', old).block, true);
  assert.equal(policyCheck('return', recent).breach, null);
  const book = await demo.route('/api/policies');
  assert.equal(book.available, true);
  assert.ok(book.assignments.every((a) => a.return && !a.cancel && !a.adjust), 'one kind assigned, the defaults for the rest');
});

test('the sample org refuses what a Block policy forbids, as the gate does, even when the page is bypassed', async () => {
  const demo = createDemo({ latency: false }), acc = demo.customers()[0].accountId;
  const svc = await demo.route(`/api/service/customer/${acc}`), d = await demo.route(`/api/cs/order/${svc.orders.find((o) => o.Status === 'Fulfilled').Id}`);
  const line = d.lines.find((l) => l.adjusted > 60), post = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  await assert.rejects(post({ op: 'adjust.preview', orderSummaryId: d.order.Id, reason: 'Damaged', description: '', kind: 'amount', withTax: false, lines: [{ id: line.id, value: 55 }] }), /Refused by policy/);
  assert.ok((await post({ op: 'adjust.preview', orderSummaryId: d.order.Id, reason: 'Damaged', description: '', kind: 'amount', withTax: false, lines: [{ id: line.id, value: 5 }] })).preview);
});

test('the metadata: one object per kind with the fields om-core reads, and the read permission set can read every one', () => {
  const base = new URL("../../../../org/policies/force-app/main/default/", import.meta.url);
  const objects = readdirSync(new URL('objects/', base));
  assert.deepEqual(objects.sort(), [...Object.values(POLICY_KINDS).map((k) => k.object), 'SOM_Policy_Assignment__c'].sort());
  const ps = readFileSync(new URL('permissionsets/SOM_Policies_Read.permissionset-meta.xml', base), 'utf8');
  for (const k of Object.values(POLICY_KINDS)) {
    const fields = readdirSync(new URL(`objects/${k.object}/fields/`, base)).map((x) => x.replace('.field-meta.xml', ''));
    for (const fld of [...POLICY_FIELDS.filter((x) => x.endsWith('__c')), ...k.fields]) {
      assert.ok(fields.includes(fld), `${k.object}.${fld}`);
      assert.ok(ps.includes(`<field>${k.object}.${fld}</field>`), `read permission for ${k.object}.${fld}`);
    }
    const lookup = readdirSync(new URL('objects/SOM_Policy_Assignment__c/fields/', base));
    assert.ok(lookup.includes(`${k.lookup}.field-meta.xml`), k.lookup);
  }
  assert.doesNotMatch(ps, /<allowEdit>true<\/allowEdit>|<editable>true<\/editable>/);
});

test('a bundle’s return window starts when its last part arrived', async () => {
  const schema = { ...SCHEMA,
    OrderSummary: [...f('Id', 'OrderedDate', 'CreatedDate', 'TotalAdjustedProductAmount'), ref('SalesStoreId', 'SalesStore', 'WebStore')],
    OrderItemSummary: [...f('Id', 'Name', 'TypeCode', 'Quantity', 'QuantityOrdered', 'QuantityAvailableToReturn', 'UnitPrice', 'TotalLineAmount', 'AdjustedLineAmount'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'),
      ref('MainOrderItemSummaryId', 'MainOrderItemSummary', 'OrderItemSummary')],
    FulfillmentOrderLineItem: [f('Id')[0], ref('FulfillmentOrderId', 'FulfillmentOrder', 'FulfillmentOrder'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary')],
    FulfillmentOrder: [...f('Id', 'Status', 'StatusCategory', 'ClosedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')] };
  const OS = id18('1Os', 2), KIT = id18('10u', 3), TENT = id18('10u', 4), FO1 = id18('0a3', 3), FO2 = id18('0a3', 4);
  const q = [...queries,
    [/FROM OrderSummary WHERE Id/, [{ Id: OS, OrderedDate: '2026-09-01T10:00:00.000+0000', CreatedDate: '2026-09-01T10:00:00.000+0000', SalesStoreId: WS1, TotalAdjustedProductAmount: 249 }]],
    [/FROM OrderItemSummary WHERE/, [{ Id: KIT, Name: 'Summit camp kit', TypeCode: 'Product', Quantity: 1, QuantityOrdered: 1, UnitPrice: 249, TotalLineAmount: 249, AdjustedLineAmount: 249, QuantityAvailableToReturn: 1 },
      { Id: TENT, Name: 'Trailhead 2 tent', TypeCode: 'Product', Quantity: 1, QuantityOrdered: 1, UnitPrice: 0, TotalLineAmount: 0, AdjustedLineAmount: 0, QuantityAvailableToReturn: 1, MainOrderItemSummaryId: KIT }]],
    [/FROM OrderItemAdjustmentLineSummary/, []],
    [/FROM FulfillmentOrderLineItem/, [{ Id: id18('0a4', 3), FulfillmentOrderId: FO1, OrderItemSummaryId: KIT }, { Id: id18('0a4', 4), FulfillmentOrderId: FO2, OrderItemSummaryId: TENT }]],
    [/FROM FulfillmentOrder WHERE/, [{ Id: FO1, StatusCategory: 'CLOSED', ClosedDate: '2026-09-03T00:00:00.000+0000', OrderSummaryId: OS }, { Id: FO2, StatusCategory: 'CLOSED', ClosedDate: '2026-09-10T00:00:00.000+0000', OrderSummaryId: OS }]]];
  const { core } = fakeOrg({ objects: Object.keys(schema), schema, queries: q });
  const d = await core.policyFacts(OS);
  assert.deepEqual(d.lines.map((l) => l.deliveredAt), ['2026-09-10T00:00:00.000+0000', '2026-09-10T00:00:00.000+0000']);
});
