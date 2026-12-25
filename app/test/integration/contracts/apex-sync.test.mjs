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
// The lists the JavaScript and the Apex both keep, held equal. Inside Salesforce OM Service Console's writes go through the
// SomServiceActions relay and its policy check (SomServicePolicy), and the console's reads through SomConsoleRead; each
// re-checks what the page's own gate (om-actions.js) and read model (om-core.js) check. When the two drift, a call works
// locally and hosted and fails only in-org, so these tests read the Apex source (apex-source.mjs) and compare.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from "../../support/source-view.mjs";
import { ALLOWED, allowed, RESHIP_FIELDS, RESHIP_LINE_FIELDS, CASE_FIELDS, STATUS_RE, WAREHOUSE_STATUS, RETURN_NOT_SET, NOTE_MAX, OPERATIONS, createActions,
  FULFILLED, SHIPMENT_COPY, SHIPMENT_FIELDS, SHIPMENT_ITEM_FIELDS, SHIPMENT_READ, TRACKING_URL, DELIVERY_DAY, PRODUCT_FIELDS, PRODUCTS_MAX, SKU_RE, PICTURE_RE, PICTURE_MAX } from "../../../public/service-center/actions/om-actions.js";
import { CUSTOMER_FIELDS, POLICY_KINDS, POLICY_ACTIONS } from "../../../public/composition/om-core.js";
import { ALSO_CANCELS, returnCredit } from "../../../public/shared/data/om-rules.js";
import { EXCHANGE_LINK, EXCHANGE_RETURN } from "../../../public/composition/om-core-facts.js";
import { ID_RE } from "../../../public/shared/data/om-reads.js";
import { readOnlyPost } from "../../../public/shared/transport/om-http.js";
import { RELAY_READS } from "../../../public/composition/platform.js";
import * as A from "../../support/apex-source.mjs";

const same = (a, b, what) => assert.deepEqual([...new Set(a)].sort(), [...new Set(b)].sort(), what);
const S = A.SAMPLE_ID, OS = `/commerce/order-management/order-summaries/${S}`;

// Every call the relay runs, as a concrete path: its order actions, cart actions, named-credential calls and fixed paths.
const RELAY_CALLS = [
  ...A.ORDER_ACTIONS.map((a) => ['POST', `${OS}/${a}`]),
  ...Object.keys(A.CART_ACTIONS).map((a) => ['POST', `/actions/standard/${a}`]),
  ...A.CONNECT.map((c) => [c.method, A.samplePath(c.pattern)]),
  ['POST', '/commerce/returns/return-orders'], ['POST', `/commerce/returns/return-orders/${S}/actions/return-items`],
  ['POST', '/commerce/fulfillment/fulfillment-orders'], ['POST', `/commerce/fulfillment/fulfillment-orders/${S}/actions/cancel-item`],
  // Take the payment: each call SomServicePayment holds to the order its scope names.
  ...Object.keys(A.PAYMENT_CALLS).filter((k) => !k.includes('.')).map((k) => ['POST', k.replace('{id}', S)]),
];
const SCOPE = { orderSummaryId: S };

test('the relay runs exactly the calls the gate allows (ALLOWED)', () => {
  for (const [m, p] of RELAY_CALLS) {
    assert.ok(allowed(m, p), `SomServiceActions runs ${m} ${p}, which om-actions.js ALLOWED doesn't list`);
    assert.equal(A.relayRefuses(m, p, {}, SCOPE), null, `the relay refuses its own ${m} ${p}`);
  }
  // Each ALLOWED entry is matched by a call the relay runs, so nothing the gate sends is missing from the relay.
  for (const [m, re] of ALLOWED) assert.ok(RELAY_CALLS.some(([rm, p]) => rm === m && re.test(p)), `om-actions.js allows ${m} ${re}, which SomServiceActions doesn't run`);
  // The alternatives inside ALLOWED's grouped entries, one by one: an action added to one side only fails here.
  const listed = (re) => String(re.source.match(/\(([\w|-]+)\)\$$/)?.[1] || '').split('|').filter(Boolean);
  const os = ALLOWED.filter(([, re]) => re.source.includes('order-summaries'));
  same(os.flatMap(([, re]) => listed(re).map((a) => `${re.source.includes('async-actions') ? 'async-actions' : 'actions'}/${a}`)), A.ORDER_ACTIONS, 'Order Management actions (ALLOWED vs ORDER_ACTIONS)');
  same(listed(ALLOWED.find(([, re]) => re.source.includes('standard'))[1]), Object.keys(A.CART_ACTIONS), 'standard actions (ALLOWED vs CART_ACTIONS)');
});

test('the record writes take the same fields in both', () => {
  same(RESHIP_FIELDS, A.FIELDS.RESHIP_FIELDS, 'a reship (RESHIP_FIELDS)');
  same(RESHIP_LINE_FIELDS, A.FIELDS.RESHIP_LINE_FIELDS, "a reship's lines (RESHIP_LINE_FIELDS)");
  same(CASE_FIELDS, A.FIELDS.CASE_FIELDS, "an exception's new case (CASE_FIELDS)");
  same(CUSTOMER_FIELDS.person, A.FIELDS.PERSON_FIELDS, 'a person account (CUSTOMER_FIELDS.person)');
  same(CUSTOMER_FIELDS.business, A.FIELDS.BUSINESS_FIELDS, 'a business account (CUSTOMER_FIELDS.business)');
  same(['AccountId', ...CUSTOMER_FIELDS.contact], A.FIELDS.CONTACT_FIELDS, "a business's contact (CUSTOMER_FIELDS.contact)");
  assert.equal(NOTE_MAX, A.NOTE_MAX, 'the longest note');
});

