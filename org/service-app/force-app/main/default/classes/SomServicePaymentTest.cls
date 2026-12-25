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
// SomServicePayment holds every payment call to the order its scope names: the account, the currency, the card and its
// gateway, the store's gateway for a new card, and no more than the order is short (an exchange's hold, exactly what its
// preview says). No order, card or hold can be made in a test, so the facts it reads are set (testFacts), as
// SomServicePolicyTest does; one call with nothing set shows a made-up order is refused.
@IsTest
private class SomServicePaymentTest {
    static final String OS = '1Os000000000013CAA', ACC = '001000000000017AAA', OTHER = '001000000000044AAA', PM = '03O000000000040EAA';
    static final String GW = '0b0B00000008x2rIAA', STORE_GW = '0b0B0000000H6uZIAS', PA = '0Xc000000000041CAA';
    static final String HOLD = '/commerce/payments/authorizations', TOKENIZE = '/commerce/payments/payment-methods', SUMMARY = '/commerce/order-management/order-payment-summaries';

    static SomServicePayment.Facts facts() {
        SomServicePayment.Facts f = new SomServicePayment.Facts();
        f.orderId = OS;
        f.accountId = ACC;
        f.currencyCode = 'USD';
        f.storeGateway = STORE_GW;
        f.shortBy = 26.40;
        f.cardAccount = ACC;
        f.cardGateway = GW;
        f.holdAccount = ACC;
        f.holdScope = SomServicePayment.holdScope(OS, null);
        f.holdBalance = 26.40;
        return f;
    }
    static Map<String, Object> scope() { return new Map<String, Object>{ 'orderSummaryId' => OS }; }
    static Map<String, Object> hold(Object amount) {
        return new Map<String, Object>{ 'amount' => amount, 'currencyIsoCode' => 'USD', 'accountId' => ACC, 'paymentGatewayId' => GW, 'paymentMethod' => new Map<String, Object>{ 'id' => PM }, 'idempotencyKey' => 'k1' };
    }
    static String refusal(String call, String authorizationId, Map<String, Object> body, Map<String, Object> scope) {
        try {
            SomServicePayment.check(call, authorizationId, body, scope);
            return null;
        } catch (SomServicePayment.PaymentException e) {
            return e.getMessage();
        }
    }

    @IsTest
    static void refusesAHoldForMoreThanTheOrderIsShort() {
        SomServicePayment.testFacts = facts();
        System.assertEquals(null, refusal(HOLD, null, hold(26.40), scope()));
        String why = refusal(HOLD, null, hold(30), scope());
        System.assert(why != null && why.contains('more than the order is short'), why);
        System.assert(refusal(HOLD, null, hold(0), scope()).contains('an amount'));
        Map<String, Object> noCurrency = hold(26.40);
        noCurrency.remove('currencyIsoCode');
        System.assert(refusal(HOLD, null, noCurrency, scope()).contains('currency'));
        SomServicePayment.testFacts.loose = 26.40;
        System.assert(refusal(HOLD, null, hold(26.40), scope()).contains('more than the order is short'));
        Map<String, Object> eur = hold(26.40);
        eur.put('currencyIsoCode', 'EUR');
        System.assert(refusal(HOLD, null, eur, scope()).contains('currency'));
    }

    @IsTest
    static void refusesACardOfAnotherAccount() {
        SomServicePayment.Facts f = facts();
        f.cardAccount = OTHER;
        SomServicePayment.testFacts = f;
        System.assert(refusal(HOLD, null, hold(26.40), scope()).contains('isn’t the customer’s'));
        Map<String, Object> theirs = hold(26.40);
        theirs.put('accountId', OTHER);
        SomServicePayment.testFacts = facts();
        System.assert(refusal(HOLD, null, theirs, scope()).contains('another account'));
        Map<String, Object> card = new Map<String, Object>{ 'paymentGatewayId' => STORE_GW, 'cardPaymentMethod' => new Map<String, Object>{ 'accountId' => OTHER } };
        System.assert(refusal(TOKENIZE, null, card, scope()).contains('another account'));
    }

