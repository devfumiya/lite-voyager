<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { ThemeMode } from '../types';
import {
  buildUsagePath,
  fetchLiveQuota,
  filterDisplayPools,
  formatResetParts,
  formatUpdatedAgo,
  loadCachedQuota,
  QUOTA_CACHE_TTL_MS,
  subscribeQuotaCache,
  type QuotaPool,
  type QuotaSnapshot,
  type ResetTimeParts,
} from '../utils/quota';

const RING_RADIUS = 7;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const POST_SEND_REFRESH_DELAY_MS = 6000;
const AUTO_POLL_INTERVAL_MS = 5 * 60 * 1000;
const CROSS_TAB_FRESH_THRESHOLD_MS = 4 * 60 * 1000;

type ToneLevel = 'normal' | 'warn' | 'danger';

interface DisplayPoolItem {
  pool: QuotaPool;
  tone: ToneLevel;
  resetParts: ResetTimeParts | null;
}

const props = defineProps<{
  chatId: string | null;
  theme: ThemeMode;
}>();

const snapshot = shallowRef<QuotaSnapshot | null>(null);
const isLoading = ref(false);
const isHovered = ref(false);
const isPinnedOpen = ref(false);
const nowTick = ref(Date.now());
const rootRef = ref<HTMLElement | null>(null);

let unsubscribeCache: (() => void) | null = null;
let domObserver: MutationObserver | null = null;
let hoverCloseTimer: number | null = null;
let postSendTimer: number | null = null;
let resetTimer: number | null = null;
let pollIntervalId: number | null = null;
let clockIntervalId: number | null = null;
let queryCheckRafId: number | null = null;
let pinnedListenersBound = false;
let lastKnownQueryCount = 0;
let routeSettledAt = Date.now();

function getPoolTone(remainingPercent: number): ToneLevel {
  if (remainingPercent <= 10) return 'danger';
  if (remainingPercent <= 25) return 'warn';
  return 'normal';
}

const displayPools = computed(() =>
  snapshot.value ? filterDisplayPools(snapshot.value.pools) : [],
);

const displayPoolItems = computed<DisplayPoolItem[]>(() => {
  const tick = nowTick.value;
  return displayPools.value.map((pool) => ({
    pool,
    tone: getPoolTone(pool.remainingPercent),
    resetParts: pool.refreshesAt ? formatResetParts(pool.refreshesAt, tick) : null,
  }));
});

const primaryPool = computed(() => {
  const visible = displayPools.value;
  if (visible.length === 0) return null;
  return (
    visible.find((p) => p.poolType === 'GXU_FIVE_HOURLY') ??
    visible.find((p) => p.poolType === 'GXU_DAILY') ??
    visible[0]
  );
});

const isPanelOpen = computed(() => isPinnedOpen.value || isHovered.value);

const primaryTone = computed<ToneLevel>(() =>
  getPoolTone(primaryPool.value?.remainingPercent ?? 100),
);

const ringDashOffset = computed(() => {
  const pct = primaryPool.value?.remainingPercent ?? 0;
  return RING_CIRCUMFERENCE * (1 - pct / 100);
});

const ringStroke = computed(() => {
  if (primaryTone.value === 'danger') return 'var(--gqb-danger)';
  if (primaryTone.value === 'warn') return 'var(--gqb-warn)';
  return 'url(#gqb-gemini-grad)';
});

const updatedLabel = computed(() => {
  if (!snapshot.value) return '';
  return formatUpdatedAgo(snapshot.value.fetchedAt, nowTick.value);
});

function scheduleNextResetRefresh(): void {
  if (resetTimer !== null) {
    window.clearTimeout(resetTimer);
    resetTimer = null;
  }
  const iso = primaryPool.value?.refreshesAt;
  if (!iso) return;

  const targetMs = new Date(iso).getTime();
  if (Number.isNaN(targetMs)) return;

  const delay = targetMs - Date.now() + 5000;
  if (delay > 0 && delay <= 6 * 60 * 60 * 1000) {
    resetTimer = window.setTimeout(() => {
      resetTimer = null;
      void refreshQuota(true);
    }, delay);
  }
}

