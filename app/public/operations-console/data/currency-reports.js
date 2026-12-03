/* Copyright (c) 2026, Salesforce, Inc. SPDX-License-Identifier: Apache-2.0 */
// Command reporting definitions; transport, currencies and decimal arithmetic stay shared.
import {
  groupMoney,
  resolveCurrency,
  sumMoney,
  averageMoney,
  multiplyMoney,
  compareMoney,
  finalizeMoney,
} from '../../shared/currency.js';
import { convertReportingRows } from '../../shared/currency-conversion.js';
const monetaryFields = new Set(['GrandTotalAmount', 'TotalAmount', 'TotalAmountWithTax', 'Balance', 'Amount', 'TotalLineAmount', 'TotalPrice', 'TotalLineAdjustmentAmount', 'UnitPrice']);
const soqlDate = (value) => new Date(value).toISOString().replace(/\.\d+Z$/, 'Z');
const at = (r, key) => key.split('.').reduce((v, p) => v?.[p], r);
const valid = (v) => v != null && v !== '' && Number.isFinite(Number(v));
const canceled = (r) => /^(?:canceled|cancelled)$/i.test(r.Status || '');
const distinct = (rows, field) => new Set(rows.map((r) => at(r, field)).filter(Boolean)).size;
const n = (key, label) => ({ key, label }),
  m = (key, label) => ({ key, label, money: true });

// Keep counts, quantities and durations, but never expose legacy converted money
// as an unlabelled scalar alongside original-currency reports.
export function maskDashboardMoney(data) {
  const value = (key) => (data[key]?.ok ? data[key].data : null);
  const clear = (row, keys) => {
    if (row) for (const key of keys) row[key] = null;
  };
  clear(value('tiles'), ['value', 'returnValue', 'refunds']);
  for (const period of ['cur', 'prev']) {
    clear(value('lines')?.[period], ['amt', 'adj']);
    clear(value('prodTotals')?.[period], ['amt']);
    clear(value('customers')?.spend, [period]);
  }
  clear(value('cancelled'), ['value']);
  for (const row of value('cancelled')?.products || []) clear(row, ['v']);
  const flow = value('money');
  for (const stage of ['auth', 'pay', 'ref'])
    for (const row of Object.values(flow?.[stage] || {})) clear(row, ['a']);
  clear(flow?.inv, ['a', 'b']);
  for (const kind of ['unpaid', 'unrefunded']) {
    const settlement = value('settlement')?.[kind];
    clear(settlement, ['amount']);
    for (const row of settlement?.top || []) clear(row, ['total', 'balance']);
  }
  clear(value('retOutcome')?.refunds, ['a']);
  for (const key of ['bySpend', 'byOrders', 'returners'])
    for (const row of value('customers')?.[key] || []) clear(row, ['spend', 'returned']);
  for (const row of value('customers')?.kind || []) clear(row, ['v']);
  for (const row of value('prodTop')?.top || []) clear(row, ['amt']);
  for (const key of ['prodRevenue', 'prodFamily']) for (const row of value(key) || []) clear(row, ['amt']);
  return data;
}

