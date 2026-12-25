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
import { openServiceSession } from '../../../support/service-center/session.mjs';
import { ACCOUNT, ORDER, cancelCalls, chooseCancel } from '../../../support/service-center/cancel.mjs';

const pw = await loadPlaywright(), options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const orderHash = `#/c/${ACCOUNT}/o/${ORDER}`;
const cancelHash = `${orderHash}/cancel`;

for (const sample of [
  { language: 'fr', locale: 'fr_FR', label: 'Annuler des articles', preview: 'Aperçu', consent: 'Le client a donné son accord', done: 'Terminé', newTotal: 'Nouveau total de la commande', money: '61,69\u00a0$US' },
  { language: 'es', locale: 'es_ES', label: 'Cancelar artículos', preview: 'Vista previa', consent: 'El cliente está de acuerdo', done: 'Listo', newTotal: 'Nuevo total del pedido', money: '61,69\u00a0US$' },
]) test(`Service localization: ${sample.locale} cancel preview and submit keep stable API keys and show regional money`, options, async (t) => {
  const s = await openServiceSession(pw, `service-cancel-${sample.locale}`, { path: `/service/${cancelHash}`, operations: ['cancel.preview', 'cancel.submit'],
    setup: ({ fixture }) => fixture.respondNext('/api/cs/me?username=fixture%40example.com', { status: 200, json: sample }) });
  t.after(() => s.close());
  const { page } = s;
  page.setDefaultTimeout(10000);
  const panel = page.getByRole('region', { name: sample.label, exact: true });
  await panel.waitFor();
  await chooseCancel(s);
  await panel.getByRole('button', { name: sample.preview, exact: true }).click();
  const consent = panel.getByRole('checkbox', { name: sample.consent, exact: true });
  await consent.waitFor();
  assert.equal(await consent.isChecked(), false);
  const submit = panel.getByRole('button', { name: sample.label, exact: true });
  assert.equal(await submit.isDisabled(), true);
  const total = panel.locator('.pv-box dl.money > div')
    .filter({ has: page.getByText(sample.newTotal, { exact: true }) }).locator('dd');
  assert.equal(await total.innerText(), sample.money);

  const request = { orderSummaryId: ORDER, reason: 'Other', shippingReduction: false, lines: [{ id: 'DOI000000000009', quantity: 1 }] };
  assert.deepEqual(cancelCalls(s, 'preview').map((call) => call.body), [{ ...request, op: 'cancel.preview' }]);
  assert.deepEqual(cancelCalls(s, 'submit'), []);
  await consent.check();
  await submit.click();
  await page.getByRole('button', { name: sample.done, exact: true }).waitFor();
  assert.deepEqual(s.fixture.calls.filter((call) => call.method !== 'GET').map(({ method, path, body }) => ({ method, path, body })), [
    { method: 'POST', path: '/api/cs/action', body: { ...request, op: 'cancel.preview' } },
    { method: 'POST', path: '/api/cs/action', body: { ...request, op: 'cancel.submit', confirm: true } },
  ]);
  s.assertHealthy();
});

for (const [theme, themeLabel] of [
  ['standard', 'Standard'], ['slds-light', 'Salesforce clair'], ['slds-dark', 'Salesforce sombre'],
  ['sf-light', 'V4 clair'], ['sf-dark', 'V4 sombre'],
]) test(`Service localization: long French action labels fit and work by keyboard in ${theme}`, options, async (t) => {
  const s = await openServiceSession(pw, `service-fr-layout-${theme}`, {
    path: `/service/?lang=fr${orderHash}`, viewport: { width: 1024, height: 768 }, theme,
  });
  t.after(() => s.close());
  const { page } = s;
  page.setDefaultTimeout(10000);
  const toolbar = page.getByRole('toolbar', { name: 'Actions sur la commande', exact: true });
  const open = toolbar.getByRole('button', { name: 'Annuler des articles', exact: true });
  await open.waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme === 'standard' ? null : theme);
  const themeButton = page.getByRole('button', { name: 'Thème', exact: true });
  await themeButton.press('Enter');
  const themeMenu = page.getByRole('menu', { name: 'Thème', exact: true });
  await themeMenu.waitFor();
  const selected = themeMenu.getByRole('menuitemradio', { checked: true });
  assert.equal(await selected.getAttribute('data-theme-v'), theme);
  assert.equal(await selected.innerText(), themeLabel);
  await themeButton.press('Enter');

  await open.press('Enter');
  await page.waitForURL((url) => url.hash === cancelHash);
  const panel = page.getByRole('region', { name: 'Annuler des articles', exact: true });
  const close = panel.locator('.panel-head').getByRole('button', { name: 'Fermer', exact: true });
  await close.waitFor();
  await page.getByRole('link', { name: 'Aller au contenu', exact: true }).press('Enter');
  assert.equal(await page.locator('#work').evaluate((el) => el === document.activeElement), true);
  assert.equal(new URL(page.url()).hash, cancelHash);
  for (const region of [toolbar, panel.locator('.panel-head'), panel.locator('.pv-foot')]) {
    assert.ok(await region.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'localized controls fit their container');
    assert.deepEqual(await region.evaluate((el) => Array.from(el.querySelectorAll('button'))
      .filter((button) => button.scrollWidth > button.clientWidth + 1).map((button) => button.textContent)), [], 'button labels are not clipped');
  }
  await close.focus();
  assert.equal(await close.evaluate((el) => el.matches(':focus-visible')), true);
  await page.keyboard.press('Escape');
  await page.waitForURL((url) => url.hash === orderHash);
  await panel.waitFor({ state: 'hidden' });
  await page.keyboard.press('/');
  const search = page.getByRole('searchbox', { name: 'Rechercher un autre client', exact: true });
  assert.equal(await search.evaluate((el) => el === document.activeElement), true);
  assert.deepEqual(s.fixture.calls.filter((call) => call.method !== 'GET'), []);
  s.assertHealthy();
});