    @IsTest
    static void refusesAGatewayThatIsNotTheStoresOrTheCards() {
        SomServicePayment.testFacts = facts();
        Map<String, Object> elsewhere = hold(26.40);
        elsewhere.put('paymentGatewayId', STORE_GW);
        System.assert(refusal(HOLD, null, elsewhere, scope()).contains('card’s own gateway'));
        Map<String, Object> card = new Map<String, Object>{ 'paymentGatewayId' => GW, 'cardPaymentMethod' => new Map<String, Object>{ 'accountId' => ACC } };
        System.assert(refusal(TOKENIZE, null, card, scope()).contains('store’s payment gateway'));
        card.put('paymentGatewayId', STORE_GW);
        System.assertEquals(null, refusal(TOKENIZE, null, card, scope()));
    }

    @IsTest
    static void aMissingStoreGatewayRefusesNewCardsButAllowsAnExistingCardHold() {
        SomServicePayment.Facts f = facts();
        f.storeGateway = null;
        SomServicePayment.testFacts = f;
        Map<String, Object> card = new Map<String, Object>{
            'paymentGatewayId' => STORE_GW,
            'cardPaymentMethod' => new Map<String, Object>{ 'accountId' => ACC }
        };
        System.assert(refusal(TOKENIZE, null, card, scope()).contains('store’s payment gateway'));
        card.remove('paymentGatewayId');
        System.assert(refusal(TOKENIZE, null, card, scope()).contains('store’s payment gateway'));
        System.assertEquals(null, refusal(HOLD, null, hold(26.40), scope()));
    }

    @IsTest
    static void checksAnExchangeHoldAgainstItsPreview() {
        SomServicePayment.Facts f = facts();
        f.required = 20;
        f.exchangeMatches = true;
        SomServicePayment.testFacts = f;
        Map<String, Object> s = scope();
        s.put('exchange', new Map<String, Object>{ 'cartId' => '0a6000000000016AAA', 'returnOrderId' => '0RO000000000018GAA' });
        System.assertEquals(null, refusal(HOLD, null, hold(20), s));
        System.assert(refusal(HOLD, null, hold(26.40), s).contains('replacements cost more'));
        f.exchangeMatches = false;
        System.assert(refusal(HOLD, null, hold(20), s).contains('doesn’t belong'));
    }

    // What an exchange order's return pays for: the return order's total, up to what the exchange order was placed at, received
    // or not; a canceled one pays for nothing. a demo org's VWTCS (a 28.87 return, placed at 42.52) and J64XR (an even
    // exchange: a 76.65 return, placed at 23.62).
    @IsTest
    static void anExchangeOrdersReturnPaysUpToWhatItWasPlacedAt() {
        System.assert(SomServicePayment.credit(28.87, 42.52, 'Submitted', 'Activated') == 28.87);
        System.assert(SomServicePayment.credit(76.65, 23.62, 'Submitted', 'Activated') == 23.62);
        System.assert(SomServicePayment.credit(15.6, null, 'Closed', 'Closed') == 15.60);
        System.assert(SomServicePayment.credit(15.6, 17.69, 'Canceled', 'Canceled') == 0);
        System.assert(SomServicePayment.credit(15.6, 17.69, 'Submitted', 'Canceled') == 0);
        System.assert(SomServicePayment.credit(null, 17.69, 'Submitted', 'Activated') == 0);
    }

    // An exchange order the org already has (none can be made in a test): what it's short never counts what its return pays
    // for, and any other order's return pays for nothing. Nothing is written.
    @IsTest(SeeAllData=true)
    static void readsAnExchangeOrdersReturn() {
        List<OrderSummaryRelationship> links = [SELECT AssociatedOrderSummaryId, MainAttachedToId FROM OrderSummaryRelationship WHERE AssociatedRelationshipType = 'Exchange' ORDER BY CreatedDate DESC LIMIT 1];
        if (links.isEmpty()) return;
        Id os = links[0].AssociatedOrderSummaryId, roId = links[0].MainAttachedToId;
        Decimal got = SomServicePayment.returnCredit(os);
        if (Schema.SObjectType.Order.fields.getMap().containsKey('GrandTotalAmount')) {
            OrderSummary exchangeOrder = Database.query('SELECT OriginalOrder.GrandTotalAmount FROM OrderSummary WHERE Id = :os');
            SObject original = exchangeOrder.getSObject('OriginalOrder');
            Decimal placed = original == null ? null : (Decimal) original.get('GrandTotalAmount');
            for (ReturnOrder ro : [SELECT GrandTotalAmount, Status, StatusCategory FROM ReturnOrder WHERE Id = :roId]) {
                System.assertEquals(SomServicePayment.credit(ro.GrandTotalAmount, placed, ro.Status, ro.StatusCategory), got);
            }
        } else {
            System.assertEquals(null, got, 'An exchange needs the original order total to cap credit');
        }
        OrderSummary o = [SELECT Id, GrandTotalAmount FROM OrderSummary WHERE Id = :os];
        Decimal owed = SomServicePayment.shortBy(o);
        System.assert(got == null ? owed == null : owed <= o.GrandTotalAmount - got, 'what the return pays for isn’t short');
        for (OrderSummary other : [SELECT Id FROM OrderSummary WHERE Id NOT IN (SELECT AssociatedOrderSummaryId FROM OrderSummaryRelationship) LIMIT 1]) {
            System.assert(SomServicePayment.returnCredit(other.Id) == 0);
        }
    }

