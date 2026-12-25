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
import { loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { authOptions, holdResponse, json, observeJson, openAuthSession, signedOut, USER } from '../../../support/service-center/authentication.mjs';
import { CUSTOMER } from '../../../support/service-center/navigation.mjs';

const pw = await loadPlaywright(), options = authOptions(pw);
const platform = 'https://fixture--c.my.salesforce.app';
const app = '/app/c__SOM_Service';
const entry = '/service-auth-platform-fixture';
const csrf = '/services/data/v68.0/ui-api/session/csrf';
const identity = '/services/data/v68.0/chatter/users/me';
const apex = '/services/apexrest/somconsole';
const relay = '/services/apexrest/somservice/call';
const newOrder = `#/c/${CUSTOMER}/new`;
const absent = [{ errorCode: 'NOT_FOUND' }];
const expired = [{ errorCode: 'INVALID_SESSION_ID' }];
const access = (authorized) => json({ status: 200, body: { authorized } });

function readResult(item) {
  if (item.describe) return json(absent, 404);
  assert.match(item.q, /^SELECT\s/i);
  return json({ totalSize: 0, done: true, records: [] });
}

// Serve the repository's assets at the fictional platform origin using loopback HTTP only.
// The local source layout keeps Service assets in /service/, so give the iframe that asset base.
async function platformAsset(origin, address, path) {
  const response = await fetch(origin + (path === app ? '/service/' : path.slice(4)) + address.search, { redirect: 'error' });
  const body = path === app ? (await response.text()).replace('<head>', '<head><base href="/app/service/">')
    : Buffer.from(await response.arrayBuffer());
  return { status: response.status, contentType: response.headers.get('content-type') || 'application/octet-stream', body };
}

function platformReads(path, method, address, request) {
  if (path === apex + '/features' && method === 'GET') return json({ multiCurrency: false, connect: false });
  if (path.startsWith(apex + '/describe/') && method === 'GET') return readResult({ describe: path.split('/').at(-1) });
  if (path === apex + '/query' && method === 'GET') return readResult({ q: address.searchParams.get('q') });
  if (path === apex + '/batch' && method === 'POST') {
    return json({ results: request.postDataJSON().items.map((item) => {
      const result = readResult(item);
      return { status: result.status, body: result.json };
    }) });
  }
  if (path === '/services/data/v68.0/graphql' && method === 'POST') {
    assert.match(request.postDataJSON().query, /^\s*query\b/);
    return json({ data: { uiapi: { aggregate: {} } } });
  }
}

function addSessionBanner(page) {
  return page.addInitScript((host) => {
    if (location.origin !== host) return;
    document.addEventListener('DOMContentLoaded', () => {
      const banner = document.createElement('sf-session-banner');
      banner.textContent = 'Salesforce fixture session';
      document.body.append(banner);
    });
  }, platform);
}

async function openPlatform(t, name, { boot, checkAccess, hash = '' }) {
  let identities = 0;
  const s = await openAuthSession(t, pw, name, {
    path: entry,
    async handle({ address, path, method, origin, request, local }) {
      if (local && method === 'GET' && path === entry) {
        const src = platform + app + '?lang=en' + hash;
        return { contentType: 'text/html', body: `<!doctype html><iframe title="Service app" width="1100" height="760" src="${src}"></iframe>` };
      }
      if (address.origin !== platform) return;
      if (method === 'GET' && (path === app || /^\/app\/(?:service|service-center|shared|composition)\//.test(path) || path === '/app/tokens.css')) {
        return platformAsset(origin, address, path);
      }
      if (path === csrf && method === 'GET') return json({ csrfToken: 'fixture-csrf' });
      assert.equal(request.headers()['x-csrf-token'], 'fixture-csrf');
      if (path === identity && method === 'GET') return ++identities === 1 ? boot.respond() : json(expired, 401);
      if (path === relay && method === 'POST') {
        const body = request.postDataJSON();
        assert.deepEqual(body, { method: 'GET', path: '/self-check' }, 'only the read-only access check goes to the relay');
        return checkAccess();
      }
      return platformReads(path, method, address, request);
    },
    async setup(page) {
      await observeJson(page, relay);
      await addSessionBanner(page);
    },
  });
  const frame = s.page.frameLocator('iframe[title="Service app"]');
  const api = () => s.calls.filter((call) => call.address.origin === platform && call.path.startsWith('/services/'));
  return { ...s, frame, api };
}

test('Service platform waits for Salesforce identity and shows an expired connection without CLI sign-in', options, async (t) => {
  const boot = holdResponse(t);
  const s = await openPlatform(t, 'service-platform-expired', { boot });
  await boot.started;
  assert.equal(await s.frame.locator('#app').isVisible(), false);
  assert.deepEqual(s.api().map(({ path }) => path), [csrf, identity]);
  boot.release(json(expired, 401));
  await signedOut(s.frame, 'Your Salesforce session has expired. Reload the page.');
  assert.equal(await s.frame.locator('#gate .opts:visible').count(), 0);
  assert.deepEqual(s.api().map(({ path }) => path), [csrf, identity, csrf, identity]);
  s.assertHealthy();
});

async function accessHandoff(frame) {
  await frame.locator('#mode').getByText('In Salesforce', { exact: true }).waitFor();
  assert.equal(await frame.locator('#orgName').innerText(), USER);
  assert.equal(await frame.locator('#logout').isVisible(), false);
  await frame.locator('.top .org sf-session-banner').getByText('Salesforce fixture session', { exact: true }).waitFor();
  const handoff = frame.getByRole('region', { name: 'New order', exact: true });
  const check = handoff.getByRole('button', { name: 'Check again' });
  await check.waitFor();
  assert.equal(await handoff.getByRole('link', { name: 'Allow access' }).getAttribute('href'),
    'https://fixture.lightning.force.com/lightning/settings/personal/ExternalCredentials/home');
  assert.equal(await handoff.getByRole('link', { name: 'Or open it in the full app' }).getAttribute('href'),
    'http://localhost:5178/service/' + newOrder);
  return { handoff, check };
}

for (const leave of [false, true]) {
  test(`Service platform authorization recheck ${leave ? 'respects navigation while waiting' : 'opens only the requested new order screen'}`, options, async (t) => {
    const boot = holdResponse(t), recheck = holdResponse(t);
    let checks = 0;
    const s = await openPlatform(t, leave ? 'service-platform-access-leave' : 'service-platform-access', {
      boot, hash: newOrder, checkAccess: () => {
        checks++;
        if (checks < 3) return access(false);
        return recheck.respond();
      },
    });
    const { frame, page } = s;
    await boot.started;
    assert.equal(await frame.locator('#app').isVisible(), false);
    boot.release(json({ username: USER }));
    const { handoff, check } = await accessHandoff(frame);
    await check.press('Enter');
    await handoff.getByText('Not allowed yet. Allow access, then check again.', { exact: true }).waitFor();
    await check.press('Enter');
    await recheck.started;
    await handoff.getByText('Checking…', { exact: true }).waitFor();
    const child = page.frames().find((candidate) => new URL(candidate.url()).origin === platform);
    const readStore = () => s.api().some(({ path, request }) => path === apex + '/describe/WebStore'
      || (path === apex + '/batch' && request.postDataJSON().items.some(({ describe }) => describe === 'WebStore')));
    assert.equal(readStore(), false);
    if (leave) {
      await child.evaluate(() => { location.hash = '#/'; });
      await frame.locator('#fq').waitFor();
    }
    recheck.release(access(true));
    await child.waitForFunction(() => window.authFixtureResponses.length === 3);
    if (leave) {
      await frame.locator('#fq').waitFor();
      assert.equal(await handoff.count(), 0);
      assert.equal(readStore(), false);
      assert.equal(new URL(child.url()).hash, '#/');
      await child.evaluate((hash) => { location.hash = hash; }, newOrder);
    }
    await frame.getByText('No store can take an order for this customer.', { exact: true }).waitFor();
    assert.equal(await handoff.count(), 0);
    assert.equal(new URL(child.url()).hash, newOrder);
    assert.equal(readStore(), true);
    assert.equal(checks, 3);
    s.assertHealthy();
  });
}
