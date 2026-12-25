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
// Find's Create a new customer: when the caller isn't found, the agent creates them inline, as a person account or as a
// business account with the caller as its contact. Nothing is saved until the duplicate check (the org's own duplicate rules,
// or the app's email and phone check where no rule covers the record) has come back for exactly what's typed; any edit clears
// it. Create sends customer.submit once (the button is off while it's out); Create anyway only after a rule that alerts.
import { S, hooks, h, j, act, problem, unsure, shell, stepAt, rerender } from './ui.js';
import { hashOf } from './routes.js';
// The card sits straight under Find's h1: its title is an h2 and its steps h3.
const step3 = (...a) => stepAt(3, ...a);
import { classifyQuery } from './data/om-core-find.js';
import { setIdentity } from './customer.js';
import { t } from './i18n.js';

const BLANK = { firstName: '', lastName: '', company: '', email: '', phone: '', street: '', city: '', state: '', postalCode: '', country: '', cFirstName: '', cLastName: '', cEmail: '', cPhone: '' };
const N = S.newCust = { open: false, kept: [], kind: 'person', f: { ...BLANK }, check: null, checking: false, busy: false, error: null, note: null };
let form = null, formP = null; // /api/cs/customer-form: { canCreate, person, business }

// Which record types this org gives a person and a business, asked once. Until it answers the link shows; a failure only
// means the form says so when opened.
function loadForm() {
  formP ||= j('/api/cs/customer-form').then((r) => { form = r; rerender(); }, (e) => { form = { error: problem(e) }; rerender(); });
  return formP;
}
export const canCreate = () => { loadForm(); return !form || !!form.error || (form.canCreate && !!(form.person || form.business)); };

// ---------- what Find asks for ----------
export const isOpen = () => N.open;
// `from` is the customer whose checks the agent came back from ("Not them?"): what they typed comes back only when that was a
// match of their own check, so one caller's details never reach the next.
export function openNewCustomer(q, from = null) {
  if (from && N.kept.includes(from)) { Object.assign(N, { open: true, kept: [], check: null, error: null, note: null }); return rerender(); }
  const c = classifyQuery(q), raw = String(q || '').trim(), f = { ...BLANK };
  // What the agent searched for fills what it can: an email, a phone (as typed), or a name: a person's, split at the last
  // space, or a business's company name.
  if (c.kind === 'email') f.email = f.cEmail = c.value;
  else if (c.kind === 'phone') f.phone = raw;
  else if (c.kind === 'name') { const w = c.value.split(' '); f.lastName = w.pop(); f.firstName = w.join(' '); f.company = c.value; }
  Object.assign(N, { open: true, f, check: null, checking: false, busy: false, error: null, note: null });
  loadForm();
  rerender();
}
// Closing to check a match (keep) remembers which customers the check matched, so "Not them?" on one brings the details back.
// Any other close (a new search, a customer's page opening) forgets them.
export function closeNewCustomer(keep = false) {
  if (N.open || !keep) Object.assign(N, { open: false, kept: keep && N.open ? (N.check?.dup.matches || []).map((m) => m.accountId) : [], check: null, error: null, note: null });
}
// Whether the create links show, and whether they're off: while a search runs, or before it starts (Find waits a moment
// after typing), the result on screen is the last search's, and opening the form over it would hide the new one's matches.
const searching = () => !!S.find?.loading || (!!S.find?.res && S.find.resQ !== S.find.q);
export const createState = () => ({ show: canCreate(), disabled: searching() });
// What a create link does: nothing while a search runs; else the form, with the details back if the agent is returning from
// a match's checks.
export function openFromSearch() {
  if (searching()) return;
  const from = S.find?.pick || null;
  if (from) hooks.go(hashOf.find());
  openNewCustomer(S.find?.q, from);
}
export function createLink(text, cls = 'link small') {
  const st = createState();
  return st.show ? h('button', { class: cls, disabled: st.disabled, title: st.disabled ? t('newCustomer.waitSearch') : null, onclick: openFromSearch }, text) : null;
}