async function refreshQuota(force: boolean = false): Promise<void> {
  if (isLoading.value) return;

  // 非强制轮询时，若其他标签页在 4 分钟内已更新过本地缓存，直接跳过本次网络请求
  if (
    !force &&
    snapshot.value &&
    Date.now() - snapshot.value.fetchedAt < CROSS_TAB_FRESH_THRESHOLD_MS
  ) {
    return;
  }

  isLoading.value = true;
  try {
    const next = await fetchLiveQuota({ force });
    if (next) {
      snapshot.value = next;
      nowTick.value = Date.now();
      scheduleNextResetRefresh();
    }
  } finally {
    isLoading.value = false;
  }
}

function clearHoverCloseTimer(): void {
  if (hoverCloseTimer !== null) {
    window.clearTimeout(hoverCloseTimer);
    hoverCloseTimer = null;
  }
}

function handleMouseEnter(): void {
  clearHoverCloseTimer();
  isHovered.value = true;
}

function handleMouseLeave(): void {
  clearHoverCloseTimer();
  hoverCloseTimer = window.setTimeout(() => {
    hoverCloseTimer = null;
    isHovered.value = false;
  }, 160);
}

function togglePin(): void {
  isPinnedOpen.value = !isPinnedOpen.value;
}

function openUsagePage(): void {
  window.open(buildUsagePath(), '_blank', 'noopener');
}

function handleWindowPointerDown(event: PointerEvent): void {
  const path = event.composedPath();
  if (rootRef.value && path.includes(rootRef.value)) return;
  isPinnedOpen.value = false;
}

function handleWindowKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    isPinnedOpen.value = false;
  }
}

function bindPinnedListeners(): void {
  if (pinnedListenersBound) return;
  pinnedListenersBound = true;
  window.addEventListener('pointerdown', handleWindowPointerDown, true);
  window.addEventListener('keydown', handleWindowKeyDown, true);
}

function unbindPinnedListeners(): void {
  if (!pinnedListenersBound) return;
  pinnedListenersBound = false;
  window.removeEventListener('pointerdown', handleWindowPointerDown, true);
  window.removeEventListener('keydown', handleWindowKeyDown, true);
}

function startClockTimer(): void {
  nowTick.value = Date.now();
  if (clockIntervalId !== null) return;
  clockIntervalId = window.setInterval(() => {
    nowTick.value = Date.now();
  }, 30000);
}

function stopClockTimer(): void {
  if (clockIntervalId !== null) {
    window.clearInterval(clockIntervalId);
    clockIntervalId = null;
  }
}

function countUserQueries(): number {
  return document.querySelectorAll('user-query, [data-test-id="user-query"]').length;
}

function schedulePostSendRefresh(): void {
  if (postSendTimer !== null) {
    window.clearTimeout(postSendTimer);
  }
  postSendTimer = window.setTimeout(() => {
    postSendTimer = null;
    void refreshQuota(true);
  }, POST_SEND_REFRESH_DELAY_MS);
}

function scheduleQueryCountCheck(): void {
  if (queryCheckRafId !== null) return;
  queryCheckRafId = window.requestAnimationFrame(() => {
    queryCheckRafId = null;
    const currentCount = countUserQueries();
    if (currentCount > lastKnownQueryCount && Date.now() - routeSettledAt > 2000) {
      schedulePostSendRefresh();
    }
    lastKnownQueryCount = currentCount;
  });
}

watch(isPinnedOpen, (pinned) => {
  if (pinned) {
    bindPinnedListeners();
  } else {
    unbindPinnedListeners();
  }
});

watch(isPanelOpen, (open) => {
  if (open) {
    startClockTimer();
  } else {
    stopClockTimer();
  }
});

watch(
  () => props.chatId,
  () => {
    routeSettledAt = Date.now();
    lastKnownQueryCount = countUserQueries();
  },
);

