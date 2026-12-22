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
// A delayed local Salesforce connection check must leave the sign-in controls available.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { launchChrome, loadPlaywright, openSession, UI, until } from '../../../tools/browser-kit.mjs';
import { startHost } from '../../../node/shared/host.mjs';
import { openEvaluationPage } from '../../../tools/shared/agent-check.mjs';
import { PUBLIC_SOURCES } from '../../../public/source-layout.js';

const pw = await loadPlaywright();

test('opening the local session lets the browser use the local console API', { skip: UI.skip(pw) }, async (t) => {
  let opening;
  const server = startHost({
    port: 0, announce: (url) => { opening = new URL(url); },
    createCore: () => ({}),
    connectionFactory: () => ({ getConn: async () => null }),
  });
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const browser = await launchChrome(pw);
  const page = await browser.newPage();
  try {
    opening.hostname = '127.0.0.1';
    const origin = opening.origin;
    const statusResponse = () => page.waitForResponse((res) => new URL(res.url()).pathname === '/api/status');
    const refused = statusResponse();
    await page.goto(origin);
    assert.equal((await refused).status(), 401);
    const authorized = statusResponse();
    await openEvaluationPage(page, { opening: opening.href, base: origin }, '/');
    assert.equal((await authorized).status(), 200);
    await page.waitForURL(origin + '/');
    const [cookie] = await page.context().cookies(origin + '/api/status');
    assert.equal(cookie.name, `omcLocalSession-${opening.port}`);
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.sameSite, 'Strict');
    if (Object.hasOwn(PUBLIC_SOURCES, 'service/index.html')) {
      const service = statusResponse();
      await page.goto(origin + '/service/');
      assert.equal((await service).status(), 200);
    }
  } finally {
    await browser.close();
  }
});

test('local sign-in stays visible while the connection status request is pending', { skip: UI.skip(pw) }, async () => {
  let pendingStatus;
  const session = await openSession(pw, 'local-connection-pending', {
    path: '/',
    setup: (page) => page.route('**/api/status', (route) => { pendingStatus = route; }),
  });
  try {
    assert.ok(await until(session.page, '#gate:not(.hide)'), 'show sign-in before Salesforce connection status resolves');
    assert.ok(pendingStatus, 'the connection status request is still intercepted');
    assert.equal(await session.page.locator('#app').isVisible(), false);
    assert.equal(await session.page.locator('#gateErr').isVisible(), false);
    assert.equal(await session.page.locator('#gate h1').innerText(), 'Connect your Order Management org');
  } finally {
    await pendingStatus?.abort().catch(() => {});
    await session.close();
  }
});
