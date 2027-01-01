export interface QuotaPool {
  poolType: string;
  label: string;
  shortLabel: string;
  usedPercent: number;
  remainingPercent: number;
  remainingCredits: string | null;
  refreshesAt: string | null;
}

export interface QuotaSnapshot {
  pools: QuotaPool[];
  fetchedAt: number;
}

export interface ResetTimeParts {
  relative: string;
  clock: string;
}

interface RawQuotaPool {
  poolType?: unknown;
  percentageUsed?: unknown;
  remainingCredits?: unknown;
  gxu?: {
    windowRefreshesAt?: unknown;
  } | null;
  windowRefreshesAt?: unknown;
}

const ACCOUNT_PREFIX_REGEX = /^(\/u\/\d+)\//;
const QUOTA_STORAGE_KEY = 'gemini_ext_quota_snapshot_v1';
export const QUOTA_CACHE_TTL_MS = 3 * 60 * 1000;
const MIN_FETCH_INTERVAL_MS = 12 * 1000;

const POOL_META: Record<string, { label: string; shortLabel: string; order: number }> = {
  GXU_FIVE_HOURLY: { label: '当前用量', shortLabel: '当前', order: 1 },
  GXU_DAILY: { label: '每日限额', shortLabel: '今日', order: 2 },
  GXU_WEEKLY: { label: '每周限额', shortLabel: '每周', order: 3 },
};

const VISIBLE_POOL_TYPES = new Set(Object.keys(POOL_META));

let inFlightFetch: Promise<QuotaSnapshot | null> | null = null;
let lastFetchAttemptAt = 0;

export function buildUsagePath(): string {
  const match = window.location.pathname.match(ACCOUNT_PREFIX_REGEX);
  const prefix = match ? match[1] : '';
  return `${prefix}/usage`;
}

function getPoolMeta(poolType: string): { label: string; shortLabel: string; order: number } {
  const preset = POOL_META[poolType];
  if (preset) return preset;
  const fallback = poolType.replace(/^GXU_/, '').replace(/_/g, ' ');
  return { label: fallback || '其他限额', shortLabel: fallback || '其他', order: 99 };
}

export function filterDisplayPools(pools: QuotaPool[]): QuotaPool[] {
  const known = pools
    .filter((pool) => VISIBLE_POOL_TYPES.has(pool.poolType))
    .map((pool) => ({
      ...pool,
      label: getPoolMeta(pool.poolType).label,
      shortLabel: getPoolMeta(pool.poolType).shortLabel,
    }))
    .sort((a, b) => getPoolMeta(a.poolType).order - getPoolMeta(b.poolType).order);

  if (known.length > 0) return known;
  return pools.filter((pool) => Boolean(pool.refreshesAt));
}

function normalizePool(raw: RawQuotaPool): QuotaPool | null {
  if (typeof raw.poolType !== 'string' || !raw.poolType) return null;

  const rawPct = Number(raw.percentageUsed);
  if (!Number.isFinite(rawPct)) return null;

  const usedRatio = rawPct > 1 ? rawPct : rawPct * 100;
  const usedPercent = Math.min(100, Math.max(0, Math.round(usedRatio)));
  const remainingPercent = Math.max(0, 100 - usedPercent);

  const rawCredits = raw.remainingCredits;
  const remainingCredits =
    rawCredits !== undefined && rawCredits !== null && String(rawCredits).trim() !== ''
      ? String(rawCredits).trim()
      : null;

  const refreshesRaw = raw.gxu?.windowRefreshesAt ?? raw.windowRefreshesAt;
  const refreshesAt =
    typeof refreshesRaw === 'string' && refreshesRaw.trim() !== ''
      ? refreshesRaw.trim()
      : null;

  const meta = getPoolMeta(raw.poolType);

  return {
    poolType: raw.poolType,
    label: meta.label,
    shortLabel: meta.shortLabel,
    usedPercent,
    remainingPercent,
    remainingCredits,
    refreshesAt,
  };
}

function extractBalancedJsonArray(source: string): string | null {
  if (source[0] !== '[') return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(0, i + 1);
      }
    }
  }

  return null;
}

