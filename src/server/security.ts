import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Request, Response, NextFunction } from 'express';

// ================= CONSTANTS & WHITELISTS =================

export const ALLOWED_SYMBOLS = [
  'BTCUSD',
  'BTCUSDT',
  'ETHUSD',
  'ETHUSDT',
  'SOLUSD',
  'SOLUSDT',
  'XRPUSD',
  'XRPUSDT',
  'DOGEUSD',
  'DOGEUSDT',
  'AVAXUSD',
  'AVAXUSDT',
  'PAXGUSD',
  'PAXGUSDT',
] as const;

export const SENSITIVE_KEY_PATTERNS = [
  /api[-_]?secret/i,
  /api[-_]?key/i,
  /secret/i,
  /password/i,
  /token/i,
  /authorization/i,
  /private[-_]?key/i,
  /bearer/i,
  /credentials?/i,
  /session[-_]?token/i,
];

// ================= 1. SECRET MASKING & REDACTION =================

/**
 * Masks a secret string to prevent accidental disclosure in logs, errors, or UI.
 * Shows at most the last 4 characters if long enough, else full redaction.
 */
export function maskSecret(val: unknown): string {
  if (typeof val !== 'string' || !val) {
    return '[EMPTY_OR_UNSET]';
  }
  const trimmed = val.trim();
  if (trimmed.length <= 4) {
    return '****';
  }
  const visible = trimmed.slice(-4);
  return `****${visible}`;
}

/**
 * Deeply redacts sensitive keys from any object or payload before logging or error serialization.
 */
