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
// Process exception → Add a note: the note goes on the end of the description, in one write, and the record reads back with it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { browser, unsureSubmit, exception, openAction, field, primary, agreement, preview, submitOnce, refusedSubmit, nextRecordRead,
  bodies, from, fieldValue, newDemo } from './fixture.mjs';

const open = (t, name, options = {}) => openAction(t, name, exception, { kind: 'exnote', op: 'exception', ...options });
const LABEL = 'Add a note';

test('Add a note needs text: Preview stays off for an empty or blank note and says what is missing', browser, async (t) => {
  const { fixture, panel, assertHealthy } = await open(t, 'exnote-empty');
  const p = panel(LABEL);
  await p.waitFor();
  assert.equal(await primary(p).isDisabled(), true);
  assert.match(await p.locator('.pv-est').innerText(), /Write the note/i);
  await field(p, 'note').fill('   \n  ');
  assert.equal(await primary(p).isDisabled(), true, 'a blank note is no note');
  assert.deepEqual(bodies(fixture, 'exception.preview'), []);
  assertHealthy();
});

test('Add a note sends the exact note once after a preview and an acknowledgement, and the description on the record ends with it', browser, async (t) => {
  const session = await open(t, 'exnote-submit');
  const { page, fixture, record, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'note').fill('Customer called with more details\nCall back after 3pm');
  await preview(p);
  const request = { op: 'exception.preview', exceptionId: record.id, from: from(record), note: 'Customer called with more details\nCall back after 3pm' };
  assert.deepEqual(bodies(fixture, 'exception.preview'), [request]);
  assert.equal('status' in bodies(fixture, 'exception.preview')[0], false, 'a note alone sends no status');
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'exception');
  assert.deepEqual(bodies(fixture, 'exception.submit'), [{ ...request, op: 'exception.submit', confirm: true }]);
  const read = await (await refreshed).json();
  assert.equal(read.status, record.status, 'a note does not move the status');
  assert.ok(read.edit.values.Description.startsWith(record.edit.values.Description), 'what was there stays');
  assert.match(read.edit.values.Description, /Customer called with more details\nCall back after 3pm$/);
  await fieldValue(page, 'Details').filter({ hasText: /Call back after 3pm$/ }).waitFor();
  assert.match(await page.getByRole('region', { name: /: done$/ }).innerText(), /Customer called with more details/);
  session.assertHealthy();
});

test('Add a note withdraws the preview and acknowledgement when the note is edited', browser, async (t) => {
  const { fixture, panel, assertHealthy } = await open(t, 'exnote-stale');
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'note').fill('First wording');
  await preview(p);
  await agreement(p).check();
  await field(p, 'note').fill('Second wording');
  assert.equal(await agreement(p).count(), 0);
  assert.equal(await primary(p).innerText(), 'Preview');
  assert.deepEqual(bodies(fixture, 'exception.submit'), []);
  await preview(p);
  assert.equal(bodies(fixture, 'exception.preview').at(-1).note, 'Second wording');
  assertHealthy();
});

test('A refused note write keeps the typed note and the record unchanged, and the retry is the person’s', browser, async (t) => {
  const demo = newDemo();
  const session = await open(t, 'exnote-refused', { demo });
  const { page, fixture, record, path, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  const details = fieldValue(page, 'Details');
  await details.waitFor();
  const before = await details.innerText();
  await field(p, 'note').fill('Keep this wording');
  await preview(p);
  await refusedSubmit(session, p, 'exception', { status: 422, json: { error: 'The exception was changed by someone else.' } });
  assert.equal(await field(p, 'note').inputValue(), 'Keep this wording');
  assert.equal(await details.innerText(), before, 'the record on screen is unchanged');
  assert.equal((await demo.route(path)).edit.values.Description, record.edit.values.Description, 'the refused write changed nothing');
  await preview(p);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'exception');
  assert.equal(bodies(fixture, 'exception.submit').length, 2);
  assert.match((await (await refreshed).json()).edit.values.Description, /Keep this wording$/);
  await fieldValue(page, 'Details').filter({ hasText: /Keep this wording$/ }).waitFor();
  session.assertHealthy();
});

test('A note write with no answer is unsure and is not offered again before the record is read', browser, async (t) => {
  const session = await open(t, 'exnote-unsure');
  const { panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await field(p, 'note').fill('Maybe saved');
  await preview(p);
  await unsureSubmit(session, p, 'exception');
  session.assertHealthy();
});
