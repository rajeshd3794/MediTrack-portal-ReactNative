/**
 * Cross-Platform Application Security Shield (Web, Android & iOS)
 *
 * Defense-in-depth layer protecting MediTrack clients against attacks:
 *  - Input threat inspection blocking XSS, SQLi, path traversal, command injection, null bytes
 *  - Progressive client-side brute-force lockout on Admin, Doctor & Patient logins
 *  - Tamper-resistant SHA-256 signed session tokens with 24h expiry validation
 *  - Safe URL validation & live security telemetry
 */

import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { sha256Hex } from '../db/adminCrypto';

const LOCKOUT_PREFIX = 'mtk_lockout_v1:';
const SESSION_PREFIX = 'mtk_sec_session_v2:';
const SESSION_SIGNING_SALT = 'mtk_shield_session_2026_v2';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const THREAT_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  {
    name: 'xss_injection',
    regex: /(<\s*script\b|<\/\s*script|javascript\s*:|on(error|load|click|focus|mouseover)\s*=|<\s*iframe\b|<\s*svg[^>]*onload)/i,
  },
  {
    name: 'sql_injection',
    regex: /(\bunion\s+(all\s+)?select\b|;\s*(drop|truncate|alter|delete)\s+table|\bor\s+1\s*=\s*1\b|\bsleep\s*\(\s*\d+|\bbenchmark\s*\()/i,
  },
  {
    name: 'path_traversal',
    regex: /(\.\.\/|\.\.\\|%2e%2e%2f|\/etc\/passwd)/i,
  },
  {
    name: 'command_injection',
    regex: /(;\s*(rm|wget|curl|bash|sh|powershell)\s+|\|\s*(bash|sh|cmd)\b)/i,
  },
  {
    name: 'null_byte_injection',
    regex: /(\x00|%00)/,
  },
];

let blockedAttackCount = 0;

async function storageGet(key: string): Promise<string | null> {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(key);
    }
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
}

async function storageSet(key: string, val: string): Promise<void> {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, val);
    }
    await AsyncStorage.setItem(key, val);
  } catch {}
}

async function storageRemove(key: string): Promise<void> {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(key);
    }
    await AsyncStorage.removeItem(key);
  } catch {}
}

/**
 * Inspects any user-provided text for XSS, SQLi, traversal, or control-byte exploits.
 */
export function detectSecurityThreat(value: string): string | null {
  if (!value || typeof value !== 'string') return null;
  if (value.length > 4000) return 'oversized_payload';
  for (const rule of THREAT_PATTERNS) {
    if (rule.regex.test(value)) {
      blockedAttackCount += 1;
      return rule.name;
    }
  }
  return null;
}

/**
 * Throws a clear security error if a field contains an exploit vector.
 */
export function assertSafeInput(value: string, fieldLabel = 'Input'): string {
  const threat = detectSecurityThreat(value);
  if (threat) {
    throw new Error(`Blocked unsafe characters in ${fieldLabel} (${threat}).`);
  }
  return sanitizeStrict(value);
}

/**
 * Strict XSS/control-byte sanitizer suitable for all Web, Android, and iOS forms.
 */
export function sanitizeStrict(val: string, maxLen = 500): string {
  if (typeof val !== 'string') return '';
  return val
    .replace(/\x00/g, '')
    .replace(/[<>]/g, '')
    .replace(/javascript:/gi, '')
    .trim()
    .slice(0, maxLen);
}

// --- Progressive Brute-Force Lockout Protection ---

interface LockoutRecord {
  failures: number;
  windowStart: number;
  lockedUntil: number;
}

export async function checkLoginRateLimit(
  role: 'admin' | 'doctor' | 'patient',
  identifier: string
): Promise<{ allowed: boolean; remainingSeconds: number }> {
  const cleanId = identifier.trim().toLowerCase() || 'global';
  const key = `${LOCKOUT_PREFIX}${role}:${cleanId}`;
  const raw = await storageGet(key);
  if (!raw) return { allowed: true, remainingSeconds: 0 };

  try {
    const rec: LockoutRecord = JSON.parse(raw);
    const now = Date.now();
    if (rec.lockedUntil > now) {
      return {
        allowed: false,
        remainingSeconds: Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000)),
      };
    }
    if (now - rec.windowStart > 10 * 60 * 1000) {
      await storageRemove(key);
    }
  } catch {
    await storageRemove(key);
  }
  return { allowed: true, remainingSeconds: 0 };
}