export function redactSecrets<T>(input: T): T {
  if (input === null || input === undefined) {
    return input;
  }

  if (typeof input === 'string') {
    // Redact Bearer tokens in headers or strings
    let sanitized = input.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED_TOKEN]');
    sanitized = sanitized.replace(/api[-_]?key[:=]\s*["']?[A-Za-z0-9._-]+["']?/gi, 'api_key: "[REDACTED_KEY]"');
    sanitized = sanitized.replace(/api[-_]?secret[:=]\s*["']?[A-Za-z0-9._-]+["']?/gi, 'api_secret: "[REDACTED_SECRET]"');
    return sanitized as unknown as T;
  }

  if (Array.isArray(input)) {
    return input.map((item) => redactSecrets(item)) as unknown as T;
  }

  if (typeof input === 'object') {
    const copy: Record<string, any> = {};
    for (const [key, value] of Object.entries(input)) {
      const isSensitiveKey = SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key));
      if (isSensitiveKey) {
        if (typeof value === 'string') {
          copy[key] = maskSecret(value);
        } else {
          copy[key] = '[REDACTED]';
        }
      } else {
        copy[key] = redactSecrets(value);
      }
    }
    return copy as T;
  }

  return input;
}

// ================= 2. LOCAL OFFLINE HMAC-SHA256 SIGNATURE GENERATOR =================

export interface LocalHmacGenerationInput {
  apiKey?: string;
  apiSecret: string;
  method?: string;
  path?: string;
  payload?: any;
  timestamp?: string;
}

export interface LocalHmacGenerationResult {
  status: 'success';
  diagnosticType: 'LOCAL_HMAC_OFFLINE_GENERATION';
  verifiedOnExchange: false;
  disclaimer: string;
  exchange: 'Delta Exchange India (Format Reference)';
  requestDetails: {
    method: string;
    path: string;
    timestamp: string;
    apiKeyMasked: string;
    hasPayload: boolean;
  };
  headers: {
    'api-key': string;
    timestamp: string;
    signature: string;
  };
  notice: string;
}

/**
 * Generates an HMAC-SHA256 signature locally for testing/diagnostic purposes.
 * Explicitly disclaims exchange verification: this verifies client-side cryptographic
 * formatting only, without sending secrets to or confirming authentication with Delta Exchange India.
 */
export function generateLocalHmacSignature(
  input: LocalHmacGenerationInput
): LocalHmacGenerationResult {
  const method = (input.method || 'GET').toUpperCase();
  const path = input.path || '/v2/positions';
  const timestamp = input.timestamp || Math.floor(Date.now() / 1000).toString();
  const payloadStr = input.payload ? (typeof input.payload === 'string' ? input.payload : JSON.stringify(input.payload)) : '';

  // Signature payload canonical string: METHOD + TIMESTAMP + PATH + PAYLOAD
  const signatureData = method + timestamp + path + payloadStr;
  const signature = crypto.createHmac('sha256', input.apiSecret).update(signatureData).digest('hex');

  const maskedKey = input.apiKey ? maskSecret(input.apiKey) : 'UNSET';

  return {
    status: 'success',
    diagnosticType: 'LOCAL_HMAC_OFFLINE_GENERATION',
    verifiedOnExchange: false,
    disclaimer:
      'OFFLINE CRYPTOGRAPHIC SIMULATION: This endpoint performs local HMAC-SHA256 digest computation only. It does NOT transmit credentials to or verify authentication against Delta Exchange India servers.',
    exchange: 'Delta Exchange India (Format Reference)',
    requestDetails: {
      method,
      path,
      timestamp,
      apiKeyMasked: maskedKey,
      hasPayload: Boolean(payloadStr),
    },
    headers: {
      'api-key': maskedKey,
      timestamp,
      signature,
    },
    notice:
      'For live trading, server-side live gate (DELTA_LIVE_TRADING_ENABLED) and verified exchange keys are required. Do not use test signatures as live credentials.',
  };
}

// ================= 3. INPUT VALIDATION SCHEMAS =================

export interface ValidatedOrderPayload {
  symbol: string;
  side: 'LONG' | 'SHORT';
  size: number;
  orderType: 'MARKET' | 'LIMIT';
  limitPrice?: number;
  leverage: number;
  takeProfit?: number;
  stopLoss?: number;
  tp1?: number;
  tp2?: number;
  tp3?: number;
  tp4?: number;
  strategy: string;
  mode: 'PAPER' | 'LIVE';
}

export function validateOrderInput(body: any): { valid: true; data: ValidatedOrderPayload } | { valid: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { valid: false, error: 'Request body must be a valid JSON object' };
  }

  const { symbol, side, size, orderType = 'MARKET', limitPrice, leverage = 10, takeProfit, stopLoss, tp1, tp2, tp3, tp4, strategy = 'Manual Terminal Order', mode = 'PAPER' } = body;

  // 1. Symbol validation
  if (!symbol || typeof symbol !== 'string') {
    return { valid: false, error: 'Field "symbol" is required and must be a string' };
  }
  const cleanSymbol = symbol.trim().toUpperCase();
  if (!ALLOWED_SYMBOLS.includes(cleanSymbol as any)) {
    return {
      valid: false,
      error: `Invalid symbol "${symbol}". Allowed symbols: ${ALLOWED_SYMBOLS.join(', ')}`,
    };
  }

  // 2. Side validation
  if (side !== 'LONG' && side !== 'SHORT') {
    return { valid: false, error: 'Field "side" must be either "LONG" or "SHORT"' };
  }

  // 3. Size validation
  const numSize = Number(size);
  if (!Number.isFinite(numSize) || numSize <= 0) {
    return { valid: false, error: 'Field "size" must be a positive finite number (> 0)' };
  }
  if (numSize > 1000) {
    return { valid: false, error: 'Field "size" exceeds maximum safety threshold (1000 contracts)' };
  }

  // 4. Order type validation
  const cleanOrderType = (orderType || 'MARKET').toString().toUpperCase();
  if (cleanOrderType !== 'MARKET' && cleanOrderType !== 'LIMIT') {
    return { valid: false, error: 'Field "orderType" must be either "MARKET" or "LIMIT"' };
  }

  // 5. Limit price validation
  let validatedLimitPrice: number | undefined;
  if (cleanOrderType === 'LIMIT') {
    const numLimit = Number(limitPrice);
    if (!Number.isFinite(numLimit) || numLimit <= 0) {
      return { valid: false, error: 'Field "limitPrice" is required and must be a positive number for LIMIT orders' };
    }
    validatedLimitPrice = numLimit;
  }

  // 6. Leverage validation
  const numLeverage = Number(leverage);
  if (!Number.isFinite(numLeverage) || numLeverage < 1 || numLeverage > 100) {
    return { valid: false, error: 'Field "leverage" must be an integer between 1 and 100' };
  }

  // 7. Take profit validation
  let validatedTp: number | undefined;
  if (takeProfit !== undefined && takeProfit !== null && takeProfit !== '') {
    const numTp = Number(takeProfit);
    if (!Number.isFinite(numTp) || numTp <= 0) {
      return { valid: false, error: 'Field "takeProfit" must be a positive finite number' };
    }
    validatedTp = numTp;
  }

  // 8. Stop loss validation
  let validatedSl: number | undefined;
  if (stopLoss !== undefined && stopLoss !== null && stopLoss !== '') {
    const numSl = Number(stopLoss);
    if (!Number.isFinite(numSl) || numSl <= 0) {
      return { valid: false, error: 'Field "stopLoss" must be a positive finite number' };
    }
    validatedSl = numSl;
  }

  const parseOptionalPrice = (val: any): number | undefined => {
    if (val === undefined || val === null || val === '') return undefined;
    const num = Number(val);
    return Number.isFinite(num) && num > 0 ? num : undefined;
  };

  // 9. Mode validation
  const cleanMode = (mode || 'PAPER').toString().toUpperCase();
  if (cleanMode !== 'PAPER' && cleanMode !== 'LIVE') {
    return { valid: false, error: 'Field "mode" must be either "PAPER" or "LIVE"' };
  }

  // 10. Strategy string sanitization
  const cleanStrategy = typeof strategy === 'string' ? strategy.slice(0, 100) : 'Manual Order';

  return {
    valid: true,
    data: {
      symbol: cleanSymbol,
      side,
      size: numSize,
      orderType: cleanOrderType as 'MARKET' | 'LIMIT',
      limitPrice: validatedLimitPrice,
      leverage: Math.floor(numLeverage),
      takeProfit: validatedTp,
      stopLoss: validatedSl,
      tp1: parseOptionalPrice(tp1),
      tp2: parseOptionalPrice(tp2),
      tp3: parseOptionalPrice(tp3),
      tp4: parseOptionalPrice(tp4),
      strategy: cleanStrategy,
      mode: cleanMode as 'PAPER' | 'LIVE',
    },
  };
}

