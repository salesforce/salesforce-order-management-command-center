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
// Return order → Change what’s expected back: only lower, at least one, and only before anything on the line is received.
import assert from 'node:assert/strict';
import test from 'node:test';
import { browser, unsureSubmit, openReturn, openAction, field, primary, agreement, preview, submitOnce, refusedSubmit, nextRecordRead,
  bodies, recordPath, twoUnitReturn } from './fixture.mjs';

const LABEL = 'Change what’s expected back';
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The preview's row for a line: its name, then what was expected and what is now.
const previewRow = (s, quantity) => new RegExp(`${escaped(s.item.name)}, expected back\\s+2\\s*→\\s*${quantity}`);
async function open(t, name, { stub, ...options } = {}) {
  const made = await twoUnitReturn();
  const session = await openAction(t, name, made.rec, { kind: 'roexpected', op: 'roexpected', demo: made.demo, ...options,
    setup: stub && (async ({ fixture }) => fixture.respondAlways(recordPath(made.rec), { status: 200, json: await stub(made) })) });
  return { ...session, made, line: session.record.edit.lines[0], item: made.item, orderId: made.order.order.Id };
}
const expectedRequest = (s, quantity) => ({ op: 'roexpected.preview', returnOrderId: s.record.id, orderSummaryId: s.orderId,
  lines: [{ id: s.line.id, orderItemSummaryId: s.item.id, name: s.item.name, from: 2, quantity }] });

test('Expected quantities start at what is expected, offer a lowering field only where one is possible, and need a change before Preview', browser, async (t) => {
  const s = await open(t, 'roexpected-initial');
  const p = s.panel(LABEL);
  await p.waitFor();
  assert.equal(s.line.expected, 2);
  const input = field(p, `rq:${s.line.id}`);
  assert.equal(await input.inputValue(), '2');
  const stepper = input.locator('xpath=..');
  assert.equal(await stepper.getByRole('button', { name: /one more/i }).isDisabled(), true, 'it can’t go above what is expected');
  assert.equal(await stepper.getByRole('button', { name: /one fewer/i }).isDisabled(), false);
  assert.equal(await primary(p).isDisabled(), true);
  assert.match(await p.locator('.pv-est').innerText(), /lower/i);
  s.assertHealthy();
});

test('Expected quantities refuse zero, the same number, and a higher one in the page before any preview', browser, async (t) => {
  const s = await open(t, 'roexpected-bounds');
  const p = s.panel(LABEL);
  const input = field(p, `rq:${s.line.id}`);
  await input.waitFor();
  for (const value of ['0', '2', '3', '']) {
    await input.fill(value);
    assert.equal(await primary(p).isDisabled(), true, `“${value}” can’t be previewed`);
  }
  await input.fill('-1');
  assert.equal(await input.inputValue(), '1', 'only digits are typed: a minus sign is dropped');
  assert.equal(await primary(p).isDisabled(), false);
  assert.equal(await input.locator('xpath=..').getByRole('button', { name: /one fewer/i }).isDisabled(), true, 'it can’t go below one');
  assert.deepEqual(bodies(s.fixture, 'roexpected.preview'), []);
  s.assertHealthy();
});

test('Lowering the expected quantity sends the exact write once after a preview and an acknowledgement, and the record reads back lower', browser, async (t) => {
  const s = await open(t, 'roexpected-submit');
  const p = s.panel(LABEL);
  await p.waitFor();
  await field(p, `rq:${s.line.id}`).fill('1');
  await preview(p);
  const request = expectedRequest(s, 1);
  assert.deepEqual(bodies(s.fixture, 'roexpected.preview'), [request]);
  assert.match(await p.innerText(), previewRow(s, 1), 'the preview names the item and the change');
  const refreshed = nextRecordRead(s);
  await submitOnce(s, p, 'roexpected');
  assert.deepEqual(bodies(s.fixture, 'roexpected.submit'), [{ ...request, op: 'roexpected.submit', confirm: true }]);
  assert.equal((await (await refreshed).json()).edit.lines[0].expected, 1);
  const row = s.page.locator('.rl-row').filter({ hasText: s.item.name });
  await row.getByText('× 1', { exact: true }).waitFor();
  assert.equal(await row.getByText('× 2', { exact: true }).count(), 0, 'the Items list no longer shows the old quantity');
  s.assertHealthy();
});

test('Once lowered to one, the action is off and says why', browser, async (t) => {
  const s = await open(t, 'roexpected-then-off');
  const p = s.panel(LABEL);
  await p.waitFor();
  await field(p, `rq:${s.line.id}`).fill('1');
  await preview(p);
  await submitOnce(s, p, 'roexpected');
  await s.page.getByRole('region', { name: /: done$/ }).getByRole('button', { name: 'Done', exact: true }).click();
  await s.page.getByText(/Not available/).first().waitFor();
  assert.equal(await s.page.getByRole('button', { name: LABEL, exact: true }).count(), 0, 'nothing is left to lower');
  s.assertHealthy();
});

