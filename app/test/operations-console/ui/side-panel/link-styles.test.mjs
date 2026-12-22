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
import { fileURLToPath } from 'node:url';
import { loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { fixture, open, panelTest, payload, sample } from './side-panel-kit.mjs';

const pw = await loadPlaywright();
const auditScript = fileURLToPath(new URL('../../../../tools/a11y-audit.js', import.meta.url));
const look = (link) => link.evaluate((el) => {
  const style = getComputedStyle(el);
  const range = document.createRange();
  range.selectNodeContents(el);
  const { x, y } = range.getBoundingClientRect();
  const probe = document.createElement('i');
  el.after(probe);
  probe.style.cssText = 'color:var(--signal-ink);background:var(--row-hover);font-weight:var(--fw-semibold);border-radius:var(--radius-md);padding:var(--sp-1) var(--sp-4)';
  const tokens = getComputedStyle(probe);
  const result = {
    ink: style.color, fill: style.backgroundColor, underline: style.textDecorationLine,
    weight: style.fontWeight, radius: style.borderRadius, padding: [style.paddingTop, style.paddingLeft],
    margin: [parseFloat(style.marginTop), parseFloat(style.marginLeft)],
    focus: el.matches(':focus-visible') && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
    position: [x, y],
    tokens: {
      ink: tokens.color, fill: tokens.backgroundColor, weight: tokens.fontWeight,
      radius: tokens.borderRadius, padding: [tokens.paddingTop, tokens.paddingLeft],
    },
  };
  probe.remove();
  return result;
});

async function resting(link) {
  const state = await look(link);
  const { tokens } = state;
  assert.equal(state.ink, tokens.ink);
  assert.equal(state.weight, tokens.weight);
  assert.equal(state.underline, 'none');
  assert.equal(state.radius, tokens.radius);
  assert.deepEqual(state.padding, tokens.padding);
  assert.deepEqual(state.margin, tokens.padding.map((padding) => -parseFloat(padding)));
  return state;
}

async function assertAudit(page, selector) {
  const issues = await page.evaluate((scope) => {
    const { issues } = window.a11yAudit(document.querySelector(scope));
    if (scope !== '#app' && scope !== '#dash') delete issues['heading-h1-missing']; // The page heading is outside these panels.
    return issues;
  }, selector);
  assert.deepEqual(issues, {});
}

for (const theme of ['sf-light', 'sf-dark']) {
  panelTest(pw, `Ghost links and row actions in ${theme}`, async ({ page }) => {
    await page.addScriptTag({ path: auditScript });
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    const overview = page.locator('[data-page-link="orders"]').first();
    await overview.scrollIntoViewIfNeeded();
    const initial = await resting(overview);
    await overview.hover();
    const hover = await look(overview);
    assert.equal(hover.underline, 'underline');
    assert.equal(hover.fill, initial.tokens.fill);
    assert.deepEqual(hover.position, initial.position);
    const sidebar = await look(page.locator('#pageNav a[data-m="customers"]'));
    assert.notEqual(sidebar.ink, initial.tokens.ink);
    assert.notDeepEqual(sidebar.padding, initial.tokens.padding);
    await assertAudit(page, '.activity-zone');
    await assertAudit(page, '.exceptions-zone');

    await page.keyboard.press('Tab');
    await overview.focus();
    assert.ok((await look(overview)).focus);
    await overview.press('Enter');
    await page.waitForURL((url) => url.hash === '#orders');
    const order = page.locator('#stream tbody tr[data-id]').first();
    const orderId = order.locator('.record-link');
    await orderId.waitFor();
    await page.mouse.move(0, 0);
    await resting(orderId);
    await order.locator('td').last().hover();
    const orderHover = await look(orderId);
    assert.equal(orderHover.underline, 'underline');
    assert.equal(orderHover.fill, 'rgba(0, 0, 0, 0)');
    await assertAudit(page, '#app');
    await order.press('Enter');
    const account = page.locator('#drawer .acct').first();
    await account.waitFor();
    await resting(account);
    await page.keyboard.press('Tab');
    await account.focus();
    const accountFocus = await look(account);
    assert.ok(accountFocus.focus);
    assert.equal(accountFocus.underline, 'underline');
    assert.equal(accountFocus.fill, accountFocus.tokens.fill);
    await assertAudit(page, '#drawer');
    await account.press('Enter');
    await page.locator('#drawer #dBack').waitFor();
    assert.equal(await page.locator('#drawer .hd .muted').textContent(), 'Customer');
    await page.keyboard.press('Escape');

    await page.evaluate(() => { location.hash = '#exceptions'; });
    const exception = page.locator('#exList .item[data-id][tabindex="0"]').first();
    const exceptionTitle = exception.locator('.t');
    const exceptionId = exceptionTitle.locator(':scope > .record-link');
    await exceptionId.waitFor();
    await page.mouse.move(0, 0);
    const exceptionRest = await resting(exceptionId);
    const titleStyle = await exceptionTitle.evaluate((el) => {
      const style = getComputedStyle(el);
      return { ink: style.color, weight: style.fontWeight };
    });
    assert.notEqual(titleStyle.ink, exceptionRest.ink, 'the exception record uses link ink');
    assert.notEqual(titleStyle.weight, exceptionRest.weight, 'the exception record uses semibold weight');
    await exception.locator('.s').hover();
    assert.equal((await look(exceptionId)).underline, 'underline');
    await page.mouse.move(0, 0);
    await page.keyboard.press('Tab');
    await exception.focus();
    const exceptionFocus = await look(exception);
    assert.ok(exceptionFocus.focus);
    assert.equal(exceptionFocus.fill, exceptionFocus.tokens.fill);
    assert.equal((await look(exceptionId)).underline, 'underline');
    await assertAudit(page, '#app');

    await page.locator('#pageNav a[data-m="customers"]').click();
    const customer = page.locator('#dGrid tr[data-acct]').first();
    const customerName = customer.locator('.record-link');
    await customerName.waitFor();
    await page.mouse.move(0, 0);
    await resting(customerName);
    await customer.locator('td').last().hover();
    assert.equal((await look(customerName)).underline, 'underline');
    await assertAudit(page, '#dash');

    const id = (await payload(page)).shStream.data[0].Id;
    const shipment = await sample(page, 'demoRecord', 'Shipment', id);
    const url = 'https://tracking.example.test/parcel/123';
    await fixture(page, 'Shipment', id, { value: { ...shipment, record: { ...shipment.record, TrackingNumber: 'TRACK-123', TrackingUrl: url } } });
    await open(page, 'Shipment', id);
    const tracking = page.getByRole('link', { name: 'TRACK-123' });
    await tracking.waitFor();
    assert.equal(await tracking.getAttribute('href'), url);
    await resting(tracking);
    await page.keyboard.press('Tab');
    await tracking.focus();
    const trackingFocus = await look(tracking);
    assert.ok(trackingFocus.focus);
    assert.equal(trackingFocus.underline, 'underline');
    assert.equal(trackingFocus.fill, trackingFocus.tokens.fill);
    await assertAudit(page, '#drawer');

    // Use a tinted notice with the same link to check the surface's contrast override.
    await tracking.evaluate((el) => {
      const notice = document.createElement('p');
      notice.className = 'notice';
      el.before(notice);
      notice.append(el);
    });
    const tinted = await look(tracking);
    assert.notEqual(tinted.ink, tinted.tokens.ink);
    await assertAudit(page, '#drawer');
  }, { path: `/?demo=1&theme=${theme}` });
}
