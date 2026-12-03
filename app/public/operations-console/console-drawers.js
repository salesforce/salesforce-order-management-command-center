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
import { msg, htmlMsg, localized, locale, english } from './console-i18n.js';

// Salesforce Order Management Operations Console's drawers: an order (Details, Activity and Timeline), the record drawers (Case, Process Exception, Fulfillment
// Order, Shipment, Return Order and the rest), and a customer's value. Page state is S (console-state.js); the console's
// other functions come in on `page`.
import { $, money, moneyDifference, esc, drawerItems, num, ago, keepFocus, pct, focusSel, NATIVE } from './console-kit.js';
import { DEMO } from '../shared/transport/om-mode.js';
import { demoOrder, demoHistory, demoRecord, demoAccount, demoOutside } from './console-demo.js';
import { S } from './console-state.js';
import { scopeQuery } from './console-labels.js';
import { na } from './console-charts.js';

// A fulfillment order's drawer, as Agentforce gets it: its number, status and location, then its routing explanation (routingView's
// facts), the location that won and why, the rules that decided it and what it could fill. Never the ship-to.
export const routingFacts = (r, x) => english(() => {
  const head = `Open in the drawer: fulfillment order ${r.FulfillmentOrderNumber || r.Id} (Id ${r.Id}), ${r.Status || 'no status'}${r.FulfilledFromLocation?.Name ? `, at ${r.FulfilledFromLocation.Name}` : ''}`;
  if (!x) return [head, 'Its routing: Order Management gave no routing explanation for it'];
  const why = x.whyTip || x.why, rules = (x.rules || []).slice(0, 6).map((y) => `${y.label} ${num(y.score)}${y.isOverride ? ' (override)' : ''}`), lines = (x.lines || []).slice(0, 8).map((y) => `${y.sku} ${y.filled} of ${y.requested}`);
  return [head, `Its routing: ${x.location || 'its location'} won${why ? ` (${String(why).replace(/\.$/, '')})` : ''}${x.score != null ? `, score ${num(x.score)}` : ''}${x.filled ? `, filled ${x.filled}` : ''}`,
    rules.length && `Its routing rules: ${rules.join(', ')}`, lines.length && `Its routing by item: ${lines.join(', ')}`].filter(Boolean);
});

