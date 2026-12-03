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
// Static architecture guard: never evaluates application code or fetches dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import { deploymentName, sourcePath } from '../../public/source-layout.js';
import { moduleDependencies } from './module-dependencies.mjs';
export { moduleDependencies } from './module-dependencies.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const OWNERS = ['operations-console', 'service-center', 'shared'];
const ROOTS = ['public', 'node'].flatMap((area) => OWNERS.map((owner) => `app/${area}/${owner}`));
const METADATA = 'app/public/source-layout.js';
// Exact exceptions, rather than granting every future composition file cross-app access.
// Shared browser dependencies are permitted for these browser-safe facades too.
const COMPOSITION = {
  'app/server.mjs': ['app/node/shared/host.mjs', 'app/public/operations-console/data/core.js', 'app/public/composition/om-core.js', 'app/public/service-center/actions/om-actions.js'],
  'app/public/composition/browser.js': ['app/public/composition/om-core.js', 'app/public/service-center/actions/om-actions.js'],
  'app/public/composition/platform.js': ['app/public/composition/om-core.js', 'app/public/service-center/actions/om-actions.js'],
  'app/public/composition/om-core-console.js': ['app/public/operations-console/data/console-reads.js'],
  'app/public/composition/om-core-service.js': ['app/public/operations-console/data/queue-reads.js'],
  'app/public/composition/om-core-facts.js': ['app/public/service-center/data/action-facts.js'],
  'app/public/composition/om-core.js': [
    'app/public/composition/om-core-console.js', 'app/public/composition/om-core-service.js', 'app/public/composition/om-core-facts.js',
    'app/public/operations-console/data/om-core-dashboard.js', 'app/public/operations-console/data/currency-reports.js',
    'app/public/service-center/data/om-core-cs.js',
    'app/public/service-center/data/om-core-find.js', 'app/public/service-center/data/om-core-records.js',
    'app/public/service-center/data/om-core-commerce.js',
  ],
};
const category = (file) => file.match(/^app\/(public|node)\/(operations-console|service-center|shared)\//);

export function dependencyProblem(from, target) {
  const a = category(from), b = category(target);
  const browser = from.startsWith('app/public/');
  if (isBuiltin(target)) return browser ? 'browser code cannot depend on Node built-ins' : null;
  if (Object.hasOwn(COMPOSITION, from)) {
    if (COMPOSITION[from].includes(target) || (b?.[1] === 'public' && b[2] === 'shared')) return null;
    return 'composition may only use its explicitly declared dependencies or shared browser code';
  }
  if (!a) return 'unapproved composition or unowned production source';
  if (a[1] === 'node' && target === METADATA) return null;
  if (b && (!browser || b[1] === 'public') && (b[2] === 'shared' || b[2] === a[2])) return null;
  return a[2] === 'shared' ? 'shared code may only depend on shared code' : 'apps may only depend on their own app or shared code; browser code must be browser-safe';
}

const whitespace = (char) => char !== undefined && /\s/.test(char);
function skipWhitespace(source, at) {
  while (at < source.length && whitespace(source[at])) at++;
  return at;
}
function cssString(source, at, dependency = false) {
  const quote = source[at++], start = at;
  while (at < source.length) {
    if (source[at] === quote) return { value: source.slice(start, at), end: at + 1 };
    if (source[at] === '\\') {
      if (dependency) throw new Error('CSS dependencies must use unescaped literal URLs');
      at += 2;
    } else at++;
  }
  throw new Error('Unclosed CSS string');
}
function cssUrl(source, at) {
  at = skipWhitespace(source, at);
  let value;
  if (source[at] === '"' || source[at] === "'") {
    const quoted = cssString(source, at, true);
    value = quoted.value; at = quoted.end;
  } else {
    const start = at;
    while (at < source.length && !whitespace(source[at]) && source[at] !== ')') {
      if (['\\', '"', "'", '('].includes(source[at])) throw new Error('CSS dependencies must use unescaped literal URLs');
      at++;
    }
    value = source.slice(start, at);
  }
  at = skipWhitespace(source, at);
  if (source[at] !== ')') throw new Error('CSS dependencies must use unescaped literal URLs');
  return { value, end: at + 1 };
}
// Each cursor moves forward, including on malformed input. No unanchored or
// overlapping repetitions retry a long attribute/URL at successive positions.
function cssDependencies(source) {
  const specs = [];
  let at = 0, importing = false;
  while (at < source.length) {
    if (whitespace(source[at])) { at++; continue; }
    if (source.startsWith('/*', at)) {
      const end = source.indexOf('*/', at + 2);
      if (end < 0) throw new Error('Unclosed CSS comment');
      at = end + 2; continue;
    }
    if (source[at] === '"' || source[at] === "'") {
      const quoted = cssString(source, at, importing);
      if (importing) specs.push(quoted.value);
      importing = false; at = quoted.end; continue;
    }
    // Escapes outside strings can conceal keywords as well as paths.
    if (source[at] === '\\') throw new Error('CSS dependency inspection does not support escapes');
    const atRule = source[at] === '@';
    if (atRule || /[a-z_-]/i.test(source[at])) {
      if (atRule) at++;
      const start = at;
      while (at < source.length && /[\w-]/.test(source[at])) at++;
      const word = source.slice(start, at).toLowerCase();
      if (atRule && word === 'import') {
        if (importing) throw new Error('CSS imports must use literal URLs');
        importing = true; continue;
      }
      const open = skipWhitespace(source, at);
      if (!atRule && word === 'url' && source[open] === '(') {
        const url = cssUrl(source, open + 1);
        specs.push(url.value); at = url.end; importing = false; continue;
      }
      if (importing) throw new Error('CSS imports must use literal URLs');
      continue;
    }
    if (importing) throw new Error('CSS imports must use literal URLs');
    at++;
  }
  if (importing) throw new Error('CSS imports must use literal URLs');
  return specs;
}

function attributes(tag) {
  const result = Object.create(null);
  let at = 0;
  while (at < tag.length) {
    at = skipWhitespace(tag, at);
    if (at === tag.length || (tag[at] === '/' && at === tag.length - 1)) break;
    const start = at;
    while (at < tag.length && !whitespace(tag[at]) && !'=<>/\'"'.includes(tag[at])) at++;
    if (at === start) throw new Error('Unsupported HTML attribute syntax');
    const name = tag.slice(start, at).toLowerCase();
    at = skipWhitespace(tag, at);
    let value = '';
    if (tag[at] === '=') {
      at = skipWhitespace(tag, at + 1);
      if (tag[at] === '"' || tag[at] === "'") {
        const end = tag.indexOf(tag[at], at + 1);
        if (end < 0) throw new Error('Unclosed HTML attribute');
        value = tag.slice(at + 1, end); at = end + 1;
      } else {
        const valueStart = at;
        while (at < tag.length && !whitespace(tag[at])) at++;
        value = tag.slice(valueStart, at);
      }
    }
    // HTML uses the first duplicate attribute, not the last.
    if (!Object.hasOwn(result, name)) result[name] = value;
  }
  return result;
}

function attributeDependencies(attrs, add) {
  if (attrs.srcdoc) throw new Error('HTML srcdoc needs explicit dependency inspection');
  if ([attrs.rel, attrs.as].some((value) => value?.includes('&'))) throw new Error('Asset types must not use HTML entities');
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on') || (key === 'href' && /^javascript:/i.test(value))) {
      if (value.includes('&')) throw new Error('Inline JavaScript dependencies must not use HTML entities');
      for (const spec of moduleDependencies(value.replace(/^javascript:/i, ''))) add(spec, 'module');
    }
  }
  if (attrs.style) {
    if (attrs.style.includes('&')) throw new Error('Inline CSS dependencies must not use HTML entities');
    for (const spec of cssDependencies(attrs.style)) add(spec);
  }
}
function htmlDependencies(source) {
  const dependencies = [];
  source = source.replace(/<!--[\s\S]*?-->/g, '');
  const add = (spec, kind = 'asset') => dependencies.push({ spec, kind, legacy: true });
  // Consume raw script/style bodies before inspecting other tags.
  source = source.replace(/<(script|style)\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/\1\s*>/gi, (_, name, tag, body) => {
    const attrs = attributes(tag);
    attributeDependencies(attrs, add);
    if (attrs.type?.includes('&')) throw new Error('Script types must not use HTML entities');
    if (name.toLowerCase() === 'style') {
      for (const spec of cssDependencies(body)) add(spec);
    } else if (attrs.src) add(attrs.src, 'script');
    else if (!attrs.type || /^(module|(?:text|application)\/javascript)$/i.test(attrs.type.trim())) {
      for (const spec of moduleDependencies(body)) add(spec, 'module');
    } else if (/^(importmap|speculationrules)$/i.test(attrs.type)) {
      throw new Error('Import maps and speculation rules need explicit dependency inspection');
    }
    return '';
  });
  for (const match of source.matchAll(/<([a-z][\w:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    const name = match[1].toLowerCase(), attrs = attributes(match[2]);
    if (name === 'base') throw new Error('HTML base URLs need explicit dependency inspection');
    attributeDependencies(attrs, add);
    if (name === 'link' && /(?:^|\s)(?:stylesheet|modulepreload|preload|icon)(?:\s|$)/i.test(attrs.rel || '') && attrs.href) {
      add(attrs.href, /modulepreload/i.test(attrs.rel) || attrs.as === 'script' ? 'script' : 'asset');
    }
    if (['script', 'img', 'source', 'video', 'audio', 'iframe', 'embed', 'input', 'track'].includes(name) && attrs.src) add(attrs.src, name === 'script' ? 'script' : 'asset');
    if (name === 'object' && attrs.data) add(attrs.data);
    if (attrs.poster) add(attrs.poster);
    // A comma in a data URL is part of that URL; require explicit src for such images.
    if (attrs.srcset) {
      if (/data:/i.test(attrs.srcset)) throw new Error('Use src for data images; srcset dependencies must be explicit local URLs');
      for (const candidate of attrs.srcset.split(',')) add(candidate.trim().split(/\s+/)[0]);
    }
  }
  return dependencies;
}

function dependencies(file, source) {
  if (file.endsWith('.html')) return htmlDependencies(source);
  if (file.endsWith('.css')) return cssDependencies(source).map((spec) => ({ spec, kind: 'asset', legacy: true }));
  return moduleDependencies(source).map((spec) => ({ spec, kind: 'module', legacy: false }));
}

function resolveDependency(root, from, { spec, kind, legacy }) {
  if (kind === 'module' && isBuiltin(spec)) return spec;
  if (kind === 'asset' && (!spec || spec.startsWith('#') || /^(?:https?:|data:|\/\/)/i.test(spec))) return null;
  // Only inspect local declarative assets. Remote executable modules are forbidden.
  if (/^[a-z][\w+.-]*:/i.test(spec) || spec.startsWith('//')) return spec;
  if (kind === 'module' && !/^\.{1,2}\//.test(spec)) return spec;
  if (/[\\&]/.test(spec)) throw new Error(`dependency URL needs an unescaped literal path: ${spec}`);
  const base = from.startsWith('app/public/') ? 'app/public/' : '';
  const relative = base ? from.slice(base.length) : from;
  const resolve = (file) => path.posix.normalize(decodeURIComponent(new URL(spec, 'https://boundary.invalid/' + file).pathname.slice(1)));
  let target = spec.startsWith('/') && base ? base + resolve(relative) : resolve(from);
  // HTML uses stable deployment URLs; JS modules on disk use canonical relative paths.
  if (legacy && base && !fs.existsSync(path.join(root, target))) {
    target = base + sourcePath(resolve(deploymentName(relative)));
  }
  return target;
}

export function checkImportBoundaries(root = ROOT) {
  // macOS exposes /var and /tmp through symlinks; permit a symlink to the checkout itself.
  root = fs.realpathSync(root);
  const files = [], failures = [], graph = new Map(), violations = [];
  const walk = (folder) => {
    if (fs.lstatSync(path.join(root, folder)).isSymbolicLink()) {
      failures.push(`${folder}: source symlinks are not allowed`);
      return;
    }
    for (const entry of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
      const file = `${folder}/${entry.name}`;
      if (entry.isSymbolicLink()) failures.push(`${file}: source symlinks are not allowed`);
      else if (entry.isDirectory()) walk(file);
      else if (/\.(?:m?js|html|css)$/.test(file)) files.push(file);
    }
  };
  for (const folder of ROOTS) if (fs.existsSync(path.join(root, folder))) walk(folder);
  if (fs.existsSync(path.join(root, 'app/public/composition'))) walk('app/public/composition');
  if (fs.existsSync(path.join(root, 'app/server.mjs'))) files.push('app/server.mjs');
  if (fs.existsSync(path.join(root, METADATA))) files.push(METADATA);
  if (!files.length) throw new Error('No application sources found to check');
  for (const file of files.sort()) {
    graph.set(file, []);
    if (file.includes('/composition/') && !Object.hasOwn(COMPOSITION, file)) failures.push(`${file}: unapproved composition file`);
    try {
      for (const dependency of dependencies(file, fs.readFileSync(path.join(root, file), 'utf8'))) {
        const target = resolveDependency(root, file, dependency);
        if (target === null) continue;
        if (['module', 'script'].includes(dependency.kind) && !isBuiltin(target) && !/\.(?:mjs|js)$/.test(target)) {
          failures.push(`${file}: unsupported executable dependency ${dependency.spec} -> ${target}; only .js/.mjs sources can be inspected`);
        }
        graph.get(file).push(target);
        const problem = file === METADATA ? 'source-layout metadata must not import runtime code' : dependencyProblem(file, target);
        if (problem) violations.push({ file, target, problem });
        if (target.startsWith('app/')) {
          const absolute = path.join(root, target);
          if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) failures.push(`${file}: missing local dependency ${dependency.spec} -> ${target}`);
          else if (fs.realpathSync(absolute) !== path.resolve(absolute)) failures.push(`${file}: dependency must not resolve through a symlink: ${target}`);
        }
      }
    } catch (error) { failures.push(`${file}: ${error.message}`); }
  }
  // Find one reproducible witness chain from an app entry point to each bad edge.
  const paths = new Map();
  const queue = ['app/public/operations-console/index.html', 'app/public/service-center/index.html', 'app/node/operations-console/server.mjs', 'app/node/service-center/server.mjs', 'app/server.mjs'].filter((file) => graph.has(file));
  for (const file of queue) paths.set(file, [file]);
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i];
    for (const target of graph.get(file) || []) {
      if (!paths.has(target)) { paths.set(target, [...paths.get(file), target]); queue.push(target); }
    }
  }
  for (const { file, target, problem } of violations) {
    failures.push(`forbidden dependency: ${[...(paths.get(file) || [file]), target].join(' -> ')}\n  ${problem}`);
  }
  return { checked: files.length, failures: [...new Set(failures)].sort() };
}

export function main() {
  try {
    const { checked, failures } = checkImportBoundaries(process.argv[2] || ROOT);
    if (failures.length) {
      console.error(`Import boundaries failed:\n${failures.join('\n')}`);
      process.exitCode = 1;
    } else console.log(`Import boundaries checked ${checked} application sources`);
  } catch (error) {
    console.error(`Import boundaries failed: ${error.message}`);
    process.exitCode = 1;
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
