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
// Exercise the real loaders with controlled promises: no source-text or timing assertions.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from '../../support/fake-dom.mjs';
installDom();
const { S, hooks, loadRelated, dropRelated } = await import('../../../public/service-center/ui.js');
const { clearFindSession, openFind } = await import('../../../public/service-center/find.js');
const { loadHistory, dropHistory, renderHistory } = await import('../../../public/service-center/history.js');
const { loadRecord, renderRecord } = await import('../../../public/service-center/record.js');
const pending = [];
let renders, redirects;
beforeEach(() => {
  pending.length = 0; renders = 0; redirects = [];
  S.cust = { id: 'DACC00000000001', svc: { account: { Name: 'Avery Chen' } } }; S.rec = null; clearFindSession(); dropRelated(); dropHistory();
  hooks.render = () => { renders++; };
  hooks.go = () => {};
  hooks.j = (url) => new Promise((resolve, reject) => pending.push({ url, resolve, reject }));
  globalThis.location = { replace: (hash) => redirects.push(hash) };
});
const history = (id, events = []) => ({ order: { Id: id }, products: [], events });
const record = (id, extra = {}) => ({ obj: 'Shipment', id, title: id, label: 'Shipment', fields: [], related: [], ...extra });

test('Service history: concurrent loads deduplicate and cached reads resume after invalidation', async () => {
  const first = loadHistory('order-a');
  assert.equal(S.hx.loading, true);
  assert.match(renderHistory('activity', S.cust.id).textContent, /Putting the order history together/);
  await loadHistory('order-a'); assert.equal(pending.length, 1);
  pending[0].resolve(history('order-a')); await first;
  await loadHistory('order-a'); assert.equal(pending.length, 1);
  dropHistory();
  const refresh = loadHistory('order-a');
  assert.equal(pending.length, 2);
  pending[1].resolve(history('order-a', [{ id: 'new-change' }])); await refresh;
  assert.equal(S.hx.data.events[0].id, 'new-change');
});

for (const fail of [false, true]) test(`Service history: stale ${fail ? 'failure' : 'success'} cannot replace a newer order`, async () => {
  const old = loadHistory('old'), next = loadHistory('new');
  pending[1].resolve(history('new')); await next;
  const rendersBefore = renders;
  if (fail) pending[0].reject(new Error('Old outage')); else pending[0].resolve(history('old'));
  await old;
  assert.equal(S.hx.id, 'new'); assert.equal(S.hx.data.order.Id, 'new');
  assert.equal(S.hx.error, null); assert.equal(renders, rendersBefore);
});

test('Service history: a failure stays visible until an explicit retry invalidates it', async () => {
  let request = loadHistory('empty'); pending[0].resolve(history('empty')); await request;
  assert.match(renderHistory('activity', S.cust.id).textContent, /No /);
  request = loadHistory('failed'); pending[1].reject(new Error('History unavailable')); await request;
  assert.match(renderHistory('timeline', S.cust.id).textContent, /History unavailable/);
  void loadHistory('failed');
  assert.equal(pending.length, 2, 'rendering an error never starts another request');
  dropHistory();
  request = loadHistory('failed'); pending[2].resolve(history('failed')); await request;
  assert.equal(S.hx.error, null); assert.equal(S.hx.loading, false);
});

for (const fail of [false, true]) test(`Service records: stale ${fail ? 'failure' : 'success'} cannot replace a newer record`, async () => {
  const old = loadRecord('Shipment', 'old'), next = loadRecord('Shipment', 'new');
  pending[1].resolve(record('new')); await next;
  const rendersBefore = renders;
  if (fail) pending[0].reject(new Error('Old outage')); else pending[0].resolve(record('old'));
  await old;
  assert.equal(S.rec.id, 'new'); assert.equal(S.rec.data.title, 'new');
  assert.equal(S.rec.error, null); assert.equal(renders, rendersBefore);
});

test('Service records: pending reads draw a skeleton and failures retain customer navigation', async () => {
  const request = loadRecord('Shipment', 'missing'), root = document.createElement('div');
  renderRecord(root); assert.ok(root.all().some((el) => el.classList.contains('sk')));
  pending[0].reject(new Error('Shipment unavailable')); await request;
  renderRecord(root); assert.match(root.textContent, /Shipment unavailable/);
  const back = root.all().find((el) => el.tagName === 'BUTTON');
  let destination; hooks.go = (hash) => { destination = hash; }; back.listeners.click[0]();
  assert.equal(destination, '#/c/DACC00000000001');
});

test('Service records: missing case conversation does not hide the record', async () => {
  const request = loadRecord('Case', 'case-a');
  assert.deepEqual(pending.map((x) => x.url), ['/api/cs/record/Case/case-a', '/api/cs/conversation/case/case-a']);
  pending[0].resolve(record('case-a', { obj: 'Case' })); pending[1].reject(new Error('No conversation access')); await request;
  assert.equal(S.rec.data.id, 'case-a'); assert.equal(S.rec.entries, null); assert.equal(S.rec.error, null);
});

test('Service records: wrong customers redirect while 15- and 18-character forms match', async () => {
  let request = loadRecord('Shipment', 'a');
  pending[0].resolve(record('a', { accountId: S.cust.id + 'AAA' })); await request;
  assert.deepEqual(redirects, []);
  request = loadRecord('Shipment', 'b');
  pending[1].resolve(record('b', { accountId: 'DACC00000000002' })); await request;
  assert.deepEqual(redirects, ['#/c/DACC00000000002/r/Shipment/b']);
});

test('Service navigation: disconnect invalidates pending customer searches and record reads', async () => {
  openFind(S.cust.id);
  const detail = loadRecord('Shipment', 'old'), related = loadRelated('old');
  assert.equal(pending.length, 3);
  dropRelated('another-order');
  assert.equal(S.rel.id, 'old', 'invalidating another order keeps the current related record');
  S.rec = null;
  clearFindSession();
  dropRelated();
  const before = renders;

  pending[0].resolve({ total: 1, rows: [] });
  pending[1].resolve(record('old', { accountId: 'DACC00000000002' }));
  pending[2].reject(Object.assign(new Error('Expired session'), { code: 401 }));
  await Promise.all([detail, related]);

  assert.equal(S.find.res, null);
  assert.equal(S.find.loading, false);
  assert.equal(S.rec, null);
  assert.equal(S.rel, null);
  assert.deepEqual(redirects, []);
  assert.equal(renders, before);
});
