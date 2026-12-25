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
// Return order → Add a note: the note goes on the end of the description in one status-free write.
import assert from 'node:assert/strict';
import test from 'node:test';
import { browser, unsureSubmit, openReturn, closedReturn, openAction, field, primary, agreement, preview, submitOnce, refusedSubmit, nextRecordRead,
  bodies, from, headerStatus, fieldValue, newDemo, recordPath } from './fixture.mjs';

const open = (t, name, rec = openReturn, options = {}) => openAction(t, name, rec, { kind: 'ronote', op: 'rostatus', ...options });
const LABEL = 'Add a note';
const SEEDED = 'Left at the dock';

// The sample's returns have no notes, so a note that replaced the description would look like one that was appended to it.
const seededDemo = async (rec = openReturn) => {
  const demo = newDemo();
  const record = await demo.route(recordPath(rec));
  await demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify({ op: 'rostatus.submit', returnOrderId: rec.id, from: from(record), note: SEEDED, confirm: true }) });
  return demo;
};

test('A return note needs text before it can be previewed', browser, async (t) => {
  const { fixture, panel, assertHealthy } = await open(t, 'ronote-empty');
  const p = panel(LABEL);
  await p.waitFor();
  assert.equal(await primary(p).isDisabled(), true);
  await field(p, 'note').fill('   ');
  assert.equal(await primary(p).isDisabled(), true);
  assert.deepEqual(bodies(fixture, 'rostatus.preview'), []);
  assertHealthy();
});

test('A return note sends no status, once, and the description ends with it while the status stays', browser, async (t) => {
  const session = await open(t, 'ronote-submit', openReturn, { demo: await seededDemo() });
  const { page, fixture, record, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'note').fill('Carrier pickup is booked');
  await preview(p);
  const seed = record.edit.values.Description;
  assert.match(seed, /Left at the dock$/);
  const request = { op: 'rostatus.preview', returnOrderId: record.id, from: from(record), note: 'Carrier pickup is booked' };
  assert.equal(request.from.description, seed, 'the write is held to the description it read');
  assert.deepEqual(bodies(fixture, 'rostatus.preview'), [request]);
  assert.equal('status' in bodies(fixture, 'rostatus.preview')[0], false);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'rostatus');
  assert.deepEqual(bodies(fixture, 'rostatus.submit'), [{ ...request, op: 'rostatus.submit', confirm: true }]);
  const read = await (await refreshed).json();
  assert.equal(read.status, record.status);
  assert.ok(read.edit.values.Description.startsWith(seed), 'what was there stays');
  assert.match(read.edit.values.Description, /Left at the dock\n\n.*: Carrier pickup is booked$/);
  await headerStatus(page).filter({ hasText: /submitted/i }).waitFor();
  await fieldValue(page, 'Notes').filter({ hasText: /Left at the dock\s+.*: Carrier pickup is booked$/ }).waitFor();
  session.assertHealthy();
});

test('A return note can still be added to a closed return', browser, async (t) => {
  const session = await open(t, 'ronote-closed', closedReturn);
  const { page, fixture, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'note').fill('Filed for the audit');
  await preview(p);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'rostatus');
  assert.match((await (await refreshed).json()).edit.values.Description, /Filed for the audit$/);
  await fieldValue(page, 'Notes').filter({ hasText: /Filed for the audit$/ }).waitFor();
  assert.equal(bodies(fixture, 'rostatus.submit')[0].status, undefined);
  session.assertHealthy();
});

test('Editing the note after a preview withdraws the acknowledgement', browser, async (t) => {
  const { fixture, panel, assertHealthy } = await open(t, 'ronote-stale');
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'note').fill('One');
  await preview(p);
  await agreement(p).check();
  await field(p, 'note').fill('Two');
  assert.equal(await agreement(p).count(), 0);
  assert.deepEqual(bodies(fixture, 'rostatus.submit'), []);
  assertHealthy();
});

test('A refused return note keeps the typed note and the record, and the retry is the person’s', browser, async (t) => {
  const session = await open(t, 'ronote-refused', openReturn, { demo: await seededDemo() });
  const { page, fixture, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'note').fill('Keep me');
  await preview(p);
  await refusedSubmit(session, p, 'rostatus', { status: 422, json: { error: 'The return changed.' } });
  assert.equal(await field(p, 'note').inputValue(), 'Keep me');
  await preview(p);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'rostatus');
  assert.equal(bodies(fixture, 'rostatus.submit').length, 2);
  assert.match((await (await refreshed).json()).edit.values.Description, /Left at the dock\n\n.*: Keep me$/);
  await fieldValue(page, 'Notes').filter({ hasText: /Left at the dock\s+.*: Keep me$/ }).waitFor();
  session.assertHealthy();
});

test('A return note with no answer is unsure and is not offered again before the record is read', browser, async (t) => {
  const session = await open(t, 'ronote-unsure');
  const { panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'note').fill('Maybe saved');
  await preview(p);
  await unsureSubmit(session, p, 'rostatus');
  session.assertHealthy();
});
