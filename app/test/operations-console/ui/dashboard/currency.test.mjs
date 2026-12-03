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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPlaywright, UI, openSession, T0, WIDE, until } from '../../../../tools/browser-kit.mjs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const pw = await loadPlaywright();
const run = (name, scenario, fn, options = {}) =>
  test(`Dashboard currency: ${name}`, { skip: UI.skip(pw), timeout: 60000 }, async () => {
    const s = await openSession(pw, `currency-${scenario}-${name.replace(/\W/g, '-')}`, {
      path: `/?demo=1&demoCurrency=${scenario}#dashboard/orders`,
      time: T0,
      viewport: WIDE,
      ...options,
    });
    try {
      assert.ok(await until(s.page, '#app:not(.loading):not(.hide) #dGrid .dbody', 15000));
      await fn(s.page);
      assert.deepEqual(s.problems, []);
    } finally {
      await s.close();
    }
  });
run('mixed currencies and filtering', 'multi', async (page) => {
  const values = page.locator('#dTiles .kpi').nth(1).locator('.v'),
    averages = page.locator('#dTiles .kpi').nth(2).locator('.v');
  assert.equal(await values.innerText(), 'USD 522.70');
  assert.equal(await values.locator('> div').count(), 1);
  assert.equal(await averages.innerText(), 'USD 104.54');
  assert.equal(await page.locator('#dTiles .kpi').nth(1).locator('.v .currency-info').getAttribute('aria-label'), 'Converted to USD · Corporate currency');
  assert.match(await page.locator('#dTiles .kpi').nth(1).locator('.d').innerText(), /USD:/);
  const selects = page.locator('.scope-ctl select');
  await selects.nth(1).selectOption('DSC000000000001');
  await page.waitForFunction(() => !document.querySelector('#app').classList.contains('loading'));
  assert.doesNotMatch(await values.innerText(), /CAD|JPY/);
  assert.match(await values.innerText(), /USD 412.50/);
  assert.match(await page.locator('#dTiles .kpi').first().locator('.v').innerText(), /^3$/);
});
run('monetary exports preserve currency and original values', 'multi', async (page) => {
  await page.locator('#dTabs [data-t="products"]').click();
  assert.equal(await page.locator('[data-csv="pProdRev"]').innerText(), 'CSV · converted');
  assert.match(await page.locator('[data-csv="pProdRev"]').getAttribute('title'), /converted to USD/);
  const pending = page.waitForEvent('download');
  await page.locator('[data-csv="pProdRev"]').click();
  const download = await pending;
  try {
    const text = await readFile(await download.path(), 'utf8');
    assert.match(text, /currency/);
    assert.match(text, /USD/);
    assert.match(text, /conversion_basis/);
    assert.match(text, /Converted to USD; corporate currency; current Salesforce exchange rates/);
    assert.match(text, /522\.7/);
    assert.doesNotMatch(text, /EUR/);
  } finally {
    await download.delete();
  }
  assert.match(await page.locator('#pProdRev').innerText(), /USD 522\.70/);
  await page.locator('#pProdRev > .currency-breakdown > summary').click();
  const originalPending = page.waitForEvent('download');
  await page.locator('[data-csv="pProdRevOriginal"]').click();
  const originalDownload = await originalPending;
  try {
    const csv = await readFile(await originalDownload.path(), 'utf8');
    assert.match(csv, /EUR/);
    assert.match(csv, /125\.25/);
    assert.doesNotMatch(csv, /conversion_basis/);
  } finally { await originalDownload.delete(); }

});
run('USD single currency uses symbols in dashboard and chart values while exports retain USD', '', async (page) => {
  const value=page.locator('#dTiles .kpi').nth(1).locator('.v');
  assert.match(await value.innerText(), /^\$/);
  assert.doesNotMatch(await value.innerText(), /USD/);
  assert.equal(await page.locator('#dTiles .currency-conversion').count(), 0);
  await page.locator('#dTabs [data-t="products"]').click();
  assert.match(await page.locator('#pProdRev').innerText(), /\$[\d,]+\.\d{2}/);
  const pending=page.waitForEvent('download');
  await page.locator('[data-csv="pProdRev"]').click();
  const download=await pending;
  try {
    const csv=await readFile(await download.path(),'utf8');
    assert.match(csv,/currency/);
    assert.match(csv,/USD/);
    assert.doesNotMatch(csv,/\$/);
  } finally {await download.delete();}
});
run('GBP single currency has no USD fallback', 'single-gbp', async (page) => {
  assert.match(await page.locator('#dTiles .kpi').nth(1).innerText(), /£300\.00/);
  assert.doesNotMatch(await page.locator('#dTiles').innerText(), /USD/);
  assert.equal(await page.locator('#dTiles .currency-conversion').count(), 0);
  assert.match(await page.locator('#pBasket').innerText(), /£300\.00/);
  await page.goto(new URL('/?demo=1&demoCurrency=single-gbp',page.url()).href);
  await page.locator('#app:not(.loading):not(.hide) #kpis .kpi').first().waitFor();
  await page.locator('#range [data-v="today"]').click();
  await page.waitForFunction(()=>!document.querySelector('#app').classList.contains('loading'));
  assert.match(await page.locator('#kpis').innerText(),/£300\.00/);
  await page.locator('#stream tr[data-id="DEMO00000000100"]').first().click();
  await page.locator('#drawer #oBody').waitFor();
  assert.match(await page.locator('#oBody').innerText(),/£100\.00/);
  await page.locator('#oTabs [data-v="activity"]').click();
  await page.waitForFunction(()=>document.querySelector('#oBody')?.textContent.includes('Refunded'));
  assert.match(await page.locator('#oBody').innerText(),/£10\.00/);
  await page.goto(new URL('/?demo=1&demoCurrency=single-gbp#service/DACC00000000000',page.url()).href);
  await page.waitForFunction(()=>document.querySelector('#c360')?.textContent.includes('Returns'));
  assert.match(await page.locator('#c360').innerText(),/£100\.00/);
  assert.doesNotMatch(await page.locator('#c360').innerText(),/USD \d/);
});
run('multi enabled with EUR only', 'multi-one', async (page) => {
  assert.match(await page.locator('#dTiles .kpi').nth(1).innerText(), /USD 112\.50/);
  assert.doesNotMatch(await page.locator('#dTiles').innerText(), /CAD|JPY/);
});
run('unknown currency is excluded from money but counted', 'unknown', async (page) => {
  assert.equal(await page.locator('#dTiles .kpi').first().locator('.v').innerText(), '7');
  assert.match(await page.locator('#dTiles .kpi').nth(1).innerText(), /record currency is missing/);
  assert.doesNotMatch(await page.locator('#dTiles').innerText(), /ZZZ/);
});
run('limit does not expose incomplete money or an export', 'limit', async (page) => {
  assert.equal(await page.locator('#dTiles .kpi').first().locator('.v').innerText(), '5');
  assert.match(await page.locator('#pBasket').innerText(), /shorter date range/);
  assert.equal(await page.locator('[data-csv="pBasket"]').count(), 0);
});
run('empty orders have no invented average', 'empty', async (page) => {
  assert.equal(await page.locator('#dTiles .kpi').first().locator('.v').innerText(), '0');
  assert.equal(await page.locator('#dTiles .kpi').nth(2).locator('.v').innerText(), '—');
  assert.match(await page.locator('#dNotice').innerText(), /No orders/);
});
run(
  'settings discovery failure stays explicit and Refresh retries',
  'multi',
  async (page) => {
    assert.match(await page.locator('#dNotice').innerText(), /Org currency settings unavailable/);
    assert.match(await page.locator('#dTiles .kpi').nth(1).innerText(), /USD 522\.70/);
    await page.evaluate(() => {
      globalThis.currencyUnavailable = false;
    });
    await page.locator('#refresh').click();
    await page.waitForFunction(() => !document.querySelector('#app').classList.contains('loading'));
    assert.ok(await page.locator('#dNotice').isHidden());
  },
  {
    setup: async (page) => {
      await page.route('**/operations-console/console-demo.js', async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          body:
            (await response.text()) +
            `
globalThis.currencyUnavailable = true;
const originalCurrencyPayload = demoCurrencyPayload;
demoCurrencyPayload = async (...args) => {
  const data = await originalCurrencyPayload(...args);
  if (globalThis.currencyUnavailable) data.currency = {mode:'unknown',defaultCurrency:null};
  return data;
};`,
        });
      });
    },
  },
);
run('map and order drawer use the same record currencies', 'multi', async (page) => {
  await page.goto(new URL('/?demo=1&demoCurrency=multi', page.url()).href);
  await page.locator('#app:not(.loading):not(.hide) #kpis .kpi').first().waitFor();
  await page.locator('#range [data-v="today"]').click();
  await page.waitForFunction(() => !document.querySelector('#app').classList.contains('loading'));
  assert.match(await page.locator('#kpis').innerText(), /USD 522\.70/);
  await page.locator('#stream tr[data-id="DEMO00000000102"]').first().click();
  await page.locator('#drawer #oBody').waitFor();
  assert.match(await page.locator('#oBody').innerText(), /EUR 90\.00/);
  await page.locator('#oTabs [data-v="activity"]').click();
  await page.waitForFunction(() => document.querySelector('#oBody')?.textContent.includes('Refunded'));
  assert.match(await page.locator('#oBody').innerText(), /EUR 9\.00/);
});
run('account comparisons use currency-specific spend ranks and return rates', 'multi', async (page) => {
  await page.locator('#dTabs [data-t="customers"]').click();
  const account = page.locator('#pTopSpend > table').getByRole('button', {name:/^Open /}).first();
  await account.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#drawer')?.textContent.includes('Compared with other customers'));
  const text = await page.locator('#drawer').innerText();
  assert.match(text, /By spend · USD/);
  assert.match(text, /By spend · EUR/);
  assert.match(text, /EUR: .*% of spend/);
  assert.doesNotMatch(text, /NaN|Infinity|\[object Object\]/);
});
run('currency product buttons open records with Space', 'multi', async (page) => {
  await page.locator('#dTabs [data-t="products"]').click();
  const product = page.locator('#pProdRev > table').getByRole('button', {name:/^Open /}).first();
  await product.focus();
  await page.keyboard.press('Space');
  await page.locator('#mapwrap').waitFor({state:'visible'});
  assert.ok(await page.locator('#pq').inputValue());
  assert.equal(await page.locator('#layers [data-l="inventory"]').getAttribute('aria-pressed'), 'true');
});
run('embedded Service view retains order and line currencies', 'multi', async (page) => {
  await page.goto(new URL('/?demo=1&demoCurrency=multi#service/DACC00000000000', page.url()).href);
  await page.waitForFunction(() => document.querySelector('#c360')?.textContent.includes('Returns'));
  const text = await page.locator('#c360').innerText();
  assert.match(text, /USD 100\.00/);
  assert.match(text, /EUR 90\.00/);
  assert.match(text, /CAD/);
  assert.doesNotMatch(text, /NaN|Infinity|\[object Object\]/);
});
for (const theme of ['standard', 'slds-light', 'slds-dark'])
  run(
    `responsive ${theme}`,
    'multi',
    async (page) => {
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme === 'standard' ? null : theme);
      assert.match(await page.locator('#dTiles').innerText(), /USD 522/);
      assert.doesNotMatch(await page.locator('#dash').innerText(), /NaN|Infinity|undefined/);
      await page.screenshot({ path: join(tmpdir(), `om-w24930990-${theme}.png`), fullPage: true });
      await page.keyboard.press('Tab');
      assert.ok(await page.locator(':focus').count());
    },
    { theme, viewport: { width: 900, height: 900 } },
  );

