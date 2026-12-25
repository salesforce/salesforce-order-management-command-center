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
import { openCancelSession, chooseCancel, previewCancel, approveCancel, quantity, reason, previewButton, cancelCalls, cancelMatch, assertCancelOnly, sampleOrder, ORDER } from '../../../support/service-center/cancel.mjs';

const pw = await loadPlaywright(), options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const FIRST = 'DOI000000000009', SECOND = 'DOI000000000010';
const submitButton = (page) => page.locator('.pv-foot button.primary');
const error = (page) => page.locator('.panel .pv .err[role="alert"]');
const orderResponse = (page) => page.waitForResponse((response) => response.url().endsWith(`/api/cs/order/${ORDER}`));

test('Cancel browser: no quantity missing reason zero and over-limit quantities cannot preview or submit', options, async () => {
  const s = await openCancelSession(pw, 'cancel-invalid-inputs');
  try {
    await reason(s.page).waitFor();
    assert.equal(await previewButton(s.page).isDisabled(), true);
    await quantity(s.page, FIRST).fill('1');
    assert.equal(await previewButton(s.page).isDisabled(), true, 'a quantity without a reason is incomplete');
    await reason(s.page).selectOption('Other');
    for (const qty of ['0', '2', '']) {
      await quantity(s.page, FIRST).fill(qty);
      assert.equal(await previewButton(s.page).isDisabled(), true, `invalid quantity ${JSON.stringify(qty)}`);
      assert.equal(await s.page.locator('.pv-agree input').count(), 0);
    }
    assert.deepEqual(cancelCalls(s, 'preview'), []); assert.deepEqual(cancelCalls(s, 'submit'), []);
    await quantity(s.page, FIRST).fill('1'); assert.equal(await previewButton(s.page).isEnabled(), true);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel browser: warning policy permits human-approved cancellation with exact payload and refreshed balances', options, async () => {
  const s = await openCancelSession(pw, 'cancel-warn-and-balances');
  try {
    await chooseCancel(s);
    await s.page.locator('.policy[role="alert"]').filter({ hasText: /cancel/i }).waitFor();
    await previewCancel(s);
    assert.deepEqual(cancelCalls(s, 'preview')[0].body, { op: 'cancel.preview', orderSummaryId: ORDER, reason: 'Other', shippingReduction: false, lines: [{ id: FIRST, quantity: 1 }] });
    assert.equal(cancelCalls(s, 'submit').length, 0);
    const refreshed = orderResponse(s.page);
    await approveCancel(s);
    const after = await (await refreshed).json();
    await s.page.getByRole('button', { name: 'Done', exact: true }).waitFor();
    await s.page.locator('.ov-paid tr.total').getByText('$61.69', { exact: true }).waitFor();
    assert.equal(after.order.GrandTotalAmount, 61.69);
    assert.deepEqual(after.lines.map((line) => [line.id, line.qty, line.canceled, line.cancelable]), [[FIRST, 0, 1, 0], [SECOND, 1, 0, 1]]);
    assert.deepEqual(cancelCalls(s, 'submit').map((call) => call.body), [{ ...cancelCalls(s, 'preview')[0].body, op: 'cancel.submit', confirm: true }]);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel browser: Block policy removes the action and refuses a direct Cancel route', options, async () => {
  const data = await sampleOrder(); data.policy.cancel.enforce = 'block';
  const s = await openCancelSession(pw, 'cancel-policy-block', { orderData: data });
  try {
    await s.page.locator('.pn-banner.warn').filter({ hasText: /24/ }).waitFor();
    assert.equal(await s.page.locator('input[data-key^="c:"]').count(), 0);
    assert.equal(await s.page.getByRole('toolbar', { name: 'Order actions' }).getByRole('button', { name: 'Cancel items', exact: true }).count(), 0);
    assert.equal(cancelCalls(s, 'preview').length, 0); assert.equal(cancelCalls(s, 'submit').length, 0);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

for (const changed of ['quantity', 'delivery refund', 'line reason']) test(`Cancel browser: changing ${changed} invalidates preview and customer agreement`, options, async () => {
  const s = await openCancelSession(pw, `cancel-invalidate-${changed.replaceAll(' ', '-')}`);
  try {
    await chooseCancel(s); await previewCancel(s); await s.page.locator('.pv-agree input').check();
    if (changed === 'quantity') await quantity(s.page, SECOND).fill('1');
    else if (changed === 'delivery refund') await s.page.getByRole('checkbox', { name: 'Refund the delivery charge too' }).check();
    else {
      await s.page.getByRole('checkbox', { name: 'Different reason for some lines' }).check();
      await s.page.locator(`select[data-key="lr:${FIRST}"]`).selectOption('Duplicate Order');
    }
    assert.equal(await s.page.locator('.pv-agree input').count(), 0);
    assert.equal(cancelCalls(s, 'submit').length, 0);
    await previewCancel(s);
    const request = cancelCalls(s, 'preview').at(-1).body;
    if (changed === 'quantity') assert.deepEqual(request.lines, [{ id: FIRST, quantity: 1 }, { id: SECOND, quantity: 1 }]);
    if (changed === 'delivery refund') assert.equal(request.shippingReduction, true);
    if (changed === 'line reason') assert.deepEqual(request.lines, [{ id: FIRST, quantity: 1, reason: 'Duplicate Order' }]);
    assert.equal(request.reason, 'Other');
    assert.equal(await submitButton(s.page).isDisabled(), true);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel browser: a pending preview cannot approve changed inputs and repeated clicks make one request', options, async () => {
  let held;
  const s = await openCancelSession(pw, 'cancel-pending-preview', { setup: ({ fixture }) => { held = fixture.holdNext(cancelMatch('preview')); } });
  try {
    await chooseCancel(s);
    await previewButton(s.page).dblclick(); await held.started;
    assert.equal(await previewButton(s.page).isDisabled(), true);
    assert.equal(cancelCalls(s, 'preview').length, 1);
    await quantity(s.page, SECOND).fill('1');
    const response = s.page.waitForResponse((r) => r.request().postDataJSON()?.op === 'cancel.preview');
    held.release(); await (await response).finished();
    await s.page.getByText(/changed since the preview/i).waitFor();
    assert.equal(await s.page.locator('.pv-agree input').count(), 0);
    assert.equal(cancelCalls(s, 'submit').length, 0);
    await previewCancel(s); assert.equal(cancelCalls(s, 'preview').length, 2);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel browser: double-clicking Submit while pending sends once and shows the final result', options, async () => {
  let held;
  const s = await openCancelSession(pw, 'cancel-pending-submit', { setup: ({ fixture }) => { held = fixture.holdNext(cancelMatch('submit')); } });
  try {
    await chooseCancel(s); await previewCancel(s); await s.page.locator('.pv-agree input').check();
    await submitButton(s.page).dblclick(); await held.started;
    assert.equal(await submitButton(s.page).isDisabled(), true);
    assert.equal(cancelCalls(s, 'submit').length, 1);
    const refreshed = orderResponse(s.page); held.release();
    assert.equal((await (await refreshed).json()).order.GrandTotalAmount, 61.69);
    await s.page.getByRole('button', { name: 'Done', exact: true }).waitFor();
    await s.page.locator('.ov-paid tr.total').getByText('$61.69', { exact: true }).waitFor();
    assert.equal(cancelCalls(s, 'submit').length, 1);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel browser: failed preview stays local and a manual retry still needs agreement', options, async () => {
  const s = await openCancelSession(pw, 'cancel-preview-failure', { setup: ({ fixture }) => fixture.respondNext(cancelMatch('preview'), { status: 503, json: { error: 'Preview temporarily unavailable' } }) });
  try {
    await chooseCancel(s); await previewButton(s.page).click();
    await error(s.page).getByText('Preview temporarily unavailable', { exact: true }).waitFor();
    assert.equal(cancelCalls(s, 'preview').length, 1); assert.equal(cancelCalls(s, 'submit').length, 0);
    assert.equal(await s.page.locator('.pv-agree input').count(), 0);
    await previewCancel(s);
    assert.equal(await error(s.page).count(), 0); assert.equal(cancelCalls(s, 'preview').length, 2);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

for (const status of [409, 504]) test(`Cancel browser: ${status} submit failure reloads the order and requires a new preview and approval`, options, async () => {
  const s = await openCancelSession(pw, `cancel-submit-${status}`, { setup: ({ fixture }) => fixture.respondNext(cancelMatch('submit'), { status, json: { error: 'Cancellation refused by fixture' } }) });
  try {
    await chooseCancel(s); await previewCancel(s);
    const refreshed = orderResponse(s.page); await approveCancel(s); const after = await (await refreshed).json();
    await error(s.page).filter({ hasText: status === 409 ? 'Cancellation refused by fixture' : /may or may not have gone through/ }).waitFor();
    assert.equal(after.lines[0].cancelable, 1);
    assert.equal(await s.page.locator('.pv-agree input').count(), 0);
    assert.equal(cancelCalls(s, 'submit').length, 1, 'no automatic retry');
    assert.equal(await reason(s.page).isVisible(), true, 'a local error does not sign out');
    await previewCancel(s); assert.equal(cancelCalls(s, 'submit').length, 1);
    const completed = orderResponse(s.page); await approveCancel(s); await (await completed).finished();
    await s.page.getByRole('button', { name: 'Done', exact: true }).waitFor();
    assert.equal(cancelCalls(s, 'submit').length, 2, 'only explicit fresh approval sends another submit');
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel browser: a submit that commits but loses its response is not replayed after reload', options, async () => {
  const s = await openCancelSession(pw, 'cancel-committed-lost-response', { setup: async ({ page, fixture }) => {
    await page.route('**/api/cs/action', async (route) => {
      const request = route.request(), body = request.postDataJSON();
      const answer = await fixture.handle({ path: '/api/cs/action', method: request.method(), body });
      await route.fulfill(body.op === 'cancel.submit' ? { status: 504, json: { error: 'Response lost after commit' } } : answer);
    });
  } });
  try {
    await chooseCancel(s); await previewCancel(s);
    const refreshed = orderResponse(s.page); await approveCancel(s); const after = await (await refreshed).json();
    await error(s.page).filter({ hasText: /may or may not have gone through/ }).waitFor();
    assert.equal(after.lines[0].cancelable, 0); assert.equal(after.order.GrandTotalAmount, 61.69);
    assert.equal(await quantity(s.page, FIRST).count(), 0);
    assert.equal(await s.page.locator('.pv-agree input').count(), 0);
    assert.equal(cancelCalls(s, 'submit').length, 1); assert.equal(cancelCalls(s, 'preview').length, 1);
    assertCancelOnly(s);
  } finally { await s.close(); }
});
