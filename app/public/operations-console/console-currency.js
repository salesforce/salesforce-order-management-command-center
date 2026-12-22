/* Copyright (c) 2026, Salesforce, Inc. SPDX-License-Identifier: Apache-2.0 */
import { msg, htmlMsg, locale, richMsg, trustedHtml, displayText } from './console-i18n.js';

import { formatMoney } from '../shared/currency.js';
import { esc, pct } from './console-kit.js';
import { csvStore } from './console-panels.js';
import { hbars } from './console-charts.js';

export function currencyValues(result, field = 'value', context = {}) {
  if (!result || result.status !== 'complete') return msg("currency.currency_unavailable");
  return result.groups.length ? result.groups.map((g) => formatMoney(g[field], g.currency, { mode: context?.mode, locale: locale() })).join(' · ') : '—';
}
export function currencyValueHtml(result, field = 'value', context = {}, key = 'amount') {
  return result?.status === 'complete' && result.groups.length
    ? result.groups.map((g) => `<div>${esc(formatMoney(g[field], g.currency, { mode: context?.mode, locale: locale() }))}${g[field] == null ? '' : conversionHint({ ...result, converted: result.currentConverted ?? result.converted }, key + ':' + field + ':' + g.currency)}</div>`).join('')
    : esc(currencyValues(result, field, context));
}
export function conversionHint(report, key = 'currency') {
  if (report?.status !== 'complete' || !report.converted) return '';
  const currency = report.reportingCurrency || report.groups?.[0]?.currency || report.sections?.[0]?.currency;
  const label = msg("currency.converted_to_corporate_currency", { v0: currency });
  const message = msg("currency.explanation", { label });
  return `<button type="button" class="linkbtn currency-info currency-conversion" data-currency-info-key="${esc(key)}" data-conversion-message="${esc(message)}" aria-label="${esc(label)}" aria-describedby="currencyConversionTip"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v1"/></svg></button>`;
}
const hintDocuments = new WeakMap();
// A size token's value in px: the tokens are rem now, so a bare parseFloat would read 0.5rem as 0.5px.
export function tokenPx(text, rootPx = 16) {
  const n = parseFloat(text);
  return Number.isFinite(n) ? (/rem\s*$/.test(text) ? n * rootPx : n) : 0;
}
function currencyHintController(tooltip) {
  let active = null, dismissed = null;
  const hide = () => { tooltip.classList.add('hide'); active = null; };
  function show(button) {
    if (button === dismissed) return;
    active = button;
    const host = document.fullscreenElement || document.body;
    if (tooltip.parentNode !== host) host.append(tooltip);
    tooltip.textContent = button.dataset.conversionMessage;
    tooltip.classList.remove('hide');
    const rect = button.getBoundingClientRect(), box = tooltip.getBoundingClientRect();
    const root = getComputedStyle(document.documentElement), gap = tokenPx(root.getPropertyValue('--sp-4'), parseFloat(root.fontSize));
    tooltip.style.left = `${Math.max(gap, Math.min(rect.left, innerWidth - box.width - gap))}px`;
    const top = rect.bottom + box.height > innerHeight - gap ? rect.top - box.height : rect.bottom;
    tooltip.style.top = `${Math.max(gap, top)}px`;
  }
  function enter(event) {
    const button = event.target.closest?.('.currency-info');
    if (button) show(button);
  }
  function focusIn(event) { dismissed = null; enter(event); }
  function move() {
    if (active === document.activeElement && active?.isConnected) show(active);
    else hide();
  }
  function leave(event) {
    const button = event.target.closest?.('.currency-info');
    if (button?.contains(event.relatedTarget)) return;
    if (tooltip.contains(event.relatedTarget) || active?.contains(event.relatedTarget)) return;
    dismissed = null;
    if (document.activeElement !== active) hide();
  }
  function focusOut(event) {
    if (!event.target.closest?.('.currency-info')) return;
    dismissed = null;
    hide();
  }
  function keydown(event) {
    if (event.key !== 'Escape' || !active) return;
    event.preventDefault();
    event.stopPropagation();
    dismissed = active;
    hide();
  }
  function click(event) {
    if (event.target.closest?.('.currency-info')) enter(event);
    else if (!tooltip.contains(event.target)) hide();
  }
  return { enter, leave, focusIn, focusOut, keydown, click, move, hide };
}
export function bindCurrencyHints() {
  const current = hintDocuments.get(document);
  if (current) { current.hide(); return; }
  const tooltip = document.createElement('div');
  tooltip.id = "currencyConversionTip";
  tooltip.className = "tip currency-tooltip hide";
  tooltip.setAttribute('role', 'tooltip');
  document.body.append(tooltip);
  const controller = currencyHintController(tooltip);
  hintDocuments.set(document, controller);
  document.addEventListener('mouseover', controller.enter);
  document.addEventListener('mouseout', controller.leave);
  document.addEventListener('focusin', controller.focusIn);
  document.addEventListener('focusout', controller.focusOut);
  document.addEventListener('keydown', controller.keydown, true);
  document.addEventListener('click', controller.click);
  document.addEventListener('scroll', controller.move, true);
  window.addEventListener('resize', controller.move);
}
export function currencyBreakdown(report, field = 'value', context = {}) {
  if (!report?.original) return '';
  const original = report.original.sections ? currencyTable(report.original, context) : currencyValueHtml(report.original, field, context);
  return `<details class="note currency-breakdown"><summary>${htmlMsg("currency.view_by_currency")}</summary>${original}</details>`;
}
export function currencyComparison(result, field = 'value', context = {}) {
  return (result?.groups || [])
    .map((g) => {
      const prior = result.previous?.find((r) => r.currency === g.currency);
      if (g[field] == null || !prior || prior[field] == null || !Number(prior[field]))
        return `${g.currency}: ${displayText('No comparison available')}`;
      const change = (Number(g[field]) - Number(prior[field])) / Math.abs(Number(prior[field]));
      return `${g.currency}: ${pct(Math.round(change * 100) / 100 || 0)} (${formatMoney(prior[field], g.currency, { mode: context?.mode, locale: locale() })})`;
    })
    .join(' · ');
}
export function currencyComparisonHtml(result, field = 'value', context = {}, key = 'comparison') {
  const lines = currencyComparison(result, field, context).split(' · ');
  return (result?.groups || []).map((group, index) => {
    const prior = result.previous?.find((row) => row.currency === group.currency);
    const visible = group[field] != null && prior?.[field] != null && Number(prior[field]);
    const hint = visible && result.previousConverted
      ? conversionHint({ ...result, converted: true }, key + ':' + field + ':prior:' + group.currency)
      : '';
    return `<div>${esc(lines[index])}${hint}</div>`;
  }).join('');
}
// Native buttons expose each record action without changing the table semantics.
// Only known report descriptors are localized; product/account names and CSV values stay raw.
export function reportCellText(value, column, paymentStage = false) {
  if (value == null) return '—';
  if (paymentStage && column.key === 'name') return displayText(value);
  if (typeof value === 'number') return new Intl.NumberFormat(locale(), { maximumFractionDigits: 20 }).format(value);
  if (['rate', 'discountRate', 'comparison'].includes(column.key)) {
    const match = String(value).match(/^(-?[\d.]+)%(?: of (authorized|captured))?$/);
    if (match) {
      const digits = (match[1].split('.')[1] || '').length;
      const pct = new Intl.NumberFormat(locale(), { style: 'percent', useGrouping: false, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Number(match[1]) / 100);
      return match[2] ? msg(match[2] === 'authorized' ? 'report.percentAuthorized' : 'report.percentCaptured', { pct }) : pct;
    }
    return displayText(value);
  }
  return value;
}
function currencyCell(row, column, currency, context, paymentStage) {
  const text = esc(column.money ? formatMoney(row[column.key], currency, { mode: context?.mode, locale: locale() }) : reportCellText(row[column.key], column, paymentStage));
  const action =
    column.key === 'name' && row.productId
      ? `data-prod="${esc(row.productId)}" data-pname="${esc(row.name)}"`
      : column.key === 'name' && row.accountId
        ? `data-acct="${esc(row.accountId)}"`
        : column.key === 'order' && row.orderId
          ? `data-order="${esc(row.orderId)}"`
          : '';
  return action
    ? `<button type="button" class="linkbtn" ${action} aria-label="${htmlMsg("currency.open", { v1: row.name || row.order || 'record' })}">${text}</button>`
    : text;
}
function showCurrencyColumn(report) {
  return !report.original && !report.reportingCurrency;
}
function currencyRow(row, section, context, report, index) {
  const cells = section.columns.map((column) => {
    const hint = column.money && row[column.key] != null
      ? conversionHint({ ...report, converted: row.convertedFields?.[column.key] ?? report.converted }, 'table:' + section.currency + ':' + index + ':' + column.key)
      : '';
    return `<td>${currencyCell(row, column, section.currency, context, section.columns.some((c) => c.key === 'name' && c.label === 'Stage'))}${hint}</td>`;
  }).join('');
  const currency = showCurrencyColumn(report) ? `<td>${esc(section.currency || '—')}</td>` : '';
  return `<tr>${currency}${cells}</tr>`;
}
function currencyBalance(section, context, report) {
  if (section.totalBalance == null) return '';
  const value = formatMoney(section.totalBalance, section.currency, { mode: context?.mode, locale: locale() });
  return `<div class="note">${richMsg("currency.open_balance_orders", { v0: value, v1: trustedHtml(conversionHint({ ...report, converted: section.balanceConverted ?? report.converted }, 'balance:' + section.currency)), v2: section.orders })}</div>`;
}
function currencySection(sections, context, report) {
  const headers = sections[0].columns.map((column) => `<th>${esc(displayText(column.label))}</th>`).join('');
  const rows = sections.map((section) => section.rows.map((row, index) => currencyRow(row, section, context, report, index)).join('')).join('');
  const balances = sections.map((section) => currencyBalance(section, context, report)).join('');
  const currency = showCurrencyColumn(report) ? `<th>${htmlMsg("currency.currency")}</th>` : '';
  return `${balances}<table class="score"><thead><tr>${currency}${headers}</tr></thead><tbody>${rows}</tbody></table>`;
}
function currencyTables(report, context) {
  const groups = new Map();
  for (const section of report.sections) {
    const key = JSON.stringify(section.columns);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(section);
  }
  return [...groups.values()].map((sections) => currencySection(sections, context, report)).join('');
}
export function currencyTable(report, context) {
  if (!report || report.status !== 'complete')
    return `<div class="perr" role="status">${esc(report?.error || msg("currency.currency_unavailable"))}</div>`;
  const missing = report.sections.some((s) =>
    s.rows.some((r) => s.columns.some((c) => c.money && c.key !== 'prior' && r[c.key] == null)),
  );
  const missingMessage = report.monetaryUnavailable
    ? msg("currency.currency_conversion_unavailable_order_counts_remain_available_monetary")
    : msg("currency.some_monetary_fields_are_unavailable_their_totals_and");
  const warning =
    (missing
      ? `<div class="note" role="status">${missingMessage}</div>`
      : '') +
    (report.excludedCount
      ? `<div class="note" role="status">${htmlMsg("currency.records_excluded_currency_unavailable", { v0: report.excludedCount })}</div>`
      : '');
  const sections = report.sections.length
    ? currencyTables(report, context)
    : `<div class="empty">${htmlMsg("currency.no_monetary_records_found")}</div>`;
  return warning + sections + currencyBreakdown(report, 'value', context);
}
export function currencyCsv(report) {
  if (report?.status !== 'complete' || !report.sections.length) return null;
  if (
    report.sections.some((s) =>
      s.rows.some((r) => s.columns.some((c) => c.money && c.key !== 'prior' && r[c.key] == null)),
    )
  )
    return null;
  const columns = report.sections[0].columns;
  const basis = report.converted
    ? `Converted to ${report.reportingCurrency || report.sections[0].currency}; corporate currency; current Salesforce exchange rates`
    : 'Original amounts; no currency conversion';
  return {
    cols: ['currency', ...columns.map((c) => c.key), ...(report.original ? ['conversion_basis'] : [])],
    rows: report.sections.flatMap((s) =>
      s.rows.map((r) => [s.currency, ...columns.map((c) => r[c.key] ?? null), ...(report.original ? [basis] : [])]),
    ),
  };
}
function registerOriginalCsv(id, report, body) {
  const originalCsv = currencyCsv(report);
  const originalId = id + 'Original';
  delete csvStore[originalId];
  if (originalCsv) {
    csvStore[originalId] = originalCsv;
    const download = document.createElement('button');
    download.type = 'button';
    download.className = 'linkbtn';
    download.dataset.csv = originalId;
    download.textContent = msg("currency.csv_original_currencies");
    body.querySelector('.currency-breakdown')?.append(download);
  }
}
export function applyDashboardCurrency(d) {
  bindCurrencyHints();
  const context = d.currency;
  const cards = document.querySelectorAll('#dTiles > .kpi');
  for (const i of [1, 2, 4]) cards[i]?.querySelector('.v')?.classList.add('currency-values');
  const report = d.currencyMoney;
  if (!report) {
    if (d.currency?.mode === 'single')
      for (const id of [
        'pBasket',
        'pCust',
        'pTopSpend',
        'pTopOrders',
        'pTopRet',
        'pProdSum',
        'pProdTop',
        'pProdRev',
        'pProdFamily',
        'pMoney',
        'pUnpaid',
        'pUnrefunded',
        'pRetOut',
        'pPolAdjust',
      ]) {
        const csv = csvStore[id];
        if (csv && !csv.cols.includes('currency'))
          csvStore[id] = {
            cols: [...csv.cols, 'currency'],
            rows: csv.rows.map((r) => [...r, d.currency.defaultCurrency]),
          };
      }
    return;
  }
  for (const [i, key, field] of [
    [1, 'orders', 'value'],
    [2, 'orders', "averageOrderValue"],
    [4, 'refunds', 'value'],
  ]) {
    const r = report.tiles[key],
      card = cards[i];
    if (!card) continue;
    card.querySelector('.v').innerHTML = currencyValueHtml(r, field, context, key);
    card.querySelector('.d').innerHTML = currencyComparisonHtml(r, field, context, key);
    card.querySelector('.d').classList.add('currency-values');
    card.querySelector('.s').insertAdjacentHTML('beforeend', currencyBreakdown(r, field, context));
    if (r?.status !== 'complete') card.querySelector('.s').textContent = r?.error || msg("currency.currency_unavailable");
    else if (r.excludedCount)
      card.querySelector('.s').textContent =
        msg("currency.records_excluded_currency_or_amount_unavailable", { v0: r.excludedCount });
  }
  if (cards[3]) {
    cards[3].querySelector('.s').innerHTML = currencyValueHtml(report.tiles.returns, 'value', context, 'returns');
    cards[3].querySelector('.s').classList.add('currency-values');
    cards[3].querySelector('.s').insertAdjacentHTML('beforeend', currencyBreakdown(report.tiles.returns, 'value', context));
  }
  for (const [id, r] of Object.entries(report.panels)) {
    const body = document.getElementById(id);
    if (!body) continue;
    const keep = [];
    if (
      ['pBasket', 'pCancel', 'pCust', 'pProdSum', 'pRetOut', 'pMoney', 'pUnpaid', 'pUnrefunded'].includes(id)
    ) {
      const remove = new Set([
        msg("currency.avg_unit_price"),
        msg("currency.discount_rate"),
        msg("currency.cancelled_value"),
        msg("currency.spend_per_customer"),
        msg("currency.top_10_share"),
        msg("currency.product_revenue"),
        msg("currency.refunded"),
        msg("currency.capture_rate"),
        msg("currency.refund_rate"),
        msg("currency.open_invoice_balance"),
        msg("currency.not_paid"),
        msg("currency.refund_owed"),
      ]);
      const mini = body.querySelector('.mini');
      if (mini) {
        for (const item of [...mini.children])
          if (remove.has(item.querySelector('span')?.textContent)) item.remove();
        keep.push(mini);
      }
      if (id === 'pBasket') {
        const units = body.querySelector('.hbars');
        if (units) keep.push(units);
      }
      if (id === 'pCancel') {
        const reasons = body.querySelector('.two > div');
        if (reasons) keep.push(reasons);
      }
    }
    body.innerHTML = currencyTable(r, context);
    if (keep.length) body.prepend(...keep);
    if (['pMoney', 'pProdRev', 'pTopSpend'].includes(id) && r.status === 'complete') {
      for (const s of r.sections) {
        const chart = document.createElement('div');
        chart.innerHTML =
          hbars(
            s.rows.filter((x) => x.value != null).map((x) => ({ key: id === 'pMoney' ? displayText(x.name) : x.name, n: Number(x.value) })),
            {
              fmt: (v) => formatMoney(v, s.currency, { mode: context?.mode, locale: locale() }),
              unit: s.currency,
              share: false,
            },
          );
        const rows = s.rows.filter((row) => row.value != null);
        chart.querySelectorAll('.val').forEach((value, index) => value.insertAdjacentHTML('beforeend',
          conversionHint({ ...r, converted: rows[index].convertedFields?.value ?? r.converted }, 'chart:' + id + ':' + s.currency + ':' + index)));
        body.insertBefore(chart, body.querySelector(':scope > .currency-breakdown'));
      }
    }
    const csv = currencyCsv(r),
      section = body.closest('section'),
      button = section?.querySelector('[data-csv]');
    registerOriginalCsv(id, r.original, body);
    if (csv) csvStore[id] = csv;
    else delete csvStore[id];
    if (!csv) button?.remove();
    else if (!button) {
      const b = document.createElement('button');
      b.className = 'linkbtn';
      b.dataset.csv = id;
      b.title = msg("currency.download_this_panel_as_csv");
      b.textContent = 'CSV';
      section?.querySelector('.right')?.append(b);
    }
    const download = section?.querySelector(`[data-csv="${id}"]`);
    if (download) {
      download.textContent = r.converted ? msg('report.csvConverted') : 'CSV';
      download.title = r.converted
        ? msg("currency.download_amounts_converted_to_using_current_salesforce_exchange", { v0: r.reportingCurrency })
        : msg("currency.download_this_panel_as_csv");
    }
  }
}
