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
// What New order and an exchange read from Commerce and Order Management: stores, products with the store's prices, stock,
// delivery estimates, where an order can ship, and the priced cart line by line (cartBreakdown). Part of the read model
// (om-core.js); carts and checkouts change only through om-actions.js.
import { ID_RE } from '../../shared/data/om-reads.js';
import { bundleMark } from '../../shared/data/om-bundles.js';
import { errorText } from '../../shared/transport/om-http.js';
import { SOM_FEATURES, cartLinkStatePath } from '../../shared/data/read-runtime.js';
import { plainText, likeEsc, idList, notFound, bad, okId, OCI_AVAIL } from '../../shared/data/om-core-util.js';
import { SKU_RE } from '../../shared/data/om-rules.js';

// ---------- what a new order costs, line by line ----------
// From the cart's own rows (csCart): each product's price against its list price, its own promotions by name (the Promotion
// that caused them, else the adjustment's name without its Ids, else the line's promotion total), its share of any
// order-level promotion apart from those, its taxes by rate net of what promotions took off them, and each charge (shipping)
// the same way. An order-level promotion is one cart-level row (WebCartAdjustmentGroup) spread over the lines; it's told
// once, with its coupon code. The totals are the cart's, so they always add up to what the store will charge. A B2C
// Commerce store prices, promotes and taxes in B2C Commerce and writes the same rows.
const cents = (n) => Math.round(Number(n || 0) * 100) / 100;
const numOr = (v) => (v == null || v === '' ? null : Number(v));
const sumOf = (xs) => xs.reduce((a, b) => a + Number(b || 0), 0);
export function cartBreakdown({ cart = {}, items = [], taxes = [], adjustments = [], cartAdjustments = [] }) {
  const byItem = (rows) => rows.reduce((m, x) => m.set(x.CartItemId, [...(m.get(x.CartItemId) || []), x]), new Map()), tx = byItem(taxes || []), adj = byItem(adjustments || []);
  const nameOf = (a) => a.PriceAdjustmentCause?.DisplayName || a.PriceAdjustmentCause?.Name || String(a.Name || '').replace(/^Adjustment-(?:[A-Za-z0-9]{15,18})?-?/, '') || 'Promotion';
  const orderLevel = (a) => !!a.WebCartAdjustmentGroupId || a.AdjustmentTargetType === 'Cart';
  const named = (rows) => rows.map((a) => ({ name: nameOf(a), amount: cents(a.TotalAmount) })).filter((x) => x.amount);
  const promos = (it) => {
    const rows = adj.get(it.Id) || [];
    if (rows.length) return named(rows.filter((a) => !orderLevel(a)));
    return Number(it.TotalPromoAdjustmentAmount || 0) ? [{ name: 'Promotion', amount: cents(it.TotalPromoAdjustmentAmount) }] : [];
  };
  const shareOf = (it) => named((adj.get(it.Id) || []).filter(orderLevel));
  const taxOf = (it) => {
    const rows = tx.get(it.Id) || [];
    if (!rows.length) return Number(it.TotalTaxAmount || 0) ? [{ rate: null, amount: cents(it.TotalTaxAmount) }] : [];
    const m = new Map();
    for (const t of rows) m.set(numOr(t.TaxRate), cents((m.get(numOr(t.TaxRate)) || 0) + Number(t.Amount || 0)));
    return [...m].filter(([, a]) => a).map(([rate, amount]) => ({ rate, amount }));
  };
  const products = items.filter((i) => !i.Type || i.Type === 'Product'), charges = items.filter((i) => i.Type === 'Charge');
  const lines = products.map((it) => {
    const quantity = Number(it.Quantity) || 0, unit = numOr(it.SalesPrice), list = numOr(it.ListPrice), subtotal = cents(it.TotalPrice ?? (unit || 0) * quantity), ps = promos(it);
    const share = shareOf(it);
    // A bundle's part sits under its bundle's item (ParentCartItemId), as the store added it.
    return { id: it.Id, ...(it.ParentCartItemId && { partOf: it.ParentCartItemId }), productId: it.Product2Id ?? null, sku: it.Sku ?? null, name: it.Name ?? null, quantity, unit, list: list != null && unit != null && list > unit ? list : null,
      subtotal, promotions: ps, orderShare: share, tax: taxOf(it), total: cents(it.TotalPriceAfterAllAdjustments ?? subtotal + sumOf([...ps, ...share].map((x) => x.amount))) };
  });
  const shipping = charges.map((it) => {
    const fee = cents(it.TotalPrice ?? it.SalesPrice), ps = promos(it);
    return { name: it.Name || 'Shipping', fee, promotions: ps, tax: taxOf(it), total: cents(fee + sumOf(ps.map((x) => x.amount))) };
  });
  // The order-level promotions, once each: the cart-level rows, else the lines' shares added up by name.
  const groups = (cartAdjustments || []).filter((g) => g.AdjustmentTargetType !== 'Item' && Number(g.TotalAmount || 0));
  const order = groups.length ? groups.map((g) => ({ name: nameOf(g), amount: cents(g.TotalAmount), code: g.AdjustmentBasisReference?.CouponCode ?? null }))
    : [...items.flatMap(shareOf).reduce((m, x) => m.set(x.name, cents((m.get(x.name) || 0) + x.amount)), new Map())].map(([name, amount]) => ({ name, amount, code: null }));
  const list = cents(sumOf(products.map((it) => it.TotalListPrice ?? it.TotalPrice))), productsTotal = cents(sumOf(lines.map((l) => l.subtotal)));
  const allTax = sumOf([...lines, ...shipping].flatMap((l) => l.tax.map((t) => t.amount)));
  const totals = { list, products: productsTotal, savings: Math.max(0, cents(list - productsTotal)), promotions: cents(sumOf(lines.flatMap((l) => l.promotions.map((x) => x.amount)))),
    orderPromotions: cents(sumOf(order.map((x) => x.amount))),
    shippingFee: cents(sumOf(shipping.map((x) => x.fee))), shippingPromotions: cents(sumOf(shipping.flatMap((x) => x.promotions.map((p) => p.amount)))), shipping: cents(sumOf(shipping.map((x) => x.total))),
    tax: cents(cart.TotalTaxAmount ?? allTax) };
  totals.total = cents(cart.GrandTotalAmount ?? totals.products + totals.promotions + totals.orderPromotions + totals.shipping + totals.tax);
  return { lines, shipping, order, totals, currency: cart.CurrencyIsoCode ?? null };
}

// ---------- a pickup estimate's country ----------
// Order Management's pickup estimate takes a two-letter country code. Salesforce addresses hold a code, a name in any
// language, or nothing: a name becomes its code here, a blank country with a US ZIP is the US, and anything else is unknown
// (the card asks). PICKUP is how far and how many stores the estimate looks for.
export const PICKUP = { radius: 25, max: 5 };
const COUNTRIES = Object.fromEntries(Object.entries({
  US: ['usa', 'united states', 'united states of america', 'u.s.', 'u.s.a.'], GB: ['uk', 'united kingdom', 'great britain', 'england', 'scotland', 'wales'],
  CA: ['canada'], DE: ['germany', 'deutschland'], FR: ['france'], ES: ['spain', 'españa', 'espana'], IT: ['italy', 'italia'], NL: ['netherlands', 'the netherlands', 'nederland'],
  AU: ['australia'], MX: ['mexico', 'méxico'], IE: ['ireland'] }).flatMap(([code, names]) => names.map((n) => [n, code])));
export function countryCode(country, postalCode) {
  const c = String(country ?? '').trim();
  if (COUNTRIES[c.toLowerCase()]) return COUNTRIES[c.toLowerCase()]; // "UK" too, which isn't the code
  if (/^[A-Za-z]{2}$/.test(c)) return c.toUpperCase();
  if (c) return null;
  return /^\d{5}(-\d{4})?$/.test(String(postalCode ?? '').trim()) ? 'US' : null;
}
const unitFor = (code) => (code === 'US' || code === 'GB' ? 'mi' : 'km');

