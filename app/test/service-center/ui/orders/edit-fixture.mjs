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
import { createDemo } from '../../../../public/service-center/demo.js';
import { T0 } from '../../../../tools/browser-kit.mjs';
import { openServiceSession } from '../../../support/service-center/session.mjs';

export const ACCOUNT = 'DACC00000000001';
export const DENVER = { name: 'Avery Chen', street: '1600 Glenarm Pl', city: 'Denver', state: 'CO', postalCode: '80202', country: 'US' };
export const PORTLAND = { name: 'Avery Chen', street: '1120 NW Couch St', city: 'Portland', state: 'OR', postalCode: '97209', country: 'US' };
export const changeOps = ['change.preview', 'change.submit'];
export const checkoutOps = ['cart.build', 'cart.price', 'cart.discard', 'checkout.start', 'checkout.update', 'checkout.get'];
export const op = (name) => (call) => call.body?.op === name;
export const actionCalls = (s, name) => s.fixture.calls.filter(op(name)).map((call) => call.body);
export const button = (scope, name) => scope.getByRole('button', { name, exact: true });
export const field = (scope, key) => scope.locator(`[data-key="${key}"]`);

export async function openEdit(t, pw, name, { operations = [], pick, language, panelLabel = 'Edit order', previewLabel = 'Preview', orderData = null, setup, ...options } = {}) {
  const demo = createDemo({ now: T0, latency: false });
  let data = orderData ? structuredClone(orderData) : null, line;
  if (data) line = data.lines.find((l) => l.editable && l.qty > 0 && !l.partOf);
  else {
    const { orders } = await demo.route(`/api/service/customer/${ACCOUNT}`);
    for (const order of orders) {
      const candidate = await demo.route(`/api/cs/order/${order.Id}`);
      const editable = candidate.lines.find((l) => l.editable && l.qty > 1 && !l.bundleId && !l.partOf);
      if (candidate.store?.type === 'B2C' && candidate.can?.reprice && candidate.can?.edit
          && candidate.groups.length === 1 && !candidate.bundles.length && editable
          && (pick?.(candidate, editable) ?? true)) {
        data = candidate;
        line = editable;
        break;
      }
    }
  }
  assert.ok(data && line, 'the fixture provides an editable order line');
  const orderPath = `/api/cs/order/${data.order.Id}`;
  const orderHash = `#/c/${ACCOUNT}/o/${data.order.Id}`;
  const s = await openServiceSession(pw, name, { path: `/service/${language ? '?lang=' + language : ''}${orderHash}/edit`, operations, demo, ...options,
    setup: async (context) => {
      if (orderData) context.fixture.respondAlways(orderPath, { status: 200, json: data });
      if (setup) await setup(context);
    } });
  t.after(() => s.close());
  s.page.setDefaultTimeout(12000);
  const panel = s.page.getByRole('region', { name: panelLabel, exact: true });
  await panel.waitFor();
  return { ...s, demo, panel, data, line, orderPath, orderHash, group: data.groups[0],
    preview: button(panel, previewLabel) };
}

export async function chooseReason(s) {
  const reason = s.data.reasons[0];
  await s.panel.getByRole('combobox', { name: 'Reason', exact: true }).selectOption(reason);
  return reason;
}

export async function addHoodie(card) {
  await button(card, 'Add a product').press('Enter');
  const search = card.getByRole('searchbox', { name: 'Add a product', exact: true });
  assert.equal(await search.evaluate((element) => element === document.activeElement), true);
  await search.fill('hoodie');
  await card.getByRole('button', { name: /Sun hoodie/i }).press('Enter');
  const quantity = card.getByRole('textbox', { name: /Quantity of Sun hoodie/i });
  await quantity.waitFor();
  assert.equal(await quantity.evaluate((element) => element === document.activeElement), true);
}

export async function previewEdit(s) {
  await s.preview.click();
  const agreement = s.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true });
  await agreement.waitFor();
  assert.equal(await agreement.isChecked(), false);
  assert.equal(await button(s.panel, 'Submit changes').isDisabled(), true);
  return agreement;
}