    @IsTest
    static void missingExchangeRelationshipHasZeroCredit() {
        System.assertEquals(Decimal.valueOf('0'), SomServicePayment.returnCredit(OS));
    }

    @IsTest
    static void aHoldIsReleasedOrAddedOnlyForItsOrder() {
        SomServicePayment.testFacts = facts();
        System.assertEquals(null, refusal(SUMMARY, PA, new Map<String, Object>{ 'orderSummaryId' => OS, 'paymentAuthorizationId' => PA }, scope()));
        System.assert(refusal(SUMMARY, PA, new Map<String, Object>{ 'orderSummaryId' => '1Os000000000045CAA', 'paymentAuthorizationId' => PA }, scope()).contains('only to the order'));
        SomServicePayment.Facts f = facts();
        f.holdScope = 'OMSC:1Os000000000099';
        SomServicePayment.testFacts = f;
        System.assert(refusal(SUMMARY, PA, new Map<String, Object>{ 'orderSummaryId' => OS, 'paymentAuthorizationId' => PA }, scope()).contains('unattached hold for this order'));
        f.holdAccount = OTHER;
        SomServicePayment.testFacts = f;
        System.assert(refusal('/commerce/payments/authorizations/{id}/reversals', PA, new Map<String, Object>{ 'amount' => 1 }, scope()).contains('hold isn’t the customer’s'));
    }

    @IsTest
    static void refusesAPaymentCallWithNoScope() {
        SomServicePayment.testFacts = facts();
        System.assert(refusal(HOLD, null, hold(1), null).contains('names the order'));
        System.assert(refusal(HOLD, null, hold(1), new Map<String, Object>{ 'orderSummaryId' => 'x' }).contains('names the order'));
    }

    // What the checks read, against an order the org already has (no order can be made in a test): its total, payment
    // summaries and holds, a card on file, a hold, the store's gateway. Nothing is written; whatever the order's state, a
    // call is either let through or refused, never anything else.
    @IsTest(SeeAllData=true)
    static void readsTheOrderItsCallIsFor() {
        List<OrderPaymentSummary> ops = [SELECT OrderSummaryId, OrderSummary.AccountId, PaymentMethodId FROM OrderPaymentSummary WHERE PaymentMethodId != null ORDER BY CreatedDate DESC LIMIT 1];
        if (ops.isEmpty()) return;
        String os = ops[0].OrderSummaryId, acc = ops[0].OrderSummary.AccountId, pm = ops[0].PaymentMethodId;
        Map<String, Object> s = new Map<String, Object>{ 'orderSummaryId' => os };
        Map<String, Object> h = new Map<String, Object>{ 'amount' => 0.01, 'accountId' => acc, 'paymentGatewayId' => GW, 'paymentMethod' => new Map<String, Object>{ 'id' => pm } };
        List<String> outcomes = new List<String>{
            refusal(HOLD, null, h, s),
            refusal(TOKENIZE, null, new Map<String, Object>{ 'paymentGatewayId' => GW, 'cardPaymentMethod' => new Map<String, Object>{ 'accountId' => acc } }, s) };
        for (PaymentAuthorization a : [SELECT Id FROM PaymentAuthorization WHERE OrderPaymentSummary.OrderSummaryId = :os LIMIT 1]) {
            outcomes.add(refusal(SUMMARY, a.Id, new Map<String, Object>{ 'orderSummaryId' => os, 'paymentAuthorizationId' => a.Id }, s));
            outcomes.add(refusal('/commerce/payments/authorizations/{id}/reversals', a.Id, new Map<String, Object>{ 'amount' => 0.01 }, s));
        }
        for (String why : outcomes) System.assert(why == null || why.startsWith('Refused: '), why);
        // An exchange's hold reads its own preview; a made-up cart is Order Management's error, not a pass.
        Map<String, Object> ex = new Map<String, Object>{ 'orderSummaryId' => os, 'exchange' => new Map<String, Object>{ 'cartId' => '0a6000000000016AAA', 'returnOrderId' => '0RO000000000018GAA' } };
        try {
            String why = refusal(HOLD, null, h, ex);
            System.assert(why != null, 'a hold with no exchange preview behind it is refused');
        } catch (Exception e) {
            System.assert(!(e instanceof SomServicePayment.PaymentException), e.getMessage());
        }
    }

