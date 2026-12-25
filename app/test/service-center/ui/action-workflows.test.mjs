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
// Real Service UI and its local HTTP adapter, backed by an in-memory Salesforce-shaped fixture. Never calls a real org.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openServiceSession } from '../../support/service-center/session.mjs';
import { loadPlaywright, until } from '../../../tools/browser-kit.mjs';

const pw = await loadPlaywright(), skip = pw ? false : 'Playwright is needed';
test('Cancel uses a fresh preview, customer confirmation and one HTTP submit', { skip }, async () => {
  const session = await openServiceSession(pw, 'service-cancel-http', {
    path: '/service/#/c/DACC00000000001/o/DOS000000000007/cancel', operations: ['cancel.preview', 'cancel.submit'],
  });
  const calls = session.fixture.calls;
  const { page } = session;
  try {
    assert.ok(await until(page, 'select[aria-label="Reason"]', 15000));
    const quantities = page.locator('input[data-key^="c:"]');
    await quantities.first().fill('1');
    await page.getByRole('combobox', { name: 'Reason', exact: true }).selectOption('Other');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    assert.ok(await until(page, '.pv-agree input', 10000));
    assert.equal(await page.locator('.pv-foot button.primary').isDisabled(), true, 'a preview alone cannot submit');
    await page.locator('.pv-agree input').check();
    // Changing inputs invalidates both the preview and the customer's earlier agreement.
    const changedReason = await page.getByRole('combobox', { name: 'Reason', exact: true }).evaluate((select) => [...select.options].find((option) => option.value && option.value !== 'Other').value);
    await page.getByRole('combobox', { name: 'Reason', exact: true }).selectOption(changedReason);
    assert.equal(await page.locator('.pv-agree input').count(), 0);
    assert.equal(calls.filter((c) => c.body?.op === 'cancel.submit').length, 0);
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    assert.ok(await until(page, '.pv-agree input', 10000));
    await page.locator('.pv-agree input').check();
    const [submission] = await Promise.all([
      page.waitForResponse((response) => {
        const req = response.request();
        return new URL(req.url()).pathname === '/api/cs/action'
          && req.method() === 'POST' && req.postDataJSON()?.op === 'cancel.submit';
      }),
      page.locator('.pv-foot button.primary').click(),
    ]);
    assert.equal(submission.ok(), true, 'the submit succeeds');
    await page.getByRole('heading', { name: 'Cancel items: done', exact: true }).waitFor();
    const previews = calls.filter((c) => c.body?.op === 'cancel.preview');
    const submits = calls.filter((c) => c.body?.op === 'cancel.submit');
    assert.equal(previews.length, 2); assert.equal(submits.length, 1);
    assert.equal(submits[0].body.confirm, true);
    assert.deepEqual(submits[0].body.lines, previews[1].body.lines);
    assert.equal(submits[0].body.reason, changedReason);
    assert.notEqual(previews[0].body.reason, previews[1].body.reason);
    assert.equal(submits[0].body.lines[0].quantity, 1);
    assert.deepEqual(calls.filter((c) => c.method !== 'GET').map((c) => c.path), Array(3).fill('/api/cs/action'));
    session.assertHealthy();
  } finally { await session.close(); }
});
