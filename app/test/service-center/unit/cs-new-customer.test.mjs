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
// A new customer (Find a customer's Create a new customer), against the fake org: which record types the form uses
// (/api/cs/customer-form) and the duplicate check before anything is saved (/api/cs/duplicates). The org's own duplicate
// rules decide where an alerting or blocking rule covers the record; elsewhere the app checks email and phone itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg, SCHEMA as ORG } from "../../support/fake-org.mjs";
import { customerRecords } from "../../../public/composition/om-core.js";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const A1 = id18('001', 1), A2 = id18('001', 2), C9 = id18('003', 9), RT_P = id18('012', 1), RT_X = id18('012', 2), RT_B = id18('012', 3), RT_L = id18('012', 4);
const SCHEMA = {
  Account: f('Id', 'Name', 'IsPersonAccount', 'PersonEmail', 'Phone', 'PersonMobilePhone', 'BillingCity', 'BillingState', 'BillingPostalCode'),
  Contact: [...f('Id', 'Name', 'Email', 'Phone', 'IsPersonAccount'), ref('AccountId', 'Account', 'Account')],
  RecordType: f('Id', 'DeveloperName', 'IsPersonType', 'SobjectType', 'IsActive'),
};
// A demo org's trap: a business record type named Person_Account.
const RTS = [{ Id: RT_P, DeveloperName: 'PersonAccount', IsPersonType: true }, { Id: RT_X, DeveloperName: 'Person_Account', IsPersonType: false },
  { Id: RT_L, DeveloperName: 'Location', IsPersonType: false }, { Id: RT_B, DeveloperName: 'Business_Account', IsPersonType: false }];
const INFOS = RTS.map((r) => ({ recordTypeId: r.Id, developerName: r.DeveloperName, available: r.Id !== RT_X, defaultRecordTypeMapping: r.Id === RT_P, master: false }))
  .concat({ recordTypeId: '012000000000000AAA', developerName: 'Master', available: true, defaultRecordTypeMapping: false, master: true });
const ACCOUNTS = [
  { Id: A1, Name: 'Salesforce Tower Cafe', IsPersonAccount: false, Phone: '+1-415-111-2222', BillingCity: 'San Francisco', BillingState: 'CA', BillingPostalCode: '94102' },
  { Id: A2, Name: "Siobhán O'Brien", IsPersonAccount: true, PersonEmail: "o'brien@example.com", Phone: '(512) 555-0142', BillingCity: 'Austin', BillingState: 'TX', BillingPostalCode: '78704' },
];
const byIds = (q) => ACCOUNTS.filter((a) => q.includes(`'${a.Id}'`));
const ALERT = { name: 'Standard_Account_Duplicate_Rule', active: true, actionOnInsert: 'Allow', operationsOnInsert: ['Alert', 'Report'] };
const REPORT = { name: 'B2C_Commerce_Standard_Person_Accounts', active: true, actionOnInsert: 'Allow', operationsOnInsert: ['Report'] };
const noMatch = { allowSave: true, duplicateError: false, duplicateRules: [], matches: [] };
const matchOn = (id, rule, allowSave = true, objectApiName = 'Account') => ({ allowSave, duplicateError: true, duplicateRules: [rule],
  matches: [{ objectApiName, recordIds: [id], duplicateResultInfos: { [rule]: { allowSave, rule, matchResultInfo: { recordIds: [id], rule: 'Match_Rule' } } } }] });

