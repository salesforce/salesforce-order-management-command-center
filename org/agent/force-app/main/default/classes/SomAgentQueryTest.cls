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
private class SomAgentQueryTest {
    @TestSetup
    static void data() {
        List<Account> accts = new List<Account>{ new Account(Name = 'Agent Query A'), new Account(Name = 'Agent Query B'), new Account(Name = 'Agent Query C') };
        insert accts;
        insert new Case(Subject = 'Agent query case', AccountId = accts[0].Id);
    }

    @IsTest
    static void runsASelectAsTheUser() {
        SomAgentQuery.Result r = SomAgentQuery.run(new List<SomAgentQuery.Request>{ request('SELECT Id, CreatedDate FROM Account ORDER BY CreatedDate, Id') })[0];
        Assert.isNull(r.error, 'error: ' + r.error);
        Assert.areEqual(3, r.rowCount);
        Assert.isFalse(r.more);
        Assert.isTrue(r.rows.contains('"Id"'));
        Assert.isFalse(r.rows.contains('Agent Query A'), 'the query returns only approved fields');
        Assert.isFalse(r.rows.contains('"url"'), 'no record addresses go back');
    }

    @IsTest
    static void capsTheRows() {
        SomAgentQuery.ROWS = 2;
        SomAgentQuery.Result r = SomAgentQuery.runOne('SELECT Id FROM Account');
        Assert.areEqual(2, r.rowCount);
        Assert.isTrue(r.more);
        Assert.areEqual('SELECT Id FROM Account LIMIT 3', SomAgentQuery.capped('SELECT Id FROM Account LIMIT 500'));
        Assert.areEqual('SELECT Id FROM Account LIMIT 1', SomAgentQuery.capped('SELECT Id FROM Account LIMIT 1'));
        Assert.areEqual('SELECT Id FROM Account LIMIT 3 OFFSET 10', SomAgentQuery.capped('SELECT Id FROM Account LIMIT 50 OFFSET 10'));
    }

    @IsTest
    static void countsAndGroups() {
        SomAgentQuery.Result c = SomAgentQuery.runOne('SELECT COUNT() FROM Account');
        Assert.isNull(c.error, 'error: ' + c.error);
        Assert.areEqual(3, c.rowCount);
        SomAgentQuery.Result g = SomAgentQuery.runOne('SELECT DAY_ONLY(CreatedDate) day, COUNT(Id) c FROM Account GROUP BY DAY_ONLY(CreatedDate)');
        Assert.isNull(g.error, 'error: ' + g.error);
        Assert.areEqual(1, g.rowCount);
        // An aggregate over the whole query takes no LIMIT ("how many orders today"): Salesforce refuses one, uncatchably.
        for (String q : new List<String>{
            'SELECT COUNT(Id) n FROM Account',
            'SELECT COUNT(Id) n, MAX(CreatedDate) latest FROM Account LIMIT 10',
            'SELECT COUNT(Id) FROM Account WHERE CreatedDate = TODAY'
        }) {
            SomAgentQuery.Result o = SomAgentQuery.runOne(q);
            Assert.isNull(o.error, q + ': ' + o.error);
            Assert.areEqual(1, o.rowCount, q);
            Assert.isTrue(o.rows.contains('3'), q + ': ' + o.rows);
        }
        Assert.areEqual('SELECT SUM(Amount__c) FROM X', SomAgentQuery.capped('SELECT SUM(Amount__c) FROM X LIMIT 5 OFFSET 2'));
        // Grouped, or the aggregate only in a subquery or a literal: capped as usual.
        Assert.isFalse(SomAgentQuery.overallAggregate('SELECT DAY_ONLY(CreatedDate), COUNT(Id) FROM Account GROUP BY DAY_ONLY(CreatedDate)'));
        Assert.isFalse(SomAgentQuery.overallAggregate('SELECT Id FROM Account WHERE Id IN (SELECT AccountId FROM Case WHERE Status = \'max(\')'));
        Assert.isFalse(SomAgentQuery.overallAggregate('SELECT Id, (SELECT Id FROM Cases) FROM Account WHERE Id = \'count(x)\''));
        Assert.isTrue(SomAgentQuery.overallAggregate('SELECT count (Id) FROM Account WHERE Id IN (SELECT AccountId FROM Case GROUP BY AccountId)'));
    }

    @IsTest
    static void followsChildRelationshipsAndSemiJoins() {
        SomAgentQuery.Result r = SomAgentQuery.runOne('SELECT Id, (SELECT CaseNumber FROM Cases) FROM Account WHERE Id IN (SELECT AccountId FROM Case)');
        Assert.isNull(r.error, 'error: ' + r.error);
        Assert.areEqual(1, r.rowCount);
        Assert.isTrue(r.rows.contains('"CaseNumber"'));
        Assert.isFalse(r.rows.contains('Agent query case'));
    }

