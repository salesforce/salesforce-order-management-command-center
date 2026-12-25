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
// SomServiceActions refuses what the app doesn't send, checks input before any action runs, and builds the typed inputs
// Order Management and the cart expect. The actions themselves need real orders and carts, so they're exercised against an
// org by hand (preview first); here a call with made-up Ids must fail cleanly with the action's own error. The record writes
// run on records made here (return orders, fulfillment orders, process exceptions, cases, customers), and a reship on an
// order the org already has (SeeAllData), since no order can be made in a test; a test keeps nothing it writes.
@IsTest
private class SomServiceActionsTest {
    static final String OS = '1Os000000000013CAA', LINE = '10u000000000014AAA', STORE = '0ZEB0000000H6ZjOAK', ACCOUNT_ID = '001000000000017AAA';
    static final String RO = '0RO000000000018GAA', RL = '0RL000000000019GAA', FO = '0a3000000000001AAA', FL = '0a4000000000020AAA', LOC = '131000000000021AAA', DM = '2Dm000000000022CAA', CART = '0a6000000000016AAA';
    static final String V = '/services/data/v68.0/sobjects/';

    static Map<String, Object> post(Object body) {
        RestContext.request = new RestRequest();
        RestContext.response = new RestResponse();
        RestContext.request.requestURI = '/services/apexrest/somservice/call';
        RestContext.request.httpMethod = 'POST';
        RestContext.request.requestBody = Blob.valueOf(body instanceof String ? (String) body : JSON.serialize(body));
        SomServiceActions.call();
        System.assertEquals(200, RestContext.response.statusCode);
        return (Map<String, Object>) JSON.deserializeUntyped(RestContext.response.responseBody.toString());
    }
    static String message(Map<String, Object> r) {
        return (String) ((Map<String, Object>) ((List<Object>) r.get('body'))[0]).get('message');
    }

