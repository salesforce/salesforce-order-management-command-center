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
@IsTest
private class SomServicePayNowTest {
    private static final String STORE_INPUT = '0ZE000000000001', OTHER_STORE_INPUT = '0ZE000000000002',
        CART_INPUT = '0a6000000000001', ACCOUNT_INPUT = '001000000000001', CHECKOUT_INPUT = '0a8000000000001';
    private static final Id STORE = STORE_INPUT, OTHER = OTHER_STORE_INPUT, CART = CART_INPUT,
        ACCOUNT = ACCOUNT_INPUT, CHECKOUT = CHECKOUT_INPUT, METHOD_SET = '0WN000000000001', LINK = '12f000000000001';
    private static final String CREATE_PATH = '/sobjects/PaymentLink', DISABLE_PATH = CREATE_PATH + '/' + LINK;

    private class FakeStore extends SomServicePayNow.StoreData {
        Map<String, Object> made;
        Boolean disabled = false, duplicate = false, ready = true, unavailable = false, paymentLinks = true, linkReadFailed = false;
        Integer bulkScopeReads = 0, bulkLinkReads = 0, linkReads = 0;
        Set<Id> requestedCarts, authorizedCarts;
        Set<Id> linkedCarts = new Set<Id>();
        Id rollbackFixture;
        Map<Id, Id> eligibleMethodSets = new Map<Id, Id>{ STORE => METHOD_SET };
        List<String> cartTypes = new List<String>();
        List<String> denials = new List<String>();
        Map<String, Object> cartFacts = new Map<String, Object>{
            'WebStoreId' => STORE, 'AccountId' => ACCOUNT, 'GrandTotalAmount' => Decimal.valueOf('1.00'),
            'CurrencyIsoCode' => 'USD', 'Status' => 'Checkout', 'Type' => 'Cart'
        };
        Map<String, Object> linkFacts = new Map<String, Object>{
            'WebStoreId' => STORE, 'CartAccountId' => ACCOUNT, 'AccountId' => ACCOUNT, 'PaymentMethodSetId' => METHOD_SET,
            'Type' => 'CheckoutWithOrder', 'UsageType' => 'SingleUse', 'Status' => 'Active', 'ExpiryTime' => System.now().addHours(24)
        };
        public override Map<Id, Id> methodSets() {
            if (unavailable) throw new SomServicePayNow.PayNowException('Internal configuration details');
            return eligibleMethodSets;
        }
        public override Map<String, Object> cart(Id id) { System.assertEquals(CART, id); return cartFacts; }
        public override Boolean paymentLinksAvailable() { return paymentLinks; }
        public override Map<String, Object> mutationCart(Id id, Boolean includeAmount) { return cart(id); }
        public override Map<Id, Map<String, Object>> mutationCarts(Set<Id> ids) {
            bulkScopeReads++;
            requestedCarts = ids;
            Map<Id, Map<String, Object>> carts = new Map<Id, Map<String, Object>>();
            for (Id id : ids) carts.put(id, cartFacts);
            return carts;
        }
        public override Id checkoutCart(Id id) { return id == CHECKOUT ? CART : null; }
        public override Boolean checkoutReady(Id cart, Id checkout) {
            System.assertEquals(CART, cart);
            System.assertEquals(CHECKOUT, checkout);
            return ready;
        }
        public override Boolean hasActiveLink(Id id) {
            linkReads++;
            if (linkReadFailed) throw new SomServicePayNow.PayNowException('Fixture provider detail');
            return duplicate;
        }
        public override Set<Id> activeLinkCarts(Set<Id> ids) {
            bulkLinkReads++;
            authorizedCarts = ids;
            if (linkReadFailed) throw new SomServicePayNow.PayNowException('Fixture provider detail');
            if (duplicate) return ids;
            Set<Id> active = linkedCarts.clone();
            active.retainAll(ids);
            return active;
        }
        public override Boolean business(Id id) { return false; }
        public override Id insertLink(Map<String, Object> values) {
            if (rollbackFixture != null) throw new SomServicePayNow.PayNowException('Link insert failed');
            System.assertEquals('Template', cartFacts.get('Type'), 'The cart must be cloneable before its link is written');
            made = values;
            return LINK;
        }
        public override Map<String, Object> link(Id id) { return linkFacts; }
        public override void disable(Id id) {
            System.assertEquals(LINK, id);
            disabled = true;
            linkFacts.put('Status', 'Disabled');
        }
        public override void auditDenial(String action, Id target, String reason) {
            super.auditDenial(action, target, reason);
            denials.add(action + ':' + target + ':' + reason);
        }
        public override void setCartType(Id id, String cartType) {
            System.assertEquals(CART, id);
            cartFacts.put('Type', cartType);
            cartTypes.add(cartType);
            if (rollbackFixture != null) update new Account(Id = rollbackFixture, Name = cartType);
        }
    }

