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
// Credentials for one loopback listener. The launch URL is only printed by that listener.
import { randomBytes, timingSafeEqual } from 'node:crypto';

export const localSessionPath = '/_local/open/';
export const localSessionHeader = 'x-om-local-session';
export const localSessionCookieName = (port) => `omcLocalSession-${port}`;
export const isLocalSessionToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

const token = () => randomBytes(32).toString('base64url');
const matches = (value, secret) => isLocalSessionToken(value) && timingSafeEqual(Buffer.from(value), Buffer.from(secret));
const loopbackHosts = new Set(['localhost', '127.0.0.1']);
export const isLocalSessionHost = (host) => loopbackHosts.has(host);
const hostAllowed = (host, port) => {
  const [name, supplied] = (host || '').split(':');
  return loopbackHosts.has(name) && (host === `${name}:${port}` || (port === 80 && supplied === undefined));
};

export function createLocalSession() {
  const bootstrap = token();
  const cookieSecret = token();
  // Cookies are shared by ports, even with a distinct name. Pair the cookie with proof stored at this origin.
  const originProof = token();
  const launchUrl = (port) => `http://localhost:${port}${localSessionPath}${bootstrap}`;

  function open(req, res, url) {
    if (!url.pathname.startsWith(localSessionPath)) return false;
    const port = req.socket.localPort;
    const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
    if (req.method !== 'GET' || !hostAllowed(req.headers.host, port) || !matches(url.pathname.slice(localSessionPath.length), bootstrap)) {
      res.writeHead(404, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return true;
    }
    headers['Set-Cookie'] = `${localSessionCookieName(port)}=${cookieSecret}; Path=/api/; HttpOnly; SameSite=Strict`;
    if (req.headers.accept === 'application/json') {
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ originProof }));
      return true;
    }
    const nonce = randomBytes(18).toString('base64');
    res.writeHead(200, {
      ...headers, 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
    });
    res.end(`<!doctype html><meta charset="utf-8"><title>Opening local session</title>
<script nonce="${nonce}">localStorage.setItem('omc.localSession', ${JSON.stringify(originProof)}); location.replace('/');</script>
<p>Opening the local console. JavaScript and site storage must be enabled.</p>`);
    return true;
  }

  function apiDenial(req, url) {
    if (!url.pathname.startsWith('/api/')) return null;
    const port = req.socket.localPort;
    if (!hostAllowed(req.headers.host, port)) return [403, 'Unknown host refused'];
    const { origin, 'sec-fetch-site': site } = req.headers;
    const mutating = req.method !== 'GET';
    if ((site && site !== 'same-origin') || (mutating && origin && origin !== url.origin)) return [403, 'Cross-origin request refused'];

    const prefix = `${localSessionCookieName(port)}=`;
    const cookie = req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix))?.slice(prefix.length);
    if (!matches(cookie, cookieSecret) || !matches(req.headers[localSessionHeader], originProof)) {
      return [401, 'Open the local session URL printed by the server.'];
    }
    if (mutating && !origin) return [403, 'The local API requires the request origin'];
    if (mutating && !/^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] || '')) return [415, 'Send the request as JSON'];
    return null;
  }

  return { launchUrl, open, apiDenial };
}
