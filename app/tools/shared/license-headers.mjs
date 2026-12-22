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
// The Apache-2.0 header that OSPO's oss-template (how_to_license.md) asks for on every Salesforce-authored file that takes
// comments. It checks the files a release carries: tracked files that .gitattributes doesn't mark export-ignore.
// Usage: node app/tools/license-headers.mjs [--write]   (lists files without the header and exits 1; --write adds it)
import fs from 'node:fs';
import { APP_URL } from '../../public/source-layout.js';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', APP_URL));

export const LICENSE_LINES = [
  'Copyright (c) 2026, Salesforce, Inc.',
  'SPDX-License-Identifier: Apache-2.0',
  '',
  'Licensed under the Apache License, Version 2.0 (the "License");',
  'you may not use this file except in compliance with the License.',
  'You may obtain a copy of the License at',
  '',
  '    http://www.apache.org/licenses/LICENSE-2.0',
  '',
  'Unless required by applicable law or agreed to in writing, software',
  'distributed under the License is distributed on an "AS IS" BASIS,',
  'WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.',
  'See the License for the specific language governing permissions and',
  'limitations under the License.',
];

// Generated or third-party files keep their own notice: geo.js is built from world-atlas data (see NOTICE) by build-geo.mjs.
const SKIP = new Set(['app/public/operations-console/geo.js', 'app/public/operations-console/world.js']);

const block = () => ['/*', ...LICENSE_LINES.map((l) => (l ? ` * ${l}` : ' *')), ' */'].join('\n');
const hashes = () => LICENSE_LINES.map((l) => (l ? `# ${l}` : '#')).join('\n');
const markup = () => ['<!--', ...LICENSE_LINES.map((l) => (l ? `  ${l}` : '')), '-->'].join('\n');

// The comment style for a file, or null when it takes no header (JSON, Markdown, data files).
export function styleFor(file) {
  const base = path.basename(file);
  if (base === '.gitignore') return 'hash';
  if (/\.(m?js|css|cls)$/.test(base)) return 'block';
  if (/\.(ya?ml|py)$/.test(base)) return 'hash';
  if (/\.html$/.test(base)) return /(^|\/)lwc\//.test(file) ? 'lwc' : 'html';
  if (file.startsWith('org/') && base.endsWith('-meta.xml')) return 'metadata-xml';
  if (/\.xml$/.test(base) || /^<\?xml/.test(readHead(file))) return 'xml';
  return null;
}

function readHead(file) {
  try { return fs.readFileSync(path.join(ROOT, file), 'utf8').slice(0, 6); } catch { return ''; }
}

const LICENSE_HEADER = /SPDX-License-Identifier: Apache-2\.0/;
const hasLeadingHeader = (text) => LICENSE_HEADER.test(text.slice(0, 1500));

function skipXmlPreamble(text) {
  let root = text.trimStart();
  while (root.startsWith('<?') || root.startsWith('<!--')) {
    const marker = root.startsWith('<?') ? '?>' : '-->';
    const end = root.indexOf(marker);
    if (end === -1) throw new Error('Salesforce metadata XML has an unterminated preamble');
    root = root.slice(end + marker.length).trimStart();
  }
  return root;
}

function openingTagEnd(text, start) {
  for (let at = start; at < text.length; at += 1) {
    const char = text[at];
    if (char === '>') return at;
    if (char === '<') break;
    if (char === '"' || char === "'") {
      at = text.indexOf(char, at + 1);
      if (at === -1) break;
    }
  }
  throw new Error('Salesforce metadata XML has an unterminated opening root tag');
}

function metadataOpeningTag(text) {
  const root = skipXmlPreamble(text);
  const match = /^<([A-Za-z_][\w:.-]*)/.exec(root);
  if (!match) throw new Error('Salesforce metadata XML is missing an opening root tag');

  const [, name] = match;
  const end = openingTagEnd(root, match[0].length);
  return { name, offset: text.length - root.length + end + 1 };
}