export function validateSignatureTestInput(body: any): { valid: true; data: LocalHmacGenerationInput } | { valid: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { valid: false, error: 'Request body must be a valid JSON object' };
  }

  const { apiKey, apiSecret, method = 'GET', path = '/v2/positions', payload } = body;

  if (!apiSecret || typeof apiSecret !== 'string' || apiSecret.trim().length < 8) {
    return {
      valid: false,
      error: 'Field "apiSecret" is required and must be at least 8 characters for HMAC-SHA256 generation',
    };
  }

  if (apiSecret.length > 512) {
    return { valid: false, error: 'Field "apiSecret" exceeds safe maximum length' };
  }

  if (apiKey !== undefined && (typeof apiKey !== 'string' || apiKey.length > 256)) {
    return { valid: false, error: 'Field "apiKey" must be a string up to 256 characters' };
  }

  const validMethods = ['GET', 'POST', 'PUT', 'DELETE'];
  const cleanMethod = (method || 'GET').toString().toUpperCase();
  if (!validMethods.includes(cleanMethod)) {
    return { valid: false, error: `Invalid HTTP method "${method}". Allowed: ${validMethods.join(', ')}` };
  }

  const cleanPath = typeof path === 'string' && path.startsWith('/') ? path : '/v2/positions';
  if (cleanPath.length > 256 || /[^\w\-./?=&%]/.test(cleanPath)) {
    return { valid: false, error: 'Path contains invalid characters or exceeds 256 characters' };
  }

  return {
    valid: true,
    data: {
      apiKey: apiKey ? apiKey.trim() : undefined,
      apiSecret: apiSecret.trim(),
      method: cleanMethod,
      path: cleanPath,
      payload,
    },
  };
}

