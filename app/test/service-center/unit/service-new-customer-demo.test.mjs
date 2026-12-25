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
// The sample data behind Find's Create a new customer (?demo=1): the form's record types, the duplicate check's three
// outcomes (an org rule that alerts, one that blocks, and the app's own check where there's no rule), and a created customer
// whose page then loads like anyone's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from "../../../public/service-center/demo.js";

function setup() {
  const demo = createDemo({ latency: false });
  const act = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  const dups = (o) => demo.route(`/api/cs/duplicates?${new URLSearchParams(o)}`);
  return { demo, act, dups };
}
const PERSON = { kind: 'person', firstName: 'Jordan', lastName: 'New', email: 'jordan.new@example.com', phone: '', address: { city: 'Austin', state: 'TX', postalCode: '78704' } };
const BUSINESS = { kind: 'business', company: 'Lakeside Bikes LLC', phone: '(512) 555-0100', address: { city: 'Austin' }, contact: { firstName: 'Jordan', lastName: 'New', email: 'jordan.new@example.com' } };
const flat = (b) => ({ kind: b.kind, recordTypeId: b.recordTypeId || '', firstName: b.firstName || '', lastName: b.lastName || '', company: b.company || '', email: b.email || '', phone: b.phone || '',
  cFirstName: b.contact?.firstName || '', cLastName: b.contact?.lastName || '', cEmail: b.contact?.email || '', cPhone: b.contact?.phone || '' });

test('the form offers both kinds', async () => {
  const { demo } = setup();
  const f = await demo.route('/api/cs/customer-form');
  assert.equal(f.canCreate, true);
  assert.ok(f.person.recordTypeId && f.business.recordTypeId && f.person.recordTypeId !== f.business.recordTypeId);
});

test('a business named like Northwind Outfitters gets the org rule’s alert', async () => {
  const { dups } = setup();
  const r = await dups(flat({ ...BUSINESS, company: 'Northwind Outfitters Inc' }));
  assert.deepEqual([r.allowSave, r.blocked], [true, false]);
  const m = r.matches.find((x) => x.record === 'account');
  assert.deepEqual([m.name, m.by, m.rule, m.allowSave], ['Northwind Outfitters', 'org', 'Standard_Account_Duplicate_Rule', true]);
  assert.equal(r.checks.find((c) => c.record === 'account').by, 'org');
});

test('a business contact with a sample customer’s email is blocked by the pretend contact rule', async () => {
  const { dups } = setup();
  const r = await dups(flat({ ...BUSINESS, contact: { lastName: 'Diaz', email: 'jordan.diaz@example.com' } }));
  assert.deepEqual([r.allowSave, r.blocked], [false, true]);
  assert.deepEqual(r.matches.map((m) => [m.name, m.record, m.by, m.allowSave]), [['Jordan Diaz', 'contact', 'org', false]]);
});

test('a new person is checked by the app against sample emails and phones', async () => {
  const { dups } = setup();
  let r = await dups(flat(PERSON));
  assert.deepEqual([r.checks.map((c) => c.by), r.matches, r.allowSave], [['app'], [], true]);
  r = await dups(flat({ ...PERSON, email: '', phone: '303.555.0142' }));
  assert.deepEqual(r.matches.map((m) => [m.name, m.by, m.allowSave]), [['Jordan Diaz', 'app', true]]);
  assert.equal(r.blocked, false);
});

test('submit without confirm is refused, and bad input before anything is created', async () => {
  const { act, demo } = setup();
  await assert.rejects(act({ op: 'customer.submit', ...PERSON }), /confirm/);
  await assert.rejects(act({ op: 'customer.preview', ...PERSON, lastName: '' }), /Last name is required/);
  assert.equal(demo.customers().length, 6);
});

test('a save the org’s rule refuses comes back with the match, and Create anyway saves past an alert', async () => {
  const { act, demo } = setup();
  const nw = { ...BUSINESS, company: 'Northwind Outfitters' };
  await assert.rejects(act({ op: 'customer.submit', ...nw, confirm: true }), (e) => e.code === 422 && e.duplicates?.length === 1 && e.allowSave === true);
  const r = await act({ op: 'customer.submit', ...nw, anyway: true, confirm: true });
  assert.ok(r.accountId);
  await assert.rejects(act({ op: 'customer.submit', ...BUSINESS, contact: { lastName: 'Diaz', email: 'jordan.diaz@example.com' }, anyway: true, confirm: true }), (e) => e.code === 422 && e.allowSave === false);
  assert.equal(demo.customers().length, 7);
});

test('a created customer is found by email and their page loads with no orders', async () => {
  const { act, demo } = setup();
  const p = await act({ op: 'customer.preview', ...PERSON });
  assert.equal(p.account.LastName, 'New');
  const { accountId } = await act({ op: 'customer.submit', ...PERSON, confirm: true });
  const f = await demo.route(`/api/cs/find?q=${encodeURIComponent('jordan.new@example.com')}`);
  assert.deepEqual([f.total, f.rows[0].accountId, f.rows[0].name, f.rows[0].orders, f.rows[0].zip], [1, accountId, 'Jordan New', 0, '78704']);
  const s = await demo.route(`/api/service/customer/${accountId}`);
  assert.deepEqual([s.account.Name, s.account.PersonEmail, s.orders.length, s.cases.length], ['Jordan New', 'jordan.new@example.com', 0, 0]);
  const a = await demo.route(`/api/account/${accountId}`);
  assert.deepEqual([a.value.orders, a.value.spend, a.value.aov, a.loyalty.members.length], [0, 0, null, 0]);
  assert.deepEqual((await demo.route(`/api/cs/years/${accountId}`)).years, []);
  assert.equal((await demo.route(`/api/cs/cases/${accountId}`)).cases.length, 0);
  const b = await act({ op: 'customer.submit', ...BUSINESS, contact: { lastName: 'Lake', email: 'pat.lake@example.com' }, confirm: true }); // Jordan New's email is a customer's now
  const s2 = await demo.route(`/api/service/customer/${b.accountId}`);
  assert.deepEqual([s2.account.Name, s2.account.IsPersonAccount], ['Lakeside Bikes LLC', false]);
});