onMounted(async () => {
  lastKnownQueryCount = countUserQueries();

  const cached = await loadCachedQuota();
  if (cached) {
    snapshot.value = cached;
    scheduleNextResetRefresh();
  }

  const isStale = !cached || Date.now() - cached.fetchedAt >= QUOTA_CACHE_TTL_MS;
  if (isStale) {
    void refreshQuota(true);
  }

  unsubscribeCache = subscribeQuotaCache((next) => {
    snapshot.value = next;
    if (isPanelOpen.value) {
      nowTick.value = Date.now();
    }
    scheduleNextResetRefresh();
  });

  domObserver = new MutationObserver((mutations) => {
    for (let i = 0; i < mutations.length; i += 1) {
      const target = mutations[i].target as HTMLElement | null;
      if (!target) continue;
      if (
        target.closest?.(
          '[data-gemini-ext-root="true"], bard-sidenav, side-navigation-content, model-response, .markdown, code-block',
        )
      ) {
        continue;
      }
      scheduleQueryCountCheck();
      break;
    }
  });

  if (document.body) {
    domObserver.observe(document.body, { childList: true, subtree: true });
  }

  pollIntervalId = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      void refreshQuota(false);
    }
  }, AUTO_POLL_INTERVAL_MS);
});

onBeforeUnmount(() => {
  clearHoverCloseTimer();
  stopClockTimer();
  unbindPinnedListeners();
  if (queryCheckRafId !== null) {
    window.cancelAnimationFrame(queryCheckRafId);
    queryCheckRafId = null;
  }
  if (postSendTimer !== null) window.clearTimeout(postSendTimer);
  if (resetTimer !== null) window.clearTimeout(resetTimer);
  if (pollIntervalId !== null) window.clearInterval(pollIntervalId);
  domObserver?.disconnect();
  unsubscribeCache?.();
});
</script>