run('conversion hint and original breakdown are keyboard accessible', 'multi', async (page) => {
  const card=page.locator('#dTiles .kpi').nth(1);
  const hint=card.locator('.v .currency-conversion');
  await hint.focus();
  assert.ok(await page.locator('#currencyConversionTip').isVisible());
  assert.match(await page.locator('#currencyConversionTip').innerText(), /current exchange rates/);
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#currencyConversionTip').isHidden());
  const breakdown=card.locator('.currency-breakdown');
  await breakdown.locator('summary').focus();
  await page.keyboard.press('Space');
  assert.match(await breakdown.innerText(), /EUR 90.00/);
  assert.match(await breakdown.innerText(), /USD 300.00/);
});
run('corporate-only filters do not claim conversion occurred', 'corporate-only', async (page) => {
  assert.equal(await page.locator('#dTiles .currency-conversion').count(),0);
  assert.equal(await page.locator('#dTiles .kpi').nth(1).locator('.v').innerText(),'USD 300.00');
  assert.equal(await page.locator('[data-csv="pBasket"]').innerText(), 'CSV');
  const selects=page.locator('.scope-ctl select');
  await selects.nth(1).selectOption('DSC000000000001');
  await page.waitForFunction(()=>!document.querySelector('#app').classList.contains('loading'));
  assert.equal(await page.locator('#dTiles .currency-conversion').count(),0);
  assert.equal(await page.locator('#dTiles .kpi').nth(1).locator('.v').innerText(),'USD 100.00');
});
run('non-USD corporate currency is used consistently', 'corporate-gbp', async (page) => {
  assert.equal(await page.locator('#dTiles .kpi').nth(1).locator('.v').innerText(),'GBP 418.16');
  assert.match(await page.locator('#dTiles .kpi').nth(1).locator('.v .currency-info').getAttribute('aria-label'),/Converted to GBP/);
  await page.locator('#dTabs [data-t="products"]').click();
  assert.match(await page.locator('#pProdRev').innerText(), /GBP 418.16/);
});
run('unavailable rates retain counts and withhold money and exports', 'rates-unavailable', async (page) => {
  assert.equal(await page.locator('#dTiles .kpi').first().locator('.v').innerText(),'5');
  assert.equal(await page.locator('#dTiles .kpi').nth(1).locator('.v').innerText(),'Currency unavailable');
  assert.equal(await page.locator('#dTiles .currency-conversion').count(),0);
  assert.equal(await page.locator('[data-csv="pBasket"]').count(),0);
});

