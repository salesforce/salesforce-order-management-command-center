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
// Find a customer (#/ and #/find/<account>): one field that recognises what was typed and picks the lookup that holds up in
// an org with millions of customers (csFind in om-core-find.js). An email, order or case number finds one customer straight away;
// a name gives a count that the agent narrows with what the caller knows. Before a customer's page opens, the agent checks
// two things the caller should know, and contact details stay masked until then. Skipping is allowed and shows on the page.
import { S, hooks, h, mount, $, j, money, num, ago, date, initials, problem, rerender } from './ui.js';
import { t } from './i18n.js';
import { classifyQuery } from './data/om-core-find.js';
import { recent, setIdentity } from './customer.js';
import { isOpen, closeNewCustomer, createLink, newCustomer } from './new-customer.js';
import { hashOf } from './routes.js';

// res is the latest answer; resQ is what was typed when it was asked (until the next answer, the page shows the last one).
const emptyFind = () => ({ q: '', clues: { zip: '', city: '', domain: '', recent: false, open: false }, res: null, resQ: null,
  loading: false, error: null, pick: null, check: { zip: '', order: false, other: false } });
const F = S.find = emptyFind();
let seq = 0, timer = null, demoList = () => [];
export const setSamples = (fn) => { demoList = fn; };

export function clearFindSession() {
  seq++;
  clearTimeout(timer);
  closeNewCustomer();
  Object.assign(F, emptyFind());
}

// What the page calls each kind of input, and the lookup it promises.
const KIND = {
  email: ['find.kind.email', 'find.how.email'],
  'partial-email': ['find.kind.partialEmail', 'find.how.partialEmail'],
  order: ['find.kind.order', 'find.how.order'],
  case: ['find.kind.case', 'find.how.case'],
  number: ['find.kind.number', 'find.how.number'],
  zip: ['find.kind.zip', 'find.how.zip'],
  phone: ['find.kind.phone', 'find.how.phone'],
  name: ['find.kind.name', 'find.how.name'],
  text: ['find.kind.text', 'find.how.text'],
};
const UNUSED = { zip: 'find.unused.zip', city: 'find.unused.city', domain: 'find.unused.domain' };
const EXACT = ['email', 'order', 'case', 'number', 'zip', 'account'];
// Until the caller is confirmed, only enough of their contact details shows to tell people apart.
const mask = (e) => (e ? String(e).replace(/^(.)[^@]*@(.)[^.]*(\..*)?$/, (m, a, b, c) => `${a}•••@${b}•••${c || ''}`) : null);
const tail = (p) => (p ? `••• ${String(p).replace(/\D/g, '').slice(-4)}` : null);

// ---------- what the router asks for ----------
export function openFind(account) {
  if (account) { closeNewCustomer(true); if (F.pick !== account) { F.pick = account; resetChecks(); lookup(); } }
  else if (F.pick) { F.pick = null; resetChecks(); F.res = null; if (F.q) lookup(); }
}
export function prefill(text) { F.q = text; F.pick = null; closeNewCustomer(); resetChecks(); resetClues(); schedule(0); }
const resetChecks = () => { F.check = { zip: '', order: false, other: false }; };
const resetClues = () => { F.clues = { zip: '', city: '', domain: '', recent: false, open: false }; };
function schedule(ms = 250) { clearTimeout(timer); timer = setTimeout(lookup, ms); }

async function lookup() {
  const mine = ++seq, c = F.clues, asked = F.q;
  if (!F.pick && classifyQuery(F.q).kind === 'empty') { F.res = null; F.loading = false; F.error = null; return rerender(); }
  F.loading = true; F.error = null; rerender();
  const p = new URLSearchParams(F.pick ? { account: F.pick } : { q: F.q.trim().slice(0, 80) });
  if (!F.pick) for (const k of ['zip', 'city', 'domain']) if (c[k]) p.set(k, c[k]);
  if (!F.pick && c.recent) p.set('recent', '1');
  if (!F.pick && c.open) p.set('open', '1');
  try { const r = await j(`/api/cs/find?${p}`); if (mine !== seq) return; F.res = r; F.resQ = asked; }
  catch (e) { if (mine !== seq) return; F.res = null; F.error = problem(e); }
  F.loading = false; rerender();
}

