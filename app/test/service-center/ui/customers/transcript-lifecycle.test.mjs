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
import { createDemo } from '../../../../public/service-center/demo.js';
import { loadPlaywright, T0, UI } from '../../../../tools/browser-kit.mjs';
import { observeResponses, responseMarker, waitForResponseProcessed } from '../../../support/operations-console/data.mjs';
import { ACCOUNT, customerPaths, healthy, openCustomerPage } from '../../../support/service-center/customers.mjs';

const pw = await loadPlaywright();
const options = { skip: UI.skip(pw), timeout: 60000 };
const otherAccount = 'DACC00000000002';
const transcriptPath = (item) => `/api/cs/conversation/${item.kind}/${item.id}`;
const transcript = (who, text) => ({ status: 200, json: { entries: [
  { kind: 'message', who, text, at: new Date(T0).toISOString() },
] } });
const chat = (page, item) => page.locator('.conv .tl').filter({ hasText: item.ref });
async function chatFor(sample, account) {
  const { items } = await sample.route(customerPaths(account).conversations);
  const item = items.find((conversation) => conversation.kind === 'chat');
  assert.ok(item?.ref, `Missing demo chat for ${account}`);
  return item;
}

test('A failed transcript retries on keyboard reopen and renders the new response', options, async () => {
  const item = await chatFor(createDemo({ now: T0, latency: false }), ACCOUNT);
  const path = transcriptPath(item);
  let first, retry;
  const s = await openCustomerPage(pw, 'customer-transcript-recovery', { view: 'conversations', setup: ({ fixture }) => {
    first = fixture.holdNext(path);
    retry = fixture.holdNext(path);
  } });
  try {
    const row = chat(s.page, item), button = row.getByRole('button', { expanded: false });
    const expanded = row.getByRole('button', { expanded: true });
    const calls = () => s.fixture.calls.filter((call) => call.pathname === path);
    await button.waitFor();
    assert.equal(calls().length, 0);
    await button.press('Enter');
    await first.started;
    await expanded.waitFor();
    await row.locator('.tl-body .sk').first().waitFor();
    assert.equal(calls().length, 1);

    first.release({ status: 503, json: { error: 'Temporary transcript outage' } });
    const error = row.getByText('Temporary transcript outage', { exact: true });
    await error.waitFor();
    await expanded.press('Enter');
    await button.waitFor();
    assert.equal(await row.locator('.tl-body').count(), 0);
    assert.equal(calls().length, 1);

    await button.press('Enter');
    await retry.started;
    await row.locator('.tl-body .sk').first().waitFor();
    assert.equal(await error.count(), 0);
    retry.release(transcript('Avery Chen', 'The replacement shipment arrived.'));
    await row.locator('.transcript').getByText('The replacement shipment arrived.', { exact: true }).waitFor();
    await expanded.waitFor();
    assert.equal(await row.locator('.tl-body .sk, .tl-body .err').count(), 0);
    assert.deepEqual(calls().map((call) => call.method), ['GET', 'GET']);
    healthy(s);
  } finally { await s.close(); }
});

test('A transcript completing for another customer does not replace the currently open conversation', options, async () => {
  const sample = createDemo({ now: T0, latency: false });
  const a = await chatFor(sample, ACCOUNT), b = await chatFor(sample, otherAccount);
  const aPath = transcriptPath(a), bPath = transcriptPath(b);
  let previous, current;
  const s = await openCustomerPage(pw, 'customer-transcript-context', { view: 'conversations', setup: async ({ page, fixture }) => {
    await observeResponses(page);
    previous = fixture.holdNext(aPath);
    current = fixture.holdNext(bPath);
  } });
  try {
    const { page } = s;
    await chat(page, a).getByRole('button', { expanded: false }).click();
    await previous.started;
    await chat(page, a).locator('.tl-body .sk').first().waitFor();
    await page.evaluate((id) => { location.hash = `#/c/${id}/conversations`; }, otherAccount);
    await page.waitForURL((url) => url.hash === `#/c/${otherAccount}/conversations`);
    await page.locator('#idbar').getByRole('heading', { name: 'Jordan Diaz', exact: true }).waitFor();

    const row = chat(page, b);
    await row.getByRole('button', { expanded: false }).click();
    await current.started;
    await row.locator('.tl-body .sk').first().waitFor();
    current.release(transcript('Jordan Diaz', 'Jordan’s conversation stays open.'));
    await row.getByText('Jordan’s conversation stays open.', { exact: true }).waitFor();

    const marker = 'previous-customer-transcript';
    previous.release({ ...transcript('Avery Chen', 'Avery’s previous conversation completed.'), headers: { [responseMarker]: marker } });
    await waitForResponseProcessed(page, marker);
    await row.getByRole('button', { expanded: true }).waitFor();
    assert.equal(await row.getByText('Jordan’s conversation stays open.', { exact: true }).count(), 1);
    assert.equal(await page.locator('.conv .tl-body').count(), 1);
    assert.equal(await page.getByText('Avery’s previous conversation completed.', { exact: true }).count(), 0);
    assert.deepEqual(s.fixture.calls.filter((call) => call.pathname.startsWith('/api/cs/conversation/')).map((call) => call.pathname), [aPath, bPath]);
    healthy(s);
  } finally { await s.close(); }
});