run('conversion indication disappears when filters leave only corporate-currency records', 'conversion-filter', async (page) => {
  assert.ok(await page.locator('#dTiles .currency-conversion').count()>0);
  await page.locator('#dTiles .kpi').nth(1).locator('.v .currency-info').focus();
  assert.ok(await page.locator('#currencyConversionTip').isVisible());
  await page.locator('.scope-ctl select').nth(1).selectOption('DSC000000000001');
  await page.waitForFunction(()=>!document.querySelector('#app').classList.contains('loading'));
  assert.equal(await page.locator('#dTiles .currency-conversion').count(),0);
  assert.equal(await page.locator('#dTiles .kpi').nth(1).locator('.v').innerText(),'USD 300.00');
  assert.equal(await page.locator('[data-csv="pBasket"]').innerText(), 'CSV');
  assert.ok(await page.locator('#currencyConversionTip').isHidden());
});

run('map currency details are reachable by keyboard and pointer outside hover tooltips', 'multi', async (page) => {
  await page.goto(new URL('/?demo=1&demoCurrency=multi', page.url()).href);
  await page.locator('#app:not(.loading):not(.hide) #kpis .kpi').first().waitFor();
  await page.locator('#range [data-v="today"]').click();
  await page.waitForFunction(()=>!document.querySelector('#app').classList.contains('loading'));
  const legendRow = page.locator('#legend .row[data-state]').first();
  await legendRow.focus();
  await page.locator('#tip:not(.hide)').waitFor();
  assert.equal(await page.locator('#tip details, #tip button, #tip summary').count(), 0);
  assert.match(await page.locator('#tip').innerText(), /Converted/);
  const details = page.locator('#legend > .map-currency');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(':focus').innerText(), 'Map currency details');
  await page.keyboard.press('Enter');
  const hint = details.locator('.currency-conversion').first();
  await hint.focus();
  assert.ok(await page.locator('#currencyConversionTip').isVisible());
  assert.match(await page.locator('#currencyConversionTip').innerText(), /current exchange rates/);
  const original = details.locator('.currency-breakdown').first();
  await original.locator('> summary').click();
  assert.match(await original.innerText(), /EUR 90.00/);
  assert.match(await original.innerText(), /USD 300.00/);
});
run('corporate-only orders still indicate conversion of customer returns', 'converted-returns', async (page) => {
  assert.equal(await page.locator('#dTiles .kpi').nth(1).locator('.currency-conversion').count(), 0);
  await page.locator('#dTabs [data-t="customers"]').click();
  for (const id of ['pTopSpend','pTopOrders']) {
    assert.match(await page.locator('#'+id+' > table').innerText(), /USD 10.00/);
    assert.equal(await page.locator('#'+id+' > table > tbody > tr > td:nth-child(3) > .currency-info').count(), 0);
    assert.equal(await page.locator('#'+id+' > table > tbody > tr > td:nth-child(5) > .currency-info').count(), 1);
  }
});