export function currencyReports(k) {
  function datasetReader(context, scope, sources = []) {
    const pending = new Map();
    return async (object, fields, where) => {
      const key = JSON.stringify([object, [...fields].sort(), where]);
      if (!pending.has(key))
        pending.set(
          key,
          k.moneyRows({
            object,
            fields,
            where: `${where}${scope?.and(object) || ''}`,
            onQuery: (soql) => sources.push({ panel: 'Currency reporting', object, soql }),
          }),
        );
      const rows = await pending.get(key);
      return context.conversion ? convertReportingRows(rows, fields.filter((f) => monetaryFields.has(f)), context.conversion, { exact: true, deferUnavailable: true }) : rows;
    };
  }
  function sections(rows, context, columns, shape, key = () => '') {
    const currencies = new Map();
    let excludedCount = 0;
    for (const row of rows) {
      const currency = resolveCurrency(row, context);
      if (!currency) {
        excludedCount++;
        continue;
      }
      if (!currencies.has(currency)) currencies.set(currency, new Map());
      const groups = currencies.get(currency),
        id = key(row);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(row);
    }
    const result = {
      status: 'complete',
      converted: rows.some((r) => r.reportingConverted),
      excludedCount,
      sections: [...currencies]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, groups]) => ({
          currency,
          columns,
          rows: [...groups.values()].map((rs) => ({
            converted: rs.some((row) => row.reportingConverted),
            convertedFields: Object.fromEntries(columns.filter((column) => column.money).map((column) => [column.key, rs.some((row) => row.reportingConverted)])),
            ...shape(rs, currency),
          })),
        })),
    };
    result.converted ||= result.sections.some((section) => section.rows.some((row) => row.converted));
    return result;
  }
  const failed = (e) => ({
    status: e.kind === 'money-limit' ? 'limit-exceeded' : 'unavailable',
    error: e.message,
    sections: [],
  });
  const total = (rows, field) =>
    rows.every((r) => valid(at(r, field))) ? sumMoney(rows.map((r) => at(r, field))) : null;

  async function readDashboardCurrencyDatasets({ context, w, scope, sources }) {
    const get = datasetReader(context, scope, sources),
      panels = {};
    const where = (field, prior = false) => {
      const from = prior ? w.prevFrom : w.from,
        to = prior ? w.prevTo : w.to;
      return (
        [from && `${field} >= ${soqlDate(from)}`, to && `${field} <= ${soqlDate(to)}`]
          .filter(Boolean)
          .join(' AND ') || `${field} != null`
      );
    };
    const osFields = [
      'GrandTotalAmount',
      'Status',
      'AccountId',
      'Account.Name',
      'BillingState',
      'BillingCity',
      'OrderedDate',
    ];
    const lineFields = [
      'TotalLineAmount',
      'TotalPrice',
      'TotalLineAdjustmentAmount',
      'QuantityOrdered',
      'QuantityCanceled',
      'QuantityReturned',
      'UnitPrice',
      'OrderSummaryId',
      'Product2Id',
      'Product2.Name',
      'Product2.Family',
    ];
    const os = get('OrderSummary', osFields, where('OrderedDate'));
    const lines = get(
      'OrderItemSummary',
      lineFields,
      `${where('OrderSummary.OrderedDate')} AND TypeCode = 'Product'`,
    );
    // Attach rejection handlers immediately: independent datasets may fail while another loads.
    const previous = w.prevFrom
      ? get('OrderSummary', osFields, where('OrderedDate', true))
      : Promise.resolve(null);
    const returns = get(
      'ReturnOrder',
      ['GrandTotalAmount', 'AccountId', 'Account.Name'],
      where('CreatedDate'),
    );
    const credits = get('CreditMemo', ['TotalAmount'], where('CreatedDate'));
    const priorCredits = w.prevFrom
      ? get('CreditMemo', ['TotalAmount'], where('CreatedDate', true))
      : Promise.resolve(null);
    const previousLines = w.prevFrom
      ? get(
          'OrderItemSummary',
          lineFields,
          `${where('OrderSummary.OrderedDate', true)} AND TypeCode = 'Product'`,
        )
      : Promise.resolve(null);
    const flowReads = ['PaymentAuthorization', 'Payment', 'Invoice', 'Refund'].map((o) =>
      get(
        o,
        o === 'Invoice' ? ['TotalAmountWithTax', 'Balance', 'Status'] : ['Amount', 'Status'],
        where('CreatedDate'),
      ),
    );
    const balanceSpecs = [
      ['pUnpaid', 'Invoice', "Status IN ('Fulfilled','Partially Fulfilled')"],
      ['pUnrefunded', 'CreditMemo', 'Id != null'],
    ];
    const balanceReads = balanceSpecs.map(async ([, object, status]) =>
      get(
        object,
        ['ReferenceEntityId', 'TotalAmountWithTax', 'Balance', 'CreatedDate'],
        `${where('CreatedDate')} AND Balance > 0.01 AND ReferenceEntityId IN (SELECT Id FROM OrderSummary WHERE ${status}${scope?.and('OrderSummary') || ''})`,
      ),
    );
    const settled = await Promise.allSettled([
      os,
      previous,
      returns,
      credits,
      priorCredits,
      lines,
      previousLines,
      ...flowReads,
      ...balanceReads,
    ]);
    const read = (i) => {
      const r = settled[i];
      if (r.status === 'rejected') throw r.reason;
      return r.value;
    };
    return { panels, balanceSpecs, settled, read };
  }

  function readOrderCurrencyDatasets({ panels, read }) {
    let orders, previousOrders, returnRows;
    try {
      orders = read(0);
    } catch (e) {
      panels.orders = failed(e);
    }
    try {
      previousOrders = read(1);
    } catch {
      previousOrders = null;
    }
    try {
      returnRows = read(2);
    } catch (e) {
      panels.returns = failed(e);
    }
    return { orders, previousOrders, returnRows };
  }

  function orderCurrencySummary({ context }, rows, field) {
    if (rows.some((row) => row.reportingCurrencyMissing)) return failed(new Error('Monetary results unavailable: a record currency is missing'));
    const result = groupMoney(rows, context, field);
    if (context.conversion && result.excludedCount) return failed(new Error('Monetary results unavailable: an amount is missing'));
    return { ...result, converted: rows.some((r) => r.reportingConverted) };

  }

  function orderCurrencyTiles({ context, panels, read, orders, previousOrders, returnRows }) {
    const summary = (...callArgs) => orderCurrencySummary({ context }, ...callArgs);
    const tiles = {
      orders: panels.orders || summary(orders, 'GrandTotalAmount'),
      returns: panels.returns || summary(returnRows, 'GrandTotalAmount'),
    };
    const priorOrders = previousOrders ? summary(previousOrders, 'GrandTotalAmount') : null;
    tiles.orders.currentConverted = tiles.orders.converted;
    tiles.orders.previousConverted = priorOrders?.converted || false;
    tiles.orders.previous = priorOrders?.groups || null;
    tiles.orders.converted ||= priorOrders?.converted || false;
    try {
      tiles.refunds = summary(read(3), 'TotalAmount');
    } catch (e) {
      tiles.refunds = failed(e);
    }
    tiles.refunds.currentConverted = tiles.refunds.converted;
    if (tiles.refunds.status === 'complete') {
      try {
        const priorRefunds = read(4) ? summary(read(4), 'TotalAmount') : null;
        tiles.refunds.previousConverted = priorRefunds?.converted || false;
        tiles.refunds.previous = priorRefunds?.groups || null;
        tiles.refunds.converted ||= priorRefunds?.converted || false;
      } catch {
        tiles.refunds.previous = null;
      }
    }
    return { tiles };
  }

  function basketCurrencyReport({ context, panels, read }) {
    const rows = read(5),
        price = (r) => r.TotalLineAmount ?? r.TotalPrice;
      const cols = [
        m('value', 'Product revenue'),
        n('units', 'Units'),
        m('average', 'Avg unit price'),
        m('discount', 'Adjustments'),
        n('discountRate', 'Discount rate'),
      ];
      panels.pBasket = sections(rows, context, cols, (rs, currency) => {
        const value = rs.every((r) => valid(price(r))) ? sumMoney(rs.map(price)) : null,
          units = rs.reduce((s, r) => s + (r.QuantityOrdered || 0), 0);
        return {
          value,
          units,
          average: averageMoney(value, units, currency),
          discount: total(rs, 'TotalLineAdjustmentAmount'),
          discountRate:
            Number(value) && total(rs, 'TotalLineAdjustmentAmount') != null
              ? `${((-Number(total(rs, 'TotalLineAdjustmentAmount')) / Number(value)) * 100).toFixed(1)}%`
              : '—',
        };
      });
    return { rows, price };
  }

  function productCurrencyRow({ price }, rs) {
    return {
              productId: rs[0].Product2Id,
              name: rs[0].Product2?.Name || '(no product)',
              units: rs.reduce((s, r) => s + (r.QuantityOrdered || 0), 0),
              value: rs.every((r) => valid(price(r))) ? sumMoney(rs.map(price)) : null,
              cancelled: rs.reduce((s, r) => s + (r.QuantityCanceled || 0), 0),
              returned: rs.reduce((s, r) => s + (r.QuantityReturned || 0), 0),
            };
  }

  function productRankingCurrencyReports({ context, panels, rows, price }) {
    const products = sections(
        rows,
        context,
        [
          n('name', 'Product'),
          n('units', 'Units'),
          m('value', 'Revenue'),
          n('cancelled', 'Cancelled'),
          n('returned', 'Returned'),
        ],
        (...callArgs) => productCurrencyRow({ price }, ...callArgs),
        (r) => r.Product2Id || r.Product2?.Name || '',
      );
      panels.pProdTop = rankedCurrencyReport(products, (a, b) => b.units - a.units || a.name.localeCompare(b.name), context.ranking?.pProdTop);
      panels.pProdRev = rankedCurrencyReport(products, (a, b) => compareMoney(b.value, a.value) || a.name.localeCompare(b.name), context.ranking?.pProdRev);
      panels.pProdFamily = sections(
        rows,
        context,
        [n('name', 'Family'), n('units', 'Units'), m('value', 'Revenue')],
        (rs) => ({
          name:
            rs[0].Product2 && Object.hasOwn(rs[0].Product2, 'Family')
              ? rs[0].Product2.Family || '(no family)'
              : 'Family unavailable',
          units: rs.reduce((s, r) => s + (r.QuantityOrdered || 0), 0),
          value: rs.every((r) => valid(price(r))) ? sumMoney(rs.map(price)) : null,
        }),
        (r) => r.Product2?.Family || '',
      );
  }

  function productComparisonCurrencyReport({ context, panels, read, rows, price }) {
    let priorLines;
      try {
        priorLines = read(6);
      } catch {
        priorLines = null;
      }
      panels.pProdSum = sections(
        rows,
        context,
        [
          n('products', 'Products sold'),
          n('units', 'Units ordered'),
          m('value', 'Product revenue'),
          m('prior', 'Prior revenue'),
          n('change', 'Comparison'),
        ],
        (rs, c) => {
          const priorRows = priorLines?.filter((r) => resolveCurrency(r, context) === c),
            value = rs.every((r) => valid(price(r))) ? sumMoney(rs.map(price)) : null,
            prior =
              priorRows?.length && priorRows.every((r) => valid(price(r)))
                ? sumMoney(priorRows.map(price))
                : null;
          return {
            convertedFields: { value: rs.some((r) => r.reportingConverted), prior: !!priorRows?.some((r) => r.reportingConverted) },
            products: distinct(rs, 'Product2Id'),
            units: rs.reduce((s, r) => s + (r.QuantityOrdered || 0), 0),
            value,
            prior,
            change:
              value != null && prior && Number(prior)
                ? `${Math.round(((Number(value) - Number(prior)) / Math.abs(Number(prior))) * 100)}%`
                : 'No comparison available',
          };
        },
      );
      panels.pProdSum.converted ||= priorLines?.some((r) => r.reportingConverted) || false;
  }

  function buildProductCurrencyReports({ context, panels, read }) {
    const { rows, price } = basketCurrencyReport({ context, panels, read });
    productRankingCurrencyReports({ context, panels, rows, price });
    productComparisonCurrencyReport({ context, panels, read, rows, price });
    panels.pCancel = sections(
      rows.filter((r) => r.QuantityCanceled > 0),
      context,
      [n('name', 'Product'), n('units', 'Units cancelled'), m('value', 'Cancelled value')],
      (rs) => ({
        productId: rs[0].Product2Id,
        name: rs[0].Product2?.Name || '(no product)',
        units: rs.reduce((s, r) => s + r.QuantityCanceled, 0),
        value: rs.every((r) => valid(r.UnitPrice))
          ? sumMoney(rs.map((r) => multiplyMoney(r.UnitPrice, r.QuantityCanceled)))
          : null,
      }),
      (r) => r.Product2Id || r.Product2?.Name || '',
    );

  }
  function productCurrencyReports({ context, panels, read }) {
    try {
      buildProductCurrencyReports({ context, panels, read });
    } catch (e) {
      for (const id of ['pBasket', 'pProdTop', 'pProdRev', 'pProdFamily', 'pProdSum', 'pCancel'])
        panels[id] = failed(e);
    }
  }

  function displayedConversion(sections) {
    return sections.some((section) => section.balanceConverted || section.rows.some((row) => Object.values(row.convertedFields || {}).some(Boolean)));
  }
  function rankedCurrencyReport(report, compare, selected) {
    const sections = report.sections.map((section) => ({ ...section, rows: selected
      ? section.rows.filter((row) => selected.has(row.accountId || row.productId)).sort(compare)
      : [...section.rows].sort(compare).slice(0, 10) }));
    return { ...report, sections, converted: sections.some((section) => section.rows.some((row) => row.converted)) };
  }
  function returnIndex(rows, context) {
    if (!rows) return null;
    const index = new Map();
    for (const row of rows) {
      if (!index.has(row.AccountId)) index.set(row.AccountId, new Map());
      const currencies = index.get(row.AccountId), code = resolveCurrency(row, context);
      if (!currencies.has(code)) currencies.set(code, []);
      currencies.get(code).push(row);
    }
    return index;
  }
  function customerCurrencyRow({ indexedReturns }, rs, c) {
    const rt = indexedReturns ? indexedReturns.get(rs[0].AccountId)?.get(c) || [] : null,
      value = total(rs, 'GrandTotalAmount'),
      returned = rt ? total(rt, 'GrandTotalAmount') : null;
    return {
      converted: rs.some((r) => r.reportingConverted) || !!rt?.some((r) => r.reportingConverted),
      convertedFields: { value: rs.some((r) => r.reportingConverted), returned: !!rt?.some((r) => r.reportingConverted) },
      accountId: rs[0].AccountId,
      name: rs[0].Account?.Name || '(no account)',
      orders: rs.length,
      value,
      returns: rt?.length ?? null,
      returned,
      rate:
        Number(value) && returned != null
          ? `${((Number(returned) / Number(value)) * 100).toFixed(1)}%`
          : '—',
    };

  }

  function customerCurrencyReports({ context, panels, orders, returnRows }) {
    try {
      if (!orders) throw Error(panels.orders.error);
      const customers = orders.filter((r) => r.AccountId && !canceled(r));
      const indexedReturns = returnIndex(returnRows, context);
      panels.pCust = sections(
        customers,
        context,
        [
          n('customers', 'Customers'),
          n('orders', 'Orders'),
          m('value', 'Spend'),
          m('average', 'Spend per customer'),
        ],
        (rs, c) => {
          const value = total(rs, 'GrandTotalAmount'),
            customers = distinct(rs, 'AccountId');
          return {
            customers,
            orders: rs.length,
            value,
            average: averageMoney(value, customers, c),
          };
        },
      );
      const ranked = sections(
        customers,
        context,
        [
          n('name', 'Account'),
          n('orders', 'Orders'),
          m('value', 'Spend'),
          n('returns', 'Returns'),
          m('returned', 'Returned'),
          n('rate', 'Return rate'),
        ],
        (...callArgs) => customerCurrencyRow({ indexedReturns }, ...callArgs),
        (r) => r.AccountId,
      );
      panels.pTopSpend = rankedCurrencyReport(ranked, (a, b) => compareMoney(b.value, a.value) || a.name.localeCompare(b.name), context.ranking?.pTopSpend);
      panels.pTopOrders = rankedCurrencyReport(ranked, (a, b) => b.orders - a.orders || a.name.localeCompare(b.name), context.ranking?.pTopOrders);
    } catch (e) {
      for (const id of ['pCust', 'pTopSpend', 'pTopOrders']) panels[id] = failed(e);
    }
  }

  function returnCustomerCurrencyReports({ context, panels, returnRows }) {
    panels.pTopRet = returnRows
      ? sections(
          returnRows.filter((r) => r.AccountId),
          context,
          [n('name', 'Account'), n('returns', 'Returns'), m('value', 'Returned')],
          (rs) => ({
            accountId: rs[0].AccountId,
            name: rs[0].Account?.Name || '(no account)',
            returns: rs.length,
            value: total(rs, 'GrandTotalAmount'),
          }),
          (r) => r.AccountId,
        )
      : panels.returns;
    if (panels.pTopRet?.status === 'complete') {
      panels.pTopRet = rankedCurrencyReport(panels.pTopRet, (a, b) => b.returns - a.returns || a.name.localeCompare(b.name), context.ranking?.pTopRet);
    }
  }

  function paymentSourceRows(r, i) {
    if (r.status === 'rejected') throw r.reason;
    return r.value
      .filter((x) => !/^(failed|cancell?ed|declined|voided)$/i.test(x.Status || ''))
      .map((x) => ({
        ...x,
        stage: ['Authorized', 'Captured', 'Invoiced', 'Refunded'][i],
        amount: i === 2 ? x.TotalAmountWithTax : x.Amount,
      }));

  }

  function paymentPercentage(row, values) {
    const base = { Captured: ['Authorized', 'authorized'], Refunded: ['Captured', 'captured'] }[row.name];
    if (!base || !valid(row.value) || !valid(values[base[0]]) || !Number(values[base[0]])) return '';
    return `${((Number(row.value) / Number(values[base[0]])) * 100).toFixed(1)}% of ${base[1]}`;
  }
  function paymentCurrencyReports({ context, panels, settled }) {
    const flow = settled.slice(7, 11);
    try {
      const rows = flow.flatMap((...callArgs) => paymentSourceRows(...callArgs));
      panels.pMoney = sections(
        rows,
        context,
        [n('name', 'Stage'), n('count', 'Records'), m('value', 'Amount')],
        (rs) => ({
          name: rs[0].stage,
          count: rs.length,
          value: total(rs, 'amount'),
        }),
        (r) => r.stage,
      );
      for (const section of panels.pMoney.sections) {
        const values = Object.fromEntries(section.rows.map((r) => [r.name, r.value]));
        section.columns = [...section.columns, n('rate', 'Rate')];
        section.rows = section.rows.map((r) => ({
          ...r,
          rate: paymentPercentage(r, values),
        }));
      }
    } catch (e) {
      panels.pMoney = failed(e);
    }
    return { flow };
  }

  function refundCurrencyReport({ context, panels, flow }) {
    try {
      const refs = flow[3];
      if (refs.status === 'rejected') throw refs.reason;
      panels.pRetOut = sections(
        refs.value.filter((r) => r.Status === 'Processed'),
        context,
        [n('count', 'Refunds processed'), m('value', 'Refunded')],
        (rs) => ({ count: rs.length, value: total(rs, 'Amount') }),
      );
    } catch (e) {
      panels.pRetOut = failed(e);
    }
  }

  function balanceCurrencyReports({ context, panels, balanceSpecs, settled }) {
    for (const [i, [id]] of balanceSpecs.entries()) {
      try {
        const source = settled[11 + i];
        if (source.status === 'rejected') throw source.reason;
        const rows = source.value;
        const result = sections(
          rows,
          context,
          [
            n('order', 'Order ID'),
            n('count', 'Documents'),
            m('value', 'Document total'),
            m('balance', 'Open balance'),
          ],
          (rs) => ({
            orderId: rs[0].ReferenceEntityId,
            order: rs[0].ReferenceEntityId,
            count: rs.length,
            value: total(rs, 'TotalAmountWithTax'),
            balance: total(rs, 'Balance'),
          }),
          (r) => r.ReferenceEntityId,
        );
        result.sections = result.sections.map((s) => ({
          ...s,
          totalBalance: s.rows.every((row) => valid(row.balance)) ? sumMoney(s.rows.map((r) => r.balance)) : null,
          balanceConverted: s.rows.some((r) => r.convertedFields.balance),
          orders: s.rows.length,
          rows: s.rows.sort((a, b) => compareMoney(b.balance, a.balance)).slice(0, 10),
        }));
        panels[id] = result;
      } catch (e) {
        panels[id] = failed(e);
      }
    }
  }