    @IsTest
    static void activeLinkProtectsCartAndCheckoutWhileAmountsNeedFreshApproval() {
        FakeStore store = new FakeStore();
        SomServicePayNow.data = store;
        String cart = CART_INPUT, checkout = CHECKOUT_INPUT, ws = STORE_INPUT, acct = ACCOUNT_INPUT;
        String root = '/commerce/webstores/' + ws, accountQuery = '?effectiveAccountId=' + acct;
        Map<String, Object> cartAction = new Map<String, Object>{ 'cartStateOrId' => cart, 'webStoreId' => ws, 'effectiveAccountId' => acct };
        Map<String, Object> approval = new Map<String, Object>{ 'checkout' => checkout, 'total' => 1, 'currency' => 'USD' };

        store.duplicate = true;
        try {
            SomServiceActions.guardCartMutation('deleteCart', cartAction);
            System.assert(false, 'The linked cart must stay available');
        } catch (SomServicePayNow.PayNowException e) {
            System.assert(e.getMessage().contains('active link'), e.getMessage());
        }
        for (String methodPath : new List<String>{ 'PATCH:/' + checkout, 'POST:/' + checkout + '/payments', 'POST:/' + checkout + '/orders', 'POST:' }) {
            String method = methodPath.substringBefore(':'), suffix = methodPath.substringAfter(':');
            Map<String, Object> body = new Map<String, Object>();
            if (String.isBlank(suffix)) body.put('cartId', cart);
            refuses('active link', request(method, root + '/checkouts' + suffix + accountQuery, body, approval));
        }
        store.duplicate = false;
        SomServiceActions.guardCheckoutMutation('POST', root + '/payments/token' + accountQuery, new Map<String, Object>(), approval);
        store.cartFacts.put('CurrencyIsoCode', 'EUR');
        try {
            SomServiceActions.guardCheckoutMutation('POST', root + '/checkouts/' + checkout + '/orders' + accountQuery,
                new Map<String, Object>(), approval);
            System.assert(false, 'A changed checkout currency needs a new approval');
        } catch (SomServicePayNow.PayNowException e) {
            System.assert(e.getMessage().contains('total or currency changed'));
        }
        store.paymentLinks = false;
        store.duplicate = true;
        SomServiceActions.guardCartMutation('deleteCart', cartAction);
    }

    @IsTest
    static void relayPreflightsDistinctCartsInTwoReadsBeforeDispatch() {
        FakeStore store = new FakeStore();
        store.duplicate = true;
        SomServicePayNow.data = store;
        List<Object> rows = new List<Object>();
        for (Integer i = 100; i < 200; i++) {
            rows.add(new Map<String, Object>{ 'cartId' => '0a6000000000' + i });
        }
        List<Object> results = SomServiceActions.cartAction('priceCart', rows);
        System.assertEquals(100, results.size());
        for (Object value : results) {
            Map<String, Object> row = (Map<String, Object>) value;
            System.assertEquals(false, row.get('isSuccess'));
            Map<String, Object> refusal = (Map<String, Object>) ((List<Object>) row.get('errors'))[0];
            System.assertEquals('PAY_NOW_REFUSED', refusal.get('errorCode'));
            System.assert(((String) refusal.get('message')).contains('active link'));
        }
        System.assertEquals(1, store.bulkScopeReads);
        System.assertEquals(1, store.bulkLinkReads);
        System.assertEquals(100, store.requestedCarts.size());
        System.assertEquals(store.requestedCarts, store.authorizedCarts);
    }

