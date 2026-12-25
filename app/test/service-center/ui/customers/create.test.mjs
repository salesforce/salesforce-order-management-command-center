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
import { loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { openCustomers, openCreate, fillFields, checkCustomer, customerReady, healthy, isOp, submits } from '../../../support/service-center/customers.mjs';
const pw = await loadPlaywright(), options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const operations = ['customer.preview', 'customer.submit'];
const start = (name, opts = {}) => openCustomers(pw, name, { operations, ...opts });
const blankAddress = { street: '', city: '', state: '', postalCode: '', country: '' };
const person = { firstName: 'Taylor', lastName: 'New', email: 'taylor.new@example.com', phone: '(415) 555-0199', street: '1 Sample Lane', city: 'Austin', state: 'TX', postalCode: '78704', country: 'US' };

for (const kind of ['person', 'business']) test(`Customers Create: ${kind} checks details sends exact confirmed payload and opens the created customer`, options, async () => {
  const s = await start(`customers-create-${kind}`);
  try {
    await openCreate(s);
    let fields = person, name = 'Taylor New';
    if (kind === 'business') {
      await s.page.getByRole('button', { name: 'Business', exact: true }).click();
      fields = { company: 'Test Cycle Works', phone: person.phone, street: person.street, city: person.city, state: person.state, postalCode: person.postalCode, country: person.country,
        cFirstName: 'Taylor', cLastName: 'New', cEmail: person.email, cPhone: '(415) 555-0188' }; name = fields.company;
    }
    await fillFields(s, fields); await checkCustomer(s);
    const body = s.fixture.calls.find(isOp('customer.preview')).body;
    const expected = kind === 'person'
      ? { op: 'customer.preview', kind, recordTypeId: 'D01200000000001', firstName: 'Taylor', lastName: 'New', email: person.email, phone: person.phone, address: { street: person.street, city: person.city, state: person.state, postalCode: person.postalCode, country: person.country } }
      : { op: 'customer.preview', kind, recordTypeId: 'D01200000000002', company: fields.company, phone: fields.phone, address: { street: fields.street, city: fields.city, state: fields.state, postalCode: fields.postalCode, country: fields.country }, contact: { firstName: fields.cFirstName, lastName: fields.cLastName, email: fields.cEmail, phone: fields.cPhone } };
    assert.deepEqual(body, expected);
    assert.equal(submits(s).length, 0);
    assert.match(await s.page.locator('.nc-res').innerText(), new RegExp(name));
    await s.page.locator('.nc-res button.primary').press('Enter');
    await s.page.locator('#idbar .idchip.ok').filter({ hasText: 'Created on this call' }).waitFor();
    assert.equal(submits(s).length, 1);
    assert.deepEqual(submits(s)[0].body, { ...expected, op: 'customer.submit', confirm: true });
    const id = new URL(s.page.url()).hash.split('/')[2]; await customerReady(s, id, name);
    await s.page.locator('.tk-card.empty').waitFor(); healthy(s, { writes: true });
  } finally { await s.close(); }
});

for (const [kind, fields, message] of [
  ['person', { firstName: '', lastName: '', email: '' }, 'Last name is required'],
  ['business', { company: '', cLastName: '' }, 'Company name is required'],
  ['business', { company: 'Valid business', cLastName: '' }, 'Last name'],
  ['person', { lastName: 'New', email: 'invalid-email' }, 'email'],
  ['person', { lastName: 'New', phone: 'not-a-phone' }, 'phone'],
  ['person', { lastName: 'X'.repeat(81) }, 'Last name'],
  ['person', { lastName: 'New', email: '', phone: '' }, 'Give an email or a phone number'],
]) test(`Customers Create: invalid ${kind} ${message} cannot reach duplicate approval or submit`, options, async () => {
  const s = await start(`customers-create-invalid-${kind}-${message}`);
  try {
    await openCreate(s);
    if (kind === 'business') await s.page.getByRole('button', { name: 'Business', exact: true }).click();
    await fillFields(s, fields);
    await s.page.getByRole('button', { name: 'Check for duplicates', exact: true }).click();
    await s.page.locator('.newcust [role=alert]').waitFor();
    assert.match(await s.page.locator('.newcust [role=alert]').innerText(), new RegExp(message, 'i'));
    assert.equal(await s.page.locator('.nc-res').count(), 0); assert.equal(submits(s).length, 0);
    assert.equal(s.fixture.calls.filter((c) => c.pathname === '/api/cs/duplicates').length, 0); healthy(s, { writes: true });
  } finally { await s.close(); }
});

test('Customers Create: optional fields may be empty and edits invalidate the duplicate approval', options, async () => {
  const s = await start('customers-create-empty-optionals');
  try {
    await openCreate(s); await fillFields(s, { lastName: 'Onlyname', email: '', phone: '(415) 555-0198' }); await checkCustomer(s);
    assert.deepEqual(s.fixture.calls.find(isOp('customer.preview')).body.address, blankAddress);
    await fillFields(s, { lastName: 'Changed' });
    assert.equal(await s.page.locator('.nc-res').count(), 0); assert.equal(submits(s).length, 0);
    await checkCustomer(s); await s.page.locator('.nc-res button.primary').click();
    await s.page.locator('#idbar h1').filter({ hasText: 'Changed' }).waitFor(); healthy(s, { writes: true });
  } finally { await s.close(); }
});

for (const blocked of [true, false]) test(`Customers Create: duplicate ${blocked ? 'Block forbids saving' : 'Warn requires Create anyway'}`, options, async () => {
  const s = await start(`customers-create-duplicate-${blocked}`);
  try {
    await openCreate(s); await s.page.getByRole('button', { name: 'Business', exact: true }).click();
    await fillFields(s, { company: blocked ? 'Different Business' : 'Northwind Outfitters', cLastName: 'Caller', cEmail: blocked ? 'jordan.diaz@example.com' : 'unique.business@example.com' });
    await checkCustomer(s);
    if (blocked) {
      await s.page.locator('.nc-res.stop').waitFor(); assert.equal(await s.page.locator('.nc-res button').count(), 1);
      assert.equal(await s.page.getByRole('button', { name: 'Create anyway', exact: true }).count(), 0);
      assert.equal(submits(s).length, 0);
    } else {
      await s.page.locator('.nc-res.warn').waitFor();
      await s.page.getByRole('button', { name: 'Create anyway', exact: true }).click();
      await s.page.locator('#idbar h1').filter({ hasText: 'Northwind Outfitters' }).waitFor();
      assert.equal(submits(s).length, 1); assert.equal(submits(s)[0].body.anyway, true); assert.equal(submits(s)[0].body.confirm, true);
    }
    healthy(s, { writes: true });
  } finally { await s.close(); }
});

test('Customers Create: checking a duplicate and returning restores only that caller’s details', options, async () => {
  const s = await start('customers-create-check-match');
  try {
    await openCreate(s); await fillFields(s, { firstName: 'Different', lastName: 'Caller', email: 'avery.chen@example.com' }); await checkCustomer(s);
    await s.page.locator('.nc-match button').click();
    await s.page.locator('.idcard h2').filter({ hasText: 'Avery Chen' }).waitFor();
    await s.page.locator('.nc-not button').first().click(); await s.page.locator('.newcust').waitFor();
    assert.equal(await s.page.locator('[data-key="nc-firstName"]').inputValue(), 'Different');
    assert.equal(await s.page.locator('.nc-res').count(), 0);
    await s.page.locator('.newcust').getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(await s.page.locator('.newcust').count(), 0); assert.equal(submits(s).length, 0); healthy(s, { writes: true });
  } finally { await s.close(); }
});

for (const status of [422, 504]) test(`Customers Create: ${status === 422 ? 'definite save failure allows correction' : 'uncertain save never automatically retries'}`, options, async () => {
  const s = await start(`customers-create-save-failure-${status}`);
  try {
    await openCreate(s); await fillFields(s, person); await checkCustomer(s);
    s.fixture.respondNext(isOp('customer.submit'), { status, json: { error: 'Customer save unavailable' } });
    await s.page.locator('.nc-res button.primary').click(); await s.page.locator('.newcust [role=alert]').waitFor();
    assert.equal(submits(s).length, 1); assert.ok(['', '#/'].includes(new URL(s.page.url()).hash));
    if (status === 504) {
      assert.equal(await s.page.locator('.nc-res').count(), 0);
      assert.match(await s.page.locator('.newcust [role=alert]').innerText(), /may or may not have been created/);
    } else {
      assert.match(await s.page.locator('.newcust [role=alert]').innerText(), /Customer save unavailable/);
      await fillFields(s, { lastName: 'Corrected' }); await checkCustomer(s);
      await s.page.locator('.nc-res button.primary').click(); await s.page.locator('#idbar h1').filter({ hasText: 'Taylor Corrected' }).waitFor();
      assert.equal(submits(s).length, 2);
    }
    healthy(s, { writes: true });
  } finally { await s.close(); }
});

test('Customers Create: pending Submit disables repeated saves and sends one request', options, async () => {
  const s = await start('customers-create-submit-pending');
  try {
    await openCreate(s); await fillFields(s, person); await checkCustomer(s);
    const held = s.fixture.holdNext(isOp('customer.submit'));
    await s.page.locator('.nc-res button.primary').click(); const call = await held.started;
    await s.page.locator('.nc-res button.primary:disabled').waitFor();
    await s.page.locator('.nc-res button.primary').press('Enter'); assert.equal(submits(s).length, 1);
    assert.equal(call.body.lastName, 'New');
    // This response fixture isolates submission behavior; the happy paths verify actual sample creation.
    held.release({ status: 200, json: { accountId: 'DACC00000000001' } });
    await customerReady(s);
    assert.equal(submits(s).length, 1); healthy(s, { writes: true });
  } finally { await s.close(); }
});

test('Customers Create: editing during a delayed duplicate check discards its stale approval', options, async () => {
  const s = await start('customers-create-stale-check');
  try {
    await openCreate(s); await fillFields(s, person);
    const held = s.fixture.holdNext((c) => c.pathname === '/api/cs/duplicates');
    await s.page.getByRole('button', { name: 'Check for duplicates', exact: true }).click(); await held.started;
    await fillFields(s, { lastName: 'Changed' });
    const done = s.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/cs/duplicates');
    held.release({ status: 200, json: { checks: [], matches: [], hidden: 0, blocked: false, allowSave: true } }); await done;
    await s.page.getByRole('button', { name: 'Check for duplicates', exact: true }).waitFor();
    assert.equal(await s.page.locator('.nc-res').count(), 0); assert.equal(submits(s).length, 0); healthy(s, { writes: true });
  } finally { await s.close(); }
});

for (const mode of ['forbidden', 'unavailable', 'no-types', 'business-only', 'person-only']) test(`Customers Create: form capabilities ${mode} are respected`, options, async () => {
  const form = { canCreate: mode !== 'forbidden', person: ['person-only', 'forbidden'].includes(mode) ? { recordTypeId: 'D01200000000001' } : null, business: ['business-only', 'forbidden'].includes(mode) ? { recordTypeId: 'D01200000000002' } : null };
  const s = await start(`customers-create-capabilities-${mode}`, { setup: ({ fixture }) => fixture.respondNext('/api/cs/customer-form', mode === 'unavailable' ? { status: 503, json: { error: 'Capabilities unavailable' } } : { status: 200, json: form }) });
  try {
    if (['forbidden', 'no-types'].includes(mode)) {
      await s.page.locator('#fq').fill('nobody.unique@example.com'); await s.page.locator('.none').waitFor();
      assert.equal(await s.page.locator('.find-result button').count(), 0);
    } else if (mode === 'unavailable') {
      await s.page.locator('#fq').fill('nobody.unique@example.com'); await s.page.locator('.find-result').getByRole('button', { name: 'Create a new customer', exact: true }).click(); await s.page.locator('.newcust-box .err').filter({ hasText: 'Capabilities unavailable' }).waitFor();
    } else if (mode === 'person-only') {
      await openCreate(s); await s.page.locator('[data-key="nc-lastName"]').waitFor();
      assert.equal(await s.page.locator('.newcust .seg').count(), 0);
      assert.equal(await s.page.locator('[data-key="nc-company"]').count(), 0);
    } else {
      await openCreate(s); await s.page.locator('[data-key="nc-company"]').waitFor();
      assert.equal(await s.page.locator('.newcust .seg').count(), 0);
      assert.equal(await s.page.locator('[data-key="nc-lastName"]').count(), 0);
    }
    assert.equal(submits(s).length, 0); healthy(s, { writes: true });
  } finally { await s.close(); }
});

for (const [q, fields] of [['prefill@example.com', { email: 'prefill@example.com' }], ['(415) 555-0181', { phone: '(415) 555-0181' }], ['Taylor Unmatched', { firstName: 'Taylor', lastName: 'Unmatched' }]]) test(`Customers Create: search ${q} prefills only the matching form fields`, options, async () => {
  const s = await start(`customers-create-prefill-${q}`);
  try {
    await s.page.locator('#fq').fill(q); await s.page.locator('.find-result').getByRole('button', { name: 'Create a new customer', exact: true }).click();
    for (const [key, value] of Object.entries(fields)) assert.equal(await s.page.locator(`[data-key="nc-${key}"]`).inputValue(), value);
    assert.equal(submits(s).length, 0); healthy(s, { writes: true });
  } finally { await s.close(); }
});

for (const allowSave of [true, false]) test(`Customers Create: duplicate introduced after checking preserves ${allowSave ? 'Warn' : 'Block'} even when the match is hidden`, options, async () => {
  const s = await start(`customers-create-late-duplicate-${allowSave}`);
  try {
    await openCreate(s); await fillFields(s, person); await checkCustomer(s);
    s.fixture.respondNext(isOp('customer.submit'), { status: 422, json: { error: 'Duplicate introduced since check', duplicates: ['001000000000001AAA'], allowSave } });
    await s.page.locator('.nc-res button.primary').click();
    await s.page.locator(allowSave ? '.nc-res.warn' : '.nc-res.stop').waitFor();
    assert.equal(await s.page.locator('.nc-match').count(), 0, 'inaccessible records are not fabricated');
    assert.equal(await s.page.getByRole('button', { name: 'Create anyway', exact: true }).count(), allowSave ? 1 : 0);
    assert.equal(submits(s).length, 1); healthy(s, { writes: true });
  } finally { await s.close(); }
});

for (const step of ['preview', 'duplicates']) test(`Customers Create: failed ${step} check cannot approve saving and can be retried`, options, async () => {
  const s = await start(`customers-create-check-error-${step}`);
  try {
    await openCreate(s); await fillFields(s, person);
    s.fixture.respondNext(step === 'preview' ? isOp('customer.preview') : (c) => c.pathname === '/api/cs/duplicates', { status: 422, json: { error: 'Check unavailable' } });
    await s.page.getByRole('button', { name: 'Check for duplicates', exact: true }).click();
    await s.page.locator('.newcust [role=alert]').filter({ hasText: 'Check unavailable' }).waitFor();
    assert.equal(await s.page.locator('.nc-res').count(), 0); assert.equal(submits(s).length, 0);
    await checkCustomer(s); await s.page.locator('.nc-res.ok').waitFor(); healthy(s, { writes: true });
  } finally { await s.close(); }
});

test('Customers Create: changing account kind invalidates approval and a new search forgets the previous caller', options, async () => {
  const s = await start('customers-create-reset');
  try {
    await openCreate(s); await fillFields(s, person); await checkCustomer(s);
    await s.page.getByRole('button', { name: 'Business', exact: true }).click();
    assert.equal(await s.page.locator('.nc-res').count(), 0);
    await s.page.locator('#fq').fill('next.caller@example.com');
    await s.page.locator('.none').waitFor(); await s.page.locator('.find-result').getByRole('button', { name: 'Create a new customer', exact: true }).click();
    assert.equal(await s.page.locator('[data-key="nc-company"]').inputValue(), '');
    assert.equal(await s.page.locator('[data-key="nc-cEmail"]').inputValue(), 'next.caller@example.com');
    assert.equal(submits(s).length, 0); healthy(s, { writes: true });
  } finally { await s.close(); }
});
