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
import test from 'node:test';
import { agreement, assertRefusedSubmit, assertRejectedPreview, assertSingleSubmit, assertUnsureSubmit, assertWaitsForRead, bodies, browser, eventually, finished, memo, openPayments, previewWithConsent, primary, variant } from './fixture.mjs';

const hash = (record, action = 'memorefund') => `#/c/${record.account}/r/CreditMemo/${record.id}${action ? `/${action}` : ''}`;
const refund = (t, name, options = {}) => openPayments(t, name, { path: hash(memo), ops: ['memorefund'], ...options });
const recordPath = `/api/cs/record/CreditMemo/${memo.id}`;
const panelOf = (page) => page.getByRole('region', { name: 'Refund it', exact: true });
const donePanel = (page) => page.getByRole('region', { name: 'Refund it: done', exact: true });
const preview = { op: 'memorefund.preview', orderSummaryId: memo.order, creditMemoId: memo.id, balance: memo.balance };
const submitOf = { ...preview, op: 'memorefund.submit', confirm: true };
const unsure = 'Salesforce didn\'t answer, so the change may or may not have gone through. The record has been read again: check it before trying again.';
const action = { op: 'memorefund', panelOf, donePanel, reloadPath: recordPath };
const field = (page, label) => page.locator('dl.rf > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd');

test('Refund it is offered on a credit memo with a balance, and says what it refunds', browser, async (t) => {
  const { page, fixture, assertHealthy } = await refund(t, 'memorefund-offered');
  const panel = panelOf(page);
  await panel.waitFor();
  await panel.getByText('Refund $8.50', { exact: true }).waitFor();
  assert.equal(await page.locator('button.act[aria-pressed="true"]').innerText(), 'Refund it');
  assert.equal(await field(page, 'Balance').innerText(), '$8.50');
  assert.deepEqual(bodies(fixture, 'memorefund.preview'), [], 'opening the action sends nothing');
  assertHealthy();
});

test('Refund it previews the exact balance on the memo’s order and needs the customer’s agreement before it sends', browser, async (t) => {
  const { page, fixture, assertHealthy } = await refund(t, 'memorefund-consent');
  const panel = panelOf(page);
  await panel.waitFor();
  assert.equal(await primary(panel).innerText(), 'Preview');
  await primary(panel).click();
  await panel.getByText('The customer has agreed to this', { exact: true }).waitFor();
  await panel.getByText('$8.50', { exact: true }).first().waitFor();
  assert.deepEqual(bodies(fixture, 'memorefund.preview'), [preview]);
  assert.deepEqual(bodies(fixture, 'memorefund.submit'), [], 'a preview sends no refund');
  const submit = primary(panel);
  assert.equal(await submit.innerText(), 'Refund it');
  assert.equal(await submit.isDisabled(), true, 'Submit stays off until the customer has agreed');
  await agreement(panel).check();
  assert.equal(await submit.isEnabled(), true);
  assertHealthy();
});

