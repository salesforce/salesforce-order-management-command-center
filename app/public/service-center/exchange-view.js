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
// Exchange's two cards (EXCHANGE_PANELS.exchange in exchange.js), laid out as New order lays its lines out (oobo.js products()),
// every amount in its row, from exchange-figures.js:
//  - Coming back: each unit that can come back (a bundle whole) with its price, and for what's picked its share of the
//    line's discounts and tax (comingBack) and what it's worth. The total that counts is Order Management's (returnValue of
//    the exchange's preview) while the preview is fresh; until then it's what the rows come to, about.
//  - Going out: each replacement as the store priced it (goingOut over freshBreakdown: only while the cart is the one for
//    what's entered), with its price and tax as fields the agent can raise (f.chg, "was" the store's under them once moved),
//    and the store's promotions read-only: lowering waits. Above it, the order's ship-to and when the replacements arrive
//    there (p.est, which priceReplacements asks for, shown only while it's for these replacements); under it, what they
//    cost as the store prices them, and after the agent's changes.
import { h, money, num, ratePct, rerender } from './ui.js';
import { t } from './i18n.js';
import { field, itemCell, intOr, pricingCell, unconfirm } from './panel-kit.js';
import { unitsOf, unitMax, goesWith, bundleTag, bundleNote } from './bundle-kit.js';
import { estimateText } from './oobo.js';
import { dash, fixed, under, was, focusKey } from './edit-view.js';
import { returnValue } from './returns.js';
import { comingBack, goingOut, freshBreakdown, cartKey } from './exchange-figures.js';

// A card's head: its h5 (the panel's steps are h4s), and what goes beside it.
const head = (title, ...beside) => h('div', { class: 'xc-head' }, h('h5', title), ...beside);

// ---------- coming back ----------
// `om` is Order Management's preview of the exchange while it's fresh (null otherwise), for the total.
export function comingBackCard(d, p, om = null) {
  const f = p.f, cb = comingBack(d, f.qty), byId = new Map(cb.rows.map((x) => [x.id, x])), picked = cb.rows.some((x) => x.qty > 0);
  const rows = unitsOf(d).map((u) => {
    const l = u.kind === 'bundle' ? u.main : u.line, b = u.kind === 'bundle' ? u.bundle : null, n = unitMax(d, u, 'returnable'), x = byId.get(l.id), on = x?.qty > 0;
    const row = h('tr', { class: n > 0 ? null : 'locked' }, itemCell(l, l.sku || l.code || '', b ? [h('b', l.name), ' ', bundleTag(b)] : null), h('td', num(n)),
      h('td', n > 0 ? field({ key: `xq:${l.id}`, value: f.qty[l.id] ?? '', placeholder: '0', label: t('exchange.howManyBack', { name: l.name }), max: n, set: (v) => { f.qty[l.id] = v; } }) : dash()),
      h('td', { class: 'r' }, money(l.unitPrice)),
      h('td', { class: 'r' }, on ? money(x.disc) : dash()),
      h('td', { class: 'r' }, on ? [money(x.tax), x.rate != null ? h('div', { class: 'muted small' }, ratePct(x.rate)) : null] : dash()),
      h('td', { class: 'r' }, on ? h('b', money(x.worth)) : dash()));
    return b ? [row, bundleNote(n > 0 ? goesWith(d, b, Math.max(1, Math.min(n, intOr(f.qty[l.id], 1))), 'returnable', t('exchange.comesBackWith')) : b.why.returnable || t('exchange.nothingBack'), 7, !n)] : row;
  });
  const total = om ? h('b', money(returnValue(om))) : h('b', t('exchangeView.about', { amount: money(cb.worth) }));
  return h('section', { class: 'card tablecard xcard', 'aria-label': t('exchangeView.comingBack') }, head(t('exchangeView.comingBack')),
    h('table', { class: 'lines' },
      h('thead', h('tr', h('th', t('common.product')), h('th', t('exchange.canComeBack')), h('th', t('exchange.comingBack')), h('th', { class: 'r' }, t('exchangeView.price')),
        h('th', { class: 'r' }, t('exchangeView.discounts')), h('th', { class: 'r' }, t('common.tax')), h('th', { class: 'r' }, t('exchangeView.worth')))),
      h('tbody', rows),
      om || picked ? h('tfoot', h('tr', h('td', { colspan: '6' }, t('exchange.worth'), om ? null : h('div', { class: 'muted small' }, t('exchangeView.untilPreview'))),
        h('td', { class: 'r' }, total))) : null));
}

