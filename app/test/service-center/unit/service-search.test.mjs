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

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const ACC = id18('001', 1), ACC2 = id18('001', 2), OS = id18('1Os', 1);
const search = async (text, queries = [[/./, []]], opts = {}) => {
  const org = fakeOrg({ queries, ...opts });
  return { ...org, r: await org.core.route(`/api/service/search?q=${encodeURIComponent(text)}`) };
};

test('fewer than 2 real characters returns [] without calling the org', async () => {
  for (const t of ['', 'a', ' a ', '\\\\']) {
    const { r, calls } = await search(t);
    assert.deepEqual(r, []);
    assert.equal(calls.length, 0, t);
  }
});

test("quotes, % and _ are escaped inside LIKE", async () => {
  const { soql } = await search("o'b%");
  const qs = soql();
  assert.equal(qs.length, 3);
  assert.ok(qs.every((q) => q.includes("LIKE '%o\\'b\\%%'") || q.includes("LIKE 'o\\'b\\%%'")), qs.join('\n'));
});

test('an order-number prefix hit ranks first and carries the order id', async () => {
  const { r } = await search('0000100', [
    [/FROM Account /, [{ Id: ACC, Name: 'Acme 0000100', BillingCity: 'Austin', BillingState: 'TX' }]],
    [/FROM Contact /, []],
    [/FROM OrderSummary /, [{ Id: OS, OrderNumber: '00001001', AccountId: ACC2, Account: { Name: 'Jordan Diaz' }, BillingEmailAddress: 'jd@example.com', BillingCity: 'Denver', BillingState: 'CO' }]],
  ]);
  assert.deepEqual(r[0], { accountId: ACC2, name: 'Jordan Diaz', email: 'jd@example.com', city: 'Denver', state: 'CO', matched: 'Order 00001001', orderId: OS });
  assert.equal(r[1].accountId, ACC);
  assert.equal(r[1].matched, 'Name');
});

test('one row per account; exact email outranks partial; blanks filled from contacts', async () => {
  const { r } = await search('Avery@example.com', [
    [/FROM Account /, [
      { Id: ACC2, Name: 'Avery Holdings', PersonEmail: 'avery@example.com.au' },
      { Id: ACC, Name: 'Avery Chen', PersonEmail: 'avery@example.com', BillingCity: null, BillingState: null }]],
    [/FROM Contact /, [{ AccountId: ACC, Account: { Name: 'Avery Chen', BillingCity: 'Austin', BillingState: 'TX' }, Name: 'Avery Chen', Email: 'avery@example.com' }]],
    [/FROM OrderSummary /, []],
  ]);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { accountId: ACC, name: 'Avery Chen', email: 'avery@example.com', city: 'Austin', state: 'TX', matched: 'Email', orderId: null });
  assert.equal(r[1].accountId, ACC2);
  assert.equal(r[1].matched, 'Email');
});

test('a missing Contact object means no Contact query', async () => {
  const { soql } = await search('avery', [[/./, []]], { objects: Object.keys(SCHEMA).filter((o) => o !== 'Contact') });
  assert.ok(!soql().some((q) => q.includes('FROM Contact')));
  assert.equal(soql().length, 2);
});

test('input is capped at 80 characters', async () => {
  const { soql } = await search('x'.repeat(200));
  assert.ok(soql().every((q) => q.includes('x'.repeat(80)) && !q.includes('x'.repeat(81))));
});
