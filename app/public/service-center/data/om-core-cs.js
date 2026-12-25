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
// OM Service Console's reads about a customer and their orders (/api/cs/*): conversations on every channel, cases and exceptions,
// spend by year, and one order as its action panels need it (csOrder). Part of the read model (om-core.js); every change
// goes through om-actions.js, never here.
import { ID_RE, PE_OPEN, NOT_CANCELED, YEAR, REASON_FALLBACK, REASON_HIDDEN, reasonsFor, relField } from '../../shared/data/om-reads.js';
import { bundlesOf, bundleIndex, latestDelivery, groupFoLines } from '../../shared/data/om-bundles.js';
import { policyFor, deliveriesOf, discountedSince, currentPrincipalFlags, ADJUSTMENT_HISTORY_FIELDS, creditRoom, moneyState } from '../../shared/data/om-rules.js';
import { plainText, idList, notFound, bad, okId } from '../../shared/data/om-core-util.js';
import { POLICY_SHIPMENT } from '../../shared/data/display-facts.js';

export function csReads(k) {
  const { soql, allRows, describe, pick, ORDER_LINES, instanceUrl, apiVersion, caseOrderRel } = k;
  const serviceChat = (...a) => k.serviceChat(...a);
  const relRows = (...a) => k.relRows(...a);
  const policyBook = (...a) => k.policyBook(...a);
  const shipmentsOf = (...a) => k.shipmentsOf(...a);
  const cardsOf = (...a) => k.cardsOf(...a), storeGateway = (...a) => k.storeGateway(...a);
  // The detail page uses null for a failed read. The shared map marks failure for each affected order.
  async function moneyFacts([order], options) {
    const facts = await k.moneyFacts([order], options);
    return facts.get(order.Id) === null ? null : facts;
  }
  // ---------- customer service app (app/public/service) ----------
  // Reads behind OM Service Console: the conversation timeline, an order as the action panels need it, and what an order on behalf
  // needs (stores, products with the store's price, addresses, the cart). Every change goes through om-actions.js, never here.
  const STD_REASONS = REASON_FALLBACK.change;
  const clip = (s, n = 220) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

  // Every channel the org has, as one newest-first list. Chats, messaging and email also reach the customer through their cases.
  async function csConversations(id) {
    const [acF, csD, lcD, msD, emD, vcD] = await Promise.all([pick('Account', ['Id', 'PersonContactId']),
      describe('Case'), describe('LiveChatTranscript'), describe('MessagingSession'), describe('EmailMessage'), describe('VoiceCall')]);
    if (!acF.length) throw notFound('Account is not available in this org');
    const [acc] = await soql(`SELECT ${acF.join(', ')} FROM Account WHERE Id = '${id}'`);
    if (!acc) throw notFound('Account not found');
    const pc = ID_RE.test(acc.PersonContactId || '') ? acc.PersonContactId : null;
    const where = (d, conds) => conds.filter(([f, v]) => v && d?.fields.has(f)).map(([f, v]) => (v.startsWith('(') ? `${f} IN ${v}` : `${f} = '${v}'`)).join(' OR ');
    const csF = await pick('Case', ['Id', 'CaseNumber', 'Subject', 'Status', 'Origin', 'Type', 'Priority', 'IsClosed', 'CreatedDate', 'ClosedDate', 'Owner.Name']);
    const csW = where(csD, [['AccountId', id], ['ContactId', pc]]);
    const cases = csW && csF.includes('Id') ? await soql(`SELECT ${csF.join(', ')} FROM Case WHERE ${csW} ORDER BY CreatedDate DESC LIMIT 20`).catch(() => []) : [];
    const ids = idList(cases.map((c) => c.Id)), inCases = ids ? `(${ids})` : null, caseNo = Object.fromEntries(cases.map((c) => [c.Id, c.CaseNumber]));
    const [lcF, msF, emF, vcF] = await Promise.all([
      pick('LiveChatTranscript', ['Id', 'Name', 'Status', 'StartTime', 'EndTime', 'CreatedDate', 'Owner.Name', 'CaseId']),
      pick('MessagingSession', ['Id', 'Name', 'Status', 'Origin', 'StartTime', 'EndTime', 'CreatedDate', 'Owner.Name', 'CaseId', 'MessagingChannel.MasterLabel', 'MessagingChannel.MessageType']),
      pick('EmailMessage', ['Id', 'Subject', 'FromName', 'FromAddress', 'ToAddress', 'Incoming', 'MessageDate', 'Status', 'ParentId', 'TextBody', 'CreatedDate']),
      pick('VoiceCall', ['Id', 'Name', 'CallType', 'CallStartDateTime', 'CallEndDateTime', 'CallDurationInSeconds', 'CallDisposition', 'RelatedRecordId', 'Owner.Name', 'CreatedDate'])]);
    const run = (d, f, obj, w, order = 'CreatedDate') => (d && w && f.includes('Id') ? soql(`SELECT ${f.join(', ')} FROM ${obj} WHERE ${w} ORDER BY ${order} DESC LIMIT 15`).catch(() => []) : []);
    const [chats, msgs, emails, calls] = await Promise.all([
      run(lcD, lcF, 'LiveChatTranscript', where(lcD, [['AccountId', id], ['ContactId', pc], ['CaseId', inCases]])),
      run(msD, msF, 'MessagingSession', where(msD, [['EndUserAccountId', id], ['EndUserContactId', pc], ['CaseId', inCases]])),
      run(emD, emF, 'EmailMessage', where(emD, [['ParentId', inCases], ['RelatedToId', id]])),
      run(vcD, vcF, 'VoiceCall', where(vcD, [['RelatedRecordId', id], ['RelatedRecordId', inCases]]))]);
    const kase = (cid) => (cid ? { id: cid, number: caseNo[cid] ?? null } : null);
    const items = [
      ...cases.map((c) => ({ kind: 'case', id: c.Id, at: c.CreatedDate, title: c.Subject || 'Case', ref: c.CaseNumber, status: c.Status ?? null, open: !c.IsClosed,
        channel: c.Origin ?? null, who: c.Owner?.Name ?? null, snippet: [c.Type, c.Priority && `${c.Priority} priority`].filter(Boolean).join(' · ') || null, case: null })),
      ...chats.map((c) => ({ kind: 'chat', id: c.Id, at: c.StartTime || c.CreatedDate, title: 'Chat', ref: c.Name, status: c.Status ?? null, channel: 'Chat', who: c.Owner?.Name ?? null, snippet: null, case: kase(c.CaseId) })),
      ...msgs.map((m) => ({ kind: 'messaging', id: m.Id, at: m.StartTime || m.CreatedDate, title: m.MessagingChannel?.MasterLabel || 'Messaging', ref: m.Name, status: m.Status ?? null,
        channel: m.MessagingChannel?.MessageType || m.Origin || 'Messaging', who: m.Owner?.Name ?? null, snippet: null, case: kase(m.CaseId) })),
      ...emails.map((e) => ({ kind: 'email', id: e.Id, at: e.MessageDate || e.CreatedDate, title: e.Subject || '(no subject)', ref: null, status: e.Status ?? null, channel: 'Email',
        who: e.Incoming ? (e.FromName || e.FromAddress || 'Customer') : (e.FromName || 'Agent'), incoming: !!e.Incoming, snippet: e.TextBody ? clip(e.TextBody) : null, case: kase(e.ParentId) })),
      ...calls.map((v) => ({ kind: 'call', id: v.Id, at: v.CallStartDateTime || v.CreatedDate, title: `${v.CallType || 'Phone'} call`, ref: v.Name ?? null, status: v.CallDisposition ?? null, channel: 'Phone',
        who: v.Owner?.Name ?? null, snippet: v.CallDurationInSeconds ? `${Math.round(v.CallDurationInSeconds / 60) || 1} min` : null, case: kase(ID_RE.test(v.RelatedRecordId || '') && caseNo[v.RelatedRecordId] ? v.RelatedRecordId : null) }))]
      .filter((x) => x.at).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 40);
    return { items, objects: { Case: !!csD, LiveChatTranscript: !!lcD, MessagingSession: !!msD, EmailMessage: !!emD, VoiceCall: !!vcD }, at: new Date().toISOString() };
  }

  // One conversation in full, read when an agent expands it. Entries use parseTranscript's shape, so one renderer shows them all.
  async function csConversation(kind, id) {
    if (kind === 'chat') return serviceChat(id);
    if (kind === 'messaging') {
      const f = await pick('ConversationEntry', ['Id', 'ActorName', 'ActorType', 'Message', 'EntryTime', 'EntryType', 'Seq', 'ConversationId']);
      if (!f.includes('ConversationId')) return { entries: null, note: 'Messaging transcripts are not available in this org' };
      const rows = await soql(`SELECT ${f.join(', ')} FROM ConversationEntry WHERE ConversationId = '${id}' ORDER BY ${f.includes('EntryTime') ? 'EntryTime' : 'CreatedDate'} ASC LIMIT 200`);
      return { entries: rows.filter((r) => r.Message).map((r) => ({ kind: /system/i.test(r.ActorType || '') ? 'system' : 'message', at: r.EntryTime ?? null, who: r.ActorName || r.ActorType || '', text: r.Message })), recordUrl: `${instanceUrl()}/lightning/r/MessagingSession/${id}/view` };
    }
    if (kind === 'email') {
      const f = await pick('EmailMessage', ['Id', 'Subject', 'FromName', 'FromAddress', 'ToAddress', 'CcAddress', 'MessageDate', 'Incoming', 'TextBody', 'HtmlBody']);
      if (!f.includes('Id')) throw notFound('Email is not available in this org');
      const [e] = await soql(`SELECT ${f.join(', ')} FROM EmailMessage WHERE Id = '${id}'`);
      if (!e) throw notFound('Email not found');
      const body = e.TextBody || (e.HtmlBody ? plainText(e.HtmlBody.replace(/<br\s*\/?>|<\/p>/gi, '\n')) : '');
      const { TextBody, HtmlBody, ...email } = e;
      return { email, entries: [{ kind: 'message', at: e.MessageDate ?? null, who: e.Incoming ? (e.FromName || e.FromAddress) : (e.FromName || 'Agent'), text: String(body).slice(0, 8000) }], recordUrl: `${instanceUrl()}/lightning/r/EmailMessage/${id}/view` };
    }
    if (kind === 'case') {
      const [f, cf] = await Promise.all([pick('Case', ['Id', 'CaseNumber', 'Subject', 'Description', 'Status', 'CreatedDate']), pick('CaseComment', ['Id', 'CommentBody', 'CreatedDate', 'CreatedBy.Name', 'IsPublished', 'ParentId'])]);
      const [[c], comments] = await Promise.all([soql(`SELECT ${f.join(', ')} FROM Case WHERE Id = '${id}'`),
        cf.includes('ParentId') ? soql(`SELECT ${cf.join(', ')} FROM CaseComment WHERE ParentId = '${id}' ORDER BY CreatedDate ASC LIMIT 50`).catch(() => []) : []]);
      if (!c) throw notFound('Case not found');
      return { entries: [...(c.Description ? [{ kind: 'message', at: c.CreatedDate, who: 'Description', text: String(c.Description).slice(0, 8000) }] : []),
        ...comments.map((x) => ({ kind: 'message', at: x.CreatedDate, who: x.CreatedBy?.Name || 'Comment', text: x.CommentBody || '' }))], recordUrl: `${instanceUrl()}/lightning/r/Case/${id}/view` };
    }
    throw Object.assign(new Error('Unknown conversation'), { code: 400 });
  }

  // Process exceptions repeat by the thousand on one order, so they're read as groups (order, category, status) with the
  // newest rows of each attached. Open groups come first, then the newest.
  async function peGroups(where, { groups: G = 200, rows: R = 200 } = {}) {
    const d = await describe('ProcessException');
    if (!d?.fields.has('OrderSummaryId') || !d.rels.has('OrderSummary') || !d.fields.has('Category')) return null;
    const f = await pick('ProcessException', ['Id', 'ProcessExceptionNumber', 'Category', 'Status', 'Severity', 'Priority', 'Message', 'Description', 'CreatedDate', 'LastModifiedDate',
      'OrderSummaryId', 'OrderSummary.OrderNumber', 'AttachedToId', 'AttachedTo.Name', 'AttachedTo.Type', 'CaseId', 'Case.CaseNumber', 'Owner.Name']);
    const [groups, rows] = await Promise.all([
      soql(`SELECT OrderSummaryId o, OrderSummary.OrderNumber n, Category k, Status s, COUNT(Id) c, MAX(CreatedDate) l FROM ProcessException WHERE ${where} GROUP BY OrderSummaryId, OrderSummary.OrderNumber, Category, Status ORDER BY MAX(CreatedDate) DESC LIMIT ${G}`),
      soql(`SELECT ${f.join(', ')} FROM ProcessException WHERE ${where} ORDER BY CreatedDate DESC LIMIT ${R}`)]);
    const key = (o, k, s) => `${o}|${k ?? ''}|${s ?? ''}`, by = new Map();
    for (const r of rows) { const k = key(r.OrderSummaryId, r.Category, r.Status); if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
    const shape = (r) => ({ id: r.Id, number: r.ProcessExceptionNumber ?? null, status: r.Status ?? null, severity: r.Severity ?? null, priority: r.Priority ?? null, message: r.Message ?? null, description: r.Description ?? null,
      at: r.CreatedDate, updated: r.LastModifiedDate ?? null, attachedTo: r.AttachedToId ? { id: r.AttachedToId, name: r.AttachedTo?.Name ?? null, type: r.AttachedTo?.Type ?? null } : null,
      case: r.CaseId ? { id: r.CaseId, number: r.Case?.CaseNumber ?? null } : null, owner: r.Owner?.Name ?? null });
    const list = groups.map((g) => { const rs = by.get(key(g.o, g.k, g.s)) || [];
      return { order: { id: g.o, number: g.n ?? null }, category: g.k ?? null, status: g.s ?? null, open: PE_OPEN.includes(g.s), count: g.c, at: g.l,
        severity: rs[0]?.Severity ?? null, priority: rs[0]?.Priority ?? null, message: rs[0]?.Message ?? null, description: rs[0]?.Description ?? null, rows: rs.slice(0, 10).map(shape) }; })
      .sort((a, b) => Number(b.open) - Number(a.open) || String(b.at).localeCompare(String(a.at)));
    return { groups: list, open: list.filter((g) => g.open).reduce((s, g) => s + g.count, 0), total: list.reduce((s, g) => s + g.count, 0), truncated: groups.length >= G || !!groups.capped };
  }
  // Cases by any of the given conditions (account, person contact, order), open first, then newest.
  async function caseList(conds, limit) {
    const [csD, rel] = await Promise.all([describe('Case'), caseOrderRel()]);
    if (!csD?.fields.has('IsClosed')) return null;
    const osField = relField(rel);
    const f = await pick('Case', ['Id', 'CaseNumber', 'Subject', 'Status', 'Priority', 'Type', 'Origin', 'Reason', 'IsClosed', 'CreatedDate', 'ClosedDate', 'LastModifiedDate', 'Owner.Name',
      ...(rel ? [osField, `${rel}.OrderNumber`] : [])]);
    const w = conds({ d: csD, rel, osField }).filter(Boolean);
    if (!w.length) return [];
    const rows = await soql(`SELECT ${f.join(', ')} FROM Case WHERE ${w.join(' OR ')} ORDER BY IsClosed ASC, CreatedDate DESC LIMIT ${limit}`);
    const out = rows.map((c) => { const { [rel]: os, attributes, ...x } = c; return { ...x, order: osField && c[osField] ? { id: c[osField], number: os?.OrderNumber ?? null } : null }; });
    return rows.capped || rows.length >= limit ? Object.defineProperty(out, 'truncated', { value: true }) : out;
  }

  // Everything open or recent on a customer for the service app's Cases and Exceptions tabs.
  async function csCases(id) {
    const [acF, osD] = await Promise.all([pick('Account', ['Id', 'PersonContactId']), describe('OrderSummary')]);
    if (!acF.length) throw notFound('Account is not available in this org');
    const [acc] = await soql(`SELECT ${acF.join(', ')} FROM Account WHERE Id = '${id}'`);
    if (!acc) throw notFound('Account not found');
    const pc = ID_RE.test(acc.PersonContactId || '') ? acc.PersonContactId : null;
    const list = await caseList(({ d, rel }) => [d.fields.has('AccountId') && `AccountId = '${id}'`, pc && d.fields.has('ContactId') && `ContactId = '${pc}'`,
      rel && osD?.fields.has('AccountId') && `${rel}.AccountId = '${id}'`], 50);
    if (!list) return { cases: null };
    return { cases: list, open: list.filter((c) => !c.IsClosed).length, closed: list.filter((c) => c.IsClosed).length, truncated: !!list.truncated, at: new Date().toISOString() };
  }
  async function csExceptions(id) {
    const g = await peGroups(`OrderSummary.AccountId = '${id}' AND CreatedDate = ${YEAR}`);
    return g ? { ...g, at: new Date().toISOString() } : { groups: null };
  }

  // Spend by year for the customer page: one grouped query, with cancelled orders left out as lifetime spend leaves them out.
  async function csYears(id) {
    const d = await describe('OrderSummary');
    if (!d?.fields.has('AccountId') || !d.fields.has('GrandTotalAmount')) return { years: null };
    const od = d.fields.has('OrderedDate') ? 'OrderedDate' : 'CreatedDate';
    const rows = await soql(`SELECT CALENDAR_YEAR(${od}) y, COUNT(Id) n, SUM(GrandTotalAmount) a FROM OrderSummary WHERE AccountId = '${id}' AND ${NOT_CANCELED} GROUP BY CALENDAR_YEAR(${od}) ORDER BY CALENDAR_YEAR(${od})`);
    return { years: rows.filter((r) => r.y != null).map((r) => ({ year: r.y, orders: r.n, amount: r.a ?? 0 })) };
  }

  async function orderFields() {
    const [osF, oisF, dgF, opsF, chF, reasonD, foF, foliF, roF, roliF, locF, roliD, taxF, adjF, cmF, pcF, pcD, shF, shD, mdF] = await Promise.all([
      pick('OrderSummary', ['Id', 'OriginalOrderId', 'OrderNumber', 'Status', 'OrderLifeCycleType', 'CurrencyIsoCode', 'OrderedDate', 'CreatedDate', 'AccountId', 'Account.Name', 'SalesStoreId', 'SalesStore.Name',
        'SalesChannel.SalesChannelName', 'Pricebook2Id', 'GrandTotalAmount', 'TotalAdjustedProductAmount', 'TotalAdjustedDeliveryAmount', 'TotalTaxAmount', 'LastModifiedDate', 'BillingEmailAddress', 'BillingPhoneNumber',
        'BillingStreet', 'BillingCity', 'BillingState', 'BillingPostalCode', 'BillingCountry']),
      pick('OrderItemSummary', ['Id', 'Name', 'ProductCode', 'Product2Id', 'Product2.Name', 'Product2.StockKeepingUnit', 'TypeCode', 'Status', 'Quantity', 'QuantityOrdered', 'QuantityCanceled', 'QuantityFulfilled',
        'QuantityReturned', 'QuantityAvailableToCancel', 'QuantityAvailableToReturn', 'UnitPrice', 'ListPrice', 'TotalLineAmount', 'AdjustedLineAmount', 'TotalPrice', 'TotalTaxAmount', 'OrderDeliveryGroupSummaryId', 'PricebookEntryId',
        'Type', 'QuantityAllocated', 'QuantityAvailableToFulfill', 'QuantityAvailableToReship', 'QuantityReturnInitiated', 'OriginalOrderItem.UnitPrice', 'OriginalOrderItem.TotalLineAmount', 'OriginalOrderItem.Quantity', 'MainOrderItemSummaryId', 'CreatedDate']),
      pick('OrderDeliveryGroupSummary', ['Id', 'DeliverToName', 'DeliverToStreet', 'DeliverToCity', 'DeliverToState', 'DeliverToPostalCode', 'DeliverToCountry', 'EmailAddress', 'PhoneNumber', 'OrderDeliveryMethodId', 'OrderDeliveryMethod.Name', 'GrandTotalAmount']),
      pick('OrderPaymentSummary', ['Id', 'Method', 'Type', 'Status', 'AuthorizationAmount', 'CapturedAmount', 'RefundedAmount', 'BalanceAmount', 'AvailableToRefundAmount']),
      pick('OrderItemSummaryChange', ['Id', 'ChangeType', 'Reason', 'CreatedDate', 'OrderItemSummaryId', 'ChangeOrderId', 'OrderSummaryId']),
      describe('OrderItemSummaryChange'),
      // What the returns and fulfillment actions work on: the order's fulfillment orders and return orders, with their lines,
      // and the locations a fulfillment order can come from (those Omnichannel Inventory knows, by their external reference).
      pick('FulfillmentOrder', ['Id', 'FulfillmentOrderNumber', 'Status', 'StatusCategory', 'Type', 'FulfilledFromLocationId', 'FulfilledFromLocation.Name', 'DeliveryMethodId', 'DeliveryMethod.Name', 'IsReship', 'CreatedDate', 'ClosedDate', 'OrderSummaryId',
        'GrandTotalAmount']),
      pick('FulfillmentOrderLineItem', ['Id', 'FulfillmentOrderId', 'OrderItemSummaryId', 'Quantity', 'OriginalQuantity', 'RejectedQuantity', 'Type', 'TypeCode']),
      pick('ReturnOrder', ['Id', 'ReturnOrderNumber', 'Status', 'LifeCycleType', 'CreatedDate', 'OrderSummaryId']),
      pick('ReturnOrderLineItem', ['Id', 'ReturnOrderId', 'OrderItemSummaryId', 'QuantityExpected', 'QuantityReceived', 'QuantityRejected', 'QuantityReturned', 'ReasonForReturn', 'ReasonForRejection', 'Type', 'TypeCode', 'ChangeOrderItemId']),
      pick('Location', ['Id', 'Name', 'LocationType', 'ExternalReference', 'IsInventoryLocation']),
      describe('ReturnOrderLineItem'),
      // Each line's tax lines and adjustments, which an edit can change too.
      pick('OrderItemTaxLineItemSummary', ['Id', 'OrderItemSummaryId', 'Name', 'Type', 'Rate', 'Amount', 'TaxEffectiveDate', 'OrderItemAdjustmentLineSummaryId', 'OriginalOrderItemTaxLineItem.Amount', 'OriginalOrderItemTaxLineItem.OrderItem.OrderId']),
      pick('OrderItemAdjustmentLineSummary', ['Id', 'OrderItemSummaryId', 'Name', 'Amount', 'Description', 'AdjustmentCause.Name', 'CreatedDate']),
      // Where the money can go: the order's credit memos with something left, and the payment credits that hold a refund as store credit.
      pick('CreditMemo', ['Id', 'DocumentNumber', 'TotalAmountWithTax', 'Balance', 'ReferenceEntityId']),
      pick('PaymentCredit', ['Id', 'PaymentCreditNumber', 'CreditType', 'Amount', 'Balance', 'CreditMemoId', 'OrderPaymentSummaryId']),
      describe('PaymentCredit'),
      // When each line was delivered, for the return policy's window; and the carriers a shipment can name, for Mark fulfilled.
      pick('Shipment', POLICY_SHIPMENT), describe('Shipment'),
      // Each delivery method's own charge product, which a new ship-to's delivery charge goes on.
      pick('OrderDeliveryMethod', ['Id', 'Name', 'ProductId', 'Product.Name'])]);
    return { osF, oisF, dgF, opsF, chF, reasonD, foF, foliF, roF, roliF, locF, roliD, taxF, adjF, cmF, pcF, pcD, shF, shD, mdF };
  }

  // A big order has thousands of lines (and as many tax lines and fulfillment lines), so those reads page past 2,000.
  const every = (fields, from, where, max = ORDER_LINES) => (fields.includes('Id') ? allRows(fields, from, where, max) : soql(`SELECT ${fields.join(', ')} FROM ${from} WHERE ${where} LIMIT 2000`));

  async function readOrderHeader(id, { osF, oisF, dgF, opsF, chF, mdF }) {
    if (!osF.includes('Id')) throw notFound('Order Summaries are not available in this org');
    const [[o], lines, groups, pays, changes, methods] = await Promise.all([
      soql(`SELECT ${osF.join(', ')} FROM OrderSummary WHERE Id = '${id}'`),
      oisF.includes('Id') ? every(oisF, 'OrderItemSummary', `OrderSummaryId = '${id}'`) : [],
      dgF.includes('Id') ? soql(`SELECT ${dgF.join(', ')} FROM OrderDeliveryGroupSummary WHERE OrderSummaryId = '${id}' LIMIT 20`).catch(() => []) : [],
      opsF.includes('Id') ? soql(`SELECT ${opsF.join(', ')} FROM OrderPaymentSummary WHERE OrderSummaryId = '${id}' LIMIT 10`).catch(() => []) : [],
      chF.includes('OrderSummaryId') ? soql(`SELECT ${chF.join(', ')} FROM OrderItemSummaryChange WHERE OrderSummaryId = '${id}' ORDER BY CreatedDate DESC LIMIT 20`).catch(() => []) : [],
      soql(`SELECT ${(mdF.includes('Id') && mdF.includes('Name') ? mdF : ['Id', 'Name']).join(', ')} FROM OrderDeliveryMethod WHERE IsActive = true ORDER BY Name LIMIT 50`).catch(() => [])]);
    if (!o) throw notFound('Order Summary not found');
    return { o, lines, groups, pays, changes, methods };
  }

  async function readOrderDetails(id, lines, fields) {
    const { foF, foliF, roF, roliF, locF, taxF, adjF, cmF } = fields;
    const none = () => [];
    const [fos, folis, ros, rolis, locs, taxes, adjs, memoRows, rels] = await Promise.all([
      foF.includes('OrderSummaryId') ? soql(`SELECT ${foF.join(', ')} FROM FulfillmentOrder WHERE OrderSummaryId = '${id}' ORDER BY CreatedDate LIMIT 50`).catch(none) : [],
      foliF.includes('FulfillmentOrderId') ? every(foliF, 'FulfillmentOrderLineItem', `FulfillmentOrder.OrderSummaryId = '${id}' AND TypeCode = 'Product'`).catch(none) : [],
      roF.includes('OrderSummaryId') ? soql(`SELECT ${roF.join(', ')} FROM ReturnOrder WHERE OrderSummaryId = '${id}' ORDER BY CreatedDate DESC LIMIT 20`).catch(none) : [],
      roliF.includes('ReturnOrderId') ? every(roliF, 'ReturnOrderLineItem', `ReturnOrder.OrderSummaryId = '${id}'`).catch(none) : [],
      locF.includes('ExternalReference') ? soql(`SELECT ${locF.join(', ')} FROM Location WHERE ExternalReference != null ORDER BY Name LIMIT 100`).catch(none) : [],
      // A line can have several tax lines (state, county, city) and discounts.
      taxF.includes('OrderItemSummaryId') ? every(taxF, 'OrderItemTaxLineItemSummary', `OrderItemSummary.OrderSummaryId = '${id}'`, ORDER_LINES * 3).catch(() => null) : null,
      orderAdjustments(id, adjF),
      ['Id', 'Balance', 'ReferenceEntityId'].every((x) => cmF.includes(x)) ? soql(`SELECT ${cmF.join(', ')} FROM CreditMemo WHERE ReferenceEntityId = '${id}' AND Balance > 0 ORDER BY CreatedDate LIMIT 50`).catch(none) : [],
      // A bundle's links, when the order has one (some line is a part).
      lines.some((l) => l.MainOrderItemSummaryId) ? relRows(id) : []]);
    const credits = await readOrderCredits(id, memoRows, fields);
    return { fos, folis, ros, rolis, locs, taxes, adjs, memoRows, rels, ...credits };
  }

  async function orderAdjustments(id, fields) {
    if (!ADJUSTMENT_HISTORY_FIELDS.every((field) => fields.includes(field))) return null;
    try {
      return await every(fields, 'OrderItemAdjustmentLineSummary', `OrderItemSummary.OrderSummaryId = '${id}'`, ORDER_LINES * 3);
    } catch (error) {
      console.warn('Order adjustment history could not be read', { orderSummaryId: id, object: 'OrderItemAdjustmentLineSummary', status: error?.code });
      return null;
    }
  }

  async function readOrderCredits(id, memoRows, { pcD, pcF }) {
    // The order's payment credits: those on its payment summaries, and any on one of its open memos (a credit made without a
    // payment summary, or on another order's, still counts). A failed read is `creditsFailed`, not "none".
    let creditsFailed = false;
    const creditWhere = [pcF.includes('OrderPaymentSummaryId') && `OrderPaymentSummary.OrderSummaryId = '${id}'`,
      pcF.includes('CreditMemoId') && memoRows.length && `CreditMemoId IN (${memoRows.map((m) => `'${m.Id}'`).join(', ')})`].filter(Boolean);
    const creditRows = pcD && pcF.includes('Id') && creditWhere.length
      ? await soql(`SELECT ${pcF.join(', ')} FROM PaymentCredit WHERE ${creditWhere.join(' OR ')} ORDER BY CreatedDate LIMIT 50`).catch(() => { creditsFailed = true; return []; }) : [];
    return { creditRows, creditsFailed };
  }

  async function readOrderContext(id, o, shF) {
    // SalesStore is polymorphic, so SalesStore.Type would be the object's type; the store's own Type (B2C, B2B, B2CE) is on WebStore.
    // What it's paid, held and owed (moneyState), and what a payment could be taken on. A failed read leaves the order without
    // money (`moneyFailed`), never with a guess.
    const [[ws], exceptions, cases, book, ships, mf, gatewayId] = await Promise.all([
      ID_RE.test(o.SalesStoreId || '') && o.SalesStoreId.startsWith('0ZE') ? soql(`SELECT Id, Name, Type FROM WebStore WHERE Id = '${o.SalesStoreId}'`).catch(() => []) : [],
      peGroups(`OrderSummaryId = '${id}'`, { groups: 50, rows: 100 }).catch(() => null),
      caseList(({ osField }) => [osField && `${osField} = '${id}'`], 20).catch(() => null),
      // The store's return, cancel and adjustment policies, which the panels check before a preview. A failed read is
      // `policyState: 'error'`, never "no policies": what they'd govern is refused until the order is read again.
      policyBook().catch(() => null),
      shipmentsOf(shF, id),
      moneyFacts([o], { holds: true }).catch(() => null),
      storeGateway(o.SalesStoreId).catch(() => null)]);
    const facts = mf?.get(o.Id) || null, cards = facts ? await cardsOf(facts.payments).catch(() => []) : [];
    const money = facts ? moneyState(facts) : null;
    return { ws, exceptions, cases, book, ships, money, moneyFailed: mf === null, cards, gatewayId };
  }

  // Describes may omit fields. Keep a missing value as null unless the public view uses a zero count.
  const optional = (value) => value ?? null;
  const number = (value, fallback = null) => value == null ? fallback : Number(value);

  function groupRowsByLine(rows) {
    const result = new Map();
    for (const row of rows) {
      const id = row.OrderItemSummaryId;
      if (!result.has(id)) result.set(id, []);
      result.get(id).push(row);
    }
    return result;
  }

  function orderLines(lines, taxes, adjs, delivered, oisF) {
    const taxesOf = groupRowsByLine(taxes || []), adjsOf = groupRowsByLine(adjs || []);
    const parted = oisF.includes('MainOrderItemSummaryId');
    return lines.map((l) => ({ id: l.Id, ...currentPrincipalFlags(l), ...(parted && { partOf: optional(l.MainOrderItemSummaryId) }), name: l.Product2?.Name || l.Name || l.ProductCode || 'Item', code: optional(l.ProductCode), sku: optional(l.Product2?.StockKeepingUnit), productId: optional(l.Product2Id),
      type: l.TypeCode ?? 'Product', status: optional(l.Status), qty: number(l.Quantity ?? l.QuantityOrdered), ordered: number(l.QuantityOrdered), canceled: number(l.QuantityCanceled, 0), fulfilled: number(l.QuantityFulfilled, 0),
      returned: number(l.QuantityReturned, 0), cancelable: number(l.QuantityAvailableToCancel, 0), returnable: number(l.QuantityAvailableToReturn, 0), unitPrice: number(l.UnitPrice), listPrice: number(l.ListPrice),
      lineAmount: number(l.TotalLineAmount), adjusted: number(l.AdjustedLineAmount), total: number(l.TotalPrice), tax: number(l.TotalTaxAmount), groupId: optional(l.OrderDeliveryGroupSummaryId), pricebookEntryId: optional(l.PricebookEntryId),
      lineType: optional(l.Type), allocated: number(l.QuantityAllocated), toFulfill: number(l.QuantityAvailableToFulfill), toReship: number(l.QuantityAvailableToReship),
      // When it came onto the order: a line Edit or Swap added starts its own cancel window (cancelStart in om-rules.js).
      createdAt: optional(l.CreatedDate),
      // Still on a return order. Order Management counts what's already returned in QuantityReturnInitiated too.
      returnInitiated: Math.max(0, number(l.QuantityReturnInitiated, 0) - number(l.QuantityReturned, 0)),
      taxLines: (taxesOf.get(l.Id) || []).map((t) => ({ id: t.Id, name: optional(t.Name), type: optional(t.Type), rate: number(t.Rate), amount: number(t.Amount), date: optional(t.TaxEffectiveDate), adjustmentId: optional(t.OrderItemAdjustmentLineSummaryId) })),
      adjustments: (adjsOf.get(l.Id) || []).map((a) => ({ id: a.Id, name: optional(a.Name), amount: number(a.Amount), note: optional(a.Description), cause: optional(a.AdjustmentCause?.Name) })),
      // Change orders can modify only lines still in Ordered status (not yet allocated to fulfilment): a product, or the
      // delivery charge (waiving shipping, say).
      editable: /^ordered$/i.test(l.Status || ''),
      // For the policies: when it reached the customer, and its price on the original order.
      deliveredAt: optional(delivered[l.Id]?.at), delivery: optional(delivered[l.Id]?.how), originalUnit: number(l.OriginalOrderItem?.UnitPrice) }));
  }

  function orderBundles(products, rels) {
    // A bundle (or a set, or an add-on) is one item: its main line with its parts (om-bundles.js). Its lines carry `bundleId`,
    // count toward what an action can do only as whole bundles, and were delivered when the last of them was.
    const bundles = bundlesOf(products, rels), inBundle = bundleIndex(bundles), lineById = new Map(products.map((l) => [l.id, l])), lastIn = latestDelivery(bundles, lineById);
    for (const l of products) if (inBundle.has(l.id)) Object.assign(l, { bundleId: inBundle.get(l.id), deliveredAt: lastIn.get(l.id) });
    const free = products.filter((l) => !inBundle.has(l.id)), unitHas = (k) => free.some((l) => (l[k] ?? 0) > 0) || bundles.some((b) => b[k] > 0);
    const unitsOn = (ls, qty) => (bundles.length ? { bundles: groupFoLines(ls.map((x) => ({ id: x.id, orderItemSummaryId: x.orderItemSummaryId, qty: qty(x) })), bundles).units } : {});
    return { bundles, unitHas, unitsOn };
  }

  function orderStore(o, ws) {
    return o.SalesStoreId ? { id: o.SalesStoreId, name: ws?.Name ?? o.SalesStore?.Name ?? null, type: ws?.Type ?? null } : null;
  }

  function canEdit(o, products, managed) {
    // Change orders (preview-change / submit-change) arrived in API 66.0. An unknown version (inside Salesforce) is let through.
    const changeApi = !apiVersion() || Number(apiVersion()) >= 66;
    // An edit can change a line still in Ordered status, or add new ones to any order that's still open (on one already at a
    // warehouse, more of a product is a new line).
    return managed && changeApi && (products.some((l) => l.editable) || (products.length > 0 && !/^(cancel|closed)/i.test(o.Status || '')));
  }

  // Prefer the org's category, falling back to its status when the category field is absent.
  function fulfillmentCategory(f) {
    const category = String(f.StatusCategory || '').toUpperCase();
    if (category) return category;
    const status = f.Status || '';
    if (/^(fulfilled|picked up)$/i.test(status)) return 'CLOSED';
    if (/^cancel/i.test(status)) return 'CANCELLED';
    if (/^rejected$/i.test(status)) return 'REJECTED';
    return 'ACTIVATED';
  }

  function fulfillmentSummaries(fos, folis, nameOf, unitsOn) {
    return fos.map((f) => {
      const ls = folis.filter((x) => x.FulfillmentOrderId === f.Id).map((x) => ({ id: x.Id, orderItemSummaryId: x.OrderItemSummaryId, name: nameOf(x.OrderItemSummaryId), qty: number(x.Quantity, 0),
        original: number(x.OriginalQuantity), rejected: number(x.RejectedQuantity, 0), type: optional(x.Type), typeCode: optional(x.TypeCode) }));
      const c = fulfillmentCategory(f);
      return { id: f.Id, number: optional(f.FulfillmentOrderNumber), status: optional(f.Status), category: c, type: optional(f.Type), locationId: optional(f.FulfilledFromLocationId),
        location: optional(f.FulfilledFromLocation?.Name), methodId: optional(f.DeliveryMethodId), method: optional(f.DeliveryMethod?.Name), reship: f.IsReship === true, created: optional(f.CreatedDate), total: number(f.GrandTotalAmount),
        // A reship's lines are $0 and stand for nothing on the order to cancel, so it isn't cancelled or moved here.
        lines: ls, open: f.IsReship !== true && ['DRAFT', 'ACTIVATED', 'FULFILLING'].includes(c) && ls.some((x) => x.qty > 0), closed: c === 'CLOSED', ...unitsOn(ls, (x) => x.qty) };
    });
  }

  function returnSummaries(ros, rolis, nameOf, unitsOn) {
    return ros.map((r) => {
      const ls = rolis.filter((x) => x.ReturnOrderId === r.Id).map((x) => ({ id: x.Id, orderItemSummaryId: optional(x.OrderItemSummaryId), name: x.OrderItemSummaryId ? nameOf(x.OrderItemSummaryId) : 'Delivery charge',
        type: optional(x.Type), typeCode: optional(x.TypeCode), expected: number(x.QuantityExpected, 0), received: number(x.QuantityReceived, 0), rejected: number(x.QuantityRejected, 0), returned: number(x.QuantityReturned, 0),
        reason: optional(x.ReasonForReturn), rejectReason: optional(x.ReasonForRejection), done: !!x.ChangeOrderItemId }));
      // What's still to come back: product lines not yet returned. A delivery charge line goes back with them.
      const due = ls.filter((x) => !x.done && x.orderItemSummaryId && !/delivery/i.test(x.type || '') && x.expected > 0);
      return { id: r.Id, number: optional(r.ReturnOrderNumber), status: optional(r.Status), lifeCycle: optional(r.LifeCycleType), created: optional(r.CreatedDate), lines: ls,
        receivable: /^(submitted|approved|draft)$/i.test(r.Status || '') && (r.LifeCycleType ?? 'MANAGED') === 'MANAGED' && due.length > 0, ...unitsOn(due, (x) => x.expected) };
    });
  }

  function fulfillmentLocations(locs) {
    // Order Management's fulfillment type for a location (the Type picklist): a store is a retail store, a drop-ship vendor drop-ships.
    const foType = (t) => ({ Store: 'Retail Store', 'Dropship Vendor': 'Dropship' }[t] || t || 'Warehouse');
    return locs.map((l) => ({ id: l.Id, name: l.Name, type: l.LocationType ?? null, foType: foType(l.LocationType), ref: l.ExternalReference }));
  }

  function creditSummaries(creditRows, memoRows, creditsFailed) {
    const credits = creditRows.map((c) => ({ id: c.Id, number: c.PaymentCreditNumber ?? null, type: c.CreditType ?? null, amount: number(c.Amount), balance: number(c.Balance), memoId: c.CreditMemoId ?? null, paymentSummaryId: c.OrderPaymentSummaryId ?? null }));
    const credited = new Set(credits.map((c) => c.memoId).filter(Boolean));
    // `credited: null` means unknown (the credits read failed): treat it as credited, never as not.
    const memos = memoRows.map((m) => ({ id: m.Id, number: m.DocumentNumber ?? null, total: number(m.TotalAmountWithTax), balance: number(m.Balance, 0), credited: credited.has(m.Id) || (creditsFailed ? null : false) }));
    return { credits, memos };
  }

  function deliveryGroups(groups) {
    return groups.map((g) => ({ id: g.Id, name: g.DeliverToName ?? null, street: g.DeliverToStreet ?? null, city: g.DeliverToCity ?? null, state: g.DeliverToState ?? null, postalCode: g.DeliverToPostalCode ?? null,
      country: g.DeliverToCountry ?? null, email: g.EmailAddress ?? null, phone: g.PhoneNumber ?? null, methodId: g.OrderDeliveryMethodId ?? null, method: g.OrderDeliveryMethod?.Name ?? null, total: number(g.GrandTotalAmount) }));
  }

  function orderChoices({ reasonD, roliD, pcD, shD }, methods) {
    const reasons = (reasonD?.lists?.Reason || STD_REASONS).filter((r) => !REASON_HIDDEN.test(r));
    return { reasons, reasonsFor: reasonsFor(reasons),
      deliveryMethods: methods.map((m) => ({ id: m.Id, name: m.Name, productId: m.ProductId ?? null, productName: m.Product?.Name ?? null })),
      creditTypes: pcD?.lists?.CreditType || [],
      // A shipment's carriers (its Provider picklist), for Mark fulfilled; null when the org has no Shipment object.
      carriers: shD ? shD.lists?.Provider || [] : null,
      returnReasons: roliD?.lists?.ReasonForReturn || REASON_FALLBACK.return,
      rejectReasons: roliD?.lists?.ReasonForRejection || REASON_FALLBACK.reject,
    };
  }

  function orderActions({ managed, unitHas, roOk, store, foF, locations, fulfillment, products, edit, bundles }) {
    return {
      // Returns need something shipped and not yet returned; a return order (and an exchange through one) needs the ReturnOrder
      // object. An exchange's replacements are a cart built for the customer in the order's store: a B2C or B2C Commerce store
      // (a B2B cart needs a buyer user to own it, which an exchange doesn't choose).
      return: managed && unitHas('returnable'),
      rma: managed && roOk && unitHas('returnable'),
      exchange: managed && roOk && ['B2C', 'B2CE'].includes(store?.type) && unitHas('returnable'),
      focreate: managed && foF.includes('OrderSummaryId') && locations.length > 0 && unitHas('toFulfill'),
      reship: managed && locations.length > 0 && fulfillment.some((f) => f.closed) && unitHas('toReship'),
      cancel: managed && unitHas('cancelable'),
      adjust: managed && products.some((l) => (l.adjusted ?? l.lineAmount ?? 0) > 0 && l.qty > l.canceled),
      edit,
      // Repricing prices the edit in a cart in its store: a copy of the order for a Lightning store, a cart built from its
      // lines for a B2C Commerce one (it won't take a copy). It goes wherever Edit does: on an order a warehouse already
      // has, the store prices what's added.
      reprice: edit && ['B2C', 'B2B', 'B2CE'].includes(store?.type) && !(store?.type === 'B2CE' && bundles.length),
    };
  }

  function moneyActions(managed, products, memos, money, cards, gatewayId) {
    return {
      // Give a credit: a line with nothing left to ship and an amount left (creditRoom). Settle: a credit memo still has a
      // balance, or the order was charged more than it costs (moneyState's excess).
      credit: managed && products.some((l) => creditRoom(l) >= 0.01),
      settle: managed && (memos.some((m) => m.balance > 0.005) || (money?.excess ?? 0) > 0.005),
      // Take the payment: something's missing, and there's a card on file or a store gateway to take a new card on.
      pay: managed && (money?.missing ?? 0) > 0.005 && (cards.length > 0 || !!gatewayId),
    };
  }

  // An order as the action panels need it: what each line can still be cancelled, returned or edited by, its prices, the
  // delivery groups with their addresses, the payment summary, and the org's change reasons and delivery methods.
  async function csOrder(id) {
    const fields = await orderFields();
    const { o, lines, groups, pays, changes, methods } = await readOrderHeader(id, fields);
    const [details, context] = await Promise.all([readOrderDetails(id, lines, fields), readOrderContext(id, o, fields.shF)]);
    const { fos, folis, ros, rolis, locs, taxes, adjs, memoRows, rels, creditRows, creditsFailed } = details;
    const { ws, exceptions, cases, book, ships, money, moneyFailed, cards, gatewayId } = context;
    const shaped = orderLines(lines, taxes, adjs, deliveriesOf(folis, ships, fos), fields.oisF);
    const products = shaped.filter((l) => l.type === 'Product');
    const { bundles, unitHas, unitsOn } = orderBundles(products, rels);
    const managed = !o.OrderLifeCycleType || o.OrderLifeCycleType === 'MANAGED';
    const store = orderStore(o, ws), edit = canEdit(o, products, managed);
    const names = new Map(products.map((l) => [l.id, l.name])), nameOf = (oisId) => names.get(oisId) || 'Item';
    const fulfillment = fulfillmentSummaries(fos, folis, nameOf, unitsOn), returns = returnSummaries(ros, rolis, nameOf, unitsOn);
    const locations = fulfillmentLocations(locs);
    const { roF, roliF, foF, taxF } = fields;
    const roOk = roF.includes('OrderSummaryId') && roliF.includes('ReturnOrderId');
    const { memos, credits } = creditSummaries(creditRows, memoRows, creditsFailed);
    const can = {
      ...orderActions({ managed, unitHas, roOk, store, foF, locations, fulfillment, products, edit, bundles }),
      ...moneyActions(managed, products, memos, money, cards, gatewayId),
    };
    return {
      order: fields.osF.includes('CurrencyIsoCode') ? { ...o, CurrencyIsoCode: o.CurrencyIsoCode ?? null } : o, store, lines: products, charges: shaped.filter((l) => l.type !== 'Product'), exceptions, cases, truncated: !!lines.capped,
      groups: deliveryGroups(groups), payments: pays.map(({ attributes, ...x }) => x), changes: changes.map(({ attributes, ...x }) => x),
      ...orderChoices(fields, methods), fulfillment, returns, locations, memos, credits, can,
      money, moneyFailed, cards, payGateway: !!gatewayId, excess: money?.excess ?? 0,
      bundles, // a change order can add a bundle from API 68, in a Lightning store (a B2C Commerce cart can't hold one)
      addBundle: managed && (!apiVersion() || Number(apiVersion()) >= 68) && store?.type !== 'B2CE',
      policy: policyFor(book, o.SalesStoreId), policyState: book?.state ?? 'error', discounted: discountedSince(o, fields.oisF.includes('Id') ? lines : null, adjs, taxF.includes('Amount') && taxF.includes('OriginalOrderItemTaxLineItem.Amount') ? taxes : null, fields.oisF), managed, recordUrl: `${instanceUrl()}/lightning/r/OrderSummary/${id}/view`, at: new Date().toISOString() };
  }

  const routes = [
    [/^\/api\/cs\/(conversations|order|cases|exceptions|years)\/([^/]+)$/, (m, q) => {
      if (!ID_RE.test(m[2]) || !okId(q('op'))) bad('Bad Id');
      return { conversations: csConversations, order: csOrder, cases: csCases, exceptions: csExceptions, years: csYears }[m[1]](m[2]);
    }],
    [/^\/api\/cs\/conversation\/(chat|messaging|email|case)\/([^/]+)$/, (m) => (ID_RE.test(m[2]) ? csConversation(m[1], m[2]) : bad('Bad Id'))],
    // Why a fulfillment order went where it did, for Agentforce's routing lookup: its routing explanation, or why there's none.
    // In-org it goes through the agent's API access, and without it the error goes on (authorize): the card shows how.
    [/^\/api\/cs\/routing\/([^/]+)$/, (m) => (ID_RE.test(m[1]) ? k.routingFor(m[1]).then((routing) => ({ routing, note: routing ? null : 'It was assigned by hand, or routed before the org explained routing.' }))
      .catch((e) => { if (e.authorize) throw e; return { routing: null, note: e.message }; }) : bad('Bad Id'))],
  ];
  return { csConversations, csConversation, peGroups, caseList, csCases, csExceptions, csYears, csOrder, routes };
}
