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
import { T0, loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { ADJUST_ACCOUNT, ADJUST_ORDER, FULFILLED_ORDER, actionCalls, assertOnly, button, chooseReason, field, op, openAction, preview } from './swap-fixture.mjs';

const pw = await loadPlaywright();
const options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const adjustOps = ['adjust.preview', 'adjust.submit'];
const FIRST = 'DOI000000000009';

async function openAdjust(t, name, { order = ADJUST_ORDER, ...more } = {}) {
  return openAction(t, pw, name, {
    account: ADJUST_ACCOUNT,
    order,
    kind: 'adjust',
    label: 'Adjust price',
    operations: adjustOps,
    ...more,
  });
}

async function chooseAdjustment(session, { id = FIRST, amount = '10', note = 'Service goodwill' } = {}) {
  await chooseReason(session);
  await field(session.panel, `a:${id}`).fill(amount);
  await field(session.panel, 'note').fill(note);
}

test('Service Adjust previews a tax-inclusive line discount, invalidates consent, and submits once with refreshed totals', options, async (t) => {
  const session = await openAdjust(t, 'adjust-line-submit');
  await chooseAdjustment(session);
  await session.panel.getByRole('checkbox', { name: 'Amounts include tax', exact: true }).check();
  const agreement = await preview(session);
  const first = actionCalls(session, 'adjust.preview')[0];
  assert.deepEqual(first, { op: 'adjust.preview', orderSummaryId: ADJUST_ORDER, reason: 'Other', description: 'Service goodwill', kind: 'amount', withTax: true, lines: [{ id: FIRST, value: 10 }] });
  await agreement.check();
  await field(session.panel, `a:${FIRST}`).fill('12');
  await agreement.waitFor({ state: 'detached' });
  assert.equal(actionCalls(session, 'adjust.submit').length, 0);
  await preview(session);
  const fresh = actionCalls(session, 'adjust.preview').at(-1);
  assert.equal(fresh.lines[0].value, 12);

  const pending = session.fixture.holdNext(op('adjust.submit'));
  await session.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true }).check();
  await button(session.panel, 'Apply discount').dblclick();
  await pending.started;
  assert.deepEqual(actionCalls(session, 'adjust.submit'), [{ ...fresh, op: 'adjust.submit', confirm: true }]);
  const refreshed = session.page.waitForResponse((response) => new URL(response.url()).pathname === session.orderPath);
  pending.release();
  const after = await (await refreshed).json();
  assert.ok(after.lines.find((line) => line.id === FIRST).adjusted < session.data.lines.find((line) => line.id === FIRST).adjusted);
  const result = session.page.getByRole('region', { name: 'Adjust price: done', exact: true });
  await result.getByText(`Order ${session.data.order.OrderNumber} is updated.`, { exact: true }).waitFor();
  assert.deepEqual(session.fixture.calls.filter((call) => call.method === 'POST').map((call) => call.body.op), ['adjust.preview', 'adjust.preview', 'adjust.submit']);
  assertOnly(session, adjustOps);
});

test('Service Adjust permits Warn policy breaches but blocks the same discount when policy enforcement is Block', options, async (t) => {
  const data = await createDemo({ now: T0, latency: false }).route(`/api/cs/order/${ADJUST_ORDER}`);
  data.policy.adjust = { ...data.policy.adjust, maxAmount: 5, enforce: 'warn', name: 'Small goodwill cap' };
  const warn = await openAdjust(t, 'adjust-policy-warn', {
    setup: ({ fixture }) => fixture.respondNext(`/api/cs/order/${ADJUST_ORDER}`, { status: 200, json: data }),
  });
  await chooseAdjustment(warn);
  await warn.panel.locator('.policy[role="alert"]').filter({ hasText: /not allowed|outside/i }).waitFor();
  assert.equal(await button(warn.panel, 'Preview').isEnabled(), true);
  await preview(warn);
  assert.equal(actionCalls(warn, 'adjust.submit').length, 0);
  assertOnly(warn, adjustOps);

  const blocked = structuredClone(data);
  blocked.policy.adjust.enforce = 'block';
  const block = await openAdjust(t, 'adjust-policy-block', {
    setup: ({ fixture }) => fixture.respondNext(`/api/cs/order/${ADJUST_ORDER}`, { status: 200, json: blocked }),
  });
  await chooseAdjustment(block);
  await block.panel.locator('.policy[role="alert"]').filter({ hasText: /not allowed/i }).waitFor();
  assert.equal(await button(block.panel, 'Preview').isDisabled(), true);
  assert.equal(actionCalls(block, 'adjust.preview').length, 0);
  assertOnly(block, adjustOps);
});

test('Service Adjust sends a valid split credit and refund destination after a fulfilled-line preview', options, async (t) => {
  const session = await openAdjust(t, 'adjust-refund-destination', { order: FULFILLED_ORDER });
  const line = session.data.lines[0];
  await chooseAdjustment(session, { id: line.id, amount: '10', note: 'After delivery goodwill' });
  await preview(session);
  await field(session.panel, 'where').selectOption('split');
  await field(session.panel, 'wtype').selectOption('Credit');
  await field(session.panel, 'wamt').fill('4');
  await preview(session);
  const request = actionCalls(session, 'adjust.preview').at(-1);
  assert.deepEqual(request.where, {
    credits: [{ paymentSummaryId: 'DOP000000000003', amount: 4, creditType: 'Credit' }],
    refunds: [{ paymentSummaryId: 'DOP000000000003', amount: 146, cap: 146 }, { paymentSummaryId: 'DOP000000000503', amount: 65.41, cap: 65.41 }],
  });
  assert.equal(await session.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true }).isChecked(), false);
  assertOnly(session, adjustOps);
});

test('Service Adjust keeps failed previews and submits on the active panel until a person retries', options, async (t) => {
  const session = await openAdjust(t, 'adjust-recoverable-errors', {
    setup: ({ fixture }) => fixture.respondNext(op('adjust.preview'), { status: 503, json: { error: 'Adjustment preview unavailable' } }),
  });
  await chooseAdjustment(session);
  await button(session.panel, 'Preview').click();
  await session.panel.getByRole('alert').getByText('Adjustment preview unavailable', { exact: true }).waitFor();
  await preview(session);
  session.fixture.respondNext(op('adjust.submit'), { status: 409, json: { error: 'Adjustment was refused' } });
  await session.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true }).check();
  await button(session.panel, 'Apply discount').click();
  await session.panel.getByRole('alert').getByText('Adjustment was refused', { exact: true }).waitFor();
  assert.equal(await session.panel.getByRole('heading', { name: 'Adjust price', exact: true }).count(), 1);
  assert.equal(await session.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true }).count(), 0);
  assert.equal(actionCalls(session, 'adjust.submit').length, 1);
  assertOnly(session, adjustOps);
});

test('Service Adjust localizes its keyboard-operated amount controls in the supported dark theme', options, async (t) => {
  const session = await openAdjust(t, 'adjust-spanish-dark', {
    language: 'es',
    label: 'Ajustar precio',
    theme: 'slds-dark',
  });
  assert.equal(await session.page.locator('html').getAttribute('data-theme'), 'slds-dark');
  const percent = button(session.panel, 'Porcentaje');
  await percent.press('Enter');
  assert.equal(await percent.getAttribute('aria-pressed'), 'true');
  await field(session.panel, `a:${FIRST}`).fill('10');
  assert.equal(await button(session.panel, 'Vista previa').isDisabled(), true, 'the localized control still requires a reason');
  assertOnly(session, adjustOps);
});
