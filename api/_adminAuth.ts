import crypto from 'crypto';

export interface AdminAuthRequest {
  headers?: Record<string, string | string[] | undefined>;
  ip?: string;
}

export interface AdminAuthResponse {
  status(code: number): {
    json(body: unknown): unknown;
  };
}

export type AdminPinSource = 'env' | 'claimed' | 'unconfigured';

interface ClaimedPinRecord {
  salt: string;
  hashHex: string;
  length: 4 | 6;
  updatedAt: string;
}

interface FailedAttemptRecord {
  count: number;
  lockedUntil: number;
}

const PIN_PATTERN = /^(\d{4}|\d{6})$/;
const TOKEN_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 60 * 1000; // 60 seconds

// In-memory signing secret fallback (when neither ADMIN_SESSION_SECRET nor ADMIN_PIN is set)
const FALLBACK_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
let cachedDerivedSecretPin: string | null = null;
let cachedDerivedSecretKey: string | null = null;

// One-time claimable admin PIN hash stored strictly in server memory (used when ADMIN_PIN env is unset)
let claimedPinRecord: ClaimedPinRecord | null = null;
const failedAttemptsByIp = new Map<string, FailedAttemptRecord>();

export function isValidAdminPin(pin: unknown): pin is string {
  return typeof pin === 'string' && PIN_PATTERN.test(pin);
}

function getConfiguredEnvPin(): string | null {
  const raw = process.env.ADMIN_PIN;
  if (!raw) return null;
  const trimmed = raw.trim();
  return PIN_PATTERN.test(trimmed) ? trimmed : null;
}

function getSessionSecret(): string {
  const envSecret = process.env.ADMIN_SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) return envSecret;

  const envPin = getConfiguredEnvPin();
  if (envPin) {
    if (cachedDerivedSecretPin !== envPin || !cachedDerivedSecretKey) {
      cachedDerivedSecretPin = envPin;
      cachedDerivedSecretKey = crypto
        .scryptSync(envPin, 'autopost-pro-admin-session-v1', 32)
        .toString('hex');
    }
    return cachedDerivedSecretKey;
  }

  return FALLBACK_SESSION_SECRET;
}