test('Mark fulfilled writes the same shipment, from the same fulfillment order fields, in both', () => {
  same(SHIPMENT_FIELDS, A.FIELDS.SHIPMENT_FIELDS, 'a shipment (SHIPMENT_FIELDS)');
  same(SHIPMENT_ITEM_FIELDS, A.FIELDS.SHIPMENT_ITEM_FIELDS, "a shipment's items (SHIPMENT_ITEM_FIELDS)");
  assert.deepEqual(A.SHIPMENT_COPY, SHIPMENT_COPY, 'what a shipment copies from its fulfillment order (SHIPMENT_COPY)');
  assert.equal(A.FULFILLED, FULFILLED, 'the status it sets');
  for (const [name, re] of [['TRACKING_URL', TRACKING_URL], ['DELIVERY_DAY', DELIVERY_DAY]]) {
    assert.equal(A.PATTERNS[name].source, re.source, name);
    assert.equal(A.PATTERNS[name].flags.includes('i'), re.flags.includes('i'), `${name}'s case`);
  }
  // The relay's read is the gate's: the fulfillment order with the fields the shipment copies.
  const v = '/services/data/v68.0/sobjects/FulfillmentOrder/0a3000000000000001';
  assert.ok(A.PATTERNS.FULFIL_URL.test(v) && A.PATTERNS.FULFIL_URL.test(`${v}${SHIPMENT_READ}`), SHIPMENT_READ);
  same(SHIPMENT_READ.replace('?fields=', '').split(','), Object.values(A.SHIPMENT_COPY), 'the read asks for every field the shipment copies');
  assert.match(A.ACTIONS_CLS, /FULFIL_URL\.matcher\(first\)\.matches\(\) \? fulfil\(body\)/, 'the relay sends a Mark fulfilled composite to fulfil()');
  // What ships is the fulfillment order's Product lines with something on them, the lines csOrder() reads for the page
  // (cs-reads.test.mjs): a delivery charge line stays off the shipment on both sides.
  assert.match(A.ACTIONS_CLS, /if \(l\.TypeCode == 'Product' && l\.Quantity != null && l\.Quantity > 0\) onIt\.put\(l\.Id, l\);/, 'the relay ships only Product lines');
});

test('a B2C Commerce product’s new Salesforce products are the same shape, read the same way, in both', () => {
  same(PRODUCT_FIELDS, A.FIELDS.PRODUCT_FIELDS, 'a new product (PRODUCT_FIELDS)');
  assert.equal(PRODUCTS_MAX, A.PRODUCTS_MAX, 'the most products made at once');
  assert.equal(SKU_RE.source, A.PATTERNS.SKU_RE.source, 'SKU_RE');
  assert.ok(A.PATTERNS.PRODUCT_URL.test('/services/data/v68.0/sobjects/Product2') && !A.PATTERNS.PRODUCT_URL.test('/services/data/v68.0/sobjects/PricebookEntry'));
  assert.match(A.ACTIONS_CLS, /PRODUCT_URL\.matcher\(first\)\.matches\(\) \? products\(body, scope\)/, 'the relay sends new products to products()');
  // The relay builds what it saves from its own read of the details, as productFacts() reads them for the gate: the same call
  // (excludeMedia), each variant with no product (else the product itself), less the SKUs a Product2 has, by B2C Commerce's name.
  const core = readFileSync(new URL("../../../public/service-center/data/om-core-commerce.js", import.meta.url), 'utf8');
  assert.match(core, /omDetails\(store, sku, account, '&excludeMedia=true'\)/);
  assert.match(A.ACTIONS_CLS, /ConnectApi\.Repricing\.productDetails\(store, sku, account, null, null, false, true, false, false, false, false\)/, 'the relay reads them with excludeMedia only');
  assert.match(A.ACTIONS_CLS, /made\.add\(new Product2\(Name = want\.get\(s\), Description = want\.get\(s\), StockKeepingUnit = s, ProductCode = s, IsActive = true\)\)/, 'what the relay saves');
  assert.match(A.ACTIONS_CLS, /replaceAll\('<\[\^>\]\*>', ''\)\.unescapeHtml4\(\)\.replace\(NBSP, ' '\)\.normalizeSpace\(\)\.left\(255\)/, 'the relay’s name is plain text on one line');
  assert.match(core, /const productName = \(s, sku\) => \(plain\(s\) \|\| ''\)\.replace\(\/\\s\+\/g, ' '\)\.trim\(\)\.slice\(0, 255\) \|\| sku;/, 'and so is the gate’s');
  assert.match(A.relayRefuses('POST', '/composite', { compositeRequest: [{ url: '/services/data/v68.0/sobjects/Product2' }] }, null), /scope/);
  assert.match(A.relayRefuses('POST', '/composite', { compositeRequest: [{ url: '/services/data/v68.0/sobjects/Product2' }, { url: '/services/data/v68.0/sobjects/PricebookEntry' }] }, { store: S, account: S, sku: 'A1' }), /no record of/);
  assert.equal(A.relayRefuses('POST', '/composite', { compositeRequest: [{ url: '/services/data/v68.0/sobjects/Product2' }] }, { store: S, account: S, sku: 'A1' }), null);
});

