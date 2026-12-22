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
/* Page behavior: enter/leave Dashboard, all domain routes and shortcuts, customer/order drawers, product handoff and layout. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadPlaywright, openSession, T0, UI, WIDE, NARROW } from "../../../../tools/browser-kit.mjs";
import { analyticsHash, dashTest, chooseDomain, choosePeriod, data, n, text } from "./dashboard-kit.mjs";
const pw = await loadPlaywright();
const domains = ['orders', 'customers', 'fulfillment', 'payments', 'service', 'returns', 'products', 'policies'];

for (const viewport of [WIDE, { width: 390, height: 580 }]) {
  test(`Sidebar Orders owns the analytics and KPI row at ${viewport.width}px`, { skip: UI.skip(pw), timeout: 60000 }, async () => {
    const s = await openSession(pw, `sidebar-orders-${viewport.width}`, { path: '/?demo=1&lang=en', viewport, time: T0 });
    const { page } = s;
    const orders = page.locator('#mode').getByRole('link', { name: 'Orders', exact: true });
    const customers = page.getByRole('link', { name: /^Customers(?:\s|$)/ });
    const kpis = page.locator('#dTiles .kpi .l');
    const checkOrders = async () => {
      await page.locator('#pOrders svg').waitFor();
      assert.equal(await orders.getAttribute('aria-current'), 'page');
      assert.equal(await page.locator('#dTabs').count(), 0);
      assert.deepEqual(await kpis.allTextContents(), ['Orders', 'Order value', 'Avg order value', 'Returns', 'Refunds issued', 'Process exceptions']);
      for (const id of ['pChannels', 'pBasket', 'pCancel']) await page.locator('#' + id).waitFor();
    };
    try {
      await page.locator('#kpis .kpi').first().waitFor();
      if (viewport.width <= 700) await page.locator('#navToggle').click();
      await orders.press('Enter');
      await page.waitForURL((url) => url.hash === '#orders-analytics');
      await checkOrders();
      if (viewport.width <= 700) assert.equal(await page.locator('#navToggle').getAttribute('aria-expanded'), 'false');
      await choosePeriod(page, 'ytd');
      const ytd = await page.locator('#dTiles .kpi .v').allInnerTexts();
      await page.keyboard.press('2');
      assert.equal(new URL(page.url()).hash, '#orders-analytics', 'Dashboard tab shortcuts do not run on Orders');

      await customers.click();
      await page.locator('#mode [data-m="customers"][aria-current="page"]').waitFor();
      assert.equal(new URL(page.url()).hash, '#customers');
      assert.equal(await customers.getAttribute('aria-current'), 'page');
      assert.equal(await page.locator('#mode [data-m="dashboard"]').count(), 0);
      assert.equal(await kpis.count(), 0);
      assert.equal(await text(page, '#dTitle'), 'Year to date');
      await chooseDomain(page, 'fulfillment');

      await page.goBack();
      await page.goBack();
      await checkOrders();
      assert.deepEqual(await page.locator('#dTiles .kpi .v').allInnerTexts(), ytd);
      await page.goForward();
      await page.locator('#mode [data-m="customers"][aria-current="page"]').waitFor();
      assert.equal(await kpis.count(), 0);
      await orders.click();
      await page.reload();
      await checkOrders();
      await page.goto(new URL('/?demo=1&lang=en#dashboard/orders', page.url()).href);
      await checkOrders();
      await page.goto(new URL('/?demo=1&lang=en#orders', page.url()).href);
      await page.locator('#stream tbody tr').first().waitFor();
      assert.equal(await page.locator('#dash').isVisible(), false);
      if (viewport.width <= 700) {
        await page.locator('#navToggle').click();
        const nav = page.locator('#pageNav');
        assert.ok(await nav.evaluate((element) => element.scrollHeight > element.clientHeight));
        await nav.getByRole('link', { name: 'Policies', exact: true }).press('Enter');
        await page.locator('#pPolReturn').waitFor();
        assert.equal(await page.locator('#navToggle').getAttribute('aria-expanded'), 'false');
        assert.equal(new URL(page.url()).hash, '#policies');
      }
      assert.deepEqual(s.problems, []);
    } finally { await s.close(); }
  });
}

dashTest(pw, 'customers', 'sidebar links preserve reporting controls and legacy routes', async ({ page, step }) => {
  const current = page.locator('#mode [aria-current="page"]');
  const links = page.locator('#mode [data-analytics]');
  assert.equal(await current.getAttribute('data-m'), 'customers');
  assert.ok(await page.locator('#period').isVisible());
  assert.ok(await page.locator('#range').isHidden());
  assert.ok(await page.locator('.grid').isHidden());
  assert.equal(await page.locator('#dTabs').count(), 0);
  const labels = ['Orders', 'Customers', 'Fulfillment', 'Payments', 'Service', 'Returns', 'Products', 'Policies'];
  assert.deepEqual(await links.locator('.ux-nav-label').allTextContents(), labels);
  const d = await data(page);
  const expectedCounts = [null, d.customers.data.count.cur, d.tiles.data.fos.cur, null, d.tiles.data.exceptions.cur, d.tiles.data.returns.cur, d.prodTotals.data.cur.n, null];
  assert.deepEqual(await links.evaluateAll((elements) => elements.map((element) => element.querySelector('small')?.textContent ?? null)), expectedCounts.map((value) => value == null ? null : n(value)));
  const sidebar = page.locator('#pageNav');
  for (const expanded of [false, true]) {
    assert.equal(await page.locator('#navToggle').getAttribute('aria-expanded'), String(expanded));
    for (const [index, label] of labels.entries()) {
      const count = expectedCounts[index];
      const name = count == null ? label : `${label} ${n(count)}`;
      assert.equal(await sidebar.getByRole('link', { name, exact: true }).count(), 1, `${name}, sidebar expanded: ${expanded}`);
    }
    await page.locator('#navToggle').click();
  }
  for (const domain of domains.slice(1)) {
    const link = page.locator(`#mode [data-m="${domain}"]`);
    assert.equal(await link.evaluate((element) => element.hash), analyticsHash(domain));
    await page.evaluate((value) => { location.hash = '#dashboard/' + value; }, domain);
    await link.and(current).waitFor();
    await step(() => link.press('Enter'));
    assert.equal(new URL(page.url()).hash, analyticsHash(domain));
    assert.equal(await current.count(), 1);
    assert.equal(await text(page, '#analyticsTitle'), await link.getAttribute('title'));
    assert.equal(await page.locator('#dash').evaluate((e) => e.scrollTop), 0, 'switching view scrolls to its start');
  }
  await page.reload();
  await page.locator('#pPolReturn').waitFor();
  assert.equal(await current.getAttribute('data-m'), 'policies');
  await page.keyboard.press('2');
  assert.equal(await current.getAttribute('data-m'), 'policies', 'the former tab shortcuts are retired');
  await page.evaluate(() => { location.hash = '#dashboard'; });
  await page.locator('#mode [data-m="customers"][aria-current="page"]').waitFor();
  await step(() => page.locator('#mode [data-m="console"]').click());
  assert.ok(await page.locator('#dash').isHidden());
  assert.ok(await page.locator('#range').isVisible());
  assert.ok(await page.locator('#period').isHidden());
});

dashTest(pw, 'customers', 'account rankings open matching drawers by mouse Enter and Space', async ({ page, step }) => {
  const d = await data(page);
  for (const [id, key, action] of [['pTopSpend', 'bySpend', 'click'], ['pTopOrders', 'byOrders', 'Enter'], ['pTopRet', 'returners', 'Space']]) {
    const row = page.locator(`#${id} tr[data-acct]`).first(), account = d.customers.data[key][0];
    if (action === 'click') await step(() => row.click());
    else { await row.focus(); await step(() => page.keyboard.press(action)); }
    await page.locator('#drawer:not(.hide) #closeDrawer').waitFor();
    assert.ok((await text(page, '#drawer')).includes(account.name), 'the chosen customer opened');
    assert.match(await text(page, '#drawer'), /Lifetime|lifetime/);
    assert.ok(await page.locator('#drawer').evaluate((e) => e.contains(document.activeElement)));
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('#drawer').isHidden());
    assert.ok(await row.evaluate((e) => e === document.activeElement), 'focus returns to its row');
    assert.equal(new URL(page.url()).hash, '#customers');
  }
});

dashTest(pw, 'payments', 'outstanding orders open and close matching order drawers', async ({ page, step }) => {
  for (const [id, action] of [['pUnpaid', 'click'], ['pUnrefunded', 'Enter'], ['pUnpaid', 'Space']]) {
    const row = page.locator(`#${id} tr[data-order]`).first(), number = await row.locator('td').nth(1).innerText();
    if (action === 'click') await step(() => row.click());
    else { await row.focus(); await step(() => page.keyboard.press(action)); }
    await page.locator('#drawer:not(.hide) #closeDrawer').waitFor();
    assert.ok((await text(page, '#drawer')).includes(number), 'drawer shows the clicked order number');
    await step(() => page.locator('#closeDrawer').click());
    assert.ok(await page.locator('#drawer').isHidden());
    assert.ok(await row.evaluate((e) => e === document.activeElement));
  }
});

dashTest(pw, 'products', 'top product opens its own inventory with the mouse', async ({ page, step }) => {
  const row = page.locator('#pProdTop tr[data-prod]').first(), product = await row.getAttribute('data-pname');
  await step(() => row.click());
  await page.locator('#layers [data-l="inventory"].on').waitFor();
  assert.equal(await page.locator('#pq').inputValue(), product);
  assert.ok((await text(page, '#legend')).includes(product));
  assert.ok(await page.locator('#drawer').isHidden());
});

dashTest(pw, 'customers', 'whole page workflow reaches product inventory and returns to Dashboard', async ({ page, step }) => {
  await step(() => choosePeriod(page, 'ytd'));
  await step(() => page.locator('#pTopSpend tr[data-acct]').first().click());
  await page.locator('#drawer:not(.hide) #closeDrawer').waitFor();
  await step(() => page.keyboard.press('Escape'));
  await step(() => chooseDomain(page, 'products'));
  const row = page.locator('#pProdDemand tr[data-prod]').first(), product = await row.getAttribute('data-pname');
  await row.focus(); await step(() => page.keyboard.press('Space'));
  await page.locator('#layers [data-l="inventory"].on').waitFor();
  assert.ok(await page.locator('#dash').isHidden());
  assert.equal(await page.locator('#pq').inputValue(), product);
  assert.ok((await text(page, '#legend')).includes(product));
  await step(() => page.locator('#mode [data-m="products"]').click());
  assert.equal(await text(page, '#dTitle'), 'Year to date');
  assert.equal(await page.locator('#mode [aria-current="page"]').getAttribute('data-m'), 'products');
  assert.ok(await page.locator('#drawer').isHidden());
});

for (const viewport of [WIDE, NARROW]) dashTest(pw, 'orders', `${viewport.width}px layout scrolls every domain without page overflow`, async ({ page }) => {
  for (const domain of domains) {
    await chooseDomain(page, domain);
    if (domain === 'policies') await page.locator('#pPolReturn').waitFor();
    const got = await page.locator('#dash').evaluate((e) => {
      const grid = e.querySelector('#dGrid'), r = e.getBoundingClientRect();
      return { page: document.documentElement.scrollWidth <= innerWidth, dash: e.scrollWidth <= e.clientWidth + 1, columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length, panels: [...grid.querySelectorAll('.zone')].every((z) => z.getBoundingClientRect().left >= r.left - 1 && z.getBoundingClientRect().right <= r.right + 1) };
    });
    assert.ok(got.page && got.dash && got.panels, `${domain}: panels fit the viewport`);
    assert.equal(got.columns, viewport.width < 1250 ? 1 : domain === 'customers' ? 2 : 3);
    const last = page.locator('#dGrid .zone').last();
    await last.scrollIntoViewIfNeeded();
    assert.ok(await last.isVisible());
    assert.ok(await last.evaluate((panel) => {
      const bounds = panel.getBoundingClientRect(), scrollport = panel.closest('#dash').getBoundingClientRect();
      return bounds.top < scrollport.bottom && bounds.bottom > scrollport.top;
    }), `${domain}: last panel can be brought into view`);
  }
}, { viewport });