export function commerceReads(k) {
  const { api, get, soql, has, pick } = k;
  // The relay reports discovery failures. Keep existing store choices available even with an older relay.
  let nativeStores = null;
  const nativePayNow = (refresh = false) => {
    if (!k.nativePayNowStores) return {};
    if (refresh || !nativeStores) {
      const pending = k.nativePayNowStores().catch(() => {
        if (nativeStores === pending) nativeStores = null;
        return {};
      });
      nativeStores = pending;
    }
    return nativeStores;
  };
  const methodSetOf = (sets, store) => ID_RE.test(sets?.[store] || '') ? sets[store] : null;
  const featureOff = (...a) => k.featureOff(...a);
  // Delivery estimates from Order Management's Estimate Delivery Date API, where the org has Delivery Estimations set up: an
  // enabled Delivery Estimation Setup (the store's own: its Channel can be the WebStore; else one named like the store, else the
  // org's only one) and delivery methods linked to
  // Shipping Carrier Methods. The API takes one carrier per call, so each carrier is asked once, for the cart's SKUs and the
  // ship-to the checkout already holds (read here, so no address travels in the page's URL). It answers per possible
  // ship-from location; the page shows the earliest to latest arrival across them. Not set up, or not in stock: no estimate,
  // and `note` says why.
  // given: { products: [{ stockKeepingUnit, quantity }], deliveryAddress } instead of a cart (csOrderEstimates: an order's items).
  // A store's Delivery Estimation Setup: the enabled one whose Channel is the store, else one named like the store, else the
  // org's only one. `note` says why there's none.
  async function setupFor(storeId) {
    const none = () => [], deF = await pick('DeliveryEstimationSetup', ['ExternalReference', 'Name', 'IsEnabled', 'ChannelId', 'Channel.Name']);
    if (!deF.includes('ExternalReference') || !deF.includes('IsEnabled')) return { setup: null, note: 'Delivery Estimations aren’t set up in this org.' };
    const [setups, [ws]] = await Promise.all([soql(`SELECT ${deF.join(', ')} FROM DeliveryEstimationSetup WHERE IsEnabled = true LIMIT 20`),
      storeId ? soql(`SELECT Name FROM WebStore WHERE Id = '${storeId}'`).catch(none) : []]);
    const lc = (v) => String(v ?? '').trim().toLowerCase(), store = lc(ws?.Name);
    const setup = setups.find((x) => storeId && x.ChannelId && x.ChannelId.slice(0, 15) === storeId.slice(0, 15))
      || setups.find((x) => store && (lc(x.Name) === store || lc(x.Channel?.Name) === store)) || (setups.length === 1 ? setups[0] : null);
    return setup ? { setup, note: null } : { setup: null, note: setups.length ? 'No Delivery Estimation Setup matches this store.' : 'No Delivery Estimation Setup is enabled.' };
  }
  async function csEstimates(cartId, methods, storeId, given = null) {
    const ids = idList(methods), none = () => [];
    if (!ids || (!cartId && !given)) return { estimates: {} };
    if (await featureOff('delivery')) return { estimates: {}, note: 'Delivery Estimation is turned off in this org.' };
    const [odF, ciF, dgF] = await Promise.all([
      pick('OrderDeliveryMethod', ['Id', 'ShippingCarrierMethodId', 'ShippingCarrierMethod.ExternalReference', 'ShippingCarrierMethod.ShippingCarrier.ExternalReference']),
      pick('CartItem', ['Id', 'Sku', 'Quantity', 'Type', 'Product2.StockKeepingUnit', 'ParentCartItemId']), pick('CartDeliveryGroup', ['CartId', 'DeliverToCountry', 'DeliverToState', 'DeliverToCity', 'DeliverToPostalCode'])]);
    if (!odF.includes('ShippingCarrierMethod.ExternalReference')) return { estimates: {}, note: 'Delivery Estimations aren’t set up in this org.' };
    const [{ setup, note: noSetup }, linked, cartItems, [dg]] = await Promise.all([
      setupFor(storeId),
      soql(`SELECT ${odF.join(', ')} FROM OrderDeliveryMethod WHERE Id IN (${ids}) AND ShippingCarrierMethodId != null`).catch(none),
      !given && ciF.includes('Quantity') ? soql(`SELECT ${ciF.join(', ')} FROM CartItem WHERE CartId = '${cartId}'${ciF.includes('Type') ? " AND Type = 'Product'" : ''} LIMIT 200`).catch(none) : [],
      !given && dgF.includes('CartId') ? soql(`SELECT ${dgF.join(', ')} FROM CartDeliveryGroup WHERE CartId = '${cartId}' LIMIT 1`).catch(none) : []]);
    // A bundle ships as its parts: its own item (one its parts sit under) isn't stock to estimate.
    const mains = new Set(cartItems.map((i) => i.ParentCartItemId).filter(Boolean)), items = cartItems.filter((i) => !mains.has(i.Id));
    if (!setup) return { estimates: {}, note: noSetup };
    if (!linked.length) return { estimates: {}, note: 'These delivery methods aren’t linked to shipping carrier methods.' };
    const products = given ? given.products : items.map((i) => ({ stockKeepingUnit: i.Product2?.StockKeepingUnit || i.Sku, quantity: Number(i.Quantity) })).filter((x) => x.stockKeepingUnit && x.quantity > 0);
    if (!products.length) return { estimates: {}, note: given ? 'These products have no SKUs.' : 'The cart’s products have no SKUs.' };
    const deliveryAddress = given ? given.deliveryAddress : dg && { country: dg.DeliverToCountry ?? undefined, state: dg.DeliverToState ?? undefined, city: dg.DeliverToCity ?? undefined, postalCode: dg.DeliverToPostalCode ?? undefined };
    const carriers = new Map(), missing = {};
    for (const m of linked) {
      const carrier = m.ShippingCarrierMethod?.ShippingCarrier?.ExternalReference, ref = m.ShippingCarrierMethod?.ExternalReference;
      if (carrier && ref) carriers.set(carrier, [...(carriers.get(carrier) || []), { id: m.Id, ref }]);
    }
    for (const id of methods) if (!linked.some((m) => m.Id === id)) missing[id] = 'It isn’t linked to a shipping carrier method.';
    const path = `/commerce/delivery/estimation-setup/${encodeURIComponent(setup.ExternalReference)}/estimate/estimate-date`, picked = {}, notes = [];
    await Promise.all([...carriers].map(async ([carrier, list]) => {
      let r;
      try { r = await api(path, { shippingCarrier: { externalReference: carrier, shippingCarrierMethods: [...new Set(list.map((x) => x.ref))].map((externalReference) => ({ externalReference })) }, products, ...(deliveryAddress && { deliveryAddress }) }); }
      catch (e) { notes.push(e.message); for (const { id } of list) missing[id] = e.message; return; }
      for (const { id, ref } of list) {
        const p = bestPlan(r?.deliveryEstimates || [], carrier, ref);
        if (p) picked[id] = p;
        else missing[id] = (r?.deliveryEstimates || []).length ? 'None of the setup’s locations offers this method. Assign it to them in Delivery Estimation’s location assignments, then sync the setup.'
          : 'No location in the setup’s location group can ship these products.';
      }
    }));
    // Where each shipment leaves from, by the location's external reference the API answers with.
    const refs = [...new Set(Object.values(picked).flatMap((p) => p.shipments.map((x) => x.location)))].filter((x) => /^[\w.@-]{1,80}$/.test(x || ''));
    const lF = refs.length ? await pick('Location', ['Name', 'ExternalReference']) : [];
    const locs = lF.length === 2 ? await soql(`SELECT Name, ExternalReference FROM Location WHERE ExternalReference IN (${refs.map((x) => `'${x}'`).join(', ')}) LIMIT 100`).catch(none) : [];
    const nameOf = new Map(locs.map((l) => [l.ExternalReference, l.Name]));
    for (const p of Object.values(picked)) for (const x of p.shipments) x.name = nameOf.get(x.location) ?? null;
    return { estimates: picked, missing, setup: setup.ExternalReference, note: [...new Set(notes)].join('; ') || null };
  }
  // When an order's items (or others, a replacement say) would arrive at its ship-to, and from where: the same Estimate Delivery
  // Date call, for the order's own store. The ship-to's country, state, city and postal code are read here and never leave
  // the server; skus are { sku, quantity } (every line still to ship when none are given). For Agentforce's delivery lookup.
  async function csOrderEstimates(orderId, skus, methods, groupId = null) {
    const [osF, dgF, oisF] = await Promise.all([pick('OrderSummary', ['Id', 'SalesStoreId']), pick('OrderDeliveryGroupSummary', ['Id', 'OrderSummaryId', 'DeliverToCountry', 'DeliverToState', 'DeliverToCity', 'DeliverToPostalCode']),
      pick('OrderItemSummary', ['Id', 'OrderSummaryId', 'Product2.StockKeepingUnit', 'TypeCode', 'QuantityAvailableToCancel'])]);
    if (!osF.includes('SalesStoreId') || !dgF.includes('OrderSummaryId')) return { estimates: {}, note: 'This org’s orders have no store or ship-to to estimate from.' };
    const [[os], groups, lines] = await Promise.all([soql(`SELECT ${osF.join(', ')} FROM OrderSummary WHERE Id = '${orderId}'`),
      soql(`SELECT ${dgF.join(', ')} FROM OrderDeliveryGroupSummary WHERE OrderSummaryId = '${orderId}' LIMIT 20`),
      skus.length || !oisF.includes('QuantityAvailableToCancel') ? [] : soql(`SELECT ${oisF.join(', ')} FROM OrderItemSummary WHERE OrderSummaryId = '${orderId}' AND QuantityAvailableToCancel > 0 LIMIT 200`)]);
    if (!os) throw Object.assign(new Error('Order not found'), { code: 404 });
    const g = groups.find((x) => groupId && x.Id.slice(0, 15) === groupId.slice(0, 15)) || groups[0];
    if (!g) return { estimates: {}, note: 'This order has no ship-to.' };
    const products = (skus.length ? skus.map((x) => ({ stockKeepingUnit: x.sku, quantity: x.quantity }))
      : lines.filter((l) => l.TypeCode !== 'Charge' && l.Product2?.StockKeepingUnit).map((l) => ({ stockKeepingUnit: l.Product2.StockKeepingUnit, quantity: Number(l.QuantityAvailableToCancel) }))).filter((x) => x.quantity > 0);
    if (!products.length) return { estimates: {}, note: 'Nothing on this order is still to ship.' };
    const deliveryAddress = { country: g.DeliverToCountry ?? undefined, state: g.DeliverToState ?? undefined, city: g.DeliverToCity ?? undefined, postalCode: g.DeliverToPostalCode ?? undefined };
    return { ...await csEstimates(null, methods, os.SalesStoreId, { products, deliveryAddress }), skus: products.map((x) => ({ sku: x.stockKeepingUnit, quantity: x.quantity })) };
  }
  // Stores near the customer that can hand the items over: Order Management's pickup estimate (nearby mode) for the store's
  // Delivery Estimation Setup. Where from is read here by Id, in this order: the order's ship-to, the customer's latest
  // ship-to, a saved address (the default first), the account's shipping address; a postal code the agent typed replaces
  // them. Only the postal code and country go to Order Management: a street isn't needed, and coordinates would win over
  // the postal code even when stale, so neither is read. `from` (the kind, city and state) is for the page only.
  // skus: [{ sku, quantity }]. Stores come back by distance, one row per store, with each SKU's available-to-order count.
  async function csPickup({ account, order = null, skus, postal = null, country = null }) {
    const none = () => [], [osF, dgF, cpF, acF] = await Promise.all([pick('OrderSummary', ['Id', 'SalesStoreId', 'AccountId', 'CreatedDate']),
      pick('OrderDeliveryGroupSummary', ['Id', 'OrderSummaryId', 'DeliverToCity', 'DeliverToState', 'DeliverToPostalCode', 'DeliverToCountry', 'CreatedDate', 'OrderSummary.AccountId']),
      pick('ContactPointAddress', ['City', 'State', 'PostalCode', 'Country', 'IsDefault', 'ParentId']),
      pick('Account', ['Id', 'ShippingCity', 'ShippingState', 'ShippingPostalCode', 'ShippingCountry'])]);
    const dg = (where, dir) => (dgF.includes('DeliverToPostalCode') ? soql(`SELECT ${dgF.join(', ')} FROM OrderDeliveryGroupSummary WHERE ${where} ORDER BY CreatedDate ${dir} LIMIT 5`).catch(none) : []);
    const [[os], mine, latest, saved, [acc]] = await Promise.all([
      order && osF.includes('SalesStoreId') ? soql(`SELECT ${osF.join(', ')} FROM OrderSummary WHERE Id = '${order}'`).catch(none) : [],
      order ? dg(`OrderSummaryId = '${order}'`, 'ASC') : [],
      dgF.includes('OrderSummary.AccountId') ? dg(`OrderSummary.AccountId = '${account}'`, 'DESC') : [],
      cpF.includes('ParentId') ? soql(`SELECT ${cpF.join(', ')} FROM ContactPointAddress WHERE ParentId = '${account}' ORDER BY IsDefault DESC LIMIT 20`).catch(none) : [],
      acF.includes('ShippingPostalCode') ? soql(`SELECT ${acF.join(', ')} FROM Account WHERE Id = '${account}'`).catch(none) : []]);
    const at = (kind, city, state, postalCode, c) => ({ kind, city: city ?? null, state: state ?? null, postalCode: String(postalCode ?? '').trim(), country: countryCode(c, postalCode) });
    const typed = postal ? { kind: 'typed', city: null, state: null, postalCode: String(postal).trim().toUpperCase().replace(/\s+/g, ' '), country: country ? String(country).toUpperCase() : null } : null;
    const candidates = [...mine.map((g) => at('order', g.DeliverToCity, g.DeliverToState, g.DeliverToPostalCode, g.DeliverToCountry)),
      ...latest.map((g) => at('latest', g.DeliverToCity, g.DeliverToState, g.DeliverToPostalCode, g.DeliverToCountry)),
      ...saved.map((a) => at('saved', a.City, a.State, a.PostalCode, a.Country)),
      ...(acc ? [at('account', acc.ShippingCity, acc.ShippingState, acc.ShippingPostalCode, acc.ShippingCountry)] : [])];
    const near = candidates.find((x) => x.postalCode), origin = typed ? { ...typed, country: typed.country || near?.country || countryCode(null, typed.postalCode) } : near;
    const from = origin ? { kind: origin.kind, city: origin.city, state: origin.state } : null, unit = unitFor(origin?.country);
    const out = { stores: [], from, radius: PICKUP.radius, unit, country: origin?.country ?? null, setup: null, note: null, needPostal: false, needCountry: false };
    if (!origin?.postalCode) return { ...out, needPostal: true };
    if (!origin.country) return { ...out, needCountry: true };
    if (await featureOff('delivery')) return { ...out, note: 'Delivery Estimation is turned off in this org.' };
    const store = os?.SalesStoreId || (osF.includes('SalesStoreId') ? (await soql(`SELECT SalesStoreId FROM OrderSummary WHERE AccountId = '${account}' AND SalesStoreId != null ORDER BY CreatedDate DESC LIMIT 1`).catch(none))[0]?.SalesStoreId : null);
    const { setup, note } = await setupFor(store || null);
    if (!setup) return { ...out, note };
    const products = skus.map((x) => ({ stockKeepingUnit: x.sku, quantity: x.quantity }));
    let r;
    try {
      r = await api(`/commerce/delivery/estimation-setup/${encodeURIComponent(setup.ExternalReference)}/estimate/bopis`,
        { products, address: { countryCode: origin.country, postalCode: origin.postalCode }, unit, radius: PICKUP.radius, maxReturnedLocations: PICKUP.max });
    } catch (e) {
      if (e.authorize) throw e; // in-org, the agent allows API access first: the page shows how
      return { ...out, setup: setup.ExternalReference, note: e.httpStatus === 404 ? 'This org doesn’t offer pickup estimates (it needs API 68).' : e.message };
    }
    const results = (r?.results || []).filter((x) => /^[\w.@-]{1,80}$/.test(x.location || '')), refs = [...new Set(results.map((x) => x.location))];
    const lF = refs.length ? await pick('Location', ['Id', 'Name', 'ExternalReference']) : [];
    const locs = lF.includes('ExternalReference') ? await soql(`SELECT ${lF.join(', ')} FROM Location WHERE ExternalReference IN (${refs.map((x) => `'${x}'`).join(', ')}) LIMIT 100`).catch(none) : [];
    const byRef = new Map(locs.map((l) => [l.ExternalReference, l])), first = (xs) => xs.filter(Boolean).sort()[0] ?? null, last = (xs) => xs.filter(Boolean).sort().at(-1) ?? null;
    const stores = refs.map((ref) => {
      const rows = results.filter((x) => x.location === ref), items = Object.fromEntries(rows.map((x) => [x.stockKeepingUnit, Number(x.inventory?.availableToOrder) || 0]));
      return { id: byRef.get(ref)?.Id ?? null, name: byRef.get(ref)?.Name ?? ref, ref, distance: Number(rows[0].distance), unit: rows[0].unit || unit,
        // Ready when its last item is; ordered by the earliest cutoff.
        pickupFrom: last(rows.map((x) => x.inStore?.earliestPickupTime)), orderBy: first(rows.map((x) => x.inStore?.orderCutoffTime)), items,
        all: skus.every((x) => (items[x.sku] ?? 0) >= x.quantity) };
    }).sort((a, b) => a.distance - b.distance);
    return { ...out, stores, setup: setup.ExternalReference, note: (r?.errors || []).map((e) => e?.message || e).filter(Boolean).join('; ') || null };
  }
  // Each entry of an Estimate Delivery Date answer is a plan of its own (where everything ships from), split into shipments
  // by location. The plan shown is the one where everything has arrived soonest, for a method every shipment offers.
  function bestPlan(plans, carrier, ref) {
    const day = (v) => v?.max || v?.min;
    const ready = plans.map((p) => (p.deliveryEstimateGroup || []).map((g) => ({ g, m: (g.shippingMethods || []).find((m) => m.shippingCarrier === carrier && m.shippingCarrierMethod === ref && m.estimatedDeliveryDate?.min) })))
      .filter((gs) => gs.length && gs.every((x) => x.m));
    if (!ready.length) return null;
    const done = (gs) => gs.map((x) => day(x.m.estimatedDeliveryDate)).sort().at(-1);
    const [gs] = ready.sort((a, b) => done(a).localeCompare(done(b)) || a.length - b.length);
    const first = (xs) => xs.filter(Boolean).sort()[0] ?? null;
    return { from: first(gs.map((x) => x.m.estimatedDeliveryDate.min)), to: done(gs), shipBy: first(gs.map((x) => x.m.estimatedShipDate?.min)), cutoff: first(gs.map((x) => x.m.orderCutoffTime)),
      plans: plans.length, shipments: gs.map(({ g, m }) => ({ location: g.location ?? null, name: null,
        skus: (g.productDeliveryEstimations || []).map((x) => ({ sku: x.stockKeepingUnit, quantity: x.quantity })), from: m.estimatedDeliveryDate.min, to: day(m.estimatedDeliveryDate), shipBy: m.estimatedShipDate?.min ?? null })) };
  }

  // Stores an order on behalf can use, with their price books and payment integration, whether the account already buys
  // there, and (B2B) the account's buyer users. B2CE stores (B2C Commerce sites) take orders through the same cart and
  // checkout calls, as Order on Behalf Of places them; their prices are B2C Commerce's, so they have no price book.
  async function csStores(accountId) {
    const wsF = await pick('WebStore', ['Id', 'Name', 'Type', 'SupportedCurrencies', 'DefaultLanguage']);
    if (!wsF.includes('Id')) return { available: false, stores: [] };
    const nativeP = nativePayNow(true);
    // A Lightning store sells only while its Experience Cloud site is Live (Commerce answers "Webstore is inactive" otherwise).
    // A B2C Commerce (B2CE) store has no site in the org. Null: this org's sites can't be read, so nothing is said either way.
    const netF = await pick('WebStoreNetwork', ['WebStoreId', 'Network.Status']);
    const [stores, pbs, sis, nets] = await Promise.all([
      soql(`SELECT ${wsF.join(', ')} FROM WebStore ORDER BY Name LIMIT 50`),
      soql('SELECT WebStoreId, Pricebook2Id FROM WebStorePricebook WHERE IsActive = true LIMIT 500').catch(() => []),
      soql("SELECT StoreId, ServiceProviderType FROM StoreIntegratedService WHERE ServiceProviderType = 'Payment' LIMIT 200").catch(() => []),
      netF.length === 2 ? soql(`SELECT ${netF.join(', ')} FROM WebStoreNetwork LIMIT 500`).catch(() => null) : null]);
    const siteOf = (s) => nets?.find((n) => n.WebStoreId === s.Id)?.Network?.Status ?? null;
    // A B2C Commerce store has no on/off switch in the org, so it counts as in use when it took an order in the last 12
    // months: one indexed lookup per store (SalesStoreId), never a count over the year's orders. Null: unknown.
    const osF = await pick('OrderSummary', ['SalesStoreId', 'OrderedDate']);
    const orderedP = Promise.all(stores.map((s) => (s.Type !== 'B2CE' || osF.length < 2 || !ID_RE.test(s.Id || '') ? null
      : soql(`SELECT Id FROM OrderSummary WHERE SalesStoreId = '${s.Id}' AND OrderedDate = LAST_N_DAYS:365 LIMIT 1`).then((r) => r.length > 0, () => null))));
    let buyer = null, groups = [], users = [], recent = null;
    if (accountId) {
      const [ba, gm, us, last] = await Promise.all([
        soql(`SELECT Id, IsActive FROM BuyerAccount WHERE BuyerId = '${accountId}' LIMIT 1`).catch(() => null),
        soql(`SELECT BuyerGroupId FROM BuyerGroupMember WHERE BuyerId = '${accountId}' LIMIT 50`).catch(() => []),
        soql(`SELECT Id, Name, Username FROM User WHERE AccountId = '${accountId}' AND IsActive = true ORDER BY Name LIMIT 20`).catch(() => []),
        soql(`SELECT SalesStoreId FROM OrderSummary WHERE AccountId = '${accountId}' AND SalesStoreId != null ORDER BY CreatedDate DESC LIMIT 1`).catch(() => [])]);
      buyer = ba?.[0] ? { id: ba[0].Id, active: ba[0].IsActive !== false } : null;
      users = us.map((u) => ({ id: u.Id, name: u.Name, username: u.Username }));
      recent = last[0]?.SalesStoreId ?? null;
      const gids = idList(gm.map((g) => g.BuyerGroupId));
      groups = gids ? await soql(`SELECT WebStoreId FROM WebStoreBuyerGroup WHERE BuyerGroupId IN (${gids})`).then((r) => r.map((x) => x.WebStoreId)).catch(() => []) : [];
    }
    const [ordered, links, native] = await Promise.all([orderedP, has('PaymentLink'), nativeP]);
    return { available: true, buyer, users, recent,
      stores: stores.map((s, i) => ({ id: s.Id, name: s.Name, type: s.Type ?? null, currency: String(s.SupportedCurrencies || 'USD').split(';')[0],
        pricebooks: pbs.filter((p) => p.WebStoreId === s.Id).map((p) => p.Pricebook2Id), payment: sis.some((x) => x.StoreId === s.Id), payLink: links && (!!methodSetOf(native, s.Id) || sis.some((x) => x.StoreId === s.Id)), member: groups.includes(s.Id),
        site: siteOf(s), live: s.Type === 'B2CE' || !nets ? null : siteOf(s) === 'Live', ordered: ordered[i] })) };
  }

  // Products by name, code or SKU with a price from the store's price books (lowest wins, as the stores' LowestPrice strategy
  // does), or from a given price book (the order's, when it has no web store). Falls back to the standard price book.
  // In a store (no order price book), only what the store can sell this customer: a product must be in one of
  // the store's catalog categories, and entitled to one of the customer's buyer groups when they belong to any. Commerce
  // refuses anything else at the cart ("You can't view …"), so offering it would only fail later.
  async function sellable(store, account) {
    const none = () => [], [wc, bg] = await Promise.all([has('WebStoreCatalog'), account ? has('BuyerGroupMember') : false]);
    const cats = wc ? await soql(`SELECT Id FROM ProductCategory WHERE CatalogId IN (SELECT ProductCatalogId FROM WebStoreCatalog WHERE SalesStoreId = '${store}') LIMIT 2000`).catch(none) : [];
    const policies = bg ? await soql(`SELECT PolicyId FROM CommerceEntitlementBuyerGroup WHERE BuyerGroupId IN (SELECT BuyerGroupId FROM BuyerGroupMember WHERE BuyerId = '${account}') AND Policy.IsActive = true LIMIT 200`).catch(none) : [];
    return [cats.length && `Product2Id IN (SELECT ProductId FROM ProductCategoryProduct WHERE ProductCategoryId IN (${idList(cats.map((c) => c.Id))}))`,
      policies.length && `Product2Id IN (SELECT ProductId FROM CommerceEntitlementProduct WHERE PolicyId IN (${idList(policies.map((p) => p.PolicyId))}))`].filter(Boolean);
  }
  // A new order's products, and those Edit, Swap and Exchange add to an order (in its SalesStoreId, as its customer), come from
  // Order Management's own product search and details for the store, as the customer: the Connect API Order on Behalf Of's
  // product picker calls (runtime_commerce_oms:productDetails). Only an order without a web store searches its price book. They know the store's catalog,
  // the customer's entitlements and prices, its variations and purchase quantity rules (OM asks the store's Commerce search,
  // or B2C Commerce for a B2CE store). Search answers names, SKUs and variation values only, so each hit's price comes from its
  // details; one variant's details price all its siblings, so a family is asked once and shown as one product with options.
  // A product the customer can't buy answers an error (PRICE_NOT_FOUND) and is shown with it. When the search isn't working,
  // the store's catalog is searched directly (sellable) and `note` says so.
  const omProducts = (store) => `/commerce/order-management/webstores/${store}/products`;
  async function omDetails(store, skuOrId, account, extra = '') {
    const r = await api(`${omProducts(store)}/${encodeURIComponent(skuOrId)}?effectiveAccountId=${account}${extra}`);
    if (r?.success === false || r?.errors?.length) throw new Error(errorText(r) || 'No details for this product');
    return r;
  }
  const amount = (x) => (x == null || x === '' ? null : Number(x));
  const plain = (s) => (s == null ? null : plainText(String(s))); // B2C Commerce names come HTML-escaped ("Men&#39;s")
  // A Lightning store's CMS images (/cms/delivery/media/…) are served by its Experience Cloud site, not the org: the site's
  // address comes from Connect's communities, once per store. Null: the store has no site, or it can't be read (asked again).
  const sites = new Map();
  function siteUrl(store) {
    if (!sites.has(store)) sites.set(store, (async () => {
      const [n] = await soql(`SELECT NetworkId FROM WebStoreNetwork WHERE WebStoreId = '${store}' LIMIT 1`);
      const c = n?.NetworkId && ID_RE.test(n.NetworkId) ? await api(`/connect/communities/${n.NetworkId}`) : null;
      return /^https:\/\/[^/?#]+(\/[^?#]*)?$/i.test(c?.siteUrl || '') ? c.siteUrl.replace(/\/+$/, '') : null;
    })().catch(() => { sites.delete(store); return null; }));
    return sites.get(store);
  }
  const onSite = (u) => /^\/cms\/delivery\/media\//.test(u ? plainText(String(u)) : '');
  // An image is kept when it's https, or a CMS image and the store has a site to serve it (its /sfsites/c resources).
  const mediaUrl = (u, site) => { const x = u ? plainText(String(u)) : ''; return /^https:\/\//i.test(x) ? x : site && onSite(x) ? `${site}/sfsites/c${x}` : null; };
  const omOptions = (attrs) => (attrs || []).map((a) => ({ name: a.label || a.apiName,
    values: (a.variationAttributeValues || []).map((v) => ({ value: v.value ?? v.name, label: v.name ?? v.value, orderable: v.orderable !== false })) })).filter((a) => a.values.length);
  // A variant names its values by the attribute's label (Lightning stores: "Pack Size") or its API name (B2C Commerce: "count");
  // both become the option's name. A B2C Commerce variant Salesforce has no product for comes with an empty productId (null
  // here): a cart takes products by their Salesforce Id, so it can't be ordered.
  function omVariants(vs, attrs) {
    const key = new Map((attrs || []).flatMap((a) => [[a.apiName, a.label || a.apiName], [a.label, a.label || a.apiName]]).filter(([k]) => k));
    return (vs || []).map((v) => ({ productId: v.productId || null, sku: v.stockKeepingUnit ?? null, price: amount(v.unitPrice), listPrice: amount(v.listPrice) || null,
      values: Object.fromEntries(Object.entries(v.variationValues || {}).map(([k, x]) => [key.get(k) ?? k, x])) }));
  }
  const omRule = (r) => (r ? { min: amount(r.minimum), max: amount(r.maximum), step: amount(r.increment) } : null);
  const labelOf = (options, name, value) => options?.find((a) => a.name === name)?.values.find((x) => x.value === value);
  // "Chai Post 0.5L PET - 6 pack" without its variation values, or their labels ("Eco Pod, Chai 6 Pack", value 6): the family's name.
  const familyName = (name, values, options) => Object.entries(values || {}).reduce((n, [k, v]) => {
    for (const t of [labelOf(options, k, v)?.label, v].filter(Boolean).map(String)) {
      const i = n.toLowerCase().lastIndexOf(t.toLowerCase());
      if (i > 0 && i + t.length === n.length) return n.slice(0, i).replace(/[\s,(–—-]+$/, '');
    }
    return n;
  }, String(name || '')) || name;
  // The variant a family starts at: the one whose SKU was typed, else the first that can be ordered in the order the store
  // lists its options (6 pack before 60 pack), whichever variant the search happened to hit. A B2C Commerce master comes
  // back from search as a product of its own, and only its variants can be ordered: those Salesforce has a product for.
  function variantFor(variants, options, typed) {
    const t = String(typed || '').trim().toLowerCase(), had = variants.filter((v) => v.productId), hit = t && had.find((v) => v.sku?.toLowerCase() === t);
    if (hit) return hit;
    const rank = (v) => (options || []).map((a) => { const i = a.values.findIndex((x) => x.value === v.values[a.name]); return i < 0 ? a.values.length : i; });
    const before = (a, b) => { const x = rank(a), y = rank(b), i = x.findIndex((n, k) => n !== y[k]); return i < 0 ? 0 : x[i] - y[i]; };
    const ok = had.filter((v) => Object.entries(v.values).every(([k, x]) => labelOf(options, k, x)?.orderable !== false));
    return [...(ok.length ? ok : had.length ? had : variants)].sort(before)[0] || null;
  }
  async function omSearch(text, store, account, pageSize = 12) {
    const r = await api(`${omProducts(store)}?${new URLSearchParams({ searchTerm: String(text).trim().slice(0, 80), effectiveAccountId: account, page: '0', pageSize: String(pageSize) })}`);
    if (r?.success === false || r?.errors?.length) throw new Error(errorText(r) || 'The product search failed');
    const hits = (r?.products || []).filter((x) => x.stockKeepingUnit), got = new Map(); // SKU → details, or { error }
    // Never excludeAttributeSetInfo: with it, every variation value comes back as not orderable.
    const ask = (sku, extra = '') => omDetails(store, sku, account, `&excludeMedia=true${extra}`).catch((e) => ({ error: e.message }));
    const family = (x) => x.productClass === 'Variation' || x.productClass === 'VariationParent';
    const siteP = hits.some((x) => onSite(x.image?.url)) ? siteUrl(store) : null;
    await Promise.all([
      ...hits.filter((x) => !family(x)).map(async (x) => got.set(x.stockKeepingUnit, await ask(x.stockKeepingUnit))),
      (async () => {
        for (const x of hits.filter(family)) {
          if (got.has(x.stockKeepingUnit)) continue;
          let d = await ask(x.stockKeepingUnit, x.productClass === 'VariationParent' ? '&excludePrices=true' : '');
          // A parent has no price of its own: its first variant's details carry the family's prices.
          if (x.productClass === 'VariationParent' && d.variants?.[0]?.stockKeepingUnit) d = await ask(d.variants[0].stockKeepingUnit);
          got.set(x.stockKeepingUnit, d);
          for (const v of d.variants || []) if (v.stockKeepingUnit && !got.has(v.stockKeepingUnit)) got.set(v.stockKeepingUnit, d);
        }
      })()]);
    const seen = new Set(), shown = new Set(), list = [], site = await siteP;
    for (const x of hits) {
      const d = got.get(x.stockKeepingUnit);
      if (!d || seen.has(d)) continue;
      seen.add(d);
      const options = omOptions(d.attributes), variants = omVariants(d.variants, d.attributes), v = variants.length ? variantFor(variants, options, text) : null;
      const self = !v || (!!v.productId && v.productId === d.productId), name = plain(d.name ?? x.name);
      const own = d.productId ? variants.find((y) => y.productId === d.productId) : null; // the details' own variant, when the hit was one
      // A family's product is a variant's: its master isn't one to order. Null when Salesforce has none of them.
      const id = (variants.length ? v?.productId : d.productId) || null;
      const keys = [id, ...variants.map((y) => y.sku)].filter(Boolean);
      if (keys.some((k) => shown.has(k))) continue; // a family already shown through another of its products
      keys.forEach((k) => shown.add(k));
      // A bundle's parts, from its details (a Lightning store's: B2C Commerce's details have none).
      const parts = (d.productClass ?? x.productClass) === 'Bundle' && Array.isArray(d.childItems) ? d.childItems.map((c) => ({ productId: c.productId || null, name: plain(c.name), sku: c.stockKeepingUnit ?? null, quantity: Number(c.quantity) || 1 })) : null;
      list.push({ productId: id, sku: v?.sku ?? d.stockKeepingUnit ?? x.stockKeepingUnit, name, code: null, family: null, kind: d.productClass ?? x.productClass ?? null, ...(parts && { parts }),
        parentName: variants.length ? familyName(name, own?.values, options) : null, image: mediaUrl(x.image?.url, site), currency: d.currencyIsoCode ?? null,
        price: self ? amount(d.unitPrice) : v.price, listPrice: self ? amount(d.listPrice) || null : v.listPrice, rule: omRule(d.productQuantityRule), options, variants, error: d.error ?? null });
    }
    await markBundles(list, store);
    return { list, total: r?.totalRecordsFound ?? list.length };
  }
  // Which hits are bundles (or sets) and whether they can be sold here: Order on Behalf Of can't configure a bundle, sets aren't
  // sold one by one, and a B2C Commerce store can't sell either (its search calls them Simple, and its cart takes plain SKUs),
  // so each hit's own Product2 Type says what it is. A bundle that can be sold keeps its parts; one that can't loses them.
  const storeTypes = new Map();
  const storeType = (store) => { if (!storeTypes.has(store)) storeTypes.set(store, soql(`SELECT Id, Type FROM WebStore WHERE Id = '${store}'`).then(([w]) => w?.Type ?? null).catch(() => { storeTypes.delete(store); return null; })); return storeTypes.get(store); };
  async function markBundles(list, store) {
    const ids = idList(list.map((x) => x.productId)), [b2ce, pf] = await Promise.all([storeType(store).then((t) => t === 'B2CE'), pick('Product2', ['Id', 'Type', 'ConfigureDuringSale'])]);
    const own = ids && pf.includes('Type') ? new Map((await soql(`SELECT ${pf.join(', ')} FROM Product2 WHERE Id IN (${ids})`).catch(() => [])).map((r) => [r.Id, r])) : new Map();
    for (const x of list) {
      const t = own.get(x.productId), kind = x.kind === 'Bundle' || x.kind === 'Set' ? x.kind : t?.Type ?? null;
      const mark = bundleMark(kind, t?.ConfigureDuringSale ?? null, b2ce);
      Object.assign(x, mark);
      if (mark.bundle !== 'ok') delete x.parts;
    }
  }
  // ---------- a B2C Commerce product Salesforce has no product for ----------
  // What the write gate makes Salesforce products from (om-actions.js product.create): the store's type, and each SKU of the
  // product that no Product2 has, by Order Management's details for it (a variant's list its whole family) and a look for
  // each SKU among Product2s, with the name B2C Commerce gives it, as B2C Commerce's connector names the products it makes:
  // plain text on one line, the SKU when there's none (productName in SomServiceActions.cls, which reads the same). Nothing
  // is optional: a read that fails throws, so the gate refuses.
  const productName = (s, sku) => (plain(s) || '').replace(/\s+/g, ' ').trim().slice(0, 255) || sku;
  const soqlText = (s) => `'${String(s).replace(/[\\']/g, '\\$&')}'`;
  async function productFacts(store, account, sku) {
    if (!ID_RE.test(store || '') || !ID_RE.test(account || '') || !SKU_RE.test(sku || '')) bad('Bad store, customer or SKU');
    const [[w], d] = await Promise.all([soql(`SELECT Id, Type FROM WebStore WHERE Id = '${store}'`), omDetails(store, sku, account, '&excludeMedia=true')]);
    const all = (d.variants?.length ? d.variants : [d]).map((v) => ({ sku: v.stockKeepingUnit || (v === d ? sku : null), productId: v.productId || null }))
      .filter((v) => v.sku && SKU_RE.test(v.sku));
    const want = all.filter((v) => !v.productId);
    const had = want.length ? await soql(`SELECT Id, StockKeepingUnit FROM Product2 WHERE StockKeepingUnit IN (${want.map((v) => soqlText(v.sku)).join(', ')}) LIMIT 200`) : [];
    const has = new Set(had.map((r) => String(r.StockKeepingUnit).toLowerCase()));
    return { storeType: w?.Type ?? null, missing: want.filter((v) => !has.has(v.sku.toLowerCase())).map((v) => ({ sku: v.sku, name: productName(d.name, v.sku) })),
      existing: Object.fromEntries([...all.filter((v) => v.productId).map((v) => [v.sku, v.productId]), ...had.map((r) => [r.StockKeepingUnit, r.Id])]) };
  }
  async function csProducts(text, { store, pricebook, account, pageSize = 12 } = {}) {
    const t = likeEsc(text);
    if (t.replace(/\\/g, '').length < 2) return { list: [] };
    let note = null;
    if (store && account && !pricebook) {
      try { return { source: 'search', ...await omSearch(text, store, account, pageSize) }; }
      catch (e) { note = `Order Management’s product search isn’t working (${e.message.replace(/\s*Contact your store admin.*$/i, '').replace(/[.\s]+$/, '')}), so this searches the store’s catalog directly.`; }
    }
    let books = pricebook ? [pricebook] : [], source = pricebook ? 'order' : 'store';
    if (!books.length && store) books = (await soql(`SELECT Pricebook2Id FROM WebStorePricebook WHERE WebStoreId = '${store}' AND IsActive = true`).catch(() => [])).map((r) => r.Pricebook2Id);
    if (!books.length) { books = (await soql('SELECT Id FROM Pricebook2 WHERE IsStandard = true LIMIT 1').catch(() => [])).map((r) => r.Id); source = 'standard'; }
    const pf = await pick('PricebookEntry', ['Id', 'UnitPrice', 'Pricebook2Id', 'Product2Id', 'Product2.Name', 'Product2.ProductCode', 'Product2.StockKeepingUnit', 'Product2.Family', 'CurrencyIsoCode',
      'Product2.Type', 'Product2.ConfigureDuringSale']);
    const ids = idList(books);
    if (!ids || !pf.includes('Product2Id')) return { list: [], source };
    const by = ['Name', 'ProductCode', 'StockKeepingUnit'].filter((x) => pf.includes(`Product2.${x}`)).map((x) => `Product2.${x} LIKE '%${t}%'`).join(' OR ');
    const [only, b2ce] = await Promise.all([store && !pricebook ? sellable(store, account) : [], store ? storeType(store).then((x) => x === 'B2CE') : false]);
    if (note) source = 'catalog';
    const rows = await soql(`SELECT ${pf.join(', ')} FROM PricebookEntry WHERE IsActive = true AND Pricebook2Id IN (${ids}) AND Product2.IsActive = true AND (${by})${only.map((w) => ` AND ${w}`).join('')} ORDER BY Product2.Name LIMIT 40`);
    const best = new Map();
    for (const r of rows) { const b = best.get(r.Product2Id); if (!b || r.UnitPrice < b.UnitPrice) best.set(r.Product2Id, r); }
    return { source, note, list: [...best.values()].slice(0, 15).map((r) => ({ productId: r.Product2Id, name: r.Product2?.Name ?? null, code: r.Product2?.ProductCode ?? null, sku: r.Product2?.StockKeepingUnit ?? null,
      family: r.Product2?.Family ?? null, price: r.UnitPrice ?? null, pricebookEntryId: r.Id, currency: r.CurrencyIsoCode ?? null, ...bundleMark(r.Product2?.Type, r.Product2?.ConfigureDuringSale, b2ce) })) };
  }

  // Omnichannel Inventory for a new order, as Order on Behalf Of's product picker applies it (applyOci): stock in the store's
  // own inventory source (WebStoreInventorySource) when it has one, else in its Delivery Estimation Setup's location group,
  // or in the location group the agent picks. The number shown is the source's dimension (available to order or to
  // fulfill). `groups` are the OCI-synced location groups to pick from. With `locationIds`, every one of those locations at
  // once (where a fulfillment order could come from), in one call: `byLocation` has each one's stock by SKU.
  async function csAvailability(store, skus, groupId, locationId, locationIds = []) {
    const none = () => [];
    if (locationIds.length) return csStockAt(store, skus, locationIds);
    // One location (where a fulfillment order would come from): its Omnichannel Inventory reference, by the Location's Id.
    const [loc] = locationId ? await soql(`SELECT Id, Name, ExternalReference FROM Location WHERE Id = '${locationId}'`).catch(none) : [];
    if (locationId && !loc?.ExternalReference) return { available: false, note: 'Omnichannel Inventory doesn’t know this location (it has no external reference).' };
    const [gF, srcF, deF] = await Promise.all([pick('LocationGroup', ['Id', 'LocationGroupName', 'ExternalReference', 'ShouldSyncWithOci']),
      pick('WebStoreInventorySource', ['WebStoreId', 'LocationSourceId', 'LocationSourceExtRef', 'IsEnabled', 'IsDefault', 'InventoryDimension']),
      pick('DeliveryEstimationSetup', ['Name', 'IsEnabled', 'LocationGroupId', 'ChannelId', 'Channel.Name'])]);
    if (!gF.includes('ExternalReference')) return { available: false, note: 'Omnichannel Inventory isn’t set up in this org.' };
    const [groups, sources, setups, [ws]] = await Promise.all([
      soql(`SELECT ${gF.join(', ')} FROM LocationGroup WHERE ExternalReference != null${gF.includes('ShouldSyncWithOci') ? ' AND ShouldSyncWithOci = true' : ''} ORDER BY LocationGroupName LIMIT 100`).catch(none),
      srcF.includes('LocationSourceExtRef') ? soql(`SELECT ${srcF.join(', ')} FROM WebStoreInventorySource WHERE WebStoreId = '${store}' AND IsEnabled = true ORDER BY IsDefault DESC LIMIT 5`).catch(none) : [],
      deF.includes('LocationGroupId') ? soql(`SELECT ${deF.join(', ')} FROM DeliveryEstimationSetup WHERE IsEnabled = true LIMIT 20`).catch(none) : [],
      soql(`SELECT Name FROM WebStore WHERE Id = '${store}'`).catch(none)]);
    const lc = (v) => String(v ?? '').trim().toLowerCase(), name = lc(ws?.Name), byId = new Map(groups.map((g) => [g.Id, g])), byRef = new Map(groups.map((g) => [g.ExternalReference, g]));
    const setup = setups.find((x) => x.ChannelId && x.ChannelId.slice(0, 15) === store.slice(0, 15)) || setups.find((x) => name && (lc(x.Name) === name || lc(x.Channel?.Name) === name)) || (setups.length === 1 ? setups[0] : null);
    const src = sources[0];
    // The agent's pick, else the store's inventory source (a group, or a single location), else its delivery setup's group.
    const chosen = groupId && byId.get(groupId), fromSrc = src && (byRef.get(src.LocationSourceExtRef) || byId.get(src.LocationSourceId));
    const at = loc ? { kind: 'location', ref: loc.ExternalReference, id: loc.Id, name: loc.Name, from: 'chosen' }
      : chosen ? { kind: 'group', ref: chosen.ExternalReference, id: chosen.Id, name: chosen.LocationGroupName, from: 'chosen' }
      : fromSrc ? { kind: 'group', ref: fromSrc.ExternalReference, id: fromSrc.Id, name: fromSrc.LocationGroupName, from: 'store' }
      : src?.LocationSourceExtRef ? { kind: 'location', ref: src.LocationSourceExtRef, id: src.LocationSourceId, name: src.LocationSourceExtRef, from: 'store' }
      : setup && byId.get(setup.LocationGroupId) ? { kind: 'group', ref: byId.get(setup.LocationGroupId).ExternalReference, id: setup.LocationGroupId, name: byId.get(setup.LocationGroupId).LocationGroupName, from: 'setup' } : null;
    const dimension = src?.InventoryDimension === 'AvailableToFulfill' ? 'availableToFulfill' : 'availableToOrder';
    const list = groups.map((g) => ({ id: g.Id, name: g.LocationGroupName, ref: g.ExternalReference }));
    if (!at) return { available: true, at: null, groups: list, dimension, bySku: {}, note: 'Choose where to check stock: this store has no inventory source.' };
    const want = [...new Set(skus)].slice(0, 100), bySku = {};
    if (want.length) {
      const r = await api(OCI_AVAIL, { [at.kind === 'group' ? 'locationGroupIdentifiers' : 'locationIdentifiers']: [at.ref], stockKeepingUnits: want });
      const recs = [...(r?.locationGroups || []), ...(r?.locations || [])].flatMap((x) => x.inventoryRecords || []); // OCI sends both lists, one empty
      Object.assign(bySku, stockBySku(recs, want, dimension));
    }
    return { available: true, at, groups: list, dimension, bySku };
  }
  // OCI's inventory records as { sku: { known, qty, … } }, qty in the given dimension.
  function stockBySku(recs, want, dimension) {
    const bySku = {};
    for (const sku of want) {
      const x = recs.find((y) => y.stockKeepingUnit === sku);
      const next = (x?.futures || []).filter((f) => f.quantity > 0 && Date.parse(f.expectedDate) > Date.now()).sort((a, b) => a.expectedDate.localeCompare(b.expectedDate))[0];
      bySku[sku] = x?.exists === false || !x ? { known: false } : { known: true, qty: x[dimension] ?? 0, atf: x.availableToFulfill ?? 0, ato: x.availableToOrder ?? 0, onHand: x.onHand ?? 0, reserved: x.reserved ?? 0,
        next: next ? { date: next.expectedDate, qty: next.quantity } : null };
    }
    return bySku;
  }
  // Stock at several locations, for a fulfillment order: what each can ship now (available to fulfill), in one OCI call.
  // A location OCI doesn't know is listed in `unknown`: one with no external reference, or one OCI says doesn't exist. OCI
  // fails the whole call for one location it hasn't synced ("No location exists with ID '02324'", a demo org), so that one is
  // dropped and the rest asked again. Two locations can share a reference; they're one location to OCI.
  async function csStockAt(store, skus, locationIds) {
    const ids = [...new Set(locationIds)], want = [...new Set(skus)].slice(0, 100);
    const locs = await soql(`SELECT Id, Name, ExternalReference FROM Location WHERE Id IN (${ids.map((x) => `'${x}'`).join(', ')})`).catch(() => []);
    let known = locs.filter((l) => l.ExternalReference);
    const dimension = 'availableToFulfill', unknownOf = () => ids.filter((x) => !known.some((l) => l.Id === x));
    if (!known.length || !want.length) return { available: known.length > 0, dimension, byLocation: {}, unknown: unknownOf(), note: known.length ? null : 'Omnichannel Inventory doesn’t know these locations (none has an external reference).' };
    let r;
    for (let tries = 0; ; tries++) {
      try { r = await api(OCI_AVAIL, { locationIdentifiers: [...new Set(known.map((l) => l.ExternalReference))], stockKeepingUnits: want }); break; } catch (e) {
        const ref = String(e?.message || '').match(/No location exists with ID (?:'|&#39;|")([^'"&]+)/)?.[1];
        if (!ref || tries >= 5 || !known.some((l) => l.ExternalReference === ref)) throw e;
        known = known.filter((l) => l.ExternalReference !== ref);
        if (!known.length) return { available: false, dimension, byLocation: {}, unknown: unknownOf(), note: 'Omnichannel Inventory doesn’t know these locations.' };
      }
    }
    const at = new Map((r?.locations || []).map((x) => [x.locationIdentifier, x.inventoryRecords || []]));
    return { available: true, dimension, unknown: unknownOf(), byLocation: Object.fromEntries(known.map((l) => [l.Id, stockBySku(at.get(l.ExternalReference) || [], want, dimension)])) };
  }

  // One product as Order Management shows it to this customer (Order on Behalf Of's product details): description, image,
  // their price, how many they may buy, and for a variation its options and every sibling with its price.
  async function csProduct(id, store, account) {
    const d = await omDetails(store, id, account), imgs = (d.imageGroups || []).flatMap((g) => g.images || []);
    const site = imgs.some((i) => onSite(i.url)) ? await siteUrl(store) : null, img = imgs.find((i) => mediaUrl(i.url, site)), name = plain(d.name);
    const options = omOptions(d.attributes), variants = omVariants(d.variants, d.attributes), mine = d.productId ? variants.find((v) => v.productId === d.productId) : null;
    return { id: d.productId || id, name, sku: d.stockKeepingUnit ?? null, kind: d.productClass ?? null, parentName: variants.length ? familyName(name, mine?.values, options) : null,
      description: d.description ? plainText(String(d.description)) : null, image: mediaUrl(img?.url, site), imageAlt: img?.alternateText ?? null, rule: omRule(d.productQuantityRule),
      price: { unit: amount(d.unitPrice), list: amount(d.listPrice) || null, currency: d.currencyIsoCode ?? null }, options, variants };
  }

  // ---------- a product's picture ----------
  // The order page's pictures: Order Management's details for the store and customer, else the picture saved on the product
  // (Product2.DisplayUrl). The page saves a details picture there once it has shown it (om-actions.js product.image), so a
  // store whose details can't answer (a locale its B2C Commerce site hasn't turned on) or have none still shows one. Only a
  // picture the details name by its own https address is saved (`direct`), never a CMS one through the store's site.
  const PICTURE_RE = /^https:\/\/[^\s"'<>]+$/i, PICTURE_MAX = 1000; // om-actions.js; DisplayUrl is a URL(1000)
  const directUrl = (u) => { const x = u ? plainText(String(u)) : ''; return PICTURE_RE.test(x) && x.length <= PICTURE_MAX ? x : null; };
  async function savedPicture(id) {
    if (!(await pick('Product2', ['DisplayUrl'])).includes('DisplayUrl')) throw new Error('Product2.DisplayUrl can’t be read');
    const [p] = await soql(`SELECT Id, DisplayUrl FROM Product2 WHERE Id = '${id}' LIMIT 1`);
    if (!p) throw new Error('No such product');
    return p.DisplayUrl || null;
  }
  const imagesOf = (d) => (d?.imageGroups || []).flatMap((g) => g.images || []);
  // What the write gate saves from (product.image): the details' first direct picture and what the product has now. Nothing is
  // optional: a read that fails throws, so the gate refuses.
  async function pictureFacts(id, store, account) {
    if (!ID_RE.test(id || '') || !ID_RE.test(store || '') || !ID_RE.test(account || '')) bad('Bad product, store or customer');
    const [d, saved] = await Promise.all([omDetails(store, id, account, '&excludePrices=true'), savedPicture(id)]);
    return { image: imagesOf(d).map((i) => directUrl(i.url)).find(Boolean) || null, saved };
  }
  async function csPicture(id, store, account) {
    const [d, saved] = await Promise.all([omDetails(store, id, account, '&excludePrices=true').catch(() => null), savedPicture(id).catch(() => null)]);
    const imgs = imagesOf(d), site = imgs.some((i) => onSite(i.url)) ? await siteUrl(store) : null, img = imgs.find((i) => mediaUrl(i.url, site));
    if (img) return { image: mediaUrl(img.url, site), alt: plain(img.alternateText), from: 'details', direct: directUrl(img.url) === mediaUrl(img.url, site), saved };
    return { image: saved, alt: null, from: saved ? 'product' : null, direct: false, saved };
  }
  // Each product recent orders were for, once per store, with a customer who bought it there: what app/tools/image-check.mjs
  // asks csPicture about. Product names only, nothing about the customer but their Id.
  async function csOrderedProducts(limit = 2000) {
    const rows = await soql(`SELECT Product2Id, Product2.Name, OrderSummary.SalesStoreId, OrderSummary.SalesStore.Name, OrderSummary.AccountId FROM OrderItemSummary WHERE TypeCode = 'Product' AND Product2Id != null AND OrderSummary.SalesStoreId != null ORDER BY CreatedDate DESC LIMIT ${limit}`);
    const seen = new Map();
    for (const r of rows) {
      const k = `${r.OrderSummary.SalesStoreId}|${r.Product2Id}`;
      if (!seen.has(k)) seen.set(k, { store: r.OrderSummary.SalesStoreId, storeName: r.OrderSummary.SalesStore?.Name ?? null, account: r.OrderSummary.AccountId, productId: r.Product2Id, name: plain(r.Product2?.Name) });
    }
    return { products: [...seen.values()] };
  }

  // What a customer bought, newest first, and products like it in a store (theirs: the latest order's, unless one is named).
  // For each of the three products they bought last, the store is searched (Order Management's search, as the customer) by
  // the first of these that finds anything: its category in the store's catalog, its product family, the first two words of
  // its name. Nothing they bought comes back, a variant of it neither; each bought product gets a turn before any gets a
  // second, up to six. Product names only: nothing about the customer but what they bought.
  const SIMILAR = { products: 3, searches: 6, max: 6, pageSize: 6 };
  async function csSimilar(account, store = null) {
    const none = () => [], [oisF, pcpF] = await Promise.all([pick('OrderItemSummary', ['Product2Id', 'Product2.Name', 'Product2.StockKeepingUnit', 'Product2.Family', 'QuantityOrdered', 'CreatedDate', 'TypeCode', 'OrderSummary.AccountId']),
      has('ProductCategoryProduct').then((ok) => (ok ? pick('ProductCategoryProduct', ['ProductId', 'ProductCategory.Name', 'ProductCategory.CatalogId']) : []))]);
    if (!oisF.includes('Product2Id') || !oisF.includes('OrderSummary.AccountId')) return { store: null, bought: [], suggestions: [], note: 'This org’s order lines can’t be read.' };
    const sel = oisF.filter((x) => x !== 'TypeCode' && x !== 'OrderSummary.AccountId');
    const rows = await soql(`SELECT ${sel.join(', ')} FROM OrderItemSummary WHERE OrderSummary.AccountId = '${account}'${oisF.includes('TypeCode') ? " AND TypeCode = 'Product'" : ''} ORDER BY CreatedDate DESC LIMIT 200`);
    const byId = new Map();
    for (const x of rows) {
      if (!x.Product2Id) continue;
      const b = byId.get(x.Product2Id);
      if (b) b.quantity += Number(x.QuantityOrdered) || 0;
      else byId.set(x.Product2Id, { productId: x.Product2Id, name: plain(x.Product2?.Name) ?? null, sku: x.Product2?.StockKeepingUnit ?? null, family: x.Product2?.Family ?? null, at: x.CreatedDate ?? null, quantity: Number(x.QuantityOrdered) || 0 });
    }
    const bought = [...byId.values()];
    const at = store || (await soql(`SELECT SalesStoreId FROM OrderSummary WHERE AccountId = '${account}' AND SalesStoreId != null ORDER BY CreatedDate DESC LIMIT 1`).catch(none))[0]?.SalesStoreId || null;
    const [ws] = at ? await soql(`SELECT Id, Name FROM WebStore WHERE Id = '${at}'`).catch(none) : [];
    const shop = at ? { id: at, name: ws?.Name ?? null } : null, out = (x) => ({ store: shop, bought: bought.map(({ family, ...b }) => b), ...x });
    if (!bought.length) return out({ suggestions: [], note: 'This customer hasn’t bought anything yet.' });
    if (!at) return out({ suggestions: [], note: 'This customer has no store to suggest from.' });
    const recent = bought.slice(0, SIMILAR.products), ids = idList(recent.map((x) => x.productId));
    // The store's categories first, then which of them the products are in: a semi-join can't take a relationship on its left.
    const catIds = ids && pcpF.includes('ProductCategory.Name') ? idList((await soql(`SELECT Id FROM ProductCategory WHERE CatalogId IN (SELECT ProductCatalogId FROM WebStoreCatalog WHERE SalesStoreId = '${at}') LIMIT 2000`).catch(none)).map((c) => c.Id)) : '';
    const cats = catIds ? await soql(`SELECT ProductId, ProductCategory.Name FROM ProductCategoryProduct WHERE ProductId IN (${ids}) AND ProductCategoryId IN (${catIds}) LIMIT 200`).catch(none) : [];
    const mine = new Set(bought.map((x) => x.productId)), notes = new Set(), per = Math.floor(SIMILAR.searches / Math.max(1, recent.length));
    // Each bought product's searches run side by side with the others', each trying its terms in turn.
    const lists = await Promise.all(recent.map(async (b) => {
      const terms = [...new Set([cats.find((c) => c.ProductId === b.productId)?.ProductCategory?.Name, b.family, String(b.name || '').split(/\s+/).slice(0, 2).join(' ')]
        .map((x) => String(x ?? '').trim()).filter((x) => x.length >= 2))].slice(0, per);
      let found = [];
      for (const term of terms) {
        const r = await csProducts(term, { store: at, account, pageSize: SIMILAR.pageSize }).catch((e) => ({ list: [], note: e.message }));
        if (r.note) notes.add(r.note);
        found = (r.list || []).filter((x) => x.productId && !x.error && !mine.has(x.productId) && !(x.variants || []).some((v) => mine.has(v.productId)));
        if (found.length) break;
      }
      return found.map((x) => ({ productId: x.productId, name: x.parentName || x.name, sku: x.sku || x.code || null, price: x.price ?? null, listPrice: x.listPrice ?? null, image: x.image ?? null, because: b.name }));
    }));
    const suggestions = [], seen = new Set();
    for (let i = 0; suggestions.length < SIMILAR.max && lists.some((l) => l.length > i); i++)
      for (const l of lists) if (l[i] && !seen.has(l[i].productId) && suggestions.length < SIMILAR.max) { seen.add(l[i].productId); suggestions.push(l[i]); }
    return out({ suggestions, note: [...notes].join(' ') || null });
  }

  // Where an order can ship: saved addresses, the account's own, then recent ship-tos, once each.
  async function csAddresses(id) {
    const [cpF, acF, dgF] = await Promise.all([
      pick('ContactPointAddress', ['Id', 'Name', 'Street', 'City', 'State', 'PostalCode', 'Country', 'AddressType', 'IsDefault', 'ParentId']),
      pick('Account', ['Id', 'Name', 'ShippingStreet', 'ShippingCity', 'ShippingState', 'ShippingPostalCode', 'ShippingCountry', 'BillingStreet', 'BillingCity', 'BillingState', 'BillingPostalCode', 'BillingCountry', 'PersonEmail', 'Phone', 'FirstName', 'LastName']),
      pick('OrderDeliveryGroupSummary', ['Id', 'DeliverToName', 'DeliverToStreet', 'DeliverToCity', 'DeliverToState', 'DeliverToPostalCode', 'DeliverToCountry', 'CreatedDate', 'OrderSummary.AccountId'])]);
    const [cps, [acc], dgs] = await Promise.all([
      cpF.includes('ParentId') ? soql(`SELECT ${cpF.join(', ')} FROM ContactPointAddress WHERE ParentId = '${id}' LIMIT 20`).catch(() => []) : [],
      soql(`SELECT ${acF.join(', ')} FROM Account WHERE Id = '${id}'`),
      dgF.includes('OrderSummary.AccountId') ? soql(`SELECT ${dgF.join(', ')} FROM OrderDeliveryGroupSummary WHERE OrderSummary.AccountId = '${id}' ORDER BY CreatedDate DESC LIMIT 10`).catch(() => []) : []]);
    if (!acc) throw notFound('Account not found');
    // Each entry carries `ref`, how Agentforce may name it (a saved address's Id, 'account:shipping' / 'account:billing', or a past
    // ship-to's Id), and `refs`, its own and those of the entries dropped as the same address.
    const seen = new Map(), out = [];
    const add = (a) => { const k = [a.street, a.city, a.postalCode].map((x) => String(x ?? '').toLowerCase().replace(/\s+/g, ' ').trim()).join('|');
      if (!a.street && !a.city) return;
      const kept = seen.get(k);
      if (kept) { if (a.ref) kept.refs.push(a.ref); return; }
      a.refs = a.ref ? [a.ref] : []; seen.set(k, a); out.push(a); };
    for (const c of cps) add({ id: c.Id, ref: c.Id, name: c.Name ?? acc.Name, street: c.Street ?? null, city: c.City ?? null, state: c.State ?? null, postalCode: c.PostalCode ?? null, country: c.Country ?? null, source: c.AddressType || 'Saved', isDefault: !!c.IsDefault });
    for (const k of ['Shipping', 'Billing']) add({ id: null, ref: `account:${k.toLowerCase()}`, name: acc.Name, street: acc[`${k}Street`] ?? null, city: acc[`${k}City`] ?? null, state: acc[`${k}State`] ?? null, postalCode: acc[`${k}PostalCode`] ?? null, country: acc[`${k}Country`] ?? null, source: k, isDefault: false });
    for (const g of dgs) add({ id: g.Id ?? null, ref: g.Id ?? null, name: g.DeliverToName ?? acc.Name, street: g.DeliverToStreet ?? null, city: g.DeliverToCity ?? null, state: g.DeliverToState ?? null, postalCode: g.DeliverToPostalCode ?? null, country: g.DeliverToCountry ?? null, source: 'Recent order', isDefault: false });
    return { addresses: out, contact: { name: acc.Name, firstName: acc.FirstName ?? null, lastName: acc.LastName ?? null, email: acc.PersonEmail ?? null, phone: acc.Phone ?? null } };
  }

  // A cart as the store priced it. `op` is a pricing background operation; its status says whether the prices are final yet.
  async function csCart(id, op) {
    const [cF, iF, gF] = await Promise.all([
      pick('WebCart', ['Id', 'Name', 'Status', 'WebStoreId', 'AccountId', 'OrderOwnerId', 'CurrencyIsoCode', 'TotalProductAmount', 'TotalChargeAmount', 'TotalTaxAmount', 'TotalAdjustmentAmount', 'TotalPromoAdjustmentAmount',
        'GrandTotalAmount', 'TotalProductCount', 'UniqueProductCount', 'IsRepricingNeeded', 'LastRepricingDate', 'TotalLineItemsWithErrors']),
      pick('CartItem', ['Id', 'Name', 'Product2Id', 'Sku', 'Type', 'Quantity', 'ListPrice', 'SalesPrice', 'UnitAdjustedPrice', 'TotalListPrice', 'TotalLineAmount', 'TotalPrice', 'TotalAdjustmentAmount',
        'TotalPromoAdjustmentAmount', 'TotalPriceAfterAllAdjustments', 'TotalTaxAmount', 'TotalAmount', 'CartDeliveryGroupId', 'ParentCartItemId']),
      pick('CartDeliveryGroup', ['Id', 'Name', 'DeliverToName', 'DeliverToStreet', 'DeliverToCity', 'DeliverToState', 'DeliverToPostalCode', 'DeliverToCountry', 'DeliveryMethodId', 'DeliveryMethod.Name'])]);
    if (!cF.includes('Id')) throw notFound('Carts are not available in this org');
    // The cart's tax and promotion rows, for the line-by-line breakdown. Orgs without them get each line's own totals.
    const [tF, aF, gaF] = await Promise.all([pick('CartTax', ['CartItemId', 'Name', 'TaxType', 'TaxRate', 'Amount', 'AdjustmentTargetType']),
      pick('CartItemPriceAdjustment', ['CartItemId', 'Name', 'AdjustmentSource', 'AdjustmentTargetType', 'WebCartAdjustmentGroupId', 'TotalAmount', 'PriceAdjustmentCause.Name', 'PriceAdjustmentCause.DisplayName']),
      pick('WebCartAdjustmentGroup', ['Id', 'Name', 'TotalAmount', 'AdjustmentTargetType', 'PriceAdjustmentCause.Name', 'PriceAdjustmentCause.DisplayName', 'AdjustmentBasisReference.CouponCode'])]);
    const [[cart], items, groups, ops, taxes, adjustments, cartAdjustments] = await Promise.all([
      soql(`SELECT ${cF.join(', ')} FROM WebCart WHERE Id = '${id}'`),
      iF.includes('Id') ? soql(`SELECT ${iF.join(', ')} FROM CartItem WHERE CartId = '${id}' ORDER BY Name LIMIT 200`) : [],
      gF.includes('Id') ? soql(`SELECT ${gF.join(', ')} FROM CartDeliveryGroup WHERE CartId = '${id}' LIMIT 10`).catch(() => []) : [],
      op ? soql(`SELECT Id, Status, Error FROM BackgroundOperation WHERE Id = '${op}'`).catch(() => []) : [],
      tF.includes('CartItemId') ? soql(`SELECT ${tF.join(', ')} FROM CartTax WHERE CartId = '${id}' LIMIT 500`).catch(() => []) : [],
      aF.includes('CartItemId') ? soql(`SELECT ${aF.join(', ')} FROM CartItemPriceAdjustment WHERE CartId = '${id}' LIMIT 500`).catch(() => []) : [],
      gaF.includes('Id') ? soql(`SELECT ${gaF.join(', ')} FROM WebCartAdjustmentGroup WHERE CartId = '${id}' LIMIT 100`).catch(() => []) : []]);
    if (!cart) throw notFound('Cart not found');
    return { cart, items, groups, breakdown: cartBreakdown({ cart, items, taxes, adjustments, cartAdjustments }), pricing: op ? (ops[0] ? { status: ops[0].Status, error: ops[0].Error ?? null } : { status: 'Unknown' }) : null, at: new Date().toISOString() };
  }

  // After an order is placed: the Order by its reference number, and its Order Summary once the org's flow has created it.
  async function csPlaced(ref) {
    const [o] = await soql(`SELECT Id, OrderNumber, Status, OrderReferenceNumber FROM Order WHERE OrderReferenceNumber = '${ref}' LIMIT 1`);
    if (!o) return { order: null, summary: null };
    const [s] = await soql(`SELECT Id, OrderNumber, Status FROM OrderSummary WHERE OriginalOrderId = '${o.Id}' LIMIT 1`).catch(() => []);
    return { order: o, summary: s ?? null };
  }

  // ---------- Pay Now links (Salesforce Payments' PaymentLink) ----------
  // A link as the page shows it. The address (PaymentUrl) is the customer's way in to pay, so only the link's own read
  // (csPayLink, and what the gate reads back after making one) carries it; the customer page's list (csPayLinks) never does.
  // A link past its ExpiryTime keeps the Status it had (expiry is a time, not a status), so an Active one past it reads Expired.
  const expired = (r) => !!r.ExpiryTime && Date.parse(r.ExpiryTime) <= Date.now();
  const linkOf = (r, url = false) => ({ id: r.Id, number: r.PaymentLinkNumber ?? null, status: r.Status === 'Active' && expired(r) ? 'Expired' : r.Status ?? null, expires: r.ExpiryTime ?? null, created: r.CreatedDate ?? null,
    cartId: r.CartId ?? null, accountId: r.AccountId ?? null, ...(url && { url: r.PaymentUrl ?? null }) });
  const LINK_FIELDS = ['Id', 'PaymentLinkNumber', 'Status', 'ExpiryTime', 'CreatedDate', 'CartId', 'AccountId'];
  async function csPayLinks(account) {
    if (!ID_RE.test(account || '')) bad('Bad Id');
    const f = await pick('PaymentLink', LINK_FIELDS);
    if (!f.includes('Id')) return { available: false, links: [] };
    const rows = await soql(`SELECT ${f.join(', ')} FROM PaymentLink WHERE AccountId = '${account}' ORDER BY CreatedDate DESC LIMIT 20`);
    return { available: true, links: rows.map((r) => linkOf(r)) };
  }
  async function csPayLink(id) {
    if (!ID_RE.test(id || '')) bad('Bad Id');
    const f = await pick('PaymentLink', [...LINK_FIELDS, 'PaymentUrl']);
    if (!f.includes('Id')) throw notFound('Pay Now links are not available in this org');
    const [r] = await soql(`SELECT ${f.join(', ')} FROM PaymentLink WHERE Id = '${id}'`);
    if (!r) throw notFound('That link isn’t there');
    return linkOf(r, true);
  }
  // Filter expiry in Salesforce, so expired rows cannot take the one result ahead of a live link.
  function activePayLinkQuery(cart, fields) {
    const live = fields.includes('ExpiryTime') ? ` AND (ExpiryTime = null OR ExpiryTime > ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')})` : '';
    return `SELECT ${fields.join(', ')} FROM PaymentLink WHERE CartId = '${cart}' AND Status = 'Active'${live} LIMIT 1`;
  }
  async function scopedCartLinkState(cart) {
    let state;
    try {
      state = await api(cartLinkStatePath(cart));
    } catch (error) {
      // Older deployments and standalone REST installs may have no Service relay GET.
      if ([404, 405].includes(error?.httpStatus ?? error?.code)) return null;
      throw error;
    }
    if (typeof state?.active !== 'boolean') throw new Error('Couldn’t read Pay Now links for the cart.');
    return state.active;
  }
  // Cart mutations need a fresh negative result. An unreadable object or expiry field does not prove the cart is editable.
  async function cartHasActivePayLink(cart) {
    if (!ID_RE.test(cart || '')) bad('Bad cart');
    const scoped = await scopedCartLinkState(cart);
    if (scoped !== null) return scoped;
    let answer;
    try {
      answer = await get(`/query?q=${encodeURIComponent(activePayLinkQuery(cart, ['Id', 'ExpiryTime']))}`);
    } catch (error) {
      if (![400, 403, 404].includes(error?.httpStatus ?? error?.code)) throw error;
      // A REST query can hide inaccessible types. Only the org's schema can prove Payments isn't installed.
      const features = await api(SOM_FEATURES);
      if (features?.paymentLinks === false) return false;
      throw error;
    }
    if (!Array.isArray(answer?.records) || (!answer.records.length && answer.done === false)) throw new Error('Couldn’t read Pay Now links for the cart.');
    return answer.records.length > 0;
  }
  // What the gate needs to make a link for a cart: whether the store offers links, whose cart it is, its total as the store
  // priced it, whether a link is already active on it, and how the customer pays (a business account or a person).
  async function payLinkFacts(store, account, cart) {
    if (!ID_RE.test(store || '') || !ID_RE.test(account || '') || !ID_RE.test(cart || '')) bad('Bad store, customer or cart');
    const [cF, aF, lF] = await Promise.all([pick('WebCart', ['Id', 'WebStoreId', 'AccountId', 'CurrencyIsoCode', 'GrandTotalAmount']), pick('Account', ['IsPersonAccount']), pick('PaymentLink', ['Id', 'ExpiryTime'])]);
    if (!cF.includes('Id')) throw notFound('Carts are not available in this org');
    const links = lF.includes('Id');
    const [[c], pay, active, [a], native] = await Promise.all([soql(`SELECT ${cF.join(', ')} FROM WebCart WHERE Id = '${cart}'`),
      soql(`SELECT Id FROM StoreIntegratedService WHERE StoreId = '${store}' AND ServiceProviderType = 'Payment' LIMIT 1`).catch(() => []),
      links ? cartHasActivePayLink(cart) : false,
      aF.length ? soql(`SELECT ${aF.join(', ')} FROM Account WHERE Id = '${account}'`) : [], nativePayNow()]);
    const paymentMethodSetId = methodSetOf(native, store);
    return { storeOffers: links && (!!paymentMethodSetId || pay.length > 0) && c?.WebStoreId === store, cartAccountId: c?.AccountId ?? null, total: Number(c?.GrandTotalAmount ?? 0), currency: c?.CurrencyIsoCode ?? null,
      business: a ? a.IsPersonAccount !== true : true, // no IsPersonAccount field: an org without person accounts, so a business
      active, paymentMethodSetId };
  }

  const routes = [
    [/^\/api\/cs\/paylinks\/([^/]+)$/, (m) => csPayLinks(m[1])],
    [/^\/api\/cs\/paylink\/([^/]+)$/, (m) => csPayLink(m[1])],
    ['/api/cs/stores', (m, q) => (okId(q('account')) ? csStores(q('account')) : bad('Bad Id'))],
    ['/api/cs/products', (m, q) => (okId(q('store')) && okId(q('pricebook')) && okId(q('account')) ? csProducts(q('q'), { store: q('store'), pricebook: q('pricebook'), account: q('account') }) : bad('Bad Id'))],
    ['/api/cs/placed', (m, q) => (/^[\w-]{1,40}$/.test(q('ref') || '') ? csPlaced(q('ref')) : bad('Bad reference number'))],
    ['/api/cs/availability', (m, q) => {
      const skus = String(q('skus') || '').split(',').filter(Boolean), locs = String(q('locations') || '').split(',').filter(Boolean);
      return ID_RE.test(q('store') || '') && okId(q('group')) && okId(q('location')) && skus.length <= 100 && skus.every((x) => /^[\w.-]{1,80}$/.test(x)) && locs.length <= 100 && locs.every((x) => ID_RE.test(x))
        ? csAvailability(q('store'), skus, q('group'), q('location'), locs) : bad('Bad input');
    }],
    [/^\/api\/cs\/product\/([^/]+)$/, (m, q) => (ID_RE.test(m[1]) && ID_RE.test(q('store') || '') && ID_RE.test(q('account') || '') ? csProduct(m[1], q('store'), q('account')) : bad('Bad Id'))],
    ['/api/cs/ordered-products', (m, q) => { const n = Number(q('limit') || 2000); return Number.isInteger(n) && n >= 1 && n <= 2000 ? csOrderedProducts(n) : bad('Bad limit'); }],
    [/^\/api\/cs\/picture\/([^/]+)$/, (m, q) => (ID_RE.test(m[1]) && ID_RE.test(q('store') || '') && ID_RE.test(q('account') || '') ? csPicture(m[1], q('store'), q('account')) : bad('Bad Id'))],
    ['/api/cs/estimates', (m, q) => {
      const ms = String(q('methods') || '').split(',').filter(Boolean);
      return okId(q('cart')) && okId(q('store')) && ms.length && ms.length <= 20 && ms.every((x) => ID_RE.test(x)) ? csEstimates(q('cart'), ms, q('store')) : bad('Bad Id');
    }],
    [/^\/api\/cs\/delivery\/([^/]+)$/, (m, q) => {
      const ms = String(q('methods') || '').split(',').filter(Boolean), sk = String(q('skus') || '').split(',').filter(Boolean);
      const parsed = sk.map((x) => x.match(/^([\w.-]{1,80}):(\d{1,5})$/));
      return ID_RE.test(m[1]) && okId(q('group')) && ms.length && ms.length <= 20 && ms.every((x) => ID_RE.test(x)) && sk.length <= 50 && parsed.every(Boolean)
        ? csOrderEstimates(m[1], parsed.map((x) => ({ sku: x[1], quantity: Number(x[2]) })), ms, q('group')) : bad('Bad input');
    }],
    [/^\/api\/cs\/similar\/([^/]+)$/, (m, q) => (ID_RE.test(m[1]) && okId(q('store')) ? csSimilar(m[1], q('store') || null) : bad('Bad Id'))],
    ['/api/cs/pickup', (m, q) => {
      const sk = String(q('skus') || '').split(','), parsed = sk.map((x) => x.match(/^([\w.-]{1,80}):(\d{1,5})$/));
      return ID_RE.test(q('account') || '') && okId(q('order')) && sk.length <= 50 && parsed.every(Boolean)
        && (!q('postal') || /^[A-Za-z0-9][A-Za-z0-9 -]{1,9}$/.test(q('postal'))) && (!q('country') || /^[A-Za-z]{2}$/.test(q('country')))
        ? csPickup({ account: q('account'), order: q('order') || null, skus: parsed.map((x) => ({ sku: x[1], quantity: Number(x[2]) })), postal: q('postal') || null, country: q('country') || null }) : bad('Bad input');
    }],
    [/^\/api\/cs\/(addresses|cart)\/([^/]+)$/, (m, q) => {
      if (!ID_RE.test(m[2]) || !okId(q('op'))) bad('Bad Id');
      return { addresses: csAddresses, cart: (id) => csCart(id, q('op')) }[m[1]](m[2]);
    }],
  ];
  return { csStores, csPayLinks, csPayLink, payLinkFacts, cartHasActivePayLink, csProducts, csProduct, productFacts, csPicture, pictureFacts,csAvailability, csStockAt, csEstimates, csOrderEstimates, csPickup, csSimilar, csAddresses, csCart, csPlaced, routes };
}
