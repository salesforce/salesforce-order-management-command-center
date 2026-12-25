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
// SomServicePolicy holds the relay to the store's order policies. The rules run on facts the test sets (an order's dates, lines,
// earlier discounts and policies), since real orders can't be made here; the reads run against the org's own schema, and
// the relay must answer a call a Block policy forbids with POLICY_REFUSED before anything is sent.
@IsTest
private class SomServicePolicyTest {
    static final String OS = '1Os000000000013CAA', L1 = '10u000000000014AAA', L2 = '10u000000000029AAA', ADJ = '0az000000000046AAA';
    static final String PLACED_ORDER = '801000000000001', CHANGE_ORDER = '801000000000002';
    static final String PATH = '/commerce/order-management/order-summaries/' + OS + '/actions/';
    // Three products: their Ids differ within the first 15 characters (two that differ only after them are the same record).
    static final String P1 = '01t000000000030AAA', P2 = '01t000000000047AAA', P9 = '01t000000000048AAA';

    static SomServicePolicy.Policy policy(Boolean block) {
        SomServicePolicy.Policy p = new SomServicePolicy.Policy();
        p.name = 'Test';
        p.block = block;
        return p;
    }
    static SomServicePolicy.Facts facts(Integer placedDaysAgo) {
        SomServicePolicy.now = Datetime.newInstanceGmt(2026, 10, 24, 12, 0, 0);
        SomServicePolicy.Facts f = new SomServicePolicy.Facts();
        f.placed = SomServicePolicy.now.addDays(-placedDaysAgo);
        f.products = 200;
        for (String id : new List<String>{ L1, L2 }) {
            SomServicePolicy.Line l = new SomServicePolicy.Line();
            l.name = id == L1 ? 'Fleece' : 'Boots';
            l.unitPrice = 100;
            l.amount = 100;
            f.lines.put(id, l);
        }
        return f;
    }
    static String refusal(String action, Map<String, Object> body) { return refusal(action, body, null); }
    static String refusal(String action, Map<String, Object> body, Map<String, Object> scope) {
        try {
            SomServicePolicy.check(PATH + action, body, scope);
            return null;
        } catch (SomServicePolicy.PolicyException e) {
            return e.getMessage();
        }
    }
    // An order 3 days old under a 24-hour cancel policy, two of Fleece and one of Boots, and the change orders it's sent.
    static SomServicePolicy.Facts pastTheWindow(Boolean block) {
        SomServicePolicy.Facts f = facts(3);
        f.lines.get(L1).productId = P1;
        f.lines.get(L1).quantity = 2;
        f.lines.get(L2).productId = P2;
        f.lines.get(L2).quantity = 1;
        SomServicePolicy.Policy p = policy(block);
        p.hours = 24;
        f.policies.put('cancel', p);
        SomServicePolicy.testFacts = f;
        return f;
    }
    static Map<String, Object> lineTo(String id, Integer quantity) {
        return new Map<String, Object>{ 'changeType' => 'Update', 'orderItemSummary' => new Map<String, Object>{ 'Id' => id, 'Quantity' => quantity, 'UnitPrice' => 100 } };
    }
    static Map<String, Object> newLine(String productId, Integer quantity) {
        return new Map<String, Object>{ 'changeType' => 'New', 'referenceId' => 'new1', 'orderItemSummary' => new Map<String, Object>{ 'Product2Id' => productId, 'Quantity' => quantity, 'UnitPrice' => 100, 'TypeCode' => 'Product' } };
    }
    static Map<String, Object> changeOf(List<Object> rows) { return new Map<String, Object>{ 'orderItemSummaries' => rows }; }
    static Map<String, Object> items(String key, List<Object> rows) { return new Map<String, Object>{ key => rows }; }
    static Map<String, Object> adjustLine(String id, String kind, Decimal amount) {
        return new Map<String, Object>{ 'orderItemSummaryId' => id, 'adjustmentType' => kind, 'amount' => amount };
    }

    @IsTest
    static void aCancelPastItsWindowIsRefusedOnlyWhenThePolicyBlocks() {
        SomServicePolicy.Facts f = facts(2);
        SomServicePolicy.Policy p = policy(true);
        p.hours = 24;
        f.policies.put('cancel', p);
        SomServicePolicy.testFacts = f;
        String why = refusal('submit-cancel', items('changeItems', new List<Object>()));
        System.assert(why != null && why.contains('placed 2 days ago') && why.contains('24 hours'), why);
        p.block = false;
        System.assertEquals(null, refusal('submit-cancel', new Map<String, Object>()), 'Warn is for the page');
        p.block = true;
        p.hours = 72;
        System.assertEquals(null, refusal('preview-cancel', new Map<String, Object>()));
    }

    // Edit's and Swap's lower quantities are a cancel: past a Block window, refused, net of what the change adds of the same
    // product. A swap with permission, an active reason and a new product can go past the window.
    @IsTest
    static void aChangeOrdersLowerQuantityIsACancel() {
        SomServicePolicy.Facts f = pastTheWindow(true);
        String why = refusal('submit-change', changeOf(new List<Object>{ lineTo(L1, 1) }));
        System.assert(why != null && why.contains('Taking Fleece down by 1 is a cancel. This order was placed 3 days ago') && why.contains('24 hours after it\'s placed'), why);
        System.assertNotEquals(null, refusal('preview-change', changeOf(new List<Object>{ lineTo(L1, 0) })));
        System.assertEquals(null, refusal('submit-change', changeOf(new List<Object>{ lineTo(L1, 3) })), 'a higher quantity cancels nothing');
        System.assertEquals(null, refusal('submit-change', changeOf(new List<Object>{ lineTo(L1, 1), newLine(P1, 1) })), 'a move to a new ship-to: the product comes back');
        Map<String, Object> swap = changeOf(new List<Object>{ lineTo(L1, 1), newLine(P9, 1) });
        System.assertNotEquals(null, refusal('submit-change', swap));
        f.policies.get('cancel').block = false;
        System.assertEquals(null, refusal('submit-change', changeOf(new List<Object>{ lineTo(L1, 0) })), 'Warn is for the page');
    }

    @IsTest
    static void aReplacementOffsetsTheOldestCutFirst() {
        SomServicePolicy.Facts f = pastTheWindow(true);
        f.lines.get(L2).productId = P1;
        f.lines.get(L2).addedAt = SomServicePolicy.now.addHours(-2);
        Map<String, Object> replacement = newLine(P1, 1);
        ((Map<String, Object>) replacement.get('orderItemSummary')).remove('TypeCode');
        System.assertEquals(null, refusal('submit-change', changeOf(new List<Object>{ lineTo(L2, 0), lineTo(L1, 1), replacement })),
            'the untyped replacement offsets the older cut even when the newer line is first in the request');
        String why = refusal('submit-change', changeOf(new List<Object>{ lineTo(L2, 0), lineTo(L1, 0), replacement }));
        System.assert(why != null && why.contains('Taking Fleece down by 1 is a cancel'), why);
    }

    static User overrideTestAgent(Id profileId) {
        Integer nonce = Integer.valueOf(Math.rint(Math.random() * 1000000));
        String username = 'som-override-' + UserInfo.getOrganizationId() + '-' + Datetime.now().getTime() + '-' + nonce + '@example.invalid';
        return new User(Alias = 'swaptest', Email = username, EmailEncodingKey = 'UTF-8', LastName = 'Swap Policy Test',
            LanguageLocaleKey = 'en_US', LocaleSidKey = 'en_US', ProfileId = profileId,
            TimeZoneSidKey = 'America/Los_Angeles', Username = username);
    }

    static final String SWAP_GROUP = '0ag000000000001', SWAP_COMPONENT = '0dS000000000001';
    static SomServiceSwapPolicy.SourceLine sourceLine(Decimal current, Decimal ordered, String parent) {
        SomServiceSwapPolicy.SourceLine line = new SomServiceSwapPolicy.SourceLine();
        line.current = current;
        line.ordered = ordered;
        line.available = current;
        line.groupId = (Id) SWAP_GROUP;
        line.parent = parent == null ? null : (Id) parent;
        return line;
    }

    static Map<String, Object> swapNewLine(String product, Integer quantity, String reference) {
        Map<String, Object> row = newLine(product, quantity);
        row.put('referenceId', reference);
        ((Map<String, Object>) row.get('orderItemSummary')).put('OrderDeliveryGroupSummaryId', SWAP_GROUP);
        return row;
    }

    static Map<String, Object> swapBody(List<Object> rows) {
        Map<String, Object> body = changeOf(rows);
        body.put('changeReason', 'Other');
        return body;
    }

