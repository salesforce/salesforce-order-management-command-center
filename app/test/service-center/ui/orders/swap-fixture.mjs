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
// Isolated browser fixture helpers for Swap and Adjust workflows. The service fixture owns
// every write, so the requests below never leave the in-memory sample org.
import { createDemo } from '../../../../public/service-center/demo.js';
import { T0 } from '../../../../tools/browser-kit.mjs';
import { openServiceSession } from '../../../support/service-center/session.mjs';

export const SWAP_ACCOUNT = 'DACC00000000003';
export const SWAP_ORDER = 'DOS000000000036';
export const ADJUST_ACCOUNT = 'DACC00000000001';
export const ADJUST_ORDER = 'DOS000000000007';
export const FULFILLED_ORDER = 'DOS000000000012';
export const op = (name) => (call) => call.body?.op === name;
export const actionCalls = (session, name) => session.fixture.calls.filter(op(name)).map((call) => call.body);
export const button = (scope, name) => scope.getByRole('button', { name, exact: true });
export const field = (scope, key) => scope.locator(`[data-key="${key}"]`);

export async function openAction(t, pw, name, { account, order, kind, label, operations, language = 'en', ...options }) {
  const demo = createDemo({ now: T0, latency: false });
  const data = await demo.route(`/api/cs/order/${order}`);
  const orderPath = `/api/cs/order/${order}`;
  const session = await openServiceSession(pw, name, {
    path: `/service/?lang=${language}#/c/${account}/o/${order}/${kind}`,
    demo,
    operations,
    ...options,
  });
  t.after(() => session.close());
  session.page.setDefaultTimeout(12000);
  const panel = session.page.getByRole('region', { name: label, exact: true });
  await panel.waitFor();
  return { ...session, data, panel, orderPath, orderHash: `#/c/${account}/o/${order}` };
}

export async function chooseReason(session, reason = 'Other') {
  await session.panel.getByRole('combobox', { name: 'Reason', exact: true }).selectOption(reason);
  return reason;
}

export async function chooseSwap(session, { line, quantity = '1', term = 'socks', result = /Trek socks/i, variant = null } = {}) {
  const source = line || session.data.lines.find((item) => item.name === 'Merino tee');
  await chooseReason(session);
  await field(session.panel, 'line').selectOption(source.id);
  await field(session.panel, 'sq').fill(quantity);
  await field(session.panel, 'pq').fill(term);
  const hit = session.panel.locator('.presult').filter({ hasText: result }).first();
  await hit.waitFor();
  await hit.click();
  if (variant) {
    const select = field(session.panel, 'sv:Size');
    await select.waitFor();
    const named = session.page.waitForResponse((response) => new URL(response.url()).pathname.startsWith('/api/cs/product/'));
    await select.selectOption(variant);
    await named;
  }
  await field(session.panel, 'sp').waitFor();
  return source;
}

export async function preview(session) {
  await button(session.panel, 'Preview').click();
  const agreement = session.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true });
  await agreement.waitFor();
  return agreement;
}

export function assertOnly(session, operations) {
  session.assertHealthy();
  for (const call of session.fixture.calls.filter((call) => call.method !== 'GET')) {
    if (call.path !== '/api/cs/action' || call.method !== 'POST' || !operations.includes(call.body.op)) {
      throw new Error(`Unexpected write: ${call.method} ${call.path} (${call.body?.op || 'none'})`);
    }
  }
}