    @IsTest
    static void aMadeUpOrderIsRefused() {
        for (String call : new List<String>{ HOLD, TOKENIZE, SUMMARY }) {
            String why = refusal(call, PA, hold(1), scope());
            System.assert(why != null && why.contains('not an order you can see'), call + ': ' + why);
        }
    }
    @IsTest static void exchangeCartBindingDoesNotFollowTheAccountToAnotherOrder() {
        Id cart = '0a6000000000001', foreignOrder = '1Os000000000002';
        System.assertEquals(false, SomServicePayment.cartBelongsTo(OS, cart));
        insert exchangeCartBinding(OS, cart);
        System.assertEquals(true, SomServicePayment.cartBelongsTo(OS, cart));
        System.assertEquals(false, SomServicePayment.cartBelongsTo(foreignOrder, cart));
    }

    @IsTest static void inaccessibleOrderCannotCreateAnExchangeCartBinding() {
        SomServicePayment.queuedAuditsInTest = new List<SomServicePaymentAuditEvent__e>();
        Id inaccessibleOrder = '1Os000000000002';
        ConnectApi.CartInput input = new ConnectApi.CartInput();
        input.effectiveAccountId = ACC;
        User agent = paymentAuditAgent();
        System.runAs(agent) {
            System.assertEquals(false, SomServiceExchangeCart__c.SObjectType.getDescribe().isCreateable());
            try {
                SomServicePayment.createExchangeCart(inaccessibleOrder, STORE_GW, input);
                System.assert(false, 'Expected a refusal before cart creation');
            } catch (SomServicePayment.PaymentException e) {
                System.assert(e.getMessage().contains('account and store'));
            }
        }

        System.assertEquals(0, [SELECT COUNT() FROM SomServiceExchangeCart__c WITH SYSTEM_MODE]);
        Map<String, Object> audit = queuedPaymentAudit(agent.Id);
        System.assertEquals('bind_exchange_cart', audit.get('action'));
        System.assertEquals(String.valueOf(inaccessibleOrder), audit.get('target'));
        System.assertEquals('denied', audit.get('outcome'));
    }

    private static SomServiceExchangeCart__c exchangeCartBinding(Id orderId, Id cartId) {
        return new SomServiceExchangeCart__c(CartKey__c = String.valueOf(cartId), OrderKey__c = String.valueOf(orderId));
    }

    @IsTest static void discardingAnExchangeCartLeavesTheRetryCartBound() {
        SomServicePayment.queuedAuditsInTest = new List<SomServicePaymentAuditEvent__e>();
        Id abandoned = '0a6000000000001', retry = '0a6000000000002';
        User agent = paymentAuditAgent();
        insert new List<SomServiceExchangeCart__c>{ exchangeCartBinding(OS, abandoned), exchangeCartBinding(OS, retry) };

        String abandonedKey = String.valueOf(abandoned);
        SomServiceExchangeCart__c binding = [
            SELECT Id FROM SomServiceExchangeCart__c WHERE CartKey__c = :abandonedKey WITH SYSTEM_MODE
        ];
        System.runAs(agent) {
            SomServicePayment.closeExchangeCarts(new Set<Id>{ abandoned });
            System.assertEquals(false, SomServicePayment.cartBelongsTo(OS, abandoned));
            System.assertEquals(true, SomServicePayment.cartBelongsTo(OS, retry));
        }

        Map<String, Object> audit = queuedPaymentAudit(agent.Id);
        System.assertEquals('delete_exchange_cart_bindings', audit.get('action'));
        System.assertEquals('succeeded', audit.get('outcome'));
        System.assertEquals('1', String.valueOf(audit.get('count')));
        System.assertEquals(new List<Object>{ String.valueOf(binding.Id) }, audit.get('target'));
        System.assertEquals(new List<Object>(), audit.get('failedBindingIds'));

        SomServicePayment.closeExchangeCarts(new Set<Id>{ abandoned, retry });
        System.assertEquals(false, SomServicePayment.cartBelongsTo(OS, retry));
    }

