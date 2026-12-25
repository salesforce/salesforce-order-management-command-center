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
// OM Service Console's language engine (service/i18n.js): keys, placeholders, plurals, sentences with nodes in them, the fallback
// to English, Salesforce's locale keys, and the read that says which language the signed-in user has (csMe in om-core.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { t, setLanguage, language, locale, toTag, packFor, LANGUAGES } from "../../../public/service-center/i18n.js";
import { CORE_STANDARD_LANGUAGE_PACKS } from "../../../public/shared/ui/i18n.js";
import { TARGETS } from "../../../tools/i18n-sync.mjs";
import en from "../../../public/service-center/i18n-en.js";
import { fakeOrg } from "../../support/fake-org.mjs";

const packs = { en, ...Object.fromEntries(await Promise.all(Object.keys(TARGETS).map(async (lang) => [lang,
  (await import(`../../../public/service-center/i18n-${lang}.js`)).default]))) };
// What a pack says for a key, or English when it doesn't have it.
const said = (l, key) => (Object.hasOwn(packs[l], key) ? packs[l][key] : en[key]);

test('English by default, and a key nothing has comes back as itself', async () => {
  await setLanguage();
  assert.equal(language(), 'en');
  assert.equal(locale(), undefined, 'the browser’s own locale until a user’s is known');
  assert.equal(t('common.close'), 'Close');
  assert.equal(t('no.such.key'), 'no.such.key');
});

test('placeholders: strings as they are, numbers as counts, a missing one left visible', () => {
  assert.equal(t('handoff.what', { why: 'Because' }), 'Because, which an app inside Salesforce reaches only once you allow OM Service Console to work as you.');
  assert.equal(t('time.minutesAgo', { n: 5 }), '5m ago');
  assert.equal(t('common.nItems', { n: 1234 }), '1,234 items');
  assert.equal(t('preview.inclTax', {}), 'incl. {tax} tax');
  assert.equal(t('preview.inclTax', { tax: null }), 'incl.  tax');
});

test('plurals pick by n and fall back to other', () => {
  assert.equal(t('common.nItems', { n: 1 }), '1 item');
  assert.equal(t('common.nItems', { n: 0 }), '0 items');
  assert.equal(t('common.nItems', { n: 2 }), '2 items');
  assert.equal(t('common.nItems'), '{n} items', 'no n: other');
});

test('a node in the sentence makes an array for h(), with the sentence’s own order', () => {
  const b = { tag: 'b' };
  assert.deepEqual(t('preview.inclTax', { tax: b }), ['incl. ', b, ' tax']);
  assert.deepEqual(t('handoff.what', { why: b }).slice(0, 1), [b], 'nothing empty around a placeholder at the start');
});

test('Salesforce locale keys become BCP 47 tags Intl takes', () => {
  assert.equal(toTag('fr_FR'), 'fr-FR');
  assert.equal(toTag('es_MX'), 'es-MX');
  assert.equal(toTag('en_US'), 'en-US');
  assert.equal(toTag('de_DE_EURO'), 'de-DE');
  assert.equal(toTag('es_419'), 'es-419');
  assert.equal(toTag('sr_Latn_RS'), 'sr', 'a script where the region would be: the language alone');
  assert.equal(toTag('zh_Hant_TW'), 'zh-Hant-TW', 'Core Chinese script and region are retained');
  assert.equal(toTag('fr'), 'fr');
  for (const bad of [null, undefined, '', '_US', 'x', 'english', '12_34']) assert.equal(toTag(bad), undefined, String(bad));
});

test('the pack for a language uses exact Core regional packs before base fallback', () => {
  assert.deepEqual(Object.keys(TARGETS), CORE_STANDARD_LANGUAGE_PACKS);
  assert.deepEqual(LANGUAGES, ['en', ...CORE_STANDARD_LANGUAGE_PACKS]);
  for (const [l, p] of [['es', 'es'], ['es_MX', 'es-MX'], ['es-419', 'es'], ['fr', 'fr'], ['fr_CA', 'fr'], ['FR-be', 'fr'], ['pt_BR', 'pt-BR'], ['pt_PT', 'pt-PT'], ['zh_CN', 'zh-CN'], ['zh_TW', 'zh-TW'], ['zh-Hans', 'zh-CN'], ['zh-Hant', 'zh-TW'], ['zh-Hant-TW', 'zh-TW'], ['zh-Hant-HK', 'zh-TW'], ['en_US', 'en'], ['', 'en'], [null, 'en'], [undefined, 'en'], [{}, 'en']]) {
    assert.equal(packFor(l), p, String(l));
  }
});

