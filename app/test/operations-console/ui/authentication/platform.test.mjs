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
import { loadPlaywright, UI } from '../../../../tools/browser-kit.mjs';
import { frameUrl } from '../../../../../org/console-app/force-app/main/default/lwc/somConsoleFrame/frameUrl.js';
import { hold, json, session, signedOut, USER } from '../../../support/operations-console/authentication.mjs';

const pw = await loadPlaywright(), options = { skip: UI.skip(pw), timeout: 45000 };
const platform = 'https://fixture--c.my.salesforce.app';
const app = '/app/c__SOM_Console';
const parent = '/command-auth-record-fixture';
const id = '1Os000000000001AAA';
const number = '00001234';
const appRead = '/services/apexrest/somconsole';
const csrf = '/services/data/v68.0/ui-api/session/csrf';
const identity = '/services/data/v68.0/chatter/users/me';
const expired = [{ errorCode: 'INVALID_SESSION_ID', message: 'Session expired' }];
const notFound = [{ errorCode: 'NOT_FOUND' }];
const order = { Id: id, OrderNumber: number, Status: 'Activated', OrderedDate: '2026-10-26T12:00:00Z', GrandTotalAmount: 123.45 };

function describe(object) {
  return object === 'OrderSummary'
    ? json({ name: object, fields: Object.keys(order).map((name) => ({ name })) })
    : json(notFound, 404);
}
function query(soql) {
  assert.match(soql, /^SELECT\s/i);
  const records = new RegExp(` FROM OrderSummary WHERE Id = '${id}'`, 'i').test(soql) ? [order] : [];
  return json({ totalSize: records.length, done: true, records });
}

for (const expires of [false, true]) test(`Command platform: framed order ${expires ? 'shows sign-in when the app session has expired' : 'waits for platform identity and loads the requested tab'}`, options, async (t) => {
  const boot = hold(), details = hold();
  t.after(() => {
    boot.release(json(expired, 401));
    details.release(json({ totalSize: 0, done: true, records: [] }));
  });
  let tokenReads = 0, identityReads = 0, orderReads = 0;
  const frameAddress = frameUrl(platform + app, id, 'timeline');
  const s = await session(t, pw, expires ? 'command-platform-expired' : 'command-platform-order', { path: parent,
    handle(call) {
      const { address, path, method, request, local, origin } = call;
      if (local && method === 'GET' && path === parent) {
        return { contentType: 'text/html', body: `<!doctype html><title>Order record fixture</title><iframe title="Command order" width="1200" height="800" src="${frameAddress.replaceAll('&', '&amp;')}"></iframe>` };
      }
      if (address.origin !== platform) return;
      if (method === 'GET' && (path === app || /\.(?:js|css|svg|png|woff2)$/.test(path) && !path.startsWith('/services/'))) {
        // Serve the repository assets at a fictional app domain. The only upstream HTTP here is loopback.
        const localPath = path === app ? '/' : path.replace(/^\/app\//, '/');
        assert.ok(!localPath.startsWith('/api/'));
        return fetch(origin + localPath + address.search, { redirect: 'error' }).then(async (response) => ({
          status: response.status, contentType: response.headers.get('content-type') || 'application/octet-stream',
          body: Buffer.from(await response.arrayBuffer()),
        }));
      }
      if (path === csrf && method === 'GET') return json({ csrfToken: `fixture-csrf-${++tokenReads}` });
      const token = request.headers()['x-csrf-token'];
      assert.equal(token, `fixture-csrf-${tokenReads}`);
      if (path === identity && method === 'GET') {
        return ++identityReads === 1 ? boot.respond() : json(expired, 401);
      }
      if (path === appRead + '/features' && method === 'GET') return json({ multiCurrency: false, defaultCurrencyIsoCode: 'USD', connect: false });
      if (path.startsWith(appRead + '/describe/') && method === 'GET') return describe(path.split('/').at(-1));
      if (path === appRead + '/query' && method === 'GET') {
        const soql = address.searchParams.get('q');
        if (soql.includes(`FROM OrderSummary WHERE Id = '${id}'`) && ++orderReads === 1) return details.respond();
        return query(soql);
      }
      if (path === appRead + '/batch' && method === 'POST') {
        const { items } = request.postDataJSON();
        return json({ results: items.map((item) => {
          assert.ok(item.describe || item.q, 'the batch contains only describes and SELECTs');
          const response = item.describe ? describe(item.describe) : query(item.q);
          return { status: response.status, body: response.json };
        }) });
      }
      if (path === '/services/data/v68.0/graphql' && method === 'POST') {
        assert.match(request.postDataJSON().query, /^\s*query\b/);
        return json({ data: { uiapi: { aggregate: {} } } });
      }
    },
    setup: (page) => page.addInitScript((host) => {
      if (location.origin !== host) return;
      addEventListener('DOMContentLoaded', () => {
        const banner = document.createElement('sf-session-banner');
        banner.textContent = 'Salesforce fixture session';
        document.body.append(banner);
      });
    }, platform),
  });
  const frame = s.page.frameLocator('iframe[title="Command order"]');
  const apiCalls = () => s.calls
    .filter(({ request }) => ['fetch', 'xhr'].includes(request.resourceType()))
    .map(({ method, path }) => [method, path]);
  const handshake = [['GET', csrf], ['GET', identity]];
  await boot.started;
  assert.equal(await frame.locator('#app').isVisible(), false);
  assert.equal(await frame.locator('#drawer').isVisible(), false);
  assert.deepEqual(apiCalls(), handshake);
  if (expires) {
    boot.release(json(expired, 401));
    await signedOut(frame, 'Your Salesforce session has expired. Reload the page.');
    assert.equal(await frame.locator('#gate .opts:visible').count(), 0);
    assert.equal(await frame.locator('#logout').isVisible(), false);
    assert.equal(tokenReads, 2);
    assert.equal(identityReads, 2);
    assert.deepEqual(apiCalls(), [...handshake, ...handshake]);
  } else {
    boot.release(json({ username: USER }));
    await details.started;
    await frame.locator('#drawer').getByText('Loading…', { exact: true }).waitFor();
    assert.equal(await frame.locator('.org sf-session-banner').innerText(), 'Salesforce fixture session');
    assert.equal(await frame.locator('#logout').isVisible(), false);
    details.release(query(`SELECT Id FROM OrderSummary WHERE Id = '${id}'`));
    await frame.getByRole('tab', { name: 'Timeline', selected: true }).waitFor();
    assert.equal(await frame.locator('#drawer .hd b').innerText(), number);
    await frame.locator('#oBody').getByText('Order placed', { exact: true }).first().waitFor();
    assert.equal(tokenReads, 1);
  }
  assert.ok(s.page.frames().some((child) => child.url() === frameAddress));
  s.healthy();
});
