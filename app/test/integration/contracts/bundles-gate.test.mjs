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
// The write gate (om-actions.js) holds bundles together: a request that splits one is refused before anything is sent, a
// change order can add a bundle with its parts and their links (API 68), and a swap takes a bundle down whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActions, permitted } from "../../../public/service-center/actions/om-actions.js";
import { relayChecked } from "../../support/apex-source.mjs";
import { bundlesOf } from "../../../public/shared/data/om-bundles.js";

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const OS = id18('1Os', 1), K = id18('10u', 1), T = id18('10u', 2), S = id18('10u', 3), X = id18('10u', 9), DG = id18('0ag', 1), P = id18('01t', 1), P1 = id18('01t', 2), P2 = id18('01t', 3);
const line = (id, name, partOf, q, amount = 0) => ({ id, name, partOf, ordered: q, qty: q, cancelable: q, returnable: 0, toFulfill: q, toReship: 0, status: 'ORDERED', editable: true, lineAmount: amount, adjusted: amount });
const LINES = [line(K, 'Summit camp kit', null, 2, 498), line(T, 'Trailhead 2 tent', K, 2), line(S, 'Ember stove', K, 2), line(X, 'Merino tee', null, 1, 48)];
const FACTS = { bundles: bundlesOf(LINES, []), lines: Object.fromEntries(LINES.map((l) => [l.id, { qty: l.qty, amount: l.adjusted }])), foLines: {}, returnLines: {} };
const BAL = { changeBalances: { grandTotalAmount: 10, totalExcessFundsAmount: 0 } };

function gate({ bundles = async () => FACTS, version = '68.0' } = {}) {
  const calls = [];
  const send = async (method, path, body) => { assert.ok(permitted(method, path, body), `${method} ${path}`); calls.push({ method, path, body }); return { status: 200, body: BAL }; };
  return { run: createActions({ send: relayChecked(send), version, bundles }).run, calls };
}
const cancel = (lines) => ({ op: 'cancel.preview', orderSummaryId: OS, reason: 'Other', lines: Object.entries(lines).map(([id, quantity]) => ({ id, quantity })) });

test('a split cancel is refused before anything is sent', async () => {
  const { run, calls } = gate();
  await assert.rejects(run(cancel({ [T]: 1 })), (e) => e.code === 422 && /^Refused: a bundle goes together \(Summit camp kit: its main line is missing\)$/.test(e.message));
  assert.equal(calls.length, 0);
});

test('a whole-bundle cancel goes through', async () => {
  const { run, calls } = gate();
  await run(cancel({ [K]: 1, [T]: 1, [S]: 1, [X]: 1 }));
  assert.deepEqual(calls[0].body.changeItems.map((c) => c.orderItemSummaryId), [K, T, S, X]);
});

test('a failed bundles read refuses with 503', async () => {
  const { run, calls } = gate({ bundles: async () => { throw new Error('timed out'); } });
  await assert.rejects(run(cancel({ [X]: 1 })), (e) => e.code === 503 && /bundles couldn.t be checked/.test(e.message));
  assert.equal(calls.length, 0);
});

test('an order without bundles costs no extra query', async () => {
  let asked = 0;
  const { run, calls } = gate({ bundles: async () => { asked++; return { bundles: [], lines: {}, foLines: {}, returnLines: {} }; } });
  await run(cancel({ [X]: 1 }));
  assert.deepEqual([asked, calls.length], [1, 1]);
  await assert.rejects(run({ op: 'rounding.preview', exchangeOrderId: OS, reason: 'Other', lineId: X, amount: 0.01 }), /No matching tax rounding/);
  assert.equal(asked, 1, 'rounding takes no order lines of a bundle');
});

test('a return order’s expected quantities need the order when bundles are checked', async () => {
  const { run } = gate();
  await assert.rejects(run({ op: 'roexpected.preview', returnOrderId: id18('0RO', 1), lines: [{ id: id18('0RL', 1), from: 2, quantity: 1, name: 'Kit' }] }), /Bad order Id/);
});

test('the gate reads the bundles of the order a fulfillment or return order is on', async () => {
  const seen = [], FO = id18('0a3', 1), RO = id18('0RO', 1);
  const { run } = gate({ bundles: async (...a) => { seen.push(a); return { bundles: [], lines: {}, foLines: {}, returnLines: {} }; } });
  await run({ op: 'focancel.preview', fulfillmentOrderId: FO, orderSummaryId: OS, reason: 'Other', lines: [{ id: id18('0a4', 1), orderItemSummaryId: X, quantity: 1 }] }).catch(() => {});
  await run({ op: 'receive.preview', returnOrderId: RO, orderSummaryId: OS, reason: 'Other', lines: [{ id: id18('0RL', 1), orderItemSummaryId: X, received: 1 }] }).catch(() => {});
  await run(cancel({ [X]: 1 }));
  assert.deepEqual(seen, [[OS, { fulfillmentOrderId: FO }], [OS, { returnOrderId: RO }], [OS, {}]]);
});