run('map currency summary focus and expansion survive resize redraws', 'multi', async (page) => {
  await page.goto(new URL('/?demo=1&demoCurrency=multi', page.url()).href);
  await page.locator('#app:not(.loading):not(.hide) #kpis .kpi').first().waitFor();
  await page.locator('#range [data-v="today"]').click();
  await page.waitForFunction(()=>!document.querySelector('#app').classList.contains('loading'));
  const root = page.locator('#legend > .map-currency');
  const rootSummary = root.locator('> summary');
  await rootSummary.focus();
  await page.keyboard.press('Enter');
  let width = 1300;
  // Observe actual node replacement so the assertions cannot pass before a redraw occurs.
  const resizeFocusedSummary = async (summary) => {
    await summary.focus();
    const key = await summary.evaluate((node) => node.dataset.mapCurrencyFocus || node.dataset.currencyInfoKey);
    assert.ok(key);
    await page.evaluate(() => { globalThis.mapFocusBeforeResize = document.activeElement; });
    await page.setViewportSize({width, height:900});
    width -= 100;
    await page.waitForFunction(() => !globalThis.mapFocusBeforeResize.isConnected);
    await page.waitForFunction((value) => (document.activeElement?.dataset.mapCurrencyFocus || document.activeElement?.dataset.currencyInfoKey) === value, key);
    assert.equal(await root.getAttribute('open'), '');
  };
  await resizeFocusedSummary(rootSummary);
  const hint = root.locator('.currency-conversion').first();
  await hint.focus();
  await resizeFocusedSummary(hint);
  assert.ok(await page.locator('#currencyConversionTip').isVisible());
  const original = root.locator('.currency-breakdown').first();
  await original.locator('> summary').focus();
  await page.keyboard.press('Enter');
  await resizeFocusedSummary(original.locator('> summary'));
  assert.match(await original.innerText(), /EUR 90.00/);
  assert.match(await original.innerText(), /USD 300.00/);
});

