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
// Order actions for OM Service Console (the customer service app) when it runs inside Salesforce. The app domain's session can't
// call the REST API, so the page's write layer (om-actions.js, the same code the app runs elsewhere) sends each REST call it
// would have made here instead, as {method, path, body}. This class makes that one call as the user, with the user's
// permissions: Order Management actions through the typed ConnectApi.OrderSummary methods, and the cart's standard actions
// through Invocable.Action. Change orders (preview-change, submit-change) go through ConnectApi.OrderSummary's
// previewChangeOrderSummary and submitChangeOrderSummary. It refuses any path or action it doesn't list, checks every Id,
// and copies only the fields each call takes. Returns, return orders and fulfillment orders go through the typed ConnectApi.ReturnOrder and
// ConnectApi.FulfillmentOrder methods, and the exchange's cart steps through Invocable.Action. Its only DML is record writes,
// each in fixed shapes and in user mode, for what Order Management has no API for: a reship (a FulfillmentOrder marked as a
// reship, its $0 lines, then Allocated, one per location it ships from, all or nothing); a return order's status (an exchange's, from Pending Exchange to
// Submitted or Canceled; the record page's, never to Pending Exchange or Closed) and note; a return order's expected
// quantities, only down and only before anything is received; a fulfillment order's status, short of the warehouse's steps
// and of a cancel; Mark fulfilled (a fulfillment order set to Fulfilled, with the Shipment it went out in and its items, all or
// nothing); a process exception's status, note and case, or a new case for it; a new customer from Find (a person
// account, or a business account and its contact, all or nothing, with the org's duplicate rules applied as on any save); and
// the Salesforce products a B2C Commerce product has none of (Product2s, all or nothing); and a product's picture
// (Product2.DisplayUrl, only when it has none, only the one Order Management's details show). Its
// queries only check those writes against the records they change (a reship's lines are its order's and within what can be
// reshipped; a return order's status and what has been received; a fulfillment order's status category, and for Mark
// fulfilled its type, lines and ship-to; that a case is the exception's customer's; that a new product's store is a B2C
// Commerce one, and which of its SKUs, by Order Management's details, no Product2 has; that a product has no picture yet, and
// which picture its details show). What has no Apex method (Commerce
// checkout, its card tokenizer, and the cart's priceCart) goes to this org's own Connect REST API through the SOM_Service_Self
// named credential, as the signed-in agent, who authorizes it once in their settings; only those paths, with only the fields
// each takes. Two reads go the same way (CONNECT_READS): the pickup estimate and a fulfillment order's routing explanation.
// Before any of it, a return, cancel or discount is checked against the store's order policies (SomServicePolicy,
// which reads them itself): one a Block policy forbids is refused. Taking a payment (what an order is missing, held on a card)
// is four calls through the typed ConnectApi.Payments and ConnectApi.OrderPaymentSummary methods, each held first to the order
// its `scope` names (SomServicePayment). Answers mirror REST: {status, body}.
@RestResource(urlMapping='/somservice/*')
global with sharing class SomServiceActions {
    static final String REFUSED_PREFIX = 'Refused: ';
    static final String CONTENT_TYPE = 'Content-Type';
    static final String JSON_CONTENT_TYPE = 'application/json';
    static final String ID = '[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?';
    static final Pattern ORDER_ACTION = Pattern.compile('^/commerce/order-management/order-summaries/(' + ID + ')/((?:async-)?actions/[a-z-]+)$');
    static final Pattern STANDARD_ACTION = Pattern.compile('^/actions/standard/(\\w+)$');
    static final Pattern RETURN_ITEMS = Pattern.compile('^/commerce/returns/return-orders/(' + ID + ')/actions/return-items$');
    static final Pattern FO_CANCEL = Pattern.compile('^/commerce/fulfillment/fulfillment-orders/(' + ID + ')/actions/cancel-item$');
    static final Pattern RECORD_PATCH = Pattern.compile('^/sobjects/(ReturnOrder|FulfillmentOrder|ProcessException|Product2)/(' + ID + ')$');
    static final Pattern CASE_URL = Pattern.compile('^/services/data/v\\d{2,3}\\.\\d/sobjects/Case$');
    static final Pattern EXCEPTION_URL = Pattern.compile('^/services/data/v\\d{2,3}\\.\\d/sobjects/ProcessException/(' + ID + ')$');
    static final Pattern RETURN_LINE_URL = Pattern.compile('^/services/data/v\\d{2,3}\\.\\d/sobjects/ReturnOrderLineItem/(' + ID + ')$');
    // A status as om-actions.js sends one (STATUS_RE), and the ones the record pages never set (WAREHOUSE_STATUS, RETURN_NOT_SET).
    @TestVisible static final Pattern STATUS_RE = Pattern.compile('^[A-Za-z][\\w .\'()/-]{0,39}$');
    @TestVisible static final Pattern WAREHOUSE_STATUS = Pattern.compile('(?i).*(fulfil|clos|cancel|reject|ship|deliver|invoic).*');
    static final Set<String> RETURN_NOT_SET = new Set<String>{ 'pending exchange', 'closed' };
    @TestVisible static final Set<String> CASE_FIELDS = new Set<String>{ 'Subject', 'Description', 'Priority', 'AccountId' };
    static final Integer NOTE_MAX = 32000;
    static final Pattern SOBJECT_URL = Pattern.compile('^/services/data/v\\d{2,3}\\.\\d/sobjects/(FulfillmentOrder|FulfillmentOrderLineItem)(/@\\{fo(?:_\\d{1,3})?\\.id\\})?$');
    static final Pattern CUSTOMER_URL = Pattern.compile('^/services/data/v\\d{2,3}\\.\\d/sobjects/(Account|Contact)$');
    static final Set<String> PERSON_FIELDS = new Set<String>{ 'RecordTypeId', 'FirstName', 'LastName', 'PersonEmail', 'Phone', 'BillingStreet', 'BillingCity', 'BillingState', 'BillingPostalCode', 'BillingCountry' };
    static final Set<String> BUSINESS_FIELDS = new Set<String>{ 'RecordTypeId', 'Name', 'Phone', 'BillingStreet', 'BillingCity', 'BillingState', 'BillingPostalCode', 'BillingCountry' };
    static final Set<String> CONTACT_FIELDS = new Set<String>{ 'AccountId', 'FirstName', 'LastName', 'Email', 'Phone' };
    static final String DUP_HEADER = 'Sforce-Duplicate-Rule-Header', NOT_CUSTOMER = 'Refused: not the new customer this app sends';
    // New products for a B2C Commerce product Salesforce has none for (product.create in om-actions.js): Product2 only, with
    // only these fields, held to Order Management's details for the SKU the request's scope names.
    static final Pattern PRODUCT_URL = Pattern.compile('^/services/data/v\\d{2,3}\\.\\d/sobjects/Product2$');
    @TestVisible static final Set<String> PRODUCT_FIELDS = new Set<String>{ 'Name', 'Description', 'StockKeepingUnit', 'ProductCode', 'IsActive' };
    @TestVisible static final Pattern SKU_RE = Pattern.compile('^[^/?\\s]{1,80}$');
    @TestVisible static final Integer PRODUCTS_MAX = 100;
    static final String NOT_PRODUCTS = 'Refused: not the products this app makes', NOT_MISSING = 'Refused: not the products B2C Commerce sells that Salesforce has none for';
    static final String NBSP = String.fromCharArray(new List<Integer>{ 160 });
    // A product's picture (product.image in om-actions.js): DisplayUrl only, an https address of at most PICTURE_MAX characters.
    @TestVisible static final Pattern PICTURE_URL = Pattern.compile('(?i)^https://[^\\s"\'<>]+$');
    @TestVisible static final Integer PICTURE_MAX = 1000;
    static final String NOT_PICTURE = 'Refused: not the picture Order Management shows for this product';
    @TestVisible static final Set<String> ORDER_ACTIONS = new Set<String>{
        'actions/preview-cancel', 'actions/submit-cancel', 'actions/preview-return', 'actions/submit-return', 'actions/adjust-item-preview', 'actions/adjust-item-submit',
        'actions/create-credit-memo', 'actions/ensure-payment-credit', 'async-actions/ensure-refunds-async', 'async-actions/ensure-funds-async', 'actions/preview-change', 'actions/submit-change' };
    // A change order's parts, as om-actions.js changeInput() builds them: each part's record, its type, and the fields an Update
    // and a New take. A new line names a new delivery group by its reference, as "@{grp1}". A bundle added in Edit ties each new
    // part to the new bundle line with a New link (never an Update), naming both lines by their references, as "@{new1}". A New
    // tax or discount line may go on a line the same change order adds (the store's tax on a product Edit or Swap adds, a swap's
    // replacement's discounts), named the same way (NEW_LINE_REF).
    @TestVisible static final Map<String, List<Object>> CHANGE_PARTS = new Map<String, List<Object>>{
        'orderItemSummaries' => new List<Object>{ 'orderItemSummary', 'OrderItemSummary', new Set<String>{ 'Id', 'Quantity', 'UnitPrice', 'TotalLineAmount' },
            new Set<String>{ 'Name', 'Product2Id', 'OrderDeliveryGroupSummaryId', 'Quantity', 'UnitPrice', 'ListPrice', 'TotalLineAmount', 'Type', 'TypeCode' } },
        'orderDeliveryGroupSummaries' => new List<Object>{ 'orderDeliveryGroupSummary', 'OrderDeliveryGroupSummary',
            new Set<String>{ 'Id', 'DeliverToName', 'DeliverToStreet', 'DeliverToCity', 'DeliverToState', 'DeliverToPostalCode', 'DeliverToCountry', 'OrderDeliveryMethodId' },
            new Set<String>{ 'DeliverToName', 'DeliverToStreet', 'DeliverToCity', 'DeliverToState', 'DeliverToPostalCode', 'DeliverToCountry', 'OrderDeliveryMethodId' } },
        'orderItemTaxLineItemSummaries' => new List<Object>{ 'orderItemTaxLineItemSummary', 'OrderItemTaxLineItemSummary', new Set<String>{ 'Id', 'Amount', 'Rate' },
            new Set<String>{ 'OrderItemSummaryId', 'Name', 'Type', 'Rate', 'Amount', 'TaxEffectiveDate' } },
        'orderItemAdjustmentLineSummaries' => new List<Object>{ 'orderItemAdjustmentLineSummary', 'OrderItemAdjustmentLineSummary', new Set<String>{ 'Id', 'Amount' },
            new Set<String>{ 'OrderItemSummaryId', 'Name', 'Amount', 'Description' } },
        'orderItemSummaryRelationships' => new List<Object>{ 'orderItemSummaryRelationship', 'OrderItemSummaryRelationship', new Set<String>(),
            new Set<String>{ 'MainOrderItemSummaryId', 'AssociatedOrderItemSummaryId', 'MainOrderSummaryId', 'MainOrderItemSummaryRole', 'AssociatedOrderItemSummaryRole',
                'AssociatedOrderItemSumPricing', 'AssociatedQuanScaleMethod', 'ProductRelatedComponentId', 'ProductRelationshipTypeId' } } };
    static final Set<String> CHANGE_ID_FIELDS = new Set<String>{ 'Id', 'Product2Id', 'OrderItemSummaryId', 'OrderDeliveryMethodId', 'MainOrderSummaryId', 'ProductRelatedComponentId', 'ProductRelationshipTypeId' };
    static final Set<String> LINK_ENDS = new Set<String>{ 'MainOrderItemSummaryId', 'AssociatedOrderItemSummaryId' };
    @TestVisible static final Set<String> NEW_LINE_REF = new Set<String>{ 'OrderItemSummaryId' };
    static final Pattern CHANGE_REF = Pattern.compile('^[a-z]{2,8}\\d{1,3}$'), NEW_GROUP = Pattern.compile('^@\\{grp\\d{1,3}\\}$'), NEW_LINE = Pattern.compile('^@\\{new\\d{1,3}\\}$');
    @TestVisible static final Set<String> RESHIP_FIELDS = new Set<String>{ 'AccountId', 'OrderSummaryId', 'DeliveryMethodId', 'FulfilledFromLocationId', 'Type', 'Status', 'IsReship',
        'FulfilledToName', 'FulfilledToStreet', 'FulfilledToCity', 'FulfilledToState', 'FulfilledToPostalCode', 'FulfilledToCountry', 'FulfilledToEmailAddress', 'FulfilledToPhone' };
    @TestVisible static final Set<String> RESHIP_LINE_FIELDS = new Set<String>{ 'FulfillmentOrderId', 'OrderItemSummaryId', 'OriginalQuantity', 'Quantity', 'TotalLineAmount', 'Type', 'TypeCode' };
    // Mark fulfilled: the fulfillment order (read, then set to Fulfilled), its shipment and the shipment's items. The fields a
    // shipment takes from the fulfillment order (named "@{fo.<field>}" in the request; copied here from the record itself), and
    // the ones the agent types.
    static final Pattern FULFIL_URL = Pattern.compile('^/services/data/v\\d{2,3}\\.\\d/sobjects/FulfillmentOrder/(' + ID + ')(\\?fields=[A-Za-z,]+)?$');
    static final Pattern SHIPMENT_URL = Pattern.compile('^/services/data/v\\d{2,3}\\.\\d/sobjects/(Shipment|ShipmentItem)$');
    @TestVisible static final String FULFILLED = 'Fulfilled';
    @TestVisible static final Map<String, String> SHIPMENT_COPY = new Map<String, String>{ 'OrderSummaryId' => 'OrderSummaryId', 'SourceLocationId' => 'FulfilledFromLocationId',
        'DeliveryMethodId' => 'DeliveryMethodId', 'ShipToName' => 'FulfilledToName', 'ShipToStreet' => 'FulfilledToStreet', 'ShipToCity' => 'FulfilledToCity', 'ShipToState' => 'FulfilledToState',
        'ShipToPostalCode' => 'FulfilledToPostalCode', 'ShipToCountry' => 'FulfilledToCountry' };
    @TestVisible static final Set<String> SHIPMENT_FIELDS = new Set<String>{ 'FulfillmentOrderId', 'Status', 'TrackingNumber', 'Provider', 'TrackingUrl', 'ExpectedDeliveryDate',
        'OrderSummaryId', 'SourceLocationId', 'DeliveryMethodId', 'ShipToName', 'ShipToStreet', 'ShipToCity', 'ShipToState', 'ShipToPostalCode', 'ShipToCountry' };
    @TestVisible static final Set<String> SHIPMENT_ITEM_FIELDS = new Set<String>{ 'ShipmentId', 'FulfillmentOrderLineItemId', 'OrderItemSummaryId', 'Product2Id', 'Quantity' };
    @TestVisible static final Pattern TRACKING_URL = Pattern.compile('(?i)^(?=[\\x21-\\x7e]{1,240}$)https:\\/\\/(?:(?:www\\.)?(?:ups|fedex|usps)\\.com|tools\\.usps\\.com)(?:[/?#][^\\s<>"\\\\]*)?$');
    @TestVisible static final Pattern DELIVERY_DAY = Pattern.compile('^\\d{4}-\\d{2}-\\d{2}T12:00:00\\.000Z$');
    // Each cart action with the inputs it may take; anything else in an input is refused.
    @TestVisible static final Map<String, Set<String>> CART_ACTIONS = new Map<String, Set<String>>{
        'registerGuestBuyer' => new Set<String>{ 'webstoreId', 'accountId' },
        'createCart' => new Set<String>{ 'webStoreId', 'cartInput' },
        'addCartItem' => new Set<String>{ 'webStoreId', 'effectiveAccountId', 'cartStateOrId', 'cartItemInput' },
        'updateCartItem' => new Set<String>{ 'webStoreId', 'effectiveAccountId', 'cartStateOrId', 'cartItemId', 'cartItemInput' },
        'deleteCart' => new Set<String>{ 'webStoreId', 'effectiveAccountId', 'cartStateOrId' },
        'orderToCartAction' => new Set<String>{ 'orderSummaryID' },
        'priceCart' => new Set<String>{ 'cartId' },
        // Exchanges with RMA: hold the replacements' stock, then the exchange order's preview and submit.
        'createInvRsvForCart' => new Set<String>{ 'webStoreId', 'activeCartOrId', 'effectiveAccountId', 'cartInventoryReservationInputRepresentation' },
        'deleteInvRsvForCart' => new Set<String>{ 'webStoreId', 'activeCartOrId', 'effectiveAccountId' },
        'previewCartToExchangeOrder' => new Set<String>{ 'previewCartToExchangeOrderInput' },
        'submitCartToExchangeOrder' => new Set<String>{ 'submitCartToExchangeOrderInput' } };
    // ---------- through the named credential: what has no Apex method ----------
    // [method, path, the body's fields]. The paths are the gate's (om-actions.js ALLOWED); card details go to the store's
    // tokenizer and are never logged or kept here.
    static final String WEBSTORE_PATH = '/commerce/webstores/' + ID, ACCOUNT_QUERY = '\\?effectiveAccountId=' + ID;
    static final String SCOPED_WEBSTORE = '^/commerce/webstores/(' + ID + ')';
    static final String SCOPED_ACCOUNT = '\\?effectiveAccountId=(' + ID + ')$';
    static final Pattern CURRENT_CART = Pattern.compile(SCOPED_WEBSTORE + '/carts/current' + SCOPED_ACCOUNT);
    static final Pattern CHECKOUT_MUTATION = Pattern.compile(SCOPED_WEBSTORE + '/checkouts(?:/(' + ID + ')(?:/(payments|orders))?)?' + SCOPED_ACCOUNT);
    static final Pattern CHECKOUT_TOKEN = Pattern.compile(SCOPED_WEBSTORE + '/payments/token' + SCOPED_ACCOUNT);
    @TestVisible static final List<List<Object>> CONNECT = new List<List<Object>>{
        new List<Object>{ 'POST', Pattern.compile('^' + WEBSTORE_PATH + '/checkouts' + ACCOUNT_QUERY + '$'), new Set<String>{ 'cartId' } },
        new List<Object>{ 'GET', Pattern.compile('^' + WEBSTORE_PATH + '/carts/current' + ACCOUNT_QUERY + '$'), new Set<String>() },
        new List<Object>{ 'GET', Pattern.compile('^' + WEBSTORE_PATH + '/checkouts/' + ID + ACCOUNT_QUERY + '$'), new Set<String>() },
        new List<Object>{ 'PATCH', Pattern.compile('^' + WEBSTORE_PATH + '/checkouts/' + ID + ACCOUNT_QUERY + '$'), new Set<String>{ 'deliveryAddress', 'deliveryMethodId', 'contactInfo' } },
        new List<Object>{ 'POST', Pattern.compile('^' + WEBSTORE_PATH + '/checkouts/' + ID + '/payments' + ACCOUNT_QUERY + '$'), new Set<String>{ 'paymentToken', 'requestType', 'billingAddress' } },
        new List<Object>{ 'POST', Pattern.compile('^' + WEBSTORE_PATH + '/checkouts/' + ID + '/orders' + ACCOUNT_QUERY + '$'), new Set<String>() },
        new List<Object>{ 'POST', Pattern.compile('^' + WEBSTORE_PATH + '/payments/token' + ACCOUNT_QUERY + '$'), new Set<String>{ 'cardPaymentMethod' } } };
    // Reads with no Apex method, the same way: each changes nothing (om-http.js READ_ONLY_POST_RE, or a GET). The pickup
    // estimate, whose address and products take only their own fields: a postal code and country, never a street or
    // coordinates. And why a fulfillment order (0a3) went where it did, its routing explanation, which core serves over
    // Connect REST only: a GET with no body.
    @TestVisible static final List<List<Object>> CONNECT_READS = new List<List<Object>>{
        new List<Object>{ 'POST', Pattern.compile('^/commerce/delivery/estimation-setup/[\\w.%-]{1,240}/estimate/bopis$'), new Set<String>{ 'products', 'address', 'unit', 'radius', 'maxReturnedLocations' },
            new Map<String, Set<String>>{ 'products' => new Set<String>{ 'stockKeepingUnit', 'quantity' }, 'address' => new Set<String>{ 'countryCode', 'postalCode' } } },
        new List<Object>{ 'GET', Pattern.compile('^/commerce/fulfillment/fulfillment-orders/(?=0a3)' + ID + '/routing-explanation$'), new Set<String>() } };
    // ---------- Take the payment (om-actions-payments.js) ----------
    // Each payment call with the only body fields it takes, and each of its objects' ('<call>.<field>'). Every one names the
    // order it's for in the request's scope, and SomServicePayment holds it to that order.
    static final Pattern PAY_RELEASE = Pattern.compile('^/commerce/payments/authorizations/(' + ID + ')/reversals$');
    @TestVisible static final Map<String, Set<String>> PAYMENT_CALLS = new Map<String, Set<String>>{
        '/commerce/payments/payment-methods' => new Set<String>{ 'paymentGatewayId', 'cardPaymentMethod', 'address' },
        '/commerce/payments/payment-methods.cardPaymentMethod' => new Set<String>{ 'cardHolderName', 'cardNumber', 'cvv', 'expiryMonth', 'expiryYear', 'accountId' },
        '/commerce/payments/payment-methods.address' => new Set<String>{ 'street', 'city', 'state', 'postalCode', 'country' },
        '/commerce/payments/authorizations' => new Set<String>{ 'amount', 'currencyIsoCode', 'accountId', 'effectiveDate', 'paymentGatewayId', 'paymentMethod', 'idempotencyKey' },
        '/commerce/payments/authorizations.paymentMethod' => new Set<String>{ 'id' },
        '/commerce/payments/authorizations/{id}/reversals' => new Set<String>{ 'amount', 'accountId', 'effectiveDate', 'idempotencyKey' },
        '/commerce/order-management/order-payment-summaries' => new Set<String>{ 'orderSummaryId', 'paymentAuthorizationId' } };
    // An exchange's payment (submitCartToExchangeOrder's paymentInfoList), as the org's Exchanges with RMA flow passes it.
    @TestVisible static final Set<String> PAYMENT_INFO = new Set<String>{ 'paymentAuthorizationId', 'paymentMethodId', 'lastPaymentGatewayLogId' };
    static final String SELF = 'callout:SOM_Service_Self/services/data/v68.0';
    @TestVisible static final String AUTHORIZE = 'Allow OM Service Console to work as you first: in Salesforce, open your settings, then External Credentials, '
        + 'and choose Allow Access for OM Service Console API access. Or open this in the full app.';
    static final Set<String> ADJUSTMENT_TYPES = new Set<String>{ 'AmountWithTax', 'AmountWithoutTax', 'Percentage' };
    static final String BAD_LINE_AMOUNT = 'The line amount must equal the quantity times the unit price';
    @TestVisible static final Integer MAX_INPUTS = 100;

    private static final Pattern PAY_NOW_ACTIVE = Pattern.compile('^paynow/active/(' + ID + ')$');

    @HttpGet
    global static void get() {
        RestResponse res = RestContext.response;
        res.addHeader(CONTENT_TYPE, JSON_CONTENT_TYPE);
        res.addHeader('Cache-Control', 'no-store');
        Matcher active = PAY_NOW_ACTIVE.matcher(RestContext.request.requestURI.substringAfter('/somservice/'));
        if (!active.matches()) {
            res.statusCode = 404;
            return;
        }
        try {
            Boolean state = SomServicePayNow.scopedActiveLink(active.group(1));
            if (state == null) {
                rejectLinkState(res, 403);
                return;
            }
            res.statusCode = 200;
            res.responseBody = Blob.valueOf(JSON.serialize(new Map<String, Object>{ 'active' => state }));
        } catch (Exception e) {
            rejectLinkState(res, 500);
        }
    }

    private static void rejectLinkState(RestResponse res, Integer status) {
        res.statusCode = status;
        res.responseBody = Blob.valueOf(JSON.serialize(errors('PAY_NOW_STATE_UNAVAILABLE', 'Could not verify the cart’s Pay Now link state.')));
    }

    @HttpPost
    global static void call() {
        RestResponse res = RestContext.response;
        res.addHeader(CONTENT_TYPE, JSON_CONTENT_TYPE);
        Map<String, Object> req = readEnvelope();
        if (req == null) {
            reply(res, 400, errors('BAD_REQUEST', 'Send {method: "POST" or "PATCH", path, body} for a call this app makes'));
            return;
        }
        String method = (String) req.get('method'), path = (String) req.get('path');
        Map<String, Object> body = req.get('body') instanceof Map<String, Object> ? (Map<String, Object>) req.get('body') : new Map<String, Object>();
        Map<String, Object> scope = req.get('scope') instanceof Map<String, Object> ? (Map<String, Object>) req.get('scope') : null;
        if (!dispatchConnectOrRead(res, method, path, body, scope)) dispatchWrite(res, method, path, body, scope);
    }

    private static Map<String, Object> readEnvelope() {
        Map<String, Object> req;
        try {
            req = (Map<String, Object>) JSON.deserializeUntyped(RestContext.request.requestBody.toString());
        } catch (Exception e) {
            return null;
        }
        if (req == null || !(req.get('path') instanceof String)) return null;
        Object method = req.get('method');
        return method == 'POST' || method == 'PATCH' || method == 'GET' ? req : null;
    }

    private static Boolean dispatchConnectOrRead(RestResponse res, String method, String path,
            Map<String, Object> body, Map<String, Object> scope) {
        if (method == 'GET' && path == '/paynow/stores') {
            replyPayNowStores(res);
            return true;
        }
        Set<String> fields = connectFieldsFor(method, path);
        if (fields != null) {
            replyConnect(res, method, path, body, scope, fields);
            return true;
        }
        if (method != 'GET') return false;
        if (path == '/self-check') replySelfCheck(res);
        else refuseCall(res);
        return true;
    }

    private static void replyPayNowStores(RestResponse res) {
        try {
            reply(res, 200, SomServicePayNow.stores());
        } catch (Exception e) {
            System.debug(LoggingLevel.WARN, JSON.serialize(new Map<String, Object>{
                'event' => 'som.paynow.discovery', 'status' => 500, 'exceptionType' => e.getTypeName(),
                'requestId' => System.Request.getCurrent()?.getRequestId()
            }));
            reply(res, 500, errors('PAY_NOW_DISCOVERY_FAILED', 'Pay Now store discovery is unavailable.'));
        }
    }

    private static void replyConnect(RestResponse res, String method, String path,
            Map<String, Object> body, Map<String, Object> scope, Set<String> fields) {
        try {
            Map<String, Object> forwarded = only(only(body, fields), nestedFor(method, path));
            Matcher current = CURRENT_CART.matcher(path);
            if (method == 'GET' && current.matches()) {
                reply(res, 200, typed(ConnectApi.CommerceCart.getCartSummary(current.group(1), current.group(2), 'current')));
                return;
            }
            guardCheckoutMutation(method, path, forwarded, scope);
            HttpResponse r = self(method, path, forwarded);
            String text = r.getBody();
            // 401 here is the named credential's token, which Salesforce couldn't refresh: the agent allows access again.
            if (r.getStatusCode() == 401) reply(res, 403, errors('NEEDS_AUTHORIZATION', AUTHORIZE));
            else reply(res, r.getStatusCode(), String.isBlank(text) ? null : JSON.deserializeUntyped(text));
        } catch (BadInputException e) {
            reply(res, 400, errors('BAD_REQUEST', e.getMessage()));
        } catch (SomServicePayNow.PayNowException e) {
            reply(res, 422, errors('PAY_NOW_REFUSED', e.getMessage()));
        } catch (Exception e) {
            Boolean needsAuthorization = notAuthorized(e);
            reply(res, needsAuthorization ? 403 : 400, errors(needsAuthorization ? 'NEEDS_AUTHORIZATION' : 'ACTION_FAILED',
                needsAuthorization ? AUTHORIZE : e.getMessage()));
        }
    }

    private static void replySelfCheck(RestResponse res) {
        // Whether this agent has authorized the named credential: one read of the API's version root through it.
        try {
            HttpResponse r = self('GET', '', null);
            reply(res, 200, new Map<String, Object>{ 'authorized' => r.getStatusCode() < 300 });
        } catch (Exception e) {
            reply(res, 200, new Map<String, Object>{ 'authorized' => false, 'reason' => notAuthorized(e) ? 'not authorized' : e.getMessage() });
        }
    }

    private static void dispatchWrite(RestResponse res, String method, String path,
            Map<String, Object> body, Map<String, Object> scope) {
        try {
            if (method == 'POST') {
                // Apply the store's return, cancel and adjustment policies before dispatch.
                SomServicePolicy.check(path, body, scope);
                dispatchPost(res, path, body, scope);
            } else {
                dispatchPatch(res, path, body, scope);
            }
        } catch (SomServicePolicy.PolicyException e) {
            reply(res, 422, errors('POLICY_REFUSED', e.getMessage()));
        } catch (SomServicePayNow.PayNowException e) {
            reply(res, 422, errors('PAY_NOW_REFUSED', e.getMessage()));
        } catch (SomServicePayment.PaymentException e) {
            reply(res, 422, errors('PAYMENT_REFUSED', e.getMessage()));
        } catch (StatusConflictException e) {
            reply(res, 409, errors('FULFILLMENT_STATUS_CHANGED', e.getMessage()));
        } catch (BadInputException e) {
            reply(res, 400, errors('BAD_REQUEST', e.getMessage()));
        } catch (Exception e) {
            // Order Management's own validation errors (ConnectApiException and friends) reach the agent as they are.
            reply(res, 400, errors('ACTION_FAILED', e.getMessage()));
        }
    }

    private static void dispatchPost(RestResponse res, String path, Map<String, Object> body, Map<String, Object> scope) {
        if (path == '/sobjects/PaymentLink' && body.containsKey('PaymentMethodSetId')) {
            reply(res, 201, SomServicePayNow.createLink(body, scope));
            return;
        }
        String paymentKey = payKey(path);
        if (paymentKey != null) {
            reply(res, 200, typed(payment(path, paymentKey, body, scope)));
            return;
        }
        Matcher order = ORDER_ACTION.matcher(path);
        if (order.matches() && ORDER_ACTIONS.contains(order.group(2))) {
            reply(res, 200, typed(orderAction(order.group(1), order.group(2), body)));
            return;
        }
        Matcher standard = STANDARD_ACTION.matcher(path);
        if (standard.matches() && CART_ACTIONS.containsKey(standard.group(1))) {
            reply(res, 200, cartAction(standard.group(1), body.get('inputs'), scope));
            return;
        }
        if (dispatchReturnOrFulfillment(res, path, body)) return;
        if (path == '/composite') {
            reply(res, 200, compositeResult(body, scope));
            return;
        }
        refuseCall(res);
    }

    private static Boolean dispatchReturnOrFulfillment(RestResponse res, String path, Map<String, Object> body) {
        if (path == '/commerce/returns/return-orders') {
            reply(res, 200, typed(ConnectApi.ReturnOrder.createReturnOrder(returnOrderInput(body))));
            return true;
        }
        Matcher returned = RETURN_ITEMS.matcher(path);
        if (returned.matches()) {
            ConnectApi.ReturnItemsInputRepresentation input = returnItemsInput(body);
            SomServicePolicy.checkReturnReceipt((Id) returned.group(1), input);
            reply(res, 200, typed(ConnectApi.ReturnOrder.returnItems(returned.group(1), input)));
            return true;
        }
        if (path == '/commerce/fulfillment/fulfillment-orders') {
            reply(res, 200, typed(ConnectApi.FulfillmentOrder.createFulfillmentOrders(fulfillmentOrderInput(body))));
            return true;
        }
        Matcher cancel = FO_CANCEL.matcher(path);
        if (cancel.matches()) {
            ConnectApi.FulfillmentOrderLineItemsToCancelInputRepresentation input = cancelLinesInput(body);
            SomServicePolicy.checkWarehouseRelease((Id) cancel.group(1), input);
            reply(res, 200, typed(ConnectApi.FulfillmentOrder.cancelFulfillmentOrderLineItems(cancel.group(1), input)));
            return true;
        }
        return false;
    }

    private static Object compositeResult(Map<String, Object> body, Map<String, Object> scope) {
        String first = firstUrl(body);
        if (CUSTOMER_URL.matcher(first).matches()) return customer(body);
        if (CASE_URL.matcher(first).matches()) return exceptionCase(body);
        if (RETURN_LINE_URL.matcher(first).matches()) return expectedBack(body);
        return FULFIL_URL.matcher(first).matches() ? fulfil(body)
            : PRODUCT_URL.matcher(first).matches() ? products(body, scope) : reship(body);
    }

    private static void dispatchPatch(RestResponse res, String path, Map<String, Object> body, Map<String, Object> scope) {
        if (SomServicePayNow.DISABLE_PATH.matcher(path).matches()) {
            SomServicePayNow.disableLink(path.substringAfterLast('/'), body);
            reply(res, 204, null);
            return;
        }
        Matcher rp = RECORD_PATCH.matcher(path);
        if (!rp.matches()) {
            refuseCall(res);
            return;
        }
        if (rp.group(1) == 'ReturnOrder') returnOrderStatus(rp.group(2), body);
        else if (rp.group(1) == 'FulfillmentOrder') fulfillmentOrderStatus(rp.group(2), body, scope);
        else if (rp.group(1) == 'Product2') productPicture(rp.group(2), body, scope);
        else exceptionUpdate(rp.group(2), body, null);
        reply(res, 204, null);
    }

    private static void refuseCall(RestResponse res) {
        reply(res, 400, errors('REFUSED', REFUSED_PREFIX + 'not a call this app makes'));
    }

    @TestVisible static void guardCheckoutMutation(String method, String path, Map<String, Object> body, Map<String, Object> approval) {
        if (method == 'GET') return;
        Matcher checkout = CHECKOUT_MUTATION.matcher(path);
        if (checkout.matches()) {
            if (checkout.group(2) == null) {
                SomServicePayNow.requireEditableCart((String) body.get('cartId'), checkout.group(1), checkout.group(4));
            } else {
                SomServicePayNow.requireEditableCheckout(checkout.group(2), checkout.group(1), checkout.group(4), checkout.group(3) != null, approval);
            }
            return;
        }
        Matcher token = CHECKOUT_TOKEN.matcher(path);
        if (token.matches()) {
            SomServicePayNow.requireEditableCheckout(approval == null ? null : (String) approval.get('checkout'), token.group(1), token.group(2), true, approval);
        }
    }

    // ---------- Order Management ----------
    @TestVisible
    static Object orderAction(String orderSummaryId, String action, Map<String, Object> body) {
        switch on action {
            when 'actions/preview-cancel' { return ConnectApi.OrderSummary.previewCancel(orderSummaryId, changeInput(body)); }
            when 'actions/submit-cancel' { return ConnectApi.OrderSummary.submitCancel(orderSummaryId, changeInput(body)); }
            when 'actions/preview-return' { return ConnectApi.OrderSummary.previewReturn(orderSummaryId, changeInput(body)); }
            when 'actions/submit-return' { return ConnectApi.OrderSummary.submitReturn(orderSummaryId, changeInput(body)); }
            when 'actions/adjust-item-preview' { return ConnectApi.OrderSummary.adjustPreview(orderSummaryId, adjustInput(body)); }
            when 'actions/adjust-item-submit' { return ConnectApi.OrderSummary.adjustSubmit(orderSummaryId, adjustInput(body)); }
            when 'actions/preview-change' { return ConnectApi.OrderSummary.previewChangeOrderSummary(orderSummaryId, changeOrderInput(body, orderSummaryId)); }
            when 'actions/submit-change' { return ConnectApi.OrderSummary.submitChangeOrderSummary(orderSummaryId, changeOrderInput(body, orderSummaryId)); }
            when 'actions/create-credit-memo' {
                ConnectApi.CreateCreditMemoInputRepresentation c = new ConnectApi.CreateCreditMemoInputRepresentation();
                c.changeOrderIds = new List<String>();
                for (Object x : items(body.get('changeOrderIds'))) c.changeOrderIds.add(anId(x, 'change order'));
                return ConnectApi.OrderSummary.createCreditMemo(orderSummaryId, c);
            }
            when 'async-actions/ensure-funds-async' { // an invoice's balance, captured against the order's payments
                ConnectApi.EnsureFundsAsyncInputRepresentation f = new ConnectApi.EnsureFundsAsyncInputRepresentation();
                if (body.keySet() != new Set<String>{ 'invoiceId' }) throw new BadInputException('Refused: Ensure Funds takes an invoice only');
                f.invoiceId = anId(body.get('invoiceId'), 'invoice');
                return ConnectApi.OrderSummary.ensureFundsAsync(orderSummaryId, f);
            }
            when 'actions/ensure-payment-credit' { // answers nothing in Apex, as the REST call answers with no body
                ConnectApi.EnsurePaymentCredit.ensurePaymentCredit(orderSummaryId, ensurePaymentCreditInput(body));
                return new Map<String, Object>{ 'success' => true };
            }
            when else { // async-actions/ensure-refunds-async
                return ConnectApi.OrderSummary.ensureRefundsAsync(orderSummaryId, ensureRefundsInput(body));
            }
        }
    }

    // ---------- Take the payment ----------
    // A path's entry in PAYMENT_CALLS, or null when it isn't a payment call.
    @TestVisible
    static String payKey(String path) {
        if (PAY_RELEASE.matcher(path).matches()) return '/commerce/payments/authorizations/{id}/reversals';
        return !path.contains('.') && PAYMENT_CALLS.containsKey(path) ? path : null;
    }
    // A payment call through its typed method, with only its fields, once SomServicePayment has held it to its order. A card's
    // details pass through to the gateway's tokenizer; nothing here keeps or logs them.
    @TestVisible
    static Object payment(String path, String key, Map<String, Object> body, Map<String, Object> scope) {
        only(body, PAYMENT_CALLS.get(key));
        Matcher rel = PAY_RELEASE.matcher(path);
        Boolean summary = key == '/commerce/order-management/order-payment-summaries';
        String authorizationId = rel.matches() ? rel.group(1) : summary ? anId(body.get('paymentAuthorizationId'), 'payment authorization') : null;
        String holdScope = SomServicePayment.check(key, authorizationId, body, scope);
        if (key == '/commerce/payments/payment-methods') {
            Map<String, Object> c = only(asMap(body.get('cardPaymentMethod')), PAYMENT_CALLS.get(key + '.cardPaymentMethod'));
            Map<String, Object> a = only(asMap(body.get('address')), PAYMENT_CALLS.get(key + '.address'));
            ConnectApi.PaymentMethodTokenizationRequest t = new ConnectApi.PaymentMethodTokenizationRequest();
            t.paymentGatewayId = anId(body.get('paymentGatewayId'), 'payment gateway');
            t.cardPaymentMethod = new ConnectApi.CardPaymentMethodRequest();
            t.cardPaymentMethod.cardHolderName = text(c.get('cardHolderName'));
            t.cardPaymentMethod.cardNumber = text(c.get('cardNumber'));
            t.cardPaymentMethod.cvv = text(c.get('cvv'));
            t.cardPaymentMethod.expiryMonth = count(c.get('expiryMonth'), 1);
            t.cardPaymentMethod.expiryYear = count(c.get('expiryYear'), 2000);
            t.cardPaymentMethod.accountId = anId(c.get('accountId'), 'account');
            t.address = new ConnectApi.AddressRequest();
            t.address.street = text(a.get('street'));
            t.address.city = text(a.get('city'));
            t.address.state = optional(a.get('state'));
            t.address.postalCode = optional(a.get('postalCode'));
            t.address.country = text(a.get('country'));
            return ConnectApi.Payments.tokenizePaymentMethod(t);
        }
        if (key == '/commerce/payments/authorizations') {
            ConnectApi.AuthorizationRequest r = new ConnectApi.AuthorizationRequest();
            r.amount = amount(body.get('amount'));
            r.currencyIsoCode = text(body.get('currencyIsoCode'));
            r.comments = holdScope;
            r.accountId = anId(body.get('accountId'), 'account');
            r.effectiveDate = Datetime.now();
            r.paymentGatewayId = anId(body.get('paymentGatewayId'), 'payment gateway');
            r.paymentMethod = new ConnectApi.AuthApiPaymentMethodRequest();
            r.paymentMethod.id = anId(only(asMap(body.get('paymentMethod')), PAYMENT_CALLS.get(key + '.paymentMethod')).get('id'), 'payment method');
            r.idempotencyKey = text(body.get('idempotencyKey'));
            return ConnectApi.Payments.authorize(r);
        }
        if (rel.matches()) {
            ConnectApi.AuthorizationReversalRequest r = new ConnectApi.AuthorizationReversalRequest();
            r.amount = amount(body.get('amount'));
            r.accountId = anId(body.get('accountId'), 'account');
            r.effectiveDate = Datetime.now();
            r.idempotencyKey = text(body.get('idempotencyKey'));
            return ConnectApi.Payments.reverseAuthorization(r, authorizationId);
        }
        ConnectApi.CreateOrderPaymentSummaryInputRepresentation s = new ConnectApi.CreateOrderPaymentSummaryInputRepresentation();
        s.orderSummaryId = anId(body.get('orderSummaryId'), 'order');
        s.paymentAuthorizationId = authorizationId;
        return ConnectApi.OrderPaymentSummary.createOrderPaymentSummary(s);
    }

    // A credit memo's amount, paid back as credit on the order's payments: only the fields the app sends.
    @TestVisible
    static ConnectApi.EnsurePaymentCreditInputRepresentation ensurePaymentCreditInput(Map<String, Object> body) {
        ConnectApi.EnsurePaymentCreditInputRepresentation p = new ConnectApi.EnsurePaymentCreditInputRepresentation();
        Map<String, Object> cm = asMap(body.get('creditMemo'));
        p.creditMemo = new ConnectApi.CreditMemoInputRepresentation();
        p.creditMemo.id = anId(cm.get('id'), 'credit memo');
        p.creditMemo.amount = amount(cm.get('amount'));
        p.paymentCreditSequence = new List<ConnectApi.PaymentCreditSequenceInputRepresentation>();
        for (Object o : items(body.get('paymentCreditSequence'))) {
            Map<String, Object> m = asMap(o);
            ConnectApi.PaymentCreditSequenceInputRepresentation i = new ConnectApi.PaymentCreditSequenceInputRepresentation();
            i.orderPaymentSummaryId = anId(m.get('orderPaymentSummaryId'), 'payment');
            i.amount = amount(m.get('amount'));
            i.creditType = text(m.get('creditType'));
            p.paymentCreditSequence.add(i);
        }
        return p;
    }
    @TestVisible
    static ConnectApi.EnsureRefundsAsyncInputRepresentation ensureRefundsInput(Map<String, Object> body) {
        ConnectApi.EnsureRefundsAsyncInputRepresentation r = new ConnectApi.EnsureRefundsAsyncInputRepresentation();
        if (body.get('creditMemoId') != null) r.creditMemoId = anId(body.get('creditMemoId'), 'credit memo');
        if (body.get('excessFundsAmount') != null) r.excessFundsAmount = amount(body.get('excessFundsAmount'));
        if (body.get('sequences') != null) {
            r.sequences = new List<ConnectApi.SequenceOrderPaymentSummaryInputRepresentation>();
            for (Object o : items(body.get('sequences'))) {
                Map<String, Object> m = asMap(o);
                ConnectApi.SequenceOrderPaymentSummaryInputRepresentation i = new ConnectApi.SequenceOrderPaymentSummaryInputRepresentation();
                i.orderPaymentSummaryId = anId(m.get('orderPaymentSummaryId'), 'payment');
                i.amount = amount(m.get('amount'));
                r.sequences.add(i);
            }
        }
        return r;
    }

    @TestVisible
    static ConnectApi.ChangeInputRepresentation changeInput(Map<String, Object> body) {
        ConnectApi.ChangeInputRepresentation c = new ConnectApi.ChangeInputRepresentation();
        c.changeItems = new List<ConnectApi.ChangeItemInputRepresentation>();
        for (Object o : items(body.get('changeItems'))) {
            Map<String, Object> m = asMap(o);
            ConnectApi.ChangeItemInputRepresentation i = new ConnectApi.ChangeItemInputRepresentation();
            i.orderItemSummaryId = anId(m.get('orderItemSummaryId'), 'line');
            i.quantity = amount(m.get('quantity'));
            i.reason = text(m.get('reason'));
            i.shippingReductionFlag = m.get('shippingReductionFlag') == true;
            c.changeItems.add(i);
        }
        return c;
    }

    // A change order: only the parts and fields CHANGE_PARTS lists, each Id checked, and New or Update only. The typed input is
    // read from the copy (its records are SObjects, and a reference like "@{grp1}" isn't an Id until Order Management resolves it).
    @TestVisible
    static ConnectApi.ChangeOrderSummaryInputRepresentation changeOrderInput(Map<String, Object> body) {
        return changeOrderInput(body, null);
    }

    @TestVisible
    static ConnectApi.ChangeOrderSummaryInputRepresentation changeOrderInput(Map<String, Object> body, String orderSummaryId) {
        for (String k : body.keySet()) {
            if (k != 'changeReason' && !CHANGE_PARTS.containsKey(k)) throw new BadInputException('Refused: a change order part this app doesn\'t send (' + k + ')');
        }
        Map<String, Object> copy = new Map<String, Object>{ 'changeReason' => text(body.get('changeReason')) };
        Integer n = 0;
        Map<Id, Map<String, Object>> noncanonical = orderSummaryId == null ? null : new Map<Id, Map<String, Object>>();
        Set<String> refs = new Set<String>();
        for (String part : CHANGE_PARTS.keySet()) {
            if (!body.containsKey(part)) continue;
            List<Object> changes = new List<Object>();
            Set<Id> updated = new Set<Id>();
            for (Object row : items(body.get(part))) {
                changes.add(checkedChange(CHANGE_PARTS.get(part), asMap(row), updated, refs, noncanonical));
            }
            n += changes.size();
            copy.put(part, changes);
        }
        if (n == 0) throw new BadInputException('Nothing to change yet');
        if (n > MAX_INPUTS) throw new BadInputException('At most ' + MAX_INPUTS + ' changes at a time');
        checkStoredPromotions(orderSummaryId, noncanonical);
        return (ConnectApi.ChangeOrderSummaryInputRepresentation) JSON.deserialize(JSON.serialize(copy), ConnectApi.ChangeOrderSummaryInputRepresentation.class);
    }

    static Map<String, Object> checkedChange(List<Object> spec, Map<String, Object> row, Set<Id> updated, Set<String> refs, Map<Id, Map<String, Object>> noncanonical) {
        String recordKey = (String) spec[0], sobjectName = (String) spec[1];
        String changeType = row.get('changeType') instanceof String ? (String) row.get('changeType') : null;
        if (changeType != 'New' && changeType != 'Update') throw new BadInputException('A change is New or Update');
        for (String key : row.keySet()) {
            if (key != 'changeType' && key != 'referenceId' && key != recordKey) throw new BadInputException(REFUSED_PREFIX + key + ' in a change');
        }
        Boolean isNew = changeType == 'New';
        Set<String> fields = (Set<String>) spec[isNew ? 3 : 2];
        Map<String, Object> record = checkedChangeRecord(asMap(row.get(recordKey)), sobjectName, fields, isNew);
        if (!isNew) checkUpdatedId(record, updated);
        if (sobjectName == 'OrderItemSummary') checkLineAmounts(record, isNew, noncanonical);
        if (sobjectName == 'OrderItemTaxLineItemSummary') checkTaxAmount(record, isNew);
        Map<String, Object> change = new Map<String, Object>{ 'changeType' => changeType, recordKey => record };
        if (row.get('referenceId') != null) change.put('referenceId', uniqueChangeReference(row.get('referenceId'), refs));
        return change;
    }

    static String uniqueChangeReference(Object value, Set<String> refs) {
        String ref = String.valueOf(value);
        if (!CHANGE_REF.matcher(ref).matches()) throw new BadInputException('Bad reference');
        if (!refs.add(ref)) throw new BadInputException('A change reference can be used only once');
        return ref;
    }

    static Map<String, Object> checkedChangeRecord(Map<String, Object> record, String sobjectName, Set<String> fields, Boolean isNew) {
        Map<String, Object> out = new Map<String, Object>{ 'attributes' => new Map<String, Object>{ 'type' => sobjectName } };
        for (String f : record.keySet()) {
            Object v = record.get(f);
            if (f == 'attributes') {
                if (asMap(v).get('type') != sobjectName) throw new BadInputException('Refused: not a ' + sobjectName);
                continue;
            }
            if (!fields.contains(f)) throw new BadInputException(REFUSED_PREFIX + sobjectName + '.' + f + ' in a change');
            checkChangeReference(f, v, isNew);
            out.put(f, v);
        }
        return out;
    }

    static void checkChangeReference(String f, Object v, Boolean isNew) {
        Boolean newLine = isNew && NEW_LINE_REF.contains(f) && v instanceof String && NEW_LINE.matcher((String) v).matches();
        if (CHANGE_ID_FIELDS.contains(f) && !newLine) anId(v, f);
        if (f == 'OrderDeliveryGroupSummaryId' && !idOrReference(v, NEW_GROUP)) throw new BadInputException('Bad delivery group');
        if (LINK_ENDS.contains(f) && !idOrReference(v, NEW_LINE)) throw new BadInputException('Bad bundle line');
    }

    static Boolean idOrReference(Object v, Pattern ref) {
        return v instanceof String && (Pattern.matches(ID, (String) v) || ref.matcher((String) v).matches());
    }

    static void checkUpdatedId(Map<String, Object> record, Set<Id> updated) {
        if (!record.containsKey('Id')) throw new BadInputException('An update names its record');
        if (!updated.add((Id) (String) record.get('Id'))) throw new BadInputException('The same record appears twice in a change');
    }

    static Boolean validLineMoney(Decimal value) {
        return value != null && value >= 0 && value <= 1000000000 && value == value.setScale(2);
    }

    static void checkLineAmounts(Map<String, Object> record, Boolean isNew, Map<Id, Map<String, Object>> noncanonical) {
        Decimal quantity = changeNumber(record.get('Quantity')), unit = changeNumber(record.get('UnitPrice')), total = changeNumber(record.get('TotalLineAmount'));
        // A New component can carry its bundle's quantity times its per-bundle quantity.
        Integer maxQty = isNew ? 9999 * 999 : 9999;
        if (quantity < (isNew ? 1 : 0) || quantity > maxQty || quantity != quantity.setScale(0) ||
            !validLineMoney(unit) || !validLineMoney(total)) throw new BadInputException(BAD_LINE_AMOUNT);
        if (total == (quantity * unit).setScale(2, RoundingMode.HALF_UP)) return;
        if (isNew || quantity == 0 || noncanonical == null) throw new BadInputException(BAD_LINE_AMOUNT);
        noncanonical.put((Id) (String) record.get('Id'), record);
    }

    // An increase can carry forward the line's existing promotion. Read only the noncanonical
    // Updates, together, after checking their IDs and the input limit, even on an order with no policy.
    static void checkStoredPromotions(String orderSummaryId, Map<Id, Map<String, Object>> proposed) {
        if (proposed == null || proposed.isEmpty()) return;
        Id osId = (Id) anId(orderSummaryId, 'order');
        Set<Id> lineIds = proposed.keySet();
        Map<Id, OrderItemSummary> current = new Map<Id, OrderItemSummary>([
            SELECT Id, Quantity, UnitPrice, TotalLineAmount FROM OrderItemSummary
            WHERE OrderSummaryId = :osId AND Id IN :lineIds WITH USER_MODE]);
        for (Id lineId : lineIds) {
            if (!keepsStoredPromotion(current.get(lineId), proposed.get(lineId))) throw new BadInputException(BAD_LINE_AMOUNT);
        }
    }

    @TestVisible
    static Boolean keepsStoredPromotion(OrderItemSummary previous, Map<String, Object> proposed) {
        if (previous == null || !validLineMoney(previous.UnitPrice) || !validLineMoney(previous.TotalLineAmount)) return false;
        Decimal qty = changeNumber(proposed.get('Quantity'));
        if (qty <= 0 || qty != previous.Quantity) return false;
        Decimal unitIncrease = changeNumber(proposed.get('UnitPrice')) - previous.UnitPrice;
        Decimal totalIncrease = changeNumber(proposed.get('TotalLineAmount')) - previous.TotalLineAmount;
        return unitIncrease > 0 && totalIncrease == qty * unitIncrease;
    }

    static void checkTaxAmount(Map<String, Object> record, Boolean isNew) {
        Decimal tax = changeNumber(record.get('Amount'));
        if (tax.abs() > 1000000000 || tax != tax.setScale(2) || (isNew && tax < 0)) throw new BadInputException('Invalid tax amount');
    }

    @TestVisible
    static ConnectApi.AdjustOrderItemSummaryInputRepresentation adjustInput(Map<String, Object> body) {
        ConnectApi.AdjustOrderItemSummaryInputRepresentation a = new ConnectApi.AdjustOrderItemSummaryInputRepresentation();
        a.adjustItems = new List<ConnectApi.AdjustItemInputRepresentation>();
        for (Object o : items(body.get('adjustItems'))) {
            Map<String, Object> m = asMap(o);
            ConnectApi.AdjustItemInputRepresentation i = new ConnectApi.AdjustItemInputRepresentation();
            i.orderItemSummaryId = anId(m.get('orderItemSummaryId'), 'line');
            i.adjustmentType = (String) m.get('adjustmentType');
            if (!ADJUSTMENT_TYPES.contains(i.adjustmentType)) throw new BadInputException('Unknown adjustment type');
            i.amount = amount(m.get('amount'));
            i.reason = text(m.get('reason'));
            if (m.get('description') != null) i.description = text(m.get('description'));
            a.adjustItems.add(i);
        }
        String alloc = (String) body.get('allocatedItemsChangeOrderType');
        if (alloc != null) {
            if (alloc != 'InFulfillment' && alloc != 'PreFulfillment') throw new BadInputException('Unknown allocated items change order type');
            a.allocatedItemsChangeOrderType = alloc;
        }
        return a;
    }

    // ---------- return orders (RMA Return, and receiving one as Create_CO does) ----------
    @TestVisible
    static ConnectApi.ReturnOrderInputRepresentation returnOrderInput(Map<String, Object> body) {
        ConnectApi.ReturnOrderInputRepresentation r = new ConnectApi.ReturnOrderInputRepresentation();
        r.orderSummaryId = anId(body.get('orderSummaryId'), 'order');
        Object status = body.get('status');
        if (status != 'Submitted' && status != 'Pending Exchange') throw new BadInputException('A return order starts Submitted, or Pending Exchange for an exchange');
        r.status = (String) status;
        if (body.get('returnOrderLifeCycleType') != 'MANAGED') throw new BadInputException('Only a managed return order');
        r.returnOrderLifeCycleType = 'MANAGED';
        r.returnOrderLineItems = new List<ConnectApi.ReturnOrderLineItemInputRepresentation>();
        for (Object o : items(body.get('returnOrderLineItems'))) {
            Map<String, Object> m = asMap(o);
            ConnectApi.ReturnOrderLineItemInputRepresentation l = new ConnectApi.ReturnOrderLineItemInputRepresentation();
            l.orderItemSummaryId = anId(m.get('orderItemSummaryId'), 'line');
            l.quantityExpected = count(m.get('quantityExpected'), 1);
            l.reasonForReturn = text(m.get('reasonForReturn'));
            l.canReduceShipping = m.get('canReduceShipping') == true;
            if (m.get('reasonForChangeText') != null) l.reasonForChangeText = text(m.get('reasonForChangeText'));
            r.returnOrderLineItems.add(l);
        }
        if (body.get('refundInstructionsHint') != null) {
            Map<String, Object> h = asMap(body.get('refundInstructionsHint'));
            ConnectApi.RefundInstructionsHintInputRepresentation rih = new ConnectApi.RefundInstructionsHintInputRepresentation();
            rih.refundSequenceItems = new List<ConnectApi.RefundSequenceItemInputRepresentation>();
            for (Object o : listOrEmpty(h.get('refundSequenceItems'))) {
                Map<String, Object> m = asMap(o);
                ConnectApi.RefundSequenceItemInputRepresentation i = new ConnectApi.RefundSequenceItemInputRepresentation();
                i.orderPaymentSummaryId = anId(m.get('orderPaymentSummaryId'), 'payment');
                i.amount = amount(m.get('amount'));
                i.rank = count(m.get('rank'), 1);
                rih.refundSequenceItems.add(i);
            }
            rih.paymentCreditSequenceItems = new List<ConnectApi.PaymentCreditSequenceItemInputRepresentation>();
            for (Object o : listOrEmpty(h.get('paymentCreditSequenceItems'))) {
                Map<String, Object> m = asMap(o);
                ConnectApi.PaymentCreditSequenceItemInputRepresentation i = new ConnectApi.PaymentCreditSequenceItemInputRepresentation();
                i.orderPaymentSummaryId = anId(m.get('orderPaymentSummaryId'), 'payment');
                i.amount = amount(m.get('amount'));
                i.rank = count(m.get('rank'), 1);
                i.creditType = text(m.get('creditType'));
                rih.paymentCreditSequenceItems.add(i);
            }
            r.refundInstructionsHint = rih;
        }
        return r;
    }
    // Received, rejected, returned (received minus rejected) and cancelled (the rejected), as the org's flow counts them.
    @TestVisible
    static ConnectApi.ReturnItemsInputRepresentation returnItemsInput(Map<String, Object> body) {
        ConnectApi.ReturnItemsInputRepresentation r = new ConnectApi.ReturnItemsInputRepresentation();
        r.returnOrderItems = new List<ConnectApi.ReturnOrderItemInputRepresentation>();
        for (Object o : items(body.get('returnOrderItems'))) {
            Map<String, Object> m = asMap(o);
            ConnectApi.ReturnOrderItemInputRepresentation i = new ConnectApi.ReturnOrderItemInputRepresentation();
            i.returnOrderLineItemId = anId(m.get('returnOrderLineItemId'), 'return order line');
            i.quantityReceived = count(m.get('quantityReceived'), 0);
            i.quantityRejected = count(m.get('quantityRejected'), 0);
            i.quantityReturned = count(m.get('quantityReturned'), 0);
            i.quantityToCancel = count(m.get('quantityToCancel'), 0);
            if (i.quantityRejected > i.quantityReceived || i.quantityReturned != i.quantityReceived - i.quantityRejected) throw new BadInputException('Returned must be received minus rejected');
            if (i.quantityToCancel != i.quantityRejected) throw new BadInputException('Only rejected items can be cancelled during receipt');
            if (m.get('reasonForRejection') != null) i.reasonForRejection = text(m.get('reasonForRejection'));
            r.returnOrderItems.add(i);
        }
        if (body.get('returnOrderItemDeliveryCharges') != null) {
            r.returnOrderItemDeliveryCharges = new List<ConnectApi.ReturnOrderItemDeliveryChargeInputRepresentation>();
            for (Object o : items(body.get('returnOrderItemDeliveryCharges'))) {
                ConnectApi.ReturnOrderItemDeliveryChargeInputRepresentation c = new ConnectApi.ReturnOrderItemDeliveryChargeInputRepresentation();
                c.returnOrderLineItemId = anId(asMap(o).get('returnOrderLineItemId'), 'delivery charge line');
                r.returnOrderItemDeliveryCharges.add(c);
            }
        }
        return r;
    }

    // ---------- fulfillment orders (Create Fulfillment Order; cancelling what a warehouse holds) ----------
    @TestVisible
    static ConnectApi.FulfillmentOrderInputRepresentation fulfillmentOrderInput(Map<String, Object> body) {
        ConnectApi.FulfillmentOrderInputRepresentation f = new ConnectApi.FulfillmentOrderInputRepresentation();
        f.orderSummaryId = anId(body.get('orderSummaryId'), 'order');
        f.orderDeliveryGroupSummaryId = anId(body.get('orderDeliveryGroupSummaryId'), 'delivery group');
        f.fulfillmentGroups = new List<ConnectApi.FulfillmentGroupInputRepresentation>();
        for (Object o : items(body.get('fulfillmentGroups'))) {
            Map<String, Object> m = asMap(o);
            ConnectApi.FulfillmentGroupInputRepresentation g = new ConnectApi.FulfillmentGroupInputRepresentation();
            g.fulfilledFromLocationId = anId(m.get('fulfilledFromLocationId'), 'location');
            g.fulfillmentType = text(m.get('fulfillmentType'));
            g.orderItemSummaries = new List<ConnectApi.OrderItemSummaryInputRepresentation>();
            for (Object x : items(m.get('orderItemSummaries'))) {
                Map<String, Object> l = asMap(x);
                ConnectApi.OrderItemSummaryInputRepresentation i = new ConnectApi.OrderItemSummaryInputRepresentation();
                i.orderItemSummaryId = anId(l.get('orderItemSummaryId'), 'line');
                i.quantity = count(l.get('quantity'), 1);
                g.orderItemSummaries.add(i);
            }
            f.fulfillmentGroups.add(g);
        }
        return f;
    }
    @TestVisible
    static ConnectApi.FulfillmentOrderLineItemsToCancelInputRepresentation cancelLinesInput(Map<String, Object> body) {
        ConnectApi.FulfillmentOrderLineItemsToCancelInputRepresentation c = new ConnectApi.FulfillmentOrderLineItemsToCancelInputRepresentation();
        c.fulfillmentOrderLineItemsToCancel = new List<ConnectApi.FulfillmentOrderLineItemInputRepresentation>();
        for (Object o : items(body.get('fulfillmentOrderLineItemsToCancel'))) {
            Map<String, Object> m = asMap(o);
            ConnectApi.FulfillmentOrderLineItemInputRepresentation l = new ConnectApi.FulfillmentOrderLineItemInputRepresentation();
            l.fulfillmentOrderLineItemId = anId(m.get('fulfillmentOrderLineItemId'), 'fulfillment order line');
            l.quantity = count(m.get('quantity'), 1);
            c.fulfillmentOrderLineItemsToCancel.add(l);
        }
        return c;
    }

    // ---------- the two record writes ----------
    // Create Reship Order's records, checked step by step against the shape om-actions.js sends: for each location it ships
    // from, a Draft FulfillmentOrder marked as a reship, its lines at $0, then Allocated. The first location's steps are fo,
    // l1…, alloc; the k-th's fo_k, l1_k…, alloc_k. The reships are one reship split by location: the same order, customer,
    // delivery method and ship-to, each from a location of its own. At most 100 lines in all. All or nothing, in user mode;
    // answered like a composite request.
    static final String NOT_RESHIP = 'Refused: not the reship this app sends';
    @TestVisible
    static Map<String, Object> reship(Map<String, Object> body) {
        if (body.keySet() != new Set<String>{ 'allOrNone', 'compositeRequest' } || body.get('allOrNone') != true) throw new BadInputException(NOT_RESHIP);
        List<Object> steps = items(body.get('compositeRequest'));
        if (steps.size() < 3 || steps.size() > 300) throw new BadInputException(NOT_RESHIP);
        List<FulfillmentOrder> fos = new List<FulfillmentOrder>();
        List<List<FulfillmentOrderLineItem>> linesOf = new List<List<FulfillmentOrderLineItem>>();
        List<String> refs = new List<String>();
        Integer i = 0, total = 0;
        while (i < steps.size()) {
            String s = fos.isEmpty() ? '' : '_' + (fos.size() + 1);
            Map<String, Object> f = step(steps[i], 'POST', 'FulfillmentOrder', null, 'fo' + s, RESHIP_FIELDS);
            if (f.get('IsReship') != true || f.get('Status') != 'Draft') throw new BadInputException('Refused: a reship starts as a Draft marked as a reship');
            fos.add(new FulfillmentOrder(AccountId = anId(f.get('AccountId'), 'account'), OrderSummaryId = anId(f.get('OrderSummaryId'), 'order'),
                DeliveryMethodId = anId(f.get('DeliveryMethodId'), 'delivery method'), FulfilledFromLocationId = anId(f.get('FulfilledFromLocationId'), 'location'),
                Type = optional(f.get('Type')), Status = 'Draft', IsReship = true, FulfilledToName = text(f.get('FulfilledToName')), FulfilledToStreet = optional(f.get('FulfilledToStreet')),
                FulfilledToCity = optional(f.get('FulfilledToCity')), FulfilledToState = optional(f.get('FulfilledToState')), FulfilledToPostalCode = optional(f.get('FulfilledToPostalCode')),
                FulfilledToCountry = optional(f.get('FulfilledToCountry')), FulfilledToEmailAddress = optional(f.get('FulfilledToEmailAddress')), FulfilledToPhone = optional(f.get('FulfilledToPhone'))));
            refs.add(s);
            List<FulfillmentOrderLineItem> lines = new List<FulfillmentOrderLineItem>();
            i++;
            while (i < steps.size() && isLineStep(steps[i])) {
                Map<String, Object> l = step(steps[i], 'POST', 'FulfillmentOrderLineItem', null, 'l' + (lines.size() + 1) + s, RESHIP_LINE_FIELDS);
                Decimal qty = count(l.get('Quantity'), 1), original = count(l.get('OriginalQuantity'), 1), amount = l.get('TotalLineAmount') instanceof Decimal || l.get('TotalLineAmount') instanceof Integer ? Decimal.valueOf(String.valueOf(l.get('TotalLineAmount'))) : null;
                if (l.get('FulfillmentOrderId') != '@{fo' + s + '.id}' || amount != 0 || original < qty) throw new BadInputException('Refused: a reship line is at $0, on the reship, for no more than was ordered');
                lines.add(new FulfillmentOrderLineItem(OrderItemSummaryId = anId(l.get('OrderItemSummaryId'), 'line'), Quantity = qty, OriginalQuantity = original, TotalLineAmount = 0,
                    Type = text(l.get('Type')), TypeCode = text(l.get('TypeCode'))));
                i++;
            }
            if (lines.isEmpty() || i >= steps.size()) throw new BadInputException(NOT_RESHIP);
            Map<String, Object> alloc = step(steps[i], 'PATCH', 'FulfillmentOrder', '/@{fo' + s + '.id}', 'alloc' + s, new Set<String>{ 'Status' });
            if (alloc.get('Status') != 'Allocated') throw new BadInputException('Refused: a reship is then Allocated');
            linesOf.add(lines);
            total += lines.size();
            i++;
        }
        if (total > 100) throw new BadInputException(NOT_RESHIP);
        FulfillmentOrder fo = fos[0];
        Set<Id> places = new Set<Id>();
        for (FulfillmentOrder x : fos) {
            if (x.AccountId != fo.AccountId || x.OrderSummaryId != fo.OrderSummaryId || x.DeliveryMethodId != fo.DeliveryMethodId || x.FulfilledToName != fo.FulfilledToName
                || x.FulfilledToStreet != fo.FulfilledToStreet || x.FulfilledToCity != fo.FulfilledToCity || x.FulfilledToState != fo.FulfilledToState || x.FulfilledToPostalCode != fo.FulfilledToPostalCode
                || x.FulfilledToCountry != fo.FulfilledToCountry || x.FulfilledToEmailAddress != fo.FulfilledToEmailAddress || x.FulfilledToPhone != fo.FulfilledToPhone)
                throw new BadInputException('Refused: one reship, split only by where it ships from');
            if (!places.add(x.FulfilledFromLocationId)) throw new BadInputException('Refused: one reship, split only by where it ships from');
        }
        // Each line is on the reship's order, for its customer, and within what Order Management says can be reshipped.
        Map<Id, Decimal> want = new Map<Id, Decimal>();
        for (List<FulfillmentOrderLineItem> ls : linesOf) for (FulfillmentOrderLineItem l : ls) want.put(l.OrderItemSummaryId, (want.containsKey(l.OrderItemSummaryId) ? want.get(l.OrderItemSummaryId) : 0) + l.Quantity);
        Set<Id> lineIds = want.keySet();
        Map<Id, OrderItemSummary> onOrder = new Map<Id, OrderItemSummary>([SELECT Id, OrderSummaryId, OrderSummary.AccountId, QuantityAvailableToReship FROM OrderItemSummary WHERE Id IN :lineIds WITH USER_MODE]);
        for (Id k : lineIds) {
            OrderItemSummary s = onOrder.get(k);
            if (s == null || s.OrderSummaryId != fo.OrderSummaryId || s.OrderSummary.AccountId != fo.AccountId) throw new BadInputException('Refused: a reship line must be on its order, for its customer');
            if (s.QuantityAvailableToReship == null || want.get(k) > s.QuantityAvailableToReship) throw new BadInputException('Refused: that’s more than can be reshipped');
        }
        Savepoint sp = Database.setSavepoint();
        List<FulfillmentOrderLineItem> all = new List<FulfillmentOrderLineItem>();
        try {
            Database.insert(fos, AccessLevel.USER_MODE);
            for (Integer k = 0; k < fos.size(); k++) for (FulfillmentOrderLineItem l : linesOf[k]) { l.FulfillmentOrderId = fos[k].Id; all.add(l); }
            Database.insert(all, AccessLevel.USER_MODE);
            List<FulfillmentOrder> allocated = new List<FulfillmentOrder>();
            for (FulfillmentOrder x : fos) allocated.add(new FulfillmentOrder(Id = x.Id, Status = 'Allocated'));
            Database.update(allocated, AccessLevel.USER_MODE);
        } catch (Exception e) {
            Database.rollback(sp);
            return new Map<String, Object>{ 'compositeResponse' => new List<Object>{ new Map<String, Object>{ 'referenceId' => 'fo', 'httpStatusCode' => 400, 'body' => errors('ACTION_FAILED', e.getMessage()) } } };
        }
        List<Object> out = new List<Object>();
        for (Integer k = 0; k < fos.size(); k++) {
            String s = refs[k];
            out.add(new Map<String, Object>{ 'referenceId' => 'fo' + s, 'httpStatusCode' => 201, 'body' => new Map<String, Object>{ 'id' => fos[k].Id } });
            for (Integer n = 0; n < linesOf[k].size(); n++) out.add(new Map<String, Object>{ 'referenceId' => 'l' + (n + 1) + s, 'httpStatusCode' => 201, 'body' => new Map<String, Object>{ 'id' => linesOf[k][n].Id } });
            out.add(new Map<String, Object>{ 'referenceId' => 'alloc' + s, 'httpStatusCode' => 204, 'body' => null });
        }
        return new Map<String, Object>{ 'compositeResponse' => out };
    }
    // Whether a step is a reship line (by its URL; step() then checks all of it).
    static Boolean isLineStep(Object o) {
        Object url = o instanceof Map<String, Object> ? ((Map<String, Object>) o).get('url') : null;
        Matcher u = SOBJECT_URL.matcher(url instanceof String ? (String) url : '');
        return u.matches() && u.group(1) == 'FulfillmentOrderLineItem';
    }
    // One step of the reship: its method, object, reference, which reship it's on (null: none) and body, with no field outside the list.
    static Map<String, Object> step(Object o, String method, String sobjectName, String onTheReship, String ref, Set<String> fields) {
        Map<String, Object> m = asMap(o);
        Matcher u = SOBJECT_URL.matcher(m.get('url') instanceof String ? (String) m.get('url') : '');
        if (m.keySet() != new Set<String>{ 'method', 'url', 'referenceId', 'body' } || m.get('method') != method || m.get('referenceId') != ref
            || !u.matches() || u.group(1) != sobjectName || u.group(2) != onTheReship) throw new BadInputException(NOT_RESHIP);
        Map<String, Object> b = asMap(m.get('body'));
        for (String k : b.keySet()) if (!fields.contains(k)) throw new BadInputException('Refused: a reship doesn\'t set ' + k);
        return b;
    }
    // Find's Create a new customer, checked step by step against the two shapes om-actions.js sends: a person account, or a
    // business account and then its contact on it. All or nothing, in user mode, answered like a composite request. The org's
    // duplicate rules run as on any save, so a match refuses it (DUPLICATES_DETECTED, with the matches); only a step carrying
    // the duplicate rule header (Create anyway, after a rule that only alerts) is saved past them.
    // Which shape a composite is, by its first step's URL ('' when it has none): each shape then checks every step itself.
    static String firstUrl(Map<String, Object> body) {
        Object steps = body.get('compositeRequest');
        if (!(steps instanceof List<Object>) || ((List<Object>) steps).isEmpty() || !(((List<Object>) steps)[0] instanceof Map<String, Object>)) return '';
        Object url = ((Map<String, Object>) ((List<Object>) steps)[0]).get('url');
        return url instanceof String ? (String) url : '';
    }
    @TestVisible
    static Map<String, Object> customer(Map<String, Object> body) {
        if (body.keySet() != new Set<String>{ 'allOrNone', 'compositeRequest' } || body.get('allOrNone') != true) throw new BadInputException(NOT_CUSTOMER);
        List<Object> steps = items(body.get('compositeRequest'));
        if (steps.size() > 2) throw new BadInputException(NOT_CUSTOMER);
        Boolean business = steps.size() == 2;
        Map<String, Object> first = asMap(steps[0]);
        Boolean anyway = savesAnyway(first);
        Map<String, Object> a = customerStep(first, 'Account', 'acct', business ? BUSINESS_FIELDS : PERSON_FIELDS);
        if (!a.containsKey(business ? 'Name' : 'LastName')) throw new BadInputException(business ? 'Refused: a business has a name' : 'Refused: a person has a last name');
        SObject acc = fill(new Account(), a);
        SObject con = null;
        if (business) {
            Map<String, Object> second = asMap(steps[1]);
            if (savesAnyway(second) != anyway) throw new BadInputException(NOT_CUSTOMER);
            Map<String, Object> c = customerStep(second, 'Contact', 'con', CONTACT_FIELDS);
            if (c.get('AccountId') != '@{acct.id}' || !c.containsKey('LastName')) throw new BadInputException('Refused: the contact has a last name and is on the new account');
            con = fill(new Contact(), c);
        }
        Database.DMLOptions dml = new Database.DMLOptions();
        dml.OptAllOrNone = false;
        dml.DuplicateRuleHeader.allowSave = anyway;
        dml.DuplicateRuleHeader.runAsCurrentUser = true;
        Savepoint sp = Database.setSavepoint();
        Database.SaveResult ra = Database.insert(acc, dml, AccessLevel.USER_MODE);
        if (!ra.isSuccess()) {
            Database.rollback(sp);
            return refusedSave('acct', ra);
        }
        List<Object> out = new List<Object>{ new Map<String, Object>{ 'referenceId' => 'acct', 'httpStatusCode' => 201, 'body' => new Map<String, Object>{ 'id' => ra.getId() } } };
        if (con != null) {
            con.put('AccountId', ra.getId());
            Database.SaveResult rc = Database.insert(con, dml, AccessLevel.USER_MODE);
            if (!rc.isSuccess()) {
                Database.rollback(sp);
                return refusedSave('con', rc);
            }
            out.add(new Map<String, Object>{ 'referenceId' => 'con', 'httpStatusCode' => 201, 'body' => new Map<String, Object>{ 'id' => rc.getId() } });
        }
        return new Map<String, Object>{ 'compositeResponse' => out };
    }
    // One step of a new customer: its method, object and reference, and no field outside the list.
    static Map<String, Object> customerStep(Map<String, Object> m, String sobjectName, String ref, Set<String> fields) {
        Set<String> keys = m.keySet().clone();
        keys.remove('httpHeaders');
        Matcher u = CUSTOMER_URL.matcher(m.get('url') instanceof String ? (String) m.get('url') : '');
        if (keys != new Set<String>{ 'method', 'url', 'referenceId', 'body' } || m.get('method') != 'POST' || m.get('referenceId') != ref || !u.matches() || u.group(1) != sobjectName) throw new BadInputException(NOT_CUSTOMER);
        Map<String, Object> b = asMap(m.get('body'));
        for (String k : b.keySet()) if (!fields.contains(k)) throw new BadInputException('Refused: a new customer doesn\'t set ' + k);
        return b;
    }
    // Create anyway: the one header a step may carry, the duplicate rule header that saves past a rule that only alerts.
    static Boolean savesAnyway(Map<String, Object> m) {
        if (!m.containsKey('httpHeaders')) return false;
        Map<String, Object> h = asMap(m.get('httpHeaders'));
        if (h.keySet() != new Set<String>{ DUP_HEADER } || h.get(DUP_HEADER) != 'allowSave=true') throw new BadInputException(NOT_CUSTOMER);
        return true;
    }
    static SObject fill(SObject o, Map<String, Object> fields) {
        for (String k : fields.keySet()) {
            if (k == 'AccountId') continue;
            o.put(k, k == 'RecordTypeId' ? (Object) System.Id.valueOf(anId(fields.get(k), 'record type')) : (Object) text(fields.get(k)));
        }
        return o;
    }
    // A save the org refused, as the REST API answers it: a duplicate rule's refusal names the records it matched.
    static Map<String, Object> refusedSave(String ref, Database.SaveResult r) {
        List<Object> errs = new List<Object>();
        for (Database.Error e : r.getErrors()) {
            Map<String, Object> out = new Map<String, Object>{ 'errorCode' => String.valueOf(e.getStatusCode()), 'message' => e.getMessage() };
            if (e instanceof Database.DuplicateError) {
                Datacloud.DuplicateResult d = ((Database.DuplicateError) e).getDuplicateResult();
                List<Object> matches = new List<Object>();
                for (Datacloud.MatchResult mr : d.getMatchResults()) {
                    List<Object> recs = new List<Object>();
                    for (Datacloud.MatchRecord rec : mr.getMatchRecords()) recs.add(new Map<String, Object>{ 'record' => new Map<String, Object>{ 'Id' => rec.getRecord().Id } });
                    matches.add(new Map<String, Object>{ 'matchRecords' => recs });
                }
                out.put('errorCode', 'DUPLICATES_DETECTED');
                out.put('duplicateResult', new Map<String, Object>{ 'allowSave' => d.isAllowSave(), 'duplicateRule' => d.getDuplicateRule(), 'matchResults' => matches });
            }
            errs.add(out);
        }
        return new Map<String, Object>{ 'compositeResponse' => new List<Object>{ new Map<String, Object>{ 'referenceId' => ref, 'httpStatusCode' => 400, 'body' => errs } } };
    }
    // A B2C Commerce product's Salesforce products, all or nothing, in user mode, answered like a composite request. Each step
    // is a Product2 with only its fields (p1, p2, …), and together they're exactly what's missing for the SKU the scope names:
    // each SKU Order Management's details list for it in that store, as that customer (a variant's list its family), that no
    // Product2 has, named as B2C Commerce names it (missingProducts). What's saved is built from that read, not the request.
    @TestVisible
    static Map<String, Object> products(Map<String, Object> body, Map<String, Object> scope) {
        if (body.keySet() != new Set<String>{ 'allOrNone', 'compositeRequest' } || body.get('allOrNone') != true) throw new BadInputException(NOT_PRODUCTS);
        if (scope == null || scope.keySet() != new Set<String>{ 'store', 'account', 'sku' } || !(scope.get('sku') instanceof String) || !SKU_RE.matcher((String) scope.get('sku')).matches()) {
            throw new BadInputException('Refused: new products name the store, customer and SKU they\'re for');
        }
        String store = anId(scope.get('store'), 'store'), account = anId(scope.get('account'), 'customer'), sku = (String) scope.get('sku');
        List<Object> steps = items(body.get('compositeRequest'));
        if (steps.size() > PRODUCTS_MAX) throw new BadInputException(NOT_PRODUCTS);
        List<Map<String, Object>> asked = new List<Map<String, Object>>();
        for (Integer i = 0; i < steps.size(); i++) {
            Map<String, Object> m = asMap(steps[i]);
            if (m.keySet() != new Set<String>{ 'method', 'url', 'referenceId', 'body' } || m.get('method') != 'POST' || !('p' + (i + 1)).equals(m.get('referenceId'))
                || !PRODUCT_URL.matcher(m.get('url') instanceof String ? (String) m.get('url') : '').matches()) throw new BadInputException(NOT_PRODUCTS);
            Map<String, Object> b = asMap(m.get('body'));
            if (b.keySet() != PRODUCT_FIELDS || b.get('IsActive') != true || !(b.get('StockKeepingUnit') instanceof String) || !(b.get('Name') instanceof String)
                || !((String) b.get('StockKeepingUnit')).equals(b.get('ProductCode')) || !((String) b.get('Name')).equals(b.get('Description'))) throw new BadInputException(NOT_PRODUCTS);
            asked.add(b);
        }
        Map<String, String> want = missingProducts(store, account, sku);
        Set<String> seen = new Set<String>();
        List<Product2> made = new List<Product2>();
        for (Map<String, Object> b : asked) {
            String s = (String) b.get('StockKeepingUnit');
            if (!want.containsKey(s) || seen.contains(s) || !productName(b.get('Name'), s).equals(want.get(s))) throw new BadInputException(NOT_MISSING);
            seen.add(s);
            made.add(new Product2(Name = want.get(s), Description = want.get(s), StockKeepingUnit = s, ProductCode = s, IsActive = true));
        }
        if (seen.size() != want.size()) throw new BadInputException(NOT_MISSING);
        Savepoint sp = Database.setSavepoint();
        List<Database.SaveResult> rs = Database.insert(made, false, AccessLevel.USER_MODE);
        List<Object> out = new List<Object>();
        for (Integer i = 0; i < rs.size(); i++) {
            if (!rs[i].isSuccess()) {
                Database.rollback(sp);
                return refusedSave('p' + (i + 1), rs[i]);
            }
            out.add(new Map<String, Object>{ 'referenceId' => 'p' + (i + 1), 'httpStatusCode' => 201, 'body' => new Map<String, Object>{ 'id' => rs[i].getId() } });
        }
        return new Map<String, Object>{ 'compositeResponse' => out };
    }
    // What a B2C Commerce product needs made, SKU → name: each SKU Order Management's details list for it (its variants, else
    // itself) with no Salesforce product, less any a Product2 already has (SKUs compare without case, as SOQL does). Only in a
    // B2C Commerce store (dynamically: the relay deploys where there's no Commerce). A test hands in the details.
    @TestVisible static Map<String, Object> detailsInTest;
    static Map<String, String> missingProducts(String store, String account, String sku) {
        Map<String, Object> d = detailsInTest;
        if (d == null) {
            List<SObject> w = Database.queryWithBinds('SELECT Type FROM WebStore WHERE Id = :store LIMIT 1', new Map<String, Object>{ 'store' => store }, AccessLevel.USER_MODE);
            if (w.isEmpty() || w[0].get('Type') != 'B2CE') throw new BadInputException('Refused: only a B2C Commerce store\'s products are made here');
            d = (Map<String, Object>) typed(ConnectApi.Repricing.productDetails(store, sku, account, null, null, false, true, false, false, false, false));
        }
        List<Object> vs = d.get('variants') instanceof List<Object> && !((List<Object>) d.get('variants')).isEmpty() ? (List<Object>) d.get('variants') : new List<Object>{ d };
        Map<String, String> out = new Map<String, String>();
        for (Object o : vs) {
            Map<String, Object> v = asMap(o);
            String s = v.get('stockKeepingUnit') instanceof String && String.isNotBlank((String) v.get('stockKeepingUnit')) ? (String) v.get('stockKeepingUnit') : v === d ? sku : null;
            Boolean has = v.get('productId') instanceof String && String.isNotBlank((String) v.get('productId'));
            if (s != null && SKU_RE.matcher(s).matches() && !has) out.put(s, productName(d.get('name'), s));
        }
        if (out.isEmpty()) return out;
        Set<String> had = new Set<String>();
        for (Product2 p : [SELECT StockKeepingUnit FROM Product2 WHERE StockKeepingUnit IN :out.keySet() WITH USER_MODE]) had.add(p.StockKeepingUnit.toLowerCase());
        for (String s : new List<String>(out.keySet())) if (had.contains(s.toLowerCase())) out.remove(s);
        return out;
    }
    // A product's picture, saved once the page has shown it (product.image in om-actions.js): DisplayUrl only, only on a product
    // that has none, and only the first picture Order Management's details name by its own https address for that product in
    // the store, for the customer, the request's scope names (pictureFacts in om-core-commerce.js reads the same). A test hands
    // in the details.
    @TestVisible static Map<String, Object> pictureDetailsInTest;
    @TestVisible
    static void productPicture(String id, Map<String, Object> body, Map<String, Object> scope) {
        if (body.keySet() != new Set<String>{ 'DisplayUrl' } || !(body.get('DisplayUrl') instanceof String)) throw new BadInputException(NOT_PICTURE);
        if (scope == null || scope.keySet() != new Set<String>{ 'store', 'account' }) throw new BadInputException('Refused: a product\'s picture names the store and customer it\'s shown for');
        String store = anId(scope.get('store'), 'store'), account = anId(scope.get('account'), 'customer'), url = (String) body.get('DisplayUrl');
        List<Product2> ps = [SELECT Id, DisplayUrl FROM Product2 WHERE Id = :id WITH USER_MODE LIMIT 1];
        if (ps.isEmpty()) throw new BadInputException(NOT_PICTURE);
        if (String.isNotBlank(ps[0].DisplayUrl)) throw new BadInputException('Refused: this product already has a picture');
        if (!url.equals(detailsPicture(store, ps[0].Id, account))) throw new BadInputException(NOT_PICTURE);
        Database.update(new Product2(Id = ps[0].Id, DisplayUrl = url), true, AccessLevel.USER_MODE);
    }
    static String detailsPicture(String store, String id, String account) {
        Map<String, Object> d = pictureDetailsInTest != null ? pictureDetailsInTest
            : (Map<String, Object>) typed(ConnectApi.Repricing.productDetails(store, id, account, null, null, false, false, false, false, true, false));
        for (Object g : d.get('imageGroups') instanceof List<Object> ? (List<Object>) d.get('imageGroups') : new List<Object>()) {
            Map<String, Object> gm = asMap(g);
            for (Object i : gm.get('images') instanceof List<Object> ? (List<Object>) gm.get('images') : new List<Object>()) {
                Object u = asMap(i).get('url');
                String x = u instanceof String ? ((String) u).replaceAll('<[^>]*>', '').unescapeHtml4().trim() : '';
                if (x.length() <= PICTURE_MAX && PICTURE_URL.matcher(x).matches()) return x;
            }
        }
        return null;
    }
    // A new product's name: B2C Commerce's (its details' come HTML-escaped) as plain text on one line, at most 255
    // characters; its SKU when it has none. om-core-commerce.js productName() reads it the same way for the gate.
    @TestVisible
    static String productName(Object name, String sku) {
        String s = name instanceof String ? ((String) name).replaceAll('<[^>]*>', '').unescapeHtml4().replace(NBSP, ' ').normalizeSpace().left(255) : '';
        return String.isBlank(s) ? sku : s;
    }
    // A return order's status and note. An exchange's return order goes live (Submitted) or is undone (Canceled) from Pending
    // Exchange, and nothing else touches one that's pending. Otherwise the record page moves it along, never to Pending Exchange
    // or Closed (closing runs the org's flow, which returns and refunds what's still on it), and cancels it only while nothing on
    // it has been received.
    @TestVisible
    static void returnOrderStatus(String id, Map<String, Object> body) {
        Set<String> keys = body.keySet();
        if (keys.isEmpty() || !new Set<String>{ 'Status', 'Description' }.containsAll(keys)) throw new BadInputException('Refused: a return order\'s status and note only');
        String target = body.containsKey('Status') ? statusValue(body.get('Status')) : null, note = body.containsKey('Description') ? longText(body.get('Description')) : null;
        if (target != null && RETURN_NOT_SET.contains(target.toLowerCase())) throw new BadInputException('Refused: a return order\'s status doesn\'t go to ' + target + ' here');
        List<ReturnOrder> ro = [SELECT Status FROM ReturnOrder WHERE Id = :id WITH USER_MODE LIMIT 1];
        if (ro.isEmpty()) throw new BadInputException('Refused: no such return order');
        if (ro[0].Status == 'Pending Exchange' && (note != null || (target != 'Submitted' && target != 'Canceled'))) throw new BadInputException('Refused: a return order pending an exchange only goes to Submitted or Canceled');
        if (target != null && ro[0].Status != 'Pending Exchange' && (ro[0].Status == 'Closed' || ro[0].Status == 'Canceled')) throw new BadInputException('Refused: a closed or cancelled return order keeps its status');
        if (target != null && target.startsWithIgnoreCase('cancel') && ro[0].Status != 'Pending Exchange'
            && [SELECT COUNT() FROM ReturnOrderLineItem WHERE ReturnOrderId = :id AND QuantityReceived > 0 WITH USER_MODE] > 0) throw new BadInputException('Refused: some of it has been received, so it can\'t be cancelled');
        ReturnOrder u = new ReturnOrder(Id = id);
        if (target != null) u.Status = target;
        if (note != null) u.Description = note;
        Database.update(u, AccessLevel.USER_MODE);
    }
    // A fulfillment order's status, before the warehouse's own steps: fulfilling, shipping and closing it are the warehouse's,
    // and a cancel goes through cancel-item so the stock goes back.
    static final List<String> FULFILLMENT_STEPS = new List<String>{ 'Allocated', 'Assigned', 'Printed', 'Pickpack', 'Pick Complete', 'Pack Complete' };

    @TestVisible
    static void fulfillmentOrderStatus(String id, Map<String, Object> body, Map<String, Object> scope) {
        if (body.keySet() != new Set<String>{ 'Status' }) throw new BadInputException('Refused: a fulfillment order\'s status only');
        String target = statusValue(body.get('Status'));
        if (WAREHOUSE_STATUS.matcher(target).matches()) throw new BadInputException('Refused: that status is the warehouse\'s, or a cancel');
        List<FulfillmentOrder> fo = [SELECT Status, StatusCategory, LastModifiedDate FROM FulfillmentOrder WHERE Id = :id WITH USER_MODE LIMIT 1 FOR UPDATE];
        if (fo.isEmpty()) throw new BadInputException('Refused: only a fulfillment order that hasn\'t shipped or been cancelled changes status here');
        requireFulfillmentVersion(fo[0], scope);
        if (!advancesFulfillmentStatus(fo[0], target)) throw new BadInputException('Refused: choose a supported forward fulfillment status');
        Database.update(new FulfillmentOrder(Id = id, Status = target), AccessLevel.USER_MODE);
    }
    private static Boolean advancesFulfillmentStatus(FulfillmentOrder current, String nextStatus) {
        String category = String.valueOf(current.StatusCategory).toUpperCase();
        if (category == 'DRAFT') return current.Status == 'Draft' && nextStatus == 'Allocated';
        if (category != 'ACTIVATED' && category != 'FULFILLING') return false;
        Integer fromIndex = FULFILLMENT_STEPS.indexOf(current.Status);
        return fromIndex >= 0 && FULFILLMENT_STEPS.indexOf(nextStatus) > fromIndex;
    }
    private static void requireFulfillmentVersion(FulfillmentOrder current, Map<String, Object> scope) {
        if (scope?.get('fulfillmentStatus') != current.Status || fulfillmentReviewedAt(scope) != current.LastModifiedDate) throw fulfillmentConflict();
    }
    private static Datetime fulfillmentReviewedAt(Map<String, Object> scope) {
        try { return (Datetime) JSON.deserialize(JSON.serialize(scope?.get('fulfillmentModifiedAt')), Datetime.class); }
        catch (JSONException e) { throw fulfillmentConflict(); }
    }
    private static StatusConflictException fulfillmentConflict() {
        return new StatusConflictException('The fulfillment order changed. Reopen it and preview again.');
    }
    // A process exception's status, note and case. A case it's tied to is its customer's. newCase: the case just made for it.
    @TestVisible
    static void exceptionUpdate(String id, Map<String, Object> body, Case newCase) {
        Set<String> keys = body.keySet();
        if (keys.isEmpty() || !new Set<String>{ 'Status', 'Description', 'CaseId' }.containsAll(keys)) throw new BadInputException('Refused: a process exception\'s status, note and case only');
        // Everything is checked before the record is built: an Id that isn't one fails there, not as a check.
        String target = body.containsKey('Status') ? statusValue(body.get('Status')) : null, note = body.containsKey('Description') ? longText(body.get('Description')) : null, caseId = null;
        if (newCase != null) {
            if (body.get('CaseId') != '@{case.id}') throw new BadInputException('Refused: the exception is tied to the case made for it');
            caseId = newCase.Id;
        } else if (body.containsKey('CaseId')) {
            caseId = anId(body.get('CaseId'), 'case');
            List<ProcessException> pe = [SELECT OrderSummary.AccountId FROM ProcessException WHERE Id = :id WITH USER_MODE LIMIT 1];
            List<Case> k = [SELECT AccountId FROM Case WHERE Id = :caseId WITH USER_MODE LIMIT 1];
            if (pe.isEmpty() || k.isEmpty() || (pe[0].OrderSummary?.AccountId != null && k[0].AccountId != pe[0].OrderSummary.AccountId)) throw new BadInputException('Refused: the case must be this exception\'s customer\'s');
        }
        ProcessException u = new ProcessException(Id = id);
        if (target != null) u.Status = target;
        if (note != null) u.Description = note;
        if (caseId != null) u.CaseId = caseId;
        Database.update(u, AccessLevel.USER_MODE);
    }
    // A new case for an exception, and the exception tied to it, all or nothing; answered like a composite request.
    @TestVisible
    static Map<String, Object> exceptionCase(Map<String, Object> body) {
        if (body.keySet() != new Set<String>{ 'allOrNone', 'compositeRequest' } || body.get('allOrNone') != true) throw new BadInputException('Refused: not the case this app sends');
        List<Object> steps = items(body.get('compositeRequest'));
        if (steps.size() != 2) throw new BadInputException('Refused: not the case this app sends');
        Map<String, Object> c = asMap(steps[0]), p = asMap(steps[1]);
        if (c.keySet() != new Set<String>{ 'method', 'url', 'referenceId', 'body' } || c.get('method') != 'POST' || c.get('referenceId') != 'case' || !CASE_URL.matcher(String.valueOf(c.get('url'))).matches()) throw new BadInputException('Refused: not the case this app sends');
        Matcher pu = EXCEPTION_URL.matcher(p.get('url') instanceof String ? (String) p.get('url') : '');
        if (p.keySet() != new Set<String>{ 'method', 'url', 'referenceId', 'body' } || p.get('method') != 'PATCH' || p.get('referenceId') != 'pe' || !pu.matches()) throw new BadInputException('Refused: not the case this app sends');
        Map<String, Object> cb = asMap(c.get('body'));
        for (String f : cb.keySet()) if (!CASE_FIELDS.contains(f)) throw new BadInputException('Refused: a case from an exception doesn\'t set ' + f);
        String peId = pu.group(1), accountId = anId(cb.get('AccountId'), 'customer');
        List<ProcessException> pe = [SELECT OrderSummary.AccountId FROM ProcessException WHERE Id = :peId WITH USER_MODE LIMIT 1];
        if (pe.isEmpty() || (pe[0].OrderSummary?.AccountId != null && pe[0].OrderSummary.AccountId != accountId)) throw new BadInputException('Refused: the case must be this exception\'s customer\'s');
        Case kase = new Case(Subject = text(cb.get('Subject')), AccountId = accountId);
        if (cb.containsKey('Description')) kase.Description = longText(cb.get('Description'));
        if (cb.containsKey('Priority')) kase.Priority = statusValue(cb.get('Priority'));
        Savepoint sp = Database.setSavepoint();
        try {
            Database.insert(kase, AccessLevel.USER_MODE);
            exceptionUpdate(peId, asMap(p.get('body')), kase);
        } catch (BadInputException e) {
            Database.rollback(sp);
            throw e;
        } catch (Exception e) {
            Database.rollback(sp);
            return new Map<String, Object>{ 'compositeResponse' => new List<Object>{ new Map<String, Object>{ 'referenceId' => 'case', 'httpStatusCode' => 400, 'body' => errors('ACTION_FAILED', e.getMessage()) } } };
        }
        return new Map<String, Object>{ 'compositeResponse' => new List<Object>{ new Map<String, Object>{ 'referenceId' => 'case', 'httpStatusCode' => 201, 'body' => new Map<String, Object>{ 'id' => kase.Id } },
            new Map<String, Object>{ 'referenceId' => 'pe', 'httpStatusCode' => 204, 'body' => null } } };
    }
    // A return order's lines brought down to what's still expected back: one return order, nothing received yet, only lower.
    @TestVisible
    static Map<String, Object> expectedBack(Map<String, Object> body) {
        if (body.keySet() != new Set<String>{ 'allOrNone', 'compositeRequest' } || body.get('allOrNone') != true) throw new BadInputException('Refused: not the quantities this app sends');
        List<Object> steps = items(body.get('compositeRequest'));
        if (steps.size() > MAX_INPUTS) throw new BadInputException('At most ' + MAX_INPUTS + ' lines at a time');
        Map<String, Integer> want = new Map<String, Integer>();
        for (Integer i = 0; i < steps.size(); i++) {
            Map<String, Object> m = asMap(steps[i]);
            Matcher u = RETURN_LINE_URL.matcher(m.get('url') instanceof String ? (String) m.get('url') : '');
            if (m.keySet() != new Set<String>{ 'method', 'url', 'referenceId', 'body' } || m.get('method') != 'PATCH' || m.get('referenceId') != 'q' + (i + 1) || !u.matches()) throw new BadInputException('Refused: not the quantities this app sends');
            Map<String, Object> b = asMap(m.get('body'));
            if (b.keySet() != new Set<String>{ 'QuantityExpected' }) throw new BadInputException('Refused: a return line\'s expected quantity only');
            String lineId = u.group(1);
            if (want.containsKey(lineId)) throw new BadInputException('The same return order line appears twice');
            want.put(lineId, count(b.get('QuantityExpected'), 1));
        }
        Set<String> ids = want.keySet();
        List<ReturnOrderLineItem> lines = [SELECT Id, ReturnOrderId, ReturnOrder.Status, QuantityExpected, QuantityReceived FROM ReturnOrderLineItem WHERE Id IN :ids WITH USER_MODE];
        if (lines.size() != ids.size()) throw new BadInputException('Refused: no such return order line');
        List<ReturnOrderLineItem> upd = new List<ReturnOrderLineItem>();
        for (ReturnOrderLineItem l : lines) {
            if (l.ReturnOrderId != lines[0].ReturnOrderId) throw new BadInputException('Refused: one return order at a time');
            if (l.ReturnOrder.Status == 'Closed' || l.ReturnOrder.Status == 'Canceled') throw new BadInputException('Refused: the return order is closed or cancelled');
            if (l.QuantityReceived != null && l.QuantityReceived > 0) throw new BadInputException('Refused: some of that line has been received');
            Integer q = want.get(String.valueOf(l.Id));
            if (q == null) throw new BadInputException('Refused: name each return order line by its 18-character Id');
            if (l.QuantityExpected == null || q >= l.QuantityExpected) throw new BadInputException('Refused: an expected quantity only goes down');
            upd.add(new ReturnOrderLineItem(Id = l.Id, QuantityExpected = q));
        }
        Savepoint sp = Database.setSavepoint();
        try {
            Database.update(upd, AccessLevel.USER_MODE);
        } catch (Exception e) {
            Database.rollback(sp);
            return new Map<String, Object>{ 'compositeResponse' => new List<Object>{ new Map<String, Object>{ 'referenceId' => 'q1', 'httpStatusCode' => 400, 'body' => errors('ACTION_FAILED', e.getMessage()) } } };
        }
        List<Object> out = new List<Object>();
        for (Integer i = 0; i < steps.size(); i++) out.add(new Map<String, Object>{ 'referenceId' => 'q' + (i + 1), 'httpStatusCode' => 204, 'body' => null });
        return new Map<String, Object>{ 'compositeResponse' => out };
    }

    // Mark fulfilled: a fulfillment order a warehouse has (activated or in progress, not a store pickup) set to Fulfilled, all or
    // nothing, with the shipment it went out in when there is one. Checked step by step against the shape om-actions.js sends:
    // the fulfillment order read (fo), its Shipment (ship), one ShipmentItem per line (i1…), then Fulfilled (done); or done alone.
    // The shipment's order, location, delivery method and ship-to come from the fulfillment order as read here, never from the
    // request, and its items are every line with something on it, all of each, once. Answered like a composite request.
    static final String NOT_FULFIL = 'Refused: not the fulfilment this app sends', WHOLE_FO = 'Refused: the shipment takes every item on the fulfillment order, all of each';
    @TestVisible
    static Map<String, Object> fulfil(Map<String, Object> body) {
        if (body.keySet() != new Set<String>{ 'allOrNone', 'compositeRequest' } || body.get('allOrNone') != true) throw new BadInputException(NOT_FULFIL);
        List<Object> steps = items(body.get('compositeRequest'));
        if (steps.isEmpty() || steps.size() == 2 || steps.size() == 3 || steps.size() > MAX_INPUTS + 3) throw new BadInputException(NOT_FULFIL);
        String id = fulfilOrderId(steps[steps.size() - 1]);
        Shipment ship = null;
        List<ShipmentItem> lines = new List<ShipmentItem>();
        if (steps.size() > 1) {
            checkFulfilRead(steps[0], id);
            ship = fulfilShipment(steps[1], id);
            for (Integer i = 2; i < steps.size() - 1; i++) lines.add(fulfilShipmentItem(steps[i], i - 1));
        }
        FulfillmentOrder fo = fulfilWarehouseOrder(id);
        if (ship != null) linkFulfilShipment(ship, lines, fo);
        return saveFulfilment(fo, ship, lines);
    }

    static String fulfilOrderId(Object step) {
        Map<String, Object> done = asMap(step), doneBody = asMap(done.get('body'));
        Matcher url = FULFIL_URL.matcher(done.get('url') instanceof String ? (String) done.get('url') : '');
        if (done.keySet() != new Set<String>{ 'method', 'url', 'referenceId', 'body' } || done.get('method') != 'PATCH' || done.get('referenceId') != 'done' || !url.matches() || url.group(2) != null
            || doneBody.keySet() != new Set<String>{ 'Status' } || doneBody.get('Status') != FULFILLED) throw new BadInputException(NOT_FULFIL);
        return url.group(1);
    }

    static void checkFulfilRead(Object step, String id) {
        Map<String, Object> read = asMap(step);
        Matcher url = FULFIL_URL.matcher(read.get('url') instanceof String ? (String) read.get('url') : '');
        if (read.keySet() != new Set<String>{ 'method', 'url', 'referenceId' } || read.get('method') != 'GET' || read.get('referenceId') != 'fo' || !url.matches() || url.group(1) != id
            || url.group(2) == null || new Set<String>(url.group(2).removeStart('?fields=').split(',')) != new Set<String>(SHIPMENT_COPY.values())) throw new BadInputException(NOT_FULFIL);
    }

    static Shipment fulfilShipment(Object step, String id) {
        Map<String, Object> fields = shipmentStep(step, 'POST', 'Shipment', 'ship', SHIPMENT_FIELDS);
        if (fields.get('FulfillmentOrderId') != id || fields.get('Status') != 'Shipped') throw new BadInputException('Refused: a shipment for this fulfillment order, as Shipped');
        for (String k : SHIPMENT_COPY.keySet()) {
            if (fields.get(k) != '@{fo.' + SHIPMENT_COPY.get(k) + '}') throw new BadInputException('Refused: a shipment takes its ' + k + ' from the fulfillment order');
        }
        Shipment ship = new Shipment(Status = 'Shipped', TrackingNumber = optional(fields.get('TrackingNumber')));
        if (fields.containsKey('Provider')) ship.Provider = statusValue(fields.get('Provider'));
        if (fields.containsKey('TrackingUrl')) {
            String link = text(fields.get('TrackingUrl'));
            if (!TRACKING_URL.matcher(link).matches()) throw new BadInputException('Refused: use an HTTPS tracking link from UPS, FedEx, or USPS');
            ship.TrackingUrl = link;
        }
        if (fields.containsKey('ExpectedDeliveryDate')) {
            String day = text(fields.get('ExpectedDeliveryDate'));
            if (!DELIVERY_DAY.matcher(day).matches()) throw new BadInputException('Refused: an expected delivery is a day, at noon UTC');
            ship.ExpectedDeliveryDate = (Datetime) JSON.deserialize('"' + day + '"', Datetime.class);
        }
        return ship;
    }

    static ShipmentItem fulfilShipmentItem(Object step, Integer lineNumber) {
        Map<String, Object> fields = shipmentStep(step, 'POST', 'ShipmentItem', 'i' + lineNumber, SHIPMENT_ITEM_FIELDS);
        if (fields.get('ShipmentId') != '@{ship.id}') throw new BadInputException('Refused: an item goes on the shipment made with it');
        if (fields.containsKey('Product2Id')) anId(fields.get('Product2Id'), 'product');
        return new ShipmentItem(FulfillmentOrderLineItemId = anId(fields.get('FulfillmentOrderLineItemId'), 'fulfillment order line'), OrderItemSummaryId = anId(fields.get('OrderItemSummaryId'), 'line'),
            Quantity = count(fields.get('Quantity'), 1));
    }

    static FulfillmentOrder fulfilWarehouseOrder(String id) {
        List<FulfillmentOrder> fos = [SELECT Id, StatusCategory, Type, OrderSummaryId, FulfilledFromLocationId, DeliveryMethodId, FulfilledToName, FulfilledToStreet, FulfilledToCity, FulfilledToState,
            FulfilledToPostalCode, FulfilledToCountry, (SELECT Id, OrderItemSummaryId, Product2Id, Quantity, TypeCode FROM FulfillmentOrderLineItems) FROM FulfillmentOrder WHERE Id = :id WITH USER_MODE LIMIT 1];
        if (fos.isEmpty()) throw new BadInputException('Refused: no such fulfillment order');
        FulfillmentOrder fo = fos[0];
        String category = String.valueOf(fo.StatusCategory).toUpperCase();
        if (category != 'ACTIVATED' && category != 'FULFILLING') throw new BadInputException('Refused: only a fulfillment order a warehouse has, not yet shipped or cancelled, is marked fulfilled');
        if (fo.Type != null && fo.Type.containsIgnoreCase('pickup')) throw new BadInputException('Refused: a store pickup closes as Picked Up, at the store');
        return fo;
    }

    static void linkFulfilShipment(Shipment ship, List<ShipmentItem> lines, FulfillmentOrder fo) {
        Map<Id, FulfillmentOrderLineItem> onIt = new Map<Id, FulfillmentOrderLineItem>();
        for (FulfillmentOrderLineItem l : fo.FulfillmentOrderLineItems) if (l.TypeCode == 'Product' && l.Quantity != null && l.Quantity > 0) onIt.put(l.Id, l);
        Set<Id> seen = new Set<Id>();
        for (ShipmentItem x : lines) {
            FulfillmentOrderLineItem l = onIt.get(x.FulfillmentOrderLineItemId);
            if (l == null || !seen.add(l.Id) || l.OrderItemSummaryId != x.OrderItemSummaryId || l.Quantity != x.Quantity) throw new BadInputException(WHOLE_FO);
            x.Product2Id = l.Product2Id;
        }
        if (seen.size() != onIt.size()) throw new BadInputException(WHOLE_FO);
        if (!canLinkShipment()) {
            throw new BadInputException('Refused: this org cannot link a shipment to a fulfillment order');
        }
        ship.FulfillmentOrderId = fo.Id;
        ship.OrderSummaryId = fo.OrderSummaryId;
        ship.SourceLocationId = fo.FulfilledFromLocationId;
        ship.DeliveryMethodId = fo.DeliveryMethodId;
        ship.ShipToName = fo.FulfilledToName;
        ship.ShipToStreet = fo.FulfilledToStreet;
        ship.ShipToCity = fo.FulfilledToCity;
        ship.ShipToState = fo.FulfilledToState;
        ship.ShipToPostalCode = fo.FulfilledToPostalCode;
        ship.ShipToCountry = fo.FulfilledToCountry;
    }

    static Map<String, Object> saveFulfilment(FulfillmentOrder fo, Shipment ship, List<ShipmentItem> lines) {
        Savepoint sp = Database.setSavepoint();
        try {
            if (ship != null) {
                Database.insert(ship, AccessLevel.USER_MODE);
                for (ShipmentItem x : lines) x.ShipmentId = ship.Id;
                Database.insert(lines, AccessLevel.USER_MODE);
            }
            Database.update(new FulfillmentOrder(Id = fo.Id, Status = FULFILLED), AccessLevel.USER_MODE);
        } catch (Exception e) {
            Database.rollback(sp);
            return new Map<String, Object>{ 'compositeResponse' => new List<Object>{ new Map<String, Object>{ 'referenceId' => ship != null ? 'ship' : 'done', 'httpStatusCode' => 400, 'body' => errors('ACTION_FAILED', e.getMessage()) } } };
        }
        List<Object> out = new List<Object>();
        if (ship != null) {
            out.add(new Map<String, Object>{ 'referenceId' => 'fo', 'httpStatusCode' => 200, 'body' => new Map<String, Object>{ 'Id' => fo.Id } });
            out.add(new Map<String, Object>{ 'referenceId' => 'ship', 'httpStatusCode' => 201, 'body' => new Map<String, Object>{ 'id' => ship.Id } });
            for (Integer n = 0; n < lines.size(); n++) out.add(new Map<String, Object>{ 'referenceId' => 'i' + (n + 1), 'httpStatusCode' => 201, 'body' => new Map<String, Object>{ 'id' => lines[n].Id } });
        }
        out.add(new Map<String, Object>{ 'referenceId' => 'done', 'httpStatusCode' => 204, 'body' => null });
        return new Map<String, Object>{ 'compositeResponse' => out };
    }

    @TestVisible static Boolean canLinkShipment() {
        // In some OMS orgs Apex describes this field even though SOQL does not expose it.
        try {
            Database.query('SELECT FulfillmentOrderId FROM Shipment LIMIT 0', AccessLevel.USER_MODE);
            return true;
        } catch (QueryException e) {
            return false;
        }
    }

    // One step of Mark fulfilled's shipment: its method, object and reference, and no field outside the list.
    static Map<String, Object> shipmentStep(Object o, String method, String sobjectName, String ref, Set<String> fields) {
        Map<String, Object> m = asMap(o);
        Matcher u = SHIPMENT_URL.matcher(m.get('url') instanceof String ? (String) m.get('url') : '');
        if (m.keySet() != new Set<String>{ 'method', 'url', 'referenceId', 'body' } || m.get('method') != method || m.get('referenceId') != ref || !u.matches() || u.group(1) != sobjectName)
            throw new BadInputException(NOT_FULFIL);
        Map<String, Object> b = asMap(m.get('body'));
        for (String k : b.keySet()) if (!fields.contains(k)) throw new BadInputException('Refused: a shipment doesn\'t set ' + k);
        return b;
    }

    // ---------- the cart's standard actions ----------
    // One invocation per input, answered like the REST API: [{isSuccess, outputValues, errors: [{message}]}].
    @TestVisible
    static List<Object> cartAction(String name, Object inputs) {
        return cartAction(name, inputs, null);
    }

    static List<Object> cartAction(String name, Object inputs, Map<String, Object> scope) {
        List<Map<String, Object>> calls = cartInputs(name, inputs);
        Map<Integer, String> denied = calls.size() > 1 ? guardCartBatch(name, calls) : new Map<Integer, String>();
        Boolean single = calls.size() == 1;
        List<Object> out = new List<Object>();
        Set<Id> closedCarts = new Set<Id>();
        for (Integer i = 0; i < calls.size(); i++) out.add(cartResult(name, calls[i], single, denied.get(i), scope, closedCarts));
        SomServicePayment.closeExchangeCarts(closedCarts);
        return out;
    }

    private static List<Map<String, Object>> cartInputs(String name, Object inputs) {
        List<Object> rows = items(inputs);
        if (rows.size() > MAX_INPUTS) throw new BadInputException('At most ' + MAX_INPUTS + ' inputs at a time');
        Set<String> allowedInputs = CART_ACTIONS.get(name);
        // Every input is checked before the first one runs, so bad input never leaves half the rows done.
        List<Map<String, Object>> calls = new List<Map<String, Object>>();
        for (Object o : rows) {
            Map<String, Object> m = asMap(o), params = new Map<String, Object>();
            for (String k : m.keySet()) {
                if (!allowedInputs.contains(k)) throw new BadInputException(name + ' takes no input ' + k);
                params.put(k, cartValue(k, m.get(k)));
            }
            calls.add(params);
        }
        return calls;
    }

    private static Map<String, Object> cartResult(String name, Map<String, Object> params, Boolean single, String denial, Map<String, Object> scope, Set<Id> closedCarts) {
        // A row that fails answers for itself, as the REST API does, instead of hiding the rows already done.
        try {
            if (denial != null) throw new SomServicePayNow.PayNowException(denial);
            if (single) guardCartMutation(name, params);
            return new Map<String, Object>{ 'isSuccess' => true, 'errors' => new List<Object>(), 'outputValues' => runCart(name, params, scope, closedCarts) };
        } catch (Exception e) {
            Map<String, Object> err = new Map<String, Object>{ 'message' => e.getMessage() };
            if (e instanceof AuthorizeException) err.put('errorCode', 'NEEDS_AUTHORIZATION');
            if (e instanceof SomServicePayNow.PayNowException) err.put('errorCode', 'PAY_NOW_REFUSED');
            return new Map<String, Object>{ 'isSuccess' => false, 'outputValues' => null, 'errors' => new List<Object>{ err } };
        }
    }

    // Apex can't run most of these standard actions ("isn't a valid action type", a demo org, 2026-10-14), so each runs through
    // its typed ConnectApi method and answers with the action's own output names, as the page reads them. The cart API prices
    // each item as it goes in, so pricing has no background operation to start. registerGuestBuyer runs as an action. Copying
    // an order into a cart has no Apex method; the page builds the cart from the order's lines instead.
    static Map<String, Object> runCart(String name, Map<String, Object> p, Map<String, Object> scope, Set<Id> closedCarts) {
        String ws = (String) p.get('webStoreId'), acct = (String) p.get('effectiveAccountId');
        switch on name {
            when 'createCart' {
                ConnectApi.CartInput input = (ConnectApi.CartInput) p.get('cartInput');
                Object exchangeOrder = scope?.get('exchangeOrderSummaryId');
                ConnectApi.CartSummary cart = exchangeOrder == null
                    ? ConnectApi.CommerceCart.createCart(ws, input)
                    : SomServicePayment.createExchangeCart(anId(exchangeOrder, 'exchange order'), ws, input);
                return new Map<String, Object>{ 'cartSummary' => typed(cart) };
            }
            when 'addCartItem' {
                return new Map<String, Object>{ 'cartItem' => typed(ConnectApi.CommerceCart.addItemToCart(ws, acct, (String) p.get('cartStateOrId'), (ConnectApi.CartItemInput) p.get('cartItemInput'))) };
            }
            when 'updateCartItem' {
                return new Map<String, Object>{ 'cartItem' => typed(ConnectApi.CommerceCart.updateCartItem(ws, acct, (String) p.get('cartStateOrId'), (String) p.get('cartItemId'), (ConnectApi.CartItemInput) p.get('cartItemInput'))) };
            }
            when 'deleteCart' {
                String cartRef = (String) p.get('cartStateOrId');
                ConnectApi.CommerceCart.deleteCart(ws, acct, cartRef);
                if (cartRef != 'active' && cartRef != 'current') closedCarts.add((Id) cartRef);
                return new Map<String, Object>();
            }
            when 'priceCart' {
                // Only the REST action prices (and taxes) a B2C Commerce cart in full, so it goes through the named credential.
                HttpResponse r;
                try {
                    r = self('POST', '/actions/standard/priceCart', new Map<String, Object>{ 'inputs' => new List<Object>{ new Map<String, Object>{ 'cartId' => p.get('cartId') } } });
                } catch (Exception e) {
                    if (notAuthorized(e)) throw new AuthorizeException(AUTHORIZE);
                    throw new BadInputException(e.getMessage());
                }
                if (r.getStatusCode() == 401) throw new AuthorizeException(AUTHORIZE);
                List<Object> rows = r.getStatusCode() < 300 ? (List<Object>) JSON.deserializeUntyped(r.getBody()) : null;
                Map<String, Object> row = rows == null || rows.isEmpty() ? null : (Map<String, Object>) rows[0];
                if (row == null || row.get('isSuccess') != true) throw new BadInputException('The store couldn\'t price the cart: ' + (r.getStatusCode() < 300 ? JSON.serialize(row == null ? null : row.get('errors')) : r.getBody().left(300)));
                return row.get('outputValues') instanceof Map<String, Object> ? (Map<String, Object>) row.get('outputValues') : new Map<String, Object>();
            }
            when 'createInvRsvForCart' {
                ConnectApi.CartInventoryReservationOutputRepresentation r = ConnectApi.CommerceCart.upsertInventoryReservation(ws, (String) p.get('activeCartOrId'), acct,
                    (ConnectApi.CartInventoryReservationInputRepresentation) p.get('cartInventoryReservationInputRepresentation'));
                if (r.success == false) throw new BadInputException(r.errorMessage == null ? 'The stock wasn\'t held' : r.errorMessage);
                return new Map<String, Object>{ 'cartInventoryReservationOutputRepresentation' => typed(r) };
            }
            when 'deleteInvRsvForCart' {
                ConnectApi.CommerceCart.deleteInventoryReservation(ws, (String) p.get('activeCartOrId'), acct);
                return new Map<String, Object>();
            }
            when 'previewCartToExchangeOrder' {
                return new Map<String, Object>{ 'previewCartToExchangeOrderOutput' => typed(ConnectApi.Exchanges.previewCartToExchangeOrder((ConnectApi.PreviewCartToExchangeOrderInputRepresentation) p.get('previewCartToExchangeOrderInput'))) };
            }
            when 'submitCartToExchangeOrder' {
                ConnectApi.SubmitCartToExchangeOrderInputRepresentation input = (ConnectApi.SubmitCartToExchangeOrderInputRepresentation) p.get('submitCartToExchangeOrderInput');
                SomServicePayment.checkExchangePayment(input);
                ConnectApi.SubmitCartToExchangeOrderOutputRepresentation result = ConnectApi.Exchanges.submitCartToExchangeOrder(input);
                if (result?.success == true) closedCarts.add((Id) input.exchangeCartId);
                return new Map<String, Object>{ 'submitCartToExchangeOrderOutput' => typed(result) };
            }
            when 'orderToCartAction' {
                throw new BadInputException('Copying an order into a cart isn\'t available inside Salesforce');
            }
            when else { // registerGuestBuyer
                Invocable.Action a = Invocable.Action.createStandardAction(name);
                for (String k : p.keySet()) a.setInvocationParameter(k, p.get(k));
                Invocable.Action.Result r = a.invoke()[0];
                if (!r.isSuccess()) throw new BadInputException(r.getErrors() == null || r.getErrors().isEmpty() ? 'No reason given' : r.getErrors()[0].getMessage());
                return r.getOutputParameters() == null ? new Map<String, Object>() : (Map<String, Object>) JSON.deserializeUntyped(JSON.serialize(r.getOutputParameters()));
            }
        }
    }

    @TestVisible static void guardCartMutation(String name, Map<String, Object> params) {
        SomServicePayNow.CartMutation target = cartMutation(name, params, true);
        if (target != null) SomServicePayNow.requireEditableCart(target);
    }

    @TestVisible static Map<Integer, String> guardCartBatch(String name, List<Map<String, Object>> calls) {
        List<SomServicePayNow.CartMutation> targets = new List<SomServicePayNow.CartMutation>();
        for (Map<String, Object> params : calls) targets.add(cartMutation(name, params, false));
        return SomServicePayNow.cartMutationDenials(targets);
    }

    private static SomServicePayNow.CartMutation cartMutation(String name, Map<String, Object> p, Boolean resolveAlias) {
        String ws = (String) p.get('webStoreId'), acct = (String) p.get('effectiveAccountId');
        String cartKey;
        switch on name {
            when 'addCartItem', 'updateCartItem', 'deleteCart' { cartKey = 'cartStateOrId'; }
            when 'priceCart' { cartKey = 'cartId'; }
            when 'createInvRsvForCart', 'deleteInvRsvForCart' { cartKey = 'activeCartOrId'; }
            when 'submitCartToExchangeOrder' {
                ConnectApi.SubmitCartToExchangeOrderInputRepresentation input = (ConnectApi.SubmitCartToExchangeOrderInputRepresentation) p.get('submitCartToExchangeOrderInput');
                return new SomServicePayNow.CartMutation(input?.exchangeCartId, null, null);
            }
            when else { return null; }
        }
        String cart = (String) p.get(cartKey);
        if (cart == 'active' || cart == 'current') {
            // Each alias would need its own Commerce call. Resolve once for the supported single-input caller.
            if (!resolveAlias) throw new BadInputException('Use explicit cart IDs when sending more than one cart mutation.');
            cart = ConnectApi.CommerceCart.getCartSummary(ws, acct, cart)?.cartId;
            p.put(cartKey, cart);
        }
        return new SomServicePayNow.CartMutation(cart, ws, acct);
    }

    // The two typed inputs become their ConnectApi classes; every other cart input is an Id ("active"/"current" for a cart).
    @TestVisible
    static Object cartValue(String key, Object v) {
        if (key == 'cartInput') {
            Map<String, Object> m = asMap(v);
            ConnectApi.CartInput c = new ConnectApi.CartInput();
            c.effectiveAccountId = anId(m.get('effectiveAccountId'), 'account');
            if (m.get('orderOwnerId') != null) c.orderOwnerId = anId(m.get('orderOwnerId'), 'buyer user');
            Object cartCurrency = m.get('currencyIsoCode');
            if (cartCurrency != null) {
                if (!(cartCurrency instanceof String) || !Pattern.matches('[A-Z]{3}', (String) cartCurrency)) throw new BadInputException('Bad cart currency');
                c.currencyIsoCode = (String) cartCurrency;
            }
            return c;
        }
        if (key == 'cartItemInput') {
            Map<String, Object> m = asMap(v);
            ConnectApi.CartItemInput i = new ConnectApi.CartItemInput();
            if (m.get('productId') != null) { i.productId = anId(m.get('productId'), 'product'); i.type = ConnectApi.CartItemType.Product; }
            i.quantity = String.valueOf(Integer.valueOf(String.valueOf(m.get('quantity'))));
            return i;
        }
        if (key == 'cartInventoryReservationInputRepresentation') {
            ConnectApi.CartInventoryReservationInputRepresentation r = new ConnectApi.CartInventoryReservationInputRepresentation();
            Integer secs = Integer.valueOf(String.valueOf(asMap(v).get('durationInSeconds')));
            if (secs < 60 || secs > 3600) throw new BadInputException('Hold the stock for 1 to 60 minutes');
            r.durationInSeconds = secs;
            return r;
        }
        return exchangeInputOrId(key, v);
    }

    static Object exchangeInputOrId(String key, Object v) {
        if (key == 'previewCartToExchangeOrderInput') {
            Map<String, Object> m = asMap(v);
            ConnectApi.PreviewCartToExchangeOrderInputRepresentation x = new ConnectApi.PreviewCartToExchangeOrderInputRepresentation();
            x.exchangeCartId = anId(m.get('exchangeCartId'), 'cart');
            x.orderSummaryId = anId(m.get('orderSummaryId'), 'order');
            x.referenceId = anId(m.get('referenceId'), 'return order');
            return x;
        }
        if (key == 'submitCartToExchangeOrderInput') {
            Map<String, Object> m = asMap(v);
            ConnectApi.SubmitCartToExchangeOrderInputRepresentation x = new ConnectApi.SubmitCartToExchangeOrderInputRepresentation();
            x.exchangeCartId = anId(m.get('exchangeCartId'), 'cart');
            x.orderSummaryId = anId(m.get('orderSummaryId'), 'order');
            x.referenceId = anId(m.get('referenceId'), 'return order');
            Object type = m.get('reservationType');
            if (type != 'FULL' && type != 'NONE') throw new BadInputException('Unknown reservation type');
            x.reservationType = (String) type;
            // Replacements that cost more: the hold taken for them (SomServicePayment checked it against this exchange's preview).
            Object paymentInfo = m.get('paymentInfoList');
            if (paymentInfo != null) x.paymentInfoList = exchangePayments(paymentInfo);
            return x;
        }
        if ((key == 'cartStateOrId' || key == 'activeCartOrId') && (v == 'active' || v == 'current')) return v;
        return anId(v, key);
    }

    static List<ConnectApi.PaymentInfoInputRepresentation> exchangePayments(Object paymentInfo) {
        List<Object> infos = items(paymentInfo);
        if (infos.size() > 1) throw new BadInputException('An exchange takes one payment');
        List<ConnectApi.PaymentInfoInputRepresentation> payments = new List<ConnectApi.PaymentInfoInputRepresentation>();
        for (Object pi : infos) {
            Map<String, Object> p = asMap(pi);
            for (String k : p.keySet()) if (!PAYMENT_INFO.contains(k)) throw new BadInputException(REFUSED_PREFIX + k + ' in an exchange’s payment');
            ConnectApi.PaymentInfoInputRepresentation i = new ConnectApi.PaymentInfoInputRepresentation();
            i.paymentAuthorizationId = anId(p.get('paymentAuthorizationId'), 'payment authorization');
            i.paymentMethodId = anId(p.get('paymentMethodId'), 'payment method');
            Object gatewayLog = p.get('lastPaymentGatewayLogId');
            if (gatewayLog != null) i.lastPaymentGatewayLogId = anId(gatewayLog, 'gateway log');
            payments.add(i);
        }
        return payments;
    }

    // ---------- checks ----------
    @TestVisible
    static String anId(Object v, String what) {
        if (!(v instanceof String) || !Pattern.matches(ID, (String) v)) throw new BadInputException('Bad ' + what + ' Id');
        return (String) v;
    }
    static Decimal changeNumber(Object v) {
        if (!(v instanceof Decimal || v instanceof Integer || v instanceof Double || v instanceof Long)) throw new BadInputException('Expected a numeric change amount or quantity');
        return Decimal.valueOf(String.valueOf(v));
    }
    static Double amount(Object v) {
        if (!(v instanceof Decimal || v instanceof Integer || v instanceof Double || v instanceof Long)) throw new BadInputException('Expected a number');
        return Double.valueOf(v);
    }
    static String text(Object v) {
        if (!(v instanceof String) || String.isBlank((String) v)) throw new BadInputException('Expected text');
        return ((String) v).left(255);
    }
    static String optional(Object v) { return v == null ? null : text(v); }
    // A note or description: kept whole, up to a long text field's length.
    static String longText(Object v) {
        if (!(v instanceof String) || ((String) v).length() > NOTE_MAX) throw new BadInputException('Expected text of at most ' + NOTE_MAX + ' characters');
        return (String) v;
    }
    static String statusValue(Object v) {
        if (!(v instanceof String) || !STATUS_RE.matcher((String) v).matches()) throw new BadInputException('Refused: not a status this app sets');
        return (String) v;
    }
    // A whole quantity, at least min.
    static Integer count(Object v, Integer min) {
        if (!(v instanceof Integer || v instanceof Long || v instanceof Decimal || v instanceof Double)) throw new BadInputException('Expected a number');
        Decimal d = Decimal.valueOf(String.valueOf(v));
        if (d.stripTrailingZeros().scale() > 0 || d < min || d > 9999) throw new BadInputException('Expected a whole number from ' + min + ' to 9999');
        return d.intValue();
    }
    static Object typed(Object o) { return JSON.deserializeUntyped(JSON.serialize(o)); }
    static List<Object> listOrEmpty(Object v) { return v == null ? new List<Object>() : (List<Object>) (v instanceof List<Object> ? v : items(v)); }
    static List<Object> items(Object v) {
        if (!(v instanceof List<Object>) || ((List<Object>) v).isEmpty()) throw new BadInputException('Expected at least one item');
        return (List<Object>) v;
    }
    static Map<String, Object> asMap(Object v) {
        if (!(v instanceof Map<String, Object>)) throw new BadInputException('Expected an object');
        return (Map<String, Object>) v;
    }

    static List<Map<String, String>> errors(String code, String message) {
        return new List<Map<String, String>>{ new Map<String, String>{ 'errorCode' => code, 'message' => message } };
    }
    static void reply(RestResponse res, Integer status, Object body) {
        res.statusCode = 200; // the call reached Salesforce; the action's own status travels in the body, as om-actions.js expects
        res.responseBody = Blob.valueOf(JSON.serialize(new Map<String, Object>{ 'status' => status, 'body' => body }));
    }

    // The named credential: one call to this org's own REST API as the signed-in agent.
    @TestVisible
    static Set<String> connectFieldsFor(String method, String path) {
        for (List<Object> c : CONNECT) if (c[0] == method && ((Pattern) c[1]).matcher(path).matches()) return (Set<String>) c[2];
        for (List<Object> c : CONNECT_READS) if (c[0] == method && ((Pattern) c[1]).matcher(path).matches()) return (Set<String>) c[2];
        return null;
    }
    // A read's fields inside its fields (CONNECT_READS' fourth column), or null.
    static Map<String, Set<String>> nestedFor(String method, String path) {
        for (List<Object> c : CONNECT_READS) if (c[0] == method && ((Pattern) c[1]).matcher(path).matches() && c.size() > 3) return (Map<String, Set<String>>) c[3];
        return null;
    }
    // Each listed field is an object, or a list of objects, holding only its own fields.
    static Map<String, Object> only(Map<String, Object> body, Map<String, Set<String>> nested) {
        if (nested == null) return body;
        for (String k : nested.keySet()) {
            Object v = body.get(k);
            List<Object> items = v == null ? new List<Object>() : v instanceof List<Object> ? (List<Object>) v : new List<Object>{ v };
            for (Object x : items) checkNestedFields(k, x, nested.get(k));
        }
        return body;
    }
    static void checkNestedFields(String k, Object x, Set<String> fields) {
        if (!(x instanceof Map<String, Object>)) throw refusedField(k);
        for (String f : ((Map<String, Object>) x).keySet()) if (!fields.contains(f)) throw refusedField(k + '.' + f);
    }
    static BadInputException refusedField(String key) {
        return new BadInputException(REFUSED_PREFIX + key + ' in this call');
    }
    static Map<String, Object> only(Map<String, Object> body, Set<String> fields) {
        for (String k : body.keySet()) if (!fields.contains(k)) throw refusedField(k);
        return body;
    }
    static HttpResponse self(String method, String path, Map<String, Object> body) {
        HttpRequest r = new HttpRequest();
        r.setEndpoint(SELF + path);
        r.setMethod(method);
        r.setHeader('Accept', JSON_CONTENT_TYPE);
        if (method != 'GET') {
            r.setHeader(CONTENT_TYPE, JSON_CONTENT_TYPE);
            r.setBody(JSON.serialize(body));
        }
        r.setTimeout(120000);
        return new Http().send(r);
    }
    // The agent hasn't authorized the named credential yet (or it was revoked).
    static Boolean notAuthorized(Exception e) {
        String m = String.valueOf(e.getMessage());
        return e instanceof CalloutException && (m.containsIgnoreCase('credential') || m.containsIgnoreCase('authenticat') || m.containsIgnoreCase('principal'));
    }

    public class BadInputException extends Exception {}
    public class StatusConflictException extends Exception {}
    public class AuthorizeException extends Exception {}
}