test('a bundle is added with its parts and links', async () => {
  const { run, calls } = gate({ bundles: null });
  await run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', add: [{ productId: P, name: 'Summit camp kit', quantity: 2, unitPrice: 249, groupId: DG,
    parts: [{ productId: P1, name: 'Trailhead 2 tent', quantity: 1 }, { productId: P2, name: 'Fuel canister', quantity: 2, componentId: id18('0dS', 1), relationshipTypeId: id18('0yo', 1) }] }] });
  const b = calls[0].body, items = b.orderItemSummaries;
  assert.deepEqual(items.map((i) => [i.changeType, i.referenceId, i.orderItemSummary.Quantity, i.orderItemSummary.TotalLineAmount, i.orderItemSummary.OrderDeliveryGroupSummaryId]),
    [['New', 'new1', 2, 498, DG], ['New', 'new2', 2, 0, DG], ['New', 'new3', 4, 0, DG]]);
  assert.deepEqual(b.orderItemSummaryRelationships, [
    { changeType: 'New', referenceId: 'rel1', orderItemSummaryRelationship: { attributes: { type: 'OrderItemSummaryRelationship' }, MainOrderItemSummaryId: '@{new1}', AssociatedOrderItemSummaryId: '@{new2}', MainOrderSummaryId: OS,
      MainOrderItemSummaryRole: 'Bundle', AssociatedOrderItemSummaryRole: 'BundleComponent', AssociatedOrderItemSumPricing: 'IncludedInBundlePrice', AssociatedQuanScaleMethod: 'Proportional' } },
    { changeType: 'New', referenceId: 'rel2', orderItemSummaryRelationship: { attributes: { type: 'OrderItemSummaryRelationship' }, MainOrderItemSummaryId: '@{new1}', AssociatedOrderItemSummaryId: '@{new3}', MainOrderSummaryId: OS,
      MainOrderItemSummaryRole: 'Bundle', AssociatedOrderItemSummaryRole: 'BundleComponent', AssociatedOrderItemSumPricing: 'IncludedInBundlePrice', AssociatedQuanScaleMethod: 'Proportional',
      ProductRelatedComponentId: id18('0dS', 1), ProductRelationshipTypeId: id18('0yo', 1) } }]);
  const add = (parts) => ({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', add: [{ productId: P, name: 'Kit', quantity: 1, unitPrice: 10, groupId: DG, parts }] });
  await assert.rejects(gate({ bundles: null, version: '66.0' }).run(add([{ productId: P1, name: 'Tent', quantity: 1 }])), /Adding a bundle needs API 68 or later/);
  await assert.rejects(gate({ bundles: null }).run(add([{ productId: P1, name: 'Tent', quantity: 1, partRole: 'SetComponent' }])), /role/);
  const { run: run2, calls: c2 } = gate({ bundles: null });
  await run2(add([{ productId: P1, name: 'Guide', quantity: 1, scale: 'Constant', included: false }]));
  assert.deepEqual([c2[0].body.orderItemSummaries[1].orderItemSummary.Quantity, c2[0].body.orderItemSummaryRelationships[0].orderItemSummaryRelationship.AssociatedOrderItemSumPricing], [1, 'NotIncludedInBundlePrice']);
});

test('swap takes a bundle down whole', async () => {
  const { run, calls } = gate();
  const swap = (lines) => run({ op: 'swap.preview', orderSummaryId: OS, reason: 'Other', lines, add: { productId: P, name: 'Merino tee', quantity: 1, unitPrice: 48, groupId: DG } });
  await swap([{ id: K, quantity: 1, from: 2, unitPrice: 249 }, { id: T, quantity: 1, from: 2, unitPrice: 0 }, { id: S, quantity: 1, from: 2, unitPrice: 0 }]);
  assert.deepEqual(calls[0].body.orderItemSummaries.filter((i) => i.changeType === 'Update').map((i) => [i.orderItemSummary.Id, i.orderItemSummary.Quantity]), [[K, 1], [T, 1], [S, 1]]);
  await assert.rejects(swap([{ id: K, quantity: 1, from: 2, unitPrice: 249 }]), /a bundle goes together/);
  await run({ op: 'swap.preview', orderSummaryId: OS, reason: 'Other', line: { id: X, quantity: 1, from: 1, unitPrice: 48 }, add: { productId: P, name: 'Tee', quantity: 1, unitPrice: 48, groupId: DG } });
});
