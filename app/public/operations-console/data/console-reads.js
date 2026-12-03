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
// Operations Console map and KPI queries.
import { reportingCurrencyContext } from '../../shared/data/currency-conversion.js';
import { groupMoney, currencyFields } from '../../shared/currency.js';
import { usMapPlace, countryPath } from '../../shared/data/map-address.js';
import { scopeOf, pre } from '../../shared/data/om-core-util.js';
import { RANGES, ID_RE, OPEN_PE, OPEN_FO, YEAR } from '../../shared/data/om-reads.js';

// Keep original geographic breakdowns beside corporate summaries, without changing record rows.
function geographicCurrency(currencyMoney, currency) {
  const moneyRows = currency.reporting ? currencyMoney.reportingRows : currencyMoney.rows;
  const originalById = new Map((currencyMoney.rows || []).map((r) => [r.Id, r]));
  const spendRows = (selected) => {
    const result = groupMoney(selected, currency, 'GrandTotalAmount');
    if (!currency.reporting) return result;
    return { ...result, reportingCurrency: currency.reporting.currency,
      converted: selected.some((r) => r.reportingConverted),
      original: groupMoney(selected.map((r) => originalById.get(r.Id)).filter(Boolean), currency, 'GrandTotalAmount') };
  };
  return { moneyRows, spendRows };
}

const geoKey = (value) => String(value ?? '').trim().toLowerCase();
const sameCountry = (row, area) => !Object.hasOwn(area, 'country') || geoKey(row.BillingCountry) === geoKey(area.country);
const inState = (row, area) => sameCountry(row, area) && geoKey(row.BillingState) === geoKey(area.key ?? area.state);
const inCity = (row, city) => inState(row, city) && geoKey(row.BillingCity) === geoKey(city.city);
  function cityCurrencyRanks(rows, currency, spendRows) {
    const byAccount = new Map();
    for (const row of rows) {
      if (!row.AccountId) continue;
      if (!byAccount.has(row.AccountId)) byAccount.set(row.AccountId, []);
      byAccount.get(row.AccountId).push(row);
    }
    const ranked = [...byAccount].flatMap(([id, selected]) =>
      groupMoney(selected, currency, 'GrandTotalAmount').groups.map((group) => ({
        id, name: selected[0].Account?.Name, orders: group.orders, currency: group.currency,
        spend: { ...spendRows(selected), groups: [group] },
      })));
    return [...new Set(ranked.map((r) => r.currency))].sort().flatMap((code) =>
      ranked.filter((r) => r.currency === code).sort((a, b) => Number(b.spend.groups[0].value) - Number(a.spend.groups[0].value)).slice(0, 3));
  }
  function applyGeographicCurrency(data, moneyRows, spendRows, currency) {
    const unavailable = { status: 'unavailable', groups: [] };
    const summarize = (selected) => moneyRows ? spendRows(selected) : unavailable;
    for (const state of data.states) state.spend = summarize((moneyRows || []).filter((r) => inState(r, state)));
    for (const city of data.cities) {
      const selected = (moneyRows || []).filter((r) => inCity(r, city));
      city.spend = summarize(selected);
      city.top = cityCurrencyRanks(selected, currency, spendRows);
    }
  }
  function applyConsoleCurrency(report, kpis, customers, currency) {
    if (kpis.ok) { kpis.data.value = report.orders; kpis.data.returnValue = report.returns; }
    const { moneyRows, spendRows } = geographicCurrency(report, currency);
    if (customers.ok && customers.data) applyGeographicCurrency(customers.data, moneyRows, spendRows, currency);
    delete report.rows;
    delete report.reportingRows;
  }

