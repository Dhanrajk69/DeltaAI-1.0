import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  SessionTokenManager,
  evaluateLiveTradingGate,
  enforceExecutionBoundary,
  setRuntimeLiveTradingGate,
  isPublicApiRoute,
  normalizeRequestPathname,
  isAuthorizedAdminEmail,
  ensureProtectedDir,
  writeProtectedJsonAtomic,
  loadOrCreateLocalSessionToken,
  timingSafeTokenEqual,
  redactSecrets,
} from '../src/server/security.ts';

const BASE_URL = process.env.DELTAAI_TEST_BASE_URL || 'http://127.0.0.1:3000';
const DATA_DIR = process.env.DELTAAI_DATA_DIR || path.join(os.homedir(), '.deltaai-data');

async function req(method: string, routePath: string, opts?: { headers?: Record<string, string>; body?: any }) {
  const res = await fetch(`${BASE_URL}${routePath}`, {
    method,
    headers: {
      ...(opts?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(opts?.headers || {}),
    },
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json };
}

test('Phase 1 — Route normalization & exact public allowlist prevent query/slash bypasses', () => {
  assert.equal(normalizeRequestPathname('/api/delta/orders?/auth-status'), '/api/delta/orders');
  assert.equal(normalizeRequestPathname('//api//delta///orders/'), '/api/delta/orders');
  assert.equal(isPublicApiRoute('GET', '/api/delta/status'), true);
  assert.equal(isPublicApiRoute('GET', '/api/delta/auth-status'), true);
  assert.equal(isPublicApiRoute('GET', '/api/delta/orders?/auth-status'), false);
  assert.equal(isPublicApiRoute('POST', '/api/delta/orders?/api/delta/status'), false);
  assert.equal(isPublicApiRoute('POST', '/api/delta/live-gate'), false);
  assert.equal(isPublicApiRoute('POST', '/api/control-state/kill-switch'), false);
  assert.equal(isPublicApiRoute('GET', '/api/auth/session'), false);
  assert.equal(isPublicApiRoute('POST', '/api/auth/exchange'), true);
  assert.equal(isPublicApiRoute('POST', '/api/auth/local-session'), true);
  assert.equal(isPublicApiRoute('GET', '/api/auth/exchange'), false);
  assert.equal(isAuthorizedAdminEmail('dhanrajk69@gmail.com'), true);
  assert.equal(isAuthorizedAdminEmail('attacker@example.com'), false);
  assert.equal(isAuthorizedAdminEmail(''), false);
});

test('Phase 1 — SessionTokenManager enforces revocation and ignores query tokens', () => {
  const manager = new SessionTokenManager('test-secret-phase1-32bytes-minimum!', 60_000);
  const issued = manager.issueToken({ email: 'admin@test.local', role: 'admin', authSource: 'firebase' });
  assert.equal(manager.verifyToken(issued.token).valid, true);
  assert.equal(manager.revokeSession(issued.sessionId), true);
  const revokedCheck = manager.verifyToken(issued.token);
  assert.equal(revokedCheck.valid, false);
  assert.match(revokedCheck.error || '', /revoked/i);

  // Middleware must reject token passed via query string
  const active = manager.issueToken({ email: 'admin@test.local', role: 'admin', authSource: 'firebase' });
  let nextCalled = false;
  let statusSent = 0;
  const mockReq: any = { headers: {}, query: { token: active.token } };
  const mockRes: any = {
    status(code: number) {
      statusSent = code;
      return this;
    },
    json() {
      return this;
    },
  };
  manager.authMiddleware()(mockReq, mockRes, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, false);
  assert.equal(statusSent, 401);
});

test('Phase 1 — Live Trading Gate ignores x-delta-live-unlocked header and respects env hard-lock', () => {
  const prevGate = process.env.DELTA_LIVE_TRADING_ENABLED;
  const prevKey = process.env.DELTA_API_KEY;
  const prevSec = process.env.DELTA_API_SECRET;
  try {
    delete process.env.DELTA_LIVE_TRADING_ENABLED;
    process.env.DELTA_API_KEY = 'UNIT_TEST_KEY_123456';
    process.env.DELTA_API_SECRET = 'UNIT_TEST_SECRET_123456';
    setRuntimeLiveTradingGate({ unlocked: false, apiKey: '', apiSecret: '' });

    const spoofed = evaluateLiveTradingGate({ headers: { 'x-delta-live-unlocked': 'true' } });
    assert.equal(spoofed.gateEnabled, false, 'Header must never unlock Live gate');
    assert.equal(spoofed.allowed, false);

    const boundary = enforceExecutionBoundary('LIVE', { headers: { 'x-delta-live-unlocked': 'true' } });
    assert.equal(boundary.permitted, false);
    assert.equal(boundary.statusCode, 403);

    // Explicit env hard-lock blocks runtime unlock
    process.env.DELTA_LIVE_TRADING_ENABLED = 'false';
    const hardLockedState = setRuntimeLiveTradingGate({
      unlocked: true,
      apiKey: 'UNIT_TEST_KEY_123456',
      apiSecret: 'UNIT_TEST_SECRET_123456',
    });
    assert.equal(hardLockedState.unlocked, false);
    assert.equal(enforceExecutionBoundary('LIVE', { runtimeUnlocked: true }).permitted, false);
  } finally {
    if (prevGate === undefined) delete process.env.DELTA_LIVE_TRADING_ENABLED;
    else process.env.DELTA_LIVE_TRADING_ENABLED = prevGate;
    if (prevKey === undefined) delete process.env.DELTA_API_KEY;
    else process.env.DELTA_API_KEY = prevKey;
    if (prevSec === undefined) delete process.env.DELTA_API_SECRET;
    else process.env.DELTA_API_SECRET = prevSec;
    setRuntimeLiveTradingGate({ unlocked: false, apiKey: '', apiSecret: '' });
  }
});

test('Phase 1 — Protected storage helper creates 0700 dir, 0600 files, and ignores secrets in logs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-sec-test-'));
  try {
    ensureProtectedDir(tmpDir);
    assert.equal(fs.statSync(tmpDir).mode & 0o777, 0o700);

    const cfgPath = path.join(tmpDir, 'creds.json');
    writeProtectedJsonAtomic(cfgPath, { apiKey: 'TESTKEY_ABCDEFGH', apiSecret: 'TESTSECRET_12345678' });
    assert.equal(fs.statSync(cfgPath).mode & 0o777, 0o600);
    const leftovers = fs.readdirSync(tmpDir).filter((f) => f.includes('.tmp.'));
    assert.equal(leftovers.length, 0);

    const local = loadOrCreateLocalSessionToken(tmpDir);
    assert.ok(local.token.length >= 64);
    assert.equal(fs.statSync(local.filePath).mode & 0o777, 0o600);
    assert.equal(timingSafeTokenEqual(local.token, local.token), true);
    assert.equal(timingSafeTokenEqual(local.token, 'wrong'), false);

    const redacted = redactSecrets({ apiKey: 'VERY_SECRET_KEY_1234', apiSecret: 'SUPER_SECRET_VALUE_9999' });
    assert.equal(JSON.stringify(redacted).includes('VERY_SECRET_KEY_1234'), false);
    assert.equal(JSON.stringify(redacted).includes('SUPER_SECRET_VALUE_9999'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 1 — Live HTTP server rejects ALL unauthenticated bypass attempts & protects sensitive routes', async () => {
  const bypassAttempts: Array<{ label: string; headers: Record<string, string>; url?: string }> = [
    { label: 'no auth', headers: {} },
    { label: 'spoofed x-admin-email only', headers: { 'x-admin-email': 'dhanrajk69@gmail.com' } },
    { label: 'legacy mock token', headers: { Authorization: 'Bearer mock-admin-firebase-id-token-dhanrajk69-verified' } },
    { label: 'admin-local-session prefix', headers: { Authorization: 'Bearer admin-local-session-dhanrajk69' } },
    { label: 'sess_ prefix', headers: { Authorization: 'Bearer sess_1234567890' } },
    { label: 'short forged token', headers: { Authorization: 'Bearer short-fake-token' } },
    { label: 'token containing admin email', headers: { Authorization: 'Bearer crafted-dhanrajk69-token' } },
    { label: 'query bypass /auth-status', headers: {}, url: '/api/delta/server-config?/auth-status' },
    { label: 'query bypass /api/delta/status', headers: {}, url: '/api/delta/orders?/api/delta/status' },
    { label: 'fake token + x-admin-email', headers: { 'x-admin-email': 'dhanrajk69@gmail.com', Authorization: 'Bearer invalid.jwt.here' } },
  ];

  for (const attempt of bypassAttempts) {
    const target = attempt.url || '/api/delta/server-config';
    const r = await req('GET', target, { headers: attempt.headers });
    assert.equal(r.status, 401, `Expected 401 for ${attempt.label} on ${target}, got ${r.status}`);
  }

  // Also ensure ALL critical mutating and sensitive read routes reject unauthenticated requests
  const protectedRoutes: Array<[string, string, any?]> = [
    ['GET', '/api/auth/session'],
    ['GET', '/api/delta/server-config'],
    ['POST', '/api/delta/server-config', { environment: 'paper' }],
    ['POST', '/api/delta/save-config', { environment: 'paper' }],
    ['POST', '/api/delta/live-gate', { unlocked: true, confirmed: true }],
    ['GET', '/api/delta/wallet'],
    ['GET', '/api/delta/positions'],
    ['GET', '/api/delta/orders'],
    ['GET', '/api/delta/fills-history'],
    ['POST', '/api/delta/v2/orders', { symbol: 'BTCUSD', side: 'LONG', size: 1, mode: 'PAPER' }],
    ['POST', '/api/delta/orders', { symbol: 'BTCUSD', side: 'LONG', size: 1, mode: 'PAPER' }],
    ['POST', '/api/delta/order', { symbol: 'BTCUSD', side: 'LONG', size: 1, mode: 'PAPER' }],
    ['DELETE', '/api/delta/orders/nonexistent-test-id'],
    ['POST', '/api/positions/close', { symbol: 'BTCUSD' }],
    ['POST', '/api/options/close-leg', { symbol: 'BTCUSD' }],
    ['POST', '/api/delta/close-position', { symbol: 'BTCUSD' }],
    ['POST', '/api/delta/options/execute-strategy', { mode: 'PAPER', legs: [] }],
    ['POST', '/api/delta/options/close-basket', { mode: 'PAPER' }],
    ['POST', '/api/control-state/toggle-auto', { enabled: false }],
    ['POST', '/api/autopilot/toggle', { enabled: false }],
    ['POST', '/api/control-state/kill-switch', { active: true }],
    ['POST', '/api/control-state/reset-kill-switch', {}],
    ['POST', '/api/control-state/reset-3sl', {}],
    ['POST', '/api/delta/kill-switch', { mode: 'PAPER' }],
    ['POST', '/api/delta/emergency-close', { mode: 'PAPER' }],
    ['GET', '/api/notifications/config'],
    ['POST', '/api/notifications/config', {}],
    ['POST', '/api/notifications/dispatch', { title: 'test' }],
    ['POST', '/api/notifications/telegram/test', {}],
    ['GET', '/api/settings'],
    ['POST', '/api/settings', {}],
    ['GET', '/api/config'],
    ['POST', '/api/config', {}],
    ['POST', '/api/paper/reset', {}],
    ['POST', '/api/paper/daily-guard/reset', {}],
    ['POST', '/api/cloud-sync/state', {}],
    ['POST', '/api/reliability/reconcile-now', {}],
    ['POST', '/api/copilot/actions/execute', {}],
    ['POST', '/api/ai/command', { prompt: 'status' }],
    ['POST', '/api/trades', {}],
  ];

  for (const [method, routePath, body] of protectedRoutes) {
    const r = await req(method, routePath, {
      body,
      headers: {
        'x-admin-email': 'dhanrajk69@gmail.com',
        'x-delta-live-unlocked': 'true',
      },
    });
    assert.equal(r.status, 401, `Expected 401 for unauthenticated ${method} ${routePath}, got ${r.status}`);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  }

  // Public health check and auth-status remain reachable with NO secrets leaked
  const statusRes = await req('GET', '/api/delta/status');
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.headers.get('x-content-type-options'), 'nosniff');

  const authStatusRes = await req('GET', '/api/delta/auth-status');
  assert.equal(authStatusRes.status, 200);
  assert.equal(authStatusRes.json?.authenticated, false);
  assert.equal(authStatusRes.json?.maskedKey, '');
});

test('Phase 1 — Loopback session bootstrap, Live-gate confirmation, query-string rejection, and logout revocation', async () => {
  const localFile = path.join(DATA_DIR, 'local-session.json');
  assert.equal(fs.existsSync(localFile), true, 'Expected DATA_DIR/local-session.json to exist');
  assert.equal(fs.statSync(localFile).mode & 0o777, 0o600, 'local-session.json must be mode 0600');
  const localToken = JSON.parse(fs.readFileSync(localFile, 'utf8')).token;

  // Reject proxy-forwarded caller attempting local bootstrap
  const forwardedRes = await req('POST', '/api/auth/local-session', {
    headers: {
      'x-delta-local-token': localToken,
      'x-forwarded-for': '203.0.113.10',
    },
  });
  assert.equal(forwardedRes.status, 403);

  // Reject invalid local token
  const badLocalRes = await req('POST', '/api/auth/local-session', {
    headers: { 'x-delta-local-token': 'invalid-local-token' },
  });
  assert.equal(badLocalRes.status, 401);

  // Valid direct loopback bootstrap issues revocable session token
  const bootRes = await req('POST', '/api/auth/local-session', {
    headers: { 'x-delta-local-token': localToken },
  });
  assert.equal(bootRes.status, 200);
  const sessionToken = String(bootRes.json?.token || '');
  assert.equal(sessionToken.split('.').length, 3);

  // Valid session token accesses authenticated session metadata
  const sessRes = await req('GET', '/api/auth/session', {
    headers: { Authorization: `Bearer ${sessionToken}` },
  });
  assert.equal(sessRes.status, 200);
  assert.equal(sessRes.json?.authenticated, true);

  // Query-string token must be rejected even with a valid session token
  const queryTokRes = await req('GET', `/api/auth/session?token=${encodeURIComponent(sessionToken)}`);
  assert.equal(queryTokRes.status, 401);

  // Authenticated POST /api/delta/live-gate with header ONLY (no body confirmed:true) MUST be rejected
  const unconfirmedLiveRes = await req('POST', '/api/delta/live-gate', {
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      'x-delta-live-unlocked': 'true',
    },
    body: { unlocked: true },
  });
  assert.equal(unconfirmedLiveRes.status, 403);
  assert.ok(
    unconfirmedLiveRes.json?.code === 'EXPLICIT_CONFIRMATION_REQUIRED' ||
      unconfirmedLiveRes.json?.code === 'LIVE_TRADING_DISABLED_BY_SERVER_ENV',
    `Expected fail-closed 403 code, got ${unconfirmedLiveRes.json?.code}`
  );

  // Revoke session via logout; reuse must return 401
  const logoutRes = await req('POST', '/api/auth/logout', {
    headers: { Authorization: `Bearer ${sessionToken}` },
  });
  assert.equal(logoutRes.status, 200);
  assert.equal(logoutRes.json?.revoked, true);

  const afterLogoutRes = await req('GET', '/api/auth/session', {
    headers: { Authorization: `Bearer ${sessionToken}` },
  });
  assert.equal(afterLogoutRes.status, 401);
});

test('Phase 1 — Runtime credential storage resides in protected DATA_DIR (0700/0600) and is gitignored', () => {
  assert.equal(fs.statSync(DATA_DIR).mode & 0o777, 0o700, 'DATA_DIR must be 0700');
  for (const name of ['config.json', 'credentials.json', 'notifications-config.json', 'local-session.json']) {
    const p = path.join(DATA_DIR, name);
    if (fs.existsSync(p)) {
      assert.equal(fs.statSync(p).mode & 0o777, 0o600, `${name} must be 0600`);
    }
  }
  const gitignore = fs.readFileSync(path.join(process.cwd(), '.gitignore'), 'utf8');
  for (const entry of [
    '.deltaai-server-config.json',
    '.delta_notifications_config.json',
    '.delta_micro_chop.json',
    '.deltaai-credentials.json',
    'local-session.json',
  ]) {
    assert.ok(gitignore.includes(entry), `.gitignore must include ${entry}`);
  }
});
