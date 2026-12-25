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
// OM Service Console's language packs against its code (CLAUDE.md: "OM Service Console's words come from its language packs"). Every key
// the code names is in English, every English key is used, every pack has every key, and the page's HTML keeps the pack's
// English. This suite deliberately does not judge translated wording or require matching placeholders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from "../../support/source-view.mjs";
import en from "../../../public/service-center/i18n-en.js";
import { apply, check, loadPack, status, TARGETS, packSource, SOURCES } from "../../../tools/i18n-sync.mjs";
import { hasHeader } from "../../../tools/shared/license-headers.mjs";

const DIR = new URL("../../../public/service-center/", import.meta.url);
const read = (f) => readFileSync(new URL(f, DIR), 'utf8');
const PACK = /^i18n-[\w-]+\.js$/;
// The modules whose words are in the packs: everything but the packs, and demo.js, whose sample data is data (its own t() is
// a helper of its own).
const CODE = Object.fromEntries(readdirSync(DIR).filter((f) => f.endsWith('.js') && !PACK.test(f) && f !== 'demo.js').map((f) => [f, read(f)]));
const HTML = read('index.html');

const NS = new Set(Object.keys(en).map((k) => k.split('.')[0]));
// Every string literal that looks like a key in one of the packs' namespaces (a lookup table's keys count as uses).
const literals = (s) => [...s.matchAll(/(['"`])([a-z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9]+)+)\1/g)].map((m) => m[2]).filter((k) => NS.has(k.split('.')[0]));
const htmlKeys = [...HTML.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]).concat([...HTML.matchAll(/data-i18n-attr="([^"]+)"/g)].flatMap((m) => m[1].split(';').map((p) => p.split(':')[1]?.trim()).filter(Boolean)));

// A key named in t('…') must be in English. (A key held in a table and passed to t() later is checked by the next test only:
// action names like 'exchange.preview' look like keys too.)
test('every key the code or the page names is in the English pack', () => {
  const missing = [];
  for (const [f, s] of Object.entries(CODE)) {
    for (const m of s.matchAll(/(?<![\w.$])t\(\s*(['"])([^'"]+)\1/g)) if (!Object.hasOwn(en, m[2])) missing.push(`${f}: t('${m[2]}')`);
  }
  for (const k of htmlKeys) if (!Object.hasOwn(en, k)) missing.push(`index.html: ${k}`);
  assert.deepEqual([...new Set(missing)], []);
});

test('every English key is used somewhere', () => {
  const used = new Set([...Object.values(CODE).flatMap(literals), ...htmlKeys]);
  assert.deepEqual(Object.keys(en).filter((k) => !used.has(k)), []);
});

test('English entries are text, or plurals with one and other', () => {
  for (const [k, v] of Object.entries(en)) {
    if (typeof v === 'object') assert.deepEqual(Object.keys(v).sort(), ['one', 'other'], k);
    else assert.ok(typeof v === 'string' && v.length, k);
  }
});

test('every pack has every English label key', async () => {
  const { out } = await status();
  for (const l of Object.keys(TARGETS)) {
    const s = out[l], say = (what, list) => `${TARGETS[l]} ${what}: ${list.slice(0, 10).join(', ')}${list.length > 10 ? ` … (${list.length})` : ''}. Add the key to that pack.`;
    assert.deepEqual(s.missing, [], say('is missing', s.missing));
  }
});

test('a synchronization check validates value structure without judging wording', async () => {
  assert.deepEqual(await check({ fr: { 'common.close': '' } }), []);
  assert.deepEqual(await check({ fr: { 'common.close': null } }), ['fr: common.close: expected text']);
  assert.ok((await check({ fr: { 'common.close': { other: null } } })).length);
  assert.ok((await check({ fr: { 'common.close': { one: 'Fermer' } } })).length);
  assert.ok((await check({ fr: { 'common.nItems': { one: 'article' } } })).length);
  assert.deepEqual(await check({ fr: { 'common.nItems': { other: 'articles' } } }), []);
  assert.ok((await check({ fr: null })).length);
  assert.deepEqual(await check({ fr: { 'missing.key': 'present' } }), ['missing.key: English has no such key']);
});

test('invalid mixed-language input cannot write packs or the source ledger', async () => {
  const files = [new URL('i18n-da.js', DIR), new URL('i18n-fr.js', DIR), SOURCES];
  const before = files.map((file) => readFileSync(file, 'utf8'));
  for (const invalid of [null, { one: 'Fermer' }]) {
    await assert.rejects(apply({ da: { 'common.close': 'Luk' }, fr: { 'common.close': invalid } }), /expected text/);
    assert.deepEqual(files.map((file) => readFileSync(file, 'utf8')), before);
  }
});

test('every registered pack loads with its English label keys present', async () => {
  for (const l of Object.keys(TARGETS)) {
    const pack = await loadPack(l);
    for (const key of Object.keys(en)) assert.ok(Object.hasOwn(pack, key), `${l}: ${key}`);
  }
});

const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
test('the page’s HTML keeps the English the pack has, and marks only elements that hold just text', () => {
  const bad = [];
  for (const m of HTML.matchAll(/<(\w+)\b([^>]*\bdata-i18n="([^"]+)"[^>]*)>([\s\S]*?)<\/\1>/g)) {
    if (/</.test(m[4])) bad.push(`${m[3]}: holds elements, which data-i18n would wipe`);
    else if (decode(m[4].trim().replace(/\s+/g, ' ')) !== en[m[3]]) bad.push(`${m[3]}: HTML "${m[4].trim()}", pack "${en[m[3]]}"`);
  }
  for (const m of HTML.matchAll(/<\w+\b[^>]*\bdata-i18n-attr="([^"]+)"[^>]*>/g)) {
    for (const [a, k] of m[1].split(';').map((p) => p.split(':').map((x) => x.trim()))) {
      const v = m[0].match(new RegExp(`\\s${a}="([^"]*)"`))?.[1];
      if (decode(v ?? '') !== en[k]) bad.push(`${k}: ${a}="${v}", pack "${en[k]}"`);
    }
  }
  assert.deepEqual(bad, []);
});

// ---------- no English left in the code ----------
// A heuristic, like themes.test.mjs's offScale(): a string literal with two words in it is text, unless it's all lowercase
// with hyphens (class names). What stays English on purpose: what the agent reads (between `i18n:agent-english` markers),
// developer messages, and API values the org sends, listed here. A new entry is a decision: on-screen text gets a key.
const KEEP = new Set([
  'Waiting to Fulfill', 'Out for Delivery', // ui.js: status values from the org, for their colours
  'Agentforce panel didn’t load:', // app.js: console.warn
]);
const ENGLISH = /[A-Za-z]{2,} [a-z]{2,}/;
const outsideMarkers = (f, s) => {
  const begins = s.split('i18n:agent-english begin').length - 1, ends = s.split('i18n:agent-english end').length - 1;
  assert.equal(begins, ends, `${f}: every i18n:agent-english begin has an end`);
  return s.replace(/i18n:agent-english begin[\s\S]*?i18n:agent-english end/g, '');
};
export function leftovers(f, s) {
  const code = outsideMarkers(f, s).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  for (const m of code.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
    const v = (m[1] ?? m[2] ?? m[3]).replace(/\$\{[^}]*\}/g, '{}');
    if (ENGLISH.test(v) && !/^[a-z0-9 -]+$/.test(v) && !KEEP.has(v)) out.push(`${f}: ${JSON.stringify(v.slice(0, 80))}`);
  }
  // One capitalized word is text too where it can only be text: an element's child, or a label-like property.
  const WORD = /h\('[a-z0-9]+',\s*(?:\{[^{}]*\},\s*)?'([A-Z][a-z’]+[.…:]?)'\s*[,)]|(?:label|title|placeholder|'aria-label'|verb|alt):\s*'([A-Z][a-z’]+[.…]?)'/g;
  for (const m of code.matchAll(WORD)) out.push(`${f}: ${JSON.stringify(m[1] ?? m[2])}`);
  return out;
}
test('no on-screen English left in OM Service Console’s modules', () => {
  const skip = new Set(['agent-demo.js']); // the demo agent's replies: an agent's words, English like the real one's
  assert.deepEqual(Object.entries(CODE).filter(([f]) => !skip.has(f)).flatMap(([f, s]) => leftovers(f, s)), []);
});
test('the heuristic finds text and lets class names, keys and marked English through', () => {
  assert.deepEqual(leftovers('x.js', "h('p', 'Cancel the order')"), ['x.js: "Cancel the order"']);
  assert.deepEqual(leftovers('x.js', 'h("b", `Order ${n} is late`)'), ['x.js: "Order {} is late"']);
  assert.deepEqual(leftovers('x.js', "h('p', { class: 'muted small' }, t('order.title'))"), []);
  assert.deepEqual(leftovers('x.js', "h('button', { class: 'ghost' }, 'Close')"), ['x.js: "Close"']);
  assert.deepEqual(leftovers('x.js', "shell({ label: 'Exchange', title })"), ['x.js: "Exchange"']);
  assert.deepEqual(leftovers('x.js', "if (x.Status === 'Cancelled') h('td', pill(x.Status))"), [], 'an API value compared is not text');
  assert.deepEqual(leftovers('x.js', "// Cancel the order\nconst a = 1;"), []);
  assert.deepEqual(leftovers('x.js', "// i18n:agent-english begin\nfacts.push('Open order here');\n// i18n:agent-english end"), []);
  assert.throws(() => leftovers('x.js', '// i18n:agent-english begin\n'), /has an end/);
});

test('dates and numbers are formatted in the user’s locale, never the browser’s', () => {
  const bad = Object.entries(CODE).flatMap(([f, s]) => [...s.matchAll(/\.toLocale(?:Date|Time)?String\(\s*(?:undefined|\)|\{|'[a-z]{2})|new Intl\.\w+\(\s*(?:undefined|\)|\{|'[a-z]{2})/g)]
    .map((m) => `${f}:${s.slice(0, m.index).split('\n').length}: ${m[0]}`));
  assert.deepEqual(bad, [], 'pass locale() from i18n.js');
});

// The page's static text: every text node and every attribute people read carries data-i18n / data-i18n-attr, except names
// and URLs, and the two app.js fills in itself.
const HTML_KEEP = new Set(['login.salesforce.com', 'test.salesforce.com', 'OM Service Console', 'Salesforce Order Management Operations Console ↗',
  'https://yourdomain.my.salesforce.com', 'om-console',
  'It uses the sf CLI alias', 'and never changes your default org.', // #aliasNote: app.js writes it from page.noteAlias
  'Disconnect', // #logout: app.js writes it (app.disconnect, app.connect)
]);
test('no unmarked English in OM Service Console’s page', () => {
  const body = HTML.slice(HTML.indexOf('<body')).replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const bad = [];
  for (const m of body.matchAll(/(<[^>]+>)([^<]+)/g)) {
    const text = decode(m[2].trim().replace(/\s+/g, ' '));
    if (/[A-Za-z]{2}/.test(text) && !/\bdata-i18n=/.test(m[1]) && !HTML_KEEP.has(text)) bad.push(`text "${text}" after ${m[1].slice(0, 50)}`);
  }
  for (const m of body.matchAll(/<[a-z]+\b[^>]*>/g)) {
    const marked = (m[0].match(/data-i18n-attr="([^"]*)"/)?.[1] || '').split(';').map((p) => p.split(':')[0].trim());
    for (const a of m[0].matchAll(/\s(aria-label|placeholder|title|alt)="([^"]*)"/g)) {
      if (/[A-Za-z]{2}/.test(a[2]) && !marked.includes(a[1]) && !HTML_KEEP.has(decode(a[2]))) bad.push(`${a[1]}="${a[2]}" on ${m[0].slice(0, 50)}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('a pack written by --apply keeps the Apache-2.0 header', () => {
  for (const l of Object.keys(TARGETS)) assert.ok(hasHeader(packSource(l, { 'a.b': 'x' }, { 'a.b': 'y' })), l);
});
