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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg, SCHEMA } from "../../support/fake-org.mjs";

const iso = (d) => `2026-09-${String(d).padStart(2, '0')}T10:00:00.000+0000`;
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const OS1 = id18('1Os', 1), OS2 = id18('1Os', 2), ACC1 = id18('001', 1), CASE1 = id18('500', 1);
const AP = { Name: 'Automated Process', Type: 'User' };

const GROUPS = [
  { o: OS1, n: '00001001', a: ACC1, an: 'Avery Chen', k: 'Transfer Reservation', p: 'Low', c: 8321, l: iso(28) },
  { o: OS1, n: '00001001', a: ACC1, an: 'Avery Chen', k: 'Payment', p: 'High', c: 2, l: iso(27) },
  { o: OS2, n: '00001002', a: null, an: null, k: 'Routing', p: 'Medium', c: 1, l: iso(26) },
];
const NEWEST = [
  { Id: id18('0Pe', 3), ProcessExceptionNumber: 'PE-3', OrderSummaryId: OS1, Category: 'Transfer Reservation', Message: 'Transfer failed\nretry 3', Priority: 'Low', Severity: 'Low', CreatedDate: iso(28), Owner: AP },
  { Id: id18('0Pe', 2), ProcessExceptionNumber: 'PE-2', OrderSummaryId: OS1, Category: 'Transfer Reservation', Message: 'older', Priority: 'High', Severity: 'High', CreatedDate: iso(20), Owner: AP },
  { Id: id18('0Pe', 1), ProcessExceptionNumber: 'PE-1', OrderSummaryId: OS1, Category: 'Payment', Message: 'Capture declined', Priority: 'High', Severity: 'High', CreatedDate: iso(27), Owner: { Name: 'Payments Team', Type: 'Queue' } },
];
const CASES = [{ Id: CASE1, CaseNumber: '00001042', Subject: 'Where is my order?', Type: 'Order Status', Priority: 'Medium', Status: 'New', CreatedDate: iso(25),
  Owner: { Name: 'Dana Agent', Type: 'User' }, AccountId: ACC1, Account: { Name: 'Avery Chen' }, Order_Summary__r: { Id: OS1, OrderNumber: '00001001' } }];
const LINKED = [{ CaseId: CASE1, Category: 'Fulfillment', c: 3 }];
// Order matters: the grouped query must be matched before the per-row one.
const queries = (over = {}) => [
  [/COUNT\(Id\) c, MAX\(CreatedDate\) l FROM ProcessException/, over.groups ?? GROUPS],
  [/FROM ProcessException WHERE OrderSummaryId IN/, over.newest ?? NEWEST],
  [/FROM ProcessException WHERE CaseId IN/, LINKED],
  [/FROM Case WHERE IsClosed = false/, over.cases ?? CASES],
];
const queue = async (opts = {}, url = '/api/service/queue?range=all') => {
  const org = fakeOrg({ queries: queries(opts.over), ...opts.org });
  return { ...org, r: await org.core.route(url) };
};

test('groups exceptions by order and category, counts from the aggregate, newest row wins', async () => {
  const { r } = await queue();
  const tr = r.items.find((x) => x.key === `${OS1}|Transfer Reservation`);
  assert.equal(tr.kind, 'exception');
  assert.equal(tr.count, 8321);
  assert.equal(tr.id, NEWEST[0].Id);
  assert.equal(tr.priority, 'Low');
  assert.equal(tr.subject, 'Transfer failed\nretry 3');
  assert.deepEqual(tr.order, { id: OS1, number: '00001001' });
  assert.deepEqual(tr.account, { id: ACC1, name: 'Avery Chen' });
});

test('Automated Process and queue owners are not people', async () => {
  const { r } = await queue();
  const by = Object.fromEntries(r.items.map((x) => [x.key, x.owner]));
  assert.deepEqual(by[`${OS1}|Transfer Reservation`], { name: 'Automated Process', person: false });
  assert.deepEqual(by[`${OS1}|Payment`], { name: 'Payments Team', person: false });
  assert.deepEqual(by[CASE1], { name: 'Dana Agent', person: true });
});

test('cases carry their order and the exceptions linked to them', async () => {
  const { r, soql } = await queue();
  const c = r.items.find((x) => x.key === CASE1);
  assert.equal(c.kind, 'case');
  assert.equal(c.number, '00001042');
  assert.deepEqual(c.order, { id: OS1, number: '00001001' });
  assert.deepEqual(c.fromExceptions, [{ category: 'Fulfillment', count: 3 }]);
  assert.ok(soql().find((q) => q.includes('COUNT(Id) c, MAX(CreatedDate) l')).includes('CaseId = null'));
});

test('sorts by priority, then newest; a group with no sample row keeps its aggregate priority and an unknown owner', async () => {
  const { r } = await queue();
  assert.deepEqual(r.items.map((x) => x.key), [`${OS1}|Payment`, `${OS2}|Routing`, CASE1, `${OS1}|Transfer Reservation`]);
  const rt = r.items.find((x) => x.key === `${OS2}|Routing`);
  assert.equal(rt.priority, 'Medium');
  assert.equal(rt.id, null);
  assert.equal(rt.account, null);
  assert.equal(rt.count, 1);
  assert.deepEqual(rt.owner, { name: null, person: false });
});