// ---------- rendering ----------
export function renderFind(el) {
  const kind = F.pick ? 'account' : classifyQuery(F.q).kind, [labelKey, howKey] = KIND[kind] || [], label = labelKey && t(labelKey), how = howKey && t(howKey);
  const one = F.res?.total === 1 && F.res.rows[0];
  mount(el, h('div', { class: 'find' },
    h('section', { class: 'find-main' },
      h('h1', t('find.title')),
      h('div', { class: ['field', one && EXACT.includes(kind) && 'sure'] },
        h('span', { class: ['token', label && 'on'] }, label || t('find.anything')),
        h('input', { id: 'fq', type: 'search', data: { key: 'fq' }, value: F.q, placeholder: t('find.placeholder'), autocomplete: 'off', spellcheck: 'false',
          'aria-label': t('find.ariaLabel'), 'aria-describedby': 'fhow',
          oninput: (e) => { F.q = e.target.value; if (F.pick) { F.pick = null; hooks.go(hashOf.find()); } closeNewCustomer(); resetChecks(); resetClues(); schedule(); if (F.res) rerender(); }, // the last result's create links go off
          onkeydown: (e) => { if (e.key === 'Enter' && one) { e.preventDefault(); $('#fchk-zip')?.focus(); } } }),
        h('kbd', '/')),
      h('p', { id: 'fhow', class: 'how', 'aria-live': 'polite' }, F.pick ? t('find.checkRightPerson') : how || t('find.defaultHow')),
      h('div', { class: 'find-result' }, result())),
    side()));
}

// What the page calls the kind of number, lower case, for a sentence ("No customer has this order number.").
const kindWord = (kind) => (KIND[kind] ? t(KIND[kind][0]) : t('find.number')).toLowerCase();

// The caller isn't anyone found: their details, inline, where the result was.
const newCallerBox = (r) => h('div', { class: 'newcust-box' },
  newCustomer(r && !r.total && EXACT.includes(r.kind) ? t('find.newCustomerNone', { kind: kindWord(r.kind) }) : t('find.newCustomer')));
// What a search found: nothing worth showing yet, no match, the one person, or the count and the clues that shrink it.
function found(r, busy) {
  if (r.short) return h('p', { class: 'muted' }, t('find.keepTyping'));
  if (r.kind === 'zip' && !r.total) return h('div', { class: 'none' }, h('b', t('find.noOrderOrCase')), ' ', t('find.zipHint'));
  if (r.total === 1) return [busy, identityCard(r.rows[0]), h('p', { class: 'nc-not' }, createLink(t('find.notThem'))), EXACT.includes(r.kind) ? null : narrowing(r)];
  if (!r.total && EXACT.includes(r.kind)) return h('div', { class: 'none' }, h('b', t('find.noCustomerHas', { kind: kindWord(r.kind) })), ' ', t('find.askAnother'),
    h('div', { class: 'nc-open' }, createLink(t('find.createCustomer'), 'primary')));
  return [busy, narrowing(r)];
}
function result() {
  if (F.error) return h('div', { class: 'err' }, F.error);
  const r = F.res;
  if (isOpen() && !F.pick) return newCallerBox(r);
  if (!r) return F.loading ? h('p', { class: 'muted' }, t('find.searching')) : null;
  return found(r, F.loading ? h('p', { class: 'muted small' }, t('find.updating')) : null);
}

