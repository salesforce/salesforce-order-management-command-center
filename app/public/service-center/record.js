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
// Record pages (#/c/<account>/r/<object>/<id>): any record around a customer or an order, opened inside OM Service Console instead of
// as a link out. A page is its key fields, the records it points at, and the lists that hang off it (each row opens in turn, so
// an agent can follow an order to its fulfillment order, its shipment and the items in it). Nothing links out to Salesforce:
// the agent stays in OM Service Console. Data is GET /api/cs/record/<object>/<id> (om-core-records.js, CS_RECORDS); this file only draws it. The order page shows
// the same lists for its order, loaded when it opens.
import { S, hooks, h, mount, j, money, num, pill, problem, date, dateTime } from './ui.js';
import { recordActions } from './record-actions.js';
import { hashOf } from './routes.js';
import { t } from './i18n.js';
import { isTrackingLink } from './data/tracking-link.js';

const nameOf = (c) => String(c.svc?.account?.Name || c.acct?.account?.Name || t('record.theirPage'));

// ---------- loading ----------
export async function loadRecord(obj, id) {
  const record = { obj, id, data: null, error: null, entries: null, act: null };
  S.rec = record;
  hooks.render();
  try {
    // A case's description and comments are read the way the conversations list reads them.
    const [d, talk] = await Promise.all([j(`/api/cs/record/${obj}/${id}`), obj === 'Case' ? j(`/api/cs/conversation/case/${id}`).catch(() => null) : null]);
    if (S.rec !== record) return;
    record.data = d; record.entries = talk?.entries ?? null;
    // Under another customer's address, the record goes to its own customer.
    if (d.accountId && S.cust && d.accountId.slice(0, 15) !== S.cust.id.slice(0, 15)) return location.replace(hashOf.record(d.accountId, obj, id, record.act?.kind));
  } catch (e) { if (S.rec === record) record.error = problem(e); }
  if (S.rec === record) hooks.render();
}

// ---------- rendering ----------
const skeleton = () => h('div', { class: 'card' }, h('div', { class: 'sk line w40' }), h('div', { class: 'sk line' }), h('div', { class: 'sk line w60' }));

export function renderRecord(el) {
  const c = S.cust, r = S.rec, first = nameOf(c).split(' ')[0];
  const back = (to, text) => h('button', { class: 'ghost', onclick: () => hooks.go(to) }, t('record.backTo', { text }));
  if (r.error) return mount(el, h('section', { class: 'ws' }, back(hashOf.customer(c.id), first), h('div', { class: 'err' }, r.error)));
  if (!r.data) return mount(el, h('section', { class: 'ws' }, back(hashOf.customer(c.id), first), skeleton()));
  const d = r.data, cur = d.currency || undefined, me = d.obj === 'Account';
  // Up one level: the parent it hangs off (a shipment's fulfillment order), else its order, else the customer.
  const parent = d.up ? { obj: d.up.obj, id: d.up.id, text: `${d.up.label.toLowerCase()} ${d.up.title || ''}`.trim() }
    : d.order && d.obj !== 'OrderSummary' ? { obj: 'OrderSummary', id: d.order.id, text: t('record.orderText', { number: d.order.number || '' }).trim() } : null;
  const crumbs = [h('a', { href: hashOf.customer(c.id) }, nameOf(c))];
  if (d.order && d.obj !== 'OrderSummary') crumbs.push(h('a', { href: hashOf.record(c.id, 'OrderSummary', d.order.id) }, t('record.orderCrumb', { number: d.order.number || '' }).trim()));
  if (d.up) crumbs.push(h('a', { href: hashOf.record(c.id, d.up.obj, d.up.id) }, `${d.up.label} ${d.up.title || ''}`.trim()));
  crumbs.push(h('span', { 'aria-current': 'page' }, me ? t('record.allRecords') : `${d.label} ${d.title || ''}`.trim()));
  const kids = d.fields.length ? h('section', { class: 'card' }, h('dl', { class: 'rf' }, d.fields.map((f) => h('div', h('dt', f.label), h('dd', fieldValue(c, f, cur)))))) : null;
  mount(el, h('section', { class: 'ws rec-page' },
    h('div', { class: 'ws-head' }, parent ? back(hashOf.record(c.id, parent.obj, parent.id), parent.text) : back(hashOf.customer(c.id), first),
      h('div', { class: 'ws-title' }, h('h2', me ? t('record.allRecordsFor', { name: d.title || nameOf(c) }) : `${d.label} ${d.title || ''}`.trim()), pill(d.status),
        d.obj === 'ProcessException' && hooks.askAgent ? h('button', { class: 'ghost tiny agent-ask', onclick: () => hooks.askAgent(t('record.diagnoseQuestion', { title: d.title || '' }),
          { ProcessException: [r.id], OrderSummary: d.order?.id }) }, t('record.askDiagnose')) : null)),
    h('nav', { class: 'crumbs', 'aria-label': t('record.whereYouAre') }, crumbs.flatMap((x, i) => (i ? [h('i', { 'aria-hidden': 'true' }, '›'), x] : [x]))),
    kids,
    me ? null : recordActions(c, d),
    d.obj === 'Case' ? caseTalk(r.entries) : null,
    relatedLists(c, d.related, cur, me ? { orders: hashOf.tab(c.id, 'orders'), cases: hashOf.tab(c.id, 'cases') } : {})));
}

