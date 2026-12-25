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

// Bind the late-cancel exception to one actual source unit and one replacement unit on the same order.
public with sharing class SomServiceSwapPolicy {
    static final String ID_SHAPE = '[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?';
    static final Pattern NEW_REFERENCE = Pattern.compile('^new[0-9]{1,3}$');

    public class SourceLine {
        public Id parent, groupId;
        public Decimal current, ordered, available;
        public Boolean constant = false;
    }
    class ReplacementLine {
        Id product, groupId;
        Decimal quantity;
    }
    public class Component {
        public Id parent, child;
        public Decimal per;
        public String scale;
    }
    // Fixture data keeps the same validator usable without inserting real Order Management records in Apex tests.
    @TestVisible static Map<Id, SourceLine> testSources;
    @TestVisible static Set<Id> testProducts;
    @TestVisible static Map<Id, Component> testComponents;

    public static Boolean verifies(Id orderId, SomServicePolicy.Facts facts, Map<String, Object> body) {
        if (!facts.completeLineSet || body.containsKey('orderDeliveryGroupSummaries')) return false;
        try {
            Map<Id, SourceLine> sources = testSources != null ? testSources : sourceLines(orderId, facts.lines.keySet());
            return verifiesRows(orderId, facts.lines, sources, body);
        } catch (QueryException e) {
            return false;
        }
    }

    static Boolean verifiesRows(Id orderId, Map<Id, SomServicePolicy.Line> facts, Map<Id, SourceLine> sources, Map<String, Object> body) {
        Map<Id, Decimal> cuts = new Map<Id, Decimal>();
        Map<String, ReplacementLine> additions = new Map<String, ReplacementLine>();
        for (Object raw : rows(body.get('orderItemSummaries'))) {
            if (!addSwapChange(raw, cuts, additions, facts, sources)) return false;
        }
        if (cuts.isEmpty() || additions.isEmpty()) return false;
        Id sourceRoot = sourceRootOf(cuts.keySet().iterator().next(), sources);
        if (sourceRoot == null || !cuts.containsKey(sourceRoot)) return false;
        Decimal units = cuts.get(sourceRoot);
        if (!coversSourceUnit(sourceRoot, units, cuts, sources)) return false;
        return coversReplacementUnit(orderId, sources.get(sourceRoot).groupId, units, additions, rows(body.get('orderItemSummaryRelationships')));
    }

    static Boolean addSwapChange(Object raw, Map<Id, Decimal> cuts, Map<String, ReplacementLine> additions,
        Map<Id, SomServicePolicy.Line> facts, Map<Id, SourceLine> sources) {
        Map<String, Object> entry = fields(raw), item = fields(entry.get('orderItemSummary'));
        Decimal quantity = whole(item.get('Quantity'));
        if (quantity == null) return false;
        if (entry.get('changeType') == 'Update') return addSourceCut(cuts, facts, sources, item, quantity);
        return entry.get('changeType') == 'New' && addReplacement(additions, entry, item, quantity);
    }

    static Boolean addSourceCut(Map<Id, Decimal> cuts, Map<Id, SomServicePolicy.Line> facts,
        Map<Id, SourceLine> sources, Map<String, Object> item, Decimal quantity) {
        Id id = recordId(item.get('Id'));
        SourceLine source = sources.get(id);
        SomServicePolicy.Line fact = facts.get(id);
        if (fact == null || fact.typeCode != 'Product' || source?.current == null || source.current != fact.quantity
            || source.available == null || source.current <= quantity || source.current - quantity > source.available
            || cuts.containsKey(id)) return false;
        cuts.put(id, source.current - quantity);
        return true;
    }

    static Boolean coversSourceUnit(Id sourceRoot, Decimal units, Map<Id, Decimal> cuts, Map<Id, SourceLine> sources) {
        SourceLine root = sources.get(sourceRoot);
        for (Id id : sources.keySet()) {
            if (id == sourceRoot) continue;
            Boolean belongs = sourceRootOf(id, sources) == sourceRoot;
            if (!belongs) {
                if (cuts.containsKey(id)) return false;
                continue;
            }
            Decimal expected = sourcePartCut(root, sources.get(id), units);
            Decimal cut = cuts.containsKey(id) ? cuts.get(id) : 0;
            if (expected == null || cut != expected) return false;
        }
        return true;
    }

    static Decimal sourcePartCut(SourceLine root, SourceLine part, Decimal units) {
        if (part.constant) return units == root.available ? part.available : 0;
        if (root.ordered == null || root.ordered <= 0 || part.ordered == null || part.ordered <= 0) return null;
        Decimal per = part.ordered / root.ordered;
        return per.stripTrailingZeros().scale() > 0 ? null : units * per;
    }

    static Id sourceRootOf(Id id, Map<Id, SourceLine> sources) {
        Set<Id> seen = new Set<Id>();
        while (sources.containsKey(id) && seen.add(id)) {
            Id parent = sources.get(id).parent;
            if (parent == null) return id;
            id = parent;
        }
        return null;
    }

    static Boolean addReplacement(Map<String, ReplacementLine> additions, Map<String, Object> entry, Map<String, Object> item, Decimal quantity) {
        Object value = entry.get('referenceId');
        if (!(value instanceof String) || !NEW_REFERENCE.matcher((String) value).matches()) return false;
        String ref = '@{' + (String) value + '}';
        Id product = recordId(item.get('Product2Id')), groupId = recordId(item.get('OrderDeliveryGroupSummaryId'));
        if (item.get('TypeCode') != 'Product' || product == null || product.getSObjectType() != Product2.SObjectType
            || groupId == null || quantity <= 0 || additions.containsKey(ref)) return false;
        ReplacementLine added = new ReplacementLine();
        added.product = product;
        added.groupId = groupId;
        added.quantity = quantity;
        additions.put(ref, added);
        return true;
    }

    static Boolean coversReplacementUnit(Id orderId, Id sourceGroup, Decimal units, Map<String, ReplacementLine> additions, List<Object> rawLinks) {
        ReplacementLinks verified = replacementLinks(orderId, additions.keySet(), rawLinks);
        if (verified == null) return false;
        Map<String, Map<String, Object>> links = verified.byChild;
        Set<Id> componentIds = verified.componentIds;
        Set<String> roots = additions.keySet().clone();
        roots.removeAll(links.keySet());
        if (roots.size() != 1) return false;
        String rootRef = roots.iterator().next();
        ReplacementLine replacement = additions.get(rootRef);
        if (replacement.quantity != units || !verifiedGroup(orderId, sourceGroup, replacement.groupId)
            || !availableProduct(replacement.product)) return false;
        Map<Id, Component> components = catalogComponents(componentIds);
        if (components.size() != componentIds.size()) return false;
        for (String child : links.keySet()) {
            Map<String, Object> link = links.get(child);
            ReplacementLine part = additions.get(child);
            Component component = components.get(recordId(link.get('ProductRelatedComponentId')));
            if (link.get('MainOrderItemSummaryId') != rootRef || part.groupId != replacement.groupId
                || !matchesComponent(replacement, part, component, link.get('AssociatedQuanScaleMethod'))) return false;
        }
        return true;
    }

    class ReplacementLinks {
        Map<String, Map<String, Object>> byChild = new Map<String, Map<String, Object>>();
        Set<Id> componentIds = new Set<Id>();
    }

    static ReplacementLinks replacementLinks(Id orderId, Set<String> additions, List<Object> rawLinks) {
        ReplacementLinks verified = new ReplacementLinks();
        for (Object raw : rawLinks) {
            Map<String, Object> entry = fields(raw), link = fields(entry.get('orderItemSummaryRelationship'));
            String child = (String) link.get('AssociatedOrderItemSummaryId'), parent = (String) link.get('MainOrderItemSummaryId');
            Id component = recordId(link.get('ProductRelatedComponentId'));
            if (entry.get('changeType') != 'New' || verified.byChild.containsKey(child) || component == null
                || !verified.componentIds.add(component) || !additions.contains(child) || !additions.contains(parent)
                || child == parent || recordId(link.get('MainOrderSummaryId')) != orderId) return null;
            verified.byChild.put(child, link);
        }
        return verified;
    }

    static Boolean matchesComponent(ReplacementLine root, ReplacementLine part, Component component, Object claimedScale) {
        return component != null && component.parent == root.product && component.child == part.product
            && component.scale == claimedScale && component.per != null && component.per > 0
            && part.quantity == (component.scale == 'Constant' ? component.per : root.quantity * component.per);
    }

    static Boolean availableProduct(Id product) {
        if (testProducts != null) return testProducts.contains(product);
        return ![SELECT Id FROM Product2 WHERE Id = :product AND IsActive = true WITH USER_MODE LIMIT 1].isEmpty();
    }

    static Boolean verifiedGroup(Id orderId, Id sourceGroup, Id replacementGroup) {
        if (sourceGroup != null) return sourceGroup == replacementGroup;
        return ![SELECT Id FROM OrderDeliveryGroupSummary WHERE Id = :replacementGroup AND OrderSummaryId = :orderId WITH USER_MODE LIMIT 1].isEmpty();
    }

    static Map<Id, SourceLine> sourceLines(Id orderId, Set<Id> ids) {
        String selected = 'Id, Quantity, QuantityOrdered, QuantityAvailableToCancel, OrderDeliveryGroupSummaryId';
        Boolean hasBundles = OrderItemSummary.SObjectType.getDescribe().fields.getMap().containsKey('MainOrderItemSummaryId');
        if (hasBundles) selected += ', MainOrderItemSummaryId';
        Map<Id, SourceLine> out = new Map<Id, SourceLine>();
        Boolean hasParts = false;
        for (SObject row : Database.query('SELECT ' + selected + ' FROM OrderItemSummary WHERE OrderSummaryId = :orderId AND Id IN :ids', AccessLevel.SYSTEM_MODE)) {
            SourceLine line = new SourceLine();
            line.parent = hasBundles ? (Id) row.get('MainOrderItemSummaryId') : null;
            line.groupId = (Id) row.get('OrderDeliveryGroupSummaryId');
            line.current = (Decimal) row.get('Quantity');
            line.ordered = (Decimal) row.get('QuantityOrdered');
            line.available = (Decimal) row.get('QuantityAvailableToCancel');
            if (line.parent != null) hasParts = true;
            out.put((Id) row.get('Id'), line);
        }
        if (out.size() != ids.size()) return new Map<Id, SourceLine>();
        if (hasParts) readConstantParts(orderId, out);
        return out;
    }

    static void readConstantParts(Id orderId, Map<Id, SourceLine> sources) {
        Map<String, Object> scope = new Map<String, Object>{ 'orderId' => orderId, 'ids' => sources.keySet() };
        for (SObject row : Database.queryWithBinds('SELECT AssociatedOrderItemSummaryId FROM OrderItemSummaryRelationship'
            + ' WHERE MainOrderSummaryId = :orderId AND AssociatedOrderItemSummaryId IN :ids AND AssociatedQuanScaleMethod = \'Constant\'',
            scope, AccessLevel.SYSTEM_MODE)) {
            sources.get((Id) row.get('AssociatedOrderItemSummaryId')).constant = true;
        }
    }

    static Map<Id, Component> catalogComponents(Set<Id> ids) {
        Map<Id, Component> out = new Map<Id, Component>();
        if (ids.isEmpty()) return out;
        if (testComponents != null) return testComponents;
        for (SObject row : Database.query('SELECT Id, ParentProductId, ChildProductId, Quantity, QuantityScaleMethod'
            + ' FROM ProductRelatedComponent WHERE Id IN :ids', AccessLevel.SYSTEM_MODE)) {
            Component part = new Component();
            part.parent = (Id) row.get('ParentProductId');
            part.child = (Id) row.get('ChildProductId');
            Object quantity = row.get('Quantity');
            part.per = quantity == null ? 1 : Decimal.valueOf(String.valueOf(quantity));
            part.scale = row.get('QuantityScaleMethod') == 'Constant' ? 'Constant' : 'Proportional';
            out.put((Id) row.get('Id'), part);
        }
        return out;
    }

    static Id recordId(Object value) {
        if (!(value instanceof String) || !Pattern.matches(ID_SHAPE, (String) value)) return null;
        try {
            return (Id) (String) value;
        } catch (StringException e) {
            return null;
        }
    }

    static Decimal whole(Object value) {
        if (!(value instanceof Integer || value instanceof Long || value instanceof Decimal || value instanceof Double)) return null;
        Decimal n = Decimal.valueOf(String.valueOf(value));
        return n >= 0 && n.stripTrailingZeros().scale() <= 0 ? n : null;
    }

    static List<Object> rows(Object value) { return value instanceof List<Object> ? (List<Object>) value : new List<Object>(); }
    static Map<String, Object> fields(Object value) { return value instanceof Map<String, Object> ? (Map<String, Object>) value : new Map<String, Object>(); }
}