    private class PricingProvider implements HttpCalloutMock {
        public List<String> carts = new List<String>();
        public HttpResponse respond(HttpRequest request) {
            System.assertEquals('POST', request.getMethod());
            System.assert(request.getEndpoint().endsWith('/actions/standard/priceCart'));
            Map<String, Object> body = (Map<String, Object>) JSON.deserializeUntyped(request.getBody());
            Map<String, Object> input = (Map<String, Object>) ((List<Object>) body.get('inputs'))[0];
            carts.add((String) input.get('cartId'));
            HttpResponse response = new HttpResponse();
            response.setStatusCode(200);
            response.setBody('[{"isSuccess":true,"outputValues":{"priced":true}}]');
            return response;
        }
    }

    @IsTest
    static void mixedCartBatchPreservesTheAuthorizedRowAndSkipsTheLinkedRow() {
        FakeStore store = new FakeStore();
        String lockedCart = '0a6000000000002';
        store.linkedCarts.add((Id) lockedCart);
        SomServicePayNow.data = store;
        PricingProvider provider = new PricingProvider();
        Test.setMock(HttpCalloutMock.class, provider);
        Map<String, Object> reply = request('POST', '/actions/standard/priceCart', new Map<String, Object>{
            'inputs' => new List<Object>{
                new Map<String, Object>{ 'cartId' => String.valueOf(CART) },
                new Map<String, Object>{ 'cartId' => lockedCart }
            }
        }, null);
        System.assertEquals(200, reply.get('status'));
        List<Object> results = (List<Object>) reply.get('body');
        System.assertEquals(2, results.size());
        Map<String, Object> editable = (Map<String, Object>) results[0], linked = (Map<String, Object>) results[1];
        System.assertEquals(true, editable.get('isSuccess'));
        System.assertEquals(true, ((Map<String, Object>) editable.get('outputValues')).get('priced'));
        System.assertEquals(false, linked.get('isSuccess'));
        Map<String, Object> error = (Map<String, Object>) ((List<Object>) linked.get('errors'))[0];
        System.assertEquals('PAY_NOW_REFUSED', error.get('errorCode'));
        System.assert(((String) error.get('message')).contains('active link'));
        System.assertEquals(new List<String>{ String.valueOf(CART) }, provider.carts);
        System.assertEquals(1, store.bulkScopeReads);
        System.assertEquals(1, store.bulkLinkReads);
    }

    @IsTest
    static void relayAuditsCartAndCheckoutScopeDenials() {
        FakeStore store = new FakeStore();
        SomServicePayNow.data = store;
        String cart = String.valueOf(CART), checkout = String.valueOf(CHECKOUT), otherCheckout = '0a8000000000002';
        String root = '/commerce/webstores/' + OTHER + '/checkouts', query = '?effectiveAccountId=' + ACCOUNT;
        Map<String, Object> deniedCart = new Map<String, Object>{
            'cartStateOrId' => cart, 'webStoreId' => String.valueOf(OTHER), 'effectiveAccountId' => String.valueOf(ACCOUNT)
        };
        Map<String, Object> reply = request('POST', '/actions/standard/deleteCart',
            new Map<String, Object>{ 'inputs' => new List<Object>{ deniedCart } }, null);
        List<Object> rows = (List<Object>) reply.get('body');
        Map<String, Object> result = (Map<String, Object>) rows[0];
        System.assertEquals(false, result.get('isSuccess'));
        refuses('Could not verify the cart', request('PATCH', root + '/' + checkout + query, new Map<String, Object>(), null));
        refuses('Could not match', request('PATCH', root + '/' + otherCheckout + query, new Map<String, Object>(), null));
        System.assertEquals(new List<String>{ 'cart_mutation:' + CART + ':cart_scope',
            'checkout_mutation:' + CHECKOUT + ':cart_scope', 'checkout_mutation:' + (Id) otherCheckout + ':checkout_scope' }, store.denials);
    }