function hasRootHeader(remaining) {
  const firstChild = remaining.trimStart();
  if (!firstChild.startsWith('<!--')) return false;
  const end = firstChild.indexOf('-->');
  return end !== -1 && LICENSE_HEADER.test(firstChild.slice(4, end));
}

export function hasHeader(text, style) {
  if (hasLeadingHeader(text)) return true;
  return style === 'metadata-xml' && hasRootHeader(text.slice(metadataOpeningTag(text).offset));
}

// A comment before the root can prevent Salesforce CLI from resolving decomposed metadata.
function addMetadataHeader(text) {
  const { name, offset } = metadataOpeningTag(text);
  const opening = text.slice(0, offset);
  const remaining = text.slice(offset);
  if (hasRootHeader(remaining)) return text;

  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const header = markup().replace(/^/gm, '    ').replaceAll('\n', newline);
  if (opening.endsWith('/>')) {
    return `${opening.slice(0, -2).trimEnd()}>${newline}${header}${newline}</${name}>${remaining}`;
  }
  const separator = remaining.startsWith(newline) ? '' : newline;
  return `${opening}${newline}${header}${separator}${remaining}`;
}

// The text with the header added in the place its format allows. Salesforce metadata and LWC templates keep it inside the root.
export function addHeader(text, style) {
  if (hasLeadingHeader(text)) return text;
  const after = (re, header) => {
    const m = text.match(re);
    return m ? `${text.slice(0, m[0].length)}${header}\n${text.slice(m[0].length)}` : `${header}\n${text}`;
  };
  switch (style) {
    case 'block': return after(/^#![^\n]*\n/, block());
    case 'hash': return after(/^#![^\n]*\n/, hashes());
    case 'xml': return after(/^<\?xml[^>]*\?>\n/, markup());
    case 'html': return after(/^<!doctype[^>]*>\n/i, markup());
    case 'metadata-xml': return addMetadataHeader(text);
    case 'lwc': return after(/^<template>\n/, markup().replace(/^/gm, '    '));
    default: throw new Error(`no header style "${style}"`);
  }
}

// Files a release carries (git archive leaves out export-ignore ones) that take a header.
export function releaseFiles() {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  // A directory's export-ignore (`app/tools/h360/`) matches the directory only, asked for with its trailing slash, and
  // git archive then leaves out everything under it.
  const dirs = new Set();
  for (const f of files) for (let d = path.posix.dirname(f); d !== '.'; d = path.posix.dirname(d)) dirs.add(`${d}/`);
  const attrs = execFileSync('git', ['check-attr', '-z', '--stdin', 'export-ignore'], { cwd: ROOT, input: [...files, ...dirs].join('\0'), encoding: 'utf8' }).split('\0');
  const ignored = new Set();
  for (let i = 0; i + 2 < attrs.length; i += 3) if (attrs[i + 2] === 'set') ignored.add(attrs[i]);
  const shipped = (f) => !ignored.has(f) && ![...ignored].some((d) => d.endsWith('/') && f.startsWith(d));
  return files.filter((f) => shipped(f) && !SKIP.has(f) && fs.existsSync(path.join(ROOT, f)) && styleFor(f));
}

export const missingHeaders = () => releaseFiles().filter((f) =>
  !hasHeader(fs.readFileSync(path.join(ROOT, f), 'utf8'), styleFor(f)));

export function main() {
  const missing = missingHeaders();
  if (process.argv.includes('--write')) {
    for (const f of missing) {
      const p = path.join(ROOT, f);
      fs.writeFileSync(p, addHeader(fs.readFileSync(p, 'utf8'), styleFor(f)));
    }
    console.log(`license-headers: added the header to ${missing.length} file(s)`);
  } else if (missing.length) {
    console.error(`license-headers: ${missing.length} file(s) without the Apache-2.0 header (run with --write):\n${missing.join('\n')}`);
    process.exit(1);
  } else console.log('license-headers: every release file has the header');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
