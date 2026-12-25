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
// Bound cleanup before parsing, with room for the longest saved field (a 32,000-character case description).
const TEXT_SCAN_LIMIT = 64_000;
const MARKDOWN_LABEL = /\[([^[\]]{0,300})\]\(/g;
const TEXT_TOKEN = /[^\s<>"'()[\]{}]+/gu;
// Include URI forms without an authority, such as mailto, tel and sms, without treating field labels as schemes.
const EXPLICIT_LINK = /(^|[^\w:/])(?:(?:[a-z][a-z\d+.-]{0,31}:)?\/\/|www\.|(?:https?|ftp|file|mailto|tel|sms|sip|sips|geo|news|magnet|urn):)[^\s<>"'()[\]{}]+/giu;
const BARE_HOST = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+(?:[a-z]{2,63}|xn--[a-z\d-]{2,59})$/iu;
const LEADING_PUNCTUATION = /^[.,;!?=]+/u;
const TRAILING_PUNCTUATION = /[.,;!?]/u;

function scanPrefix(value) {
  let end = Math.min(value.length, TEXT_SCAN_LIMIT);
  if (end === value.length) return value;
  // Drop a partial token at the cutoff, since it might be the start of a link.
  while (end > 0 && !/\s/u.test(value[end])) end--;
  return value.slice(0, end);
}

function omitLineLinks(line) {
  const pieces = [];
  let end = 0;
  for (const match of line.matchAll(MARKDOWN_LABEL)) {
    if (match.index < end) continue;
    const close = line.indexOf(')', match.index + match[0].length);
    if (close === -1) break; // No subsequent label on this line can have a closing parenthesis either.
    pieces.push(line.slice(end, match.index), match[1]);
    end = close + 1;
  }
  if (!end) return line;
  pieces.push(line.slice(end));
  return pieces.join('');
}

function trailingPunctuationStart(value, start) {
  let end = value.length;
  while (end > start && TRAILING_PUNCTUATION.test(value[end - 1])) end--;
  return end;
}

function omitBareLink(token) {
  const start = token.match(LEADING_PUNCTUATION)?.[0].length ?? 0;
  const end = trailingPunctuationStart(token, start);
  const address = token.slice(start, end);
  const authority = address.split(/[/?#]/u, 1)[0];
  const host = authority.replace(/:\d{1,5}$/u, '');
  if (BARE_HOST.test(host)) return token.slice(0, start) + token.slice(end);
  return token;
}

// Keep Markdown labels and ordinary prose, omitting explicit URLs and bare DNS hosts with optional paths.
export function cleanAgentText(value, max) {
  if (typeof value !== 'string') return '';
  const text = scanPrefix(value).split(/([\r\n])/u).map(omitLineLinks).join('');
  return text
    .replace(EXPLICIT_LINK, (link, prefix) => prefix + link.slice(trailingPunctuationStart(link, prefix.length)))
    .replace(TEXT_TOKEN, omitBareLink)
    .trim().slice(0, max);
}