test('Refund it sends the confirmed request once, then the memo shows nothing left and the order no longer flags a refund', browser, async (t) => {
  // Start on the order the memo is on: it flags the refund the memo is owed. Then open the memo from there.
  const { page, fixture, assertHealthy } = await refund(t, 'memorefund-submit', { path: `#/c/${memo.account}/o/${memo.order}` });
  await page.getByText('Refund needed', { exact: true }).waitFor();
  await page.evaluate((h) => { location.hash = h; }, hash(memo));
  const panel = panelOf(page);
  await panel.waitFor();
  await previewWithConsent(panel);
  const reload = page.waitForResponse((r) => new URL(r.url()).pathname === recordPath && r.ok());
  await primary(panel).click();
  const done = donePanel(page);
  await done.waitFor();
  await done.getByText('$8.50', { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'memorefund.submit'), [submitOf]);
  const after = await (await reload).json();
  assert.equal(after.edit.values.Balance, 0, 'the memo is read again and nothing is left on it');
  await done.getByRole('button', { name: 'Done', exact: true }).click();
  await eventually(async () => {
    assert.equal(await field(page, 'Balance').innerText(), '$0.00');
    assert.equal(await field(page, 'Applied').innerText(), '$8.50');
    assert.equal(await page.locator('button.act', { hasText: 'Refund it' }).count(), 0, 'it is not offered for a memo with nothing left');
  });
  await page.getByText('Nothing can be done to this credit memo now.', { exact: true }).waitFor();
  // The order the memo is on: its Refund needed flag and Finish a refund are gone.
  const orderRead = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/cs/order/${memo.order}` && r.ok());
  await page.getByRole('button', { name: `← Back to order ${memo.orderNumber}`, exact: true }).click();
  await page.getByRole('heading', { name: `Order ${memo.orderNumber}`, exact: true }).waitFor();
  await orderRead;
  // The order has been read; the flags render after it.
  await eventually(async () => {
    assert.equal(await page.getByText('Refund needed', { exact: true }).count(), 0);
    assert.equal(await page.locator('button.act', { hasText: 'Finish a refund' }).count(), 0);
  });
  assertHealthy();
});

test('Refund it sends one submit however often Submit is clicked', browser, async (t) => {
  const session = await refund(t, 'memorefund-double-click');
  const panel = panelOf(session.page);
  await panel.waitFor();
  await previewWithConsent(panel);
  await assertSingleSubmit(session, panel, 'memorefund', () => donePanel(session.page).waitFor());
  session.assertHealthy();
});

test('A refund with no answer is unsure: it is not sent again and the memo is read before another try', browser, async (t) => {
  await assertUnsureSubmit(await refund(t, 'memorefund-unsure'), action, unsure);
});

test('A refund refused outright shows why, changes nothing and needs a new preview and consent', browser, async (t) => {
  const session = await refund(t, 'memorefund-refused');
  await assertRefusedSubmit(session, action, 'The balance changed. Preview it again.');
  assert.deepEqual(bodies(session.fixture, 'memorefund.submit'), [submitOf, submitOf], 'each try was sent once, with no automatic retry');
});

test('A rejected preview shows why and offers no consent', browser, async (t) => {
  await assertRejectedPreview(await refund(t, 'memorefund-preview-rejected'), action, 'This credit memo has nothing left to refund.');
});

test('Refund it is off for a memo with nothing left, says why and opens nothing from a direct link', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openPayments(t, 'memorefund-finished', { path: hash(finished), ops: ['memorefund'] });
  await page.getByRole('heading', { name: `Credit memo ${finished.title}`, exact: true }).waitFor();
  const panel = panelOf(page);
  await panel.waitFor();
  await panel.getByText('Nothing is left to refund on this credit memo.', { exact: true }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.equal(await page.locator('button.act', { hasText: 'Refund it' }).count(), 0);
  assert.deepEqual(bodies(fixture, 'memorefund.preview'), []);
  assertHealthy();
});

test('Refund it is off when the balance is gone by the time the memo is read, or the memo has no order', async (t) => {
  for (const [name, change] of [['balance', (d) => { d.edit.values.Balance = 0; }], ['order', (d) => { d.order = null; }]]) {
    // A subtest per case, so each browser session closes when its case ends.
    await t.test(name, browser, async (st) => {
      const json = await variant(recordPath, change);
      const { page, fixture, assertHealthy } = await refund(st, `memorefund-no-${name}`, { setup: ({ fixture: f }) => f.respondAlways(recordPath, { status: 200, json }) });
      await panelOf(page).getByText('Nothing is left to refund on this credit memo.', { exact: true }).waitFor();
      assert.deepEqual(bodies(fixture, 'memorefund.preview'), []);
      assertHealthy();
    });
  }
});

test('Refund it waits for the memo, then offers the action', browser, async (t) => {
  await assertWaitsForRead((options) => refund(t, 'memorefund-loading', options), action);
});

test('Refund it works from the keyboard, in Spanish and the dark theme', browser, async (t) => {
  const session = await refund(t, 'memorefund-spanish', { query: '?lang=es', theme: 'slds-dark', path: hash(memo, null) });
  const { page, fixture } = session;
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'slds-dark');
  const open = page.locator('button.act', { hasText: 'Reembolsarla' });
  await open.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('region', { name: 'Reembolsarla', exact: true });
  const previewButton = panel.getByRole('button', { name: 'Vista previa', exact: true });
  await previewButton.waitFor();
  await previewButton.focus();
  await page.keyboard.press('Enter');
  const agree = agreement(panel);
  await agree.waitFor();
  await agree.focus();
  await page.keyboard.press('Space');
  assert.equal(await agree.isChecked(), true);
  await primary(panel).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('region', { name: /^Reembolsarla: / }).waitFor();
  assert.deepEqual(bodies(fixture, 'memorefund.submit'), [submitOf]);
  session.assertHealthy();
});
