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
// The order's lines as one table: the order page's own (order.js, for an order past a screenful), and the one Edit, Cancel
// and Adjust work in (change.js), each adding the columns its action needs as inputs. A panel passes its columns as `cols`:
//   head(base, d, p, all): the header row, from the five columns every order shows;
//   row(d, p, l, at): a line's row, or its row and a note under it; `at` has what the table works out for the line;
//   more(d, p, { group, span }): rows after the lines (Edit's added products and delivery charge, its group's in a group's
//     table), `span` the table's number of columns;
//   show(d, p, l): whether a line shows, beside the search; tools(d, p): controls beside the search; above(d, p, all): a bar
//     between the search and the table (Cancel's filter and selection).
import { S, h, money, num, pill, r2, rerender } from './ui.js';
import { t } from './i18n.js';
import { lineThumb } from './order-view.js';
import { bundleTag } from './bundle-kit.js';
import { hashOf } from './routes.js';

// ---------- a big order: search and pages ----------
// An order can have thousands of lines. Past a screenful, the lines table gets a search (name, SKU or code) and pages of 100.
// Edit draws a table per delivery group (edit-view.js editCards): one search filters them all, and each pages on its own
// (`pages`, by group).
export const PAGE = 100, BIG = 10;
export const lv = () => { const v = (S.order.lv ||= { q: '', show: 'all', page: 0, anchor: null, pages: {} }); v.pages ||= {}; return v; };
// Inside a panel a bundle is one row, its main line's, and takes what the whole bundle can (bundleOf/capOf); its parts aren't rows.
export const bundleOf = (d, l) => (l.bundleId && l.bundleId === l.id ? (d.bundles || []).find((b) => b.id === l.id) || null : null);
export const capOf = (d, l, field) => { const b = bundleOf(d, l); return b ? b[field] ?? 0 : l[field] ?? 0; };
export const isPart = (l) => !!l.bundleId && l.bundleId !== l.id;
function shown(d, p, cols) {
  const v = lv(), ws = v.q.toLowerCase().split(/\s+/).filter(Boolean);
  return d.lines.filter((l) => (!p?.kind || !isPart(l)) && (!ws.length || ws.every((w) => `${l.name} ${l.sku || ''} ${l.code || ''}`.toLowerCase().includes(w)))
    && (!cols?.show || cols.show(d, p, l)));
}
function listBar(d, p, all, cols) {
  const v = lv();
  return h('div', { class: 'lbar' },
    h('label', { class: 'fld' }, h('span', t('order.findInOrder')), h('input', { type: 'search', placeholder: t('order.nameSkuCode'), value: v.q, data: { key: 'lq' }, autocomplete: 'off', oninput: (e) => { v.q = e.target.value; v.page = 0; v.pages = {}; rerender(); } })),
    cols?.tools ? cols.tools(d, p) : null,
    h('span', { class: 'muted small' }, all.length === d.lines.length ? t('order.nLines', { n: d.lines.length }) : t('order.nOfLines', { n: all.length, total: d.lines.length })),
    d.truncated ? h('span', { class: 'warn small' }, t('order.truncated', { n: d.lines.length })) : null);
}
// The search above a big order's lines, and a panel's bar under it (`above`), from the lines it finds (`every`).
const barOf = (d, p, cols, every) => [d.lines.length > BIG ? listBar(d, p, every, cols) : null, cols?.above ? cols.above(d, p, every) : null];
// The same, on its own: Edit draws it once, above its cards (edit-view.js editCards), whose tables leave it out (`bar: false`).
export const linesBar = (d, p, cols = null) => barOf(d, p, cols, shown(d, p, cols));
// A delivery group's name, which its card and its pages are named by: its ship-to's name, with its street (else its city) when
// another of the order's ship-tos has the same name, so that each can be told apart.
export function groupName(d, id) {
  const gs = d.groups || [], g = gs.find((x) => x.id === id), name = (x) => x?.name || t('order.deliveryGroup'), own = name(g);
  const where = g?.street || g?.city, twin = gs.some((x) => x !== g && name(x) === own);
  return twin && where ? `${own}, ${where}` : own;
}
const pageOf = (v, group) => (group == null ? v.page : v.pages[group] ?? 0);
// A group's pages are named for its ship-to (groupName), so each card's can be told apart; the order's own keep one name.
function pager(d, v, total, group = null) {
  const pages = Math.ceil(total / PAGE), at = Math.min(pageOf(v, group), Math.max(pages - 1, 0));
  const go = (n) => () => { if (group == null) v.page = n; else v.pages[group] = n; rerender(); };
  if (pages <= 1) return null;
  return h('nav', { class: 'pager', 'aria-label': group == null ? t('order.pagesOfLines') : t('order.pagesOfLinesFor', { name: groupName(d, group) }) },
    h('span', { class: 'muted small' }, t('order.range', { from: at * PAGE + 1, to: Math.min(total, (at + 1) * PAGE), total })),
    h('button', { class: 'ghost tiny', disabled: at === 0, onclick: go(0) }, t('order.first')), h('button', { class: 'ghost tiny', disabled: at === 0, onclick: go(at - 1) }, t('order.previous')),
    h('span', { class: 'small' }, t('order.pageOf', { n: at + 1, pages })),
    h('button', { class: 'ghost tiny', disabled: at >= pages - 1, onclick: go(at + 1) }, t('order.next')), h('button', { class: 'ghost tiny', disabled: at >= pages - 1, onclick: go(pages - 1) }, t('order.last')));
}