test('a product’s picture is the same write, read the same way, in the gate, the relay and the read model', () => {
  assert.equal(PICTURE_RE.source, A.PATTERNS.PICTURE_URL.source, 'PICTURE_RE');
  assert.equal(PICTURE_RE.flags, A.PATTERNS.PICTURE_URL.flags, 'PICTURE_RE’s flags');
  assert.equal(PICTURE_MAX, A.PICTURE_MAX, 'the longest picture address');
  assert.ok(A.PATTERNS.RECORD_PATCH.test(`/sobjects/Product2/${S}`), 'the relay patches a product');
  assert.match(A.ACTIONS_CLS, /else if \(rp\.group\(1\) == 'Product2'\) productPicture\(rp\.group\(2\), body, scope\);/, 'the relay sends a product’s picture to productPicture()');
  // om-core.js can't import om-actions.js, so the read model keeps its own copy: the same address, the same limit.
  const core = readFileSync(new URL("../../../public/service-center/data/om-core-commerce.js", import.meta.url), 'utf8');
  assert.ok(core.includes(`const PICTURE_RE = ${PICTURE_RE}, PICTURE_MAX = ${PICTURE_MAX};`), 'the read model’s picture rule');
  // Both read the details as plain text and take their first direct picture, and the relay saves only DisplayUrl, in user mode.
  assert.match(core, /image: imagesOf\(d\)\.map\(\(i\) => directUrl\(i\.url\)\)\.find\(Boolean\) \|\| null/);
  assert.match(A.ACTIONS_CLS, /replaceAll\('<\[\^>\]\*>', ''\)\.unescapeHtml4\(\)\.trim\(\) : '';\n\s*if \(x\.length\(\) <= PICTURE_MAX && PICTURE_URL\.matcher\(x\)\.matches\(\)\) return x;/);
  assert.match(A.ACTIONS_CLS, /Database\.update\(new Product2\(Id = ps\[0\]\.Id, DisplayUrl = url\), true, AccessLevel\.USER_MODE\);/);
  assert.match(A.relayRefuses('PATCH', `/sobjects/Product2/${S}`, { DisplayUrl: 'https://x.test/a.jpg' }, null), /scope/);
  assert.match(A.relayRefuses('PATCH', `/sobjects/Product2/${S}`, { DisplayUrl: 'https://x.test/a.jpg', Name: 'x' }, { store: S, account: S }), /not the picture/);
  assert.equal(A.relayRefuses('PATCH', `/sobjects/Product2/${S}`, { DisplayUrl: 'https://x.test/a.jpg' }, { store: S, account: S }), null);
});

