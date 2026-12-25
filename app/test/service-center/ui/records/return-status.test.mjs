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
// Return order → Change status: any status but Draft, Received, Pending Exchange, Closed and its own; Received is set by receiving, Canceled only while nothing has come back.
import assert from 'node:assert/strict';
import test from 'node:test';
import { browser, unsureSubmit, openReturn, receivedReturn, closedReturn, openAction, field, primary, agreement, preview, submitOnce, refusedSubmit, nextRecordRead,
  bodies, from, headerStatus, variant, recordPath } from './fixture.mjs';

const open = (t, name, rec = openReturn, options = {}) => openAction(t, name, rec, { kind: 'rostatus', op: 'rostatus', ...options });
const LABEL = 'Change status';

test('Return status offers Approved or Canceled from Submitted, and never Draft, Received, Pending Exchange, Closed or its own status', browser, async (t) => {
  const { panel, record, assertHealthy } = await open(t, 'rostatus-options');
  const p = panel(LABEL);
  await p.waitFor();
  assert.equal(record.status, 'Submitted');
  assert.deepEqual(await field(p, 'status').locator('option').allInnerTexts(), ['Choose…', 'Approved', 'Canceled']);
  assert.equal(await primary(p).isDisabled(), true);
  assertHealthy();
});

test('Return status sends the exact write once after a fresh preview and an acknowledgement, and the record reads back with the note', browser, async (t) => {
  const session = await open(t, 'rostatus-submit');
  const { page, fixture, record, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Approved');
  await field(p, 'note').fill('Approved by the returns desk');
  await preview(p);
  const request = { op: 'rostatus.preview', returnOrderId: record.id, from: from(record), status: 'Approved', note: 'Approved by the returns desk' };
  assert.deepEqual(bodies(fixture, 'rostatus.preview'), [request]);
  assert.match(await p.innerText(), /Status\s+Submitted\s*→\s*Approved/i);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'rostatus');
  assert.deepEqual(bodies(fixture, 'rostatus.submit'), [{ ...request, op: 'rostatus.submit', confirm: true }]);
  const read = await (await refreshed).json();
  assert.equal(read.status, 'Approved');
  assert.match(read.edit.values.Description, /Approved by the returns desk$/);
  await headerStatus(page).filter({ hasText: /approved/i }).waitFor();
  session.assertHealthy();
});

test('Choosing Canceled in Change status is refused in the page once an item has been received, before any preview', browser, async (t) => {
  const stub = await variant(openReturn, (r) => { r.edit.lines[0].received = 1; });
  const session = await open(t, 'rostatus-cancel-received', openReturn, { setup: ({ fixture }) => fixture.respondAlways(recordPath(openReturn), { status: 200, json: stub }) });
  const { fixture, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Canceled');
  assert.equal(await primary(p).isDisabled(), true);
  assert.match(await p.locator('.pv-est').innerText(), /received/i, 'the panel says why');
  await field(p, 'status').selectOption('Approved');
  assert.equal(await primary(p).isDisabled(), false, 'other statuses stay open');
  assert.deepEqual(bodies(fixture, 'rostatus.preview'), []);
  session.assertHealthy();
});

test('A refused return status write keeps the record and the person’s choice, then needs a new preview', browser, async (t) => {
  const session = await open(t, 'rostatus-refused');
  const { page, fixture, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Approved');
  await field(p, 'note').fill('Keep this note');
  await preview(p);
  await refusedSubmit(session, p, 'rostatus', { status: 422, json: { error: 'Something on the return was already received.' } });
  assert.match(await headerStatus(page).innerText(), /submitted/i);
  assert.equal(await field(p, 'status').inputValue(), 'Approved');
  assert.equal(await field(p, 'note').inputValue(), 'Keep this note');
  await preview(p);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'rostatus');
  assert.equal(bodies(fixture, 'rostatus.submit').length, 2);
  assert.equal((await (await refreshed).json()).status, 'Approved');
  await headerStatus(page).filter({ hasText: /approved/i }).waitFor();
  session.assertHealthy();
});

test('A return status write with no answer is unsure and is not offered again before the record is read', browser, async (t) => {
  const session = await open(t, 'rostatus-unsure');
  const { panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Approved');
  await preview(p);
  await unsureSubmit(session, p, 'rostatus');
  session.assertHealthy();
});

test('Editing after a preview withdraws the acknowledgement for a return status change', browser, async (t) => {
  const { fixture, panel, assertHealthy } = await open(t, 'rostatus-stale');
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Approved');
  await preview(p);
  await agreement(p).check();
  await field(p, 'note').fill('Added later');
  assert.equal(await agreement(p).count(), 0);
  assert.deepEqual(bodies(fixture, 'rostatus.submit'), []);
  assertHealthy();
});

test('A closed return offers no status change, says why and keeps the record on screen', browser, async (t) => {
  const session = await open(t, 'rostatus-closed', closedReturn);
  const { page, panel, record, assertHealthy } = session;
  assert.equal(record.status, 'Closed');
  const p = panel(LABEL);
  await p.waitFor();
  assert.equal(await field(p, 'status').count(), 0);
  assert.ok((await p.locator('.pn-banner').innerText()).length > 0);
  assert.match(await headerStatus(page).innerText(), /closed/i);
  assertHealthy();
});

test('A received return can still be moved to another status through Change status, but not back to Received itself', browser, async (t) => {
  const { panel, record, assertHealthy } = await open(t, 'rostatus-received', receivedReturn);
  assert.equal(record.status, 'Received');
  const p = panel(LABEL);
  await p.waitFor();
  assert.deepEqual(await field(p, 'status').locator('option').allInnerTexts(), ['Choose…', 'Submitted', 'Approved', 'Canceled']);
  assertHealthy();
});
