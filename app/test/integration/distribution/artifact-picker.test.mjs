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
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadPlaywright, openSession, UI } from '../../../tools/browser-kit.mjs';
import { buildHtml } from '../../../tools/operations-console/build-artifact.mjs';

const pw = await loadPlaywright();

test('the Console can chat and the edit artifact can move a pick and show a blocked clipboard prompt', { skip: UI.skip(pw), timeout: 30000 }, async () => {
  const html = buildHtml();
  const session = await openSession(pw, 'edit-artifact-interaction', {
    path: '/?demo=1',
    async setup(page) {
      await page.route('**/edit-artifact.html', (route) => route.fulfill({ contentType: 'text/html', body: html }));
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { value: {
          async writeText() { throw new Error('Clipboard blocked in this fixture'); },
        } });
      });
    },
  });
  try {
    const { page } = session;
    await page.locator('#app:not(.hide):not(.loading) #board h3').first().waitFor();
    await page.locator('#agentBtn').click();
    const panel = page.locator('#agentPanel');
    const prompt = panel.locator('[data-p]').first();
    const question = await prompt.innerText();
    await prompt.click();
    await panel.locator('.agent-m.bot:not(.typing)').waitFor();
    assert.equal(await panel.locator('.agent-m.me').innerText(), question);
    await panel.getByRole('button', { name: 'New chat' }).click();
    assert.equal(await panel.locator('.agent-m.me').count(), 0);
    await panel.getByRole('button', { name: 'Close' }).click();
    assert.equal(await panel.isVisible(), false);

    await page.goto(new URL('/edit-artifact.html', page.url()).href);
    await page.locator('#app:not(.hide):not(.loading) #board h3').first().waitFor();
    await page.locator('.omc-edit-btn').click();
    await page.locator('#board h3').first().click();
    const dialog = page.getByRole('dialog', { name: 'Edit request' });
    await dialog.getByRole('button', { name: 'Move', exact: true }).click();
    await page.locator('#exList').click({ position: { x: 2, y: 2 } });
    await dialog.getByRole('button', { name: 'after' }).click();
    await dialog.getByRole('textbox', { name: 'Note' }).fill('Move the status board');
    await dialog.getByRole('button', { name: 'Add' }).click();
    await page.getByRole('button', { name: 'Copy as prompt' }).click();
    const output = page.getByRole('textbox', { name: 'Prompt to copy' });
    await output.waitFor();
    assert.match(await output.inputValue(), /MOVE · Operations Console › .*\[#board\].* → after Operations Console › .*\[#exList\]/);
    assert.match(await output.inputValue(), /Note: Move the status board/);
    await page.getByRole('button', { name: 'Remove pick 1' }).click();
    assert.equal(await output.isVisible(), false);
    await page.locator('.omc-edit-btn[aria-pressed="true"]').click();
    for (const [id, label] of [['orders', 'Orders'], ['fulfillment-orders', 'Fulfillment Orders']]) {
      await page.evaluate((pageId) => { location.hash = '#' + pageId; }, id);
      await page.locator('#stream th').first().waitFor();
      await page.locator('.omc-edit-btn').click();
      await page.locator('#stream th').first().click();
      await dialog.getByRole('textbox', { name: 'Note' }).fill('Update the table');
      await dialog.getByRole('button', { name: 'Add' }).click();
      await page.getByRole('button', { name: 'Copy as prompt' }).click();
      assert.ok((await output.inputValue()).includes(`Operations Console (${label}) ›`));
      await page.getByRole('button', { name: 'Remove pick 1' }).click();
      await page.locator('.omc-edit-btn[aria-pressed="true"]').click();
    }
    await page.locator('#mode [data-m="orders"]').click();
    await page.locator('#pOrders').waitFor();
    await page.locator('.omc-edit-btn').click();
    await page.locator('#pOrders').locator('..').locator('h2').click();
    await dialog.getByRole('textbox', { name: 'Note' }).fill('Update order analytics');
    await dialog.getByRole('button', { name: 'Add' }).click();
    await page.getByRole('button', { name: 'Copy as prompt' }).click();
    assert.match(await output.inputValue(), /Orders › .*\[#pOrders\]/);
    await page.getByRole('button', { name: 'Remove pick 1' }).click();
    await page.locator('.omc-edit-btn[aria-pressed="true"]').click();
    await page.locator('#mode [data-m="payments"]').click();
    await page.locator('#pMoney').waitFor();
    await page.locator('.omc-edit-btn').click();
    await page.locator('#pMoney').locator('..').locator('h2').click();
    await dialog.getByRole('textbox', { name: 'Note' }).fill('Update payment analytics');
    await dialog.getByRole('button', { name: 'Add' }).click();
    await page.getByRole('button', { name: 'Copy as prompt' }).click();
    assert.match(await output.inputValue(), /Payments › .*\[#pMoney\]/);
    assert.deepEqual(session.problems, []);
  } finally { await session.close(); }
});