    @IsTest static void permitsOnlyTheRoundingAllowanceWithoutAHold() {
        SomServicePayment.checkUnfundedExchange(0);
        SomServicePayment.checkUnfundedExchange(0.01);
        SomServicePayment.checkUnfundedExchange(0.05);
        try {
            SomServicePayment.checkUnfundedExchange(0.06);
            System.assert(false, 'Expected a hold to be required above the rounding allowance');
        } catch (SomServicePayment.PaymentException e) {
            System.assert(e.getMessage().contains('own hold'));
        }
    }

    @IsTest static void paymentDenialAuditUsesOnlyCategoricalFields() {
        Map<String, Object> event = SomServicePayment.paymentDenial('release_hold', (Id) OS, 'hold_scope');
        System.assertEquals(new Set<String>{ 'event', 'actor', 'action', 'target', 'timestamp', 'outcome', 'reason', 'requestId' }, event.keySet());
        System.assertEquals(UserInfo.getUserId(), event.get('actor'));
        System.assertEquals((Id) OS, event.get('target'));
        System.assertEquals('release_hold', event.get('action'));
        System.assertEquals('denied', event.get('outcome'));
        System.assertEquals('hold_scope', event.get('reason'));
        System.assertNotEquals(null, event.get('timestamp'));
    }

    @IsTest static void enqueuesDeniedReversalAudit() {
        SomServicePayment.queuedAuditsInTest = new List<SomServicePaymentAuditEvent__e>();
        SomServicePayment.testFacts = facts();
        String releasePath = '/commerce/payments/authorizations/{id}/reversals';
        Map<String, Object> body = new Map<String, Object>{ 'amount' => 1, 'accountId' => OTHER };
        User agent = paymentAuditAgent();
        System.runAs(agent) {
            System.assertEquals(false, SomServicePaymentAuditEvent__e.SObjectType.getDescribe().isCreateable());
            System.assertEquals(false, SomServicePaymentAudit__c.SObjectType.getDescribe().isCreateable());
            System.assert(refusal(releasePath, PA, body, scope()).contains('wrong account'));
        }

        Map<String, Object> audit = queuedPaymentAudit(agent.Id);
        System.assertEquals(new Set<String>{ 'event', 'actor', 'action', 'target', 'timestamp', 'outcome', 'reason', 'requestId' }, audit.keySet());
        System.assertEquals('release_hold', audit.get('action'));
        System.assertEquals(String.valueOf((Id) OS), audit.get('target'));
        System.assertEquals('denied', audit.get('outcome'));
        System.assertEquals('account_scope', audit.get('reason'));
    }

    @IsTest static void enqueuesDeniedExchangeHoldAttachmentAudit() {
        SomServicePayment.queuedAuditsInTest = new List<SomServicePaymentAuditEvent__e>();
        Map<String, Object> exchange = new Map<String, Object>{
            'cartId' => '0a6000000000001', 'returnOrderId' => '0RO000000000001'
        };
        Map<String, Object> exchangeScope = scope();
        exchangeScope.put('exchange', exchange);
        SomServicePayment.Facts f = facts();
        f.holdScope = SomServicePayment.holdScope(OS, exchange);
        SomServicePayment.testFacts = f;
        Map<String, Object> body = new Map<String, Object>{ 'orderSummaryId' => OS, 'paymentAuthorizationId' => PA };
        User agent = paymentAuditAgent();
        System.runAs(agent) {
            System.assert(refusal(SUMMARY, PA, body, exchangeScope).contains('goes on the submitted exchange'));
        }

        Map<String, Object> audit = queuedPaymentAudit(agent.Id);
        System.assertEquals('attach_hold', audit.get('action'));
        System.assertEquals(String.valueOf((Id) OS), audit.get('target'));
        System.assertEquals('denied', audit.get('outcome'));
        System.assertEquals('exchange_submission_required', audit.get('reason'));
    }