run('converted KPI bubbles show an unclipped consistent hover and focus message', 'multi', async (page) => {
  assert.equal(await page.locator('details.currency-conversion').count(),0);
  const values = [
    page.locator('#dTiles .kpi').nth(1).locator('.v .currency-info'),
    page.locator('#dTiles .kpi').nth(2).locator('.v .currency-info'),
    page.locator('#dTiles .kpi').nth(3).locator('.s .currency-info'),
    page.locator('#dTiles .kpi').nth(4).locator('.v .currency-info'),
  ];
  const tooltip = page.locator('#currencyConversionTip');
  let message;
  for (const bubble of values) {
    assert.equal(await bubble.count(),1);
    const card = bubble.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " kpi ")]');
    const before = await card.boundingBox();
    await bubble.hover();
    assert.ok(await tooltip.isVisible());
    const text = await tooltip.innerText();
    assert.match(text,/current exchange rates/);
    if (message) assert.equal(text,message);
    message = text;
    await tooltip.hover();
    assert.ok(await tooltip.isVisible(),'the message remains available while hovered');
    assert.equal((await card.boundingBox()).height,before.height);
    const box = await tooltip.boundingBox();
    assert.ok(box.x>=0 && box.x+box.width<=900 && box.y>=0);
    assert.ok(await tooltip.evaluate(node=>node.parentElement===document.body),'tooltip escapes card clipping');
    await bubble.focus();
    assert.ok(await tooltip.isVisible());
    await page.keyboard.press('Escape');
    assert.ok(await tooltip.isHidden());
  }
},{viewport:{width:900,height:900}});

run('tables show conversion info beside every monetary amount without repeated currency headings', 'multi', async (page) => {
  await page.locator('#dTabs [data-t="customers"]').click();
  for (const id of ['pTopSpend', 'pTopOrders', 'pTopRet']) {
    const panel = page.locator('#' + id);
    assert.equal(await panel.locator('h3.dh').count(), 0);
    assert.equal(await panel.locator('> table > tbody > tr > td:first-child .currency-info').count(), 0);
    const moneyColumns = id === 'pTopRet' ? [3] : [3, 5];
    const cells = panel.locator(moneyColumns.map((column) => `:scope > table > tbody > tr > td:nth-child(${column})`).join(', '));
    assert.ok(await cells.count() > 0);
    for (const cell of await cells.all()) {
      assert.match(await cell.innerText(), /^USD [\d,.]+$/);
      const bubble = cell.locator('> .currency-info');
      assert.equal(await bubble.count(), 1);
      await bubble.hover();
      assert.match(await page.locator('#currencyConversionTip').innerText(), /Converted to USD/);
    }
    const breakdown = panel.locator(':scope > .currency-breakdown');
    await breakdown.locator('> summary').click();
    assert.ok(await breakdown.locator('table').count() > 0);
    assert.equal(await breakdown.locator('h3, .currency-info').count(), 0);
    assert.match(await breakdown.locator('table').first().innerText(), /Currency/i);
  }
});

run('return outcome original currencies share one header and preserve all refund rows', 'multi', async (page) => {
  await page.locator('#dTabs [data-t="returns"]').click();
  const panel = page.locator('#pRetOut');
  const details = panel.locator('> .currency-breakdown');
  await details.locator('> summary').click();
  assert.equal(await details.locator('table').count(), 1);
  assert.equal(await details.locator('thead').count(), 1);
  const currencies = await details.locator('tbody > tr > td:first-child').allTextContents();
  assert.deepEqual([...currencies].sort(), ['CAD', 'EUR', 'JPY', 'USD']);
  assert.equal(await panel.locator(':scope > table > thead').count(), 1);
  assert.equal(await details.locator('.currency-info').count(), 0);
  assert.match(await details.innerText(), /CAD 12.53/);
  assert.match(await details.innerText(), /EUR 9.00/);
  assert.match(await details.innerText(), /JPY 100/);
  assert.match(await details.innerText(), /USD 30.00/);
});

