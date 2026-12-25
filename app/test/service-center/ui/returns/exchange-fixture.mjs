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
// Isolated browser helpers for Exchange. The service fixture only permits the
// explicit operations below, so these tests cannot write outside the sample org.
import { createDemo } from '../../../../public/service-center/demo.js';
import { T0 } from '../../../../tools/browser-kit.mjs';
import { openServiceSession } from '../../../support/service-center/session.mjs';

export const ACCOUNT = 'DACC00000000001';
export const ORDER = 'DOS000000000012';
export const DAYPACK = 'DOI000000000014';
export const SOCKS = 'DP0040000000000';
export const BUNDLE_ORDER = 'DOS000000002083';
export const BUNDLE_MAIN = 'DOI000000002085';
export const exchangeOps = ['exchange.preview', 'exchange.submit'];
export const pricingOps = ['cart.build', 'cart.price', 'cart.discard'];
export const op = (name) => (call) => call.body?.op === name;
export const calls = (session, name) => session.fixture.calls.filter(op(name)).map((call) => call.body);
export const button = (scope, name) => scope.getByRole('button', { name, exact: true });
export const field = (scope, key) => scope.locator(`[data-key="${key}"]`);

export async function openExchange(t, pw, name, { account = ACCOUNT, order = ORDER, language = 'en', label = 'Exchange', operations = [...exchangeOps, ...pricingOps], ...options } = {}) {
  const demo = createDemo({ now: T0, latency: false });
  const data = await demo.route(`/api/cs/order/${order}`);
  const session = await openServiceSession(pw, name, {
    path: `/service/?lang=${language}#/c/${account}/o/${order}/exchange`,
    demo,
    operations,
    ...options,
  });
  t.after(() => session.close());
  session.page.setDefaultTimeout(12_000);
  const panel = session.page.getByRole('region', { name: label, exact: true });
  await panel.waitFor();
  return { ...session, data, panel, orderPath: `/api/cs/order/${order}`, orderHash: `#/c/${account}/o/${order}` };
}

export async function chooseExchange(session, { line = DAYPACK, quantity = '1', reason = 'Other', term = 'socks', result = /Trek socks/i } = {}) {
  await field(session.panel, `xq:${line}`).fill(quantity);
  await session.panel.getByRole('combobox', { name: 'Return reason', exact: true }).selectOption(reason);
  await field(session.panel, 'pq').fill(term);
  const hit = session.panel.locator('.presult').filter({ hasText: result }).first();
  await hit.waitFor();
  await hit.click();
  const replacement = session.panel.locator('input[data-key^="rq:"]');
  await replacement.waitFor();
  return replacement.getAttribute('data-key');
}

export async function price(session) {
  await button(session.panel, 'Price them in the store').click();
  await button(session.panel, 'Price them again').waitFor();
}

export async function preview(session) {
  await button(session.panel, 'Preview').click();
  const agreement = session.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true });
  await agreement.waitFor();
  return agreement;
}

export function assertOnly(session, operations = [...exchangeOps, ...pricingOps]) {
  session.assertHealthy();
  for (const call of session.fixture.calls.filter((call) => call.method !== 'GET')) {
    if (call.path !== '/api/cs/action' || call.method !== 'POST' || !operations.includes(call.body.op)) {
      throw new Error(`Unexpected write: ${call.method} ${call.path} (${call.body?.op || 'none'})`);
    }
  }
}
