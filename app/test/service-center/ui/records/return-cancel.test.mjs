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
// Return order → Cancel the return: a reason is needed, it is allowed only while nothing has been received, and it ends the return's actions.
import assert from 'node:assert/strict';
import test from 'node:test';
import { browser, unsureSubmit, openReturn, closedReturn, openAction, field, primary, preview, submitOnce, refusedSubmit, nextRecordRead,
  bodies, from, headerStatus, variant, recordPath } from './fixture.mjs';

const open = (t, name, rec = openReturn, options = {}) => openAction(t, name, rec, { kind: 'rocancel', op: 'rostatus', ...options });
const LABEL = 'Cancel the return';

test('Cancel the return needs a reason before it can be previewed', browser, async (t) => {
  const { fixture, panel, assertHealthy } = await open(t, 'rocancel-reason');
  const p = panel(LABEL);
  await p.waitFor();
  assert.equal(await primary(p).isDisabled(), true);
  assert.match(await p.locator('.pv-est').innerText(), /why/i);
  await field(p, 'note').fill('  ');
  assert.equal(await primary(p).isDisabled(), true, 'a blank reason is no reason');
  assert.deepEqual(bodies(fixture, 'rostatus.preview'), []);
  assertHealthy();
});

test('Cancel the return sends the exact Canceled write once, with its reason, and the record reads back canceled with nothing left to do', browser, async (t) => {
  const session = await open(t, 'rocancel-submit');
  const { page, fixture, record, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'note').fill('Customer is keeping the bottle');
  await preview(p);
  const request = { op: 'rostatus.preview', returnOrderId: record.id, from: from(record), status: 'Canceled', note: 'Customer is keeping the bottle' };
  assert.deepEqual(bodies(fixture, 'rostatus.preview'), [request]);
  assert.match(await p.innerText(), /Status\s+Submitted\s*→\s*Canceled/i);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'rostatus');
  assert.deepEqual(bodies(fixture, 'rostatus.submit'), [{ ...request, op: 'rostatus.submit', confirm: true }]);
  const read = await (await refreshed).json();
  assert.equal(read.status, 'Canceled');
  assert.match(read.edit.values.Description, /Customer is keeping the bottle$/);
  await headerStatus(page).filter({ hasText: /cancel/i }).waitFor();
  await page.getByRole('region', { name: /: done$/ }).getByRole('button', { name: 'Done', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: LABEL, exact: true }).count(), 0, 'a canceled return can’t be canceled again');
  session.assertHealthy();
});

test('Cancel the return is off once any item has been received: the action says why and a direct link opens a stop panel', browser, async (t) => {
  const stub = await variant(openReturn, (r) => { r.edit.lines[0].received = 1; });
  const session = await open(t, 'rocancel-received', openReturn, { setup: ({ fixture }) => fixture.respondAlways(recordPath(openReturn), { status: 200, json: stub }) });
  const { page, fixture, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  assert.equal(await field(p, 'note').count(), 0, 'no form');
  assert.equal(await p.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.match(await p.locator('.pn-banner').innerText(), /received/i);
  assert.match(await headerStatus(page).innerText(), /submitted/i, 'the record is still on screen');
  await page.getByText(/Not available/).first().waitFor();
  assert.deepEqual(bodies(fixture, 'rostatus.preview'), []);
  session.assertHealthy();
});

test('Cancel the return is off for a closed return', browser, async (t) => {
  const { panel, record, assertHealthy } = await open(t, 'rocancel-closed', closedReturn);
  assert.equal(record.status, 'Closed');
  const p = panel(LABEL);
  await p.waitFor();
  assert.equal(await field(p, 'note').count(), 0);
  assert.ok((await p.locator('.pn-banner').innerText()).length > 0);
  assertHealthy();
});

test('A refused cancellation keeps the return and the typed reason, and a retry is a new preview', browser, async (t) => {
  const session = await open(t, 'rocancel-refused');
  const { page, fixture, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'note').fill('Changed their mind');
  await preview(p);
  await refusedSubmit(session, p, 'rostatus', { status: 422, json: { error: 'An item on this return was received.' } });
  assert.match(await headerStatus(page).innerText(), /submitted/i);
  assert.equal(await field(p, 'note').inputValue(), 'Changed their mind');
  await preview(p);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'rostatus');
  assert.equal(bodies(fixture, 'rostatus.submit').length, 2);
  assert.equal((await (await refreshed).json()).status, 'Canceled');
  await headerStatus(page).filter({ hasText: /cancel/i }).waitFor();
  session.assertHealthy();
});

test('A cancellation with no answer is unsure and is not offered again before the return is read', browser, async (t) => {
  const session = await open(t, 'rocancel-unsure');
  const { panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'note').fill('Maybe canceled');
  await preview(p);
  await unsureSubmit(session, p, 'rostatus');
  session.assertHealthy();
});
