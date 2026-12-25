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
// A new customer through the write gate (om-actions.js customer.preview / customer.submit), against a fake transport that
// refuses anything the gate wouldn't permit. The record write keeps its two shapes field by field, bad input fails before
// anything is sent, and a save the org's duplicate rules refuse comes back with the matches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActions, permitted, recordWrite, OPERATIONS } from "../../../public/service-center/actions/om-actions.js";
import { relayChecked } from "../../support/apex-source.mjs";

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const ACC = id18('001', 7), CON = id18('003', 7), A1 = id18('001', 1), RT = id18('012', 1);
const V = '/services/data/v68.0';

function fake(answers = []) {
  const calls = [];
  const send = async (method, path, body) => {
    assert.ok(permitted(method, path, body), `not permitted: ${method} ${path} ${JSON.stringify(body)}`);
    calls.push({ method, path, body });
    const hit = answers.find(([re]) => re.test(`${method} ${path}`));
    if (!hit) throw new Error(`Unexpected call ${method} ${path}`);
    const a = typeof hit[1] === 'function' ? hit[1]({ method, path, body }) : hit[1];
    return a && typeof a.status === 'number' ? a : { status: 200, body: a };
  };
  return { actions: createActions({ send: relayChecked(send), version: '68.0' }), calls };
}
const PERSON = { kind: 'person', recordTypeId: RT, firstName: 'Jordan', lastName: 'New', email: 'jordan.new@example.com', phone: '', address: { city: 'Austin', state: 'TX', postalCode: '78704' } };
const BUSINESS = { kind: 'business', recordTypeId: RT, company: 'Lakeside Bikes LLC', phone: '(512) 555-0100', address: { street: '88 Lamar Blvd', city: 'Austin' },
  contact: { firstName: 'Jordan', lastName: 'New', email: 'jordan.new@example.com' } };
const step = (obj, ref, body, extra = {}) => ({ method: 'POST', url: `${V}/sobjects/${obj}`, referenceId: ref, body, ...extra });
const personBody = (body = { RecordTypeId: RT, LastName: 'New' }, extra) => ({ allOrNone: true, compositeRequest: [step('Account', 'acct', body, extra)] });
const businessBody = (con = { AccountId: '@{acct.id}', LastName: 'New' }) => ({ allOrNone: true, compositeRequest: [step('Account', 'acct', { Name: 'Lakeside Bikes LLC' }), step('Contact', 'con', con)] });
const created = (...ids) => ({ compositeResponse: ids.map(([referenceId, id]) => ({ referenceId, httpStatusCode: 201, body: { id, success: true, errors: [] } })) });