// What a check shows: a block first (even when its match can't be read), then any match, seen or not, then all clear.
export const outcomeKind = (dup) => (dup.blocked ? 'blocked' : dup.matches.length || dup.hidden ? 'warn' : 'clear');
// A save the org refused for a duplicate that the check then can't show (the user can't read it): the refusal stays on screen.
export const withRefusal = (dup, e) => (dup.matches.length || dup.hidden ? dup
  : { ...dup, hidden: Math.max(1, e.duplicates?.length || 0), ...(e.allowSave === false && { blocked: true, allowSave: false }) });

// ---------- the inputs, as the gate and the check take them ----------
const kindNow = () => (N.kind === 'business' ? (form?.business ? 'business' : 'person') : form?.person ? 'person' : 'business');
function input() {
  const f = N.f, kind = kindNow(), address = { street: f.street, city: f.city, state: f.state, postalCode: f.postalCode, country: f.country };
  return kind === 'person'
    ? { kind, recordTypeId: form?.person?.recordTypeId ?? null, firstName: f.firstName, lastName: f.lastName, email: f.email, phone: f.phone, address }
    : { kind, recordTypeId: form?.business?.recordTypeId ?? null, company: f.company, phone: f.phone, address, contact: { firstName: f.cFirstName, lastName: f.cLastName, email: f.cEmail, phone: f.cPhone } };
}
const params = (b) => new URLSearchParams({ kind: b.kind, recordTypeId: b.recordTypeId || '', firstName: b.firstName || '', lastName: b.lastName || '', company: b.company || '', email: b.email || '',
  phone: b.phone || '', street: b.address.street, city: b.address.city, state: b.address.state, postalCode: b.address.postalCode, country: b.address.country,
  cFirstName: b.contact?.firstName || '', cLastName: b.contact?.lastName || '', cEmail: b.contact?.email || '', cPhone: b.contact?.phone || '' });

async function check() {
  const b = input(), key = JSON.stringify(b);
  Object.assign(N, { checking: true, check: null, error: null });
  rerender();
  try {
    const preview = await act({ op: 'customer.preview', ...b });
    const dup = await j(`/api/cs/duplicates?${params(b)}`);
    if (key === JSON.stringify(input())) N.check = { key, preview, dup }; // not if they typed while it ran
  } catch (e) { N.error = problem(e); }
  N.checking = false;
  rerender();
}
async function create(anyway) {
  const b = input();
  if (N.busy || !N.check || N.check.key !== JSON.stringify(b) || N.check.dup.blocked) return;
  Object.assign(N, { busy: true, error: null, note: null });
  rerender();
  try {
    const r = await act({ op: 'customer.submit', ...b, ...(anyway && { anyway: true }), confirm: true });
    setIdentity(r.accountId, 'created');
    Object.assign(N, { open: false, busy: false, check: null });
    return hooks.go(hashOf.customer(r.accountId));
  } catch (e) {
    N.busy = false;
    if (e.duplicates && anyway) N.error = t('newCustomer.ruleWontSave');
    else if (e.duplicates) {
      N.note = t('newCustomer.rulesRefused');
      await check();
      if (N.check) N.check.dup = withRefusal(N.check.dup, e);
      return rerender();
    }
    // No answer: whether they were created is unknown, so Create isn't offered again as is.
    else if (unsure(e)) { N.check = null; N.error = t('newCustomer.noAnswer'); }
    else N.error = problem(e);
  }
  rerender();
}