test('an edit’s and a swap’s lower quantities are a cancel in the relay too, and only a swap’s override gets one past it', () => {
  // The page and the gate: Edit (the gate's `change`) and Swap; only Swap can be overridden, and only Swap sends the override.
  same(Object.keys(ALSO_CANCELS), ['edit', 'change', 'swap'], 'the actions that also cancel');
  same(Object.keys(ALSO_CANCELS).filter((k) => ALSO_CANCELS[k].override), ['swap'], 'the actions an agent can override');
  const returns = readFileSync(new URL("../../../public/service-center/actions/om-actions-returns.js", import.meta.url), 'utf8'), gate = readFileSync(new URL("../../../public/service-center/actions/om-actions.js", import.meta.url), 'utf8');
  assert.match(returns, /b\.overrideCancel === true \? \{ overrideCancel: true \} : null\)/, 'a swap sends its override in the call’s scope');
  assert.doesNotMatch(gate, /overrideCancel: true/, 'an edit never does');
  // Both reach the relay as a change order: it checks the cancel window on every one, and takes the override from the
  // call's scope only with a new product, an active reason and the caller's dedicated permission.
  assert.match(A.ACTIONS_CLS, /SomServicePolicy\.check\(path, body, scope\)/, 'the relay hands the call’s scope to the policy check');
  assert.match(A.ACTIONS_CLS, /SomServicePolicy\.checkReturnReceipt\(\(Id\)\s*(\w+)\.group\(1\),\s*(\w+)\);\s*reply\(res, 200, typed\(ConnectApi\.ReturnOrder\.returnItems\(\1\.group\(1\),\s*\2\)/, 'check the received return before the relay sends it');
  assert.match(A.POLICY_CLS, /FROM ReturnOrderLineItem WHERE ReturnOrderId = :returnId AND Id IN :ids WITH USER_MODE/, 'receipt lines must belong to the actual authorized return order');
  assert.match(A.POLICY_CLS, /outsideReturnWindow\(p, f, orderLine, receiptLine\.CreatedDate, /, 'the request date sets eligibility for receiving');
  assert.match(A.ACTIONS_CLS, /SomServicePolicy\.checkWarehouseRelease\(\(Id\)\s*(\w+)\.group\(1\),\s*(\w+)\);\s*reply\(res, 200, typed\(ConnectApi\.FulfillmentOrder\.cancelFulfillmentOrderLineItems\(\1\.group\(1\),\s*\2\)/, 'check the release before the warehouse changes');
  assert.match(A.POLICY_CLS, /WHERE FulfillmentOrderId = :fulfillmentId AND Id IN :ids WITH USER_MODE/, 'release lines must belong to the actual fulfillment order');
  assert.match(A.POLICY_CLS, /return cancelBreach\(p, f, new Map<String, Object>\{ 'changeItems' => changeItems \}\);/, 'use the ordinary cancel window for the released order lines');
  assert.match(A.POLICY_CLS, /kind != 'change'\) return why;[\s\S]*changeCancel\(c, f, body, scope, osId, submit\)/, 'a change order is checked against the cancel policy');
  assert.match(A.POLICY_CLS, /hasNewProduct && scope != null && scope\.get\('overrideCancel'\) == true/, 'the override requires a new product');
  assert.match(A.POLICY_CLS, /FeatureManagement\.checkPermission\(OVERRIDE_CANCEL_PERMISSION\)/, 'grant the override explicitly');
  assert.match(A.POLICY_CLS, /allowedOverrideReason\(body\.get\('changeReason'\)\)/, 'the override uses the reason on the change itself');
  assert.match(A.POLICY_CLS, /option\.isActive\(\) && reason\.equals\(option\.getValue\(\)\)/, 'the reason must be active');
  assert.match(A.POLICY_CLS, /SomServiceSwapPolicy\.verifies\(\(Id\) osId, f, body\)/, 'the override must cover a verified source unit and replacement');
  assert.match(A.POLICY_CLS, /'som\.policy\.cancel_override_checked'/, 'the submit policy decision is auditable');
  const permissions = '../../../../org/service-app/force-app/main/default/permissionsets';
  const override = readFileSync(new URL(permissions + '/SOM_Override_Cancel_Policy.permissionset-meta.xml', import.meta.url), 'utf8');
  const service = readFileSync(new URL(permissions + '/SOM_Service_Access.permissionset-meta.xml', import.meta.url), 'utf8');
  assert.match(override, /<name>SOM_Override_Cancel_Policy<\/name>/, 'an opt-in permission set grants the override');
  assert.doesNotMatch(service, /SOM_Override_Cancel_Policy/, 'base Service Console access does not grant the override');
});

test('a product the order already has is held to its price on the order in the relay too, a bundle’s made-up parts included', () => {
  const rules = readFileSync(new URL("../../../public/shared/data/om-rules.js", import.meta.url), 'utf8');
  // The page and the gate (om-rules.js addedLower): every add but a charge, and each of its parts that isn't one of its real
  // catalog components (d.components), as the gate sends it, cheapest first; held to the lines the change takes down
  // (dearest first, each line's units once), the rest to the product's price on the order (its dearest line with some left,
  // else its dearest line), a line's price the higher of now and its original.
  assert.match(rules, /const productMarkdown = addedLower\(action, d, b\);\s*if \(productMarkdown == null\) return null;\s*const lower = principal \+ addedPrincipal \+ productMarkdown;/, 'offBy counts it with the lower prices and refuses unknown baselines');
  assert.doesNotMatch(rules, /readdedLower|newShipLower|!k \|\| !down\.has\(k\)|a\.newGroup == null/, 'no add is left out for having no line going down, nor for its ship-to');
  assert.match(rules, /if \(!a \|\| a\.kind === 'charge'\) continue;/, 'a charge never counts');
  assert.match(rules, /addedUnits\(d\.components, b\.add\)/, 'new lines are compared to the known catalog components');
  assert.match(rules, /const real = new Set\(\(Array\.isArray\(components\) \? components : \[\]\)\.map\(\(c\) => \[productKey\(c\?\.parentId\), productKey\(c\?\.childId\)\]\)/, 'the real components: parent and child by product');
  assert.match(rules, /if \(main && k && real\.has\(`\$\{main\}\|\$\{k\}`\)\) continue;\n\s*adds\.push\(\{ k, price: amountOr0\(x\?\.unitPrice\), want: x\?\.scale === 'Constant' \? amountOr0\(x\.quantity\) : q \* amountOr0\(x\?\.quantity\) \}\);/, 'a real component skipped; any other part, as the gate sends it');
  assert.match(rules, /adds\.sort\(\(x, y\) => x\.price - y\.price\);/, 'cheapest first');
  assert.match(rules, /if \(!l \|\| !isFinite\(q\)\) continue;\s*const by = swapped \? q : \(Number\(l\.qty\) \|\| 0\) - q;/, 'a line goes down by what it loses (a swap, by what it swaps)');
  assert.match(rules, /price = Number\(l\.unitPrice\) \|\| 0, at = ds\.findIndex\(\(y\) => y\.price < price\);/, 'taken-down lines dearest first, at their price now');
  assert.match(rules, /p = heldPrice\(l\), x = onOrder\.get\(k\)/, 'the order’s price, by the held price');
  assert.match(rules, /const heldPrice = \(l\) => \{ const now = Number\(l\.unitPrice\) \|\| 0, was = l\.originalUnit == null \|\| l\.originalUnit === '' \? NaN : Number\(l\.originalUnit\); return isFinite\(was\) && was > now \? was : now; \};/, 'the higher of now and its original');
  assert.match(rules, /if \(\(Number\(l\.qty\) \|\| 0\) > 0\) x\.live = /, 'the order’s price: its lines with some left');
  assert.match(rules, /if \(!a\.k \|\| !onOrder\.has\(a\.k\)\) return off;/, 'a product the order doesn’t have, or none, counts nothing');
  assert.match(rules, /const p = onOrder\.get\(a\.k\), price = a\.own \?\? p\.live \?\? p\.all;\s*return replacementMarkdown\(a, down\.get\(a\.k\) \|\| \[\], price, off\);/, 'the rest at the order’s price (a raise’s at its own line’s)');
  assert.match(rules, /if \(want > 0 && price > a\.price \+ 0\.005\) off \+= \(price - a\.price\) \* want;/, 'each remaining unit is compared to the held price');
  // An edit's raised quantity: an add of the difference, at the higher of its new price and its price now, before the adds,
  // what's left of it held to its own line's held price.
  assert.match(rules, /raisedUnits\(products, swapped \? \[\] : changes\)/, 'a swap has no raised quantities');
  const raisedUnits = /^function raisedUnits\(products, changes\) \{[\s\S]*?^\}/m.exec(rules)?.[0];
  assert.match(raisedUnits, /r = !l \|\| !isFinite\(q\) \? 0 : q - \(Number\(l\.qty\) \|\| 0\);\s*if \(!\(r > 0\)\) continue;/, 'a raise: a line above its quantity now');
  assert.match(rules, /const now = Number\(l\.unitPrice\) \|\| 0, set = x\.unitPrice == null \|\| x\.unitPrice === '' \|\| !isFinite\(Number\(x\.unitPrice\)\) \? now : toCents\(x\.unitPrice\);\n\s*adds\.push\(\{ k: productKey\(l\.productId\), price: Math\.max\(set, now\), want: r, own: heldPrice\(l\) \}\);/, 'at the higher of its new price and its price now, held to its own');
  assert.match(rules, /const productKey = \(v\) => \(typeof v === 'string' && v\.trim\(\) \? v\.slice\(0, 15\) : null\);/, 'a product is its first 15 characters; blank is none');
  // The relay (SomServicePolicy.cls addedLower): every New line but a charge, held the same way; a part (tied to its main
  // New line by a relationship) skipped only when it's a real component, read from ProductRelatedComponent.
  assert.match(A.POLICY_CLS, /Decimal off = addedLower\(f, body\);/, 'changeOff counts it with the lower prices');
  assert.doesNotMatch(A.POLICY_CLS, /readdedLower|newShipLower|startsWith\('@\{'\)|parts\.contains|!down\.containsKey\(k\) \|\| r\.get\('UnitPrice'\) == null|r\.get\('TypeCode'\) == 'Product'|r\.get\('TypeCode'\) != 'Product'/, 'no ship-to or untyped line is left out, and no part for being one');
  assert.match(A.POLICY_CLS, /if \(r\.get\('TypeCode'\) == 'Charge'\) continue;/, 'only a charge is left out');
  assert.match(A.POLICY_CLS, /if \(real != null && main != null && key != null && real\.contains\(main \+ '\|' \+ key\)\) continue;/, 'a real component skipped; every part when the catalog can’t be read');
  assert.match(A.POLICY_CLS, /Database\.query\('SELECT ParentProductId, ChildProductId FROM ProductRelatedComponent WHERE ParentProductId IN :parents LIMIT 2000', AccessLevel\.SYSTEM_MODE\)/, 'the same catalog rows as the gate’s');
  assert.match(A.POLICY_CLS, /if \(!Schema\.getGlobalDescribe\(\)\.containsKey\('productrelatedcomponent'\)\) return null;/, 'read dynamically: an org without the object counts every part');
  assert.match(A.POLICY_CLS, /while \(slot < adds\.size\(\) && adds\[slot\]\.price <= a\.price\) slot\+\+;/, 'cheapest first, same prices in order');
  assert.match(A.POLICY_CLS, /if \(k == null \|\| l\.typeCode != 'Product'\) continue;\n\s*Decimal asked = num\(r\.get\('Quantity'\)\);\n\s*if \(asked > l\.quantity\) \{/, 'an Update above the line’s quantity now is a raise');
  assert.match(A.POLICY_CLS, /Decimal given = r\.get\('UnitPrice'\) != null \? num\(r\.get\('UnitPrice'\)\) : l\.unitPrice;\n\s*Units up = new Units\(k, given > l\.unitPrice \? given : l\.unitPrice, asked - l\.quantity\);\n\s*up\.own = heldPrice\(l\);\n\s*raised\.add\(up\);\n\s*continue;\n\s*\}\n\s*if \(asked >= l\.quantity\) continue;/, 'at the higher of its new price and its price now, held to its own; else a line taken down');
  assert.match(A.POLICY_CLS, /List<Units> pool = new List<Units>\(raised\);/, 'the raises before the New lines');
  assert.match(A.POLICY_CLS, /while \(pos < ds\.size\(\) && ds\[pos\]\.price >= l\.unitPrice\) pos\+\+;\n\s*Units d = new Units\(k, l\.unitPrice, l\.quantity - num\(r\.get\('Quantity'\)\)\);/, 'taken-down lines dearest first, at their price now');
  assert.match(A.POLICY_CLS, /static Decimal heldPrice\(Line l\) \{ return l\.originalUnitPrice != null && l\.originalUnitPrice > l\.unitPrice \? l\.originalUnitPrice : l\.unitPrice; \}/, 'the higher of now and its original');
  assert.match(A.POLICY_CLS, /x\.originalUnitPrice = l\.OriginalOrderItem\?\.UnitPrice;/, 'kept from the original order item');
  assert.match(A.POLICY_CLS, /Decimal u = want < d\.left \? want : d\.left;\n\s*d\.left -= u;\n\s*want -= u;\n\s*if \(d\.price > a\.price \+ 0\.005\) off \+= \(d\.price - a\.price\) \* u;/, 'each line’s units used once');
  assert.match(A.POLICY_CLS, /if \(l\.quantity > 0 && \(!livePrice\.containsKey\(k\) \|\| held > livePrice\.get\(k\)\)\) livePrice\.put\(k, held\);/, 'the order’s price: its lines with some left');
  assert.match(A.POLICY_CLS, /if \(a\.key == null \|\| !allPrice\.containsKey\(a\.key\)\) continue;/, 'a product the order doesn’t have, or none, counts nothing');
  assert.match(A.POLICY_CLS, /Decimal price = a\.own != null \? a\.own : livePrice\.containsKey\(a\.key\) \? livePrice\.get\(a\.key\) : allPrice\.get\(a\.key\);\n\s*if \(want > 0 && price > a\.price \+ 0\.005\) off \+= \(price - a\.price\) \* want;/, 'the rest at the order’s price (a raise’s at its own line’s)');
  assert.match(A.POLICY_CLS, /static String productKey\(String id\) \{ return String\.isBlank\(id\) \? null : id\.left\(15\); \}/, 'and in the relay');
  // The cancel window reads a New line the same way: a product unless it's a charge.
  assert.match(A.POLICY_CLS, /if \(item\.get\('TypeCode'\) == 'Charge' \|\| !\(item\.get\('Product2Id'\) instanceof String\)\) return;[\s\S]*?putBack\(change\.restored, product, quantity\);/, 'changeCancel: untyped still counts toward the same product');
});

test('the JavaScript policy and Apex use the same discount history limits', () => {
  const rules = readFileSync(new URL("../../../public/shared/data/om-rules.js", import.meta.url), 'utf8');
  const js = /DISCOUNT_LINE_LIMIT = (\d+);\s*export const DISCOUNT_DETAIL_LIMIT = (\d+);/.exec(rules)?.slice(1);
  const apex = /MAX_LINES = (\d+), MAX_DETAIL_ROWS = (\d+)/.exec(A.POLICY_CLS)?.slice(1);
  assert.deepEqual(js, ['2000', '6000']);
  assert.deepEqual(apex, js);
});

test('an exchange order’s return pays for it in the relay too: read the same way, worth the same, left out of what’s short', () => {
  const facts = readFileSync(new URL("../../../public/shared/data/display-facts.js", import.meta.url), 'utf8'), rules = readFileSync(new URL("../../../public/shared/data/om-rules.js", import.meta.url), 'utf8');
  // The page and the gate (moneyFacts, returnCredit, moneyState): the order's Exchange relationship and the return order on it.
  assert.match(facts, /FROM OrderSummaryRelationship WHERE AssociatedOrderSummaryId IN \(\$\{ids\}\) AND AssociatedRelationshipType = 'Exchange'/, 'the gate reads the Exchange relationship');
  assert.match(facts, /FROM ReturnOrder WHERE Id IN \(\$\{roIds/, 'and the return order it names');
  assert.match(facts, /if \(!ro \|\| !Number\.isFinite\(placed\)\) \{\s*out\.set\(id, null\);\s*continue;\s*\}/, 'an exchange order needs both the return and the placed total, so the gate takes nothing');
  assert.match(facts, /returnCredit\(\{ total: ro\.GrandTotalAmount, status: ro\.Status, category: ro\.StatusCategory \}, placed\)/, 'valued by its total, status and the placed total');
  assert.match(rules, /const short = toCents\(total - paid - held - fromReturn\)/, 'what’s missing leaves it out');
  // The relay (SomServicePayment.cls returnCredit, credit, shortBy): the same rows and fields, the same rule.
  const link = A.PAYMENT_CLS.match(/SELECT ([\w., ]+) FROM OrderSummaryRelationship WHERE AssociatedOrderSummaryId = :osId AND AssociatedRelationshipType = 'Exchange'/);
  assert.ok(link, 'the relay reads the Exchange relationship of the order the hold is for');
  for (const x of link[1].split(/,\s*/)) assert.ok(EXCHANGE_LINK.includes(x) || x === 'AssociatedOrderSummary.OriginalOrder.GrandTotalAmount', `the relay reads OrderSummaryRelationship.${x}, which EXCHANGE_LINK doesn't`);
  const ro = A.PAYMENT_CLS.match(/SELECT ([\w., ]+) FROM ReturnOrder WHERE Id = :ro/);
  assert.ok(ro, 'and the return order it names');
  for (const x of ro[1].split(/,\s*/)) assert.ok(EXCHANGE_RETURN.includes(x), `the relay reads ReturnOrder.${x}, which EXCHANGE_RETURN doesn't`);
  assert.match(A.PAYMENT_CLS, /SELECT MainAttachedToId FROM OrderSummaryRelationship/, 'identify the exchange without reading optional order fields');
  assert.match(A.PAYMENT_CLS, /if \(!Schema\.SObjectType\.Order\.fields\.getMap\(\)\.containsKey\('GrandTotalAmount'\)\) return null;/, 'require the original-order total field for the exchange credit cap');
  assert.match(A.PAYMENT_CLS, /if \(ro == null \|\| ro\.getSobjectType\(\) != ReturnOrder\.SObjectType\) return null;[\s\S]*?return credit\(x\.GrandTotalAmount, placed, x\.Status, x\.StatusCategory\);\s*\}\s*return null;/, 'a return it can’t read is null');
  assert.match(A.PAYMENT_CLS, /if \(f\.shortBy == null\) refuse\(/, 'and refuses the hold');
  assert.match(A.PAYMENT_CLS, /if \(canceled\(status\) \|\| canceled\(category\)\) return 0;\s*Decimal v = nz\(returnTotal\);\s*if \(placed != null && placed < v\) v = placed;/, 'a canceled return pays for nothing; the rest, up to the placed total');
  assert.match(A.PAYMENT_CLS, /static Boolean canceled\(String s\) \{ return s != null && s\.toLowerCase\(\)\.startsWith\('cancel'\); \}/, 'canceled is a status starting cancel');
  assert.match(A.PAYMENT_CLS, /return nz\(o\.GrandTotalAmount\) - paid - held - fromReturn;/, 'what’s short leaves it out');
  // The relay's own test cases, through the JavaScript's rule: the same figure each time.
  const cases = [...A.PAYMENT_TEST_CLS.matchAll(/SomServicePayment\.credit\(([\w.]+), ([\w.]+), '([^']*)', '([^']*)'\) == ([\d.]+)/g)];
  assert.ok(cases.length >= 5, 'the relay’s test has its cases');
  const num = (v) => (v === 'null' ? null : Number(v));
  for (const [, total, placed, status, category, want] of cases) {
    assert.equal(returnCredit({ total: num(total), status, category }, num(placed)), Number(want), `credit(${total}, ${placed}, ${status}, ${category})`);
  }
});

test('the duplicate check reads the fields a new customer is written with', () => {
  same([...CUSTOMER_FIELDS.person, ...CUSTOMER_FIELDS.business], A.DUPLICATE_FIELDS.Account, 'SomConsoleRead DUPLICATE_FIELDS.Account');
  same(CUSTOMER_FIELDS.contact, A.DUPLICATE_FIELDS.Contact, 'SomConsoleRead DUPLICATE_FIELDS.Contact');
});

test('statuses are held to the same rules', () => {
  assert.equal(STATUS_RE.source, A.PATTERNS.STATUS_RE.source, 'STATUS_RE');
  const words = (re) => re.source.replace(/^\.\*\(|\)\.\*$/g, '').split('|').sort();
  assert.deepEqual(words(WAREHOUSE_STATUS), words(A.PATTERNS.WAREHOUSE_STATUS), 'WAREHOUSE_STATUS');
  assert.ok(WAREHOUSE_STATUS.flags.includes('i') && A.PATTERNS.WAREHOUSE_STATUS.flags.includes('i'));
  same(RETURN_NOT_SET.source.replace(/^\^\(|\)\$$/g, '').split('|'), A.FIELDS.RETURN_NOT_SET, 'RETURN_NOT_SET');
});

test('an Id is the same pattern everywhere', () => {
  const ids = ['001000000000001', '001000000000001AAA', '001000000000001AA', '00100000000001', '001000000000001AAAA', '001000000000-001', 'a0Bxx0000000001', ''];
  for (const [name, src] of [['SomServiceActions', A.ID], ['SomServicePolicy', A.POLICY_ID]]) {
    const re = new RegExp(`^${src}$`);
    for (const s of ids) assert.equal(re.test(s), ID_RE.test(s), `${name}'s ID and om-reads.js ID_RE disagree on "${s}"`);
  }
});

test('the policy kinds are the same objects, lookups and fields', () => {
  same(Object.keys(POLICY_KINDS), Object.keys(A.POLICY_KINDS), 'kinds');
  for (const [k, p] of Object.entries(POLICY_KINDS)) {
    assert.equal(p.object, A.POLICY_KINDS[k].object, `${k}: object`);
    assert.equal(p.lookup, A.POLICY_KINDS[k].lookup, `${k}: lookup`);
    same(p.fields, A.POLICY_KINDS[k].fields, `${k}: fields`);
  }
  same(Object.values(POLICY_ACTIONS), Object.keys(A.POLICY_KINDS), 'every action the panels and gate govern maps to a kind the relay checks');
  // SomConsoleRead's /features says whether the policies are deployed by looking for the return policy's object.
  assert.match(A.READ_CLS, new RegExp(`containsKey\\('${POLICY_KINDS.return.object.toLowerCase()}'\\)`));
});

test('in-org batches stay inside what SomConsoleRead takes', () => {
  const page = Number(readFileSync(new URL("../../../public/shared/transport/platform-runtime.js", import.meta.url), 'utf8').match(/^const MAX_BATCH = (\d+);/m)?.[1]);
  assert.ok(page > 0 && page <= A.READ_MAX_BATCH, `om-platform.js MAX_BATCH (${page}) must not pass SomConsoleRead.MAX_BATCH (${A.READ_MAX_BATCH})`);
});

test('OPERATIONS is every operation the gate runs', async () => {
  const actions = createActions({ send: async () => assert.fail('nothing is sent') });
  same(OPERATIONS, actions.operations, 'OPERATIONS');
  for (const op of OPERATIONS) await assert.rejects(actions.run({ op }), (e) => e.message !== 'Unknown action', op);
});

test("the relay's own refusals, as the tests apply them", () => {
  assert.match(A.relayRefuses('POST', `${OS}/actions/submit-nonsense`, {}), /ORDER_ACTIONS/);
  assert.match(A.relayRefuses('POST', '/actions/standard/addCartItem', { inputs: [{ webStoreId: S, extra: 1 }] }), /takes no input extra/);
  assert.match(A.relayRefuses('POST', A.samplePath(A.CONNECT[0].pattern), { cartId: S, more: 1 }), /takes no more/);
  assert.match(A.relayRefuses('POST', `${OS}/actions/preview-change`, { orderItemSummaries: [{ changeType: 'Update', orderItemSummary: { Id: S, Description: 'x' } }] }), /Description/);
  assert.match(A.relayRefuses('POST', `${OS}/actions/preview-change`, { orderAdjustmentGroupSummaries: [] }), /part it doesn't take/);
  assert.equal(A.relayRefuses('POST', `${OS}/actions/preview-change`, { changeReason: 'Other', orderItemSummaries: [{ changeType: 'Update', orderItemSummary: { Id: S, Quantity: 1 } }] }), null);
  assert.match(A.relayRefuses('DELETE', '/sobjects/Account', {}), /no DELETE/);
});

// The relay's reads: what has no Apex method and changes nothing (the pickup estimate, a fulfillment order's routing
// explanation), through the same named credential. Each read, with paths both lists must take and paths near it they must not.
const FO = '0a3000000000001AAA', ROUTING = `/commerce/fulfillment/fulfillment-orders/${FO}/routing-explanation`, PICKUP = '/commerce/delivery/estimation-setup/alpine/estimate/bopis';
const RELAY_READ_CASES = [
  { method: 'POST', ok: [PICKUP, '/commerce/delivery/estimation-setup/alpine.west-2/estimate/bopis'],
    near: [`${PICKUP}/x`, `${PICKUP}?x=1`, '/commerce/delivery/estimation-setup/a/b/estimate/bopis', '/commerce/delivery/estimation-setup/alpine/estimate/estimate-date'],
    fields: ['address', 'maxReturnedLocations', 'products', 'radius', 'unit'] },
  { method: 'GET', ok: [ROUTING, ROUTING.replace(FO, FO.slice(0, 15))],
    near: [ROUTING.replace(FO, '0Q0000000000002CAA'), ROUTING.replace(FO, FO.slice(0, 14)), ROUTING.replace(FO, `${FO}A`), ROUTING.replace(FO, '0a3Ws0000-0AbCdIAK'), `${ROUTING}/x`,
      `${ROUTING}?x=1`, `/commerce/fulfillment/fulfillment-orders/${FO}/actions/cancel-item`, `/commerce/fulfillment/fulfillment-orders/${FO}`],
    fields: [] },
];
test('the relay’s reads are the page’s in-org relay reads, and each is read-only', () => {
  assert.equal(A.CONNECT_READS.length, RELAY_READ_CASES.length, 'SomServiceActions CONNECT_READS');
  assert.equal(RELAY_READS.length, RELAY_READ_CASES.length, 'om-platform.js RELAY_READS');
  for (const { method, ok, near, fields } of RELAY_READ_CASES) {
    const apex = A.CONNECT_READS.filter((c) => c.method === method && ok.every((p) => c.re.test(p)));
    const page = RELAY_READS.filter(([m, re]) => m === method && ok.every((p) => re.test(p)));
    assert.equal(apex.length, 1, `the relay reads ${method} ${ok[0]}`);
    assert.equal(page.length, 1, `the page sends ${method} ${ok[0]} to the relay`);
    for (const p of near) {
      assert.ok(!apex[0].re.test(p), `the relay refuses ${p}`);
      assert.ok(!page[0][1].test(p), `the page doesn't send ${p} to the relay`);
    }
    // A read the other method names is neither one's (a POST to the routing explanation, a GET of the pickup estimate).
    for (const p of ok) assert.equal(A.relayRefuses(method === 'GET' ? 'POST' : 'GET', p, {}) === null, false, p);
    // Read-only: a GET, or a POST om-http.js lets through as a read.
    for (const p of ok) assert.ok(method === 'GET' || readOnlyPost(p, {}), p);
    same(apex[0].fields, fields, `${ok[0]}'s fields`);
  }
  assert.match(A.relayRefuses('POST', PICKUP, { products: [], street: 'x' }), /takes no street/);
  assert.equal(A.relayRefuses('POST', PICKUP, { products: [], address: {}, unit: 'mi', radius: 25, maxReturnedLocations: 5 }), null);
  // The routing explanation takes no body.
  assert.equal(A.relayRefuses('GET', ROUTING, {}), null);
  assert.match(A.relayRefuses('GET', ROUTING, { q: 'x' }), /takes no q/);
});

test('the routing read is the path om-core asks for', async () => {
  const { createCore } = await import("../../../public/composition/om-core.js"), asked = [];
  const core = createCore({ request: async (p, post) => { asked.push([post === undefined ? 'GET' : 'POST', p]); return { success: false }; }, instanceUrl: () => 'https://x.my.salesforce.com', apiVersion: () => null });
  assert.deepEqual(await core.route(`/api/cs/routing/${FO}`), { routing: null, note: 'It was assigned by hand, or routed before the org explained routing.' });
  assert.deepEqual(asked, [['GET', ROUTING]]);
  assert.equal(A.relayRefuses('GET', asked[0][1], {}), null);
});

test('the pickup estimate’s address and products take only their own fields in the relay', () => {
  const path = '/commerce/delivery/estimation-setup/alpine/estimate/bopis', ok = { products: [{ stockKeepingUnit: 'A', quantity: 1 }], address: { countryCode: 'US', postalCode: '60611' }, unit: 'mi', radius: 25, maxReturnedLocations: 5 };
  assert.equal(A.relayRefuses('POST', path, ok), null);
  assert.match(A.relayRefuses('POST', path, { ...ok, address: { ...ok.address, latitude: 41.9 } }), /takes no address\.latitude/);
  assert.match(A.relayRefuses('POST', path, { ...ok, address: { ...ok.address, street: '1 Main St' } }), /takes no address\.street/);
  assert.match(A.relayRefuses('POST', path, { ...ok, products: [{ stockKeepingUnit: 'A', quantity: 1, price: 3 }] }), /takes no products\.price/);
  assert.deepEqual(A.CONNECT_READS[0].nested, { products: ['quantity', 'stockKeepingUnit'], address: ['countryCode', 'postalCode'] });
});

test('the relay takes a new ship-to with several tax lines on a new line and a discount on its charge', () => {
  const taxes = [{ name: 'State tax', rate: 2.9, amount: 0.33 }, { name: 'City tax', rate: 4.81, amount: 0.55 }], P = A.SAMPLE_ID;
  const body = createActions({ send: async () => assert.fail('nothing is sent') }).changeInput({ orderSummaryId: A.SAMPLE_ID, reason: 'Other',
    newGroups: [{ ref: 'g1', address: { name: 'Avery Chen', street: '500 Oak St', city: 'Denver', country: 'US' }, methodId: A.SAMPLE_ID }],
    add: [{ productId: P, name: 'Chai', newGroup: 'g1', quantity: 1, unitPrice: 11.5, tax: taxes },
      { kind: 'charge', productId: P, name: 'Delivery', newGroup: 'g1', quantity: 1, unitPrice: 5, adjustments: [{ name: 'Discount', amount: 2 }], tax: taxes }] }, A.SAMPLE_ID);
  assert.equal(body.orderItemTaxLineItemSummaries.length, 4);
  assert.equal(A.relayRefuses('POST', `${OS}/actions/preview-change`, body), null);
});
