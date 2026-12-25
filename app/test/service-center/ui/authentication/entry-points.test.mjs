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
import { authOptions } from '../../../support/service-center/authentication.mjs';
import { CUSTOMER, ORDERS, assertReadOnly } from '../../../support/service-center/navigation.mjs';
import { openServiceSession } from '../../../support/service-center/session.mjs';

const pw = await loadPlaywright(), options = authOptions(pw);

test('Service account query opens its customer with the standalone header', options, async (t) => {
  const s = await openServiceSession(pw, 'service-auth-account-link', { path: `/service/?lang=en&account=${CUSTOMER}` });
  t.after(() => s.close());
  const { page } = s;
  page.setDefaultTimeout(8000);
  await page.locator('#idbar').getByRole('heading', { name: 'Avery Chen', exact: true }).waitFor();
  assert.equal(new URL(page.url()).hash, `#/c/${CUSTOMER}`);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).waitFor();
  await page.locator('#q').waitFor();
  assertReadOnly(s);
});

test('Service embedded order query hides the header and preserves the order over Back and reload', options, async (t) => {
  const order = ORDERS.delivered, hash = `#/c/${CUSTOMER}/o/${order}`;
  const s = await openServiceSession(pw, 'service-auth-embedded-link', { path: `/service/?lang=en&order=${order}&embed=1` });
  t.after(() => s.close());
  const { page } = s;
  page.setDefaultTimeout(8000);
  const heading = page.getByRole('heading', { name: 'Order 00035786', exact: true });
  await heading.waitFor();
  assert.equal(new URL(page.url()).hash, hash);
  assert.equal(await page.locator('.top').isVisible(), false);
  await page.locator('#liveEmbed #mode').getByText('LIVE · fixture.my.salesforce.com', { exact: true }).waitFor();
  assert.equal(await page.locator('#liveEmbed #liveActions').isVisible(), true);
  const beforeTimeline = page.url();
  await page.getByRole('tab', { name: /^Timeline/ }).press('Enter');
  await page.getByRole('tab', { name: /^Timeline/, selected: true }).waitFor();
  await page.goBack();
  await page.waitForURL(beforeTimeline);
  await page.getByRole('tab', { name: /^Details/, selected: true }).waitFor();
  await page.reload();
  await heading.waitFor();
  assert.equal(page.url(), beforeTimeline);
  assert.equal(await page.locator('.top').isVisible(), false);
  assertReadOnly(s);
});

for (const [suffix, label] of [
  ['&order=short&account=bad-id', 'query'],
  ['#/c/bad-id/o/DOS000000000012/cancel', 'hash'],
]) {
  test(`Service malformed ${label} entry falls back to customer search without opening a record`, options, async (t) => {
    const s = await openServiceSession(pw, `service-auth-invalid-${label}`, { path: '/service/?lang=en' + suffix });
    t.after(() => s.close());
    const { page } = s;
  page.setDefaultTimeout(8000);
    await page.locator('#fq').waitFor();
    await page.locator('#fq:focus').waitFor();
    assert.equal(await page.locator('#work').isVisible(), false);
    assert.ok(s.fixture.calls.every(({ pathname }) => ['/api/status', '/api/agent/info'].includes(pathname)));
    assertReadOnly(s);
  });
}
