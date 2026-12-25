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
// Fulfillment order → Change status: only forward steps short of the warehouse's own, refused transitions keep the record.
import assert from 'node:assert/strict';
import test from 'node:test';
import { browser, unsureSubmit, openFo, doneFo, openAction, field, primary, agreement, preview, submitOnce, refusedSubmit, nextRecordRead,
  bodies, isAction, from, headerStatus, variant, recordPath } from './fixture.mjs';

const open = (t, name, rec = openFo, options = {}) => openAction(t, name, rec, { kind: 'fostatus', op: 'fostatus', ...options });
const LABEL = 'Change status';

test('Fulfillment status offers only supported forward steps: never a regression, the current status, or the warehouse’s and cancel steps', browser, async (t) => {
  const { panel, record, assertHealthy } = await open(t, 'fostatus-options');
  const p = panel(LABEL);
  await p.waitFor();
  assert.equal(record.status, 'Allocated');
  assert.deepEqual(await field(p, 'status').locator('option').allInnerTexts(), ['Choose…', 'Assigned', 'Pick Complete', 'Pack Complete']);
  assert.equal(await primary(p).isDisabled(), true, 'Preview waits for a status');
  assertHealthy();
});

test('Fulfillment status sends the exact write once after a fresh preview and an acknowledgement, then offers only what is still ahead', browser, async (t) => {
  const session = await open(t, 'fostatus-submit');
  const { page, fixture, record, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Pick Complete');
  await preview(p);
  const request = { op: 'fostatus.preview', fulfillmentOrderId: record.id, from: from(record), status: 'Pick Complete' };
  assert.deepEqual(bodies(fixture, 'fostatus.preview'), [request]);
  assert.match(await p.innerText(), /Status\s+Allocated\s*→\s*Pick Complete/i);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'fostatus');
  assert.deepEqual(bodies(fixture, 'fostatus.submit'), [{ ...request, op: 'fostatus.submit', confirm: true }]);
  const read = await (await refreshed).json();
  assert.equal(read.status, 'Pick Complete');
  await headerStatus(page).filter({ hasText: /pick complete/i }).waitFor();
  // Open the action again: the steps already passed are gone.
  await page.getByRole('region', { name: /: done$/ }).getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Change status', exact: true }).click();
  await field(panel(LABEL), 'status').waitFor();
  assert.deepEqual(await field(panel(LABEL), 'status').locator('option').allInnerTexts(), ['Choose…', 'Pack Complete']);
  session.assertHealthy();
});

test('A refused transition shows why, keeps the record on screen unchanged, and the next try is the person’s', browser, async (t) => {
  const session = await open(t, 'fostatus-refused');
  const { page, fixture, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Assigned');
  await preview(p);
  await refusedSubmit(session, p, 'fostatus', { status: 409, json: { error: 'The fulfillment order moved on. Read it again.' } });
  assert.match(await headerStatus(page).innerText(), /allocated/i, 'the record still shows its status');
  assert.equal(await page.getByRole('heading', { level: 2 }).first().isVisible(), true, 'the record is still on screen');
  assert.match(page.url(), /\/r\/FulfillmentOrder\/DFO000000000002\/fostatus$/, 'a 409 from the gate does not send the page to sign-in');
  assert.equal(await field(p, 'status').inputValue(), 'Assigned');
  await preview(p);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'fostatus');
  assert.equal(bodies(fixture, 'fostatus.submit').length, 2);
  assert.equal((await (await refreshed).json()).status, 'Assigned');
  await headerStatus(page).filter({ hasText: /assigned/i }).waitFor();
  session.assertHealthy();
});

test('A rejected fulfillment status preview shows why and offers no acknowledgement', browser, async (t) => {
  const session = await open(t, 'fostatus-preview-rejected');
  const { fixture, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Pack Complete');
  fixture.respondNext(isAction('fostatus.preview'), { status: 422, json: { error: 'That step is not allowed from here.' } });
  await primary(p).click();
  await p.getByRole('alert').filter({ hasText: 'That step is not allowed from here.' }).waitFor();
  assert.equal(await agreement(p).count(), 0);
  assert.deepEqual(bodies(fixture, 'fostatus.submit'), []);
  session.assertHealthy();
});

test('A fulfillment status write with no answer is unsure and is not offered again before the record is read', browser, async (t) => {
  const session = await open(t, 'fostatus-unsure');
  const { panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Assigned');
  await preview(p);
  await unsureSubmit(session, p, 'fostatus');
  session.assertHealthy();
});

test('Changing the status after a preview withdraws the acknowledgement', browser, async (t) => {
  const { fixture, panel, assertHealthy } = await open(t, 'fostatus-stale');
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Assigned');
  await preview(p);
  await agreement(p).check();
  await field(p, 'status').selectOption('Pack Complete');
  assert.equal(await agreement(p).count(), 0);
  assert.equal(await primary(p).innerText(), 'Preview');
  assert.deepEqual(bodies(fixture, 'fostatus.submit'), []);
  assertHealthy();
});

test('A finished fulfillment order offers no status change: the action says why and a direct link opens a stop panel, not a form', browser, async (t) => {
  const session = await open(t, 'fostatus-final', doneFo);
  const { page, record, panel, assertHealthy } = session;
  assert.equal(record.edit.values.StatusCategory, 'CLOSED');
  const p = panel(LABEL);
  await p.waitFor();
  assert.equal(await field(p, 'status').count(), 0, 'no status picker');
  assert.equal(await p.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.ok((await p.locator('.pn-banner').innerText()).length > 0, 'the panel says why');
  await page.getByText(/Not available/).first().waitFor();
  assert.match(await headerStatus(page).innerText(), /fulfilled/i, 'the record stays on screen');
  assertHealthy();
});

test('A fulfillment order that cannot be read as open (a closed category) hides the status action even if its status looks open', browser, async (t) => {
  const stub = await variant(openFo, (r) => { r.edit.values.StatusCategory = 'CLOSED'; });
  const session = await open(t, 'fostatus-category', openFo, { setup: ({ fixture }) => fixture.respondAlways(recordPath(openFo), { status: 200, json: stub }) });
  const p = session.panel(LABEL);
  await p.waitFor();
  assert.equal(await field(p, 'status').count(), 0, 'no status picker');
  assert.equal(await p.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.ok((await p.locator('.pn-banner').innerText()).length > 0, 'the panel says why');
  await session.page.getByText(/Not available/).first().waitFor();
  assert.match(await headerStatus(session.page).innerText(), /allocated/i, 'the status looks open, and the record stays on screen');
  session.assertHealthy();
});

test('Fulfillment status works from the keyboard', browser, async (t) => {
  const session = await open(t, 'fostatus-keyboard');
  const { page, fixture, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').focus();
  // Type-ahead, not ArrowDown: on macOS ArrowDown opens a closed select's popup instead of changing its value.
  await page.keyboard.press('A');
  const chosen = await field(p, 'status').inputValue();
  assert.equal(chosen, 'Assigned');
  await primary(p).focus();
  await page.keyboard.press('Enter');
  await agreement(p).waitFor();
  await agreement(p).focus();
  await page.keyboard.press('Space');
  await primary(p).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('region', { name: /: done$/ }).waitFor();
  assert.equal(bodies(fixture, 'fostatus.submit')[0].status, 'Assigned');
  session.assertHealthy();
});
