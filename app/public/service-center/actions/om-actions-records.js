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
// The record pages' actions for OM Service Console: a process exception's lifecycle (status, a note, the case it's tied to, or a new
// case for it), a fulfillment order's status, a return order's status, note and expected quantities, collecting an invoice's
// balance and refunding a credit memo's. Order Management has no API for the first three, so they're record writes, each in
// the one shape recordWrite() in om-actions.js checks; the last two are its own ensure-funds and ensure-refunds actions.
// This file imports nothing: it reaches the org only through the kit om-actions.js passes in. Nothing here has a preview in
// Order Management, so each preview is what would change, from and to; a submit needs `confirm: true`.
export function recordOps(kit) {
  const { connect, record, osPath, apiVersion, fail, fulfillmentOrderState, checks: { anId, whole, words, controlSpaces, money, some, once, confirmed },
    limits: { STATUS_RE, WAREHOUSE_STATUS, RETURN_NOT_SET, fulfillmentStatusAllowed, NOTE_MAX } } = kit;
  const url = (o, rest = '') => `/services/data/v${apiVersion()}/sobjects/${o}${rest}`;

  // A picklist value as the org names it. Which values the org has is its own check: an unknown one is refused on save.
  const status = (v, what = 'Status') => { const s = words(v, what, { max: 40 }); if (!STATUS_RE.test(s)) throw fail(`${what} isn't a status this app sets`); return s; };
  // Notes keep their line breaks; other control characters go.
  const noteText = (v, what, max = 2000) => {
    const s = controlSpaces(String(v ?? '').replace(/\r\n?/g, '\n'), true).trim();
    if (s.length > max) throw fail(`${what} is too long (${max} characters at most)`);
    return s;
  };
  // A note goes on the end of the record's description, with when it was written, so what was said before stays (who wrote it is
  // the record's own history).
  function appended(before, note) {
    const at = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const text = `${before ? `${before}\n\n` : ''}${at} UTC: ${note}`;
    if (text.length > NOTE_MAX) throw fail('There’s no room left for notes on this record');
    return text;
  }
  const fromOf = (b) => ({ status: typeof b.from?.status === 'string' ? b.from.status : null, description: noteText(b.from?.description, 'Description', NOTE_MAX), caseId: b.from?.caseId ?? null });
  const change = (label, from, to) => ({ label, from: from ?? null, to });

  // ---------- a process exception ----------
  function exceptionInput(b) {
    const id = anId(b.exceptionId, 'exception'), from = fromOf(b);
    const to = b.status ? status(b.status) : null, note = noteText(b.note, 'Note');
    const caseId = b.caseId ? anId(b.caseId, 'case') : null;
    if (caseId && b.newCase) throw fail('Tie it to a case, or open a new one: not both');
    const nc = b.newCase ? { Subject: words(b.newCase.subject, 'Case subject'), AccountId: anId(b.newCase.accountId, 'customer'),
      ...(noteText(b.newCase.description, 'Case description', NOTE_MAX) && { Description: noteText(b.newCase.description, 'Case description', NOTE_MAX) }),
      ...(b.newCase.priority && { Priority: status(b.newCase.priority, 'Priority') }) } : null;
    const fields = {
      ...(to && to !== from.status && { Status: to }),
      ...(note && { Description: appended(from.description, note) }),
      ...(caseId && caseId !== from.caseId && { CaseId: caseId }) };
    if (!Object.keys(fields).length && !nc) throw fail('Change the status, add a note, or tie it to a case');
    return { id, from, fields, nc, note };
  }
  async function exception(b, submit) {
    const x = exceptionInput(b);
    const changes = [x.fields.Status && change('Status', x.from.status, x.fields.Status), x.note && change('Note', null, x.note),
      x.fields.CaseId && change('Case', x.from.caseId, x.fields.CaseId), x.nc && change('Case', x.from.caseId, `New case: ${x.nc.Subject}`)].filter(Boolean);
    if (!submit) return { preview: null, changes };
    confirmed(b);
    if (x.nc) {
      const r = await record('POST', '/composite', { allOrNone: true, compositeRequest: [
        { method: 'POST', url: url('Case'), referenceId: 'case', body: x.nc },
        { method: 'PATCH', url: url('ProcessException', `/${x.id}`), referenceId: 'pe', body: { ...x.fields, CaseId: '@{case.id}' } }] });
      return { submitted: true, changes, caseId: r.case?.id ?? null };
    }
    await record('PATCH', `/sobjects/ProcessException/${x.id}`, x.fields);
    return { submitted: true, changes, caseId: x.fields.CaseId ?? null };
  }

  // ---------- a fulfillment order's status ----------
  async function currentFoStatus(id) {
    const unavailable = (cause) => Object.assign(fail('The current fulfillment order status could not be verified. Try again.', 503), { cause });
    let current;
    try { current = await fulfillmentOrderState?.(id); }
    catch (e) {
      if (e?.orgBlocked === true || e?.kind === 'local-connection-changed') throw e;
      if ([e?.code, e?.status, e?.httpStatus].includes(401)) throw fail('Your session has expired. Sign in again.', 401);
      throw unavailable(e);
    }
    if (typeof current?.status !== 'string' || !current.status || typeof current.category !== 'string' || !current.category) {
      throw unavailable();
    }
    return current;
  }

  // Up to the warehouse's own steps: fulfilling, shipping and closing it are the warehouse's, and a cancel goes through
  // cancel-item (Cancel items), so the org's automation hands the stock back and the order's quantities follow.
  async function foStatus(b, submit) {
    const id = anId(b.fulfillmentOrderId, 'fulfillment order'), to = status(b.status);
    if (WAREHOUSE_STATUS.test(to)) throw fail(/cancel|reject/i.test(to) ? 'Cancel a fulfillment order with Cancel items, so its stock goes back' : 'That status is the warehouse’s to set');
    if (/^draft$/i.test(to)) throw fail('A fulfillment order cannot be moved back to Draft');
    if (submit) confirmed(b);
    const current = await currentFoStatus(id);
    if (current.status !== b.from?.status) throw fail('The fulfillment order status changed. Reopen it and preview again.', 409);
    if (to === current.status) throw fail('Choose a different status');
    if (!fulfillmentStatusAllowed(current.category, current.status, to)) throw fail('That status is not supported for this fulfillment order.', 409);
    const changes = [change('Status', current.status, to)];
    if (!submit) return { preview: null, changes };
    const at = Date.parse(current.modifiedAt);
    if (!Number.isFinite(at)) throw fail('The fulfillment order version could not be verified. Try again.', 503);
    const scope = { fulfillmentStatus: current.status, fulfillmentModifiedAt: new Date(at).toISOString() };
    await record('PATCH', `/sobjects/FulfillmentOrder/${id}`, { Status: to }, scope);
    return { submitted: true, changes };
  }

  // ---------- a return order: status and a note, and what's still expected back ----------
  async function roStatus(b, submit) {
    const id = anId(b.returnOrderId, 'return order'), from = fromOf(b), to = b.status ? status(b.status) : null, note = noteText(b.note, 'Note');
    if (to && RETURN_NOT_SET.test(to)) throw fail(/closed/i.test(to) ? 'A return order closes when what’s on it is received: Receive it instead' : 'Only an exchange puts a return order in Pending Exchange');
    const fields = { ...(to && to !== from.status && { Status: to }), ...(note && { Description: appended(from.description, note) }) };
    if (!Object.keys(fields).length) throw fail('Change the status or add a note');
    const changes = [fields.Status && change('Status', from.status, fields.Status), note && change('Note', null, note)].filter(Boolean);
    if (!submit) return { preview: null, changes };
    confirmed(b);
    await record('PATCH', `/sobjects/ReturnOrder/${id}`, fields);
    return { submitted: true, changes };
  }
  async function roExpected(b, submit) {
    anId(b.returnOrderId, 'return order');
    const lines = some(b.lines, 'line').map((l) => {
      const was = whole(l.from, 'Expected quantity'), q = whole(l.quantity, 'Quantity');
      if (q >= was) throw fail('A line’s expected quantity can only go down: a new return covers more');
      return { id: anId(l.id, 'return order line'), quantity: q, was, name: words(l.name || 'Line', 'Line name', { max: 120 }) };
    });
    once(lines.map((l) => l.id), 'return order line');
    const changes = lines.map((l) => change(`${l.name}, expected back`, l.was, l.quantity));
    if (!submit) return { preview: null, changes };
    confirmed(b);
    await record('POST', '/composite', { allOrNone: true, compositeRequest: lines.map((l, i) => ({ method: 'PATCH', url: url('ReturnOrderLineItem', `/${l.id}`), referenceId: `q${i + 1}`, body: { QuantityExpected: l.quantity } })) });
    return { submitted: true, changes };
  }

  // ---------- an invoice's balance, a credit memo's refund ----------
  // Order Management's own steps after an order is invoiced or credited: Ensure Funds captures an invoice's balance against the
  // order's payments, Ensure Refunds refunds a credit memo's. Both run in the background; the gateway's answer comes back as a
  // payment or refund on the order (or a process exception when it's declined).
  async function collect(b, submit) {
    const os = anId(b.orderSummaryId, 'order'), invoiceId = anId(b.invoiceId, 'invoice'), amount = money(b.balance, 'Balance');
    if (!(amount > 0)) throw fail('This invoice has no balance to collect');
    if (!submit) return { preview: null, estimate: true, amount };
    confirmed(b);
    const r = await connect('POST', `${osPath(os)}/async-actions/ensure-funds-async`, { invoiceId });
    return { submitted: true, operationId: r.backgroundOperationId ?? null, amount };
  }
  async function memoRefund(b, submit) {
    const os = anId(b.orderSummaryId, 'order'), creditMemoId = anId(b.creditMemoId, 'credit memo'), amount = money(b.balance, 'Balance');
    if (!(amount > 0)) throw fail('This credit memo has nothing left to refund');
    if (!submit) return { preview: null, estimate: true, amount };
    confirmed(b);
    const r = await connect('POST', `${osPath(os)}/async-actions/ensure-refunds-async`, { creditMemoId });
    return { submitted: true, operationId: r.backgroundOperationId ?? null, amount };
  }

  return {
    'exception.preview': (b) => exception(b, false), 'exception.submit': (b) => exception(b, true),
    'fostatus.preview': (b) => foStatus(b, false), 'fostatus.submit': (b) => foStatus(b, true),
    'rostatus.preview': (b) => roStatus(b, false), 'rostatus.submit': (b) => roStatus(b, true),
    'roexpected.preview': (b) => roExpected(b, false), 'roexpected.submit': (b) => roExpected(b, true),
    'collect.preview': (b) => collect(b, false), 'collect.submit': (b) => collect(b, true),
    'memorefund.preview': (b) => memoRefund(b, false), 'memorefund.submit': (b) => memoRefund(b, true),
  };
}
