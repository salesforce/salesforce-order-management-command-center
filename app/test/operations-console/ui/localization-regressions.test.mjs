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
import { loadPlaywright } from '../../../tools/browser-kit.mjs';
import { serviceTest, sample, queueFixture } from './service-console/service-kit.mjs';
import { limitsTest, apply } from './limits/limits-kit.mjs';
const pw = await loadPlaywright();
for (const lang of ['fr', 'es']) {
  serviceTest(pw, `${lang} orphan case opens a Case record`, async ({ page, step }) => {
    const d = await sample(page, 'demoService', '90d');
    const bare = { ...d.items.find((x) => x.kind === 'case'), key: 'bare-case', account: null, order: null };
    await queueFixture(page, { value: { ...d, items: [bare] } });
    await step(() => page.locator('#queue [data-q]').click());
    assert.equal(await page.locator('#drawer .hd .muted').textContent(), lang === 'fr' ? 'Requête' : 'Caso');
    const record = await sample(page, 'demoRecord', 'Case', bare.id);
    assert.equal(await page.locator('#drawer .hd b').textContent(), record.record.CaseNumber);
    assert.ok(await page.locator('#c360 .chd').isHidden());
  }, { path: `/?demo=1&lang=${lang}#service` });
}
for (const locale of ['fr-FR', 'es-ES', 'ar-EG']) {
  limitsTest(pw, `${locale} odometer separates grouping from rolling digits`, async ({ page, data }) => {
    for (const used of [123456, 123457, 1234567]) {
      const d = structuredClone(data);
      d.org.data.DailyApiRequests = { Max: 2000000, Remaining: 2000000 - used };
      await apply(page, { data: d });
      const actual = await page.locator('#lOdo').evaluate((el) => ({
        digits: [...el.querySelectorAll('.oc')].map((c) => Number(c.style.transform.match(/-([\d.]+)%/)[1]) / 10),
        groups: [...el.querySelectorAll('.odsep')].map((c) => c.textContent),
        wheels: [...el.querySelectorAll('.oc')].map((c) => [...c.children].map((i) => i.textContent)),
      }));
      assert.deepEqual(actual.digits, Array.from(String(used), Number));
      // The browser owns its grouping and numeral glyphs, independently of Node's ICU data.
      const expected = await page.evaluate(({ locale, used }) => {
        const formatter = new Intl.NumberFormat(locale);
        const digitFormatter = new Intl.NumberFormat(locale, { useGrouping: false });
        return {
          locale: formatter.resolvedOptions().locale,
          groups: formatter.formatToParts(used).filter((p) => p.type === 'group').map((p) => p.value),
          wheel: Array.from({ length: 10 }, (_, i) => digitFormatter.format(i)),
        };
      }, { locale, used });
      assert.equal(expected.locale, locale);
      assert.deepEqual(actual.groups, expected.groups);
      for (const digits of actual.wheels) assert.deepEqual(digits, expected.wheel);
    }
  }, { path: `/?demo=1&lang=${locale}#limits` });
}
