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
import en from '../../../../public/service-center/i18n-en.js';
import es from '../../../../public/service-center/i18n-es.js';
import fr from '../../../../public/service-center/i18n-fr.js';
import { openCancelSession, chooseCancel, previewCancel, approveCancel, quantity, reason, cancelCalls, assertCancelOnly, sampleOrder } from '../../../support/service-center/cancel.mjs';
const pw = await loadPlaywright(), options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const BUNDLE = 'DOS000000002073', LARGE = 'DOS000000000061', BUSINESS = 'DACC00000000005';

for (const qty of [1, 2]) test(`Cancel selection browser: ${qty} whole camp kits expand to the exact component quantities`, options, async () => {
  const data = await sampleOrder(BUNDLE), main = data.lines.find((line) => line.name === 'Summit camp kit');
  const s = await openCancelSession(pw, `cancel-bundle-${qty}`, { order: BUNDLE });
  try {
    const { page } = s;
    await chooseCancel(s, { id: main.id, qty: String(qty) });
    const parts = data.lines.filter((line) => line.bundleId === main.id && line.id !== main.id);
    for (const part of parts) assert.equal(await quantity(page, part.id).count(), 0, 'parts cannot be independently selected');
    await page.getByText('Cancels with it', { exact: false }).waitFor();
    await previewCancel(s);
    const sent = cancelCalls(s, 'preview')[0].body.lines;
    const names = sent.map((line) => [data.lines.find((x) => x.id === line.id).name, line.quantity]);
    assert.deepEqual(names, qty === 1 ? [['Summit camp kit', 1], ['Trailhead 2 tent', 1], ['Ember stove', 1], ['Fuel canister', 2], ['Camp chair', 1]]
      : [['Summit camp kit', 2], ['Trailhead 2 tent', 2], ['Ember stove', 2], ['Fuel canister', 4], ['Trail guide', 1], ['Camp chair', 2]]);
    const refresh = page.waitForResponse((response) => response.url().endsWith(`/api/cs/order/${BUNDLE}`));
    await approveCancel(s); const after = await (await refresh).json();
    await page.getByRole('button', { name: 'Done', exact: true }).waitFor();
    assert.equal(after.bundles[0].cancelable, 2 - qty);
    assert.deepEqual(cancelCalls(s, 'submit')[0].body.lines, sent);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel selection browser: a partly shipped bundle cannot be cancelled one component at a time', options, async () => {
  const demo = createDemo({ now: T0, latency: false }), account = 'DACC00000000003';
  const orders = await demo.route(`/api/service/customer/${account}`);
  const data = (await Promise.all(orders.orders.map((order) => demo.route(`/api/cs/order/${order.Id}`)))).find((order) => order.bundles.length && order.order.Status === 'Waiting to Fulfill');
  const s = await openCancelSession(pw, 'cancel-locked-bundle', { account, order: data.order.Id });
  try {
    await reason(s.page).waitFor();
    await s.page.locator('.panel').getByText('Its Insulated bottle 1L has shipped and its Ridge 28L daypack hasn’t.', { exact: true }).waitFor();
    for (const line of data.lines) assert.equal(await quantity(s.page, line.id).count(), 0);
    assert.equal(await s.page.locator('.panel .pv-foot button.primary').isDisabled(), true);
    assert.equal(cancelCalls(s, 'preview').length, 0); assert.equal(cancelCalls(s, 'submit').length, 0);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel selection browser: a 2000-line order cancels only its 1920 eligible lines including partial quantities', options, async () => {
  const data = await sampleOrder(LARGE), eligible = data.lines.filter((line) => line.cancelable > 0);
  assert.equal(data.lines.length, 2000); assert.equal(eligible.length, 1920);
  const s = await openCancelSession(pw, 'cancel-large-all', { account: BUSINESS, order: LARGE });
  try {
    const { page } = s;
    await reason(page).selectOption('Other');
    await page.getByRole('button', { name: 'Cancel everything that can be', exact: true }).click();
    await page.locator('.lsel').getByText(/1,920 lines/).waitFor();
    const shipped = data.lines.find((line) => line.fulfilled > 0 && !line.cancelable), partial = data.lines.find((line) => line.fulfilled > 0 && line.cancelable > 0);
    assert.equal(await quantity(page, shipped.id).count(), 0);
    await previewCancel(s);
    const sent = cancelCalls(s, 'preview')[0].body;
    assert.deepEqual(sent.lines, eligible.map((line) => ({ id: line.id, quantity: line.cancelable })));
    assert.equal(sent.lines.find((line) => line.id === partial.id).quantity, partial.cancelable);
    assert.ok(partial.cancelable < partial.ordered);
    const refresh = page.waitForResponse((response) => response.url().endsWith(`/api/cs/order/${LARGE}`));
    await approveCancel(s); const after = await (await refresh).json();
    await page.getByRole('button', { name: 'Done', exact: true }).waitFor();
    assert.equal(after.lines.filter((line) => line.cancelable > 0).length, 0);
    assert.equal(after.can.cancel, false);
    assert.deepEqual(cancelCalls(s, 'submit')[0].body, { ...sent, op: 'cancel.submit', confirm: true });
    assert.equal(cancelCalls(s, 'submit').length, 1);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel selection browser: selection survives paging search filters and keyboard range selection', options, async () => {
  const data = await sampleOrder(LARGE);
  const s = await openCancelSession(pw, 'cancel-large-selection', { account: BUSINESS, order: LARGE });
  try {
    const { page } = s;
    const selectLine = (line) => page.locator(`input[data-key="s:${line.id}"]`);
    const pager = page.getByRole('navigation', { name: 'Pages of lines', exact: true });
    const search = page.getByRole('searchbox', { name: 'Find in this order' });
    await reason(page).selectOption('Other');
    await selectLine(data.lines[0]).press('Space');
    await selectLine(data.lines[2]).click({ modifiers: ['Shift'] });
    assert.equal(await selectLine(data.lines[1]).isChecked(), true);
    await pager.getByRole('button', { name: 'Next ›', exact: true }).click();
    await selectLine(data.lines[100]).check();
    await search.fill(data.lines[120].sku);
    await page.getByRole('checkbox', { name: 'Select every line found', exact: true }).check();
    await search.fill('');
    await page.getByRole('group', { name: 'Show', exact: true }).getByRole('button', { name: 'Selected', exact: true }).click();
    assert.equal(await page.locator('input[data-key^="s:"]').count(), 5);
    await previewCancel(s);
    assert.deepEqual(cancelCalls(s, 'preview')[0].body.lines, [0, 1, 2, 100, 120].map((i) => ({ id: data.lines[i].id, quantity: data.lines[i].cancelable })));
    await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
    assert.equal(await page.locator('.pv-agree input').count(), 0);
    assert.equal(await page.locator('.panel .pv-foot button.primary').isDisabled(), true);
    assert.equal(cancelCalls(s, 'submit').length, 0);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

for (const [theme, language, words] of [['standard', 'en', en], ['slds-light', 'es', es], ['slds-dark', 'fr', fr]]) {
  test(`Cancel selection browser: preview and keyboard agreement in ${theme} with ${language}`, options, async () => {
    const s = await openCancelSession(pw, `cancel-${theme}-${language}`, { theme, language });
    try {
      await chooseCancel(s); await previewCancel(s);
      const { page } = s;
      await page.getByRole('heading', { name: words['order.kind.cancel.label'], exact: true }).waitFor();
      const agreement = page.getByRole('checkbox', { name: words['order.customerAgreed'], exact: true });
      await agreement.press('Space'); assert.equal(await agreement.isChecked(), true);
      assert.equal(await page.locator('.pv-foot button.primary').isEnabled(), true);
      assert.equal(await page.locator('html').getAttribute('data-theme') || 'standard', theme);
      assert.equal(await page.locator('html').getAttribute('lang'), language);
      assert.equal(cancelCalls(s, 'submit').length, 0, 'keyboard agreement alone cannot submit');
      assertCancelOnly(s);
    } finally { await s.close(); }
  });
}

test('Cancel selection browser: Can cancel filter unselect-found and header indeterminate states', options, async () => {
  const data = await sampleOrder(LARGE), first = data.lines[0], shipped = data.lines[24];
  const s = await openCancelSession(pw, 'cancel-selection-edge-controls', { account: BUSINESS, order: LARGE });
  try {
    const { page } = s, search = page.getByRole('searchbox', { name: 'Find in this order' });
    await reason(page).selectOption('Other');
    await page.locator(`input[data-key="s:${first.id}"]`).check();
    const header = page.locator('input[data-key="sall"]');
    assert.equal(await header.evaluate((element) => element.indeterminate), true);
    await search.fill(first.sku);
    await page.getByRole('button', { name: 'Unselect the ones found', exact: true }).click();
    assert.equal(await page.locator(`input[data-key="s:${first.id}"]`).isChecked(), false);
    await search.fill('');
    await page.getByRole('group', { name: 'Show', exact: true }).getByRole('button', { name: 'Can cancel', exact: true }).click();
    await page.locator('.lbar').getByText('1,920 of 2,000 lines', { exact: true }).waitFor();
    assert.equal(await quantity(page, shipped.id).count(), 0);
    assert.equal(await page.locator('input[data-key^="s:"]').count(), 100);
    await search.fill('no-such-cancellable-product');
    assert.equal(await header.isDisabled(), true);
    assert.equal(await page.locator('.panel .pv-foot button.primary').isDisabled(), true);
    assert.equal(cancelCalls(s, 'preview').length, 0); assertCancelOnly(s);
  } finally { await s.close(); }
});

for (const count of [2000, 2001]) test(`Cancel selection browser: exactly ${count} eligible lines obey the request-size boundary`, options, async () => {
  const data = await sampleOrder(LARGE);
  for (const line of data.lines) Object.assign(line, { qty: 1, ordered: 1, fulfilled: 0, canceled: 0, cancelable: 1 });
  if (count === 2001) data.lines.push({ ...data.lines[0], id: 'DTST00000000001', sku: 'BOUNDARY-2001' });
  const s = await openCancelSession(pw, `cancel-boundary-${count}`, { account: BUSINESS, order: LARGE, orderData: data,
    setup: ({ fixture }) => fixture.respondNext((call) => call.body?.op === 'cancel.preview', { status: 200, json: { preview: { amount: 2000, tax: 0, grandTotal: 2000, excess: 0, refundable: 0 } } }) });
  try {
    await reason(s.page).selectOption('Other');
    await s.page.getByRole('button', { name: 'Cancel everything that can be', exact: true }).click();
    if (count === 2000) {
      await previewCancel(s);
      const lines = cancelCalls(s, 'preview')[0].body.lines;
      assert.equal(lines.length, 2000); assert.equal(new Set(lines.map((line) => line.id)).size, 2000);
    } else {
      await s.page.locator('.lsel.over').waitFor();
      assert.equal(await s.page.locator('.panel .pv-foot button.primary').isDisabled(), true);
      assert.equal(cancelCalls(s, 'preview').length, 0);
    }
    assert.equal(cancelCalls(s, 'submit').length, 0); assertCancelOnly(s);
  } finally { await s.close(); }
});
