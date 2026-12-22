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
import { msg, htmlMsg, locale, englishText, richMsg, trustedHtml, displayText } from './console-i18n.js';

// Salesforce Order Management Operations Console's Dashboard view: the KPI tiles, the domain tabs and their panels, CSV export, the Data map and the order
// policies. Page state is S (console-state.js); the console's other functions come in on `page`.
import { num, keepFocus, $, money, esc, pct, tipAt } from './console-kit.js';
import { PRIOR_LABEL, PERIOD_LABEL, WIDER } from './console-labels.js';
import { S } from './console-state.js';
import { buckets, stats, mdelta, pct1, hbars, ratio, na, dur, columns, wireStackLegends } from './console-charts.js';
import { panel, AGENT, askStore, csvStore } from './console-panels.js';
import { DEMO } from '../shared/transport/om-mode.js';
import { demoPolicies, DEMO_PRODUCTS } from './console-demo.js';
import { applyDashboardCurrency } from './console-currency.js';
import { csvText } from './console-csv.js';
import { donutBody, wireDonutLegend } from './console-donut.js';

// page: the console's functions and constants this part uses.
export function createDashView(page) {
  const { SF_ID, closeDrawer, closeModal, enterLayer, j, openAny, openOrder, perr, pill, setMode, shownPeriod,
    stackBar, statusColor } = page;
  // ---------- dashboard ----------
  const dp = (p) => (p && p.ok ? p.data : null);
  function delta(t, fmt = num) {
    if (!t) return `<span class="muted">${htmlMsg("dash-view.not_in_this_org")}</span>`;
    if (t.prev == null) return `<span class="muted">${htmlMsg("dash-view.all_records")}</span>`;
    if (!t.prev && !t.cur) return `<span class="muted">${htmlMsg("dash-view.none_either_period")}</span>`;
    if (!t.prev) return `<b>${htmlMsg("dash-view.new")}</b> <span class="muted">${htmlMsg("labels.zeroPrior." + shownPeriod())}</span>`;
    const d = (t.cur - t.prev) / t.prev, arrow = d > 0.005 ? '▲' : d < -0.005 ? '▼' : '■';
    return `<b>${arrow} ${Math.abs(Math.round(d * 100))}%</b> <span class="muted">${PRIOR_LABEL[shownPeriod()]} (${fmt(t.prev)})</span>`;
  }
  const perrD = (...ps) => ps.map((p) => perr(p)).join('');
  function orderAverages(orders, value) {
    if (!orders || !value) return null;
    let previous = null;
    if (orders.prev != null) previous = orders.prev ? value.prev / orders.prev : 0;
    return { cur: orders.cur ? value.cur / orders.cur : 0, prev: previous };
  }
  function dashboardTileValues({ t, o, v, aov }) {
    const tiles = [
      [msg("dash-view.orders"), num(o?.cur), 'good', delta(o)],
      [msg("dash-view.order_value"), money(v?.cur), 'good', delta(v, money)],
      [msg("dash-view.avg_order_value"), aov ? money(aov.cur) : '—', 'good', delta(aov, money)],
      [msg("dash-view.returns"), num(t.returns?.cur), t.returns?.cur ? 'warn' : '', t.returns ? `${delta(t.returns)}` : delta(null)],
      [msg("dash-view.refunds_issued"), money(t.refunds?.cur), '', t.refunds ? delta(t.refunds, money) : delta(null)],
      [msg("dash-view.process_exceptions"), num(t.exceptions?.cur), t.exceptions?.cur ? 'warn' : '', delta(t.exceptions)],
    ];
    return { tiles };
  }

  function dashboardTileSubtitles({ t, rate }) {
    const sub = ['OrderSummary', 'OrderSummary', 'OrderSummary', rate != null ? msg("charts.per100", { amount: money(t.returnValue?.cur), rate: new Intl.NumberFormat(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(rate * 100) }) : 'ReturnOrder', t.refundCount ? msg("dash-view.credit_memos", { v0: num(t.refundCount.cur) }) : 'CreditMemo', 'ProcessException'];
    return { sub };
  }

  function paintAnalyticsPeriod(d) {
    const fmtD = (x) => new Date(x).toLocaleDateString(locale(), { month: 'short', day: 'numeric', year: 'numeric' });
    $('#dTitle').textContent = PERIOD_LABEL[d.period];
    $('#dSub').textContent = d.from ? msg("dash-view.now_compared_with_the_same_elapsed_time", { v0: fmtD(d.from), v1: fmtD(d.prevFrom), v2: new Date(d.prevTo).toLocaleString(locale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }) : msg("dash-view.every_record_in_the_org");
  }

  function paintOrdersTiles(d, t) {
    const host = $('#dTiles');
    if (S.dtab !== 'orders') { host.replaceChildren(); return; }
    const o = t.orders, v = t.value, aov = orderAverages(o, v);
    const rate = t.returns && o?.cur ? t.returns.cur / o.cur : null;
    const { tiles } = dashboardTileValues({ t, o, v, aov });
    const { sub } = dashboardTileSubtitles({ t, rate });
    host.innerHTML = tiles.map(([l, val, c, dl], i) => `<div class="kpi ${c}"><div class="l">${l}</div><div class="v">${val}</div><div class="d">${dl}</div><div class="s">${esc(sub[i])}</div></div>`).join('') + (d.tiles.ok ? '' : `<div class="kpi" style="grid-column:1/-1">${perr(d.tiles)}</div>`);
  }

  function paintDashboardNotice({ d, o }) {
    const n = $('#dNotice');
    if (S.dtab === 'orders' && o?.cur === 0 && d.period !== 'all') { n.classList.remove('hide'); n.innerHTML = `<b>${htmlMsg("dash-view.no_orders", { v0: PERIOD_LABEL[d.period].toLowerCase() })}</b> ${htmlMsg("dash-view.this_org_s_order_history_is_mostly_older")} <button data-v="${WIDER[d.period]}">${htmlMsg("dash-view.show", { v2: PERIOD_LABEL[WIDER[d.period]].toLowerCase() })}</button>`; n.querySelector('button').onclick = (e) => $(`#period [data-v="${e.target.dataset.v}"]`).click(); }
    else if (d.currency?.mode === 'unknown') { n.classList.remove('hide'); n.textContent = msg("dash-view.org_currency_settings_unavailable_converted_monetary_summaries_are"); }
    else n.classList.add('hide');
  }

  function basketSummary({ H, L, lc, lp, per }) {
    const basket = L ? stats([
      [msg("dash-view.items_per_order"), per(lc, 'qo', 'o')?.toFixed(2) ?? '—', mdelta(per(lc, 'qo', 'o'), per(lp, 'qo', 'o'))],
      [msg("dash-view.lines_per_order"), per(lc, 'l', 'o')?.toFixed(2) ?? '—', mdelta(per(lc, 'l', 'o'), per(lp, 'l', 'o'))],
      [msg("dash-view.avg_unit_price"), money(per(lc, 'amt', 'qo')), mdelta(per(lc, 'amt', 'qo'), per(lp, 'amt', 'qo'))],
      [msg("dash-view.discount_rate"), lc.amt ? pct1(-(lc.adj || 0) / lc.amt) : '—', `${money(-(lc.adj || 0))} off`]]) +
      H(msg("dash-view.units")) + hbars([{ key: 'Ordered', n: lc.qo || 0 }, { key: 'Cancelled', n: lc.qc || 0, s: pct1(ratio(lc.qc, lc.qo)) }, { key: 'Returned', n: lc.qr || 0, s: pct1(ratio(lc.qr, lc.qo)) }], { unit: 'Units', share: false }) +
      `<div class="note">${htmlMsg("dash-view.orders_product_lines_discount_rate_is_line_adjustments", { v0: num(lc.o), v1: num(lc.l) })}</div>` : na('OrderItemSummary');
    return { basket };
  }

  function cancellationSummary({ d, H, L, lc, lp, pre, cwT, cx }) {
    const cancel = L ? stats([
      [msg("dash-view.cancel_rate"), pct1(ratio(lc.qc, lc.qo)), mdelta(ratio(lc.qc, lc.qo), lp && ratio(lp.qc, lp.qo))],
      [msg("dash-view.units_cancelled"), num(lc.qc), `of ${num(lc.qo)} ordered`],
      [msg("dash-view.cancelled_value"), money(cx?.value), cx?.capped ? 'newest 2,000 lines' : msg("dash-view.qty_unit_price")],
      [msg("dash-view.before_fulfillment"), cwT ? pct(pre / cwT) : '—', cwT ? `${num(pre)} of ${num(cwT)} cancels` : msg("dash-view.no_cancel_changes")]]) +
      `<div class="two"><div>${H(msg("dash-view.cancel_reasons"))}${hbars((dp(d.cancelReasons) || []).map((r) => ({ ...r, key: r.key === '(blank)' ? '(no reason)' : r.key })), { color: 'var(--d6)', unit: 'Cancel changes' })}</div>
     <div>${H(msg("dash-view.most_cancelled_products"))}${hbars((cx?.products || []).map((r) => ({ ...r, s: money(r.v) })), { color: 'var(--d6)', unit: 'Units cancelled', share: false })}</div></div>` : na('OrderItemSummary');
    return { cancel };
  }

  function basketContent({ d, H }) {
    const L = dp(d.lines), lc = L?.cur || {}, lp = L?.prev;
    const per = (x, a, b) => (x && x[b] ? x[a] / x[b] : null);
    const { basket } = basketSummary({ H, L, lc, lp, per });
    const cw = dp(d.cancelWhen) || [], pre = cw.find((r) => String(r.key) === 'true')?.n || 0, cwT = cw.reduce((s, r) => s + r.n, 0), cx = dp(d.cancelled);
    const { cancel } = cancellationSummary({ d, H, L, lc, lp, pre, cwT, cx });
    return { L, lc, lp, basket, cw, cx, cancel };
  }

  function fulfillmentSpeedContent({ d, H, hl, chart }) {
    const sp = dp(d.speed);
    const speed = sp ? stats([
      [msg("dash-view.order_routed"), dur(sp.route.p50), `typical · p90 ${dur(sp.route.p90)}`],
      [msg("dash-view.routed_closed"), dur(sp.close.p50), `typical · p90 ${dur(sp.close.p90)}`],
      [msg("dash-view.fos_measured"), num(sp.rows), sp.capped ? msg("dash-view.newest_2_000_in_period") : msg("dash-view.created_in_period")],
      [msg("dash-view.with_a_close_date"), num(sp.close.n), sp.rows ? msg("dash-view.of_fos", { v0: pct(sp.close.n / sp.rows) }) : '']]) +
      `<div class="two"><div>${H(msg("dash-view.order_to_routed"))}${chart('cSpR', hl(sp.route.hist), { unit: 'Fulfillment orders', h: 130, color: 'var(--d6)' })}</div><div>${H(msg("dash-view.routed_to_closed"))}${chart('cSpC', hl(sp.close.hist), { unit: 'Fulfillment orders', h: 130, color: 'var(--d3)' })}</div></div>
    <div class="note">${htmlMsg("dash-view.routed_is_ordersummary_ordereddate_to_fulfillmentorder_createddate_closed", { v4: num(sp.close.n) })}</div>` : na('FulfillmentOrder');
    const oa = sp?.openAge || [], oaT = oa.reduce((s, r) => s + r.n, 0);
    const foAge = sp ? stats([[msg("dash-view.open_now"), num(oaT), msg("dash-view.not_fulfilled_cancelled_rejected_or_closed")], [msg("dash-view.older_than_30_d"), num(oa.slice(4).reduce((s, r) => s + r.n, 0)), oaT ? pct(oa.slice(4).reduce((s, r) => s + r.n, 0) / oaT) + msg("dash-view.of_open") : '']]) + hbars(oa, { unit: 'Open fulfillment orders' }) + `<div class="note">${htmlMsg("dash-view.a_snapshot_of_today_s_backlog_independent_of")}</div>` : na('FulfillmentOrder');
    return { sp, speed, oa, foAge };
  }

  function locationRateCell(n, total, color) {
    const ratio = total ? pct1(n / total) : '';
    let width = 0;
    if (total) width = Math.max(n ? 3 : 0, 100 * n / total);
    return `<td class="num">${num(n)} <span class="rt" title="${ratio}"><i style="width:${width}%;background:${color}"></i></span><small class="muted">${ratio}</small></td>`;
  }

  function locationContent({ d, ob2, sp }) {
    const locs = dp(d.locations) || [], rbl = sp?.routeByLoc || {};
    const rateCell = (...callArgs) => locationRateCell(...callArgs);
    const locTable = locs.length ? `<table class="score"><thead><tr><th>${htmlMsg("dash-view.location")}</th><th>${htmlMsg("dash-view.type")}</th><th class="num">${htmlMsg("dash-view.fos")}</th><th class="num">Fulfilled</th><th class="num">${htmlMsg("dash-view.rejected")}</th><th class="num">Cancelled</th><th class="num">${htmlMsg("dash-view.open")}</th><th class="num">${htmlMsg("dash-view.order_routed")}</th></tr></thead><tbody>${locs.slice(0, 12).map((x) => `<tr style="cursor:default"><td>${esc(x.name)}</td><td class="muted">${esc(x.type || '—')}</td><td class="num"><b>${num(x.total)}</b></td>${rateCell(x.fulfilled, x.total, 'var(--d3)')}${rateCell(x.rejected, x.total, 'var(--st-fail)')}${rateCell(x.cancelled, x.total, 'var(--muted)')}${rateCell(x.open, x.total, 'var(--d1)')}<td class="num">${dur(rbl[x.name])}</td></tr>`).join('')}</tbody></table>${locs.length > 12 ? `<div class="note">${htmlMsg("dash-view.top_12_of_locations_by_volume_the_csv", { v0: num(locs.length) })}</div>` : ''}` : `<div class="empty" style="padding:var(--sp-3) 0">${htmlMsg("dash-view.no_fulfillment_orders_in_this_period")}</div>`;
    const lg = dp(d.locGroups) || [];
    const groups = ob2.LocationGroupAssignment === false ? na('LocationGroupAssignment') : hbars(lg.map((r) => ({ ...r, s: `${r.locations} loc` })), { color: 'var(--d3)', unit: 'Fulfillment orders', share: false }) + (lg.length ? `<div class="note">${htmlMsg("dash-view.fos_shipped_from_locations_in_each_group_a")}</div>` : '');
    return { locs, rbl, locTable, lg, groups };
  }

  function carrierNotice(carrier, missingProvider) {
    if (!carrier.total || (carrier.withActual && !missingProvider)) return '';
    let text = '';
    if (!carrier.withActual) text += msg("dash-view.no_shipment_has_an_actualdeliverydate_yet_so_on");
    if (missingProvider) text += msg("dash-view.of_shipments_have_no_carrier_provider_set", { v0: num(missingProvider), v1: num(carrier.total) });
    return `<div class="note">${text}</div>`;
  }
  function carrierMeasures({ d }) {
    const ca = dp(d.carriers), caSt = {};
    (ca?.list || []).forEach((c) => Object.entries(c.status).forEach(([k, n]) => (caSt[k] = (caSt[k] || 0) + n)));
    const meas = (ca?.list || []).reduce((s, c) => s + c.measured, 0), ontime = (ca?.list || []).reduce((s, c) => s + c.onTime, 0), noProv = ca?.list.find((c) => c.key === '(not set)')?.n || 0;
    return { ca, caSt, meas, ontime, noProv };
  }

  function carrierContent({ d }) {
    const { ca, caSt, meas, ontime, noProv } = carrierMeasures({ d });
    const carrier = ca ? stats([[msg("dash-view.shipments"), num(ca.total), ''], [msg("dash-view.on_time"), meas ? pct(ontime / meas) : '—', meas ? `${num(meas)} measured` : msg("dash-view.not_measurable")], [msg("dash-view.delivered"), num(ca.withActual), msg("dash-view.with_a_delivery_date")]]) +
      hbars(ca.list.map((c) => ({ key: c.key, n: c.n, s: c.measured ? msg("dash-view.on_time_2", { v0: pct(c.onTime / c.measured) }) : '', tip: c.transitP50 != null ? `<div class='r'><span>${htmlMsg("dash-view.typical_transit")}</span><span>${c.transitP50.toFixed(1)} d</span></div>` : '' })), { unit: 'Shipments', share: false }) +
      (Object.keys(caSt).length ? `<div class="sb" style="padding:var(--sp-6) 0 0">${stackBar('carrier-status', msg("dash-view.by_status"), Object.entries(caSt).map(([key, n]) => ({ key, n })))}</div>` : '') +
      carrierNotice(ca, noProv) : na('Shipment');
    return { ca, carrier };
  }

  function successfulPaymentAmount({ BAD }, o) {
    return Object.entries(o || {}).filter(([k]) => !BAD.includes(k)).reduce((s, [, x]) => s + (x.a || 0), 0);
  }

  function failedPaymentCount({ BAD }, o) {
    return BAD.reduce((s, k) => s + (o?.[k]?.c || 0), 0);
  }

  function paymentStatusTooltip(o) {
    return Object.entries(o || {}).map(([k, x]) => `<div class='r'><span>${esc(k)}</span><span>${num(x.c)} · ${money(x.a)}</span></div>`).join('');
  }

  function paymentFlowTooltip(status, statusTip, key, flow) {
    if (status) return statusTip(status);
    if (key !== 'Invoiced') return '';
    return `<div class='r'><span>${htmlMsg("dash-view.invoices")}</span><span>${num(flow.inv.c)}</span></div><div class='r'><span>${htmlMsg("dash-view.open_balance")}</span><span>${money(flow.inv.b)}</span></div>`;
  }
  function paymentFlowRow({ stTip, mo }, [key, n, ok, st, s]) {
    return { key: displayText(key), csvKey: key, n: ok ? n : 0, s: ok ? s : msg("dash-view.not_in_org"), tip: paymentFlowTooltip(st, stTip, key, mo) };
  }

  function paymentContent({ d, t }) {
    const mo = dp(d.money), BAD = ['Failed', 'Canceled', 'Cancelled', 'Declined', 'Voided'];
    const sumA = (...callArgs) => successfulPaymentAmount({ BAD }, ...callArgs);
    const badC = (...callArgs) => failedPaymentCount({ BAD }, ...callArgs);
    const stTip = (...callArgs) => paymentStatusTooltip(...callArgs);
    let moneyBody = na(msg("dash-view.payment_objects")), moneyCsv = null;
    if (mo) {
      const auth = sumA(mo.auth), cap = sumA(mo.pay), refd = sumA(mo.ref), has = mo.objects;
      const flow = [['Authorized', auth, has.PaymentAuthorization, mo.auth, ''], ['Captured', cap, has.Payment, mo.pay, auth ? msg("dash-view.of_auth", { v0: pct(cap / auth) }) : ''], ['Invoiced', mo.inv.a, has.Invoice, null, auth ? msg("dash-view.of_auth", { v0: pct(mo.inv.a / auth) }) : ''], ['Refunded', refd, has.Refund, mo.ref, cap ? msg("dash-view.of_capt", { v0: pct1(refd / cap) }) : '']]
        .map((...callArgs) => paymentFlowRow({ stTip, mo }, ...callArgs));
      moneyCsv = { cols: ['stage', 'amount'], rows: flow.map((r) => [r.csvKey, r.n]) };
      moneyBody = stats([
        [msg("dash-view.capture_rate"), auth ? pct(cap / auth) : '—', msg("report.captureRatio")],
        [msg("dash-view.refund_rate"), cap ? pct1(refd / cap) : '—', msg("report.refundRatio")],
        [msg("dash-view.open_invoice_balance"), money(mo.inv.b), msg("report.invoices", { n: mo.inv.c })],
        [msg("report.failed"), num(badC(mo.pay)), msg("report.failureSummary", { refunds: num(badC(mo.ref)), auths: num(badC(mo.auth)) })]]) +
        hbars(flow, { fmt: money, unit: 'Amount', share: false }) +
        `<div class="note">${richMsg("extra.funds", { note: trustedHtml(t.refunds ? ` ${htmlMsg("dash-view.credit_memos_issued")} <b style="color:var(--ink)">${money(t.refunds.cur)}</b> ${htmlMsg("dash-view.across", { v1: num(t.refundCount?.cur) })}` : '') })}</div>`;
    }
    return { moneyBody, moneyCsv };
  }

  function openBalanceTable({ longDate }, x, doc, empty) {
    if (!x.top.length) return `<div class="empty" style="padding:var(--sp-3) 0">${empty}</div>`;
    const rows = x.top.map((r, i) => {
      const attrs = r.id ? ` data-order="${esc(r.id)}" tabindex="0" title="${htmlMsg("extra.openOrder", { n: r.number || '' })}"` : '';
      const status = r.status ? pill(r.status) : '<span class="muted">—</span>';
      return `<tr${attrs}><td>${i + 1}</td><td><b class="record-link">${esc(r.number || r.id || '—')}</b></td><td>${status}</td><td class="num">${num(r.docs)}</td><td class="num">${money(r.total)}</td><td class="num"><b>${money(r.balance)}</b></td><td class="num muted">${longDate(r.at)}</td></tr>`;
    }).join('');
    const note = x.orders > x.top.length ? `<div class="note">${htmlMsg("dash-view.top_of_orders_by_open_balance", { v0: x.top.length, v1: num(x.orders) })}</div>` : '';
    return `<table class="score acctrank"><thead><tr><th></th><th>${htmlMsg("dash-view.order")}</th><th>${htmlMsg("dash-view.status")}</th><th class="num">${doc}s</th><th class="num">${htmlMsg("dash-view.total", { v1: doc })}</th><th class="num">${htmlMsg("dash-view.open_balance")}</th><th class="num">Created</th></tr></thead><tbody>${rows}</tbody></table>${note}`;
  }

  function openBalanceCsv(x) {
    return x && { cols: ['order_number', 'order_status', 'documents', 'document_total', 'open_balance', 'created', 'order_id'], rows: x.top.map((r) => [r.number, r.status, r.docs, r.total, r.balance, r.at, r.id]) };
  }

  function settlementContent({ d }) {
    const se = dp(d.settlement), longDate = (x) => x ? new Date(x).toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
    const openTable = (...callArgs) => openBalanceTable({ longDate }, ...callArgs);
    const openCsv = (...callArgs) => openBalanceCsv(...callArgs);
    const unpaid = se?.unpaid, unref = se?.unrefunded;
    const unpaidBody = !se || !unpaid ? na(msg("dash-view.invoice")) : stats([
        [msg("dash-view.not_paid"), money(unpaid.amount), msg("dash-view.open_invoice_balance_2")],
        [msg("dash-view.orders"), num(unpaid.orders), `${num(unpaid.docs)} invoices`],
        [msg("dash-view.shipped_no_invoice"), se.noInvoice == null ? '—' : num(se.noInvoice), msg("dash-view.ordered_in_period")]]) +
      openTable(unpaid, msg("dash-view.invoice"), msg("dash-view.every_invoice_on_a_shipped_order_in_this")) +
      `<div class="note">${htmlMsg("dash-view.fulfilled_and_partially_fulfilled_orders_whose_invoices_still")}</div>`;
    const unrefBody = !se || !unref ? na('CreditMemo') : stats([
        [msg("dash-view.refund_owed"), money(unref.amount), msg("dash-view.open_credit_memo_balance")],
        [msg("dash-view.orders"), num(unref.orders), msg("dash-view.credit_memos", { v0: num(unref.docs) })]]) +
      openTable(unref, msg("dash-view.credit_memo"), msg("dash-view.every_credit_memo_in_this_period_has_been")) +
      `<div class="note">${htmlMsg("dash-view.credit_memos_from_cancels_and_returns_with_nothing")}</div>`;
    return { openCsv, unpaid, unref, unpaidBody, unrefBody };
  }

  function exceptionContent({ d, H, ob2 }) {
    const er = dp(d.exResolve), ea = dp(d.exAge) || [], eaT = ea.reduce((s, r) => s + r.n, 0);
    const exAge = ob2.ProcessException === false ? na('ProcessException') : stats([[msg("dash-view.open_now"), num(eaT), msg("dash-view.new_triaged_paused")], [msg("dash-view.time_to_resolve"), dur(er?.p50), er?.n ? `typical · p90 ${dur(er.p90)}` : msg("dash-view.none_resolved_in_period")]]) +
      hbars(ea, { color: 'var(--d4)', unit: 'Open exceptions' }) + (er?.byCategory?.length ? H(`${htmlMsg("dash-view.time_to_resolve_by_category")} <b>${htmlMsg("dash-view.resolved", { v0: num(er.n) })}</b>`) + hbars(er.byCategory.map((r) => ({ ...r, s: ` done` })), { color: 'var(--d6)', fmt: dur, unit: 'Typical time', share: false }) : '') +
      `<div class="note">${htmlMsg("dash-view.backlog_age_is_a_snapshot_of_today_time")}</div>`;
    return { er, ea, exAge };
  }

  function caseContent({ d, H }) {
    const cs = dp(d.cases);
    const blankType = (cs?.type || []).find((r) => r.key === '(blank)')?.n || 0;
    const cases = cs ? stats([[msg("dash-view.cases_created"), num(cs.count.cur), mdelta(cs.count.cur, cs.count.prev)], [msg("dash-view.time_to_close"), dur(cs.close.p50), `typical · ${num(cs.close.n)} closed`]]) +
      `<div class="sb" style="padding:0;gap:var(--sp-7)">${cs.origin.length ? stackBar('case-origin', msg("dash-view.by_origin"), cs.origin) : ''}${cs.status.length ? stackBar('case-status', msg("dash-view.by_status"), cs.status) : ''}</div>` +
      H(msg("dash-view.by_type")) + hbars(cs.type.map((r) => ({ ...r, key: r.key === '(blank)' ? '(no type)' : r.key })), { color: 'var(--d6)', unit: 'Cases' }) +
      (blankType && cs.count.cur ? `<div class="note">${htmlMsg("dash-view.of_cases_have_no_type_so_the_type", { v0: pct(blankType / cs.count.cur) })}</div>` : '') : na('Case');
    return { cs, cases };
  }

  function returnDurationContent({ d, hl, chart }) {
    const rdays = dp(d.retDays);
    const retDays = rdays ? stats([[msg("dash-view.typical"), rdays.p50 != null ? `${rdays.p50.toFixed(1)} d` : '—', msg("dash-view.order_to_return")], ['p90', rdays.p90 != null ? `${rdays.p90.toFixed(0)} d` : '—', `${num(rdays.n)} returns`]]) + chart('cRetD', hl(rdays.hist), { unit: 'Returns', h: 130, color: 'var(--d4)' }) : na('ReturnOrder');
    return { rdays, retDays };
  }

  function returnRateContent({ d, H, ob2, lc }) {
    const rateList = (list) => (list || []).filter((r) => r.ordered > 0).map((r) => ({ key: r.key === '(blank)' ? '(no channel)' : r.key, n: r.returned / r.ordered, s: `${num(r.returned)} / ${num(r.ordered)}`, tip: `<div class='r'><span>${htmlMsg("dash-view.units_returned")}</span><span>${num(r.returned)}</span></div><div class='r'><span>${htmlMsg("dash-view.units_ordered")}</span><span>${num(r.ordered)}</span></div>` }));
    const rch = rateList(dp(d.retByChannel)), rpr = rateList(dp(d.retByProduct)).sort((a, b) => b.n - a.n).slice(0, 6);
    const retChannel = ob2.OrderItemSummary === false ? na('OrderItemSummary') : H(`${htmlMsg("dash-view.by_sales_channel")} <b>${htmlMsg("dash-view.overall", { v0: pct1(ratio(lc.qr, lc.qo)) })}</b>`) + hbars(rch, { color: 'var(--d4)', fmt: pct1, unit: 'Return rate', share: false }) + H(msg("dash-view.highest_rate_products")) + hbars(rpr, { color: 'var(--d4)', fmt: pct1, unit: 'Return rate', share: false }) + `<div class="note">${htmlMsg("dash-view.units_returned_units_ordered_for_orders_placed_in")}</div>`;
    return { retChannel };
  }

  function returnOutcomeContent({ d, H, lc }) {
    const ro = dp(d.retOutcome), real = (l) => (l || []).filter((r) => r.key !== '(blank)');
    const retOut = ro ? stats([[msg("dash-view.exchange_orders"), ro.exchanges == null ? '—' : num(ro.exchanges), msg("dash-view.sourceprocess_exchange")], [msg("dash-view.refunded"), ro.refunds ? money(ro.refunds.a) : '—', ro.refunds ? `${num(ro.refunds.c)} refunds` : msg("dash-view.refund_not_in_org")], [msg("dash-view.units_returned"), num(lc.qr), msg("dash-view.on_orders_in_period")]]) +
      (real(ro.repay).length ? H(msg("dash-view.repayment_method")) + hbars(real(ro.repay), { color: 'var(--d4)', unit: 'Units' }) : '') + (real(ro.plan).length ? H(msg("dash-view.processing_plan")) + hbars(real(ro.plan), { color: 'var(--d4)', unit: 'Units' }) : '') +
      (!real(ro.repay).length && !real(ro.plan).length ? `<div class="note">${htmlMsg("dash-view.repaymentmethod_and_processingplan_are_blank_on_every_return")}</div>` : '') : '';
    return { ro, retOut };
  }

  function ordersPanels({ grainWord, d, ob, kv, basket, L, lc, lp, cancel, cx, cw, ob2 }) {
    return `<div class="sect">${htmlMsg("dash-view.orders")} <span>${htmlMsg("dash-view.ordersummary_orderitemsummary_orderitemsummarychange")}</span></div>` +
          panel('pOrders', msg("dash-view.orders_per", { v0: grainWord }), "OrderSummary.OrderedDate", perrD(d.ordersSeries) + '<div class="colwrap"></div>', { cols: ['bucket', 'orders'], rows: ob.map((b) => [b.key, b.n]) }, 'span2', AGENT) +
          panel('pChannels', msg("dash-view.sales_channel_mix"), "OrderSummary.SalesChannel", perrD(d.channels) + hbars(dp(d.channels), { unit: 'Orders' }), kv(dp(d.channels)), '', AGENT) +
          panel('pBasket', msg("dash-view.average_basket"), msg("dash-view.orderitemsummary_products"), perrD(d.lines) + basket, L && { cols: ['metric', 'current', 'prior'], rows: ['qo', 'qc', 'qr', 'adj', 'amt', 'l', 'o'].map((k) => [k, lc[k], lp?.[k]]) }, '', AGENT) +
          panel('pCancel', msg("dash-view.cancellations"), msg("dash-view.orderitemsummary_orderitemsummarychange"), perrD(d.lines, d.cancelled, d.cancelReasons, d.cancelWhen) + cancel, { cols: ['kind', 'name', 'value'], rows: [...(dp(d.cancelReasons) || []).map((r) => ['reason', r.key, r.n]), ...(cx?.products || []).map((r) => ['product units', r.key, r.n]), ...cw.map((r) => ['pre-fulfillment', r.key, r.n])] }, 'span2', AGENT) +
          panel('pChanges', msg("dash-view.order_changes"), "OrderItemSummaryChange.ChangeType", perrD(d.changes) + (ob2.OrderItemSummaryChange === false ? na('OrderItemSummaryChange') : hbars(dp(d.changes), { color: 'var(--d6)', unit: 'Changes' }) + `<div class="note">${htmlMsg("dash-view.every_line_level_change_after_the_order_was")}</div>`), kv(dp(d.changes)), 'span3', AGENT);
  }

  function fulfillmentPanels({ d, speed, sp, foAge, kv, oa, locTable, locs, rbl, groups, lg, carrier, ca }) {
    const status = dp(d.foStatus) || [], statusDonut = donutBody({ id: 'fulfillment-status', title: msg("dash-view.fulfillment_orders_by_status"), noun: msg("dash-view.fulfillment_orders"), list: status, color: statusColor });
    return `<div class="sect">${htmlMsg("dash-view.fulfillment")} <span>${htmlMsg("dash-view.fulfillmentorder_location_shipment")}</span></div>` +
          panel('pSpeed', msg("dash-view.fulfillment_speed"), "FulfillmentOrder.CreatedDate \u00b7 ClosedDate", perrD(d.speed) + speed, sp && { cols: ['measure', 'bucket', 'fos'], rows: [...sp.route.hist.map((r) => ['order→routed', r.key, r.n]), ...sp.close.hist.map((r) => ['routed→closed', r.key, r.n])] }, 'span2', AGENT) +
          panel('pFoAge', msg("dash-view.open_fulfillment_backlog"), msg("dash-view.fulfillmentorder_age_now"), perrD(d.speed) + foAge, kv(oa), '', AGENT) +
          panel('pLocations', msg("dash-view.location_scorecard"), msg("dash-view.fulfillmentorder_by_fulfilledfromlocation"), perrD(d.locations, d.speed) + locTable, { cols: ['location', 'type', 'fos', 'fulfilled', 'rejected', 'cancelled', 'open', 'route_p50_hours'], rows: locs.map((x) => [x.name, x.type, x.total, x.fulfilled, x.rejected, x.cancelled, x.open, rbl[x.name]?.toFixed(2)]) }, 'span3', AGENT) +
          panel('pFulfill', msg("dash-view.fulfillment"), 'FulfillmentOrder', perrD(d.foStatus, d.foMix) + `${statusDonut ? `<div class="dn-body">${statusDonut}</div>` : `<div class="empty">${htmlMsg("charts.nothing_in_this_period")}</div>`}<div><h3 class="dh"><span>${htmlMsg("dash-view.shipped_from")}</span></h3>${hbars(dp(d.foMix), { color: 'var(--d3)', unit: 'Fulfillment orders' })}</div>`, kv([...status.map((r) => ({ key: 'status: ' + r.key, n: r.n })), ...(dp(d.foMix) || []).map((r) => ({ key: 'from: ' + r.key, n: r.n }))]), '', AGENT) +
          panel('pLocGroups', msg("dash-view.location_groups"), 'LocationGroupAssignment', perrD(d.locGroups) + groups, { cols: ['group', 'locations', 'fos'], rows: lg.map((r) => [r.key, r.locations, r.n]) }, '', AGENT) +
          panel('pCarrier', msg("dash-view.carrier_performance"), "Shipment.Provider", perrD(d.carriers) + carrier, ca && { cols: ['carrier', 'shipments', 'delivered', 'measured', 'on_time', 'transit_p50_days'], rows: ca.list.map((c) => [c.key, c.n, c.delivered, c.measured, c.onTime, c.transitP50]) }, '', AGENT);
  }

  function paymentsPanels({ d, moneyBody, moneyCsv, unpaidBody, openCsv, unpaid, unrefBody, unref }) {
    return `<div class="sect">${htmlMsg("dash-view.payments")} <span>${htmlMsg("dash-view.paymentauthorization_payment_invoice_refund_creditmemo")}</span></div>` +
          panel('pMoney', msg("dash-view.money_flow"), msg("dash-view.authorized_captured_invoiced_refunded"), perrD(d.money) + moneyBody, moneyCsv, 'span3', AGENT) +
          panel('pUnpaid', msg("dash-view.shipped_not_paid"), "Invoice.Balance on fulfilled orders", perrD(d.settlement) + unpaidBody, openCsv(unpaid), 'span3', AGENT) +
          panel('pUnrefunded', msg("dash-view.refund_owed_not_created"), "CreditMemo.Balance", perrD(d.settlement) + unrefBody, openCsv(unref), 'span3', AGENT);
  }

  function servicePanels({ d, kv, exAge, ea, er, cases, cs }) {
    return `<div class="sect">${htmlMsg("dash-view.exceptions_amp_service")} <span>${htmlMsg("dash-view.processexception_case")}</span></div>` +
          panel('pExCat', msg("dash-view.exceptions_by_category"), "ProcessException.Category", perrD(d.exCategory, d.exStatus) + hbars(dp(d.exCategory), { color: 'var(--d4)', unit: 'Exceptions' }) + (dp(d.exStatus)?.length ? `<div class="sb" style="padding:var(--sp-7) 0 0">${stackBar('exception-status', msg("dash-view.by_status"), dp(d.exStatus))}</div>` : ''), kv(dp(d.exCategory)), '', AGENT) +
          panel('pExAge', msg("dash-view.exception_age_resolution"), 'ProcessException', perrD(d.exAge, d.exResolve) + exAge, { cols: ['kind', 'name', 'value'], rows: [...ea.map((r) => ['open age', r.key, r.n]), ...(er?.byCategory || []).map((r) => ['resolve p50 hours', r.key, r.n?.toFixed(2)])] }, '', AGENT) +
          panel('pCases', msg("dash-view.customer_service"), 'Case', perrD(d.cases) + cases, cs && { cols: ['kind', 'name', 'cases'], rows: [...cs.type.map((r) => ['type', r.key, r.n]), ...cs.status.map((r) => ['status', r.key, r.n]), ...cs.origin.map((r) => ['origin', r.key, r.n])] }, '', AGENT);
  }

  function returnsPanels({ grainWord, d, rb, kv, retDays, rdays, retChannel, retOut, ro }) {
    const status = dp(d.retStatus) || [], statusDonut = donutBody({ id: 'return-status', title: msg("dash-view.return_orders_by_status"), noun: msg("dash-view.returns"), list: status, color: statusColor });
    return `<div class="sect">${htmlMsg("dash-view.returns")} <span>${htmlMsg("dash-view.returnorder_returnorderlineitem_orderitemsummary")}</span></div>` +
          panel('pRetTime', msg("dash-view.returns_per", { v0: grainWord }), "ReturnOrder.CreatedDate", perrD(d.returnsSeries, d.retStatus) + '<div class="colwrap"></div>' + (statusDonut ? `<div class="dn-body">${statusDonut}</div>` : ''), { cols: ['bucket', 'returns'], rows: rb.map((b) => [b.key, b.n]) }, '', AGENT) +
          panel('pRetWhy', msg("dash-view.return_drivers"), "ReturnOrderLineItem.ReasonForReturn \u00b7 units", perrD(d.retReasons) + hbars(dp(d.retReasons), { color: 'var(--d4)', unit: 'Units returned' }), kv(dp(d.retReasons)), '', AGENT) +
          panel('pRetSku', msg("dash-view.most_returned_products"), "ReturnOrderLineItem.Product2 \u00b7 units", perrD(d.retProducts) + hbars(dp(d.retProducts), { unit: 'Units returned' }), kv(dp(d.retProducts)), '', AGENT) +
          panel('pRetDays', msg("dash-view.days_to_return"), msg("dash-view.ordereddate_returnorder_createddate"), perrD(d.retDays) + retDays, rdays && kv(rdays.hist), '', AGENT) +
          panel('pRetRate', msg("dash-view.return_rate"), msg("dash-view.orderitemsummary_units"), perrD(d.retByChannel, d.retByProduct) + retChannel, { cols: ['kind', 'name', 'returned', 'ordered'], rows: [...(dp(d.retByChannel) || []).map((r) => ['channel', r.key, r.returned, r.ordered]), ...(dp(d.retByProduct) || []).map((r) => ['product', r.key, r.returned, r.ordered])] }, '', AGENT) +
          panel('pRetOut', msg("dash-view.return_outcome"), msg("dash-view.returnorderlineitem_refund_exchanges"), perrD(d.retOutcome) + retOut, ro && { cols: ['kind', 'name', 'units'], rows: [...(ro.repay || []).map((r) => ['repayment', r.key, r.n]), ...(ro.plan || []).map((r) => ['plan', r.key, r.n]), ['exchange orders', '', ro.exchanges], ['refunds processed', ro.refunds?.c, ro.refunds?.a]] }, '', AGENT);
  }

  function renderDash() { keepFocus(paintDash); }
  function paintDash() {
    const d = S.dash, t = dp(d.tiles) || {};
    $('#dataMapBtn').disabled = false;
    paintAnalyticsPeriod(d);
    paintOrdersTiles(d, t);
    paintDashboardNotice({ d, o: t.orders });
    const counts = { customers: dp(d.customers)?.count.cur, fulfillment: t.fos?.cur, service: t.exceptions?.cur,
      returns: t.returns?.cur, products: dp(d.prodTotals)?.cur?.n };
    for (const [view, count] of Object.entries(counts)) $(`#mode [data-m="${view}"] small`).textContent = count == null ? '' : num(count);

    const grainWord = { hour: 'hour', day: 'day', month: 'month' }[d.grain];
    const ob = buckets(dp(d.ordersSeries), d.grain, d.from), rb = buckets(dp(d.returnsSeries), d.grain, d.from);
    const kv = (list) => ({ cols: ['name', 'value'], rows: (list || []).map((r) => [r.key, r.n]) });
    const H = (s) => `<h3 class="dh">${s}</h3>`, hl = (list) => (list || []).map((r) => ({ label: r.key, long: r.key, n: r.n }));
    const charts = []; // [selector, buckets, options] drawn after the grid is in the DOM
    const chart = (id, list, opt) => { charts.push([`#${id}`, list, opt]); return `<div class="colwrap" id="${id}"></div>`; };
    const ob2 = d.objects || {};

    // Basket and cancellations (OrderItemSummary + OrderItemSummaryChange)
    const { L, lc, lp, basket, cw, cx, cancel } = basketContent({ d, H });

    // Fulfillment speed, backlog, locations, carriers
    const { sp, speed, oa, foAge } = fulfillmentSpeedContent({ d, H, hl, chart });
    const { locs, rbl, locTable, lg, groups } = locationContent({ d, ob2, sp });
    const { ca, carrier } = carrierContent({ d });

    // Money flow
    const { moneyBody, moneyCsv } = paymentContent({ d, t });

    // Money still open on orders: shipped but not paid (invoice balance), refund owed but not created (credit memo balance).
    const { openCsv, unpaid, unref, unpaidBody, unrefBody } = settlementContent({ d });

    // Exceptions, service
    const { er, ea, exAge } = exceptionContent({ d, H, ob2 });
    const { cs, cases } = caseContent({ d, H });

    // Return deep-dive
    const { rdays, retDays } = returnDurationContent({ d, hl, chart });
    const { retChannel } = returnRateContent({ d, H, ob2, lc });
    const { ro, retOut } = returnOutcomeContent({ d, H, lc });

    const views = {
      orders: () => ordersPanels({ grainWord, d, ob, kv, basket, L, lc, lp, cancel, cx, cw, ob2 }),
      fulfillment: () => fulfillmentPanels({ d, speed, sp, foAge, kv, oa, locTable, locs, rbl, groups, lg, carrier, ca }),
      payments: () => paymentsPanels({ d, moneyBody, moneyCsv, unpaidBody, openCsv, unpaid, unrefBody, unref }),
      service: () => servicePanels({ d, kv, exAge, ea, er, cases, cs }),
      returns: () => returnsPanels({ grainWord, d, rb, kv, retDays, rdays, retChannel, retOut, ro }),
      customers: () => customersView(d),
      products: () => productsView(d),
      policies: () => policiesView(),
    };
    $('#dGrid').className = `dgrid${S.dtab === 'customers' ? ' c2' : ''}`;
    $('#dGrid').innerHTML = views[S.dtab]();
    wireDonutLegend($('#dGrid'));
    wireStackLegends($('#dGrid'));
    if ($('#pOrders')) columns($('#pOrders .colwrap'), ob, { unit: 'Orders' });
    if ($('#pRetTime')) columns($('#pRetTime .colwrap'), rb, { color: 'var(--d4)', unit: 'Returns', h: 150 });
    for (const [sel, list, opt] of charts) if ($(sel)) columns($(sel), list, opt);
    applyDashboardCurrency(d);
    $('#dGrid').querySelectorAll('[data-csv]').forEach((b) => b.onclick = () => downloadCsv(b.dataset.csv));
    $('#dGrid').querySelectorAll('[data-ask]').forEach((b) => b.onclick = () => { S.agentAsk = { tab: S.dtab, id: b.dataset.ask, ...askStore[b.dataset.ask] }; S.agent?.open(); S.agent?.contextChanged(); });
    S.agent?.contextChanged();
    $('#dGrid').querySelectorAll('[data-acct]').forEach((r) => r.onclick = () => { closeDrawer(); openAny('Account', r.dataset.acct); });
    $('#dGrid').querySelectorAll('[data-order]').forEach((r) => r.onclick = () => { closeDrawer(); openOrder(r.dataset.order); });
    $('#dGrid').querySelectorAll('[data-prod]').forEach((r) => r.onclick = () => openProduct(r.dataset.prod, r.dataset.pname));
  }
  function setDTab(k) {
    if (k === S.dtab) return;
    S.dtab = k; hideDTip();
    if (S.dash) { renderDash(); $('#dash').scrollTop = 0; }
  }
  // Policies tab: the org's return, cancel and adjustment policies (custom objects from org/policies) and which store uses
  // which. OM Service Console checks its actions against them; here they're only read. Read once, not with the period (Refresh
  // drops it). Each policy is reusable: a store's assignment names one of each kind, and the rest take the kind's default.
  S.policyBook = null; let policyBusy = false;
  function loadPolicies() {
    if (S.policyBook || policyBusy) return;
    policyBusy = true;
    (DEMO ? Promise.resolve(demoPolicies()) : j('/api/policies')).then((r) => { S.policyBook = { ok: true, data: r }; }, (e) => { S.policyBook = { ok: false, error: e.message || String(e) }; })
      .finally(() => { policyBusy = false; if (S.mode === 'dashboard' && S.dtab === 'policies' && S.dash) renderDash(); });
  }
  const POLICY_TYPES = [
    ['return', msg("dash-view.return_policies"), msg("dash-view.return_policy")],
    ['cancel', msg("dash-view.cancel_policies"), msg("dash-view.cancel_policy")],
    ['adjust', msg("dash-view.adjustment_policies"), msg("dash-view.adjustment_policy")],
  ];
  function policyRuleText(p) {
    if (p.kind === 'return') {
      if (p.days == null) return msg("dash-view.any_time");
      const days = { v0: num(p.days) };
      return p.from === 'order' ? msg("dash-view.return_within_days_of_order", days) : msg("dash-view.return_within_days_of_delivery", days);
    }
    if (p.kind === 'cancel') {
      return p.hours == null ? msg("dash-view.until_items_ship") : msg("dash-view.within_hours_of_the_order", { v0: num(p.hours) });
    }
    if (p.maxPercent != null && p.maxAmount != null) {
      return msg("dash-view.adjustment_percent_or_amount", { v0: p.maxPercent, v1: money(p.maxAmount, p.currency) });
    }
    if (p.maxPercent != null) return msg("dash-view.adjustment_percent", { v0: p.maxPercent });
    if (p.maxAmount != null) return msg("dash-view.adjustment_amount", { v0: money(p.maxAmount, p.currency) });
    return msg("dash-view.any_size");
  }
  function policyUnavailable(book, data) {
    const error = perr(book);
    if (!data) return error;
    const why = {
      hidden: `<b>${htmlMsg("dash-view.this_org_has_policies_but_you_can_t")}</b> ${htmlMsg("dash-view.om_service_console_refuses_the_returns_cancels_and")} <b>${htmlMsg("dash-view.om_policies_read")}</b> ${htmlMsg("dash-view.permission_set_ask_an_admin_for_it")}`,
      unknown: `${htmlMsg("dash-view.the_policy_objects_can_t_be_read_and")} <b>${htmlMsg("dash-view.om_policies_read")}</b>.`,
      none: `${htmlMsg("dash-view.deploy")} <b>org/policies</b> ${htmlMsg("dash-view.and_give_agents")} <b>${htmlMsg("dash-view.om_policies_read")}</b>${htmlMsg("dash-view.until_then_om_service_console_checks_no_policy")}`,
    };
    const unavailable = data.state === 'none' ? na(msg("dash-view.the_policy_objects")) : '';
    return error + unavailable + `<div class="note">${why[data.state] || why.none}</div>`;
  }
  function policyRow(p, stores) {
    const badge = p.isDefault ? ` <span class="pill"><s style="background:var(--signal-fill)"></s>${htmlMsg("dash-view.default_2")}</span>` : '';
    const enforcement = p.enforce === 'warn' ? msg("dash-view.warns") : msg("dash-view.blocks");
    const defaultScope = p.isDefault ? msg("dash-view.every_store_without_its_own") : '';
    const appliesTo = [defaultScope, ...stores].filter(Boolean).join(', ') || msg("dash-view.no_store_yet");
    return `<tr style="cursor:default" title="${esc(p.description || '')}"><td><b>${esc(p.name || p.id)}</b>${badge}</td><td>${esc(policyRuleText(p))}</td><td>${enforcement}</td><td class="muted">${esc(appliesTo)}</td></tr>`;
  }
  function policyKind([kind, title, object], book, assignments) {
    const list = book[kind];
    if (list == null) return { title, object, body: na(object), csv: null };
    if (!list.length) {
      const empty = `<div class="empty" style="padding:var(--sp-3) 0">${htmlMsg("dash-view.no_active_policy_nothing_is_checked")}</div>`;
      return { title, object, body: empty, csv: null };
    }
    // A default also covers the stores whose assignment leaves its kind blank.
    const policies = list.map((p) => ({
      policy: p,
      stores: assignments.filter((a) => a[kind] ? a[kind].slice(0, 15) === p.id.slice(0, 15) : p.isDefault).map((a) => a.store || a.storeId),
    }));
    const rows = policies.map(({ policy, stores }) => policyRow(policy, stores)).join('');
    const table = `<table class="score"><thead><tr><th>${htmlMsg("dash-view.policy")}</th><th>${htmlMsg("dash-view.rule")}</th><th>${htmlMsg("dash-view.when_broken")}</th><th>${htmlMsg("dash-view.applies_to")}</th></tr></thead><tbody>${rows}</tbody></table>`;
    const defaults = list.filter((p) => p.isDefault).length;
    let note = '';
    if (!defaults) note = `<div class="note">${htmlMsg("dash-view.no_default_a_store_without_an_assignment_has")}</div>`;
    if (defaults > 1) note = `<div class="note">${htmlMsg("dash-view.more_than_one_default_the_first_by_name")}</div>`;
    const csv = {
      cols: ['policy', 'rule', 'enforcement', 'default', 'stores'],
      rows: policies.map(({ policy: p, stores }) => [p.name, policyRuleText(p), p.enforce, p.isDefault, stores.join('; ')]),
    };
    return { title, object, body: table + note, csv };
  }
  function policyAssignmentName(book, kind, id) {
    if (!id) return 'default';
    return (book[kind] || []).find((p) => p.id.slice(0, 15) === id.slice(0, 15))?.name || msg("dash-view.inactive_or_deleted");
  }
  function policyAssignmentRow(book, assignment) {
    const cells = POLICY_TYPES.map(([kind]) => {
      const id = assignment[kind];
      const name = id ? esc(policyAssignmentName(book, kind, id)) : `<span class="muted">${htmlMsg("dash-view.default")}</span>`;
      return `<td>${name}</td>`;
    }).join('');
    return `<tr style="cursor:default"><td><b>${esc(assignment.store || assignment.storeId)}</b></td>${cells}</tr>`;
  }
  function policyAssignmentsPanel(book, assignments) {
    let body = `<div class="empty" style="padding:var(--sp-3) 0">${htmlMsg("dash-view.no_store_has_its_own_policies_every_store")}</div>`;
    let csv = null;
    if (assignments.length) {
      const rows = assignments.map((assignment) => policyAssignmentRow(book, assignment)).join('');
      body = `<table class="score"><thead><tr><th>${htmlMsg("dash-view.store")}</th><th>${htmlMsg("dash-view.return")}</th><th>${htmlMsg("dash-view.cancel")}</th><th>${htmlMsg("dash-view.adjustment")}</th></tr></thead><tbody>${rows}</tbody></table>`;
      csv = {
        cols: ['store', 'return', 'cancel', 'adjustment'],
        rows: assignments.map((a) => [a.store, ...POLICY_TYPES.map(([kind]) => policyAssignmentName(book, kind, a[kind]))]),
      };
    }
    const note = `<div class="note">${htmlMsg("dash-view.a_kind_left_blank_or_a_store_not")}</div>`;
    return panel('pPolAssign', msg("dash-view.store_assignments"), msg("dash-view.store_policy_assignment"), body + note, csv, 'span3', AGENT);
  }
  function policiesView() {
    loadPolicies();
    const sect = `<div class="sect">${htmlMsg("dash-view.policies")} <span>${htmlMsg("dash-view.returns_cancellations_adjustments_store_assignments")}</span></div>`;
    if (!S.policyBook) return sect + panel('pPolicy', msg("dash-view.policies"), 'org/policies', `<div class="empty" style="padding:var(--sp-3) 0">${htmlMsg("dash-view.reading_the_policies")}</div>`, null, 'span3');
    const book = dp(S.policyBook);
    if (!book?.available) return sect + panel('pPolicy', msg("dash-view.policies"), 'org/policies', policyUnavailable(S.policyBook, book), null, 'span3');
    const assignments = book.assignments || [];
    const [returns, cancels, adjustments] = POLICY_TYPES.map((kind) => policyKind(kind, book, assignments));
    return sect +
      panel('pPolReturn', returns.title, returns.object, returns.body, returns.csv, 'span3', AGENT) +
      panel('pPolCancel', cancels.title, cancels.object, cancels.body, cancels.csv, 'span3', AGENT) +
      panel('pPolAdjust', adjustments.title, adjustments.object, adjustments.body, adjustments.csv, 'span3', AGENT) +
      policyAssignmentsPanel(book, assignments);
  }

  // Customers tab: who ordered in the period, the accounts worth the most, and the ones that return the most.
  function customersView(d) {
    const cu = dp(d.customers), H = (s) => `<h3 class="dh">${s}</h3>`;
    const sect = `<div class="sect">${htmlMsg("dash-view.customers")} <span>${htmlMsg("dash-view.ordersummary_returnorder_account")}</span></div>`;
    if (!cu) return sect + panel('pCust', msg("dash-view.customers"), "OrderSummary.AccountId", perrD(d.customers) || na('OrderSummary'), null, 'span3');
    const n = cu.count.cur, spend = cu.spend.cur, top10 = cu.bySpend.reduce((s, r) => s + r.spend, 0);
    const summary = stats([
      [msg("dash-view.customers"), num(n), mdelta(n, cu.count.prev) || msg("dash-view.ordered_in_period")],
      [msg("dash-view.new_2"), cu.fresh == null ? '—' : num(cu.fresh), cu.fresh == null ? msg("dash-view.no_earlier_period") : n ? msg("dash-view.first_order_ever", { v0: pct(cu.fresh / n) }) : ''],
      [msg("dash-view.repeat"), num(cu.repeat), n ? `${pct(cu.repeat / n)} ordered 2+ times` : ''],
      [msg("dash-view.spend_per_customer"), money(n ? spend / n : null), mdelta(n ? spend / n : null, cu.count.prev ? cu.spend.prev / cu.count.prev : null)],
      [msg("dash-view.orders_per_customer"), n ? (cu.orders / n).toFixed(1) : '—', `${num(cu.orders)} orders`],
      [msg("dash-view.top_10_share"), spend ? pct(top10 / spend) : '—', `${money(top10)} of ${money(spend)}`]]);
    const kind = cu.kind?.length ? `<div class="two"><div>${H(msg("dash-view.customer_type_accounts"))}${hbars(cu.kind, { color: 'var(--d6)', unit: 'Customers' })}</div><div>${H(msg("dash-view.customer_type_spend"))}${hbars(cu.kind.map((r) => ({ ...r, n: r.v })), { color: 'var(--d3)', fmt: money, unit: 'Spend' })}</div></div>` : '';
    const table = (list, cols) => {
      if (!list.length) return `<div class="empty" style="padding:var(--sp-3) 0">${htmlMsg("dash-view.no_orders_with_an_account_in_this_period")}</div>`;
      const headings = cols.map(([h]) => `<th class="num">${h}</th>`).join('');
      const rows = list.map((r, i) => {
        const cells = cols.map(([, format]) => `<td class="num">${format(r)}</td>`).join('');
        return `<tr data-acct="${esc(r.id)}" tabindex="0" title="${htmlMsg("dash-view.open_2", { v1: r.name })}"><td>${i + 1}</td><td><b class="record-link">${esc(r.name)}</b></td>${cells}</tr>`;
      }).join('');
      return `<table class="score acctrank"><thead><tr><th></th><th>Account</th>${headings}</tr></thead><tbody>${rows}</tbody></table>`;
    };
    const rate = (r) => r.spend ? pct1(r.returned / r.spend) : r.returned ? '—' : '0%';
    const rets = (r) => r.returns ? `${num(r.returns)} <span class="muted">· ${money(r.returned)}</span>` : `<span class="muted">${htmlMsg("dash-view.none")}</span>`;
    const shop = [[msg("dash-view.orders"), (r) => num(r.orders)], [msg("dash-view.spend"), (r) => money(r.spend)], [msg("dash-view.share"), (r) => spend ? pct1(r.spend / spend) : '—'], [msg("dash-view.returns"), rets], [msg("dash-view.return_rate"), rate]];
    const ret = [[msg("dash-view.returns"), (r) => `<b>${num(r.returns)}</b>`], [msg("dash-view.returned"), (r) => money(r.returned)], [msg("dash-view.orders"), (r) => num(r.orders)], [msg("dash-view.spend"), (r) => money(r.spend)], [msg("dash-view.return_rate"), rate]];
    const csv = (list) => ({ cols: ['rank', 'account_id', 'account', 'orders', 'spend', 'returns', 'returned'], rows: list.map((r, i) => [i + 1, r.id, r.name, r.orders, r.spend, r.returns, r.returned]) });
    return sect +
      panel('pCust', msg("dash-view.customer_base"), "OrderSummary.AccountId \u00b7 not canceled", perrD(d.customers) + summary + kind +
        `<div class="note">${htmlMsg("dash-view.a_customer_is_an_account_with_at_least", { v0: cu.capped ? msg("dash-view.counts_stop_at_2_000_accounts") : '' })}</div>`,
        { cols: ['metric', 'value'], rows: [['customers', n], ['new', cu.fresh], ['repeat', cu.repeat], ['spend', spend], ['orders', cu.orders], ...(cu.kind || []).map((r) => [r.key, r.n])] }, 'span3') +
      panel('pTopSpend', msg("dash-view.top_accounts_by_spend"), msg("dash-view.sum_ordersummary_grandtotalamount"), table(cu.bySpend, shop), csv(cu.bySpend)) +
      panel('pTopOrders', msg("dash-view.most_frequent_shoppers"), msg("dash-view.count_ordersummary_by_accountid"), table(cu.byOrders, shop), csv(cu.byOrders)) +
      panel('pTopRet', msg("dash-view.top_returners"), msg("dash-view.count_returnorder_by_accountid"), cu.objects.ReturnOrder ? table(cu.returners, ret) +
        `<div class="note">${htmlMsg("dash-view.returns_and_orders_both_fall_in_the_period")}</div>` : na("ReturnOrder.AccountId"), csv(cu.returners), 'span3');
  }
  // Products tab: what sold, what earned, what gets cancelled or returned, and what's waiting to ship. No customer data.
  // A row with a product Id opens that product on the console's inventory map (the product search view).
  const productEmpty = (s) => `<div class="empty" style="padding:var(--sp-3) 0">${s}</div>`;
  const productAttrs = (r) => r.id ? ` data-prod="${esc(r.id)}" data-pname="${esc(r.key)}" tabindex="0" title="${htmlMsg("extra.showInventory", { name: r.key })}"` : ' style="cursor:default"';
  const productRateCell = (a, b) => (a == null ? '<span class="muted">—</span>' : `${num(a)} <small class="muted">${pct1(ratio(a, b))}</small>`);
  function productSummary(T, tc, tp) {
    if (!T) return na('OrderItemSummary');
    return stats([
      [msg("dash-view.products_sold"), num(tc.n), mdelta(tc.n, tp?.n) || msg("dash-view.with_a_line_in_the_period")],
      [msg("dash-view.units_ordered"), num(tc.qo), mdelta(tc.qo, tp?.qo)],
      [msg("dash-view.product_revenue"), money(tc.amt), mdelta(tc.amt, tp?.amt)],
      [msg("dash-view.units_per_product"), tc.n ? (tc.qo / tc.n).toFixed(1) : '—', ''],
      [msg("dash-view.cancel_rate"), pct1(ratio(tc.qc, tc.qo)), mdelta(ratio(tc.qc, tc.qo), tp && ratio(tp.qc, tp.qo))],
      [msg("dash-view.return_rate"), pct1(ratio(tc.qr, tc.qo)), mdelta(ratio(tc.qr, tc.qo), tp && ratio(tp.qr, tp.qo))]]) +
      `<div class="note">${htmlMsg("dash-view.product_lines_typecode_product_on_orders_placed_in")}</div>`;
  }
  function productRankRow(r, i, units, revenue) {
    const amount = revenue ? `<td class="num">${money(r.amt)}</td>` : '';
    return `<tr${productAttrs(r)}><td>${i + 1}</td><td><b class="record-link">${esc(r.key)}</b></td><td class="num"><b>${num(r.qo)}</b></td><td class="num">${units ? pct1(r.qo / units) : '—'}</td>${amount}<td class="num">${productRateCell(r.qc, r.qo)}</td><td class="num">${productRateCell(r.qr, r.qo)}</td></tr>`;
  }
  function productRank(top, ordered) {
    if (!top) return na('OrderItemSummary');
    if (!top.top.length) return productEmpty(msg("dash-view.no_product_lines_in_this_period"));
    const units = ordered || top.top.reduce((sum, r) => sum + r.qo, 0);
    const revenue = top.revenue ? `<th class="num">${htmlMsg("dash-view.revenue")}</th>` : '';
    const rows = top.top.map((r, i) => productRankRow(r, i, units, top.revenue)).join('');
    return `<table class="score acctrank"><thead><tr><th></th><th>${htmlMsg("dash-view.product")}</th><th class="num">${htmlMsg("dash-view.units")}</th><th class="num">${htmlMsg("dash-view.share")}</th>${revenue}<th class="num">Cancelled</th><th class="num">${htmlMsg("dash-view.returned")}</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="note">${htmlMsg("dash-view.top_10_of_products_by_units_ordered", { v2: num(top.products), v3: top.capped ? '+' : '', v4: top.top.some((r) => r.id) ? msg("dash-view.click_a_product_to_see_its_inventory_on") : '' })}</div>`;
  }
  function productRates(top, k, label) {
    if (!top) return na('OrderItemSummary');
    const list = top[k];
    if (!list) return na('OrderItemSummary.Quantity' + englishText(label));
    return hbars(list.map((r) => ({ key: r.key, n: r.n, s: `${num(r.units)} / ${num(r.ordered)}`, tip: `<div class='r'><span>${htmlMsg("dash-view.units_2", { v0: label.toLowerCase() })}</span><span>${num(r.units)}</span></div><div class='r'><span>${htmlMsg("dash-view.units_ordered")}</span><span>${num(r.ordered)}</span></div>` })),
      { color: k === 'cancelRate' ? 'var(--red-fill)' : 'var(--amber-fill)', fmt: pct1, unit: `${label} rate`, share: false }) +
      `<div class="note">${htmlMsg("dash-view.units_units_ordered_for_products_with_at_least", { v0: label.toLowerCase(), v1: num(top.floor) })}</div>`;
  }
  function productRevenue(rev, top) {
    if (rev) return hbars(rev.map((r) => ({ key: r.key, n: r.amt, s: `${num(r.qo)} units` })), { color: 'var(--green-fill)', fmt: money, unit: 'Revenue', share: false });
    if (top && !top.revenue) return na("OrderItemSummary.TotalLineAmount");
    return na('OrderItemSummary');
  }
  function productFamily(fam) {
    if (!fam) return na("Product2.Family");
    const bars = hbars(fam.map((r) => ({
      key: r.key, n: r.qo, s: money(r.amt),
      tip: r.products != null ? `<div class='r'><span>${htmlMsg("dash-view.products")}</span><span>${num(r.products)}</span></div>` : '',
    })), { unit: 'Units ordered', share: false });
    const note = fam.some((r) => r.key === '(no family)') ? `<div class="note">${htmlMsg("dash-view.products_without_a_family_are_grouped_as_no")}</div>` : '';
    return bars + note;
  }
  function productDemandTable(dem) {
    if (!dem.list.length) return productEmpty(msg("dash-view.no_open_fulfillment_demand"));
    const rows = dem.list.map((r, i) =>
      `<tr${productAttrs(r)}><td>${i + 1}</td><td><b class="record-link">${esc(r.key)}</b></td><td class="num"><b>${num(r.n)}</b></td><td class="num">${dem.units ? pct1(r.n / dem.units) : '—'}</td><td class="num">${num(r.fos)}</td></tr>`).join('');
    return `<table class="score acctrank"><thead><tr><th></th><th>${htmlMsg("dash-view.product")}</th><th class="num">${htmlMsg("dash-view.units_open")}</th><th class="num">${htmlMsg("dash-view.share")}</th><th class="num">${htmlMsg("dash-view.fulfillment_orders")}</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  function productDemand(dem) {
    if (!dem) return na('FulfillmentOrderLineItem');
    const summary = stats([
      [msg("dash-view.units_open"), num(dem.units), msg("dash-view.on_open_fulfillment_orders")],
      [msg("dash-view.products"), num(dem.products), msg("dash-view.with_open_demand")],
      [msg("dash-view.fulfillment_orders"), num(dem.fos), msg("dash-view.open_with_product_lines")],
    ]);
    return summary + productDemandTable(dem) + `<div class="note">${htmlMsg("dash-view.a_snapshot_of_fulfillment_orders_open_now_not")}</div>`;
  }
  function productsView(d) {
    const sect = `<div class="sect">${htmlMsg("dash-view.products")} <span>${htmlMsg("dash-view.orderitemsummary_product2_fulfillmentorderlineitem")}</span></div>`;
    const T = dp(d.prodTotals), tc = T?.cur || {}, tp = T?.prev, top = dp(d.prodTop), rev = dp(d.prodRevenue), fam = dp(d.prodFamily), dem = dp(d.prodDemand);
    const rows = (list, f) => (list || []).map(f);
    return sect +
      panel('pProdSum', msg("dash-view.product_performance"), msg("dash-view.orderitemsummary_products"), perrD(d.prodTotals) + productSummary(T, tc, tp), T && { cols: ['metric', 'current', 'prior'], rows: ['n', 'qo', 'amt', 'qc', 'qr'].map((k) => [k, tc[k], tp?.[k]]) }, 'span3', AGENT) +
      panel('pProdTop', msg("dash-view.top_products"), "OrderItemSummary.Product2 \u00b7 units", perrD(d.prodTop) + productRank(top, tc.qo), top && { cols: ['product_id', 'product', 'units', 'revenue', 'cancelled', 'returned'], rows: rows(top.top, (r) => [r.id, r.key, r.qo, r.amt, r.qc, r.qr]) }, 'span2', AGENT) +
      panel('pProdRev', msg("dash-view.top_products_by_revenue"), "OrderItemSummary.Product2 \u00b7 line amount", perrD(d.prodRevenue) + productRevenue(rev, top), rev && { cols: ['product_id', 'product', 'revenue', 'units'], rows: rows(rev, (r) => [r.id, r.key, r.amt, r.qo]) }, '', AGENT) +
      panel('pProdCancel', msg("dash-view.highest_cancel_rate"), "OrderItemSummary.QuantityCanceled", perrD(d.prodTop) + productRates(top, "cancelRate", 'Canceled'), top?.cancelRate && { cols: ['product', 'cancelled', 'ordered', 'rate'], rows: rows(top.cancelRate, (r) => [r.key, r.units, r.ordered, r.n]) }, '', AGENT) +
      panel('pProdReturn', msg("dash-view.highest_return_rate"), "OrderItemSummary.QuantityReturned", perrD(d.prodTop) + productRates(top, "returnRate", msg("dash-view.returned")), top?.returnRate && { cols: ['product', 'returned', 'ordered', 'rate'], rows: rows(top.returnRate, (r) => [r.key, r.units, r.ordered, r.n]) }, '', AGENT) +
      panel('pProdFamily', msg("dash-view.product_family_mix"), "Product2.Family \u00b7 units", perrD(d.prodFamily) + productFamily(fam), fam && { cols: ['family', 'products', 'units', 'revenue'], rows: rows(fam, (r) => [r.key, r.products, r.qo, r.amt]) }, '', AGENT) +
      panel('pProdDemand', msg("dash-view.open_fulfillment_demand"), msg("dash-view.fulfillmentorderlineitem_open_now"), perrD(d.prodDemand) + productDemand(dem), dem && { cols: ['product_id', 'product', 'units_open', 'fulfillment_orders'], rows: rows(dem.list, (r) => [r.id, r.key, r.n, r.fos]) }, 'span3', AGENT);
  }
  // Open a product from the dashboard in the console's product search view: the inventory map layer, scoped to that product.
  function openProduct(id, name) {
    if (!SF_ID.test(id || '')) return;
    const p = (DEMO && DEMO_PRODUCTS.find((x) => x.Id === id)) || { Id: id, Name: name };
    S.focusKey = null; S.layer = 'inventory'; S.prod = { p, inv: null }; $('#pq').value = p.Name;
    setMode('console');
  }
  function downloadCsv(id) {
    const { cols, rows: r } = csvStore[id];
    const blob = new Blob([csvText([cols, ...r])], { type: 'text/csv' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `om-${id.slice(1).toLowerCase()}-${S.dash.period}.csv` });
    a.click(); URL.revokeObjectURL(a.href);
  }
  function openDataMap() {
    const seen = new Set(), list = (S.dash?.sources || []).filter((x) => !seen.has(x.soql) && seen.add(x.soql));
    $('#modal').innerHTML = `<div class="mh"><b>${htmlMsg("dash-view.data_map")}</b><span class="muted">${htmlMsg("dash-view.every_query_behind_run_live_against_nothing_on", { v0: PERIOD_LABEL[S.dash.period].toLowerCase(), v1: $('#orgName').textContent, v2: DEMO ? msg("dash-view.except_in_sample_data_mode") : '' })}</span><button id="closeModal" style="margin-left:auto" aria-label="${htmlMsg("dash-view.close")}">✕</button></div>
    <div class="mb"><table><thead><tr><th>${htmlMsg("dash-view.panel")}</th><th>${htmlMsg("dash-view.object")}</th><th>${htmlMsg("dash-view.soql")}</th></tr></thead><tbody>${list.map((x) => `<tr style="cursor:default"><td>${esc(x.panel)}</td><td class="muted">${esc(x.object)}</td><td><code>${esc(x.soql)}</code></td></tr>`).join('') || `<tr><td colspan="3" class="muted">${htmlMsg("dash-view.no_queries_recorded_sample_data")}</td></tr>`}</tbody></table></div>`;
    $('#modal').classList.remove('hide'); $('#scrim').classList.remove('hide'); enterLayer($('#modal'));
    $('#closeModal').onclick = closeModal;
  }
  $('#dataMapBtn').onclick = openDataMap;
  // One tooltip for every dashboard mark (bars, columns): content lives on the mark's data-tip.
  $('#dash').addEventListener('mousemove', (e) => { const m = e.target.closest('.currency-info') ? null : e.target.closest('[data-tip]'); if (m) showDTip(m, e); else hideDTip(); });
  $('#dash').addEventListener('mouseleave', hideDTip);
  function showDTip(m, e = tipAt(m)) {
    const t = $('#dtip'); t.innerHTML = m.dataset.tip; t.classList.remove('hide');
    const tw = t.offsetWidth, th = t.offsetHeight;
    t.style.left = `${e.clientX + 16 + tw > innerWidth ? e.clientX - tw - 12 : e.clientX + 16}px`; t.style.top = `${Math.min(e.clientY - 10, innerHeight - th - 8)}px`;
  }
  function hideDTip() { $('#dtip').classList.add('hide'); $('#dash .hit.at')?.classList.remove('at'); }
  // Keyboard: a focused mark shows its tooltip; a column chart starts at its latest column, and the arrow keys walk the rest,
  // read out through #dlive.
  function chartAt(svg, i) {
    const hits = svg.querySelectorAll('.hit'), h = hits[Math.max(0, Math.min(hits.length - 1, i))]; if (!h) return;
    hideDTip(); svg.dataset.at = [...hits].indexOf(h); h.classList.add('at'); showDTip(h); $('#dlive').textContent = h.dataset.say;
  }
  $('#dash').addEventListener('focusin', (e) => {
    if (e.target.matches('svg.chart')) chartAt(e.target, e.target.dataset.at ?? Infinity);
    else if (e.target.dataset.tip) showDTip(e.target);
  });
  $('#dash').addEventListener('focusout', hideDTip);
  $('#dash').addEventListener('keydown', (e) => {
    const svg = e.target.closest?.('svg.chart'); if (!svg) return;
    const i = +(svg.dataset.at ?? 0), to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: Infinity }[e.key];
    if (to !== undefined) { e.preventDefault(); chartAt(svg, to); }
  });
  let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (S.mode === 'dashboard' && S.dash) renderDash(); }, 150); });
  addEventListener('omc:themechange', () => { if (S.mode === 'dashboard' && S.dash) renderDash(); });

  return { dp, renderDash, setDTab, hideDTip };
}
