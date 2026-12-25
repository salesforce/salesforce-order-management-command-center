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

// Parse the read forms the agent uses. Unrecognized syntax is refused before any query runs.
public with sharing class SomAgentQuerySyntax {
    static final Pattern TOKEN_PATTERN = Pattern.compile(
        '(?i)\\s+|\'\'|[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2}))?'
        + '|-?[0-9]+(?:\\.[0-9]+)?|[a-z_][a-z0-9_]*(?:\\.[a-z_][a-z0-9_]*)*|!=|<=|>=|<>|[=<>(),:]'
    );
    static final Pattern IDENTIFIER = Pattern.compile('[a-z_][a-z0-9_]*');
    static final Pattern NATURAL = Pattern.compile('[0-9]+');
    static final Pattern NUMBER_OR_DATE = Pattern.compile('-?[0-9].*');
    static final Set<String> COMPARATORS = new Set<String>{ '=', '!=', '<', '>', '<=', '>=', '<>', 'like' };
    static final Set<String> SET_COMPARATORS = new Set<String>{ 'in', 'includes', 'excludes' };
    static final Set<String> FUNCTIONS = new Set<String>{
        'count', 'count_distinct', 'sum', 'avg', 'min', 'max', 'day_only', 'day_in_month', 'day_in_week', 'day_in_year',
        'calendar_month', 'calendar_quarter', 'calendar_year', 'fiscal_month', 'fiscal_quarter', 'fiscal_year',
        'week_in_month', 'week_in_year', 'converttimezone'
    };
    static final Set<String> LITERALS = new Set<String>{
        'true', 'false', 'null', 'yesterday', 'today', 'tomorrow', 'last_week', 'this_week', 'next_week',
        'last_month', 'this_month', 'next_month', 'last_quarter', 'this_quarter', 'next_quarter', 'last_year', 'this_year',
        'next_year', 'last_90_days', 'next_90_days'
    };
    static final Pattern RELATIVE_DATE = Pattern.compile(
        '(?:last_n|next_n|n)_(?:days|weeks|months|quarters|years)(?:_ago)?'
    );
    static final Integer MAX_NESTING = 12;

    List<String> tokens;
    Map<String, String> objects = SomAgentQuery.canonical();
    Integer cursor = 0;

    SomAgentQuerySyntax(List<String> tokens) {
        this.tokens = tokens;
    }

    public static void validate(String bare) {
        SomAgentQuerySyntax parser = new SomAgentQuerySyntax(tokenize(bare));
        parser.readSelect(null, 0);
        if (parser.peek() != '') throw unsupported();
    }

    static List<String> tokenize(String bare) {
        List<String> found = new List<String>();
        Matcher m = TOKEN_PATTERN.matcher(bare);
        Integer scanned = 0;
        while (m.find()) {
            if (scanned != m.start()) throw unsupported();
            scanned = m.end();
            if (!String.isBlank(m.group())) found.add(m.group().toLowerCase());
        }
        if (scanned != bare.length()) throw unsupported();
        return found;
    }

    void readSelect(String parent, Integer depth) {
        checkDepth(depth);
        expect('select');
        Integer output = cursor, fromIndex = findFrom();
        cursor = fromIndex + 1;
        String objectToken = identifier();
        String objectName = parent == null ? objects.get(objectToken) : SomAgentQuery.childObject(parent, objectToken);
        if (objectName == null) {
            throw SomAgentQuery.deniedQuery('Describe Object lists the approved objects and child relationships.',
                parent == null ? objectToken : parent, parent == null ? null : objectToken, parent == null ? 'object' : 'child_relationship');
        }
        Integer clauses = cursor;
        cursor = output;
        readOutput(objectName, fromIndex, depth);
        cursor = clauses;
        readClauses(objectName, depth);
    }

    Integer findFrom() {
        Integer nested = 0;
        for (Integer i = cursor; i < tokens.size(); i++) {
            String word = tokens[i];
            if (word == 'from' && nested == 0) return i;
            if (word == '(') nested++;
            if (word == ')') nested--;
            if (nested < 0 || nested > MAX_NESTING) break;
        }
        throw unsupported();
    }

    void readOutput(String objectName, Integer fromIndex, Integer depth) {
        do {
            if (accept('(')) {
                readSelect(objectName, depth + 1);
                expect(')');
            } else {
                readExpression(objectName, depth);
                if (accept('as') || (cursor < fromIndex && peek() != ',')) identifier();
            }
        } while (accept(','));
        if (cursor != fromIndex) throw unsupported();
    }

    void readClauses(String objectName, Integer depth) {
        if (accept('where')) readConditions(objectName, depth);
        if (accept('group')) readGrouping(objectName, depth);
        if (accept('order')) readOrdering(objectName, depth);
        if (accept('limit')) natural();
        if (accept('offset')) natural();
        if (peek() != '' && peek() != ')') throw unsupported();
    }

    void readGrouping(String objectName, Integer depth) {
        expect('by');
        Boolean subtotal = accept('rollup') || accept('cube');
        if (subtotal) expect('(');
        readExpressionList(objectName, depth);
        if (subtotal) expect(')');
        if (accept('having')) readConditions(objectName, depth);
    }

    void readOrdering(String objectName, Integer depth) {
        expect('by');
        do {
            readExpression(objectName, depth);
            if (!accept('asc')) accept('desc');
            if (accept('nulls') && !accept('first')) expect('last');
        } while (accept(','));
    }

    void readExpressionList(String objectName, Integer depth) {
        do { readExpression(objectName, depth); } while (accept(','));
    }

    void readExpression(String objectName, Integer depth) {
        checkDepth(depth);
        String word = next();
        if (!accept('(')) {
            SomAgentQuery.checkField(objectName, word);
            return;
        }
        if (!FUNCTIONS.contains(word)) throw unsupported();
        if (word == 'count' && accept(')')) return;
        readExpression(objectName, depth + 1);
        expect(')');
    }

    void readConditions(String objectName, Integer depth) {
        checkDepth(depth);
        do {
            accept('not');
            if (accept('(')) {
                readConditions(objectName, depth + 1);
                expect(')');
            } else {
                readPredicate(objectName, depth);
            }
        } while (accept('and') || accept('or'));
    }

    void readPredicate(String objectName, Integer depth) {
        readExpression(objectName, depth);
        String op = next();
        if (COMPARATORS.contains(op)) {
            literal();
            return;
        }
        if (op == 'not') {
            expect('in');
        } else if (!SET_COMPARATORS.contains(op)) {
            throw unsupported();
        }
        expect('(');
        if (peek() == 'select' && (op == 'in' || op == 'not')) {
            readSelect(null, depth + 1);
        } else {
            do { literal(); } while (accept(','));
        }
        expect(')');
    }

    void literal() {
        String word = next();
        if (word == '\'\''
            || LITERALS.contains(word)
            || NUMBER_OR_DATE.matcher(word).matches()) return;
        if (!RELATIVE_DATE.matcher(word).matches()) throw unsupported();
        expect(':');
        natural();
    }

    String identifier() {
        String word = next();
        if (!IDENTIFIER.matcher(word).matches()) throw unsupported();
        return word;
    }

    void natural() {
        if (!NATURAL.matcher(next()).matches()) throw unsupported();
    }

    void expect(String word) {
        if (!accept(word)) throw unsupported();
    }

    Boolean accept(String word) {
        if (peek() != word) return false;
        cursor++;
        return true;
    }

    String peek() {
        return cursor < tokens.size() ? tokens[cursor] : '';
    }

    String next() {
        String word = peek();
        if (word == '') throw unsupported();
        cursor++;
        return word;
    }

    static void checkDepth(Integer depth) {
        if (depth > MAX_NESTING) throw unsupported();
    }

    static IllegalArgumentException unsupported() {
        return new IllegalArgumentException('Use a SELECT with approved fields, simple filters and supported grouping or sorting.');
    }
}
