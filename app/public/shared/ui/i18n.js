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
// Each app owns its packs and gets an independent translator instance.
// These are the non-English locales with checked-in Core standard-label resources. Regional
// packs are separate only where Core ships a distinct resource tree for them.
export const CORE_STANDARD_LANGUAGE_PACKS = Object.freeze([
  'da', 'de', 'es', 'es-MX', 'fi', 'fr', 'it', 'ja', 'ko', 'nl', 'no',
  'pt', 'pt-BR', 'pt-PT', 'ru', 'sv', 'th', 'zh-CN', 'zh-TW'
]);
export const CORE_STANDARD_LANGUAGE_FALLBACKS = Object.freeze({
  zh: 'zh-CN',
  'zh-Hans': 'zh-CN',
  'zh-Hant': 'zh-TW'
});

export function toTag(sf) {
  const [l, r, v] = String(sf || '').split(/[_-]/);
  if (!/^[a-z]{2,3}$/i.test(l || '')) return undefined;
  const script = l.toLowerCase() === 'zh' && r && /^[a-z]{4}$/i.test(r) ? r : null;
  const region = script ? v : r;
  for (const t of [script && region && /^([a-z]{2}|\d{3})$/i.test(region) ? `${l}-${script}-${region}` : null, script && `${l}-${script}`, !script && region && /^([a-z]{2}|\d{3})$/i.test(region) ? `${l}-${region}` : null, l].filter(Boolean)) {
    try { return Intl.getCanonicalLocales(t)[0]; } catch {}
  }
  return undefined;
}

export function createI18n(en, packs = {}, setDocumentLanguage = (value) => {
  if (typeof document !== 'undefined') document.documentElement.lang = value;
}, fallbackPacks = {}) {
  const PACKS = Object.fromEntries(Object.entries(packs).map(([key, load]) => [toTag(key) || key, load]));
  const FALLBACKS = Object.fromEntries(Object.entries(fallbackPacks).map(([key, value]) => [String(key).replaceAll('_', '-').toLowerCase(), toTag(value) || value]));
  const LANGUAGES = ['en', ...Object.keys(PACKS)];
  const packFor = (l) => {
    const raw = String(l || '').trim().replaceAll('_', '-').toLowerCase();
    const tag = toTag(l), [base, script] = tag?.split('-') || [];
    const scriptTag = script && /^[a-z]{4}$/i.test(script) ? `${base}-${script}`.toLowerCase() : null;
    const candidates = [tag, FALLBACKS[raw], scriptTag && FALLBACKS[scriptTag], base, FALLBACKS[tag?.toLowerCase()], FALLBACKS[base]];
    return candidates.find((candidate) => Object.hasOwn(PACKS, candidate)) || 'en';
  };
let lang = 'en', tag, pack = en, rules = null;
const language = () => lang;
// The BCP 47 tag Intl formats with, or undefined (the browser's own locale) until a user's is known.
const locale = () => tag;

// Switches the language: { language } picks the pack, { locale } the formats (the language's own when there's none).
// A pack that fails to load leaves English. Returns the language in use.
async function setLanguage({ language: l, locale: loc } = {}, signal) {
  const want = packFor(l);
  let next = en;
  if (want !== 'en') next = await PACKS[want]().then((m) => m.default).catch(() => null);
  if (signal?.aborted) return lang;
  lang = next ? want : 'en'; pack = next || en; rules = null;
  tag = toTag(loc) || (l ? toTag(l) : undefined);
  setDocumentLanguage(lang);
  return lang;
}

const plural = (n) => (rules ||= new Intl.PluralRules(lang)).select(n);
const count = (n) => new Intl.NumberFormat(tag).format(n);

// The text for a key. {name} placeholders take vars.name: a number is formatted as a count (pass a string for an Id or a
// year), a string goes in as it is. A plural entry ({ one, other }, and many for Spanish's millions) is picked by vars.n,
// falling back to other. When any value is a DOM node (anything not a string or number), the answer is an array of strings
// and those values, for h() to append, so a sentence with a bold name or a link inside stays one sentence to translate.
function t(key, vars) {
  let s = Object.hasOwn(pack, key) ? pack[key] : Object.hasOwn(en, key) ? en[key] : key;
  if (s && typeof s === 'object') s = s[plural(Number(vars?.n))] ?? s.other;
  s = String(s ?? key);
  if (!vars) return s;
  let rich = false;
  const parts = s.split(/\{(\w+)\}/).map((p, i) => {
    if (i % 2 === 0) return p;
    if (!Object.hasOwn(vars, p)) return `{${p}}`;
    const v = vars[p];
    if (v == null) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? count(v) : String(v);
    if (typeof v === 'object') { rich = true; return v; }
    return String(v);
  });
  return rich ? parts.filter((p) => p !== '') : parts.join('');
}

// The page's static HTML: data-i18n="key" sets an element's text, data-i18n-attr="aria-label:key;placeholder:key2" its
// attributes. The HTML keeps its English, so it reads right before this runs (a test keeps it equal to the pack).
function translateDom(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-attr]')) {
    for (const pair of el.dataset.i18nAttr.split(';')) {
      const [a, k] = pair.split(':').map((x) => x.trim());
      if (a && k) el.setAttribute(a, t(k));
    }
  }
}

  // Agent context is generated synchronously in English, independently of the UI language.
  function inEnglish(run) {
    const previous = [lang, tag, pack, rules];
    lang = 'en'; tag = 'en-US'; pack = en; rules = null;
    try { return run(); } finally { [lang, tag, pack, rules] = previous; }
  }
  return { inEnglish, LANGUAGES, language, locale, packFor, setLanguage, t, translateDom };
}

export function createCoreI18n(en, packs, setDocumentLanguage) {
  return createI18n(en, packs, setDocumentLanguage, CORE_STANDARD_LANGUAGE_FALLBACKS);
}