    @IsTest
    static void bulkGuardChecksScopeThenLooksUpOnlyAuthorizedCarts() {
        FakeStore store = new FakeStore();
        SomServicePayNow.data = store;
        String good = CART_INPUT, otherCart = '0a6000000000002';
        String ws = STORE_INPUT, wrongStore = OTHER_STORE_INPUT, acct = ACCOUNT_INPUT;
        List<Map<String, Object>> calls = new List<Map<String, Object>>{
            new Map<String, Object>{ 'cartStateOrId' => good, 'webStoreId' => ws, 'effectiveAccountId' => acct },
            new Map<String, Object>{ 'cartStateOrId' => otherCart, 'webStoreId' => wrongStore, 'effectiveAccountId' => acct }
        };
        Map<Integer, String> denied = SomServiceActions.guardCartBatch('deleteCart', calls);
        System.assertEquals(new Set<Integer>{ 1 }, denied.keySet());
        System.assertEquals(new Set<Id>{ CART }, store.authorizedCarts);
        System.assertEquals(new List<String>{ 'cart_mutation:' + (Id) otherCart + ':cart_scope' }, store.denials);

        calls[1].put('cartStateOrId', 'current');
        try {
            SomServiceActions.guardCartBatch('deleteCart', calls);
            System.assert(false, 'A mutation batch requires explicit cart IDs');
        } catch (SomServiceActions.BadInputException e) {
            System.assert(e.getMessage().contains('explicit cart IDs'));
        }
        System.assertEquals(1, store.bulkScopeReads, 'Alias rejection happens before the bulk query');
        System.assertEquals(1, store.bulkLinkReads);
    }

    @IsTest
    static void aFailedBulkLinkReadRefusesTheWholeBatchBeforeAnyDispatch() {
        FakeStore store = new FakeStore();
        store.linkReadFailed = true;
        SomServicePayNow.data = store;
        List<Object> rows = new List<Object>{
            new Map<String, Object>{ 'cartId' => String.valueOf(CART) },
            new Map<String, Object>{ 'cartId' => '0a6000000000002' }
        };
        try {
            SomServiceActions.cartAction('priceCart', rows);
            System.assert(false, 'No incomplete preflight can reach the pricing callout');
        } catch (SomServicePayNow.PayNowException e) {
            System.assertEquals('Could not verify the cart’s Pay Now link state. Try again.', e.getMessage());
        }
        System.assertEquals(1, store.bulkScopeReads);
        System.assertEquals(1, store.bulkLinkReads);
    }

    private class StoreQueries extends SomServicePayNow.StoreData {
        String query;
        Map<String, Object> parameters;
        List<SObject> results = new List<SObject>();

        protected override List<SObject> read(String soql, Map<String, Object> binds) {
            query = soql;
            parameters = binds;
            return results;
        }
    }

    @IsTest
    static void storeQueriesPreserveScopeWithoutPaymentsObjects() {
        StoreQueries queries = new StoreQueries();
        SomServicePayNow.StoreData dataSource = queries;
        Id disabledSet = '0WN000000000002';
        Map<Id, Id> configured = new Map<Id, Id>{ STORE => ACCOUNT, OTHER => disabledSet };
        // Only the merchant query's returned Id is used. This fixture needs no Payments license.
        queries.results = new List<SObject>{ new Account(Id = ACCOUNT) };
        System.assertEquals(new Map<Id, Id>{ STORE => ACCOUNT }, dataSource.eligibleMethodSets(configured));
        System.assert(queries.query.contains('MerchantAccount.Mode = \'Test\''));
        System.assert(queries.query.contains('MerchantAccount.Status = \'Complete\''));
        System.assert(queries.query.contains('MerchantAccount.PaymentStatus = \'Enabled\''));
        System.assertEquals(new Set<Id>{ ACCOUNT, disabledSet }, queries.parameters.get('ids'));

        queries.results.clear();
        System.assertEquals(null, queries.cart(CART));
        System.assert(queries.query.contains('Id = :id LIMIT 1 FOR UPDATE'));
        System.assertEquals(CART, queries.parameters.get('id'));
        // The private link-state query runs against Payments when available. This fixture covers the user-mode reads.
        System.assertEquals(null, queries.link(LINK));
        System.assert(queries.query.contains('Id = :id LIMIT 1 FOR UPDATE'));
        System.assertEquals(LINK, queries.parameters.get('id'));
    }

    private class CheckoutQueries extends SomServicePayNow.StoreData {
        List<Id> selections = new List<Id>();

        protected override List<SObject> read(String soql, Map<String, Object> binds) {
            System.assertEquals(new Map<String, Object>{ 'cart' => CART }, binds);
            String prefix = 'SELECT Id FROM CartDeliveryGroup WHERE CartId = :cart AND SelectedDeliveryMethodId';
            if (soql == prefix + ' != null LIMIT 1') {
                for (Id selected : selections) {
                    if (selected != null) return new List<SObject>{ new Account(Id = ACCOUNT) };
                }
            } else {
                System.assertEquals(prefix + ' = null LIMIT 1', soql);
                if (selections.contains(null)) return new List<SObject>{ new Account(Id = ACCOUNT) };
            }
            return new List<SObject>();
        }
    }

