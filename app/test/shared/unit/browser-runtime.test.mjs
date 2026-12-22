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
import { createBrowser } from '../../../public/shared/transport/browser-runtime.js';
import { CONFIG } from '../../../public/shared/transport/om-config.js';

const org = 'https://fixture.my.salesforce.com';
const refreshPath = '/services/oauth2/token', revokePath = '/services/oauth2/revoke';
const key = 'omc.auth', oldToken = 'fixture-access', oldRefresh = 'fixture-refresh';
const newToken = 'fixture-renewed-access', newRefresh = 'fixture-renewed-refresh';
const nextSession = { access_token: newToken, refresh_token: newRefresh };

function fakeBrowser(t, { signedIn = true, actionScope } = {}) {
  const storage = new Map();
  if (signedIn) {
    storage.set(key, JSON.stringify({ accessToken: oldToken, refreshToken: oldRefresh, domain: org,
      instanceUrl: org, clientId: 'fixture-client', apiVersion: '68.0', scope: 'chatbot_api' }));
  }
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k),
  } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'sessionStorage', descriptor);
    else delete globalThis.sessionStorage;
  });
  const browser = createBrowser({
    createCore: ({ request }) => ({
      route: (url) => url === '/api/agent/info' ? { agent: { id: '0Xx000000000001' } } : request(url),
      reset() {},
    }),
    loadActions: async () => ({ createActions: ({ send }) => ({ run: () => send('POST', '/fixture-action', {}, actionScope) }) }),
  });
  t.after(() => browser.meter.close());
  return { browser, auth: () => JSON.parse(storage.get(key) ?? 'null') };
}

const paths = [
  ['reads', (browser) => browser.route('/api/console/core'), () => Response.json({ ready: true })],
  ['actions', (browser) => browser.route('/api/cs/action', { method: 'POST', body: '{}' }), () => Response.json({ ready: true })],
  ['Agentforce', (browser) => browser.route('/api/agent/session', { method: 'POST' }), () => Response.json({ sessionId: 'fixture-session' })],
];
const temporary = [
  ['a rate limit', () => Response.json({ error_description: 'fixture provider note' }, { status: 429 }), 429, 429],
  ['an outage', () => Response.json({ error: 'temporarily_unavailable' }, { status: 502 }), 503, 502],
  ['a network failure', () => { throw new TypeError('fixture network detail'); }, 503, undefined],
];

for (const [path, request, ok] of paths) test(`browser ${path} keep OAuth auth when a refresh hits a temporary failure`, async (t) => {
  const agentEnabled = CONFIG.agentEnabled;
  CONFIG.agentEnabled = path === 'Agentforce';
  t.after(() => { CONFIG.agentEnabled = agentEnabled; });
  const { browser, auth } = fakeBrowser(t);
  browser.enableActions();
  let failure, exchanges = 0;
  const tokens = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith(refreshPath)) {
      exchanges++;
      return failure ? failure() : Response.json(nextSession);
    }
    const token = options.headers.Authorization;
    tokens.push(token);
    return token === `Bearer ${oldToken}` ? Response.json([], { status: 401 }) : ok();
  });

  for (const [name, fail, code, status] of temporary) {
    failure = fail;
    await assert.rejects(() => request(browser), (error) => {
      assert.equal(error.message, 'Could not refresh your Salesforce session. Try again.');
      assert.equal(error.code, code, name);
      assert.equal(error.httpStatus, status);
      if (path === 'Agentforce') assert.equal(error.kind, 'retry');
      return true;
    });
    assert.equal(browser.status().connected, true);
    assert.equal(auth()?.refreshToken, oldRefresh);
  }

  failure = null;
  await request(browser);
  assert.equal(auth()?.refreshToken, newRefresh);
  assert.equal(exchanges, 4);
  assert.deepEqual(tokens, [...Array(4).fill(`Bearer ${oldToken}`), `Bearer ${newToken}`]);
});