function fieldValue(c, f, cur) {
  switch (f.kind) {
    case 'money': return money(f.value, cur);
    case 'num': return num(f.value);
    case 'date': return date(f.value);
    case 'time': return dateTime(f.value);
    case 'yes': return t('common.yes');
    case 'url': return isTrackingLink(f.value) ? h('a', { href: f.value, target: '_blank', rel: 'noopener' }, t('record.trackIt')) : String(f.value);
    case 'ref': return [f.obj ? h('a', { href: hashOf.record(c.id, f.obj, f.id) }, f.value || f.label) : f.value || '—', f.status ? pill(f.status) : null];
    default: return String(f.value);
  }
}

function caseTalk(entries) {
  return h('section', { class: 'card' }, h('h3', t('record.descAndComments')),
    entries == null ? h('p', { class: 'muted' }, t('record.notAvailableCase'))
      : entries.length ? h('div', { class: 'transcript' }, entries.map((e) => h('div', { class: 'msg them' }, h('div', { class: 'who-line' }, h('b', e.who || ''), ' ', h('span', { class: 'muted' }, e.at ? dateTime(e.at) : '')), h('div', { class: 'text' }, e.text))))
        : h('p', { class: 'muted' }, t('record.noDescOrComments')));
}

// Lists with rows come first, as cards; the empty ones are one line, so "nothing yet" reads as an answer without taking room.
export function relatedLists(c, lists, cur, all = {}) {
  const full = lists.filter((l) => l.rows?.length || l.error), none = lists.filter((l) => l.rows && !l.rows.length);
  return [full.length ? h('div', { class: 'rl-grid' }, full.map((l) => h('section', { class: 'card rl' },
    h('h3', l.label, l.rows ? h('span', { class: 'tab-n' }, l.more ? `${num(l.rows.length)}+` : num(l.rows.length)) : null),
    l.error ? h('div', { class: 'err' }, t('record.listError', { error: l.error })) : h('ul', { class: 'rl-list' }, l.rows.map((row) => relatedRow(c, l, row, cur))),
    l.more ? h('p', { class: 'muted small' }, t('record.showingNewest', { n: l.rows.length }), all[l.key] ? [' ', h('a', { href: all[l.key] }, t('record.allOf', { label: l.label.toLowerCase() }))] : null) : null))) : null,
  none.length ? h('p', { class: 'muted small rl-none' }, t('record.noneList', { list: none.map((l) => l.label.toLowerCase()).join(', ') })) : null];
}

function relatedRow(c, l, row, cur) {
  const text = row.title || l.label;
  return h('li', { class: 'rl-row' },
    h('div', { class: 'rl-main' }, row.open ? h('a', { href: hashOf.record(c.id, row.open.obj, row.open.id) }, text) : h('b', text), row.sub.length ? h('span', { class: 'muted small' }, row.sub.join(' · ')) : null),
    h('div', { class: 'rl-side' }, row.qty != null ? h('span', { class: 'muted' }, `× ${num(row.qty)}`) : null, pill(row.status), row.amount != null ? h('span', { class: 'amt' }, money(row.amount, row.cur || cur)) : null,
      row.at ? h('span', { class: 'muted small' }, date(row.at)) : null));
}