// page: the console's functions and constants this part uses.
export function createDrawers(page) {
  const { DOMAINS, MODES, clearProduct, j, mapZone, moveQueue, openQueueItem, pill, place, renderMap, resetZoom, setDTab, setLive, setMode,
    shortDate, statusColor, toggleFull, zoomBy } = page;
  // ---------- order drawer ----------
  const STEPS = ['Created', 'Approved', 'Fulfilling', 'Fulfilled'];
  // Only the most recently opened drawer may paint. Closing also invalidates outstanding reads, including a reopened Id.
  let drawerSeq = 0;
  const isStale = (mine) => mine !== drawerSeq;
  const stepOf = (s) => /cancel/i.test(s) ? -1 : /fulfilled|shipped|delivered|closed|complete/i.test(s) && !/partial/i.test(s) ? 3 : /fulfil|pick|pack|alloc|assign|partial|waiting/i.test(s) ? 2 : /approved|activated/i.test(s) ? 1 : 0;
  function salesforceLink(url) {
    return url ? `<p style="margin-top:var(--sp-10)"><a href="${esc(url)}" target="_blank" rel="noopener">${htmlMsg("drawers.open_in_salesforce")}</a></p>` : '';
  }
  function drawerTable(rows, head = '') { return `<table>${head}<tbody>${rows}</tbody></table>`; }
  function drawerError(d, e) {
    d.classList.remove('wide');
    d.innerHTML = `<div class="perr">${esc(e.message)}</div><button id="closeDrawer">${htmlMsg("drawers.close")}</button>`;
    setDrawerFacts([]);
  }
  function factList(facts, attrs = '') {
    if (!facts.length) return '';
    const items = facts.map(([k, x]) => `<div><span>${k}</span>${factVal(x)}</div>`).join('');
    return `<div class="facts"${attrs}>${items}</div>`;
  }
  function orderDetails(o) {
    const os = o.order;
    const items = o.items.length ? `<table><thead><tr><th>${htmlMsg("drawers.item")}</th><th class="num">${htmlMsg("drawers.qty")}</th><th class="num">Canceled</th><th class="num">${htmlMsg("drawers.total")}</th></tr></thead><tbody>` + drawerItems(o.items) + '</tbody></table>' : `<div class="muted">${htmlMsg("drawers.none")}</div>`;
    const cases = o.cases ? '<h3>Cases</h3>' + caseRows(o.cases) : '';
    return `
      ${orderSteps(os.Status || '')}
      <div class="facts"><div><span>${htmlMsg("drawers.total")}</span>${money(os.GrandTotalAmount, os.CurrencyIsoCode)}</div><div><span>${htmlMsg("drawers.ordered")}</span>${os.OrderedDate ? new Date(os.OrderedDate).toLocaleString(locale()) : '—'}</div><div><span>${htmlMsg("drawers.channel")}</span>${esc(os.SalesChannel?.SalesChannelName || '—')}</div>
        <div><span>${htmlMsg("drawers.customer")}</span>${acctLink(os.AccountId, os.Account?.Name)}</div><div><span>${htmlMsg("drawers.email")}</span>${esc(os.BillingEmailAddress || '—')}</div><div><span>${htmlMsg("drawers.bill_to")}</span>${esc([os.BillingCity, os.BillingState, os.BillingCountry].filter(Boolean).join(', ') || '—')}</div></div>
      <h3>${htmlMsg("drawers.line_items")}</h3>${items}
      ${orderFulfillments(o.fulfillmentOrders)}
      <h3>${htmlMsg("drawers.process_exceptions")}</h3>${exItems(o.exceptions)}
      ${cases}
      ${orderReturns(o.returns)}
      ${salesforceLink(o.recordUrl)}`;
  }
  function orderStepClass(st, i) {
    if (st < 0) return i === 0 ? 'cur' : '';
    if (i < st) return 'done';
    return i === st ? 'cur' : '';
  }
  function orderSteps(status) {
    const st = stepOf(status);
    const steps = STEPS.map((label, i) => `<div class="${orderStepClass(st, i)}">${st < 0 && i === 0 ? 'Cancelled' : label}</div>`).join('');
    return `<div class="steps ${st < 0 ? 'cancel' : ''}">${steps}</div>`;
  }
  function orderFulfillments(list) {
    const rows = list.map((f) => {
      const to = f.FulfilledToState || f.FulfilledToCountry ? ` → ${esc([f.FulfilledToCity, f.FulfilledToState, f.FulfilledToCountry].filter(Boolean).join(', '))}` : '';
      const focus = f.FulfilledFromLocationId ? `<button class="linkbtn" data-loc="${esc(f.FulfilledFromLocationId)}">${htmlMsg("drawers.focus_on_map")}</button>` : '';
      return `<tr ${recAttr('FulfillmentOrder', f.Id)}><td><b>${esc(f.FulfillmentOrderNumber)}</b><div class="muted">${esc(f.FulfilledFromLocation?.Name || '')}${to}</div></td><td><span class="pill"><s style="background:${statusColor(f.Status)}"></s>${esc(f.Status)}</span></td><td class="num">${focus}</td></tr>`;
    }).join('');
    const body = list.length ? drawerTable(rows) : `<div class="muted">${htmlMsg("drawers.not_routed_yet")}</div>`;
    return `<h3>${htmlMsg("drawers.fulfillment_orders")}</h3>` + body;
  }
  function orderReturnLine(l) {
    const reason = l.ReasonForReturn ? ` — ${esc(l.ReasonForReturn)}` : '';
    return `${num(l.QuantityReturned)} × ${esc(l.Product2?.Name || 'item')}${reason}`;
  }
  function orderReturnRow(r) {
    const lines = r.lines.map(orderReturnLine).join('<br>') || msg("drawers.no_product_lines");
    return `<tr ${recAttr('ReturnOrder', r.Id)}><td><b>${esc(r.ReturnOrderNumber)}</b><div class="muted">${lines}</div></td><td><span class="pill"><s style="background:${statusColor(r.Status)}"></s>${esc(r.Status)}</span></td><td class="num">${money(r.GrandTotalAmount, r.CurrencyIsoCode)}</td><td class="muted">${ago(r.CreatedDate)}</td></tr>`;
  }
  function orderReturns(list) {
    if (!list) return '';
    const body = list.length ? drawerTable(list.map(orderReturnRow).join('')) : `<div class="muted">${htmlMsg("drawers.no_returns_on_this_order")}</div>`;
    return `<h3>${htmlMsg("drawers.returns")}</h3>` + body;
  }
  async function openOrder(id) {
    const mine = ++drawerSeq;
    dCur = { obj: 'OrderSummary', id }; setDrawerFacts([]);
    const d = $('#drawer'); d.classList.remove('hide'); $('#scrim').classList.remove('hide'); enterLayer(d);
    d.innerHTML = `<div class="muted">${htmlMsg("drawers.loading")}</div>`;
    try {
      const o = DEMO ? demoOrder(id) : await j(`/api/order/${encodeURIComponent(id)}`);
      if (isStale(mine)) return;
      const os = o.order;
      oDetails = orderDetails(o);
      d.innerHTML = `${dHead('Order Summary', os.OrderNumber, os.Status)}
      <div class="seg-ctl otabs" id="oTabs" role="tablist" aria-label="${htmlMsg("drawers.order_view")}">${[['details', msg("drawers.details")], ['activity', msg("drawers.activity")], ['timeline', msg("drawers.timeline")]].map(([v, l]) => `<button role="tab" data-v="${v}">${l}</button>`).join('')}</div>
      <div id="oBody"></div>`;
      d.querySelectorAll('#oTabs button').forEach((b) => b.onclick = () => showOrderView(id, b.dataset.v));
      showOrderView(id, S.oView);
    } catch (e) {
      if (isStale(mine)) { return; }
      drawerError(d, e);
    }
    $('#closeDrawer').onclick = closeDrawer;
  }
  function unplacedOrderRow(r) {
    const order = r.id ? `<button data-outside-order="${esc(r.id)}">${esc(r.number || r.id)}</button>` : '—';
    const destination = [r.city, r.state, r.country].filter(Boolean).join(', ') || msg("drawers.blank_address");
    return `<tr><td>${order}</td><td>${esc(r.status || '—')}</td><td>${esc(destination)}</td></tr>`;
  }
  function unplacedResults(result, bucket, label) {
    const reason = bucket === 'blank' ? msg("drawers.no_state_or_country") : msg("drawers.an_unrecognized_us_state");
    const partial = result.capped ? `<div class="pcap">${htmlMsg("drawers.partial_results_the_scan_or_display_limit_was")}</div>` : '';
    const rows = result.rows.map(unplacedOrderRow).join('');
    const table = result.rows.length ? drawerTable(rows, `<thead><tr><th>${htmlMsg("drawers.order")}</th><th>${htmlMsg("drawers.status")}</th><th>${htmlMsg("drawers.destination")}</th></tr></thead>`) : `<div class="empty">${htmlMsg("drawers.no_matching_delivery_groups_in_this_range_and")}</div>`;
    return `${dHead(msg("drawers.unplaced_orders"), label, '')}<p>${htmlMsg("drawers.delivery_groups_with_multiple_groups_may_belong_to", { v1: reason })}</p>
        ${partial}
        ${table}`;
  }

  async function openOutside(bucket) {
    if (!['blank', 'unknown'].includes(bucket)) return;
    const mine = ++drawerSeq;
    dCur = null; dStack = []; setDrawerFacts([]);
    const d = $('#drawer'); d.classList.remove('hide', 'wide'); $('#scrim').classList.remove('hide'); enterLayer(d);
    const label = bucket === 'blank' ? msg("drawers.blank_address") : msg("drawers.us_state_not_recognized");
    d.innerHTML = `<div class="muted">${htmlMsg("drawers.loading_delivery_groups")}</div><button id="closeDrawer">${htmlMsg("drawers.close")}</button>`;
    $('#closeDrawer').onclick = closeDrawer;
    try {
      const range = S.data?.range || S.range, scope = S.data?.scope || { store: S.store, channel: S.channel };
      const result = await (DEMO ? demoOutside(bucket) : j(`/api/console/outside?range=${encodeURIComponent(range)}&country=${bucket}${scopeQuery(scope)}`));
      if (isStale(mine)) return;
      d.innerHTML = unplacedResults(result, bucket, label);
      d.querySelectorAll('[data-outside-order]').forEach((b) => b.onclick = () => openOrder(b.dataset.outsideOrder));
    } catch (e) {
      if (isStale(mine)) return;
      drawerError(d, e);
    }
    $('#closeDrawer').onclick = closeDrawer;
  }
  function closeDrawer() { drawerSeq++; $('#drawer').classList.add('hide'); $('#drawer').classList.remove('wide'); $('#scrim').classList.add('hide'); dStack = []; dCur = null; S.oView = 'details'; setDrawerFacts([]); leaveLayer($('#drawer')); }

  // ---------- order history: Activity and Timeline ----------
  // Read-only views of /api/order/:id/history, loaded the first time either tab opens for an order. Colour encodes the kind of
  // record; products are marked by initials so they stay readable on top of it. Back from a drilled record returns to the same view.
  const HX_LANES = localized([['order', "@i18n:drawers.order", 'var(--signal)'], ['change', "@i18n:drawers.changes", 'var(--d5)'], ['fo', "@i18n:drawers.fulfillment", 'var(--d1)'], ['exc', "@i18n:common.exceptions", 'var(--st-warn)'],
    ['ship', "@i18n:drawers.shipments", 'var(--d6)'], ['money', "@i18n:drawers.money", 'var(--d3)'], ['case', "@i18n:common.cases", 'var(--d2)'], ['ret', "@i18n:drawers.returns", 'var(--d4)']]);
  const hxLane = Object.fromEntries(HX_LANES.map(([k, _label, c]) => [k, { get label() { return HX_LANES.find((row) => row[0] === k)[1]; }, c }]));
  S.oView = 'details'; let oDetails = '', hx = null, hxProd = null, hxSel = null, hxZoom = 'all';
  const hxIni = (name) => (String(name).match(/[A-Za-z0-9]+/g) || ['?']).filter((w) => !/^(the|and|of|a)$/i.test(w)).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const hxDur = (ms) => ms < 3600e3 ? `${Math.max(1, Math.round(ms / 60e3))} min` : ms < 48 * 3600e3 ? `${+(ms / 3600e3).toFixed(ms < 36e6 ? 1 : 0)} h` : `${Math.round(ms / 864e5)} days`;
  const hxTime = (d) => new Date(d).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
  const hxDay = (d, long = true) => long ? new Date(d).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' }) : `${new Date(d).toLocaleDateString(locale(), { weekday: 'short' })} ${new Date(d).getDate()}`;
  const hxDayKey = (d) => { const x = new Date(d); return `${x.getFullYear()}-${x.getMonth() + 1}-${x.getDate()}`; };
  const hxSigned = (v, currency) => v == null ? '' : v < 0 ? `−${money(-v, currency)}` : money(v, currency);
  const hxStart = (e) => +new Date(e.start);
  // Open records run to now; finished ones to their end; points (money, the order itself) have no length.
  const hxEnd = (e) => e.end ? +new Date(e.end) : e.tone === 'open' || e.tone === 'warn' ? Math.max(Date.now(), hxStart(e)) : hxStart(e);
  const hxShows = (e) => !hxProd || e.lane === 'order' || e.products.some((p) => p.key === hxProd);
  const hxProduct = (k) => hx.data.products.find((p) => p.key === k);
  const hxChips = (list, full) => list.map((p) => hxChip(p, full)).join('');
  function hxChip(p, full) {
    const x = hxProduct(p.key); if (!x) return '';
    const active = hxProd === p.key ? ' on' : '', initials = esc(hxIni(x.name));
    if (full) {
      const qty = p.qty > 1 ? ` <span class="muted">× ${num(p.qty)}</span>` : '';
      return `<span class="hx-chip${active}"><span class="hx-ini">${initials}</span>${esc(x.name)}${qty}</span>`;
    }
    const titleQty = p.qty > 1 ? ` × ${p.qty}` : '', qty = p.qty > 1 ? `<small>${num(p.qty)}</small>` : '';
    return `<span class="hx-ini${active}" title="${esc(x.name)}${titleQty}">${initials}${qty}</span>`;
  }
  const hxTook = (e) => e.end && +new Date(e.end) > hxStart(e) ? `took ${hxDur(+new Date(e.end) - hxStart(e))}` : !e.end && (e.tone === 'open' || e.tone === 'warn') ? msg("drawers.open_for", { v0: hxDur(Date.now() - hxStart(e)) }) : '';

  async function showOrderView(id, view) {
    const mine = drawerSeq;
    S.oView = view;
    const d = $('#drawer'), body = $('#oBody'); if (!body) return;
    d.classList.toggle('wide', view === 'timeline');
    d.querySelectorAll('#oTabs button').forEach((b) => { b.classList.toggle('on', b.dataset.v === view); b.setAttribute('aria-selected', b.dataset.v === view); });
    if (view === 'details') { body.onclick = body.onkeydown = null; body.innerHTML = oDetails; wireDrawer(d); return; }
    if (hx?.id !== id) {
      body.innerHTML = `<div class="muted hx-empty">${htmlMsg("drawers.putting_the_order_history_together")}</div>`;
      try {
        const data = DEMO ? demoHistory(id) : await j(`/api/order/${encodeURIComponent(id)}/history`);
        if (isStale(mine) || S.oView !== view || dCur?.id !== id || !$('#oBody')) return;
        hx = { id, data }; hxProd = null; hxSel = null; hxZoom = 'all';
      } catch (e) {
        if (!isStale(mine) && S.oView === view && dCur?.id === id) {
          body.innerHTML = `<div class="perr">${esc(e.message)}</div>`;
        }
        return;
      }
    }
    renderHx();
  }
  function renderHx() { keepFocus(paintHx); }
  function paintHx() {
    const body = $('#oBody'), h = hx.data;
    if (!h.events.length) { body.innerHTML = `<div class="muted hx-empty">${htmlMsg("drawers.no_records_on_this_order_yet")}</div>`; return; }
    body.innerHTML = hxBar(h) + (S.oView === 'activity' ? hxActivity(h) : hxTimeline(h));
    body.onkeydown = hxKeydown;
    body.onclick = hxClick;
  }
  function hxKeydown(ev) {
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches('li[data-ev]')) { ev.preventDefault(); ev.target.click(); }
  }
  function setHxFilter(t) {
    if (t.dataset.p !== undefined) hxProd = t.dataset.p && t.dataset.p !== hxProd ? t.dataset.p : null;
    else if (t.dataset.z) hxZoom = t.dataset.z;
    else if (t.dataset.unsel !== undefined) hxSel = null;
    else if (t.dataset.sel) hxSel = t.dataset.sel;
    else return false;
    return true;
  }
  function selectHxEvent(id) {
    if (S.oView !== 'activity') { hxSel = hxSel === id ? null : id; return false; }
    const e = hx.data.events.find((x) => x.id === id); if (!e) return true;
    if (e.obj === 'OrderSummary') showOrderView(hx.id, 'details');
    else if (e.obj && REC[e.obj]) drill(e.obj, e.id);
    else { hxSel = e.id; showOrderView(hx.id, 'timeline'); }
    return true;
  }
  function hxClick(ev) {
    const t = ev.target.closest('[data-p],[data-z],[data-ev],[data-sel],[data-open],[data-unsel]'); if (!t) return;
    if (!setHxFilter(t)) {
      if (t.dataset.open) { const [o, i] = t.dataset.open.split(':'); return o === 'OrderSummary' ? showOrderView(hx.id, 'details') : drill(o, i); }
      if (selectHxEvent(t.dataset.ev)) return;
    }
    renderHx();
    if (t.dataset.ev || t.dataset.sel) $('#oBody .hx-det')?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  function hxBar(h) {
    const ev = h.events, a = Math.min(...ev.map(hxStart)), b = Math.max(...ev.map(hxEnd)), open = ev.filter((e) => !e.end && (e.tone === 'open' || e.tone === 'warn')).length;
    return `<div class="hx-bar">
    <p class="hx-span"><b>${num(ev.length)}</b> ${htmlMsg("drawers.records_over")} <b>${b > a ? hxDur(b - a) : msg("drawers.one_moment")}</b>${open ? `, <b>${num(open)}</b> ${htmlMsg("drawers.still_open")}` : msg("drawers.all_closed")}</p>
    <div class="hx-pf" role="group" aria-label="${htmlMsg("drawers.show_one_product")}"><button data-p="" class="${hxProd ? '' : 'on'}" aria-pressed="${!hxProd}">${htmlMsg("drawers.all_products")}</button>${h.products.map((p) => `<button data-p="${esc(p.key)}" class="${hxProd === p.key ? 'on' : ''}${p.qty && p.canceled >= p.qty ? ' gone' : ''}" aria-pressed="${hxProd === p.key}" title="${p.qty && p.canceled >= p.qty ? 'Cancelled' : money(p.price, p.currency)}"><span class="hx-ini">${esc(hxIni(p.name))}</span>${esc(p.name)}${p.qty > 1 ? ` <span class="muted">× ${num(p.qty)}</span>` : ''}</button>`).join('')}</div>
  </div>`;
  }
  function hxActivity(h) {
    const ev = h.events.filter(hxShows), days = [];
    for (const e of ev) {
      const k = hxDayKey(e.start); let g = days.at(-1);
      if (g?.k !== k) { g = { k, at: e.start, list: [] }; days.push(g); }
      g.list.push(e);
    }
    return `<div class="hx-act">${days.map(hxActivityDay).join('')}</div>`;
  }
  function hxActivityDay(g) {
    return `<section class="hx-day"><header><b>${esc(hxDay(g.at))}</b><span>${g.list.length} ${g.list.length === 1 ? 'record' : 'records'}</span></header><ol>${g.list.map(hxActivityEvent).join('')}</ol></section>`;
  }
  function hxActivityEvent(e) {
    const L = hxLane[e.lane] || hxLane.order, took = hxTook(e);
    return `<li class="hx-ev" data-ev="${esc(e.id)}" style="--c:${L.c}" tabindex="0"><time datetime="${esc(e.start)}">${esc(hxTime(e.start))}</time><i class="hx-dot ${esc(e.tone)}"></i>
      <div class="hx-main"><div class="hx-t">${esc(e.title)}${e.ref ? ` <span class="hx-ref">${esc(e.ref)}</span>` : ''}</div>
        <div class="hx-sub"><span class="hx-kind">${L.label}</span>${e.status ? pill(e.status) : ''}${e.sub ? `<span>${esc(e.sub)}</span>` : ''}${took ? `<span class="${/^open/.test(took) ? 'hx-open' : ''}">${took}</span>` : ''}</div>
        ${e.products.length ? `<div class="hx-chips">${hxChips(e.products, true)}</div>` : ''}</div>
      <div class="hx-amt${e.amount < 0 ? ' neg' : ''}">${hxSigned(e.amount, e.currency)}</div></li>`;
  }
  function hxWindow(h) {
    const ev = hxZoom === 'all' ? h.events : h.events.filter((e) => hxDayKey(e.start) === hxZoom);
    if (!ev.length) { hxZoom = 'all'; return hxWindow(h); }
    let a = Math.min(...ev.map(hxStart)), b = Math.max(...ev.map(hxEnd));
    if (hxZoom !== 'all') { const d0 = new Date(ev[0].start); d0.setHours(0, 0, 0, 0); b = Math.min(b, +d0 + 864e5); const pad = Math.max((b - a) * 0.06, 30 * 60e3); return [Math.max(+d0, a - pad), Math.min(+d0 + 864e5, b + pad)]; }
    const pad = Math.max((b - a) * 0.03, 30 * 60e3); return [a - pad, b + pad];
  }
  function hxTicks(a, b) {
    const span = b - a, out = [];
    if (span > 36 * 3600e3) {
      const step = Math.max(1, Math.ceil(span / 864e5 / 9)), t = new Date(a); t.setHours(0, 0, 0, 0);
      for (let tick = t.setDate(t.getDate() + 1); tick < b; tick = t.setDate(t.getDate() + step)) out.push([tick, hxDay(t, false)]);
    } else {
      const step = (span <= 6 * 3600e3 ? 1 : span <= 14 * 3600e3 ? 2 : 3) * 3600e3, t = new Date(a); t.setMinutes(0, 0, 0);
      for (let x = +t + 3600e3; x < b; x += 3600e3) if (new Date(x).getHours() % (step / 3600e3) === 0) out.push([x, hxTime(x)]);
    }
    return out;
  }
  function hxTimeline(h) {
    const [a, b] = hxWindow(h), span = b - a, X = (t) => (t - a) / span * 100;
    const trackW = Math.min(1060, innerWidth) - 44 - 112, minW = Math.min(70, 156 / trackW * 100), gap = 6 / trackW * 100;
    const vis = h.events.filter((e) => hxEnd(e) >= a && hxStart(e) <= b);
    const sel = hxSel && h.events.find((e) => e.id === hxSel), lit = new Set(sel ? [sel.id, ...sel.rel] : []);
    const ticks = hxTicks(a, b), now = Date.now();
    const grid = ticks.map(([t]) => `<i class="hx-gl" style="left:${X(t)}%"></i>`).join('') + (now > a && now < b ? `<i class="hx-now" style="left:${X(now)}%"></i>` : '');
    const days = [...new Map(h.events.map((e) => [hxDayKey(e.start), e.start])).entries()];
    const layout = { X, minW, gap, sel, lit, grid };
    const lanes = HX_LANES.filter(([k]) => vis.some((e) => e.lane === k)).map((lane) => hxTimelineLane(lane, vis, layout)).join('');
    const zoom = [['all', msg("drawers.whole_order")], ...days.slice(0, 8).map(([k, d]) => [k, hxDay(d, false)])].map(([k, l]) => `<button data-z="${esc(k)}" class="${hxZoom === k ? 'on' : ''}">${esc(l)}</button>`).join('');
    return `<div class="hx-tools"><div class="seg-ctl" role="group" aria-label="${htmlMsg("drawers.zoom")}">${zoom}</div>
      <span class="muted">${htmlMsg("drawers.select_a_record_to_see_what_it_touched")}</span></div>
    <div class="hx-tl${sel ? ' picking' : ''}"><div class="hx-axis"><div></div><div class="hx-track">${ticks.map(([t, l]) => `<span style="left:${X(t)}%">${esc(l)}</span>`).join('')}</div></div>${lanes}</div>
    ${sel ? hxDetail(sel, h) : ''}`;
  }
  function hxBoxGeometry(e, ends, { X, minW, gap }) {
    const s = X(hxStart(e)), en = X(hxEnd(e)), w = Math.max(Math.min(en, 100) - Math.max(s, 0), minW), x = Math.max(0, Math.min(Math.max(s, 0), 100 - w));
    let r = ends.findIndex((v) => v + gap <= x); if (r < 0) { r = ends.push(0) - 1; }
    ends[r] = x + w;
    const ds = (Math.max(s, 0) - x) / w * 100, dw = Math.max(0, (Math.min(en, 100) - Math.max(s, 0)) / w * 100);
    return { x, w, r, ds, dw };
  }
  function hxBoxClasses(e, sel, lit) {
    return [e.tone, e.end && hxEnd(e) === hxStart(e) ? 'point' : '', !e.end && (e.tone === 'open' || e.tone === 'warn') ? 'live' : '', sel && e.id === sel.id ? 'sel' : '', sel && e.id !== sel.id && lit.has(e.id) ? 'rel' : '', !hxShows(e) ? 'dim' : ''].filter(Boolean).join(' ');
  }
  function hxTimelineBox(e, label, ends, layout) {
    const { x, w, r, ds, dw } = hxBoxGeometry(e, ends, layout), { sel, lit } = layout;
    const cls = hxBoxClasses(e, sel, lit);
    return `<button class="hx-box ${cls}" data-ev="${esc(e.id)}" style="left:${x}%;width:${w}%;top:${r * 74 + 8}px" aria-pressed="${!!sel && e.id === sel.id}" title="${esc([e.title, e.status, hxTook(e)].filter(Boolean).join(', '))}">
        <i class="hx-dur" style="left:${ds}%;width:${dw}%"></i>
        <span class="hx-b1"><b>${esc(e.ref || label)}</b>${e.status ? `<span class="hx-st"><s style="background:${statusColor(e.status)}"></s>${esc(e.status)}</span>` : ''}</span>
        <span class="hx-b2">${esc(e.title)}</span>
        <span class="hx-b3">${hxChips(e.products, false)}${e.amount != null ? `<em${e.amount < 0 ? ' class="neg"' : ''}>${hxSigned(e.amount, e.currency)}</em>` : ''}</span></button>`;
  }
  function hxTimelineLane([k, label, c], vis, layout) {
    const ends = [], { grid } = layout;
    const boxes = vis.filter((e) => e.lane === k).sort((p, q) => hxStart(p) - hxStart(q)).map((e) => hxTimelineBox(e, label, ends, layout));
    return `<div class="hx-lane" style="--c:${c}"><div class="hx-ln"><s></s>${label}<span>${boxes.length}</span></div><div class="hx-track" style="height:${Math.max(1, ends.length) * 74 + 14}px">${grid}${boxes.join('')}</div></div>`;
  }
  function hxDetailProducts(products) {
    if (!products.length) return '';
    const rows = products.map((p) => {
      const x = hxProduct(p.key) || {}, qty = p.qty != null ? `× ${num(p.qty)}` : '';
      return `<tr style="cursor:default"><td><span class="hx-ini">${esc(hxIni(x.name || '?'))}</span> ${esc(x.name || msg("drawers.item"))}</td><td class="num">${qty}</td><td class="num">${money(x.price, x.currency)}</td></tr>`;
    }).join('');
    return `<h3>${htmlMsg("drawers.products")}</h3>` + drawerTable(rows);
  }
  function hxDetail(e, h) {
    const L = hxLane[e.lane] || hxLane.order, took = hxTook(e), rel = e.rel.map((r) => h.events.find((x) => x.id === r)).filter(Boolean);
    const facts = [[msg("drawers.started"), `${hxDay(e.start, false)}, ${hxTime(e.start)}`], [msg("drawers.finished"), e.end && hxEnd(e) > hxStart(e) ? `${hxDay(e.end, false)}, ${hxTime(e.end)}` : !e.end && took ? msg("drawers.still_open_2") : ''],
      [/^open/.test(took) ? msg("drawers.open_for_2") : msg("drawers.took"), took.replace(/^(took|open for) /, '')], [msg("drawers.amount"), hxSigned(e.amount, e.currency)], [msg("drawers.note"), e.sub]].filter(([, v]) => v);
    const noun = e.obj === 'OrderSummary' ? msg("drawers.order_details") : REC[e.obj]?.noun.toLowerCase();
    return `<div class="hx-det" style="--c:${L.c}">
    <div class="hx-dh"><div><span class="muted">${L.label}</span><b>${esc(e.ref || e.title)}</b>${e.status ? pill(e.status) : ''}<div class="hx-dt">${esc(e.title)}</div></div>
      <div class="hx-da">${noun ? `<button class="linkbtn" data-open="${esc(e.obj)}:${esc(e.id)}">${htmlMsg("drawers.open", { v2: noun })}</button>` : ''}<button class="linkbtn" data-unsel aria-label="${htmlMsg("drawers.clear_selection")}">✕</button></div></div>
    <div class="facts">${facts.map(([k, v]) => `<div><span>${k}</span>${esc(v)}</div>`).join('')}</div>
    ${hxDetailProducts(e.products)}
    ${rel.length ? `<h3>${htmlMsg("drawers.related")}</h3><div class="hx-rel">${rel.map((r) => `<button data-sel="${esc(r.id)}" style="--c:${(hxLane[r.lane] || L).c}"><s></s><b>${esc(r.ref || r.title)}</b> ${esc(r.title)}</button>`).join('')}</div>` : ''}
  </div>`;
  }

  // ---------- record drawers (Case, Process Exception, Fulfillment Order, Shipment, Return Order) ----------
  // Links inside a drawer drill down and remember where they came from, so Back walks the trail.
  let dStack = [], dCur = null;
  // What the open record drawer tells Agentforce (index.html puts it first in the context's facts): a fulfillment order's routing
  // explanation, which the agent can't read with its own actions (routingFacts above).
  let drawerFacts = [];
  function setDrawerFacts(list) { drawerFacts = list; S.agent?.contextChanged(); }
  const openAny = (obj, id) => obj === 'OrderSummary' ? openOrder(id) : obj === 'Account' ? openAccount(id) : openRecord(obj, id);
  function drill(obj, id) { if (dCur) { dStack.push(dCur); } openAny(obj, id); }
  function back() { const p = dStack.pop(); if (p) openAny(p.obj, p.id); }
  const recAttr = (obj, id) => id ? `data-rec="${obj}:${esc(id)}" tabindex="0"` : 'style="cursor:default"';
  const dHead = (noun, number, status) => `<div class="hd"><div>${dStack.length ? `<button class="linkbtn" id="dBack" style="margin-bottom:var(--sp-3)">${htmlMsg("drawers.back")}</button>` : ''}<div class="muted">${esc(noun)}</div><b>${esc(number || '—')}</b>${status ? ` <span class="pill" style="vertical-align:4px"><s style="background:${statusColor(status)}"></s>${esc(status)}</span>` : ''}</div><button id="closeDrawer" aria-label="${htmlMsg("drawers.close")}">✕</button></div>`;
  const when = (d) => d ? new Date(d).toLocaleString(locale()) : '';
  const exItems = (list) => list?.length ? list.map((e) => `<div class="item" role="button" ${recAttr('ProcessException', e.Id)}><i class="edge ${esc(e.Severity)}"></i><span class="sev ${esc(e.Severity)}">${esc(e.Severity || '—')}</span><div><div class="t">${esc(e.Category || msg("drawers.exception"))}${e.ProcessExceptionNumber ? ` <span class="muted">· ${esc(e.ProcessExceptionNumber)}</span>` : ''}</div><div class="s">${esc(e.Message || '')}</div></div><span class="pill">${esc(e.Status)}</span></div>`).join('') : `<div class="muted">${htmlMsg("drawers.none")}</div>`;
  const caseRows = (list) => list.length ? `<table><tbody>${list.map((c) => `<tr ${recAttr('Case', c.Id)}><td><b>${esc(c.CaseNumber)}</b><div class="muted">${esc(c.Subject || '')}</div></td><td>${pill(c.Status)}</td><td class="muted">${esc(c.Priority || '')}</td><td class="muted">${ago(c.CreatedDate)}</td></tr>`).join('')}</tbody></table>` : `<div class="muted">${htmlMsg("drawers.no_cases_on_this_order")}</div>`;
  const prodCell = (l) => `${esc(l.Product2?.Name || msg("drawers.item"))}${l.Product2?.ProductCode ? `<div class="muted mono">${esc(l.Product2.ProductCode)}</div>` : ''}`;
  // Fact values are plain text and get escaped; H() marks one that is already markup (money, place, links).
  const H = (html) => html ? { html } : null, factVal = (v) => v?.html ?? esc(v);
  // A customer name that opens their customer-value drawer.
  const acctLink = (id, name) => id ? `<button class="acct" data-acct="${esc(id)}" title="${htmlMsg("drawers.customer_value")}">${esc(name || msg("drawers.customer"))} →</button>` : esc(name || '—');
  const orderLink = (r) => r.OrderSummaryId ? ['Order Summary', 'OrderSummary', r.OrderSummaryId, r.OrderSummary?.OrderNumber, r.OrderSummary?.Status] : null;
  // Routing explanation: the winning reason and score, each rule's share of it, and how much of each line this location could fill.
  const routingView = (x) => {
    const facts = [[msg("drawers.location"), x.location], [msg("drawers.reason"), x.whyTip || x.why], [msg("drawers.score"), x.score != null && num(x.score)], [msg("drawers.units_filled"), x.filled]].filter(([, v]) => v);
    const top = Math.max(...x.rules.map((r) => Number(r.score) || 0), 1);
    return `${facts.length ? `<div class="facts">${facts.map(([k, v]) => `<div><span>${k}</span>${esc(v)}</div>`).join('')}</div>` : ''}
    ${x.rules.length ? `<table><thead><tr><th>${htmlMsg("drawers.rule")}</th><th class="num">${htmlMsg("drawers.score")}</th></tr></thead><tbody>${x.rules.map((r) => `<tr style="cursor:default"><td>${esc(r.label)}${r.isOverride ? ` <span class="pill">${htmlMsg("drawers.override")}</span>` : ''}<div style="height:3px;margin-top:var(--sp-2);border-radius:var(--radius-xs);background:var(--signal);opacity:.7;width:${Math.max(0, (Number(r.score) || 0) / top * 100)}%"></div></td><td class="num">${num(r.score)}</td></tr>`).join('')}</tbody></table>` : ''}
    ${x.lines.length ? `<table><thead><tr><th>SKU</th><th class="num">${htmlMsg("drawers.filled")}</th><th class="num">${htmlMsg("drawers.requested")}</th></tr></thead><tbody>${x.lines.map((l) => `<tr style="cursor:default"><td class="mono">${esc(l.sku)}</td><td class="num">${num(l.filled)}</td><td class="num">${num(l.requested)}</td></tr>`).join('')}</tbody></table>` : ''}
    ${x.scoreTip ? `<div class="muted" style="font-size:var(--fs-xs);margin-top:var(--sp-3)">${esc(x.scoreTip)}</div>` : ''}`;
  };
  const REC = localized({
    Case: { noun: "@i18n:common.case", num: (r) => r.CaseNumber,
      facts: (r) => [[msg("drawers.priority"), r.Priority], [msg("drawers.type"), r.Type], [msg("drawers.origin"), r.Origin], [msg("drawers.reason"), r.Reason], [msg("drawers.customer"), r.Account?.Name && H(acctLink(r.AccountId, r.Account.Name))], [msg("drawers.contact"), r.Contact?.Name || r.SuppliedEmail], [msg("drawers.owner"), r.Owner?.Name], [msg("drawers.opened"), when(r.CreatedDate)], [msg("drawers.closed"), when(r.ClosedDate)]],
      text: (r) => [[msg("drawers.subject"), r.Subject], [msg("drawers.description"), r.Description]],
      links: (r) => [orderLink(r)],
      related: { exceptions: ["@i18n:drawers.process_exceptions", exItems] } },
    ProcessException: { noun: "@i18n:drawers.process_exception", num: (r) => r.ProcessExceptionNumber,
      facts: (r) => [[msg("drawers.category"), r.Category], [msg("drawers.severity"), r.Severity], [msg("drawers.priority"), r.Priority], [msg("drawers.attached_to"), [r.AttachedTo?.Type, r.AttachedTo?.Name].filter(Boolean).join(' · ')], [msg("drawers.owner"), r.Owner?.Name], [msg("drawers.external_ref"), r.ExternalReference], [msg("drawers.raised"), when(r.CreatedDate)], [msg("drawers.updated"), when(r.LastModifiedDate)]],
      text: (r) => [[msg("drawers.message"), r.Message], [msg("drawers.description"), r.Description]],
      links: (r) => [orderLink(r), r.CaseId && ['Case', 'Case', r.CaseId, r.Case?.CaseNumber, r.Case?.Status, r.Case?.Subject],
        REC[r.AttachedTo?.Type] && r.AttachedToId !== r.OrderSummaryId && [REC[r.AttachedTo.Type].noun, r.AttachedTo.Type, r.AttachedToId, r.AttachedTo.Name]] },
    FulfillmentOrder: { noun: 'Fulfillment Order', num: (r) => r.FulfillmentOrderNumber,
      facts: (r) => [[msg("drawers.type"), r.Type], [msg("drawers.from"), r.FulfilledFromLocation?.Name], [msg("drawers.ship_to"), H(place(r.FulfilledToName, r.FulfilledToCity, r.FulfilledToState))], [msg("drawers.delivery"), r.DeliveryMethod?.Name], [msg("drawers.total"), r.GrandTotalAmount != null && H(money(r.GrandTotalAmount, r.CurrencyIsoCode))], ['Created', when(r.CreatedDate)]],
      links: (r) => [orderLink(r)],
      extra: (r) => r.FulfilledFromLocationId ? `<p><button class="linkbtn" data-loc="${esc(r.FulfilledFromLocationId)}">${htmlMsg("drawers.focus_on_map_2", { v1: r.FulfilledFromLocation?.Name || 'location' })}</button></p>` : '',
      related: { routing: ["@i18n:drawers.why_this_location", routingView],
        lines: ["@i18n:drawers.line_items", (l) => l.length ? `<table><thead><tr><th>${htmlMsg("drawers.item")}</th><th class="num">${htmlMsg("drawers.qty")}</th><th class="num">${htmlMsg("drawers.ordered")}</th><th class="num">${htmlMsg("drawers.total")}</th></tr></thead><tbody>${l.map((i) => `<tr style="cursor:default"><td>${prodCell(i)}</td><td class="num">${num(i.Quantity)}</td><td class="num">${num(i.OriginalQuantity)}</td><td class="num">${money(i.TotalPrice, i.CurrencyIsoCode)}</td></tr>`).join('')}</tbody></table>` : `<div class="muted">${htmlMsg("drawers.none")}</div>`],
        shipments: ["@i18n:drawers.shipments", (l) => l.length ? `<table><tbody>${l.map((h) => `<tr ${recAttr('Shipment', h.Id)}><td><b>${esc(h.ShipmentNumber)}</b><div class="muted">${esc([h.Provider, h.TrackingNumber].filter(Boolean).join(' · '))}</div></td><td>${pill(h.Status)}</td><td class="muted">${h.ActualDeliveryDate ? msg("drawers.delivered", { v0: shortDate(h.ActualDeliveryDate) }) : h.ExpectedDeliveryDate ? `ETA ${shortDate(h.ExpectedDeliveryDate)}` : ''}</td></tr>`).join('')}</tbody></table>` : `<div class="muted">${htmlMsg("drawers.not_shipped_yet")}</div>`],
        exceptions: ["@i18n:drawers.process_exceptions", exItems] } },
    Shipment: { noun: "@i18n:display.shipment", num: (r) => r.ShipmentNumber,
      facts: (r) => [[msg("drawers.carrier"), r.Provider], [msg("drawers.tracking"), r.TrackingNumber && H(/^https:\/\//i.test(r.TrackingUrl || '') ? `<a href="${esc(r.TrackingUrl)}" target="_blank" rel="noopener">${esc(r.TrackingNumber)} ↗</a>` : `<span class="mono">${esc(r.TrackingNumber)}</span>`)], [msg("drawers.ship_to"), H(place(r.ShipToName, r.ShipToCity, r.ShipToState))], ['ETA', when(r.ExpectedDeliveryDate)], [msg("drawers.delivered_2"), when(r.ActualDeliveryDate)], ['Created', when(r.CreatedDate)]],
      links: (r) => [orderLink(r), r.FulfillmentOrderId && ['Fulfillment Order', 'FulfillmentOrder', r.FulfillmentOrderId, r.FulfillmentOrder?.FulfillmentOrderNumber, r.FulfillmentOrder?.Status]],
      related: { items: ["@i18n:drawers.items", (l) => l.length ? `<table><thead><tr><th>${htmlMsg("drawers.item")}</th><th class="num">${htmlMsg("drawers.qty")}</th></tr></thead><tbody>${l.map((i) => `<tr style="cursor:default"><td>${prodCell(i)}</td><td class="num">${num(i.Quantity)}</td></tr>`).join('')}</tbody></table>` : `<div class="muted">${htmlMsg("drawers.none")}</div>`] } },
    ReturnOrder: { noun: "@i18n:display.return_order", num: (r) => r.ReturnOrderNumber,
      facts: (r) => [[msg("drawers.customer"), r.Account?.Name && H(acctLink(r.AccountId, r.Account.Name))], [msg("drawers.value"), r.GrandTotalAmount != null && H(money(r.GrandTotalAmount, r.CurrencyIsoCode))], ['Created', when(r.CreatedDate)], [msg("drawers.updated"), when(r.LastModifiedDate)]],
      text: (r) => [[msg("drawers.description"), r.Description]],
      links: (r) => [orderLink(r)],
      related: { lines: ["@i18n:drawers.return_lines", (l) => { l = l.filter((i) => !i.TypeCode || i.TypeCode === 'Product'); return l.length ? `<table><thead><tr><th>${htmlMsg("drawers.item")}</th><th class="num">${htmlMsg("drawers.returned")}</th><th>${htmlMsg("drawers.reason")}</th></tr></thead><tbody>${l.map((i) => `<tr style="cursor:default"><td>${prodCell(i)}</td><td class="num">${num(i.QuantityReturned ?? i.QuantityExpected)}</td><td class="muted">${esc(i.ReasonForReturn || '')}</td></tr>`).join('')}</tbody></table>` : `<div class="muted">${htmlMsg("drawers.no_product_lines")}</div>`; }],
        exceptions: ["@i18n:drawers.process_exceptions", exItems] } },
  });

  function recordLinks(links) {
    if (!links.length) return '';
    const rows = links.map(([noun, obj, id, number, status, sub]) => {
      const text = sub ? `<div class="muted">${esc(sub)}</div>` : '';
      return `<tr ${recAttr(obj, id)}><td><div class="muted">${esc(noun)}</div><b>${esc(number || id)}</b>${text}</td><td class="num">${status ? pill(status) : ''}</td></tr>`;
    }).join('');
    return `<h3>${htmlMsg("drawers.linked_records")}</h3>` + drawerTable(rows);
  }
  function recordDetails(v, r, related, recordUrl) {
    const facts = v.facts(r).filter(([, x]) => x), links = (v.links?.(r) || []).filter(Boolean);
    const text = (v.text?.(r) || []).filter(([, x]) => x).map(([k, x]) => `<div style="margin-top:var(--sp-7)"><div class="muted" style="font-size:var(--fs-xs)">${k}</div><div style="white-space:pre-wrap">${esc(x)}</div></div>`).join('');
    const sections = Object.entries(v.related || {}).filter(([k]) => related[k]).map(([k, [title, render]]) => `<h3>${title}</h3>${render(related[k])}`).join('');
    return `${dHead(v.noun, v.num(r), r.Status)}
      ${text}
      ${factList(facts)}
      ${recordLinks(links)}
      ${v.extra?.(r) || ''}
      ${sections}
      ${salesforceLink(recordUrl)}`;
  }
  async function openRecord(obj, id) {
    const v = REC[obj]; if (!v) return;
    const mine = ++drawerSeq;
    dCur = { obj, id };
    const d = $('#drawer'); d.classList.remove('hide', 'wide'); $('#scrim').classList.remove('hide'); enterLayer(d);
    d.innerHTML = `<div class="muted">${htmlMsg("drawers.loading")}</div>`;
    try {
      const { record: r, related = {}, recordUrl } = DEMO ? demoRecord(obj, id) : await j(`/api/record/${obj}/${encodeURIComponent(id)}`);
      if (isStale(mine)) return;
      d.innerHTML = recordDetails(v, r, related, recordUrl);
      wireDrawer(d);
      setDrawerFacts(obj === 'FulfillmentOrder' ? routingFacts(r, related.routing) : []);
    } catch (e) {
      if (isStale(mine)) { return; }
      drawerError(d, e);
    }
    $('#closeDrawer').onclick = closeDrawer;
  }
  // ---------- customer value drawer ----------
  // Everything is computed when the drawer opens (GET /api/account/:id): spend and orders, returns, and where this customer
  // ranks among all shoppers and all returners, so a big spender and a big returner read differently at a glance.
  const rankTxt = (r, who) => r ? `#${r.capped ? '2000+' : num(r.pos)} of ${num(r.of)} ${who}` : '—';
  const topPct = (r) => r && !r.capped ? Math.max(1, Math.ceil(r.pos / r.of * 100)) : null;
  function returnBadges(rp, rt) {
    if ((rp != null && rp <= 10) || rt?.rate >= .25) return [['warn', rp != null && rp <= 10 ? msg("drawers.top_returner", { v0: rp }) : msg("drawers.returns_of_spend", { v0: pct(rt.rate) })]];
    return [];
  }
  function lastOrderBadges(last) {
    if (!last) return [];
    const days = (Date.now() - new Date(last)) / 864e5;
    if (days > 365) return [['warn', msg("drawers.lapsed_no_order_in_12_months")]];
    if (days > 180) return [['warn', msg("drawers.cooling_no_order_in_6_months")]];
    return [['', msg("drawers.active")]];
  }
  function valueBadges(a) {
    const v = a.value, rt = a.returns, out = [], sp = topPct(v?.rank.spend), op = topPct(v?.rank.orders), rp = topPct(rt?.rank);
    if (sp != null && sp <= 10) out.push(['good', msg("drawers.top_by_spend", { v0: sp })]);
    if (op != null && op <= 10) out.push(['good', msg("drawers.top_by_orders", { v0: op })]);
    out.push(...returnBadges(rp, rt));
    if (v?.orders && rt && !rt.n) out.push(['good', msg("drawers.never_returned")]);
    out.push(...lastOrderBadges(v?.last));
    const tier = a.loyalty?.members?.flatMap((m) => m.tiers)[0];
    if (tier) out.push(['good', `${tier.LoyaltyTier?.Name || tier.Name} tier`]);
    return out.length ? `<div class="badges">${out.map(([c, t]) => `<span class="badge ${c}">${esc(t)}</span>`).join('')}</div>` : '';
  }
  const rankRow = (label, r, who, warn) => `<tr style="cursor:default"><td>${label}<div class="rankbar ${warn ? 'warn' : ''}"><i style="width:${r ? Math.max(2, (1 - (r.pos - 1) / r.of) * 100) : 0}%"></i></div></td><td class="num">${rankTxt(r, who)}</td><td class="num muted">${topPct(r) != null ? `top ${topPct(r)}%` : ''}</td></tr>`;
  function loyaltyView(l, objects) {
    if (!objects.LoyaltyProgramMember) return `<div class="muted">${htmlMsg("drawers.loyalty_management_isn_t_enabled_in_this_org")}</div>`;
    if (l?.error) return `<div class="perr">${esc(l.error)}</div>`;
    if (!l?.members.length) return `<div class="muted">${htmlMsg("drawers.not_a_loyalty_member")}</div>`;
    return l.members.map((m) => `<div class="facts">${[[msg("drawers.program"), m.Program?.Name], [msg("drawers.member"), m.MembershipNumber], [msg("drawers.status"), m.MemberStatus], [msg("drawers.tier"), m.tiers.map((t) => t.LoyaltyTier?.Name || t.Name).join(', ')], [msg("drawers.enrolled"), m.EnrollmentDate && new Date(m.EnrollmentDate).toLocaleDateString(locale())], [msg("drawers.type"), m.MemberType]].filter(([, x]) => x).map(([k, x]) => `<div><span>${k}</span>${esc(x)}</div>`).join('')}</div>
    ${m.points.length ? `<table><thead><tr><th>${htmlMsg("drawers.currency")}</th><th class="num">${htmlMsg("drawers.balance")}</th><th class="num">${htmlMsg("drawers.earned")}</th><th class="num">${htmlMsg("drawers.redeemed")}</th></tr></thead><tbody>${m.points.map((p) => `<tr style="cursor:default"><td>${esc(p.Name)}</td><td class="num"><b>${num(p.PointsBalance)}</b></td><td class="num">${num(p.TotalPointsAccrued)}</td><td class="num">${num(p.TotalPointsRedeemed)}</td></tr>`).join('')}</tbody></table>` : ''}`).join('');
  }
  function returnRate(rt) {
    if (rt.currencyRates) return rt.currencyRates.status === 'complete' ? rt.currencyRates.groups.map((r)=>`${esc(r.currency)}: ${r.rate == null ? msg("drawers.no_comparison_available") : pct(r.rate) + msg("drawers.of_spend")}`).join('<br>') : msg("drawers.no_comparison_available");
    if (rt.rate != null) return `${pct(rt.rate)} <span class="muted">${htmlMsg("drawers.of_spend_2")}</span>`;
    if (rt.perOrder != null) return msg("drawers.of_orders", { v0: pct(rt.perOrder) });
    return '—';
  }
  function returnKpis(v, rt) {
    const amount = rt?.amount != null ? ` <span class="muted">· ${money(rt.amount)}</span>` : '';
    return [
      rt && [msg("drawers.returns"), H(`${num(rt.n)}${amount}`)],
      rt && [msg("drawers.return_rate"), H(returnRate(rt))],
      v && rt?.amount != null && [msg("drawers.net_of_returns"), H(money(moneyDifference(v.spend, rt.amount)))],
      rt?.units != null && [msg("drawers.units_returned"), num(rt.units)],
    ].filter(Boolean);
  }
  function accountKpis(a) {
    const v = a.value, rt = a.returns;
    return [
      v && [msg("drawers.lifetime_spend"), H(money(v.spend))], v && [msg("drawers.orders"), num(v.orders)], v && [msg("drawers.avg_order"), H(money(v.aov))],
      v?.last12 && [msg("drawers.last_12_months"), H(`${money(v.last12.amount)} <span class="muted">${htmlMsg("drawers.orders_2", { v1: num(v.last12.n) })}</span>`)],
      ...returnKpis(v, rt),
      v && [msg("drawers.last_order"), v.last ? `${shortDate(v.last)} · ${ago(v.last)}` : '—'], v && [msg("drawers.first_order"), v.first ? new Date(v.first).toLocaleDateString(locale()) : '—'],
      v && [msg("drawers.canceled_orders"), num(v.canceled)], a.cases && ['Cases', `${num(a.cases.open)} open · ${num(a.cases.closed)} closed`],
    ].filter(Boolean);
  }
  function accountComparison(v, rt) {
    if (!v) return '';
    const spend = v.currencyRanks ? v.currencyRanks.status === 'complete' && v.currencyRanks.groups.length ? v.currencyRanks.groups.map((r)=>rankRow(msg("drawers.by_spend", { v0: esc(r.currency) }), r, 'shoppers')).join('') : `<tr><td>${htmlMsg("drawers.by_spend_2")}</td><td>${htmlMsg("drawers.no_comparison_available")}</td></tr>` : rankRow(msg("drawers.by_spend_2"), v.rank.spend, 'shoppers');
    const returns = rt ? rankRow(msg("drawers.by_number_of_returns"), rt.rank, 'returners', true) : '';
    const empty = rt && !rt.n ? `<div class="muted" style="font-size:var(--fs-xs);margin-top:var(--sp-3)">${htmlMsg("drawers.no_returns_so_not_ranked_among_returners")}</div>` : '';
    return `<h3>${htmlMsg("drawers.compared_with_other_customers")} <span class="muted">${htmlMsg("drawers.last_12_months_2")}</span></h3><table><tbody>${spend}${rankRow(msg("drawers.by_number_of_orders"), v.rank.orders, 'shoppers')}${returns}</tbody></table>${empty}`;
  }
  function accountOrders(list) {
    if (!list) return '';
    const rows = list.map((o) => `<tr ${recAttr('OrderSummary', o.Id)}><td><b>${esc(o.OrderNumber)}</b><div class="muted">${esc(o.SalesChannel?.SalesChannelName || '')}</div></td><td>${pill(o.Status)}</td><td class="num">${money(o.GrandTotalAmount, o.CurrencyIsoCode)}</td><td class="muted">${ago(o.OrderedDate || o.CreatedDate)}</td></tr>`).join('');
    const body = list.length ? drawerTable(rows) : `<div class="muted">${htmlMsg("drawers.no_orders")}</div>`;
    return `<h3>${htmlMsg("drawers.recent_orders")}</h3>` + body;
  }
  function accountReturns(rt) {
    if (!rt?.recent?.length) return '';
    const rows = rt.recent.map((r) => {
      const order = r.OrderSummary?.OrderNumber ? msg("drawers.order_2", { v0: esc(r.OrderSummary.OrderNumber) }) : '';
      return `<tr ${recAttr('ReturnOrder', r.Id)}><td><b>${esc(r.ReturnOrderNumber)}</b><div class="muted">${order}</div></td><td>${pill(r.Status)}</td><td class="num">${money(r.GrandTotalAmount, r.CurrencyIsoCode)}</td><td class="muted">${ago(r.CreatedDate)}</td></tr>`;
    }).join('');
    return `<h3>${htmlMsg("drawers.recent_returns")}</h3>` + drawerTable(rows);
  }
  function accountInfo(ac) {
    return [[msg("drawers.type"), ac.IsPersonAccount ? msg("drawers.person_account") : ac.Type], [msg("drawers.rating"), ac.Rating], [msg("drawers.industry"), ac.Industry], [msg("drawers.email"), ac.PersonEmail], [msg("drawers.phone"), ac.Phone || ac.PersonMobilePhone],
        [msg("drawers.bill_to"), [ac.BillingCity, ac.BillingState].filter(Boolean).join(', ')], [msg("drawers.annual_revenue"), ac.AnnualRevenue != null && H(money(ac.AnnualRevenue, ac.CurrencyIsoCode))], [msg("drawers.owner"), ac.Owner?.Name], ['Created', ac.CreatedDate && new Date(ac.CreatedDate).toLocaleDateString(locale())]].filter(([, x]) => x);
  }
  function returnReasons(rt) {
    if (!rt?.reasons?.length) return '';
    const rows = rt.reasons.slice(0, 6).map((r) => `<tr style="cursor:default"><td>${esc(r.key)}</td><td class="num">${num(r.n)}</td><td class="num">${num(r.units)}</td></tr>`).join('');
    return `<h3>${htmlMsg("drawers.why_they_return")}</h3>` + drawerTable(rows, `<thead><tr><th>${htmlMsg("drawers.reason")}</th><th class="num">${htmlMsg("drawers.lines")}</th><th class="num">${htmlMsg("drawers.units")}</th></tr></thead>`);
  }
  function accountDetails(a) {
    const ac = a.account, v = a.value, rt = a.returns;
    const kpis = accountKpis(a), info = accountInfo(ac);
    const unavailable = !a.objects.OrderSummary ? `<div class="muted" style="margin-top:var(--sp-7)">${na('OrderSummary')}</div>` : '';
    const account = info.length ? '<h3>Account</h3>' + factList(info, ' style="margin-top:0"') : '';
    return `${dHead(msg("drawers.customer"), ac.Name)}
      ${valueBadges(a)}
      ${unavailable}
      ${factList(kpis)}
      ${accountComparison(v, rt)}
      <h3>${htmlMsg("drawers.loyalty")}</h3>${loyaltyView(a.loyalty, a.objects)}
      ${returnReasons(rt)}
      ${accountOrders(a.recentOrders)}
      ${accountReturns(rt)}
      ${account}
      ${salesforceLink(a.recordUrl)}`;
  }
  async function openAccount(id) {
    const mine = ++drawerSeq;
    dCur = { obj: 'Account', id }; setDrawerFacts([]);
    const d = $('#drawer'); d.classList.remove('hide', 'wide'); $('#scrim').classList.remove('hide'); enterLayer(d);
    d.innerHTML = `<div class="muted">${htmlMsg("drawers.working_out_customer_value")}</div>`;
    try {
      const a = DEMO ? demoAccount(id) : await j(`/api/account/${encodeURIComponent(id)}`);
      if (isStale(mine)) return;
      d.innerHTML = accountDetails(a);
      wireDrawer(d);
    } catch (e) {
      if (isStale(mine)) { return; }
      drawerError(d, e);
    }
    $('#closeDrawer').onclick = closeDrawer;
  }

  function wireDrawer(d) {
    d.querySelectorAll('[data-rec]').forEach((el) => el.onclick = (e) => { if (e.target.closest('button,a')) { return; } const [o, i] = el.dataset.rec.split(':'); drill(o, i); });
    d.querySelectorAll('[data-acct]').forEach((b) => b.onclick = () => drill('Account', b.dataset.acct));
    d.querySelectorAll('[data-loc]').forEach((b) => b.onclick = () => {
      const c = S.geo.clusters.find((k) => k.items.some((l) => l.id === b.dataset.loc || l.id.slice(0, 15) === b.dataset.loc.slice(0, 15)));
      closeDrawer(); if (c) { S.focusKey = c.key; renderMap(); }
    });
    const bk = d.querySelector('#dBack'); if (bk) bk.onclick = back;
  }
  function closeModal() { $('#modal').classList.add('hide'); $('#scrim').classList.add('hide'); leaveLayer($('#modal')); }
  $('#scrim').onclick = () => { closeDrawer(); closeModal(); };
  // The drawer and the Data map open over the page, behind the scrim: focus moves to them, Tab stays inside while it's
  // there, and closing puts focus back where it was (or on its counterpart, if a refresh redrew it meanwhile).
  const layerFrom = new Map();
  function enterLayer(el) {
    if (!layerFrom.has(el)) { const a = document.activeElement; layerFrom.set(el, { el: a, sel: a && a !== document.body ? focusSel(a) : null }); }
    el.tabIndex = -1; el.focus({ preventScroll: true });
  }
  function leaveLayer(el) {
    const from = layerFrom.get(el); if (!from) return;
    layerFrom.delete(el);
    (from.el?.isConnected && from.el !== document.body ? from.el : from.sel && document.querySelector(from.sel))?.focus({ preventScroll: true });
  }
  function trapLayerTab(e) {
    const el = [...layerFrom.keys()].find((x) => !x.classList.contains('hide') && x.contains(document.activeElement)); if (!el) return;
    const f = [...el.querySelectorAll(`${NATIVE},[tabindex="0"]`)].filter((x) => !x.disabled && x.getClientRects().length);
    if (!f.length) return;
    const at = document.activeElement, first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (at === first || at === el)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  }
  // A layer redraws its own content (a tab, a drill-down, Back). If that took the focused control away, focus goes to the
  // layer instead of falling out to the page behind it.
  function observeLayerFocus(el) {
    new MutationObserver(() => {
      if (layerFrom.has(el) && !el.classList.contains('hide') && (!document.activeElement || document.activeElement === document.body)) el.focus({ preventScroll: true });
    }).observe(el, { childList: true, subtree: true });
  }
  observeLayerFocus($('#drawer'));
  observeLayerFocus($('#modal'));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') return trapLayerTab(e);
    // Enter or Space on a focusable row or mark (tabindex="0", not a native control) clicks it. This runs before the shortcuts
    // below, so Space opens the row rather than switching auto-refresh.
    const t = e.target;
    if ((e.key === 'Enter' || e.key === ' ') && !e.defaultPrevented && t.getAttribute?.('tabindex') === '0' && !t.matches(NATIVE)) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!e.repeat) t.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    }
  });
  function viewShortcuts(e) {
    if ((e.key === 'v' || e.key === 'V') && !e.metaKey && !e.ctrlKey && !$('#app').classList.contains('hide') && !e.target.closest('input,select,textarea')) setMode(MODES[(MODES.indexOf(S.mode) + 1) % MODES.length]);
    if ((e.key === 'a' || e.key === 'A') && !e.metaKey && !e.ctrlKey && !e.altKey && !$('#app').classList.contains('hide') && !e.target.closest('input,select,textarea')) S.agent?.toggle();
  }
  function escapeShortcut() {
    if (S.agent?.isOpen()) S.agent.close(); else if (mapZone().classList.contains('maxi')) toggleFull(); else if (!$('#modal').classList.contains('hide')) closeModal(); else if (!$('#drawer').classList.contains('hide')) closeDrawer(); else if (S.focusKey) { S.focusKey = null; renderMap(); } else if (S.prod) clearProduct();
  }
  function mapShortcut(e) {
    if (S.mode === 'console' && ['+', '=', '-', '_', '0', 'f', 'F'].includes(e.key) && !e.metaKey && !e.ctrlKey && !$('#app').classList.contains('hide') && !e.target.closest('input,select,textarea') && $('#drawer').classList.contains('hide') && $('#modal').classList.contains('hide') && !$('#mapwrap').closest('.hide')) { if (e.key === 'f' || e.key === 'F') toggleFull(); else if (e.key === '0') resetZoom(); else zoomBy(e.key === '+' || e.key === '=' ? 2 : 0.5); }
  }
  function dashboardShortcut(e) {
    if (S.mode === 'dashboard' && /^[1-9]$/.test(e.key) && e.key <= DOMAINS.length && !e.metaKey && !e.ctrlKey && !e.altKey && !e.target.closest('input,select,textarea') && $('#drawer').classList.contains('hide') && $('#modal').classList.contains('hide')) setDTab(DOMAINS[e.key - 1][0]);
  }
  function serviceShortcuts(e) {
    if (S.mode === 'service' && (e.key === 'j' || e.key === 'k' || e.key === 'Enter') && !e.metaKey && !e.ctrlKey && !e.altKey && !$('#app').classList.contains('hide') && !e.target.closest('input,select,textarea,button,a') && $('#drawer').classList.contains('hide') && $('#modal').classList.contains('hide')) { e.preventDefault(); if (e.key === 'Enter') { if (S.qSel) openQueueItem(S.qSel); } else moveQueue(e.key === 'j' ? 1 : -1); }
    if (e.key === '/' && S.mode === 'service' && !e.metaKey && !e.ctrlKey && !$('#app').classList.contains('hide') && !e.target.closest('input,select,textarea') && $('#drawer').classList.contains('hide') && $('#modal').classList.contains('hide')) { e.preventDefault(); $('#svcSearch').focus(); }
  }
  function shortcuts(e) {
    if (e.defaultPrevented) return; // a control handled the key itself (the timeline's rows, the queue, a chart)
    viewShortcuts(e);
    if (e.key === 'Escape') escapeShortcut();
    mapShortcut(e);
    dashboardShortcut(e);
    serviceShortcuts(e);
    if (e.key === ' ' && !$('#app').classList.contains('hide') && !e.target.closest('input,select,textarea,button,summary')) { e.preventDefault(); setLive(!S.live); }
  }
  document.addEventListener('keydown', shortcuts);

  return { STEPS, stepOf, openOrder, openOutside, closeDrawer, openAny, recAttr, caseRows, acctLink, openRecord, closeModal, enterLayer, drawerFacts: () => drawerFacts };
}