    @IsTest
    static void checkoutRequiresASelectionOnEveryDeliveryGroup() {
        CheckoutQueries queries = new CheckoutQueries();
        SomServicePayNow.StoreData dataSource = queries;
        System.assertEquals(false, dataSource.deliveryGroupsReady(CART, 'SelectedDeliveryMethodId'), 'No groups');
        queries.selections.add(null);
        System.assertEquals(false, dataSource.deliveryGroupsReady(CART, 'SelectedDeliveryMethodId'), 'No selected method');
        queries.selections.add(ACCOUNT);
        System.assertEquals(false, dataSource.deliveryGroupsReady(CART, 'SelectedDeliveryMethodId'), 'Mixed selected and unselected groups');
        queries.selections = new List<Id>{ ACCOUNT, ACCOUNT };
        System.assertEquals(true, dataSource.deliveryGroupsReady(CART, 'SelectedDeliveryMethodId'), 'All groups have a selection');
    }

    private static Map<String, Object> fields() {
        return new Map<String, Object>{ 'Type' => 'CheckoutWithOrder', 'CartId' => CART, 'AccountId' => ACCOUNT,
            'UsageType' => 'SingleUse', 'Status' => 'Active', 'ExpiryTime' => System.now().addHours(24),
            'CurrencyIsoCode' => 'USD', 'IsBusinessAccountPayment' => true, 'PaymentMethodSetId' => METHOD_SET };
    }
    private static Map<String, Object> scope() {
        return new Map<String, Object>{ 'store' => STORE, 'account' => ACCOUNT, 'checkout' => CHECKOUT, 'total' => 1 };
    }
    private static Map<String, Object> request(String method, String path, Map<String, Object> body, Map<String, Object> scope) {
        RestContext.request = new RestRequest();
        RestContext.response = new RestResponse();
        RestContext.request.requestBody = Blob.valueOf(JSON.serialize(new Map<String, Object>{
            'method' => method, 'path' => path, 'body' => body, 'scope' => scope
        }));
        SomServiceActions.call();
        return (Map<String, Object>) JSON.deserializeUntyped(RestContext.response.responseBody.toString());
    }
    private static void refuses(String expected, Map<String, Object> response) {
        System.assertEquals(422, response.get('status'), response.toString());
        Map<String, Object> err = (Map<String, Object>) ((List<Object>) response.get('body'))[0];
        System.assertEquals('PAY_NOW_REFUSED', err.get('errorCode'), response.toString());
        System.assert(((String) err.get('message')).contains(expected), response.toString());
    }

    private static RestResponse readLinkState() {
        RestContext.request = new RestRequest();
        RestContext.request.requestURI = '/services/apexrest/somservice/paynow/active/' + CART;
        RestContext.response = new RestResponse();
        SomServiceActions.get();
        return RestContext.response;
    }

    @IsTest
    static void relayLinkStateChecksCartAccessAndOnlyReturnsExistence() {
        FakeStore store = new FakeStore();
        SomServicePayNow.data = store;
        store.duplicate = true;
        RestResponse response = readLinkState();
        System.assertEquals(200, response.statusCode);
        System.assertEquals('application/json', response.headers.get('Content-Type'));
        System.assertEquals('no-store', response.headers.get('Cache-Control'));
        System.assertEquals(new Map<String, Object>{ 'active' => true }, JSON.deserializeUntyped(response.responseBody.toString()));

        store.duplicate = false;
        response = readLinkState();
        System.assertEquals(200, response.statusCode);
        System.assertEquals(new Map<String, Object>{ 'active' => false }, JSON.deserializeUntyped(response.responseBody.toString()));
        System.assertEquals(2, store.linkReads);

        store.linkReadFailed = true;
        response = readLinkState();
        System.assertEquals(500, response.statusCode);
        System.assert(!response.responseBody.toString().contains('Fixture provider detail'));
        store.cartFacts = null;
        response = readLinkState();
        System.assertEquals(403, response.statusCode);
        System.assertEquals(3, store.linkReads, 'The private link query runs only after cart access is verified');
        System.assertEquals(new List<String>{ 'link_state:' + CART + ':cart_scope' }, store.denials);
    }