// ================= 4. RATE LIMITER IMPLEMENTATION =================

interface RateLimitRecord {
  tokens: number;
  lastRefill: number;
}

export class InMemoryRateLimiter {
  private limits = new Map<string, RateLimitRecord>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;

  constructor(options: { maxRequests: number; windowMs: number; maxKeys?: number }) {
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys ?? 10000;

    // Periodic sweep to prevent memory leakage
    setInterval(() => {
      const now = Date.now();
      for (const [key, record] of this.limits.entries()) {
        if (now - record.lastRefill > this.windowMs * 2) {
          this.limits.delete(key);
        }
      }
    }, 60000).unref();
  }

  public check(key: string): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
    const now = Date.now();
    let record = this.limits.get(key);

    if (!record) {
      if (this.limits.size >= this.maxKeys) {
        const oldestKey = this.limits.keys().next().value;
        if (oldestKey !== undefined) {
          this.limits.delete(oldestKey);
        }
      }
      record = { tokens: this.maxRequests - 1, lastRefill: now };
      this.limits.set(key, record);
      return { allowed: true, remaining: this.maxRequests - 1, retryAfterSeconds: 0 };
    }

    const elapsed = now - record.lastRefill;
    if (elapsed > this.windowMs) {
      record.tokens = this.maxRequests - 1;
      record.lastRefill = now;
      return { allowed: true, remaining: this.maxRequests - 1, retryAfterSeconds: 0 };
    }

    if (record.tokens > 0) {
      record.tokens -= 1;
      return { allowed: true, remaining: record.tokens, retryAfterSeconds: 0 };
    }

    const retryAfterSeconds = Math.ceil((this.windowMs - elapsed) / 1000);
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  public middleware(actionName = 'action') {
    return (req: Request, res: Response, next: NextFunction) => {
      // Use Express req.ip (respects trust proxy configuration) rather than raw spoofable X-Forwarded-For
      const ip =
        req.ip ||
        req.socket?.remoteAddress ||
        'unknown-ip';
      const normalizedPath = normalizeRequestPathname(req.originalUrl || req.path || '/');
      const key = `${ip}:${normalizedPath}`;
      const result = this.check(key);

      res.setHeader('X-RateLimit-Limit', this.maxRequests);
      res.setHeader('X-RateLimit-Remaining', result.remaining);

      if (!result.allowed) {
        res.setHeader('Retry-After', result.retryAfterSeconds);
        return res.status(429).json({
          status: 'error',
          code: 'RATE_LIMIT_EXCEEDED',
          error: `Rate limit exceeded for ${actionName}. Please retry in ${result.retryAfterSeconds} seconds.`,
          retryAfterSeconds: result.retryAfterSeconds,
        });
      }

      next();
    };
  }
}

// ================= 5. SECURE SESSION / TOKEN HANDLING =================

export interface SessionVerificationResult {
  valid: boolean;
  sessionId?: string;
  createdAt?: number;
  email?: string;
  role?: 'admin' | 'viewer';
  authSource?: 'firebase' | 'local_loopback' | 'session';
  error?: string;
}

interface SessionMetadata {
  email: string;
  role: 'admin' | 'viewer';
  authSource: 'firebase' | 'local_loopback' | 'session';
  expiresAt: number;
}

export class SessionTokenManager {
  private readonly secret: string;
  private readonly sessionTtlMs: number;
  private activeSessions = new Map<string, SessionMetadata>();

