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
import { test } from 'node:test';
import { createDemo } from '../../../../public/service-center/demo.js';
import { T0 } from '../../../../tools/browser-kit.mjs';
import { ACCOUNT, STORE, addKit, browser, cardField, openNewOrder } from './new-order-fixture.mjs';

// The sample org's stores for the customer, with Northwind Store's payment choices changed.
async function storesWith(change) {
  const path = `/api/cs/stores?account=${ACCOUNT}`;
  const json = structuredClone(await createDemo({ now: T0, latency: false }).route(path));
  change(json.stores.find((s) => s.id === STORE));
  return { path, json };
}
const payHow = (page) => page.locator('input[name="payhow"]');

test('a store that takes only Pay Now links offers the link and no card form', browser, async (t) => {
  const { path, json } = await storesWith((store) => { store.payment = false; store.payLink = true; });
  const { page, assertHealthy } = await openNewOrder(t, 'new-order-link-only', {
    setup: ({ fixture }) => fixture.respondAlways(path, { status: 200, json }) });
  await addKit(page);
  await page.getByRole('checkbox', { name: /it works once/ }).waitFor();
  assert.equal(await payHow(page).count(), 0, 'no choice to make when the link is the only way');
  assert.equal(await cardField(page, 'number').count(), 0);
  assert.equal(await page.getByRole('button', { name: /^Create payment link/ }).count(), 1);
  assertHealthy();
});

test('a store with no Pay Now offers the card alone, with no link choice', browser, async (t) => {
  const { path, json } = await storesWith((store) => { store.payLink = false; });
  const { page, assertHealthy } = await openNewOrder(t, 'new-order-card-only', {
    setup: ({ fixture }) => fixture.respondAlways(path, { status: 200, json }) });
  await addKit(page);
  await cardField(page, 'number').waitFor();
  assert.equal(await payHow(page).count(), 0);
  assert.equal(await page.getByRole('radio', { name: /Pay Now link/ }).count(), 0);
  assertHealthy();
});

test('a store that takes both lets the agent choose, and choosing the link swaps the card form for the link’s', browser, async (t) => {
  const { page, assertHealthy } = await openNewOrder(t, 'new-order-both');
  await addKit(page);
  assert.equal(await payHow(page).count(), 2);
  assert.equal(await cardField(page, 'number').count(), 1);
  await page.getByRole('radio', { name: /Pay Now link/ }).check();
  await page.getByRole('checkbox', { name: /it works once/ }).waitFor();
  assert.equal(await cardField(page, 'number').count(), 0, 'no card is asked for when the customer pays on the link');
  assertHealthy();
});
