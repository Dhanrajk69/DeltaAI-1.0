import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  PUBLIC_GET_ROUTES,
  PUBLIC_POST_ROUTES,
  isPublicApiRoute,
} from '../src/server/security.ts';

const BASE_URL = process.env.DELTAAI_TEST_BASE_URL || 'http://127.0.0.1:3000';
const DATA_DIR = process.env.DELTAAI_DATA_DIR || path.join(os.homedir(), '.deltaai-data');

interface DiscoveredRoute {
  method: string;
  routePath: string;
  samplePath: string;
  source: string;
}

function discoverAllApiRoutes(): DiscoveredRoute[] {
  const files = ['server.ts'];
  const serverDir = path.join(process.cwd(), 'src', 'server');
  if (fs.existsSync(serverDir)) {
    for (const entry of fs.readdirSync(serverDir)) {
      if (entry.endsWith('.ts')) {
        files.push(path.join('src', 'server', entry));
      }
    }
  }

  const seen = new Set<string>();
  const discovered: DiscoveredRoute[] = [];
  const routeRegex = /\bapp\.(get|post|put|patch|delete)\(\s*([`'"])(\/(?:api|v2)\/[^`'"]+)\2/g;

  for (const rel of files) {
    const content = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
    let match: RegExpExecArray | null;
    while ((match = routeRegex.exec(content)) !== null) {
      const method = match[1].toUpperCase();
      const routePath = match[3];
      const key = `${method} ${routePath}`;
      if (seen.has(key)) continue;
      seen.add(key);

      // Replace Express path params (:id, :symbol, etc.) with safe dummy test values
      const samplePath = routePath
        .replace(/:([A-Za-z0-9_]+)\??/g, 'phase1_1_test_$1')
        .replace(/\*/g, 'test');

      discovered.push({ method, routePath, samplePath, source: rel });
    }
  }

  return discovered;
}

function hashFileIfExists(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function walkFrontendFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full.includes(path.join('src', 'server'))) continue;
      walkFrontendFiles(full, out);
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

async function rawReq(
  method: string,
  routePath: string,
  opts?: { headers?: Record<string, string>; body?: any; signal?: AbortSignal }
) {
  const res = await fetch(`${BASE_URL}${routePath}`, {
    method,
    headers: {
      ...(opts?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(opts?.headers || {}),
    },
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: opts?.signal,
  });
  return res;
}

test('Phase 1.1 — EVERY non-public Express route across server.ts and src/server/* rejects unauthenticated & spoofed callers with 401 and ZERO side effects', async () => {
  const routes = discoverAllApiRoutes();
  assert.ok(routes.length >= 150, `Expected >= 150 API routes discovered, got ${routes.length}`);

  const protectedFiles = [
    path.join(DATA_DIR, 'config.json'),
    path.join(DATA_DIR, 'credentials.json'),
    path.join(DATA_DIR, 'notifications-config.json'),
    path.join(DATA_DIR, 'control-state.json'),
    path.join(DATA_DIR, 'paper_daily_guard.json'),
    path.join(DATA_DIR, 'micro_chop_state.json'),
  ];
  const beforeHashes = new Map<string, string | null>();
  for (const fp of protectedFiles) {
    beforeHashes.set(fp, hashFileIfExists(fp));
  }

  let testedProtected = 0;
  let skippedPublic = 0;
  const failures: string[] = [];

  for (const route of routes) {
    if (isPublicApiRoute(route.method, route.samplePath)) {
      skippedPublic++;
      continue;
    }

    testedProtected++;
    const hasBody = route.method === 'POST' || route.method === 'PUT' || route.method === 'PATCH';
    const spoofedHeaders = {
      'x-admin-email': 'dhanrajk69@gmail.com',
      'x-delta-live-unlocked': 'true',
      Authorization: 'Bearer mock-admin-firebase-id-token-dhanrajk69-verified',
    };

    const res = await rawReq(route.method, route.samplePath, {
      headers: spoofedHeaders,
      body: hasBody ? { unlocked: true, confirmed: true, mode: 'PAPER', enabled: false } : undefined,
    });

    if (res.status !== 401) {
      failures.push(`${route.method} ${route.routePath} (${route.source}) -> HTTP ${res.status}`);
    }
  }

  assert.equal(
    failures.length,
    0,
    `Unauthenticated/spoofed requests were not rejected with 401 on:\n${failures.join('\n')}`
  );
  assert.ok(testedProtected >= 140, `Expected >= 140 protected routes tested, got ${testedProtected}`);
  assert.ok(skippedPublic >= 10, `Expected >= 10 public routes preserved, got ${skippedPublic}`);

  // Confirm ZERO disk side effects on sensitive state files
  for (const fp of protectedFiles) {
    assert.equal(
      hashFileIfExists(fp),
      beforeHashes.get(fp),
      `Rejected unauthenticated requests modified ${path.basename(fp)}!`
    );
  }
});

test('Phase 1.1 — SSE streams enforce Bearer header auth (reject unauthenticated & ?token=), public endpoints remain reachable, and authenticated read-only workflows succeed', async () => {
  const localFile = path.join(DATA_DIR, 'local-session.json');
  const localToken = JSON.parse(fs.readFileSync(localFile, 'utf8')).token;

  const bootRes = await rawReq('POST', '/api/auth/local-session', {
    headers: { 'x-delta-local-token': localToken },
  });
  assert.equal(bootRes.status, 200);
  const bootJson: any = await bootRes.json();
  const sessionToken = String(bootJson?.token || '');
  assert.equal(sessionToken.split('.').length, 3);

  try {
    // 1. SSE streams reject unauthenticated & query-string token
    for (const ssePath of ['/api/control-state/stream', '/api/notifications/stream']) {
      const noAuth = await rawReq('GET', ssePath);
      assert.equal(noAuth.status, 401, `Expected 401 for unauthenticated SSE ${ssePath}`);

      const queryTok = await rawReq('GET', `${ssePath}?token=${encodeURIComponent(sessionToken)}`);
      assert.equal(queryTok.status, 401, `Expected 401 for query-token SSE ${ssePath}`);

      const ac = new AbortController();
      const authedSse = await rawReq('GET', ssePath, {
        headers: { Authorization: `Bearer ${sessionToken}`, Accept: 'text/event-stream' },
        signal: ac.signal,
      });
      assert.equal(authedSse.status, 200, `Expected 200 for authenticated SSE ${ssePath}`);
      assert.match(String(authedSse.headers.get('content-type') || ''), /text\/event-stream/i);
      ac.abort();
      await authedSse.body?.cancel().catch(() => {});
    }

    // 2. Authenticated read-only workflows succeed without leaking raw secrets
    const authedReads = [
      '/api/auth/session',
      '/api/delta/auth-status',
      '/api/delta/server-config',
      '/api/control-state',
      '/api/settings',
      '/api/notifications',
      '/api/paper/daily-guard',
    ];
    for (const p of authedReads) {
      const res = await rawReq('GET', p, {
        headers: { Authorization: `Bearer ${sessionToken}` },
      });
      assert.equal(res.status, 200, `Expected 200 for authenticated GET ${p}, got ${res.status}`);
      const text = await res.text();
      // Ensure raw credentials are never returned by server-config / settings / auth-status
      if (p === '/api/delta/server-config' || p === '/api/delta/auth-status') {
        const cfgFile = path.join(DATA_DIR, 'config.json');
        if (fs.existsSync(cfgFile)) {
          const diskCfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
          if (typeof diskCfg.apiSecret === 'string' && diskCfg.apiSecret.length >= 12) {
            assert.equal(text.includes(diskCfg.apiSecret), false, `${p} leaked raw apiSecret!`);
          }
          if (typeof diskCfg.apiKey === 'string' && diskCfg.apiKey.length >= 12) {
            assert.equal(text.includes(diskCfg.apiKey), false, `${p} leaked raw apiKey!`);
          }
        }
      }
    }

    // 3. Authenticated /api/delta/auth-status confirms authenticated=true
    const authStatusAuthed = await rawReq('GET', '/api/delta/auth-status', {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    const authStatusJson: any = await authStatusAuthed.json();
    assert.equal(authStatusJson?.authenticated, true);

    // 4. Live-gate bypass attempts with valid session token fail closed (403)
    const headerOnlyLive = await rawReq('POST', '/api/delta/live-gate', {
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        'x-delta-live-unlocked': 'true',
      },
      body: { unlocked: true },
    });
    assert.equal(headerOnlyLive.status, 403);

    // 5. Public market-data endpoints remain reachable without auth
    for (const pubPath of ['/api/delta/status', '/api/delta/auth-status', '/api/delta/markets', '/api/delta/products']) {
      const res = await rawReq('GET', pubPath);
      assert.equal(res.status, 200, `Expected public GET ${pubPath} to return 200, got ${res.status}`);
    }
  } finally {
    await rawReq('POST', '/api/auth/logout', {
      headers: { Authorization: `Bearer ${sessionToken}` },
    }).catch(() => {});
  }
});

test('Phase 1.1 — Frontend static audit confirms zero fetch monkey-patching, zero EventSource on /api/*, zero spoofed headers, and zero plain fetch() calls to protected routes', () => {
  const srcDir = path.join(process.cwd(), 'src');
  const files = walkFrontendFiles(srcDir);
  const violations: string[] = [];

  for (const full of files) {
    const rel = path.relative(process.cwd(), full);
    const content = fs.readFileSync(full, 'utf8');
    const lines = content.split('\n');

    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;

      // 1. No global window.fetch monkey-patching
      if (/window\.fetch\s*=/.test(line) || /globalThis\.fetch\s*=/.test(line)) {
        violations.push(`${rel}:${idx + 1} restores fetch monkey-patching`);
      }

      // 2. No legacy bypass tokens or spoofed header literals
      if (/mock-admin-firebase-id-token|admin-local-session-/.test(line)) {
        violations.push(`${rel}:${idx + 1} contains legacy bypass token literal`);
      }
      if (/['"]x-admin-email['"]\s*:/.test(line) || /['"]x-delta-live-unlocked['"]\s*:/.test(line)) {
        violations.push(`${rel}:${idx + 1} sends forbidden spoofed header`);
      }

      // 3. No EventSource against protected /api/* streams
      if (/new\s+EventSource\(\s*['"`]\/api\//.test(line)) {
        violations.push(`${rel}:${idx + 1} uses unauthenticated EventSource on /api/*`);
      }

      // 4. Plain fetch() calls targeting non-public /api/* or /v2/* endpoints (excluding firebaseClient.ts)
      if (rel !== 'src/services/firebaseClient.ts' && /(?<![.\w])fetch\(/.test(line) && !/\bauthFetch\(/.test(line)) {
        const win = lines.slice(idx, Math.min(lines.length, idx + 6)).join(' ');
        const m = win.match(/fetch\(\s*([`'"])(\/(?:api|v2)\/[^`'"]+)\1/);
        if (m) {
          const url = m[2];
          const isMutating = /method\s*:\s*['"](POST|PUT|PATCH|DELETE)['"]/i.test(win);
          const method = isMutating ? 'POST' : 'GET';
          const pathname = url.split('?')[0];
          const isPublic =
            (method === 'GET' && PUBLIC_GET_ROUTES.has(pathname)) ||
            (method === 'POST' && PUBLIC_POST_ROUTES.has(pathname));
          if (!isPublic) {
            violations.push(`${rel}:${idx + 1} plain fetch() to protected ${method} ${pathname}`);
          }
        }
      }
    });
  }

  assert.equal(
    violations.length,
    0,
    `Frontend auth integration audit failed:\n${violations.join('\n')}`
  );
});

test('Phase 1.1 — authFetch runtime contract: attaches Bearer token, strips spoofed headers, emits auth-expired on 401, and clears session', async () => {
  // Stub minimal browser globals before importing firebaseClient
  const dispatched: Array<{ type: string; detail?: any }> = [];
  const origWindow = (globalThis as any).window;
  const origCustomEvent = (globalThis as any).CustomEvent;
  const origFetch = globalThis.fetch;

  let lastHeaders: Headers | null = null;
  let mockStatus = 200;

  (globalThis as any).CustomEvent = class MockCustomEvent {
    type: string;
    detail: any;
    constructor(type: string, init?: { detail?: any }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  (globalThis as any).window = {
    dispatchEvent(ev: any) {
      dispatched.push({ type: ev.type, detail: ev.detail });
      return true;
    },
  };

  const mockFetch = async (_input: any, init?: RequestInit) => {
    lastHeaders = new Headers(init?.headers || {});
    return new Response(JSON.stringify({ ok: mockStatus === 200 }), {
      status: mockStatus,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  globalThis.fetch = mockFetch as typeof fetch;

  try {
    const fb = await import('../src/services/firebaseClient.ts');

    // Verify importing firebaseClient did NOT monkey-patch globalThis.fetch
    assert.equal(globalThis.fetch, mockFetch, 'Importing firebaseClient must not monkey-patch fetch');

    // 1. Signed-out request attaches NO Authorization header and strips spoofed headers
    fb.setActiveSessionToken(null);
    await fb.authFetch('/api/delta/server-config', {
      headers: {
        'x-admin-email': 'dhanrajk69@gmail.com',
        'x-delta-live-unlocked': 'true',
      },
    });
    assert.equal(lastHeaders!.get('Authorization'), null);
    assert.equal(lastHeaders!.get('x-admin-email'), null);
    assert.equal(lastHeaders!.get('x-delta-live-unlocked'), null);

    // 2. Active session token attaches Bearer header and strips spoofed headers
    fb.setActiveSessionToken('unit-test-session.12345.abcdef');
    await fb.authFetch('/api/control-state', {
      headers: {
        'x-admin-email': 'attacker@example.com',
        'x-delta-live-unlocked': 'true',
      },
    });
    assert.equal(lastHeaders!.get('Authorization'), 'Bearer unit-test-session.12345.abcdef');
    assert.equal(lastHeaders!.get('x-admin-email'), null);
    assert.equal(lastHeaders!.get('x-delta-live-unlocked'), null);

    // 3. HTTP 401 clears in-memory session token and dispatches deltaai:auth-expired
    mockStatus = 401;
    const expiredRes = await fb.authFetch('/api/settings');
    assert.equal(expiredRes.status, 401);
    assert.equal(fb.getActiveSessionToken(), null);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].type, 'deltaai:auth-expired');
    assert.equal(dispatched[0].detail?.status, 401);
  } finally {
    globalThis.fetch = origFetch;
    if (origWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = origWindow;
    if (origCustomEvent === undefined) delete (globalThis as any).CustomEvent;
    else (globalThis as any).CustomEvent = origCustomEvent;
  }
});