  constructor(secret: string, sessionTtlMs = 24 * 60 * 60 * 1000) {
    this.secret = secret;
    this.sessionTtlMs = sessionTtlMs;
  }

  public issueToken(meta?: {
    email?: string;
    role?: 'admin' | 'viewer';
    authSource?: 'firebase' | 'local_loopback' | 'session';
  }): { token: string; sessionId: string; expiresAt: number } {
    const sessionId = crypto.randomBytes(16).toString('hex');
    const now = Date.now();
    const expiresAt = now + this.sessionTtlMs;
    const payload = `${sessionId}.${expiresAt}`;
    const signature = crypto.createHmac('sha256', this.secret).update(payload).digest('hex');
    const token = `${payload}.${signature}`;

    this.activeSessions.set(sessionId, {
      email: meta?.email || '',
      role: meta?.role || 'admin',
      authSource: meta?.authSource || 'session',
      expiresAt,
    });
    return { token, sessionId, expiresAt };
  }

  public revokeSession(sessionId: string): boolean {
    if (!sessionId) return false;
    return this.activeSessions.delete(sessionId);
  }

  public revokeAllSessions(): void {
    this.activeSessions.clear();
  }

  public getActiveSessionCount(): number {
    const now = Date.now();
    for (const [id, meta] of this.activeSessions.entries()) {
      if (now > meta.expiresAt) {
        this.activeSessions.delete(id);
      }
    }
    return this.activeSessions.size;
  }

  public verifyToken(token: string | undefined): SessionVerificationResult {
    if (!token || typeof token !== 'string') {
      return { valid: false, error: 'Missing session authentication token' };
    }

    const parts = token.split('.');
    if (parts.length !== 3) {
      return { valid: false, error: 'Malformed session token format' };
    }

    const [sessionId, expiresAtStr, receivedSignature] = parts;
    const expiresAt = Number(expiresAtStr);

    if (!sessionId || !expiresAt || !Number.isFinite(expiresAt)) {
      return { valid: false, error: 'Invalid token timestamp or session ID' };
    }

    if (Date.now() > expiresAt) {
      this.activeSessions.delete(sessionId);
      return { valid: false, error: 'Session token has expired' };
    }

    const payload = `${sessionId}.${expiresAtStr}`;
    const expectedSignature = crypto.createHmac('sha256', this.secret).update(payload).digest('hex');

    // Constant-time signature comparison to prevent timing attacks
    const expectedBuf = Buffer.from(expectedSignature, 'hex');
    const receivedBuf = Buffer.from(receivedSignature, 'hex');

    if (expectedBuf.length !== receivedBuf.length || !crypto.timingSafeEqual(expectedBuf, receivedBuf)) {
      return { valid: false, error: 'Invalid or forged session token signature' };
    }

    // Enforce server-side session revocation check
    const meta = this.activeSessions.get(sessionId);
    if (!meta) {
      return { valid: false, error: 'Session token has been revoked or is not active' };
    }

    return {
      valid: true,
      sessionId,
      createdAt: expiresAt - this.sessionTtlMs,
      email: meta.email,
      role: meta.role,
      authSource: meta.authSource,
    };
  }

  public authMiddleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      const authHeader = req.headers['authorization'];
      let token: string | undefined;

      // Never accept bearer/session tokens from URL query parameters
      if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.substring(7).trim();
      } else if (req.headers['x-session-token']) {
        token = (req.headers['x-session-token'] as string).trim();
      }

      const verification = this.verifyToken(token);
      if (!verification.valid) {
        return res.status(401).json({
          status: 'error',
          code: 'UNAUTHORIZED_SESSION',
          error: verification.error || 'Authentication required',
        });
      }

      (req as any).sessionId = verification.sessionId;
      (req as any).user = {
        email: verification.email || undefined,
        role: verification.role || 'admin',
        authSource: verification.authSource || 'session',
      };
      next();
    };
  }
}

