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
import { T0 } from '../../../../tools/browser-kit.mjs';
import { createDemo } from '../../../../public/service-center/demo.js';
import { allocated, kit, shipped, warehouse } from './fixture.mjs';

// The fulfillment browser tests name sample orders, fulfillment orders and warehouses by id. This runs without a browser, so a change
// to demo.js that moves them fails here, saying what moved, instead of as a locator timeout in CI.
const sample = { now: T0, latency: false };
const expected = [
  ['allocated', allocated, { status: 'Allocated', location: 'Reno DC', locationId: warehouse.reno, total: 212.16 }],
  ['shipped', shipped, { status: 'Fulfilled', location: 'Columbus DC', locationId: warehouse.columbus, total: 215.41 }],
  ['kit', kit, { status: 'Fulfilled', location: 'Reno DC', locationId: warehouse.reno, total: 316.08 }],
];

for (const [name, order, fo] of expected) {
  test(`The ${name} sample order is still the one the fulfillment tests name`, async () => {
    const json = await createDemo(sample).route(`/api/cs/order/${order.id}`);
    assert.equal(json.fulfillment.length, 1);
    const [actual] = json.fulfillment;
    assert.deepEqual(
      { id: actual.id, number: actual.number, status: actual.status, location: actual.location, locationId: actual.locationId, total: actual.total },
      { id: order.fulfillmentId, number: order.number, ...fo },
    );
    assert.deepEqual(
      actual.lines.map((line) => ({ id: line.id, orderItemSummaryId: line.orderItemSummaryId, quantity: line.qty })),
      order.lines,
    );
  });
}