test('browser action keeps the fulfillment precondition when retrying after OAuth refresh', async (t) => {
  const fulfillmentModifiedAt = '2026-12-10T10:00:00.000Z';
  const { browser } = fakeBrowser(t, { actionScope: { fulfillmentModifiedAt } });
  const writes = [];
  browser.enableActions();
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    if (url.endsWith(refreshPath)) return Response.json(nextSession);
    writes.push({ authorization: headers.Authorization, precondition: headers['If-Unmodified-Since'] });
    return headers.Authorization === `Bearer ${oldToken}` ? Response.json([], { status: 401 }) : Response.json({ ready: true });
  });

  await browser.route('/api/cs/action', { method: 'POST', body: '{}' });
  assert.deepEqual(writes, [
    { authorization: `Bearer ${oldToken}`, precondition: 'Thu, 10 Dec 2026 10:00:00 GMT' },
    { authorization: `Bearer ${newToken}`, precondition: 'Thu, 10 Dec 2026 10:00:00 GMT' },
  ]);
});

test('browser OAuth discards a confirmed invalid refresh grant and hides provider text', async (t) => {
  const { browser, auth } = fakeBrowser(t);
  t.mock.method(globalThis, 'fetch', async (url) => url.endsWith(refreshPath)
    ? Response.json({ error: 'invalid_grant', error_description: 'fixture private provider detail' }, { status: 400 })
    : Response.json([], { status: 401 }));
  await assert.rejects(() => browser.route('/api/console/core'), { code: 401, message: 'Your session expired. Sign in again.' });
  assert.equal(browser.status().connected, false);
  assert.equal(auth(), null);
});

test('browser OAuth disconnect stops a retry after a pending read fails', async (t) => {
  const { browser } = fakeBrowser(t);
  const read = Promise.withResolvers(), started = Promise.withResolvers();
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith(revokePath)) return Response.json({});
    reads++;
    started.resolve();
    return read.promise;
  });

  const request = assert.rejects(() => browser.route('/api/console/core'), {
    code: 401, message: 'Your session expired. Sign in again.',
  });
  await started.promise;
  await browser.logout();
  read.reject(new TypeError('fixture transient failure'));
  await request;
  assert.equal(reads, 1);
});

test('browser OAuth disconnect clears auth while revocation is pending and drops a late refresh', async (t) => {
  const { browser, auth } = fakeBrowser(t), revokes = [];
  const refresh = Promise.withResolvers(), refreshStarted = Promise.withResolvers(), revoked = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith(refreshPath)) {
      refreshStarted.resolve();
      return refresh.promise;
    }
    if (url.endsWith(revokePath)) {
      revokes.push(options.body.get('token'));
      if (revokes.length === 1) return revoked.promise;
      return Response.json({});
    }
    return Response.json([], { status: 401 });
  });
  const request = assert.rejects(() => browser.route('/api/console/core'), { code: 401 });
  await refreshStarted.promise;

  const logout = browser.logout();
  assert.equal(browser.status().connected, false);
  assert.equal(auth(), null);
  assert.deepEqual(revokes, [oldRefresh]);

  refresh.resolve(Response.json(nextSession));
  await request;
  assert.equal(auth(), null);
  assert.deepEqual(revokes, [oldRefresh, newRefresh]);
  revoked.reject(new TypeError('fixture network detail'));
  await logout;
});

for (const [name, search, expected] of [
  ['a provider refusal', '?error=access_denied&error_description=Fixture%20OAuth%20detail&state=other', 'Sign-in was not completed. Try again.'],
  ['a state mismatch', '?code=fixture-code&state=other', 'Sign-in could not be verified (state mismatch). Try again.'],
]) {
  test(`Service OAuth callback returns its own message for ${name}`, async (t) => {
    const { browser, auth } = fakeBrowser(t, { signedIn: false });
    const redirect = Promise.withResolvers();
    const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
    const origin = 'https://app.example.invalid';
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin, search, pathname: '/', replace: redirect.resolve } });
    t.after(() => {
      if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
      else delete globalThis.location;
    });
    t.mock.method(globalThis, 'fetch', () => assert.fail('An invalid callback must not exchange credentials'));

    const back = 'service/?auth=browser&lang=fr#/c/001000000000001';
    sessionStorage.setItem('omc.pkce', JSON.stringify({ verifier: 'fixture-verifier', domain: org,
      state: 'fixture-state', clientId: 'fixture-client', back }));
    const destination = await Promise.race([browser.completeLogin(), redirect.promise]);
    assert.equal(destination, origin + '/' + back);
    assert.equal(browser.takeLoginError(), expected);
    assert.equal(browser.takeLoginError(), null);
    assert.equal(sessionStorage.getItem('omc.pkce'), null);
    assert.equal(auth(), null);
  });
}