run('converted charts remain between their main table and original-currency breakdown', 'multi', async (page) => {
  for (const [tab, id] of [['customers', 'pTopSpend'], ['products', 'pProdRev'], ['payments', 'pMoney']]) {
    await page.locator(`#dTabs [data-t="${tab}"]`).click();
    const panel = page.locator('#' + id);
    const breakdown = panel.locator('> .currency-breakdown');
    await breakdown.locator('> summary').click();
    const chart = panel.locator('> div > .hb').locator('..');
    assert.equal(await chart.count(), 1);
    assert.ok(await chart.evaluate((node) => {
      const table = node.parentElement.querySelector(':scope > table');
      const details = node.parentElement.querySelector(':scope > .currency-breakdown');
      return !!(table.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !!(node.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING);
    }));
    assert.equal(await breakdown.locator('.hb').count(), 0);
    assert.match(await chart.innerText(), /USD/);
    assert.equal(await chart.locator('.val > .currency-info').count(), await chart.locator('.val').count());
    await chart.locator('.row').first().hover();
    assert.ok(await page.locator('#dtip').isVisible());
    await chart.locator('.val > .currency-info').first().hover();
    assert.ok(await page.locator('#currencyConversionTip').isVisible());
    assert.ok(await page.locator('#dtip').isHidden(), 'conversion help does not compete with the bar tooltip');
    await chart.locator('.val > .currency-info').first().focus();
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('#currencyConversionTip').isHidden());
  }
});


