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
import test from 'node:test';
import { actionBodies, allocated, assertPreviewInvalidated, browser, openFulfillment, previewWithConsent, rejectPreview, submitOnce } from './fixture.mjs';

const request = (reason) => ({
  op: 'focancel.preview',
  fulfillmentOrderId: allocated.fulfillmentId,
  orderSummaryId: allocated.id,
  reason,
  shippingReduction: false,
  lines: [allocated.lines[0]],
});

test('Cancel here cancels just the selected items on the allocated fulfillment order', browser, async (t) => {
  const session = await openFulfillment(t, 'fulfillment-cancel-items', { order: allocated.id, op: 'focancel' });
  const { page, fixture } = session;
  const fulfillment = page.locator('.ov-fos').getByRole('listitem').filter({ hasText: allocated.number });
  await fulfillment.getByText('Allocated', { exact: true }).waitFor();
  await fulfillment.getByRole('button', { name: 'Cancel here', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Cancel here' });
  const reason = panel.getByRole('combobox', { name: 'Reason', exact: true });
  const preview = panel.getByRole('button', { name: 'Preview', exact: true });
  await reason.selectOption('Other');
  assert.equal(await preview.isDisabled(), true, 'a reason alone does not select items');
  const quantity = panel.getByRole('textbox', { name: 'Cancel how many Trail runner' });
  await quantity.fill('2');
  assert.equal(await preview.isDisabled(), true, 'a quantity beyond this allocation cannot be previewed');
  await quantity.fill('1');
  assert.equal(await panel.getByRole('textbox', { name: 'Cancel how many Headlamp 400' }).inputValue(), '');

  await rejectPreview(fixture, panel, 'focancel', 'Could not check the selected items. Try again.');
  await previewWithConsent(panel);
  await reason.selectOption('Wrong Item');
  await assertPreviewInvalidated(fixture, panel, 'focancel');
  await previewWithConsent(panel);
  const expected = request('Wrong Item');
  assert.deepEqual(actionBodies(fixture, 'focancel.preview'), [request('Other'), request('Other'), expected]);

  const after = await submitOnce(session, panel, expected);
  assert.equal(after.fulfillment.length, 1);
  const [remaining] = after.fulfillment;
  assert.equal(remaining.id, allocated.fulfillmentId);
  assert.equal(remaining.status, 'Allocated');
  assert.deepEqual(remaining.lines.filter((line) => line.qty > 0).map((line) => [line.id, line.qty]), [[allocated.lines[1].id, 1]]);
  assert.deepEqual(after.lines.map((line) => [line.id, line.cancelable]), [
    [allocated.lines[0].orderItemSummaryId, 0],
    [allocated.lines[1].orderItemSummaryId, 1],
  ]);

  await page.getByText('Cancelled on order 00035793.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await fulfillment.getByText(/Reno DC.*Headlamp 400/).waitFor();
  assert.doesNotMatch(await fulfillment.innerText(), /Trail runner/);
  session.assertHealthy();
});

test('A rejected warehouse cancellation refreshes the order and requires a new preview', browser, async (t) => {
  const session = await openFulfillment(t, 'fulfillment-cancel-rejected', {
    order: allocated.id, op: 'focancel', suffix: `/focancel/${allocated.fulfillmentId}`,
  });
  const { page, fixture } = session;
  const panel = page.getByRole('region', { name: 'Cancel here' });
  await panel.getByRole('textbox', { name: 'Cancel how many Trail runner' }).fill('1');
  await panel.getByRole('combobox', { name: 'Reason', exact: true }).selectOption('Other');
  await previewWithConsent(panel);

  const message = 'The warehouse could not release these items. Try again.';
  fixture.respondNext((call) => call.body?.op === 'focancel.submit', { status: 422, json: { error: message } });
  const refresh = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/cs/order/${allocated.id}` && response.ok());
  await panel.getByRole('button', { name: 'Cancel items', exact: true }).click();
  await panel.getByRole('alert').filter({ hasText: message }).waitFor();
  const after = await (await refresh).json();
  assert.deepEqual(after.fulfillment[0].lines.map((line) => [line.id, line.qty]), allocated.lines.map((line) => [line.id, line.quantity]));
  assert.equal(await panel.getByRole('button', { name: 'Cancel items', exact: true }).count(), 0);
  assert.equal(await panel.getByRole('textbox', { name: 'Cancel how many Trail runner' }).inputValue(), '1');

  await previewWithConsent(panel);
  const expected = request('Other');
  assert.deepEqual(actionBodies(fixture, 'focancel.preview'), [expected, expected]);
  assert.deepEqual(actionBodies(fixture, 'focancel.submit'), [{ ...expected, op: 'focancel.submit', confirm: true }]);
  session.assertHealthy();
});
