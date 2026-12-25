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

export const account = 'DACC00000000001';
export const allocated = {
  id: 'DOS000000000007',
  fulfillmentId: 'DFO000000000002',
  number: 'FO-00035793',
  group: 'DDG000000000008',
  lines: [
    { id: 'DFL000000000020', orderItemSummaryId: 'DOI000000000009', quantity: 1 },
    { id: 'DFL000000000021', orderItemSummaryId: 'DOI000000000010', quantity: 1 },
  ],
};
// A delivered order with two lines on one closed (Fulfilled) fulfillment order: the shipped items a reship replaces.
export const shipped = {
  id: 'DOS000000000012',
  fulfillmentId: 'DFO000000000003',
  number: 'FO-00035786',
  lines: [
    { id: 'DFL000000000030', orderItemSummaryId: 'DOI000000000014', quantity: 1 },
    { id: 'DFL000000000031', orderItemSummaryId: 'DOI000000000015', quantity: 2 },
  ],
};
// A delivered order whose one closed fulfillment order carries a bundle (the Summit camp kit) and its five parts.
export const kit = {
  id: 'DOS000000002083',
  fulfillmentId: 'DFO000000000017',
  number: 'FO-00035765',
  lines: [
    { id: 'DFL000000000170', orderItemSummaryId: 'DOI000000002085', quantity: 1 },
    { id: 'DFL000000000171', orderItemSummaryId: 'DOI000000002086', quantity: 1 },
    { id: 'DFL000000000172', orderItemSummaryId: 'DOI000000002087', quantity: 1 },
    { id: 'DFL000000000173', orderItemSummaryId: 'DOI000000002088', quantity: 2 },
    { id: 'DFL000000000174', orderItemSummaryId: 'DOI000000002089', quantity: 1 },
    { id: 'DFL000000000175', orderItemSummaryId: 'DOI000000002090', quantity: 1 },
  ],
};
export const warehouse = {
  dallas: 'D13100000000001',
  reno: 'D13100000000002',
  columbus: 'D13100000000003',
};

// The sample's order as the page reads it, changed by `edit`, for a state the sample data has no order in. Answer the page's
// reads of it with `fixture.respondAlways(`/api/cs/order/${id}`, { status: 200, json })`.
export async function variantOrder(id, edit) {
  const json = structuredClone(await createDemo({ now: T0, latency: false }).route(`/api/cs/order/${id}`));
  edit(json);
  return json;
}

const isAction = (op) => (call) => call.body?.op === op;
export const isSubmit = (op) => isAction(`${op}.submit`);
export const submitCalls = (fixture, op) => fixture.calls.filter(isSubmit(op));
export const card = (page, number) => page.locator('.ov-fos').getByRole('listitem').filter({ hasText: number });
export const refusedSubmit = 'The fulfillment order changed. Preview it again.';
// Opens an action's panel from a fulfillment order's card and waits until it is ready.
export async function openActionPanel({ page }, number, label) {
  await card(page, number).getByRole('button', { name: label, exact: true }).click();
  const panel = page.getByRole('region', { name: label, exact: true });
  await panel.getByRole('button', { name: 'Preview', exact: true }).waitFor();
  return panel;
}
export const actionBodies = (fixture, op) => fixture.calls.filter(isAction(op)).map((call) => call.body);

export async function openFulfillment(t, name, { order, op, query = '', suffix = '', ...options }) {
  const session = await openServiceSession(pw, name, {
    path: `/service/${query}#/c/${account}/o/${order}${suffix}`,
    operations: [`${op}.preview`, `${op}.submit`],
    ...options,
  });
  t.after(() => session.close());
  session.page.setDefaultTimeout(12_000);
  return session;
}

export const agreement = (panel) => panel.locator('.pv-agree').getByRole('checkbox');
export const primary = (panel) => panel.locator('.pv-foot button.primary');

export const orderReload = (page, orderId) => page.waitForResponse((r) => new URL(r.url()).pathname === `/api/cs/order/${orderId}` && r.ok());

// The gate refuses the next submit: the panel shows the refusal, reads the order again and wants a new preview and new consent.
// Returns the order it read, for the caller's own checks on what did not change.
export async function submitRefused({ page, fixture }, panel, op, orderId) {
  fixture.respondNext(isSubmit(op), { status: 422, json: { error: refusedSubmit } });
  const reload = orderReload(page, orderId);
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: refusedSubmit }).waitFor();
  const refreshed = await (await reload).json();
  const preview = panel.getByRole('button', { name: 'Preview', exact: true });
  await preview.waitFor();
  assert.equal(await primary(panel).innerText(), 'Preview', 'a refused submit goes back to Preview');
  assert.equal(await agreement(panel).count(), 0, 'and needs new consent');
  return refreshed;
}

// Three quick clicks on Submit reach the gate once; `done` waits for the success the person sees.
export async function assertSingleSubmit({ fixture }, panel, op, done) {
  const pending = fixture.holdNext(isSubmit(op));
  const submit = primary(panel);
  await submit.evaluate((el) => { el.click(); el.click(); el.click(); });
  await pending.started;
  assert.equal(await submit.isDisabled(), true);
  pending.release();
  await done();
  assert.equal(submitCalls(fixture, op).length, 1, 'one submit reached the gate');
}

export async function rejectPreview(fixture, panel, op, message) {
  fixture.respondNext(isAction(`${op}.preview`), { status: 422, json: { error: message } });
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: message }).waitFor();
  assert.equal(await agreement(panel).count(), 0);
  assert.deepEqual(actionBodies(fixture, `${op}.submit`), []);
}

export async function previewWithConsent(panel) {
  await primary(panel).click();
  const checkbox = agreement(panel);
  await checkbox.waitFor();
  assert.equal(await checkbox.isChecked(), false, 'preview requires new consent');
  assert.equal(await primary(panel).isDisabled(), true, 'a preview alone cannot submit');
  await checkbox.check();
  assert.equal(await primary(panel).isEnabled(), true);
}

export async function assertPreviewInvalidated(fixture, panel, op) {
  await agreement(panel).waitFor({ state: 'detached' });
  assert.deepEqual(actionBodies(fixture, `${op}.submit`), []);
}

export async function submitOnce({ page, fixture }, panel, body) {
  const submit = { ...body, op: body.op.replace(/\.preview$/, '.submit'), confirm: true };
  const pending = fixture.holdNext(isAction(submit.op));
  await primary(panel).click();
  assert.deepEqual((await pending.started).body, submit);
  assert.equal(await primary(panel).isDisabled(), true, 'submission is disabled while the request is in flight');

  const reload = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/cs/order/${body.orderSummaryId}` && response.ok());
  pending.release(); // The fixture applies the real sample action and serves its changed state.
  const refreshed = await (await reload).json();
  assert.deepEqual(actionBodies(fixture, submit.op), [submit]);
  return refreshed;
}
