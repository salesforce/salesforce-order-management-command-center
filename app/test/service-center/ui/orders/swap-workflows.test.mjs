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
import { SWAP_ACCOUNT, SWAP_ORDER, actionCalls, assertOnly, button, chooseSwap, field, op, openAction, preview } from './swap-fixture.mjs';

const pw = await loadPlaywright();
const options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const swapOps = ['swap.preview', 'swap.submit'];
const pricingOps = ['reprice.start', 'cart.update', 'cart.build', 'cart.price', 'cart.discard', 'checkout.start', 'checkout.update', 'checkout.get'];

async function openSwap(t, name, more = {}) {
  return openAction(t, pw, name, {
    account: SWAP_ACCOUNT,
    order: SWAP_ORDER,
    kind: 'swap',
    label: 'Swap an item',
    operations: swapOps,
    ...more,
  });
}

async function submitOnce(session, expected) {
  const pending = session.fixture.holdNext(op('swap.submit'));
  await session.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true }).check();
  await button(session.panel, 'Swap it').dblclick();
  await pending.started;
  assert.deepEqual(actionCalls(session, 'swap.submit'), [{ ...expected, op: 'swap.submit', confirm: true }]);
  const refreshed = session.page.waitForResponse((response) => new URL(response.url()).pathname === session.orderPath);
  pending.release();
  return (await refreshed).json();
}

test('Service Swap selects an exact variant, invalidates consent, and sends one fresh original-price request', options, async (t) => {
  const session = await openSwap(t, 'swap-original-variant');
  const source = await chooseSwap(session, { term: 'packable', result: /Packable down jacket/i, variant: 'Medium' });
  const firstAgreement = await preview(session);
  const first = actionCalls(session, 'swap.preview')[0];
  assert.equal(first.add.productId, 'DP0170000000000');
  assert.deepEqual(first.line, { id: source.id, quantity: 1, from: source.qty, unitPrice: source.unitPrice });
  assert.deepEqual([first.add.name, first.add.quantity, first.add.unitPrice, first.add.lineAmount], ['Packable down jacket - Medium', 1, source.unitPrice, source.unitPrice]);
  assert.equal(first.add.tax.amount, 3.96);

  await firstAgreement.check();
  await field(session.panel, 'sp').fill('47');
  await firstAgreement.waitFor({ state: 'detached' });
  assert.equal(actionCalls(session, 'swap.submit').length, 0, 'changed pricing cannot reuse consent');
  await preview(session);
  const fresh = actionCalls(session, 'swap.preview').at(-1);
  assert.equal(fresh.add.unitPrice, 47);
  const after = await submitOnce(session, fresh);
  assert.equal(after.lines.find((line) => line.id === source.id).qty, source.qty - 1);
  assert.ok(after.lines.some((line) => line.productId === fresh.add.productId && line.qty === 1));
  const result = session.page.getByRole('region', { name: 'Swap an item: done', exact: true });
  await result.getByText(`Swapped on order ${session.data.order.OrderNumber}.`, { exact: true }).waitFor();
  assert.deepEqual(session.fixture.calls.filter((call) => call.method === 'POST').map((call) => call.body.op), ['swap.preview', 'swap.preview', 'swap.submit']);
  assertOnly(session, swapOps);
});

test('Service Swap prices the replacement in the store with its promotion and tax', options, async (t) => {
  const session = await openSwap(t, 'swap-store-price', { operations: [...swapOps, ...pricingOps] });
  await chooseSwap(session);
  await button(session.panel, 'The store’s price').click();
  await button(session.panel, 'Price it in the store').click();
  await button(session.panel, 'Price it again').waitFor();
  const agreement = await preview(session);
  const request = actionCalls(session, 'swap.preview')[0];
  assert.deepEqual([request.add.productId, request.add.unitPrice, request.add.lineAmount], ['DP0040000000000', 24, 24]);
  assert.deepEqual(request.add.adjustments, [{ name: 'Fall sale, 20% off', amount: 4.8 }, { name: '$10 off orders over $100', amount: 1.21 }]);
  assert.equal(request.add.tax.amount, 1.48);
  assert.equal(await agreement.isChecked(), false);
  assert.equal(actionCalls(session, 'swap.submit').length, 0);
  assert.ok(actionCalls(session, 'reprice.start').length === 1 && actionCalls(session, 'cart.update').length === 1);
  assertOnly(session, [...swapOps, ...pricingOps]);
});

test('Service Swap sends every source-bundle part and waits for a replacement bundle to resolve', options, async (t) => {
  const session = await openAction(t, pw, 'swap-bundle', {
    account: 'DACC00000000001',
    order: 'DOS000000002073',
    kind: 'swap',
    label: 'Swap an item',
    operations: swapOps,
  });
  const source = session.data.lines.find((line) => line.bundleId === line.id);
  const bundleResponse = session.page.waitForResponse((response) => new URL(response.url()).pathname.startsWith('/api/cs/bundle/'));
  await chooseSwap(session, { line: source, term: 'day kit', result: /Trek day kit/i });
  const replacement = await (await bundleResponse).json();
  const agreement = await preview(session);
  const request = actionCalls(session, 'swap.preview')[0];
  assert.deepEqual(request.lines.map((line) => [line.id, line.quantity, line.from]), [
    ['DOI000000002075', 1, 2], ['DOI000000002076', 1, 2], ['DOI000000002077', 1, 2], ['DOI000000002078', 2, 4], ['DOI000000002080', 1, 2],
  ]);
  assert.deepEqual(request.add.parts.map((part) => [part.productId, part.quantity]),
    replacement.parts.map((part) => [part.productId, part.quantity]));
  assert.equal(await agreement.isChecked(), false);
  assertOnly(session, swapOps);
});

test('Service Swap keeps recoverable preview and submit failures in the active panel', options, async (t) => {
  const session = await openSwap(t, 'swap-recoverable-errors', {
    setup: ({ fixture }) => fixture.respondNext(op('swap.preview'), { status: 503, json: { error: 'Swap preview unavailable' } }),
  });
  await chooseSwap(session);
  await button(session.panel, 'Preview').click();
  await session.panel.getByRole('alert').getByText('Swap preview unavailable', { exact: true }).waitFor();
  assert.equal(actionCalls(session, 'swap.submit').length, 0);
  await preview(session);
  session.fixture.respondNext(op('swap.submit'), { status: 409, json: { error: 'Swap was refused' } });
  await session.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true }).check();
  await button(session.panel, 'Swap it').click();
  await session.panel.getByRole('alert').getByText('Swap was refused', { exact: true }).waitFor();
  assert.equal(await session.panel.getByRole('heading', { name: 'Swap an item', exact: true }).count(), 1);
  assert.equal(await session.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true }).count(), 0);
  assert.equal(actionCalls(session, 'swap.submit').length, 1);
  assertOnly(session, swapOps);
});