// ================= 6. STRICT PAPER VS LIVE EXECUTION BOUNDARY =================

export interface LiveTradingGateStatus {
  serverLiveGateEnabled: boolean;
  hasServerExchangeCredentials: boolean;
  liveTradingReady: boolean;
  mode: 'PAPER_ONLY' | 'LIVE_ENABLED';
  policyNotice: string;
}

export interface LiveGateEvaluationOptions {
  runtimeUnlocked?: boolean;
  hasRuntimeCredentials?: boolean;
  headers?: Record<string, string | string[] | undefined>;
}

interface RuntimeLiveGateState {
  unlocked: boolean;
  apiKey: string;
  apiSecret: string;
  environment: 'PROD' | 'TESTNET';
  updatedAt: number;
}

let runtimeLiveGateState: RuntimeLiveGateState = {
  unlocked: false,
  apiKey: '',
  apiSecret: '',
  environment: 'PROD',
  updatedAt: 0,
};

function isValidCredentialPair(apiKey?: string, apiSecret?: string): boolean {
  if (typeof apiKey !== 'string' || typeof apiSecret !== 'string') return false;
  const k = apiKey.trim();
  const s = apiSecret.trim();
  return (
    k.length >= 8 &&
    !k.toLowerCase().startsWith('demo_') &&
    s.length >= 8 &&
    !s.toLowerCase().startsWith('demo_')
  );
}

export function setRuntimeLiveTradingGate(config: {
  unlocked: boolean;
  apiKey?: string;
  apiSecret?: string;
  environment?: 'PROD' | 'TESTNET';
}): RuntimeLiveGateState {
  if (!config.unlocked || String(process.env.DELTA_LIVE_TRADING_ENABLED || '').trim().toLowerCase() === 'false') {
    runtimeLiveGateState = {
      ...runtimeLiveGateState,
      unlocked: false,
      updatedAt: Date.now(),
    };
    return { ...runtimeLiveGateState };
  }

  const nextKey = config.apiKey !== undefined ? config.apiKey.trim() : runtimeLiveGateState.apiKey;
  const nextSecret = config.apiSecret !== undefined ? config.apiSecret.trim() : runtimeLiveGateState.apiSecret;
  const hasValidCreds =
    isValidCredentialPair(nextKey, nextSecret) ||
    isValidCredentialPair(process.env.DELTA_API_KEY, process.env.DELTA_API_SECRET);

  runtimeLiveGateState = {
    unlocked: Boolean(config.unlocked && hasValidCreds),
    apiKey: nextKey,
    apiSecret: nextSecret,
    environment: config.environment || runtimeLiveGateState.environment || 'PROD',
    updatedAt: Date.now(),
  };

  return { ...runtimeLiveGateState };
}

export function getRuntimeLiveTradingGate(): RuntimeLiveGateState {
  return { ...runtimeLiveGateState };
}

export function evaluateLiveTradingGate(options?: LiveGateEvaluationOptions): {
  gateEnabled: boolean;
  hasCredentials: boolean;
  allowed: boolean;
  status: LiveTradingGateStatus;
} {
  // Explicit env hard-lock always wins over runtime unlock state.
  // Client headers (including x-delta-live-unlocked) are NEVER trusted for authorization.
  const envRaw = String(process.env.DELTA_LIVE_TRADING_ENABLED || '').trim().toLowerCase();
  const envHardLocked = envRaw === 'false' || envRaw === '0';
  const envGateEnabled = envRaw === 'true';

  const envHasCredentials = isValidCredentialPair(
    process.env.DELTA_API_KEY,
    process.env.DELTA_API_SECRET
  );
  const runtimeHasCredentials =
    isValidCredentialPair(runtimeLiveGateState.apiKey, runtimeLiveGateState.apiSecret) ||
    Boolean(options?.hasRuntimeCredentials);

  const hasCredentials = envHasCredentials || runtimeHasCredentials;
  const runtimeGateActive =
    !envHardLocked &&
    (runtimeLiveGateState.unlocked || Boolean(options?.runtimeUnlocked));

  const gateEnabled = !envHardLocked && (envGateEnabled || runtimeGateActive);
  const allowed = gateEnabled && hasCredentials;

  return {
    gateEnabled,
    hasCredentials,
    allowed,
    status: {
      serverLiveGateEnabled: gateEnabled,
      hasServerExchangeCredentials: hasCredentials,
      liveTradingReady: allowed,
      mode: allowed ? 'LIVE_ENABLED' : 'PAPER_ONLY',
      policyNotice: allowed
        ? 'Live execution gate unlocked on server with verified credentials.'
        : 'SAFETY ENFORCEMENT: Server-side live trading gate is LOCKED. Client requests with mode="LIVE" are rejected to prevent unauthenticated execution or simulated confusion.',
    },
  };
}

