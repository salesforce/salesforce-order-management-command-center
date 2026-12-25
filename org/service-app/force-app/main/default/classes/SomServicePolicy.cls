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
// OM Service Console's order policies (org/policies), checked by the relay (SomServiceActions) before every call that returns,
// cancels or takes money off an order, inside Salesforce. The rules are om-core.js's policyCheck():
//   - a return (preview/submit-return, or a return order, an exchange's included) is refused when a line is past the return
//     window, counted from when it was delivered (else fulfilled, else ordered), or from the order date when the policy says so;
//   - a cancel is refused past the cancel window, in hours from when each line came onto the order: the order date, or the
//     change's for a line a change order added (so what a change added can come off again while it's new);
//   - a change order's lower quantities (Edit's, a swap's) are a cancel too: each product line it takes down, less what the
//     same change adds of that product (a move to a new ship-to), past the window is refused. A swap goes ahead past it when
//     the agent requests an override, has the dedicated permission, and supplies an active change reason and a new product;
//   - a discount (adjust-item, a credit included) or a change order's lower prices (whatever it adds of a product the order
//     already has, bundle parts included, below that product's price on the order included) and discounts are refused when
//     everything agents have taken off the order would go over the amount or the share of its products.
// Only policies set to Block refuse anything; Warn is for the page. First check that the caller can see the order. Then read
// the complete facts and policies in system mode so a user who can't read the policy records is still held to them. An org
// without the policy objects has no policies to apply (they're read dynamically, so this class deploys without them).
// Nothing here writes.
public with sharing class SomServicePolicy {
    public class PolicyException extends Exception {}

    @TestVisible static final Integer MAX_LINES = 2000, MAX_DETAIL_ROWS = 6000;
    static final String OVERRIDE_CANCEL_PERMISSION = 'SOM_Override_Cancel_Policy';
    static final String POLICY_REFUSAL = 'Refused by policy: ';
    static final String ORDER_UNAVAILABLE = 'The order could not be accessed.';
    static final String UNVERIFIED_TAX_LINE = 'The tax line could not be checked on this order';
    static final String UNVERIFIED_LINE = 'The order line and its current amount could not be checked on this order';
    static final String UNVERIFIED_ADJUSTMENT = 'The adjustment could not be checked on this order';
    static final String ID = '[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?';
    static final Pattern ORDER_ACTION = Pattern.compile('^/commerce/order-management/order-summaries/(' + ID + ')/actions/([a-z-]+)$');
    // Each kind's object, the assignment's lookup to it, and its own fields.
    static final Map<String, List<String>> KINDS = new Map<String, List<String>>{
        'return' => new List<String>{ 'SOM_Return_Policy__c', 'Return_Policy__c', 'Return_Window_Days__c, Return_Window_Starts__c' },
        'cancel' => new List<String>{ 'SOM_Cancel_Policy__c', 'Cancel_Policy__c', 'Cancel_Window_Hours__c' },
        'adjust' => new List<String>{ 'SOM_Adjustment_Policy__c', 'Adjustment_Policy__c', 'Max_Percent__c, Max_Amount__c' } };

    public class Policy {
        public String name, currencyIsoCode;
        public Boolean hasCurrencyField = false;
        public Boolean block = true;
        public Decimal days, hours, maxPercent, maxAmount;
        public Boolean fromOrder = false;
    }
    public class Line {
        public String name, productId, typeCode = 'Product';
        public Decimal unitPrice = 0, amount = 0, quantity = 0;
        public Decimal originalUnitPrice, lineAmount, originalQuantity;
        public Boolean currentPriceKnown = true;
        public Datetime deliveredAt;
        public Datetime addedAt; // when a change order added it; null for the lines the order was placed with
        public String how;
        public Map<Id, Decimal> adjustments = new Map<Id, Decimal>(); // each adjustment's amount (negative)
    }
    public class Facts {
        public Datetime placed;
        public Decimal products = 0, discounted = 0; // the order's products now; what agents have taken off since it was placed
        public Map<Id, Line> lines = new Map<Id, Line>();
        public Map<Id, Decimal> taxes = new Map<Id, Decimal>();
        public Map<Id, Id> taxLines = new Map<Id, Id>();
        public Boolean completeHistory = true;
        public Boolean completeLineSet = true, hasCurrencyField = false;
        public Set<String> unknownProductPrices = new Set<String>();
        public String currencyIsoCode;
        public Decimal discountedTax = 0;
        public Map<String, Policy> policies = new Map<String, Policy>();
    }
    @TestVisible static Facts testFacts;
    @TestVisible static Datetime now = Datetime.now();

    // The relay's call, as it arrives: refused here when a Block policy forbids it. Calls no policy governs pass through.
    // `scope` is what the page says about the call beyond Order Management's input (a swap's `overrideCancel`), or null.
    public static void check(String path, Map<String, Object> body) { check(path, body, null); }
    public static void check(String path, Map<String, Object> body, Map<String, Object> scope) {
        String osId = null, kind = null;
        Matcher o = ORDER_ACTION.matcher(path);
        if (o.matches()) {
            osId = o.group(1);
            kind = orderPolicyKind(o.group(2));
        } else if (path == '/commerce/returns/return-orders' && body.get('orderSummaryId') instanceof String) {
            osId = (String) body.get('orderSummaryId');
            kind = 'return';
        }
        if (kind == null || osId == null || !Pattern.matches(ID, osId)) return; // the relay's own checks refuse a bad Id
        Facts f = testFacts != null ? testFacts : load(osId, kind);
        if (f == null) return;
        String why = breach(kind, f, body, scope, osId, path.endsWith('/submit-change'));
        if (why != null) throw new PolicyException(POLICY_REFUSAL + why);
    }

    private static String orderPolicyKind(String action) {
        if (action.endsWith('-cancel')) return 'cancel';
        if (action.endsWith('-return')) return 'return';
        if (action.startsWith('adjust-item')) return 'adjust';
        if (action.endsWith('-change')) return 'change';
        return null;
    }

    static final String RETURN_RECEIPT_UNAVAILABLE = 'The return order and its lines could not be checked.';

    // Receipt uses the return line's start date rather than the receipt date, so goods authorized on time can arrive later.
    public static void checkReturnReceipt(Id returnId, ConnectApi.ReturnItemsInputRepresentation input) {
        Set<Id> ids = receiptLineIds(input);

        Id orderId;
        Map<Id, ReturnOrderLineItem> lines;
        try {
            List<ReturnOrder> returns = [SELECT OrderSummaryId FROM ReturnOrder WHERE Id = :returnId WITH USER_MODE LIMIT 1];
            if (returns.isEmpty() || returns[0].OrderSummaryId == null) throw new PolicyException(RETURN_RECEIPT_UNAVAILABLE);
            orderId = returns[0].OrderSummaryId;
            requireRelatedOrder(orderId, RETURN_RECEIPT_UNAVAILABLE);
            lines = new Map<Id, ReturnOrderLineItem>([
                SELECT Id, OrderItemSummaryId, CreatedDate, Type
                FROM ReturnOrderLineItem WHERE ReturnOrderId = :returnId AND Id IN :ids WITH USER_MODE
            ]);
        } catch (QueryException e) {
            throw new PolicyException(RETURN_RECEIPT_UNAVAILABLE);
        }
        if (lines.size() != ids.size()) throw new PolicyException(RETURN_RECEIPT_UNAVAILABLE);

        Boolean acceptsGoods = false;
        for (ConnectApi.ReturnOrderItemInputRepresentation item : input.returnOrderItems) {
            if (item.quantityReturned > 0) acceptsGoods = true;
        }
        Facts f = null;
        if (acceptsGoods) {
            f = testFacts != null ? testFacts : load(orderId, 'return');
        }
        String why = returnReceiptBreach(f, input, lines);
        if (why != null) throw new PolicyException(POLICY_REFUSAL + why);
    }

    static Set<Id> receiptLineIds(ConnectApi.ReturnItemsInputRepresentation input) {
        Set<Id> ids = new Set<Id>();
        for (ConnectApi.ReturnOrderItemInputRepresentation item : input.returnOrderItems) addReceiptLine(ids, item.returnOrderLineItemId);
        if (input.returnOrderItemDeliveryCharges != null) {
            for (ConnectApi.ReturnOrderItemDeliveryChargeInputRepresentation item : input.returnOrderItemDeliveryCharges) {
                addReceiptLine(ids, item.returnOrderLineItemId);
            }
        }
        if (ids.size() > 100) throw new PolicyException(RETURN_RECEIPT_UNAVAILABLE);
        return ids;
    }

    static void addReceiptLine(Set<Id> ids, String value) {
        if (!ids.add((Id) value)) throw new PolicyException(RETURN_RECEIPT_UNAVAILABLE);
    }

    @TestVisible
    static String returnReceiptBreach(Facts f, ConnectApi.ReturnItemsInputRepresentation input, Map<Id, ReturnOrderLineItem> lines) {
        Boolean acceptsGoods = false;
        Policy p = f == null ? null : f.policies.get('return');
        Boolean checkWindow = p != null && p.block && p.days != null;
        for (ConnectApi.ReturnOrderItemInputRepresentation item : input.returnOrderItems) {
            if (item.quantityReturned == 0) continue;
            acceptsGoods = true;
            if (!checkWindow) continue;
            ReturnOrderLineItem receiptLine = lines.get((Id) item.returnOrderLineItemId);
            Line orderLine = f.lines.get(receiptLine.OrderItemSummaryId);
            if (orderLine == null || receiptLine.CreatedDate == null) return RETURN_RECEIPT_UNAVAILABLE;
            String why = outsideReturnWindow(p, f, orderLine, receiptLine.CreatedDate, ' before this return was opened');
            if (why != null) return why;
        }
        return returnReceiptChargeBreach(acceptsGoods, input.returnOrderItemDeliveryCharges, lines);
    }

    static String returnReceiptChargeBreach(Boolean acceptsGoods,
        List<ConnectApi.ReturnOrderItemDeliveryChargeInputRepresentation> deliveryCharges, Map<Id, ReturnOrderLineItem> lines) {
        if (deliveryCharges == null) return null;
        for (ConnectApi.ReturnOrderItemDeliveryChargeInputRepresentation item : deliveryCharges) {
            ReturnOrderLineItem charge = lines.get((Id) item.returnOrderLineItemId);
            if (!acceptsGoods || charge.Type != 'Delivery Charge') return RETURN_RECEIPT_UNAVAILABLE;
        }
        return null;
    }

    static final String WAREHOUSE_RELEASE_UNAVAILABLE = 'The fulfillment order and its lines could not be checked.';

    // Cancel and Move share the warehouse release call, so both honor a configured Block cancel window here.
    public static void checkWarehouseRelease(Id fulfillmentId, ConnectApi.FulfillmentOrderLineItemsToCancelInputRepresentation input) {
        Set<Id> ids = new Set<Id>();
        for (ConnectApi.FulfillmentOrderLineItemInputRepresentation item : input.fulfillmentOrderLineItemsToCancel) {
            if (!ids.add((Id) item.fulfillmentOrderLineItemId)) throw new PolicyException(WAREHOUSE_RELEASE_UNAVAILABLE);
        }
        if (ids.size() > 100) throw new PolicyException(WAREHOUSE_RELEASE_UNAVAILABLE);

        Id orderId;
        Map<Id, FulfillmentOrderLineItem> lines;
        try {
            List<FulfillmentOrder> fulfillment = [
                SELECT OrderSummaryId FROM FulfillmentOrder WHERE Id = :fulfillmentId WITH USER_MODE LIMIT 1
            ];
            if (fulfillment.isEmpty() || fulfillment[0].OrderSummaryId == null) throw new PolicyException(WAREHOUSE_RELEASE_UNAVAILABLE);
            orderId = fulfillment[0].OrderSummaryId;
            requireRelatedOrder(orderId, WAREHOUSE_RELEASE_UNAVAILABLE);
            lines = new Map<Id, FulfillmentOrderLineItem>([
                SELECT Id, OrderItemSummaryId FROM FulfillmentOrderLineItem
                WHERE FulfillmentOrderId = :fulfillmentId AND Id IN :ids WITH USER_MODE
            ]);
        } catch (QueryException e) {
            throw new PolicyException(WAREHOUSE_RELEASE_UNAVAILABLE);
        }
        if (lines.size() != ids.size()) throw new PolicyException(WAREHOUSE_RELEASE_UNAVAILABLE);

        Facts f = testFacts != null ? testFacts : load(orderId, 'cancel');
        String why = warehouseReleaseBreach(f, input, lines);
        if (why != null) throw new PolicyException(POLICY_REFUSAL + why);
    }

    static void requireRelatedOrder(Id orderId, String message) {
        List<OrderSummary> orders = [SELECT Id FROM OrderSummary WHERE Id = :orderId WITH USER_MODE LIMIT 1];
        if (orders.isEmpty()) throw new PolicyException(message);
    }

    @TestVisible
    static String warehouseReleaseBreach(Facts f, ConnectApi.FulfillmentOrderLineItemsToCancelInputRepresentation input,
        Map<Id, FulfillmentOrderLineItem> lines) {
        Policy p = f == null ? null : f.policies.get('cancel');
        if (p == null || !p.block || p.hours == null) return null;

        List<Object> changeItems = new List<Object>();
        for (ConnectApi.FulfillmentOrderLineItemInputRepresentation item : input.fulfillmentOrderLineItemsToCancel) {
            Id orderLine = lines.get((Id) item.fulfillmentOrderLineItemId).OrderItemSummaryId;
            if (orderLine == null || !f.lines.containsKey(orderLine)) return WAREHOUSE_RELEASE_UNAVAILABLE;
            changeItems.add(new Map<String, Object>{ 'orderItemSummaryId' => String.valueOf(orderLine), 'quantity' => item.quantity });
        }
        return cancelBreach(p, f, new Map<String, Object>{ 'changeItems' => changeItems });
    }

    // Why the call goes past a Block policy, or null.
    static String breach(String kind, Facts f, Map<String, Object> body, Map<String, Object> scope, String osId, Boolean submit) {
        String why = policyBreach(kind, f, body);
        if (why != null || kind != 'change') return why;
        Policy c = f.policies.get('cancel');
        return c == null || !c.block || c.hours == null ? null : changeCancel(c, f, body, scope, osId, submit);
    }
    static String policyBreach(String kind, Facts f, Map<String, Object> body) {
        Policy p = f.policies.get(kind == 'change' ? 'adjust' : kind);
        if (p == null || (!p.block && kind != 'adjust' && kind != 'change')) return null;
        if (kind == 'cancel' && p.hours != null) return cancelBreach(p, f, body);
        if (kind == 'return' && p.days != null) return returnBreach(p, f, body);
        if (kind == 'adjust' || kind == 'change') {
            Decimal off = kind == 'adjust' ? adjustOff(f, body) : changeOff(f, body);
            return discountBreach(p, f, off);
        }
        return null;
    }

    static String cancelBreach(Policy p, Facts f, Map<String, Object> body) {
        // The line furthest past its window; with no line named, the order's own window.
        Line late = null;
        Boolean named = false;
        for (Object x : rowsOf(body.get('changeItems'))) {
            Map<String, Object> m = asMap(x);
            Line l = lineOf(f, m.get('orderItemSummaryId'));
            if (l == null || num(m.get('quantity')) <= 0) continue;
            named = true;
            if (isLate(p, startOf(f, l)) && (late == null || earlier(startOf(f, l), startOf(f, late)))) late = l;
        }
        if (late != null || (!named && isLate(p, f.placed))) return window(p, f, late);
        return null;
    }

    static String returnBreach(Policy p, Facts f, Map<String, Object> body) {
        String key = body.containsKey('returnOrderLineItems') ? 'returnOrderLineItems' : 'changeItems';
        for (Object x : rowsOf(body.get(key))) {
            Line l = lineOf(f, asMap(x).get('orderItemSummaryId'));
            String why = outsideReturnWindow(p, f, l, now, ' ago');
            if (why != null) return why;
        }
        return null;
    }

    static String outsideReturnWindow(Policy p, Facts f, Line l, Datetime evaluatedAt, String relative) {
        Boolean fromDelivery = !p.fromOrder && l != null && l.deliveredAt != null;
        Datetime start = fromDelivery ? l.deliveredAt : f.placed;
        if (start == null) return null;
        Decimal elapsedDays = Decimal.valueOf(evaluatedAt.getTime() - start.getTime()) / 86400000;
        if (elapsedDays <= p.days) return null;
        String reason = fromDelivery ? nameOf(l) + ' was ' + l.how + ' ' : 'This order was placed ';
        return reason + plural(elapsedDays.intValue(), 'day') + relative + ', and returns are allowed for '
            + plural(p.days.intValue(), 'day') + ' after ' + (p.fromOrder ? 'the order.' : 'delivery.');
    }

    static String discountBreach(Policy p, Facts f, Decimal off) {
        if (off <= 0 || !p.block) return null;
        if (!f.completeHistory && (p.maxPercent != null || p.maxAmount != null)) throw new PolicyException('The complete discount history could not be checked on this order');
        if (p.maxAmount != null && !comparableCurrency(p, f)) return 'The adjustment policy currency must match the order currency. Ask an administrator to check the amount limit.';
        Decimal total = cents(f.discounted + off), base = f.products + f.discounted - f.discountedTax;
        String so = f.discounted > 0.005 ? 'With ' + money(f.discounted) + ' already taken off this order, this ' + money(off) + ' makes ' + money(total) : 'This takes ' + money(off) + ' off';
        if (p.maxAmount != null && total > p.maxAmount + 0.005) return so + ', and an order can get at most ' + money(p.maxAmount) + '.';
        if (p.maxPercent == null) return null;
        if (base <= 0) return so + ', and the order has no product amount against which to allow a percentage discount.';
        Decimal share = total / base * 100;
        if (share > p.maxPercent + 0.005) return so + ', ' + share.setScale(1) + '% of the order\'s products, and an order can get at most ' + p.maxPercent.stripTrailingZeros().toPlainString() + '%.';
        return null;
    }
    static Boolean comparableCurrency(Policy p, Facts f) {
        if (!f.hasCurrencyField && !p.hasCurrencyField && f.currencyIsoCode == null && p.currencyIsoCode == null) return true;
        return !String.isBlank(f.currencyIsoCode) && !String.isBlank(p.currencyIsoCode) && Pattern.matches('[a-zA-Z]{3}', p.currencyIsoCode.trim())
            && f.currencyIsoCode.trim().equalsIgnoreCase(p.currencyIsoCode.trim());
    }

    class CancelCut {
        Line line;
        Decimal quantity;

        CancelCut(Line line, Decimal quantity) {
            this.line = line;
            this.quantity = quantity;
        }
    }

    class CancelChange {
        Map<String, Decimal> restored = new Map<String, Decimal>();
        List<CancelCut> cuts = new List<CancelCut>();
        Boolean hasNewProduct = false;
    }

    // A change order cancels any units it cuts without restoring them on the same product. Restored units cover the oldest
    // lines first. An authorized swap can override the cancel window for its verified replacement.
    static String changeCancel(Policy p, Facts f, Map<String, Object> body, Map<String, Object> scope, String osId, Boolean submit) {
        CancelChange change = collectCancelChange(f, body);
        CancelCut late = lateCancelCut(p, f, change);
        if (late == null) return null;
        if (change.hasNewProduct && scope != null && scope.get('overrideCancel') == true) {
            return cancelOverrideBreach(f, body, osId, submit);
        }
        return 'Taking ' + nameOf(late.line) + ' down by ' + late.quantity.stripTrailingZeros().toPlainString() + ' is a cancel. '
            + window(p, f, late.line);
    }

    static CancelChange collectCancelChange(Facts f, Map<String, Object> body) {
        CancelChange change = new CancelChange();
        for (Object x : rowsOf(body.get('orderItemSummaries'))) {
            Map<String, Object> entry = asMap(x), item = asMap(entry.get('orderItemSummary'));
            if (entry.get('changeType') == 'New') {
                recordNewCancelProduct(change, item);
                continue;
            }
            Line line = entry.get('changeType') == 'Update' && item.get('Quantity') != null ? lineOf(f, item.get('Id')) : null;
            if (line == null || line.typeCode != 'Product') continue;
            Decimal cut = line.quantity - num(item.get('Quantity'));
            if (cut > 0) change.cuts.add(new CancelCut(line, cut));
            else putBack(change.restored, line.productId, -cut);
        }
        return change;
    }

    static void recordNewCancelProduct(CancelChange change, Map<String, Object> item) {
        // Untyped product lines still offset a cut, but only a valid new product can support an override.
        if (item.get('TypeCode') == 'Charge' || !(item.get('Product2Id') instanceof String)) return;
        String product = (String) item.get('Product2Id');
        Decimal quantity = num(item.get('Quantity'));
        if (item.get('TypeCode') == 'Product' && product.startsWith('01t') && Pattern.matches(ID, product)
            && quantity > 0 && quantity == quantity.setScale(0)) change.hasNewProduct = true;
        putBack(change.restored, product, quantity);
    }

    static List<CancelCut> oldestCancelCuts(Facts f, List<CancelCut> cuts) {
        List<CancelCut> ordered = new List<CancelCut>();
        for (CancelCut cut : cuts) {
            Integer pos = 0;
            Datetime starts = startOf(f, cut.line);
            while (pos < ordered.size() && !earlier(starts, startOf(f, ordered[pos].line))) pos++;
            if (pos == ordered.size()) ordered.add(cut);
            else ordered.add(pos, cut);
        }
        return ordered;
    }

    static CancelCut lateCancelCut(Policy p, Facts f, CancelChange change) {
        CancelCut late = null;
        for (CancelCut cut : oldestCancelCuts(f, change.cuts)) {
            String product = cut.line.productId;
            Decimal left = product != null && change.restored.containsKey(product) ? change.restored.get(product) : 0;
            Decimal restored = cut.quantity < left ? cut.quantity : left;
            if (product != null) change.restored.put(product, left - restored);
            Decimal remaining = cut.quantity - restored;
            if (remaining > 0 && isLate(p, startOf(f, cut.line)) && late == null) {
                late = new CancelCut(cut.line, remaining);
            }
        }
        return late;
    }

    static String cancelOverrideBreach(Facts f, Map<String, Object> body, String osId, Boolean submit) {
        if (!FeatureManagement.checkPermission(OVERRIDE_CANCEL_PERMISSION)) {
            System.debug(LoggingLevel.WARN, JSON.serialize(cancelOverrideDenial(osId, submit)));
            return 'You do not have permission to override the cancel policy.';
        }
        String reason = allowedOverrideReason(body.get('changeReason'));
        if (reason == null) return 'Choose an active change reason to override the cancel policy.';
        if (!SomServiceSwapPolicy.verifies((Id) osId, f, body)) return 'The swapped items and their replacement could not be checked.';
        if (submit) {
            System.debug(LoggingLevel.WARN, JSON.serialize(new Map<String, Object>{
                'event' => 'som.policy.cancel_override_checked', 'orderSummaryId' => osId, 'userId' => UserInfo.getUserId(),
                'reason' => reason, 'requestId' => System.Request.getCurrent()?.getRequestId()
            }));
        }
        return null;
    }

    @TestVisible
    static Map<String, Object> cancelOverrideDenial(String orderId, Boolean submit) {
        return new Map<String, Object>{
            'event' => 'som.policy.cancel_override_denied', 'actor' => UserInfo.getUserId(),
            'action' => submit ? 'submit-change' : 'preview-change', 'target' => orderId,
            'timestamp' => System.now(), 'outcome' => 'denied', 'reason' => 'missing_permission',
            'requestId' => System.Request.getCurrent()?.getRequestId()
        };
    }

    @TestVisible static Set<String> testOverrideReasons;
    static String allowedOverrideReason(Object value) {
        if (!(value instanceof String)) return null;
        String reason = (String) value;
        if (String.isBlank(reason) || reason.length() > 255) return null;
        if (testOverrideReasons != null) return testOverrideReasons.contains(reason) ? reason : null;
        Schema.SObjectType source = Schema.getGlobalDescribe().get('OrderItemSummaryChange');
        if (source == null) return null;
        Schema.SObjectField field = source.getDescribe().fields.getMap().get('Reason');
        if (field == null) return null;
        for (Schema.PicklistEntry option : field.getDescribe().getPicklistValues()) {
            if (option.isActive() && reason.equals(option.getValue())) return option.getValue();
        }
        return null;
    }
    // When a line's cancel window starts, whether it's past it, and why, as om-rules.js says it.
    static Datetime startOf(Facts f, Line l) { return l != null && l.addedAt != null ? l.addedAt : f.placed; }
    static Boolean isLate(Policy p, Datetime t) { return t != null && hoursSince(t) > p.hours; }
    static Boolean earlier(Datetime a, Datetime b) { return a != null && (b == null || a < b); }
    static String window(Policy p, Facts f, Line l) {
        Decimal h = hoursSince(startOf(f, l));
        String ago = (h < 48 ? plural(h.intValue(), 'hour') : plural((h / 24).intValue(), 'day')) + ' ago, and items can be cancelled up to ' + plural(p.hours.intValue(), 'hour');
        return l != null && l.addedAt != null ? nameOf(l) + ' was added to the order ' + ago + ' after they\'re ordered.' : 'This order was placed ' + ago + ' after it\'s placed.';
    }
    static Line lineOf(Facts f, Object v) { return v instanceof String && Pattern.matches(ID, (String) v) ? f.lines.get((Id) (String) v) : null; }
    static String nameOf(Line l) { return l.name == null ? 'An item' : l.name; }
    static void putBack(Map<String, Decimal> back, String k, Decimal q) { if (k != null && q > 0) back.put(k, (back.containsKey(k) ? back.get(k) : 0) + q); }

    // adjust-item: each line's amount off (sent negative), or its percentage of the line.
    static Decimal adjustOff(Facts f, Map<String, Object> body) {
        Decimal off = 0;
        Set<Id> used = new Set<Id>();
        for (Object x : rowsOf(body.get('adjustItems'))) {
            Map<String, Object> m = asMap(x);
            Id id = ownedId(m.get('orderItemSummaryId'), UNVERIFIED_LINE);
            Line l = f.lines.get(id);
            if (l == null || !used.add(id)) throw new PolicyException(UNVERIFIED_LINE);
            Decimal v = discountAmount(m.get('amount'), false);
            if (m.get('adjustmentType') == 'Percentage') {
                if (l.amount == null || v > 100) throw new PolicyException(UNVERIFIED_LINE);
                off += Math.max(0, cents(l.amount)) * v / 100;
            } else if (m.get('adjustmentType') == 'AmountWithTax' || m.get('adjustmentType') == 'AmountWithoutTax') off += v;
            else throw new PolicyException(UNVERIFIED_ADJUSTMENT);
        }
        return cents(off);
    }
    static Id ownedId(Object value, String message) {
        if (!(value instanceof String) || !Pattern.matches(ID, (String) value)) throw new PolicyException(message);
        return (Id) (String) value;
    }
    // The relay's contract carries a discount as a negative amount. Existing adjustments can also be cleared.
    static Decimal discountAmount(Object raw, Boolean allowZero) {
        if (!(raw instanceof Decimal || raw instanceof Integer || raw instanceof Long || raw instanceof Double)) throw new PolicyException(UNVERIFIED_ADJUSTMENT);
        Decimal v = num(raw);
        if (v > 0 || (!allowZero && v == 0) || v < -1000000000 || cents(v) != v) throw new PolicyException(UNVERIFIED_ADJUSTMENT);
        return -v;
    }
    // A change order: unit prices lowered (at the new quantity), what it adds of a product the order already has below that
    // product's price (addedLower), and its discounts (all sent negative): new ones and existing ones made bigger, less those
    // made smaller, so a discount a swap moves from the item to its replacement adds nothing.
    static Decimal changeOff(Facts f, Map<String, Object> body) {
        Decimal off = addedLower(f, body);
        Map<Id, Decimal> quantities = new Map<Id, Decimal>();
        Set<String> addedLines = new Set<String>();
        for (Object x : rowsOf(body.get('orderItemSummaries'))) {
            off += changedLineOff(f, asMap(x), quantities, addedLines);
        }
        off += changeAdjustmentOff(f, body, addedLines);
        return off + changeTaxOff(f, body, quantities, addedLines);
    }

    static Decimal changedLineOff(Facts f, Map<String, Object> m, Map<Id, Decimal> quantities, Set<String> addedLines) {
        Map<String, Object> r = asMap(m.get('orderItemSummary'));
        Boolean updating = m.get('changeType') == 'Update';
        Line l = updating && r.get('Id') instanceof String ? f.lines.get((String) r.get('Id')) : null;
        if (updating && (l == null || !l.currentPriceKnown)) throw new PolicyException(UNVERIFIED_LINE);
        Decimal qty = num(r.get('Quantity')), unit = num(r.get('UnitPrice')), expected = cents(qty * unit);
        Decimal requested = r.get('TotalLineAmount') == null ? expected : num(r.get('TotalLineAmount'));
        if (updating) {
            quantities.put((Id) (String) r.get('Id'), qty);
            Decimal previous = l.lineAmount != null && l.quantity > 0 ? cents(l.lineAmount * qty / l.quantity) : cents(l.unitPrice * qty);
            return Math.max(0, Math.max((l.unitPrice - unit) * qty, previous - requested));
        }
        if (m.get('changeType') != 'New') return 0;
        if (m.get('referenceId') != null) addedLines.add('@{' + (String) m.get('referenceId') + '}');
        return Math.max(0, expected - requested);
    }

    static Decimal changeAdjustmentOff(Facts f, Map<String, Object> body, Set<String> addedLines) {
        Map<Id, Decimal> current = new Map<Id, Decimal>();
        for (Line l : f.lines.values()) current.putAll(l.adjustments);
        Decimal discounts = 0;
        for (Object x : rowsOf(body.get('orderItemAdjustmentLineSummaries'))) {
            Map<String, Object> m = asMap(x), r = asMap(m.get('orderItemAdjustmentLineSummary'));
            if (m.get('changeType') == 'New') {
                checkNewParent(f, r.get('OrderItemSummaryId'), addedLines, UNVERIFIED_ADJUSTMENT);
                discounts += discountAmount(r.get('Amount'), false);
            } else {
                Id id = ownedId(r.get('Id'), UNVERIFIED_ADJUSTMENT);
                Decimal was = current.remove(id);
                if (m.get('changeType') != 'Update' || was == null) throw new PolicyException(UNVERIFIED_ADJUSTMENT);
                discounts += discountAmount(r.get('Amount'), true) + was;
            }
        }
        return Math.max(0, discounts);
    }

    static Decimal changeTaxOff(Facts f, Map<String, Object> body, Map<Id, Decimal> quantities, Set<String> addedLines) {
        Map<String, Decimal> taxByLine = new Map<String, Decimal>();
        Set<Id> updatedTaxes = new Set<Id>();
        for (Object x : rowsOf(body.get('orderItemTaxLineItemSummaries'))) {
            Map<String, Object> m = asMap(x), r = asMap(m.get('orderItemTaxLineItemSummary'));
            Decimal delta = -num(r.get('Amount'));
            String key;
            if (m.get('changeType') == 'New') {
                key = checkNewParent(f, r.get('OrderItemSummaryId'), addedLines, UNVERIFIED_TAX_LINE);
            } else {
                Id id = (Id) (String) r.get('Id'), lineId = f.taxLines.get(id);
                Decimal was = f.taxes.get(id);
                if (was == null || !f.lines.containsKey(lineId) || !updatedTaxes.add(id)) throw new PolicyException(UNVERIFIED_TAX_LINE);
                key = String.valueOf(lineId);
                delta += remainingTax(was, f.lines.get(lineId).quantity, quantities.get(lineId));
            }
            taxByLine.put(key, (taxByLine.containsKey(key) ? taxByLine.get(key) : 0) + delta);
        }
        Decimal off = 0;
        for (Decimal delta : taxByLine.values()) off += Math.max(0, delta);
        return off;
    }

    static String checkNewParent(Facts f, Object parent, Set<String> addedLines, String message) {
        if (!(parent instanceof String)) throw new PolicyException(message);
        if (addedLines.contains((String) parent)) return (String) parent;
        if (lineOf(f, parent) == null) throw new PolicyException(message);
        return String.valueOf((Id) (String) parent);
    }
    static Decimal cents(Decimal v) { return v.setScale(2, RoundingMode.HALF_UP); }
    // Only the retained quantity's positive tax is held to the discount cap.
    static Decimal remainingTax(Decimal was, Decimal oldQty, Decimal qty) {
        return was > 0 && oldQty != null && oldQty > 0 && qty != null && qty < oldQty ? cents(was * Math.max(0, qty) / oldQty) : was;
    }
    // What a change order adds of a product the order already has, below that product's price, as om-rules.js addedLower()
    // counts it: a move to a new ship-to (its line goes down and the product goes in there), the same product re-added anywhere,
    // or simply more of it. Every New line that isn't a charge (TypeCode Charge; one with no TypeCode is a product) counts,
    // but a bundle's part that's one of its real catalog components never does, at any price: a part is a New line a
    // relationship the change makes ties to a main New line (`@{newN}` → `@{newM}`), and a real component is a
    // ProductRelatedComponent with the main line's product as parent and the part's as child (componentsOf). A part that isn't
    // one, a part with no relationship, and every part when the components can't be read count like any add. The cheapest go
    // first. Each is held first to its product's lines the change takes down (an Update to a lower Quantity, 0 included),
    // dearest first, at each line's unit price now, for as many units as they go down by, each line's units used once: they
    // come off at that price, and a line's earlier discount is already in what was taken off before. What's left of it is
    // held to the product's price on the order: the dearest of its lines with some left before the change, else of all of
    // them (every one cancelled), each line at the higher of its unit price now and its original one (heldPrice). Each unit
    // counts (that price − its own) when positive. An edit's raised quantity counts like an add: an Update above the line's
    // quantity now adds the difference, at the higher of its new unit price (else its own) and its price now (the Update's
    // own lower price counts the difference on the whole line, so those units don't count twice), into the same pool before
    // the New lines, held first to taken-down units, then to that line's own held price, not the product's dearest line
    // (raising a bundle raises its $0 part lines with it). A product the order doesn't have counts nothing. What stays on a line at a lower price
    // is the Update's own lower price, counted in changeOff(). A product is its Id's first 15 characters (productKey); a blank
    // one is no product, and matches nothing.
    class Units {
        public String key;
        public Decimal price, left;
        public Decimal own; // a raise's: its own line's held price, which what's left of it is held to; null for an add
        public Units(String key, Decimal price, Decimal left) { this.key = key; this.price = price; this.left = left; }
    }
    static Decimal addedLower(Facts f, Map<String, Object> body) {
        // The product's price on the order: its dearest line with some left, else its dearest line.
        Map<String, Decimal> livePrice = new Map<String, Decimal>(), allPrice = new Map<String, Decimal>();
        for (Line l : f.lines.values()) {
            String k = productKey(l.productId);
            if (k == null || l.typeCode != 'Product') continue;
            Decimal held = heldPrice(l);
            if (!allPrice.containsKey(k) || held > allPrice.get(k)) allPrice.put(k, held);
            if (l.quantity > 0 && (!livePrice.containsKey(k) || held > livePrice.get(k))) livePrice.put(k, held);
        }
        // A bundle's parts: each part's reference → its main line's.
        Map<String, String> mainOf = new Map<String, String>();
        for (Object x : rowsOf(body.get('orderItemSummaryRelationships'))) {
            Map<String, Object> rel = asMap(asMap(x).get('orderItemSummaryRelationship'));
            if (rel.get('MainOrderItemSummaryId') instanceof String && rel.get('AssociatedOrderItemSummaryId') instanceof String) mainOf.put((String) rel.get('AssociatedOrderItemSummaryId'), (String) rel.get('MainOrderItemSummaryId'));
        }
        Map<String, List<Units>> down = new Map<String, List<Units>>();
        List<Units> raised = new List<Units>(); // an edit's raised quantities, in the change's order
        List<Map<String, Object>> news = new List<Map<String, Object>>();
        Map<String, String> productOf = new Map<String, String>(); // a New line's reference → its Product2Id
        for (Object x : rowsOf(body.get('orderItemSummaries'))) {
            Map<String, Object> m = asMap(x), r = asMap(m.get('orderItemSummary'));
            if (m.get('changeType') == 'New') {
                if (r.get('TypeCode') == 'Charge') continue;
                news.add(m);
                if (r.get('Product2Id') instanceof String) productOf.put('@{' + String.valueOf(m.get('referenceId')) + '}', (String) r.get('Product2Id'));
                continue;
            }
            Line l = m.get('changeType') == 'Update' && r.get('Quantity') != null ? lineOf(f, r.get('Id')) : null;
            String k = l == null ? null : productKey(l.productId);
            if (k == null || l.typeCode != 'Product') continue;
            Decimal asked = num(r.get('Quantity'));
            if (asked > l.quantity) {
                // A raise: that many units added, at the higher of its new unit price (else its own) and its price now, held
                // to its own line's held price.
                Decimal given = r.get('UnitPrice') != null ? num(r.get('UnitPrice')) : l.unitPrice;
                Units up = new Units(k, given > l.unitPrice ? given : l.unitPrice, asked - l.quantity);
                up.own = heldPrice(l);
                raised.add(up);
                continue;
            }
            if (asked >= l.quantity) continue;
            // Dearest first, at its unit price now; lines at the same price in the change's order.
            if (!down.containsKey(k)) down.put(k, new List<Units>());
            List<Units> ds = down.get(k);
            Integer pos = 0;
            while (pos < ds.size() && ds[pos].price >= l.unitPrice) pos++;
            Units d = new Units(k, l.unitPrice, l.quantity - num(r.get('Quantity')));
            if (pos == ds.size()) ds.add(d); else ds.add(pos, d);
        }
        // The real components of the bundles it adds, read only when it adds a part.
        Set<String> parents = new Set<String>();
        for (String part : mainOf.keySet()) {
            String main = productOf.get(mainOf.get(part));
            if (productOf.containsKey(part) && main != null && Pattern.matches(ID, main)) parents.add(main);
        }
        Set<String> real = parents.isEmpty() ? new Set<String>() : componentsOf(parents);
        // The raises, then every New line but a real component: cheapest first, at the same price in that order.
        List<Units> pool = new List<Units>(raised);
        for (Map<String, Object> m : news) {
            Map<String, Object> r = asMap(m.get('orderItemSummary'));
            String ref = '@{' + String.valueOf(m.get('referenceId')) + '}', key = r.get('Product2Id') instanceof String ? productKey((String) r.get('Product2Id')) : null;
            String main = mainOf.containsKey(ref) ? productKey(productOf.get(mainOf.get(ref))) : null;
            if (real != null && main != null && key != null && real.contains(main + '|' + key)) continue;
            pool.add(new Units(key, num(r.get('UnitPrice')), num(r.get('Quantity'))));
        }
        Decimal off = 0;
        for (Units a : cheapestFirst(f, pool)) {
            if (a.key == null || !allPrice.containsKey(a.key)) continue;
            Decimal want = a.left;
            if (down.containsKey(a.key)) {
                for (Units d : down.get(a.key)) {
                    if (want <= 0) break;
                    Decimal u = want < d.left ? want : d.left;
                    d.left -= u;
                    want -= u;
                    if (d.price > a.price + 0.005) off += (d.price - a.price) * u;
                }
            }
            Decimal price = a.own != null ? a.own : livePrice.containsKey(a.key) ? livePrice.get(a.key) : allPrice.get(a.key);
            if (want > 0 && price > a.price + 0.005) off += (price - a.price) * want;
        }
        return off;
    }
    static List<Units> cheapestFirst(Facts f, List<Units> pool) {
        List<Units> adds = new List<Units>();
        for (Units a : pool) {
            if (a.left > 0 && a.key != null && (!f.completeLineSet || f.unknownProductPrices.contains(a.key))) {
                throw new PolicyException('The prices of comparable order lines must be available to check added units.');
            }
            Integer slot = 0;
            while (slot < adds.size() && adds[slot].price <= a.price) slot++;
            if (slot == adds.size()) adds.add(a); else adds.add(slot, a);
        }
        return adds;
    }
    // A line's price, for what's added of its product: the higher of its unit price now and its original one.
    static Decimal heldPrice(Line l) { return l.originalUnitPrice != null && l.originalUnitPrice > l.unitPrice ? l.originalUnitPrice : l.unitPrice; }
    // The catalog's components (ProductRelatedComponent) of these bundle products, as 'parent|child' product keys; null when
    // they can't be read (no such object in the org, or the read fails), so every part counts. Read in system mode and
    // dynamically, as the policies are, so this class deploys where the object is missing. `testComponents` and
    // `testNoComponents` stand in for the catalog in tests.
    @TestVisible static Set<String> testComponents;
    @TestVisible static Boolean testNoComponents = false;
    @TestVisible
    static Set<String> componentsOf(Set<String> parents) {
        if (testNoComponents) return null;
        if (testComponents != null) return testComponents;
        if (!Schema.getGlobalDescribe().containsKey('productrelatedcomponent')) return null;
        Set<String> out = new Set<String>();
        try {
            for (SObject c : Database.query('SELECT ParentProductId, ChildProductId FROM ProductRelatedComponent WHERE ParentProductId IN :parents LIMIT 2000', AccessLevel.SYSTEM_MODE)) {
                String p = c.get('ParentProductId') == null ? null : productKey(String.valueOf(c.get('ParentProductId'))), k = c.get('ChildProductId') == null ? null : productKey(String.valueOf(c.get('ChildProductId')));
                if (p != null && k != null) out.add(p + '|' + k);
            }
        } catch (Exception e) {
            return null;
        }
        return out;
    }
    static String productKey(String id) { return String.isBlank(id) ? null : id.left(15); }

    // ---------- reading the order and its store's policies ----------
    static Boolean canReadOrder(Id osId) {
        try {
            List<OrderSummary> visible = [SELECT Id FROM OrderSummary WHERE Id = :osId WITH USER_MODE LIMIT 1];
            return !visible.isEmpty();
        } catch (QueryException e) {
            return false;
        }
    }

    @TestVisible
    static Map<String, Object> orderAccessDenial(Id orderId, String kind) {
        return new Map<String, Object>{
            'event' => 'som.policy.order_access_denied', 'actor' => UserInfo.getUserId(),
            'action' => kind, 'target' => orderId, 'timestamp' => System.now(), 'outcome' => 'denied',
            'requestId' => System.Request.getCurrent()?.getRequestId()
        };
    }

    static PolicyException orderAccessRefused(Id orderId, String kind) {
        System.debug(LoggingLevel.WARN, JSON.serialize(orderAccessDenial(orderId, kind)));
        return new PolicyException(ORDER_UNAVAILABLE);
    }

    @TestVisible
    static Facts load(Id osId) { return load(osId, 'change'); }
    static Facts load(Id osId, String kind) {
        if (!canReadOrder(osId)) throw orderAccessRefused(osId, kind);
        Map<String, Schema.SObjectType> g = Schema.getGlobalDescribe();
        if (!g.containsKey('som_adjustment_policy__c') && !g.containsKey('som_return_policy__c') && !g.containsKey('som_cancel_policy__c')) return null;
        Boolean orderCurrency = hasCurrencyField(OrderSummary.SObjectType);
        String orderFields = 'Id, OrderedDate, CreatedDate, OriginalOrderId, SalesStoreId, TotalAdjustedProductAmount' + (orderCurrency ? ', CurrencyIsoCode' : '');
        List<OrderSummary> os = Database.query('SELECT ' + orderFields + ' FROM OrderSummary WHERE Id = :osId LIMIT 1', AccessLevel.SYSTEM_MODE);
        if (os.isEmpty()) throw orderAccessRefused(osId, kind);
        // Read one extra row to distinguish complete history from truncation.
        Integer lineLimit = MAX_LINES + 1, detailLimit = MAX_DETAIL_ROWS + 1;
        Map<String, Policy> policies = policiesFor(os[0].SalesStoreId);
        Boolean financial = needsDiscountDetails(kind, policies);
        Facts f = facts(os[0],
            [SELECT Id, Name, Product2Id, TypeCode, UnitPrice, Quantity, AdjustedLineAmount, TotalLineAmount, OriginalOrderItem.UnitPrice, OriginalOrderItem.TotalLineAmount, OriginalOrderItem.Quantity, CreatedDate FROM OrderItemSummary WHERE OrderSummaryId = :osId WITH SYSTEM_MODE ORDER BY Id LIMIT :lineLimit],
            financial ? [SELECT Id, OrderItemSummaryId, Amount, CreatedDate FROM OrderItemAdjustmentLineSummary WHERE OrderItemSummary.OrderSummaryId = :osId WITH SYSTEM_MODE ORDER BY Id LIMIT :detailLimit] : new List<OrderItemAdjustmentLineSummary>());
        f.policies = policies;
        f.hasCurrencyField = orderCurrency;
        if (orderCurrency) f.currencyIsoCode = (String) os[0].get('CurrencyIsoCode');
        if (financial) {
            addTaxFacts(f, os[0], [SELECT Id, OrderItemSummaryId, Amount, OriginalOrderItemTaxLineItem.Amount,
                OriginalOrderItemTaxLineItem.OrderItem.OrderId FROM OrderItemTaxLineItemSummary
                WHERE OrderItemSummary.OrderSummaryId = :osId WITH SYSTEM_MODE ORDER BY Id LIMIT :detailLimit]);
        }
        List<SObject> ships = g.containsKey('shipment')
            ? Database.query('SELECT FulfillmentOrderId, ActualDeliveryDate FROM Shipment WHERE OrderSummaryId = :osId AND FulfillmentOrderId != null LIMIT 200', AccessLevel.SYSTEM_MODE) : new List<SObject>();
        List<FulfillmentOrder> fos = [SELECT Id, StatusCategory, ClosedDate FROM FulfillmentOrder WHERE OrderSummaryId = :osId WITH SYSTEM_MODE LIMIT 200];
        if (!fos.isEmpty()) delivered(f, ships, [SELECT FulfillmentOrderId, OrderItemSummaryId FROM FulfillmentOrderLineItem WHERE FulfillmentOrder.OrderSummaryId = :osId WITH SYSTEM_MODE LIMIT 2000], fos);
        return f;
    }
    @TestVisible
    static Boolean needsDiscountDetails(String kind, Map<String, Policy> policies) {
        return (kind == 'adjust' || kind == 'change') && policies.get('adjust') != null;
    }
    static Boolean hasCurrencyField(Schema.SObjectType objectType) {
        return objectType.getDescribe().fields.getMap().containsKey('CurrencyIsoCode');
    }
    // The order's lines, and what agents have taken off it: adjustments made after the order summary was (its own promotions
    // came with it), and unit prices lowered from the original order's. A line made after the order summary was (more than five
    // minutes later) came from a change order, and its cancel window starts then.
    @TestVisible
    static Facts facts(OrderSummary o, List<OrderItemSummary> lines, List<OrderItemAdjustmentLineSummary> adjs) {
        Facts f = new Facts();
        f.completeLineSet = lines.size() <= MAX_LINES;
        f.completeHistory = f.completeLineSet && adjs.size() <= MAX_DETAIL_ROWS;
        f.placed = o.OrderedDate != null ? o.OrderedDate : o.CreatedDate;
        f.products = o.TotalAdjustedProductAmount == null ? 0 : o.TotalAdjustedProductAmount;
        Datetime created = o.CreatedDate == null ? o.OrderedDate : o.CreatedDate;
        Datetime after = created?.addMinutes(5);
        for (Integer i = 0; i < Math.min(lines.size(), MAX_LINES); i++) {
            OrderItemSummary l = lines[i];
            Line x = lineFacts(l, after);
            if (x.typeCode == 'Product' && x.productId != null && (l.UnitPrice == null || l.Quantity == null)) {
                f.unknownProductPrices.add(productKey(x.productId));
            }
            if (!principalHistoryKnown(l, x)) f.completeHistory = false;
            f.discounted += historicalLineOff(l.OriginalOrderItem?.TotalLineAmount, x);
            f.lines.put(l.Id, x);
            if (o.TotalAdjustedProductAmount == null && x.typeCode == 'Product' && x.amount != null) f.products += x.amount;
        }
        for (Integer i = 0; i < Math.min(adjs.size(), MAX_DETAIL_ROWS); i++) addAdjustmentFact(f, adjs[i], after);
        return f;
    }
    static Boolean principalHistoryKnown(OrderItemSummary l, Line x) {
        if (l.Quantity == 0) return true;
        return x.currentPriceKnown && x.originalUnitPrice != null && x.originalQuantity > 0 && l.OriginalOrderItem?.TotalLineAmount != null;
    }

    static void addAdjustmentFact(Facts f, OrderItemAdjustmentLineSummary a, Datetime after) {
        Line parent = f.lines.get(a.OrderItemSummaryId);
        if (parent == null || a.Amount == null || a.CreatedDate == null || after == null) {
            f.completeHistory = false;
        }
        if (parent != null && a.Amount != null) parent.adjustments.put(a.Id, a.Amount);
        if (parent != null && after != null && a.CreatedDate != null && a.CreatedDate > after && a.Amount != null && a.Amount < 0) f.discounted -= a.Amount;
    }

    static Line lineFacts(OrderItemSummary l, Datetime after) {
        Line x = new Line();
        x.name = l.Name;
        x.unitPrice = l.UnitPrice == null ? 0 : l.UnitPrice;
        x.amount = l.AdjustedLineAmount != null ? l.AdjustedLineAmount : l.TotalLineAmount;
        x.currentPriceKnown = l.Quantity != null && l.Quantity >= 0 && l.UnitPrice != null && l.TotalLineAmount != null;
        x.productId = l.Product2Id;
        x.typeCode = l.TypeCode == null ? 'Product' : l.TypeCode;
        x.quantity = l.Quantity == null ? 0 : l.Quantity;
        x.lineAmount = l.TotalLineAmount;
        x.originalQuantity = l.OriginalOrderItem?.Quantity;
        x.addedAt = after != null && l.CreatedDate != null && l.CreatedDate > after ? l.CreatedDate : null;
        x.originalUnitPrice = l.OriginalOrderItem?.UnitPrice;
        return x;
    }

    static Decimal historicalLineOff(Decimal originalTotal, Line x) {
        Decimal was = x.originalUnitPrice;
        Decimal priceCut = was != null ? (was - x.unitPrice) * x.quantity : 0;
        Decimal originalAtQty = originalTotal != null && x.originalQuantity != null && x.originalQuantity > 0
            ? cents(originalTotal * x.quantity / x.originalQuantity) : was == null ? null : cents(was * x.quantity);
        Decimal amountCut = originalAtQty == null || x.lineAmount == null ? 0 : originalAtQty - x.lineAmount;
        return Math.max(0, Math.max(priceCut, amountCut));
    }

    @TestVisible
    static void addTaxFacts(Facts f, OrderSummary o, List<OrderItemTaxLineItemSummary> taxes) {
        if (taxes.size() > MAX_DETAIL_ROWS) f.completeHistory = false;
        Map<Id, Decimal> byLine = new Map<Id, Decimal>();
        for (Integer i = 0; i < Math.min(taxes.size(), MAX_DETAIL_ROWS); i++) {
            OrderItemTaxLineItemSummary t = taxes[i];
            f.taxes.put(t.Id, t.Amount);
            f.taxLines.put(t.Id, t.OrderItemSummaryId);
            Line l = f.lines.get(t.OrderItemSummaryId);
            Decimal original = originalTaxAmount(t, o.OriginalOrderId);
            if (l == null || t.Amount == null || original == null) {
                f.completeHistory = false;
                continue;
            }
            Decimal baseline = remainingTax(original, l.originalQuantity, l.quantity);
            Id parent = t.OrderItemSummaryId;
            byLine.put(parent, (byLine.containsKey(parent) ? byLine.get(parent) : 0) + baseline - t.Amount);
        }
        // Replacement tax rows on one line may offset each other. Tax on a separate line never restores its discount budget.
        for (Decimal delta : byLine.values()) f.discountedTax += Math.max(0, delta);
        f.discounted += f.discountedTax;
    }
    // Summaries can be created after placement. Only the tax's source order establishes its opening balance.
    static Decimal originalTaxAmount(OrderItemTaxLineItemSummary t, Id originalOrderId) {
        Id sourceOrderId = t.OriginalOrderItemTaxLineItem?.OrderItem?.OrderId;
        if (sourceOrderId == null || originalOrderId == null) return null;
        return sourceOrderId == originalOrderId ? t.OriginalOrderItemTaxLineItem.Amount : 0;
    }

    // When each line was delivered: the latest delivery date of its fulfillment orders' shipments. With none recorded, the day
    // the last of its fulfillment orders was fulfilled (closed, not cancelled or rejected).
    @TestVisible
    static void delivered(Facts f, List<SObject> ships, List<FulfillmentOrderLineItem> fols, List<FulfillmentOrder> fos) {
        Map<Id, List<Datetime>> byFo = new Map<Id, List<Datetime>>(); // [delivered, fulfilled]
        for (FulfillmentOrder fo : fos) byFo.put(fo.Id, new List<Datetime>{ null, fo.StatusCategory == 'CLOSED' ? fo.ClosedDate : null });
        for (SObject s : ships) {
            List<Datetime> x = byFo.get((Id) s.get('FulfillmentOrderId'));
            if (x != null) x[0] = later(x[0], (Datetime) s.get('ActualDeliveryDate'));
        }
        for (FulfillmentOrderLineItem fl : fols) {
            Line l = f.lines.get(fl.OrderItemSummaryId);
            List<Datetime> x = byFo.get(fl.FulfillmentOrderId);
            if (l == null || x == null) continue;
            if (x[0] != null && (l.how != 'delivered' || x[0] > l.deliveredAt)) { l.deliveredAt = x[0]; l.how = 'delivered'; }
            else if (x[0] == null && x[1] != null && l.how != 'delivered' && (l.deliveredAt == null || x[1] > l.deliveredAt)) { l.deliveredAt = x[1]; l.how = 'fulfilled'; }
        }
    }
    // A store's policies: its assignment's, kind by kind, else that kind's default (the first active one by name).
    @TestVisible
    static Map<String, Policy> policiesFor(Id store) {
        Map<String, Schema.SObjectType> g = Schema.getGlobalDescribe();
        SObject assign = null;
        if (store != null && g.containsKey('som_policy_assignment__c')) {
            List<SObject> a = Database.query('SELECT Return_Policy__c, Cancel_Policy__c, Adjustment_Policy__c FROM SOM_Policy_Assignment__c WHERE Store__c = :store ORDER BY LastModifiedDate DESC LIMIT 1', AccessLevel.SYSTEM_MODE);
            if (!a.isEmpty()) assign = a[0];
        }
        Map<String, Policy> out = new Map<String, Policy>();
        for (String kind : KINDS.keySet()) {
            List<String> k = KINDS.get(kind);
            if (!g.containsKey(k[0].toLowerCase())) continue;
            Boolean hasCurrency = kind == 'adjust' && hasCurrencyField(g.get(k[0].toLowerCase()));
            Id own = assign == null ? null : (Id) assign.get(k[1]);
            SObject pick = activePolicy(k, own, hasCurrency);
            if (pick == null) continue;
            Policy p = new Policy();
            p.hasCurrencyField = hasCurrency;
            if (hasCurrency) p.currencyIsoCode = (String) pick.get('CurrencyIsoCode');
            p.name = (String) pick.get('Name');
            p.block = pick.get('Enforcement__c') != 'Warn';
            if (kind == 'return') { p.days = (Decimal) pick.get('Return_Window_Days__c'); p.fromOrder = pick.get('Return_Window_Starts__c') == 'Order Date'; }
            if (kind == 'cancel') p.hours = (Decimal) pick.get('Cancel_Window_Hours__c');
            if (kind == 'adjust') { p.maxPercent = (Decimal) pick.get('Max_Percent__c'); p.maxAmount = (Decimal) pick.get('Max_Amount__c'); }
            out.put(kind, p);
        }
        return out;
    }
    static SObject activePolicy(List<String> k, Id own, Boolean hasCurrency) {
        String fields = k[2] + (hasCurrency ? ', CurrencyIsoCode' : '');
        SObject first = null;
        for (SObject r : Database.query('SELECT Id, Name, Default__c, Enforcement__c, ' + fields + ' FROM ' + k[0] + ' WHERE Active__c = true AND (Id = :own OR Default__c = true) ORDER BY Name LIMIT 50', AccessLevel.SYSTEM_MODE)) {
            if (r.Id == own) return r;
            if (first == null) first = r;
        }
        return first;
    }

    // ---------- small helpers ----------
    static Decimal hoursSince(Datetime t) { return Decimal.valueOf(now.getTime() - t.getTime()) / 3600000; }
    static Datetime later(Datetime a, Datetime b) { return b != null && (a == null || b > a) ? b : a; }
    static String plural(Integer n, String w) { return n + ' ' + w + (n == 1 ? '' : 's'); }
    static String money(Decimal v) { return '$' + String.valueOf(v.setScale(2)); }
    static Decimal num(Object v) { return v == null ? 0 : v instanceof Decimal ? (Decimal) v : Decimal.valueOf(String.valueOf(v)); }
    static List<Object> rowsOf(Object v) { return v instanceof List<Object> ? (List<Object>) v : new List<Object>(); }
    static Map<String, Object> asMap(Object v) { return v instanceof Map<String, Object> ? (Map<String, Object>) v : new Map<String, Object>(); }
}
