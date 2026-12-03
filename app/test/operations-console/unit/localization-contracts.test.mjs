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
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../../../public/operations-console/console-i18n.js';
import { odoParts, odoDigits } from '../../../public/operations-console/console-limits.js';
import { currencyCsv } from '../../../public/operations-console/console-currency.js';

afterEach(() => setLanguage());
test('odometer preserves locale grouping and numeric wheel positions', async () => {
  for (const locale of ['en-US', 'fr-FR', 'es-ES', 'ar-EG']) {
    await setLanguage({ language: 'en', locale });
    const parts = odoParts(1234567);
    assert.equal(parts.map((p) => p.value).join(''), new Intl.NumberFormat(locale).format(1234567));
    assert.deepEqual(parts.filter((p) => p.type === 'digit').map((p) => p.digit), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(parts.filter((p) => p.type === 'group').length, 2);
    assert.deepEqual(odoDigits(1234567), Array.from(new Intl.NumberFormat(locale).format(1234567)));
  }
});
test('converted and original CSV conversion metadata is independent of display language', async () => {
  const sections = [{ currency: 'USD', columns: [{ key: 'value', money: true }], rows: [{ value: 125 }] }];
  const original = { status: 'complete', sections };
  const report = { ...original, converted: true, reportingCurrency: 'USD', original };
  for (const language of ['en', 'fr', 'es']) {
    await setLanguage({ language });
    assert.deepEqual(currencyCsv(report), {
      cols: ['currency', 'value', 'conversion_basis'],
      rows: [['USD', 125, 'Converted to USD; corporate currency; current Salesforce exchange rates']],
    });
    assert.equal(currencyCsv({ ...report, converted: false }).rows[0].at(-1), 'Original amounts; no currency conversion');
  }
});
