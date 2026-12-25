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
import { createDemo } from '../../../../public/service-center/demo.js';
import { loadPlaywright, T0 } from '../../../../tools/browser-kit.mjs';
import { actionCalls, button, checkoutOps, chooseReason, field, openEdit, op } from './edit-fixture.mjs';

const pw = await loadPlaywright();
const browser = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const ORDER = 'DOS000000000001';

async function editableOrder() {
  return structuredClone(await createDemo({ now: T0, latency: false }).route(`/api/cs/order/${ORDER}`));
}

function withGroups(data, count) {
  const [first] = data.groups;
  data.groups = Array.from({ length: count }, (_, index) => ({ ...first, id: `DDG0000000001${String(index + 1).padStart(2, '0')}`,
    name: `Delivery group ${index + 1}`, street: `${index + 1} Group Way`, city: index % 2 ? 'Denver' : 'Austin', postalCode: index % 2 ? '80202' : '78704' }));
  for (const [index, line] of data.lines.entries()) line.groupId = data.groups[index % count].id;
  for (const [index, charge] of data.charges.entries()) charge.groupId = data.groups[index % count].id;
  return data;
}

test('Service Edit keeps address and delivery-method changes isolated to their delivery groups', browser, async (t) => {
  const data = withGroups(await editableOrder(), 3), [one, two, three] = data.groups;
  const s = await openEdit(t, pw, 'edit-three-delivery-groups', { orderData: data, operations: ['change.preview'] });
  const twoCard = s.panel.getByRole('region', { name: `Ship-to: ${two.name}`, exact: true });
  const threeCard = s.panel.getByRole('region', { name: `Ship-to: ${three.name}`, exact: true });
  await twoCard.waitFor();
  await threeCard.waitFor();
  await button(twoCard, 'Change address').click();
  await field(twoCard, `ship:${two.id}:street`).fill('200 Isolated Update Way');
  const alternate = data.deliveryMethods.find((method) => method.id !== three.methodId);
  assert.ok(alternate, 'the fixture includes an alternate delivery method');
  await field(threeCard, `method:${three.id}`).selectOption(alternate.id);
  await chooseReason(s);
  const preview = s.fixture.holdNext(op('change.preview'));
  await s.preview.click();
  await preview.started;
  const [request] = actionCalls(s, 'change.preview');
  assert.deepEqual(request.groups, [
    { id: two.id, address: { name: two.name, street: '200 Isolated Update Way', city: two.city, state: two.state, postalCode: two.postalCode, country: two.country } },
    { id: three.id, methodId: alternate.id },
  ]);
  assert.equal(request.groups.some((group) => group.id === one.id), false, 'untouched groups are not submitted');
  preview.release({ status: 200, json: { preview: { amount: 0, tax: 0, grandTotal: data.order.GrandTotalAmount } } });
  await s.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true }).waitFor();
  s.assertHealthy();
});

test('Service Edit displays each of the 20 delivery groups returned by the order read', browser, async (t) => {
  const data = withGroups(await editableOrder(), 20);
  const s = await openEdit(t, pw, 'edit-twenty-delivery-groups', { orderData: data });
  await s.panel.getByRole('region', { name: 'Ship-to: Delivery group 20', exact: true }).waitFor();
  assert.equal(await s.panel.locator('.shipcard:not(.new)').count(), 20);
  s.assertHealthy();
});

test('Service Edit reprices each delivery group independently when one group checkout fails', browser, async (t) => {
  const data = withGroups(await editableOrder(), 2), [one, two] = data.groups;
  const charge = data.charges.find((item) => item.groupId === one.id && item.editable);
  assert.ok(charge, 'the first delivery group has an editable delivery charge');
  const s = await openEdit(t, pw, 'edit-delivery-group-reprice-failure', { orderData: data,
    operations: [...checkoutOps, 'reprice.start', 'cart.update'] });
  const oneCard = s.panel.getByRole('region', { name: `Ship-to: ${one.name}`, exact: true });
  const twoCard = s.panel.getByRole('region', { name: `Ship-to: ${two.name}`, exact: true });
  const line = data.lines.find((item) => item.groupId === one.id && item.editable);
  assert.ok(line, 'the first delivery group has an editable line');
  await chooseReason(s);
  await field(oneCard, `q:${line.id}`).fill(String(line.qty + 1));
  const firstQuote = s.fixture.holdNext((call) => op('checkout.update')(call) && call.body.address?.street === one.street);
  s.fixture.respondNext((call) => op('checkout.update')(call) && call.body.address?.street === two.street,
    { status: 503, json: { error: 'Second delivery group checkout unavailable' } });
  await button(s.panel, 'Reprice through cart').click();
  const firstRequest = await firstQuote.started;
  const firstResponse = await s.demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(firstRequest.body) });
  firstResponse.groups[0].methods[0].fee = 777;
  firstResponse.totals.charges = 777;
  firstResponse.totals.total += 777;
  firstQuote.release({ status: 200, json: firstResponse });
  await twoCard.getByText(/checkout.+Second delivery group checkout unavailable/).waitFor();
  await s.page.waitForFunction((key) => document.querySelector(`[data-key="${key}"]`)?.value === '777.00', `p:${charge.id}`);
  assert.equal(await oneCard.locator('.err').count(), 0, 'the first group remains priced');
  assert.equal(await field(oneCard, `p:${charge.id}`).inputValue(), '777.00', 'the usable group keeps its checkout delivery fee');
  assert.equal(await s.preview.isEnabled(), true, 'a group-specific checkout failure does not discard the usable reprice');
  s.assertHealthy();
});

test('Service Edit never offers a set or add-on for a new ship-to, while it offers a simple item', browser, async (t) => {
  const data = structuredClone(await createDemo({ now: T0, latency: false }).route('/api/cs/order/DOS000000002073'));
  const simple = structuredClone((await editableOrder()).lines[0]);
  simple.id = 'DOI000000009999'; simple.name = 'Movable simple item'; simple.sku = 'MOVABLE-1'; simple.code = 'MOVABLE-1'; simple.groupId = data.groups[0].id;
  data.lines.push(simple);
  data.bundles[0].role = 'Set';
  const s = await openEdit(t, pw, 'edit-set-and-addon-stay', { orderData: data });
  await button(s.panel, 'Add another ship-to').click();
  const ship = s.panel.getByRole('region', { name: 'Ship-to: New ship-to 1', exact: true });
  await button(ship, 'Move items here').click();
  await ship.getByText('Movable simple item', { exact: true }).waitFor();
  assert.equal(await ship.getByText('Summit camp kit', { exact: true }).count(), 0, 'the set stays as one atomic unit');
  assert.equal(await ship.getByText('Camp chair', { exact: true }).count(), 0, 'the priced add-on stays with its set');
  assert.equal(await field(ship, `mvh:g1:${simple.id}`).count(), 1, 'a simple item remains movable');
  s.assertHealthy();
});