/**
 * Checks whether an incoming order with requested mode is permitted.
 * If mode is LIVE, strictly rejects unless server live gate is enabled and verified.
 */
export function enforceExecutionBoundary(
  requestedMode: 'PAPER' | 'LIVE',
  options?: LiveGateEvaluationOptions
): {
  permitted: boolean;
  statusCode?: number;
  errorCode?: string;
  message?: string;
} {
  if (requestedMode === 'PAPER') {
    return { permitted: true };
  }

  // Requested LIVE mode: Check server-side live gate ONLY (never trust client headers)
  const gate = evaluateLiveTradingGate({
    runtimeUnlocked: options?.runtimeUnlocked,
    hasRuntimeCredentials: options?.hasRuntimeCredentials,
  });

  if (!gate.gateEnabled) {
    return {
      permitted: false,
      statusCode: 403,
      errorCode: 'LIVE_TRADING_GATE_LOCKED',
      message:
        'Live trading is disabled on this server instance (DELTA_LIVE_TRADING_ENABLED is false or runtime gate is locked). Live orders are blocked by server safety policy. Use PAPER mode for simulated trading.',
    };
  }

  if (!gate.hasCredentials) {
    return {
      permitted: false,
      statusCode: 501,
      errorCode: 'LIVE_EXCHANGE_CREDENTIALS_MISSING',
      message:
        'Server-side live exchange credentials (DELTA_API_KEY / DELTA_API_SECRET) are unconfigured. To protect funds, live order execution is rejected until verified server-side exchange connectivity is installed.',
    };
  }

  return { permitted: true };
}

// ================= 7. ROUTE NORMALIZATION, ADMIN ALLOWLIST & PROTECTED STORAGE =================

const DEFAULT_ADMIN_ALLOWLIST = ['dhanrajk69@gmail.com'];

/**
 * Returns normalized lowercase allowlist of administrator emails authorized after cryptographic verification.
 */
export function getAuthorizedAdminEmails(): string[] {
  const raw = String(process.env.ADMIN_EMAILS || process.env.DELTAAI_ADMIN_EMAILS || '').trim();
  if (!raw) return [...DEFAULT_ADMIN_ALLOWLIST];
  const parsed = raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes('@') && e.length >= 5);
  return parsed.length > 0 ? Array.from(new Set(parsed)) : [...DEFAULT_ADMIN_ALLOWLIST];
}

export function isAuthorizedAdminEmail(email: unknown): boolean {
  if (typeof email !== 'string') return false;
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) return false;
  return getAuthorizedAdminEmails().includes(normalized);
}

/**
 * Normalizes an Express request URL to its exact pathname with no query string,
 * collapsed duplicate slashes, and no trailing slash (except root '/').
 * Prevents query-string or double-slash auth bypasses.
 */