<template>
  <div
    v-if="primaryPool"
    ref="rootRef"
    class="gqb-root"
    :class="{ 'is-open': isPanelOpen }"
    :data-theme="props.theme"
    @mouseenter="handleMouseEnter"
    @mouseleave="handleMouseLeave"
  >
    <!-- 极简弹出卡片 -->
    <div v-if="isPanelOpen && displayPoolItems.length > 0" class="gqb-popover" @click.stop>
      <div class="gqb-header">
        <div class="gqb-title-group">
          <span class="gqb-title">额度</span>
          <span v-if="updatedLabel" class="gqb-updated">· {{ updatedLabel }}</span>
        </div>
        <div class="gqb-actions">
          <button
            type="button"
            class="gqb-icon-btn"
            :class="{ 'is-spinning': isLoading }"
            aria-label="刷新"
            :disabled="isLoading"
            @click.stop="refreshQuota(true)"
          >
            <svg
              viewBox="0 0 18 18"
              width="18"
              height="18"
              class="gqb-svg"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M14 9a5 5 0 1 1-5-5c1.55 0 2.95.68 3.9 1.75L14 6.5" />
              <path d="M14 3.5v3h-3" />
            </svg>
          </button>
          <button
            type="button"
            class="gqb-icon-btn"
            aria-label="官方用量页"
            @click.stop="openUsagePage"
          >
            <svg
              viewBox="0 0 18 18"
              width="18"
              height="18"
              class="gqb-svg"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M13.5 10.5v2.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1h2.5" />
              <path d="M10.5 4.5h3v3" />
              <path d="M8.5 9.5l5-5" />
            </svg>
          </button>
        </div>
      </div>

      <div class="gqb-list">
        <div
          v-for="(item, idx) in displayPoolItems"
          :key="item.pool.poolType"
          class="gqb-pool"
        >
          <div class="gqb-pool-top">
            <span class="gqb-pool-label">{{ item.pool.label }}</span>
            <span class="gqb-pool-val" :data-tone="item.tone">
              <span class="gqb-pool-prefix">剩余</span>{{ item.pool.remainingPercent }}%
            </span>
          </div>

          <div class="gqb-bar-track">
            <div
              class="gqb-bar-fill"
              :class="{ 'is-primary': idx === 0 }"
              :data-tone="item.tone"
              :style="{ width: `${item.pool.remainingPercent}%` }"
            />
          </div>

          <div v-if="item.resetParts" class="gqb-pool-meta">
            <span>{{ item.resetParts.relative }}</span>
            <span>{{ item.resetParts.clock }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- 右下角极简胶囊 -->
    <button
      type="button"
      class="gqb-pill"
      :data-tone="primaryTone"
      :aria-expanded="isPanelOpen"
      @click.stop="togglePin"
    >
      <svg viewBox="0 0 18 18" width="18" height="18" class="gqb-ring" aria-hidden="true">
        <defs>
          <linearGradient id="gqb-gemini-grad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#4285F4" />
            <stop offset="60%" stop-color="#9B72CB" />
            <stop offset="100%" stop-color="#D96570" />
          </linearGradient>
        </defs>
        <circle cx="9" cy="9" :r="RING_RADIUS" class="gqb-ring-track" />
        <circle
          cx="9"
          cy="9"
          :r="RING_RADIUS"
          class="gqb-ring-fill"
          :stroke="ringStroke"
          :stroke-dasharray="RING_CIRCUMFERENCE"
          :stroke-dashoffset="ringDashOffset"
        />
      </svg>
      <span class="gqb-pill-label">剩余</span>
      <span class="gqb-pill-num" :data-tone="primaryTone">
        {{ primaryPool.remainingPercent }}%
      </span>
    </button>
  </div>
</template>

<style scoped>
.gqb-root {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 10;
  pointer-events: auto;
  font-family: var(--gft-font, 'Google Sans', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif);
  text-rendering: optimizeLegibility;
  transition: opacity 0.2s cubic-bezier(0.2, 0, 0, 1);
}

/* 浅色主题 */
.gqb-root[data-theme='light'] {
  --gqb-pill-bg: #FFFFFF;
  --gqb-pill-bg-hover: #F8FAFD;
  --gqb-card-bg: #FFFFFF;
  --gqb-border: #E0E3E1;
  --gqb-pill-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
  --gqb-card-shadow: 0 10px 28px rgba(0, 0, 0, 0.10), 0 1px 3px rgba(0, 0, 0, 0.06);
  --gqb-text: #1F1F1F;
  --gqb-secondary: #444746;
  --gqb-muted: #5F6368;
  --gqb-track: #E3E3E3;
  --gqb-bar-secondary: #5F6368;
  --gqb-hover: rgba(31, 31, 31, 0.06);
  --gqb-warn: #D97706;
  --gqb-danger: #D93025;
}

/* 深色主题 */
.gqb-root[data-theme='dark'] {
  --gqb-pill-bg: #1E1F20;
  --gqb-pill-bg-hover: #282A2C;
  --gqb-card-bg: #1E1F20;
  --gqb-border: #333537;
  --gqb-pill-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
  --gqb-card-shadow: 0 12px 32px rgba(0, 0, 0, 0.45), 0 1px 2px rgba(0, 0, 0, 0.3);
  --gqb-text: #E3E3E3;
  --gqb-secondary: #C4C7C5;
  --gqb-muted: #9AA0A6;
  --gqb-track: #333537;
  --gqb-bar-secondary: #A8ABB0;
  --gqb-hover: rgba(255, 255, 255, 0.08);
  --gqb-warn: #FDD663;
  --gqb-danger: #F28B82;
}

@media (max-width: 899px) {
  .gqb-root {
    opacity: 0.45;
  }

  .gqb-root:hover,
  .gqb-root.is-open {
    opacity: 1;
  }
}

/* 右下角胶囊 */
.gqb-pill {
  height: 36px;
  padding: 0 14px 0 10px;
  border-radius: 9999px;
  border: 1px solid var(--gqb-border);
  background-color: var(--gqb-pill-bg);
  color: var(--gqb-text);
  box-shadow: var(--gqb-pill-shadow);
  display: inline-flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
  outline: none;
  line-height: 1;
  transition: background-color 0.16s ease, border-color 0.16s ease;
}

.gqb-pill:hover,
.gqb-root.is-open .gqb-pill {
  background-color: var(--gqb-pill-bg-hover);
}

.gqb-ring {
  width: 18px;
  height: 18px;
  transform: rotate(-90deg);
  flex-shrink: 0;
  display: block;
}

.gqb-ring-track {
  fill: none;
  stroke: var(--gqb-track);
  stroke-width: 2;
}

.gqb-ring-fill {
  fill: none;
  stroke-width: 2;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.35s cubic-bezier(0.2, 0, 0, 1);
}

.gqb-pill-label {
  font-size: 13px;
  font-weight: 400;
  color: var(--gqb-muted);
}

.gqb-pill-num {
  font-size: 15px;
  font-weight: 500;
  color: var(--gqb-text);
  font-variant-numeric: tabular-nums;
}

.gqb-pill-num[data-tone='warn'] {
  color: var(--gqb-warn);
}

.gqb-pill-num[data-tone='danger'] {
  color: var(--gqb-danger);
}

/* 展开卡片 */
.gqb-popover {
  position: absolute;
  right: 0;
  bottom: calc(100% + 10px);
  width: 300px;
  padding: 18px 20px 20px;
  border-radius: 18px;
  border: 1px solid var(--gqb-border);
  background-color: var(--gqb-card-bg);
  color: var(--gqb-text);
  box-shadow: var(--gqb-card-shadow);
  box-sizing: border-box;
  animation: gqb-pop-up 0.14s cubic-bezier(0.2, 0, 0, 1);
}

.gqb-popover::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -12px;
  height: 12px;
  background: transparent;
}

