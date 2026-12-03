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
import { loadUserLanguage, preferences } from '../../../public/operations-console/console-i18n.js';
import { createI18n } from '../../../public/shared/ui/i18n.js';
const params = new URLSearchParams();
function fixture(saved = null) {
  const applied = [], written = [], changed = [];
  let resolve, reject;
  const pending = new Promise((yes, no) => { resolve = yes; reject = no; });
  const options = { params, storage: () => ({ getItem: () => saved, setItem: (key, value) => written.push([key, JSON.parse(value)]) }),
    read: () => pending, apply: async (user) => { applied.push(user); }, changed: async () => { changed.push(true); } };
  return { options, applied, written, changed, resolve, reject };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
test('first visit waits for Salesforce settings and saves only language and locale', async () => {
  const f = fixture(); let done = false;
  const loading = loadUserLanguage(f.options).then(() => { done = true; });
  await tick(); assert.equal(done, false);
  const user = { language: 'fr', locale: 'fr_CA', username: 'private' };
  f.resolve(user); await loading;
  assert.deepEqual(f.applied, [user]);
  assert.deepEqual(f.written, [['omc.lang', { language: 'fr', locale: 'fr_CA' }]]);
  assert.deepEqual(f.changed, []);
});
test('return visit paints remembered settings before the read and redraws when Salesforce changes', async () => {
  const saved = { language: 'es', locale: 'es_MX' }, f = fixture(JSON.stringify(saved));
  await loadUserLanguage(f.options);
  assert.deepEqual(f.applied, [saved]); assert.deepEqual(f.changed, []);
  const next = { language: 'fr', locale: 'fr_CA' };
  f.resolve(next); await tick();
  assert.deepEqual(f.applied, [saved, next]); assert.deepEqual(f.changed, [true]);
});
test('a disconnected session cannot save or apply its pending Salesforce settings', async () => {
  const saved = { language: 'es', locale: 'es_MX' };
  for (const remembered of [false, true]) {
    const f = fixture(remembered ? JSON.stringify(saved) : null);
    const session = new AbortController();
    const loading = loadUserLanguage({ ...f.options, signal: session.signal });
    await tick();
    session.abort();
    f.resolve({ language: 'fr', locale: 'fr_CA' });
    await loading; await tick();
    assert.deepEqual(f.applied, remembered ? [saved] : []);
    assert.deepEqual(f.written, []);
    assert.deepEqual(f.changed, []);
  }
});
test('discarding a session during language loading prevents saving and redrawing', async () => {
  const saved = { language: 'es' }, next = { language: 'fr' };
  const f = fixture(JSON.stringify(saved)), session = new AbortController();
  let finish;
  const applying = new Promise((resolve) => { finish = resolve; });
  await loadUserLanguage({ ...f.options, signal: session.signal, apply: (user) => user === next ? applying : undefined });
  f.resolve(next); await tick();
  session.abort(); finish(); await tick();
  assert.deepEqual(f.written, []);
  assert.deepEqual(f.changed, []);
});
test('a language pack that arrives after disconnect cannot change the active translator', async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const documentLanguages = [];
  const i18n = createI18n({ refresh: 'Refresh' }, { fr: () => pending }, (lang) => documentLanguages.push(lang));
  const session = new AbortController();
  const loading = i18n.setLanguage({ language: 'fr', locale: 'fr_CA' }, session.signal);
  session.abort();
  await i18n.setLanguage({ language: 'en' });
  finish({ default: { refresh: 'Actualiser' } });
  await loading;
  assert.equal(i18n.t('refresh'), 'Refresh');
  assert.equal(i18n.locale(), 'en');
  assert.deepEqual(documentLanguages, ['en']);
});
test('a rejected background redraw is contained', async () => {
  const f = fixture(JSON.stringify({ language: 'es' }));
  await loadUserLanguage({ ...f.options, changed: async () => { throw new Error('redraw failed'); } });
  f.resolve({ language: 'fr' }); await tick();
  assert.deepEqual(f.applied.map((user) => user.language), ['es', 'fr']);
});
test('unchanged Salesforce settings avoid a redraw; read failures preserve the selected fallback', async () => {
  const saved = { language: 'es', locale: 'es_MX' }, f = fixture(JSON.stringify(saved));
  await loadUserLanguage(f.options); f.resolve(saved); await tick();
  assert.deepEqual(f.applied, [saved]); assert.deepEqual(f.changed, []);
  const failed = fixture(); const loading = loadUserLanguage(failed.options); failed.reject(new Error('offline')); await loading;
  assert.deepEqual(failed.applied, []); assert.deepEqual(failed.written, []);
});
test('lang override bypasses saved and Salesforce settings, including an unsupported pack', async () => {
  for (const language of ['fr-CA', 'ja']) {
    const f = fixture(); f.options.params = new URLSearchParams({ lang: language, locale: 'es-MX' });
    f.options.storage = () => { throw new Error('must not read saved settings'); };
    f.options.read = () => { throw new Error('must not read Salesforce'); };
    await loadUserLanguage(f.options);
    assert.deepEqual(f.applied, [undefined]);
    assert.deepEqual(preferences(f.options.params, { language: 'es' }), { language });
  }
});
test('invalid or inaccessible storage does not prevent the Salesforce fallback', async () => {
  for (const saved of ['{broken', null]) {
    const f = fixture(saved);
    if (saved === null) f.options.storage = () => { throw new Error('blocked'); };
    const loading = loadUserLanguage(f.options); f.resolve({ language: 'fr' }); await loading;
    assert.deepEqual(f.applied, [{ language: 'fr' }]);
  }
});
