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
import assert from 'node:assert/strict';
import { loadPlaywright, T0, UI } from '../../../../tools/browser-kit.mjs';
import { createDemo } from '../../../../public/service-center/demo.js';
import { openServiceSession } from '../../../support/service-center/session.mjs';

const pw = await loadPlaywright();
export const browser = { skip: UI.skip(pw), timeout: 60_000 };

// The sample org's one order short by $26.40 (an item added after its hold), with a Visa on file and a store gateway.
export const short = { account: 'DACC00000000001', id: 'DOS000000000001', number: '00035800', missing: 26.4, card: 'DOP000000000001' };
// The sample org's one invoice with a balance nobody has captured, and one that is paid.
export const owed = { account: 'DACC00000000005', id: 'DIN000000000012', order: 'DOS000000000056', title: 'INV-5633', balance: 1751.47 };
export const paid = { account: 'DACC00000000001', id: 'DIN000000000003', order: 'DOS000000000012', title: 'INV-5786' };
// Money back to the customer.
// `shipped`: paid with a Visa and a Mastercard, two shipped lines. `visaRoom` and `mastercardRoom` are what each card can take back.
export const shipped = { account: 'DACC00000000001', id: 'DOS000000000012', number: '00035786', visa: 'DOP000000000003', mastercard: 'DOP000000000503',
  visaRoom: 150, mastercardRoom: 65.41,
  lines: [{ id: 'DOI000000000014', room: 119 }, { id: 'DOI000000000015', room: 72 }] };
// `memo`: an order (another account) whose credit memo hasn't been refunded. `orderNumber` is the order's number; `title` is the credit memo's. `visaRoom` is what the memo order's Visa can take back.
export const memo = { account: 'DACC00000000002', order: 'DOS000000000032', orderNumber: '00035746', id: 'DCM000000000070', title: 'CM-5746', balance: 8.5, visa: 'DOP000000000007', visaRoom: 256.54 };
// `excess`: an order charged $15 more than it costs, with no credit memo.
export const excess = { account: 'DACC00000000001', id: 'DOS000000000017', number: '00035779', amount: 15 };
// `finished`: a credit memo that is already finished.
export const finished = { account: 'DACC00000000006', order: 'DOS000000002069', id: 'DCM000000000150', title: 'CM-5593' };
// The sample gateway declines this test card and accepts any other.
export const DECLINED_CARD = '4000000000000002';
export const GOOD_CARD = '4242424242424242';
export const YEAR = String(new Date(T0).getFullYear() + 2);

// An expected amount worked out from a fixture, rounded to cents as the page rounds (256.54 - 3 is 253.54000000000002 in JavaScript).
export const cents = (n) => Number(n.toFixed(2));

export const isAction = (op) => (call) => call.body?.op === op;
export const bodies = (fixture, op) => fixture.calls.filter(isAction(op)).map((call) => call.body);

export async function openPayments(t, name, { path, ops, query = '', ...options }) {
  const session = await openServiceSession(pw, name, {
    path: `/service/${query}${path}`,
    operations: ops.flatMap((op) => [`${op}.preview`, `${op}.submit`]),
    ...options,
  });
  t.after(() => session.close());
  session.page.setDefaultTimeout(12_000);
  return session;
}

// The sample's order or record as the page reads it, changed by `edit`, for a state the sample org has nothing in.
// Answer the page's reads of it with `fixture.respondAlways(path, { status: 200, json })`.
export async function variant(path, edit) {
  const json = structuredClone(await createDemo({ now: T0, latency: false }).route(path));
  edit(json);
  return json;
}