test('recordWrite takes the person and business shapes, field by field', () => {
  assert.ok(recordWrite('POST', '/composite', personBody()));
  assert.ok(recordWrite('POST', '/composite', businessBody()));
  assert.ok(recordWrite('POST', '/composite', personBody(undefined, { httpHeaders: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' } })));
  assert.ok(OPERATIONS.includes('customer.preview') && OPERATIONS.includes('customer.submit'));
  const no = (b) => assert.equal(recordWrite('POST', '/composite', b), false, JSON.stringify(b));
  no(personBody({ LastName: 'New', OwnerId: id18('005', 1) })); // a field outside the list
  no(personBody({ LastName: 'New', Name: 'New' })); // a business field on a person
  no(personBody({ RecordTypeId: 'nope', LastName: 'New' }));
  no(personBody({ FirstName: 'Jordan' })); // no last name
  no({ allOrNone: true, compositeRequest: [step('Contact', 'acct', { LastName: 'New' })] }); // Contact as the first step
  no({ allOrNone: true, compositeRequest: [...businessBody().compositeRequest, step('Contact', 'con2', { AccountId: '@{acct.id}', LastName: 'Two' })] }); // a third step
  no(businessBody({ AccountId: A1, LastName: 'New' })); // a contact on someone else's account
  no(businessBody({ AccountId: '@{acct.id}', LastName: 'New', AccountId2: 'x' }));
  no({ ...personBody(), allOrNone: false });
  no(personBody(undefined, { httpHeaders: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true', 'Sforce-Auto-Assign': 'false' } }));
  no(personBody(undefined, { httpHeaders: { 'Sforce-Duplicate-Rule-Header': 'allowSave=false,runAsCurrentUser=false' } }));
  no({ allOrNone: true, compositeRequest: [{ ...step('Account', 'acct', { LastName: 'New' }), method: 'PATCH' }] });
  assert.equal(recordWrite('POST', '/sobjects/Account', { LastName: 'New' }), false); // only through the composite
});

test('customer.preview checks inputs and sends nothing', async () => {
  const { actions, calls } = fake();
  const bad = (b, re) => assert.rejects(actions.run({ op: 'customer.preview', ...b }), (e) => e.code === 400 && re.test(e.message));
  await bad({ ...PERSON, lastName: '' }, /^Last name is required$/);
  await bad({ ...PERSON, email: '', phone: '' }, /^Give an email or a phone number$/);
  await bad({ ...PERSON, email: 'bad@' }, /^Check the email address$/);
  await bad({ ...PERSON, phone: 'call me' }, /^Check the phone number$/);
  await bad({ ...PERSON, recordTypeId: 'nope' }, /^Bad record type Id$/);
  await bad({ ...PERSON, kind: 'robot' }, /^Choose a person or a business$/);
  await bad({ ...BUSINESS, company: '' }, /^Company name is required$/);
  await bad({ ...BUSINESS, phone: '', contact: { lastName: 'New' } }, /^Give an email or a phone number$/);
  const r = await actions.run({ op: 'customer.preview', ...PERSON });
  assert.deepEqual(r, { op: 'customer.preview', kind: 'person', contact: null,
    account: { RecordTypeId: RT, FirstName: 'Jordan', LastName: 'New', PersonEmail: 'jordan.new@example.com', BillingCity: 'Austin', BillingState: 'TX', BillingPostalCode: '78704' } });
  assert.equal(calls.length, 0);
});

test('customer.submit needs confirm', async () => {
  const { actions, calls } = fake();
  await assert.rejects(actions.run({ op: 'customer.submit', ...PERSON }), /^Error: Preview the change and confirm it before submitting$/);
  assert.equal(calls.length, 0);
});

test('customer.submit sends the person shape', async () => {
  const { actions, calls } = fake([[/composite$/, created(['acct', ACC])]]);
  const r = await actions.run({ op: 'customer.submit', ...PERSON, confirm: true });
  assert.deepEqual(r, { op: 'customer.submit', created: true, accountId: ACC, contactId: null });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, personBody({ RecordTypeId: RT, FirstName: 'Jordan', LastName: 'New', PersonEmail: 'jordan.new@example.com', BillingCity: 'Austin', BillingState: 'TX', BillingPostalCode: '78704' }));
});

test('customer.submit sends the business and its contact, all or nothing', async () => {
  const { actions, calls } = fake([[/composite$/, created(['acct', ACC], ['con', CON])]]);
  const r = await actions.run({ op: 'customer.submit', ...BUSINESS, confirm: true });
  assert.deepEqual([r.accountId, r.contactId], [ACC, CON]);
  const [a, c] = calls[0].body.compositeRequest;
  assert.deepEqual(a.body, { RecordTypeId: RT, Name: 'Lakeside Bikes LLC', Phone: '(512) 555-0100', BillingStreet: '88 Lamar Blvd', BillingCity: 'Austin' });
  assert.deepEqual(c.body, { AccountId: '@{acct.id}', FirstName: 'Jordan', LastName: 'New', Email: 'jordan.new@example.com' });
  assert.equal(calls[0].body.allOrNone, true);
});

test('Create anyway sends allowSave=true', async () => {
  const { actions, calls } = fake([[/composite$/, created(['acct', ACC], ['con', CON])]]);
  await actions.run({ op: 'customer.submit', ...BUSINESS, anyway: true, confirm: true });
  assert.deepEqual(calls[0].body.compositeRequest.map((s) => s.httpHeaders), [{ 'Sforce-Duplicate-Rule-Header': 'allowSave=true' }, { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' }]);
});

test('a save refused for a duplicate carries the match Ids', async () => {
  const dup = [{ errorCode: 'DUPLICATES_DETECTED', message: 'Use one of these records?', duplicateResult: { allowSave: true, duplicateRule: 'Standard_Account_Duplicate_Rule', matchResults: [{ matchRecords: [{ record: { Id: A1 } }] }] } }];
  const { actions } = fake([[/composite$/, { compositeResponse: [{ referenceId: 'acct', httpStatusCode: 400, body: dup }] }]]);
  await assert.rejects(actions.run({ op: 'customer.submit', ...PERSON, confirm: true }),
    (e) => e.code === 422 && /Use one of these records/.test(e.message) && e.allowSave === true && JSON.stringify(e.duplicates) === JSON.stringify([A1]));
});
