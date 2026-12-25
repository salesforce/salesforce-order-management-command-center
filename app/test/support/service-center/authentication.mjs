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
import { openSession, T0, UI } from '../../../tools/browser-kit.mjs';
import { createServiceFixture } from './fixture.mjs';

export const authOptions = (pw) => ({ skip: UI.skip(pw), timeout: 45000 });
export const USER = 'service-agent@example.invalid';
export const connected = { connected: true, username: USER, instanceUrl: 'https://fixture.my.salesforce.com' };
export const json = (value, status = 200) => ({ status, json: value });

export function holdResponse(t) {
  const { promise: started, resolve: start } = Promise.withResolvers();
  const { promise: answer, resolve: release } = Promise.withResolvers();
  t.after(() => release(json({ error: 'Fixture closed' }, 503)));
  return { started, release, respond() { start(); return answer; } };
}

// Observe when the app consumes a held JSON response. The next task runs
// after the app's promise continuations and lets a test assert the resulting UI.
export function observeJson(page, pathname) {
  return page.addInitScript((path) => {
    const fetch = window.fetch.bind(window);
    window.authFixtureResponses = [];
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      const url = new URL(response.url);
      if (url.origin === location.origin && url.pathname === path) {
        const read = response.json.bind(response);
        response.json = async () => {
          const body = await read();
          setTimeout(() => window.authFixtureResponses.push(response.status), 0);
          return body;
        };
      }
      return response;
    };
  }, pathname);
}

export async function signedOut(page, error) {
  await page.locator('#gate').waitFor();
  if (error) await page.locator('#gateErr').getByText(error, { exact: true }).waitFor();
  assert.equal(await page.locator('#app').isVisible(), false);
}

// The local host serves assets only. Every request to an API or a fictional org
// must be answered by the test, even if its browser reports a legitimate error.
export async function openAuthSession(t, pw, name, { path, theme, setup, handle, server }) {
  const calls = [], blocked = [];
  const session = await openSession(pw, name, {
    path, theme, server, time: T0, requestProblem: () => null,
    async setup(page, { context, url }) {
      const base = new URL(url);
      assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname));
      await context.route('**/*', async (route) => {
        const request = route.request(), address = new URL(request.url());
        const local = address.origin === base.origin;
        const call = { request, address, path: address.pathname, method: request.method(), local, origin: base.origin };
        if (call.method === 'GET' && /^fonts\.(googleapis|gstatic)\.com$/.test(address.hostname)) return route.abort();
        if (!local || call.path.startsWith('/api/')) calls.push(call);
        try {
          const response = await handle(call);
          if (response) return await route.fulfill(response);
          if (local && call.method === 'GET' && !call.path.startsWith('/api/')) return await route.continue();
          blocked.push(`${call.method} ${address.origin}${call.path}`);
          await route.abort();
        } catch (error) {
          if (!page.isClosed()) blocked.push(error.message);
          await route.abort().catch(() => {});
        }
      });
      await setup?.(page);
    },
  });
  t.after(() => session.close());
  session.page.setDefaultTimeout(8000);
  return { ...session, calls, assertHealthy() { assert.deepEqual([...session.problems, ...blocked], []); } };
}

export async function openLocalAuth(t, pw, name, { operations, setupFixture, handle, ...options }) {
  const fixture = createServiceFixture({ operations });
  t.after(() => fixture.dispose());
  setupFixture?.(fixture);
  const session = await openAuthSession(t, pw, name, { ...options, async handle(call) {
    if (!call.local || !call.path.startsWith('/api/')) return;
    const override = await handle?.(call);
    return override || fixture.handle({ path: call.path + call.address.search, method: call.method, body: call.request.postData() });
  } });
  return { ...session, fixture, assertHealthy() {
    session.assertHealthy();
    assert.deepEqual(fixture.problems, []);
  } };
}