const currencyPanels = {
  orders: ['pBasket', 'pCancel'],
  customers: ['pCust', 'pTopSpend', 'pTopOrders', 'pTopRet'],
  products: ['pProdSum', 'pProdTop', 'pProdRev', 'pProdFamily'],
  payments: ['pMoney', 'pUnpaid', 'pUnrefunded'],
  returns: ['pRetOut'],
};
for (const scenario of ['multi', 'corporate-gbp', 'corporate-only']) {
  run('all dashboard currency accordions expand and collapse independently with mouse and keyboard: ' + scenario, scenario, async (page) => {
    const code = scenario === 'corporate-gbp' ? 'GBP' : 'USD';
    const converted = scenario !== 'corporate-only';
    const cards = page.locator('#dTiles > .kpi');
    for (const index of [1, 2, 3, 4]) {
      const details = cards.nth(index).locator('.currency-breakdown');
      assert.equal(await details.getAttribute('open'), null);
      const values = details.locator('> div');
      assert.ok(await values.count() > 0);
      assert.ok(await values.first().isHidden());
      await details.locator('> summary').click();
      assert.ok(await values.first().isVisible());
      await details.locator('> summary').click();
      assert.ok(await values.first().isHidden());
      await details.locator('> summary').focus();
      await page.keyboard.press('Enter');
      assert.ok(await values.first().isVisible());
      await page.keyboard.press('Space');
      assert.ok(await values.first().isHidden());
    }
    for (const [tab, ids] of Object.entries(currencyPanels)) {
      await page.locator(`#dTabs [data-t="${tab}"]`).click();
      for (const id of ids) {
        const panel = page.locator('#' + id);
        const details = panel.locator('> .currency-breakdown');
        const summary = details.locator('> summary');
        const contents = details.locator('table, .empty').first();
        assert.equal(await details.getAttribute('open'), null, id);
        assert.ok(await contents.isHidden(), id);
        assert.ok(!(await panel.locator('> table > thead > tr > th').allTextContents()).includes('Currency'), id);
        const main = await panel.locator('> table').allInnerTexts();
        await summary.click();
        assert.ok(await contents.isVisible(), id);
        assert.ok(await panel.locator('> .currency-breakdown[open]').count() === 1, id);
        assert.equal(await details.locator('.currency-info').count(), 0, id);
        assert.ok(await details.locator('thead').count() <= 1, id);
        if (await details.locator('tbody tr').count()) {
          assert.equal(await details.locator('thead > tr > th').first().innerText(), 'CURRENCY', id);
          assert.equal(await details.locator('[data-csv="' + id + 'Original"]').count(), 1, id);
          const codes = await details.locator('tbody tr > td:first-child').allTextContents();
          assert.ok(codes.every((value) => /^[A-Z]{3}$/.test(value)), id);
          if (converted && id !== 'pCancel') assert.ok(codes.some((value) => value !== code), id);
        }
        assert.deepEqual(await panel.locator('> table').allInnerTexts(), main, id);
        await summary.click();
        assert.ok(await contents.isHidden(), id);
        await summary.focus();
        await page.keyboard.press('Enter');
        assert.ok(await contents.isVisible(), id);
        await page.keyboard.press('Space');
        assert.ok(await contents.isHidden(), id);
        assert.equal(await page.locator(':focus').evaluate((node) => node.tagName), 'SUMMARY');
      }
      if (ids.length > 1) {
        const first = page.locator('#' + ids[0] + ' > .currency-breakdown');
        const second = page.locator('#' + ids[1] + ' > .currency-breakdown');
        await first.locator('> summary').click();
        await second.locator('> summary').click();
        assert.equal(await first.getAttribute('open'), '');
        await first.locator('> summary').click();
        assert.equal(await second.getAttribute('open'), '');
        await second.locator('> summary').click();
      }
      assert.equal(await page.locator('#dGrid .currency-breakdown[open]').count(), 0);
    }
    for (const tab of ['fulfillment', 'service', 'policies']) {
      await page.locator(`#dTabs [data-t="${tab}"]`).click();
      assert.equal(await page.locator('#dGrid .currency-info, #dGrid .currency-breakdown').count(), 0);
    }
  });
}
run('converted balance tables retain original currencies through repeated expand and collapse', 'conversion-balances', async (page) => {
  await page.locator('#dTabs [data-t="payments"]').click();
  for (const id of ['pUnpaid', 'pUnrefunded']) {
    const panel = page.locator('#' + id);
    assert.ok(await panel.locator('> table .currency-info').count() > 0);
    assert.equal(await panel.locator('> .note > .currency-info').count(), 1);
    const details = panel.locator('> .currency-breakdown');
    for (let index = 0; index < 2; index++) {
      await details.locator('> summary').click();
      assert.ok(await details.locator('table').isVisible());
      if (id === 'pUnpaid') assert.match(await details.innerText(), /EUR/);
      assert.match(await details.innerText(), /CAD/);
      assert.equal(await details.locator('thead').count(), 1);
      await details.locator('> summary').click();
      assert.ok(await details.locator('table').isHidden());
    }
  }
});
for (const scenario of ['', 'single-gbp']) {
  run('single-currency dashboard has no conversion controls across every tab: ' + (scenario || 'USD'), scenario, async (page) => {
    for (const tab of [...Object.keys(currencyPanels), 'fulfillment', 'service', 'policies']) {
      await page.locator(`#dTabs [data-t="${tab}"]`).click();
      assert.equal(await page.locator('#dash .currency-info, #dash .currency-breakdown').count(), 0);
      assert.equal(await page.getByRole('button', { name: 'CSV · converted', exact: true }).count(), 0);
      assert.match(await page.locator('#dTiles .kpi').nth(1).locator('.v').innerText(), scenario ? /^£/ : /^\$/);
    }
  });
}

