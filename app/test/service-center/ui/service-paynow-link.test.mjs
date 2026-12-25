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
// End-to-end test of OM Service Console's Pay Now link in demo mode: New order offers the link, it's made for the cart and shown with
// its address, can't be left behind by Start over while active, is paid on the stand-in page, and the customer's page then lists
// it as Paid. Keeps a video: app/artifact/ui-test-videos/service-paynow-link.webm. Same setup and switches as walkthrough.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadPlaywright, until } from '../../../tools/browser-kit.mjs';
import { openServiceSession } from '../../support/service-center/session.mjs';
const pw = await loadPlaywright();
const skip = pw ? false : 'Playwright is needed (PLAYWRIGHT=<path to playwright-core/index.mjs>)';
const ACCOUNT = 'DACC00000000001';

test('a Pay Now link is made on New order, paid by the customer, and listed on their page', { skip }, async () => {
  const session = await openServiceSession(pw, 'service-paynow-link', { path: '/service/?demo=1' });
  const { page, url } = session;
  const step = (fn) => fn();
  let stage = 'open Service Console';
  try {
    assert.ok(await until(page, '#q, #fq', 15000), 'OM Service Console drew');
    await step(() => page.goto(`${url}/service/?demo=1#/c/${ACCOUNT}/new`));

    stage = 'choose store and product';
    // The demo customer's default store takes Pay Now links.
    // The stock picker appears after the initial availability lookup redraws the form.
    await page.getByLabel('Check stock in', { exact: true }).waitFor({ timeout: 15000 });
    const store = page.getByLabel('Store', { exact: true });
    assert.equal(await store.inputValue(), 'D0ZE00000000001');
    await page.getByRole('searchbox', { name: 'Add products from Northwind Store' }).fill('kit');
    const kit = page.locator('button.presult', { hasText: 'Summit camp kit' }).first();
    // Stock redraws the search results. Wait for the demo kit's availability before clicking its row.
    await kit.locator('.stock').waitFor();
    await step(() => kit.click());
    await page.getByRole('row').filter({ hasText: 'Summit camp kit' }).first().waitFor();

    stage = 'choose Pay Now and create link';
    // Card or link: the link.
    const how = page.getByRole('radiogroup', { name: 'How the customer pays' });
    await how.waitFor({ timeout: 20000 });
    await step(() => how.getByRole('radio', { name: /Pay Now link/ }).check());
    await step(() => page.getByLabel(/it works once/).check());
    await step(() => page.getByRole('button', { name: /Create payment link/ }).click());

    // The link is shown, to copy; the order is locked, and Start over waits for the link to end.
    stage = 'wait for created payment link';
    const address = page.locator('[data-key="link:url"]');
    await address.waitFor({ timeout: 15000 });
    const paymentUrl = await address.inputValue();
    assert.match(paymentUrl, /#\/paynow-demo\/\w+/);
    assert.equal(await page.getByRole('button', { name: 'Start over' }).count(), 0, 'not while the link is active');
    assert.ok(await page.getByRole('button', { name: 'Copy link' }).isVisible());

    stage = 'pay on the customer page';
    // The customer pays on the link's page (the demo's stand-in for Salesforce Payments').
    await step(() => page.goto(paymentUrl));
    await step(() => page.getByRole('button', { name: /Pay as the customer/ }).click());
    await page.locator('.paynow [role="status"]').filter({ hasText: /Paid/ }).waitFor({ timeout: 10000 });

    stage = 'verify Paid link on customer page';
    // Back on their page, the link is listed as Paid, with no address.
    await step(() => page.goto(`${url}/service/?demo=1#/c/${ACCOUNT}`));
    const card = page.locator('section.paylinks');
    await card.waitFor({ timeout: 15000 });
    assert.match(await card.innerText(), /Paid/);
    assert.ok(!/paynow-demo/.test(await card.innerText()), 'the list never shows the address');
    session.assertHealthy();
  } catch (error) {
    // CI reports the outer case's location; preserve the original failure and add the failing UI stage.
    const state = await page.locator('#work, #home').allInnerTexts().then((parts) => parts.join('\n')).catch(() => '(page unavailable)');
    error.message = `Pay Now stage: ${stage}; URL: ${page.url()}\n${error.message}\nVisible sample UI: ${state.slice(0, 2500)}`;
    throw error;
  } finally {
    await session.close();
  }
});