// The count, the clues that shrink it, and (once it's a page of people) who they are, masked.
function narrowing(r) {
  const few = r.total <= 25, c = F.clues;
  const clue = (k, text, ph, attrs = {}) => h('label', { class: 'clue' }, text, h('input', { type: 'text', data: { key: `fc-${k}` }, value: c[k], placeholder: ph, ...attrs,
    oninput: (e) => { c[k] = e.target.value.trim(); schedule(); } }));
  const toggle = (k, text) => h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: c[k], onchange: (e) => { c[k] = e.target.checked; schedule(0); } }), text);
  const count = r.more ? `${num(r.total)}+` : num(r.total);
  return [
    r.total === 1 ? null : h('div', { class: 'meter' }, h('span', { class: ['n', few && 'few'] }, count),
      h('p', !r.total ? t('find.matchNone') : few ? t('find.matchFew') : t('find.matchMany'))),
    !r.total ? h('div', createLink(t('find.createCustomer'), 'primary')) : null,
    r.via === 'prefix' ? h('p', { class: 'note' }, t('find.prefixNote')) : null,
    r.via === 'scan' ? h('p', { class: 'note' }, t('find.scanNote')) : null,
    r.unused?.length ? h('p', { class: 'note' }, t('find.unusedNote', { fields: r.unused.map((k) => t(UNUSED[k] || 'find.unused.zip')).join(t('find.or')) })) : null,
    h('div', { class: 'clues' }, clue('zip', t('find.zipCode'), '78704', { inputmode: 'numeric', maxlength: '10' }), clue('city', t('common.city'), 'Austin'), clue('domain', t('find.emailEndsWith'), 'gmail.com')),
    h('div', { class: 'toggles' }, toggle('recent', t('find.recentToggle')), toggle('open', t('find.openToggle'))),
    r.total > 1 && r.rows.length ? h('section', { class: 'cands', 'aria-label': t('find.matchingCustomers') },
      h('h2', r.total > r.rows.length ? t('find.recentHidden', { n: r.rows.length }) : t('find.hidden')),
      r.rows.map((x) => h('button', { class: 'cand', onclick: () => hooks.go(hashOf.find(x.accountId)) },
        h('span', h('b', x.name || t('find.unnamed')), h('span', { class: 'muted' }, [x.city, x.state].filter(Boolean).join(', ') + (x.zip ? ` ${String(x.zip).slice(0, 3)}••` : ''))),
        h('span', { class: 'muted' }, [mask(x.email), tail(x.phone)].filter(Boolean).join(', ') || '—'),
        h('span', { class: 'muted' }, x.lastOrder ? (x.orders ? t('find.lastOrderedAll', { when: ago(x.lastOrder), n: x.orders }) : t('find.lastOrdered', { when: ago(x.lastOrder) }))
          : x.orders ? t('find.noOrdersAll', { n: x.orders }) : t('find.noOrders')),
        x.openCases || x.openExceptions ? h('span', { class: 'kind warn' }, t('find.openIssue')) : h('span', { class: 'chip' }, x.matched || t('find.match')))),
      h('p', { class: 'nc-not' }, createLink(t('find.noneOfThese')))) : null];
}

// "Order 00001, Mar 3, $20.00: A, B, C and 2 more." from the customer's latest order.
function lastOrder(lo) {
  const head = [t('find.orderNumber', { number: lo.number }), lo.at && date(lo.at), lo.total != null && money(lo.total)].filter(Boolean).join(', '), items = lo.items || [];
  if (!items.length) return t('find.lastOrderPlain', { head });
  return items.length > 3 ? t('find.lastOrderMore', { head, items: items.slice(0, 3).join(', '), more: String(items.length - 3) }) : t('find.lastOrderItems', { head, items: items.join(', ') });
}

