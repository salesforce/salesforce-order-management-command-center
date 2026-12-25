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
import { authOptions, connected, holdResponse, json, observeJson, openLocalAuth, signedOut, USER } from '../../../support/service-center/authentication.mjs';
import { CUSTOMER, ORDERS } from '../../../support/service-center/navigation.mjs';

const pw = await loadPlaywright(), options = authOptions(pw);
const orderPath = `/api/cs/order/${ORDERS.allocated}`;
const actionHash = `#/c/${CUSTOMER}/o/${ORDERS.allocated}/cancel`;

test('Service local sign-in shows loading, reports a failed connection and can retry by keyboard', options, async (t) => {
  const failedPoll = holdResponse(t);
  let attempts = 0, firstPollHeld = false;
  const path = `/service/?auth=server&lang=en&account=${CUSTOMER}`;
  const s = await openLocalAuth(t, pw, 'service-auth-local', { path, theme: 'slds-dark', handle({ path, method }) {
    if (path === '/api/login' && method === 'POST') {
      attempts++;
      return json({ ok: true });
    }
    if (path !== '/api/status' || method !== 'GET') return;
    if (attempts === 0) return json({ connected: false, alias: 'service-fixture' });
    if (attempts > 1) return json(connected);
    if (firstPollHeld) return json({ connected: false, loginInProgress: true });
    firstPollHeld = true;
    return failedPoll.respond();
  } });
  const { page } = s;
  await signedOut(page);
  assert.equal(await page.locator('#aliasName').innerText(), 'service-fixture');
  const login = page.locator('#gate [data-env=production]');
  await login.press('Enter');
  await failedPoll.started;
  await page.locator('#gateWait').waitFor();
  assert.equal(await page.locator('#app').isVisible(), false);
  assert.ok(s.calls.every((call) => !call.path.startsWith('/api/service/customer/')));
  failedPoll.release(json({ connected: false, error: 'Fixture sign-in was denied' }));
  await signedOut(page, 'Fixture sign-in was denied');
  await page.locator('#gateWait').waitFor({ state: 'hidden' });
  await login.press('Enter');
  await page.locator('#idbar').getByRole('heading', { name: 'Avery Chen', exact: true }).waitFor();
  assert.equal(await page.locator('#orgName').innerText(), USER);
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'slds-dark');
  assert.equal(new URL(page.url()).hash, `#/c/${CUSTOMER}`);
  assert.deepEqual(s.calls.filter(({ method }) => method !== 'GET').map(({ address }) => address.pathname + address.search),
    ['/api/login?env=production', '/api/login?env=production']);
  s.assertHealthy();
});

test('Service local session expiry while opening an order action leaves the sign-in gate and sends no action', options, async (t) => {
  let order;
  const s = await openLocalAuth(t, pw, 'service-auth-expired-order', {
    path: `/service/?lang=en${actionHash}`,
    setupFixture(fixture) { order = fixture.holdNext(orderPath); },
  });
  const { page } = s;
  await order.started;
  await page.locator('#work .sk').first().waitFor();
  order.release(json({ error: 'Fixture session expired' }, 401));
  await signedOut(page, 'Fixture session expired');
  assert.equal(await page.getByRole('button', { name: 'Preview', exact: true }).isVisible(), false);
  await page.evaluate((hash) => { location.hash = hash; }, `#/c/${CUSTOMER}`);
  await signedOut(page, 'Fixture session expired');
  assert.ok(s.calls.every(({ method }) => method === 'GET'));
  s.assertHealthy();
});

test('Service Disconnect during a pending preview ignores the late result and requires a new preview on reconnect', options, async (t) => {
  let preview;
  const s = await openLocalAuth(t, pw, 'service-auth-disconnect-preview', {
    path: `/service/?lang=en${actionHash}`, operations: ['cancel.preview'],
    setupFixture(fixture) { preview = fixture.holdNext((call) => call.body?.op === 'cancel.preview'); },
    setup: (page) => observeJson(page, '/api/cs/action'),
    handle({ path, method }) {
      if (method === 'POST' && ['/api/login', '/api/logout'].includes(path)) return json({ ok: true });
    },
  });
  const { page } = s;
  const quantity = page.locator('input[data-key^="c:"]').first();
  const reason = page.getByRole('combobox', { name: 'Reason', exact: true });
  const previewButton = page.getByRole('button', { name: 'Preview', exact: true });
  const enable = page.getByRole('button', { name: 'Enable live actions' });
  const consent = page.locator('.pv-agree input');
  const submit = page.locator('.pv-foot').getByRole('button', { name: 'Cancel items', exact: true });
  await quantity.fill('1');
  await reason.selectOption('Other');
  assert.match(await page.locator('#mode').innerText(), /^LIVE · .*\.my\.salesforce\.com$/);
  await previewButton.click();
  await page.getByText('Check the live org shown in the header and enable live actions first.').waitFor();
  assert.equal(s.fixture.calls.filter(({ method }) => method === 'POST').length, 0);
  await enable.click();
  await previewButton.click();
  await preview.started;
  await page.evaluate(() => { sessionStorage.setItem('omsvc.verified', '{"sample":"checked"}'); });
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await signedOut(page);
  assert.deepEqual(await page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith('omsvc.'))), []);
  assert.equal(await consent.isVisible(), false);
  assert.equal(await submit.isVisible(), false);

  await page.locator('#gate [data-env=production]').press('Enter');
  await reason.waitFor();
  assert.equal(new URL(page.url()).hash, actionHash);
  await quantity.fill('1');
  await reason.selectOption('Other');
  preview.release(); // The old request now falls through to the genuine seeded preview.
  await page.waitForFunction(() => window.authFixtureResponses.length === 1);
  assert.deepEqual(await page.evaluate(() => window.authFixtureResponses), [200]);
  assert.equal(await previewButton.isEnabled(), true);
  assert.equal(await consent.count(), 0);
  assert.equal(await submit.count(), 0);

  await enable.click();
  await previewButton.click();
  await consent.waitFor();
  await page.waitForFunction(() => window.authFixtureResponses.length === 2);
  assert.deepEqual(await page.evaluate(() => window.authFixtureResponses), [200, 200]);
  assert.equal(await consent.isChecked(), false);
  assert.equal(await submit.isDisabled(), true);
  assert.deepEqual(s.calls.filter(({ method }) => method === 'POST').map(({ path }) => path),
    ['/api/cs/action', '/api/logout', '/api/login', '/api/cs/action']);
  const previews = s.fixture.calls.filter(({ method }) => method === 'POST').map(({ body }) => body);
  assert.deepEqual(previews.map(({ op }) => op), ['cancel.preview', 'cancel.preview']);
  assert.deepEqual(previews[1], previews[0]);
  s.assertHealthy();
});
