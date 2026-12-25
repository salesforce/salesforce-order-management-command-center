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

const title = 'Cancelar orden de preparación';
const request = (shippingReduction) => ({
  op: 'focancel.preview',
  fulfillmentOrderId: allocated.fulfillmentId,
  orderSummaryId: allocated.id,
  reason: 'Other',
  shippingReduction,
  lines: allocated.lines,
});

test('Cancel fulfillment order takes all remaining items and shows the refreshed allocation in Spanish', browser, async (t) => {
  const session = await openFulfillment(t, 'fulfillment-cancel-order', {
    order: allocated.id, op: 'focancel', query: '?lang=es', theme: 'slds-dark',
  });
  const { page, fixture } = session;
  const fulfillment = page.locator('.ov-fos').getByRole('listitem').filter({ hasText: allocated.number });
  await fulfillment.getByRole('button', { name: title, exact: true }).click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'slds-dark');
  const panel = page.getByRole('region', { name: title, exact: true });
  const preview = panel.getByRole('button', { name: 'Vista previa', exact: true });
  assert.equal(await preview.isDisabled(), true);
  const rows = panel.locator('tbody').getByRole('row');
  assert.equal(await rows.count(), 2);
  for (const name of ['Trail runner', 'Headlamp 400']) {
    const row = rows.filter({ hasText: name });
    assert.equal(await row.getByRole('cell', { name: '1', exact: true }).count(), 1);
  }
  assert.equal(await panel.getByRole('textbox').count(), 0, 'full cancellation does not expose quantity inputs');
  await panel.getByRole('combobox', { name: 'Motivo', exact: true }).selectOption('Other');
  await rejectPreview(fixture, panel, 'focancel', 'No se pudo comprobar la preparación.');
  await previewWithConsent(panel);
  assert.equal(await panel.getByRole('checkbox', { name: 'El cliente está de acuerdo' }).isChecked(), true);

  await panel.getByRole('checkbox', { name: 'Reembolsar también el cargo de entrega' }).check();
  await assertPreviewInvalidated(fixture, panel, 'focancel');
  await previewWithConsent(panel);
  const expected = request(true);
  assert.deepEqual(actionBodies(fixture, 'focancel.preview'), [request(false), request(false), expected]);

  const after = await submitOnce(session, panel, expected);
  assert.deepEqual(after.fulfillment, []);
  assert.equal(after.order.Status, 'Canceled');
  assert.deepEqual(after.lines.map((line) => line.cancelable), [0, 0]);
  await page.getByText('Cancelado en el pedido 00035793.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Listo', exact: true }).click();
  await page.getByText('Aún no se envía a un almacén.', { exact: true }).waitFor();
  await fulfillment.waitFor({ state: 'detached' });
  session.assertHealthy();
});

test('A fulfilled order cannot be cancelled through a direct action link', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openFulfillment(t, 'fulfillment-cancel-closed', {
    order: 'DOS000000000012',
    op: 'focancel',
    suffix: '/fovoid/DFO000000000003',
    theme: 'slds-light',
  });
  await page.getByText('This fulfillment order has shipped, or has nothing left on it.', { exact: true }).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'slds-light');
  assert.equal(await page.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.deepEqual(actionBodies(fixture, 'focancel.preview'), []);
  assert.deepEqual(actionBodies(fixture, 'focancel.submit'), []);
  assertHealthy();
});