test('Changing the number after a preview withdraws the acknowledgement', browser, async (t) => {
  const s = await open(t, 'roexpected-stale');
  const p = s.panel(LABEL);
  await p.waitFor();
  await field(p, `rq:${s.line.id}`).fill('1');
  await preview(p);
  await agreement(p).check();
  await field(p, `rq:${s.line.id}`).fill('2');
  assert.equal(await agreement(p).count(), 0);
  assert.deepEqual(bodies(s.fixture, 'roexpected.submit'), []);
  s.assertHealthy();
});

test('A refused change to what is expected keeps the return and the typed number, and a retry is a new preview', browser, async (t) => {
  const s = await open(t, 'roexpected-refused');
  const p = s.panel(LABEL);
  await p.waitFor();
  await field(p, `rq:${s.line.id}`).fill('1');
  await preview(p);
  await refusedSubmit(s, p, 'roexpected', { status: 422, json: { error: 'Something on this return was already received.' } });
  assert.equal(await field(p, `rq:${s.line.id}`).inputValue(), '1');
  await s.page.locator('dl.rf').first().waitFor();
  await preview(p);
  const refreshed = nextRecordRead(s);
  await submitOnce(s, p, 'roexpected');
  assert.equal(bodies(s.fixture, 'roexpected.submit').length, 2);
  assert.equal((await (await refreshed).json()).edit.lines[0].expected, 1);
  s.assertHealthy();
});

test('A change to what is expected with no answer is unsure and is not offered again before the record is read', browser, async (t) => {
  const s = await open(t, 'roexpected-unsure');
  const p = s.panel(LABEL);
  await p.waitFor();
  await field(p, `rq:${s.line.id}`).fill('1');
  await preview(p);
  await unsureSubmit(s, p, 'roexpected');
  s.assertHealthy();
});

// A second line's Id, of the same shape as the first's (the write gate refuses anything else).
const otherLineId = (id) => `${id.slice(0, -1)}9`;
const recordOf = async (made) => structuredClone(await made.demo.route(recordPath(made.rec)));

test('A line with something received shows no field and can’t be lowered, while another line without can', browser, async (t) => {
  const s = await open(t, 'roexpected-partial', { stub: async (made) => {
    const json = await recordOf(made);
    const [first] = json.edit.lines;
    json.edit.lines = [{ ...first, received: 1 }, { ...first, id: otherLineId(first.id), received: 0 }];
    return json;
  } });
  const p = s.panel(LABEL);
  await p.waitFor();
  assert.equal(await field(p, `rq:${s.line.id}`).count(), 0, 'the received line has no field');
  assert.equal(await field(p, `rq:${otherLineId(s.line.id)}`).count(), 1, 'the other line does');
  await field(p, `rq:${otherLineId(s.line.id)}`).fill('1');
  assert.equal(await primary(p).isDisabled(), false);
  await preview(p);
  const { lines: [only] } = expectedRequest(s, 1);
  assert.deepEqual(bodies(s.fixture, 'roexpected.preview'), [{ ...expectedRequest(s, 1), lines: [{ ...only, id: otherLineId(s.line.id) }] }], 'only the line that can be lowered is asked about');
  assert.match(await p.innerText(), previewRow(s, 1), 'the preview names the item and the change');
  s.assertHealthy();
});

test('When every line has something received, the action is off, says why and a direct link opens a stop panel', browser, async (t) => {
  const s = await open(t, 'roexpected-all-received', { stub: async (made) => {
    const json = await recordOf(made);
    json.edit.lines[0].received = 1;
    return json;
  } });
  const p = s.panel(LABEL);
  await p.waitFor();
  assert.equal(await p.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.ok((await p.locator('.pn-banner').innerText()).length > 0);
  await s.page.getByText(/Not available/).first().waitFor();
  await s.page.locator('dl.rf').first().waitFor();
  assert.deepEqual(bodies(s.fixture, 'roexpected.preview'), []);
  s.assertHealthy();
});

test('A single-unit return offers no lowering: the action says why and the record stays', browser, async (t) => {
  const single = await openAction(t, 'roexpected-single', openReturn, { kind: 'roexpected', op: 'roexpected' });
  const p = single.panel(LABEL);
  await p.waitFor();
  assert.equal(await p.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.ok((await p.locator('.pn-banner').innerText()).length > 0);
  await single.page.getByText(/Not available/).first().waitFor();
  await single.page.locator('dl.rf').first().waitFor();
  single.assertHealthy();
});
