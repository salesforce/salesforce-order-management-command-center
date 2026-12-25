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
import { APP_URL } from "../../public/source-layout.js";
// The consoles' language packs: what needs translating, and writing translations in. Run by the translate skill
// (.claude/skills/translate); test/i18n-packs.test.mjs fails on the same things this lists.
//   node app/tools/i18n-sync.mjs                 → JSON of label keys a pack lacks
//   node app/tools/i18n-sync.mjs --check x.json  → what in such a file couldn't go in (nothing is written)
//   node app/tools/i18n-sync.mjs --apply x.json  → { "es": { key: text }, "fr": { … } } checked, written into the packs in
//                                                   English's order (keys English no longer has are dropped), and recorded
// i18n-sources.json (next to this file) keeps, per language, the English each translation was made from: changing a key's
// English source provenance is retained for maintenance, but it is not a delivery gate.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { addHeader } from './license-headers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const appArg = process.argv.indexOf('--app');
// The combined repository defaults to Service; a console-only release defaults to Command.
const defaultApp = existsSync(new URL('public/service-center/i18n-en.js', APP_URL)) ? 'service-center' : 'operations-console';
const APP = appArg < 0 ? defaultApp : process.argv[appArg + 1];
if (!['service-center', 'operations-console'].includes(APP)) throw new Error('Unknown localization app');
const SERVICE = fileURLToPath(new URL(`public/${APP}/`, APP_URL));
export const SOURCES = path.join(HERE, '..', APP, 'i18n-sources.json');
export const TARGETS = {
  da: 'Danish', de: 'German', es: 'Spanish', 'es-MX': 'Spanish (Mexico)', fi: 'Finnish', fr: 'French', it: 'Italian',
  ja: 'Japanese', ko: 'Korean', nl: 'Dutch', no: 'Norwegian', pt: 'Portuguese', 'pt-BR': 'Portuguese (Brazil)',
  'pt-PT': 'Portuguese (Portugal)', ru: 'Russian', sv: 'Swedish', th: 'Thai', 'zh-CN': 'Chinese (Simplified)',
  'zh-TW': 'Chinese (Traditional)'
};
const packFile = (l) => path.join(SERVICE, `i18n-${l}.js`);

export const loadPack = async (l) => (await import(`${pathToFileURL(packFile(l)).href}?t=${Date.now()}`)).default;
const readSources = () => (existsSync(SOURCES) ? JSON.parse(readFileSync(SOURCES, 'utf8')) : {});
// Per language, the English it was translated from. "all" holds what every language was translated from the same English,
// written once instead of per language.
export const loadSources = () => { const src = readSources(); return Object.fromEntries(Object.keys(TARGETS).map((l) => [l, { ...src.all, ...src[l] }])); };

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The delivery gate intentionally checks only key coverage. Translation wording, placeholders, plural forms and source
// provenance are not implementation blockers: a label merely needs to be present in every language pack.
export async function status() {
  const en = await loadPack('en'), out = {};
  for (const l of Object.keys(TARGETS)) {
    const p = await loadPack(l);
    out[l] = { missing: [] };
    for (const [k] of Object.entries(en)) {
      if (!Object.hasOwn(p, k)) out[l].missing.push(k);
    }
  }
  return { en, out };
}

// A JS string in the packs' style: single quotes, nothing else escaped but what has to be.
const lit = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
const entry = (v) => (typeof v === 'object' ? `{ ${Object.entries(v).map(([c, s]) => `${c}: ${lit(s)}`).join(', ')} }` : lit(v));
export function packSource(l, en, p) {
  const lines = Object.keys(en).filter((k) => Object.hasOwn(p, k)).map((k) => `  ${lit(k)}: ${entry(p[k])},`);
  // The pack is a release file, so it carries the Apache-2.0 header (license-headers.test.mjs) like the English one.
  return addHeader(`// ${APP} in ${TARGETS[l]}: translated from i18n-en.js by the translate skill (.claude/skills/translate). Don't edit by\n`
    + `// hand without updating app/tools/${APP}/i18n-sources.json: run node app/tools/i18n-sync.mjs --apply instead.\nexport default {\n${lines.join('\n')}\n};\n`, 'block');
}