// ---------- going out ----------
// When the replacements arrive at the ship-to: the estimate's main line and its first detail, or why there's none, muted.
// Only while it's for the replacements as they're entered now.
function arrival(p, bd) {
  const e = p.est;
  if (!e?.r || e.key !== cartKey(p.f)) return null;
  const names = new Map((bd?.lines || []).map((x) => [x.sku, x.name])), est = estimateText(e.r.est, (sku) => names.get(sku) || null);
  if (est) return h('div', { class: 'xc-est' }, h('b', { class: 'small' }, est.main), est.detail[0] ? h('span', { class: 'muted small' }, est.detail[0]) : null);
  const why = e.r.missing ? t('oobo.noDate', { why: e.r.missing }) : e.r.note ? t('oobo.noEstimate', { note: e.r.note }) : null;
  return why ? h('p', { class: 'xc-note muted small' }, why) : null;
}
// Null with no replacements.
export function goingOutCard(d, p) {
  const f = p.f, c = p.cart;
  if (!f.repl.length) return null;
  const bd = freshBreakdown(p), out = goingOut(bd, f), wait = () => (c?.busy ? pricingCell() : dash());
  const g = d.groups?.[0], place = [g?.city, g?.state].filter(Boolean).join(', ');
  const shipsTo = g && place ? h('span', { class: 'muted small' }, t('exchangeView.shipsTo', { name: g.name || t('order.deliveryGroup'), place })) : null;
  const untaxed = out.rows.some((x) => x.priced) && out.rows.every((x) => !x.priced || x.store.tax < 0.005);
  // A replacement's ✕ hands focus to the next one's (or the one before), and from the last to the product search, so focus
  // never drops to the page once the row is gone.
  const remove = (r, i) => {
    const near = f.repl[i + 1] || f.repl[i - 1];
    f.repl = f.repl.filter((y) => y !== r); unconfirm(); rerender();
    focusKey(...(near ? [`xr:${near.productId}`] : []), 'pq');
  };
  const rows = out.rows.map((x, i) => {
    const r = f.repl[i], s = x.store, typed = f.chg?.[x.productId] || {}, set = (k) => (v) => { ((f.chg ||= {})[x.productId] ||= {})[k] = v; };
    return h('tr', { class: 'added' },
      h('td', h('b', x.name), h('div', { class: 'muted small' }, x.sku || '')),
      h('td', field({ key: `rq:${x.productId}`, value: r.quantity, label: t('exchange.howMany', { name: x.name }), set: (v) => { r.quantity = v; } })),
      h('td', { class: 'r' }, x.priced ? [field({ key: `xp:${x.productId}`, value: typed.price ?? fixed(s.unit), step: '0.01', placeholder: fixed(s.unit), label: t('exchangeView.priceOf', { name: x.name }), set: set('price') }),
        under(was(x.unit, s.unit))] : wait()),
      h('td', { class: 'r' }, x.priced ? (s.disc >= 0.005 ? [money(s.disc), under(s.promos.filter(Boolean).join(', '))] : dash()) : wait()),
      h('td', { class: 'r' }, x.priced ? [field({ key: `xt:${x.productId}`, value: typed.tax ?? fixed(x.tax), step: '0.01', placeholder: fixed(x.tax), label: t('exchangeView.taxOn', { name: x.name }), set: set('tax') }),
        under(x.how !== 'typed' && s.rate != null ? ratePct(s.rate) : null, was(x.tax, s.tax))] : wait()),
      h('td', { class: 'r' }, x.priced ? h('b', money(x.total)) : wait()),
      h('td', h('button', { class: 'ghost tiny', 'aria-label': t('exchange.remove', { name: x.name }), data: { key: `xr:${x.productId}` }, onclick: () => remove(r, i) }, '✕')));
  });
  const raised = out.raise >= 0.005;
  return h('section', { class: 'card tablecard xcard', 'aria-label': t('exchangeView.goingOut') }, head(t('exchangeView.goingOut'), shipsTo), arrival(p, bd),
    untaxed ? h('p', { class: 'xc-note muted small' }, t('exchangeView.noStoreTax')) : null,
    h('table', { class: 'lines' },
      h('thead', h('tr', h('th', t('common.product')), h('th', t('common.qty')), h('th', { class: 'r' }, t('exchangeView.price')), h('th', { class: 'r' }, t('exchangeView.discounts')),
        h('th', { class: 'r' }, t('common.tax')), h('th', { class: 'r' }, t('exchangeView.theyPay')), h('th', ''))),
      h('tbody', rows),
      bd ? h('tfoot', h('tr', h('td', { colspan: '5' }, t('exchange.replacementsTotal')), h('td', { class: 'r' }, raised ? money(out.cost) : h('b', money(out.cost))), h('td')),
        raised ? h('tr', h('td', { colspan: '5' }, t('exchangeView.afterChanges')), h('td', { class: 'r' }, h('b', money(out.after))), h('td')) : null) : null));
}
