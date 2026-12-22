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
import { createHash } from 'node:crypto';
import { loadPlaywright, UI } from '../../../../tools/browser-kit.mjs';
import { hold, json, ready, session, signedOut, USER } from '../../../support/operations-console/authentication.mjs';

const pw = await loadPlaywright(), options = { skip: UI.skip(pw), timeout: 45000 };
const org = 'https://fixture.my.salesforce.com';
const client = 'fixture-client';
const userId = '005000000000001AAA';

async function hostedSession(t, name, { path, callbackState }) {
  const exchange = hold();
  t.after(() => exchange.release(json({ error: 'Test ended' }, 400)));
  const s = await session(t, pw, name, { path, async handle(call) {
    const { address, method, request, origin } = call;
    if (address.origin !== org) return;
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
    const reply = (value, status) => ({ ...json(value, status), headers });
    if (method === 'OPTIONS') return { status: 204, headers };
    if (method === 'GET' && call.path === '/services/oauth2/authorize') {
      const callback = new URL(origin);
      callback.searchParams.set('code', 'fixture-code');
      callback.searchParams.set('state', callbackState || address.searchParams.get('state'));
      return { status: 302, headers: { location: callback.href } };
    }
    if (method === 'POST' && call.path === '/services/oauth2/token') return { ...await exchange.respond(), headers };
    if (method === 'POST' && call.path === '/services/oauth2/revoke') return reply({});
    if (request.headers().authorization !== 'Bearer fixture-access') return;
    if (method === 'POST' && call.path === '/services/data/v68.0/composite') {
      const { compositeRequest } = request.postDataJSON();
      return reply({ compositeResponse: compositeRequest.map(({ method, url, referenceId }) => {
        assert.equal(method, 'GET', 'the hosted console batches only reads');
        assert.match(url, /^\/services\/data\/v68\.0\/(?:sobjects\/\w+\/describe|query\?q=)/);
        return url.includes('/describe')
          ? { referenceId, httpStatusCode: 404, body: [{ errorCode: 'NOT_FOUND' }] }
          : { referenceId, httpStatusCode: 200, body: { totalSize: 0, done: true, records: [] } };
      }) });
    }
    if (method !== 'GET') return;
    if (call.path === '/services/data/') return reply([{ version: '68.0' }]);
    if (call.path === '/services/data/v68.0/query' && address.searchParams.get('q') === `SELECT Username FROM User WHERE Id = '${userId}'`) {
      return reply({ records: [{ Username: USER }] });
    }
    if (call.path === '/services/data/v68.0/connect/organization') return reply({ features: { multiCurrency: false, defaultCurrencyIsoCode: 'USD' } });
    if (call.path === '/services/data/v68.0/limits') return reply({ DailyApiRequests: { Max: 1000, Remaining: 990 } });
    if (/^\/services\/data\/v68\.0\/sobjects\/\w+\/describe$/.test(call.path)) return reply([{ errorCode: 'NOT_FOUND' }], 404);
    if (call.path.startsWith('/services/data/v68.0/tooling/query')) return reply({ records: [] });
  } });
  return { exchange, s };
}

