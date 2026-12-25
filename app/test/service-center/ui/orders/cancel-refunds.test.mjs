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
import { openCancelSession, chooseCancel, previewCancel, approveCancel, quantity, cancelCalls, assertCancelOnly, ORDER } from '../../../support/service-center/cancel.mjs';
const pw = await loadPlaywright(), options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const FIRST = 'DOI000000000009', VISA = 'DOP000000000002', MASTER = 'DOP000000000502';

// Captured-payment response shapes, rather than the sample order's default authorization hold.
// The sample backend still applies cancellation/quantities; these fixtures model the refund service's replies.
function capturedScenario({ failure = false, multiple = false } = {}) {
  const base = createDemo({ now: T0, latency: false }); let moved = 0;
  return { route: async (path, opts) => {
    const body = opts?.body && JSON.parse(opts.body);
    // The response fixture owns captured-payment allocation; the base sample owns line cancellation.
    const sampleOptions = body?.where ? { ...opts, body: JSON.stringify({ ...body, where: undefined }) } : opts;
    const result = await base.route(path, sampleOptions);
    if (body?.op === 'cancel.preview' || body?.op === 'cancel.submit') {
      const balance = result.preview || result.balances; balance.excess = balance.grandTotal;
      if (body.op === 'cancel.submit') {
        moved = balance.excess;
        result.refund = failure ? { started: false, error: 'Payment provider unavailable', excessFundsAmount: moved } : { started: true, backgroundOperationId: 'DBG000000000001' };
      }
    }
    if (path === `/api/cs/order/${ORDER}`) {
      const payment = (id, label, paid) => ({ Id: id, Method: label, Type: 'Credit Card', AuthorizationAmount: 0, CapturedAmount: paid, RefundedAmount: 0, AvailableToRefundAmount: paid });
      result.payments = multiple ? [payment(VISA, 'Visa - 4242', 100), payment(MASTER, 'Mastercard - 5454', 112.16)] : [payment(VISA, 'Visa - 4242', 212.16)];
      Object.assign(result.money, { paid: 212.16, held: 0, excess: moved, refunding: moved > 0 && !failure,
        flags: moved ? [{ kind: failure ? 'excess' : 'refunding', amount: moved }] : [],
        methods: result.payments.map((p) => ({ id: p.Id, label: p.Method, paid: p.CapturedAmount, held: 0 })) });
    }
    return result;
  } };
}

for (const failure of [false, true]) test(`Cancel refund browser: captured payment cancellation with refund ${failure ? 'failure' : 'started'} keeps the cancellation result`, options, async () => {
  const s = await openCancelSession(pw, `cancel-captured-refund-${failure ? 'failure' : 'started'}`, { demo: capturedScenario({ failure }) });
  try {
    await chooseCancel(s); await previewCancel(s);
    const refresh = s.page.waitForResponse((r) => r.url().endsWith(`/api/cs/order/${ORDER}`));
    await approveCancel(s); const after = await (await refresh).json();
    await s.page.getByRole('button', { name: 'Done', exact: true }).waitFor();
    if (failure) {
      await s.page.locator('.err-inline').filter({ hasText: 'Payment provider unavailable' }).waitFor();
      await s.page.locator('.err-inline').filter({ hasText: /Salesforce/ }).waitFor();
    } else await s.page.locator('.panel [role="status"]').getByText(/started.*150.47|150.47.*started/i).waitFor();
    assert.equal(after.order.GrandTotalAmount, 61.69); assert.equal(after.lines[0].cancelable, 0);
    assert.equal(cancelCalls(s, 'submit').length, 1);
    await s.page.getByRole('button', { name: 'Make another change', exact: true }).click();
    await quantity(s.page, 'DOI000000000010').waitFor();
    assert.equal(await quantity(s.page, FIRST).count(), 0, 'refund failure must never offer the cancelled line again');
    assert.equal(await s.page.locator('.pv-agree input').count(), 0);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel refund browser: refund caps totals and payment ordering are preserved through explicit approval', options, async () => {
  const s = await openCancelSession(pw, 'cancel-multiple-payment-refund', { demo: capturedScenario({ multiple: true }) });
  try {
    const { page } = s;
    await chooseCancel(s);
    const visa = page.locator(`input[data-key="wa:${VISA}"]`), master = page.locator(`input[data-key="wa:${MASTER}"]`);
    await visa.fill('101'); assert.equal(await page.locator('.panel .pv-foot button.primary').isDisabled(), true, 'card cap enforced');
    await visa.fill('60'); await master.fill('80');
    await page.locator('.panel .pv-foot button.primary').click();
    await page.locator('.panel .pv').getByText(/amounts add up to.*140.00/).waitFor();
    assert.equal(await page.locator('.pv-agree input').count(), 0, 'a split that does not add up cannot be approved');
    assert.equal(cancelCalls(s, 'submit').length, 0);
    await master.fill('90.47'); await previewCancel(s);
    await page.locator('.pv-agree input').check();
    await page.getByRole('button', { name: 'Move Mastercard - 5454 up', exact: true }).click();
    assert.equal(await page.locator('.pv-agree input').count(), 0, 'changing payment order invalidates consent and preview');
    await previewCancel(s);
    const expected = { refunds: [{ paymentSummaryId: MASTER, amount: 90.47, cap: 112.16 }, { paymentSummaryId: VISA, amount: 60, cap: 100 }] };
    assert.deepEqual(cancelCalls(s, 'preview').at(-1).body.where, expected);
    await approveCancel(s); await page.getByRole('button', { name: 'Done', exact: true }).waitFor();
    assert.deepEqual(cancelCalls(s, 'submit')[0].body.where, expected);
    await page.locator('.panel [role="status"]').getByText(/started.*150.47|150.47.*started/i).waitFor();
    assert.equal(cancelCalls(s, 'submit').length, 1); assertCancelOnly(s);
  } finally { await s.close(); }
});