    @IsTest
    static void relayComparesCheckoutAndPayNowTotalsWithoutRounding() {
        FakeStore store = new FakeStore();
        SomServicePayNow.data = store;
        Decimal actual = Decimal.valueOf('42.124'), stale = Decimal.valueOf('42.123');
        store.cartFacts.put('GrandTotalAmount', actual);
        store.cartFacts.put('CurrencyIsoCode', 'KWD');
        String checkout = CHECKOUT_INPUT;
        String orders = '/commerce/webstores/' + STORE_INPUT + '/checkouts/' + checkout + '/orders?effectiveAccountId=' + ACCOUNT_INPUT;
        Map<String, Object> approval = new Map<String, Object>{ 'checkout' => checkout, 'total' => stale, 'currency' => 'KWD' };
        refuses('total or currency changed', request('POST', orders, new Map<String, Object>(), approval));
        approval.put('total', actual);
        SomServiceActions.guardCheckoutMutation('POST', orders, new Map<String, Object>(), approval);

        Map<String, Object> quote = scope(), body = fields();
        body.put('CurrencyIsoCode', 'KWD');
        quote.put('total', stale);
        refuses('total or currency changed', request('POST', CREATE_PATH, body, quote));
        System.assertEquals(null, store.made);
        quote.put('total', actual);
        System.assertEquals(201, request('POST', CREATE_PATH, body, quote).get('status'));
        System.assertEquals('KWD', store.made.get('CurrencyIsoCode'));
    }

    @IsTest
    static void relayCreatesAndDisablesOnlyOneScopedLink() {
        FakeStore fake = new FakeStore();
        SomServicePayNow.data = fake;
        Map<String, Object> response = request('GET', '/paynow/stores', null, null);
        System.assertEquals(200, response.get('status'));
        System.assertEquals(String.valueOf(METHOD_SET), ((Map<String, Object>) response.get('body')).get(String.valueOf(STORE)));
        response = request('POST', CREATE_PATH, fields(), scope());
        System.assertEquals(201, response.get('status'), response.toString());
        System.assertEquals(METHOD_SET, fake.made.get('PaymentMethodSetId'));
        System.assertEquals(false, fake.made.get('IsBusinessAccountPayment'), 'Use the verified account type');
        System.assertEquals('SingleUse', fake.made.get('UsageType'));
        System.assertEquals(CART, fake.made.get('CartId'));
        System.assertEquals(new List<String>{ 'Template' }, fake.cartTypes);
        Map<String, Object> disable = new Map<String, Object>{ 'Status' => 'Disabled' };
        System.assertEquals(204, request('PATCH', DISABLE_PATH, disable, null).get('status'));
        System.assertEquals(true, fake.disabled);
        fake.disabled = false;
        System.assertEquals(204, request('PATCH', DISABLE_PATH, disable, null).get('status'));
        System.assertEquals(false, fake.disabled, 'Retry is a no-op');
        System.assertEquals(new List<String>{ 'Template' }, fake.cartTypes, 'Disabling a link leaves the template available for a retry');
    }

    @IsTest
    static void discoveryFailureReturnsAStableError() {
        FakeStore fake = new FakeStore();
        fake.unavailable = true;
        SomServicePayNow.data = fake;

        Map<String, Object> response = request('GET', '/paynow/stores', null, null);

        System.assertEquals(500, response.get('status'));
        Map<String, Object> error = (Map<String, Object>) ((List<Object>) response.get('body'))[0];
        System.assertEquals('PAY_NOW_DISCOVERY_FAILED', error.get('errorCode'));
        System.assertEquals('Pay Now store discovery is unavailable.', error.get('message'));
    }

