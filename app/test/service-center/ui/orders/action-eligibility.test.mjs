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
import { createDemo } from '../../../../public/service-center/demo.js';
import { loadPlaywright, T0 } from '../../../../tools/browser-kit.mjs';
import { openNavigationSession } from '../../../support/service-center/navigation.mjs';

const pw = await loadPlaywright();
const browser = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const ACCOUNT = 'DACC00000000001', ORDER = 'DOS000000000012';

async function delivered() {
  return structuredClone(await createDemo({ now: T0, latency: false }).route(`/api/cs/order/${ORDER}`));
}

async function open(name, data, action = null) {
  const path = `/service/#/c/${ACCOUNT}/o/${ORDER}${action ? `/${action}` : ''}`;
  return openNavigationSession(pw, name, { account: ACCOUNT, order: ORDER, path,
    setup: ({ fixture }) => fixture.respondAlways(`/api/cs/order/${ORDER}`, { status: 200, json: data }) });
}

test('An unmanaged order exposes no Service action and refuses a direct action link', browser, async () => {
  const data = await delivered();
  data.managed = false; data.order.OrderLifeCycleType = 'UNMANAGED';
  data.can = Object.fromEntries(Object.keys(data.can).map((key) => [key, false]));
  const s = await open('unmanaged-order-actions', data, 'edit');
  try {
    await s.page.getByText("Order Management doesn't manage this order, so it can't be changed here.", { exact: true }).waitFor();
    assert.equal(await s.page.getByRole('toolbar', { name: 'Order actions' }).getByRole('button').count(), 0);
    assert.deepEqual(s.fixture.calls.filter((call) => call.method !== 'GET'), []);
    s.assertHealthy();
  } finally { await s.close(); }
});

for (const exchange of [true, false]) test(`Exchange availability follows the server eligibility flag (${exchange ? 'available' : 'unavailable'})`, browser, async () => {
  const data = await delivered();
  data.can.exchange = exchange;
  const s = await open(`exchange-${exchange ? 'available' : 'unavailable'}`, data, 'exchange');
  try {
    const panel = s.page.getByRole('region', { name: 'Exchange', exact: true });
    await panel.waitFor();
    if (exchange) {
      await panel.getByRole('heading', { name: 'Coming back', exact: true }).waitFor();
      assert.equal(await s.page.getByRole('button', { name: 'Preview', exact: true }).count(), 1);
    } else {
      await panel.getByText(/an exchange needs something shipped/i).waitFor();
      assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
    }
    assert.deepEqual(s.fixture.calls.filter((call) => call.method !== 'GET'), []);
    s.assertHealthy();
  } finally { await s.close(); }
});