    @IsTest
    static void lateSwapRequiresPermissionAndActiveReason() {
        Profile profile = [SELECT Id FROM Profile WHERE Name = 'Minimum Access - Salesforce' LIMIT 1];
        User regular = overrideTestAgent(profile.Id), authorized = overrideTestAgent(profile.Id);
        insert new List<User>{ regular, authorized };
        PermissionSet permission = [SELECT Id FROM PermissionSet WHERE Name = 'SOM_Override_Cancel_Policy' LIMIT 1];
        insert new PermissionSetAssignment(AssigneeId = authorized.Id, PermissionSetId = permission.Id);
        SomServicePolicy.testOverrideReasons = new Set<String>{ 'Other' };
        SomServicePolicy.Facts f = pastTheWindow(true);
        SomServiceSwapPolicy.testSources = new Map<Id, SomServiceSwapPolicy.SourceLine>{
            (Id) L1 => sourceLine(2, 2, null), (Id) L2 => sourceLine(1, 1, null)
        };
        SomServiceSwapPolicy.testProducts = new Set<Id>{ (Id) P9 };

        Map<String, Object> asked = new Map<String, Object>{ 'overrideCancel' => true };
        Map<String, Object> swap = swapBody(new List<Object>{ lineTo(L1, 1), swapNewLine(P9, 1, 'new1') });
        System.runAs(regular) {
            System.assertEquals('Refused by policy: You do not have permission to override the cancel policy.',
                refusal('submit-change', swap, asked));
            Map<String, Object> audit = SomServicePolicy.cancelOverrideDenial(OS, true);
            System.assertEquals(new Set<String>{ 'event', 'actor', 'action', 'target', 'timestamp', 'outcome', 'reason', 'requestId' }, audit.keySet());
            System.assertEquals(UserInfo.getUserId(), audit.get('actor'));
            System.assertEquals(OS, audit.get('target'));
            System.assertEquals('submit-change', audit.get('action'));
            System.assertEquals('denied', audit.get('outcome'));
            System.assertEquals('missing_permission', audit.get('reason'));
            System.assertNotEquals(null, audit.get('timestamp'));
        }

        System.runAs(authorized) {
            System.assertEquals(null, refusal('preview-change', swap, asked));
            System.assertEquals(null, refusal('submit-change', swap, asked));
            System.assertNotEquals(null, refusal('submit-change', swap, new Map<String, Object>{ 'overrideCancel' => 'true' }));
            for (String invalidReason : new List<String>{ null, ' ', 'Retired reason' }) {
                swap.put('changeReason', invalidReason);
                System.assertEquals('Refused by policy: Choose an active change reason to override the cancel policy.',
                    refusal('submit-change', swap, asked));
            }
            Map<String, Object> mismatchedQuantity = swapBody(new List<Object>{ lineTo(L1, 0), swapNewLine(P9, 1, 'new1') });
            System.assertEquals('Refused by policy: The swapped items and their replacement could not be checked.',
                refusal('submit-change', mismatchedQuantity, asked));
            Map<String, Object> unrelatedCancel = swapBody(new List<Object>{ lineTo(L1, 1), lineTo(L2, 0), swapNewLine(P9, 1, 'new1') });
            System.assertNotEquals(null, refusal('submit-change', unrelatedCancel, asked), 'the override covers only the selected swap');

            // Two proportional parts per source unit. The replacement's parts are verified against its catalog component.
            f.lines.get(L2).quantity = 4;
            SomServiceSwapPolicy.testSources.put((Id) L2, sourceLine(4, 4, L1));
            SomServiceSwapPolicy.Component part = new SomServiceSwapPolicy.Component();
            part.parent = (Id) P9; part.child = (Id) P2; part.per = 2; part.scale = 'Proportional';
            SomServiceSwapPolicy.testComponents = new Map<Id, SomServiceSwapPolicy.Component>{ (Id) SWAP_COMPONENT => part };
            Map<String, Object> bundleSwap = swapBody(new List<Object>{ lineTo(L1, 1), lineTo(L2, 2),
                swapNewLine(P9, 1, 'new1'), swapNewLine(P2, 2, 'new2') });
            bundleSwap.put('orderItemSummaryRelationships', new List<Object>{ new Map<String, Object>{
                'changeType' => 'New', 'orderItemSummaryRelationship' => new Map<String, Object>{
                    'MainOrderItemSummaryId' => '@{new1}', 'AssociatedOrderItemSummaryId' => '@{new2}',
                    'MainOrderSummaryId' => OS, 'ProductRelatedComponentId' => SWAP_COMPONENT, 'AssociatedQuanScaleMethod' => 'Proportional'
                }
            } });
            System.assertEquals(null, refusal('submit-change', bundleSwap, asked), 'complete bundle swaps still work');
            part.per = 3;
            System.assertNotEquals(null, refusal('submit-change', bundleSwap, asked), 'catalog quantities must agree');
        }
    }

    @IsTest
    static void checksReturnAtItsAuthorizationDate() {
        String lineId = '0RL000000000001', chargeId = '0RL000000000002';
        SomServicePolicy.Facts f = facts(90);
        SomServicePolicy.Policy p = policy(true);
        p.fromOrder = true; p.days = 30;
        f.policies.put('return', p);

        ConnectApi.ReturnOrderItemInputRepresentation item = new ConnectApi.ReturnOrderItemInputRepresentation();
        item.returnOrderLineItemId = lineId; item.quantityReceived = 1; item.quantityReturned = 1;
        item.quantityRejected = 0; item.quantityToCancel = 0;
        ConnectApi.ReturnItemsInputRepresentation input = new ConnectApi.ReturnItemsInputRepresentation();
        input.returnOrderItems = new List<ConnectApi.ReturnOrderItemInputRepresentation>{ item };

        ReturnOrderLineItem line = receiptLine(lineId, L1, f.placed.addDays(15), 'Order Product');
        Map<Id, ReturnOrderLineItem> lines = new Map<Id, ReturnOrderLineItem>{ line.Id => line };
        System.assertEquals(null, SomServicePolicy.returnReceiptBreach(f, input, lines), 'an authorized return can arrive after the window');
        lines.put(line.Id, receiptLine(lineId, L1, f.placed.addDays(40), 'Order Product'));
        System.assert(SomServicePolicy.returnReceiptBreach(f, input, lines).contains('before this return was opened'));
        item.quantityReturned = 0; item.quantityRejected = 1; item.quantityToCancel = 1;
        System.assertEquals(null, SomServicePolicy.returnReceiptBreach(f, input, lines), 'recording rejection has no refund');

        ConnectApi.ReturnOrderItemDeliveryChargeInputRepresentation charge = new ConnectApi.ReturnOrderItemDeliveryChargeInputRepresentation();
        charge.returnOrderLineItemId = chargeId;
        input.returnOrderItemDeliveryCharges = new List<ConnectApi.ReturnOrderItemDeliveryChargeInputRepresentation>{ charge };
        lines.put((Id) chargeId, receiptLine(chargeId, null, f.placed.addDays(15), 'Delivery Charge'));
        System.assertNotEquals(null, SomServicePolicy.returnReceiptBreach(f, input, lines), 'no shipping refund for rejection alone');
        item.quantityReturned = 1; item.quantityRejected = 0; item.quantityToCancel = 0;
        lines.put(line.Id, line);
        System.assertEquals(null, SomServicePolicy.returnReceiptBreach(f, input, lines), 'an accepted return can refund delivery');
    }

    @IsTest
    static void checksOnlyTheWarehouseLinesBeingReleased() {
        String older = '0a4000000000001', newer = '0a4000000000002';
        SomServicePolicy.Facts f = pastTheWindow(true);
        f.lines.get(L2).addedAt = SomServicePolicy.now.addHours(-2);
        Map<Id, FulfillmentOrderLineItem> lines = new Map<Id, FulfillmentOrderLineItem>{
            (Id) older => warehouseLine(older, L1),
            (Id) newer => warehouseLine(newer, L2)
        };
        ConnectApi.FulfillmentOrderLineItemInputRepresentation released = new ConnectApi.FulfillmentOrderLineItemInputRepresentation();
        released.fulfillmentOrderLineItemId = newer; released.quantity = 1;
        ConnectApi.FulfillmentOrderLineItemsToCancelInputRepresentation input = new ConnectApi.FulfillmentOrderLineItemsToCancelInputRepresentation();
        input.fulfillmentOrderLineItemsToCancel = new List<ConnectApi.FulfillmentOrderLineItemInputRepresentation>{ released };
        System.assertEquals(null, SomServicePolicy.warehouseReleaseBreach(f, input, lines), 'the older line was not released');
        released.fulfillmentOrderLineItemId = older;
        System.assert(SomServicePolicy.warehouseReleaseBreach(f, input, lines).contains('24 hours'));
        lines.put((Id) older, warehouseLine(older, null));
        System.assertEquals('The fulfillment order and its lines could not be checked.', SomServicePolicy.warehouseReleaseBreach(f, input, lines));
        f.policies.clear();
        System.assertEquals(null, SomServicePolicy.warehouseReleaseBreach(f, input, lines), 'without a store policy there is no window to check');
    }

    private static FulfillmentOrderLineItem warehouseLine(String id, String orderLineId) {
        // Model the fields returned by the query, including the relationship field that cannot be assigned.
        return (FulfillmentOrderLineItem) JSON.deserialize(JSON.serialize(new Map<String, Object>{
            'Id' => id, 'OrderItemSummaryId' => orderLineId
        }), FulfillmentOrderLineItem.class);
    }

    static ReturnOrderLineItem receiptLine(String id, String orderLineId, Datetime authorized, String type) {
        return (ReturnOrderLineItem) JSON.deserialize(JSON.serialize(new Map<String, Object>{
            'Id' => id, 'OrderItemSummaryId' => orderLineId, 'CreatedDate' => authorized, 'Type' => type
        }), ReturnOrderLineItem.class);
    }