    @IsTest
    static void rejectsChangedCartDuplicateAndUnrelatedLinks() {
        FakeStore fake = new FakeStore();
        SomServicePayNow.data = fake;
        Map<String, Object> expected = scope(), create = fields();
        expected.put('store', OTHER);
        refuses('method set', request('POST', CREATE_PATH, create, expected));
        expected.put('store', STORE);
        expected.put('total', 2);
        refuses('total or currency changed', request('POST', CREATE_PATH, create, expected));
        expected.put('total', 'bogus');
        refuses('Confirm the checkout total', request('POST', CREATE_PATH, create, expected));
        expected.put('total', 1);
        fake.cartFacts.put('WebStoreId', OTHER);
        refuses('does not belong', request('POST', CREATE_PATH, create, expected));
        fake.cartFacts.put('WebStoreId', STORE);
        fake.ready = false;
        refuses('choose a delivery method', request('POST', CREATE_PATH, create, expected));
        fake.ready = true;
        fake.duplicate = true;
        refuses('already has an active link', request('POST', CREATE_PATH, create, expected));
        create.put('ExpiryTime', System.now().addDays(8));
        refuses('expiry', request('POST', CREATE_PATH, create, expected));
        create.put('ExpiryTime', 'invalid');
        refuses('expiry', request('POST', CREATE_PATH, create, expected));
        create.put('CartId', 'bad');
        refuses('record ID', request('POST', CREATE_PATH, create, expected));

        Map<String, Object> disable = new Map<String, Object>{ 'Status' => 'Disabled' };
        fake.linkFacts.put('CartAccountId', null);
        refuses('outside the Pay Now checkout scope', request('PATCH', DISABLE_PATH, disable, null));
        fake.linkFacts.put('CartAccountId', ACCOUNT);
        fake.linkFacts.put('ExpiryTime', System.now().addSeconds(-1));
        refuses('Only an active', request('PATCH', DISABLE_PATH, disable, null));
        System.assertEquals(null, fake.made);
        System.assertEquals(false, fake.disabled);
        System.assertEquals(0, fake.cartTypes.size());
        System.assertEquals(new List<String>{
            'create:' + CART + ':store_method_set',
            'create:' + CART + ':cart_scope',
            'disable:' + LINK + ':link_scope'
        }, fake.denials);
    }

    @IsTest
    static void revokesExistingLinksAfterCreationEligibilityChanges() {
        FakeStore fake = new FakeStore();
        SomServicePayNow.data = fake;
        Map<String, Object> disable = new Map<String, Object>{ 'Status' => 'Disabled' };

        // A removed mapping, the creation switch off, and a disabled merchant all leave no eligible method set.
        fake.eligibleMethodSets.clear();
        refuses('method set', request('POST', CREATE_PATH, fields(), scope()));
        System.assertEquals(204, request('PATCH', DISABLE_PATH, disable, null).get('status'));

        fake.linkFacts.put('Status', 'Active');
        fake.disabled = false;
        fake.eligibleMethodSets.put(STORE, '0WN000000000002');
        refuses('method set', request('POST', CREATE_PATH, fields(), scope()));
        System.assertEquals(204, request('PATCH', DISABLE_PATH, disable, null).get('status'));
        System.assertEquals(true, fake.disabled);
    }

    @IsTest
    static void storeMappingsRequireExplicitEnablement() {
        SOM_Pay_Now_Store__mdt pending = new SOM_Pay_Now_Store__mdt(
            StoreId__c = String.valueOf(OTHER), PaymentMethodSetId__c = String.valueOf(METHOD_SET),
            EnableLinkCreation__c = false
        );
        SOM_Pay_Now_Store__mdt enabled = new SOM_Pay_Now_Store__mdt(
            StoreId__c = String.valueOf(STORE), PaymentMethodSetId__c = String.valueOf(METHOD_SET),
            EnableLinkCreation__c = true
        );

        System.assertEquals(new Map<Id, Id>{ STORE => METHOD_SET },
            SomServicePayNow.enabledMappings(new List<SOM_Pay_Now_Store__mdt>{ pending, enabled }));
    }

