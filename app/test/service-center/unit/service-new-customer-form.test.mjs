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
// Find's Create a new customer, the parts that decide what the agent is offered (service/new-customer.js), without a page:
// which outcome a check shows, what a refused save leaves on screen, and when typed details come back.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.document ??= { activeElement: null }; // keepFocus() looks at the focused field; there is none here
const { hooks, S } = await import("../../../public/service-center/ui.js");
hooks.j = async () => ({ canCreate: true, person: { recordTypeId: null }, business: { recordTypeId: null } });
const nc = await import("../../../public/service-center/new-customer.js");
const clear = { allowSave: true, blocked: false, checks: [], matches: [], hidden: 0 };

test('a block shows as a block even when its match can’t be read', () => {
  assert.equal(nc.outcomeKind({ ...clear, blocked: true, allowSave: false, hidden: 1 }), 'blocked');
  assert.equal(nc.outcomeKind({ ...clear, hidden: 1 }), 'warn');
  assert.equal(nc.outcomeKind({ ...clear, matches: [{ accountId: 'x' }] }), 'warn');
  assert.equal(nc.outcomeKind(clear), 'clear');
});

test('a save refused for matches the check can’t show keeps the refusal on screen', () => {
  assert.deepEqual(nc.withRefusal(clear, { duplicates: ['001000000000001AAA'], allowSave: true }), { ...clear, hidden: 1 });
  assert.deepEqual(nc.withRefusal(clear, { duplicates: [], allowSave: false }), { ...clear, hidden: 1, blocked: true, allowSave: false });
  const seen = { ...clear, matches: [{ accountId: 'x' }] };
  assert.equal(nc.withRefusal(seen, { duplicates: ['x'], allowSave: true }), seen);
});

test('typed details come back only from a match of the check they were typed for, and not once that customer is opened', () => {
  const typeAndCheck = () => {
    nc.openNewCustomer('first.caller@example.com');
    S.newCust.f.firstName = 'Pat';
    S.newCust.check = { key: 'k', preview: {}, dup: { ...clear, matches: [{ accountId: 'A1' }] } };
    nc.closeNewCustomer(true); // went to check A1
  };
  typeAndCheck();
  nc.openNewCustomer('', 'A2'); // "Not them?" on someone else
  assert.deepEqual([S.newCust.f.firstName, S.newCust.f.email], ['', '']);
  typeAndCheck();
  nc.openNewCustomer('', 'A1');
  assert.deepEqual([S.newCust.f.firstName, S.newCust.f.email], ['Pat', 'first.caller@example.com']);
  typeAndCheck();
  nc.closeNewCustomer(); // it was them: their page opened
  nc.openNewCustomer('', 'A1');
  assert.equal(S.newCust.f.firstName, '');
});

test('the create links are off while a search runs, so a stale result can’t open the form over the new one', () => {
  S.find = { ...(S.find || {}), q: 'Salesforce Tower Cafe', loading: true };
  assert.deepEqual(nc.createState(), { show: true, disabled: true });
  nc.closeNewCustomer();
  nc.openFromSearch(); // what the link's click does
  assert.equal(S.newCust.open, false, 'a click that lands while the search runs opens nothing');
  S.find.loading = false;
  assert.deepEqual(nc.createState(), { show: true, disabled: false });
  nc.openFromSearch();
  assert.equal(S.newCust.open, true);
  assert.equal(S.newCust.f.company, 'Salesforce Tower Cafe');
  nc.closeNewCustomer();
});

test('the create links are off as soon as the search is changed, before the new search starts', () => {
  // Find waits a moment after typing before it searches: the result on screen is still the last search's.
  S.find = { ...(S.find || {}), q: 'Salesforce Tower Cafe', loading: false, res: { kind: 'email', total: 0, rows: [] }, resQ: 'zyxw.nobody4471@example.com' };
  assert.equal(nc.createState().disabled, true);
  nc.openFromSearch();
  assert.equal(S.newCust.open, false);
  S.find.resQ = 'Salesforce Tower Cafe';
  assert.equal(nc.createState().disabled, false);
  nc.closeNewCustomer();
});