    @IsTest
    static void refusesWhatIsNotARead() {
        for (String q : new List<String>{
            null, '', 'DELETE FROM Account', 'FIND {x}', 'SELECT Id FROM Account; SELECT Id FROM Case',
            'SELECT Id FROM Account FOR UPDATE', 'SELECT Id FROM Account FOR VIEW', 'SELECT Id FROM Account FOR REFERENCE',
            'SELECT Id FROM Account UPDATE TRACKING', 'SELECT Id FROM Account UPDATE VIEWSTAT', 'SELECT Id FROM Account ALL ROWS'
        }) {
            SomAgentQuery.Result r = SomAgentQuery.runOne(q);
            Assert.isNotNull(r.error, 'refused: ' + q);
            Assert.areEqual(0, r.rowCount);
        }
    }

    @IsTest
    static void refusesOtherObjectsAndPersonalFields() {
        for (String q : new List<String>{
            'SELECT Id FROM Contact', 'SELECT Id FROM User', 'SELECT Id FROM Account WHERE Id IN (SELECT AccountId FROM Contact)',
            'SELECT Id, Name, (SELECT Id FROM Contacts) FROM Account',
            'SELECT Phone FROM Account', 'SELECT Id FROM Account WHERE BillingStreet != null', 'SELECT Account.PersonEmail FROM Case'
        }) {
            Assert.isNotNull(SomAgentQuery.runOne(q).error, 'refused: ' + q);
        }
        // A literal is not a field: an @ in a value is fine.
        Assert.areEqual('SELECT Id FROM Case WHERE Status = \'a@b email phone\'', SomAgentQuery.check('SELECT Id FROM Case WHERE Status = \'a@b email phone\''));
    }

    @IsTest
    static void validatorKeepsControlOfQueryModeAndExcludesGatewayLogs() {
        for (String option : new List<String>{ 'WITH SYSTEM_MODE', 'WITH USER_MODE' }) {
            try {
                SomAgentQuery.check('SELECT Id FROM Account ' + option);
                Assert.fail('Expected the validator to refuse the access option');
            } catch (IllegalArgumentException e) {
                Assert.areEqual('This read does not support access, locking, tracking or deleted-record options.', e.getMessage());
            }
        }
        Assert.isFalse(SomAgentQuery.OBJECTS.contains('PaymentGatewayLog'));
    }

    @IsTest
    static void refusesFieldsItDidNotName() {
        for (String q : new List<String>{
            'SELECT FIELDS(STANDARD) FROM Account LIMIT 1', 'SELECT fields(all) FROM Case LIMIT 1', 'SELECT Id, FIELDS (CUSTOM) FROM Account LIMIT 1',
            'SELECT TYPEOF Owner WHEN User THEN Name END FROM Case'
        }) {
            Assert.isNotNull(SomAgentQuery.runOne(q).error, 'refused: ' + q);
        }
    }

    @IsTest
    static void followsLookupsOnlyInsideTheObjects() {
        // A lookup to an object outside OBJECTS is refused, a polymorphic one (Owner: User or Group) too.
        for (String q : new List<String>{
            'SELECT Owner.Username FROM Account', 'SELECT CreatedBy.Name FROM Case', 'SELECT Id FROM Case WHERE Owner.Name = \'x\'',
            'SELECT Account.Owner.Name FROM Case', 'SELECT Name, (SELECT Owner.Name FROM Cases) FROM Account', 'SELECT Contact.Name FROM Case',
            'SELECT NoSuch.Name FROM Account'
        }) {
            Assert.isNotNull(SomAgentQuery.runOne(q).error, 'refused: ' + q);
        }
        // Inside the allowlist, the relay accepts all hops and then validates the leaf.
        String multiHop = 'SELECT oRDER.aCCOUNT.Id FROM OrderItem';
        Assert.areEqual(multiHop, SomAgentQuery.check(multiHop));
        // A lookup also runs in a child subquery and in a grouped projection.
        for (String q : new List<String>{
            'SELECT Account.Id FROM Case WHERE AccountId != null',
            'SELECT Id, (SELECT Account.Id FROM Cases) FROM Account',
            'SELECT Account.Id a, COUNT(Id) n FROM Case GROUP BY Account.Id'
        }) {
            SomAgentQuery.Result r = SomAgentQuery.runOne(q);
            Assert.isNull(r.error, q + ': ' + r.error);
            Assert.isTrue(r.rowCount > 0, q);
        }
    }

    @IsTest
    static void fiscalDateFunctionsStillRequireApprovedFields() {
        for (String fiscal : new List<String>{ 'FISCAL_MONTH', 'FISCAL_QUARTER', 'FISCAL_YEAR' }) {
            String expression = fiscal + '(CreatedDate)';
            String allowed = 'SELECT ' + expression + ' p, COUNT(Id) n FROM Case GROUP BY ' + expression;
            Assert.areEqual(allowed, SomAgentQuery.check(allowed));
            try {
                SomAgentQuery.check('SELECT Id FROM Case WHERE ' + fiscal + '(FixtureDate__c) = 1');
                Assert.fail('A date function must not make an unapproved field available');
            } catch (IllegalArgumentException e) {
                Assert.isTrue(e.getMessage().contains('Use Describe Object'));
            }
        }
    }

