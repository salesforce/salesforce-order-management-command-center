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
// The Apex classes' allowlists, read from their source (org/*/classes), so the tests hold the JavaScript side to the same
// lists. Inside Salesforce every OM Service Console write goes through SomServiceActions, which accepts only what it lists: a call
// the gate (om-actions.js) sends and the relay refuses works locally and hosted, and fails only in-org. relayChecked() wraps
// a test's fake transport so each call the gate sends is checked against the relay's rules too; a file that uses it fails
// when any call would have been refused.
import { readFileSync } from "./source-view.mjs";
import { after } from 'node:test';

const read = (p) => readFileSync(new URL(`../../../org/${p}`, import.meta.url), 'utf8');
// Apex source is scanned, not parsed: comments are dropped, then string literals, brace blocks and String constants built
// from literals with + are read as they're written in these classes.
const LIT = /'(?:\\.|[^'\\])*'/g;
function uncomment(src) {
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "'") { const m = src.slice(i).match(/^'(?:\\.|[^'\\])*'/); out += m[0]; i += m[0].length - 1; }
    else if (c === '/' && src[i + 1] === '/') { const n = src.indexOf('\n', i); i = (n < 0 ? src.length : n) - 1; }
    else if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 1; }
    else out += c;
  }
  return out;
}
export const ACTIONS_CLS = uncomment(read('service-app/force-app/main/default/classes/SomServiceActions.cls'));
export const POLICY_CLS = uncomment(read('service-app/force-app/main/default/classes/SomServicePolicy.cls'));
export const PAYMENT_CLS = uncomment(read('service-app/force-app/main/default/classes/SomServicePayment.cls'));
export const PAYMENT_TEST_CLS = uncomment(read('service-app/force-app/main/default/classes/SomServicePaymentTest.cls'));
export const READ_CLS = uncomment(read('console-app/force-app/main/default/classes/SomConsoleRead.cls'));