function unescapeByLevel(text: string, backslashCount: number): string {
  let result = text;
  const passes = Math.min(2, Math.max(0, Math.ceil(backslashCount / 2)));
  for (let i = 0; i < passes; i += 1) {
    result = result.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return result;
}

function parsePoolsViaRegexFallback(html: string): RawQuotaPool[] {
  const firstAnchor = html.indexOf('percentageUsed');
  if (firstAnchor === -1) return [];

  const lastAnchor = html.lastIndexOf('percentageUsed');
  const start = Math.max(0, firstAnchor - 1024);
  const end = Math.min(html.length, lastAnchor + 2048);
  const snippet = html.slice(start, end).replace(/\\+"/g, '"');

  const results: RawQuotaPool[] = [];
  const seen = new Set<string>();
  const regex =
    /"poolType"\s*:\s*"([A-Z0-9_]+)"[^}]*?"percentageUsed"\s*:\s*([0-9.]+)(?:[^}]*?"remainingCredits"\s*:\s*"?([0-9]+)"?)?(?:[^}]*?"windowRefreshesAt"\s*:\s*"([^"]+)")?/g;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(snippet)) !== null) {
    const poolType = match[1];
    if (seen.has(poolType)) continue;
    seen.add(poolType);
    results.push({
      poolType,
      percentageUsed: Number(match[2]),
      remainingCredits: match[3] ?? null,
      windowRefreshesAt: match[4] ?? null,
    });
  }

  return results;
}
export function extractPoolsFromUsageHtml(html: string): QuotaPool[] {
  let rawPools: RawQuotaPool[] = [];

  const poolKeyRegex = /(\\*)"pools\1"\s*:\s*\[/g;
  let match: RegExpExecArray | null;

  while ((match = poolKeyRegex.exec(html)) !== null) {
    const backslashCount = match[1].length;
    const arrayStart = match.index + match[0].length - 1;
    const chunk = html.slice(arrayStart, arrayStart + 8000);
    const decoded = backslashCount > 0 ? unescapeByLevel(chunk, backslashCount) : chunk;
    const jsonArray = extractBalancedJsonArray(decoded);
    if (!jsonArray || !jsonArray.includes('percentageUsed')) continue;

    try {
      const parsed = JSON.parse(jsonArray);
      if (Array.isArray(parsed) && parsed.length > 0) {
        rawPools = parsed as RawQuotaPool[];
        break;
      }
    } catch {
      // 继续尝试下一个候选或走正则兜底
    }
  }

  if (rawPools.length === 0) {
    rawPools = parsePoolsViaRegexFallback(html);
  }

  const deduped = new Map<string, QuotaPool>();
  for (const item of rawPools) {
    const normalized = normalizePool(item);
    if (!normalized) continue;
    if (!deduped.has(normalized.poolType)) {
      deduped.set(normalized.poolType, normalized);
    }
  }

  return filterDisplayPools(Array.from(deduped.values()));
}

export function pickPrimaryPool(pools: QuotaPool[]): QuotaPool | null {
  const visible = filterDisplayPools(pools);
  if (visible.length === 0) return null;
  return (
    visible.find((p) => p.poolType === 'GXU_FIVE_HOURLY') ??
    visible.find((p) => p.poolType === 'GXU_DAILY') ??
    visible[0]
  );
}

export async function loadCachedQuota(): Promise<QuotaSnapshot | null> {
  try {
    let data: QuotaSnapshot | null = null;
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const result = await chrome.storage.local.get(QUOTA_STORAGE_KEY);
      const stored = result?.[QUOTA_STORAGE_KEY] as QuotaSnapshot | undefined;
      if (stored && Array.isArray(stored.pools)) {
        data = stored;
      }
    } else {
      const raw = window.localStorage.getItem(QUOTA_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as QuotaSnapshot;
        if (parsed && Array.isArray(parsed.pools)) {
          data = parsed;
        }
      }
    }

    if (!data) return null;
    const filtered = filterDisplayPools(data.pools);
    return filtered.length > 0 ? { ...data, pools: filtered } : null;
  } catch {
    return null;
  }
}

async function saveCachedQuota(snapshot: QuotaSnapshot): Promise<void> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [QUOTA_STORAGE_KEY]: snapshot });
      return;
    }
    window.localStorage.setItem(QUOTA_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // 忽略存储写入异常
  }
}

export function subscribeQuotaCache(
  callback: (snapshot: QuotaSnapshot) => void,
): () => void {
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ): void => {
      if (areaName !== 'local') return;
      const change = changes[QUOTA_STORAGE_KEY];
      const next = change?.newValue as QuotaSnapshot | undefined;
      if (next && Array.isArray(next.pools)) {
        const filtered = filterDisplayPools(next.pools);
        if (filtered.length > 0) {
          callback({ ...next, pools: filtered });
        }
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => {
      chrome.storage.onChanged.removeListener(listener);
    };
  }

  return () => {};
}

export async function fetchLiveQuota(options?: {
  force?: boolean;
}): Promise<QuotaSnapshot | null> {
  const force = Boolean(options?.force);

  if (inFlightFetch) {
    return inFlightFetch;
  }

  const now = Date.now();
  if (!force && now - lastFetchAttemptAt < MIN_FETCH_INTERVAL_MS) {
    return loadCachedQuota();
  }

  lastFetchAttemptAt = now;

  inFlightFetch = (async () => {
    try {
      const response = await fetch(buildUsagePath(), {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      if (!response.ok) return null;

      const html = await response.text();
      const pools = extractPoolsFromUsageHtml(html);
      if (pools.length === 0) return null;

      const snapshot: QuotaSnapshot = {
        pools,
        fetchedAt: Date.now(),
      };
      await saveCachedQuota(snapshot);
      return snapshot;
    } catch {
      return null;
    } finally {
      inFlightFetch = null;
    }
  })();

  return inFlightFetch;
}

export function formatResetParts(
  iso: string | null,
  nowMs: number = Date.now(),
): ResetTimeParts {
  if (!iso) return { relative: '', clock: '' };
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return { relative: '', clock: '' };

  const now = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  const timeStr = `${pad(target.getHours())}:${pad(target.getMinutes())}`;

  const isSameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();

  const clock = isSameDay
    ? timeStr
    : `${target.getMonth() + 1}月${target.getDate()}日 ${timeStr}`;

  const diffMs = target.getTime() - nowMs;
  if (diffMs <= 0) {
    return { relative: '即将重置', clock };
  }

  const totalMinutes = Math.ceil(diffMs / 60000);
  if (totalMinutes < 60) {
    return { relative: `${totalMinutes}分钟后重置`, clock };
  }

  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 24) {
    const span = mins > 0 ? `${hours}小时${mins}分` : `${hours}小时`;
    return { relative: `${span}后重置`, clock };
  }

  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  const span = remHours > 0 ? `${days}天${remHours}小时` : `${days}天`;
  return { relative: `${span}后重置`, clock };
}

export function formatUpdatedAgo(fetchedAt: number, nowMs: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - fetchedAt) / 1000));
  if (diffSec < 45) return '刚刚';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}分钟前`;
  const hours = Math.floor(mins / 60);
  return `${hours}小时前`;
}