run('final converted totals and CSV use correct cent rounding', 'rounding-precision', async (page) => {
  assert.equal(await page.locator('#dTiles .kpi').nth(1).locator('.v').innerText(),'GBP 25.08');
  assert.equal(await page.locator('#dTiles .kpi').nth(2).locator('.v').innerText(),'GBP 8.36');
  await page.locator('#dTabs [data-t="products"]').click();
  assert.match(await page.locator('#pProdRev > table').innerText(),/GBP 25.08/);
  const pending=page.waitForEvent('download');
  await page.locator('[data-csv="pProdRev"]').click();
  const download=await pending;
  try { assert.match(await readFile(await download.path(),'utf8'),/25.08/); } finally {await download.delete();}
});
run('unused failed refunds and null line fields do not hide valid report values', 'metric-validation', async (page) => {
  await page.locator('#dTabs [data-t="products"]').click();
  assert.match(await page.locator('#pProdRev > table').innerText(),/USD 300.00/);
  assert.equal(await page.locator('[data-csv="pProdRev"]').count(),1);
  await page.locator('#dTabs [data-t="returns"]').click();
  assert.match(await page.locator('#pRetOut > table').innerText(),/USD 30.00/);
});
run('the converted top account remains present in the original currency breakdown and export', 'ranking-breakdown', async (page) => {
  await page.locator('#dTabs [data-t="customers"]').click();
  const panel=page.locator('#pTopSpend');
  assert.match(await panel.locator('> table > tbody > tr').first().innerText(),/Combined account/);
  assert.match(await panel.locator('> table > tbody > tr').first().innerText(),/GBP 200.00/);
  const details=panel.locator('> .currency-breakdown');
  await details.locator('> summary').click();
  const rows=details.locator('tbody > tr').filter({hasText:'Combined account'});
  assert.equal(await rows.count(),2);
  assert.match(await rows.allInnerTexts().then(text=>text.join(' ')),/EUR 100.00/);
  assert.match(await rows.allInnerTexts().then(text=>text.join(' ')),/USD 100.00/);
  const pending=page.waitForEvent('download');
  await page.locator('[data-csv="pTopSpendOriginal"]').click();
  const download=await pending;
  try { assert.match(await readFile(await download.path(),'utf8'),/Combined account/); } finally {await download.delete();}
  await details.locator('> summary').click();
  assert.ok(await details.locator('table').isHidden());
});
run('rate outages preserve shopper counts while withholding converted monetary fields', 'rates-unavailable', async (page) => {
  await page.locator('#dTabs [data-t="customers"]').click();
  const panel=page.locator('#pTopOrders');
  assert.match(await panel.innerText(),/Order counts remain available/);
  assert.match(await panel.locator('> table > tbody').innerText(),/Avery Chen/);
  assert.equal(await panel.locator('> table > tbody > tr').first().locator('td').nth(1).innerText(),'5');
  assert.equal(await panel.locator('> table .currency-info').count(),0);
  assert.equal(await page.locator('[data-csv="pTopOrders"]').count(),0);
  assert.equal(await page.locator('#dTiles .kpi').nth(1).locator('.v').innerText(),'Currency unavailable');
});
for(const scenario of ['zero-comparison','converted-comparison']) {
  run('conversion hints attach only to visible current or comparison amounts: '+scenario,scenario,async(page)=>{
    for(const index of [1,2]) {
      const card=page.locator('#dTiles .kpi').nth(index);
      assert.equal(await card.locator('.v .currency-info').count(),0);
      assert.equal(await card.locator('.d .currency-info').count(),scenario==='zero-comparison'?0:1);
      if(scenario==='zero-comparison') assert.match(await card.locator('.d').innerText(),/No comparison available/);
      else {
        await card.locator('.d .currency-info').focus();
        assert.ok(await page.locator('#currencyConversionTip').isVisible());
        await page.keyboard.press('Escape');
        assert.ok(await page.locator('#currencyConversionTip').isHidden());
      }
    }
  });
}

run('pooled unrecognized cities show the same exact converted total as overall KPIs', 'geographic-precision', async (page) => {
  await page.goto(new URL('/?demo=1&demoCurrency=geographic-precision',page.url()).href);
  await page.locator('#app:not(.loading):not(.hide) #kpis .kpi').first().waitFor();
  await page.locator('#layers [data-l="customers"]').click();
  const city=page.locator('#legend .row[data-city]').first();
  await city.focus();
  await page.locator('#tip:not(.hide)').waitFor();
  assert.match(await page.locator('#tip').innerText(),/Other cities/);
  assert.match(await page.locator('#tip').innerText(),/GBP 25.03/);
  assert.doesNotMatch(await page.locator('#tip').innerText(),/GBP 25.02/);
  assert.match(await page.locator('#kpis').innerText(),/GBP 25.03/);
  await page.locator('#refresh').click();
  await page.waitForFunction(()=>!document.querySelector('#app').classList.contains('loading'));
  await page.locator('#legend .row[data-city]').first().focus();
  assert.match(await page.locator('#tip').innerText(),/GBP 25.03/);
});
run('unavailable captured and refunded amounts never appear as zero percentages', 'payment-unavailable', async (page) => {
  await page.locator('#dTabs [data-t="payments"]').click();
  const table=page.locator('#pMoney > table');
  assert.match(await table.innerText(),/USD 100.00/);
  for(const stage of ['Captured','Refunded']) {
    const row=table.locator('tbody > tr').filter({hasText:stage});
    assert.equal(await row.locator('td').nth(2).innerText(),'—');
    assert.equal(await row.locator('td').nth(3).innerText(),'');
    assert.doesNotMatch(await row.innerText(),/0.0%/);
  }
  assert.equal(await page.locator('[data-csv="pMoney"]').count(),0);
  const details=page.locator('#pMoney > .currency-breakdown');
  await details.locator('> summary').click();
  assert.match(await details.locator('table').innerText(),/EUR/);
  await details.locator('> summary').click();
  assert.ok(await details.locator('table').isHidden());
});