// Why a file of translations can't be applied: every problem, one per line (empty when it can).
export async function check(input) {
  const en = await loadPack('en'), errors = [];
  const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!object(input)) return ['input: expected a language map'];
  for (const l of Object.keys(input)) if (!Object.hasOwn(TARGETS, l)) errors.push(`${l}: not a language this app has (${Object.keys(TARGETS).join(', ')})`);
  for (const [l, add] of Object.entries(input)) {
    if (!Object.hasOwn(TARGETS, l)) continue;
    if (!object(add)) { errors.push(`${l}: expected a label map`); continue; }
    for (const [k, value] of Object.entries(add)) {
      if (!Object.hasOwn(en, k)) errors.push(`${k}: English has no such key`);
      if (!Object.hasOwn(en, k)) continue;
      const plural = object(en[k]);
      const valid = plural
        ? object(value) && Object.hasOwn(value, 'other') && typeof value.other === 'string'
          && Object.entries(value).every(([form, text]) => ['zero', 'one', 'two', 'few', 'many', 'other'].includes(form) && typeof text === 'string')
        : typeof value === 'string';
      if (!valid) {
        errors.push(`${l}: ${k}: ${plural ? 'expected a plural map with an other text value' : 'expected text'}`);
      }
    }
  }
  return errors;
}

export async function apply(input) {
  const errors = await check(input);
  if (errors.length) throw new Error(errors.join('\n'));
  const en = await loadPack('en'), src = loadSources(), old = readSources(), langs = Object.keys(TARGETS), kept = {};
  for (const l of langs) {
    const p = { ...(await loadPack(l)), ...(input[l] || {}) }, from = { ...(src[l] || {}) };
    for (const k of Object.keys(input[l] || {})) from[k] = en[k];
    writeFileSync(packFile(l), packSource(l, en, p));
    kept[l] = Object.fromEntries(Object.keys(en).filter((k) => Object.hasOwn(from, k) && Object.hasOwn(p, k)).map((k) => [k, from[k]]));
  }
  // A key goes into "all" when it was there, or is new in every language, and every language has the same English for it.
  const out = { all: {}, ...Object.fromEntries(langs.map((l) => [l, {}])) };
  for (const k of Object.keys(en)) {
    const have = langs.filter((l) => Object.hasOwn(kept[l], k));
    const shared = have.length === langs.length && have.every((l) => same(kept[l][k], kept[langs[0]][k]))
      && (Object.hasOwn(old.all || {}, k) || !have.some((l) => Object.hasOwn(old[l] || {}, k)));
    if (shared) out.all[k] = kept[langs[0]][k];
    else for (const l of have) out[l][k] = kept[l][k];
  }
  if (!Object.keys(out.all).length) delete out.all;
  else { const { all, ...rest } = out; Object.assign(out, rest); delete out.all; out.all = all; }
  writeFileSync(SOURCES, `${JSON.stringify(out, null, 1)}\n`);
}

export async function main() {

  const at = process.argv.indexOf('--apply'), ck = process.argv.indexOf('--check');
  if (ck > 0) {
    const errors = await check(JSON.parse(readFileSync(process.argv[ck + 1], 'utf8')));
    console.log(errors.length ? errors.join('\n') : 'OK: every entry can be applied.');
    process.exitCode = errors.length ? 1 : 0;
  } else if (at > 0) {
    await apply(JSON.parse(readFileSync(process.argv[at + 1], 'utf8')));
    console.log('Applied. Run node app/tools/i18n-sync.mjs again: it should list nothing.');
  } else {
    const { en, out } = await status();
    const todo = Object.fromEntries(Object.entries(out).map(([l, s]) => [l, {
      missing: s.missing.map((k) => ({ key: k, en: en[k] })) }]));
    const n = Object.values(out).reduce((a, s) => a + s.missing.length, 0);
    // One entry per line: a first translation of the whole app is a long list.
    const list = (a) => (a.length ? `[\n${a.map((x) => `   ${JSON.stringify(x)}`).join(',\n')}\n  ]` : '[]');
    console.log(`{ "keys": ${Object.keys(en).length}, "todo": ${n},\n${Object.entries(todo).map(([l, s]) => ` ${JSON.stringify(l)}: {\n${Object.entries(s).map(([k, a]) => `  ${JSON.stringify(k)}: ${list(a)}`).join(',\n')}\n }`).join(',\n')}\n}`);
    process.exitCode = n ? 1 : 0;
  }

}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
