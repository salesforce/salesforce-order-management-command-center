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
// A customer's cases and process exceptions (the Cases and Exceptions tabs), and the same rows for one order. Cases come
// from /api/cs/cases/:id and expand into their description and comments; exceptions come grouped from /api/cs/exceptions/:id
// (one order can carry thousands of the same one) and expand into their newest rows. Both are open first, then newest.
import { hooks, h, j, num, date, ago, age, pill, problem, byDate, recLink, rerender } from './ui.js';
import { reasonOf } from './track.js'; // Description when Message is a template
import { hashOf } from './routes.js';
import { t, locale } from './i18n.js';

const open = new Map(); // case or group key → { loading, entries, error } | true

// ---------- cases ----------
export function casesView(c, list, { empty = t('records.noCases'), order = true } = {}) {
  if (list === null) return h('p', { class: 'muted' }, t('records.orgNoCases'));
  const rows = [...list].sort((a, b) => Number(a.IsClosed) - Number(b.IsClosed) || byDate('CreatedDate')(a, b));
  if (!rows.length) return h('p', { class: 'muted' }, empty);
  return h('ol', { class: 'recs' }, rows.map((x) => {
    const o = open.get(x.Id);
    return h('li', { class: ['rec', !x.IsClosed && 'live'] },
      h('button', { class: 'rec-head', 'aria-expanded': String(!!o), onclick: () => toggleCase(x) },
        h('span', { class: 'rec-ic', 'aria-hidden': 'true' }, '🗂️'),
        h('span', { class: 'rec-main' }, h('b', x.Subject || t('records.case')), h('span', { class: 'muted' }, ` ${x.CaseNumber}`),
          h('span', { class: 'rec-sub' }, [x.Type, x.Origin, x.Priority && t('records.priority', { priority: x.Priority }), x.Owner?.Name].filter(Boolean).join(' · '))),
        h('span', { class: 'rec-side' }, pill(x.Status), h('span', { class: 'muted small' }, date(x.CreatedDate)))),
      o ? h('div', { class: 'rec-body' },
        order && x.order ? h('p', { class: 'small' }, t('records.about', { order: h('button', { class: 'link', onclick: () => hooks.go(hashOf.order(c.id, x.order.id)) }, t('records.orderNum', { number: x.order.number || '' })),
          activity: h('a', { href: hashOf.order(c.id, x.order.id, 'activity') }, t('records.activity')), timeline: h('a', { href: hashOf.order(c.id, x.order.id, 'timeline') }, t('records.timeline')) })) : null,
        o.loading ? [h('div', { class: 'sk line' }), h('div', { class: 'sk line w60' })] : o.error ? h('div', { class: 'err' }, o.error)
          : o.entries?.length ? h('div', { class: 'transcript' }, o.entries.map((e) => h('div', { class: 'msg them' }, h('div', { class: 'who-line' }, h('b', e.who || ''), ' ', h('span', { class: 'muted' }, e.at ? ago(e.at) : '')), h('div', { class: 'text' }, e.text))))
          : h('p', { class: 'muted' }, t('records.noDescOrComments')),
        h('div', { class: 'row small' }, x.IsClosed && x.ClosedDate ? h('span', { class: 'muted' }, t('records.closed', { date: date(x.ClosedDate) })) : h('span', { class: 'muted' }, t('records.open', { age: age(x.CreatedDate) })),
          h('a', { href: hashOf.record(c.id, 'Case', x.Id) }, t('records.caseDetails')))) : null);
  }));
}
async function toggleCase(x) {
  if (open.has(x.Id)) { open.delete(x.Id); return rerender(); }
  open.set(x.Id, { loading: true }); rerender();
  try { const r = await j(`/api/cs/conversation/case/${x.Id}`); open.set(x.Id, { entries: r.entries }); }
  catch (e) { open.set(x.Id, { error: problem(e) }); }
  rerender();
}

// ---------- exceptions ----------
// Agentforce reads the exceptions itself (their messages aren't sent): the question carries the group's Ids and its order.
export const diagnose = (g) => hooks.askAgent(t(g.count > 1 ? 'records.diagnoseMany' : 'records.diagnoseOne', { category: g.category || t('records.process'), number: g.order.number || '' }),
  { ProcessException: g.rows.map((r) => r.id).filter(Boolean).slice(0, 5), OrderSummary: g.order.id });
// Diagnose with Agentforce, on a page that has the agent.
const askButton = (g) => (hooks.askAgent ? h('p', h('button', { class: 'ghost tiny agent-ask', onclick: () => diagnose(g) }, t('records.askDiagnose'))) : null);
export function exceptionsView(c, data, { empty = t('records.noExceptions'), order = true } = {}) {
  if (!data || data.groups === null) return h('p', { class: 'muted' }, t('records.orgNoExceptions'));
  if (!data.groups.length) return h('p', { class: 'muted' }, empty);
  return [h('ol', { class: 'recs' }, data.groups.map((g) => {
    const key = `${g.order.id}|${g.category}|${g.status}`, isOpen = open.has(key);
    return h('li', { class: ['rec', g.open && 'warn'] },
      h('button', { class: 'rec-head', 'aria-expanded': String(isOpen), onclick: () => { if (isOpen) open.delete(key); else open.set(key, true); rerender(); } },
        h('span', { class: 'rec-ic', 'aria-hidden': 'true' }, g.open ? '⚠️' : '✓'),
        h('span', { class: 'rec-main' }, h('b', g.category || t('records.exception')), g.count > 1 ? h('span', { class: 'count' }, `×${num(g.count)}`) : null,
          order ? h('span', { class: 'muted' }, t('records.onOrder', { number: g.order.number || '' })) : null,
          h('span', { class: 'rec-sub' }, [g.priority && t('records.priority', { priority: g.priority }), g.severity && g.severity !== g.priority && t('records.severity', { severity: g.severity })].filter(Boolean).join(' · ')),
          reasonOf(g) ? h('span', { class: 'rec-snip' }, reasonOf(g)) : null),
        h('span', { class: 'rec-side' }, pill(g.status), h('span', { class: 'muted small' }, ago(g.at)))),
      isOpen ? h('div', { class: 'rec-body' },
        order ? h('p', { class: 'small' }, t('records.openOrSee', { open: h('button', { class: 'link', onclick: () => hooks.go(hashOf.order(c.id, g.order.id)) }, t('records.openOrder', { number: g.order.number || '' })),
          timeline: h('a', { href: hashOf.order(c.id, g.order.id, 'timeline') }, t('records.timeline')) })) : null,
        askButton(g),
        h('table', { class: 'lines' }, h('thead', h('tr', [t('records.colException'), t('common.status'), t('records.colRaised'), t('records.colOn'), t('records.case')].map((tx) => h('th', tx)))),
          h('tbody', g.rows.map((r) => h('tr', h('td', h('b', recLink('ProcessException', r.id, r.number || '—')), reasonOf(r) && reasonOf(r) !== reasonOf(g) ? h('div', { class: 'muted small' }, reasonOf(r)) : null), h('td', pill(r.status)),
            h('td', h('span', { title: new Date(r.at).toLocaleString(locale()) }, ago(r.at))), h('td', r.attachedTo ? recLink(r.attachedTo.type, r.attachedTo.id, r.attachedTo.name || '—') : '—'),
            h('td', recLink('Case', r.case?.id, r.case?.number || '—')))))),
        g.count > g.rows.length ? h('p', { class: 'muted small' }, t('records.showingOf', { shown: String(g.rows.length), total: g.count })) : null) : null);
  })), data.truncated ? h('p', { class: 'muted small' }, t('records.showingGroups')) : null];
}
