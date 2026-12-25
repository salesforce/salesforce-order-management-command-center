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
import { agreement, assertSingleSubmit, bodies, browser, isAction, openPayments, owed, paid, previewWithConsent, primary, variant } from './fixture.mjs';

const hash = (invoice, action = 'collect') => `#/c/${invoice.account}/r/Invoice/${invoice.id}${action ? `/${action}` : ''}`;
const collect = (t, name, options = {}) => openPayments(t, name, { path: hash(owed), ops: ['collect'], ...options });
const recordPath = `/api/cs/record/Invoice/${owed.id}`;
const panelOf = (page) => page.getByRole('region', { name: 'Collect the balance', exact: true });
const donePanel = (page) => page.getByRole('region', { name: 'Collect the balance: done', exact: true });
const preview = { op: 'collect.preview', orderSummaryId: owed.order, invoiceId: owed.id, balance: owed.balance };
const submitOf = { ...preview, op: 'collect.submit', confirm: true };
const unsure = 'Salesforce didn\'t answer, so the change may or may not have gone through. The record has been read again: check it before trying again.';

test('Collect the balance is offered on an invoice with a balance, and says what it collects', browser, async (t) => {
  const { page, fixture, assertHealthy } = await collect(t, 'collect-offered');
  const panel = panelOf(page);
  await panel.waitFor();
  await panel.getByText('Collect $1,751.47', { exact: true }).waitFor();
  assert.equal(await page.locator('button.act[aria-pressed="true"]').innerText(), 'Collect the balance');
  assert.deepEqual(bodies(fixture, 'collect.preview'), [], 'opening the action sends nothing');
  assertHealthy();
});

test('Collect the balance previews the exact balance and needs the customer’s agreement before it sends', browser, async (t) => {
  const { page, fixture, assertHealthy } = await collect(t, 'collect-consent');
  const panel = panelOf(page);
  await panel.waitFor();
  assert.equal(await primary(panel).innerText(), 'Preview');
  await primary(panel).click();
  await panel.getByText('The customer has agreed to this', { exact: true }).waitFor();
  await panel.getByText('$1,751.47', { exact: true }).first().waitFor();
  assert.deepEqual(bodies(fixture, 'collect.preview'), [preview]);
  const submit = primary(panel);
  assert.equal(await submit.innerText(), 'Collect the balance');
  assert.equal(await submit.isDisabled(), true, 'Submit stays off until the customer has agreed');
  await agreement(panel).check();
  assert.equal(await submit.isEnabled(), true);
  assertHealthy();
});

test('Collect the balance sends the confirmed request once and shows the invoice with nothing left to collect', browser, async (t) => {
  const { page, fixture, assertHealthy } = await collect(t, 'collect-submit');
  const panel = panelOf(page);
  await panel.waitFor();
  await previewWithConsent(panel);
  const reload = page.waitForResponse((r) => new URL(r.url()).pathname === recordPath && r.ok());
  await primary(panel).click();
  const done = donePanel(page);
  await done.waitFor();
  await done.getByText('$1,751.47', { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'collect.submit'), [submitOf]);
  const after = await (await reload).json();
  assert.equal(after.edit.values.Balance, 0, 'the invoice is read again and nothing is owed');
  await done.getByRole('button', { name: 'Done', exact: true }).click();
  assert.equal(await page.locator('button.act', { hasText: 'Collect the balance' }).count(), 0, 'it is not offered for an invoice that is paid');
  const notAvailable = page.locator('details.ab-off');
  await notAvailable.getByText('Collect the balance', { exact: false }).first().waitFor({ state: 'attached' });
  assert.match(await notAvailable.textContent(), /Nothing is owed on this invoice\./);
  const balance = page.locator('dl.rf > div').filter({ has: page.getByText('Balance', { exact: true }) }).locator('dd');
  await balance.waitFor();
  assert.equal(await balance.innerText(), '$0.00', 'the Balance field shows nothing owed');
  assertHealthy();
});

test('Collect the balance sends one submit however often Submit is clicked', browser, async (t) => {
  const session = await collect(t, 'collect-double-click');
  const panel = panelOf(session.page);
  await panel.waitFor();
  await previewWithConsent(panel);
  await assertSingleSubmit(session, panel, 'collect', () => donePanel(session.page).waitFor());
  session.assertHealthy();
});

test('A collection with no answer is unsure: it is not sent again and the invoice is read before another try', browser, async (t) => {
  const session = await collect(t, 'collect-unsure');
  const { page, fixture } = session;
  const panel = panelOf(page);
  await panel.waitFor();
  await previewWithConsent(panel);
  const reload = page.waitForResponse((r) => new URL(r.url()).pathname === recordPath && r.ok());
  fixture.respondNext(isAction('collect.submit'), { status: 504, json: { error: 'Timed out', unsure: true } });
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: unsure }).waitFor();
  await reload;
  assert.equal(await agreement(panel).count(), 0, 'the same submit is not offered again');
  assert.equal(await primary(panel).innerText(), 'Preview');
  assert.equal(bodies(fixture, 'collect.submit').length, 1, 'one submit reached the gate');
  session.assertHealthy();
});

