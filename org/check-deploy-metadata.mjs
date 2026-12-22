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
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Only inspect URL-valued metadata and default attributes. Descriptions can keep their setup instructions.
const placeholderUrl = /^\s*https?:\/\/(?:yourdomain|your_my_domain)(?:--[\w-]+)?\./i;
const urlElements = new Set(['url', 'endpointUrl', 'callbackUrl', 'parameterValue']);
const xmlEntities = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>' };
const localName = (name) => name.split(':').at(-1);

function decodeXml(value, invalid) {
  return value.replace(/&(?:#(x[\da-fA-F]+|\d+)|(amp|apos|quot|lt|gt));/g, (_, numeric, named) => {
    if (named) return xmlEntities[named];
    const code = numeric.startsWith('x') ? Number.parseInt(numeric.slice(1), 16) : Number(numeric);
    if (code > 0x10ffff) throw invalid('Invalid XML character reference');
    return String.fromCodePoint(code);
  });
}

function metadataFiles(source) {
  const entry = lstatSync(source);
  if (entry.isDirectory()) return readdirSync(source).flatMap((name) => metadataFiles(path.join(source, name)));
  if (entry.isSymbolicLink()) throw new Error(`Deployment source must not be a symlink: ${source}`);
  return entry.isFile() && source.endsWith('-meta.xml') ? [source] : [];
}

const sections = [
  { start: '<!--', end: '-->', name: 'comment' },
  { start: '<![CDATA[', end: ']]>', name: 'CDATA section', literal: true },
  { start: '<?', end: '?>', name: 'processing instruction' },
];
const tagStart = /<(\/?)([\w:.-]+)/y;
const attributeName = /^[\w:.-]+$/;
const xmlSpace = /[\t\n\r ]/;
const quotes = new Set(['"', "'"]);

function readSection(xml, start, invalid) {
  const section = sections.find((item) => xml.startsWith(item.start, start));
  if (!section) return null;
  const body = start + section.start.length;
  const end = xml.indexOf(section.end, body);
  if (end === -1) throw invalid(`Unclosed metadata ${section.name}`);
  return { cursor: end + section.end.length, text: section.literal ? xml.slice(body, end) : '' };
}

function skipSpace(xml, start) {
  let cursor = start;
  while (cursor < xml.length && xmlSpace.test(xml[cursor])) cursor++;
  return cursor;
}

function readAttribute(xml, start, invalid) {
  const equal = xml.indexOf('=', start);
  if (equal === -1) throw invalid('Malformed metadata tag');
  const name = xml.slice(start, equal).trimEnd();
  if (!attributeName.test(name)) throw invalid('Malformed metadata tag');

  const quoteAt = skipSpace(xml, equal + 1);
  const quote = xml[quoteAt];
  if (!quotes.has(quote)) throw invalid('Malformed metadata tag');
  const end = xml.indexOf(quote, quoteAt + 1);
  if (end === -1) throw invalid('Malformed metadata tag');
  return { name, value: xml.slice(quoteAt + 1, end), cursor: end + 1 };
}

// Consume each attribute once. Only an unquoted delimiter can end the tag.
function readTagTail(xml, start, invalid) {
  let cursor = start;
  let placeholder = false;
  while (cursor < xml.length) {
    const next = skipSpace(xml, cursor);
    if (xml[next] === '>') return { empty: false, cursor: next + 1, placeholder };
    if (xml.startsWith('/>', next)) return { empty: true, cursor: next + 2, placeholder };
    if (next === cursor) throw invalid('Malformed metadata tag');

    const attribute = readAttribute(xml, next, invalid);
    if (attribute.name === 'default' && placeholderUrl.test(decodeXml(attribute.value, invalid))) placeholder = true;
    cursor = attribute.cursor;
  }
  throw invalid('Malformed metadata tag');
}

function readTag(xml, start, invalid) {
  // Salesforce source metadata needs no DTD. Never load or expand declared entities.
  if (xml.startsWith('<!', start)) throw invalid('Unsupported XML declaration');
  tagStart.lastIndex = start;
  const match = tagStart.exec(xml);
  if (!match) throw invalid('Malformed metadata tag');
  const [, closing, name] = match;
  return { name, closing, ...readTagTail(xml, tagStart.lastIndex, invalid) };
}

function checkElement(elements, tag, invalid) {
  if (tag.closing) {
    const element = elements.pop();
    if (element?.name !== tag.name) throw invalid('Mismatched metadata element');
    return !!element.text && placeholderUrl.test(element.text.join(''));
  }
  if (!tag.empty) elements.push({ name: tag.name, text: urlElements.has(localName(tag.name)) ? [] : null });
  return tag.placeholder;
}

// Read markup in order so CDATA stays literal and comments, other text and quoted attributes remain distinct.
function hasPlaceholder(xml, file) {
  const invalid = (reason) => new Error(`${reason} in ${path.relative(process.cwd(), file)}.`);
  const elements = [];
  let unresolved = false;
  let cursor = 0;
  while (cursor < xml.length) {
    const value = elements.at(-1)?.text;
    const start = xml.indexOf('<', cursor);
    if (start === -1) break;
    if (value) value.push(decodeXml(xml.slice(cursor, start), invalid));

    const section = readSection(xml, start, invalid);
    if (section) {
      if (value && section.text) value.push(section.text);
      cursor = section.cursor;
      continue;
    }
    const tag = readTag(xml, start, invalid);
    if (checkElement(elements, tag, invalid)) unresolved = true;
    cursor = tag.cursor;
  }
  if (elements.length) throw invalid('Unclosed metadata element');
  return unresolved;
}

export function checkDeployMetadata(sources) {
  if (!sources.length) throw new Error('Usage: node check-deploy-metadata.mjs <metadata file or source directory> [...]');
  const files = [...new Set(sources.flatMap((source) => metadataFiles(path.resolve(source))))].sort();
  if (!files.length) throw new Error('No Salesforce source metadata found in the deployment paths.');
  const unresolved = files.filter((file) => hasPlaceholder(readFileSync(file, 'utf8'), file));
  if (unresolved.length) {
    const list = unresolved.map((file) => `  ${path.relative(process.cwd(), file)}`).join('\n');
    throw new Error(`Replace the My Domain placeholder before deploying:\n${list}`);
  }
  return files.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const checked = checkDeployMetadata(process.argv.slice(2));
    console.log(`Checked ${checked} Salesforce metadata files for My Domain placeholders.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
