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
// What a payment OM Service Console takes inside Salesforce is held to, before the relay (SomServiceActions) sends it: the order the
// call's scope names (om-actions-payments.js sends one with every payment call). The rules are the page's gate's
// (om-actions-payments.js, with moneyState in om-rules.js):
//   - a new card is tokenized for the order's account, on its store's payment gateway;
//   - a hold is for the order's account and in its currency, on a card that's the account's and through that card's own
//     gateway, and for no more than the order is short: its total less what's been charged and not given back, less what's
//     still held and hasn't expired, and, on an exchange order, less what its return pays for (returnCredit); an exchange's
//     hold is exactly what its exchange preview says the replacements cost more;
//   - a hold is released, or added to an order, only for the order recorded when the relay placed it.
// Reads run in user mode, so a user who can't see the order, the card or the hold is refused. Nothing here writes.
public with sharing class SomServicePayment {
    public class PaymentException extends Exception {}

    // Not "ID": Apex names are case-insensitive, and that would hide the Id type.
    static final String ANY_ID = '[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?';
    static final String TOKENIZE = '/commerce/payments/payment-methods', HOLD = '/commerce/payments/authorizations', SUMMARY = '/commerce/order-management/order-payment-summaries';

    // What the checks read: the order, the card a hold is on, the hold being released or added, and an exchange's required
    // amount. Tests set it (an order can't be made in a test); in an org it's read for each call.
    public class Facts {
        public Id orderId, accountId;
        public String currencyCode, storeGateway;
        public Decimal shortBy = 0, required;
        public Id cardAccount, cardGateway, holdAccount;
        public String holdScope;
        public Decimal holdBalance, loose = 0;
        public Boolean exchangeMatches = false;
        public Boolean attached = false;
    }
    @TestVisible static Facts testFacts;
    @TestVisible private static List<SomServicePaymentAuditEvent__e> queuedAuditsInTest;

    public static String check(String call, String authorizationId, Map<String, Object> body, Map<String, Object> scope) {
        Object os = scope == null ? null : scope.get('orderSummaryId');
        if (!isId(os)) throw new PaymentException('Refused: a payment call names the order it’s for');
        Map<String, Object> exchange = scope.get('exchange') instanceof Map<String, Object> ? (Map<String, Object>) scope.get('exchange') : null;
        Map<String, Object> method = body.get('paymentMethod') instanceof Map<String, Object> ? (Map<String, Object>) body.get('paymentMethod') : new Map<String, Object>();
        Facts f = testFacts != null ? testFacts : load((String) os, call, method.get('id'), authorizationId, exchange);
        if (f == null) {
            if (call == HOLD && exchange != null) auditPaymentDenial('hold_exchange_payment', (Id) os, 'order_access');
            refuse('not an order you can see');
        }
        String marker = holdScope(f.orderId, exchange);
        if (call == TOKENIZE) {
            Map<String, Object> card = body.get('cardPaymentMethod') instanceof Map<String, Object> ? (Map<String, Object>) body.get('cardPaymentMethod') : new Map<String, Object>();
            if (!same(card.get('accountId'), f.accountId)) refuse('the card is for another account');
            if (!same(body.get('paymentGatewayId'), f.storeGateway)) refuse('a new card goes through the store’s payment gateway');
        } else if (call == HOLD) {
            if (!same(body.get('accountId'), f.accountId)) refuse('the hold is for another account');
            if (f.currencyCode == null || body.get('currencyIsoCode') != f.currencyCode) refuse('the hold isn’t in the order’s currency');
            if (!isId(method.get('id')) || f.cardAccount == null || f.cardAccount != f.accountId) refuse('the card isn’t the customer’s');
            if (!same(body.get('paymentGatewayId'), f.cardGateway)) refuse('a hold goes through the card’s own gateway');
            Decimal amount = numeric(body.get('amount'));
            if (amount == null || amount <= 0) refuse('a hold is for an amount');
            if (exchange != null) {
                if (!f.exchangeMatches) {
                    auditPaymentDenial('hold_exchange_payment', f.orderId, 'exchange_scope');
                    refuse('the cart or return doesn’t belong to this exchange order');
                }
                if (f.loose > 0) refuse('there’s already a hold on this exchange');
                if (f.required == null || amount != f.required) refuse('an exchange’s hold is what its replacements cost more');
            } else if (amount > f.shortBy - f.loose) refuse('that’s more than the order is short');
        } else {
            if (call == SUMMARY && !same(body.get('orderSummaryId'), f.orderId)) refuse('a hold is added only to the order it’s for');
            if (f.holdAccount == null || f.holdAccount != f.accountId) refuse('the hold isn’t the customer’s');
            if (f.holdScope == null || !f.holdScope.equals(marker) || f.attached) {
                auditPaymentDenial(call == SUMMARY ? 'attach_hold' : 'release_hold', f.orderId, 'hold_scope');
                refuse('the hold isn’t an unattached hold for this order');
            }
            if (call == SUMMARY && exchange != null) {
                auditPaymentDenial('attach_hold', f.orderId, 'exchange_submission_required');
                refuse('an exchange hold goes on the submitted exchange');
            }
            if (call != SUMMARY) {
                Decimal reverseAmount = numeric(body.get('amount'));
                if (!same(body.get('accountId'), f.accountId)) {
                    auditPaymentDenial('release_hold', f.orderId, 'account_scope');
                    refuse('the reversal exceeds the hold or has the wrong account');
                }
                if (reverseAmount == null || reverseAmount <= 0 || reverseAmount > nz(f.holdBalance)) {
                    refuse('the reversal exceeds the hold or has the wrong account');
                }
            }
        }
        return marker;
    }

    static Decimal numeric(Object v) {
        return v instanceof Decimal || v instanceof Integer || v instanceof Double || v instanceof Long ? Decimal.valueOf(String.valueOf(v)) : null;
    }

    @TestVisible static String holdScope(Id os, Map<String, Object> exchange) {
        String orderKey = 'OMSC:' + String.valueOf(os).left(15);
        if (exchange == null) return orderKey;
        if (!isId(exchange.get('cartId')) || !isId(exchange.get('returnOrderId'))) refuse('the exchange needs a cart and a return');
        return orderKey + ':' + ((String) exchange.get('cartId')).left(15) + ':' + ((String) exchange.get('returnOrderId')).left(15);
    }

    static Facts load(String osId, String call, Object cardId, String authorizationId, Map<String, Object> exchange) {
        List<OrderSummary> rows = call == TOKENIZE
            ? [SELECT Id, AccountId, SalesStoreId, GrandTotalAmount FROM OrderSummary WHERE Id = :osId WITH USER_MODE]
            : [SELECT Id, AccountId, SalesStoreId, GrandTotalAmount FROM OrderSummary WHERE Id = :osId WITH USER_MODE FOR UPDATE];
        if (rows.isEmpty()) return null;
        OrderSummary o = rows[0];
        Facts f = new Facts();
        f.orderId = o.Id;
        f.accountId = o.AccountId;
        f.currencyCode = currencyOf(osId);
        if (call == TOKENIZE) {
            // Orgs without store payment integrations don't support StoreIntegratedService (the query then fails, sometimes as
            // "Variable does not exist: tmpVar1"): no store gateway, so a new card is refused below.
            try {
                for (StoreIntegratedService s : [SELECT Integration FROM StoreIntegratedService WHERE StoreId = :o.SalesStoreId AND ServiceProviderType = 'Payment' WITH USER_MODE LIMIT 1]) f.storeGateway = s.Integration;
            } catch (QueryException e) {
                f.storeGateway = null;
            }
        } else if (call == HOLD) {
            loadHoldFacts(f, o, osId, cardId, exchange);
        } else if (isId(authorizationId)) {
            for (PaymentAuthorization a : [SELECT AccountId, Comments, Balance, OrderPaymentSummaryId, ExpirationDate
                    FROM PaymentAuthorization WHERE Id = :authorizationId WITH USER_MODE FOR UPDATE]) {
                f.holdAccount = a.AccountId;
                f.holdScope = a.Comments;
                f.attached = a.OrderPaymentSummaryId != null;
                f.holdBalance = a.Balance;
                if (call == SUMMARY && (nz(a.Balance) <= 0 || (a.ExpirationDate != null && a.ExpirationDate <= Datetime.now()))) {
                    refuse('the hold is no longer available');
                }
            }
        }
        return f;
    }

    private static void loadHoldFacts(Facts f, OrderSummary orderSummary, String osId, Object cardId, Map<String, Object> exchange) {
        if (isId(cardId)) {
            String pm = (String) cardId;
            for (CardPaymentMethod card : [SELECT AccountId, PaymentGatewayId FROM CardPaymentMethod WHERE Id = :pm WITH USER_MODE LIMIT 1]) {
                f.cardAccount = card.AccountId;
                f.cardGateway = card.PaymentGatewayId;
            }
        }
        validateLooseHolds(f, orderSummary, exchange);
        if (exchange != null) {
            if (f.exchangeMatches) f.required = required(osId, exchange);
        } else {
            f.shortBy = shortBy(orderSummary);
            if (f.shortBy == null) refuse('the return order this exchange order was placed with can’t be read');
        }
    }

    static void validateLooseHolds(Facts f, OrderSummary orderSummary, Map<String, Object> exchange) {
        Datetime now = Datetime.now();
        Id account = f.accountId;
        List<PaymentAuthorization> holds = [SELECT Comments, Balance FROM PaymentAuthorization
                WHERE AccountId = :account AND OrderPaymentSummaryId = null AND Balance > 0
                AND (ExpirationDate = null OR ExpirationDate > :now) WITH USER_MODE];
        f.loose = unattachedForOrder(f.orderId, exchange, holds);
        if (exchange != null) f.exchangeMatches = exchangeRecordsMatch(orderSummary, exchange);
    }

    @TestVisible static Decimal unattachedForOrder(Id orderId, Map<String, Object> exchange, List<PaymentAuthorization> holds) {
        String orderScope = holdScope(orderId, null);
        String scope = holdScope(orderId, exchange);
        Decimal total = 0;
        for (PaymentAuthorization hold : holds) {
            if (hold.Comments == null) continue;
            if (hold.Comments.equals(scope) || (exchange == null && hold.Comments.startsWith(orderScope + ':'))) total += nz(hold.Balance);
        }
        return total;
    }

    public static ConnectApi.CartSummary createExchangeCart(Id orderId, String store, ConnectApi.CartInput input) {
        List<OrderSummary> orders = new List<OrderSummary>();
        if (OrderSummary.SObjectType.getDescribe().isAccessible()
                && OrderSummary.AccountId.getDescribe().isAccessible()
                && OrderSummary.SalesStoreId.getDescribe().isAccessible()) {
            orders = [SELECT Id, AccountId, SalesStoreId FROM OrderSummary WHERE Id = :orderId WITH USER_MODE];
        }
        if (orders.isEmpty() || !same(store, orders[0].SalesStoreId) || !same(input.effectiveAccountId, orders[0].AccountId)) {
            auditPaymentDenial('bind_exchange_cart', orderId, 'order_scope');
            refuse('the cart must use the order’s account and store');
        }

        OrderSummary order = orders[0];
        ConnectApi.CartSummary cart = ConnectApi.CommerceCart.createCart(store, input);
        if (!isId(cart?.cartId)) refuse('the exchange cart was not created');
        // Bind only the order authorized above and the fresh cart returned by Commerce. Agents cannot write bindings directly.
        insert as system new SomServiceExchangeCart__c(
            CartKey__c = String.valueOf((Id) cart.cartId), OrderKey__c = String.valueOf(order.Id)
        );
        return cart;
    }

    private static final CartBindings cartBindings = new CartBindings();

    // Cart actions call this only for an explicit cart that Commerce discarded or successfully submitted.
    public static void closeExchangeCarts(Set<Id> cartIds) {
        if (!cartIds.isEmpty()) cartBindings.remove(cartIds);
    }

    @TestVisible static Boolean cartBelongsTo(Id orderId, Id cartId) {
        return cartBindings.exists(orderId, cartId);
    }

    // The relay owns these private bindings. The action checks the order in user mode before using them.
    private without sharing class CartBindings {
        void remove(Set<Id> cartIds) {
            Set<String> cartKeys = new Set<String>();
            for (Id cartId : cartIds) cartKeys.add(String.valueOf(cartId));
            List<SomServiceExchangeCart__c> closed = [SELECT Id FROM SomServiceExchangeCart__c WHERE CartKey__c IN :cartKeys WITH SYSTEM_MODE];
            if (closed.isEmpty()) return;
            // If enqueueing the audit fails, restore only the private bindings. The Commerce action already succeeded.
            Savepoint beforeCleanup = Database.setSavepoint();
            List<Id> removed = new List<Id>(), failed = new List<Id>();
            List<Database.DeleteResult> results = Database.delete(closed, false, AccessLevel.SYSTEM_MODE);
            for (Integer i = 0; i < results.size(); i++) {
                if (results[i].isSuccess()) {
                    removed.add(closed[i].Id);
                } else {
                    failed.add(closed[i].Id);
                }
            }
            Map<String, Object> event = paymentAudit('delete_exchange_cart_bindings', removed,
                failed.isEmpty() ? 'succeeded' : (removed.isEmpty() ? 'failed' : 'partial'));
            event.put('count', removed.size());
            event.put('failedBindingIds', failed);
            if (!publishPaymentAudit(event)) Database.rollback(beforeCleanup);
            Database.releaseSavepoint(beforeCleanup);
        }

        Boolean exists(Id orderId, Id cartId) {
            String cartKey = String.valueOf(cartId), orderKey = String.valueOf(orderId);
            return [SELECT COUNT() FROM SomServiceExchangeCart__c WHERE CartKey__c = :cartKey AND OrderKey__c = :orderKey WITH SYSTEM_MODE] == 1;
        }
    }

    static Boolean exchangeRecordsMatch(OrderSummary o, Map<String, Object> exchange) {
        if (o.AccountId == null || o.SalesStoreId == null || !cartBelongsTo(o.Id, (Id) exchange.get('cartId'))) return false;
        String ro = (String) exchange.get('returnOrderId');
        if ([SELECT COUNT() FROM ReturnOrder WHERE Id = :ro AND OrderSummaryId = :o.Id AND Status = 'Pending Exchange' WITH USER_MODE] != 1) return false;
        List<SObject> carts = Database.queryWithBinds(
            'SELECT Id FROM WebCart WHERE Id = :cart AND AccountId = :account AND WebStoreId = :store',
            new Map<String, Object>{ 'cart' => exchange.get('cartId'), 'account' => o.AccountId, 'store' => o.SalesStoreId }, AccessLevel.USER_MODE);
        return !carts.isEmpty();
    }

    // What the order is short (moneyState's missing): its total, less what's charged and not given back, less live holds, less
    // what its return pays for when it's an exchange order. Null when that return can't be read.
    @TestVisible static Decimal shortBy(OrderSummary o) {
        Id osId = o.Id;
        Decimal fromReturn = returnCredit(osId);
        if (fromReturn == null) return null;
        Datetime now = Datetime.now();
        Map<Id, Decimal> expired = new Map<Id, Decimal>();
        for (PaymentAuthorization a : [SELECT OrderPaymentSummaryId, Balance FROM PaymentAuthorization WHERE OrderPaymentSummary.OrderSummaryId = :osId AND ExpirationDate < :now AND Balance > 0 WITH USER_MODE LIMIT 200]) {
            expired.put(a.OrderPaymentSummaryId, nz(expired.get(a.OrderPaymentSummaryId)) + nz(a.Balance));
        }
        Decimal paid = 0, held = 0;
        for (OrderPaymentSummary p : [SELECT Id, AvailableToCaptureAmount, AvailableToRefundAmount FROM OrderPaymentSummary WHERE OrderSummaryId = :osId WITH USER_MODE LIMIT 200]) {
            paid += nz(p.AvailableToRefundAmount);
            held += Math.max(0, nz(p.AvailableToCaptureAmount) - nz(expired.get(p.Id)));
        }
        return nz(o.GrandTotalAmount) - paid - held - fromReturn;
    }
    // What an exchange order's return pays for (returnCredit in om-rules.js, as moneyFacts in om-core-facts.js reads it): Order
    // Management ties an exchange order to the return order it was placed with (its Exchange OrderSummaryRelationship's
    // MainAttachedTo), sets the return's value aside on the original order's payments, up to what the exchange order cost, and
    // still counts it as owed on the exchange order. 0 for any other order; null when the return order can't be read.
    @TestVisible static Decimal returnCredit(Id osId) {
        for (OrderSummaryRelationship r : [SELECT MainAttachedToId FROM OrderSummaryRelationship WHERE AssociatedOrderSummaryId = :osId AND AssociatedRelationshipType = 'Exchange' WITH USER_MODE LIMIT 1]) {
            Id ro = r.MainAttachedToId;
            if (ro == null || ro.getSobjectType() != ReturnOrder.SObjectType) return null;
            // Without the original order total, the relay cannot safely calculate the exchange's credit cap.
            if (!Schema.SObjectType.Order.fields.getMap().containsKey('GrandTotalAmount')) return null;
            List<OrderSummary> orders = Database.queryWithBinds(
                'SELECT OriginalOrder.GrandTotalAmount FROM OrderSummary WHERE Id = :osId LIMIT 1',
                new Map<String, Object>{ 'osId' => osId }, AccessLevel.USER_MODE
            );
            SObject original = orders.isEmpty() ? null : orders[0].getSObject('OriginalOrder');
            Decimal placed = original == null ? null : (Decimal) original.get('GrandTotalAmount');
            for (ReturnOrder x : [SELECT GrandTotalAmount, Status, StatusCategory FROM ReturnOrder WHERE Id = :ro WITH USER_MODE LIMIT 1]) {
                return credit(x.GrandTotalAmount, placed, x.Status, x.StatusCategory);
            }
            return null;
        }
        return 0;
    }
    // The return order's total, up to what the exchange order was placed at; a canceled return pays for nothing.
    @TestVisible static Decimal credit(Decimal returnTotal, Decimal placed, String status, String category) {
        if (canceled(status) || canceled(category)) return 0;
        Decimal v = nz(returnTotal);
        if (placed != null && placed < v) v = placed;
        return v < 0 ? 0 : v.setScale(2, RoundingMode.HALF_UP);
    }
    static Boolean canceled(String s) { return s != null && s.toLowerCase().startsWith('cancel'); }
    // An exchange's required amount, from its own preview, as the org's flow takes it (CheckoutController.processPaymentForExchangeOrder).
    public static void checkExchangePayment(ConnectApi.SubmitCartToExchangeOrderInputRepresentation x) {
        Map<String, Object> exchange = new Map<String, Object>{ 'cartId' => x.exchangeCartId, 'returnOrderId' => x.referenceId };
        List<OrderSummary> orders = [SELECT Id, AccountId, SalesStoreId FROM OrderSummary WHERE Id = :x.orderSummaryId WITH USER_MODE FOR UPDATE];
        if (orders.isEmpty() || !exchangeRecordsMatch(orders[0], exchange)) {
            auditPaymentDenial('submit_exchange', (Id) x.orderSummaryId, 'exchange_scope');
            refuse('the cart or return doesn’t belong to this exchange order');
        }
        Decimal due = required(x.orderSummaryId, exchange);
        if (due == null) refuse('the exchange amount due couldn’t be verified');
        if (x.paymentInfoList == null || x.paymentInfoList.isEmpty()) {
            checkUnfundedExchange(due);
            return;
        }
        ConnectApi.PaymentInfoInputRepresentation payment = x.paymentInfoList[0];
        List<PaymentAuthorization> holds = [SELECT AccountId, PaymentMethodId, Comments, Balance, ExpirationDate, OrderPaymentSummaryId
            FROM PaymentAuthorization WHERE Id = :payment.paymentAuthorizationId WITH USER_MODE FOR UPDATE];
        if (holds.isEmpty()) {
            auditPaymentDenial('submit_exchange', orders[0].Id, 'hold_scope');
            refuse('the exchange hold couldn’t be read');
        }
        PaymentAuthorization a = holds[0];
        if (a.AccountId != orders[0].AccountId || !same(payment.paymentMethodId, a.PaymentMethodId)
            || a.Comments == null || !a.Comments.equals(holdScope(orders[0].Id, exchange))
            || a.OrderPaymentSummaryId != null || due <= 0 || a.Balance != due
            || (a.ExpirationDate != null && a.ExpirationDate <= Datetime.now())) {
            auditPaymentDenial('submit_exchange', orders[0].Id, 'hold_scope');
            refuse('the hold isn’t available for this exchange');
        }
    }

    @TestVisible private static void checkUnfundedExchange(Decimal due) {
        // Match the Service Console's five-cent tax rounding allowance on placement.
        if (due > 0.05) refuse('the exchange needs its own hold');
    }

    private static void auditPaymentDenial(String action, Id orderId, String reason) {
        publishPaymentAudit(paymentDenial(action, orderId, reason));
    }

    @TestVisible private static Map<String, Object> paymentDenial(String action, Id orderId, String reason) {
        Map<String, Object> event = paymentAudit(action, orderId, 'denied');
        event.put('reason', reason);
        return event;
    }

    private static Map<String, Object> paymentAudit(String action, Object target, String outcome) {
        return new Map<String, Object>{
            'event' => 'som.payment.authorization', 'actor' => UserInfo.getUserId(),
            'action' => action, 'target' => target, 'timestamp' => System.now(),
            'outcome' => outcome, 'requestId' => System.Request.getCurrent()?.getRequestId()
        };
    }

    private static Boolean publishPaymentAudit(Map<String, Object> event) {
        // Only the relay can publish its server-generated payload. Agents cannot publish to the channel.
        // After-commit delivery lets the subscriber own the audit write in its own transaction.
        SomServicePaymentAuditEvent__e entry = new SomServicePaymentAuditEvent__e(EventData__c = JSON.serialize(event));
        Database.SaveResult queued = EventBus.publishWithAccessLevel(entry, AccessLevel.SYSTEM_MODE);
        if (!queued.isSuccess()) {
            System.debug(LoggingLevel.ERROR, 'Could not enqueue a payment authorization audit event.');
        } else if (queuedAuditsInTest != null) {
            queuedAuditsInTest.add(entry);
        }
        return queued.isSuccess();
    }

    static Decimal required(String osId, Map<String, Object> exchange) {
        if (!isId(exchange.get('cartId')) || !isId(exchange.get('returnOrderId'))) return null;
        ConnectApi.PreviewCartToExchangeOrderInputRepresentation x = new ConnectApi.PreviewCartToExchangeOrderInputRepresentation();
        x.exchangeCartId = (String) exchange.get('cartId');
        x.orderSummaryId = osId;
        x.referenceId = (String) exchange.get('returnOrderId');
        ConnectApi.PreviewCartToExchangeOrderOutputRepresentation out = ConnectApi.Exchanges.previewCartToExchangeOrder(x);
        return out?.changeBalances?.totalRequiredFundsAmount == null ? null : Decimal.valueOf(out.changeBalances.totalRequiredFundsAmount);
    }
    // The order's currency, in an org with more than one (CurrencyIsoCode exists only then).
    static String currencyOf(String osId) {
        if (!Schema.SObjectType.OrderSummary.fields.getMap().containsKey('currencyisocode')) return UserInfo.getDefaultCurrency();
        List<SObject> r = Database.query('SELECT CurrencyIsoCode FROM OrderSummary WHERE Id = :osId WITH USER_MODE LIMIT 1');
        return r.isEmpty() ? null : (String) r[0].get('CurrencyIsoCode');
    }

    static Boolean isId(Object v) { return v instanceof String && Pattern.matches(ANY_ID, (String) v); }
    // The same record: a 15-character Id is the 18's first 15, compared case by case (Apex's == on text ignores case).
    static Boolean same(Object a, Object b) { return isId(a) && b != null && isId(String.valueOf(b)) && ((String) a).left(15).equals(String.valueOf(b).left(15)); }
    static Decimal nz(Decimal v) { return v == null ? 0 : v; }
    static void refuse(String why) { throw new PaymentException('Refused: ' + why); }
}
