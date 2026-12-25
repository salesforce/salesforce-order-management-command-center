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
// Process exception → Change status: valid statuses only, preview and approval, the exact write, recovery and the refreshed record.
import assert from 'node:assert/strict';
import test from 'node:test';
import { browser, unsureSubmit, exception, resolved, openAction, field, primary, agreement, preview, submitOnce, refusedSubmit, nextRecordRead,
  bodies, isAction, from, headerStatus } from './fixture.mjs';

const open = (t, name) => openAction(t, name, exception, { kind: 'exstatus', op: 'exception' });
const LABEL = 'Change status';

test('Exception status offers every status the record can move to, never the one it is in', browser, async (t) => {
  const { panel, record, assertHealthy } = await open(t, 'exstatus-options');
  const p = panel(LABEL);
  await p.waitFor();
  const options = await field(p, 'status').locator('option').allInnerTexts();
  assert.deepEqual(options, ['Choose…', ...record.edit.statuses.filter((s) => s !== record.status)]);
  assert.equal(await field(p, 'status').inputValue(), '', 'nothing is chosen for the person');
  assert.equal(await primary(p).isDisabled(), true, 'Preview waits for a status');
  assert.match(await p.locator('.pv-est').innerText(), /Choose the new status/i);
  assertHealthy();
});

test('Exception status sends the exact write once after a fresh preview and an acknowledgement, then shows the refreshed record', browser, async (t) => {
  const session = await open(t, 'exstatus-submit');
  const { page, fixture, record, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Triaged');
  await field(p, 'note').fill('Customer confirmed the details');
  await preview(p);
  const request = { op: 'exception.preview', exceptionId: record.id, from: from(record), status: 'Triaged', note: 'Customer confirmed the details' };
  assert.deepEqual(bodies(fixture, 'exception.preview'), [request]);
  const changes = await p.innerText();
  assert.match(changes, /What changes/i);
  assert.match(changes, /Status\s+New\s*→\s*Triaged/i, 'the preview shows the status from and to');
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'exception');
  assert.deepEqual(bodies(fixture, 'exception.submit'), [{ ...request, op: 'exception.submit', confirm: true }]);
  const read = await (await refreshed).json();
  assert.equal(read.status, 'Triaged');
  assert.match(read.edit.values.Description, /Customer confirmed the details$/, 'the note goes on the end of the description');
  await headerStatus(page).filter({ hasText: /triaged/i }).waitFor();
  assert.match(await page.getByRole('region', { name: /: done$/ }).innerText(), /Triaged/);
  session.assertHealthy();
});

test('Exception status without a note sends an empty note and leaves the description as it was', browser, async (t) => {
  const session = await open(t, 'exstatus-no-note');
  const { fixture, record, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Voided');
  await preview(p);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'exception');
  assert.equal(bodies(fixture, 'exception.submit')[0].note, '');
  const read = await (await refreshed).json();
  assert.equal(read.status, 'Voided');
  assert.equal(read.edit.values.Description, record.edit.values.Description, 'no note means no change to the description');
  session.assertHealthy();
});

test('Exception status needs a new preview and acknowledgement when an input changes after the preview', browser, async (t) => {
  const { fixture, panel, assertHealthy } = await open(t, 'exstatus-stale');
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Paused');
  await preview(p);
  await agreement(p).check();
  await field(p, 'status').selectOption('Resolved');
  assert.equal(await agreement(p).count(), 0, 'the acknowledgement goes with the old preview');
  assert.equal(await primary(p).innerText(), 'Preview');
  assert.match(await p.innerText(), /changed since/i);
  assert.deepEqual(bodies(fixture, 'exception.submit'), []);
  await preview(p);
  assert.equal(bodies(fixture, 'exception.preview').at(-1).status, 'Resolved');
  assert.equal(bodies(fixture, 'exception.preview').length, 2);
  assertHealthy();
});

test('A refused exception status write keeps the record, says why and sends only what the person chooses next', browser, async (t) => {
  const session = await open(t, 'exstatus-refused');
  const { page, fixture, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Triaged');
  await preview(p);
  await refusedSubmit(session, p, 'exception', { status: 422, json: { error: 'The exception changed. Preview it again.' } });
  assert.match(await headerStatus(page).innerText(), /new/i, 'the record still shows its old status');
  assert.equal(await field(p, 'status').inputValue(), 'Triaged', 'the person’s choice is kept');
  await preview(p);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'exception');
  assert.equal(bodies(fixture, 'exception.submit').length, 2, 'the second submit is the person’s own');
  assert.equal((await (await refreshed).json()).status, 'Triaged');
  await headerStatus(page).filter({ hasText: /triaged/i }).waitFor();
  session.assertHealthy();
});

test('An exception status write with no answer is unsure: it is not offered again before the record is read', browser, async (t) => {
  const session = await open(t, 'exstatus-unsure');
  const { panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Triaged');
  await preview(p);
  await unsureSubmit(session, p, 'exception');
  session.assertHealthy();
});

test('A rejected exception status preview shows why and offers no acknowledgement', browser, async (t) => {
  const session = await open(t, 'exstatus-preview-rejected');
  const { fixture, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').selectOption('Triaged');
  fixture.respondNext(isAction('exception.preview'), { status: 422, json: { error: 'That status is not available.' } });
  await primary(p).click();
  await p.getByRole('alert').filter({ hasText: 'That status is not available.' }).waitFor();
  assert.equal(await agreement(p).count(), 0);
  assert.deepEqual(bodies(fixture, 'exception.submit'), []);
  session.assertHealthy();
});

test('Exception status works from the keyboard: choose, preview, acknowledge and submit', browser, async (t) => {
  const session = await open(t, 'exstatus-keyboard');
  const { page, fixture, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'status').focus();
  // Type-ahead, not ArrowDown: on macOS ArrowDown opens a closed select's popup instead of changing its value.
  await page.keyboard.press('T');
  const chosen = await field(p, 'status').inputValue();
  assert.equal(chosen, 'Triaged', 'typing its first letter chooses a status');
  await primary(p).focus();
  await page.keyboard.press('Enter');
  await agreement(p).waitFor();
  await agreement(p).focus();
  await page.keyboard.press('Space');
  assert.equal(await agreement(p).isChecked(), true);
  await primary(p).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('region', { name: /: done$/ }).waitFor();
  assert.equal(bodies(fixture, 'exception.submit')[0].status, chosen);
  session.assertHealthy();
});

test('A resolved exception can still change status, and the Status field follows the write', browser, async (t) => {
  const session = await openAction(t, 'exstatus-resolved', resolved, { kind: 'exstatus', op: 'exception' });
  const { page, panel, record } = session;
  assert.equal(record.status, 'Resolved');
  const p = panel(LABEL);
  await p.waitFor();
  assert.ok(!(await field(p, 'status').locator('option').allInnerTexts()).includes('Resolved'));
  await field(p, 'status').selectOption('Triaged');
  await preview(p);
  await submitOnce(session, p, 'exception');
  await headerStatus(page).filter({ hasText: /triaged/i }).waitFor();
  session.assertHealthy();
});
