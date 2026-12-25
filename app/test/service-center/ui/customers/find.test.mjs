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
import { createDemo } from '../../../../public/service-center/demo.js';
import { loadPlaywright, T0 } from '../../../../tools/browser-kit.mjs';
import { openCustomers, search, isFind, customerReady, healthy, ACCOUNT } from '../../../support/service-center/customers.mjs';
const pw = await loadPlaywright(), options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const sample = () => createDemo({ now: T0, latency: false });

for (const [kind, q, order] of [
  ['name', 'Avery Chen'], ['email', 'AVERY.CHEN@example.com'], ['phone', '(512) 555-0110'],
  ['order', 'order 00035793', 'DOS000000000007'], ['case', 'case 00001042'],
]) test(`Customers Find: ${kind} search masks contacts and verifies identity before opening the correct route`, options, async () => {
  const s = await openCustomers(pw, `customers-find-${kind}`);
  try {
    const { page } = s;
    await search(s, q);
    const card = page.locator('.idcard'); await card.getByRole('heading', { name: 'Avery Chen' }).waitFor();
    assert.doesNotMatch(await card.innerText(), /avery\.chen@example\.com|\(512\) 555-0110/);
    const open = card.locator('.id-acts button.primary');
    assert.equal(await open.isDisabled(), true);
    await page.locator('#fq').press('Enter');
    assert.equal(await page.locator('#fchk-zip').evaluate((el) => el === document.activeElement), true);
    await page.locator('#fchk-zip').fill('00000');
    await page.locator('#fchk-zip-s.err-inline').waitFor();
    await card.locator('input[type=checkbox]').check();
    assert.equal(await open.isDisabled(), true);
    await page.locator('#fchk-zip').fill('78704');
    await open.focus(); await page.keyboard.press('Enter');
    if (order) {
      await page.waitForURL((u) => u.hash === `#/c/${ACCOUNT}/o/${order}`);
      await page.getByRole('heading', { name: 'Order 00035793', exact: true }).waitFor();
    } else await customerReady(s);
    await page.locator('#idbar .idchip.ok').waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('omsvc.verified'))['DACC00000000001']), 'checked');
    healthy(s);
  } finally { await s.close(); }
});

test('Customers Find: blank search sends no lookup and exact no-match offers creation', options, async () => {
  const s = await openCustomers(pw, 'customers-find-empty');
  try {
    await s.page.locator('#fq').fill('   ');
    // Let a new nonempty search drain the debounce; only its query may reach the API.
    await search(s, 'nobody.unique@example.com');
    await s.page.locator('.none').waitFor();
    assert.match(await s.page.locator('.none').innerText(), /No customer/);
    assert.equal(s.fixture.calls.filter(isFind('   ')).length, 0);
    await s.page.locator('#fq').fill('');
    await s.page.waitForFunction(() => !document.querySelector('.find-result').textContent.trim());
    assert.equal(s.fixture.calls.filter(isFind('')).length, 0); healthy(s);
  } finally { await s.close(); }
});

test('Customers Find: refinements and toggles reach the API and keyboard candidate selection keeps identity checks', options, async () => {
  const a = (await sample().route('/api/cs/find?q=Avery')).rows[0];
  const b = (await sample().route('/api/cs/find?q=Jordan')).rows[0];
  const result = { kind: 'name', via: 'prefix', total: 30, more: true, rows: [a, b], unused: ['domain'] };
  const s = await openCustomers(pw, 'customers-find-refine', { setup: ({ fixture }) => fixture.respondNext(isFind('Shared'), { status: 200, json: result }) });
  try {
    const { page, fixture } = s; await search(s, 'Shared');
    await page.locator('.cands').waitFor(); assert.match(await page.locator('.meter').innerText(), /30\+/);
    // Keep a multi-result response while applying each independent supported clue.
    for (const [key, value] of [['zip', '78'], ['city', 'Aus'], ['domain', 'example.com']]) {
      fixture.respondNext(isFind('Shared'), { status: 200, json: result });
      const response = page.waitForResponse((r) => new URL(r.url()).searchParams.get(key) === value);
      await page.locator(`[data-key="fc-${key}"]`).fill(value); await response;
    }
    for (const [label, key] of [['Ordered in the last 90 days', 'recent'], ['Has an open case or exception', 'open']]) {
      fixture.respondNext(isFind('Shared'), { status: 200, json: result });
      const response = page.waitForResponse((r) => new URL(r.url()).searchParams.get(key) === '1');
      await page.getByRole('checkbox', { name: label, exact: true }).check(); await response;
    }
    const last = fixture.calls.filter(isFind('Shared')).at(-1);
    const params = new URL(last.path, 'http://fixture.invalid').searchParams;
    for (const [k, v] of [['zip', '78'], ['city', 'Aus'], ['domain', 'example.com'], ['recent', '1'], ['open', '1']]) assert.equal(params.get(k), v);
    await page.locator('.cand').filter({ hasText: 'Jordan Diaz' }).press('Enter');
    await page.waitForURL((u) => u.hash === '#/find/DACC00000000002');
    await page.locator('.idcard h2').filter({ hasText: 'Jordan Diaz' }).waitFor();
    assert.equal(await page.locator('.id-acts .primary').isDisabled(), true);
    await search(s, 'Avery');
    const clean = new URL(fixture.calls.filter(isFind('Avery')).at(-1).path, 'http://fixture.invalid').searchParams;
    assert.deepEqual([...clean.keys()], ['q']); healthy(s);
  } finally { await s.close(); }
});