test('A collection refused outright shows why, changes nothing and needs a new preview and consent', browser, async (t) => {
  const session = await collect(t, 'collect-refused');
  const { page, fixture } = session;
  const panel = panelOf(page);
  await panel.waitFor();
  await previewWithConsent(panel);
  fixture.respondNext(isAction('collect.submit'), { status: 422, json: { error: 'The balance changed. Preview it again.' } });
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: 'The balance changed. Preview it again.' }).waitFor();
  assert.equal(await donePanel(page).count(), 0);
  assert.equal(await agreement(panel).count(), 0);
  assert.equal(await primary(panel).innerText(), 'Preview');
  await previewWithConsent(panel);
  await primary(panel).click();
  await donePanel(page).waitFor();
  assert.deepEqual(bodies(fixture, 'collect.submit'), [submitOf, submitOf], 'the refused try and the person’s second try were each sent once, with no automatic retry');
  session.assertHealthy();
});

test('A rejected preview shows why and offers no consent', browser, async (t) => {
  const { page, fixture, assertHealthy } = await collect(t, 'collect-preview-rejected');
  const panel = panelOf(page);
  await panel.waitFor();
  fixture.respondNext(isAction('collect.preview'), { status: 422, json: { error: 'There is no balance to collect.' } });
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: 'There is no balance to collect.' }).waitFor();
  assert.equal(await agreement(panel).count(), 0);
  assert.deepEqual(bodies(fixture, 'collect.submit'), []);
  assertHealthy();
});

test('Collect the balance is off for a paid invoice, says why and opens nothing from a direct link', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openPayments(t, 'collect-paid', { path: hash(paid), ops: ['collect'] });
  await page.getByRole('heading', { name: `Invoice ${paid.title}`, exact: true }).waitFor();
  const panel = panelOf(page);
  await panel.waitFor();
  await panel.getByText('Nothing is owed on this invoice.', { exact: true }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.equal(await page.locator('button.act', { hasText: 'Collect the balance' }).count(), 0);
  assert.deepEqual(bodies(fixture, 'collect.preview'), []);
  assertHealthy();
});

test('Collect the balance is off when the balance is gone by the time the invoice is read', browser, async (t) => {
  const json = await variant(recordPath, (d) => { d.edit.values.Balance = 0; });
  const { page, fixture, assertHealthy } = await collect(t, 'collect-zero', { setup: ({ fixture: f }) => f.respondAlways(recordPath, { status: 200, json }) });
  await panelOf(page).getByText('Nothing is owed on this invoice.', { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'collect.preview'), []);
  assertHealthy();
});

test('Collect the balance is off for an invoice with no order to collect from', browser, async (t) => {
  const json = await variant(recordPath, (d) => { d.order = null; });
  const { page, fixture, assertHealthy } = await collect(t, 'collect-no-order', { setup: ({ fixture: f }) => f.respondAlways(recordPath, { status: 200, json }) });
  await panelOf(page).getByText('Nothing is owed on this invoice.', { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'collect.preview'), []);
  assertHealthy();
});

test('Collect the balance waits for the invoice, then offers the action', browser, async (t) => {
  let loading;
  const { page, assertHealthy } = await collect(t, 'collect-loading', { setup: ({ fixture }) => { loading = fixture.holdNext(recordPath); } });
  await loading.started;
  await page.locator('#work .sk').first().waitFor();
  assert.equal(await panelOf(page).count(), 0, 'nothing is offered while the invoice loads');
  loading.release();
  await panelOf(page).waitFor();
  assertHealthy();
});

test('Collect the balance works from the keyboard, in Spanish and the dark theme', browser, async (t) => {
  const session = await collect(t, 'collect-spanish', { query: '?lang=es', theme: 'slds-dark', path: hash(owed, null) });
  const { page, fixture } = session;
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'slds-dark');
  const open = page.locator('button.act', { hasText: 'Cobrar el saldo' });
  await open.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('region', { name: 'Cobrar el saldo', exact: true });
  const previewButton = panel.getByRole('button', { name: 'Vista previa', exact: true });
  await previewButton.waitFor();
  await previewButton.focus();
  await page.keyboard.press('Enter');
  const agree = agreement(panel);
  await agree.waitFor();
  await agree.focus();
  await page.keyboard.press('Space');
  assert.equal(await agree.isChecked(), true);
  const submit = primary(panel);
  await submit.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('region', { name: /^Cobrar el saldo: / }).waitFor();
  assert.deepEqual(bodies(fixture, 'collect.submit'), [submitOf]);
  session.assertHealthy();
});