    // A line a change order added starts its own window, so Undo can take it off again; the order's own lines count from the order.
    @IsTest
    static void aLineAChangeAddedCountsFromWhenItWasAdded() {
        SomServicePolicy.Facts f = pastTheWindow(true);
        f.lines.get(L2).addedAt = SomServicePolicy.now.addHours(-2);
        System.assertEquals(null, refusal('submit-change', changeOf(new List<Object>{ lineTo(L2, 0) })));
        System.assertEquals(null, refusal('submit-cancel', items('changeItems', new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => L2, 'quantity' => 1 } })));
        System.assertNotEquals(null, refusal('submit-cancel', items('changeItems', new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => L1, 'quantity' => 1 } })));
        f.lines.get(L2).addedAt = SomServicePolicy.now.addHours(-30);
        String why = refusal('submit-change', changeOf(new List<Object>{ lineTo(L2, 0) }));
        System.assert(why != null && why.contains('Boots was added to the order 30 hours ago') && why.contains('after they\'re ordered'), why);
    }

    @IsTest
    static void aReturnCountsFromEachLinesDelivery() {
        SomServicePolicy.Facts f = facts(90);
        f.lines.get(L1).deliveredAt = SomServicePolicy.now.addDays(-10);
        f.lines.get(L1).how = 'delivered';
        f.lines.get(L2).deliveredAt = SomServicePolicy.now.addDays(-40);
        f.lines.get(L2).how = 'fulfilled';
        SomServicePolicy.Policy p = policy(true);
        p.days = 30;
        f.policies.put('return', p);
        SomServicePolicy.testFacts = f;
        System.assertEquals(null, refusal('submit-return', items('changeItems', new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => L1, 'quantity' => 1 } })));
        String why = refusal('preview-return', items('changeItems', new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => L2, 'quantity' => 1 } }));
        System.assert(why != null && why.contains('Boots was fulfilled 40 days ago') && why.contains('after delivery'), why);
        // A return order (RMA, or an exchange's) is held to the same window.
        Map<String, Object> ro = items('returnOrderLineItems', new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => L2, 'quantityExpected' => 1 } });
        ro.put('orderSummaryId', OS);
        try {
            SomServicePolicy.check('/commerce/returns/return-orders', ro);
            System.assert(false, 'refused');
        } catch (SomServicePolicy.PolicyException e) {
            System.assert(e.getMessage().contains('40 days'));
        }
        // From the order date, both are past it.
        p.fromOrder = true;
        why = refusal('submit-return', items('changeItems', new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => L1, 'quantity' => 1 } }));
        System.assert(why != null && why.contains('placed 90 days ago') && why.contains('after the order'), why);
    }

    @IsTest
    static void discountsAddUpOverTheOrder() {
        SomServicePolicy.Facts f = facts(1);
        f.discounted = 30;
        SomServicePolicy.Policy p = policy(true);
        p.maxAmount = 50;
        p.maxPercent = 20;
        f.policies.put('adjust', p);
        SomServicePolicy.testFacts = f;
        Map<String, Object> small = items('adjustItems', new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => L1, 'adjustmentType' => 'AmountWithoutTax', 'amount' => -15 } });
        System.assertEquals(null, refusal('adjust-item-preview', small)); // $45 of $230: 19.6%
        Map<String, Object> big = items('adjustItems', new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => L1, 'adjustmentType' => 'AmountWithTax', 'amount' => -25 } });
        String why = refusal('adjust-item-submit', big);
        System.assert(why != null && why.contains('$30.00 already taken off') && why.contains('$55.00') && why.contains('$50.00'), why);
        p.maxAmount = null;
        Map<String, Object> pct = items('adjustItems', new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => L2, 'adjustmentType' => 'Percentage', 'amount' => -20 } });
        why = refusal('adjust-item-submit', pct); // $30 + 20% of $100 = $50, 21.7% of $230
        System.assert(why != null && why.contains('20%'), why);
    }

    @IsTest
    static void aChangeOrdersLowerPricesAndDiscountsCount() {
        SomServicePolicy.Facts f = facts(1);
        f.lines.get(L1).adjustments.put(ADJ, -5);
        SomServicePolicy.Policy p = policy(true);
        p.maxAmount = 20;
        f.policies.put('adjust', p);
        SomServicePolicy.testFacts = f;
        Map<String, Object> body = new Map<String, Object>{
            'orderItemSummaries' => new List<Object>{ new Map<String, Object>{ 'changeType' => 'Update', 'orderItemSummary' => new Map<String, Object>{ 'Id' => L1, 'Quantity' => 1, 'UnitPrice' => 90 } } },
            'orderItemAdjustmentLineSummaries' => new List<Object>{
                new Map<String, Object>{ 'changeType' => 'Update', 'orderItemAdjustmentLineSummary' => new Map<String, Object>{ 'Id' => ADJ, 'Amount' => -8 } },
                new Map<String, Object>{ 'changeType' => 'New', 'orderItemAdjustmentLineSummary' => new Map<String, Object>{ 'OrderItemSummaryId' => L2, 'Amount' => -6 } } } };
        String why = refusal('submit-change', body); // $10 lower, $3 more, $6 new: $19
        System.assertEquals(null, why);
        ((Map<String, Object>) ((List<Object>) body.get('orderItemAdjustmentLineSummaries'))[1]).put('orderItemAdjustmentLineSummary', new Map<String, Object>{ 'OrderItemSummaryId' => L2, 'Amount' => -8 });
        why = refusal('preview-change', body);
        System.assert(why != null && why.contains('$21.00'), why);
    }

    @IsTest
    static void linePrincipalAndSignedTaxUseOrderOwnedAmounts() {
        SomServicePolicy.Facts f = facts(1);
        SomServicePolicy.Line line = f.lines.get(L1);
        line.quantity = 2;
        line.lineAmount = 200;
        Id taxId = '0ai000000000034AAA';
        f.taxes.put(taxId, 10);
        f.taxLines.put(taxId, L1);
        SomServicePolicy.Policy p = policy(true);
        p.maxAmount = 18;
        f.policies.put('adjust', p);
        SomServicePolicy.testFacts = f;
        Map<String, Object> item = lineAt(L1, 1, 90);
        Map<String, Object> principal = (Map<String, Object>) item.get('orderItemSummary');
        principal.put('TotalLineAmount', 90);
        Map<String, Object> body = changeOf(new List<Object>{ item });
        Map<String, Object> tax = new Map<String, Object>{ 'Id' => taxId, 'Amount' => -3 };
        body.put('orderItemTaxLineItemSummaries', new List<Object>{ new Map<String, Object>{
            'changeType' => 'Update', 'orderItemTaxLineItemSummary' => tax } });
        for (String action : new List<String>{ 'preview-change', 'submit-change' }) {
            System.assertEquals(null, refusal(action, body), 'The retained unit lost $10 principal and $8 tax');
            principal.put('TotalLineAmount', 89);
            System.assert(refusal(action, body).contains('$19.00'), 'The independent dollar of principal is counted once');
            principal.put('TotalLineAmount', 90);
            tax.put('Amount', -4);
            System.assert(refusal(action, body).contains('$19.00'), 'Signed tax counts from the retained five dollars');
            tax.put('Amount', -3);
        }
        tax.put('Id', ADJ);
        System.assert(refusal('submit-change', body).contains('tax line could not be checked'));
        tax.put('Id', taxId);
        p.maxAmount = null;
        p.maxPercent = 10;
        f.products = 0;
        System.assert(refusal('submit-change', body).contains('no product amount'));
    }

    @IsTest
    static void aTaxIncreaseOnlyOffsetsTaxOnTheSameLine() {
        SomServicePolicy.Facts f = facts(1);
        SomServicePolicy.Policy p = policy(true);
        p.maxAmount = 9;
        f.policies.put('adjust', p);
        SomServicePolicy.testFacts = f;
        String taxId = '0ai000000000034AAA';
        f.taxes.put((Id) taxId, 4);
        f.taxLines.put((Id) taxId, (Id) L1);
        Map<String, Object> replacement = new Map<String, Object>{ 'Amount' => 4 };
        Map<String, Object> body = changeOf(new List<Object>{ added('new1', OWN_GROUP, P9, 1, 10, 'Product') });
        body.put('orderItemTaxLineItemSummaries', new List<Object>{
            new Map<String, Object>{ 'changeType' => 'Update', 'orderItemTaxLineItemSummary' => new Map<String, Object>{ 'Id' => taxId, 'Amount' => -6 } },
            new Map<String, Object>{ 'changeType' => 'New', 'orderItemTaxLineItemSummary' => replacement } });
        for (String action : new List<String>{ 'preview-change', 'submit-change' }) {
            for (String other : new List<String>{ L2, '@{new1}' }) {
                replacement.put('OrderItemSummaryId', other);
                System.assert(refusal(action, body).contains('$10.00'), 'Another line cannot lower this markdown');
            }
            replacement.put('OrderItemSummaryId', L1);
            System.assertEquals(null, refusal(action, body), 'Only six dollars are taken off this line');
        }
    }

    @IsTest
    static void duplicateTaxUpdatesAreRefusedByThePolicyBeforeEitherOrderAction() {
        SomServicePolicy.Facts f = facts(1);
        String taxId = '0ai000000000034AAA';
        f.taxes.put((Id) taxId, 4);
        f.taxLines.put((Id) taxId, (Id) L1);
        f.policies.put('adjust', policy(true));
        SomServicePolicy.testFacts = f;
        Map<String, Object> updateTax = new Map<String, Object>{ 'changeType' => 'Update', 'orderItemTaxLineItemSummary' =>
            new Map<String, Object>{ 'Id' => taxId, 'Amount' => 5 } };
        Map<String, Object> body = items('orderItemTaxLineItemSummaries', new List<Object>{ updateTax, updateTax });
        for (String action : new List<String>{ 'preview-change', 'submit-change' }) {
            System.assert(refusal(action, body).contains('tax line could not be checked'));
        }
    }

    static OrderSummary taxOrder(String originalOrderId) {
        return (OrderSummary) JSON.deserialize('{"Id":"' + OS + '","OriginalOrderId":' + JSON.serialize(originalOrderId)
            + ',"CreatedDate":"2026-09-01T10:00:00Z"}', OrderSummary.class);
    }
    static OrderItemSummary pricedLine(Decimal quantity, Boolean original) {
        return (OrderItemSummary) JSON.deserialize('{"Id":"' + L1 + '","TypeCode":"Product","Product2Id":"' + P1
            + '","Quantity":' + JSON.serialize(quantity) + ',"UnitPrice":10,"TotalLineAmount":10'
            + (original ? ',"OriginalOrderItem":{"attributes":{"type":"OrderItem"},"Quantity":1,"UnitPrice":10,"TotalLineAmount":10}' : '') + '}', OrderItemSummary.class);
    }
    @IsTest
    static void incompletePrincipalUsesTheConfiguredEnforcement() {
        OrderSummary order = taxOrder(PLACED_ORDER);
        List<OrderItemAdjustmentLineSummary> none = new List<OrderItemAdjustmentLineSummary>();
        OrderItemSummary charge = (OrderItemSummary) JSON.deserialize('{"Id":"' + L2
            + '","TypeCode":"Charge","Quantity":0,"TotalLineAmount":5}', OrderItemSummary.class);
        SomServicePolicy.Facts f = SomServicePolicy.facts(order, new List<OrderItemSummary>{ pricedLine(1, false), charge }, none);
        System.assert(!f.completeHistory, 'The retained product has no original principal');
        System.assertEquals(10, f.products, 'The fallback sums only current product amounts');
        System.assert(SomServicePolicy.facts(order, new List<OrderItemSummary>{ pricedLine(0, false) }, none).completeHistory);
        System.assert(!SomServicePolicy.facts(order, new List<OrderItemSummary>{ pricedLine(null, true) }, none).completeHistory);
        SomServicePolicy.Policy p = policy(true);
        p.maxAmount = 50;
        f.policies.put('adjust', p);
        SomServicePolicy.testFacts = f;
        Map<String, Object> body = items('adjustItems', new List<Object>{ adjustLine(L1, 'AmountWithoutTax', -1) });
        System.assert(refusal('adjust-item-submit', body).contains('complete discount history'));
        p.block = false;
        System.assertEquals(null, refusal('adjust-item-submit', body));
        f.lines.get(L1).amount = null;
        body = items('adjustItems', new List<Object>{ adjustLine(L1, 'Percentage', -1) });
        System.assertNotEquals(null, refusal('adjust-item-submit', body), 'A percentage still needs the current line amount');
        Map<String, Object> adjustment = new Map<String, Object>{
            'changeType' => 'Update', 'orderItemAdjustmentLineSummary' => new Map<String, Object>{ 'Id' => ADJ, 'Amount' => -1 } };
        System.assertNotEquals(null, refusal('submit-change', items('orderItemAdjustmentLineSummaries', new List<Object>{ adjustment })));
        f.lines.get(L1).currentPriceKnown = false;
        System.assertNotEquals(null, refusal('submit-change', changeOf(new List<Object>{ lineAt(L1, 1, 10) })));
        f.unknownProductPrices.add(P1.left(15));
        System.assertNotEquals(null, changeRefusal(new List<Object>{ toOwnShipTo('new1', P1, 1, 10) }));
        System.assertEquals(null, changeRefusal(new List<Object>{ toOwnShipTo('new1', P2, 1, 10) }));
        f.completeLineSet = false;
        System.assertNotEquals(null, changeRefusal(new List<Object>{ toOwnShipTo('new1', P2, 1, 10) }));
    }

    @IsTest
    static void percentageDiscountsRoundOnceAndValidateEveryRow() {
        SomServicePolicy.Facts f = facts(1);
        f.lines.get(L1).amount = 0.50;
        f.lines.get(L2).amount = 0.50;
        SomServicePolicy.Policy p = policy(true);
        p.maxAmount = 0;
        f.policies.put('adjust', p);
        SomServicePolicy.testFacts = f;
        Map<String, Object> first = adjustLine(L1, 'Percentage', -1);
        Map<String, Object> body = items('adjustItems', new List<Object>{ first });
        System.assert(refusal('adjust-item-preview', body).contains('$0.01'));
        p.maxAmount = 0.01;
        body = items('adjustItems', new List<Object>{ first, adjustLine(L2, 'Percentage', -1) });
        System.assertEquals(null, refusal('adjust-item-preview', body), 'Two half-cent discounts sum to one cent');
        p.block = false;
        for (Decimal bad : new List<Decimal>{ 0, 1, -100.01, -0.001 }) {
            System.assertNotEquals(null, refusal('adjust-item-submit', items('adjustItems', new List<Object>{ adjustLine(L1, 'Percentage', bad) })));
        }
        System.assertNotEquals(null, refusal('adjust-item-submit', items('adjustItems', new List<Object>{ first, first })));
    }

    @IsTest
    static void amountCapsRequireComparableCurrenciesAndOnlyFinancialActionsReadDetails() {
        SomServicePolicy.Facts f = facts(1);
        SomServicePolicy.Policy p = policy(true);
        p.maxAmount = 50;
        System.assert(!SomServicePolicy.needsDiscountDetails('change', f.policies));
        f.policies.put('adjust', p);
        for (String kind : new List<String>{ 'adjust', 'change', 'return', 'cancel' }) {
            System.assertEquals(kind == 'adjust' || kind == 'change', SomServicePolicy.needsDiscountDetails(kind, f.policies));
        }
        SomServicePolicy.testFacts = f;
        Map<String, Object> body = items('adjustItems', new List<Object>{ adjustLine(L1, 'AmountWithoutTax', -1) });
        System.assertEquals(null, refusal('adjust-item-submit', body), 'Single-currency org');
        f.hasCurrencyField = true;
        f.currencyIsoCode = 'USD';
        System.assert(refusal('adjust-item-submit', body).contains('currency'));
        p.hasCurrencyField = true;
        p.currencyIsoCode = ' usd ';
        System.assertEquals(null, refusal('adjust-item-submit', body));
        p.currencyIsoCode = 'EUR';
        System.assert(refusal('adjust-item-submit', body).contains('currency'));
        p.block = false;
        System.assertEquals(null, refusal('adjust-item-submit', body), 'Warn permits an otherwise verified adjustment');
        p.block = true;
        p.maxAmount = null;
        p.maxPercent = 5;
        System.assertEquals(null, refusal('adjust-item-submit', body), 'A percentage alone needs no currency conversion');
    }
    static OrderItemTaxLineItemSummary taxRow(String sourceOrderId, String created, Decimal current) {
        return (OrderItemTaxLineItemSummary) JSON.deserialize('{"Id":"0ai000000000034AAA","OrderItemSummaryId":"' + L1
            + '","CreatedDate":"' + created + '","Amount":' + current + ',"OriginalOrderItemTaxLineItem":{"attributes":{"type":"OrderItemTaxLineItem"},'
            + '"Amount":10,"OrderItem":{"attributes":{"type":"OrderItem"},"OrderId":' + JSON.serialize(sourceOrderId) + '}}}', OrderItemTaxLineItemSummary.class);
    }

    @IsTest
    static void missingAdjustmentHistoryStopsFurtherDiscounts() {
        OrderSummary o = (OrderSummary) JSON.deserialize('{"Id":"' + OS + '","CreatedDate":"2026-09-01T10:00:00Z"}', OrderSummary.class);
        OrderItemSummary l = pricedLine(1, true);
        String fields = '{"Id":"' + ADJ + '","OrderItemSummaryId":"';
        for (String row : new List<String>{
            fields + L1 + '","CreatedDate":"2026-09-01T12:00:00Z"}',
            fields + L2 + '","CreatedDate":"2026-09-01T12:00:00Z","Amount":-1}',
            fields + L1 + '","Amount":-1}'
        }) {
            OrderItemAdjustmentLineSummary adjustment = (OrderItemAdjustmentLineSummary) JSON.deserialize(row, OrderItemAdjustmentLineSummary.class);
            SomServicePolicy.Facts f = SomServicePolicy.facts(o, new List<OrderItemSummary>{ l }, new List<OrderItemAdjustmentLineSummary>{ adjustment });
            System.assertEquals(false, f.completeHistory);
        }
    }

    @IsTest
    static void discountHistoryIsCompleteUpToEachRowCap() {
        OrderSummary order = taxOrder(PLACED_ORDER);
        OrderItemSummary line = pricedLine(1, true);
        OrderItemAdjustmentLineSummary adj = (OrderItemAdjustmentLineSummary) JSON.deserialize('{"Id":"' + ADJ
            + '","OrderItemSummaryId":"' + L1 + '","Amount":0,"CreatedDate":"2026-09-01T10:00:00Z"}', OrderItemAdjustmentLineSummary.class);
        OrderItemTaxLineItemSummary tax = taxRow(CHANGE_ORDER, '2026-09-02T10:00:00Z', 0);
        List<OrderItemSummary> lines = new List<OrderItemSummary>();
        for (Integer i = 0; i < SomServicePolicy.MAX_LINES; i++) lines.add(line);
        List<OrderItemAdjustmentLineSummary> adjustments = new List<OrderItemAdjustmentLineSummary>();
        List<OrderItemTaxLineItemSummary> taxes = new List<OrderItemTaxLineItemSummary>();
        for (Integer i = 0; i < SomServicePolicy.MAX_DETAIL_ROWS; i++) {
            adjustments.add(adj);
            taxes.add(tax);
        }
        SomServicePolicy.Facts f = SomServicePolicy.facts(order, lines, adjustments);
        SomServicePolicy.addTaxFacts(f, order, taxes);
        System.assert(f.completeHistory, 'A result at the cap is complete');
        taxes.add(tax);
        SomServicePolicy.addTaxFacts(f, order, taxes);
        System.assert(!f.completeHistory, 'The extra tax row marks history incomplete');
        adjustments.add(adj);
        System.assert(!SomServicePolicy.facts(order, new List<OrderItemSummary>{ line }, adjustments).completeHistory);
        lines.add(line);
        System.assert(!SomServicePolicy.facts(order, lines, new List<OrderItemAdjustmentLineSummary>()).completeHistory);
    }

    @IsTest
    static void previousTaxAndPrincipalCutsUseOriginalOrderAmounts() {
        OrderSummary o = taxOrder(PLACED_ORDER);
        List<OrderItemSummary> lines = (List<OrderItemSummary>) JSON.deserialize('[{"Id":"' + L1 + '","UnitPrice":90,"Quantity":1,"TotalLineAmount":85,' +
            '"OriginalOrderItem":{"attributes":{"type":"OrderItem"},"UnitPrice":100,"Quantity":2,"TotalLineAmount":200}}]', List<OrderItemSummary>.class);
        List<OrderItemTaxLineItemSummary> taxes = new List<OrderItemTaxLineItemSummary>{ taxRow(PLACED_ORDER, '2026-09-02T10:00:00Z', 2) };
        SomServicePolicy.Facts f = SomServicePolicy.facts(o, lines, new List<OrderItemAdjustmentLineSummary>());
        SomServicePolicy.addTaxFacts(f, o, taxes);
        System.assert(f.completeHistory, 'An original tax summary loaded the next day keeps its source amount');
        System.assertEquals(18, f.discounted, '$15 principal, including the unit-price change, plus $3 tax on the retained quantity');
        System.assertEquals(3, f.discountedTax);
        SomServicePolicy.Policy p = policy(true);
        p.maxAmount = 19;
        f.policies.put('adjust', p);
        SomServicePolicy.testFacts = f;
        Map<String, Object> body = items('orderItemTaxLineItemSummaries', new List<Object>{ new Map<String, Object>{
            'changeType' => 'Update', 'orderItemTaxLineItemSummary' => new Map<String, Object>{ 'Id' => '0ai000000000034AAA', 'Amount' => 0 } } });
        System.assert(refusal('submit-change', body).contains('$20.00'));
        f.completeHistory = false;
        System.assert(refusal('submit-change', body).contains('complete discount history'));
    }

    @IsTest
    static void sourceOrderDeterminesTaxHistoryRegardlessOfCreationTime() {
        OrderSummary order = taxOrder(PLACED_ORDER);
        String early = '2026-09-01T10:01:00Z', late = '2026-09-02T10:00:00Z';
        SomServicePolicy.Facts known = facts(1);
        SomServicePolicy.addTaxFacts(known, order, new List<OrderItemTaxLineItemSummary>{ taxRow(CHANGE_ORDER, early, -2) });
        System.assert(known.completeHistory);
        System.assertEquals(2, known.discountedTax, 'Tax from a change order has an opening balance of zero, including in the first minute');
        for (String created : new List<String>{ early, late }) {
            assertUnknownTaxSource(order, taxRow(null, created, 2));
            assertUnknownTaxSource(taxOrder(null), taxRow(PLACED_ORDER, created, 2));
        }
    }
    static void assertUnknownTaxSource(OrderSummary order, OrderItemTaxLineItemSummary tax) {
        SomServicePolicy.Facts f = facts(1);
        SomServicePolicy.addTaxFacts(f, order, new List<OrderItemTaxLineItemSummary>{ tax });
        System.assert(!f.completeHistory);
        SomServicePolicy.Policy cap = policy(true);
        cap.maxAmount = 50;
        f.policies.put('adjust', cap);
        SomServicePolicy.testFacts = f;
        Map<String, Object> body = items('orderItemTaxLineItemSummaries', new List<Object>{ new Map<String, Object>{
            'changeType' => 'Update', 'orderItemTaxLineItemSummary' => new Map<String, Object>{ 'Id' => String.valueOf(tax.Id), 'Amount' => 1 } } });
        System.assert(refusal('preview-change', body).contains('complete discount history'));
    }

    // A product the order already has is held to its price on the order, whatever ship-to it's added to, as om-rules.js
    // addedLower() counts it: three of a $100 line moved to a new ship-to at $50, re-added to its own at $50, or simply added at
    // $50, is $150 off, as $50 typed on the line is. The cheapest adds use the units the change takes down first (dearest line
    // first, each line's units once), and the rest is held to the product's price on the order. A bundle's parts count as adds;
    // a charge never does; a product the order doesn't have counts nothing.
    static final String OWN_GROUP = '0ag000000000026AAA';
    static Map<String, Object> added(String ref, String groupId, String productId, Integer quantity, Decimal unitPrice, String typeCode) {
        return new Map<String, Object>{ 'changeType' => 'New', 'referenceId' => ref, 'orderItemSummary' => new Map<String, Object>{ 'Product2Id' => productId,
            'OrderDeliveryGroupSummaryId' => groupId, 'Quantity' => quantity, 'UnitPrice' => unitPrice, 'TypeCode' => typeCode } };
    }
    static Map<String, Object> toNewShipTo(String ref, String productId, Integer quantity, Decimal unitPrice, String typeCode) {
        return added(ref, '@{grp1}', productId, quantity, unitPrice, typeCode);
    }
    static Map<String, Object> toOwnShipTo(String ref, String productId, Integer quantity, Decimal unitPrice) {
        return added(ref, OWN_GROUP, productId, quantity, unitPrice, 'Product');
    }
    static Map<String, Object> lineAt(String id, Integer quantity, Decimal unitPrice) {
        return new Map<String, Object>{ 'changeType' => 'Update', 'orderItemSummary' => new Map<String, Object>{ 'Id' => id, 'Quantity' => quantity, 'UnitPrice' => unitPrice } };
    }
    static String changeRefusal(List<Object> rows) { return refusal('submit-change', changeOf(rows)); }
    // A bundle: its main line `main` and its part `part`, tied by a relationship the change makes.
    static Map<String, Object> withPart(List<Object> rows, String main, String part) {
        Map<String, Object> body = changeOf(rows);
        body.put('orderItemSummaryRelationships', new List<Object>{ new Map<String, Object>{ 'changeType' => 'New', 'orderItemSummaryRelationship' => new Map<String, Object>{
            'MainOrderItemSummaryId' => '@{' + main + '}', 'AssociatedOrderItemSummaryId' => '@{' + part + '}' } } });
        return body;
    }
    static void refusedFor(String amount, String why, List<Object> rows) {
        String said = changeRefusal(rows);
        System.assert(said != null && said.contains(amount), why + ': ' + said);
    }
    @IsTest
    static void aProductTheOrderHasIsHeldToItsPrice() {
        SomServicePolicy.Facts f = facts(1);
        f.lines.remove(L2);
        SomServicePolicy.Line l = f.lines.get(L1);
        l.productId = P1;
        l.quantity = 3;
        l.amount = 300;
        f.products = 300;
        SomServicePolicy.Policy p = policy(true);
        p.maxPercent = 10;
        f.policies.put('adjust', p);
        SomServicePolicy.testFacts = f;
        String why = refusal('preview-change', changeOf(new List<Object>{ lineAt(L1, 3, 50) }));
        System.assert(why != null && why.contains('$150.00') && why.contains('50.0%'), '$50 typed on the line: ' + why);
        // Moved to a new ship-to, re-added to its own after the line goes to 0, or a plain add: each $150.
        why = refusal('preview-change', changeOf(new List<Object>{ lineAt(L1, 0, 50), toNewShipTo('new1', P1, 3, 50, 'Product') }));
        System.assert(why != null && why.contains('$150.00') && why.contains('50.0%'), 'all 3 moved at $50: ' + why);
        refusedFor('$150.00', '1 moved: $100 off the 2 left, $50 off the one moved', new List<Object>{ lineAt(L1, 2, 50), toNewShipTo('new1', P1, 1, 50, 'Product') });
        refusedFor('$150.00', 're-added to its own ship-to', new List<Object>{ lineAt(L1, 0, 100), toOwnShipTo('new1', P1, 3, 50) });
        refusedFor('$150.00', 'a plain add to its own ship-to', new List<Object>{ toOwnShipTo('new1', P1, 3, 50) });
        refusedFor('$150.00', 'a plain add to a new ship-to', new List<Object>{ toNewShipTo('new1', P1, 3, 50, 'Product') });
        refusedFor('$40.00', 'its line unchanged', new List<Object>{ lineAt(L1, 3, 100), toOwnShipTo('new1', P1, 1, 60) });
        System.assertEquals(null, changeRefusal(new List<Object>{ toOwnShipTo('new1', P1, 3, 100) }), 'at the order\'s price');
        System.assertEquals(null, changeRefusal(new List<Object>{ toNewShipTo('new1', P1, 3, 120, 'Product') }), 'dearer');
        System.assertEquals(null, changeRefusal(new List<Object>{ lineAt(L1, 0, 100), toNewShipTo('new1', P1, 3, 100, 'Product') }), 'moved at its own price');
        // The cheapest adds use the taken-down units first: a dear add can't soak them up.
        refusedFor('$150.00', 'the soak-up', new List<Object>{ lineAt(L1, 0, 100), toOwnShipTo('new1', P1, 3, 100), toNewShipTo('new2', P1, 3, 50, 'Product') });
        refusedFor('$250.00', '3 to 1 and 5 at $50: 2 units off the line, 3 more at the order\'s price', new List<Object>{ lineAt(L1, 1, 100), toOwnShipTo('new1', P1, 5, 50) });
        System.assertEquals(null, changeRefusal(new List<Object>{ lineAt(L1, 0, 100), toNewShipTo('new1', P9, 3, 1, 'Product') }), 'a product the order doesn\'t have');
        // A charge never counts (TypeCode Charge only: a New line with none is a product). A bundle's part is an add of its own.
        System.assertEquals(null, changeRefusal(new List<Object>{ lineAt(L1, 0, 100), toNewShipTo('new1', P1, 1, 1, 'Charge') }), 'a charge');
        Map<String, Object> untyped = toOwnShipTo('new1', P1, 3, 50);
        ((Map<String, Object>) untyped.get('orderItemSummary')).remove('TypeCode');
        refusedFor('$150.00', 'a New line with no TypeCode is a product', new List<Object>{ lineAt(L1, 0, 100), untyped });
        why = refusal('submit-change', withPart(new List<Object>{ lineAt(L1, 0, 100), toOwnShipTo('new1', P9, 1, 50), toOwnShipTo('new2', P1, 3, 0) }, 'new1', 'new2'));
        System.assert(why != null && why.contains('$300.00'), 'a part that re-adds the line at $0: ' + why);
        // A product is its Id's first 15 characters; a blank one matches nothing.
        refusedFor('$50.00', 'a 15-character Id is the same product', new List<Object>{ toNewShipTo('new1', P1.left(15), 1, 50, 'Product') });
        refusedFor('$99.00', 'the same product by its first 15 characters', new List<Object>{ lineAt(L1, 2, 100), toNewShipTo('new1', P1.left(15) + 'ZZZ', 1, 1, 'Product') });
        SomServicePolicy.Line bare = new SomServicePolicy.Line();
        bare.unitPrice = 100;
        bare.quantity = 1;
        f.lines.put(L2, bare);
        System.assertEquals(null, changeRefusal(new List<Object>{ lineAt(L2, 0, 100), toNewShipTo('new1', P9, 1, 1, 'Product') }), 'a line with no product');
        for (String none : new List<String>{ null, '', '   ' }) {
            System.assertEquals(null, changeRefusal(new List<Object>{ lineAt(L2, 0, 100), toNewShipTo('new1', none, 1, 1, 'Product') }), 'no product: ' + none);
        }
        // The product on two lines: taken-down units dearest first, each used once over every add; the rest at the order's
        // price, its dearest line with some left (any of its lines once all are cancelled).
        SomServicePolicy.Line cheap = new SomServicePolicy.Line();
        cheap.name = 'Fleece';
        cheap.productId = P1;
        cheap.quantity = 1;
        cheap.unitPrice = 70;
        cheap.amount = 70;
        f.lines.put(L2, cheap);
        f.products = 370;
        refusedFor('$70.00', '$50 off the $100 line\'s unit, then $20 off the $70 line\'s', new List<Object>{ lineAt(L2, 0, 70), lineAt(L1, 2, 100), toNewShipTo('new1', P1, 2, 50, 'Product') });
        refusedFor('$70.00', 'over two adds', new List<Object>{ lineAt(L2, 0, 70), lineAt(L1, 2, 100), toOwnShipTo('new1', P1, 1, 50), toNewShipTo('new2', P1, 1, 50, 'Product') });
        refusedFor('$220.00', '2 units off their lines, 3 more at the order\'s $100', new List<Object>{ lineAt(L2, 0, 70), lineAt(L1, 2, 100), toNewShipTo('new1', P1, 5, 50, 'Product') });
        System.assertEquals(null, changeRefusal(new List<Object>{ lineAt(L2, 0, 70), toNewShipTo('new1', P1, 1, 50, 'Product') }), 'held to the $70 line it comes off: $20, 5.4%');
        refusedFor('$50.00', 'a plain add: the dearest, $100', new List<Object>{ toOwnShipTo('new1', P1, 1, 50) });
        l.quantity = 0;
        System.assertEquals(null, changeRefusal(new List<Object>{ toOwnShipTo('new1', P1, 1, 50) }), 'the $100 line is cancelled: held to the $70 one, $20');
        cheap.quantity = 0;
        refusedFor('$50.00', 'every line cancelled: the dearest of them', new List<Object>{ toOwnShipTo('new1', P1, 1, 50) });
        // A bundle moved whole: its main line and its $0 part go down, and come back as they were.
        l.productId = P9;
        l.unitPrice = 50;
        l.quantity = 2;
        cheap.productId = P2;
        cheap.unitPrice = 0;
        cheap.quantity = 4;
        f.products = 100;
        System.assertEquals(null, refusal('submit-change', withPart(new List<Object>{ lineAt(L1, 1, 50), lineAt(L2, 2, 0), toNewShipTo('new1', P9, 1, 50, 'Product'), toNewShipTo('new2', P2, 2, 0, 'Product') }, 'new1', 'new2')), 'a bundle moved whole');
        SomServicePolicy.testComponents = new Set<String>{ P9.left(15) + '|' + P2.left(15) };
        System.assertEquals(null, refusal('submit-change', withPart(new List<Object>{ lineAt(L1, 1, 50), lineAt(L2, 2, 0), toNewShipTo('new1', P9, 1, 50, 'Product'), toNewShipTo('new2', P2, 2, 0, 'Product') }, 'new1', 'new2')), 'a real kit moved whole');
    }

    // Three of a $100 line, under a Block policy of at most 10%.
    static SomServicePolicy.Facts heldAtTen() {
        SomServicePolicy.Facts f = facts(1);
        f.lines.remove(L2);
        SomServicePolicy.Line l = f.lines.get(L1);
        l.productId = P1;
        l.quantity = 3;
        l.amount = 300;
        f.products = 300;
        SomServicePolicy.Policy p = policy(true);
        p.maxPercent = 10;
        f.policies.put('adjust', p);
        SomServicePolicy.testFacts = f;
        return f;
    }

    // A line's price, for what's added of its product, is the higher of its unit price now and its original one, so an earlier
    // edit's lower price doesn't lower what more of it is held to; its price now when the original isn't known, or was lower.
    @IsTest
    static void anAddIsHeldToTheLinesOriginalPriceToo() {
        SomServicePolicy.Facts f = heldAtTen();
        SomServicePolicy.Line l = f.lines.get(L1);
        l.unitPrice = 90;
        l.originalUnitPrice = 100;
        f.products = 270;
        refusedFor('$100.00', 'now $90, $100 at first: 10 more at $90', new List<Object>{ toOwnShipTo('new1', P1, 10, 90) });
        // Units taken off the line are held to its price now (its earlier discount is in what was taken off before); only what's
        // added beyond them is held to the original.
        System.assertEquals(null, changeRefusal(new List<Object>{ lineAt(L1, 0, 90), toNewShipTo('new1', P1, 3, 90, 'Product') }), 'all 3 moved at $90');
        System.assertEquals(null, changeRefusal(new List<Object>{ lineAt(L1, 0, 90), toOwnShipTo('new1', P1, 3, 90) }), 'all 3 re-added on its own ship-to at $90');
        SomServicePolicy.Policy p = f.policies.get('adjust');
        p.maxPercent = null;
        p.maxAmount = 10;
        refusedFor('$20.00', '3 to 0 and 5 at $90: 3 at its price now, 2 more at the original', new List<Object>{ lineAt(L1, 0, 90), toNewShipTo('new1', P1, 5, 90, 'Product') });
        p.maxPercent = 10;
        p.maxAmount = null;
        l.unitPrice = 110;
        f.products = 330;
        refusedFor('$100.00', 'a price that went up keeps its price now', new List<Object>{ toOwnShipTo('new1', P1, 10, 100) });
        l.unitPrice = 90;
        l.originalUnitPrice = null;
        f.products = 270;
        refusedFor('$300.00', 'no original: its price now', new List<Object>{ toOwnShipTo('new1', P1, 10, 60) });
        // facts() keeps each line's original price from its order item.
        OrderSummary o = (OrderSummary) JSON.deserialize('{"attributes":{"type":"OrderSummary"},"Id":"' + OS + '","OrderedDate":"2026-09-01T10:00:00.000+0000","CreatedDate":"2026-09-01T10:00:00.000+0000"}', OrderSummary.class);
        List<OrderItemSummary> lines = (List<OrderItemSummary>) JSON.deserialize('[{"attributes":{"type":"OrderItemSummary"},"Id":"' + L1 + '","UnitPrice":90,"Quantity":1,"OriginalOrderItem":{"attributes":{"type":"OrderItem"},"UnitPrice":100}},'
            + '{"attributes":{"type":"OrderItemSummary"},"Id":"' + L2 + '","UnitPrice":50,"Quantity":1}]', List<OrderItemSummary>.class);
        SomServicePolicy.Facts read = SomServicePolicy.facts(o, lines, new List<OrderItemAdjustmentLineSummary>());
        System.assertEquals(100, read.lines.get(L1).originalUnitPrice);
        System.assertEquals(null, read.lines.get(L2).originalUnitPrice);
    }

    // A bundle's part that's one of its real catalog components (ProductRelatedComponent: the main product as parent, the
    // part's as child) never counts, at any price; a part that isn't one, a part with no relationship, and every part when the
    // catalog can't be read, count like any add. The catalog stands in through the class's test seam.
    @IsTest
    static void onlyABundlesMadeUpPartsCount() {
        SomServicePolicy.Facts f = heldAtTen();
        SomServicePolicy.testComponents = new Set<String>{ P9.left(15) + '|' + P1.left(15) };
        System.assertEquals(null, refusal('submit-change', withPart(new List<Object>{ toOwnShipTo('new1', P9, 1, 50), toOwnShipTo('new2', P1, 1, 0) }, 'new1', 'new2')), 'a real kit, its component on the order at $100');
        System.assertEquals(null, refusal('submit-change', withPart(new List<Object>{ lineAt(L1, 0, 100), toOwnShipTo('new1', P9, 1, 50), toOwnShipTo('new2', P1, 3, 1) }, 'new1', 'new2')), 'at any price, its line taken down too');
        refusedFor('$100.00', 'a part with no relationship is an add', new List<Object>{ toOwnShipTo('new1', P9, 1, 50), toOwnShipTo('new2', P1, 1, 0) });
        SomServicePolicy.testComponents = new Set<String>{ P9.left(15) + '|' + P2.left(15) };
        String why = refusal('submit-change', withPart(new List<Object>{ lineAt(L1, 0, 100), toOwnShipTo('new1', P9, 1, 50), toOwnShipTo('new2', P1, 3, 0) }, 'new1', 'new2'));
        System.assert(why != null && why.contains('$300.00'), 'the fake part: P1 isn\'t P9\'s: ' + why);
        SomServicePolicy.testComponents = null;
        SomServicePolicy.testNoComponents = true;
        why = refusal('submit-change', withPart(new List<Object>{ toOwnShipTo('new1', P9, 1, 50), toOwnShipTo('new2', P1, 1, 0) }, 'new1', 'new2'));
        System.assert(why != null && why.contains('$100.00'), 'an org without ProductRelatedComponent: the part counts: ' + why);
        // The catalog read itself: none for a product that isn't a bundle, or none at all where the object isn't there.
        SomServicePolicy.testNoComponents = false;
        Set<String> read = SomServicePolicy.componentsOf(new Set<String>{ P9 });
        System.assert(read == null || read.isEmpty(), String.valueOf(read));
    }

    // An edit that raises a line's quantity adds those units, as a New line of the product would: in the same pool as the New
    // lines, at the higher of its new unit price and its price now (its lower price counts on the whole line), held first to
    // the product's taken-down units, then to the raised line's own held price (a bundle's $0 part line stays $0). Under a $1
    // cap, so each amount shows in the refusal.
    static final String L3 = '10u000000000049AAA';
    static SomServicePolicy.Line productLine(String productId, Decimal unitPrice, Decimal original, Decimal quantity) {
        SomServicePolicy.Line l = new SomServicePolicy.Line();
        l.name = 'Item';
        l.productId = productId;
        l.unitPrice = unitPrice;
        l.originalUnitPrice = original;
        l.quantity = quantity;
        l.amount = unitPrice * quantity;
        return l;
    }
    static void cappedAtOne(Map<String, SomServicePolicy.Line> lines) {
        SomServicePolicy.Facts f = facts(1);
        f.lines.clear();
        for (String id : lines.keySet()) f.lines.put(id, lines.get(id));
        f.products = 300;
        SomServicePolicy.Policy p = policy(true);
        p.maxAmount = 1;
        f.policies.put('adjust', p);
        SomServicePolicy.testFacts = f;
    }
    @IsTest
    static void aRaisedQuantityCountsLikeAnAdd() {
        cappedAtOne(new Map<String, SomServicePolicy.Line>{ L1 => productLine(P1, 90, 100, 3) });
        refusedFor('$100.00', '1. originally $100, now $90: 3 to 13 at $90', new List<Object>{ lineAt(L1, 13, 90) });
        refusedFor('$165.00', '2. to 13 at $85: $5 x 13 lower, and 10 raised at $90 against $100', new List<Object>{ lineAt(L1, 13, 85) });
        cappedAtOne(new Map<String, SomServicePolicy.Line>{ L1 => productLine(P1, 100, null, 3), L2 => productLine(P1, 90, 90, 2) });
        refusedFor('$30.00', '3. A\'s 3 units taken down are used first: $10 each', new List<Object>{ lineAt(L1, 0, 100), lineAt(L2, 5, 90) });
        cappedAtOne(new Map<String, SomServicePolicy.Line>{ L1 => productLine(P1, 100, 100, 2) });
        System.assertEquals(null, changeRefusal(new List<Object>{ lineAt(L1, 5, 100) }), '4. never discounted, raised at its price');
        cappedAtOne(new Map<String, SomServicePolicy.Line>{ L1 => productLine(P9, 50, null, 1), L2 => productLine(P2, 0, null, 1), L3 => productLine(P2, 100, null, 1) });
        System.assertEquals(null, changeRefusal(new List<Object>{ lineAt(L1, 2, 50), lineAt(L2, 2, 0) }), '5. a bundle raised whole: its $0 part line held to its own $0');
        // 6. A raise and a New line of one product: the $60 add uses A's 2 taken-down units ($40 each), the $80 raise its own $80.
        cappedAtOne(new Map<String, SomServicePolicy.Line>{ L1 => productLine(P1, 100, null, 3), L2 => productLine(P1, 80, 80, 1) });
        refusedFor('$80.00', '6. cheapest first', new List<Object>{ lineAt(L1, 1, 100), lineAt(L2, 3, 80), toOwnShipTo('new1', P1, 2, 60) });
    }

    // A New line with no TypeCode is a product for the cancel window too, as for the discount policy: what it adds back nets out.
    @IsTest
    static void anUntypedNewLineIsAProductForTheCancelWindow() {
        pastTheWindow(true);
        Map<String, Object> back = newLine(P1, 1);
        ((Map<String, Object>) back.get('orderItemSummary')).remove('TypeCode');
        System.assertEquals(null, refusal('submit-change', changeOf(new List<Object>{ lineTo(L1, 1), back })), 'a move: the product comes back');
        Map<String, Object> charge = newLine(P1, 1);
        ((Map<String, Object>) charge.get('orderItemSummary')).put('TypeCode', 'Charge');
        System.assertNotEquals(null, refusal('submit-change', changeOf(new List<Object>{ lineTo(L1, 1), charge })), 'a charge puts nothing back');
    }

    // A swap moves the item's discount to its replacement: its own goes down by what's swapped and the replacement's is New,
    // on the line the change order adds. Only what that comes to more counts.
    @IsTest
    static void aDiscountASwapMovesCountsOnlyForWhatItAdds() {
        SomServicePolicy.Facts f = facts(1);
        f.lines.get(L1).adjustments.put(ADJ, -12);
        SomServicePolicy.Policy p = policy(true);
        p.maxAmount = 10;
        f.policies.put('adjust', p);
        SomServicePolicy.testFacts = f;
        Map<String, Object> body = new Map<String, Object>{
            'orderItemSummaries' => new List<Object>{ lineTo(L1, 0), toOwnShipTo('new1', P9, 1, 100) },
            'orderItemAdjustmentLineSummaries' => new List<Object>{
                new Map<String, Object>{ 'changeType' => 'Update', 'orderItemAdjustmentLineSummary' => new Map<String, Object>{ 'Id' => ADJ, 'Amount' => 0 } },
                new Map<String, Object>{ 'changeType' => 'New', 'orderItemAdjustmentLineSummary' => new Map<String, Object>{ 'OrderItemSummaryId' => '@{new1}', 'Amount' => -12 } } } };
        System.assertEquals(null, refusal('submit-change', body), 'the same $12 moved');
        ((Map<String, Object>) ((List<Object>) body.get('orderItemAdjustmentLineSummaries'))[1]).put('orderItemAdjustmentLineSummary', new Map<String, Object>{ 'OrderItemSummaryId' => '@{new1}', 'Amount' => -23 });
        String why = refusal('preview-change', body);
        System.assert(why != null && why.contains('$11.00') && why.contains('$10.00'), why);
    }

    @IsTest
    static void callsNoPolicyGovernsPassThrough() {
        SomServicePolicy.Facts f = facts(400);
        SomServicePolicy.Policy p = policy(true);
        p.hours = 1;
        p.days = 1;
        f.policies.put('cancel', p);
        f.policies.put('return', p);
        SomServicePolicy.testFacts = f;
        System.assertEquals(null, refusal('create-credit-memo', new Map<String, Object>()));
        System.assertEquals(null, refusal('cancel-notice', new Map<String, Object>()), 'a cancel policy uses the action suffix');
        SomServicePolicy.check('/commerce/returns/return-orders/0RO000000000018GAA/actions/return-items', new Map<String, Object>());
        SomServicePolicy.check('/commerce/order-management/order-summaries/bad/actions/submit-cancel', new Map<String, Object>());
    }

    @IsTest
    static void missingOrderGetsGenericRefusal() {
        System.assertEquals('The order could not be accessed.', refusal('preview-cancel', new Map<String, Object>()));
    }

    // ConnectApi requires an org-data test context. Only records created for this test are queried as fixtures.
    @IsTest(SeeAllData=true)
    static void userWithoutOrderAccessGetsGenericRefusal() {
        Id existingOrder = makeOrderSummaryFixture();
        Id missingOrder = (Id) OS;
        System.assertEquals(1, [SELECT COUNT() FROM OrderSummary WHERE Id = :existingOrder WITH SYSTEM_MODE]);
        System.assertEquals(0, [SELECT COUNT() FROM OrderSummary WHERE Id = :missingOrder WITH SYSTEM_MODE]);
        Profile minimumAccess = [SELECT Id FROM Profile WHERE Name = 'Minimum Access - Salesforce' LIMIT 1];
        Integer nonce = Integer.valueOf(Math.rint(Math.random() * 1000000));
        String username = 'som-policy-' + UserInfo.getOrganizationId() + '-' + Datetime.now().getTime() + '-' + nonce + '@example.invalid';
        User agent = new User(
            Alias = 'polread',
            Email = username,
            EmailEncodingKey = 'UTF-8',
            LastName = 'Restricted Policy Test',
            LanguageLocaleKey = 'en_US',
            LocaleSidKey = 'en_US',
            ProfileId = minimumAccess.Id,
            TimeZoneSidKey = 'America/Los_Angeles',
            Username = username
        );
        System.runAs(new User(Id = UserInfo.getUserId())) {
            insert agent;
        }

        System.runAs(agent) {
            System.assertEquals(false, OrderSummary.SObjectType.getDescribe().isAccessible());
            Map<String, Object> missing = relayCancelPreview(missingOrder);
            Map<String, Object> inaccessible = relayCancelPreview(existingOrder);
            System.assertEquals(missing, inaccessible, 'missing and inaccessible orders have the same relay response');
            System.assertEquals(422, inaccessible.get('status'));
            Map<String, Object> error = (Map<String, Object>) ((List<Object>) inaccessible.get('body'))[0];
            System.assertEquals('POLICY_REFUSED', error.get('errorCode'));
            System.assertEquals('The order could not be accessed.', error.get('message'));
            Map<String, Object> audit = SomServicePolicy.orderAccessDenial(existingOrder, 'cancel');
            System.assertEquals(new Set<String>{ 'event', 'actor', 'action', 'target', 'timestamp', 'outcome', 'requestId' }, audit.keySet());
            System.assertEquals(agent.Id, audit.get('actor'));
            System.assertEquals(existingOrder, audit.get('target'));
            System.assertEquals('cancel', audit.get('action'));
            System.assertEquals('denied', audit.get('outcome'));
            System.assertNotEquals(null, audit.get('timestamp'));
        }
    }

    static Id makeOrderSummaryFixture() {
        Account customer = new Account(Name = 'Policy order visibility fixture');
        insert customer;
        Product2 product = new Product2(Name = 'Visibility test product', IsActive = true);
        insert product;
        Id bookId = Test.getStandardPricebookId();
        PricebookEntry price = new PricebookEntry(Pricebook2Id = bookId, Product2Id = product.Id, UnitPrice = 10, IsActive = true);
        insert price;
        Order orderFixture = new Order(AccountId = customer.Id, Pricebook2Id = bookId, EffectiveDate = Date.today(),
            OrderedDate = System.now(), Status = 'Draft');
        insert orderFixture;
        OrderDeliveryMethod delivery = new OrderDeliveryMethod(Name = 'Visibility test delivery', ProductId = product.Id);
        insert delivery;
        OrderDeliveryGroup shipment = new OrderDeliveryGroup(OrderId = orderFixture.Id, OrderDeliveryMethodId = delivery.Id,
            DeliverToName = 'Policy Test', DeliverToStreet = '1 Test Way', DeliverToCity = 'Test City', DeliverToState = 'CA',
            DeliverToPostalCode = '94105', DeliverToCountry = 'US');
        insert shipment;
        insert new OrderItem(OrderId = orderFixture.Id, PricebookEntryId = price.Id, Quantity = 1, UnitPrice = 10,
            OrderDeliveryGroupId = shipment.Id, Type = 'Order Product');
        orderFixture.Status = 'Activated';
        update orderFixture;
        List<OrderSummary> created = [SELECT Id FROM OrderSummary WHERE OriginalOrderId = :orderFixture.Id WITH SYSTEM_MODE LIMIT 1];
        if (!created.isEmpty()) return created[0].Id;

        ConnectApi.OrderSummaryInputRepresentation input = new ConnectApi.OrderSummaryInputRepresentation();
        input.orderId = orderFixture.Id;
        input.orderLifeCycleType = 'UNMANAGED';
        return (Id) ConnectApi.OrderSummaryCreation.createOrderSummary(input).orderSummaryId;
    }

    static Map<String, Object> relayCancelPreview(Id orderId) {
        RestContext.request = new RestRequest();
        RestContext.response = new RestResponse();
        RestContext.request.requestURI = '/services/apexrest/somservice/call';
        RestContext.request.httpMethod = 'POST';
        RestContext.request.requestBody = Blob.valueOf(JSON.serialize(new Map<String, Object>{
            'method' => 'POST', 'path' => '/commerce/order-management/order-summaries/' + orderId + '/actions/preview-cancel',
            'body' => new Map<String, Object>()
        }));
        SomServiceActions.call();
        return (Map<String, Object>) JSON.deserializeUntyped(RestContext.response.responseBody.toString());
    }

    @IsTest
    static void readsTheOrgsPolicies() {
        Map<String, Schema.SObjectType> g = Schema.getGlobalDescribe();
        if (!g.containsKey('som_return_policy__c')) return;
        SObject r = g.get('SOM_Return_Policy__c').newSObject();
        r.put('Name', 'Thirty days');
        r.put('Return_Window_Days__c', 30);
        r.put('Return_Window_Starts__c', 'Order Date');
        r.put('Default__c', true);
        r.put('Active__c', true);
        r.put('Enforcement__c', 'Block');
        SObject c = g.get('SOM_Cancel_Policy__c').newSObject();
        c.put('Name', 'A day');
        c.put('Cancel_Window_Hours__c', 24);
        c.put('Default__c', true);
        c.put('Active__c', true);
        c.put('Enforcement__c', 'Warn');
        SObject a = g.get('SOM_Adjustment_Policy__c').newSObject();
        a.put('Name', 'Agents');
        a.put('Max_Amount__c', 50);
        a.put('Max_Percent__c', 20);
        a.put('Default__c', true);
        a.put('Active__c', true);
        Database.insert(new List<SObject>{ r, c, a }, AccessLevel.SYSTEM_MODE);
        Map<String, SomServicePolicy.Policy> ps = SomServicePolicy.policiesFor((Id) '0ZEB0000000H6ZjOAK');
        System.assertEquals(30, ps.get('return').days);
        System.assert(ps.get('return').fromOrder);
        System.assertEquals(false, ps.get('cancel').block);
        System.assertEquals(50, ps.get('adjust').maxAmount);
    }

    // The order's rows, as load() reads them (built here, as no order can be made in a test): what agents took off since it was
    // placed (an adjustment from later, and a price lowered from the original order's), and when each line was delivered or fulfilled.
    @IsTest
    static void readsWhatWasTakenOffAndWhenEachLineArrived() {
        String fo1 = '0a3000000000001AAA', fo2 = '0a3000000000992AAA';
        OrderSummary o = (OrderSummary) JSON.deserialize('{"attributes":{"type":"OrderSummary"},"Id":"' + OS + '","OrderedDate":"2026-09-01T10:00:00.000+0000","CreatedDate":"2026-09-01T10:00:00.000+0000","TotalAdjustedProductAmount":180}', OrderSummary.class);
        List<OrderItemSummary> lines = (List<OrderItemSummary>) JSON.deserialize('[{"attributes":{"type":"OrderItemSummary"},"Id":"' + L1 + '","Name":"Fleece","UnitPrice":90,"Quantity":1,"AdjustedLineAmount":80,'
            + '"Product2Id":"' + P1 + '","TypeCode":"Product","CreatedDate":"2026-09-01T10:00:20.000+0000",'
            + '"OriginalOrderItem":{"attributes":{"type":"OrderItem"},"UnitPrice":100}},{"attributes":{"type":"OrderItemSummary"},"Id":"' + L2 + '","Name":"Boots","UnitPrice":100,"Quantity":1,"TotalLineAmount":100,'
            + '"Product2Id":"' + P2 + '","TypeCode":"Product","CreatedDate":"2026-09-03T10:00:00.000+0000"}]', List<OrderItemSummary>.class);
        List<OrderItemAdjustmentLineSummary> adjs = (List<OrderItemAdjustmentLineSummary>) JSON.deserialize('[{"attributes":{"type":"OrderItemAdjustmentLineSummary"},"Id":"' + ADJ + '","OrderItemSummaryId":"' + L1
            + '","Amount":-10,"CreatedDate":"2026-09-03T10:00:00.000+0000"},{"attributes":{"type":"OrderItemAdjustmentLineSummary"},"Id":"0az000000000050AAA","OrderItemSummaryId":"' + L2 + '","Amount":-4,"CreatedDate":"2026-09-01T10:00:30.000+0000"}]',
            List<OrderItemAdjustmentLineSummary>.class);
        SomServicePolicy.Facts f = SomServicePolicy.facts(o, lines, adjs);
        System.assertEquals(20, f.discounted, '$10 lower price and the $10 discount from later; the promotion that came with the order doesn\'t count');
        System.assertEquals(80, f.lines.get(L1).amount);
        System.assertEquals(-10, f.lines.get(L1).adjustments.get(ADJ));
        System.assertEquals(null, f.lines.get(L1).addedAt, 'made with the order: its window is the order\'s');
        System.assertEquals(Datetime.newInstanceGmt(2026, 9, 3, 10, 0, 0), f.lines.get(L2).addedAt, 'a change order added it two days later');
        System.assertEquals(P2, f.lines.get(L2).productId);
        System.assertEquals(1, f.lines.get(L2).quantity);
        List<FulfillmentOrder> fos = (List<FulfillmentOrder>) JSON.deserialize('[{"attributes":{"type":"FulfillmentOrder"},"Id":"' + fo1 + '","StatusCategory":"CLOSED","ClosedDate":"2026-09-03T10:00:00.000+0000"},'
            + '{"attributes":{"type":"FulfillmentOrder"},"Id":"' + fo2 + '","StatusCategory":"CLOSED","ClosedDate":"2026-09-04T10:00:00.000+0000"}]', List<FulfillmentOrder>.class);
        List<SObject> ships = new List<SObject>();
        if (Schema.getGlobalDescribe().containsKey('shipment')) ships = (List<SObject>) JSON.deserialize('[{"attributes":{"type":"Shipment"},"FulfillmentOrderId":"' + fo1 + '","ActualDeliveryDate":"2026-09-05T10:00:00.000+0000"},'
            + '{"attributes":{"type":"Shipment"},"FulfillmentOrderId":"' + fo2 + '"}]', Type.forName('List<Shipment>'));
        List<FulfillmentOrderLineItem> fols = (List<FulfillmentOrderLineItem>) JSON.deserialize('[{"attributes":{"type":"FulfillmentOrderLineItem"},"FulfillmentOrderId":"' + fo1 + '","OrderItemSummaryId":"' + L1 + '"},'
            + '{"attributes":{"type":"FulfillmentOrderLineItem"},"FulfillmentOrderId":"' + fo2 + '","OrderItemSummaryId":"' + L2 + '"}]', List<FulfillmentOrderLineItem>.class);
        SomServicePolicy.delivered(f, ships, fols, fos);
        if (!ships.isEmpty()) {
            System.assertEquals('delivered', f.lines.get(L1).how);
            System.assertEquals(Datetime.newInstanceGmt(2026, 9, 5, 10, 0, 0), f.lines.get(L1).deliveredAt);
        }
        System.assertEquals(Datetime.newInstanceGmt(2026, 9, 4, 10, 0, 0), f.lines.get(L2).deliveredAt);
        System.assertEquals('fulfilled', f.lines.get(L2).how, 'no delivery date: counted from when it was fulfilled');
    }

    // load() against an order the org already has (no order can be made in a test): its lines, its store's policies, and its
    // fulfillment orders. It only reads; an org with no such order, or without the policy objects, has nothing to read.
    @IsTest(SeeAllData=true)
    static void readsAnOrderTheOrgHas() {
        SomServicePolicy.testFacts = null;
        List<OrderSummary> os = [SELECT Id, OrderedDate, CreatedDate FROM OrderSummary WHERE Id IN (SELECT OrderSummaryId FROM FulfillmentOrder) ORDER BY CreatedDate LIMIT 1];
        if (os.isEmpty()) return;
        SomServicePolicy.Facts f = SomServicePolicy.load(os[0].Id);
        if (!Schema.getGlobalDescribe().containsKey('som_return_policy__c')) {
            System.assertEquals(null, f);
            return;
        }
        System.assertEquals(os[0].OrderedDate != null ? os[0].OrderedDate : os[0].CreatedDate, f.placed);
        Integer lineCount = [SELECT COUNT() FROM OrderItemSummary WHERE OrderSummaryId = :os[0].Id];
        System.assertEquals(Math.min(lineCount, SomServicePolicy.MAX_LINES), f.lines.size());
        System.assertNotEquals(null, f.policies);
    }

    // The relay checks before it sends: a forbidden cancel comes back as POLICY_REFUSED, and Order Management is never called.
    @IsTest
    static void theRelayRefusesBeforeSending() {
        SomServicePolicy.Facts f = facts(5);
        SomServicePolicy.Policy p = policy(true);
        p.hours = 24;
        f.policies.put('cancel', p);
        SomServicePolicy.testFacts = f;
        RestContext.request = new RestRequest();
        RestContext.response = new RestResponse();
        RestContext.request.requestURI = '/services/apexrest/somservice/call';
        RestContext.request.httpMethod = 'POST';
        RestContext.request.requestBody = Blob.valueOf(JSON.serialize(new Map<String, Object>{ 'method' => 'POST', 'path' => PATH + 'submit-cancel',
            'body' => new Map<String, Object>{ 'changeItems' => new List<Object>{ new Map<String, Object>{ 'orderItemSummaryId' => L1, 'quantity' => 1, 'reason' => 'Other' } } } }));
        SomServiceActions.call();
        Map<String, Object> r = (Map<String, Object>) JSON.deserializeUntyped(RestContext.response.responseBody.toString());
        System.assertEquals(422, r.get('status'));
        Map<String, Object> e = (Map<String, Object>) ((List<Object>) r.get('body'))[0];
        System.assertEquals('POLICY_REFUSED', e.get('errorCode'));
        System.assert(((String) e.get('message')).startsWith('Refused by policy'));
    }
}
