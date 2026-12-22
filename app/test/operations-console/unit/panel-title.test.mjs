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
import { setLanguage, msg } from '../../../public/operations-console/console-i18n.js';
import { panel, askStore } from '../../../public/operations-console/console-panels.js';
const id = 'testPanelTitle';
afterEach(async () => { delete askStore[id]; await setLanguage(); });
const plain = (title) => { panel(id, title, 'OrderSummary', ''); return askStore[id].panel; };
function* strings(alphabet, remaining, prefix = '') {
  yield prefix;
  if (remaining) for (const c of alphabet) yield* strings(alphabet, remaining - 1, prefix + c);
}
test('agent panel titles preserve markup stripping, malformed text and literal entities', () => {
  for (const text of strings(['a', '<', '>', '\n'], 6)) {
    assert.equal(plain(text), text.replace(/<[^>]*>/g, ''), JSON.stringify(text));
  }
  for (const text of ['Sales <span class="muted">by channel</span>', 'é 😀 &amp; <b>total</b>', null, undefined, 123]) {
    assert.equal(plain(text), String(text).replace(/<[^>]*>/g, ''));
  }
});
test('agent panel titles handle long unmatched brackets without regex backtracking', () => {
  const unmatched = '<'.repeat(200000);
  assert.equal(plain(unmatched), unmatched);
  assert.equal(plain('before' + unmatched + '>after'), 'beforeafter');
  assert.equal(plain('<b>Revenue</b> ' + unmatched), 'Revenue ' + unmatched);
});

test('Agentforce panel source descriptors stay English while their screen captions are localized', async () => {
  for (const language of ['en', 'es', 'fr']) {
    await setLanguage({ language });
    const caption = msg('dash-view.authorized_captured_invoiced_refunded');
    const html = panel(id, msg('dash-view.money_flow'), caption, '');
    assert.ok(html.includes(caption));
    assert.equal(JSON.parse(JSON.stringify(askStore[id])).object, 'Authorized → captured → invoiced → refunded');
  }
});

test('CSV controls keep their stable identifier and accessible label while V4 can show an icon', () => {
  const html = panel(id, 'Orders', 'OrderSummary', '', { cols: ['id'], rows: [['001']] });
  assert.match(html, /data-csv="testPanelTitle"/);
  assert.match(html, /class="dl-ic"[^>]*aria-hidden="true"/);
  assert.match(html, /<span class="dl-t">CSV<\/span>/);
  assert.match(html, /title="Download this panel as CSV"/);
});
