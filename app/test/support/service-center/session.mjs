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
// Real UI, local assets, isolated sample API. Demo mode keeps its page-owned sample data.
import { openSession, T0 } from '../../../tools/browser-kit.mjs';
import { createServiceFixture } from './fixture.mjs';

export async function openServiceSession(pw, name, { path = '/service/', operations, demo, setup, ...options } = {}) {
  const fixture = createServiceFixture({ operations, demo });
  const demoMode = new URL(path, 'http://fixture.invalid').searchParams.get('demo') === '1';
  let origin;
  const requestProblem = (request) => {
    const url = new URL(request.url());
    if (url.origin !== origin) return /^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname) && request.method() === 'GET'
      ? null : `External request blocked: ${request.method()} ${url.origin}${url.pathname}`;
    if (!url.pathname.startsWith('/api/') && request.method() !== 'GET') return `Unexpected asset method: ${request.method()} ${url.pathname}`;
    if (demoMode && (url.pathname.startsWith('/api/') || request.method() !== 'GET')) return `Unexpected demo request: ${request.method()} ${url.pathname}`;
  };
  try {
    const session = await openSession(pw, name, { time: T0, ...options, path, requestProblem,
      setup: async (page, context) => {
        const base = new URL(context.url);
        if (!['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) throw new Error('Service fixtures require a loopback test server');
        origin = base.origin;
        await context.context.route('**/*', async (route) => {
          const request = route.request(), url = new URL(request.url());
          if (url.origin !== origin) return route.abort();
          if (!url.pathname.startsWith('/api/')) return route.continue();
          if (demoMode) return route.abort();
          const response = await fixture.handle({ path: url.pathname + url.search, method: request.method(), body: request.postData() });
          await route.fulfill(response).catch((e) => { if (!page.isClosed()) fixture.problems.push(e.message); });
        });
        if (setup) await setup({ page, fixture });
      },
    });
    if (!demoMode && operations?.length) {
      try { await session.page.locator('#liveActions').click(); }
      catch (e) { await session.close(); throw e; }
    }
    // Check page errors, unexpected requests and fixture-policy failures together.
    const close = session.close;
    const problems = session.problems;
    let closing;
    return { ...session, fixture, assertHealthy() {
      const all = [...problems, ...fixture.problems];
      if (all.length) throw new Error(all.join('\n'));
    }, close() { fixture.dispose(); return closing ??= close(); } };
  } catch (e) { fixture.dispose(); throw e; }
}