// Retry a check until it passes (or `ms` runs out): for what the page changes after the network answer lands.
export async function eventually(check, ms = 5_000) {
  const end = Date.now() + ms;
  for (;;) {
    try { return await check(); } catch (e) {
      if (Date.now() > end) throw e;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

export const primary = (panel) => panel.locator('.pv-foot button.primary');
export const agreement = (panel) => panel.locator('.pv-agree').getByRole('checkbox');

// Preview, then the customer's agreement: the tick starts unticked, and Submit stays off until it is.
export async function previewWithConsent(panel) {
  await primary(panel).click();
  const checkbox = agreement(panel);
  await checkbox.waitFor();
  assert.equal(await checkbox.isChecked(), false, 'a preview alone is not consent');
  assert.equal(await primary(panel).isDisabled(), true, 'so Submit stays off');
  await checkbox.check();
  assert.equal(await primary(panel).isEnabled(), true);
}

// Three quick clicks on Submit reach the gate once; `done` waits for what the person sees afterwards.
export async function assertSingleSubmit({ fixture }, panel, op, done) {
  const pending = fixture.holdNext(isAction(`${op}.submit`));
  const submit = primary(panel);
  await submit.evaluate((el) => { el.click(); el.click(); el.click(); });
  await pending.started;
  assert.equal(await submit.isDisabled(), true, 'Submit is off while the request is in flight');
  pending.release();
  await done();
  assert.equal(bodies(fixture, `${op}.submit`).length, 1, 'one submit reached the gate');
}

// The shared contract of every submit panel when the gate gives no answer or refuses. `c` names the action: its `op`,
// the `panelOf` / `donePanel` locators, the `reloadPath` the page reads again, and `prepare` for inputs filled before Preview.
// A 504 marked unsure is never offered again as it is: the page reads the order again and asks for a new Preview.
export async function assertUnsureSubmit(session, c, unsure) {
  const { page, fixture } = session;
  const panel = c.panelOf(page);
  await panel.waitFor();
  await c.prepare?.(panel);
  await previewWithConsent(panel);
  const reload = page.waitForResponse((r) => new URL(r.url()).pathname === c.reloadPath && r.ok());
  fixture.respondNext(isAction(`${c.op}.submit`), { status: 504, json: { error: 'Timed out', unsure: true } });
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: unsure }).waitFor();
  await reload;
  await eventually(async () => {
    assert.equal(await agreement(panel).count(), 0, 'the same submit is not offered again');
    assert.equal(await primary(panel).innerText(), 'Preview');
    assert.equal(await c.donePanel(page).count(), 0);
  });
  assert.equal(bodies(fixture, `${c.op}.submit`).length, 1, 'one submit reached the gate');
  session.assertHealthy();
}

// A 422 shows why and changes nothing; the person's own second Preview, consent and Submit goes through, with no automatic retry.
export async function assertRefusedSubmit(session, c, error) {
  const { page, fixture } = session;
  const panel = c.panelOf(page);
  await panel.waitFor();
  await c.prepare?.(panel);
  await previewWithConsent(panel);
  fixture.respondNext(isAction(`${c.op}.submit`), { status: 422, json: { error } });
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: error }).waitFor();
  assert.equal(await c.donePanel(page).count(), 0);
  assert.equal(await agreement(panel).count(), 0);
  assert.equal(await primary(panel).innerText(), 'Preview');
  await previewWithConsent(panel);
  await primary(panel).click();
  await c.donePanel(page).waitFor();
  assert.equal(bodies(fixture, `${c.op}.submit`).length, 2, 'the refused try and the person’s second try were each sent once');
  session.assertHealthy();
}

// A preview the gate rejects shows why, offers no consent and sends nothing.
export async function assertRejectedPreview(session, c, error) {
  const { page, fixture } = session;
  const panel = c.panelOf(page);
  await panel.waitFor();
  await c.prepare?.(panel);
  fixture.respondNext(isAction(`${c.op}.preview`), { status: 422, json: { error } });
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: error }).waitFor();
  assert.equal(await agreement(panel).count(), 0);
  assert.deepEqual(bodies(fixture, `${c.op}.submit`), []);
  session.assertHealthy();
}

// While the page's read is held, a skeleton shows and nothing is offered; once it lands the panel appears.
export async function assertWaitsForRead(open, c) {
  let loading;
  const { page, assertHealthy } = await open({ setup: ({ fixture }) => { loading = fixture.holdNext(c.reloadPath); } });
  await loading.started;
  await page.locator('#work .sk').first().waitFor();
  assert.equal(await c.panelOf(page).count(), 0, 'nothing is offered while it loads');
  loading.release();
  await c.panelOf(page).waitFor();
  assertHealthy();
}