    @IsTest
    static void validatesEveryFieldWithinItsQuery() {
        for (String q : new List<String>{
            'SELECT Name FROM Account', 'SELECT PersonBirthdate FROM Account',
            'SELECT Id FROM Account WHERE Name = \'fixture\'',
            'SELECT CaseNumber, Subject FROM Case', 'SELECT Account.Name FROM Case',
            'SELECT Id FROM Case ORDER BY Subject',
            'SELECT COUNT(Id) n FROM Case GROUP BY Subject',
            'SELECT COUNT(Id) n FROM Case GROUP BY Status HAVING MAX(Subject) = \'fixture\'',
            'SELECT Id, (SELECT Subject FROM Cases) FROM Account',
            'SELECT Id FROM Account WHERE Id IN (SELECT AccountId FROM Case WHERE Subject = \'fixture\')',
            'SELECT Id (Name) FROM Account',
            'SELECT c.Id FROM Case c', 'SELECT COUNT(Id) Subject FROM Case ORDER BY Subject'
        }) {
            try {
                SomAgentQuery.check(q);
                Assert.fail('Expected the field validator to refuse the fixture');
            } catch (IllegalArgumentException e) {
                Assert.isNotNull(e.getMessage());
            }
        }
        for (String q : new List<String>{
            'SELECT Id, OrderedDate FROM OrderSummary WHERE OrderedDate = LAST_N_DAYS:30 ORDER BY OrderedDate DESC',
            'SELECT CaseNumber, Account.Id FROM Case WHERE Account.IsPersonAccount = true',
            'SELECT DAY_ONLY(CreatedDate) d, COUNT(Id) n FROM Case GROUP BY DAY_ONLY(CreatedDate) ORDER BY COUNT(Id) DESC',
            'SELECT Id, (SELECT CaseNumber FROM Cases ORDER BY CreatedDate DESC LIMIT 5) FROM Account',
            'SELECT Id FROM Account WHERE Id IN (SELECT AccountId FROM Case WHERE Status = \'New\')',
            'SELECT Id FROM Case WHERE CreatedDate >= 2026-12-01T00:00:00Z AND (Status != \'Closed\' OR Priority = \'High\')'
        }) {
            Assert.areEqual(q, SomAgentQuery.check(q), q);
        }
    }

    @IsTest
    static void validatesGroupingSortingAndPaginationTogether() {
        String query = 'SELECT Status, COUNT(Id) n FROM Case WHERE IsClosed = false'
            + ' GROUP BY ROLLUP(Status) HAVING COUNT(Id) > 0 ORDER BY Status DESC NULLS LAST LIMIT 3 OFFSET 1';
        Assert.areEqual(query, SomAgentQuery.check(query));
    }

    @IsTest
    static void reportsAQueryError() {
        SomAgentQuery.Result r = SomAgentQuery.runOne('SELECT NoSuchField__c FROM Account');
        Assert.isNotNull(r.error);
        Assert.areEqual('[]', r.rows);
    }

    @IsTest
    static void describesTheObjects() {
        SomAgentDescribe.Result all = SomAgentDescribe.run(new List<SomAgentDescribe.Request>{ new SomAgentDescribe.Request() })[0];
        Assert.isNull(all.error, 'error: ' + all.error);
        Assert.isTrue(all.schema.contains('"Account"'));
        Assert.isFalse(all.schema.contains('"Contact"'));

        SomAgentDescribe.Request one = new SomAgentDescribe.Request();
        one.objectName = 'account';
        SomAgentDescribe.Result a = SomAgentDescribe.run(new List<SomAgentDescribe.Request>{ one })[0];
        Assert.isNull(a.error, 'error: ' + a.error);
        Map<String, Object> s = (Map<String, Object>) JSON.deserializeUntyped(a.schema);
        Assert.areEqual('Account', s.get('object'));
        Set<String> names = new Set<String>();
        for (Object f : (List<Object>) s.get('fields')) names.add((String) ((Map<String, Object>) f).get('name'));
        Assert.isTrue(names.contains('Id'));
        Assert.isFalse(names.contains('Name'), 'account names are excluded');
        Assert.isFalse(names.contains('PersonBirthdate'));
        Assert.isFalse(names.contains('Phone'), 'personal fields are left out');
        Assert.isFalse(names.contains('BillingStreet'));
        Assert.isTrue(a.schema.contains('"Cases"'), 'child relationships to Order Management objects');
        Assert.isFalse(a.schema.contains('"Contacts"'));

        SomAgentDescribe.Result cases = SomAgentDescribe.describeOne('Case');
        Assert.isNull(cases.error);
        Assert.isTrue(cases.schema.contains('"CaseNumber"'));
        Assert.isFalse(cases.schema.contains('"Subject"'));
        Assert.isFalse(cases.schema.contains('"Description"'));
        Assert.isNotNull(SomAgentDescribe.describeOne('Contact').error);
    }

    static SomAgentQuery.Request request(String q) {
        SomAgentQuery.Request r = new SomAgentQuery.Request();
        r.query = q;
        return r;
    }
}
