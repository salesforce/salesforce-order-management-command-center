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
import { openSession, T0 } from '../../../tools/browser-kit.mjs';
import { demoData, demoFilters, demoHistory, demoOrder } from '../../../public/operations-console/console-demo.js';

export const USER = 'fixture@example.invalid';
export const ORDER = demoData().stream.data[0].Id;
export const connected = { connected: true, username: USER, instanceUrl: 'https://fixture.my.salesforce.com' };
export const json = (value, status = 200) => ({ status, json: value });
export const ready = (page) => page.locator('#app:not(.hide):not(.loading) #updated').waitFor();
export async function signedOut(page, error) {
  await page.locator('#gate').waitFor();
  if (error) await page.locator('#gateErr').getByText(error, { exact: true }).waitFor();
  assert.equal(await page.locator('#app').isVisible(), false);
  assert.equal(await page.locator('#drawer').isVisible(), false);
}

export function hold() {
  const { promise: started, resolve: start } = Promise.withResolvers();
  const { promise: answer, resolve: release } = Promise.withResolvers();
  return { started, release, respond() { start(); return answer; } };
}

// All org and local API traffic is answered here. Unexpected routes are recorded and aborted.
export async function session(t, pw, name, { path = '/', handle, setup, theme }) {
  const calls = [], blocked = [];
  const s = await openSession(pw, name, { path, time: T0, theme, requestProblem: () => null,
    setup: async (page, { url, context }) => {
      const base = new URL(url);
      assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'Command auth fixtures require a loopback server');
      const origin = base.origin;
      await context.route('**/*', async (route) => {
        const request = route.request(), address = new URL(request.url());
        if (/^fonts\.(googleapis|gstatic)\.com$/.test(address.hostname)) return route.abort();
        const local = address.origin === origin;
        const call = { address, path: address.pathname, method: request.method(), request, local, origin };
        if (!local || call.path.startsWith('/api/')) calls.push(call);
        try {
          const response = await handle(call);
          if (response) return await route.fulfill(response);
          if (local && call.method === 'GET' && !call.path.startsWith('/api/')) return await route.continue();
          blocked.push(`${call.method} ${address.origin}${call.path}`);
          return await route.abort();
        } catch (error) {
          if (!page.isClosed()) blocked.push(error.message);
          await route.abort().catch(() => {});
        }
      });
      await setup?.(page);
    },
  });
  t.after(() => s.close());
  s.page.setDefaultTimeout(8000);
  return { ...s, calls, healthy() { assert.deepEqual([...s.problems, ...blocked], []); } };
}

export function localReads({ local, method, path }) {
  if (!local || method !== 'GET') return;
  if (path === '/api/me') return json({ language: 'en', locale: 'en_US' });
  if (path === '/api/filters') return json(demoFilters());
  if (path === '/api/console') return json(demoData());
  if (path === '/api/console/org-country') return json({ country: 'US' });
  if (path === `/api/order/${ORDER}`) return json(demoOrder(ORDER));
  if (path === `/api/order/${ORDER}/history`) return json(demoHistory(ORDER));
  if (path === '/api/agent/info') return json({ agent: null });
}
