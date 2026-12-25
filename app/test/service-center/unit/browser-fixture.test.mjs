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
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServiceFixture } from '../../support/service-center/fixture.mjs';

const ORDER = '/api/cs/order/DOS000000000007';
test('Service fixtures keep actual sample mutations isolated between parallel tests', async () => {
  const a = createServiceFixture({ operations: ['cancel.submit'] }), b = createServiceFixture();
  try {
    const [first, second] = await Promise.all([a.handle({ path: ORDER }), b.handle({ path: ORDER })]);
    const line = first.json.lines.find((l) => l.cancelable > 0);
    const result = await a.handle({ path: '/api/cs/action', method: 'POST', body: { op: 'cancel.submit', orderSummaryId: first.json.order.Id, lines: [{ id: line.id, quantity: 1 }], reason: 'Other', confirm: true } });
    assert.equal(result.status, 200, JSON.stringify(result.json));
    assert.equal((await b.handle({ path: ORDER })).json.lines.find((l) => l.id === line.id).cancelable, second.json.lines.find((l) => l.id === line.id).cancelable);
    assert.equal((await a.handle({ path: ORDER })).json.lines.find((l) => l.id === line.id).cancelable, line.cancelable - 1);
  } finally { a.dispose(); b.dispose(); }
});
test('Service writes are opt-in and a matching response override cannot bypass the fixture policy', async () => {
  const f = createServiceFixture();
  f.respondNext('/api/cs/action', { status: 200, json: { success: true } });
  for (const request of [
    { path: '/api/cs/action', method: 'POST', body: { op: 'cancel.submit' } },
    { path: '/api/logout', method: 'POST' }, { path: '/api/status', method: 'DELETE' },
  ]) assert.equal((await f.handle(request)).status, 500);
  assert.equal(f.problems.length, 3);
  f.dispose();
});
test('held fixture requests can complete out of order and failures are one-shot', async () => {
  const f = createServiceFixture(), first = f.holdNext('/api/cs/me?first=1'), last = f.holdNext('/api/cs/me?last=1');
  const a = f.handle({ path: '/api/cs/me?first=1' }); await first.started;
  const b = f.handle({ path: '/api/cs/me?last=1' }); await last.started;
  last.release({ status: 200, json: { language: 'fr' } });
  assert.equal((await b).json.language, 'fr');
  first.release({ status: 503, json: { error: 'Offline' } });
  assert.equal((await a).status, 503);
  f.respondNext('/api/status', { status: 401, json: { error: 'Expired' } });
  assert.equal((await f.handle({ path: '/api/status' })).status, 401);
  assert.equal((await f.handle({ path: '/api/status' })).json.connected, true);
  assert.deepEqual(f.problems, []); f.dispose();
});
test('fixture disposal releases pending requests and rejects request waiters', async () => {
  const f = createServiceFixture(), held = f.holdNext('/api/status');
  const response = f.handle({ path: '/api/status' }); await held.started;
  const waiter = assert.rejects(f.waitForRequest('/api/never'), /closed/);
  f.dispose();
  assert.equal((await response).status, 503); await waiter;
  assert.equal((await f.handle({ path: '/api/status' })).status, 503);
  await assert.rejects(f.waitForRequest('/api/never'), /closed/);
});
test('request records and response overrides retain exact payloads without sharing response objects', async () => {
  const f = createServiceFixture({ operations: ['cancel.preview'] });
  const answer = { status: 200, json: { totals: { value: 3 } } };
  f.respondNext('/api/cs/action', answer);
  const wait = f.waitForRequest((c) => c.body?.op === 'cancel.preview');
  const input = { op: 'cancel.preview', lines: [{ id: 'line', quantity: 2 }] };
  const result = await f.handle({ path: '/api/cs/action', method: 'POST', body: JSON.stringify(input) });
  result.json.totals.value = 9; input.lines[0].quantity = 8;
  assert.equal(answer.json.totals.value, 3);
  assert.equal((await wait).body.lines[0].quantity, 2);
  assert.equal((await f.handle({ path: '/api/status', body: '{broken' })).status, 500);
  f.dispose();
});
test('a queued one-shot answer wins over a standing respondAlways, which then answers again', async () => {
  const f = createServiceFixture();
  f.respondAlways('/api/status', { status: 200, json: { connected: false } });
  const held = f.holdNext('/api/status');
  f.respondNext('/api/status', { status: 401, json: { error: 'Expired' } });
  const first = f.handle({ path: '/api/status' }); await held.started;
  held.release({ status: 503, json: { error: 'Offline' } });
  assert.equal((await first).status, 503, 'the queued hold comes before the standing answer');
  assert.equal((await f.handle({ path: '/api/status' })).status, 401, 'then the other one-shot');
  for (let i = 0; i < 2; i++) assert.equal((await f.handle({ path: '/api/status' })).json.connected, false, 'then the standing answer, every time');
  assert.deepEqual(f.problems, []); f.dispose();
});
test('a stateful matcher is evaluated once per request, so a count-based match sees the second request', async () => {
  const f = createServiceFixture();
  let seen = 0;
  f.respondNext(() => ++seen === 2, { status: 401, json: { error: 'Expired' } });
  assert.equal((await f.handle({ path: '/api/status' })).json.connected, true, 'the first request misses');
  assert.equal((await f.handle({ path: '/api/status' })).status, 401, 'the second request is the one intercepted');
  assert.equal(seen, 2, 'one evaluation for each request');
  assert.deepEqual(f.problems, []); f.dispose();
});
