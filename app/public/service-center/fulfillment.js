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
// The order page's fulfillment panels: Cancel here (what a warehouse holds, cancelled on the order too), Move (to other
// locations), Mark fulfilled (what the warehouse sent, closed with its shipment), Fulfil (fulfillment orders where routing
// didn't make one) and Reship (a replacement at no charge, the Create Reship Order flow). Order Management has no preview for
// these, so each shows the panel's own: the lines, stock at every location, for a cancel the refund worked out from the lines,
// and for Mark fulfilled what the org's invoicing then charges. The calls are om-actions-fulfillment.js. A bundle is one
// row, by its main line, and goes whole: its main line with its parts (bundle-kit.js); one Order Management split over two
// fulfillment orders is shown and not changed from either. In Move and Fulfil each row can go from (or to) a location of its
// own, and each location becomes a fulfillment order; a bundle goes to one. So in Reship: one reship per location.
import { h, money, num, date, rowsTable, rerender } from './ui.js';
import { field, itemCell, select, check, reasonPicker, reasonsOf, textField, intOr, estimate, estimateRows, refundRow, creditRow, locationPicker, locationOf, loadStock, stockText, stockGrid, stockRow,
  placeOf, placed, itemLocation, unconfirm } from './panel-kit.js';
import { t } from './i18n.js';
import { unitsOf, unitMax, picksOf, overUnits, goesWith, bundleTag, bundleNote, recUnits, recPicks, recWith } from './bundle-kit.js';
import { hashOf } from './routes.js';
import { isTrackingLink } from './data/tracking-link.js';

const lineOf = (d, oisId) => d.lines.find((l) => l.id === oisId) || null;
const foLink = (d, id, text = t('fulfillment.openIt')) => (id ? h('a', { href: hashOf.record(d.order.AccountId, 'FulfillmentOrder', id) }, text) : '—');
const qty = (p, x, label, max = null) => field({ key: `fq:${x.id}`, value: p.f.qty[x.id] ?? '', placeholder: '0', label, max, set: (v) => { p.f.qty[x.id] = v; } });
const head = (cols) => h('thead', h('tr', cols.map((c) => h('th', c))));
const table = (cols, rows) => h('div', { class: 'card tablecard' }, h('table', { class: 'lines' }, head(cols), h('tbody', rows)));
const count = (n) => t('common.nItems', { n });

