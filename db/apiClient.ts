/**
 * High-Scale Resilient API Client (Web, Android & iOS)
 *
 * Features for 3M+ users:
 *  - Client-side load balancing across configured API server pools (EXPO_PUBLIC_API_URLS)
 *  - Automatic per-node circuit breaker + latency-aware failover
 *  - ETag / If-None-Match (HTTP 304 Not Modified) caching via cacheService
 *  - Automatic Idempotency-Key & security headers (X-Client-Platform, X-Request-Nonce)
 *  - Exponential backoff with jitter on transient 429/502/503/504 errors
 *  - Strict AbortController timeout so UI never freezes on dead connections
 */

import { Platform } from 'react-native';
import { getCachedValue, setCachedValue, hashPayload } from '../services/cacheService';
import { detectSecurityThreat } from '../services/securityService';

const DEFAULT_API_BASE_URL = 'https://meditrack-portal.loca.lt/api/v1';
const API_KEY = process.env.EXPO_PUBLIC_MEDITRACK_API_KEY || 'mtk_live_48f98c8dfa42k3jds8dj23kx1';

const RAW_POOL: string[] = (process.env.EXPO_PUBLIC_API_URLS || DEFAULT_API_BASE_URL)
  .split(',')
  .map((u: string) => u.trim().replace(/\/+$/, ''))
  .filter(Boolean);

interface ApiNodeState {
  url: string;
  ewmaLatencyMs: number;
  consecutiveFailures: number;
  circuitOpenUntil: number;
}

const apiPool: ApiNodeState[] = RAW_POOL.map((url: string) => ({
  url,
  ewmaLatencyMs: 50,
  consecutiveFailures: 0,
  circuitOpenUntil: 0,
}));

const CLIENT_ID = `mtk_${Platform.OS}_${Math.random().toString(36).slice(2, 10)}`;

function selectBestApiNode(excludeUrls: Set<string>): ApiNodeState {
  const now = Date.now();
  const healthy = apiPool.filter(
    (n) => !excludeUrls.has(n.url) && now >= n.circuitOpenUntil
  );
  if (healthy.length > 0) {
    healthy.sort((a, b) => a.ewmaLatencyMs - b.ewmaLatencyMs);
    return healthy[0];
  }
  const fallback = apiPool.find((n) => !excludeUrls.has(n.url)) || apiPool[0];
  return fallback;
}

function recordNodeSuccess(node: ApiNodeState, latencyMs: number) {
  node.consecutiveFailures = 0;
  node.circuitOpenUntil = 0;
  node.ewmaLatencyMs = node.ewmaLatencyMs * 0.75 + Math.max(latencyMs, 5) * 0.25;
}

function recordNodeFailure(node: ApiNodeState) {
  node.consecutiveFailures += 1;
  if (node.consecutiveFailures >= 3) {
    node.circuitOpenUntil = Date.now() + 30_000;
  }
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export const getApiPoolStatus = () =>
  apiPool.map((n) => ({
    url: n.url,
    ewmaLatencyMs: Math.round(n.ewmaLatencyMs),
    healthy: Date.now() >= n.circuitOpenUntil,
    consecutiveFailures: n.consecutiveFailures,
  }));

export const apiFetch = async (
  endpoint: string,
  options: RequestInit & { cacheTtlMs?: number; bypassCache?: boolean } = {}
) => {
  const method = (options.method || 'GET').toUpperCase();
  const bodyStr = typeof options.body === 'string' ? options.body : '';

  // Client-side security guard before transmitting payload
  if (detectSecurityThreat(endpoint) || (bodyStr && detectSecurityThreat(bodyStr))) {
    return {
      data: null,
      error: new Error('Request blocked by MediTrack Client Security Shield.'),
    };
  }

  const cacheKey = `api:${method}:${endpoint}`;
  let cachedEntry: { value: any; etag: string; stale: boolean } | null = null;
  if (method === 'GET' && !options.bypassCache) {
    cachedEntry = await getCachedValue<any>(cacheKey, { allowStale: true, persistent: true });
    if (cachedEntry && !cachedEntry.stale) {
      return { data: cachedEntry.value, error: null, fromCache: true };
    }
  }

  const reqHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${API_KEY}`,
    'Bypass-Tunnel-Reminder': 'true',
    'X-Client-Platform': Platform.OS,
    'X-Client-Id': CLIENT_ID,
    'X-Request-Nonce': `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    ...(options.headers as Record<string, string> | undefined),
  };

  if (method === 'GET' && cachedEntry?.etag) {
    reqHeaders['If-None-Match'] = cachedEntry.etag;
  }
  if ((method === 'POST' || method === 'PUT') && !reqHeaders['Idempotency-Key']) {
    reqHeaders['Idempotency-Key'] = hashPayload({ endpoint, method, bodyStr }).slice(0, 32);
  }

  const triedUrls = new Set<string>();
  const maxAttempts = Math.min(Math.max(apiPool.length, 1) + 1, 3);
  let lastError: any = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const node = selectBestApiNode(triedUrls);
    triedUrls.add(node.url);
    const start = Date.now();

    try {
      const response = await fetchWithTimeout(
        `${node.url}${endpoint}`,
        { ...options, method, headers: reqHeaders },
        8000
      );
      const elapsed = Date.now() - start;

      // HTTP 304 Not Modified: reuse cached payload cleanly with zero JSON re-transfer
      if (response.status === 304 && cachedEntry) {
        recordNodeSuccess(node, elapsed);
        await setCachedValue(cacheKey, cachedEntry.value, {
          ttlMs: options.cacheTtlMs ?? 30_000,
          etag: cachedEntry.etag,
          tags: ['api'],
        });
        return { data: cachedEntry.value, error: null, fromCache: true };
      }

      if ([429, 502, 503, 504].includes(response.status)) {
        recordNodeFailure(node);
        const retryAfter = parseInt(response.headers.get('Retry-After') || '0', 10);
        const jitterMs = Math.min(2000, (retryAfter > 0 ? retryAfter * 1000 : 150 * Math.pow(2, attempt)) + Math.random() * 100);
        await new Promise((r) => setTimeout(r, jitterMs));
        lastError = new Error(`Transient API error (${response.status})`);
        continue;
      }

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.detail || data.error || `API Request Failed (${response.status})`);
      }

      recordNodeSuccess(node, elapsed);

      if (method === 'GET') {
        const etag = response.headers.get('ETag') || undefined;
        await setCachedValue(cacheKey, data, {
          ttlMs: options.cacheTtlMs ?? 30_000,
          etag,
          tags: ['api'],
        });
      }

      return { data, error: null, fromCache: false };
    } catch (error: any) {
      recordNodeFailure(node);
      lastError = error;
    }
  }

  // Graceful stale cache fallback when all API nodes are temporarily unreachable
  if (method === 'GET' && cachedEntry) {
    return { data: cachedEntry.value, error: null, fromCache: true };
  }

  return { data: null, error: lastError || new Error('API request failed') };
};
