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
import { loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { demoDash, demoData } from '../../../../public/operations-console/console-demo.js';
import { commandDataTestOptions, consoleOrders, openCommandData } from '../../../support/operations-console/data.mjs';

const pw = await loadPlaywright();

test('Command view reads keep the newest Dashboard failure after earlier Dashboard and map successes', commandDataTestOptions(pw), async (t) => {
  const s = await openCommandData(t, pw, 'command-view-race', { theme: 'slds-dark' });
  const { page } = s;
  const mapBefore = await consoleOrders(page).textContent();
  const map = s.next('/api/console');
  await page.locator('#range [data-v="7d"]').click();
  await map.expectQuery({ range: '7d', money: 'record' });
  const dashboard = s.next('/api/dashboard');
  await page.getByRole('link', { name: /^Customers(?:\s|$)/ }).click();
  await dashboard.expectQuery({ period: 'mtd', money: 'record' });

  // An earlier response can also finish while the active request is pending.
  await map.reply(demoData('7d'));
  assert.equal(await page.getByRole('status', { name: 'Refreshing' }).isVisible(), true);
  const current = s.next('/api/dashboard');
  await page.locator('#period [data-v="qtd"]').click();
  await current.expectQuery({ period: 'qtd', money: 'record' });
  await current.reply({ error: 'Quarterly totals unavailable' }, 503);
  const banner = page.locator('#banner');
  await banner.getByRole('button', { name: 'Retry' }).waitFor();
  assert.equal(await banner.getAttribute('role'), 'alert');
  assert.match(await banner.innerText(), /Customers/);
  assert.match(await banner.innerText(), /Quarterly totals unavailable/);

  await dashboard.reply(demoDash('mtd'));
  assert.equal(await consoleOrders(page).textContent(), mapBefore);
  assert.equal(await page.locator('#dash').isVisible(), true);
  assert.equal(await page.locator('#dTiles .kpi').count(), 0);
  assert.equal(await page.locator('#period [data-v="qtd"]').getAttribute('aria-pressed'), 'true');
  assert.match(await banner.innerText(), /Quarterly totals unavailable/);
  s.healthy();
});