// A fulfillment order's lines as units; each unit's key (its line, a bundle's main line) and how many it has (`avail`).
const onFo = (x) => x.qty;
const foUnits = (d, fo) => recUnits(fo.lines, d.bundles, onFo);
const keyOf = (u) => (u.kind === 'bundle' ? u.main.id : u.line.id);
const foMax = (u, avail = onFo) => (u.kind === 'bundle' ? (u.unit.split ? 0 : u.unit.units) : avail(u.line));
// What the inputs pick, as the fulfillment order's lines: a bundle's every line by its share. at(key) adds where a unit goes.
function foPicked(d, fo, q, at = () => null) {
  return foUnits(d, fo).flatMap((u) => { const k = intOr(q[keyOf(u)], 0);
    if (k <= 0 || (u.kind === 'bundle' && u.unit.split)) return [];
    return (u.kind === 'line' ? [{ line: u.line, quantity: k }] : recPicks(u, k, onFo)).map((x) => ({ id: x.line.id, orderItemSummaryId: x.line.orderItemSummaryId, quantity: x.quantity, ...at(keyOf(u)) })); });
}
// The lines Move and Fulfil send, each with where it goes. An order line's unit is its bundle's main line, or itself.
const foPlaced = (d, p, fo) => foPicked(d, fo, p.f.qty, (k) => placed(d, p, k));
const unitKey = (d, id) => lineOf(d, id)?.bundleId || id;
const orderPlaced = (d, p) => picksOf(d, p.f.qty, 'toFulfill').map((x) => ({ ...x, ...placed(d, p, unitKey(d, x.id)) }));
// "What happens", one row per location: how many go there, by its name.
function perPlace(lines, d, row, other) {
  const m = new Map();
  for (const x of lines) m.set(x.locationId, (m.get(x.locationId) || 0) + x.quantity);
  return [...m].map(([id, n]) => row(count(n), locationOf(d, id)?.name || other));
}
const foLinks = (d, ids, label) => (ids?.length ? ids.map((id) => [label, foLink(d, id)]) : [[label, '—']]);
// A row's own location and its stock there, for Move (to) and Fulfil (from).
const placeCell = (d, p, key, l, want, opts) => h('td', h('div', { class: 'itemloc' }, itemLocation(d, p, key, opts), stockText(p, l || {}, want, placeOf(p, key))));
function overFo(d, fo, q) {
  for (const u of foUnits(d, fo)) {
    const k = intOr(q[keyOf(u)], 0), n = foMax(u);
    if (k <= n) continue;
    if (u.kind === 'bundle' && u.unit.split) return u.unit.why;
    return t('fulfillment.atMostOn', { n, name: u.kind === 'bundle' ? u.bundle.name : u.line.name });
  }
  return null;
}
const allOn = (d, fo) => Object.fromEntries(foUnits(d, fo).filter((u) => foMax(u) > 0).map((u) => [keyOf(u), String(foMax(u))]));
// One row per unit: a bundle's main line with its tag, and under it what goes with it, or why it can't.
function foRows(d, p, fo, { cells, lead, avail = onFo }) {
  return foUnits(d, fo).map((u) => {
    const x = u.kind === 'bundle' ? u.main : u.line, n = foMax(u, avail), name = u.kind === 'bundle' ? [h('b', u.bundle.name), ' ', bundleTag(u.bundle)] : null;
    const row = h('tr', { class: n > 0 ? null : 'locked' }, itemCell(x, null, name), ...cells(u, x, n));
    if (u.kind === 'line') return row;
    return [row, bundleNote(u.unit.split ? u.unit.why : n > 0 ? recWith(u, Math.max(1, Math.min(n, intOr(p.f.qty[x.id], 1))), onFo, lead) : u.bundle.why?.toReship || t('fulfillment.nothingNow'), cells(u, x, n).length + 1, !n || u.unit.split)];
  });
}
// The order lines and quantities what's picked stands for (and where each goes), for the stock grid and estimates.
const asOrder = (d, lines) => lines.map((x) => [lineOf(d, x.orderItemSummaryId), x.quantity, x.locationId]).filter(([l]) => l);
// Mark fulfilled: what a fulfillment order still has on it, all of each, and whether it's a store pickup (which closes as
// Picked Up, at the store). An expected delivery is a day, typed in the date picker.
const onIt = (fo) => (fo?.lines || []).filter((x) => x.qty > 0);
const pickup = (fo) => /pickup/i.test(fo?.type || '');
const dayField = (key, value, label, set) => h('label', { class: 'fld' }, h('span', label),
  h('input', { type: 'date', value: value || '', data: { key }, oninput: (e) => { set(e.target.value); unconfirm(); rerender(); } }));

