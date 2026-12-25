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
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPlaywright, until } from '../../../tools/browser-kit.mjs';
import { openServiceSession } from '../../support/service-center/session.mjs';
const pw = await loadPlaywright(), skip = pw ? false : 'Playwright is needed';

test('Service foundation: two browser sessions keep mock state and request records separate', { skip }, async (t) => {
  const sessions = await Promise.all(['service-isolated-a', 'service-isolated-b'].map(async (name) => {
    const session = await openServiceSession(pw, name);
    t.after(() => session.close());
    return session;
  }));
  try {
    for (const s of sessions) assert.ok(await until(s.page, '#fq', 15000));
    const [a, b] = sessions;
    a.fixture.respondNext('/api/cs/me?isolation=1', { status: 200, json: { marker: 'only-a' } });
    const answer = await a.page.evaluate(() => fetch('/api/cs/me?isolation=1').then((r) => r.json()));
    assert.equal(answer.marker, 'only-a');
    assert.equal(b.fixture.calls.filter((c) => c.path.includes('isolation=1')).length, 0);
    assert.notEqual(a.fixture, b.fixture, 'sessions own separate sample fixtures even with a shared BASE_URL');
    assert.notEqual(a.page.context(), b.page.context(), 'browser storage and cookies are isolated per session');
    a.assertHealthy(); b.assertHealthy();
  } finally { await Promise.all(sessions.map((s) => s.close())); }
});

test('Service foundation: browser requests can be held reordered and failed without reaching an org', { skip }, async () => {
  const s = await openServiceSession(pw, 'service-held-reads');
  try {
    const old = s.fixture.holdNext('/api/cs/me?read=old'), next = s.fixture.holdNext('/api/cs/me?read=new');
    const a = s.page.evaluate(() => fetch('/api/cs/me?read=old').then((r) => r.json()));
    await old.started;
    const b = s.page.evaluate(() => fetch('/api/cs/me?read=new').then((r) => r.json()));
    await next.started;
    next.release({ status: 200, json: { language: 'fr' } });
    assert.equal((await b).language, 'fr');
    old.release({ status: 503, json: { error: 'Fixture outage' } });
    assert.equal((await a).error, 'Fixture outage');
    s.assertHealthy();
    const outside = 'https://must-not-reach-an-org.invalid/api/private';
    const directive = await s.page.evaluate(async (url) => {
      const violation = new Promise((resolve) => {
        const timeout = setTimeout(() => resolve(null), 5000);
        document.addEventListener('securitypolicyviolation', (event) => {
          if (event.blockedURI === url || event.blockedURI === new URL(url).origin) {
            clearTimeout(timeout);
            resolve(event.effectiveDirective);
          }
        });
      });
      await fetch(url).catch(() => null);
      return violation;
    }, outside);
    assert.equal(directive, 'connect-src', 'Service CSP blocks the fetch before it reaches the request guard');
    s.assertHealthy();

    // Exercise the fixture guard from a loopback test document without the Service page's CSP.
    const probePage = new URL('/fixture-network-probe.html', s.page.url()).href;
    await s.page.route(probePage, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Fixture network probe</title>' }));
    await s.page.goto(probePage);
    await Promise.all([
      s.page.waitForEvent('requestfailed', { predicate: (request) => request.url() === outside, timeout: 5000 }),
      s.page.evaluate((url) => fetch(url).catch(() => null), outside),
    ]);
    assert.throws(() => s.assertHealthy(), /External request blocked/);
  } finally { await s.close(); }
});

test('Service foundation: setup failures close the opened browser context', { skip }, async () => {
  let page;
  await assert.rejects(openServiceSession(pw, 'service-setup-failure', { setup: (s) => { page = s.page; throw new Error('Fixture setup failed'); } }), /Fixture setup failed/);
  assert.ok(page.isClosed());
});

test('Service foundation: closing a session releases held routes and closes the page', { skip }, async () => {
  const s = await openServiceSession(pw, 'service-pending-close');
  const held = s.fixture.holdNext('/api/cs/me?close=1');
  const response = s.page.evaluate(() => fetch('/api/cs/me?close=1').then((r) => r.json())).catch(() => null);
  try { await held.started; } finally { await s.close(); }
  await response;
  await s.close(); // repeated cleanup must not save coverage or close browser resources twice
  assert.ok(s.page.isClosed());
  assert.equal((await s.fixture.handle({ path: '/api/status' })).status, 503);
});