test('priority comes from the aggregate: rows per priority merge into one group (sum, max date, highest priority)', async () => {
  const groups = [
    { o: OS1, n: '00001001', a: ACC1, an: 'Avery Chen', k: 'Transfer Reservation', p: 'Low', c: 7000, l: iso(28) },
    { o: OS1, n: '00001001', a: ACC1, an: 'Avery Chen', k: 'Transfer Reservation', p: 'Critical', c: 5, l: iso(20) },
    { o: OS1, n: '00001001', a: ACC1, an: 'Avery Chen', k: 'Transfer Reservation', p: 'Medium', c: 10, l: iso(22) },
  ];
  const { r, soql } = await queue({ over: { groups, newest: [] } });
  const tr = r.items.filter((x) => x.kind === 'exception');
  assert.equal(tr.length, 1);
  assert.equal(tr[0].count, 7015);
  assert.equal(tr[0].at, iso(28));
  assert.equal(tr[0].priority, 'Critical');
  assert.ok(soql().find((q) => q.includes('COUNT(Id) c, MAX(CreatedDate) l')).includes('GROUP BY OrderSummaryId, OrderSummary.OrderNumber, OrderSummary.AccountId, OrderSummary.Account.Name, Category, Priority'));
});

test('a group with unknown priority ranks as Low and sorts by date within that bucket', async () => {
  const g = (o, k, p, l) => ({ o: id18('1Os', o), n: String(o), a: null, an: null, k, p, c: 1, l: iso(l) });
  const groups = [g(10, 'A', 'Low', 10), g(11, 'B', null, 20), g(12, 'C', 'Low', 15), g(13, 'D', 'Medium', 1)];
  const { r } = await queue({ over: { groups, newest: [], cases: [] } });
  assert.deepEqual(r.items.map((x) => x.category), ['D', 'B', 'C', 'A']);
});

test('one huge category cannot starve other groups of priority (more than 300 groups)', async () => {
  const groups = Array.from({ length: 450 }, (_, i) => ({ o: id18('1Os', 100 + i), n: String(i), a: null, an: null, k: i % 2 ? 'Routing' : 'Transfer Reservation', p: i % 3 ? 'High' : 'Low', c: 1, l: iso(1 + (i % 28)) }));
  const { r } = await queue({ over: { groups, newest: [], cases: [] } });
  assert.equal(r.items.length, 300);
  assert.ok(r.items.every((x) => x.priority !== null));
  assert.equal(r.truncated, true);
});

test('range: all reads the last 12 months, known keys apply theirs, anything else falls back to 90d', async () => {
  for (const [url, want, clause] of [
    ['/api/service/queue?range=all', 'all', 'LAST_N_DAYS:365'],
    ['/api/service/queue?range=7d', '7d', 'LAST_N_DAYS:7'],
    ['/api/service/queue?range=bogus', '90d', 'LAST_N_DAYS:90'],
    ['/api/service/queue', '90d', 'LAST_N_DAYS:90'],
  ]) {
    const { r, soql } = await queue({}, url);
    assert.equal(r.range, want);
    for (const q of soql().filter((q) => !q.includes('CaseId IN'))) assert.equal(q.includes('CreatedDate = '), !!clause, q);
    if (clause) assert.ok(soql().filter((q) => !q.includes('CaseId IN')).every((q) => q.includes(`CreatedDate = ${clause}`)));
  }
});

test('without ProcessException the queue is cases only and never queries exceptions', async () => {
  const { r, soql } = await queue({ org: { objects: Object.keys(SCHEMA).filter((o) => o !== 'ProcessException') } });
  assert.equal(r.objects.ProcessException, false);
  assert.deepEqual(r.items.map((x) => x.key), [CASE1]);
  assert.deepEqual(r.items[0].fromExceptions, []);
  assert.ok(!soql().some((q) => q.includes('ProcessException')));
});

test('ProcessException without CaseId: no CaseId filter, no linked query', async () => {
  const pe = SCHEMA.ProcessException.filter((f) => f.name !== 'CaseId');
  const { soql } = await queue({ org: { schema: { ProcessException: pe } } });
  assert.ok(!soql().some((q) => q.includes('CaseId')));
});

test('a failing section is reported and the other still shows', async () => {
  const boom = () => { throw new Error('QUERY_TIMEOUT'); };
  const { r } = await queue({ over: { groups: boom } });
  assert.deepEqual(r.items.map((x) => x.key), [CASE1]);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /^Exceptions: /);
});

test('hitting a LIMIT sets truncated', async () => {
  const groups = Array.from({ length: 300 }, (_, i) => ({ o: id18('1Os', 100 + i), n: String(i), a: null, an: null, k: 'Routing', p: 'Low', c: 1, l: iso(1) }));
  assert.equal((await queue({ over: { groups: groups.slice(0, 300), newest: [] } })).r.truncated, false);
  const { r } = await queue({ over: { groups: [...groups, { ...groups[0], o: id18('1Os', 999) }], newest: [] } });
  assert.equal(r.truncated, true);
  const raw = await queue({ over: { groups: Array.from({ length: 2000 }, () => groups[0]), newest: [] } });
  assert.equal(raw.r.truncated, true);
  const small = await queue();
  assert.equal(small.r.truncated, false);
});

test('only GET queries and describes are issued', async () => {
  const { calls } = await queue();
  assert.ok(calls.every((c) => c.startsWith('/query?q=') || /^\/sobjects\/\w+\/describe$/.test(c)));
});
