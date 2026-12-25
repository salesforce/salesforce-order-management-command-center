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
// The bottom of the customer's page (tracker.js): the last 90 days, less what the page already shows. Everything leads somewhere: an order opens on its own page,
// and the full lists are #/c/<id>/orders, /cases, /exceptions and /conversations.
import { h, money, date, pill, byDate } from './ui.js';
import { convRow } from './customer.js';
import { hashOf } from './routes.js';
import { t } from './i18n.js';

const DAY = 864e5, within = (d, days) => !!d && Date.now() - new Date(d) <= days * DAY;
const when = (o) => o.OrderedDate || o.CreatedDate;
const link = (text, hash) => h('a', { href: hash }, text);
// The three ways into one order, the same everywhere on this page.
const orderLinks = (c, o) => h('span', { class: 'olinks' }, link(t('horizons.details'), hashOf.order(c.id, o.Id)), link(t('horizons.activity'), hashOf.order(c.id, o.Id, 'activity')), link(t('horizons.timeline'), hashOf.order(c.id, o.Id, 'timeline')));

// ---------- the last 90 days ----------
// What happened lately that the page doesn't already show: orders other than the tracker's and its side rail's (`above`),
// returns, conversations and closed cases. Only the parts with something in them; when none have, one line. Then the lists.
export function recent(c, above = new Set()) {
  const rest = (c.svc.orders || []).filter((o) => within(when(o), 90) && !above.has(o.Id)).sort(byDate('OrderedDate', 'CreatedDate'));
  const conv = (c.conv?.items || []).filter((x) => x.kind !== 'case' && within(x.at, 90));
  const closed = (c.cases?.cases || []).filter((x) => x.IsClosed && within(x.CreatedDate, 90));
  const returns = (c.svc.returns?.list || []).filter((x) => within(x.CreatedDate, 90));
  const part = (title, body) => h('div', { class: 'bg-part' }, h('h3', title), body);
  const parts = [
    rest.length ? part(t('horizons.otherOrders'), h('ul', { class: 'log' }, rest.map((o) => h('li',
      h('a', { class: 'log-main', href: hashOf.order(c.id, o.Id) }, h('b', o.OrderNumber), h('span', { class: 'muted' }, ` ${date(when(o))}`)),
      h('b', { class: 'r' }, money(o.GrandTotalAmount)), h('span', pill(o.Status)), orderLinks(c, o))))) : null,
    returns.length ? part(t('common.returns'), h('ul', { class: 'log' }, returns.map((x) => h('li',
      h('a', { class: 'log-main', href: hashOf.record(c.id, 'ReturnOrder', x.Id) }, h('b', x.ReturnOrderNumber || t('horizons.return')), h('span', { class: 'muted' }, ` ${date(x.CreatedDate)}`)),
      h('b', { class: 'r' }, money(x.GrandTotalAmount)), h('span', pill(x.Status), x.OrderSummary?.OrderNumber ? h('span', { class: 'muted small' }, ' ', t('horizons.order', { number: x.OrderSummary.OrderNumber })) : null))))) : null,
    c.err.conv ? part(t('horizons.conversations'), h('div', { class: 'err' }, c.err.conv)) : conv.length ? part(t('horizons.conversations'), h('ol', { class: 'timeline' }, conv.slice(0, 6).map(convRow))) : null,
    closed.length ? part(t('horizons.closedCases'), h('ul', { class: 'log' }, closed.map((x) => h('li',
      h('a', { class: 'log-main', href: hashOf.record(c.id, 'Case', x.Id) }, h('b', x.Subject || t('horizons.caseN', { number: x.CaseNumber }))), h('span', { class: 'muted r' }, date(x.CreatedDate)),
      h('span', { class: 'muted' }, x.order ? t('horizons.caseAbout', { number: x.CaseNumber, order: link(x.order.number ? t('horizons.orderLink', { number: x.order.number }) : t('horizons.orderBare'), hashOf.order(c.id, x.order.id)) }) : t('horizons.caseN', { number: x.CaseNumber })))))) : null].filter(Boolean);
  const loading = !c.conv && !c.err.conv || !c.cases;
  return h('section', { class: 'tk-bg', 'aria-labelledby': 'bg-recent' },
    h('h2', { id: 'bg-recent' }, t('horizons.last90')),
    parts.length ? h('div', { class: 'bg-parts' }, parts) : loading ? h('div', { class: 'sk line w60' }) : h('p', { class: 'muted' }, t('horizons.nothingElse')),
    h('nav', { class: 'more', 'aria-label': t('horizons.everything') },
      link(c.acct?.value ? t('horizons.allNOrders', { n: c.acct.value.orders }) : t('horizons.allOrders'), hashOf.tab(c.id, 'orders')),
      link(c.cases?.cases ? t('horizons.allNCases', { n: c.cases.cases.length }) : t('horizons.allCases'), hashOf.tab(c.id, 'cases')),
      link(t('horizons.allExceptions'), hashOf.tab(c.id, 'exceptions')),
      link(c.conv ? t('horizons.allNConversations', { n: c.conv.items.length }) : t('horizons.allConversations'), hashOf.tab(c.id, 'conversations')),
      link(t('horizons.allRelated'), hashOf.record(c.id, 'Account', c.id))));
}
