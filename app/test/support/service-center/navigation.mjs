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
// Navigation sessions keep the foundation's default deny-all write policy unless a test explicitly opts in.
import assert from 'node:assert/strict';
import { openServiceSession } from './session.mjs';
import { hashOf } from '../../../public/service-center/routes.js';

export const CUSTOMER = 'DACC00000000001';
export const ORDERS = { approved: 'DOS000000000001', allocated: 'DOS000000000007', delivered: 'DOS000000000012', bundle: 'DOS000000002073', large: 'DOS000000000061' };

export async function openNavigationSession(pw, name, { account = CUSTOMER, order = ORDERS.delivered, view = 'details', ...options } = {}) {
  const session = await openServiceSession(pw, name, { path: `/service/${hashOf.order(account, order, view)}`, ...options });
  session.page.setDefaultTimeout(10000);
  return session;
}

// Wait for both the address and the visible destination; observing a request alone is not readiness.
export async function goOrder(session, { account = CUSTOMER, order = ORDERS.delivered, number = '00035786', view = 'details' } = {}) {
  const hash = hashOf.order(account, order, view);
  await session.page.evaluate((value) => { location.hash = value; }, hash);
  await session.page.waitForURL((url) => url.hash === hash);
  await session.page.getByRole('heading', { name: `Order ${number}`, exact: true }).waitFor();
  await session.page.getByRole('tab', { name: new RegExp(`^${view === 'details' ? 'Details' : view === 'activity' ? 'Activity' : 'Timeline'}`), selected: true }).waitFor();
}

export async function goRecord(session, record, { account = record.accountId || CUSTOMER } = {}) {
  const hash = hashOf.record(account, record.obj, record.id);
  await session.page.evaluate((value) => { location.hash = value; }, hash);
  await session.page.waitForURL((url) => url.hash === hash);
  await session.page.locator('.rec-page').getByRole('heading', { name: `${record.label} ${record.title || ''}`.trim(), exact: true }).waitFor();
  await session.page.locator('.crumbs [aria-current="page"]').waitFor();
}

export async function followLink(page, link, { keyboard = false } = {}) {
  const hash = await link.getAttribute('href');
  assert.ok(hash?.startsWith('#/c/'), 'record navigation stays in Service Console');
  if (keyboard) { await link.focus(); await page.keyboard.press('Enter'); }
  else await link.click();
  await page.waitForURL((url) => url.hash === hash);
}

export function assertReadOnly(session) {
  session.assertHealthy();
  assert.ok(session.fixture.calls.length > 0, 'the browser exercised the sample API');
  assert.deepEqual(session.fixture.calls.filter((call) => call.method !== 'GET'), [], 'navigation never submits an action');
}
