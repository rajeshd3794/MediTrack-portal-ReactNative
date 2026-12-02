/**
 * Cross-Platform Multi-Tier Cache Engine (Web, Android & iOS)
 *
 * Designed for 3M+ user scale:
 *  - L1: Fast O(1) in-memory LRU cache (bounded to prevent memory leaks on mobile)
 *  - L2: Persistent storage (localStorage on Web, AsyncStorage on Android/iOS)
 *  - In-flight request coalescing (prevents duplicate concurrent queries)
 *  - Unchanged login details reuse (stores ONLY salted one-way SHA-256 fingerprints,
 *    NEVER plaintext passwords, with automatic invalidation on password change/logout)
 *  - Unchanged action reuse (fingerprints read/write actions to avoid redundant DB calls)
 *  - Tag-based invalidation so mutations immediately clear stale views
 */

import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { sha256Hex } from '../db/adminCrypto';

const CACHE_PREFIX = 'mtk_cache_v2:';
const LOGIN_CACHE_PREFIX = 'mtk_auth_cache_v2:';
const MAX_L1_ENTRIES = 400;
const DEFAULT_LOGIN_TTL_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_DATA_TTL_MS = 45 * 1000; // 45 seconds

interface CacheEnvelope<T = any> {
  value: T;
  etag: string;
  expiresAt: number;
  tags: string[];
  updatedAt: number;
}

interface CachedLoginEnvelope {
  role: 'admin' | 'doctor' | 'patient';
  identifier: string;
  fingerprint: string;
  expiresAt: number;
  verifiedAt: number;
  meta?: Record<string, any>;
}

const l1Store = new Map<string, CacheEnvelope>();
const l1Tags = new Map<string, Set<string>>();
const inFlightRequests = new Map<string, Promise<any>>();

const stats = {
  hits: 0,
  misses: 0,
  authHits: 0,
  actionHits: 0,
  coalesced: 0,
  invalidations: 0,
};

function canonicalStringify(value: any): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalStringify(item)).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalStringify(value[k])).join(',') + '}';
}

export function hashPayload(value: any): string {
  return sha256Hex(canonicalStringify(value));
}

async function persistGet(key: string): Promise<string | null> {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(key);
    }
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
}

async function persistSet(key: string, value: string): Promise<void> {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, value);
      return;
    }
    await AsyncStorage.setItem(key, value);
  } catch {
    // Storage quota or private browsing fallback: L1 memory still works cleanly
  }
}

async function persistRemove(key: string): Promise<void> {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(key);
      return;
    }
    await AsyncStorage.removeItem(key);
  } catch {}
}

async function persistListKeys(prefix: string): Promise<string[]> {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      const matched: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith(prefix)) matched.push(k);
      }
      return matched;
    }
    const allKeys = await AsyncStorage.getAllKeys();
    return allKeys.filter((k) => k.startsWith(prefix));
  } catch {
    return [];
  }
}

function l1Delete(key: string) {
  const existing = l1Store.get(key);
  if (!existing) return;
  l1Store.delete(key);
  for (const tag of existing.tags) {
    const bucket = l1Tags.get(tag);
    if (bucket) {
      bucket.delete(key);
      if (bucket.size === 0) l1Tags.delete(tag);
    }
  }
}

function l1Set<T>(key: string, envelope: CacheEnvelope<T>) {
  if (l1Store.has(key)) {
    l1Delete(key);
  } else if (l1Store.size >= MAX_L1_ENTRIES) {
    const oldestKey = l1Store.keys().next().value;
    if (oldestKey) l1Delete(oldestKey);
  }
  l1Store.set(key, envelope);
  for (const tag of envelope.tags) {
    let bucket = l1Tags.get(tag);
    if (!bucket) {
      bucket = new Set<string>();
      l1Tags.set(tag, bucket);
    }
    bucket.add(key);
  }
}

export async function getCachedValue<T>(
  key: string,
  options?: { allowStale?: boolean; persistent?: boolean }
): Promise<{ value: T; etag: string; stale: boolean } | null> {
  const now = Date.now();
  const l1 = l1Store.get(key);
  if (l1) {
    const isStale = now > l1.expiresAt;
    if (!isStale || options?.allowStale) {
      // Touch for LRU ordering
      l1Store.delete(key);
      l1Store.set(key, l1);
      stats.hits += 1;
      return { value: l1.value as T, etag: l1.etag, stale: isStale };
    }
    l1Delete(key);
  }

  if (options?.persistent !== false) {
    const raw = await persistGet(`${CACHE_PREFIX}${key}`);
    if (raw) {
      try {
        const parsed: CacheEnvelope<T> = JSON.parse(raw);
        const isStale = now > parsed.expiresAt;
        if (!isStale || options?.allowStale) {
          l1Set(key, parsed);
          stats.hits += 1;
          return { value: parsed.value, etag: parsed.etag, stale: isStale };
        }
        await persistRemove(`${CACHE_PREFIX}${key}`);
      } catch {
        await persistRemove(`${CACHE_PREFIX}${key}`);
      }
    }
  }

  stats.misses += 1;
  return null;
}