@keyframes gqb-pop-up {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.gqb-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}

.gqb-title-group {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.gqb-title {
  font-size: 15px;
  font-weight: 500;
  color: var(--gqb-text);
}

.gqb-updated {
  font-size: 13px;
  font-weight: 400;
  color: var(--gqb-muted);
}

.gqb-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-right: -4px;
}

.gqb-icon-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 9999px;
  background: transparent;
  color: var(--gqb-muted);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  outline: none;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.gqb-icon-btn:hover {
  background-color: var(--gqb-hover);
  color: var(--gqb-text);
}

.gqb-icon-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.gqb-svg {
  width: 18px;
  height: 18px;
  display: block;
}

.gqb-icon-btn.is-spinning .gqb-svg {
  animation: gqb-spin 0.8s linear infinite;
}

@keyframes gqb-spin {
  to {
    transform: rotate(360deg);
  }
}

.gqb-list {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.gqb-pool {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.gqb-pool-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.gqb-pool-label {
  font-size: 14px;
  font-weight: 400;
  color: var(--gqb-secondary);
}

.gqb-pool-val {
  font-size: 16px;
  font-weight: 500;
  color: var(--gqb-text);
  font-variant-numeric: tabular-nums;
}

.gqb-pool-prefix {
  font-size: 13px;
  font-weight: 400;
  color: var(--gqb-muted);
  margin-right: 4px;
}

.gqb-pool-val[data-tone='warn'] {
  color: var(--gqb-warn);
}

.gqb-pool-val[data-tone='danger'] {
  color: var(--gqb-danger);
}

/* 5px 进度条 */
.gqb-bar-track {
  width: 100%;
  height: 5px;
  border-radius: 9999px;
  background-color: var(--gqb-track);
  overflow: hidden;
}

.gqb-bar-fill {
  height: 100%;
  border-radius: 9999px;
  background-color: var(--gqb-bar-secondary);
  transition: width 0.35s cubic-bezier(0.2, 0, 0, 1);
}

.gqb-bar-fill.is-primary[data-tone='normal'] {
  background: linear-gradient(90deg, #4285F4 0%, #9B72CB 60%, #D96570 100%);
}

.gqb-bar-fill[data-tone='warn'] {
  background: var(--gqb-warn);
}

.gqb-bar-fill[data-tone='danger'] {
  background: var(--gqb-danger);
}

.gqb-pool-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  font-weight: 400;
  color: var(--gqb-muted);
  font-variant-numeric: tabular-nums;
}
</style>