export const FULFILLMENT_PANELS = {
  focancel: {
    scope: 'fo', get label() { return t('fulfillment.focancel.label'); }, get verb() { return t('fulfillment.focancel.verb'); }, can: (d, fo) => !!fo?.open, get why() { return t('fulfillment.openWhy'); },
    get what() { return t('fulfillment.focancel.what'); },
    init: () => ({ reason: '', qty: {}, shipping: false }),
    request: (p, d, fo) => ({ op: 'focancel.preview', fulfillmentOrderId: fo.id, orderSummaryId: d.order.Id, reason: p.f.reason, shippingReduction: p.f.shipping, lines: foPicked(d, fo, p.f.qty) }),
    missing: (p, d, b, fo) => overFo(d, fo, p.f.qty) || (!b.lines.length ? t('fulfillment.focancel.chooseQty') : !p.f.reason ? t('fulfillment.chooseReason') : null),
    controls: (c, d, p, fo) => [reasonPicker('reason', p.f.reason, reasonsOf(d, 'cancel'), t('common.reason'), (v) => { p.f.reason = v; }), check(t('fulfillment.refundDelivery'), p.f.shipping, (v) => { p.f.shipping = v; }),
      h('button', { class: 'ghost', onclick: () => { Object.assign(p.f.qty, allOn(d, fo)); p.confirm = false; rerender(); } }, t('fulfillment.cancelEverything'))],
    table: (d, p, fo) => table([t('common.product'), t('fulfillment.colAtWarehouse'), t('common.cancel')], foRows(d, p, fo, { lead: t('fulfillment.cancelsWithIt'),
      cells: (u, x, n) => [h('td', num(n)), h('td', n > 0 ? qty(p, x, t('fulfillment.cancelHowMany', { name: u.kind === 'bundle' ? u.bundle.name : x.name }), n) : h('span', { class: 'muted' }, '—'))] })),
    money: (d, p, raw, fo, b) => estimateRows(estimate(d, b.lines.map((x) => [x.orderItemSummaryId, x.quantity])), t('fulfillment.takesOff')),
    // Where the money goes, from the same estimate: what comes off the order, as a cancel's would.
    bal: (d, p, raw, fo, b) => ({ grandTotal: estimate(d, b.lines.map((x) => [x.orderItemSummaryId, x.quantity])).total }),
    previewTitle: () => t('fulfillment.estimate'),
    result: (r, d) => h('div', h('p', r.cancelled ? t('fulfillment.cancelledOn', { number: d.order.OrderNumber }) : t('fulfillment.releasedNotCancelled')),
      rowsTable([[t('fulfillment.released'), t('common.yes')], [t('common.changeOrder'), r.changeOrderId || '—'], creditRow(r.credit, r.where), refundRow(r.refund, r.refund?.excessFundsAmount ?? null)].filter(Boolean)), r.error ? h('p', { class: 'err' }, r.error) : null),
  },

  // The whole fulfillment order: every item still on it, the same steps as Cancel here.
  fovoid: {
    scope: 'fo', get label() { return t('fulfillment.fovoid.label'); }, get verb() { return t('fulfillment.fovoid.verb'); }, can: (d, fo) => !!fo?.open && fo.lines.some((x) => x.qty > 0), get why() { return t('fulfillment.openWhy'); },
    get what() { return t('fulfillment.fovoid.what'); },
    init: (d, fo) => ({ reason: '', qty: allOn(d, fo), shipping: false }),
    request: (p, d, fo) => ({ op: 'focancel.preview', fulfillmentOrderId: fo.id, orderSummaryId: d.order.Id, reason: p.f.reason, shippingReduction: p.f.shipping, lines: foPicked(d, fo, p.f.qty) }),
    missing: (p, d, b) => (!b.lines.length ? t('fulfillment.fovoid.nothingLeft') : !p.f.reason ? t('fulfillment.chooseReason') : null),
    controls: (c, d, p) => [reasonPicker('reason', p.f.reason, reasonsOf(d, 'cancel'), t('common.reason'), (v) => { p.f.reason = v; }), check(t('fulfillment.refundDelivery'), p.f.shipping, (v) => { p.f.shipping = v; })],
    table: (d, p, fo) => table([t('common.product'), t('fulfillment.colCancelled')], foPicked(d, fo, p.f.qty).map((x) => h('tr', itemCell(x, null, h('b', lineOf(d, x.orderItemSummaryId)?.name || t('common.item'))), h('td', num(x.quantity))))),
    money: (d, p, raw, fo, b) => estimateRows(estimate(d, b.lines.map((x) => [x.orderItemSummaryId, x.quantity])), t('fulfillment.takesOff')),
    bal: (...a) => FULFILLMENT_PANELS.focancel.bal(...a),
    previewTitle: () => t('fulfillment.estimate'),
    result: (r, d) => FULFILLMENT_PANELS.focancel.result(r, d),
  },

  fomove: {
    get detailsFirst() { return t('fulfillment.fomove.detailsFirst'); },
    scope: 'fo', get label() { return t('fulfillment.fomove.label'); }, get verb() { return t('fulfillment.fomove.verb'); }, can: (d, fo) => !!fo?.open && (d.locations || []).length > 1, get why() { return t('fulfillment.fomove.why'); },
    get what() { return t('fulfillment.fomove.what'); },
    init: (d, fo) => ({ qty: allOn(d, fo), locationId: '', locs: {} }),
    request(p, d, fo) {
      const loc = locationOf(d, p.f.locationId), group = lineOf(d, fo.lines[0]?.orderItemSummaryId)?.groupId || d.groups[0]?.id;
      return { op: 'fomove.preview', fulfillmentOrderId: fo.id, orderSummaryId: d.order.Id, orderDeliveryGroupSummaryId: group, fromLocationId: fo.locationId, locationId: p.f.locationId, locationType: loc?.foType || '', lines: foPlaced(d, p, fo) };
    },
    missing: (p, d, b, fo) => overFo(d, fo, p.f.qty) || (!b.lines.length ? t('fulfillment.fomove.chooseQty') : b.lines.some((x) => !x.locationId) ? t('fulfillment.fomove.chooseWhere') : null),
    controls: (c, d, p, fo) => [locationPicker(d, p, { exclude: fo.locationId, label: t('fulfillment.fomove.moveTo') })],
    extras: (d, p, fo) => stockGrid(d, p, asOrder(d, foPlaced(d, p, fo)), { exclude: fo.locationId }),
    table: (d, p, fo) => { loadStock(d, p);
      return table([t('common.product'), t('fulfillment.colAtWarehouse'), t('fulfillment.fomove.colMove'), t('fulfillment.fomove.colTo')], foRows(d, p, fo, { lead: t('fulfillment.fomove.movesWithIt'),
        cells: (u, x, n) => { const name = u.kind === 'bundle' ? u.bundle.name : x.name;
          return [h('td', num(n)), h('td', n > 0 ? qty(p, x, t('fulfillment.fomove.howMany', { name }), n) : '—'),
            n > 0 ? placeCell(d, p, x.id, lineOf(d, x.orderItemSummaryId), intOr(p.f.qty[x.id], 0), { exclude: fo.locationId, label: t('fulfillment.fomove.whereTo', { name }) }) : h('td', h('span', { class: 'muted' }, '—'))]; } })); },
    money: (d, p, raw, fo, b) => [...perPlace(b.lines, d, (n, to) => [t('fulfillment.fomove.moves'), t('fulfillment.fomove.movesFromTo', { count: n, from: fo.location || t('fulfillment.itsLocation'), to })], t('fulfillment.newLocation')),
      [t('fulfillment.price'), h('span', { class: 'muted' }, t('fulfillment.noChange'))], stockRow(p, d, b.lines.map((x) => [x.orderItemSummaryId, x.quantity, x.locationId]))].filter(Boolean),
    previewTitle: () => t('fulfillment.whatHappens'),
    result: (r, d) => h('div', h('p', r.created ? t('fulfillment.fomove.moved') : t('fulfillment.fomove.releasedNotPlaced')), rowsTable(foLinks(d, r.fulfillmentOrderIds, t('fulfillment.newFo'))),
      r.error ? h('p', { class: 'err' }, r.error) : null),
  },

  // What the warehouse would set once it's sent: the whole fulfillment order, every item on it (a bundle goes whole), closed as
  // Fulfilled, with the shipment it went out in when there is one. Its tracking, carrier, link and expected delivery are typed
  // here; where it ships to is the fulfillment order's own, which the org copies. Fulfilled starts the org's invoicing, which
  // charges the order's payment, so the preview says how much. A store pickup closes as Picked Up, at the store.
  fofulfil: {
    scope: 'fo', get label() { return t('fulfillment.fofulfil.label'); }, get verb() { return t('fulfillment.fofulfil.verb'); },
    can: (d, fo) => !!fo?.open && fo.category !== 'DRAFT' && !pickup(fo) && onIt(fo).length > 0, get why() { return t('fulfillment.fofulfil.why'); },
    get what() { return t('fulfillment.fofulfil.what'); }, get chooseLabel() { return t('fulfillment.fofulfil.chooseLabel'); },
    init: (d) => ({ ship: d.carriers != null, tracking: '', carrier: '', link: '', day: '' }),
    request: (p, d, fo) => ({ op: 'fofulfil.preview', fulfillmentOrderId: fo.id, orderSummaryId: d.order.Id,
      lines: onIt(fo).map((x) => ({ id: x.id, orderItemSummaryId: x.orderItemSummaryId, productId: lineOf(d, x.orderItemSummaryId)?.productId || null, quantity: x.qty })),
      shipment: p.f.ship ? { trackingNumber: p.f.tracking.trim(), carrier: p.f.carrier, trackingUrl: p.f.link.trim(), expectedDelivery: p.f.day } : null }),
    missing(_p, _d, b) {
      if (!b.lines.length) return t('fulfillment.fovoid.nothingLeft');
      const link = b.shipment?.trackingUrl;
      return link && !isTrackingLink(link) ? t('fulfillment.fofulfil.badLink') : null;
    },
    controls: (c, d, p) => [d.carriers != null ? check(t('fulfillment.fofulfil.withShipment'), p.f.ship, (v) => { p.f.ship = v; }) : null,
      ...(p.f.ship ? [textField('ff:tracking', p.f.tracking, t('fulfillment.fofulfil.tracking'), (v) => { p.f.tracking = v; }),
        d.carriers.length ? h('label', { class: 'fld' }, h('span', t('fulfillment.fofulfil.carrier')),
          select('ff:carrier', p.f.carrier, [['', t('fulfillment.fofulfil.noCarrier')], ...d.carriers.map((x) => [x, x])], t('fulfillment.fofulfil.carrier'), (v) => { p.f.carrier = v; })) : null,
        textField('ff:link', p.f.link, t('fulfillment.fofulfil.link'), (v) => { p.f.link = v; }, { grow: true, placeholder: 'https://', max: 240 }),
        dayField('ff:day', p.f.day, t('fulfillment.fofulfil.expected'), (v) => { p.f.day = v; })] : [])],
    // What it sends: each item and how many, a bundle as one row with what goes with it.
    table: (d, p, fo) => table([t('common.product'), t('fulfillment.fofulfil.colSends')], foUnits(d, fo).filter((u) => (u.kind === 'bundle' ? u.lines : [u.line]).some((x) => x.qty > 0)).map((u) => {
      const x = u.kind === 'bundle' ? u.main : u.line, row = h('tr', itemCell(x, null, u.kind === 'bundle' ? [h('b', u.bundle.name), ' ', bundleTag(u.bundle)] : null), h('td', num(x.qty)));
      if (u.kind === 'line') return row;
      const named = u.lines.filter((y) => y !== x && y.qty > 0).map((y) => `${num(y.qty)} ${y.name}`).join(', ') || t('bundleKit.nothingElse');
      return [row, bundleNote(t('bundleKit.goesWith', { lead: t('fulfillment.fofulfil.sendsWithIt'), named }), 2)];
    })),
    money: (d, p, raw, fo, b) => [[t('common.status'), t('recordActions.statusMove', { from: fo.status || '—', to: 'Fulfilled' })],
      [t('fulfillment.fofulfil.sends'), t('fulfillment.fromLocation', { count: count(b.lines.reduce((s, x) => s + x.quantity, 0)), from: fo.location || t('fulfillment.itsLocation') })],
      [t('common.shipment'), b.shipment ? [b.shipment.carrier, b.shipment.trackingNumber].filter(Boolean).join(' ') || t('fulfillment.fofulfil.noTracking') : t('fulfillment.fofulfil.noShipment')],
      b.shipment?.expectedDelivery ? [t('fulfillment.fofulfil.expected'), date(`${b.shipment.expectedDelivery}T12:00:00.000Z`)] : null,
      [t('fulfillment.fofulfil.charged'), fo.total != null ? h('span', h('b', money(fo.total)), ' ', h('span', { class: 'muted small' }, t('fulfillment.fofulfil.byInvoicing'))) : t('fulfillment.fofulfil.byInvoicing')]].filter(Boolean),
    previewTitle: () => t('fulfillment.whatHappens'),
    result: (r, d) => h('div', h('p', t('fulfillment.fofulfil.done')),
      rowsTable([[t('common.shipment'), r.shipmentId ? h('a', { href: hashOf.record(d.order.AccountId, 'Shipment', r.shipmentId) }, t('fulfillment.fofulfil.openShipment')) : t('fulfillment.fofulfil.noShipment')]])),
  },

  focreate: {
    get detailsFirst() { return t('fulfillment.focreate.detailsFirst'); },
    scope: 'order', get label() { return t('fulfillment.focreate.label'); }, get verb() { return t('fulfillment.focreate.verb'); }, can: (d) => d.can.focreate, get why() { return t('fulfillment.focreate.why'); },
    get what() { return t('fulfillment.focreate.what'); },
    init: (d) => ({ qty: Object.fromEntries(unitsOf(d).filter((u) => unitMax(d, u, 'toFulfill') > 0).map((u) => [u.kind === 'bundle' ? u.main.id : u.line.id, String(unitMax(d, u, 'toFulfill'))])), locationId: '', locs: {} }),
    request: (p, d) => { const lines = orderPlaced(d, p);
      return { op: 'focreate.preview', orderSummaryId: d.order.Id, orderDeliveryGroupSummaryId: lineOf(d, lines[0]?.id)?.groupId || d.groups[0]?.id,
        locationId: p.f.locationId, locationType: locationOf(d, p.f.locationId)?.foType || '', lines }; },
    missing(p, d, b) {
      const over = overUnits(d, p.f.qty, 'toFulfill', 'bundleKit.atMost.sent');
      if (over) return over;
      if (!b.lines.length) return t('fulfillment.focreate.chooseQty');
      return b.lines.some((x) => !x.locationId) ? t('fulfillment.focreate.chooseWhere') : null;
    },
    controls: (c, d, p) => [locationPicker(d, p)],
    extras: (d, p) => stockGrid(d, p, orderPlaced(d, p).map((x) => [lineOf(d, x.id), x.quantity, x.locationId])),
    table: (d, p) => { loadStock(d, p);
      return table([t('common.product'), t('fulfillment.focreate.colNotOn'), t('fulfillment.focreate.colFulfil'), t('fulfillment.colFrom')], unitsOf(d).filter((u) => unitMax(d, u, 'toFulfill') > 0 || u.kind === 'bundle' && u.bundle.why?.toFulfill).map((u) => {
        const l = u.kind === 'bundle' ? u.main : u.line, n = unitMax(d, u, 'toFulfill'), b = u.kind === 'bundle' ? u.bundle : null, name = b ? b.name : l.name;
        const row = h('tr', { class: n > 0 ? null : 'locked' }, itemCell(l, l.sku || '', b ? [h('b', l.name), ' ', bundleTag(b)] : null), h('td', num(n)),
          h('td', n > 0 ? qty(p, l, t('fulfillment.focreate.howMany', { name: l.name }), n) : '—'),
          n > 0 ? placeCell(d, p, l.id, l, intOr(p.f.qty[l.id], 0), { label: t('fulfillment.whereFrom', { name }) }) : h('td', h('span', { class: 'muted' }, '—')));
        return b ? [row, bundleNote(n > 0 ? goesWith(d, b, Math.max(1, Math.min(n, intOr(p.f.qty[l.id], 1))), 'toFulfill', t('fulfillment.focreate.shipsWithIt')) : b.why.toFulfill, 4, !n)] : row;
      })); },
    money: (d, p, raw, tx, b) => [...perPlace(b.lines, d, (n, from) => [t('fulfillment.focreate.ships'), t('fulfillment.fromLocation', { count: n, from })], t('fulfillment.theLocation')),
      stockRow(p, d, b.lines.map((x) => [x.id, x.quantity, x.locationId]))].filter(Boolean),
    previewTitle: () => t('fulfillment.whatHappens'),
    result: (r, d) => h('div', h('p', t('fulfillment.focreate.made', { n: Math.max(1, r.fulfillmentOrderIds?.length || 0) })), rowsTable(foLinks(d, r.fulfillmentOrderIds, t('fulfillment.fo')))),
  },

  // A bundle reships whole, as many as all of it can be: the fewer of what's on this fulfillment order and what's left to reship.
  reship: {
    get detailsFirst() { return t('fulfillment.reship.detailsFirst'); },
    scope: 'fo', get label() { return t('fulfillment.reship.label'); }, get verb() { return t('fulfillment.reship.verb'); }, can: (d, fo) => !!fo?.closed && foUnits(d, fo).some((u) => reshipMax(d, u) > 0),
    get why() { return t('fulfillment.reship.why'); },
    get what() { return t('fulfillment.reship.what'); },
    init: (d, fo) => { const g = d.groups.find((x) => x.id === lineOf(d, fo.lines[0]?.orderItemSummaryId)?.groupId) || d.groups[0] || {};
      return { qty: {}, locs: {}, locationId: (d.locations || []).some((l) => l.id === fo.locationId) ? fo.locationId : '', methodId: g.methodId || '', email: g.email || '', phone: g.phone || '',
        ship: { name: g.name || '', street: g.street || '', city: g.city || '', state: g.state || '', postalCode: g.postalCode || '', country: g.country || '' } }; },
    request: (p, d, fo) => ({ op: 'reship.preview', orderSummaryId: d.order.Id, accountId: d.order.AccountId, deliveryMethodId: p.f.methodId, locationId: p.f.locationId, locationType: locationOf(d, p.f.locationId)?.foType || '',
      address: { ...p.f.ship }, email: p.f.email.trim(), phone: p.f.phone.trim(),
      lines: reshipPlaced(d, p, fo).map((x) => { const l = lineOf(d, x.orderItemSummaryId);
        return { id: x.orderItemSummaryId, quantity: x.quantity, ordered: l?.ordered ?? x.line.original ?? x.line.qty, type: l?.lineType || x.line.type || 'Order Product', typeCode: x.line.typeCode || 'Product', locationId: x.locationId, locationType: x.locationType }; }) }),
    missing(p, d, b, fo) {
      for (const u of foUnits(d, fo)) {
        const k = intOr(p.f.qty[keyOf(u)], 0), n = reshipMax(d, u);
        if (k > n) return u.kind === 'bundle' && !n && u.bundle.why?.toReship ? u.bundle.why.toReship : t('fulfillment.reship.atMost', { n, name: u.kind === 'bundle' ? u.bundle.name : u.line.name });
      }
      if (!b.lines.length) return t('fulfillment.reship.chooseQty');
      if (b.lines.some((x) => !x.locationId)) return t('fulfillment.reship.chooseWhere');
      if (!p.f.methodId) return t('fulfillment.reship.chooseMethod');
      const s = p.f.ship;
      return !s.name || !s.street || !s.city || !s.country ? t('fulfillment.reship.shipToNeeds') : null;
    },
    controls: (c, d, p) => [locationPicker(d, p),
      h('label', { class: 'fld' }, h('span', t('common.deliveryMethod')), select('method', p.f.methodId, [['', t('common.choose')], ...(d.deliveryMethods || []).map((m) => [m.id, m.name])], t('common.deliveryMethod'), (v) => { p.f.methodId = v; }))],
    table: (d, p, fo) => { loadStock(d, p);
      return table([t('common.product'), t('fulfillment.reship.colShipped'), t('fulfillment.reship.colCan'), t('fulfillment.reship.label'), t('fulfillment.colFrom')], foRows(d, p, fo, { lead: t('fulfillment.reship.reshipsWithIt'), avail: (x) => lineOf(d, x.orderItemSummaryId)?.toReship || 0,
        cells: (u, x) => { const m = reshipMax(d, u), l = lineOf(d, x.orderItemSummaryId) || {};
          const name = u.kind === 'bundle' ? u.bundle.name : x.name;
          return [h('td', num(u.kind === 'bundle' ? u.unit.units : x.qty)), h('td', num(m)), h('td', m ? qty(p, x, t('fulfillment.reship.howMany', { name }), m) : h('span', { class: 'muted' }, '—')),
            m ? placeCell(d, p, x.id, l, intOr(p.f.qty[x.id], 0), { label: t('fulfillment.whereFrom', { name }) }) : h('td', h('span', { class: 'muted' }, '—'))]; } })); },
    extras: (d, p, fo) => [stockGrid(d, p, asOrder(d, reshipPlaced(d, p, fo))), h('div', { class: 'shipedit' }, h('b', t('fulfillment.reship.shipTo')),
      h('div', { class: 'addr' }, [['name', t('common.name')], ['street', t('common.street')], ['city', t('common.city')], ['state', t('common.state')], ['postalCode', t('common.postalCode')], ['country', t('common.country')]].map(([k, tx]) =>
        textField(`rs:${k}`, p.f.ship[k], tx, (v) => { p.f.ship[k] = v; }, { grow: k === 'street' })),
        textField('rs:email', p.f.email, t('fulfillment.reship.emailOptional'), (v) => { p.f.email = v; }), textField('rs:phone', p.f.phone, t('fulfillment.reship.phoneOptional'), (v) => { p.f.phone = v; })))],
    money: (d, p, raw, fo, b) => [...perPlace(b.lines, d, (n, from) => [t('fulfillment.reship.reships'), t('fulfillment.reship.reshipsTo', { count: n, from, name: b.address.name, city: b.address.city })], t('fulfillment.theLocation')),
      [t('fulfillment.reship.charge'), h('b', { class: 'good' }, money(0))],
      stockRow(p, d, b.lines.map((x) => [x.id, x.quantity, x.locationId]))].filter(Boolean),
    previewTitle: () => t('fulfillment.whatHappens'),
    result: (r, d) => { const ids = r.fulfillmentOrderIds || (r.fulfillmentOrderId ? [r.fulfillmentOrderId] : []);
      return h('div', h('p', t('fulfillment.reship.sent', { n: Math.max(1, ids.length) })), rowsTable(foLinks(d, ids, t('fulfillment.reship.reshipFo')))); },
  },
};

// How many of a unit can be reshipped: a line, what's left of it to reship; a bundle, the fewer of its whole bundles on this
// fulfillment order and what's left of it to reship on the order.
function reshipMax(d, u) {
  if (u.kind === 'line') return lineOf(d, u.line.orderItemSummaryId)?.toReship || 0;
  return u.unit.split ? 0 : Math.min(u.unit.units, u.bundle.toReship || 0);
}
// What a reship's inputs pick, as the fulfillment order's lines (with each line, for its type, and where it ships from).
function reshipPicked(d, fo, q, at = () => null) {
  return foUnits(d, fo).flatMap((u) => { const k = intOr(q[keyOf(u)], 0);
    if (k <= 0 || (u.kind === 'bundle' && u.unit.split)) return [];
    return (u.kind === 'line' ? [{ line: u.line, quantity: k }] : recPicks(u, k, onFo)).map((x) => ({ line: x.line, orderItemSummaryId: x.line.orderItemSummaryId, quantity: x.quantity, ...at(keyOf(u)) })); });
}
const reshipPlaced = (d, p, fo) => reshipPicked(d, fo, p.f.qty, (k) => placed(d, p, k));
