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
// OM Service Console's Find a customer (/api/cs/find), at any size of org, and what Create a new customer reads first: the form's
// record types and the org's duplicate check (nothing is saved here). Also who's signed in (/api/cs/me), for the page's
// language. classifyQuery() is pure; the page uses it too. Part of the read model (om-core.js).
import { userSettingsReads } from '../../shared/data/user-settings.js';
import { ID_RE, OPEN_PE } from '../../shared/data/om-reads.js';
import { customerRecords } from '../../shared/data/om-rules.js';
import { controlSpaces, likeEsc, idList, notFound, bad, okId } from '../../shared/data/om-core-util.js';

// What an agent typed into OM Service Console's Find a customer, which decides the lookup (csFind) and what the page says it will do.
// Emails and order or case numbers are exact matches on indexed fields; names, phones and partial emails go to the search
// index. Five digits could be a ZIP code or a short order number, so 'zip' tries the numbers and otherwise asks for a name.
export function classifyQuery(raw) {
  const q = controlSpaces(raw).trim().slice(0, 80), d = q.replace(/\D/g, '');
  if (!q) return { kind: 'empty', value: '' };
  if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(q)) return { kind: 'email', value: q.toLowerCase() };
  if (q.includes('@')) return { kind: 'partial-email', value: q.toLowerCase() };
  const tagged = q.match(/^(order|case)\s*(?:number|no\.?)?\s*#?\s*(\d{1,12})$/i);
  if (tagged) return { kind: tagged[1].toLowerCase() === 'case' ? 'case' : 'order', value: tagged[2] };
  if (/^\d{5}(-\d{4})?$/.test(q)) return { kind: 'zip', value: q.slice(0, 5) };
  if (/^#?\d{1,9}$/.test(q)) return { kind: 'number', value: d };
  if (/^\+?[\d\s().-]+$/.test(q) && d.length >= 7) return { kind: 'phone', value: d };
  if (/^[\p{L}'’. -]{2,}$/u.test(q)) return { kind: 'name', value: q.replace(/\s+/g, ' ') };
  return { kind: 'text', value: q };
}

export function findReads(k) {
  const { api, get, soql, describe, pick } = k;
  // ---------- Find a customer, at any size of org ----------
  // What was typed picks the lookup (classifyQuery). Emails, order numbers and case numbers are exact matches on indexed fields.
  // Names, phones and partial emails go to the search index (SOSL), with the ZIP, city and email-domain clues in its WHERE, so a
  // common name narrows inside the index rather than in the page. When the search index can't be reached (inside Salesforce
  // until SomConsoleRead can search) names fall back to a Name prefix, which the Name index still serves, and phones to a LIKE
  // scan; `via` says which ran. "Ordered in the last 90 days" and "has an open issue" then filter the matches found.
  const FIND_MAX = 200, FIND_SHOW = 25;
  const strEsc = (s) => controlSpaces(s).trim().slice(0, 80).replace(/[\\']/g, '\\$&');
  const soslEsc = (s) => controlSpaces(s).replace(/;/g, ' ').trim().slice(0, 80).replace(/[?&|!{}[\]()^~*:\\"'+-]/g, '\\$&');
  const sosl = async (q) => (await get(`/search?q=${encodeURIComponent(q)}`))?.searchRecords ?? [];
  const ACC_FIND = ['Id', 'Name', 'IsPersonAccount', 'PersonEmail', 'Phone', 'PersonMobilePhone', 'BillingCity', 'BillingState', 'BillingPostalCode'];

  async function csFind(o) {
    const c = o.account ? { kind: 'account' } : classifyQuery(o.q);
    const [acF, ctF, osD] = await Promise.all([pick('Account', ACC_FIND), pick('Contact', ['Id', 'AccountId', 'Name', 'Email', 'Phone', 'MailingPostalCode', 'MailingCity', 'IsPersonAccount']), describe('OrderSummary')]);
    if (!acF.includes('Id')) throw notFound('Account is not available in this org');
    const clue = { zip: /^[\w -]{2,10}$/.test(o.zip || '') ? o.zip.trim() : '', city: (o.city || '').trim(), domain: (o.domain || '').trim().replace(/^@/, '') };
    // The same clues on both objects, on whichever of their fields the org has. A clue with no field anywhere can't narrow
    // anything, so it's reported back rather than silently ignored.
    const ON = { zip: ['BillingPostalCode', 'MailingPostalCode'], city: ['BillingCity', 'MailingCity'], domain: ['PersonEmail', 'Email'] };
    const test = { zip: (x) => `${x} LIKE '${likeEsc(clue.zip)}%'`, city: (x) => `${x} LIKE '${likeEsc(clue.city)}%'`, domain: (x) => `${x} LIKE '%@${likeEsc(clue.domain)}%'` };
    const where = (f, i) => Object.keys(ON).filter((k) => clue[k] && f.includes(ON[k][i])).map((k) => test[k](ON[k][i]));
    const accW = where(acF, 0), conW = where(ctF, 1);
    const unused = Object.keys(ON).filter((k) => clue[k] && !acF.includes(ON[k][0]) && !ctF.includes(ON[k][1]));
    const and = (w) => (w.length ? ` AND ${w.join(' AND ')}` : '');
    const conOk = ctF.includes('AccountId'), notPerson = ctF.includes('IsPersonAccount') ? ' AND IsPersonAccount = false' : '';
    let hits, via = 'exact', more = false; // hits: { accountId, matched, orderId?, caseId?, email? } in rank order

    if (c.kind === 'account') hits = [{ accountId: o.account, matched: null }];
    else if (c.kind === 'email') {
      // Contact.Email is indexed, and a person account's email is its contact's.
      const rows = conOk && ctF.includes('Email') ? await soql(`SELECT AccountId, Email FROM Contact WHERE Email = '${strEsc(c.value)}' AND AccountId != null LIMIT 50`) : [];
      hits = rows.map((r) => ({ accountId: r.AccountId, matched: 'Email', email: r.Email }));
    } else if (['number', 'order', 'case', 'zip'].includes(c.kind)) {
      const nums = [...new Set([c.value, c.value.padStart(8, '0')])].map((n) => `'${n}'`).join(', ');
      const csD = c.kind === 'order' ? null : await describe('Case');
      const [os, cs] = await Promise.all([
        c.kind !== 'case' && osD?.fields.has('AccountId') ? soql(`SELECT Id, OrderNumber, AccountId FROM OrderSummary WHERE OrderNumber IN (${nums}) AND AccountId != null LIMIT 10`) : [],
        csD?.fields.has('AccountId') ? soql(`SELECT Id, CaseNumber, AccountId FROM Case WHERE CaseNumber IN (${nums}) AND AccountId != null LIMIT 10`) : []]);
      hits = [...os.map((r) => ({ accountId: r.AccountId, matched: `Order ${r.OrderNumber}`, orderId: r.Id })), ...cs.map((r) => ({ accountId: r.AccountId, matched: `Case ${r.CaseNumber}`, caseId: r.Id }))];
      if (c.kind === 'zip' && !hits.length) return { kind: 'zip', via: null, total: 0, more: false, rows: [], unused };
    } else if (['name', 'phone', 'partial-email', 'text'].includes(c.kind)) {
      // The search index needs two characters; a shorter search would only be a scan.
      if (c.value.replace(/[^\p{L}\p{N}]/gu, '').length < 2) return { kind: c.kind, via: null, total: 0, more: false, rows: [], unused, short: true };
      const t = soslEsc(c.value), words = t.split(' ').filter(Boolean);
      const term = c.kind === 'phone' ? c.value : c.kind === 'partial-email' ? `${t}*` : c.kind === 'name' ? [...words.slice(0, -1), `${words.at(-1)}*`].join(' ') : t;
      const scope = { name: 'NAME', phone: 'PHONE', 'partial-email': 'EMAIL', text: 'ALL' }[c.kind];
      const label = { name: 'Name', phone: 'Phone', 'partial-email': 'Email', text: 'Match' }[c.kind];
      let acc, con;
      try {
        const r = await sosl(`FIND {${term}} IN ${scope} FIELDS RETURNING Account(Id WHERE Id != null${and(accW)} LIMIT ${FIND_MAX + 1})${conOk ? `, Contact(AccountId, Name, Email WHERE AccountId != null${notPerson}${and(conW)} LIMIT ${FIND_MAX + 1})` : ''}`);
        acc = r.filter((x) => x.attributes?.type === 'Account'); con = r.filter((x) => x.attributes?.type === 'Contact');
        via = 'index';
      } catch (e) {
        if (e.httpStatus !== 404 && e.code !== 404) throw e; // only a missing search index falls back; a search error is shown
        // No search index here: a Name prefix uses the Name index; anything else has to scan, and says so.
        const v = likeEsc(c.value), last7 = c.value.slice(-7);
        const accTest = c.kind === 'name' ? `Name LIKE '${v}%'` : c.kind === 'phone' ? ['Phone', 'PersonMobilePhone'].filter((x) => acF.includes(x)).map((x) => `${x} LIKE '%${last7.slice(0, 3)}%${last7.slice(3)}'`).join(' OR ')
          : ['Name', 'PersonEmail'].filter((x) => acF.includes(x)).map((x) => `${x} LIKE '%${v}%'`).join(' OR ');
        const conTest = c.kind === 'name' ? `Name LIKE '${v}%'` : c.kind === 'phone' ? ctF.includes('Phone') && `Phone LIKE '%${last7.slice(0, 3)}%${last7.slice(3)}'` : ctF.includes('Email') && `Email LIKE '%${v}%'`;
        [acc, con] = await Promise.all([accTest ? soql(`SELECT Id FROM Account WHERE (${accTest})${and(accW)} LIMIT ${FIND_MAX + 1}`) : [],
          conOk && conTest ? soql(`SELECT AccountId, Name, Email FROM Contact WHERE AccountId != null${notPerson} AND (${conTest})${and(conW)} LIMIT ${FIND_MAX + 1}`) : []]);
        via = c.kind === 'name' ? 'prefix' : 'scan';
      }
      more = acc.length > FIND_MAX || con.length > FIND_MAX;
      hits = [...acc.map((r) => ({ accountId: r.Id, matched: label })), ...con.map((r) => ({ accountId: r.AccountId, matched: `Contact ${r.Name || ''}`.trim(), email: r.Email }))];
    } else return { kind: c.kind, via: null, total: 0, more: false, rows: [], unused };

    // One row per account, best match first, then the accounts themselves and what an agent checks them by.
    const seen = new Map();
    for (const x of hits) if (x.accountId && ID_RE.test(x.accountId) && !seen.has(x.accountId)) seen.set(x.accountId, x);
    const ids = idList([...seen.keys()].slice(0, FIND_MAX));
    if (!ids) return { kind: c.kind, via, total: 0, more: false, rows: [], unused };
    const od = osD?.fields.has('OrderedDate') ? 'OrderedDate' : 'CreatedDate', hasOS = !!osD?.fields.has('AccountId');
    const [csD, peD] = await Promise.all([describe('Case'), describe('ProcessException')]);
    const none = () => [];
    const [accts, ords, recent, cases, excs] = await Promise.all([
      soql(`SELECT ${acF.join(', ')} FROM Account WHERE Id IN (${ids})`),
      hasOS ? soql(`SELECT AccountId a, COUNT(Id) n, MAX(${od}) l FROM OrderSummary WHERE AccountId IN (${ids}) GROUP BY AccountId`).catch(none) : [],
      hasOS && o.recent ? soql(`SELECT AccountId a FROM OrderSummary WHERE AccountId IN (${ids}) AND ${od} = LAST_N_DAYS:90 GROUP BY AccountId`).catch(none) : [],
      csD?.fields.has('AccountId') && csD.fields.has('IsClosed') ? soql(`SELECT AccountId a, COUNT(Id) n FROM Case WHERE AccountId IN (${ids}) AND IsClosed = false GROUP BY AccountId`).catch(none) : [],
      peD?.fields.has('OrderSummaryId') && peD.fields.has('Status') && hasOS ? soql(`SELECT OrderSummary.AccountId a, COUNT(Id) n FROM ProcessException WHERE OrderSummary.AccountId IN (${ids}) AND ${OPEN_PE} GROUP BY OrderSummary.AccountId`).catch(none) : []]);
    const by = (rows) => new Map(rows.map((r) => [r.a, r])), oBy = by(ords), cBy = by(cases), eBy = by(excs), recentSet = new Set(recent.map((r) => r.a));
    let rows = [...seen.values()].map((x, rank) => {
      const a = accts.find((r) => r.Id === x.accountId);
      if (!a) return null;
      return { accountId: a.Id, name: a.Name ?? null, business: a.IsPersonAccount === false, email: a.PersonEmail || x.email || null, phone: a.Phone || a.PersonMobilePhone || null,
        city: a.BillingCity ?? null, state: a.BillingState ?? null, zip: a.BillingPostalCode ?? null, matched: x.matched, orderId: x.orderId ?? null, caseId: x.caseId ?? null, rank,
        orders: oBy.get(a.Id)?.n ?? 0, lastOrder: oBy.get(a.Id)?.l ?? null, openCases: cBy.get(a.Id)?.n ?? 0, openExceptions: eBy.get(a.Id)?.n ?? 0 };
    }).filter(Boolean);
    if (o.recent) rows = rows.filter((r) => recentSet.has(r.accountId));
    if (o.open) rows = rows.filter((r) => r.openCases || r.openExceptions);
    // Exact matches keep their order; index matches show the most recent shopper first.
    if (via !== 'exact') rows.sort((a, b) => String(b.lastOrder || '').localeCompare(String(a.lastOrder || '')) || a.rank - b.rank);
    const total = rows.length;
    rows = rows.slice(0, FIND_SHOW);
    // One customer: their newest order, for the agent to check the caller against.
    if (total === 1 && hasOS) {
      const [lo] = await soql(`SELECT Id, OrderNumber, ${[...new Set([od, 'CreatedDate'])].join(', ')}, GrandTotalAmount FROM OrderSummary WHERE AccountId = '${rows[0].accountId}' ORDER BY ${od} DESC NULLS LAST LIMIT 1`).catch(none);
      const oisF = lo ? await pick('OrderItemSummary', ['Name', 'Product2.Name', 'TypeCode', 'OrderSummaryId', 'MainOrderItemSummaryId']) : [];
      const items = lo && oisF.includes('OrderSummaryId') ? await soql(`SELECT ${oisF.join(', ')} FROM OrderItemSummary WHERE OrderSummaryId = '${lo.Id}'${oisF.includes('TypeCode') ? " AND TypeCode = 'Product'" : ''} LIMIT 6`).catch(none) : [];
      if (lo) rows[0].latest = { id: lo.Id, number: lo.OrderNumber, at: lo[od] || lo.CreatedDate || null, total: lo.GrandTotalAmount ?? null, items: items.filter((i) => !i.MainOrderItemSummaryId).map((i) => i.Product2?.Name || i.Name).filter(Boolean) };
    }
    return { kind: c.kind, via, total, more, rows: rows.map(({ rank, ...r }) => r), unused };
  }

  // What Find's Create a new customer can make here: whether the user may create accounts, and the record type for a person
  // and for a business. The person type is the one marked IsPersonType (a demo org has a business type named Person_Account),
  // never one picked by name. A describe says which types the user may use; inside Salesforce it doesn't, and every active
  // type is offered. Where person accounts are on but their types can't be told apart, neither kind is offered.
  async function csCustomerForm() {
    const d = await describe('Account');
    if (!d) return { canCreate: false, person: null, business: null };
    const personOrg = d.fields.has('IsPersonAccount'), rtF = await pick('RecordType', ['Id', 'DeveloperName', 'IsPersonType']);
    const rows = !rtF.includes('DeveloperName') ? [] : personOrg && !rtF.includes('IsPersonType') ? null
      : await soql(`SELECT ${rtF.join(', ')} FROM RecordType WHERE SobjectType = 'Account' AND IsActive = true`).catch(() => null);
    const out = (person, business) => ({ canCreate: d.createable !== false, person: person ? { recordTypeId: person.Id } : null, business });
    if (rows === null) return out(null, personOrg ? null : { recordTypeId: null });
    const infos = d.recordTypes?.filter((r) => !r.master), info = (r) => infos?.find((i) => i.id === r.Id);
    const usable = rows.filter((r) => !infos || info(r)?.available);
    const biz = usable.filter((r) => r.IsPersonType !== true);
    const business = biz.find((r) => r.DeveloperName === 'Business_Account') || biz.find((r) => info(r)?.isDefault) || biz[0];
    return out(personOrg ? usable.find((r) => r.IsPersonType === true) : null, business ? { recordTypeId: business.Id } : personOrg ? null : { recordTypeId: null });
  }

  // Who's signed in, for OM Service Console's language (service/i18n.js): their Salesforce language, locale and time zone, found by
  // the username every sign-in path already has (or the user's Id, which hosted sign-in falls back to). Three settings,
  // nothing personal. An org that hides them reads as nulls, and the page stays in English.
  const csMe = userSettingsReads({ pick, soql, bad }).userSettings;

  // The duplicate check before a new customer is saved: each record that would be created (the account; for a business, its
  // contact too) is checked by the org's own duplicate rules where an active rule that alerts or blocks covers it, and by the
  // app's email and phone lookups (csFind's) where none does. A Report-only rule warns no one, so it doesn't count. UI API's
  // duplicate configuration says which rules cover a record type; where it can't be read (inside Salesforce), a check that
  // names no rule it ran, or answers NO_ACTIVE_DUPLICATE_RULE, is no rule. The app's own check only warns; an org rule may
  // block. A match the user can't read (a lead, a record outside their sharing) still counts, as `hidden`.
  const counts = (r) => r?.active !== false && (r?.actionOnInsert === 'Block' || (r?.operationsOnInsert || []).includes('Alert'));
  async function orgCheck(record, apiName, fields, rt, look) {
    const cfg = await api(`/ui-api/duplicates/${apiName}${rt ? `?recordTypeId=${rt}` : ''}`).catch(() => null);
    const rules = cfg ? (cfg.duplicateRules || []).filter(counts) : null;
    if (rules && !rules.length) return appCheck(record, look);
    let r;
    try { r = await api('/ui-api/predupe', { apiName, fields }); }
    catch (e) { if (/NO_ACTIVE_DUPLICATE_RULE/.test(e.message)) return appCheck(record, look); throw e; }
    if (!rules && !(r?.duplicateRules || []).length && !(r?.matches || []).length) return appCheck(record, look);
    const hits = (r?.matches || []).flatMap((m) => Object.entries(m.duplicateResultInfos || {}).flatMap(([name, x]) =>
      (x?.matchResultInfo?.recordIds || m.recordIds || []).map((id) => ({ id, record, rule: x?.rule || name, by: 'org', allowSave: x?.allowSave !== false }))));
    const ran = rules ? rules.map((x) => ({ name: x.name, allowSave: x.actionOnInsert !== 'Block' })) : [...new Map(hits.map((h) => [h.rule, { name: h.rule, allowSave: h.allowSave }])).values()];
    return { check: { record, by: 'org', rules: ran.map((x) => ({ name: x.name, label: String(x.name).replace(/_/g, ' '), allowSave: x.allowSave })), via: null, allowSave: r?.allowSave !== false }, hits };
  }
  async function appCheck(record, { emails, phones }) {
    const asks = [...emails.filter((e) => classifyQuery(e).kind === 'email'), ...phones.filter((p) => classifyQuery(p).kind === 'phone')];
    const found = await Promise.all(asks.map((q) => csFind({ q })));
    const vias = found.map((x) => x.via).filter(Boolean), via = ['scan', 'prefix', 'index', 'exact'].find((v) => vias.includes(v)) || null;
    const hits = found.flatMap((x) => x.rows.map((row) => ({ id: row.accountId, row, record, rule: null, by: 'app', allowSave: true })));
    return { check: { record, by: 'app', rules: [], via, allowSave: true }, hits };
  }
  async function csDuplicates(o) {
    const recs = customerRecords(o), c = o.contact || {};
    const runs = [orgCheck('account', 'Account', recs.account, o.recordTypeId, { emails: o.kind === 'person' ? [o.email] : [], phones: [o.phone] })];
    if (recs.contact && Object.keys(recs.contact).length) runs.push(orgCheck('contact', 'Contact', recs.contact, null, { emails: [c.email], phones: [c.phone] }));
    const done = await Promise.all(runs), hits = done.flatMap((x) => x.hits);
    // A match on a contact is its account's; then the matched accounts, for what the agent tells them apart by.
    const conIds = idList(hits.filter((h) => !h.row && String(h.id).startsWith('003')).map((h) => h.id));
    const owner = new Map(conIds ? (await soql(`SELECT Id, AccountId FROM Contact WHERE Id IN (${conIds})`)).map((r) => [r.Id, r.AccountId]) : []);
    for (const h of hits) if (!h.row && owner.has(h.id)) h.id = owner.get(h.id);
    const accIds = idList(hits.filter((h) => !h.row).map((h) => h.id)), accF = await pick('Account', ['Id', 'Name', 'BillingCity', 'BillingState']);
    const accts = new Map(accIds && accF.includes('Id') ? (await soql(`SELECT ${accF.join(', ')} FROM Account WHERE Id IN (${accIds})`)).map((a) => [a.Id, { name: a.Name ?? null, city: a.BillingCity ?? null, state: a.BillingState ?? null }]) : []);
    // One match per account and record, the strictest kept (a block over an alert, the org's rule over the app's check).
    const best = new Map(), unseen = new Set();
    for (const h of hits) {
      const who = h.row ? { name: h.row.name, city: h.row.city, state: h.row.state } : accts.get(h.id);
      if (!who || !ID_RE.test(h.id)) { unseen.add(h.id); continue; }
      const m = { accountId: h.id, ...who, record: h.record, rule: h.rule, by: h.by, allowSave: h.allowSave }, k = `${h.id}|${h.record}`, was = best.get(k);
      if (!was || (was.allowSave && !m.allowSave) || (was.by === 'app' && m.by === 'org' && was.allowSave === m.allowSave)) best.set(k, m);
    }
    const matches = [...best.values()], blocked = done.some((x) => !x.check.allowSave) || matches.some((m) => !m.allowSave);
    return { allowSave: !blocked, blocked, checks: done.map((x) => x.check), matches, hidden: unseen.size };
  }

  const routes = [
    ['/api/cs/find', (m, q) => (okId(q('account')) ? csFind({ q: q('q'), account: q('account'), zip: q('zip'), city: q('city'), domain: q('domain'), recent: q('recent') === '1', open: q('open') === '1' }) : bad('Bad Id'))],
    // A new customer: the form's record types, and the duplicate check of what the agent typed (nothing is saved here).
    ['/api/cs/customer-form', () => csCustomerForm()],
    // Who's signed in: their language, locale and time zone, for OM Service Console's words.
    ['/api/cs/me', (m, q) => (/^[^\s'\\]{1,80}$/.test(q('username') || '') ? csMe(q('username')) : bad('Bad username'))],
    ['/api/cs/duplicates', (m, q) => {
      if (!['person', 'business'].includes(q('kind')) || !okId(q('recordTypeId'))) bad('Bad input');
      const t = (k) => controlSpaces(q(k) || '').trim().slice(0, 255);
      return csDuplicates({ kind: q('kind'), recordTypeId: q('recordTypeId') || null, firstName: t('firstName'), lastName: t('lastName'), company: t('company'), email: t('email'), phone: t('phone'),
        address: { street: t('street'), city: t('city'), state: t('state'), postalCode: t('postalCode'), country: t('country') },
        contact: { firstName: t('cFirstName'), lastName: t('cLastName'), email: t('cEmail'), phone: t('cPhone') } });
    }],
  ];
  return { csFind, csCustomerForm, csDuplicates, csMe, routes };
}