for (const { mismatch, label } of [
  { mismatch: false, label: 'restores the return address and supports reload and disconnect' },
  { mismatch: true, label: 'rejects a mismatched callback' },
]) test(`Command hosted: OAuth ${label}`, options, async (t) => {
  const path = '/?auth=browser&lang=fr#dashboard/payments';
  const { exchange, s } = await hostedSession(t, mismatch ? 'command-hosted-state' : 'command-hosted-oauth', { path, callbackState: mismatch ? 'wrong-state' : null });
  const { page } = s;
  await signedOut(page);
  await page.locator('#bDomain').fill(org);
  await page.locator('#bClient').fill(client);
  await page.locator('[data-env=borg]').click();
  if (mismatch) {
    await signedOut(page, 'Sign-in could not be verified (state mismatch). Try again.');
    assert.equal(page.url(), s.url + path);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('omc.auth')), null);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('omc.pkce')), null);
    await page.evaluate(() => { location.hash = '#orders'; });
    await page.locator('#app[data-page=orders]').waitFor({ state: 'attached' });
    await signedOut(page, 'Sign-in could not be verified (state mismatch). Try again.');
    assert.deepEqual(s.calls.filter(({ path }) => path.startsWith('/services/')).map(({ path }) => path), ['/services/oauth2/authorize']);
    s.healthy();
    return;
  }

  await exchange.started;
  assert.equal(await page.locator('#app').isVisible(), false);
  const authorize = s.calls.find(({ path }) => path === '/services/oauth2/authorize').address.searchParams;
  const token = new URLSearchParams(s.calls.find(({ path }) => path === '/services/oauth2/token').request.postData());
  const verifier = token.get('code_verifier');
  assert.ok(authorize.get('state'));
  assert.equal(authorize.get('response_type'), 'code');
  assert.equal(authorize.get('client_id'), client);
  assert.equal(authorize.get('redirect_uri'), s.url + '/');
  assert.equal(authorize.get('code_challenge_method'), 'S256');
  assert.equal(authorize.get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'));
  assert.deepEqual(Object.fromEntries(token), { grant_type: 'authorization_code', code: 'fixture-code', client_id: client, redirect_uri: s.url + '/', code_verifier: verifier });
  exchange.release(json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', instance_url: org, id: org + '/id/org/' + userId }));
  await ready(page);
  assert.equal(page.url(), s.url + path);
  assert.equal(await page.locator('#orgName').innerText(), USER);
  assert.equal(await page.locator('html').getAttribute('lang'), 'fr');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('omc.pkce')), null);
  assert.ok(await page.locator('#mode [data-m="payments"][aria-current="page"]').isVisible(), 'the callback opens the restored Dashboard tab immediately');
  await page.reload();
  await ready(page);
  await page.locator('#mode [data-m="payments"][aria-current="page"]').waitFor();
  const metered = await page.evaluate(async () => {
    const { meter, route } = await import(new URL('om-command-browser.js', document.baseURI).href);
    await route('/api/limits?only=api');
    const dashboardRequest = meter.entries().findLast((entry) => entry.path === '/limits');
    const peer = new BroadcastChannel('som-meter');
    const legacyPath = '/old-tab-meter-fixture';
    const received = new Promise((resolve) => {
      const off = meter.subscribe((entry) => {
        if (entry.path !== legacyPath) return;
        off();
        resolve(entry.source);
      });
    });
    peer.postMessage({ path: legacyPath, status: 200 });
    try {
      const legacySource = await received;
      return { dashboardSource: dashboardRequest?.source, legacySource, countedSources: Object.keys(meter.snapshot().bySource) };
    } finally { peer.close(); }
  });
  assert.equal(metered.dashboardSource, 'dashboard');
  assert.equal(metered.legacySource, 'unattributed');
  assert.ok(metered.countedSources.includes('dashboard'));
  assert.ok(metered.countedSources.every((source) => ['console', 'dashboard'].includes(source)));
  assert.equal(await page.locator('#orgName').innerText(), USER);
  assert.equal(s.calls.filter(({ path }) => path === '/services/oauth2/token').length, 1);
  await page.locator('#logout').click();
  await signedOut(page);
  assert.equal(page.url(), s.url + path);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('omc.auth')), null);
  const revokes = s.calls.filter(({ path }) => path === '/services/oauth2/revoke');
  assert.deepEqual(revokes.map(({ request }) => request.postData()), ['token=fixture-refresh']);
  assert.deepEqual(s.calls.filter(({ method, path }) => method === 'POST' && path !== '/services/data/v68.0/composite').map(({ path }) => path), ['/services/oauth2/token', '/services/oauth2/revoke']);
  s.healthy();
});

test('Command hosted: OAuth opens restored Limits immediately without a reload', options, async (t) => {
  const path = '/?auth=browser&lang=fr#limits';
  const { exchange, s } = await hostedSession(t, 'command-hosted-limits', { path });
  const { page } = s;
  await signedOut(page);
  await page.locator('#bDomain').fill(org);
  await page.locator('#bClient').fill(client);
  await page.locator('[data-env=borg]').click();
  await exchange.started;
  exchange.release(json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', instance_url: org, id: org + '/id/org/' + userId }));
  await ready(page);
  assert.equal(page.url(), s.url + path);
  assert.ok(await page.locator('#mode [data-m="limits"][aria-current="page"]').isVisible(), 'the callback marks Limits as the active route immediately');
  assert.ok(await page.locator('#limits').isVisible(), 'the callback opens restored Limits immediately');
  assert.ok(await page.locator('#dash').isHidden(), 'the callback does not leave Dashboard on screen');
  assert.equal(s.calls.filter(({ path }) => path === '/services/oauth2/token').length, 1);
  s.healthy();
});
