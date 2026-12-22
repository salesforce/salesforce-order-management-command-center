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
// Agentforce's Run Query action: one SOQL SELECT the agent writes, on Order Management's objects only, run as the user.
// It only reads, by construction:
//   - Database.query can't change data, and there is no DML in this class;
//   - the clauses that write as they read (FOR UPDATE, FOR VIEW, FOR REFERENCE, UPDATE TRACKING, UPDATE VIEWSTAT) are refused;
//   - AccessLevel.USER_MODE holds the query to the user's own object, field and sharing access.
// Each SELECT is validated against its own object. Every expression names reviewed fields, and each hop must stay
// within the approved objects. FIELDS and TYPEOF cannot expand that set. Account names and case free text are unavailable.
// At most ROWS rows and CHARS characters go back; `more` says there were more.
public with sharing class SomAgentQuery {
    @TestVisible static Integer ROWS = 200;
    @TestVisible static final Integer CHARS = 20000;

    // These are reviewed fields, not a prefix filter. Names are case-insensitive like SOQL.
    static final Map<String, String> APPROVED_FIELDS = new Map<String, String>{
        'OrderSummary' => 'id ordernumber status ordereddate createddate grandtotalamount totaladjustedproductamount totaladjusteddeliveryamount totaltaxamount currencyisocode accountid originalorderid salesstoreid saleschannelid',
        'OrderItemSummary' => 'id ordersummaryid product2id stockkeepingunit status typecode quantity quantityordered quantitycanceled quantityfulfilled quantityreturned quantityreturninitiated quantityavailabletocancel quantityavailabletoreturn unitprice totalprice totallineamount adjustedlineamount orderdeliverygroupsummaryid mainorderitemsummaryid originalorderitemid createddate currencyisocode',
        'OrderItemSummaryChange' => 'id orderitemsummaryid changeorderid quantity reason createddate',
        'OrderItemAdjustmentLineSummary' => 'id orderitemsummaryid orderadjustmentgroupsummaryid amount createddate currencyisocode',
        'OrderItemTaxLineItemSummary' => 'id orderitemsummaryid amount rate type createddate currencyisocode',
        'OrderAdjustmentGroupSummary' => 'id ordersummaryid totalamount createddate currencyisocode',
        'OrderDeliveryGroupSummary' => 'id ordersummaryid orderdeliverymethodid createddate totalamount currencyisocode',
        'OrderPaymentSummary' => 'id ordersummaryid paymentgroupid status totalamount totalauthorizedamount totalcapturedamount totalrefundedamount currencyisocode createddate',
        'OrderSummaryRelationship' => 'id ordersummaryid relatedordersummaryid type createddate',
        'OrderItemSummaryRelationship' => 'id mainordersummaryid mainorderitemsummaryid associatedorderitemsummaryid mainorderitemsummaryrole associatedorderitemsummaryrole associatedorderitemsumpricing associatedquanscalemethod',
        'OrderSummaryRoutingSchedule' => 'id ordersummaryid status scheduleddate createddate',
        'Order' => 'id ordernumber status effectivedate createddate totalamount currencyisocode accountid',
        'OrderItem' => 'id orderid product2id pricebookentryid quantity unitprice totalprice orderdeliverygroupid typecode createddate',
        'OrderDeliveryGroup' => 'id orderid orderdeliverymethodid createddate',
        'OrderDeliveryMethod' => 'id name productid isactive',
        'FulfillmentOrder' => 'id fulfillmentordernumber ordersummaryid status statuscategory fulfilledfromlocationid deliverymethodid type isreship createddate closeddate',
        'FulfillmentOrderLineItem' => 'id fulfillmentorderid orderitemsummaryid product2id quantity originalquantity status typecode createddate',
        'FulfillmentOrderItemAdjustment' => 'id fulfillmentorderlineitemid amount createddate currencyisocode',
        'FulfillmentOrderItemTax' => 'id fulfillmentorderlineitemid amount rate type createddate currencyisocode',
        'ReturnOrder' => 'id returnordernumber ordersummaryid status lifecycletype createddate grandtotalamount totalamount currencyisocode',
        'ReturnOrderLineItem' => 'id returnorderid orderitemsummaryid product2id quantityexpected quantityreceived quantityrejected quantityreturned typecode createddate',
        'ReturnOrderItemAdjustment' => 'id returnorderlineitemid amount createddate currencyisocode',
        'ReturnOrderItemTax' => 'id returnorderlineitemid amount rate type createddate currencyisocode',
        'Shipment' => 'id shipmentnumber status provider fulfillmentorderid ordersummaryid expecteddeliverydate actualdeliverydate createddate',
        'ShipmentItem' => 'id shipmentid fulfillmentorderlineitemid orderitemsummaryid product2id quantity createddate',
        'ProcessException' => 'id processexceptionnumber category severity status ordersummaryid attachedtoid createddate',
        'Invoice' => 'id invoicenumber ordersummaryid status totalamount balance currencyisocode createddate',
        'InvoiceLine' => 'id invoiceid orderitemsummaryid product2id quantity totalamount currencyisocode createddate',
        'CreditMemo' => 'id creditmemonumber status totalamount balance referenceentityid currencyisocode createddate',
        'CreditMemoLine' => 'id creditmemoid invoicelineid product2id quantity totalamount createddate currencyisocode',
        'Payment' => 'id paymentnumber paymentgroupid status amount currencyisocode createddate',
        'PaymentAuthorization' => 'id paymentgroupid status amount currencyisocode createddate',
        'PaymentGroup' => 'id status createddate',
        'PaymentLineInvoice' => 'id paymentid invoiceid amount currencyisocode createddate',
        'PaymentCredit' => 'id paymentcreditnumber paymentgroupid status amount credittype currencyisocode createddate',
        'Refund' => 'id refundnumber paymentgroupid status amount currencyisocode createddate',
        'RefundLinePayment' => 'id refundid paymentid amount currencyisocode createddate',
        'Location' => 'id name locationtype isinventorylocation',
        'LocationGroup' => 'id name',
        'LocationGroupAssignment' => 'id locationid locationgroupid',
        'WebStore' => 'id name type',
        'SalesChannel' => 'id saleschannelname',
        'Product2' => 'id name productcode stockkeepingunit family isactive createddate',
        'Pricebook2' => 'id name isactive isstandard',
        'PricebookEntry' => 'id pricebook2id product2id unitprice isactive currencyisocode',
        'Account' => 'id ispersonaccount recordtypeid createddate',
        'Case' => 'id casenumber status priority accountid recordtypeid createddate closeddate isclosed',
        'RecordType' => 'id name developername sobjecttype isactive'
    };
    public static final Set<String> OBJECTS = APPROVED_FIELDS.keySet();
    static final Map<String, Set<String>> fieldCache = new Map<String, Set<String>>();

    public static Boolean allowsField(String objectName, String fieldName) {
        if (!APPROVED_FIELDS.containsKey(objectName) || String.isBlank(fieldName)) return false;
        if (!fieldCache.containsKey(objectName)) fieldCache.put(objectName, new Set<String>(APPROVED_FIELDS.get(objectName).split(' ')));
        return fieldCache.get(objectName).contains(fieldName.toLowerCase());
    }

    // A field name with any of these in it is personal. Matched on each part of a field path (Account.PersonEmail).
    public static final Pattern PERSONAL = Pattern.compile('(?i).*(email|phone|street|postalcode|latitude|longitude|fax|ipaddress|address).*');
    static final Pattern SELECT_OPTIONS = Pattern.compile('(?is).*\\b(WITH\\s+(SYSTEM_MODE|USER_MODE|SECURITY_ENFORCED)|FOR\\s+(UPDATE|VIEW|REFERENCE)|UPDATE\\s+(TRACKING|VIEWSTAT)|ALL\\s+ROWS)\\b.*');
    static final Pattern UNNAMED = Pattern.compile('(?is).*\\b(FIELDS\\s*\\(|TYPEOF\\b).*');
    static final Pattern WORD = Pattern.compile('[A-Za-z_][A-Za-z0-9_.]*');
    static final Pattern AGGREGATE = Pattern.compile('(?i)\\b(COUNT|COUNT_DISTINCT|SUM|AVG|MIN|MAX)\\s*\\(');
    static final Pattern END_LIMIT = Pattern.compile('(?is)^(.*\\bLIMIT\\s+)(\\d+)(\\s+OFFSET\\s+\\d+)?\\s*$');

    public class Request {
        @InvocableVariable(label='SOQL query' description='One SOQL SELECT on Order Management objects, such as SELECT SalesStore.Name s, COUNT(Id) n FROM OrderSummary WHERE OrderedDate = LAST_N_DAYS:30 GROUP BY SalesStore.Name ORDER BY COUNT(Id) DESC' required=true)
        public String query;
    }
    public class Result {
        @InvocableVariable(label='Rows' description='The rows as a JSON array; an aggregate row names each value by its alias, else expr0, expr1 and so on')
        public String rows;
        @InvocableVariable(label='Row count' description='How many rows are in Rows; for SELECT COUNT(), the count')
        public Integer rowCount;
        @InvocableVariable(label='More' description='True when the query matched more rows than were returned')
        public Boolean more;
        @InvocableVariable(label='Error' description='Why the query was refused or failed; fix the query and run it again')
        public String error;
    }

    @InvocableMethod(label='Run Order Management Query' description='Runs one read-only SOQL SELECT on Order Management objects as the user and returns the rows as JSON.')
    public static List<Result> run(List<Request> requests) {
        List<Result> out = new List<Result>();
        for (Request r : requests) out.add(runOne(r == null ? null : r.query));
        return out;
    }

    @TestVisible
    static Result runOne(String query) {
        Result res = new Result();
        res.rowCount = 0;
        res.more = false;
        res.rows = '[]';
        try {
            String q = check(query);
            if (Pattern.matches('(?is)\\s*SELECT\\s+COUNT\\(\\s*\\)\\s+FROM\\s.+', q)) {
                res.rowCount = Database.countQuery(q, AccessLevel.USER_MODE);
                res.rows = JSON.serialize(new List<Object>{ new Map<String, Object>{ 'count' => res.rowCount } });
                return res;
            }
            List<SObject> found = Database.query(capped(q), AccessLevel.USER_MODE);
            List<String> parts = new List<String>();
            Integer size = 2;
            for (SObject row : found) {
                if (parts.size() == ROWS) break;
                String one = JSON.serialize(row).replaceAll(',"url":"[^"]*"', '');
                if (size + one.length() + 1 > CHARS) break;
                parts.add(one);
                size += one.length() + 1;
            }
            res.rowCount = parts.size();
            res.more = found.size() > parts.size();
            res.rows = '[' + String.join(parts, ',') + ']';
        } catch (Exception e) {
            res.error = e.getMessage();
        }
        return res;
    }

    // The query as it will run, or an IllegalArgumentException saying why it can't.
    @TestVisible
    static String check(String query) {
        String q = query == null ? '' : query.trim();
        if (!Pattern.matches('(?is)SELECT\\s.+', q) || q.contains(';')) throw new IllegalArgumentException('Only one SOQL SELECT is allowed.');
        if (q.length() > 4000) throw new IllegalArgumentException('The query is longer than 4000 characters.');
        String bare = q.replaceAll('\'(?:\\\\.|[^\'\\\\])*\'', '\'\''); // string literals can't name objects or fields
        if (SELECT_OPTIONS.matcher(bare).matches()) throw new IllegalArgumentException('This read does not support access, locking, tracking or deleted-record options.');
        Matcher w = WORD.matcher(bare);
        while (w.find()) {
            for (String part : w.group().split('\\.')) {
                if (PERSONAL.matcher(part).matches()) throw deniedQuery('Personal fields (emails, phones, addresses, postal codes, coordinates) can\'t be queried: '
                    + w.group(), null, w.group(), 'personal_field');
            }
        }
        if (UNNAMED.matcher(bare).matches()) throw deniedQuery('FIELDS() and TYPEOF are not allowed: name each field.', null, null, 'unnamed_fields');
        SomAgentQuerySyntax.validate(bare);
        return q;
    }

    public static void checkField(String objectName, String path) {
        List<String> parts = path.split('\\.');
        if (parts.size() > 6 || (parts.size() > 1 && parts[0].equalsIgnoreCase(objectName))) {
            throw deniedQuery('Use an approved field or lookup path without an object qualifier.', objectName, path, 'field_path');
        }
        Set<String> targets = new Set<String>{ objectName };
        for (Integer i = 0; i < parts.size() - 1; i++) {
            targets = relatedFieldTargets(targets, parts[i].toLowerCase(), path);
        }
        String leaf = parts[parts.size() - 1];
        for (String target : targets) {
            if (!allowsField(target, leaf)) {
                throw deniedQuery('This field is unavailable for ' + target + '. Use Describe Object to find approved fields.', target, leaf, 'field');
            }
        }
    }

    private static Set<String> relatedFieldTargets(Set<String> sources, String relationshipName, String path) {
        Set<String> targets = new Set<String>();
        for (String source : sources) {
            List<String> relationship = lookups(source).get(relationshipName);
            if (relationship == null || relationship.isEmpty()) {
                throw deniedQuery('Describe Object lists the approved lookups.', source, path, 'lookup');
            }
            for (String target : relationship) {
                if (!OBJECTS.contains(target)) {
                    throw deniedQuery('This query follows a lookup outside the approved objects.', target, path, 'lookup_target');
                }
                targets.add(target);
            }
        }
        return targets;
    }

    public static IllegalArgumentException deniedQuery(String message, String objectName, String fieldPath, String reason) {
        System.debug(LoggingLevel.WARN, JSON.serialize(new Map<String, Object>{
            'event' => 'som.agent.query_denied', 'actor' => UserInfo.getUserId(), 'action' => 'run_query',
            'object' => safeQueryIdentifier(objectName), 'field' => safeQueryIdentifier(fieldPath), 'reason' => reason,
            'timestamp' => System.now(), 'outcome' => 'denied', 'requestId' => System.Request.getCurrent()?.getRequestId()
        }));
        return new IllegalArgumentException(message);
    }

    static String safeQueryIdentifier(String value) {
        return value != null && Pattern.matches('(?i)[a-z_][a-z0-9_.]{0,127}', value) ? value : null;
    }

    static Map<String, Map<String, List<String>>> lookupCache = new Map<String, Map<String, List<String>>>();
    // An object's lookups by relationship name (lower case): the objects each can point to.
    static Map<String, List<String>> lookups(String obj) {
        if (lookupCache.containsKey(obj)) return lookupCache.get(obj);
        Map<String, List<String>> out = new Map<String, List<String>>();
        Schema.SObjectType t = Schema.getGlobalDescribe().get(obj.toLowerCase());
        if (t != null) {
            for (Schema.SObjectField sf : t.getDescribe(SObjectDescribeOptions.DEFERRED).fields.getMap().values()) {
                Schema.DescribeFieldResult d = sf.getDescribe();
                if (!d.isAccessible() || !allowsField(obj, d.getName()) || d.getRelationshipName() == null) continue;
                List<String> to = new List<String>();
                for (Schema.SObjectType r : d.getReferenceTo()) to.add(String.valueOf(r));
                out.put(d.getRelationshipName().toLowerCase(), to);
            }
        }
        lookupCache.put(obj, out);
        return out;
    }

    public static Map<String, String> canonical() {
        Map<String, String> out = new Map<String, String>();
        for (String o : OBJECTS) out.put(o.toLowerCase(), o);
        return out;
    }

    // At most ROWS + 1 rows, so `more` can be told: a LIMIT at the end is lowered to that, and a query with none gets one.
    // An aggregate over the whole query (SELECT COUNT(Id) … with no GROUP BY) answers one row, and Salesforce refuses it
    // with a LIMIT, in an error Apex can't catch: it goes without one, and a LIMIT it was given is dropped.
    @TestVisible
    static String capped(String q) {
        Matcher m = END_LIMIT.matcher(q);
        if (overallAggregate(q)) return m.matches() ? m.group(1).replaceAll('(?is)\\bLIMIT\\s+$', '').trim() : q;
        if (m.matches()) {
            Integer n = Integer.valueOf(m.group(2));
            return n <= ROWS ? q : m.group(1) + (ROWS + 1) + (m.group(3) == null ? '' : m.group(3));
        }
        return q + ' LIMIT ' + (ROWS + 1);
    }

    // The outer query, without its string literals and subqueries, uses an aggregate function and has no GROUP BY.
    @TestVisible
    static Boolean overallAggregate(String q) {
        String bare = q.replaceAll('\'(?:\\\\.|[^\'\\\\])*\'', '\'\'');
        String top = '';
        Integer depth = 0, sub = 0; // sub: the depth a subquery opened at, 0 when outside one
        for (Integer i = 0; i < bare.length(); i++) {
            String c = bare.substring(i, i + 1);
            if (c == '(') {
                depth++;
                if (sub == 0 && Pattern.matches('(?is)\\s*SELECT\\s.*', bare.substring(i + 1))) sub = depth;
            }
            if (sub == 0) top += c;
            if (c == ')') {
                if (depth == sub) sub = 0;
                depth--;
            }
        }
        return AGGREGATE.matcher(top).find() && !Pattern.compile('(?i)\\bGROUP\\s+BY\\b').matcher(top).find();
    }

    // Resolve a child from this SELECT's parent, never from the union of the other SELECTs.
    public static String childObject(String parent, String relationship) {
        Schema.DescribeSObjectResult described = Schema.describeSObjects(new List<String>{ parent }, SObjectDescribeOptions.DEFERRED)[0];
        for (Schema.ChildRelationship c : described.getChildRelationships()) {
            String child = String.valueOf(c.getChildSObject());
            if (c.getRelationshipName() != null && c.getRelationshipName().equalsIgnoreCase(relationship)
                && allowsField(child, String.valueOf(c.getField()))) return child;
        }
        return null;
    }
}