async function dashboardMoney(context, w, scope, sources = []) {
    const { panels, balanceSpecs, settled, read } = await readDashboardCurrencyDatasets({ context, w, scope, sources });
    const { orders, previousOrders, returnRows } = readOrderCurrencyDatasets({ panels, read });
    const { tiles } = orderCurrencyTiles({ context, panels, read, orders, previousOrders, returnRows });
    productCurrencyReports({ context, panels, read });
    customerCurrencyReports({ context, panels, orders, returnRows });
    returnCustomerCurrencyReports({ context, panels, returnRows });
    const { flow } = paymentCurrencyReports({ context, panels, settled });
    refundCurrencyReport({ context, panels, flow });
    balanceCurrencyReports({ context, panels, balanceSpecs, settled });
    return { tiles, panels };
  }
  async function mapMoney(context, range, scope) {
    const get = datasetReader(context, scope),
      result = {};
    await Promise.all(
      [
        ['orders', 'OrderSummary', 'OrderedDate'],
        ['returns', 'ReturnOrder', 'CreatedDate'],
      ].map(async ([name, object, date]) => {
        try {
          const rows = await get(
            object,
            ['GrandTotalAmount', 'AccountId', 'Account.Name', 'BillingState', 'BillingCity', 'BillingCountry'],
            `${date} = ${range}`,
          );
          if (rows.some((row) => row.reportingCurrencyMissing)) throw new Error('Monetary results unavailable: a record currency is missing');
          const summary = groupMoney(rows, context, 'GrandTotalAmount');
          if (context.conversion && summary.excludedCount) throw new Error('Monetary results unavailable: an amount is missing');
          result[name] = { ...summary, converted: rows.some((r) => r.reportingConverted) };
          if (name === 'orders') result.rows = rows;
        } catch (e) {
          result[name] = failed(e);
        }
      }),
    );
    return result;
  }
  function rankingSelection(panels) {
    return Object.fromEntries(['pTopSpend', 'pTopOrders', 'pTopRet', 'pProdTop', 'pProdRev']
      .filter((id) => panels[id]?.status === 'complete')
      .map((id) => [id, new Set(panels[id].sections.flatMap((section) => section.rows.map((row) => row.accountId || row.productId)))]));
  }
  function countRanking(orders) {
    const accounts = new Map();
    for (const order of orders) {
      if (!order.AccountId || canceled(order)) continue;
      if (!accounts.has(order.AccountId)) accounts.set(order.AccountId, { accountId: order.AccountId, name: order.Account?.Name || '(no account)', orders: 0, value: null });
      accounts.get(order.AccountId).orders++;
    }
    const rows = [...accounts.values()].sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name)).slice(0, 10);
    return { status: 'complete', converted: false, monetaryUnavailable: true,
      sections: [{ currency: null, columns: [n('name', 'Account'), n('orders', 'Orders'), m('value', 'Spend')], rows }] };
  }
  async function restoreCountRanking(panels, orders) {
    if (panels.pTopOrders?.status === 'complete' || !orders) return;
    try { panels.pTopOrders = countRanking(await orders); } catch { /* Preserve a failed source read rather than guessing counts. */ }
  }
  // Reuse the report definitions for both bases, sharing every bounded source read.
  // Ranking and averages run after conversion, never by adding per-currency rankings/averages.
  async function reporting(method, context, ...args) {
    if (!context.reporting) return method(context, ...args);
    const pending = new Map();
    let currentOrders;
    const reader = currencyReports({ ...k, moneyRows: (spec) => {
      const key = JSON.stringify([spec.object, spec.fields, spec.where]);
      if (!pending.has(key)) pending.set(key, k.moneyRows(spec));
      if (spec.object === 'OrderSummary' && !currentOrders) currentOrders = pending.get(key);
      return pending.get(key);
    } });
    const name = method === dashboardMoney ? 'dashboardMoney' : 'mapMoney';
    const base = { ...context, reporting: undefined };
    const converted = await reader[name]({ ...base, conversion: context.reporting }, ...args);
    const ranking = name === 'dashboardMoney' ? rankingSelection(converted.panels) : undefined;
    const original = await reader[name]({ ...base, ranking }, ...args);
    if (name === 'dashboardMoney') await restoreCountRanking(converted.panels, currentOrders);
    const attach = (result, source) => ({ ...result, ...(result.sections ? { converted: displayedConversion(result.sections) } : {}), original: source, reportingCurrency: context.reporting.currency });
    if (name === 'dashboardMoney') {
      for (const key of Object.keys(converted.tiles)) converted.tiles[key] = attach(converted.tiles[key], original.tiles[key]);
      for (const key of Object.keys(converted.panels)) converted.panels[key] = attach(converted.panels[key], original.panels[key]);
    } else {
      for (const key of ['orders', 'returns']) converted[key] = attach(converted[key], original[key]);
      // Original rows also feed recent orders. Summary-only copies are kept separate.
      converted.reportingRows = converted.rows;
      converted.rows = original.rows;
    }
    return name === 'dashboardMoney' ? finalizeMoney(converted) : converted;
  }
  return {
    dashboardMoney: (context, ...args) => reporting(dashboardMoney, context, ...args),
    mapMoney: (context, ...args) => reporting(mapMoney, context, ...args),
    routes: [],
  };
}