    @IsTest
    static void refusesWhatTheAppDoesNotSend() {
        System.assertEquals(400, post('not json').get('status'));
        System.assertEquals(400, post(new Map<String, Object>{ 'method' => 'DELETE', 'path' => '/commerce/order-management/order-summaries/' + OS + '/actions/submit-cancel' }).get('status'));
        for (String path : new List<String>{ '/sobjects/Account', '/commerce/order-management/order-summaries/' + OS + '/actions/submit-nonsense',
                '/commerce/fulfillment/fulfillment-orders/' + FO + '/actions/create-invoice', '/sobjects/ReturnOrder/' + RO,
                '/actions/standard/createReturnOrder', '/commerce/order-management/order-summaries/bad/actions/preview-cancel', '/query?q=SELECT+Id+FROM+Account' }) {
            Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => path, 'body' => new Map<String, Object>() });
            System.assertEquals(400, r.get('status'), path);
            System.assert(message(r).startsWith('Refused'), path);
        }
    }

    @IsTest
    static void payNowRelayOnlyAcceptsScopedRequests() {
        System.assertEquals(200, post(new Map<String, Object>{ 'method' => 'GET', 'path' => '/paynow/stores' }).get('status'));
        Map<String, Object> legacy = post(new Map<String, Object>{
            'method' => 'POST', 'path' => '/sobjects/PaymentLink', 'body' => new Map<String, Object>{ 'Status' => 'Active' }
        });
        System.assertEquals(400, legacy.get('status'));
        System.assertEquals('Refused: not a call this app makes', message(legacy));
        Map<String, Object> create = post(new Map<String, Object>{
            'method' => 'POST', 'path' => '/sobjects/PaymentLink',
            'body' => new Map<String, Object>{ 'PaymentMethodSetId' => '0WN000000000001' }
        });
        System.assertEquals('Invalid Pay Now link request.', message(create));
        Map<String, Object> disable = post(new Map<String, Object>{
            'method' => 'PATCH', 'path' => '/sobjects/PaymentLink/12f000000000001',
            'body' => new Map<String, Object>{ 'Status' => 'Active' }
        });
        System.assertEquals('Only disabling a Pay Now link is allowed.', message(disable));
    }

    @IsTest
    static void checksInputBeforeAnyActionRuns() {
        SomServicePolicy.testFacts = new SomServicePolicy.Facts();
        String cancel = '/commerce/order-management/order-summaries/' + OS + '/actions/preview-cancel';
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => cancel, 'body' => new Map<String, Object>{
            'changeItems' => new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => 'x\' OR 1', 'quantity' => 1, 'reason' => 'Other' } } } });
        System.assertEquals('Bad line Id', message(r));
        r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => cancel, 'body' => new Map<String, Object>{ 'changeItems' => new List<Object>() } });
        System.assertEquals('Expected at least one item', message(r));
        r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/actions/standard/createCart', 'body' => new Map<String, Object>{
            'inputs' => new List<Object>{ new Map<String, Object>{ 'webStoreId' => STORE, 'cartInput' => new Map<String, Object>{ 'effectiveAccountId' => ACCOUNT_ID }, 'userId' => ACCOUNT_ID } } } });
        System.assertEquals('createCart takes no input userId', message(r));
    }

    @IsTest
    static void buildsTheTypedInputs() {
        ConnectApi.ChangeInputRepresentation c = SomServiceActions.changeInput(new Map<String, Object>{ 'changeItems' => new List<Object>{
            new Map<String, Object>{ 'orderItemSummaryId' => LINE, 'quantity' => 2, 'reason' => 'Wrong Quantity', 'shippingReductionFlag' => true } } });
        System.assertEquals(LINE, c.changeItems[0].orderItemSummaryId);
        System.assert(c.changeItems[0].quantity == 2, 'quantity');
        System.assertEquals(true, c.changeItems[0].shippingReductionFlag);

        ConnectApi.AdjustOrderItemSummaryInputRepresentation a = SomServiceActions.adjustInput(new Map<String, Object>{ 'allocatedItemsChangeOrderType' => 'InFulfillment',
            'adjustItems' => new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => LINE, 'adjustmentType' => 'Percentage', 'amount' => -10, 'reason' => 'Damaged', 'description' => 'Late' } } });
        System.assertEquals('Percentage', a.adjustItems[0].adjustmentType);
        System.assert(a.adjustItems[0].amount == -10, 'amount');
        try {
            SomServiceActions.adjustInput(new Map<String, Object>{ 'adjustItems' => new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => LINE, 'adjustmentType' => 'Free', 'amount' => -1, 'reason' => 'x' } } });
            System.assert(false, 'an unknown adjustment type must be refused');
        } catch (SomServiceActions.BadInputException e) {
            System.assertEquals('Unknown adjustment type', e.getMessage());
        }

        ConnectApi.CartInput ci = (ConnectApi.CartInput) SomServiceActions.cartValue('cartInput', new Map<String, Object>{ 'effectiveAccountId' => ACCOUNT_ID });
        System.assertEquals(ACCOUNT_ID, ci.effectiveAccountId);
        ConnectApi.CartItemInput item = (ConnectApi.CartItemInput) SomServiceActions.cartValue('cartItemInput', new Map<String, Object>{ 'productId' => '01tB0000001q1BnIAI', 'quantity' => '2' });
        System.assertEquals('2', item.quantity);
        System.assertEquals('active', SomServiceActions.cartValue('cartStateOrId', 'active'));
    }

    @IsTest
    static void createCartUsesTheRequestedCurrency() {
        Map<String, Object> input = new Map<String, Object>{ 'effectiveAccountId' => ACCOUNT_ID, 'currencyIsoCode' => 'EUR' };
        ConnectApi.CartInput cart = (ConnectApi.CartInput) SomServiceActions.cartValue('cartInput', input);
        System.assertEquals('EUR', cart.currencyIsoCode);
        input.put('currencyIsoCode', 'euros');
        try {
            SomServiceActions.cartValue('cartInput', input);
            System.assert(false, 'Expected an invalid cart currency to be refused');
        } catch (SomServiceActions.BadInputException e) {
            System.assertEquals('Bad cart currency', e.getMessage());
        }
    }

    @IsTest
    static void anActionThatFailsAnswersWithItsError() {
        // Policy-protected actions must refuse the missing order before reaching Order Management.
        for (String action : SomServiceActions.ORDER_ACTIONS) {
            Map<String, Object> body = action.contains('cancel') || action.contains('return') ? new Map<String, Object>{ 'changeItems' => new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => LINE, 'quantity' => 1, 'reason' => 'Other' } } }
                : action.contains('adjust') ? new Map<String, Object>{ 'adjustItems' => new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => LINE, 'adjustmentType' => 'AmountWithoutTax', 'amount' => -1, 'reason' => 'Other' } } }
                : action.contains('credit') ? new Map<String, Object>{ 'changeOrderIds' => new List<Object>{ '801000000000023AAA' } }
                : new Map<String, Object>{ 'excessFundsAmount' => 1 };
            Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/commerce/order-management/order-summaries/' + OS + '/' + action, 'body' => body });
            Boolean guarded = action.endsWith('-cancel') || action.endsWith('-return') || action.startsWith('actions/adjust-item-') || action.endsWith('-change');
            System.assertEquals(guarded ? 422 : 400, r.get('status'), action);
            if (guarded) {
                System.assertEquals('POLICY_REFUSED', errorCode(r), action);
                System.assertEquals('The order could not be accessed.', message(r), action);
            }
        }
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/actions/standard/priceCart', 'body' => new Map<String, Object>{
            'inputs' => new List<Object>{ new Map<String, Object>{ 'cartId' => '0a6000000000016AAA' } } } });
        System.assert(r.get('status') == 200 || r.get('status') == 400);
    }

    @IsTest
    static void buildsThePaymentCreditAndRefundSequences() {
        String OPS = '0jN000000000024EAA', CM = '50D000000000025EAA';
        ConnectApi.EnsurePaymentCreditInputRepresentation pc = SomServiceActions.ensurePaymentCreditInput(new Map<String, Object>{ 'extra' => 'x',
            'creditMemo' => new Map<String, Object>{ 'id' => CM, 'amount' => 12.5, 'extra' => 'x' },
            'paymentCreditSequence' => new List<Object>{ new Map<String, Object>{ 'orderPaymentSummaryId' => OPS, 'amount' => 12.5, 'creditType' => 'StoreCredit', 'extra' => 'x' } } });
        System.assertEquals(CM, pc.creditMemo.id);
        System.assert(pc.creditMemo.amount == 12.5, 'credit memo amount');
        System.assertEquals(OPS, pc.paymentCreditSequence[0].orderPaymentSummaryId);
        System.assertEquals('StoreCredit', pc.paymentCreditSequence[0].creditType);
        for (Map<String, Object> bad : new List<Map<String, Object>>{
                new Map<String, Object>{ 'creditMemo' => new Map<String, Object>{ 'id' => 'bad', 'amount' => 1 }, 'paymentCreditSequence' => new List<Object>() },
                new Map<String, Object>{ 'creditMemo' => new Map<String, Object>{ 'id' => CM, 'amount' => 1 }, 'paymentCreditSequence' => new List<Object>{ new Map<String, Object>{ 'orderPaymentSummaryId' => 'bad', 'amount' => 1, 'creditType' => 'x' } } },
                new Map<String, Object>{ 'creditMemo' => new Map<String, Object>{ 'id' => CM, 'amount' => 'x' }, 'paymentCreditSequence' => new List<Object>() } }) {
            try { SomServiceActions.ensurePaymentCreditInput(bad); System.assert(false, 'refused: ' + bad); } catch (SomServiceActions.BadInputException e) { System.assert(e.getMessage() != null); }
        }
        ConnectApi.EnsureRefundsAsyncInputRepresentation er = SomServiceActions.ensureRefundsInput(new Map<String, Object>{ 'creditMemoId' => CM,
            'sequences' => new List<Object>{ new Map<String, Object>{ 'orderPaymentSummaryId' => OPS, 'amount' => 4, 'extra' => 'x' } } });
        System.assertEquals(OPS, er.sequences[0].orderPaymentSummaryId);
        System.assert(er.sequences[0].amount == 4, 'sequence amount');
        try { SomServiceActions.ensureRefundsInput(new Map<String, Object>{ 'sequences' => new List<Object>{ new Map<String, Object>{ 'orderPaymentSummaryId' => 'bad', 'amount' => 4 } } }); System.assert(false, 'refused'); } catch (SomServiceActions.BadInputException e) { System.assert(e.getMessage() != null); }
        ConnectApi.ReturnOrderInputRepresentation rin = SomServiceActions.returnOrderInput(new Map<String, Object>{ 'orderSummaryId' => OS, 'status' => 'Submitted', 'returnOrderLifeCycleType' => 'MANAGED',
            'returnOrderLineItems' => new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => LINE, 'quantityExpected' => 1, 'reasonForReturn' => 'Damaged' } },
            'refundInstructionsHint' => new Map<String, Object>{
                'refundSequenceItems' => new List<Object>{ new Map<String, Object>{ 'orderPaymentSummaryId' => OPS, 'amount' => 3, 'rank' => 1 } },
                'paymentCreditSequenceItems' => new List<Object>{ new Map<String, Object>{ 'orderPaymentSummaryId' => OPS, 'amount' => 2, 'rank' => 2, 'creditType' => 'StoreCredit' } } } });
        System.assertEquals(OPS, rin.refundInstructionsHint.refundSequenceItems[0].orderPaymentSummaryId);
        System.assertEquals(1, rin.refundInstructionsHint.refundSequenceItems[0].rank);
        System.assertEquals('StoreCredit', rin.refundInstructionsHint.paymentCreditSequenceItems[0].creditType);
        try {
            SomServiceActions.returnOrderInput(new Map<String, Object>{ 'orderSummaryId' => OS, 'status' => 'Submitted', 'returnOrderLifeCycleType' => 'MANAGED', 'returnOrderLineItems' => new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => LINE, 'quantityExpected' => 1, 'reasonForReturn' => 'Damaged' } },
                'refundInstructionsHint' => new Map<String, Object>{ 'refundSequenceItems' => new List<Object>{ new Map<String, Object>{ 'orderPaymentSummaryId' => 'bad', 'amount' => 3, 'rank' => 1 } } } });
            System.assert(false, 'refused');
        } catch (SomServiceActions.BadInputException e) { System.assert(e.getMessage() != null); }
    }

    @IsTest
    static void buildsTheReturnAndFulfillmentInputs() {
        ConnectApi.ReturnOrderInputRepresentation rin = SomServiceActions.returnOrderInput(new Map<String, Object>{ 'orderSummaryId' => OS, 'status' => 'Submitted', 'returnOrderLifeCycleType' => 'MANAGED',
            'returnOrderLineItems' => new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => LINE, 'quantityExpected' => 2, 'reasonForReturn' => 'Damaged', 'canReduceShipping' => true } } });
        System.assertEquals('Submitted', rin.status);
        System.assert(rin.returnOrderLineItems[0].quantityExpected == 2, 'quantity expected');
        System.assertEquals(true, rin.returnOrderLineItems[0].canReduceShipping);
        for (Map<String, Object> bad : new List<Map<String, Object>>{ new Map<String, Object>{ 'orderSummaryId' => OS, 'status' => 'Closed', 'returnOrderLifeCycleType' => 'MANAGED' },
                new Map<String, Object>{ 'orderSummaryId' => OS, 'status' => 'Submitted', 'returnOrderLifeCycleType' => 'UNMANAGED' } }) {
            try { SomServiceActions.returnOrderInput(bad); System.assert(false, 'refused: ' + bad); } catch (SomServiceActions.BadInputException e) { System.assert(e.getMessage() != null); }
        }
        ConnectApi.ReturnItemsInputRepresentation ri = SomServiceActions.returnItemsInput(new Map<String, Object>{ 'returnOrderItems' => new List<Object>{ new Map<String, Object>{
            'returnOrderLineItemId' => RL, 'quantityReceived' => 3, 'quantityRejected' => 1, 'quantityReturned' => 2, 'quantityToCancel' => 1, 'reasonForRejection' => 'Damaged Item' } },
            'returnOrderItemDeliveryCharges' => new List<Object>{ new Map<String, Object>{ 'returnOrderLineItemId' => RL } } });
        System.assert(ri.returnOrderItems[0].quantityReturned == 2, 'returned is received minus rejected');
        System.assertEquals(RL, ri.returnOrderItemDeliveryCharges[0].returnOrderLineItemId);
        try {
            SomServiceActions.returnItemsInput(new Map<String, Object>{ 'returnOrderItems' => new List<Object>{ new Map<String, Object>{ 'returnOrderLineItemId' => RL, 'quantityReceived' => 1, 'quantityRejected' => 0, 'quantityReturned' => 3, 'quantityToCancel' => 0 } } });
            System.assert(false, 'returned must be received minus rejected');
        } catch (SomServiceActions.BadInputException e) { System.assertEquals('Returned must be received minus rejected', e.getMessage()); }

        ConnectApi.FulfillmentOrderInputRepresentation f = SomServiceActions.fulfillmentOrderInput(new Map<String, Object>{ 'orderSummaryId' => OS, 'orderDeliveryGroupSummaryId' => '0ag000000000026AAA',
            'fulfillmentGroups' => new List<Object>{ new Map<String, Object>{ 'fulfilledFromLocationId' => LOC, 'fulfillmentType' => 'Warehouse', 'orderItemSummaries' => new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => LINE, 'quantity' => 1 } } } } });
        System.assertEquals(LOC, f.fulfillmentGroups[0].fulfilledFromLocationId);
        ConnectApi.FulfillmentOrderLineItemsToCancelInputRepresentation c = SomServiceActions.cancelLinesInput(new Map<String, Object>{ 'fulfillmentOrderLineItemsToCancel' => new List<Object>{
            new Map<String, Object>{ 'fulfillmentOrderLineItemId' => FL, 'quantity' => 2 } } });
        System.assert(c.fulfillmentOrderLineItemsToCancel[0].quantity == 2, 'quantity');

        ConnectApi.SubmitCartToExchangeOrderInputRepresentation x = (ConnectApi.SubmitCartToExchangeOrderInputRepresentation) SomServiceActions.cartValue('submitCartToExchangeOrderInput',
            new Map<String, Object>{ 'exchangeCartId' => CART, 'orderSummaryId' => OS, 'referenceId' => RO, 'reservationType' => 'FULL' });
        System.assertEquals(RO, x.referenceId);
        ConnectApi.CartInventoryReservationInputRepresentation hold = (ConnectApi.CartInventoryReservationInputRepresentation) SomServiceActions.cartValue('cartInventoryReservationInputRepresentation', new Map<String, Object>{ 'durationInSeconds' => 2400 });
        System.assertEquals(2400, hold.durationInSeconds);
    }

    static Map<String, Object> reshipBody() {
        return new Map<String, Object>{ 'allOrNone' => true, 'compositeRequest' => new List<Object>{
            new Map<String, Object>{ 'method' => 'POST', 'url' => V + 'FulfillmentOrder', 'referenceId' => 'fo', 'body' => new Map<String, Object>{ 'AccountId' => ACCOUNT_ID, 'OrderSummaryId' => OS,
                'DeliveryMethodId' => DM, 'FulfilledFromLocationId' => LOC, 'Type' => 'Warehouse', 'Status' => 'Draft', 'IsReship' => true, 'FulfilledToName' => 'Avery Chen', 'FulfilledToCity' => 'Austin' } },
            new Map<String, Object>{ 'method' => 'POST', 'url' => V + 'FulfillmentOrderLineItem', 'referenceId' => 'l1', 'body' => new Map<String, Object>{ 'FulfillmentOrderId' => '@{fo.id}',
                'OrderItemSummaryId' => LINE, 'OriginalQuantity' => 2, 'Quantity' => 1, 'TotalLineAmount' => 0, 'Type' => 'Order Product', 'TypeCode' => 'Product' } },
            new Map<String, Object>{ 'method' => 'PATCH', 'url' => V + 'FulfillmentOrder/@{fo.id}', 'referenceId' => 'alloc', 'body' => new Map<String, Object>{ 'Status' => 'Allocated' } } } };
    }

    @IsTest
    static void aReshipIsOneShapeAndAllOrNothing() {
        // Made-up Ids: the lines aren't on any order, so nothing is written and the answer says why.
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => reshipBody() });
        System.assertEquals(400, r.get('status'));
        System.assert(message(r).startsWith('Refused: a reship line must be on its order'), message(r));
        System.assertEquals(0, [SELECT COUNT() FROM FulfillmentOrder WHERE IsReship = true AND OrderSummaryId = :OS]);
        List<String> refused = new List<String>();
        for (Integer k = 0; k < 6; k++) {
            Map<String, Object> b = reshipBody();
            List<Object> steps = (List<Object>) b.get('compositeRequest');
            Map<String, Object> head = (Map<String, Object>) ((Map<String, Object>) steps[0]).get('body'), first1 = (Map<String, Object>) ((Map<String, Object>) steps[1]).get('body');
            if (k == 0) head.put('Status', 'Fulfilled');
            if (k == 1) head.put('InvoiceId', '3tt000000000027AAA');
            if (k == 2) first1.put('TotalLineAmount', 10);
            if (k == 3) ((Map<String, Object>) steps[2]).put('url', V + 'Account/@{fo.id}');
            if (k == 4) b.put('allOrNone', false);
            if (k == 5) steps.remove(1);
            Map<String, Object> rr = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => b });
            System.assertEquals(400, rr.get('status'), 'case ' + k);
            refused.add(message(rr));
        }
        for (String m : refused) System.assert(m.startsWith('Refused'), m);
    }

    // A reship split by location: the first block as it always was, then fo_2, l1_2…, alloc_2 from another location.
    static final String LOC2 = '131000000000028AAA';
    static Map<String, Object> reshipFrom2() {
        Map<String, Object> b = reshipBody();
        List<Object> steps = (List<Object>) b.get('compositeRequest');
        Map<String, Object> head = ((Map<String, Object>) ((Map<String, Object>) steps[0]).get('body')).clone();
        head.put('FulfilledFromLocationId', LOC2);
        steps.add(new Map<String, Object>{ 'method' => 'POST', 'url' => V + 'FulfillmentOrder', 'referenceId' => 'fo_2', 'body' => head });
        steps.add(new Map<String, Object>{ 'method' => 'POST', 'url' => V + 'FulfillmentOrderLineItem', 'referenceId' => 'l1_2', 'body' => new Map<String, Object>{ 'FulfillmentOrderId' => '@{fo_2.id}',
            'OrderItemSummaryId' => '10u000000000029AAA', 'OriginalQuantity' => 1, 'Quantity' => 1, 'TotalLineAmount' => 0, 'Type' => 'Order Product', 'TypeCode' => 'Product' } });
        steps.add(new Map<String, Object>{ 'method' => 'PATCH', 'url' => V + 'FulfillmentOrder/@{fo_2.id}', 'referenceId' => 'alloc_2', 'body' => new Map<String, Object>{ 'Status' => 'Allocated' } });
        return b;
    }

    @IsTest
    static void aReshipSplitByLocationIsOneReshipFromEach() {
        // The shape passes; the made-up lines are on no order, so nothing is written.
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => reshipFrom2() });
        System.assert(message(r).startsWith('Refused: a reship line must be on its order'), message(r));
        System.assertEquals(0, [SELECT COUNT() FROM FulfillmentOrder WHERE IsReship = true AND OrderSummaryId = :OS]);
        Map<Integer, String> want = new Map<Integer, String>{ 0 => 'Refused: one reship, split only by where it ships from', 1 => 'Refused: one reship, split only by where it ships from',
            2 => 'Refused: not the reship this app sends', 3 => 'Refused: a reship line is at $0, on the reship, for no more than was ordered', 4 => 'Refused: not the reship this app sends',
            5 => 'Refused: not the reship this app sends' };
        for (Integer k : want.keySet()) {
            Map<String, Object> b = reshipFrom2();
            List<Object> steps = (List<Object>) b.get('compositeRequest');
            Map<String, Object> head2 = (Map<String, Object>) ((Map<String, Object>) steps[3]).get('body'), line2 = (Map<String, Object>) ((Map<String, Object>) steps[4]).get('body');
            if (k == 0) head2.put('FulfilledToCity', 'Dallas');
            if (k == 1) head2.put('FulfilledFromLocationId', LOC);
            if (k == 2) ((Map<String, Object>) steps[3]).put('referenceId', 'fo_3');
            if (k == 3) line2.put('FulfillmentOrderId', '@{fo.id}');
            if (k == 4) ((Map<String, Object>) steps[5]).put('url', V + 'FulfillmentOrder/@{fo.id}');
            if (k == 5) steps.remove(5);
            System.assertEquals(want.get(k), message(post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => b })), 'case ' + k);
        }
    }

    // A new customer: the business shape works in any org (a person account needs person accounts turned on).
    static Map<String, Object> customerStep(String obj, String ref, Map<String, Object> body) {
        return new Map<String, Object>{ 'method' => 'POST', 'url' => V + obj, 'referenceId' => ref, 'body' => body };
    }
    static Map<String, Object> businessBody(String name, Map<String, Object> contact) {
        Map<String, Object> acct = new Map<String, Object>{ 'Name' => name, 'Phone' => '(512) 555-0100', 'BillingCity' => 'Austin' };
        Schema.RecordTypeInfo rt = Schema.SObjectType.Account.getRecordTypeInfosByDeveloperName().get('Business_Account');
        if (rt != null && rt.isAvailable()) acct.put('RecordTypeId', String.valueOf(rt.getRecordTypeId()));
        return new Map<String, Object>{ 'allOrNone' => true, 'compositeRequest' => new List<Object>{ customerStep('Account', 'acct', acct), customerStep('Contact', 'con', contact) } };
    }

    @IsTest
    static void aNewBusinessAndItsContactAreSavedTogether() {
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => businessBody('Zyxw Lakeside Bikes 4471',
            new Map<String, Object>{ 'AccountId' => '@{acct.id}', 'FirstName' => 'Jordan', 'LastName' => 'Zyxw', 'Email' => 'jordan.zyxw@example.com' }) });
        System.assertEquals(200, r.get('status'), JSON.serialize(r));
        List<Object> steps = (List<Object>) ((Map<String, Object>) r.get('body')).get('compositeResponse');
        System.assertEquals(2, steps.size(), JSON.serialize(r));
        Account a = [SELECT Id, Name, (SELECT LastName, Email FROM Contacts) FROM Account WHERE Name = 'Zyxw Lakeside Bikes 4471'];
        System.assertEquals(1, a.Contacts.size());
        System.assertEquals('jordan.zyxw@example.com', a.Contacts[0].Email);
    }

    @IsTest
    static void aNewCustomerThatFailsHalfwaySavesNothing() {
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => businessBody('Zyxw Halfway 4471',
            new Map<String, Object>{ 'AccountId' => '@{acct.id}', 'LastName' => 'Zyxw', 'Email' => 'not an email' }) });
        List<Object> steps = (List<Object>) ((Map<String, Object>) r.get('body')).get('compositeResponse');
        System.assertEquals('con', ((Map<String, Object>) steps[0]).get('referenceId'));
        System.assertEquals(400, ((Map<String, Object>) steps[0]).get('httpStatusCode'));
        System.assertEquals(0, [SELECT COUNT() FROM Account WHERE Name = 'Zyxw Halfway 4471']);
    }

    @IsTest
    static void aNewCustomerIsOneOfTwoShapes() {
        List<String> refused = new List<String>();
        for (Integer k = 0; k < 7; k++) {
            Map<String, Object> b = businessBody('Zyxw Refused 4471', new Map<String, Object>{ 'AccountId' => '@{acct.id}', 'LastName' => 'Zyxw' });
            List<Object> steps = (List<Object>) b.get('compositeRequest');
            Map<String, Object> acct = (Map<String, Object>) steps[0], con = (Map<String, Object>) steps[1];
            if (k == 0) ((Map<String, Object>) acct.get('body')).put('OwnerId', UserInfo.getUserId());
            if (k == 1) ((Map<String, Object>) con.get('body')).put('AccountId', ACCOUNT_ID);
            if (k == 2) steps.add(customerStep('Contact', 'con2', new Map<String, Object>{ 'AccountId' => '@{acct.id}', 'LastName' => 'Two' }));
            if (k == 3) acct.put('httpHeaders', new Map<String, Object>{ 'Sforce-Duplicate-Rule-Header' => 'allowSave=false' });
            if (k == 4) b.put('allOrNone', false);
            if (k == 5) ((Map<String, Object>) acct.get('body')).remove('Name');
            if (k == 6) acct.put('httpHeaders', new Map<String, Object>{ 'Sforce-Duplicate-Rule-Header' => 'allowSave=true' }); // on one step only
            Map<String, Object> rr = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => b });
            System.assertEquals(400, rr.get('status'), 'case ' + k);
            refused.add(message(rr));
        }
        for (String m : refused) System.assert(m.startsWith('Refused'), m);
        System.assertEquals(0, [SELECT COUNT() FROM Account WHERE Name = 'Zyxw Refused 4471']);
    }

    // A B2C Commerce product's new Salesforce products: exactly what Order Management's details say is missing (handed in here:
    // no B2C Commerce store answers in a test), built from that read, all or nothing.
    static final Map<String, Object> BIB = new Map<String, Object>{ 'store' => STORE, 'account' => ACCOUNT_ID, 'sku' => 'ZYXW-BIB-L' };
    static void bibDetails() {
        SomServiceActions.detailsInTest = new Map<String, Object>{ 'name' => 'Women&#39;s Zyxw   <b>Bib</b>', 'productId' => '', 'stockKeepingUnit' => 'ZYXW-BIB-L', 'variants' => new List<Object>{
            new Map<String, Object>{ 'productId' => '', 'stockKeepingUnit' => 'ZYXW-BIB-S' }, new Map<String, Object>{ 'productId' => '', 'stockKeepingUnit' => 'ZYXW-BIB-L' },
            new Map<String, Object>{ 'productId' => '01t000000000030AAA', 'stockKeepingUnit' => 'ZYXW-BIB-M' }, new Map<String, Object>{ 'productId' => '', 'stockKeepingUnit' => 'ZYXW-BIB-XL' } } };
        insert new Product2(Name = 'Zyxw Bib XL', StockKeepingUnit = 'zyxw-bib-xl', IsActive = true); // made before, by another hand
    }
    static Map<String, Object> productStep(Integer i, String sku, String name) {
        return new Map<String, Object>{ 'method' => 'POST', 'url' => V + 'Product2', 'referenceId' => 'p' + i,
            'body' => new Map<String, Object>{ 'Name' => name, 'Description' => name, 'StockKeepingUnit' => sku, 'ProductCode' => sku, 'IsActive' => true } };
    }
    static List<Object> bibSteps() { return new List<Object>{ productStep(1, 'ZYXW-BIB-S', 'Women\'s Zyxw Bib'), productStep(2, 'ZYXW-BIB-L', 'Women\'s Zyxw Bib') }; }
    static Map<String, Object> makeProducts(List<Object> steps, Map<String, Object> scope) {
        return post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => new Map<String, Object>{ 'allOrNone' => true, 'compositeRequest' => steps }, 'scope' => scope });
    }

    @IsTest
    static void aB2CCommerceProductGetsTheSalesforceProductsItLacks() {
        bibDetails();
        Map<String, Object> r = makeProducts(bibSteps(), BIB);
        System.assertEquals(200, r.get('status'), JSON.serialize(r));
        List<Object> steps = (List<Object>) ((Map<String, Object>) r.get('body')).get('compositeResponse');
        System.assertEquals(2, steps.size(), JSON.serialize(r));
        System.assertEquals('p2', ((Map<String, Object>) steps[1]).get('referenceId'));
        List<Product2> made = [SELECT Name, Description, StockKeepingUnit, ProductCode, IsActive FROM Product2 WHERE StockKeepingUnit IN ('ZYXW-BIB-S', 'ZYXW-BIB-L') ORDER BY StockKeepingUnit DESC];
        System.assertEquals(2, made.size());
        for (Product2 p : made) {
            System.assertEquals('Women\'s Zyxw Bib', p.Name);
            System.assertEquals(p.Name, p.Description);
            System.assertEquals(p.StockKeepingUnit, p.ProductCode);
            System.assert(p.IsActive);
        }
        System.assertEquals('ZYXW-BIB-S', made[0].StockKeepingUnit);
    }

    // A product's picture: the details' first https one (handed in here), saved only on a product that has none.
    static final String PIC = 'https://example.com/images/small/zyxw-bib.jpg';
    static Map<String, Object> savePicture(Id product, Object body, Map<String, Object> scope) {
        return post(new Map<String, Object>{ 'method' => 'PATCH', 'path' => '/sobjects/Product2/' + product, 'body' => body, 'scope' => scope });
    }
    static Product2 pictureProduct(String url) {
        SomServiceActions.pictureDetailsInTest = new Map<String, Object>{ 'imageGroups' => new List<Object>{ new Map<String, Object>{ 'viewType' => 'small', 'images' => new List<Object>{
            new Map<String, Object>{ 'url' => '/cms/delivery/media/MCZYXW' }, new Map<String, Object>{ 'url' => PIC } } } } };
        Product2 p = new Product2(Name = 'Zyxw Bib Picture', StockKeepingUnit = 'ZYXW-BIB-PIC', IsActive = true, DisplayUrl = url);
        insert p;
        return p;
    }

    @IsTest
    static void aProductGetsThePictureItsDetailsShow() {
        Product2 p = pictureProduct(null);
        Map<String, Object> r = savePicture(p.Id, new Map<String, Object>{ 'DisplayUrl' => PIC }, new Map<String, Object>{ 'store' => STORE, 'account' => ACCOUNT_ID });
        System.assertEquals(204, r.get('status'), JSON.serialize(r));
        System.assertEquals(PIC, [SELECT DisplayUrl FROM Product2 WHERE Id = :p.Id].DisplayUrl);
    }

    @IsTest
    static void aPictureIsRefusedUnlessItsTheDetailsOnAProductWithNone() {
        Product2 p = pictureProduct(null), had = new Product2(Name = 'Zyxw Bib Had', StockKeepingUnit = 'ZYXW-BIB-HAD', IsActive = true, DisplayUrl = 'https://example.com/old.jpg');
        insert had;
        Map<String, Object> scope = new Map<String, Object>{ 'store' => STORE, 'account' => ACCOUNT_ID };
        List<Map<String, Object>> refused = new List<Map<String, Object>>{
            savePicture(p.Id, new Map<String, Object>{ 'DisplayUrl' => 'https://example.com/other.jpg' }, scope),
            savePicture(p.Id, new Map<String, Object>{ 'DisplayUrl' => PIC, 'Name' => 'Renamed' }, scope),
            savePicture(p.Id, new Map<String, Object>{ 'DisplayUrl' => PIC }, null),
            savePicture(had.Id, new Map<String, Object>{ 'DisplayUrl' => PIC }, scope) };
        for (Map<String, Object> r : refused) {
            System.assertEquals(400, r.get('status'), JSON.serialize(r));
            System.assert(message(r).startsWith('Refused'), message(r));
        }
        System.assertEquals(null, [SELECT DisplayUrl FROM Product2 WHERE Id = :p.Id].DisplayUrl);
        System.assertEquals('https://example.com/old.jpg', [SELECT DisplayUrl FROM Product2 WHERE Id = :had.Id].DisplayUrl);
    }

    @IsTest
    static void newProductsAreOnlyWhatTheDetailsSayIsMissing() {
        bibDetails();
        List<String> said = new List<String>();
        for (Integer k = 0; k < 11; k++) {
            List<Object> steps = bibSteps();
            Map<String, Object> s = (Map<String, Object>) steps[0], b = (Map<String, Object>) s.get('body'), scope = BIB.clone();
            if (k == 0) scope = null;
            if (k == 1) scope.put('sku', 'ZYXW/BIB');
            if (k == 2) b.put('Family', 'Outerwear');
            if (k == 3) b.put('IsActive', false);
            if (k == 4) b.put('ProductCode', 'OTHER');
            if (k == 5) { b.put('Name', 'Something else'); b.put('Description', 'Something else'); }
            if (k == 6) steps.remove(1); // one of the two missing
            if (k == 7) steps.add(productStep(3, 'ZYXW-BIB-M', 'Women\'s Zyxw Bib')); // one Salesforce has
            if (k == 8) steps.add(productStep(3, 'ZYXW-BIB-XL', 'Women\'s Zyxw Bib')); // one another hand made
            if (k == 9) s.put('referenceId', 'p2');
            if (k == 10) s.put('url', V + 'PricebookEntry');
            Map<String, Object> r = makeProducts(steps, scope);
            System.assertEquals(400, r.get('status'), 'case ' + k);
            said.add(message(r));
        }
        for (String m : said) System.assert(m.startsWith('Refused'), m);
        System.assertEquals(0, [SELECT COUNT() FROM Product2 WHERE StockKeepingUnit IN ('ZYXW-BIB-S', 'ZYXW-BIB-L', 'ZYXW-BIB-M')]);
    }

    @IsTest
    static void aNewProductsNameIsPlainTextOnOneLine() {
        System.assertEquals('Men\'s Rainier & Pants', SomServiceActions.productName('Men&#39;s  <i>Rainier</i>\n &amp; Pants ', 'X1'));
        System.assertEquals('X1', SomServiceActions.productName('  ', 'X1'));
        System.assertEquals('X1', SomServiceActions.productName(null, 'X1'));
        System.assertEquals(255, SomServiceActions.productName('x'.repeat(300), 'X1').length());
    }

    static Map<String, Object> patch(String path, Map<String, Object> body) {
        return post(new Map<String, Object>{ 'method' => 'PATCH', 'path' => path, 'body' => body });
    }
    static void refused(String path, Map<String, Object> body, String start) {
        String m = message(patch(path, body));
        System.assert(m.startsWith(start), path + ' ' + JSON.serialize(body) + ' answered: ' + m);
    }

    // The record pages' status writes: never to Closed or Pending Exchange for a return order, never the warehouse's steps or a
    // cancel for a fulfillment order, only the listed fields, and only on a record that's there.
    @IsTest
    static void recordStatusesMoveOnlyWhereTheAppMovesThem() {
        String ro = '/sobjects/ReturnOrder/' + RO, fo = '/sobjects/FulfillmentOrder/' + FO, pe = '/sobjects/ProcessException/0PE000000000031GAA';
        refused(ro, new Map<String, Object>{ 'Status' => 'Closed' }, 'Refused: a return order');
        refused(ro, new Map<String, Object>{ 'Status' => 'Pending Exchange' }, 'Refused: a return order');
        refused(ro, new Map<String, Object>{ 'Status' => 'Submitted', 'ExpectedArrivalDate' => '2026-11-01' }, 'Refused: a return order');
        refused(ro, new Map<String, Object>{ 'Status' => 'Approved', 'Description' => 'Checked with the customer' }, 'Refused: no such return order');
        for (String s : new List<String>{ 'Fulfilled', 'Cancelled', 'Shipped', 'Closed' }) refused(fo, new Map<String, Object>{ 'Status' => s }, 'Refused');
        refused(fo, new Map<String, Object>{ 'Status' => 'Pick Complete', 'Type' => 'Warehouse' }, 'Refused: a fulfillment order');
        refused(fo, new Map<String, Object>{ 'Status' => 'Pick Complete' }, 'Refused: only a fulfillment order');
        refused(pe, new Map<String, Object>{ 'Status' => 'Resolved', 'OwnerId' => '005000000000032AAA' }, 'Refused: a process exception');
        refused(pe, new Map<String, Object>{ 'Status' => 'Resolved; DELETE' }, 'Refused: not a status');
        refused(pe, new Map<String, Object>{ 'CaseId' => '500000000000033AAA' }, 'Refused: the case must be');
        refused(pe, new Map<String, Object>{ 'CaseId' => '@{case.id}' }, 'Bad case Id');
        refused('/sobjects/Case/500000000000033AAA', new Map<String, Object>{ 'Status' => 'Closed' }, 'Refused');
    }

    // A new case for an exception and a return order's expected quantities keep their one shape each.
    @IsTest
    static void newCasesAndExpectedQuantitiesKeepTheirShape() {
        Map<String, Object> kase = new Map<String, Object>{ 'method' => 'POST', 'url' => V + 'Case', 'referenceId' => 'case', 'body' => new Map<String, Object>{ 'Subject' => 'Payment declined', 'AccountId' => ACCOUNT_ID } };
        Map<String, Object> pe = new Map<String, Object>{ 'method' => 'PATCH', 'url' => V + 'ProcessException/0PE000000000031GAA', 'referenceId' => 'pe', 'body' => new Map<String, Object>{ 'CaseId' => '@{case.id}', 'Status' => 'Triaged' } };
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => new Map<String, Object>{ 'allOrNone' => true, 'compositeRequest' => new List<Object>{ kase, pe } } });
        System.assert(message(r).startsWith('Refused: the case must be'), message(r)); // no such exception here
        ((Map<String, Object>) kase.get('body')).put('OwnerId', '005000000000032AAA');
        r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => new Map<String, Object>{ 'allOrNone' => true, 'compositeRequest' => new List<Object>{ kase, pe } } });
        System.assert(message(r).startsWith('Refused: a case from an exception doesn\'t set OwnerId'), message(r));
        System.assertEquals(0, [SELECT COUNT() FROM Case WHERE Subject = 'Payment declined']);

        Map<String, Object> q = new Map<String, Object>{ 'method' => 'PATCH', 'url' => V + 'ReturnOrderLineItem/' + RL, 'referenceId' => 'q1', 'body' => new Map<String, Object>{ 'QuantityExpected' => 1 } };
        r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => new Map<String, Object>{ 'allOrNone' => true, 'compositeRequest' => new List<Object>{ q } } });
        System.assertEquals('Refused: no such return order line', message(r));
        ((Map<String, Object>) q.get('body')).put('ReasonForReturn', 'x');
        r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => new Map<String, Object>{ 'allOrNone' => true, 'compositeRequest' => new List<Object>{ q } } });
        System.assert(message(r).startsWith('Refused: a return line'), message(r));
        q.put('referenceId', 'q7');
        r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => new Map<String, Object>{ 'allOrNone' => true, 'compositeRequest' => new List<Object>{ q } } });
        System.assert(message(r).startsWith('Refused: not the quantities'), message(r));
    }

    @IsTest
    static void ensureFundsTakesAnInvoiceOnly() {
        String path = '/commerce/order-management/order-summaries/' + OS + '/async-actions/ensure-funds-async';
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => path, 'body' => new Map<String, Object>{ 'invoiceId' => '3tt000000000027AAA', 'amount' => 5 } });
        System.assert(message(r).startsWith('Refused: Ensure Funds'), message(r));
        r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => path, 'body' => new Map<String, Object>{ 'invoiceId' => 'nope' } });
        System.assertEquals('Bad invoice Id', message(r));
    }

    // A change order carries only the parts and fields om-actions.js builds, with checked Ids; a new line may name a new group.
    @IsTest
    static void buildsChangeOrdersFromWhatTheAppSendsOnly() {
        Map<String, Object> line = new Map<String, Object>{ 'changeType' => 'Update', 'orderItemSummary' => new Map<String, Object>{
            'attributes' => new Map<String, Object>{ 'type' => 'OrderItemSummary' }, 'Id' => LINE, 'Quantity' => 0, 'UnitPrice' => 20.5, 'TotalLineAmount' => 0 } };
        Map<String, Object> added = new Map<String, Object>{ 'changeType' => 'New', 'referenceId' => 'new1', 'orderItemSummary' => new Map<String, Object>{
            'Name' => 'Chai', 'Product2Id' => '01tB0000001pKdsIAE', 'OrderDeliveryGroupSummaryId' => '@{grp1}', 'Quantity' => 1, 'UnitPrice' => 20.5, 'TotalLineAmount' => 20.5, 'Type' => 'Order Product', 'TypeCode' => 'Product' } };
        Map<String, Object> grp = new Map<String, Object>{ 'changeType' => 'New', 'referenceId' => 'grp1', 'orderDeliveryGroupSummary' => new Map<String, Object>{
            'DeliverToName' => 'Avery Chen', 'DeliverToStreet' => '1 Main', 'DeliverToCity' => 'Austin', 'DeliverToCountry' => 'US', 'OrderDeliveryMethodId' => DM } };
        Map<String, Object> tax = new Map<String, Object>{ 'changeType' => 'Update', 'orderItemTaxLineItemSummary' => new Map<String, Object>{ 'Id' => '0ai000000000034AAA', 'Amount' => 0, 'Rate' => 0 } };
        Map<String, Object> body = new Map<String, Object>{ 'changeReason' => 'Other', 'orderItemSummaries' => new List<Object>{ line, added },
            'orderDeliveryGroupSummaries' => new List<Object>{ grp }, 'orderItemTaxLineItemSummaries' => new List<Object>{ tax } };
        ConnectApi.ChangeOrderSummaryInputRepresentation c = SomServiceActions.changeOrderInput(body);
        System.assertEquals('Other', c.changeReason);
        System.assertEquals(2, c.orderItemSummaries.size());
        System.assertEquals(1, c.orderDeliveryGroupSummaries.size());
        System.assertEquals('grp1', c.orderDeliveryGroupSummaries[0].referenceId);

        // Refused: a field the part doesn't take, an unknown part, a delete, a bad group reference, a bad Id, an update with no record.
        List<Map<String, Object>> bad = new List<Map<String, Object>>{
            new Map<String, Object>{ 'changeReason' => 'Other', 'orderItemSummaries' => new List<Object>{ new Map<String, Object>{ 'changeType' => 'Update', 'orderItemSummary' => new Map<String, Object>{ 'Id' => LINE, 'Status' => 'CANCELED' } } } },
            new Map<String, Object>{ 'changeReason' => 'Other', 'orderSummary' => new Map<String, Object>{ 'Id' => OS } },
            new Map<String, Object>{ 'changeReason' => 'Other', 'orderItemSummaries' => new List<Object>{ new Map<String, Object>{ 'changeType' => 'Delete', 'orderItemSummary' => new Map<String, Object>{ 'Id' => LINE } } } },
            new Map<String, Object>{ 'changeReason' => 'Other', 'orderItemSummaries' => new List<Object>{ new Map<String, Object>{ 'changeType' => 'New', 'orderItemSummary' => new Map<String, Object>{ 'Product2Id' => '01tB0000001pKdsIAE', 'OrderDeliveryGroupSummaryId' => '@{x}' } } } },
            new Map<String, Object>{ 'changeReason' => 'Other', 'orderItemAdjustmentLineSummaries' => new List<Object>{ new Map<String, Object>{ 'changeType' => 'New', 'orderItemAdjustmentLineSummary' => new Map<String, Object>{ 'OrderItemSummaryId' => 'nope', 'Amount' => -1 } } } },
            new Map<String, Object>{ 'changeReason' => 'Other', 'orderItemSummaries' => new List<Object>{ new Map<String, Object>{ 'changeType' => 'Update', 'orderItemSummary' => new Map<String, Object>{ 'Quantity' => 1 } } } },
            new Map<String, Object>{ 'changeReason' => 'Other', 'orderItemSummaries' => new List<Object>{ new Map<String, Object>{ 'changeType' => 'Update', 'orderItemSummary' => new Map<String, Object>{
                'attributes' => new Map<String, Object>{ 'type' => 'Account' }, 'Id' => LINE } } } },
            new Map<String, Object>{ 'changeReason' => 'Other' } };
        for (Map<String, Object> b : bad) {
            try {
                SomServiceActions.changeOrderInput(b);
                System.assert(false, 'should refuse ' + JSON.serialize(b));
            } catch (SomServiceActions.BadInputException e) {
                System.assert(e.getMessage() != null);
            }
        }
        // Use readable policy facts to exercise the input guard through the endpoint.
        SomServicePolicy.testFacts = new SomServicePolicy.Facts();
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/commerce/order-management/order-summaries/' + OS + '/actions/preview-change', 'body' => bad[1] });
        System.assertEquals(400, r.get('status'));
        System.assert(message(r).startsWith('Refused'));
    }

    // A bundle added in Edit: its parts are new lines, tied to it by New links that name both lines by their references.
    static Map<String, Object> newLine(String ref, String name, Decimal price) {
        return new Map<String, Object>{ 'changeType' => 'New', 'referenceId' => ref, 'orderItemSummary' => new Map<String, Object>{ 'Name' => name, 'Product2Id' => '01tB0000001pKdsIAE',
            'OrderDeliveryGroupSummaryId' => '0ag000000000026AAA', 'Quantity' => 1, 'UnitPrice' => price, 'ListPrice' => price, 'TotalLineAmount' => price, 'Type' => 'Order Product', 'TypeCode' => 'Product' } };
    }
    @IsTest
    static void changedAndAddedItemsRequireConsistentAmounts() {
        for (String kind : new List<String>{ 'Update', 'New' }) {
            Map<String, Object> item = kind == 'New' ? newLine('new1', 'Tea', 10)
                : new Map<String, Object>{ 'changeType' => kind, 'orderItemSummary' => new Map<String, Object>{ 'Id' => LINE } };
            Map<String, Object> row = (Map<String, Object>) item.get('orderItemSummary');
            row.put('Quantity', 2);
            row.put('UnitPrice', 0.08);
            row.put('TotalLineAmount', 0.16);
            Map<String, Object> body = new Map<String, Object>{ 'changeReason' => 'Other', 'orderItemSummaries' => new List<Object>{ item } };
            System.assertEquals(1, SomServiceActions.changeOrderInput(body).orderItemSummaries.size());
            for (String key : new List<String>{ 'mismatch', 'Quantity', 'UnitPrice', 'TotalLineAmount' }) {
                Object saved = row.get(key);
                if (key == 'mismatch') row.put('TotalLineAmount', 0);
                else row.remove(key);
                try {
                    SomServiceActions.changeOrderInput(body);
                    System.assert(false, 'Should refuse ' + kind + ' with ' + key);
                } catch (SomServiceActions.BadInputException e) { System.assertNotEquals(null, e.getMessage()); }
                if (key == 'mismatch') row.put('TotalLineAmount', 0.16);
                else row.put(key, saved);
            }
        }
    }
    @IsTest
    static void onlyAnExactIncreaseKeepsTheStoredPromotion() {
        OrderItemSummary prior = (OrderItemSummary) JSON.deserialize('{"Quantity":2,"UnitPrice":10,"TotalLineAmount":18}', OrderItemSummary.class);
        Map<String, Object> row = new Map<String, Object>{ 'Quantity' => 2, 'UnitPrice' => 11.50, 'TotalLineAmount' => 21 };
        System.assert(SomServiceActions.keepsStoredPromotion(prior, row));
        System.assert(!SomServiceActions.keepsStoredPromotion(null, row), 'The edited line must belong to this order');
        row.put('TotalLineAmount', 20.99);
        System.assert(!SomServiceActions.keepsStoredPromotion(prior, row));
        row.put('TotalLineAmount', 15);
        row.put('UnitPrice', 8.50);
        System.assert(!SomServiceActions.keepsStoredPromotion(prior, row), 'A decrease cannot use the stored amount');
        row.put('Quantity', 3);
        row.put('UnitPrice', 11);
        row.put('TotalLineAmount', 21);
        System.assert(!SomServiceActions.keepsStoredPromotion(prior, row), 'The original quantity is required');
    }

    @IsTest
    static void checksTheLineTotalCeilingBeforeReadingAnyStoredPromotion() {
        Map<String, Object> row = new Map<String, Object>{ 'Id' => LINE, 'Quantity' => 2, 'UnitPrice' => 500000000, 'TotalLineAmount' => 1000000000 };
        Map<String, Object> body = new Map<String, Object>{ 'changeReason' => 'Other', 'orderItemSummaries' => new List<Object>{
            new Map<String, Object>{ 'changeType' => 'Update', 'orderItemSummary' => row } } };
        Integer queries = Limits.getQueries();
        System.assertEquals(1, SomServiceActions.changeOrderInput(body, OS).orderItemSummaries.size());
        row.put('UnitPrice', 500000001);
        row.put('TotalLineAmount', 1000000002);
        try {
            SomServiceActions.changeOrderInput(body, OS);
            System.assert(false, 'The canonical product exceeds the line amount ceiling');
        } catch (SomServiceActions.BadInputException e) {
            System.assert(e.getMessage().contains('line amount'));
        }
        System.assertEquals(queries, Limits.getQueries(), 'Canonical and out-of-range totals require no lookup');
    }

    static Map<String, Object> link(String changeType, Map<String, Object> over) {
        Map<String, Object> rec = new Map<String, Object>{ 'attributes' => new Map<String, Object>{ 'type' => 'OrderItemSummaryRelationship' }, 'MainOrderItemSummaryId' => '@{new1}',
            'AssociatedOrderItemSummaryId' => '@{new2}', 'MainOrderSummaryId' => OS, 'MainOrderItemSummaryRole' => 'Bundle', 'AssociatedOrderItemSummaryRole' => 'BundleComponent',
            'AssociatedOrderItemSumPricing' => 'IncludedInBundlePrice', 'AssociatedQuanScaleMethod' => 'Proportional', 'ProductRelatedComponentId' => '0dS000000000035EAA' };
        rec.putAll(over);
        return new Map<String, Object>{ 'changeType' => changeType, 'referenceId' => 'rel1', 'orderItemSummaryRelationship' => rec };
    }
    static Map<String, Object> bundleChange(Map<String, Object> rel) {
        return new Map<String, Object>{ 'changeReason' => 'Other', 'orderItemSummaries' => new List<Object>{ newLine('new1', 'Summit camp kit', 249), newLine('new2', 'Trailhead 2 tent', 0) },
            'orderItemSummaryRelationships' => new List<Object>{ rel } };
    }
    @IsTest
    static void keepsANewBundlesLinks() {
        ConnectApi.ChangeOrderSummaryInputRepresentation c = SomServiceActions.changeOrderInput(bundleChange(link('New', new Map<String, Object>())));
        System.assertEquals(2, c.orderItemSummaries.size());
        System.assertEquals(1, c.orderItemSummaryRelationships.size());
        System.assertEquals('rel1', c.orderItemSummaryRelationships[0].referenceId);
        System.assertEquals('New', c.orderItemSummaryRelationships[0].changeType);

        // Refused: a link changed after the fact, a field a link doesn't take, a line that's neither an Id nor a new line's
        // reference, and an Id that isn't one.
        List<Map<String, Object>> bad = new List<Map<String, Object>>{
            bundleChange(link('Update', new Map<String, Object>{ 'Id' => '0Wr000000000036CAA' })),
            bundleChange(link('New', new Map<String, Object>{ 'Quantity' => 1 })),
            bundleChange(link('New', new Map<String, Object>{ 'AssociatedOrderItemSummaryId' => '@{grp1}' })),
            bundleChange(link('New', new Map<String, Object>{ 'MainOrderItemSummaryId' => 'tent' })),
            bundleChange(link('New', new Map<String, Object>{ 'ProductRelatedComponentId' => 'nope' })) };
        for (Map<String, Object> b : bad) {
            try {
                SomServiceActions.changeOrderInput(b);
                System.assert(false, 'should refuse ' + JSON.serialize(b));
            } catch (SomServiceActions.BadInputException e) {
                System.assert(e.getMessage() != null);
            }
        }
    }

    // A swap's replacement brings its own tax and discount: New lines on the line the same change order adds, named by its
    // reference. Only a new line's reference goes there, and only on a New line.
    static Map<String, Object> taxOn(String line) {
        return new Map<String, Object>{ 'changeType' => 'New', 'referenceId' => 'tax1', 'orderItemTaxLineItemSummary' => new Map<String, Object>{
            'attributes' => new Map<String, Object>{ 'type' => 'OrderItemTaxLineItemSummary' }, 'OrderItemSummaryId' => line, 'Name' => 'Tax', 'Type' => 'Estimated', 'Amount' => 1.38, 'TaxEffectiveDate' => '2026-10-26' } };
    }
    static Map<String, Object> discountOn(String line) {
        return new Map<String, Object>{ 'changeType' => 'New', 'referenceId' => 'adj1', 'orderItemAdjustmentLineSummary' => new Map<String, Object>{
            'attributes' => new Map<String, Object>{ 'type' => 'OrderItemAdjustmentLineSummary' }, 'OrderItemSummaryId' => line, 'Name' => 'Promotion', 'Amount' => -3 } };
    }
    static Map<String, Object> swapChange(Map<String, Object> tax, Map<String, Object> discount) {
        Map<String, Object> down = new Map<String, Object>{ 'changeType' => 'Update', 'orderItemTaxLineItemSummary' => new Map<String, Object>{
            'attributes' => new Map<String, Object>{ 'type' => 'OrderItemTaxLineItemSummary' }, 'Id' => '0ai000000000034AAA', 'Amount' => -0.05 } };
        return new Map<String, Object>{ 'changeReason' => 'Other', 'orderItemSummaries' => new List<Object>{ newLine('new1', 'Merino tee', 48) },
            'orderItemTaxLineItemSummaries' => new List<Object>{ down, tax }, 'orderItemAdjustmentLineSummaries' => new List<Object>{ discount } };
    }
    @IsTest
    static void checksChangeReferencesAcrossPartsAndUpdatedIdsWithinAPart() {
        Map<String, Object> tax = taxOn('@{new1}');
        tax.put('referenceId', 'new1');
        try {
            SomServiceActions.changeOrderInput(swapChange(tax, discountOn('@{new1}')));
            System.assert(false, 'Change references are unique across all parts');
        } catch (SomServiceActions.BadInputException e) {
            System.assertEquals('A change reference can be used only once', e.getMessage());
        }

        Map<String, Object> valid = swapChange(taxOn('@{new1}'), discountOn('@{new1}'));
        List<Object> taxes = (List<Object>) valid.get('orderItemTaxLineItemSummaries');
        taxes.add(taxes[0]);
        try {
            SomServiceActions.changeOrderInput(valid);
            System.assert(false, 'An existing tax record may be updated once');
        } catch (SomServiceActions.BadInputException e) {
            System.assertEquals('The same record appears twice in a change', e.getMessage());
        }
    }

    @IsTest
    static void aNewLineTakesItsOwnTaxAndDiscount() {
        ConnectApi.ChangeOrderSummaryInputRepresentation c = SomServiceActions.changeOrderInput(swapChange(taxOn('@{new1}'), discountOn('@{new1}')));
        System.assertEquals(2, c.orderItemTaxLineItemSummaries.size());
        System.assertEquals('tax1', c.orderItemTaxLineItemSummaries[1].referenceId);
        System.assertEquals(1, c.orderItemAdjustmentLineSummaries.size());
        System.assertEquals('adj1', c.orderItemAdjustmentLineSummaries[0].referenceId);
        // An existing line by its Id, as Edit sends it, still goes.
        System.assertEquals(1, SomServiceActions.changeOrderInput(swapChange(taxOn(LINE), discountOn(LINE))).orderItemAdjustmentLineSummaries.size());

        // Refused: a group's reference, a reference that isn't one, and a reference on an update.
        Map<String, Object> onUpdate = discountOn('@{new1}');
        onUpdate.put('changeType', 'Update');
        ((Map<String, Object>) onUpdate.get('orderItemAdjustmentLineSummary')).put('Id', '0ah000000000037AAA');
        List<Map<String, Object>> bad = new List<Map<String, Object>>{
            swapChange(taxOn('@{grp1}'), discountOn('@{new1}')), swapChange(taxOn('@{new1}'), discountOn('new1')), swapChange(taxOn('@{new1}'), onUpdate) };
        for (Map<String, Object> b : bad) {
            try {
                SomServiceActions.changeOrderInput(b);
                System.assert(false, 'should refuse ' + JSON.serialize(b));
            } catch (SomServiceActions.BadInputException e) {
                System.assert(e.getMessage() != null);
            }
        }
    }

    // The store's tax on a product Edit or Swap adds: a New tax line on the new line, named by its reference. Only a New tax
    // or discount line may name one; anything else still takes an Id.
    static Map<String, Object> taxChange(String changeType, Map<String, Object> rec) {
        return new Map<String, Object>{ 'changeReason' => 'Other', 'orderItemSummaries' => new List<Object>{ newLine('new1', 'Chai', 20.5) },
            'orderItemTaxLineItemSummaries' => new List<Object>{ new Map<String, Object>{ 'changeType' => changeType, 'referenceId' => 'tax1', 'orderItemTaxLineItemSummary' => rec } } };
    }
    @IsTest
    static void putsTheStoresTaxOnANewLine() {
        ConnectApi.ChangeOrderSummaryInputRepresentation c = SomServiceActions.changeOrderInput(taxChange('New', new Map<String, Object>{
            'OrderItemSummaryId' => '@{new1}', 'Name' => 'Sales tax', 'Type' => 'Estimated', 'Amount' => 1.69, 'TaxEffectiveDate' => '2026-10-26' }));
        System.assertEquals(1, c.orderItemTaxLineItemSummaries.size());
        System.assertEquals('tax1', c.orderItemTaxLineItemSummaries[0].referenceId);

        // Refused: a reference that isn't a new line's.
        List<Map<String, Object>> bad = new List<Map<String, Object>>{
            taxChange('New', new Map<String, Object>{ 'OrderItemSummaryId' => '@{new1}', 'Name' => 'Sales tax', 'Amount' => -1 }),
            taxChange('New', new Map<String, Object>{ 'OrderItemSummaryId' => '@{grp1}', 'Name' => 'Sales tax', 'Amount' => 1 }),
            taxChange('New', new Map<String, Object>{ 'OrderItemSummaryId' => '@{new1} ', 'Name' => 'Sales tax', 'Amount' => 1 }) };
        for (Map<String, Object> b : bad) {
            try {
                SomServiceActions.changeOrderInput(b);
                System.assert(false, 'should refuse ' + JSON.serialize(b));
            } catch (SomServiceActions.BadInputException e) {
                System.assert(e.getMessage() != null);
            }
        }
    }

    // Through the named credential: only the gate's checkout calls, with only their fields, and nothing else.
    @IsTest
    static void callsTheApiOnlyForTheCheckoutCallsItLists() {
        String ws = '0ZEB0000000LYyWOAW', acc = '001000000000015AAA', co = '2z9000000000038AAA';
        System.assertNotEquals(null, SomServiceActions.connectFieldsFor('POST', '/commerce/webstores/' + ws + '/checkouts?effectiveAccountId=' + acc));
        System.assertNotEquals(null, SomServiceActions.connectFieldsFor('GET', '/commerce/webstores/' + ws + '/checkouts/' + co + '?effectiveAccountId=' + acc));
        System.assertNotEquals(null, SomServiceActions.connectFieldsFor('POST', '/commerce/webstores/' + ws + '/payments/token?effectiveAccountId=' + acc));
        for (List<String> bad : new List<List<String>>{ new List<String>{ 'GET', '/commerce/webstores/' + ws + '/checkouts?effectiveAccountId=' + acc },
                new List<String>{ 'DELETE', '/commerce/webstores/' + ws + '/checkouts/' + co + '?effectiveAccountId=' + acc },
                new List<String>{ 'POST', '/commerce/webstores/' + ws + '/checkouts' },
                new List<String>{ 'POST', '/commerce/webstores/' + ws + '/carts?effectiveAccountId=' + acc },
                new List<String>{ 'GET', '/sobjects/Account/' + acc } }) {
            System.assertEquals(null, SomServiceActions.connectFieldsFor(bad[0], bad[1]), bad[1]);
        }
        // A field the call doesn't take never leaves; a GET that isn't a checkout is refused.
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/commerce/webstores/' + ws + '/checkouts?effectiveAccountId=' + acc,
            'body' => new Map<String, Object>{ 'cartId' => CART, 'contactInfo' => new Map<String, Object>() } });
        System.assertEquals(400, r.get('status'));
        System.assert(message(r).startsWith('Refused'));
        r = post(new Map<String, Object>{ 'method' => 'GET', 'path' => '/sobjects/Account/' + acc });
        System.assertEquals(400, r.get('status'));
        System.assert(message(r).startsWith('Refused'));
        // A listed call goes out once, to the named credential; the self-check reads the API's root through it.
        Test.setMock(HttpCalloutMock.class, new SelfMock());
        System.assertEquals(true, ((Map<String, Object>) post(new Map<String, Object>{ 'method' => 'GET', 'path' => '/self-check' }).get('body')).get('authorized'));
        r = post(new Map<String, Object>{ 'method' => 'GET', 'path' => '/commerce/webstores/' + ws + '/checkouts/' + co + '?effectiveAccountId=' + acc });
        System.assertEquals(200, r.get('status'));
        System.assertEquals(co, ((Map<String, Object>) r.get('body')).get('checkoutId'));
    }

    // The pickup estimate, a read with no Apex method: through the named credential, with only its own fields.
    @IsTest
    static void pickupEstimateCopiesOnlyItsFields() {
        String path = '/commerce/delivery/estimation-setup/alpine/estimate/bopis';
        System.assertNotEquals(null, SomServiceActions.connectFieldsFor('POST', path));
        System.assertEquals(null, SomServiceActions.connectFieldsFor('GET', path));
        System.assertEquals(null, SomServiceActions.connectFieldsFor('POST', path + '/x'));
        Map<String, Object> body = new Map<String, Object>{ 'products' => new List<Object>{ new Map<String, Object>{ 'stockKeepingUnit' => 'A', 'quantity' => 1 } },
            'address' => new Map<String, Object>{ 'countryCode' => 'US', 'postalCode' => '60611' }, 'unit' => 'mi', 'radius' => 25, 'maxReturnedLocations' => 5 };
        Map<String, Object> withStreet = body.clone();
        withStreet.put('street', '1 Main St');
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => path, 'body' => withStreet });
        System.assertEquals(400, r.get('status'));
        System.assert(message(r).startsWith('Refused'));
        // Inside the address and the products, only their own fields: no coordinates, no street, nothing else on a product.
        for (Map<String, Object> bad : new List<Map<String, Object>>{
                new Map<String, Object>{ 'address' => new Map<String, Object>{ 'countryCode' => 'US', 'postalCode' => '60611', 'latitude' => 41.9 } },
                new Map<String, Object>{ 'address' => new Map<String, Object>{ 'countryCode' => 'US', 'street' => '1 Main St' } },
                new Map<String, Object>{ 'products' => new List<Object>{ new Map<String, Object>{ 'stockKeepingUnit' => 'A', 'quantity' => 1, 'price' => 3 } } },
                new Map<String, Object>{ 'address' => '60611' } }) {
            Map<String, Object> b = body.clone();
            b.putAll(bad);
            r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => path, 'body' => b });
            System.assertEquals(400, r.get('status'), String.valueOf(bad));
            System.assert(message(r).startsWith('Refused'), message(r));
        }
        CaptureMock m = new CaptureMock();
        Test.setMock(HttpCalloutMock.class, m);
        r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => path, 'body' => body });
        System.assertEquals(200, r.get('status'));
        System.assert(m.endpoint.endsWith('/services/data/v68.0' + path), m.endpoint);
        Map<String, Object> sent = (Map<String, Object>) JSON.deserializeUntyped(m.body);
        System.assertEquals(new Set<String>{ 'products', 'address', 'unit', 'radius', 'maxReturnedLocations' }, sent.keySet());
    }

    // A fulfillment order's routing explanation, a read core serves over Connect REST only: through the named credential as a
    // GET with no body, and only for a fulfillment order's Id.
    @IsTest
    static void routingExplanationIsAGetWithNoBody() {
        String path = '/commerce/fulfillment/fulfillment-orders/' + FO + '/routing-explanation';
        System.assertNotEquals(null, SomServiceActions.connectFieldsFor('GET', path));
        System.assertNotEquals(null, SomServiceActions.connectFieldsFor('GET', path.replace(FO, FO.left(15))));
        for (List<String> bad : new List<List<String>>{ new List<String>{ 'POST', path }, new List<String>{ 'PATCH', path },
                new List<String>{ 'GET', path.replace(FO, RO) }, new List<String>{ 'GET', path.replace(FO, FO.left(14)) }, new List<String>{ 'GET', path.replace(FO, FO + 'A') },
                new List<String>{ 'GET', path + '/x' }, new List<String>{ 'GET', path + '?x=1' }, new List<String>{ 'GET', '/commerce/fulfillment/fulfillment-orders/' + FO } }) {
            System.assertEquals(null, SomServiceActions.connectFieldsFor(bad[0], bad[1]), bad[0] + ' ' + bad[1]);
        }
        // Another record's Id is refused before anything goes out, and so is a body.
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'GET', 'path' => path.replace(FO, RO) });
        System.assertEquals(400, r.get('status'));
        System.assert(message(r).startsWith('Refused'), message(r));
        r = post(new Map<String, Object>{ 'method' => 'GET', 'path' => path, 'body' => new Map<String, Object>{ 'q' => 'x' } });
        System.assertEquals(400, r.get('status'));
        System.assert(message(r).startsWith('Refused'), message(r));
        CaptureMock m = new CaptureMock();
        Test.setMock(HttpCalloutMock.class, m);
        r = post(new Map<String, Object>{ 'method' => 'GET', 'path' => path });
        System.assertEquals(200, r.get('status'));
        System.assertEquals('callout:SOM_Service_Self/services/data/v68.0' + path, m.endpoint);
        System.assertEquals('GET', m.method);
        System.assert(String.isBlank(m.body), m.body);
        // Without the agent's API access: the step to take, as for checkout.
        Test.setMock(HttpCalloutMock.class, new SelfMock(401));
        r = post(new Map<String, Object>{ 'method' => 'GET', 'path' => path });
        System.assertEquals(403, r.get('status'));
        System.assertEquals('NEEDS_AUTHORIZATION', errorCode(r));
    }

    // A token Salesforce couldn't refresh comes back as the step to take, for checkout and for cart pricing alike.
    private class OpenPricingCart extends SomServicePayNow.StoreData {
        public override Map<String, Object> mutationCart(Id id, Boolean includeAmount) {
            System.assertEquals(System.Id.valueOf(CART), id);
            return new Map<String, Object>{ 'Id' => id };
        }
        public override Boolean paymentLinksAvailable() { return false; }
    }

    @IsTest
    static void asksForAuthorizationWhenTheCredentialIsRefused() {
        String ws = '0ZEB0000000LYyWOAW', acc = '001000000000015AAA', co = '2z9000000000038AAA';
        Test.setMock(HttpCalloutMock.class, new SelfMock(401));
        System.assertEquals(false, ((Map<String, Object>) post(new Map<String, Object>{ 'method' => 'GET', 'path' => '/self-check' }).get('body')).get('authorized'));
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'GET', 'path' => '/commerce/webstores/' + ws + '/checkouts/' + co + '?effectiveAccountId=' + acc });
        System.assertEquals(403, r.get('status'));
        System.assertEquals('NEEDS_AUTHORIZATION', ((Map<String, Object>) ((List<Object>) r.get('body'))[0]).get('errorCode'));
        SomServicePayNow.data = new OpenPricingCart();
        List<Object> rows = SomServiceActions.cartAction('priceCart', new List<Object>{ new Map<String, Object>{ 'cartId' => CART } });
        Map<String, Object> err = (Map<String, Object>) ((List<Object>) ((Map<String, Object>) rows[0]).get('errors'))[0];
        System.assertEquals(false, ((Map<String, Object>) rows[0]).get('isSuccess'));
        System.assertEquals('NEEDS_AUTHORIZATION', err.get('errorCode'));
        System.assertEquals(SomServiceActions.AUTHORIZE, err.get('message'));
    }
    // A callout that fails before anything answers: the credential not allowed yet is the step to take, anything else the
    // action's failure. The self-check says which.
    @IsTest
    static void aCalloutThatFailsSaysWhy() {
        String checkout = '/commerce/webstores/0ZEB0000000LYyWOAW/checkouts/2z9000000000038AAA?effectiveAccountId=001000000000015AAA';
        Test.setMock(HttpCalloutMock.class, new FailingMock('We couldn\'t access the credential(s). You might not have the required permissions.'));
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'GET', 'path' => checkout });
        System.assertEquals(403, r.get('status'));
        System.assertEquals('NEEDS_AUTHORIZATION', errorCode(r));
        Map<String, Object> check = (Map<String, Object>) post(new Map<String, Object>{ 'method' => 'GET', 'path' => '/self-check' }).get('body');
        System.assertEquals(false, check.get('authorized'));
        System.assertEquals('not authorized', check.get('reason'));
        Test.setMock(HttpCalloutMock.class, new FailingMock('Read timed out'));
        r = post(new Map<String, Object>{ 'method' => 'GET', 'path' => checkout });
        System.assertEquals(400, r.get('status'));
        System.assertEquals('ACTION_FAILED', errorCode(r));
        check = (Map<String, Object>) post(new Map<String, Object>{ 'method' => 'GET', 'path' => '/self-check' }).get('body');
        System.assertEquals('Read timed out', check.get('reason'));
    }

    // Pricing a cart goes through the named credential: the action's row comes back as its output, or as why it failed.
    @IsTest
    static void pricesACartThroughTheApi() {
        SomServicePayNow.data = new OpenPricingCart();
        Test.setMock(HttpCalloutMock.class, new SelfMock(200, '[{"isSuccess":true,"outputValues":{"cartId":"' + CART + '"},"errors":[]}]'));
        Map<String, Object> row = (Map<String, Object>) SomServiceActions.cartAction('priceCart', new List<Object>{ new Map<String, Object>{ 'cartId' => CART } })[0];
        System.assertEquals(true, row.get('isSuccess'), JSON.serialize(row));
        System.assertEquals(CART, ((Map<String, Object>) row.get('outputValues')).get('cartId'));
        Test.setMock(HttpCalloutMock.class, new SelfMock(200, '[{"isSuccess":false,"outputValues":null,"errors":[{"message":"No price for that product"}]}]'));
        row = (Map<String, Object>) SomServiceActions.cartAction('priceCart', new List<Object>{ new Map<String, Object>{ 'cartId' => CART } })[0];
        System.assertEquals(false, row.get('isSuccess'));
        String m = (String) ((Map<String, Object>) ((List<Object>) row.get('errors'))[0]).get('message');
        System.assert(m.startsWith('The store couldn\'t price the cart') && m.contains('No price for that product'), m);
    }

    // Each cart action reaches its own ConnectApi method (or action) with its typed input; a made-up cart fails as that row's error.
    @IsTest
    static void eachCartActionRunsItsOwnMethod() {
        String ITEM = '0a9000000000039AAA';
        Map<String, Map<String, Object>> inputs = new Map<String, Map<String, Object>>{
            'createCart' => new Map<String, Object>{ 'webStoreId' => STORE, 'cartInput' => new Map<String, Object>{ 'effectiveAccountId' => ACCOUNT_ID } },
            'addCartItem' => new Map<String, Object>{ 'webStoreId' => STORE, 'effectiveAccountId' => ACCOUNT_ID, 'cartStateOrId' => CART,
                'cartItemInput' => new Map<String, Object>{ 'productId' => '01tB0000001q1BnIAI', 'quantity' => 1 } },
            'updateCartItem' => new Map<String, Object>{ 'webStoreId' => STORE, 'effectiveAccountId' => ACCOUNT_ID, 'cartStateOrId' => CART, 'cartItemId' => ITEM,
                'cartItemInput' => new Map<String, Object>{ 'quantity' => 2 } },
            'deleteCart' => new Map<String, Object>{ 'webStoreId' => STORE, 'effectiveAccountId' => ACCOUNT_ID, 'cartStateOrId' => CART },
            'createInvRsvForCart' => new Map<String, Object>{ 'webStoreId' => STORE, 'activeCartOrId' => CART, 'effectiveAccountId' => ACCOUNT_ID,
                'cartInventoryReservationInputRepresentation' => new Map<String, Object>{ 'durationInSeconds' => 600 } },
            'deleteInvRsvForCart' => new Map<String, Object>{ 'webStoreId' => STORE, 'activeCartOrId' => CART, 'effectiveAccountId' => ACCOUNT_ID },
            'previewCartToExchangeOrder' => new Map<String, Object>{ 'previewCartToExchangeOrderInput' => new Map<String, Object>{ 'exchangeCartId' => CART, 'orderSummaryId' => OS, 'referenceId' => RO } },
            'submitCartToExchangeOrder' => new Map<String, Object>{ 'submitCartToExchangeOrderInput' => new Map<String, Object>{ 'exchangeCartId' => CART, 'orderSummaryId' => OS,
                'referenceId' => RO, 'reservationType' => 'NONE' } },
            'orderToCartAction' => new Map<String, Object>{ 'orderSummaryID' => OS },
            'registerGuestBuyer' => new Map<String, Object>{ 'webstoreId' => STORE, 'accountId' => ACCOUNT_ID } };
        for (String name : inputs.keySet()) {
            Map<String, Object> row = (Map<String, Object>) SomServiceActions.cartAction(name, new List<Object>{ inputs.get(name) })[0];
            if (name.startsWith('delete') && row.get('isSuccess') == true) continue; // deleting what isn't there may be no error
            System.assertEquals(false, row.get('isSuccess'), name + ': ' + JSON.serialize(row));
            System.assertNotEquals(null, ((Map<String, Object>) ((List<Object>) row.get('errors'))[0]).get('message'), name);
        }
        ConnectApi.PreviewCartToExchangeOrderInputRepresentation x = (ConnectApi.PreviewCartToExchangeOrderInputRepresentation) SomServiceActions.cartValue('previewCartToExchangeOrderInput',
            new Map<String, Object>{ 'exchangeCartId' => CART, 'orderSummaryId' => OS, 'referenceId' => RO });
        System.assertEquals(RO, x.referenceId);
    }

    // A payment call runs its own ConnectApi method once SomServicePayment holds it to its order: with made-up Ids, the
    // payment API's own error comes back. With no scope it's refused, and so is a field the call doesn't take.
    @IsTest
    static void eachPaymentPathRunsItsOwnMethod() {
        String PM = '03O000000000040EAA', GW = '0b0B00000008x2rIAA', PA = '0Xc000000000041CAA';
        SomServicePayment.Facts f = new SomServicePayment.Facts();
        f.orderId = OS; f.accountId = ACCOUNT_ID; f.storeGateway = GW; f.shortBy = 50; f.cardAccount = ACCOUNT_ID; f.cardGateway = GW; f.holdAccount = ACCOUNT_ID; f.holdScope = SomServicePayment.holdScope(OS, null); f.holdBalance = 50; f.currencyCode = 'USD';
        SomServicePayment.testFacts = f;
        Map<String, Object> scope = new Map<String, Object>{ 'orderSummaryId' => OS };
        Map<String, Map<String, Object>> calls = new Map<String, Map<String, Object>>{
            '/commerce/payments/payment-methods' => new Map<String, Object>{ 'paymentGatewayId' => GW,
                'cardPaymentMethod' => new Map<String, Object>{ 'cardHolderName' => 'Avery Chen', 'cardNumber' => '4111111111111111', 'cvv' => '123', 'expiryMonth' => 12, 'expiryYear' => 2030, 'accountId' => ACCOUNT_ID },
                'address' => new Map<String, Object>{ 'street' => '1 Main', 'city' => 'Austin', 'state' => 'TX', 'postalCode' => '78701', 'country' => 'US' } },
            '/commerce/payments/authorizations' => new Map<String, Object>{ 'amount' => 26.4, 'currencyIsoCode' => 'USD', 'accountId' => ACCOUNT_ID, 'effectiveDate' => '2026-10-26T12:00:00Z',
                'paymentGatewayId' => GW, 'paymentMethod' => new Map<String, Object>{ 'id' => PM }, 'idempotencyKey' => 'k1' },
            '/commerce/payments/authorizations/' + PA + '/reversals' => new Map<String, Object>{ 'amount' => 26.4, 'accountId' => ACCOUNT_ID, 'effectiveDate' => '2026-10-26T12:00:00Z', 'idempotencyKey' => 'k2' },
            '/commerce/order-management/order-payment-summaries' => new Map<String, Object>{ 'orderSummaryId' => OS, 'paymentAuthorizationId' => PA } };
        for (String path : calls.keySet()) {
            System.assertNotEquals(null, SomServiceActions.payKey(path), path);
            Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => path, 'body' => calls.get(path), 'scope' => scope });
            System.assertNotEquals(422, r.get('status'), path + ': ' + JSON.serialize(r));
            if (r.get('status') == 400) System.assertNotEquals('BAD_REQUEST', ((Map<String, Object>) ((List<Object>) r.get('body'))[0]).get('errorCode'), path + ': ' + JSON.serialize(r));
            Map<String, Object> none = post(new Map<String, Object>{ 'method' => 'POST', 'path' => path, 'body' => calls.get(path) });
            System.assertEquals(422, none.get('status'), path);
            System.assert(message(none).contains('names the order'), message(none));
        }
        Map<String, Object> extra = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/commerce/payments/authorizations', 'scope' => scope,
            'body' => new Map<String, Object>{ 'amount' => 1, 'cardPaymentMethod' => new Map<String, Object>() } });
        System.assertEquals(400, extra.get('status'));
        System.assert(message(extra).contains('cardPaymentMethod'), message(extra));
        System.assertEquals(null, SomServiceActions.payKey('/commerce/payments/sales'));
        ConnectApi.SubmitCartToExchangeOrderInputRepresentation x = (ConnectApi.SubmitCartToExchangeOrderInputRepresentation) SomServiceActions.cartValue('submitCartToExchangeOrderInput',
            new Map<String, Object>{ 'exchangeCartId' => CART, 'orderSummaryId' => OS, 'referenceId' => RO, 'reservationType' => 'FULL',
                'paymentInfoList' => new List<Object>{ new Map<String, Object>{ 'paymentAuthorizationId' => PA, 'paymentMethodId' => PM } } });
        System.assertEquals(PA, x.paymentInfoList[0].paymentAuthorizationId);
    }

    // Valid inputs with inaccessible records reach the policy gate when the action requires one.
    @IsTest
    static void returnAndFulfillmentCallsReachOrderManagement() {
        Map<String, Object> calls = new Map<String, Object>{
            '/commerce/returns/return-orders' => new Map<String, Object>{ 'orderSummaryId' => OS, 'status' => 'Submitted', 'returnOrderLifeCycleType' => 'MANAGED',
                'returnOrderLineItems' => new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => LINE, 'quantityExpected' => 1, 'reasonForReturn' => 'Damaged' } } },
            '/commerce/returns/return-orders/' + RO + '/actions/return-items' => new Map<String, Object>{ 'returnOrderItems' => new List<Object>{ new Map<String, Object>{
                'returnOrderLineItemId' => RL, 'quantityReceived' => 1, 'quantityRejected' => 0, 'quantityReturned' => 1, 'quantityToCancel' => 0 } } },
            '/commerce/fulfillment/fulfillment-orders' => new Map<String, Object>{ 'orderSummaryId' => OS, 'orderDeliveryGroupSummaryId' => '0ag000000000026AAA',
                'fulfillmentGroups' => new List<Object>{ new Map<String, Object>{ 'fulfilledFromLocationId' => LOC, 'fulfillmentType' => 'Warehouse',
                    'orderItemSummaries' => new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => LINE, 'quantity' => 1 } } } } },
            '/commerce/fulfillment/fulfillment-orders/' + FO + '/actions/cancel-item' => new Map<String, Object>{ 'fulfillmentOrderLineItemsToCancel' => new List<Object>{
                new Map<String, Object>{ 'fulfillmentOrderLineItemId' => FL, 'quantity' => 1 } } },
            '/commerce/order-management/order-summaries/' + OS + '/async-actions/ensure-funds-async' => new Map<String, Object>{ 'invoiceId' => '3tt000000000027AAA' } };
        for (String path : calls.keySet()) {
            Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => path, 'body' => calls.get(path) });
            Boolean guarded = path.startsWith('/commerce/returns/') || path.endsWith('/actions/cancel-item');
            System.assertEquals(guarded ? 422 : 400, r.get('status'), path);
            System.assertEquals(guarded ? 'POLICY_REFUSED' : 'ACTION_FAILED', errorCode(r), path + ': ' + message(r));
        }
    }

    // ---------- record writes, on records made here ----------
    static Account business(String name) {
        Account a = new Account(Name = name);
        Schema.RecordTypeInfo rt = Schema.SObjectType.Account.getRecordTypeInfosByDeveloperName().get('Business_Account');
        if (rt != null && rt.isAvailable()) a.put('RecordTypeId', rt.getRecordTypeId());
        insert a;
        return a;
    }
    static ProcessException exceptionOn(Id attachedTo) {
        ProcessException pe = new ProcessException(AttachedToId = attachedTo, Message = 'Payment declined', Category = 'Returns', Status = 'New', Priority = 'Low', Severity = 'Low');
        insert pe;
        return pe;
    }

    // A return order moves along and takes a note, is cancelled while nothing on it is received, and then keeps its status.
    // One pending an exchange only goes live or is undone.
    @IsTest
    static void aReturnOrdersStatusAndNoteAreWritten() {
        ReturnOrder ro = new ReturnOrder(Status = 'Submitted');
        ReturnOrder pending = new ReturnOrder(Status = 'Pending Exchange');
        insert new List<ReturnOrder>{ ro, pending };
        String path = '/sobjects/ReturnOrder/' + ro.Id;
        System.assertEquals(204, patch(path, new Map<String, Object>{ 'Status' => 'Approved', 'Description' => 'Checked with the customer' }).get('status'));
        ReturnOrder after = [SELECT Status, Description FROM ReturnOrder WHERE Id = :ro.Id];
        System.assertEquals('Approved', after.Status);
        System.assertEquals('Checked with the customer', after.Description);
        System.assertEquals(204, patch(path, new Map<String, Object>{ 'Status' => 'Canceled' }).get('status'));
        refused(path, new Map<String, Object>{ 'Status' => 'Submitted' }, 'Refused: a closed or cancelled return order');
        path = '/sobjects/ReturnOrder/' + pending.Id;
        refused(path, new Map<String, Object>{ 'Description' => 'A note' }, 'Refused: a return order pending an exchange');
        System.assertEquals(204, patch(path, new Map<String, Object>{ 'Status' => 'Submitted' }).get('status'));
        System.assertEquals('Submitted', [SELECT Status FROM ReturnOrder WHERE Id = :pending.Id].Status);
    }

    // A fulfillment order that hasn't shipped takes a status short of the warehouse's steps.
    @IsTest
    static void aFulfillmentOrdersStatusIsWritten() {
        FulfillmentOrder fo = new FulfillmentOrder(FulfilledToName = 'Avery Zyxw', Status = 'Draft');
        insert fo;
        fo = [SELECT Id, Status, LastModifiedDate FROM FulfillmentOrder WHERE Id = :fo.Id];
        Map<String, Object> request = new Map<String, Object>{ 'method' => 'PATCH', 'path' => '/sobjects/FulfillmentOrder/' + fo.Id,
            'body' => new Map<String, Object>{ 'Status' => 'Allocated' },
            'scope' => new Map<String, Object>{ 'fulfillmentStatus' => 'Draft', 'fulfillmentModifiedAt' => 'invalid' } };
        System.assertEquals(409, post(request).get('status'));
        request.put('scope', new Map<String, Object>{ 'fulfillmentStatus' => 'Draft', 'fulfillmentModifiedAt' => fo.LastModifiedDate });
        System.assertEquals(204, post(request).get('status'));
        Map<String, Object> stale = post(request);
        System.assertEquals(409, stale.get('status'), 'Reusing the reviewed state conflicts after the write');
        Map<String, Object> error = (Map<String, Object>) ((List<Object>) stale.get('body'))[0];
        System.assertEquals('FULFILLMENT_STATUS_CHANGED', error.get('errorCode'));
        fo = [SELECT Id, Status, LastModifiedDate FROM FulfillmentOrder WHERE Id = :fo.Id];
        System.assertEquals('Allocated', fo.Status);
        request.put('body', new Map<String, Object>{ 'Status' => 'Draft' });
        request.put('scope', new Map<String, Object>{ 'fulfillmentStatus' => fo.Status, 'fulfillmentModifiedAt' => fo.LastModifiedDate });
        System.assertEquals(400, post(request).get('status'), 'Even a current review cannot move backward');
    }

    // Mark fulfilled, as om-actions.js sends it: the fulfillment order read, its shipment (what it copies named "@{fo.<field>}"),
    // one item per line, then Fulfilled.
    static Map<String, Object> composite(Object body) {
        return new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => body };
    }
    static Map<String, Object> fulfilledStep(String fo) {
        return new Map<String, Object>{ 'method' => 'PATCH', 'url' => V + 'FulfillmentOrder/' + fo, 'referenceId' => 'done', 'body' => new Map<String, Object>{ 'Status' => 'Fulfilled' } };
    }
    static Map<String, Object> fulfilBody(String fo, List<Map<String, Object>> items) {
        List<String> read = new List<String>();
        Map<String, Object> ship = new Map<String, Object>{ 'FulfillmentOrderId' => fo, 'Status' => 'Shipped', 'TrackingNumber' => '1Z999AA10123456784', 'Provider' => 'UPS',
            'TrackingUrl' => 'https://www.ups.com/track?tracknum=1Z999AA10123456784', 'ExpectedDeliveryDate' => '2026-11-03T12:00:00.000Z' };
        for (String k : SomServiceActions.SHIPMENT_COPY.keySet()) {
            ship.put(k, '@{fo.' + SomServiceActions.SHIPMENT_COPY.get(k) + '}');
            read.add(SomServiceActions.SHIPMENT_COPY.get(k));
        }
        List<Object> steps = new List<Object>{ new Map<String, Object>{ 'method' => 'GET', 'url' => V + 'FulfillmentOrder/' + fo + '?fields=' + String.join(read, ','), 'referenceId' => 'fo' },
            new Map<String, Object>{ 'method' => 'POST', 'url' => V + 'Shipment', 'referenceId' => 'ship', 'body' => ship } };
        for (Integer i = 0; i < items.size(); i++) steps.add(new Map<String, Object>{ 'method' => 'POST', 'url' => V + 'ShipmentItem', 'referenceId' => 'i' + (i + 1), 'body' => items[i] });
        steps.add(fulfilledStep(fo));
        return new Map<String, Object>{ 'allOrNone' => true, 'compositeRequest' => steps };
    }
    static Map<String, Object> shipItem(String line, String orderLine, Integer quantity) {
        return new Map<String, Object>{ 'ShipmentId' => '@{ship.id}', 'FulfillmentOrderLineItemId' => line, 'OrderItemSummaryId' => orderLine, 'Quantity' => quantity };
    }

    // Each step keeps its one shape: the shipment copies what it takes from the fulfillment order, sets nothing else, and takes
    // a tracking link and a day; its items are on it; and the last step is Fulfilled.
    @IsTest
    static void markFulfilledIsOneShape() {
        System.assertEquals('Refused: no such fulfillment order', message(post(composite(fulfilBody(FO, new List<Map<String, Object>>{ shipItem(FL, LINE, 1) })))));
        Map<Integer, String> want = new Map<Integer, String>{ 0 => 'Refused: a shipment takes its ShipToStreet from the fulfillment order', 1 => 'Refused: a shipment doesn\'t set ActualDeliveryDate',
            2 => 'Refused: use an HTTPS tracking link from UPS, FedEx, or USPS', 3 => 'Refused: an item goes on the shipment made with it', 4 => 'Refused: not the fulfilment this app sends',
            5 => 'Refused: not the fulfilment this app sends', 6 => 'Refused: not the fulfilment this app sends', 7 => 'Refused: a shipment for this fulfillment order, as Shipped',
            8 => 'Refused: an expected delivery is a day, at noon UTC', 9 => 'Refused: not the fulfilment this app sends',
            10 => 'Refused: use an HTTPS tracking link from UPS, FedEx, or USPS' };
        for (Integer k : want.keySet()) {
            Map<String, Object> b = fulfilBody(FO, new List<Map<String, Object>>{ shipItem(FL, LINE, 1) });
            List<Object> steps = (List<Object>) b.get('compositeRequest');
            Map<String, Object> ship = (Map<String, Object>) ((Map<String, Object>) steps[1]).get('body');
            if (k == 0) ship.put('ShipToStreet', '1 Zyxw Way');
            if (k == 1) ship.put('ActualDeliveryDate', '2026-11-03T12:00:00.000Z');
            if (k == 2) ship.put('TrackingUrl', 'javascript:alert(1)');
            if (k == 3) ((Map<String, Object>) ((Map<String, Object>) steps[2]).get('body')).put('ShipmentId', '0OB000000000042GAA');
            if (k == 4) ((Map<String, Object>) ((Map<String, Object>) steps[3]).get('body')).put('Status', 'Shipped');
            if (k == 5) ((Map<String, Object>) steps[0]).put('url', V + 'FulfillmentOrder/' + FO + '?fields=FulfilledToName,FulfilledToPhone');
            if (k == 6) b.put('allOrNone', false);
            if (k == 7) ship.put('FulfillmentOrderId', '0a3000000000991AAA');
            if (k == 8) ship.put('ExpectedDeliveryDate', '2026-11-03');
            if (k == 9) steps.remove(2);
            if (k == 10) ship.put('TrackingUrl', 'https://tracking.example.test/parcel');
            System.assertEquals(want.get(k), message(post(composite(b))), 'case ' + k);
        }
    }

    // Only a fulfillment order a warehouse has, not a store pickup, with every line on the shipment, all of each. Fulfilled
    // alone (no shipment) is written, or refused whole by the org's own automation (its invoicing needs an order).
    @IsTest
    static void markFulfilledHoldsToTheFulfillmentOrder() {
        FulfillmentOrder fo = new FulfillmentOrder(FulfilledToName = 'Avery Zyxw', Status = 'Draft');
        FulfillmentOrder pickup = new FulfillmentOrder(FulfilledToName = 'Avery Zyxw', Status = 'Draft', Type = 'In Store Pickup');
        insert new List<FulfillmentOrder>{ fo, pickup };
        List<Map<String, Object>> item = new List<Map<String, Object>>{ shipItem(FL, LINE, 1) };
        System.assert(message(post(composite(fulfilBody(fo.Id, item)))).startsWith('Refused: only a fulfillment order a warehouse has'), 'a Draft one');
        update new List<FulfillmentOrder>{ new FulfillmentOrder(Id = fo.Id, Status = 'Allocated'), new FulfillmentOrder(Id = pickup.Id, Status = 'Allocated') };
        System.assertEquals('Refused: the shipment takes every item on the fulfillment order, all of each', message(post(composite(fulfilBody(fo.Id, item)))));
        System.assertEquals('Refused: a store pickup closes as Picked Up, at the store', message(post(composite(fulfilBody(pickup.Id, item)))));
        Map<String, Object> r = post(composite(new Map<String, Object>{ 'allOrNone' => true, 'compositeRequest' => new List<Object>{ fulfilledStep(fo.Id) } }));
        List<Object> out = (List<Object>) ((Map<String, Object>) r.get('body')).get('compositeResponse');
        System.assertEquals(1, out.size(), 'the response without a shipment contains only the Fulfilled step');
        Map<String, Object> last = (Map<String, Object>) out[0];
        System.assertEquals('done', last.get('referenceId'));
        String now = [SELECT Status FROM FulfillmentOrder WHERE Id = :fo.Id].Status;
        if (last.get('httpStatusCode') == 204) {
            System.assertEquals('Fulfilled', now);
        } else {
            System.assertEquals(400, last.get('httpStatusCode'), JSON.serialize(r));
            System.assertEquals('Allocated', now, 'all or nothing');
        }
        if (SomServiceActions.canLinkShipment()) {
            Id fulfillmentId = fo.Id;
            System.assertEquals(0, Database.countQuery('SELECT COUNT() FROM Shipment WHERE FulfillmentOrderId = :fulfillmentId', AccessLevel.USER_MODE));
        }
    }

    // On a fulfillment order the org has (no order can be made in a test): one fewer of a line is refused; the whole of it is
    // written with its shipment, the ship-to its own, or the org's refusal comes back for all of it. Kept only in the test.
    @IsTest(SeeAllData=true)
    static void anOpenFulfillmentOrderIsMarkedFulfilledWithItsShipment() {
        FulfillmentOrder fo = null;
        for (FulfillmentOrder f : [SELECT Id, FulfilledToName, Type, (SELECT Id, OrderItemSummaryId, Quantity FROM FulfillmentOrderLineItems WHERE TypeCode = 'Product' AND Quantity > 0)
                FROM FulfillmentOrder WHERE StatusCategory IN ('ACTIVATED', 'FULFILLING') AND IsReship = false ORDER BY CreatedDate DESC LIMIT 50]) {
            if ((f.Type == null || !f.Type.containsIgnoreCase('pickup')) && !f.FulfillmentOrderLineItems.isEmpty() && f.FulfillmentOrderLineItems.size() <= 100) { fo = f; break; }
        }
        if (fo == null) return;
        List<Map<String, Object>> items = new List<Map<String, Object>>();
        for (FulfillmentOrderLineItem l : fo.FulfillmentOrderLineItems) items.add(shipItem(String.valueOf(l.Id), String.valueOf(l.OrderItemSummaryId), l.Quantity.intValue()));
        Integer first = (Integer) items[0].get('Quantity');
        items[0].put('Quantity', first + 1);
        System.assertEquals('Refused: the shipment takes every item on the fulfillment order, all of each', message(post(composite(fulfilBody(fo.Id, items)))));
        items[0].put('Quantity', first);
        Map<String, Object> r = post(composite(fulfilBody(fo.Id, items)));
        if (!SomServiceActions.canLinkShipment()) {
            System.assertEquals('Refused: this org cannot link a shipment to a fulfillment order', message(r));
            return;
        }
        List<Object> out = (List<Object>) ((Map<String, Object>) r.get('body')).get('compositeResponse');
        Map<String, Object> last = (Map<String, Object>) out[out.size() - 1];
        Id fulfillmentId = fo.Id;
        List<Shipment> made = Database.query('SELECT Id, ShipToName FROM Shipment WHERE FulfillmentOrderId = :fulfillmentId AND TrackingNumber = \'1Z999AA10123456784\'', AccessLevel.USER_MODE);
        if (last.get('referenceId') == 'done' && last.get('httpStatusCode') == 204) {
            System.assertEquals(items.size() + 3, out.size(), JSON.serialize(r));
            System.assertEquals('fo', ((Map<String, Object>) out[0]).get('referenceId'));
            System.assertEquals('ship', ((Map<String, Object>) out[1]).get('referenceId'));
            System.assertEquals('i1', ((Map<String, Object>) out[2]).get('referenceId'));
            System.assertEquals('Fulfilled', [SELECT Status FROM FulfillmentOrder WHERE Id = :fo.Id].Status);
            System.assertEquals(1, made.size());
            System.assertEquals(fo.FulfilledToName, made[0].ShipToName);
            System.assertEquals(items.size(), [SELECT COUNT() FROM ShipmentItem WHERE ShipmentId = :made[0].Id]);
        } else {
            System.assertEquals(1, out.size(), 'a failed shipment returns a single composite error');
            System.assertEquals('ship', last.get('referenceId'));
            System.assertEquals(400, last.get('httpStatusCode'), JSON.serialize(r));
            System.assertEquals(0, made.size(), 'all or nothing');
        }
    }

    // A process exception takes a status, a note and its customer's case.
    @IsTest
    static void aProcessExceptionsStatusNoteAndCaseAreWritten() {
        Account a = business('Zyxw Exception Outfitters 4471');
        ReturnOrder ro = new ReturnOrder(AccountId = a.Id, Status = 'Submitted');
        insert ro;
        ProcessException pe = exceptionOn(ro.Id);
        Case k = new Case(Subject = 'Zyxw refund', AccountId = a.Id);
        insert k;
        Map<String, Object> r = patch('/sobjects/ProcessException/' + pe.Id, new Map<String, Object>{ 'Status' => 'Triaged', 'Description' => 'Called the customer', 'CaseId' => k.Id });
        System.assertEquals(204, r.get('status'), JSON.serialize(r));
        ProcessException after = [SELECT Status, Description, CaseId FROM ProcessException WHERE Id = :pe.Id];
        System.assertEquals('Triaged', after.Status);
        System.assertEquals('Called the customer', after.Description);
        System.assertEquals(k.Id, after.CaseId);
    }

    // A new case for an exception is made with it, all or nothing: tied to some other case, or a case the org won't save,
    // and nothing is kept.
    @IsTest
    static void aNewCaseForAnExceptionIsMadeWithIt() {
        Account a = business('Zyxw Case Outfitters 4471');
        ReturnOrder ro = new ReturnOrder(AccountId = a.Id, Status = 'Submitted');
        insert ro;
        ProcessException pe = exceptionOn(ro.Id);
        Map<String, Object> kase = new Map<String, Object>{ 'method' => 'POST', 'url' => V + 'Case', 'referenceId' => 'case', 'body' => new Map<String, Object>{
            'Subject' => 'Zyxw payment declined', 'Description' => 'From the exception', 'Priority' => 'High', 'AccountId' => a.Id } };
        Map<String, Object> link = new Map<String, Object>{ 'method' => 'PATCH', 'url' => V + 'ProcessException/' + pe.Id, 'referenceId' => 'pe',
            'body' => new Map<String, Object>{ 'CaseId' => '@{case.id}', 'Status' => 'Triaged' } };
        Map<String, Object> composite = new Map<String, Object>{ 'allOrNone' => true, 'compositeRequest' => new List<Object>{ kase, link } };
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => composite });
        List<Object> steps = (List<Object>) ((Map<String, Object>) r.get('body')).get('compositeResponse');
        System.assertEquals(201, ((Map<String, Object>) steps[0]).get('httpStatusCode'), JSON.serialize(r));
        Id caseId = (Id) ((Map<String, Object>) ((Map<String, Object>) steps[0]).get('body')).get('id');
        System.assertEquals(caseId, [SELECT CaseId FROM ProcessException WHERE Id = :pe.Id].CaseId);
        System.assertEquals('High', [SELECT Priority FROM Case WHERE Id = :caseId].Priority);

        ((Map<String, Object>) link.get('body')).put('CaseId', '500000000000033AAA');
        r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => composite });
        System.assert(message(r).startsWith('Refused: the exception is tied to the case made for it'), message(r));
        ((Map<String, Object>) link.get('body')).put('CaseId', '@{case.id}');
        ((Map<String, Object>) kase.get('body')).put('AccountId', '001000000000043'); // no such customer: the org refuses the case
        r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => composite });
        steps = (List<Object>) ((Map<String, Object>) r.get('body')).get('compositeResponse');
        System.assertEquals(400, ((Map<String, Object>) steps[0]).get('httpStatusCode'), JSON.serialize(r));
        System.assertEquals(1, [SELECT COUNT() FROM Case WHERE Subject = 'Zyxw payment declined']);
    }

    // A return order's lines come down to what's still expected back, all or nothing, and never go up. One made here has no
    // order summary, and the org may refuse its lines' update ("Invalid ReturnOrder id"): that comes back as the step's own
    // failure, with nothing changed.
    @IsTest
    static void expectedQuantitiesOnlyGoDown() {
        ReturnOrder ro = new ReturnOrder(Status = 'Submitted');
        insert ro;
        ReturnOrderLineItem l = new ReturnOrderLineItem(ReturnOrderId = ro.Id, QuantityExpected = 3, QuantityReturned = 0);
        insert l;
        Map<String, Object> q = new Map<String, Object>{ 'method' => 'PATCH', 'url' => V + 'ReturnOrderLineItem/' + l.Id, 'referenceId' => 'q1', 'body' => new Map<String, Object>{ 'QuantityExpected' => 1 } };
        Map<String, Object> composite = new Map<String, Object>{ 'allOrNone' => true, 'compositeRequest' => new List<Object>{ q } };
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => composite });
        List<Object> steps = (List<Object>) ((Map<String, Object>) r.get('body')).get('compositeResponse');
        Map<String, Object> first = (Map<String, Object>) steps[0];
        Decimal now = [SELECT QuantityExpected FROM ReturnOrderLineItem WHERE Id = :l.Id].QuantityExpected;
        if (first.get('httpStatusCode') == 204) {
            System.assertEquals(1, now);
        } else {
            System.assertEquals(400, first.get('httpStatusCode'), JSON.serialize(r));
            System.assertEquals('ACTION_FAILED', ((Map<String, Object>) ((List<Object>) first.get('body'))[0]).get('errorCode'));
            System.assertEquals(3, now, 'all or nothing');
        }
        ((Map<String, Object>) q.get('body')).put('QuantityExpected', now.intValue() + 1);
        r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => composite });
        System.assertEquals('Refused: an expected quantity only goes down', message(r));
    }

    // A new business the org's duplicate rules match is refused with the record it matched, and nothing is saved; Create
    // anyway saves it past a rule that only alerts.
    @IsTest
    static void aDuplicateCustomerIsRefusedWithWhatItMatched() {
        Map<String, Object> contact = new Map<String, Object>{ 'AccountId' => '@{acct.id}', 'LastName' => 'Zyxw' };
        Map<String, Object> b = businessBody('Zyxw Duplicate Bikes 4471', contact);
        Map<String, Object> acct = (Map<String, Object>) ((List<Object>) b.get('compositeRequest'))[0];
        ((Map<String, Object>) acct.get('body')).putAll(new Map<String, Object>{ 'BillingStreet' => '1 Zyxw Way', 'BillingPostalCode' => '78701' });
        System.assertEquals(200, post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => b }).get('status'));
        Id first = [SELECT Id FROM Account WHERE Name = 'Zyxw Duplicate Bikes 4471'].Id;
        if ([SELECT COUNT() FROM DuplicateRule WHERE SobjectType = 'Account' AND IsActive = true] == 0) return; // an org with no rule for accounts

        Map<String, Object> step = (Map<String, Object>) ((List<Object>) ((Map<String, Object>) post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => b })
            .get('body')).get('compositeResponse'))[0];
        System.assertEquals('acct', step.get('referenceId'));
        System.assertEquals(400, step.get('httpStatusCode'), JSON.serialize(step));
        Map<String, Object> err = (Map<String, Object>) ((List<Object>) step.get('body'))[0];
        System.assertEquals('DUPLICATES_DETECTED', err.get('errorCode'), JSON.serialize(err));
        Map<String, Object> dup = (Map<String, Object>) err.get('duplicateResult');
        Map<String, Object> match = (Map<String, Object>) ((List<Object>) ((Map<String, Object>) ((List<Object>) dup.get('matchResults'))[0]).get('matchRecords'))[0];
        System.assertEquals(first, ((Map<String, Object>) match.get('record')).get('Id'));
        System.assertEquals(1, [SELECT COUNT() FROM Account WHERE Name = 'Zyxw Duplicate Bikes 4471']);
        if (dup.get('allowSave') != true) return; // a rule that blocks: Create anyway isn't offered

        for (Object s : (List<Object>) b.get('compositeRequest')) ((Map<String, Object>) s).put('httpHeaders', new Map<String, Object>{ 'Sforce-Duplicate-Rule-Header' => 'allowSave=true' });
        step = (Map<String, Object>) ((List<Object>) ((Map<String, Object>) post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => b })
            .get('body')).get('compositeResponse'))[0];
        System.assertEquals(201, step.get('httpStatusCode'), JSON.serialize(step));
        System.assertEquals(2, [SELECT COUNT() FROM Account WHERE Name = 'Zyxw Duplicate Bikes 4471']);
    }

    // A reship on a line the org can reship (no order can be made in a test): more than it can is refused; within it, the reship
    // and its line are written, or the org's refusal comes back for the whole of it. Written only in the test, which keeps nothing.
    @IsTest(SeeAllData=true)
    static void aReshipWithinWhatCanBeReshippedIsWritten() {
        List<OrderItemSummary> lines = [SELECT Id, OrderSummaryId, OrderSummary.AccountId, QuantityAvailableToReship, OrderDeliveryGroupSummary.OrderDeliveryMethodId FROM OrderItemSummary
            WHERE QuantityAvailableToReship > 0 AND TypeCode = 'Product' AND OrderSummary.AccountId != null AND OrderDeliveryGroupSummaryId != null ORDER BY CreatedDate DESC LIMIT 1];
        List<Schema.Location> locations = [SELECT Id FROM Location ORDER BY CreatedDate LIMIT 1];
        if (lines.isEmpty() || locations.isEmpty()) return;
        OrderItemSummary s = lines[0];
        Map<String, Object> b = reshipBody();
        List<Object> steps = (List<Object>) b.get('compositeRequest');
        ((Map<String, Object>) ((Map<String, Object>) steps[0]).get('body')).putAll(new Map<String, Object>{ 'AccountId' => String.valueOf(s.OrderSummary.AccountId),
            'OrderSummaryId' => String.valueOf(s.OrderSummaryId), 'DeliveryMethodId' => String.valueOf(s.OrderDeliveryGroupSummary.OrderDeliveryMethodId), 'FulfilledFromLocationId' => String.valueOf(locations[0].Id) });
        Map<String, Object> line = (Map<String, Object>) ((Map<String, Object>) steps[1]).get('body');
        Integer more = s.QuantityAvailableToReship.intValue() + 1;
        line.putAll(new Map<String, Object>{ 'OrderItemSummaryId' => String.valueOf(s.Id), 'Quantity' => more, 'OriginalQuantity' => more });
        System.assertEquals('Refused: that’s more than can be reshipped', message(post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => b })));

        line.putAll(new Map<String, Object>{ 'Quantity' => 1, 'OriginalQuantity' => 1 });
        Integer before = [SELECT COUNT() FROM FulfillmentOrder WHERE IsReship = true AND OrderSummaryId = :s.OrderSummaryId];
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => b });
        List<Object> out = (List<Object>) ((Map<String, Object>) r.get('body')).get('compositeResponse');
        Map<String, Object> head = (Map<String, Object>) out[0];
        System.assertEquals('fo', head.get('referenceId'), JSON.serialize(r));
        Integer after = [SELECT COUNT() FROM FulfillmentOrder WHERE IsReship = true AND OrderSummaryId = :s.OrderSummaryId];
        if (head.get('httpStatusCode') == 201) {
            System.assertEquals(3, out.size(), JSON.serialize(r));
            System.assertEquals(before + 1, after);
            Id reship = (Id) ((Map<String, Object>) head.get('body')).get('id');
            System.assertEquals('Allocated', [SELECT Status FROM FulfillmentOrder WHERE Id = :reship].Status);
        } else {
            System.assertEquals(400, head.get('httpStatusCode'), JSON.serialize(r));
            System.assertEquals(before, after, 'all or nothing');
        }
    }

    // The same line split over two locations: a reship from each, both Allocated, or neither. Written only in the test.
    @IsTest(SeeAllData=true)
    static void aReshipFromTwoLocationsWritesOneFromEach() {
        List<OrderItemSummary> lines = [SELECT Id, OrderSummaryId, OrderSummary.AccountId, QuantityAvailableToReship, OrderDeliveryGroupSummary.OrderDeliveryMethodId FROM OrderItemSummary
            WHERE QuantityAvailableToReship > 1 AND TypeCode = 'Product' AND OrderSummary.AccountId != null AND OrderDeliveryGroupSummaryId != null ORDER BY CreatedDate DESC LIMIT 1];
        List<Schema.Location> locations = [SELECT Id FROM Location ORDER BY CreatedDate LIMIT 2];
        if (lines.isEmpty() || locations.size() < 2) return;
        OrderItemSummary s = lines[0];
        Map<String, Object> b = reshipFrom2();
        List<Object> steps = (List<Object>) b.get('compositeRequest');
        for (Integer k = 0; k < 2; k++) {
            ((Map<String, Object>) ((Map<String, Object>) steps[k * 3]).get('body')).putAll(new Map<String, Object>{ 'AccountId' => String.valueOf(s.OrderSummary.AccountId),
                'OrderSummaryId' => String.valueOf(s.OrderSummaryId), 'DeliveryMethodId' => String.valueOf(s.OrderDeliveryGroupSummary.OrderDeliveryMethodId), 'FulfilledFromLocationId' => String.valueOf(locations[k].Id) });
            ((Map<String, Object>) ((Map<String, Object>) steps[k * 3 + 1]).get('body')).putAll(new Map<String, Object>{ 'OrderItemSummaryId' => String.valueOf(s.Id), 'Quantity' => 1, 'OriginalQuantity' => 1 });
        }
        Integer before = [SELECT COUNT() FROM FulfillmentOrder WHERE IsReship = true AND OrderSummaryId = :s.OrderSummaryId];
        Map<String, Object> r = post(new Map<String, Object>{ 'method' => 'POST', 'path' => '/composite', 'body' => b });
        List<Object> out = (List<Object>) ((Map<String, Object>) r.get('body')).get('compositeResponse');
        Map<String, Object> head = (Map<String, Object>) out[0];
        Integer after = [SELECT COUNT() FROM FulfillmentOrder WHERE IsReship = true AND OrderSummaryId = :s.OrderSummaryId];
        if (head.get('httpStatusCode') == 201) {
            System.assertEquals(6, out.size(), JSON.serialize(r));
            System.assertEquals('fo_2', ((Map<String, Object>) out[3]).get('referenceId'));
            System.assertEquals(before + 2, after);
            Set<Id> made = new Set<Id>{ (Id) ((Map<String, Object>) head.get('body')).get('id'), (Id) ((Map<String, Object>) ((Map<String, Object>) out[3]).get('body')).get('id') };
            System.assertEquals(2, [SELECT COUNT() FROM FulfillmentOrder WHERE Id IN :made AND Status = 'Allocated']);
        } else {
            System.assertEquals(400, head.get('httpStatusCode'), JSON.serialize(r));
            System.assertEquals(before, after, 'all or nothing');
        }
    }

    static String errorCode(Map<String, Object> r) {
        return (String) ((Map<String, Object>) ((List<Object>) r.get('body'))[0]).get('errorCode');
    }
    class FailingMock implements HttpCalloutMock {
        String message;
        FailingMock(String message) { this.message = message; }
        public HttpResponse respond(HttpRequest q) { throw new CalloutException(message); }
    }
    class CaptureMock implements HttpCalloutMock {
        String endpoint, body, method;
        public HttpResponse respond(HttpRequest q) {
            endpoint = q.getEndpoint();
            body = q.getBody();
            method = q.getMethod();
            HttpResponse x = new HttpResponse();
            x.setStatusCode(200);
            x.setBody('{"success":true,"results":[]}');
            return x;
        }
    }
    class SelfMock implements HttpCalloutMock {
        Integer status = 200;
        String body;
        SelfMock() {}
        SelfMock(Integer status) { this.status = status; }
        SelfMock(Integer status, String body) { this.status = status; this.body = body; }
        public HttpResponse respond(HttpRequest q) {
            System.assert(q.getEndpoint().startsWith('callout:SOM_Service_Self/services/data/v68.0'), q.getEndpoint());
            HttpResponse x = new HttpResponse();
            x.setStatusCode(status);
            x.setBody(body != null ? body : status == 200 ? '{"checkoutId":"2z9000000000038AAA"}' : '[{"errorCode":"INVALID_SESSION_ID","message":"Session expired or invalid"}]');
            return x;
        }
    }
}