export function normalizeRequestPathname(rawUrl: string): string {
  const input = String(rawUrl || '/');
  // Strip query/hash first and collapse leading/repeated slashes before URL parsing
  // so protocol-relative inputs like "//api//delta/orders" never treat "api" as hostname.
  const withoutQuery = input.split('?')[0].split('#')[0] || '/';
  const collapsedInput = withoutQuery.replace(/\/{2,}/g, '/');
  let pathname = collapsedInput.startsWith('/') ? collapsedInput : `/${collapsedInput}`;
  try {
    pathname = new URL(pathname, 'http://localhost').pathname;
  } catch {
    // Keep sanitized pathname fallback
  }
  pathname = pathname.replace(/\/{2,}/g, '/');
  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }
  return pathname || '/';
}

/**
 * Exact-match allowlist of intentionally public API routes.
 * Everything else under /api/* and /v2/* is default-deny (requires verified authentication).
 */
export const PUBLIC_GET_ROUTES = new Set<string>([
  '/api/delta/ws-status',
  '/api/delta/markets',
  '/api/delta/candles',
  '/api/delta/historical-candles',
  '/api/delta/cpr-regime',
  '/api/delta/products',
  '/api/delta/options-chain',
  '/api/delta/options/chain',
  '/api/delta/options/greeks',
  '/api/delta/options/nearest-same-day',
  '/api/delta/status',
  '/api/delta/auth-status',
  '/api/market/events',
  '/api/settings/logo',
  '/api/brand-logo',
  '/api/pwa/icon-192.png',
  '/api/pwa/icon-512.png',
  '/api/pwa/manifest.json',
  '/api/download/macos-info',
]);

export const PUBLIC_POST_ROUTES = new Set<string>([
  '/api/auth/exchange',
  '/api/auth/local-session',
]);

export function isPublicApiRoute(method: string, rawUrl: string): boolean {
  const upperMethod = String(method || 'GET').toUpperCase();
  const pathname = normalizeRequestPathname(rawUrl);
  if (upperMethod === 'GET' || upperMethod === 'HEAD') {
    return PUBLIC_GET_ROUTES.has(pathname);
  }
  if (upperMethod === 'POST') {
    return PUBLIC_POST_ROUTES.has(pathname);
  }
  return false;
}

/**
 * Safely checks whether a request originates strictly from local loopback
 * with no reverse-proxy forwarding headers present.
 */
export function isDirectLoopbackRequest(req: Request): boolean {
  const forwardingHeaders = [
    req.headers['x-forwarded-for'],
    req.headers['x-real-ip'],
    req.headers['forwarded'],
    req.headers['x-forwarded-host'],
  ];
  if (forwardingHeaders.some((h) => h !== undefined && String(h).trim().length > 0)) {
    return false;
  }
  const addr = String(req.socket?.remoteAddress || '').trim();
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/**
 * Constant-time string comparison for CSPRNG local session tokens.
 */
export function timingSafeTokenEqual(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Ensures a directory exists with owner-only POSIX permissions (0700).
 */
export function ensureProtectedDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Non-POSIX filesystems ignore chmod
  }
}

/**
 * Atomically writes sensitive JSON data with owner-only POSIX permissions (0600).
 */
export function writeProtectedJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  ensureProtectedDir(dir);
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(tmpPath, 0o600);
  } catch {}
  fs.renameSync(tmpPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {}
}

/**
 * Reads or creates a CSPRNG local session secret stored outside the repository in DATA_DIR (0600).
 */
export function loadOrCreateLocalSessionToken(dataDir: string): { token: string; filePath: string } {
  ensureProtectedDir(dataDir);
  const filePath = path.join(dataDir, 'local-session.json');
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (typeof parsed?.token === 'string' && parsed.token.length >= 48) {
        try {
          fs.chmodSync(filePath, 0o600);
        } catch {}
        return { token: parsed.token, filePath };
      }
    }
  } catch {}
  const token = crypto.randomBytes(32).toString('hex');
  writeProtectedJsonAtomic(filePath, {
    token,
    createdAt: new Date().toISOString(),
    note: 'Local loopback session token for DeltaAI desktop/localhost auth bootstrap. Do not share or commit.',
  });
  return { token, filePath };
}