const unquote = (lit) => lit.slice(1, -1).replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
const strings = (text) => (text.match(LIT) || []).map(unquote);
// The text inside the brace block that opens at or after `from`.
function block(src, from) {
  const start = src.indexOf('{', from);
  for (let i = start, depth = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "'") { i += src.slice(i).match(/^'(?:\\.|[^'\\])*'/)[0].length - 1; continue; }
    if (c === '{') depth++;
    else if (c === '}' && !--depth) return src.slice(start + 1, i);
  }
  throw new Error('Unbalanced braces in the Apex source');
}
// Where `NAME = ` starts its value, for a constant declared on its own or after a comma.
function valueAt(src, name) {
  const m = new RegExp(String.raw`(?:\s|,)${name}\s*=(?!=)\s*`).exec(src);
  if (!m) throw new Error(`${name} isn't declared in the Apex source`);
  return m.index + m[0].length;
}
// A Set<String> or List<String> constant's values.
export const apexStrings = (src, name) => strings(block(src, valueAt(src, name)));
export const apexInteger = (src, name) => Number(src.slice(valueAt(src, name)).match(/^\d+/)[0]);
// A String constant: literals and other String constants joined with +.
function expression(src, at) {
  let i = at, depth = 0;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === "'") { i += src.slice(i).match(/^'(?:\\.|[^'\\])*'/)[0].length - 1; continue; }
    if (c === '(') depth++;
    else if (c === ')') { if (!depth) break; depth--; }
    else if ((c === ',' || c === ';') && !depth) break;
  }
  return src.slice(at, i);
}
function evaluate(src, expr) {
  let out = '';
  for (const [, lit, name, other] of expr.matchAll(/('(?:\\.|[^'\\])*')|([A-Za-z_]\w*)|(\S)/g)) {
    if (lit) out += unquote(lit);
    else if (name) out += apexString(src, name);
    else if (other !== '+') throw new Error(`Can't read the Apex expression ${expr.trim()}`);
  }
  return out;
}
export const apexString = (src, name) => evaluate(src, expression(src, valueAt(src, name)));
// A Pattern constant as a JavaScript RegExp: Pattern.compile(<String expression>), with a leading (?i) as the i flag.
const toRegExp = (s) => (s.startsWith('(?i)') ? new RegExp(s.slice(4), 'i') : new RegExp(s));
export function apexPattern(src, name) {
  const at = valueAt(src, name), m = src.slice(at).match(/^Pattern\.compile\(/);
  if (!m) throw new Error(`${name} isn't a Pattern`);
  return toRegExp(evaluate(src, expression(src, at + m[0].length)));
}

// ---------- SomServiceActions: what the relay runs ----------
export const ID = apexString(ACTIONS_CLS, 'ID');
const P = Object.fromEntries(['ORDER_ACTION', 'STANDARD_ACTION', 'RETURN_ITEMS', 'FO_CANCEL', 'RECORD_PATCH', 'CASE_URL', 'EXCEPTION_URL', 'RETURN_LINE_URL',
  'SOBJECT_URL', 'CUSTOMER_URL', 'CHANGE_REF', 'NEW_LINE', 'STATUS_RE', 'WAREHOUSE_STATUS', 'PAY_RELEASE', 'FULFIL_URL', 'SHIPMENT_URL', 'TRACKING_URL', 'DELIVERY_DAY',
  'PRODUCT_URL', 'SKU_RE', 'PICTURE_URL'].map((n) => [n, apexPattern(ACTIONS_CLS, n)]));
// The change order fields the relay checks as Ids (anId: the whole value matches ID).
const CHANGE_ID_FIELDS = apexStrings(ACTIONS_CLS, 'CHANGE_ID_FIELDS'), WHOLE_ID = new RegExp(`^(?:${ID})$`);
export const PATTERNS = P;
export const ORDER_ACTIONS = apexStrings(ACTIONS_CLS, 'ORDER_ACTIONS');
export const MAX_INPUTS = apexInteger(ACTIONS_CLS, 'MAX_INPUTS');
export const NOTE_MAX = apexInteger(ACTIONS_CLS, 'NOTE_MAX');
export const PRODUCTS_MAX = apexInteger(ACTIONS_CLS, 'PRODUCTS_MAX');
export const PICTURE_MAX = apexInteger(ACTIONS_CLS, 'PICTURE_MAX');
export const FIELDS = Object.fromEntries(['RETURN_NOT_SET', 'CASE_FIELDS', 'PERSON_FIELDS', 'BUSINESS_FIELDS', 'CONTACT_FIELDS', 'RESHIP_FIELDS', 'RESHIP_LINE_FIELDS',
  'SHIPMENT_FIELDS', 'SHIPMENT_ITEM_FIELDS', 'PRODUCT_FIELDS'].map((n) => [n, apexStrings(ACTIONS_CLS, n)]));
// Mark fulfilled: the shipment's fields and the fulfillment order's field each copies ('ShipToName' => 'FulfilledToName'),
// and the status it sets.
export const SHIPMENT_COPY = Object.fromEntries([...block(ACTIONS_CLS, valueAt(ACTIONS_CLS, 'SHIPMENT_COPY')).matchAll(/('(?:\\.|[^'\\])*')\s*=>\s*('(?:\\.|[^'\\])*')/g)]
  .map(([, k, v]) => [unquote(k), unquote(v)]));
export const FULFILLED = apexString(ACTIONS_CLS, 'FULFILLED');
// 'name' => new Set<String>{ … } entries of a Map<String, Set<String>>.
export const CART_ACTIONS = Object.fromEntries([...block(ACTIONS_CLS, valueAt(ACTIONS_CLS, 'CART_ACTIONS')).matchAll(/('(?:\\.|[^'\\])*')\s*=>\s*new\s+Set<String>\s*\{([^}]*)\}/g)]
  .map(([, k, v]) => [unquote(k), strings(v)]));
// Each payment call (om-actions-payments.js) with the only body fields it takes, and each of its objects' ('<call>.<field>'),
// and what an exchange's payment (paymentInfoList) takes.
export const PAYMENT_CALLS = Object.fromEntries([...block(ACTIONS_CLS, valueAt(ACTIONS_CLS, 'PAYMENT_CALLS')).matchAll(/('(?:\\.|[^'\\])*')\s*=>\s*new\s+Set<String>\s*\{([^}]*)\}/g)]
  .map(([, k, v]) => [unquote(k), strings(v)]));
export const PAYMENT_INFO = apexStrings(ACTIONS_CLS, 'PAYMENT_INFO');
// [method, Pattern, fields] rows: what goes through the named credential, each with the only body fields it takes.
const connectRows = (name) => block(ACTIONS_CLS, valueAt(ACTIONS_CLS, name)).split(/new\s+List<Object>\s*\{/).slice(1).map((row) => {
  const [, method] = row.match(/^\s*'(\w+)'/), at = row.indexOf('Pattern.compile(') + 'Pattern.compile('.length;
  const fields = row.slice(at).match(/new\s+Set<String>\s*(?:\(\)|\{([^}]*)\})/), pattern = evaluate(ACTIONS_CLS, expression(row, at));
  // A read's fields inside its fields: new Map<String, Set<String>>{ 'address' => new Set<String>{ … }, … }.
  const map = row.match(/new\s+Map<String,\s*Set<String>>\s*\{([\s\S]*)\}\s*\}?\s*,?\s*$/);
  const nested = map ? Object.fromEntries([...map[1].matchAll(/('(?:\\.|[^'\\])*')\s*=>\s*new\s+Set<String>\s*\{([^}]*)\}/g)].map(([, k, v]) => [unquote(k), strings(v).sort()])) : null;
  return { method, pattern, re: toRegExp(pattern), fields: fields[1] ? strings(fields[1]) : [], ...(nested && { nested }) };
});
export const CONNECT = connectRows('CONNECT');
// The same, for the reads it sends that way (CONNECT_READS): nothing in them changes data.
export const CONNECT_READS = connectRows('CONNECT_READS');
// A change order's parts: each part's record key, its object, and the fields an Update and a New take.
const PARTS = block(ACTIONS_CLS, valueAt(ACTIONS_CLS, 'CHANGE_PARTS'));
export const CHANGE_PARTS = Object.fromEntries([...PARTS.matchAll(/('(?:\\.|[^'\\])*')\s*=>\s*new\s+List<Object>\s*\{/g)].map((m) => {
  const body = block(PARTS, m.index + m[0].length - 1);
  const [recordKey, sobject] = strings(body.split('new Set<String>')[0]);
  const sets = [...body.matchAll(/new\s+Set<String>\s*(?:\(\)|\{([^}]*)\})/g)].map((s) => (s[1] ? strings(s[1]) : []));
  return [unquote(m[1]), { recordKey, sobject, update: sets[0], create: sets[1] }];
}));

// A concrete path for a relay Pattern: its Ids filled in and its escapes undone, for checking the JavaScript allowlist with.
export const SAMPLE_ID = '0ZE000000000000001';
export const samplePath = (pattern) => pattern.replace(/^\^|\$$/g, '').split(ID).join(SAMPLE_ID).replace(/\\(.)/g, '$1');

// Why SomServiceActions would refuse this call, or null when it would run it (its call() and changeOrderInput(), in order).
// `scope` is the order a payment call names (SomServicePayment holds the call to it).
const ID_ONLY = new RegExp(`^${ID}$`);
export function relayRefuses(method, path, body, scope = null) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const connect = [...CONNECT, ...CONNECT_READS].find((c) => c.method === method && c.re.test(path));
  if (connect) {
    const extra = Object.keys(b).filter((k) => !connect.fields.includes(k));
    if (extra.length) return `it takes no ${extra.join(', ')} in this call`;
    for (const [k, takes] of Object.entries(connect.nested || {})) {
      const items = b[k] == null ? [] : Array.isArray(b[k]) ? b[k] : [b[k]];
      for (const x of items) {
        if (!x || typeof x !== 'object' || Array.isArray(x)) return `it takes no ${k} like that`;
        const more = Object.keys(x).filter((f) => !takes.includes(f));
        if (more.length) return `it takes no ${more.map((f) => `${k}.${f}`).join(', ')} in this call`;
      }
    }
    return null;
  }
  if (method === 'GET') return path === '/self-check' ? null : 'it runs no other GET';
  if (method === 'PATCH' && /^\/sobjects\/Product2\//.test(path)) {
    if (!P.RECORD_PATCH.test(path) || Object.keys(body || {}).join() !== 'DisplayUrl') return 'not the picture this app saves';
    return Object.keys(scope || {}).sort().join() === 'account,store' ? null : 'a product’s picture names the store and customer it’s shown for (scope)';
  }
  if (method === 'PATCH') return P.RECORD_PATCH.test(path) ? null : 'it patches no such record';
  if (method !== 'POST') return `it runs no ${method}`;
  const pay = P.PAY_RELEASE.test(path) ? '/commerce/payments/authorizations/{id}/reversals' : !path.includes('.') && Object.hasOwn(PAYMENT_CALLS, path) ? path : null;
  if (pay) {
    const extra = (o, key) => Object.keys(o && typeof o === 'object' ? o : {}).filter((k) => !PAYMENT_CALLS[key].includes(k));
    const top = extra(b, pay);
    if (top.length) return `it takes no ${top.join(', ')} in this call`;
    for (const k of Object.keys(b)) {
      const inner = Object.hasOwn(PAYMENT_CALLS, `${pay}.${k}`) ? extra(b[k], `${pay}.${k}`) : [];
      if (inner.length) return `it takes no ${k}.${inner.join(', ')}`;
    }
    return ID_ONLY.test(String(scope?.orderSummaryId ?? '')) ? null : 'a payment call names the order it’s for (scope)';
  }
  const o = path.match(P.ORDER_ACTION);
  if (o) {
    if (!ORDER_ACTIONS.includes(o[2])) return `it doesn't list ${o[2]} (ORDER_ACTIONS)`;
    return /-change$/.test(o[2]) ? changeRefuses(b) : null;
  }
  const s = path.match(P.STANDARD_ACTION);
  if (s) {
    const takes = CART_ACTIONS[s[1]], rows = Array.isArray(b.inputs) ? b.inputs : [];
    if (!takes) return `it doesn't list ${s[1]} (CART_ACTIONS)`;
    if (rows.length > MAX_INPUTS) return `more than ${MAX_INPUTS} inputs`;
    for (const r of rows) for (const k of Object.keys(r || {})) if (!takes.includes(k)) return `${s[1]} takes no input ${k}`;
    for (const r of rows) {
      const infos = r?.submitCartToExchangeOrderInput?.paymentInfoList;
      if (infos == null) continue;
      if (!Array.isArray(infos) || infos.length !== 1) return 'an exchange takes one payment';
      for (const k of Object.keys(infos[0] || {})) if (!PAYMENT_INFO.includes(k)) return `an exchange’s payment takes no ${k}`;
    }
    return null;
  }
  if (path === '/commerce/returns/return-orders' || path === '/commerce/fulfillment/fulfillment-orders' || P.RETURN_ITEMS.test(path) || P.FO_CANCEL.test(path)) return null;
  if (path === '/composite') {
    const steps = Array.isArray(b.compositeRequest) ? b.compositeRequest : [], first = String(steps[0]?.url || '');
    if (P.CUSTOMER_URL.test(first) || P.CASE_URL.test(first) || P.RETURN_LINE_URL.test(first)) return null;
    // New products: Product2s only, held to the store, customer and SKU the scope names (its own read decides the rest).
    if (P.PRODUCT_URL.test(first)) {
      if (!steps.every((x) => P.PRODUCT_URL.test(String(x?.url || ''))) || steps.length > PRODUCTS_MAX) return 'a /composite it makes no record of';
      const s = scope || {};
      return Object.keys(s).sort().join() === 'account,sku,store' && ID_ONLY.test(String(s.store)) && ID_ONLY.test(String(s.account)) && P.SKU_RE.test(String(s.sku)) ? null
        : 'new products name the store, customer and SKU they’re for (scope)';
    }
    // Mark fulfilled: the fulfillment order's read and Fulfilled, its shipment and the shipment's items, and nothing else.
    if (P.FULFIL_URL.test(first)) return steps.every((x) => P.FULFIL_URL.test(String(x?.url || '')) || P.SHIPMENT_URL.test(String(x?.url || ''))) ? null : 'a /composite it makes no record of';
    return steps.length && steps.every((x) => P.SOBJECT_URL.test(String(x?.url || ''))) ? null : 'a /composite it makes no record of';
  }
  return 'not a path it lists';
}
// Which of a change's fields are Ids, and the references that may stand in for one: a new group ("@{grp1}") for a new line's
// group, a new line ("@{new1}") for a bundle link's ends and for a New tax or discount line's line (NEW_LINE_REF).
const LINK_ENDS = apexStrings(ACTIONS_CLS, 'LINK_ENDS'), NEW_LINE_REF = apexStrings(ACTIONS_CLS, 'NEW_LINE_REF'), NEW_GROUP = apexPattern(ACTIONS_CLS, 'NEW_GROUP');
const isId = (v) => typeof v === 'string' && WHOLE_ID.test(v), is = (re, v) => typeof v === 'string' && re.test(v);
function changeRefuses(body) {
  for (const k of Object.keys(body)) if (k !== 'changeReason' && !Object.hasOwn(CHANGE_PARTS, k)) return `a change order part it doesn't take (${k})`;
  for (const [part, spec] of Object.entries(CHANGE_PARTS)) {
    for (const m of Array.isArray(body[part]) ? body[part] : []) {
      if (m.changeType !== 'New' && m.changeType !== 'Update') return 'a change is New or Update';
      for (const key of Object.keys(m)) if (!['changeType', 'referenceId', spec.recordKey].includes(key)) return `${key} in a change`;
      const rec = m[spec.recordKey] || {}, fields = m.changeType === 'Update' ? spec.update : spec.create;
      for (const f of Object.keys(rec)) {
        if (f === 'attributes') { if (rec.attributes?.type !== spec.sobject) return `not a ${spec.sobject}`; continue; }
        if (!fields.includes(f)) return `${spec.sobject}.${f} in a ${m.changeType} (CHANGE_PARTS)`;
        const v = rec[f], newLine = m.changeType === 'New' && NEW_LINE_REF.includes(f) && is(P.NEW_LINE, v);
        if (CHANGE_ID_FIELDS.includes(f) && !newLine && !isId(v)) return `bad ${f} Id ${v}${NEW_LINE_REF.includes(f) ? ' (nor a new line)' : ''}`;
        if (f === 'OrderDeliveryGroupSummaryId' && !isId(v) && !is(NEW_GROUP, v)) return `bad delivery group ${v}`;
        if (LINK_ENDS.includes(f) && !isId(v) && !is(P.NEW_LINE, v)) return `bad bundle line ${v}`;
      }
      if (m.changeType === 'Update' && !rec.Id) return 'an update names its record';
      if (m.referenceId != null && !P.CHANGE_REF.test(String(m.referenceId))) return `bad reference ${m.referenceId}`;
    }
  }
  return null;
}

// A fake transport for createActions() that also holds every call to the relay's rules. Refusals are collected and fail the
// file at the end, as well as the call itself, because the gate's own follow-ups (settle) catch their errors.
const refusals = [];
after(() => { if (refusals.length) throw new Error(`SomServiceActions would refuse:\n${[...new Set(refusals)].join('\n')}`); });
export const relayChecked = (send) => async (method, path, body, scope) => {
  const why = relayRefuses(method, path, body, scope);
  if (why) { refusals.push(`${method} ${path}: ${why}`); throw new Error(`SomServiceActions would refuse ${method} ${path}: ${why}`); }
  return scope ? send(method, path, body, scope) : send(method, path, body);
};

// ---------- SomServicePolicy and SomConsoleRead ----------
// Each policy kind's [object, the assignment's lookup to it, its fields].
export const POLICY_KINDS = Object.fromEntries([...block(POLICY_CLS, valueAt(POLICY_CLS, 'KINDS')).matchAll(/('(?:\\.|[^'\\])*')\s*=>\s*new\s+List<String>\s*\{([^}]*)\}/g)]
  .map(([, k, v]) => { const [object, lookup, fields] = strings(v); return [unquote(k), { object, lookup, fields: fields.split(',').map((f) => f.trim()) }]; }));
export const POLICY_ID = apexString(POLICY_CLS, 'ID');
export const READ_MAX_BATCH = apexInteger(READ_CLS, 'MAX_BATCH');
export const DUPLICATE_FIELDS = Object.fromEntries([...block(READ_CLS, valueAt(READ_CLS, 'DUPLICATE_FIELDS')).matchAll(/('(?:\\.|[^'\\])*')\s*=>\s*new\s+Set<String>\s*\{([^}]*)\}/g)]
  .map(([, k, v]) => [unquote(k), strings(v)]));
