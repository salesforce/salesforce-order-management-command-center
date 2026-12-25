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
import { readFileSync, readdirSync } from 'node:fs';
import { CORE_STANDARD_LANGUAGE_PACKS, createI18n, toTag } from '../../../public/shared/ui/i18n.js';
import { preferences, setLanguage, language, locale, msg, htmlMsg, localized, richMsg, trustedHtml, english, agentText, agentPrompts, localizedContext } from '../../../public/operations-console/console-i18n.js';
import en from '../../../public/operations-console/i18n-en.js';
import es from '../../../public/operations-console/i18n-es.js';
import fr from '../../../public/operations-console/i18n-fr.js';
import { RANGE_LABEL } from '../../../public/operations-console/console-labels.js';
import { num, money, ago } from '../../../public/operations-console/console-kit.js';
import { S } from '../../../public/operations-console/console-state.js';
import { conversionHint, currencyTable, currencyCsv, reportCellText } from '../../../public/operations-console/console-currency.js';
import { TARGETS } from '../../../tools/i18n-sync.mjs';
import { bundleModule } from '../../../tools/operations-console/build-artifact.mjs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { legacyModule } from '../../../public/source-layout.js';
import { rig, tick } from '../../support/load-harness.mjs';

const packs = Object.fromEntries(await Promise.all(Object.keys(TARGETS).map(async (lang) => [lang,
  (await import(`../../../public/operations-console/i18n-${lang}.js`)).default])));

afterEach(async () => { await setLanguage(); S.currency = null; });
const params = (s) => new URLSearchParams(s);
test('Language selection matches Service Console; a separate locale URL override is ignored', () => {
  assert.equal(msg('missing.key'), 'missing.key');
  const user = { language: 'es', locale: 'es_MX' };
  assert.deepEqual(preferences(params(''), user, 'en-US'), { language: 'es', locale: 'es_MX' });
  assert.deepEqual(preferences(params('lang=fr'), user, 'en-US'), { language: 'fr' });
  assert.deepEqual(preferences(params('lang=en&locale=fr_CA'), user), { language: 'en' });
  assert.deepEqual(preferences(params('locale=fr-CA'), user), { language: 'es', locale: 'es_MX' });
  assert.deepEqual(preferences(params('locale=%25%25'), user), { language: 'es', locale: 'es_MX' });
  assert.deepEqual(preferences(params(''), null, 'fr-CA'), { language: 'fr-CA' });
  assert.equal(toTag('de_DE_EURO'), 'de-DE');
});
test('regional packs, locale changes, English fallback and lazy labels survive language changes', async () => {
  await setLanguage({ language: 'fr_CA', locale: 'fr_CA' });
  assert.equal(language(), 'fr'); assert.equal(locale(), 'fr-CA');
  assert.equal(RANGE_LABEL['7d'], fr['labels.last7']);
  assert.equal(num(1234.5), new Intl.NumberFormat('fr-CA').format(1234.5));
  S.currency = { mode: 'single', defaultCurrency: 'USD' };
  assert.equal(money(1234.5), new Intl.NumberFormat('fr-CA', { style: 'currency', currency: 'USD', currencyDisplay: 'symbol' }).format(1234.5).replace(/[\u00a0\u202f]/g, ' '));
  S.currency = null;
  assert.equal(money(1234.5), msg('currency.currency_unavailable'));
  assert.match(money({ status: 'complete', groups: [], excludedCount: 2 }), /2/);
  assert.match(ago(new Date(Date.now() - 120000)), /2/);
  assert.equal(english(() => RANGE_LABEL['7d']), 'last 7 days');
  assert.equal(language(), 'fr');
  await setLanguage({ language: 'ja', locale: 'ja_JP' });
  assert.equal(language(), 'ja'); assert.equal(locale(), 'ja-JP');
  assert.notEqual(RANGE_LABEL['7d'], 'last 7 days');
  await setLanguage({ language: 'zh-Hant-TW', locale: 'zh-Hant-TW' });
  assert.equal(language(), 'zh-TW'); assert.equal(locale(), 'zh-Hant-TW');
});
test('shared engine isolates applications, supports plurals, failed imports and rich DOM sentences', async () => {
  const a = createI18n({ sentence: 'Hello {name}', count: { one: '{n} item', other: '{n} items' } }, { es: async () => { throw new Error('offline'); } }, () => {});
  await a.setLanguage({ language: 'es', locale: 'es-MX' });
  assert.equal(a.language(), 'en'); assert.equal(a.locale(), 'es-MX');
  assert.equal(a.t('count', { n: 2 }), '2 items');
  const node = {}; assert.deepEqual(a.t('sentence', { name: node }), ['Hello ', node]);
  assert.equal(a.t('missing'), 'missing');
  const independent = createI18n(en, { es: async () => ({ default: es }) }, () => {});
  await independent.setLanguage({ language: 'es' }); await setLanguage({ language: 'fr' });
  assert.equal(independent.language(), 'es'); assert.equal(language(), 'fr');
  const labels = localized({ window: { name: '@i18n:common.cases' }, id: 'Cases' });
  assert.equal(labels.id, 'Cases');
  assert.equal(labels.window, labels.window, 'label dictionaries preserve object identity');
  assert.equal(labels.window.name, msg('common.cases'));
});
test('translated HTML escapes values while explicit generated fragments retain interactive controls', async () => {
  await setLanguage({ language: 'fr' });
  assert.equal(htmlMsg('currency.open', { v1: '<img src=x onerror=alert(1)>' }).includes('<img'), false);
  const result = richMsg('currency.open_balance_orders', { v0: '<script>', v1: trustedHtml('<button>?</button>'), v2: '1' });
  assert.match(result, /&lt;script&gt;<button>\?<\/button>/);
  assert.doesNotMatch(result, /<script>/);
  const hint = conversionHint({ status: 'complete', converted: true, reportingCurrency: 'USD' });
  assert.ok(hint);
  assert.ok(currencyTable({ status: 'complete', sections: [] }));
});
test('every registered pack has every English label key', () => {
  assert.deepEqual(Object.keys(TARGETS), CORE_STANDARD_LANGUAGE_PACKS);
  for (const pack of Object.values(packs)) {
    assert.deepEqual(Object.keys(pack).sort(), Object.keys(en).sort());
  }
});