export function commandReads(k) {
  const { soql, describe, readDescribe, has, pick, safe, agg, scoper, capped } = k;
  // A Case's state: the related order's ship-to, then its bill-to, then the Account's billing state. Orgs link Cases to orders
  // through different (often custom) lookups, so every single-target lookup to OrderSummary, then Order, is tried in that order.
  async function caseStatePaths() {
    const [cs, os, od, ac] = await Promise.all(['Case', 'OrderSummary', 'Order', 'Account'].map(describe));
    if (!cs) return [];
    const to = (t) => Object.entries(cs.to).filter(([, r]) => r.length === 1 && r[0] === t).map(([rel]) => rel), paths = [];
    for (const rel of to('OrderSummary')) {
      if (os?.rels.has('OriginalOrder') && od?.fields.has('ShippingState')) paths.push(`${rel}.OriginalOrder.ShippingState`);
      if (os?.fields.has('BillingState')) paths.push(`${rel}.BillingState`);
    }
    for (const rel of to('Order')) ['ShippingState', 'BillingState'].forEach((f) => od?.fields.has(f) && paths.push(`${rel}.${f}`));
    if (cs.rels.has('Account') && ac?.fields.has('BillingState')) paths.push('Account.BillingState');
    return paths;
  }

  // This bounded read uses the same normalization as placement. Filtering only
  // raw SOQL state/country literals would miss aliases and whitespace. A partial
  // scan is always reported even if it found fewer than the display limit.
  function unplacedGroupRow(r) {
    return { deliveryGroupId: r.Id ?? null, id: r.OrderSummaryId,
      number: r.OrderSummary?.OrderNumber ?? null, status: r.OrderSummary?.Status ?? null,
      total: r.OrderSummary?.GrandTotalAmount ?? null, ordered: r.OrderSummary?.OrderedDate ?? null,
      city: r.DeliverToCity ?? null, state: r.DeliverToState ?? null, country: r.DeliverToCountry ?? null };
  }

  async function outsideUs(rangeKey, country, scope) {
    if (!Object.hasOwn(RANGES, rangeKey ?? '')) throw Object.assign(new Error('Unknown range'), { code: 400 });
    if (!['blank', 'unknown'].includes(country)) throw Object.assign(new Error('Unknown address bucket'), { code: 400 });
    const [sc, dg, os] = await Promise.all([scoper(scope), readDescribe('OrderDeliveryGroupSummary'), readDescribe('OrderSummary')]);
    const limit = 200, scanLimit = 2000;
    const empty = { range: rangeKey, country, scope: sc.scope, rows: [], capped: false, scanned: 0, limit, scanLimit };
    if (!dg) return empty;
    const fields = ['Id', 'OrderSummaryId', 'DeliverToCity', 'DeliverToState', 'DeliverToCountry'].filter((f) => dg.fields.has(f));
    if (!fields.includes('OrderSummaryId')) return empty;
    if (!fields.includes('DeliverToState') || !fields.includes('DeliverToCountry'))
      throw new Error('The address bucket cannot be determined without readable state and country fields.');
    // Reuse the strict schema reads above, checking both the relationship and
    // each target leaf before adding optional OrderSummary fields.
    const leaves = ['OrderNumber', 'Status', 'GrandTotalAmount', 'OrderedDate'].filter((f) => os?.fields.has(f));
    if (dg.rels.has('OrderSummary')) fields.push(...leaves.map((f) => 'OrderSummary.' + f));
    const rows = await soql(`SELECT ${fields.join(', ')} FROM OrderDeliveryGroupSummary WHERE CreatedDate = ${RANGES[rangeKey]}${sc.and('OrderDeliveryGroupSummary')} ORDER BY CreatedDate DESC${fields.includes('Id') ? ', Id DESC' : ''} LIMIT ${scanLimit}`);
    const matching = rows.filter((r) => usMapPlace(r.DeliverToState, r.DeliverToCountry).bucket === country);
    return { ...empty, scanned: rows.length, capped: !!rows.capped || rows.length >= scanLimit || matching.length > limit,
      rows: matching.slice(0, limit).map(unplacedGroupRow) };
  }

  const queryWhen = (available, query) => available ? soql(query) : null;

  async function readKpis({ range, twoHoursAgo, sc, A, hasOS, hasFO, hasPE, hasAP, hasRO, orderValueSelect }) {
    const aOS = hasOS ? A('OrderSummary') : '', aFO = hasFO ? A('FulfillmentOrder') : '', aPE = hasPE ? A('ProcessException') : '', aRO = hasRO ? A('ReturnOrder') : '';
    const [ordersAgg, stuck, holds, openEx, waiting, rets] = await Promise.all([
      queryWhen(hasOS, `SELECT ${orderValueSelect} FROM OrderSummary WHERE OrderedDate = ${range}${aOS}`),
      queryWhen(hasFO, `SELECT COUNT(Id) c FROM FulfillmentOrder WHERE CreatedDate = ${YEAR} AND Status IN ('Allocated','Pickpack') AND SystemModstamp < ${twoHoursAgo}${aFO}`),
      queryWhen(hasPE, `SELECT COUNT(Id) c FROM ProcessException WHERE Category = 'Payment' AND ${OPEN_PE} AND CreatedDate = ${range}${aPE}`),
      queryWhen(hasPE, `SELECT COUNT(Id) c FROM ProcessException WHERE ${OPEN_PE} AND CreatedDate = ${range}${aPE}`),
      queryWhen(hasAP && sc.can('Agent_Proposal__c'), `SELECT COUNT(Id) c FROM Agent_Proposal__c WHERE Status__c = 'Proposed'`),
      queryWhen(hasRO, `SELECT ${orderValueSelect} FROM ReturnOrder WHERE CreatedDate = ${range}${aRO}`),
    ]);
    return {
      orders: ordersAgg?.[0]?.c ?? null, value: ordersAgg?.[0]?.v ?? null,
      stuck: stuck?.[0]?.c ?? null, paymentHolds: holds?.[0]?.c ?? null,
      openExceptions: openEx?.[0]?.c ?? null, waiting: waiting?.[0]?.c ?? null,
      returns: rets?.[0]?.c ?? null, returnValue: rets?.[0]?.v ?? null,
    };
  }

  async function readStatusBoard(range, A, hasOS, hasFO) {
    return {
    orders: hasOS ? agg(await soql(`SELECT Status s, COUNT(Id) c FROM OrderSummary WHERE OrderedDate = ${range}${A('OrderSummary')} GROUP BY Status`)) : [],
    fulfillment: hasFO ? agg(await soql(`SELECT Status s, COUNT(Id) c FROM FulfillmentOrder WHERE CreatedDate = ${range}${A('FulfillmentOrder')} GROUP BY Status`)) : [],
  };
  }

  async function readNetwork(A, hasFO, hasLoc) {
    if (!hasLoc) return [];
    // Coordinates can live on Location itself or on its visitor Address (common in OM demo orgs); use whichever is set.
    const f = await pick('Location', ['Id', 'Name', 'LocationType', 'Latitude', 'Longitude', 'VisitorAddressId', 'FulfillmentOrderCapacity', 'AssignedFulfillmentOrderCount']);
    if (!f.includes('Latitude') && !f.includes('VisitorAddressId')) return [];
    const aFO = hasFO ? A('FulfillmentOrder') : '';
    const [locs, open] = await Promise.all([
      soql(`SELECT ${f.join(', ')} FROM Location WHERE LocationType != 'Virtual' LIMIT 200`),
      hasFO ? soql(`SELECT FulfilledFromLocationId l, COUNT(Id) c FROM FulfillmentOrder WHERE CreatedDate = ${YEAR} AND ${OPEN_FO}${aFO} GROUP BY FulfilledFromLocationId`).catch(() => []) : [],
    ]);
    const addrIds = locs.map((l) => l.VisitorAddressId).filter((id) => id && ID_RE.test(id));
    const addrCountry = addrIds.length && (await pick('Address', ['Country'])).length;
    const countryField = addrCountry ? ', Country' : '';
    const addrs = addrIds.length ? await soql(`SELECT Id, Latitude, Longitude, City, State${countryField} FROM Address WHERE Id IN ('${addrIds.join("','")}')`).catch(() => []) : [];
    const addrBy = Object.fromEntries(addrs.map((a) => [a.Id, a]));
    const openBy = Object.fromEntries(open.map((r) => [r.l, r.c]));
    return locs.map((l) => {
      const a = addrBy[l.VisitorAddressId] || {};
      return {
        id: l.Id, name: l.Name, type: l.LocationType, lat: l.Latitude ?? a.Latitude, lon: l.Longitude ?? a.Longitude, city: a.City, state: a.State, ...(addrCountry ? { country: a.Country ?? null } : {}),
        cap: l.FulfillmentOrderCapacity ?? null, assigned: l.AssignedFulfillmentOrderCount ?? null, openFOs: openBy[l.Id] || 0,
      };
    }).filter((n) => n.lat != null && n.lon != null);
  }

  async function readDemand(range, A, hasODGS) {
    if (!hasODGS) return [];
    const country = await countryPath(describe, 'OrderDeliveryGroupSummary', 'DeliverToState');
    const limit = country ? 500 : 60;
    const rows = await soql(`SELECT DeliverToState s, ${country ? country + ' t, ' : ''}COUNT(Id) c FROM OrderDeliveryGroupSummary WHERE CreatedDate = ${range}${A('OrderDeliveryGroupSummary')} GROUP BY DeliverToState${country ? ', ' + country : ''} ORDER BY COUNT(Id) DESC LIMIT ${limit}`);
    const out = rows.map((r) => ({ key: r.s ?? '(blank)', ...(country ? { country: r.t ?? null } : {}), n: r.c }));
    return rows.capped || rows.length >= limit ? capped(out) : out;
  }

  async function readFlows(range, A, hasFO) {
    if (!hasFO || !(await pick('FulfillmentOrder', ['FulfilledToState'])).length) return [];
    const country = await countryPath(describe, 'FulfillmentOrder', 'FulfilledToState');
    const rows = await soql(`SELECT FulfilledFromLocationId l, FulfilledToState s, ${country ? country + ' t, ' : ''}COUNT(Id) c FROM FulfillmentOrder WHERE CreatedDate = ${range}${A('FulfillmentOrder')} GROUP BY FulfilledFromLocationId, FulfilledToState${country ? ', ' + country : ''}`);
    const out = rows.filter((r) => r.l).map((r) => ({ loc: r.l, state: r.s, ...(country ? { country: r.t ?? null } : {}), n: r.c }));
    return rows.capped ? capped(out) : out;
  }

  async function readExByState(range, A, hasPE) {
    if (!hasPE || !(await pick('ProcessException', ['OrderSummary.Id'])).length) return [];
    const country = await countryPath(describe, 'ProcessException', 'OrderSummary.BillingState');
    const rows = await soql(`SELECT OrderSummary.BillingState s, ${country ? country + ' t, ' : ''}COUNT(Id) c FROM ProcessException WHERE ${OPEN_PE} AND CreatedDate = ${range}${A('ProcessException')} GROUP BY OrderSummary.BillingState${country ? ', ' + country : ''}`);
    const out = rows.map((r) => ({ key: r.s ?? '(blank)', ...(country ? { country: r.t ?? null } : {}), n: r.c }));
    return rows.capped ? capped(out) : out;
  }

  async function readCustomersByState(range, A, hasOS) {
    if (!hasOS || (await pick('OrderSummary', ['AccountId', 'BillingState', 'BillingCity', 'GrandTotalAmount'])).length < 4) return null;
    const where = `OrderedDate = ${range} AND AccountId != null${A('OrderSummary')}`;
    const country = await countryPath(describe, 'OrderSummary', 'BillingState'), cf = country ? country + ' t, ' : '', cg = country ? ', ' + country : '';
    const [st, city, top] = await Promise.all([
      soql(`SELECT BillingState s, ${cf}COUNT_DISTINCT(AccountId) c, COUNT(Id) o, SUM(GrandTotalAmount) v FROM OrderSummary WHERE ${where} GROUP BY BillingState${cg}`),
      soql(`SELECT BillingState s, BillingCity y, ${cf}COUNT_DISTINCT(AccountId) c, COUNT(Id) o, SUM(GrandTotalAmount) v FROM OrderSummary WHERE ${where} GROUP BY BillingState, BillingCity${cg} ORDER BY COUNT_DISTINCT(AccountId) DESC LIMIT 500`),
      soql(`SELECT BillingState s, BillingCity y, AccountId a, Account.Name nm, ${cf}COUNT(Id) o, SUM(GrandTotalAmount) v FROM OrderSummary WHERE ${where} GROUP BY BillingState, BillingCity, AccountId, Account.Name${cg} ORDER BY SUM(GrandTotalAmount) DESC LIMIT 300`),
    ]);
    // GROUP BY is case-insensitive but each query may surface a different spelling ("San Mateo" vs "san mateo"), so match loosely.
    const key = (r) => JSON.stringify([r.t, r.s, r.y].map((v) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim())), tops = {};
    top.forEach((r) => { const t = tops[key(r)] ||= []; if (t.length < 3) t.push({ id: r.a, name: r.nm, orders: r.o, spend: r.v || 0 }); });
    const result = {
      states: st.map((r) => ({ key: r.s ?? '(blank)', ...(country ? { country: r.t ?? null } : {}), n: r.c, orders: r.o, spend: r.v || 0 })),
      cities: city.map((r) => ({ state: r.s, city: r.y, ...(country ? { country: r.t ?? null } : {}), n: r.c, orders: r.o, spend: r.v || 0, top: tops[key(r)] || [] })),
    };
    if (st.capped || city.capped || top.capped || city.length >= 500 || top.length >= 300) capped(result.states);
    return result;
  }

  function caseDestination(r, paths) {
    const i = paths.findIndex((_, k) => r[`s${k}`] || r[`t${k}`]);
    if (i < 0) return { i, key: '(blank)', country: null };
    return { i, key: r[`s${i}`] ?? '(blank)', country: r[`t${i}`] ?? null };
  }
  function aggregateCases(rows, paths, countries) {
    const by = {}, via = {}, bump = (o, k, n) => { o[k] = (o[k] || 0) + n; };
    for (const r of rows.filter((r) => r.c)) {
      const { i, key, country } = caseDestination(r, paths);
      const x = (by[JSON.stringify([country, key])] ||= { key, ...(countries.some(Boolean) ? { country } : {}), n: 0, open: 0, closed: 0, origin: {}, type: {} });
      x.n += r.c; if (r.cl) x.closed += r.c; else x.open += r.c;
      bump(x.origin, r.o || '(none)', r.c); bump(x.type, r.t || '(none)', r.c); bump(via, i < 0 ? '(no state)' : paths[i], r.c);
    }
    return { by, via };
  }

  async function readCases(range, sc, A, hasCASE) {
    if (!hasCASE) return null;
    const paths = await caseStatePaths(), countries = await Promise.all(paths.map((p) => countryPath(describe, 'Case', p))), f = await pick('Case', ['IsClosed', 'Origin', 'Type']), AL = { IsClosed: 'cl', Origin: 'o', Type: 't' };
    const grp = [...new Set([...paths, ...countries.filter(Boolean), ...f])], cols = [...paths.map((p, i) => p + ' s' + i), ...countries.flatMap((p, i) => p ? [p + ' t' + i] : []), ...f.map((x) => x + ' ' + AL[x])].join(', ');
    const rows = await soql(`SELECT ${cols ? cols + ', ' : ''}COUNT(Id) c FROM Case WHERE CreatedDate = ${range}${A('Case')}${pre(' GROUP BY ', grp.join(', '))}`);
    const { by, via } = aggregateCases(rows, paths, countries);
    const list = Object.values(by).sort((a, b) => b.n - a.n);
    if (rows.capped) capped(list);
    return { list, paths, via, newest: list.length ? null : (await soql(`SELECT CreatedDate FROM Case${sc.clause('Case')} ORDER BY CreatedDate DESC LIMIT 1`))[0]?.CreatedDate ?? null };
  }

  async function readExceptions(range, A, hasPE) {
    if (!hasPE) return [];
    const f = await pick('ProcessException', ['Id', 'ProcessExceptionNumber', 'Category', 'Status', 'Severity', 'Priority', 'Message', 'Description', 'OrderSummaryId', 'OrderSummary.OrderNumber', 'AttachedTo.Name', 'CreatedDate']);
    return soql(`SELECT ${f.join(', ')} FROM ProcessException WHERE ${OPEN_PE} AND CreatedDate = ${range}${A('ProcessException')} ORDER BY CreatedDate DESC LIMIT 100`);
  }

  async function readStream(range, A, hasOS, recordMoney) {
    if (!hasOS) return [];
    const f = await pick('OrderSummary', currencyFields(['Id', 'OrderNumber', 'Status', 'GrandTotalAmount', 'OrderedDate', 'LastModifiedDate', 'Account.Name', 'SalesChannel.SalesChannelName', 'BillingCity', 'BillingState'], recordMoney));
    return soql(`SELECT ${f.join(', ')} FROM OrderSummary WHERE SystemModstamp = ${range}${A('OrderSummary')} ORDER BY SystemModstamp DESC LIMIT 50`);
  }

  async function readLatest(sc, hasOS) {
    return hasOS ? (await soql(`SELECT OrderedDate FROM OrderSummary${sc.clause('OrderSummary')} ORDER BY CreatedDate DESC LIMIT 1`))[0]?.OrderedDate ?? null : null;
  }

  // ---------- console read model ----------
  function readRecentStream({ A, range, newest, sc }, ok, sobject, wanted) {
    return safe(async () => {
          if (!ok) return [];
          const f = await pick(sobject, currencyFields(wanted, true));
          const a = A(sobject), list = await soql(`SELECT ${f.join(', ')} FROM ${sobject} WHERE SystemModstamp = ${range}${a} ORDER BY SystemModstamp DESC LIMIT 50`);
          if (!list.length) newest[sobject] = (await soql(`SELECT LastModifiedDate FROM ${sobject}${sc.clause(sobject)} ORDER BY SystemModstamp DESC LIMIT 1`))[0]?.LastModifiedDate ?? null;
          return list;
        });
  }

  async function readCaseStream({ hasCASE, recent }) {
    const osRel = hasCASE ? Object.entries((await describe('Case'))?.to || {}).find(([, r]) => r.length === 1 && r[0] === 'OrderSummary')?.[0] : null;
    const p = await recent(hasCASE, 'Case', ['Id', 'CaseNumber', 'Subject', 'Status', 'Priority', 'Type', 'Origin', 'IsClosed', 'Account.Name', 'CreatedDate', 'LastModifiedDate', ...(osRel ? [`${osRel}.Id`, `${osRel}.OrderNumber`] : [])]);
    if (p.ok && osRel) p.data = p.data.map(({ [osRel]: os, ...r }) => ({ ...r, OrderSummaryId: os?.Id ?? null, OrderSummary: os ? { OrderNumber: os.OrderNumber } : null }));
    return p;

  }

  async function consoleData(rangeKey, scope, recordMoney = false) {
    const range = RANGES[rangeKey] || RANGES['7d'];
    const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
    // The filters' describes and the objects' run side by side (both are schema reads, cached once read).
    const [currency, sc, [hasOS, hasFO, hasPE, hasLoc, hasODGS, hasAP, hasRO, hasSH, hasCASE]] = await Promise.all([recordMoney ? reportingCurrencyContext(k) : null, scoper(scope), Promise.all(
      ['OrderSummary', 'FulfillmentOrder', 'ProcessException', 'Location', 'OrderDeliveryGroupSummary', 'Agent_Proposal__c', 'ReturnOrder', 'Shipment', 'Case'].map(has))]), A = sc.and;
    const orderValueSelect = currency && currency.mode !== 'single' ? 'COUNT(Id) c' : 'COUNT(Id) c, SUM(GrandTotalAmount) v';

    // Each panel works out its conditions before it asks, so one that can't be filtered asks nothing.
    const kpis = safe(() => readKpis({ range, twoHoursAgo, sc, A, hasOS, hasFO, hasPE, hasAP, hasRO, orderValueSelect }));

    const statusBoard = safe(() => readStatusBoard(range, A, hasOS, hasFO));

    const network = safe(() => readNetwork(A, hasFO, hasLoc));

    const demand = safe(() => readDemand(range, A, hasODGS));

    const flows = safe(() => readFlows(range, A, hasFO));

    // Exceptions carry the order's billing geography, not its ship-to.
    const exByState = safe(() => readExByState(range, A, hasPE));

    // Customers (distinct accounts with an order in range) by the order's billing city and state, plus each city's biggest spenders for the tooltip.
    // States are counted separately: a customer billed in two cities of one state is still one customer there.
    const customersByState = safe(() => readCustomersByState(range, A, hasOS));

    // Cases by state (see caseStatePaths); `via` counts which relationship placed each case, open vs closed and top origin/type ride along for the tooltip.
    const cases = safe(() => readCases(range, sc, A, hasCASE));

    const exceptions = safe(() => readExceptions(range, A, hasPE));

    const stream = safe(() => readStream(range, A, hasOS, recordMoney));

    // Fulfillment / shipment / return streams sit beside the order stream, same range, newest activity first.
    // An empty stream also reports the newest record's date, so "nothing in range" isn't mistaken for "nothing at all".
    const newest = {};
    const recent = (...callArgs) => readRecentStream({ A, range, newest, sc }, ...callArgs);
    const foStream = recent(hasFO, 'FulfillmentOrder', ['Id', 'FulfillmentOrderNumber', 'Status', 'Type', 'FulfilledFromLocation.Name', 'FulfilledToName', 'FulfilledToCity', 'FulfilledToState', 'DeliveryMethod.Name', 'GrandTotalAmount', 'OrderSummaryId', 'OrderSummary.OrderNumber', 'LastModifiedDate']);
    const shStream = recent(hasSH, 'Shipment', ['Id', 'ShipmentNumber', 'Status', 'Provider', 'TrackingNumber', 'ShipToName', 'ShipToCity', 'ShipToState', 'ExpectedDeliveryDate', 'ActualDeliveryDate', 'FulfillmentOrder.FulfillmentOrderNumber', 'OrderSummaryId', 'OrderSummary.OrderNumber', 'LastModifiedDate']);
    const roStream = recent(hasRO, 'ReturnOrder', ['Id', 'ReturnOrderNumber', 'Status', 'GrandTotalAmount', 'Account.Name', 'OrderSummaryId', 'OrderSummary.OrderNumber', 'CreatedDate', 'LastModifiedDate']);

    // Cases link to orders through whichever single-target OrderSummary lookup the org has (often custom); rows are
    // normalized to OrderSummaryId / OrderSummary.OrderNumber so the stream can open the order like the other tabs.
    const caseStream = (() => readCaseStream({ hasCASE, recent }))();

    const latest = safe(() => readLatest(sc, hasOS));
    const [currencyMoney, kp, sb, net, dem, fl, exs, cu, cs, ex, st, fos, shs, ros, css, lt] = await Promise.all([currency && currency.mode !== 'single' ? k.mapMoney(currency, range, sc) : null, kpis, statusBoard, network, demand, flows, exByState, customersByState, cases, exceptions, stream, foStream, shStream, roStream, caseStream, latest]);
    if (currencyMoney) applyConsoleCurrency(currencyMoney, kp, cu, currency);
    return { ...(currency && { currency, currencyMoney }), range: rangeKey, scope: sc.scope, objects: { OrderSummary: hasOS, FulfillmentOrder: hasFO, ProcessException: hasPE, Location: hasLoc, Agent_Proposal__c: hasAP, ReturnOrder: hasRO, Shipment: hasSH, Case: hasCASE },
      kpis: kp, statusBoard: sb, network: net, demand: dem, flows: fl, exByState: exs, customers: cu, cases: cs, exceptions: ex, stream: st, foStream: fos, shStream: shs, roStream: ros, caseStream: css, streamNewest: newest, latestOrder: lt.ok ? lt.data : null, at: new Date().toISOString() };
  }

  async function filterOptions() {
    const [osF, hasWS, hasSC] = await Promise.all([pick('OrderSummary', ['SalesStoreId', 'SalesChannelId']), has('WebStore'), has('SalesChannel')]);
    const [stores, channels] = await Promise.all([
      osF.includes('SalesStoreId') && hasWS ? soql('SELECT Id, Name FROM WebStore ORDER BY Name LIMIT 200') : null,
      osF.includes('SalesChannelId') && hasSC ? soql('SELECT Id, SalesChannelName FROM SalesChannel ORDER BY SalesChannelName LIMIT 200') : null]);
    return { stores: stores && stores.map((r) => ({ id: r.Id, name: r.Name || r.Id })), channels: channels && channels.map((r) => ({ id: r.Id, name: r.SalesChannelName || r.Id })) };
  }

  async function orgCountry() {
    const fields = await pick('Organization', ['CountryCode', 'Country']);
    if (!fields.length) return null;
    const [org] = await soql(`SELECT ${fields.join(', ')} FROM Organization LIMIT 1`);
    return org ? { code: org.CountryCode?.trim() || null, name: org.Country?.trim() || null } : null;
  }

  return { consoleData, outsideUs, filterOptions, routes: [
    ['/api/console/outside', (m, q) => outsideUs(q('range'), q('country'), scopeOf(q))],
    ['/api/console', (m, q) => consoleData(q('range'), scopeOf(q), q('money') === 'record')],
    ['/api/console/org-country', () => orgCountry()],
    ['/api/filters', () => filterOptions()],
  ] };
}