for (const fail of [false, true]) test(`Customers Find: stale ${fail ? 'error' : 'success'} cannot replace a newer search`, options, async () => {
  let held;
  const s = await openCustomers(pw, `customers-find-stale-${fail}`, { setup: ({ fixture }) => { held = fixture.holdNext(isFind('Avery')); } });
  try {
    await s.page.locator('#fq').fill('Avery'); await held.started;
    await search(s, 'Jordan'); await s.page.locator('.idcard h2').filter({ hasText: 'Jordan Diaz' }).waitFor();
    const old = s.page.waitForResponse((r) => new URL(r.url()).searchParams.get('q') === 'Avery');
    held.release(fail ? { status: 503, json: { error: 'Old search failed' } } : { status: 200, json: await sample().route('/api/cs/find?q=Avery') });
    await old;
    // Drain a subsequent request/render before checking stale state, without a time-based sleep.
    await s.page.locator('#fq').press('Enter');
    assert.equal(await s.page.locator('.idcard h2').innerText(), 'Jordan Diaz');
    assert.equal(await s.page.locator('.find-result .err').count(), 0); healthy(s);
  } finally { await s.close(); }
});

test('Customers Find: lookup error recovers on the next search and skip records unverified identity', options, async () => {
  const s = await openCustomers(pw, 'customers-find-error', { setup: ({ fixture }) => fixture.respondNext(isFind('Avery'), { status: 503, json: { error: 'Lookup unavailable' } }) });
  try {
    await search(s, 'Avery'); await s.page.locator('.find-result .err').filter({ hasText: 'Lookup unavailable' }).waitFor();
    await search(s, 'avery.chen@example.com'); await s.page.locator('.idcard').waitFor();
    await s.page.getByRole('button', { name: 'Skip: they aren’t on the line', exact: true }).click();
    await customerReady(s); await s.page.locator('#idbar .idchip.warn').waitFor();
    assert.equal(await s.page.evaluate(() => JSON.parse(sessionStorage.getItem('omsvc.verified'))['DACC00000000001']), 'skipped');
    await s.page.evaluate(() => { location.hash = '#/'; }); await s.page.locator('#fq').waitFor();
    await s.page.locator('.find-side .pick').filter({ hasText: 'Avery Chen' }).click();
    await s.page.waitForURL((u) => u.hash === `#/find/${ACCOUNT}`); healthy(s);
  } finally { await s.close(); }
});

test('Customers Find: absent postal code and previous orders require both alternate checks', options, async () => {
  const row = (await sample().route('/api/cs/find?q=Avery')).rows[0];
  Object.assign(row, { zip: null, latest: null, email: null, phone: null });
  const s = await openCustomers(pw, 'customers-find-missing', { setup: ({ fixture }) => fixture.respondNext(isFind('Avery'), { status: 200, json: { kind: 'name', total: 1, rows: [row] } }) });
  try {
    await search(s, 'Avery'); const card = s.page.locator('.idcard'); await card.waitFor();
    assert.equal(await card.locator('#fchk-zip').count(), 0);
    const checks = card.locator('input[type=checkbox]'), open = card.locator('.primary');
    await checks.nth(0).check(); assert.equal(await open.isDisabled(), true);
    await checks.nth(1).check(); await open.click(); await customerReady(s); healthy(s);
  } finally { await s.close(); }
});

for (const q of ['avery.chen@', '78704', 'no-such-person', 'a']) test(`Customers Find: partial or unmatched query ${q} has a usable result`, options, async () => {
  const s = await openCustomers(pw, `customers-find-extra-${q}`);
  try {
    await search(s, q); await s.page.locator('.find-result > *').first().waitFor();
    assert.doesNotMatch(await s.page.locator('.find-result').innerText(), /undefined|NaN/);
    if (q === 'avery.chen@') await s.page.locator('.idcard h2').filter({ hasText: 'Avery Chen' }).waitFor();
    if (q === '78704') { assert.equal(await s.page.locator('.idcard').count(), 0); await s.page.locator('.none').waitFor(); }
    if (q === 'no-such-person') await s.page.locator('.meter').filter({ hasText: '0' }).waitFor();
    healthy(s);
  } finally { await s.close(); }
});