export async function recordFailedLoginAttempt(
  role: 'admin' | 'doctor' | 'patient',
  identifier: string
): Promise<{ locked: boolean; lockoutSeconds: number; attempts: number }> {
  const cleanId = identifier.trim().toLowerCase() || 'global';
  const key = `${LOCKOUT_PREFIX}${role}:${cleanId}`;
  const now = Date.now();
  let rec: LockoutRecord = { failures: 0, windowStart: now, lockedUntil: 0 };

  const raw = await storageGet(key);
  if (raw) {
    try {
      const parsed: LockoutRecord = JSON.parse(raw);
      if (now - parsed.windowStart <= 10 * 60 * 1000) {
        rec = parsed;
      }
    } catch {}
  }

  rec.failures += 1;
  let lockoutSeconds = 0;
  if (rec.failures >= 10) {
    lockoutSeconds = 300;
  } else if (rec.failures >= 8) {
    lockoutSeconds = 120;
  } else if (rec.failures >= 5) {
    lockoutSeconds = 30;
  }

  if (lockoutSeconds > 0) {
    rec.lockedUntil = now + lockoutSeconds * 1000;
    blockedAttackCount += 1;
  }

  await storageSet(key, JSON.stringify(rec));
  return { locked: lockoutSeconds > 0, lockoutSeconds, attempts: rec.failures };
}

export async function clearFailedLoginAttempts(
  role: 'admin' | 'doctor' | 'patient',
  identifier: string
): Promise<void> {
  const cleanId = identifier.trim().toLowerCase() || 'global';
  await storageRemove(`${LOCKOUT_PREFIX}${role}:${cleanId}`);
}

// --- Tamper-Resistant Signed Session Envelopes ---

interface SignedSession {
  role: 'admin' | 'doctor' | 'patient';
  subject: string;
  platform: string;
  issuedAt: number;
  expiresAt: number;
  nonce: string;
  sig: string;
}

function signSessionFields(
  role: string,
  subject: string,
  platform: string,
  issuedAt: number,
  expiresAt: number,
  nonce: string
): string {
  return sha256Hex(`${SESSION_SIGNING_SALT}:${role}:${subject}:${platform}:${issuedAt}:${expiresAt}:${nonce}`);
}

export async function createSecureSession(
  role: 'admin' | 'doctor' | 'patient',
  subject: string,
  ttlMs: number = SESSION_TTL_MS
): Promise<string> {
  const cleanSubject = sanitizeStrict(subject, 160).toLowerCase();
  const issuedAt = Date.now();
  const expiresAt = issuedAt + ttlMs;
  const nonce = sha256Hex(`${issuedAt}:${Math.random()}:${cleanSubject}`).slice(0, 16);
  const platform = Platform.OS;
  const sig = signSessionFields(role, cleanSubject, platform, issuedAt, expiresAt, nonce);

  const envelope: SignedSession = {
    role,
    subject: cleanSubject,
    platform,
    issuedAt,
    expiresAt,
    nonce,
    sig,
  };

  await storageSet(`${SESSION_PREFIX}${role}`, JSON.stringify(envelope));
  return `mtk_v2_${sig.slice(0, 24)}_${expiresAt}`;
}

export async function verifySecureSession(
  role: 'admin' | 'doctor' | 'patient'
): Promise<{ valid: boolean; subject?: string; expiresAt?: number }> {
  const raw = await storageGet(`${SESSION_PREFIX}${role}`);
  if (!raw) return { valid: false };

  try {
    const env: SignedSession = JSON.parse(raw);
    if (env.role !== role || !env.subject || Date.now() > env.expiresAt) {
      await storageRemove(`${SESSION_PREFIX}${role}`);
      return { valid: false };
    }
    const expected = signSessionFields(
      env.role,
      env.subject,
      env.platform,
      env.issuedAt,
      env.expiresAt,
      env.nonce
    );
    if (expected !== env.sig) {
      blockedAttackCount += 1;
      await storageRemove(`${SESSION_PREFIX}${role}`);
      return { valid: false };
    }
    return { valid: true, subject: env.subject, expiresAt: env.expiresAt };
  } catch {
    await storageRemove(`${SESSION_PREFIX}${role}`);
    return { valid: false };
  }
}

export async function clearSecureSession(role: 'admin' | 'doctor' | 'patient'): Promise<void> {
  await storageRemove(`${SESSION_PREFIX}${role}`);
}

export function getSecurityShieldStats() {
  return {
    platform: Platform.OS,
    wafInputGuardActive: true,
    bruteForceShieldActive: true,
    signedSessionsActive: true,
    blockedThreatsCount: blockedAttackCount,
  };
}