function hashPinWithSalt(pin: string, salt: string): Buffer {
  return crypto.scryptSync(pin, salt, 64);
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyPinValue(pin: string): boolean {
  if (!isValidAdminPin(pin)) return false;
  const envPin = getConfiguredEnvPin();
  if (envPin) {
    return safeEqualStrings(pin, envPin);
  }
  if (!claimedPinRecord) return false;
  const derived = hashPinWithSalt(pin, claimedPinRecord.salt);
  const stored = Buffer.from(claimedPinRecord.hashHex, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

export function getClientIp(req: AdminAuthRequest): string {
  const headers = req.headers || {};
  const forwarded = headers['x-forwarded-for'];
  const rawForwarded = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (rawForwarded && typeof rawForwarded === 'string') {
    const first = rawForwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  if (typeof req.ip === 'string' && req.ip.trim()) return req.ip.trim();
  return 'local';
}

function checkRateLimit(clientIp: string): { allowed: boolean; retryAfterSeconds: number } {
  const rec = failedAttemptsByIp.get(clientIp);
  if (!rec) return { allowed: true, retryAfterSeconds: 0 };
  const now = Date.now();
  if (rec.lockedUntil > now) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000)),
    };
  }
  if (rec.lockedUntil > 0 && rec.lockedUntil <= now) {
    failedAttemptsByIp.delete(clientIp);
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

function recordFailedAttempt(clientIp: string): { locked: boolean; remaining: number; retryAfterSeconds: number } {
  const now = Date.now();
  const prev = failedAttemptsByIp.get(clientIp);
  const nextCount = (prev && prev.lockedUntil <= now ? prev.count : 0) + 1;
  if (nextCount >= MAX_FAILED_ATTEMPTS) {
    failedAttemptsByIp.set(clientIp, {
      count: nextCount,
      lockedUntil: now + LOCKOUT_MS,
    });
    return {
      locked: true,
      remaining: 0,
      retryAfterSeconds: Math.ceil(LOCKOUT_MS / 1000),
    };
  }
  failedAttemptsByIp.set(clientIp, {
    count: nextCount,
    lockedUntil: 0,
  });
  return {
    locked: false,
    remaining: MAX_FAILED_ATTEMPTS - nextCount,
    retryAfterSeconds: 0,
  };
}

function clearFailedAttempts(clientIp: string): void {
  failedAttemptsByIp.delete(clientIp);
}

export function issueAdminSessionToken(): { token: string; expiresAt: string } {
  const exp = Date.now() + TOKEN_TTL_MS;
  const payload = {
    role: 'admin',
    iat: Date.now(),
    exp,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');
  return {
    token: `${payloadB64}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyAdminSessionToken(token: string | null | undefined): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return false;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');
  if (!safeEqualStrings(sigB64, expectedSig)) return false;

  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    if (decoded.role !== 'admin') return false;
    if (typeof decoded.exp !== 'number' || decoded.exp <= Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}

export function extractBearerToken(req: AdminAuthRequest): string | null {
  const authHeader = req.headers?.authorization ?? req.headers?.Authorization;
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function isAdminRequestAuthorized(req: AdminAuthRequest): boolean {
  const token = extractBearerToken(req);
  return verifyAdminSessionToken(token);
}

export function requireAdminAuth(req: AdminAuthRequest, res: AdminAuthResponse): boolean {
  if (isAdminRequestAuthorized(req)) {
    return true;
  }
  res.status(401).json({
    ok: false,
    error: 'Phiên quản trị không hợp lệ hoặc đã hết hạn. Vui lòng nhập lại mã PIN.',
  });
  return false;
}

export function getAdminAuthStatus(req: AdminAuthRequest): {
  configured: boolean;
  source: AdminPinSource;
  pinLength: 4 | 6 | null;
  canChangePin: boolean;
  authenticated: boolean;
} {
  const envPin = getConfiguredEnvPin();
  if (envPin) {
    return {
      configured: true,
      source: 'env',
      pinLength: envPin.length === 6 ? 6 : 4,
      canChangePin: false,
      authenticated: isAdminRequestAuthorized(req),
    };
  }
  if (claimedPinRecord) {
    return {
      configured: true,
      source: 'claimed',
      pinLength: claimedPinRecord.length,
      canChangePin: true,
      authenticated: isAdminRequestAuthorized(req),
    };
  }
  return {
    configured: false,
    source: 'unconfigured',
    pinLength: null,
    canChangePin: true,
    authenticated: false,
  };
}

export function setupInitialAdminPin(
  pin: unknown,
  confirmPin: unknown,
): { ok: true; token: string; expiresAt: string; pinLength: 4 | 6 } | { ok: false; status: number; error: string } {
  if (getConfiguredEnvPin() || claimedPinRecord) {
    return {
      ok: false,
      status: 409,
      error: 'Mã PIN quản trị đã được thiết lập trước đó.',
    };
  }
  if (!isValidAdminPin(pin)) {
    return {
      ok: false,
      status: 400,
      error: 'Mã PIN bắt buộc phải gồm đúng 4 chữ số hoặc 6 chữ số.',
    };
  }
  if (confirmPin !== undefined && pin !== confirmPin) {
    return {
      ok: false,
      status: 400,
      error: 'Mã PIN xác nhận không khớp.',
    };
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hashHex = hashPinWithSalt(pin, salt).toString('hex');
  const pinLength: 4 | 6 = pin.length === 6 ? 6 : 4;
  claimedPinRecord = {
    salt,
    hashHex,
    length: pinLength,
    updatedAt: new Date().toISOString(),
  };
  const session = issueAdminSessionToken();
  return {
    ok: true,
    token: session.token,
    expiresAt: session.expiresAt,
    pinLength,
  };
}

export function verifyAdminPinAndIssueToken(
  pin: unknown,
  clientIp: string,
):
  | { ok: true; token: string; expiresAt: string; pinLength: 4 | 6 }
  | { ok: false; status: number; error: string; retryAfterSeconds?: number; remainingAttempts?: number } {
  const rate = checkRateLimit(clientIp);
  if (!rate.allowed) {
    return {
      ok: false,
      status: 429,
      error: `Nhập sai quá nhiều lần. Vui lòng thử lại sau ${rate.retryAfterSeconds} giây.`,
      retryAfterSeconds: rate.retryAfterSeconds,
    };
  }

  const envPin = getConfiguredEnvPin();
  if (!envPin && !claimedPinRecord) {
    return {
      ok: false,
      status: 409,
      error: 'Chưa thiết lập mã PIN quản trị. Vui lòng tạo mã PIN lần đầu.',
    };
  }

  if (!isValidAdminPin(pin)) {
    return {
      ok: false,
      status: 400,
      error: 'Vui lòng nhập đúng mã PIN gồm 4 số hoặc 6 số.',
    };
  }

  if (!verifyPinValue(pin)) {
    const fail = recordFailedAttempt(clientIp);
    if (fail.locked) {
      return {
        ok: false,
        status: 429,
        error: `Sai mã PIN quá ${MAX_FAILED_ATTEMPTS} lần. Tạm khóa trong ${fail.retryAfterSeconds} giây.`,
        retryAfterSeconds: fail.retryAfterSeconds,
        remainingAttempts: 0,
      };
    }
    return {
      ok: false,
      status: 401,
      error: `Mã PIN không chính xác (còn ${fail.remaining} lần thử).`,
      remainingAttempts: fail.remaining,
    };
  }

  clearFailedAttempts(clientIp);
  const session = issueAdminSessionToken();
  const pinLength: 4 | 6 = pin.length === 6 ? 6 : 4;
  return {
    ok: true,
    token: session.token,
    expiresAt: session.expiresAt,
    pinLength,
  };
}

export function changeClaimedAdminPin(
  currentPin: unknown,
  newPin: unknown,
  confirmPin: unknown,
  clientIp: string,
): { ok: true; pinLength: 4 | 6 } | { ok: false; status: number; error: string } {
  if (getConfiguredEnvPin()) {
    return {
      ok: false,
      status: 403,
      error: 'Mã PIN đang được cấu hình cố định qua biến môi trường ADMIN_PIN trên máy chủ.',
    };
  }
  const rate = checkRateLimit(clientIp);
  if (!rate.allowed) {
    return {
      ok: false,
      status: 429,
      error: `Vui lòng thử lại sau ${rate.retryAfterSeconds} giây.`,
    };
  }
  if (!isValidAdminPin(currentPin) || !verifyPinValue(currentPin)) {
    recordFailedAttempt(clientIp);
    return {
      ok: false,
      status: 401,
      error: 'Mã PIN hiện tại không chính xác.',
    };
  }
  if (!isValidAdminPin(newPin)) {
    return {
      ok: false,
      status: 400,
      error: 'Mã PIN mới phải gồm đúng 4 chữ số hoặc 6 chữ số.',
    };
  }
  if (confirmPin !== undefined && newPin !== confirmPin) {
    return {
      ok: false,
      status: 400,
      error: 'Mã PIN xác nhận không khớp.',
    };
  }
  clearFailedAttempts(clientIp);
  const salt = crypto.randomBytes(16).toString('hex');
  const hashHex = hashPinWithSalt(newPin, salt).toString('hex');
  const pinLength: 4 | 6 = newPin.length === 6 ? 6 : 4;
  claimedPinRecord = {
    salt,
    hashHex,
    length: pinLength,
    updatedAt: new Date().toISOString(),
  };
  return { ok: true, pinLength };
}