    private static User paymentAuditAgent() {
        Profile minimumAccess = [SELECT Id FROM Profile WHERE Name = 'Minimum Access - Salesforce' LIMIT 1];
        User agent = new User(
            ProfileId = minimumAccess.Id, Username = 'payment-audit.' + EncodingUtil.convertToHex(Crypto.generateAesKey(128)) + '@example.invalid',
            Email = 'payment-audit@example.invalid', Alias = 'payaudit', LastName = 'Payment Audit Test',
            TimeZoneSidKey = 'America/Los_Angeles', LocaleSidKey = 'en_US', EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US'
        );
        System.runAs(new User(Id = UserInfo.getUserId())) {
            insert agent;
        }
        return agent;
    }

    private static Map<String, Object> queuedPaymentAudit(Id actor) {
        // Validation can run before the after-commit subscriber Flow is installed. Assert the relay really queued
        // the event as the agent. The package's metadata test verifies the subscriber's mapping to the audit object.
        List<SomServicePaymentAuditEvent__e> queued = SomServicePayment.queuedAuditsInTest;
        System.assertEquals(1, queued.size(), 'Exactly one audit event must enqueue successfully.');
        Map<String, Object> audit = (Map<String, Object>) JSON.deserializeUntyped(queued[0].EventData__c);
        System.assertEquals('som.payment.authorization', audit.get('event'));
        System.assertEquals(String.valueOf(actor), audit.get('actor'));
        System.assertNotEquals(null, audit.get('timestamp'));
        return audit;
    }

    @IsTest static void rejectsPaymentForAnUnavailableOrderAndExchange() {
        SomServicePayment.testFacts = null;
        System.assert(refusal(HOLD, null, hold(10), scope()).contains('not an order you can see'));
        ConnectApi.SubmitCartToExchangeOrderInputRepresentation input = new ConnectApi.SubmitCartToExchangeOrderInputRepresentation();
        input.orderSummaryId = OS;
        input.exchangeCartId = '0a6000000000001';
        input.referenceId = '0RO000000000001';
        try {
            SomServicePayment.checkExchangePayment(input);
            System.assert(false, 'Expected the exchange to be refused');
        } catch (SomServicePayment.PaymentException e) {
            System.assert(e.getMessage().contains('doesn’t belong'));
        }
    }

    @IsTest static void capsReversalAtTheOutstandingHold() {
        SomServicePayment.testFacts = facts();
        String releasePath = '/commerce/payments/authorizations/{id}/reversals';
        Map<String, Object> body = new Map<String, Object>{ 'amount' => 30, 'accountId' => ACC };
        System.assert(refusal(releasePath, PA, body, scope()).contains('exceeds the hold'));
        body.put('amount', 26.4);
        System.assertEquals(null, refusal(releasePath, PA, body, scope()));
    }
    @IsTest static void onlyUnattachedHoldsForThisOrderUseItsShortfall() {
        Id otherOrder = '1Os000000000002';
        Map<String, Object> exchange = new Map<String, Object>{ 'cartId' => '0a6000000000001', 'returnOrderId' => '0RO000000000001' };
        String orderScope = SomServicePayment.holdScope(OS, null);
        String exchangeScope = SomServicePayment.holdScope(OS, exchange);
        String otherScope = SomServicePayment.holdScope(otherOrder, null);
        List<PaymentAuthorization> holds = (List<PaymentAuthorization>) JSON.deserialize(
            '[{"Balance":8,"Comments":"' + orderScope + '"},{"Balance":6,"Comments":"' + exchangeScope +
            '"},{"Balance":12,"Comments":"' + otherScope + '"},{"Balance":10}]', List<PaymentAuthorization>.class);
        System.assertEquals(Decimal.valueOf('14'), SomServicePayment.unattachedForOrder(OS, null, holds));
        System.assertEquals(Decimal.valueOf('6'), SomServicePayment.unattachedForOrder(OS, exchange, holds));
    }
}