// One customer: check two things the caller should know, then open their page (or the order the agent searched for).
function identityCard(x) {
  const k = F.check, zipOnFile = String(x.zip || '').replace(/\s/g, '').slice(0, 5).toLowerCase(), said = k.zip.replace(/\s/g, '').slice(0, 5).toLowerCase();
  const zipOk = zipOnFile ? said.length >= Math.min(5, zipOnFile.length) && said === zipOnFile : k.other;
  const zipBad = zipOnFile && said.length >= Math.min(5, zipOnFile.length) && said !== zipOnFile;
  const ok = zipOk && k.order, lo = x.latest;
  const open = (how) => { closeNewCustomer(); setIdentity(x.accountId, how); hooks.go(x.orderId ? hashOf.order(x.accountId, x.orderId) : hashOf.customer(x.accountId)); };
  return h('article', { class: 'idcard', 'aria-label': t('find.matchingCustomer') },
    h('div', { class: 'avatar', 'aria-hidden': 'true' }, initials(x.name)),
    h('div', { class: 'id-main' },
      h('h2', x.name || t('find.unnamed')),
      h('p', { class: 'muted' }, [[x.city, x.state].filter(Boolean).join(', '), x.business ? t('find.businessAccount') : null, x.matched && t('find.matchedOn', { what: x.matched.replace(/^(\w)/, (m) => m.toLowerCase()) })].filter(Boolean).join('. ') + '.'),
      h('p', { class: 'muted' }, [mask(x.email), tail(x.phone) && t('find.phoneTail', { tail: tail(x.phone) })].filter(Boolean).join(', ')),
      x.openCases || x.openExceptions ? h('p', { class: 'warn small' }, x.openCases && x.openExceptions ? t('find.alert.both', { n: x.openCases }) : x.openCases ? t('find.alert.cases', { n: x.openCases }) : t('find.alert.exception')) : null,
      h('ol', { class: 'verify' },
        h('li', zipOnFile ? [h('label', { for: 'fchk-zip' }, t('find.askZip'), h('small', t('find.askZipHint'))),
          h('div', { class: 'row' }, h('input', { id: 'fchk-zip', type: 'text', inputmode: 'numeric', maxlength: '10', data: { key: 'fchk-zip' }, value: k.zip, autocomplete: 'off', 'aria-describedby': 'fchk-zip-s',
            oninput: (e) => { k.zip = e.target.value; rerender(); } }),
            h('span', { id: 'fchk-zip-s', class: zipOk ? 'good' : zipBad ? 'err-inline' : 'muted', 'aria-live': 'polite' }, zipOk ? `✓ ${t('find.matches')}` : zipBad ? t('find.noMatch') : ''))]
          : h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: k.other, onchange: (e) => { k.other = e.target.checked; rerender(); } }), h('span', t('find.noZipOnFile')))),
        h('li', h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: k.order, onchange: (e) => { k.order = e.target.checked; rerender(); } }),
          lo ? h('span', t('find.describedLast'), h('small', lastOrder(lo)))
            : h('span', t('find.noOrdersYet'), h('small', t('find.noOrdersHint')))))),
      h('div', { class: 'id-acts' },
        h('button', { class: 'primary', disabled: !ok, onclick: () => open('checked') }, x.orderId ? t('find.openOrder') : t('find.openPage', { name: String(x.name || t('find.theirPage')).split(' ')[0] })),
        h('span', { class: 'muted small' }, ok ? t('find.confirmed') : t('find.bothChecks')),
        h('button', { class: 'link small', onclick: () => open('skipped') }, t('find.skip')))));
}

function side() {
  const mine = recent(), samples = demoList();
  const row = (x) => h('li', h('button', { class: 'pick', onclick: () => hooks.go(hashOf.find(x.accountId)) }, h('b', x.name), h('span', { class: 'muted' }, [x.city, x.state].filter(Boolean).join(', '))));
  return h('aside', { class: 'find-side' },
    mine.length ? [h('h2', t('find.recentlyOpened')), h('ul', { class: 'picks' }, mine.map(row))] : null,
    samples.length ? [h('h2', t('find.sampleCustomers')), h('ul', { class: 'picks' }, samples.map(row))] : null,
    h('h2', t('find.howTitle')),
    h('p', t('find.how1')),
    h('p', t('find.how2')),
    h('p', t('find.how3')));
}