test('every registered pack has every English label key', () => {
  for (const [lang, pack] of Object.entries(packs)) {
    if (lang === 'en') continue;
    assert.deepEqual(Object.keys(pack).sort(), Object.keys(en).sort());
  }
});

test('switching language: the pack, the locale for formats, and English for what a pack lacks', async () => {
  assert.equal(await setLanguage({ language: 'fr', locale: 'fr_FR' }), 'fr');
  assert.equal(locale(), 'fr-FR');
  assert.equal(t('common.close'), said('fr', 'common.close'));
  assert.equal(t('no.such.key'), 'no.such.key');
  // French counts with a narrow no-break space, and 0 is singular there.
  const zero = said('fr', 'common.nItems');
  assert.equal(t('common.nItems', { n: 0 }), (zero.one ?? zero.other).replace('{n}', '0'));
  assert.match(t('common.nItems', { n: 1234 }), /^1\u202F234 /);

  assert.equal(await setLanguage({ language: 'es_MX', locale: 'es_MX' }), 'es-MX');
  assert.equal(locale(), 'es-MX');
  // Spanish's millions are "many", which an entry with only one/other answers with other.
  const many = said('es-MX', 'common.nItems');
  assert.equal(t('common.nItems', { n: 1e6 }), (many.many ?? many.other).replace('{n}', new Intl.NumberFormat('es-MX').format(1e6)));

  assert.equal(await setLanguage({ language: 'en_US', locale: 'de_DE' }), 'en', 'an English speaker in Germany');
  assert.equal(locale(), 'de-DE');
  assert.equal(t('common.nItems', { n: 1234 }), '1.234 items');

  assert.equal(await setLanguage({ language: 'ja', locale: 'ja_JP' }), 'ja');
  assert.equal(locale(), 'ja-JP');
  assert.equal(await setLanguage({ language: 'fr' }), 'fr');
  assert.equal(locale(), 'fr', 'no locale: the language’s own');
  await setLanguage();
  assert.equal(language(), 'en');
  assert.equal(locale(), undefined);
});

// ---------- who's signed in ----------
const USER = ['Id', 'Username', 'LanguageLocaleKey', 'LocaleSidKey', 'TimeZoneSidKey'].map((name) => ({ name }));
const me = (rows, fields = USER) => fakeOrg({ objects: ['User'], schema: { User: fields }, queries: [[/FROM User/, rows]] });

test('csMe reads the user’s language, locale and time zone by username, and nothing else', async () => {
  const org = me([{ LanguageLocaleKey: 'fr', LocaleSidKey: 'fr_FR', TimeZoneSidKey: 'Europe/Paris' }]);
  assert.deepEqual(await org.core.route('/api/cs/me?username=agent%40example.com'), { language: 'fr', locale: 'fr_FR', timeZone: 'Europe/Paris' });
  assert.deepEqual(org.soql(), ["SELECT LanguageLocaleKey, LocaleSidKey, TimeZoneSidKey FROM User WHERE Username = 'agent@example.com' LIMIT 1"]);
});

test('csMe takes the user’s Id too (hosted sign-in falls back to it when it can’t read the username)', async () => {
  const org = me([{ LanguageLocaleKey: 'es_MX', LocaleSidKey: 'es_MX', TimeZoneSidKey: 'America/Mexico_City' }]);
  assert.equal((await org.core.route('/api/cs/me?username=005000000000001AAA')).language, 'es_MX');
  assert.match(org.soql()[0], /WHERE Id = '005000000000001AAA' LIMIT 1$/);
});

test('csMe: no such user, or an org that hides the fields, reads as nulls (the page stays English)', async () => {
  const none = { language: null, locale: null, timeZone: null };
  assert.deepEqual(await me([]).core.route('/api/cs/me?username=nobody%40example.com'), none);
  const hidden = me([], [{ name: 'Id' }, { name: 'Username' }]);
  assert.deepEqual(await hidden.core.route('/api/cs/me?username=agent%40example.com'), none);
  assert.deepEqual(hidden.soql(), [], 'nothing to read, no query');
});

test('csMe refuses a username that could break out of the query', async () => {
  for (const u of ["a'b@example.com", 'a\\b', 'a b', '', 'x'.repeat(81)]) {
    await assert.rejects(me([]).core.route(`/api/cs/me?username=${encodeURIComponent(u)}`), (e) => e.code === 400 || e.httpStatus === 400 || /Bad username/.test(e.message), u);
  }
});