// ---------- rendering ----------
// `intro`: why the form is open (Find says what it didn't find).
export function newCustomer(intro = null) {
  if (!form) return h('p', { class: 'muted' }, t('common.loading'));
  if (form.error) return h('div', { class: 'err' }, form.error);
  if (!form.canCreate || (!form.person && !form.business)) return h('div', { class: 'note' }, t('newCustomer.cantCreate'));
  const kind = kindNow(), f = N.f;
  const field = (k, label, { req = false, type = 'text', wide = false, ...attrs } = {}) => h('label', { class: ['nc-f', wide && 'wide'] }, h('span', label, req ? h('b', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
    h('input', { type, data: { key: `nc-${k}` }, value: f[k], autocomplete: 'off', required: req, ...attrs,
      oninput: (e) => { f[k] = e.target.value; if (N.check || N.error || N.note) { Object.assign(N, { check: null, error: null, note: null }); rerender(); } } }));
  const address = [field('street', t('newCustomer.billingStreet'), { wide: true }), h('div', { class: 'nc-row four' }, field('city', t('common.city')), field('state', t('common.state')), field('postalCode', t('newCustomer.zip'), { inputmode: 'numeric' }), field('country', t('common.country')))];
  // The same card as every action: numbered steps, then a footer with Cancel and the main button; the check's outcome follows.
  const seg = form.person && form.business ? h('div', { class: 'seg', role: 'group', 'aria-label': t('newCustomer.kindLabel') }, [['person', t('newCustomer.person')], ['business', t('newCustomer.business')]].map(([v, label]) =>
    h('button', { class: kind === v ? 'on' : null, 'aria-pressed': String(kind === v), onclick: () => { N.kind = v; N.check = null; N.error = null; rerender(); } }, label))) : null;
  const steps = kind === 'person'
    ? [step3(1, t('newCustomer.whoTheyAre'), seg, h('div', { class: 'nc-row' }, field('firstName', t('newCustomer.firstName')), field('lastName', t('newCustomer.lastName'), { req: true })),
        h('div', { class: 'nc-row' }, field('email', t('common.email'), { type: 'email' }), field('phone', t('common.phone'), { inputmode: 'tel' }))), step3(2, t('newCustomer.billingAddress'), address)]
    : [step3(1, t('newCustomer.theBusiness'), seg, h('div', { class: 'nc-row' }, field('company', t('newCustomer.companyName'), { req: true }), field('phone', t('newCustomer.mainPhone'), { inputmode: 'tel' }))), step3(2, t('newCustomer.billingAddress'), address),
      step3(3, t('newCustomer.personCalling'), h('div', { class: 'nc-row' }, field('cFirstName', t('newCustomer.firstName')), field('cLastName', t('newCustomer.lastName'), { req: true })),
        h('div', { class: 'nc-row' }, field('cEmail', t('common.email'), { type: 'email' }), field('cPhone', t('common.phone'), { inputmode: 'tel' })))];
  return h('div', { class: 'newcust' }, shell({ level: 2, label: t('newCustomer.label'), title: t('newCustomer.title'), what: intro, body: steps,
    foot: [h('span', { class: 'muted small pv-est' }, t('newCustomer.footNote')),
      h('button', { class: 'ghost', onclick: () => { closeNewCustomer(); rerender(); } }, t('common.cancel')),
      h('button', { class: N.check ? null : 'primary', disabled: N.checking || N.busy, onclick: check }, N.checking ? t('newCustomer.checking') : N.check ? t('newCustomer.checkAgain') : t('newCustomer.checkDuplicates'))] }),
    N.note ? h('div', { class: 'note' }, N.note) : null,
    N.check ? outcome(N.check, kind) : null,
    N.error ? h('div', { class: 'err', role: 'alert' }, N.error) : null);
}

const ruleName = (r) => String(r || '').replace(/_/g, ' ');
function outcome({ preview, dup }, kind) {
  const f = N.f, who = kind === 'person' ? f.firstName.trim() || f.lastName.trim() : f.company.trim();
  const byApp = dup.checks.filter((c) => c.by === 'app');
  const nouns = [...new Set(byApp.map((c) => (c.record === 'contact' ? t('newCustomer.nounContacts') : kind === 'person' ? t('newCustomer.nounPeople') : t('newCustomer.nounBusinesses'))))];
  const appNote = byApp.length ? t('newCustomer.appNote', { kinds: nouns.length === 2 ? t('newCustomer.kindsOr', { a: nouns[0], b: nouns[1] }) : nouns[0] }) : null;
  const rules = [...new Set(dup.matches.filter((m) => m.by === 'org').map((m) => ruleName(m.rule)))]; // the ones that matched
  const busy = N.busy ? t('newCustomer.creating') : null, kindOf = outcomeKind(dup);
  const hidden = dup.hidden ? h('p', { class: 'muted small' }, t('newCustomer.hidden', { n: dup.hidden })) : null;
  const matches = dup.matches.map((m) => h('div', { class: 'cand nc-match' },
    h('span', h('b', m.name || t('newCustomer.unnamedAccount')), h('span', { class: 'muted' }, [m.city, m.state].filter(Boolean).join(', ') || '—')),
    h('span', { class: 'muted' }, m.by === 'app' ? t('newCustomer.appsCheck') : ruleName(m.rule)),
    h('span', { class: 'muted' }, m.record === 'contact' ? t('newCustomer.matchedContact') : kind === 'business' ? t('newCustomer.matchedCompany') : t('newCustomer.matched')),
    h('span', h('button', { class: 'small', onclick: () => hooks.go(hashOf.find(m.accountId)) }, t('newCustomer.checkItsThem')))));
  if (kindOf === 'clear') {
    const a = preview.account, c = preview.contact, bill = [a.BillingStreet, [a.BillingCity, a.BillingState].filter(Boolean).join(', '), a.BillingPostalCode, a.BillingCountry].filter(Boolean).join(' ');
    const rows = kind === 'person'
      ? [[t('newCustomer.creates'), t('newCustomer.personAccount')], [t('common.name'), [a.FirstName, a.LastName].filter(Boolean).join(' ')], [t('common.email'), a.PersonEmail], [t('common.phone'), a.Phone], [t('newCustomer.billing'), bill]]
      : [[t('newCustomer.creates'), t('newCustomer.businessAccount')], [t('newCustomer.company'), a.Name], [t('common.phone'), a.Phone], [t('newCustomer.billing'), bill], [t('newCustomer.contact'), [[c.FirstName, c.LastName].filter(Boolean).join(' '), c.Email, c.Phone].filter(Boolean).join(', ')]];
    return h('div', { class: 'nc-res ok', 'aria-live': 'polite' },
      h('b', byApp.length === dup.checks.length ? t('newCustomer.noDupApp') : t('newCustomer.noDupOrg')),
      appNote ? h('p', { class: 'muted small' }, appNote) : null,
      h('dl', rows.filter(([, v]) => v).map(([k, v]) => [h('dt', k), h('dd', v)])),
      h('div', { class: 'row' }, h('button', { class: 'primary', disabled: N.busy, onclick: () => create(false) }, busy || (who ? t('newCustomer.createWho', { who }) : t('newCustomer.createThem')))));
  }
  if (kindOf === 'blocked') return h('div', { class: 'nc-res stop', 'aria-live': 'polite' },
    h('b', t('newCustomer.alreadyCustomer'), rules.length ? h('span', { class: 'kind' }, rules.join(', ')) : null), h('p', t('newCustomer.noSecond')), matches, hidden);
  return h('div', { class: 'nc-res warn', 'aria-live': 'polite' },
    h('b', t('newCustomer.possibleDup'), rules.length ? h('span', { class: 'kind' }, rules.join(', ')) : null),
    h('p', byApp.length && !rules.length ? appNote : t('newCustomer.ruleWarns')), matches, hidden,
    h('div', { class: 'row' }, h('button', { disabled: N.busy, onclick: () => create(true) }, busy || t('newCustomer.createAnyway'))));
}