function org({ rts = RTS, rtFails = false, infos = INFOS, createable = true, gets = [], predupe = () => noMatch, search = () => [], queries = [] } = {}) {
  return fakeOrg({
    objects: [...Object.keys(ORG), 'RecordType'], schema: SCHEMA, search, gets,
    describes: { Account: { ...(createable !== undefined && { createable }), ...(infos && { recordTypeInfos: infos }) } },
    posts: [[/^\/ui-api\/predupe$/, predupe]],
    queries: [
      [/FROM RecordType/, () => { if (rtFails) throw Object.assign(new Error('INSUFFICIENT_ACCESS'), { httpStatus: 400 }); return rts; }],
      ...queries,
      [/FROM Contact WHERE Email = /, []],
      [/FROM Account WHERE Id IN/, byIds],
      [/FROM OrderSummary/, []], [/FROM Case/, []], [/FROM ProcessException/, []], [/FROM OrderItemSummary/, []],
    ] });
}
const dupUrl = (o) => `/api/cs/duplicates?${new URLSearchParams(o)}`;
const PERSON = { kind: 'person', recordTypeId: RT_P, firstName: 'Jordan', lastName: 'New', email: 'jordan.new@example.com', phone: '', city: 'Austin', postalCode: '78704' };
const BUSINESS = { kind: 'business', recordTypeId: RT_B, company: 'Salesforce Tower Cafe', phone: '+1-415-111-2222', city: 'San Francisco', postalCode: '94102',
  cFirstName: 'Jordan', cLastName: 'New', cEmail: 'jordan.new@example.com' };

test('customer-form picks the person type by IsPersonType, not by name', async () => {
  const r = await org().core.route('/api/cs/customer-form');
  assert.deepEqual(r, { canCreate: true, person: { recordTypeId: RT_P }, business: { recordTypeId: RT_B } });
});

test('without Business_Account, the business type is the first available non-person one', async () => {
  const rts = RTS.filter((x) => x.Id !== RT_B);
  const r = await org({ rts, infos: INFOS.filter((x) => x.recordTypeId !== RT_B) }).core.route('/api/cs/customer-form');
  assert.equal(r.business.recordTypeId, RT_L); // Person_Account isn't available to this user
});

test('no person record type hides Person', async () => {
  let r = await org({ rts: RTS.filter((x) => !x.IsPersonType) }).core.route('/api/cs/customer-form');
  assert.equal(r.person, null);
  assert.equal(r.business.recordTypeId, RT_B);
  r = await org({ rtFails: true }).core.route('/api/cs/customer-form');
  assert.deepEqual([r.person, r.business], [null, null]);
});

test('an org without person accounts or record types creates businesses with its default type', async () => {
  const o = fakeOrg({ objects: [...Object.keys(ORG)], schema: { Account: f('Id', 'Name', 'Phone', 'BillingCity') }, describes: { Account: { createable: true } }, queries: [] });
  assert.deepEqual(await o.core.route('/api/cs/customer-form'), { canCreate: true, person: null, business: { recordTypeId: null } });
});

test('canCreate follows the Account describe', async () => {
  assert.equal((await org({ createable: false }).core.route('/api/cs/customer-form')).canCreate, false);
  assert.equal((await org({ createable: undefined, infos: null }).core.route('/api/cs/customer-form')).canCreate, true); // in-org describes say neither
});

test('customerRecords gives exactly the fields the write sends, empty ones left out', () => {
  assert.deepEqual(customerRecords({ kind: 'person', recordTypeId: RT_P, firstName: 'Jordan', lastName: 'New', email: 'j@example.com', phone: '', address: { city: 'Austin', postalCode: '78704' } }),
    { account: { RecordTypeId: RT_P, FirstName: 'Jordan', LastName: 'New', PersonEmail: 'j@example.com', BillingCity: 'Austin', BillingPostalCode: '78704' }, contact: null });
  assert.deepEqual(customerRecords({ kind: 'business', recordTypeId: null, company: 'Lakeside Bikes', phone: '512', address: { street: '88 Lamar' }, contact: { lastName: 'New', email: 'j@example.com' } }),
    { account: { Name: 'Lakeside Bikes', Phone: '512', BillingStreet: '88 Lamar' }, contact: { LastName: 'New', Email: 'j@example.com' } });
});

