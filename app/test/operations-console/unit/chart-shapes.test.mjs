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
import { readFileSync } from '../../support/source-view.mjs';
import { chartCorner, chartToken, COL_GAP, columnGap, columns, roundedColumn, topRounded } from '../../../public/operations-console/console-charts.js';
import { RING, circumference, donutBody, donutCard, donutSlices, sliceDash } from '../../../public/operations-console/console-donut.js';

const renderColumns = (list) => {
  const el = { clientWidth: 600, innerHTML: '' };
  columns(el, list, { unit: 'Orders' });
  return el.innerHTML;
};

test('columns round away from their shared baseline for positive and negative values', () => {
  assert.equal(topRounded(10, 20, 30, 40, 6), 'M10,60V26A6 6 0 0 1 16,20H34A6 6 0 0 1 40,26V60Z');
  assert.match(roundedColumn(10, 40, 30, -20, 6), /^M10,40V54A6 6 0 0 0 16,60H34A6 6 0 0 0 40,54V40Z$/);
  const html = renderColumns([{ label: 'Gain', long: 'Gain', n: 5 }, { label: 'Zero', long: 'Zero', n: 0 }, { label: 'Loss', long: 'Loss', n: -3 }]);
  assert.equal((html.match(/class="col" data-sign="positive"/g) || []).length, 1);
  assert.equal((html.match(/class="col" data-sign="negative"/g) || []).length, 1);
  assert.equal((html.match(/class="baseline"/g) || []).length, 1);
  assert.match(html, /Zero: 0/);
});

test('empty, one-column and zero-only charts retain axes, labels and keyboard summaries', () => {
  assert.match(renderColumns([]), /aria-label="Orders over time: none"/);
  const one = renderColumns([{ label: 'Now', long: 'Now', n: 7 }]);
  assert.equal((one.match(/class="col" data-sign="positive"/g) || []).length, 1);
  assert.match(one, /Now: 7/);
  const zero = renderColumns([{ label: 'Now', long: 'Now', n: 0 }]);
  assert.equal((zero.match(/class="col"/g) || []).length, 0);
  assert.match(zero, /Now: 0/);
});

test('chart geometry reads tokens and preserves a usable column at crowded widths', () => {
  assert.equal(chartCorner(null), 6);
  assert.equal(chartToken(null, '--chart-col-gap', COL_GAP), 2);
  assert.equal(columnGap(2, 4), 1);
  assert.equal(columnGap(12, 20), 10);
});

test('donuts omit zero and negative counts, keep one full slice and preserve every positive identifier', () => {
  const rows = [{ key: 'ready', n: 0 }, { key: 'sent', n: 7 }, { key: 'bad', n: -2 }];
  const slices = donutSlices(rows);
  assert.deepEqual(slices.map(({ key, n }) => [key, n]), [['sent', 7]]);
  assert.equal(slices[0].len, circumference(RING));
  assert.equal(sliceDash(slices[0], true).cap, 'butt');
  const body = donutBody({ id: 'orders', title: 'Orders by status', noun: 'orders', list: rows, color: () => 'var(--d1)', ring: RING });
  assert.match(body, /Orders by status: 7 in all\. sent 7, 100%/);
  assert.match(body, /id="dn-orders-key-sent" class="dn-key"/);
  assert.doesNotMatch(body, /ready|bad/);
});

test('a fixed donut gap cannot erase a small positive slice', () => {
  const slices = donutSlices([{ key: 'large', n: 1000 }, { key: 'small', n: 1 }]);
  assert.equal(slices.length, 2);
  assert.ok(slices[1].len > 0);
  assert.ok(sliceDash(slices[1], false).len > 0);
});

test('an empty donut is a localized sentence instead of an empty graphic', () => {
  assert.equal(donutBody({ id: 'orders', title: 'T', noun: 'orders', list: [], color: () => 'red', ring: RING }), '');
  const card = donutCard({ id: 'orders', title: 'Orders', noun: 'orders', list: [], color: () => 'red', ring: RING });
  assert.match(card, /No records in this range\./);
  assert.doesNotMatch(card, /<svg/);
});

test('chart and status presentation is token-driven and disables motion when requested', () => {
  const tokens = readFileSync(new URL('../../../public/shared/ui/tokens.css', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../../../public/operations-console/index.html', import.meta.url), 'utf8');
  for (const token of ['--chart-hbar', '--chart-col-gap', '--chart-line', '--chart-grid-weight', '--chart-ring', '--chart-ring-gap', '--chart-ring-cap']) assert.match(tokens, new RegExp(`${token.replace('--', '--')}:`), token);
  assert.match(page, /stroke-width:var\(--chart-grid-weight\)/);
  assert.match(page, /@media \(prefers-reduced-motion:reduce\)[^{]*\{[^}]*\.dn-seg\{transition:none\}/);
  assert.match(page, /animation:none/);
});
