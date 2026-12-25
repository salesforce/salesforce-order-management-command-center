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
// Customer browser tests use isolated sample records and explicitly permitted customer actions only.
import assert from 'node:assert/strict';
import { openServiceSession } from './session.mjs';
export const ACCOUNT = 'DACC00000000001';
export const customerPaths = (account = ACCOUNT) => ({
  service: `/api/service/customer/${account}`,
  account: `/api/account/${account}`,
  cases: `/api/cs/cases/${account}`,
  conversations: `/api/cs/conversations/${account}`,
});
export function demoOrder(orders, id) {
  const order = orders.find((item) => item.Id === id);
  assert.ok(order, `Missing demo order ${id}`);
  return order;
}
export const isFind = (q) => (c) => c.pathname === '/api/cs/find' && new URL(c.path, 'http://fixture.invalid').searchParams.get('q') === q;
export const isOp = (op) => (c) => c.body?.op === op;
export const submits = (s) => s.fixture.calls.filter(isOp('customer.submit'));
export async function openCustomers(pw, name, options = {}) {
  const s = await openServiceSession(pw, name, options);
  s.page.setDefaultTimeout(10000);
  await s.page.locator('#fq').waitFor();
  return s;
}
export async function search(s, q) {
  const response = s.page.waitForResponse((r) => { const u = new URL(r.url()); return u.pathname === '/api/cs/find' && u.searchParams.get('q') === q; });
  await Promise.all([response, s.page.locator('#fq').fill(q)]);
}
export async function openCreate(s, q = 'new.caller@example.com') {
  await search(s, q);
  await s.page.locator('.find-result').getByRole('button', { name: 'Create a new customer', exact: true }).click();
  await s.page.locator('.newcust').waitFor();
}
export async function fillFields(s, fields) {
  for (const [key, value] of Object.entries(fields)) await s.page.locator(`[data-key="nc-${key}"]`).fill(value);
}
export async function checkCustomer(s) {
  await s.page.getByRole('button', { name: /Check for duplicates|Check again/, exact: true }).click();
  await s.page.locator('.nc-res').waitFor();
}
export async function customerReady(s, id = ACCOUNT, name = 'Avery Chen') {
  await s.page.waitForURL((u) => u.hash === `#/c/${id}`);
  await s.page.locator('#idbar').getByRole('heading', { name, exact: true }).waitFor();
}
export function healthy(s, { writes = false } = {}) {
  s.assertHealthy();
  if (!writes) assert.deepEqual(s.fixture.calls.filter((c) => c.method !== 'GET'), []);
}

export async function openCustomerPage(pw, name, { account = ACCOUNT, view = '', query = '', ...options } = {}) {
  const s = await openServiceSession(pw, name, { path: `/service/${query}#/c/${account}${view ? '/' + view : ''}`, ...options });
  s.page.setDefaultTimeout(10000);
  return s;
}
