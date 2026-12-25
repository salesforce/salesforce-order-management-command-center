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
// Fulfillment orders for OM Service Console: cancelling what a warehouse holds, moving it to other locations, making fulfillment
// orders where routing didn't (each line from its own location, if it has one), reshipping a replacement (the org's Create
// Fulfillment Order and Create Reship Order flows), and marking one fulfilled with the shipment it went out in.
// This file imports nothing: it reaches the org only through the kit om-actions.js passes in, whose send functions check every
// call (and the reship's and Mark fulfilled's record shapes) there. Order Management has no preview for these, so each preview
// is the panel's own (the lines, and stock at the location from OCI's read-only lookup); a submit needs `confirm: true`.
export function fulfillmentOps(kit) {
  const { connect, record, apiVersion, fail, cancel, reshipFacts, checks: { anId, whole, words, some, once, confirmed, address, where },
    limits: { STATUS_RE, FULFILLED, SHIPMENT_COPY, SHIPMENT_READ, TRACKING_URL } } = kit;
  const foPath = (fo) => `/commerce/fulfillment/fulfillment-orders/${fo}`;

  const location = (b) => ({ id: anId(b.locationId, 'location'), type: words(b.locationType, 'Location type', { max: 40 }) });
  // Where a line goes: its own location, else the request's.
  const placeOf = (b, l) => location(l.locationId ? l : b);
  // Lines of a fulfillment order to release: its line, the order line it fulfils, how many (and, to place them again, where).
  function foLines(b, { placed = false } = {}) {
    const lines = some(b.lines, 'line').map((l) => ({ fulfillmentOrderLineItemId: anId(l.id, 'fulfillment order line'), orderItemSummaryId: anId(l.orderItemSummaryId, 'line'), quantity: whole(l.quantity, 'Quantity'),
      ...(placed && { at: placeOf(b, l) }) }));
    once(lines.map((l) => l.fulfillmentOrderLineItemId), 'fulfillment order line');
    return lines;
  }
  // Quantities per order line (one order line can sit on two lines of a fulfillment order).
  const perLine = (lines) => [...lines.reduce((m, l) => m.set(l.orderItemSummaryId, (m.get(l.orderItemSummaryId) || 0) + l.quantity), new Map())]
    .map(([orderItemSummaryId, quantity]) => ({ orderItemSummaryId, quantity }));
  const release = (fo, lines) => connect('POST', `${foPath(fo)}/actions/cancel-item`, {
    fulfillmentOrderLineItemsToCancel: lines.map((l) => ({ fulfillmentOrderLineItemId: l.fulfillmentOrderLineItemId, quantity: l.quantity })) });
  // One fulfillment group per location, so items can ship from different places in one call: Order Management makes a
  // fulfillment order for each group. A bundle's lines share one (bundleCheck), as Order Management needs.
  function groupsOf(lines) {
    const m = new Map();
    for (const l of lines) {
      const g = m.get(l.at.id);
      if (g && g.at.type !== l.at.type) throw fail('One location can’t have two location types');
      if (g) g.lines.push(l); else m.set(l.at.id, { at: l.at, lines: [l] });
    }
    return [...m.values()].map((g) => ({ fulfilledFromLocationId: g.at.id, fulfillmentType: g.at.type, orderItemSummaries: perLine(g.lines) }));
  }
  const createFo = (os, group, groups) => connect('POST', '/commerce/fulfillment/fulfillment-orders', { orderSummaryId: os, orderDeliveryGroupSummaryId: group, fulfillmentGroups: groups });

  // ---------- cancelling what a warehouse holds ----------
  // Allocated quantity can't be cancelled on the order until the fulfillment order lets it go, so this releases it there and
  // then cancels it on the order, as Cancel Item does (the refund follows). The org's own automation hands the stock
  // reservation back when a fulfillment order's lines are cancelled.
  async function cancelAtWarehouse(b, submit) {
    const fo = anId(b.fulfillmentOrderId, 'fulfillment order'), os = anId(b.orderSummaryId, 'order'), reason = words(b.reason, 'Reason'), lines = foLines(b), w = where(b.where, { credit: false });
    if (!submit) return { preview: null, estimate: true };
    confirmed(b);
    await release(fo, lines);
    try {
      const r = await cancel({ orderSummaryId: os, reason, shippingReduction: !!b.shippingReduction, lines: perLine(lines).map((l) => ({ id: l.orderItemSummaryId, quantity: l.quantity })), where: w, confirm: true }, true);
      return { ...r, released: true, cancelled: true };
    } catch (e) {
      return { submitted: true, released: true, cancelled: false,
        error: `The warehouse no longer has these items, but cancelling them on the order failed: ${e.message} Cancel them from the order before the org's routing places them again.` };
    }
  }

  // ---------- moving a fulfillment order's items to other locations ----------
  async function move(b, submit) {
    const fo = anId(b.fulfillmentOrderId, 'fulfillment order'), os = anId(b.orderSummaryId, 'order'), group = anId(b.orderDeliveryGroupSummaryId, 'delivery group'), lines = foLines(b, { placed: true });
    const from = anId(b.fromLocationId, 'location');
    if (lines.some((l) => l.at.id === from)) throw fail('Choose another location: the items are already there');
    const groups = groupsOf(lines);
    if (!submit) return { preview: null, estimate: true };
    confirmed(b);
    await release(fo, lines);
    try {
      const out = await createFo(os, group, groups);
      return { submitted: true, released: true, created: true, fulfillmentOrderIds: out.fulfillmentOrderIds ?? [] };
    } catch (e) {
      return { submitted: true, released: true, created: false,
        error: `The items left their fulfillment order, but no new one was made at the chosen location: ${e.message} The org's routing will place them again.` };
    }
  }

  // ---------- fulfillment orders where routing didn't make one ----------
  async function create(b, submit) {
    const os = anId(b.orderSummaryId, 'order'), group = anId(b.orderDeliveryGroupSummaryId, 'delivery group');
    const lines = some(b.lines, 'line').map((l) => ({ orderItemSummaryId: anId(l.id, 'line'), quantity: whole(l.quantity, 'Quantity'), at: placeOf(b, l) }));
    once(lines.map((l) => l.orderItemSummaryId), 'line');
    const groups = groupsOf(lines);
    if (!submit) return { preview: null, estimate: true };
    confirmed(b);
    const out = await createFo(os, group, groups);
    return { submitted: true, created: true, fulfillmentOrderIds: out.fulfillmentOrderIds ?? [] };
  }

  // ---------- Create Reship Order ----------
  // A replacement at no charge: a fulfillment order marked as a reship, its lines at $0, then Allocated, as the flow writes
  // them (Draft first, so the lines exist when it's allocated), in one all-or-nothing request. The flow sets only the
  // recipient's name; the address is copied too, so the warehouse can ship it. Lines that ship from different locations make
  // one reship each, in the same request (fo, then fo_2, …); the first block is the one-location reship as it always was.
  const recordKey = (id) => id?.slice(0, 15);
  const unavailableReship = (cause) => Object.assign(fail('The quantities available to reship could not be verified. Try again.', 503), { cause });
  function checkedReshipQuantity(row, owner, quantity) {
    if (!row || recordKey(row.order) !== owner.order || recordKey(row.account) !== owner.account) {
      throw fail('The reship items must belong to this order and customer.', 409);
    }
    if (!Number.isSafeInteger(row.ordered) || !Number.isFinite(row.available)) throw unavailableReship();
    if (quantity > row.ordered) throw fail('A reship can’t send more than was ordered', 409);
    if (quantity > row.available) throw fail('The requested quantity exceeds what is available to reship.', 409);
    return row.ordered;
  }

  async function reshipLimits(os, acct, lines) {
    let rows;
    try { rows = await reshipFacts?.(lines.map((line) => line.id)); }
    catch (e) {
      if (e?.orgBlocked === true || e?.kind === 'local-connection-changed') throw e;
      if ([e?.code, e?.status, e?.httpStatus].includes(401)) throw fail('Your session has expired. Sign in again.', 401);
      throw unavailableReship(e);
    }
    if (!Array.isArray(rows)) throw unavailableReship();
    const byId = new Map(rows.map((row) => [recordKey(row.id), row]));
    const owner = { order: recordKey(os), account: recordKey(acct) };
    for (const line of lines) {
      const row = byId.get(recordKey(line.id));
      line.ordered = checkedReshipQuantity(row, owner, line.quantity);
    }
  }

  function reshipLocations(lines) {
    const places = new Map();
    for (const line of lines) {
      const group = places.get(line.at.id);
      if (!group) places.set(line.at.id, { at: line.at, lines: [line] });
      else {
        if (group.at.type !== line.at.type) throw fail('One location can’t have two location types');
        group.lines.push(line);
      }
    }
    return [...places.values()];
  }

  async function reship(b, submit) {
    const os = anId(b.orderSummaryId, 'order'), acct = anId(b.accountId, 'account'), method = anId(b.deliveryMethodId, 'delivery method');
    const to = address(b.address, 'Ship-to address');
    if (!to.name) throw fail('The ship-to needs a name');
    const lines = some(b.lines, 'line').map((l) => ({ id: anId(l.id, 'line'), quantity: whole(l.quantity, 'Quantity'),
      type: words(l.type || 'Order Product', 'Line type', { max: 40 }), typeCode: words(l.typeCode || 'Product', 'Line type code', { max: 40 }), at: placeOf(b, l) }));
    once(lines.map((l) => recordKey(l.id)), 'line');
    const places = reshipLocations(lines);
    if (submit) confirmed(b);
    await reshipLimits(os, acct, lines);
    if (!submit) return { preview: null, estimate: true };
    const url = (o, rest = '') => `/services/data/v${apiVersion()}/sobjects/${o}${rest}`;
    const email = words(b.email, 'Email', { max: 80, required: false }), phone = words(b.phone, 'Phone', { max: 40, required: false });
    const fo = (at) => ({ AccountId: acct, OrderSummaryId: os, DeliveryMethodId: method, FulfilledFromLocationId: at.id, Type: at.type, Status: 'Draft', IsReship: true,
      FulfilledToName: to.name, FulfilledToStreet: to.street, FulfilledToCity: to.city, FulfilledToState: to.state || null, FulfilledToPostalCode: to.postalCode || null, FulfilledToCountry: to.country,
      ...(email && { FulfilledToEmailAddress: email }), ...(phone && { FulfilledToPhone: phone }) });
    const ref = (k) => (k ? `_${k + 1}` : '');
    const r = await record('POST', '/composite', { allOrNone: true, compositeRequest: places.flatMap(({ at, lines: ls }, k) => { const s = ref(k); return [
      { method: 'POST', url: url('FulfillmentOrder'), referenceId: `fo${s}`, body: fo(at) },
      ...ls.map((l, i) => ({ method: 'POST', url: url('FulfillmentOrderLineItem'), referenceId: `l${i + 1}${s}`,
        body: { FulfillmentOrderId: `@{fo${s}.id}`, OrderItemSummaryId: l.id, OriginalQuantity: l.ordered, Quantity: l.quantity, TotalLineAmount: 0, Type: l.type, TypeCode: l.typeCode } })),
      { method: 'PATCH', url: url('FulfillmentOrder', `/@{fo${s}.id}`), referenceId: `alloc${s}`, body: { Status: 'Allocated' } }]; }) });
    const ids = places.map((_, k) => r[`fo${ref(k)}`]?.id ?? null).filter(Boolean);
    return { submitted: true, fulfillmentOrderId: ids[0] ?? null, fulfillmentOrderIds: ids };
  }

  // ---------- Mark fulfilled ----------
  // What the warehouse would set once it's sent: Fulfilled, and the shipment the items went out in when there is one (a
  // Shipment, Shipped, with one item for each line, all of it). The whole fulfillment order: every line on it, as the page
  // lists them. Order Management has no API for this, so it's one all-or-nothing record write in its one shape (om-actions.js
  // fulfilShape), and the org copies the shipment's ship-to, order, location and delivery method from the fulfillment order.
  // Fulfilled starts the org's own invoicing (its Create Invoice, Ensure Funds flow), which charges the order's payment.
  function shipmentOf(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw fail('Check the shipment');
    const tracking = words(s.trackingNumber, 'Tracking number', { required: false }), carrier = words(s.carrier, 'Carrier', { max: 40, required: false });
    if (carrier && !STATUS_RE.test(carrier)) throw fail('That isn’t a carrier this app sets');
    const link = words(s.trackingUrl, 'Tracking link', { max: 240, required: false });
    if (link && !TRACKING_URL.test(link)) throw fail('Use an HTTPS tracking link from UPS, FedEx, or USPS');
    const day = words(s.expectedDelivery, 'Expected delivery', { max: 10, required: false });
    const noon = day ? Date.parse(`${day}T12:00:00.000Z`) : NaN;
    if (day && !(/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(noon) && new Date(noon).toISOString().startsWith(day))) throw fail('Check the expected delivery date');
    return { tracking, carrier, link, day };
  }
  async function fulfil(b, submit) {
    const fo = anId(b.fulfillmentOrderId, 'fulfillment order');
    anId(b.orderSummaryId, 'order');
    const lines = some(b.lines, 'line').map((l) => ({ id: anId(l.id, 'fulfillment order line'), orderItemSummaryId: anId(l.orderItemSummaryId, 'line'),
      productId: l.productId == null || l.productId === '' ? null : anId(l.productId, 'product'), quantity: whole(l.quantity, 'Quantity') }));
    once(lines.map((l) => l.id), 'fulfillment order line');
    const ship = b.shipment == null ? null : shipmentOf(b.shipment);
    if (!submit) return { preview: null, estimate: true };
    confirmed(b);
    const url = (o, rest = '') => `/services/data/v${apiVersion()}/sobjects/${o}${rest}`;
    const done = { method: 'PATCH', url: url('FulfillmentOrder', `/${fo}`), referenceId: 'done', body: { Status: FULFILLED } };
    if (!ship) {
      await record('POST', '/composite', { allOrNone: true, compositeRequest: [done] });
      return { submitted: true, shipmentId: null };
    }
    const copied = Object.fromEntries(Object.entries(SHIPMENT_COPY).map(([k, f]) => [k, `@{fo.${f}}`]));
    const r = await record('POST', '/composite', { allOrNone: true, compositeRequest: [
      { method: 'GET', url: `${done.url}${SHIPMENT_READ}`, referenceId: 'fo' },
      { method: 'POST', url: url('Shipment'), referenceId: 'ship', body: { FulfillmentOrderId: fo, Status: 'Shipped', ...copied, ...(ship.tracking && { TrackingNumber: ship.tracking }),
        ...(ship.carrier && { Provider: ship.carrier }), ...(ship.link && { TrackingUrl: ship.link }), ...(ship.day && { ExpectedDeliveryDate: `${ship.day}T12:00:00.000Z` }) } },
      ...lines.map((l, i) => ({ method: 'POST', url: url('ShipmentItem'), referenceId: `i${i + 1}`,
        body: { ShipmentId: '@{ship.id}', FulfillmentOrderLineItemId: l.id, OrderItemSummaryId: l.orderItemSummaryId, ...(l.productId && { Product2Id: l.productId }), Quantity: l.quantity } })),
      done] });
    return { submitted: true, shipmentId: r.ship?.id ?? null };
  }

  return {
    'fofulfil.preview': (b) => fulfil(b, false), 'fofulfil.submit': (b) => fulfil(b, true),
    'focancel.preview': (b) => cancelAtWarehouse(b, false), 'focancel.submit': (b) => cancelAtWarehouse(b, true),
    'fomove.preview': (b) => move(b, false), 'fomove.submit': (b) => move(b, true),
    'focreate.preview': (b) => create(b, false), 'focreate.submit': (b) => create(b, true),
    'reship.preview': (b) => reship(b, false), 'reship.submit': (b) => reship(b, true),
  };
}