test('an alerting org rule checks the business account', async () => {
  const o = org({ gets: [[/^\/ui-api\/duplicates\/Account\?recordTypeId=/, { duplicateRules: [ALERT] }], [/^\/ui-api\/duplicates\/Contact/, { duplicateRules: [REPORT] }]],
    predupe: (b) => (b.apiName === 'Account' ? matchOn(A1, ALERT.name) : noMatch) });
  const r = await o.core.route(dupUrl(BUSINESS));
  const acct = r.checks.find((c) => c.record === 'account');
  assert.equal(acct.by, 'org');
  assert.deepEqual(acct.rules, [{ name: ALERT.name, label: 'Standard Account Duplicate Rule', allowSave: true }]);
  assert.deepEqual(r.matches.find((m) => m.record === 'account'), { accountId: A1, name: 'Salesforce Tower Cafe', city: 'San Francisco', state: 'CA', record: 'account', rule: ALERT.name, by: 'org', allowSave: true });
  assert.deepEqual([r.allowSave, r.blocked], [true, false]);
  const sent = o.bodies.find((b) => b.apiName === 'Account');
  assert.deepEqual(sent.fields, { RecordTypeId: RT_B, Name: 'Salesforce Tower Cafe', Phone: '+1-415-111-2222', BillingCity: 'San Francisco', BillingPostalCode: '94102' });
});

test('a blocking rule blocks', async () => {
  const block = { ...ALERT, actionOnInsert: 'Block', operationsOnInsert: ['Report'] };
  const o = org({ gets: [[/^\/ui-api\/duplicates\/Account/, { duplicateRules: [block] }]], predupe: () => matchOn(A1, block.name, false) });
  const r = await o.core.route(dupUrl({ ...BUSINESS, cEmail: '' }));
  assert.deepEqual([r.allowSave, r.blocked], [false, true]);
  assert.equal(r.matches.find((m) => m.by === 'org').allowSave, false);
});

test("a Report-only rule doesn't count, so the app checks", async () => {
  const o = org({ gets: [[/^\/ui-api\/duplicates\/Account/, { duplicateRules: [ALERT] }], [/^\/ui-api\/duplicates\/Contact/, { duplicateRules: [REPORT] }]],
    queries: [[/FROM Contact WHERE Email = /, []]] });
  const r = await o.core.route(dupUrl(BUSINESS));
  assert.equal(r.checks.find((c) => c.record === 'contact').by, 'app');
  assert.ok(o.soql().some((q) => q.includes("FROM Contact WHERE Email = 'jordan.new@example.com'")));
  assert.equal(o.bodies.filter((b) => b.apiName === 'Contact').length, 0);
});

test('NO_ACTIVE_DUPLICATE_RULE means the app checks', async () => {
  const none = () => { throw Object.assign(new Error('NO_ACTIVE_DUPLICATE_RULE: No active duplicate rules are defined for the Account object type.'), { httpStatus: 400 }); };
  const o = org({ predupe: none, queries: [[/FROM Contact WHERE Email = /, []]] });
  const r = await o.core.route(dupUrl(PERSON));
  assert.deepEqual(r.checks.map((c) => [c.record, c.by]), [['account', 'app']]);
  assert.deepEqual(r.matches, []);
  assert.deepEqual([r.allowSave, r.blocked], [true, false]);
});

test('any other duplicate check error is shown, not taken for "no rule"', async () => {
  const o = org({ predupe: () => { throw Object.assign(new Error('REQUEST_LIMIT_EXCEEDED'), { httpStatus: 403 }); } });
  await assert.rejects(o.core.route(dupUrl(PERSON)), /REQUEST_LIMIT_EXCEEDED/);
});