test('source keys and static DOM labels exist in English', () => {
  const dir = new URL('../../../public/operations-console/', import.meta.url);
  for (const file of readdirSync(dir).filter((name) => /^(console-.*\.js|index\.html)$/.test(name))) {
    const source = readFileSync(new URL(file, dir), 'utf8');
    for (const match of source.matchAll(/(?:msg|htmlMsg|richMsg)\(["']([^"']+)["']/g)) {
      if (match[1].endsWith('.')) continue;
      assert.ok(Object.hasOwn(en, match[1]), file + ': ' + match[1]);
    }
    for (const match of source.matchAll(/@i18n:([\w.-]+)/g)) assert.ok(Object.hasOwn(en, match[1]), file + ': ' + match[1]);
    for (const match of source.matchAll(/data-i18n="([^"]+)"/g)) assert.ok(Object.hasOwn(en, match[1]), match[1]);
  }
});
test('Agentforce controls and per-view suggestions follow the selected language', async () => {
  await setLanguage({ language: 'fr' }); assert.equal(agentText().close, msg('agent.panel.close'));
  assert.ok(agentPrompts('dashboard')[0]);
  await setLanguage({ language: 'es' }); assert.equal(agentText().close, msg('agent.panel.close'));
  assert.ok(agentPrompts('limits')[0]);
});
test('artifact default imports and dictionary exports execute in its strict module loader', async () => {
  const pack = bundleModule('pack.js', 'export default { greeting: "Bonjour" };');
  const consumer = bundleModule('use.js', "import pack from './pack.js';\nexport const greeting = pack.greeting;");
  assert.deepEqual(pack.exports, ['default']); assert.deepEqual(consumer.imports, [['pack.js', ['default']]]);
  const factories = {}, cache = {};
  const context = vm.createContext({ __omcDef: (name, factory) => { factories[name] = factory; }, __omcImport: (name) => cache[name] ||= factories[name]() });
  vm.runInContext(pack.code + '\n' + consumer.code, context);
  assert.equal((await factories['use.js']()).greeting, 'Bonjour');
  assert.throws(() => bundleModule('bad.js', 'export default function () {}'), /unsupported/);
});

test('static HTML fallbacks match their packs and never replace nested controls', () => {
 const source = readFileSync(new URL('../../../public/operations-console/index.html', import.meta.url), 'utf8');
 const decode = (text) => text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
 for (const m of source.matchAll(/<([a-z][\w-]*)\b([^>]* data-i18n="([^"]+)"[^>]*)>([\s\S]*?)<\/\1>/g)) {
   assert.doesNotMatch(m[4], /</, m[3]);
   assert.equal(decode(m[4].trim()).replace(/\s+/g, ' '), String(en[m[3]]).replace(/\s+/g, ' '), m[3]);
 }
 const dir = new URL('../../../public/operations-console/', import.meta.url);
 const apiText = new Set(['Fulfilled','Cancelled','Canceled','Created','Account','Case','Cases','SKU','CSV']);
 for (const file of readdirSync(dir).filter((name) => /^console-.*\.js$/.test(name) && name !== 'console-demo.js' && name !== 'console-i18n.js')) {
   const code = readFileSync(new URL(file, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
   for (const m of code.matchAll(/>[ \t]*([A-Za-z][A-Za-z ,.:;!?–-]*)[ \t]*<\//g)) assert.ok(apiText.has(m[1].trim()), file + ': move UI text into its language pack: ' + m[1]);
   assert.doesNotMatch(code, /\.toLocale(?:Date|Time)?String\((?:undefined|\))/, file + ': pass locale()');
 }
});

test('payment report labels and rates localize without changing record names or CSV contracts', async () => {
  const report = { status: 'complete', reportingCurrency: 'USD', sections: [{ currency: 'USD', columns: [{ key: 'name', label: 'Stage' }, { key: 'count', label: 'Records' }, { key: 'value', label: 'Amount', money: true }, { key: 'rate', label: 'Rate' }], rows: [{ name: 'Captured', count: 1234, value: '15.00', rate: '100.0% of authorized' }] }] };
  const csv = currencyCsv(report);
  await setLanguage({ language: 'fr', locale: 'fr-FR' });
  const markup = currencyTable(report);
  assert.ok(markup);
  assert.equal(reportCellText('Captured', { key: 'name' }), 'Captured', 'a record name is not a payment stage');
  assert.deepEqual(currencyCsv(report), csv, 'raw names, rates, numbers and column keys stay stable');
  await setLanguage({ language: 'es' });
  assert.ok(currencyTable(report));
  assert.ok(reportCellText('10.0% of captured', { key: 'rate' }));
});

test('translation-source records are current and static-site pack facades retain default exports', () => {
  const output = execFileSync(process.execPath, [fileURLToPath(new URL('../../../tools/i18n-sync.mjs', import.meta.url)), '--app', 'operations-console'], { encoding: 'utf8' });
  assert.equal(JSON.parse(output).todo, 0);
  for (const lang of ['en', ...Object.keys(TARGETS)]) {
    assert.match(legacyModule('command-i18n-' + lang + '.js'), /export \{ default \} from/);
  }
});
test('a failed first load presents a translated banner and retains the supplied error', async () => {
  await setLanguage({ language: 'fr' });
  const { load, fail, log } = rig();
  const pending = load(); await tick(); fail(0, new Error('Synthetic outage')); await pending;
  assert.ok(log.banners[0].head);
  assert.equal(log.banners[0].text, 'Synthetic outage');
});

test('Agentforce shows translated context labels while facts and route fields remain English', async () => {
  await setLanguage({ language: 'fr' });
  const context = localizedContext(() => ({ view: 'dashboard', label: msg('page.the_dashboard'), facts: [msg('page.the_dashboard')], fields: { period: 'mtd' } }));
  assert.ok(context.label);
  assert.ok(context.who);
  assert.equal(localizedContext(() => ({ view: 'service' })).who, '');
  assert.deepEqual(context.facts, ['the dashboard']);
  assert.deepEqual(context.fields, { period: 'mtd' });
  assert.equal(language(), 'fr');
});
