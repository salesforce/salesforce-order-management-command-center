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
import assert from 'node:assert/strict';
import test from 'node:test';
import { DAY_MS, LATE_DAYS, RETURN_WINDOW_DAYS, LATE_DELIVERY, TAX_RATE, hoodies, kit, newDemo, shipped, unshipped, lineOf } from './fixture.mjs';

// The returns browser tests name sample orders, lines and return orders by id. This runs without a browser, so a change to demo.js
// that moves them fails here, saying what moved, instead of as a locator timeout in CI.
const read = (id) => newDemo().route(`/api/cs/order/${id}`);

test('The shipped sample order still has the daypack, the bottle and the open return order the tests name', async () => {
  const json = await read(shipped.id);
  assert.equal(lineOf(json, shipped.daypack.id)?.name, shipped.daypack.name);
  assert.equal(lineOf(json, shipped.daypack.id).qty, 1);
  assert.equal(lineOf(json, shipped.bottle.id)?.name, shipped.bottle.name);
  assert.equal(lineOf(json, shipped.bottle.id).qty, 2);
  assert.equal(lineOf(json, shipped.daypack.id).unitPrice, shipped.daypack.unit);
  assert.equal(lineOf(json, shipped.bottle.id).unitPrice, shipped.bottle.unit);
  assert.equal(lineOf(json, shipped.daypack.id).taxLines[0].rate, TAX_RATE * 100, 'the sample sales tax refundOf() assumes');
  const ro = json.returns.find((r) => r.id === shipped.returnOrder.id);
  assert.deepEqual([ro?.number, ro?.status, ro?.receivable, ro?.lines.map((l) => l.id)], [shipped.returnOrder.number, 'Submitted', true, [shipped.returnOrder.line]]);
});

test('The kit sample order is still a bundle of a main line and five parts, with no return orders', async () => {
  const json = await read(kit.id);
  assert.equal(lineOf(json, kit.main.id)?.name, kit.main.name);
  assert.deepEqual(json.lines.slice(1).map((l) => l.id), kit.parts);
  assert.deepEqual(json.returns, []);
});

test('The hoodie sample order still has two Sun hoodies and a return order that is already received', async () => {
  const json = await read(hoodies.id);
  assert.equal(json.order.AccountId, hoodies.account);
  assert.deepEqual([lineOf(json, hoodies.hoodie.id)?.name, lineOf(json, hoodies.hoodie.id)?.qty], [hoodies.hoodie.name, 2]);
  const ro = json.returns.find((r) => r.id === hoodies.closedReturnOrder);
  assert.deepEqual([ro?.status, ro?.receivable], ['Received', false]);
});

test('The unshipped sample order is still one with nothing to return', async () => {
  const json = await read(unshipped.id);
  assert.ok(json.lines.length > 0);
  assert.equal(json.order.AccountId, unshipped.account);
  assert.equal(json.order.Status, 'Waiting to Fulfill');
  assert.ok(json.lines.every((l) => l.deliveredAt === null), 'no line has been delivered');
  // A bundle's part still reads returnable; it goes back only with its main line, which is the one that isn't.
  assert.ok(json.lines.filter((l) => !l.partOf).every((l) => l.returnable === 0), 'no line that can go back on its own');
  assert.deepEqual(json.returns, []);
});

test('The late-delivery date is past the return window and as many days before the sample clock as the tests say', async () => {
  const json = await read(shipped.id);
  assert.equal(json.policy.return.enforce, 'block');
  assert.equal(json.policy.return.days, RETURN_WINDOW_DAYS);
  assert.ok(LATE_DAYS > RETURN_WINDOW_DAYS, `${LATE_DAYS} days is past the window`);
  assert.equal(Math.floor((Date.parse(json.at) - Date.parse(LATE_DELIVERY)) / DAY_MS), LATE_DAYS, 'the sample clock is where the tests think it is');
});