test("the app's check escapes quotes", async () => {
  const o = org({ gets: [[/^\/ui-api\/duplicates\/Account/, { duplicateRules: [] }]], queries: [[/FROM Contact WHERE Email = /, [{ AccountId: A2, Email: "o'brien@example.com" }]]] });
  const r = await o.core.route(dupUrl({ ...PERSON, email: "O'Brien@example.com" }));
  assert.ok(o.soql().some((q) => q.includes("Email = 'o\\'brien@example.com'")));
  assert.deepEqual(r.matches, [{ accountId: A2, name: "Siobhán O'Brien", city: 'Austin', state: 'TX', record: 'account', rule: null, by: 'app', allowSave: true }]);
  assert.deepEqual([r.allowSave, r.blocked], [true, false]); // the app's check warns, never blocks
});

test("the app's check looks phones up in the search index", async () => {
  const o = org({ gets: [[/^\/ui-api\/duplicates\/Account/, { duplicateRules: [] }]], search: (q) => (q.includes('IN PHONE FIELDS') ? [{ attributes: { type: 'Account' }, Id: A2 }] : []) });
  const r = await o.core.route(dupUrl({ ...PERSON, email: '', phone: '(512) 555-0142' }));
  assert.equal(o.sosl().length, 1);
  assert.match(o.sosl()[0], /^FIND \{5125550142\} IN PHONE FIELDS/);
  assert.deepEqual(r.matches.map((m) => [m.accountId, m.by, m.allowSave]), [[A2, 'app', true]]);
  assert.equal(r.checks[0].via, 'index');
});

test('a matched contact maps to its account', async () => {
  const o = org({ gets: [[/^\/ui-api\/duplicates\/Account/, { duplicateRules: [ALERT] }], [/^\/ui-api\/duplicates\/Contact/, { duplicateRules: [ALERT] }]],
    predupe: (b) => (b.apiName === 'Contact' ? matchOn(C9, ALERT.name, true, 'Contact') : noMatch),
    queries: [[/SELECT Id, AccountId FROM Contact WHERE Id IN/, [{ Id: C9, AccountId: A1 }]]] });
  const r = await o.core.route(dupUrl(BUSINESS));
  assert.deepEqual(r.matches.map((m) => [m.accountId, m.record, m.by]), [[A1, 'contact', 'org']]);
});

test('bad input is refused before any call', async () => {
  const o = org();
  await assert.rejects(o.core.route(dupUrl({ ...PERSON, kind: 'robot' })), (e) => e.code === 400);
  await assert.rejects(o.core.route(dupUrl({ ...PERSON, recordTypeId: 'nope' })), (e) => e.code === 400);
  assert.deepEqual(o.calls, []);
});

test('when the rules configuration can’t be read and the check names no rule, the app checks too', async () => {
  // In-org the configuration is a 404; an empty answer then isn't "the org's rules found nothing".
  const o = org({ predupe: () => noMatch, queries: [[/FROM Contact WHERE Email = /, [{ AccountId: A2, Email: "o'brien@example.com" }]]] });
  const r = await o.core.route(dupUrl({ ...PERSON, email: "o'brien@example.com" }));
  assert.deepEqual(r.checks.map((c) => [c.record, c.by]), [['account', 'app']]);
  assert.deepEqual(r.matches.map((m) => [m.accountId, m.by]), [[A2, 'app']]);
  const named = org({ predupe: () => ({ ...noMatch, duplicateRules: [ALERT.name] }) }); // a rule ran and matched nothing
  assert.deepEqual((await named.core.route(dupUrl(PERSON))).checks.map((c) => c.by), ['org']);
});

test('a match the user can’t read still counts', async () => {
  const LEAD = id18('00Q', 1), block = { ...ALERT, actionOnInsert: 'Block', operationsOnInsert: [] };
  const o = org({ gets: [[/^\/ui-api\/duplicates\/Account/, { duplicateRules: [block] }]], predupe: () => matchOn(LEAD, block.name, false, 'Lead') });
  const r = await o.core.route(dupUrl({ ...BUSINESS, cLastName: '', cFirstName: '', cEmail: '' }));
  assert.deepEqual([r.blocked, r.allowSave, r.matches, r.hidden], [true, false, [], 1]);
});
