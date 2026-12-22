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
import { demoData } from '../../../../public/operations-console/console-demo.js';
import { commandDataTestOptions, consoleOrders, openCommandData } from '../../../support/operations-console/data.mjs';

const pw = await loadPlaywright();

test('Command Refresh holds the last good payload and range labels on failure and Retry redraws the selected range', commandDataTestOptions(pw), async (t) => {
  const s = await openCommandData(t, pw, 'command-refresh-retry', { theme: 'slds-light' });
  const { page } = s;
  const orders = consoleOrders(page);
  const lastOrders = await orders.innerText();
  const board = page.locator('#sbSub');
  const lastLabel = await board.innerText();
  const stream = page.locator('#stream tbody');
  const lastStream = await stream.innerText();

  const range = s.next('/api/console');
  await page.locator('#range [data-v="7d"]').click();
  await range.expectQuery({ range: '7d', money: 'record' });
  const refresh = s.next('/api/console');
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await refresh.expectQuery({ range: '7d', money: 'record' });
  assert.equal(await page.getByRole('status', { name: 'Refreshing' }).isVisible(), true);
  assert.equal(await orders.innerText(), lastOrders);
  assert.equal(await board.innerText(), lastLabel);

  await refresh.reply({ error: 'Orders service unavailable' }, 503);
  await range.reply(demoData('7d'));
  const banner = page.locator('#banner');
  assert.equal(await banner.getAttribute('role'), 'status');
  assert.match(await banner.innerText(), /last 7 days.*last 90 days/i);
  assert.match(await banner.innerText(), /Orders service unavailable/);
  assert.equal(await page.locator('#updated').innerText(), 'Refresh failed');
  assert.equal(await orders.innerText(), lastOrders);
  assert.equal(await board.innerText(), lastLabel);
  assert.equal(await stream.innerText(), lastStream);

  const retry = s.next('/api/console');
  await banner.getByRole('button', { name: 'Retry' }).press('Enter');
  await retry.expectQuery({ range: '7d', money: 'record' });
  const replacement = demoData('7d');
  replacement.stream.data[0].OrderNumber = '99007001';
  replacement.statusBoard = { ok: false, error: 'Status counts unavailable' };
  await retry.reply(replacement);
  await stream.getByText('99007001', { exact: true }).waitFor();
  assert.match(await board.innerText(), /last 7 days/i);
  assert.equal(await orders.locator('.v').innerText(), replacement.kpis.data.orders.toLocaleString('en-US'));
  await page.locator('#board').getByText('Status counts unavailable', { exact: false }).waitFor();
  assert.equal(await banner.isVisible(), false);
  assert.equal(await page.getByRole('status', { name: 'Refreshing' }).isVisible(), false);
  assert.equal(await page.locator('#refresh').evaluate((node) => node === document.activeElement), true);
  s.healthy();
});
