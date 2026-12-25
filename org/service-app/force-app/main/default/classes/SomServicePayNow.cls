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
// The relay checks store eligibility for creation and record access for revocation.
public with sharing class SomServicePayNow {
    public class PayNowException extends Exception {}
    private static final String CART_SCOPE = 'Could not verify the cart for this customer and store.';
    private static final String LINK_STATE = 'Could not verify the cart’s Pay Now link state. Try again.';
    private static final String ACTIVE_LINK = 'This cart already has an active link. Disable it first.';
    private static final String ID_PATTERN = '[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?';
    public static final Pattern DISABLE_PATH = Pattern.compile('^/sobjects/PaymentLink/' + ID_PATTERN + '$');
    private static final Pattern RECORD_ID = Pattern.compile('^' + ID_PATTERN + '$');
    private static final Set<String> LINK_FIELDS = new Set<String>{
        'Type', 'CartId', 'AccountId', 'UsageType', 'Status', 'ExpiryTime',
        'CurrencyIsoCode', 'IsBusinessAccountPayment', 'PaymentMethodSetId'
    };

    @TestVisible private static StoreData data = new StoreData();

    public static Map<Id, Id> stores() {
        return data.methodSets();
    }

    public static void requireEditableCart(String cartId, String storeId, String accountId) {
        requireEditableCart(new CartMutation(cartId, storeId, accountId));
    }

    public class CartMutation {
        public Id cartId { get; private set; }
        public Id storeId { get; private set; }
        public Id accountId { get; private set; }
        public CartMutation(String cart, String store, String account) {
            cartId = recordId(cart);
            storeId = store == null ? null : recordId(store);
            accountId = account == null ? null : recordId(account);
        }
    }

    public static void requireEditableCart(CartMutation target) {
        if (!inScope(data.mutationCart(target.cartId, false), target.storeId, target.accountId)) {
            throw accessDenied('cart_mutation', target.cartId, 'cart_scope', CART_SCOPE);
        }
        checkEditable(target.cartId);
    }

    private static Set<Id> scopedMutationCarts(Set<Id> requested, List<CartMutation> targets, Map<Integer, String> denied) {
        Map<Id, Map<String, Object>> carts;
        try {
            carts = data.mutationCarts(requested);
        } catch (Exception e) {
            throw new PayNowException(CART_SCOPE);
        }
        if (carts == null) throw new PayNowException(CART_SCOPE);
        Set<Id> authorized = new Set<Id>();
        for (Integer i = 0; i < targets.size(); i++) {
            CartMutation target = targets[i];
            if (target == null) continue;
            if (inScope(carts.get(target.cartId), target.storeId, target.accountId)) authorized.add(target.cartId);
            else {
                data.auditDenial('cart_mutation', target.cartId, 'cart_scope');
                denied.put(i, CART_SCOPE);
            }
        }
        return authorized;
    }

    // Every row's user-mode scope is checked first. The second query only sees distinct, authorized carts, and returns a
    // bounded set of cart IDs that are locked. A failed query aborts preflight before any row can dispatch.
    public static Map<Integer, String> cartMutationDenials(List<CartMutation> targets) {
        Map<Integer, String> denied = new Map<Integer, String>();
        Set<Id> requested = new Set<Id>();
        for (CartMutation target : targets) if (target != null) requested.add(target.cartId);
        if (requested.isEmpty()) return denied;

        Set<Id> authorized = scopedMutationCarts(requested, targets, denied);
        if (authorized.isEmpty() || !data.paymentLinksAvailable()) return denied;
        Set<Id> active;
        try {
            active = data.activeLinkCarts(authorized);
        } catch (Exception e) {
            throw new PayNowException(LINK_STATE);
        }
        if (active == null) throw new PayNowException(LINK_STATE);
        for (Integer i = 0; i < targets.size(); i++) {
            if (targets[i] != null && !denied.containsKey(i) && active.contains(targets[i].cartId)) denied.put(i, ACTIVE_LINK);
        }
        return denied;
    }

    public static void requireEditableCheckout(String checkoutId, String storeId, String accountId,
            Boolean requireAmount, Map<String, Object> approval) {
        Id checkout = recordId(checkoutId);
        Id cartId = data.checkoutCart(checkout);
        if (cartId == null) {
            throw accessDenied('checkout_mutation', checkout, 'checkout_scope', 'Could not match the checkout to its cart.');
        }
        Map<String, Object> cart = data.mutationCart(cartId, requireAmount);
        if (!inScope(cart, storeId == null ? null : recordId(storeId), accountId == null ? null : recordId(accountId))) {
            throw accessDenied('checkout_mutation', checkout, 'cart_scope', CART_SCOPE);
        }
        checkEditable(cartId);
        if (requireAmount) {
            if (!data.checkoutReady(cartId, checkout)) throw new PayNowException('Wait for the checkout to finish before paying or placing the order.');
            checkCheckoutApproval(checkout, cart, approval);
        }
    }

    private static Boolean inScope(Map<String, Object> cart, Id storeId, Id accountId) {
        return cart != null && (storeId == null || cart.get('WebStoreId') == storeId)
            && (accountId == null || cart.get('AccountId') == accountId);
    }

    public static Boolean scopedActiveLink(String cartId) {
        Id cart = recordId(cartId);
        if (data.mutationCart(cart, false) == null) {
            data.auditDenial('link_state', cart, 'cart_scope');
            return null;
        }
        return activeLink(cart);
    }

    private static void checkEditable(Id cartId) {
        if (activeLink(cartId)) throw new PayNowException(ACTIVE_LINK);
    }

    private static Boolean activeLink(Id cartId) {
        if (!data.paymentLinksAvailable()) return false;
        Boolean active;
        try {
            active = data.hasActiveLink(cartId);
        } catch (Exception e) {
            throw new PayNowException(LINK_STATE);
        }
        if (active == null) throw new PayNowException(LINK_STATE);
        return active;
    }

    private static void checkCheckoutApproval(Id checkout, Map<String, Object> cart, Map<String, Object> approval) {
        if (approval == null || approval.keySet() != new Set<String>{ 'checkout', 'total', 'currency' }
                || recordId(approval.get('checkout')) != checkout) {
            throw new PayNowException('Confirm this checkout’s total and currency first.');
        }
        Decimal expected;
        try {
            expected = Decimal.valueOf(String.valueOf(approval.get('total')));
        } catch (Exception e) {
            throw new PayNowException('Confirm this checkout’s total and currency first.');
        }
        Decimal actual = (Decimal) cart.get('GrandTotalAmount');
        if (actual == null || expected < 0 || expected > 1000000000 || actual != expected
                || cart.get('CurrencyIsoCode') == null || cart.get('CurrencyIsoCode') != approval.get('currency')) {
            throw new PayNowException('The checkout total or currency changed. Preview again.');
        }
    }

    public static Map<String, Object> createLink(Map<String, Object> body, Map<String, Object> scope) {
        validateRequestShape(body, scope);
        Id store = recordId(scope.get('store'));
        Id account = recordId(scope.get('account'));
        Id cartId = recordId(body.get('CartId'));
        Id checkout = recordId(scope.get('checkout'));
        Id methodSet = recordId(body.get('PaymentMethodSetId'));
        Datetime expiry = expiryTime(body.get('ExpiryTime'));
        Decimal confirmedTotal;
        try {
            confirmedTotal = Decimal.valueOf(String.valueOf(scope.get('total')));
        } catch (Exception e) {
            throw new PayNowException('Confirm the checkout total first.');
        }
        if (stores().get(store) != methodSet) {
            throw accessDenied('create', cartId, 'store_method_set', 'The store does not offer this Pay Now payment method set.');
        }
        // Lock the cart before checking for an active link. Concurrent creates for one cart share this lock.
        Map<String, Object> cart = data.cart(cartId);
        if (cart == null || cart.get('WebStoreId') != store || cart.get('AccountId') != account
                || recordId(body.get('AccountId')) != account) {
            throw accessDenied('create', cartId, 'cart_scope', 'That cart does not belong to this customer and store.');
        }
        Decimal cartTotal = (Decimal) cart.get('GrandTotalAmount');
        if (cartTotal == null || cartTotal <= 0 || confirmedTotal > 1000000000 || cartTotal != confirmedTotal
                || cart.get('CurrencyIsoCode') != body.get('CurrencyIsoCode')) {
            throw new PayNowException('The cart total or currency changed. Preview again.');
        }
        if (cart.get('Status') != 'Checkout' || !data.checkoutReady(cartId, checkout)) {
            throw new PayNowException('Complete checkout and choose a delivery method before creating a link.');
        }
        checkEditable(cartId);
        Object cartType = cart.get('Type');
        if (cartType != 'Cart' && cartType != 'Template') {
            throw new PayNowException('This cart cannot be used for a Pay Now link.');
        }
        Map<String, Object> values = new Map<String, Object>{
            'Type' => 'CheckoutWithOrder', 'UsageType' => 'SingleUse', 'Status' => 'Active',
            'CartId' => cartId, 'AccountId' => account, 'ExpiryTime' => expiry,
            'CurrencyIsoCode' => cart.get('CurrencyIsoCode'), 'IsBusinessAccountPayment' => data.business(account),
            'PaymentMethodSetId' => methodSet
        };
        Id id = writeLinkWithTemplate(cartId, cartType, values);
        return new Map<String, Object>{ 'id' => id, 'success' => true };
    }

    private static void validateRequestShape(Map<String, Object> body, Map<String, Object> scope) {
        if (scope == null || body.keySet() != LINK_FIELDS || body.get('Type') != 'CheckoutWithOrder'
                || body.get('UsageType') != 'SingleUse' || body.get('Status') != 'Active'
                || !(body.get('IsBusinessAccountPayment') instanceof Boolean)) {
            throw new PayNowException('Invalid Pay Now link request.');
        }
    }

    private static Id writeLinkWithTemplate(Id cartId, Object cartType, Map<String, Object> values) {
        Savepoint beforeWrite = Database.setSavepoint();
        try {
            // Hosted checkout only clones Template carts. Keep the same priced cart and its checkout.
            if (cartType == 'Cart') data.setCartType(cartId, 'Template');
            return data.insertLink(values);
        } catch (Exception e) {
            Database.rollback(beforeWrite);
            throw e;
        }
    }

    public static void disableLink(String linkId, Map<String, Object> body) {
        if (body.size() != 1 || body.get('Status') != 'Disabled') {
            throw new PayNowException('Only disabling a Pay Now link is allowed.');
        }
        Id id = recordId(linkId);
        Map<String, Object> link = data.link(id);
        // Revocation uses the existing link and cart, regardless of current creation eligibility.
        if (link == null || link.get('Type') != 'CheckoutWithOrder' || link.get('UsageType') != 'SingleUse'
                || link.get('AccountId') == null || link.get('AccountId') != link.get('CartAccountId')
                || link.get('WebStoreId') == null || link.get('PaymentMethodSetId') == null) {
            throw accessDenied('disable', id, 'link_scope', 'That link is outside the Pay Now checkout scope.');
        }
        if (link.get('Status') == 'Disabled') return; // a retry after a successful disable is harmless
        Datetime expiry = (Datetime) link.get('ExpiryTime');
        if (link.get('Status') != 'Active' || expiry == null || expiry <= System.now()) {
            throw new PayNowException('Only an active Pay Now link can be disabled.');
        }
        data.disable(id);
    }

    private static PayNowException accessDenied(String action, Id target, String reason, String message) {
        data.auditDenial(action, target, reason);
        return new PayNowException(message);
    }

    private static Id recordId(Object value) {
        if (!(value instanceof String) || !RECORD_ID.matcher((String) value).matches()) {
            throw new PayNowException('Invalid Pay Now record ID.');
        }
        try {
            return Id.valueOf((String) value);
        } catch (StringException e) {
            throw new PayNowException('Invalid Pay Now record ID.');
        }
    }

    private static Datetime expiryTime(Object value) {
        Datetime expiry;
        try {
            expiry = (Datetime) JSON.deserialize(JSON.serialize(value), Datetime.class);
        } catch (Exception e) {
            throw new PayNowException('Invalid Pay Now link expiry.');
        }
        Datetime now = System.now();
        if (expiry == null || expiry <= now || expiry > now.addDays(7).addMinutes(10)) {
            throw new PayNowException('Invalid Pay Now link expiry.');
        }
        return expiry;
    }

    // Managed Checkout saves the selection here even when its older delivery-method field is empty.
    @TestVisible private static String deliveryMethodField(Map<String, Schema.SObjectField> fields) {
        return fields.containsKey('SelectedDeliveryMethodId') ? 'SelectedDeliveryMethodId' : 'DeliveryMethodId';
    }

    @TestVisible private static Map<String, Object> withCartFacts(SObject link, SObject cart) {
        Map<String, Object> facts = new Map<String, Object>(link.getPopulatedFieldsAsMap());
        if (cart != null) {
            facts.put('WebStoreId', cart.get('WebStoreId'));
            facts.put('CartAccountId', cart.get('AccountId'));
        }
        return facts;
    }

    @TestVisible private static Map<Id, Id> enabledMappings(List<SOM_Pay_Now_Store__mdt> rows) {
        Map<Id, Id> configured = new Map<Id, Id>();
        for (SOM_Pay_Now_Store__mdt row : rows) {
            if (row.EnableLinkCreation__c != true) continue;
            try {
                configured.put(recordId(row.StoreId__c), recordId(row.PaymentMethodSetId__c));
            } catch (PayNowException e) {
                System.debug(LoggingLevel.WARN, 'Ignoring invalid Pay Now store mapping: ' + row.DeveloperName);
            }
        }
        return configured;
    }

    // Dynamic Payments and Commerce records allow deployment where those features are unlicensed.
    @TestVisible private virtual class StoreData {
        public virtual Boolean paymentLinksAvailable() {
            return Schema.getGlobalDescribe().containsKey('PaymentLink');
        }

        public virtual Map<Id, Id> methodSets() {
            if (!paymentLinksAvailable()) return new Map<Id, Id>();
            return eligibleMethodSets(enabledMappings(SOM_Pay_Now_Store__mdt.getAll().values()));
        }

        @TestVisible private Map<Id, Id> eligibleMethodSets(Map<Id, Id> configured) {
            if (configured.isEmpty()) return configured;
            Set<Id> ids = new Set<Id>(configured.values());
            Set<Id> enabled = new Set<Id>();
            for (SObject row : read(
                    'SELECT Id FROM MerchAccPaymentMethodSet WHERE Id IN :ids AND MerchantAccount.Mode = \'Test\''
                    + ' AND MerchantAccount.Status = \'Complete\' AND MerchantAccount.PaymentStatus = \'Enabled\'',
                    new Map<String, Object>{ 'ids' => ids })) {
                enabled.add((Id) row.get('Id'));
            }
            Map<Id, Id> allowed = new Map<Id, Id>();
            for (Id store : configured.keySet()) {
                if (enabled.contains(configured.get(store))) allowed.put(store, configured.get(store));
            }
            return allowed;
        }

        public virtual Map<String, Object> cart(Id id) {
            List<SObject> rows = read('SELECT WebStoreId, AccountId, GrandTotalAmount, CurrencyIsoCode, Status, Type'
                + ' FROM WebCart WHERE Id = :id LIMIT 1 FOR UPDATE', new Map<String, Object>{ 'id' => id });
            return rows.isEmpty() ? null : rows[0].getPopulatedFieldsAsMap();
        }

        public virtual Map<String, Object> mutationCart(Id id, Boolean includeAmount) {
            String fields = includeAmount ? 'WebStoreId, AccountId, GrandTotalAmount, CurrencyIsoCode' : 'WebStoreId, AccountId';
            List<SObject> rows = read('SELECT ' + fields + ' FROM WebCart WHERE Id = :id LIMIT 1',
                new Map<String, Object>{ 'id' => id });
            return rows.isEmpty() ? null : rows[0].getPopulatedFieldsAsMap();
        }

        public virtual Map<Id, Map<String, Object>> mutationCarts(Set<Id> ids) {
            Map<Id, Map<String, Object>> carts = new Map<Id, Map<String, Object>>();
            for (SObject row : read('SELECT Id, WebStoreId, AccountId FROM WebCart WHERE Id IN :ids',
                    new Map<String, Object>{ 'ids' => ids })) {
                carts.put((Id) row.get('Id'), row.getPopulatedFieldsAsMap());
            }
            return carts;
        }

        public virtual Id checkoutCart(Id checkout) {
            List<SObject> rows = read('SELECT WebCartId FROM CartCheckoutSession WHERE Id = :id LIMIT 1',
                new Map<String, Object>{ 'id' => checkout });
            return rows.isEmpty() ? null : (Id) rows[0].get('WebCartId');
        }

        public virtual Boolean checkoutReady(Id cart, Id checkout) {
            Map<String, Object> ids = new Map<String, Object>{ 'cart' => cart, 'checkout' => checkout };
            if (read('SELECT Id FROM CartCheckoutSession WHERE Id = :checkout AND WebCartId = :cart'
                + ' AND IsProcessing = false LIMIT 1', ids).isEmpty()) return false;
            Schema.SObjectType groupType = Schema.getGlobalDescribe().get('CartDeliveryGroup');
            return groupType != null && deliveryGroupsReady(cart, deliveryMethodField(groupType.getDescribe().fields.getMap()));
        }

        @TestVisible private Boolean deliveryGroupsReady(Id cart, String methodField) {
            Map<String, Object> binds = new Map<String, Object>{ 'cart' => cart };
            String groups = 'SELECT Id FROM CartDeliveryGroup WHERE CartId = :cart AND ' + methodField;
            return !read(groups + ' != null LIMIT 1', binds).isEmpty()
                && read(groups + ' = null LIMIT 1', binds).isEmpty();
        }

        public virtual Boolean hasActiveLink(Id id) {
            return new PersistedLinks().hasActiveLink(id);
        }

        public virtual Set<Id> activeLinkCarts(Set<Id> ids) {
            return new PersistedLinks().activeLinkCarts(ids);
        }

        public virtual Boolean business(Id account) {
            if (!Schema.SObjectType.Account.fields.getMap().containsKey('IsPersonAccount')) return true;
            List<SObject> rows = read('SELECT IsPersonAccount FROM Account WHERE Id = :account LIMIT 1',
                new Map<String, Object>{ 'account' => account });
            if (rows.isEmpty()) throw new PayNowException('The customer cannot be read.');
            return rows[0].get('IsPersonAccount') != true;
        }

        public virtual Id insertLink(Map<String, Object> values) {
            SObject row = Schema.getGlobalDescribe().get('PaymentLink').newSObject();
            for (String field : values.keySet()) row.put(field, values.get(field));
            return Database.insert(row, AccessLevel.USER_MODE).getId();
        }

        public virtual Map<String, Object> link(Id id) {
            List<SObject> rows = read('SELECT Type, UsageType, Status, ExpiryTime, AccountId, PaymentMethodSetId,'
                + ' Cart.WebStoreId, Cart.AccountId FROM PaymentLink WHERE Id = :id LIMIT 1 FOR UPDATE',
                new Map<String, Object>{ 'id' => id });
            if (rows.isEmpty()) return null;
            return withCartFacts(rows[0], rows[0].getSObject('Cart'));
        }

        public virtual void disable(Id id) {
            SObject row = Schema.getGlobalDescribe().get('PaymentLink').newSObject();
            row.put('Id', id);
            row.put('Status', 'Disabled');
            Database.update(row, AccessLevel.USER_MODE);
        }

        public virtual void setCartType(Id id, String cartType) {
            SObject row = Schema.getGlobalDescribe().get('WebCart').newSObject(id);
            row.put('Type', cartType);
            Database.update(row, AccessLevel.USER_MODE);
        }

        public virtual void auditDenial(String action, Id target, String reason) {
            // Keep request bodies, link URLs and payment details out of the Apex log.
            System.debug(LoggingLevel.WARN, JSON.serialize(new Map<String, Object>{
                'event' => 'som.paynow.authorization', 'actor' => UserInfo.getUserId(),
                'action' => action, 'target' => target, 'timestamp' => System.now(),
                'outcome' => 'denied', 'reason' => reason
            }));
        }

        protected virtual List<SObject> read(String soql, Map<String, Object> binds) {
            return Database.queryWithBinds(soql, binds, AccessLevel.USER_MODE);
        }
    }

    // Only called after the user can read the cart and its scope matches. Return existence only so a link made by another
    // authorized agent still protects the cart even when their PaymentLink row is hidden from this user.
    private without sharing class PersistedLinks {
        public Boolean hasActiveLink(Id id) {
            return !Database.queryWithBinds('SELECT Id FROM PaymentLink WHERE CartId = :id AND Status = \'Active\''
                + ' AND (ExpiryTime = null OR ExpiryTime > :now) LIMIT 1',
                new Map<String, Object>{ 'id' => id, 'now' => System.now() }, AccessLevel.SYSTEM_MODE).isEmpty();
        }

        public Set<Id> activeLinkCarts(Set<Id> ids) {
            Set<Id> locked = new Set<Id>();
            for (SObject row : Database.queryWithBinds('SELECT CartId FROM PaymentLink WHERE CartId IN :ids AND Status = \'Active\''
                    + ' AND (ExpiryTime = null OR ExpiryTime > :now) GROUP BY CartId',
                    new Map<String, Object>{ 'ids' => ids, 'now' => System.now() }, AccessLevel.SYSTEM_MODE)) {
                locked.add((Id) row.get('CartId'));
            }
            return locked;
        }
    }
}
