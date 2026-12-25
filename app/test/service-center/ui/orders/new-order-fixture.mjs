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
import { loadPlaywright, T0, UI } from '../../../../tools/browser-kit.mjs';
import { openServiceSession } from '../../../support/service-center/session.mjs';

const pw = await loadPlaywright();
export const browser = { skip: UI.skip(pw), timeout: 90_000 };

export const ACCOUNT = 'DACC00000000001';
export const STORE = 'D0ZE00000000001'; // Northwind Store: takes a card or a Pay Now link
export const NEW_ORDER_OPS = ['cart.build', 'cart.price', 'cart.discard', 'checkout.start', 'checkout.update', 'checkout.get',
  'checkout.pay', 'checkout.place', 'paylink.create', 'paylink.disable'];
export const GOOD_CARD = '4242424242424242';
export const DECLINED_CARD = '4000000000000002';
export const YEAR = String(new Date(T0).getFullYear() + 2);

export const op = (name) => (call) => call.body?.op === name;
export const bodies = (fixture, name) => fixture.calls.filter(op(name)).map((call) => call.body);

// New order for the sample customer, in a fixture session so a test can hold, refuse or lose any answer. `clock` installs a
// clock the test advances (Pay Now polls every 5 seconds); without it timers run in real time.
export async function openNewOrder(t, name, { operations = NEW_ORDER_OPS, query = '', clock = false, setup, ...options } = {}) {
  const session = await openServiceSession(pw, name, {
    path: `/service/${query}#/c/${ACCOUNT}/new`,
    operations,
    setup: async (ctx) => { if (clock) await ctx.page.clock.install({ time: T0 }); await setup?.(ctx); },
    ...options,
  });
  t.after(() => session.close());
  session.page.setDefaultTimeout(12_000);
  return session;
}

export const storeField = (page, label = 'Store') => page.getByLabel(label, { exact: true });

// Store, then the kit (one product with a promotion); resolves once the checkout has priced it and offered its delivery
// methods (they appear only then, whatever the language).
export async function addKit(page, { store = STORE, storeLabel } = {}) {
  await storeField(page, storeLabel).waitFor();
  await storeField(page, storeLabel).selectOption(store);
  await page.locator('[data-key="oq"]').fill('kit');
  await page.locator('button.presult', { hasText: 'Summit camp kit' }).first().click();
  await page.locator('input[name="method"]').first().waitFor();
}

// The order's totals as the page prints them, in cents: { products, promotion, shipping, tax, total } (the page's own rows, not a sum).
// `promotion` is the whole-order promotions' amounts, negative (0 when none); the "Promotions on items" row is not in it.
export async function totals(page) {
  // The receipt (the lines table's foot) is built from the cart, which is read again once the checkout has priced it.
  // Until that read lands it has no shipping or tax row, so read it again until every row is there.
  const read = async () => {
    const text = await page.locator('#work').innerText();
    const cents = (label) => {
      const m = text.match(new RegExp(`^\\t*${label}[^\\n]*?\\t+(-?)\\$([\\d,]+\\.\\d\\d)\\s*$`, 'm'));
      return m ? Math.round(Number(m[2].replace(/,/g, '')) * 100) * (m[1] ? -1 : 1) : null;
    };
    const promos = await page.locator('#work tfoot tr.op .off-order').allInnerTexts();
    const promotion = promos.reduce((sum, p) => sum + Math.round(Number(p.replace(/[^\d.-]/g, '')) * 100), 0);
    return { products: cents('Products at their prices'), promotion, shipping: cents('Shipping'), tax: cents('Tax'), total: cents('Total') };
  };
  const deadline = Date.now() + 10_000;
  for (;;) {
    const got = await read();
    if ([got.products, got.shipping, got.tax, got.total].every((v) => v !== null)) return got;
    if (Date.now() > deadline) throw new Error(`the receipt never showed every row: ${JSON.stringify(got)}`);
    await page.waitForTimeout(100);
  }
}

export const cardField = (page, key) => page.locator(`[data-key="card:${key}"]`);
export const fillCard = async (page, number = GOOD_CARD) => {
  await cardField(page, 'holder').fill('Avery Chen');
  await cardField(page, 'number').fill(number);
  await cardField(page, 'month').fill('12');
  await cardField(page, 'year').fill(YEAR);
  await cardField(page, 'cvv').fill('123');
};

// Retry a check until it passes (or `ms` runs out): for what the page changes after the network answer lands.
export async function eventually(check, ms = 5_000) {
  const end = Date.now() + ms;
  for (;;) {
    try { return await check(); } catch (e) {
      if (Date.now() > end) throw e;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}