export async function setCachedValue<T>(
  key: string,
  value: T,
  options?: { ttlMs?: number; tags?: string[]; persistent?: boolean; etag?: string }
): Promise<string> {
  const now = Date.now();
  const ttlMs = options?.ttlMs ?? DEFAULT_DATA_TTL_MS;
  const tags = (options?.tags || []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  const etag = options?.etag || `W/"${hashPayload(value).slice(0, 24)}"`;
  const envelope: CacheEnvelope<T> = {
    value,
    etag,
    expiresAt: now + ttlMs,
    tags,
    updatedAt: now,
  };

  l1Set(key, envelope);
  if (options?.persistent !== false) {
    await persistSet(`${CACHE_PREFIX}${key}`, JSON.stringify(envelope));
  }
  return etag;
}

export async function invalidateCacheTags(...tags: string[]): Promise<void> {
  const cleanTags = tags.map((t) => t.trim().toLowerCase()).filter(Boolean);
  const removedKeys = new Set<string>();

  for (const tag of cleanTags) {
    const bucket = l1Tags.get(tag);
    if (bucket) {
      for (const k of Array.from(bucket)) {
        l1Delete(k);
        removedKeys.add(k);
      }
      l1Tags.delete(tag);
    }
  }

  // Sweep L2 persistent entries carrying any invalidated tag
  const persistedKeys = await persistListKeys(CACHE_PREFIX);
  for (const fullKey of persistedKeys) {
    const shortKey = fullKey.slice(CACHE_PREFIX.length);
    if (removedKeys.has(shortKey)) {
      await persistRemove(fullKey);
      continue;
    }
    const raw = await persistGet(fullKey);
    if (!raw) continue;
    try {
      const parsed: CacheEnvelope = JSON.parse(raw);
      if (parsed.tags?.some((t) => cleanTags.includes(t))) {
        await persistRemove(fullKey);
        removedKeys.add(shortKey);
      }
    } catch {
      await persistRemove(fullKey);
    }
  }

  stats.invalidations += removedKeys.size;
}

/**
 * Coalesces concurrent identical async calls + caches unchanged responses.
 * When `forceRefresh` is false and a valid cache entry exists, returns immediately
 * with zero network traffic.
 */
export async function getOrFetchCached<T>(
  key: string,
  fetcher: () => Promise<T>,
  options?: {
    ttlMs?: number;
    tags?: string[];
    persistent?: boolean;
    forceRefresh?: boolean;
  }
): Promise<T> {
  if (!options?.forceRefresh) {
    const cached = await getCachedValue<T>(key, { persistent: options?.persistent });
    if (cached && !cached.stale) {
      return cached.value;
    }
  }

  const existingFlight = inFlightRequests.get(key);
  if (existingFlight) {
    stats.coalesced += 1;
    return existingFlight as Promise<T>;
  }

  const promise = (async () => {
    try {
      const fresh = await fetcher();
      await setCachedValue(key, fresh, {
        ttlMs: options?.ttlMs ?? DEFAULT_DATA_TTL_MS,
        tags: options?.tags,
        persistent: options?.persistent,
      });
      return fresh;
    } catch (err) {
      // Resilience: fall back to stale cache if cloud is temporarily unreachable
      const staleFallback = await getCachedValue<T>(key, {
        allowStale: true,
        persistent: options?.persistent,
      });
      if (staleFallback) {
        return staleFallback.value;
      }
      throw err;
    } finally {
      inFlightRequests.delete(key);
    }
  })();

  inFlightRequests.set(key, promise);
  return promise;
}

/**
 * Reuses unchanged action results (reads or idempotent writes) when the same action
 * + identical payload is triggered within `ttlMs`, preventing redundant database writes
 * and repeated network calls from Web, Android, and iOS clients.
 */
export async function runCachedAction<T>(
  actionName: string,
  payload: any,
  executor: () => Promise<T>,
  options?: { ttlMs?: number; tags?: string[]; force?: boolean }
): Promise<{ result: T; fromCache: boolean }> {
  const payloadHash = hashPayload(payload);
  const cacheKey = `action:${actionName}:${payloadHash.slice(0, 28)}`;

  if (!options?.force) {
    const cached = await getCachedValue<T>(cacheKey, { persistent: false });
    if (cached && !cached.stale) {
      stats.actionHits += 1;
      return { result: cached.value, fromCache: true };
    }
  }

  const result = await executor();
  await setCachedValue(cacheKey, result, {
    ttlMs: options?.ttlMs ?? 30_000,
    tags: [...(options?.tags || []), `action:${actionName}`],
    persistent: false,
  });
  return { result, fromCache: false };
}

// --- Unchanged Login Details Reuse (Zero Plaintext Storage) ---

function computeLoginFingerprint(
  role: 'admin' | 'doctor' | 'patient',
  identifier: string,
  credentialHash: string
): string {
  const cleanId = identifier.trim().toLowerCase();
  return sha256Hex(`mtk_login_v2:${role}:${cleanId}:${credentialHash}`);
}

export async function verifyCachedLogin(
  role: 'admin' | 'doctor' | 'patient',
  identifier: string,
  credentialHash: string
): Promise<{ matched: boolean; meta?: Record<string, any> }> {
  const cleanId = identifier.trim().toLowerCase();
  if (!cleanId || !credentialHash) return { matched: false };

  const storageKey = `${LOGIN_CACHE_PREFIX}${role}:${cleanId}`;
  const expectedFingerprint = computeLoginFingerprint(role, cleanId, credentialHash);

  const l1 = l1Store.get(storageKey);
  if (l1 && Date.now() <= l1.expiresAt) {
    const env = l1.value as CachedLoginEnvelope;
    if (env.fingerprint === expectedFingerprint) {
      stats.hits += 1;
      stats.authHits += 1;
      return { matched: true, meta: env.meta };
    }
  }

  const raw = await persistGet(storageKey);
  if (!raw) return { matched: false };
  try {
    const env: CachedLoginEnvelope = JSON.parse(raw);
    if (Date.now() > env.expiresAt) {
      await persistRemove(storageKey);
      return { matched: false };
    }
    if (env.fingerprint === expectedFingerprint) {
      l1Set(storageKey, {
        value: env,
        etag: env.fingerprint.slice(0, 16),
        expiresAt: env.expiresAt,
        tags: [`auth:${role}`, `auth:${role}:${cleanId}`],
        updatedAt: env.verifiedAt,
      });
      stats.hits += 1;
      stats.authHits += 1;
      return { matched: true, meta: env.meta };
    }
  } catch {
    await persistRemove(storageKey);
  }
  return { matched: false };
}

export async function storeCachedLogin(
  role: 'admin' | 'doctor' | 'patient',
  identifier: string,
  credentialHash: string,
  meta?: Record<string, any>,
  ttlMs: number = DEFAULT_LOGIN_TTL_MS
): Promise<void> {
  const cleanId = identifier.trim().toLowerCase();
  if (!cleanId || !credentialHash) return;

  const now = Date.now();
  const fingerprint = computeLoginFingerprint(role, cleanId, credentialHash);
  const env: CachedLoginEnvelope = {
    role,
    identifier: cleanId,
    fingerprint,
    expiresAt: now + ttlMs,
    verifiedAt: now,
    meta,
  };
  const storageKey = `${LOGIN_CACHE_PREFIX}${role}:${cleanId}`;
  l1Set(storageKey, {
    value: env,
    etag: fingerprint.slice(0, 16),
    expiresAt: env.expiresAt,
    tags: [`auth:${role}`, `auth:${role}:${cleanId}`],
    updatedAt: now,
  });
  await persistSet(storageKey, JSON.stringify(env));
}

export async function invalidateLoginCache(
  role: 'admin' | 'doctor' | 'patient',
  identifier?: string
): Promise<void> {
  if (identifier) {
    const cleanId = identifier.trim().toLowerCase();
    const storageKey = `${LOGIN_CACHE_PREFIX}${role}:${cleanId}`;
    l1Delete(storageKey);
    await persistRemove(storageKey);
    await invalidateCacheTags(`auth:${role}:${cleanId}`);
    return;
  }

  const prefix = `${LOGIN_CACHE_PREFIX}${role}:`;
  const keys = await persistListKeys(prefix);
  for (const k of keys) {
    l1Delete(k);
    await persistRemove(k);
  }
  await invalidateCacheTags(`auth:${role}`);
}

export function getCacheStats() {
  const total = stats.hits + stats.misses;
  const hitRatioPercent = total > 0 ? Math.round((stats.hits / total) * 1000) / 10 : 0;
  return {
    l1Entries: l1Store.size,
    maxL1Entries: MAX_L1_ENTRIES,
    hits: stats.hits,
    misses: stats.misses,
    authHits: stats.authHits,
    actionHits: stats.actionHits,
    coalescedRequests: stats.coalesced,
    invalidations: stats.invalidations,
    hitRatioPercent,
  };
}