// The lines table. p is the open panel (null outside one), cols its columns (above).
// `at`, for a panel's row: the line's name cell, its quantity cell (with what was cancelled, shipped or returned), its amount
// (a bundle's is all of its priced lines'), its bundle and the order's lines by Id when it's one, `base()` (the five cells
// every order shows), its place among the lines shown (`i`, for a run of them) and how many columns the table has (`span`).
// With `group`, only that delivery group's lines (a line with none is the first group's), paged on their own, and `more`
// gets the group too; `bar: false` leaves the search (and `above`) out, for tables under one drawn on its own (linesBar).
// A `group` that's none of the order's (Edit's new ship-to, ship-cards.js) has no lines of its own: only `more`'s rows.
export function linesTable(d, p, cols = null, { group = null, bar = true } = {}) {
  const k = p?.kind, big = d.lines.length > BIG, v = lv(), every = shown(d, p, cols), first = d.groups?.[0]?.id ?? null;
  const all = group == null ? every : every.filter((l) => (l.groupId || first) === group);
  const from = big ? Math.min(pageOf(v, group), Math.max(Math.ceil(all.length / PAGE) - 1, 0)) * PAGE : 0, page = big ? all.slice(from, from + PAGE) : all;
  const base = [t('common.product'), t('common.status'), t('common.qty'), t('common.unitPrice'), t('common.amount')];
  const head = cols ? cols.head(base, d, p, all) : base;
  const rows = page.map((l, j) => {
    const qtyCell = h('span', num(l.qty), l.canceled || l.fulfilled || l.returned ? h('span', { class: 'muted small' }, ` (${[l.canceled && t('order.nCancelled', { n: l.canceled }), l.fulfilled && t('order.nShipped', { n: l.fulfilled }), l.returned && t('order.nReturned', { n: l.returned })].filter(Boolean).join(', ')})`) : null);
    // Outside an action, a product opens its own page: where it went (fulfillment, shipments, returns, changes).
    const b = k ? bundleOf(d, l) : null, byId = b ? new Map(d.lines.map((x) => [x.id, x])) : null;
    const name = h('td', h('div', { class: 'pline' }, lineThumb(l, l.name), h('div', h('b', k ? l.name : h('a', { href: hashOf.record(S.cust.id, 'OrderItemSummary', l.id) }, l.name)), b ? [' ', bundleTag(b)] : null,
      h('div', { class: 'muted small' }, [l.sku || l.code].filter(Boolean).join(' ')))));
    const amount = b ? r2(b.priced.reduce((s, id) => s + (Number(byId.get(id)?.adjusted ?? byId.get(id)?.lineAmount) || 0), 0)) : l.adjusted ?? l.lineAmount;
    const cells = () => [name, h('td', pill(l.status)), h('td', qtyCell), h('td', money(l.unitPrice)), h('td', money(amount))];
    return cols ? cols.row(d, p, l, { name, qtyCell, amount, b, byId, base: cells, all, i: from + j, span: head.length }) : h('tr', cells());
  });
  if (cols?.more) rows.push(...cols.more(d, p, { group, span: head.length }));
  const charges = (d.charges || []).filter((x) => (x.adjusted ?? x.lineAmount) > 0 && (group == null || (x.groupId || first) === group));
  const own = group == null || (d.groups || []).some((g) => g.id === group);
  if (!page.length && own) rows.unshift(h('tr', h('td', { colspan: String(head.length), class: 'muted' }, v.q.trim() ? t('order.noMatch', { q: v.q.trim() }) : t('order.noLines'))));
  return [...(bar ? barOf(d, p, cols, every) : []),
    h('div', { class: 'card tablecard' }, h('table', { class: 'lines' },
      h('thead', h('tr', head.map((x) => h('th', { class: x instanceof Node ? 'tg' : null }, x)))), h('tbody', rows),
      charges.length && !k ? h('tfoot', charges.map((x) => h('tr', h('td', { colspan: '4', class: 'muted' }, x.name), h('td', money(x.adjusted ?? x.lineAmount))))) : null)),
    big ? pager(d, v, all.length, group) : null];
}