    @IsTest
    static void invalidEnabledMappingsDoNotHideValidStores() {
        SOM_Pay_Now_Store__mdt valid = new SOM_Pay_Now_Store__mdt(
            DeveloperName = 'Valid_Store', StoreId__c = String.valueOf(STORE),
            PaymentMethodSetId__c = String.valueOf(METHOD_SET), EnableLinkCreation__c = true
        );
        SOM_Pay_Now_Store__mdt badStore = new SOM_Pay_Now_Store__mdt(
            DeveloperName = 'Malformed_Store', StoreId__c = String.valueOf(OTHER) + ' ',
            PaymentMethodSetId__c = String.valueOf(METHOD_SET), EnableLinkCreation__c = true
        );
        SOM_Pay_Now_Store__mdt badMethod = new SOM_Pay_Now_Store__mdt(
            DeveloperName = 'Malformed_Method', StoreId__c = String.valueOf(OTHER),
            PaymentMethodSetId__c = 'bad-id', EnableLinkCreation__c = true
        );

        System.assertEquals(new Map<Id, Id>{ STORE => METHOD_SET },
            SomServicePayNow.enabledMappings(new List<SOM_Pay_Now_Store__mdt>{ badStore, valid, badMethod }));
    }

    @IsTest
    static void rollsBackCartConversionIfLinkCannotBeWritten() {
        Account fixture = new Account(Name = 'Cart');
        insert fixture;
        FakeStore fake = new FakeStore();
        fake.rollbackFixture = fixture.Id;
        SomServicePayNow.data = fake;

        refuses('Link insert failed', request('POST', CREATE_PATH, fields(), scope()));

        System.assertEquals(new List<String>{ 'Template' }, fake.cartTypes);
        System.assertEquals('Cart', [SELECT Name FROM Account WHERE Id = :fixture.Id].Name);
    }

    @IsTest
    static void acceptsAReusableTemplateAndRefusesOtherCartTypes() {
        FakeStore fake = new FakeStore();
        SomServicePayNow.data = fake;
        fake.cartFacts.put('Type', 'PayNowReadOnly');
        refuses('cannot be used', request('POST', CREATE_PATH, fields(), scope()));
        fake.cartFacts.put('Type', 'Template');
        System.assertEquals(201, request('POST', CREATE_PATH, fields(), scope()).get('status'));
        System.assertEquals(0, fake.cartTypes.size(), 'An existing template does not need to be converted again');
    }

    @IsTest
    static void checksThePersistedSelectedDeliveryMethod() {
        Map<String, Schema.SObjectField> selectedMethod = new Map<String, Schema.SObjectField>{
            'SelectedDeliveryMethodId' => null, 'DeliveryMethodId' => null
        };
        System.assertEquals('SelectedDeliveryMethodId', SomServicePayNow.deliveryMethodField(selectedMethod));
        System.assertEquals('DeliveryMethodId', SomServicePayNow.deliveryMethodField(new Map<String, Schema.SObjectField>{
            'DeliveryMethodId' => null
        }));
    }

    @IsTest
    static void augmentsLinkFactsWithoutChangingTheRecordMap() {
        Schema.SObjectType cartType = Schema.getGlobalDescribe().get('WebCart');
        if (cartType == null) return;
        SObject cart = cartType.newSObject();
        cart.put('WebStoreId', STORE);
        cart.put('AccountId', ACCOUNT);
        Account row = new Account(Name = 'QA');
        Map<String, Object> facts = SomServicePayNow.withCartFacts(row, cart);
        System.assertEquals('QA', facts.get('Name'));
        System.assertEquals(STORE, facts.get('WebStoreId'));
        System.assertEquals(ACCOUNT, facts.get('CartAccountId'));
        System.assertEquals(false, row.getPopulatedFieldsAsMap().containsKey('WebStoreId'));
    }

    @IsTest
    static void readsAreScopedAndEmptyOrgIsSupported() {
        SomServicePayNow.StoreData data = new SomServicePayNow.StoreData();
        System.assertNotEquals(null, data.methodSets());
        if (!Schema.getGlobalDescribe().containsKey('PaymentLink')) return;
        System.assertEquals(null, data.cart(CART));
        System.assertEquals(false, data.checkoutReady(CART, CHECKOUT));
        System.assertEquals(false, data.hasActiveLink(CART));
        System.assertEquals(null, data.link(LINK));
        Account buyer = new Account(Name = 'QA buyer');
        insert buyer;
        System.assertEquals(true, data.business(buyer.Id));
        try {
            data.insertLink(new Map<String, Object>());
            System.assert(false, 'Missing required payment method set');
        } catch (DmlException e) {
            System.assertNotEquals(null, e.getMessage());
        }
        try {
            data.disable(LINK);
            System.assert(false, 'Unknown link cannot be disabled');
        } catch (DmlException e) {
            System.assertNotEquals(null, e.getMessage());
        }
    }
}
