/* Copyright (c) 2026, Salesforce, Inc. SPDX-License-Identifier: Apache-2.0 */
import { NOT_CANCELED } from './om-reads.js';
import { currencyCode, groupMoney, rankMoney, moneyRates } from '../currency.js';
export const MONEY_ROWS = 10000;
export const MONEY_LIMIT_MESSAGE =
  'Monetary results unavailable for this range. Choose a shorter date range or narrower filter.';
export function currencyReads(k) {
  const cache = k.currencyCache ?? {};
  async function currencyContext() {
    const org = k.instanceUrl();
    if (cache.cached?.org === org && Date.now() - cache.cached.at < 300000) return cache.cached.value;
    if (cache.flying?.org === org) return cache.flying.promise;
    const promise = k
      .api('/connect/organization')
      .then((r) => {
        const f = r.features;
        if (typeof f?.multiCurrency !== 'boolean') throw new Error('Currency settings unavailable');
        const value = {
          mode: f.multiCurrency ? 'multi' : 'single',
          defaultCurrency: f.multiCurrency ? null : currencyCode(f.defaultCurrencyIsoCode),
        };
        if (value.mode === 'single' && !value.defaultCurrency) throw new Error('Currency settings unavailable');
        if (cache.flying?.promise === promise && k.instanceUrl() === org) cache.cached = { org, at: Date.now(), value };
        return value;
      })
      .catch(() => ({ mode: 'unknown', defaultCurrency: null }))
      .finally(() => {
        if (cache.flying?.promise === promise) cache.flying = null;
      });
    cache.flying = { org, promise };
    return promise;
  }
  async function moneyRows({ object, fields, where, onQuery }) {
    const d = await k.readDescribe(object);
    if (!d) throw new Error(`${object} is not available for monetary reporting`);
    const candidates = await k.pick(object, [...new Set(['Id', 'CurrencyIsoCode', ...fields])]);
    async function readable(path, info) {
      const [head, ...rest] = path.split('.');
      if (!rest.length) return info?.fields?.has(head) === true;
      const targets = info?.to?.[head] || [];
      if (targets.length !== 1) return false;
      const target = await k.readDescribe(targets[0]).catch(() => null);
      return target ? readable(rest.join('.'), target) : false;
    }
    // Optional names/families must not make all monetary KPIs fail when a related
    // field is absent or hidden. The runtime's ordinary pick only checks the first relationship.
    const allowed = await Promise.all(candidates.map((field) => (field.includes('.') ? readable(field, d) : true)));
    const selected = candidates.filter((_, i) => allowed[i]);
    if (!selected.includes('Id')) throw new Error(`Cannot read ${object} monetary records`);
    const rows = await k.allRows(selected, object, where || 'Id != null', MONEY_ROWS + 1, onQuery);
    if (rows.length > MONEY_ROWS || rows.capped)
      throw Object.assign(new Error(MONEY_LIMIT_MESSAGE), { kind: 'money-limit' });
    return rows;
  }
  async function currencyResponse(data, path) {
    if (!data || typeof data !== 'object') return data;
    const context = await currencyContext();
    if (context.mode === 'single') return { ...data, currency: context };
    const id = path.split('/').at(-1),
      unavailable = { status: 'unavailable', groups: [] };
    const summary = async (object, field, where) => {
      try {
        return groupMoney(await moneyRows({ object, fields: [field, 'Status'], where }), context, field);
      } catch (e) {
        return { status: e.kind === 'money-limit' ? 'limit-exceeded' : 'unavailable', error: e.message, groups: [] };
      }
    };
    if (/^\/api\/account\//.test(path)) {
      const [orderDate] = await k.pick('OrderSummary', ['OrderedDate', 'CreatedDate']);
      const [allOrders, last12, returned, cohort] = await Promise.all([
        moneyRows({
          object: 'OrderSummary',
          fields: ['GrandTotalAmount', 'Status'],
          where: `AccountId = '${id}'`,
        }).catch((e) => ({
          status: e.kind === 'money-limit' ? 'limit-exceeded' : 'unavailable',
          error: e.message,
          groups: [],
        })),
        summary(
          'OrderSummary',
          'GrandTotalAmount',
          `AccountId = '${id}' AND ${orderDate || 'OrderedDate'} = LAST_N_DAYS:365 AND ${NOT_CANCELED}`,
        ),
        summary('ReturnOrder', 'GrandTotalAmount', `AccountId = '${id}'`),
        moneyRows({
          object: 'OrderSummary',
          fields: ['AccountId', 'GrandTotalAmount'],
          where: `AccountId != null AND ${orderDate || 'OrderedDate'} = LAST_N_DAYS:365 AND ${NOT_CANCELED}`,
        }).catch((e) => ({
          status: e.kind === 'money-limit' ? 'limit-exceeded' : 'unavailable',
          error: e.message,
          groups: [],
        })),
      ]);
      const spend = Array.isArray(allOrders)
        ? groupMoney(
            allOrders.filter((r) => !/cancel/i.test(r.Status || '')),
            context,
            'GrandTotalAmount',
          )
        : allOrders;
      if (data.value)
        data.value = {
          ...data.value,
          spend,
          aov: { ...spend, metric: 'averageOrderValue' },
          byStatus: data.value.byStatus.map((r) => ({
            ...r,
            amount: Array.isArray(allOrders)
              ? groupMoney(
                  allOrders.filter((o) => o.Status === r.key),
                  context,
                  'GrandTotalAmount',
                )
              : unavailable,
          })),
          last12: data.value.last12 && { ...data.value.last12, amount: last12 },
          rank: { ...data.value.rank, spend: null },
          currencyRanks: Array.isArray(cohort)
            ? rankMoney(cohort, context, 'AccountId', 'GrandTotalAmount', data.account?.Id || id)
            : cohort,
        };
      if (data.returns)
        data.returns = { ...data.returns, amount: returned, rate: null, currencyRates: moneyRates(returned, spend) };
    }
    if (/^\/api\/service\/customer\//.test(path) && data.returns) {
      const [[creditField], refundStatus] = await Promise.all([
        k.pick('CreditMemo', ['TotalAmountWithTax', 'TotalAmount']),
        k.pick('Refund', ['Status']),
      ]);
      const [refunded, credited] = await Promise.all([
        summary('Refund', 'Amount', `AccountId = '${id}'${refundStatus.length ? " AND Status = 'Processed'" : ''}`),
        summary('CreditMemo', creditField || 'TotalAmount', `BillingAccountId = '${id}'`),
      ]);
      data.returns = { ...data.returns, refunded, credited };
    }
    return { ...data, currency: context };
  }
  return {
    currencyContext,
    moneyRows,
    currencyResponse,
    resetCurrency: () => {
      cache.cached = null;
      cache.flying = null;
    },
    routes: [['/api/currency', currencyContext]],
  };
}
