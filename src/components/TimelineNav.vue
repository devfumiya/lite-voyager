<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { MessageMark, ThemeMode, TimelineTurn } from '../types';
import {
  extractConversationTurns,
  extractQueryPreview,
  getCurrentChatId,
  scrollToTurnElement,
} from '../utils/geminiDom';
import {
  getMarksForChat,
  loadStorage,
  subscribeStorage,
  upsertMessageMark,
} from '../utils/storage';

const HOVER_CLOSE_DELAY = 150;

const props = defineProps<{
  chatId: string | null;
  theme: ThemeMode;
}>();

// 使用 shallowRef，避免 Vue 对 turn.element (HTMLElement) 进行深度响应式代理
const turns = shallowRef<TimelineTurn[]>([]);
const marks = ref<MessageMark[]>([]);
const onlyMarked = ref(false);
const activeTurnIndex = ref<number | null>(null);
const hoveredTurnIndex = ref<number | null>(null);
const editingTurnIndex = ref<number | null>(null);
const draftNote = ref('');
const bubbleTop = ref(0);
const lazyPreviews = ref<Record<number, string>>({});

const railRef = ref<HTMLElement | null>(null);
const bubbleRef = ref<HTMLElement | null>(null);
const noteInputRef = ref<HTMLInputElement | null>(null);
const dotButtonMap = new Map<number, HTMLButtonElement>();
const visibleRatios = new Map<Element, number>();

let domObserver: MutationObserver | null = null;
let intersectionObserver: IntersectionObserver | null = null;
let unsubscribeStorage: (() => void) | null = null;
let cancelActiveScroll: (() => void) | null = null;
let hoverCloseTimer: number | null = null;
let refreshRafId: number | null = null;
let scrollFallbackRafId: number | null = null;
let routeSyncTimers: number[] = [];

const effectiveChatId = computed(() => props.chatId ?? getCurrentChatId());

const marksByTurn = computed(() => {
  const map = new Map<number, MessageMark>();
  for (const mark of marks.value) {
    map.set(mark.turnIndex, mark);
  }
  return map;
});

const hasAnyMarks = computed(() => {
  if (marks.value.length === 0 || turns.value.length === 0) return false;
  return turns.value.some((turn) => marksByTurn.value.has(turn.turnIndex));
});

const visibleTurns = computed(() => {
  if (!onlyMarked.value) return turns.value;
  return turns.value.filter((turn) => marksByTurn.value.has(turn.turnIndex));
});

const displayedTurnIndex = computed<number | null>(() => {
  if (editingTurnIndex.value !== null) {
    return editingTurnIndex.value;
  }
  return hoveredTurnIndex.value;
});

const displayedTurn = computed<TimelineTurn | null>(() => {
  if (displayedTurnIndex.value === null) return null;
  return turns.value.find((item) => item.turnIndex === displayedTurnIndex.value) ?? null;
});

const displayedMark = computed<MessageMark | null>(() => {
  if (displayedTurnIndex.value === null) return null;
  return marksByTurn.value.get(displayedTurnIndex.value) ?? null;
});

const isEditingDisplayed = computed(
  () => editingTurnIndex.value !== null && displayedTurnIndex.value === editingTurnIndex.value,
);

const isShellEngaged = computed(
  () => hoveredTurnIndex.value !== null || editingTurnIndex.value !== null,
);

const displayedQueryPreview = computed(() => {
  const turn = displayedTurn.value;
  if (!turn) return '';
  return lazyPreviews.value[turn.turnIndex] || `#${turn.turnIndex + 1}`;
});

function ensureLazyPreview(turn: TimelineTurn): string {
  const cached = lazyPreviews.value[turn.turnIndex];
  if (cached) return cached;
  const extracted = extractQueryPreview(turn.element, turn.turnIndex);
  if (extracted) {
    lazyPreviews.value[turn.turnIndex] = extracted;
  }
  return extracted;
}

function registerDotButton(turnIndex: number, el: unknown): void {
  if (el instanceof HTMLButtonElement) {
    dotButtonMap.set(turnIndex, el);
  } else {
    dotButtonMap.delete(turnIndex);
  }
}

function updateBubblePosition(turnIndex: number): void {
  const button = dotButtonMap.get(turnIndex);
  if (!button) return;
  const rect = button.getBoundingClientRect();
  const centerY = rect.top + rect.height / 2;
  const minY = 32;
  const maxY = Math.max(minY, window.innerHeight - 32);
  bubbleTop.value = Math.min(maxY, Math.max(minY, centerY));
}

function ensureActiveDotVisible(turnIndex: number | null): void {
  if (turnIndex === null) return;
  const rail = railRef.value;
  const button = dotButtonMap.get(turnIndex);
  if (!rail || !button) return;
  if (rail.scrollHeight <= rail.clientHeight) return;

  const railRect = rail.getBoundingClientRect();
  const dotRect = button.getBoundingClientRect();
  const visibleTop = railRect.top + rail.clientTop;
  const visibleBottom = visibleTop + rail.clientHeight;
  let nextScrollTop = rail.scrollTop;

  if (dotRect.top < visibleTop) {
    nextScrollTop += dotRect.top - visibleTop;
  } else if (dotRect.bottom > visibleBottom) {
    nextScrollTop += dotRect.bottom - visibleBottom;
  }

  if (nextScrollTop !== rail.scrollTop) {
    rail.scrollTo({
      top: Math.max(0, nextScrollTop),
      behavior: 'smooth',
    });
  }
}

function clearHoverCloseTimer(): void {
  if (hoverCloseTimer !== null) {
    window.clearTimeout(hoverCloseTimer);
    hoverCloseTimer = null;
  }
}

function scheduleHoverClose(): void {
  clearHoverCloseTimer();
  hoverCloseTimer = window.setTimeout(() => {
    hoverCloseTimer = null;
    if (editingTurnIndex.value === null) {
      hoveredTurnIndex.value = null;
    }
  }, HOVER_CLOSE_DELAY);
}

function clearRouteSyncTimers(): void {
  for (const timerId of routeSyncTimers) {
    window.clearTimeout(timerId);
  }
  routeSyncTimers = [];
}

async function refreshMarks(): Promise<void> {
  const id = effectiveChatId.value;
  if (!id) {
    marks.value = [];
    onlyMarked.value = false;
    return;
  }
  const state = await loadStorage();
  marks.value = getMarksForChat(state, id);
}

function pickActiveTurnFromViewport(): void {
  const list = turns.value;
  if (list.length === 0) {
    activeTurnIndex.value = null;
    return;
  }

  let bestIndex: number | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  const anchorY = window.innerHeight * 0.25;

  for (let i = 0; i < list.length; i += 1) {
    const turn = list[i];
    const ratio = visibleRatios.get(turn.element) ?? 0;
    if (ratio <= 0) continue;
    const rect = turn.element.getBoundingClientRect();
    const distance = Math.abs(rect.top - anchorY);
    if (distance < bestScore) {
      bestScore = distance;
      bestIndex = turn.turnIndex;
    }
  }

  // 视口内无交集时，利用轮次在文档中自上而下有序的特性进行 O(log N) 二分定位
  if (bestIndex === null) {
    const thresholdY = window.innerHeight * 0.35;
    let low = 0;
    let high = list.length - 1;
    let foundIdx = -1;

    while (low <= high) {
      const mid = (low + high) >> 1;
      const rect = list[mid].element.getBoundingClientRect();
      if (rect.top <= thresholdY) {
        foundIdx = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    bestIndex = foundIdx >= 0 ? list[foundIdx].turnIndex : list[0].turnIndex;
  }

  if (bestIndex !== activeTurnIndex.value) {
    activeTurnIndex.value = bestIndex;
  }
}

function rebuildIntersectionObserver(nextTurns: TimelineTurn[]): void {
  intersectionObserver?.disconnect();
  visibleRatios.clear();

  if (nextTurns.length === 0) {
    intersectionObserver = null;
    activeTurnIndex.value = null;
    return;
  }

  intersectionObserver = new IntersectionObserver(
    (entries) => {
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        if (entry.isIntersecting) {
          visibleRatios.set(entry.target, entry.intersectionRatio);
        } else {
          visibleRatios.delete(entry.target);
        }
      }
      pickActiveTurnFromViewport();
    },
    {
      threshold: [0, 0.1, 0.5, 1],
      rootMargin: '-6% 0px -30% 0px',
    },
  );

  for (let i = 0; i < nextTurns.length; i += 1) {
    intersectionObserver.observe(nextTurns[i].element);
  }

  pickActiveTurnFromViewport();
}

function hasTurnElementsChanged(prev: TimelineTurn[], next: TimelineTurn[]): boolean {
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (prev[i].element !== next[i].element) {
      return true;
    }
  }
  return false;
}

function syncTurnsNow(): void {
  const extracted = extractConversationTurns(document);
  if (!hasTurnElementsChanged(turns.value, extracted)) {
    return;
  }

  turns.value = extracted;
  lazyPreviews.value = {};

  if (
    editingTurnIndex.value !== null &&
    !extracted.some((item) => item.turnIndex === editingTurnIndex.value)
  ) {
    editingTurnIndex.value = null;
  }

  if (
    hoveredTurnIndex.value !== null &&
    !extracted.some((item) => item.turnIndex === hoveredTurnIndex.value)
  ) {
    hoveredTurnIndex.value = null;
  }

  rebuildIntersectionObserver(extracted);
}

function scheduleTurnsSync(): void {
  if (refreshRafId !== null) return;
  refreshRafId = window.requestAnimationFrame(() => {
    refreshRafId = null;
    syncTurnsNow();
  });
}

function toggleOnlyMarked(): void {
  onlyMarked.value = !onlyMarked.value;
  hoveredTurnIndex.value = null;
  editingTurnIndex.value = null;
  void nextTick(() => {
    ensureActiveDotVisible(activeTurnIndex.value);
  });
}

function handleDotMouseEnter(turn: TimelineTurn): void {
  clearHoverCloseTimer();
  if (editingTurnIndex.value !== null && editingTurnIndex.value !== turn.turnIndex) {
    return;
  }
  ensureLazyPreview(turn);
  hoveredTurnIndex.value = turn.turnIndex;
  updateBubblePosition(turn.turnIndex);
}

function handleDotMouseLeave(): void {
  scheduleHoverClose();
}

function handleBubbleMouseEnter(): void {
  clearHoverCloseTimer();
}

function handleBubbleMouseLeave(): void {
  scheduleHoverClose();
}

function handleDotClick(turn: TimelineTurn): void {
  cancelActiveScroll?.();
  activeTurnIndex.value = turn.turnIndex;
  cancelActiveScroll = scrollToTurnElement(turn.element, props.theme);
}

async function openMarkEditor(turn: TimelineTurn): Promise<void> {
  if (!effectiveChatId.value) return;
  clearHoverCloseTimer();
  hoveredTurnIndex.value = turn.turnIndex;
  editingTurnIndex.value = turn.turnIndex;
  draftNote.value = marksByTurn.value.get(turn.turnIndex)?.note ?? '';
  updateBubblePosition(turn.turnIndex);

  await nextTick();
  noteInputRef.value?.focus();
  noteInputRef.value?.select();
}

function handleDotContextMenu(event: MouseEvent, turn: TimelineTurn): void {
  event.preventDefault();
  event.stopPropagation();
  void openMarkEditor(turn);
}

function cancelMarkEditor(): void {
  editingTurnIndex.value = null;
  draftNote.value = '';
}

async function commitMarkEditor(): Promise<void> {
  const turn = displayedTurn.value;
  const chatId = effectiveChatId.value;
  if (!turn || !chatId || editingTurnIndex.value === null) {
    cancelMarkEditor();
    return;
  }

  const noteToSave = draftNote.value.trim();
  editingTurnIndex.value = null;
  const nextState = await upsertMessageMark(chatId, turn.turnIndex, 'user', noteToSave);
  marks.value = getMarksForChat(nextState, chatId);
}

function handleNoteInputKeyDown(event: KeyboardEvent): void {
  event.stopPropagation();
  if (event.key === 'Enter') {
    event.preventDefault();
    void commitMarkEditor();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    cancelMarkEditor();
  }
}

function handleRailScroll(): void {
  if (displayedTurnIndex.value !== null) {
    updateBubblePosition(displayedTurnIndex.value);
  }
}

function handleDocumentScroll(event: Event): void {
  if (turns.value.length === 0) return;
  const target = event.target as HTMLElement | null;
  // 忽略插件自身、左侧边栏以及代码块内部横向滚动
  if (
    target &&
    target.closest?.(
      '[data-gemini-ext-root="true"], bard-sidenav, side-navigation-content, pre, code-block',
    )
  ) {
    return;
  }
  if (scrollFallbackRafId !== null) return;
  scrollFallbackRafId = window.requestAnimationFrame(() => {
    scrollFallbackRafId = null;
    pickActiveTurnFromViewport();
  });
}

function handleWindowPointerDown(event: PointerEvent): void {
  if (editingTurnIndex.value === null) return;
  const path = event.composedPath();
  if (bubbleRef.value && path.includes(bubbleRef.value)) {
    return;
  }
  cancelMarkEditor();
}

watch(activeTurnIndex, (nextIndex) => {
  void nextTick(() => {
    ensureActiveDotVisible(nextIndex);
  });
});

watch(hasAnyMarks, (hasMarks) => {
  if (!hasMarks && onlyMarked.value) {
    onlyMarked.value = false;
  }
});

watch(
  () => props.chatId,
  () => {
    clearRouteSyncTimers();
    clearHoverCloseTimer();
    cancelActiveScroll?.();
    cancelActiveScroll = null;

    onlyMarked.value = false;
    hoveredTurnIndex.value = null;
    editingTurnIndex.value = null;
    activeTurnIndex.value = null;
    lazyPreviews.value = {};
    dotButtonMap.clear();
    turns.value = [];
    intersectionObserver?.disconnect();
    visibleRatios.clear();

    void refreshMarks();
    scheduleTurnsSync();

    routeSyncTimers = [
      window.setTimeout(syncTurnsNow, 180),
      window.setTimeout(syncTurnsNow, 650),
      window.setTimeout(syncTurnsNow, 1400),
    ];
  },
  { immediate: true },
);

onMounted(() => {
  if (turns.value.length === 0) {
    syncTurnsNow();
  }

  unsubscribeStorage = subscribeStorage((state) => {
    const id = effectiveChatId.value;
    marks.value = id ? getMarksForChat(state, id) : [];
  });

  domObserver = new MutationObserver((mutations) => {
    let relevant = false;
    for (let i = 0; i < mutations.length; i += 1) {
      const target = mutations[i].target as HTMLElement | null;
      if (!target) continue;
      // 跳过插件自身、侧边栏以及模型流式输出正文内部的节点变动
      if (
        target.closest?.(
          '[data-gemini-ext-root="true"], bard-sidenav, side-navigation-content, model-response, .markdown, code-block',
        )
      ) {
        continue;
      }
      relevant = true;
      break;
    }
    if (relevant) {
      scheduleTurnsSync();
    }
  });

  if (document.body) {
    domObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  window.addEventListener('pointerdown', handleWindowPointerDown, true);
  window.addEventListener('scroll', handleDocumentScroll, { capture: true, passive: true });
});

onBeforeUnmount(() => {
  clearRouteSyncTimers();
  clearHoverCloseTimer();
  cancelActiveScroll?.();
  cancelActiveScroll = null;
  if (refreshRafId !== null) {
    window.cancelAnimationFrame(refreshRafId);
    refreshRafId = null;
  }
  if (scrollFallbackRafId !== null) {
    window.cancelAnimationFrame(scrollFallbackRafId);
    scrollFallbackRafId = null;
  }
  domObserver?.disconnect();
  intersectionObserver?.disconnect();
  unsubscribeStorage?.();
  dotButtonMap.clear();
  visibleRatios.clear();
  window.removeEventListener('pointerdown', handleWindowPointerDown, true);
  window.removeEventListener('scroll', handleDocumentScroll, true);
});
</script>

<template>
  <div
    v-if="turns.length > 0"
    class="gt-root gtr-root timeline-container"
    :data-theme="props.theme"
  >
    <!-- 右侧贴边极简刻度尺容器 -->
    <div
      class="gtr-shell"
      :class="{ 'gtr-shell-engaged': isShellEngaged }"
    >
      <!-- 顶部「只看标记」按钮固定在刻度轨道上方 -->
      <div
        class="timeline-wrapper"
        :style="{ '--turn-count': visibleTurns.length }"
      >
        <button
          v-if="hasAnyMarks"
          type="button"
          class="gtr-filter-btn"
          :class="{ 'gtr-filter-active': onlyMarked }"
          :aria-pressed="onlyMarked"
          @click.stop="toggleOnlyMarked"
        >
          <svg
            viewBox="0 0 24 24"
            class="gtr-filter-icon"
            :fill="onlyMarked ? 'currentColor' : 'none'"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M6.5 4.5h11a1 1 0 0 1 1 1v14.25l-6.5-3.9-6.5 3.9V5.5a1 1 0 0 1 1-1Z" />
          </svg>
        </button>

        <nav
          ref="railRef"
          class="timeline-track"
          aria-label="对话时间线"
          @scroll="handleRailScroll"
        >
          <button
            v-for="turn in visibleTurns"
            :key="turn.turnIndex"
            :ref="(el) => registerDotButton(turn.turnIndex, el)"
            type="button"
            class="gtr-node"
            :class="{
              'is-marked': marksByTurn.has(turn.turnIndex),
              'is-active': activeTurnIndex === turn.turnIndex,
            }"
            :aria-label="`第 ${turn.turnIndex + 1} 轮对话`"
            @mouseenter="handleDotMouseEnter(turn)"
            @mouseleave="handleDotMouseLeave"
            @click.stop="handleDotClick(turn)"
            @contextmenu="handleDotContextMenu($event, turn)"
          >
            <!-- 激活且已标记时，在渐变刻度线左侧附带 4px 珊瑚色圆点 -->
            <span
              v-if="activeTurnIndex === turn.turnIndex && marksByTurn.has(turn.turnIndex)"
              class="gtr-mark-dot"
              aria-hidden="true"
            />
            <span class="gtr-tick" aria-hidden="true" />
          </button>
        </nav>
      </div>
    </div>

    <!-- 左侧悬停预览气泡 / 原地单行备注输入框 -->
    <div
      v-if="displayedTurn"
      ref="bubbleRef"
      class="gtr-bubble"
      :style="{ top: `${bubbleTop}px` }"
      @mouseenter="handleBubbleMouseEnter"
      @mouseleave="handleBubbleMouseLeave"
      @click.stop
    >
      <template v-if="isEditingDisplayed">
        <input
          ref="noteInputRef"
          v-model="draftNote"
          type="text"
          maxlength="80"
          placeholder="输入备注，清空回车删除"
          class="gtr-bubble-input"
          aria-label="标记备注"
          @keydown="handleNoteInputKeyDown"
        />
        <button
          type="button"
          class="gtr-bookmark-btn"
          @click.stop="commitMarkEditor"
        >
          <svg
            viewBox="0 0 24 24"
            class="gtr-action-icon"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        </button>
      </template>

      <template v-else>
        <!-- 已标记：上方高亮自定义 note，下方小字灰显原提问 -->
        <div v-if="displayedMark?.note" class="gtr-bubble-body">
          <div class="gtr-bubble-note">
            {{ displayedMark.note }}
          </div>
          <div class="gtr-bubble-sub">
            {{ displayedQueryPreview }}
          </div>
        </div>

        <!-- 未标记：懒读取的原提问前 30 字，最多两行省略 -->
        <div v-else class="gtr-bubble-preview">
          {{ displayedQueryPreview }}
        </div>

        <!-- 最右侧极简书签图标 -->
        <button
          v-if="effectiveChatId"
          type="button"
          class="gtr-bookmark-btn"
          :class="{ 'is-marked': Boolean(displayedMark) }"
          @click.stop="openMarkEditor(displayedTurn)"
        >
          <svg
            viewBox="0 0 24 24"
            class="gtr-bookmark-icon"
            :fill="displayedMark ? 'currentColor' : 'none'"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M6.5 4.5h11a1 1 0 0 1 1 1v14.25l-6.5-3.9-6.5 3.9V5.5a1 1 0 0 1 1-1Z" />
          </svg>
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.gtr-root {
  font-family: var(--gft-font, 'Google Sans Flex', 'Google Sans', 'Helvetica Neue', sans-serif);
}

@media (max-height: 520px) {
  .timeline-container {
    display: none !important;
  }
}

/* 浅色主题变量 */
.gtr-root[data-theme='light'] {
  --gtr-tick: rgba(68, 71, 70, 0.34);
  --gtr-tick-hover: rgba(68, 71, 70, 0.6);
  --gtr-mark: #FBBC04;
  --gtr-text: #1F1F1F;
  --gtr-muted: #5F6368;
  --gtr-filter-hover-bg: rgba(68, 71, 70, 0.08);
  --gtr-filter-active-bg: rgba(251, 188, 4, 0.16);
  --gtr-bubble-bg: #FFFFFF;
  --gtr-bubble-border: #E0E3E1;
  --gtr-bubble-shadow: 0 1px 6px rgba(0, 0, 0, 0.06);
  --gtr-input-bg: #FFFFFF;
}

/* 深色主题变量 */
.gtr-root[data-theme='dark'] {
  --gtr-tick: rgba(227, 227, 227, 0.34);
  --gtr-tick-hover: rgba(227, 227, 227, 0.65);
  --gtr-mark: #FDD663;
  --gtr-text: #E3E3E3;
  --gtr-muted: #9AA0A6;
  --gtr-filter-hover-bg: rgba(227, 227, 227, 0.1);
  --gtr-filter-active-bg: rgba(253, 214, 99, 0.16);
  --gtr-bubble-bg: #282A2C;
  --gtr-bubble-border: #3C4043;
  --gtr-bubble-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
  --gtr-input-bg: #1E1F20;
}

/* 外层固定定位：避开浏览器滚动条，右对齐，透明背景 */
.gtr-shell {
  position: fixed;
  right: 20px;
  top: 0;
  bottom: 0;
  width: 36px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: flex-end;
  pointer-events: none;
  background: transparent;
  transition: opacity 0.2s cubic-bezier(0.2, 0, 0, 1);
}

/* 窄屏（< 900px）自动半透明避让 */
@media (max-width: 899px) {
  .gtr-shell {
    opacity: 0.3;
  }

  .gtr-shell:hover,
  .gtr-shell:focus-within,
  .gtr-shell.gtr-shell-engaged {
    opacity: 1;
  }
}

/* 顶部筛选图标按钮 */
.gtr-filter-btn {
  position: relative;
  width: 16px;
  height: 16px;
  padding: 0;
  margin: 0 0 10px 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  cursor: pointer;
  z-index: 1;
  flex-shrink: 0;
  pointer-events: auto;
  color: var(--gtr-muted);
}

.gtr-filter-btn::before {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 28px;
  height: 28px;
  transform: translate(-50%, -50%);
  border-radius: 8px;
  background: transparent;
  transition: background-color 0.2s ease;
  z-index: -1;
}

.gtr-filter-btn:hover::before {
  background: rgba(68, 71, 70, 0.08);
}

.gtr-root[data-theme='dark'] .gtr-filter-btn:hover::before {
  background: rgba(227, 227, 227, 0.1);
}

.gtr-filter-btn.gtr-filter-active::before,
.gtr-root[data-theme='dark'] .gtr-filter-btn.gtr-filter-active::before {
  background: var(--gtr-filter-active-bg);
}

.gtr-filter-btn.gtr-filter-active {
  color: var(--gtr-mark);
}

.gtr-filter-icon {
  width: 16px;
  height: 16px;
  display: block;
}

.timeline-wrapper {
  width: 36px;
  height: min(70dvh, calc(var(--turn-count) * 52px + 30px));
  max-height: 70dvh;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  pointer-events: auto;
}

.timeline-track {
  flex: 1;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: space-between;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 2px 0;
  overscroll-behavior: contain;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.timeline-track::-webkit-scrollbar {
  display: none;
}

/* 节点点击热区：36px × 18px 右对齐 */
.gtr-node {
  height: 18px;
  width: 36px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  flex-shrink: 0;
  padding: 0;
  padding-right: 0;
  margin-right: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  outline: none;
}

/* 内部刻度线：默认普通状态 12px × 3px */
.gtr-tick {
  display: block;
  width: 12px;
  height: 3px;
  flex-shrink: 0;
  border-radius: 9999px;
  background-color: var(--gtr-tick);
  transition:
    width 0.2s cubic-bezier(0.2, 0, 0, 1),
    height 0.2s cubic-bezier(0.2, 0, 0, 1),
    background-color 0.2s cubic-bezier(0.2, 0, 0, 1);
}

/* 悬停状态：22px × 3.5px 加深 */
.gtr-node:hover .gtr-tick,
.gtr-node:focus-visible .gtr-tick {
  width: 22px;
  height: 3.5px;
  background-color: var(--gtr-tick-hover);
}

/* 已标记状态：20px × 3.5px 星光紫 */
.gtr-node.is-marked .gtr-tick {
  width: 20px;
  height: 3.5px;
  background-color: var(--gtr-mark);
}

.gtr-node.is-marked:hover .gtr-tick,
.gtr-node.is-marked:focus-visible .gtr-tick {
  width: 20px;
  height: 3.5px;
  background-color: var(--gtr-mark);
}

/* 当前激活状态：28px × 4px Gemini 渐变（优先级高于普通/已标记刻度线） */
.gtr-node.is-active .gtr-tick,
.gtr-node.is-active:hover .gtr-tick,
.gtr-node.is-active:focus-visible .gtr-tick {
  width: 28px;
  height: 4px;
  background: linear-gradient(90deg, #4285F4 0%, #9B72CB 60%, #D96570 100%);
}

/* 激活且已标记：渐变刻度线左侧的 4px 珊瑚色小圆点 */
.gtr-mark-dot {
  display: block;
  width: 4px;
  height: 4px;
  flex-shrink: 0;
  border-radius: 9999px;
  background-color: #D96570;
  transition:
    width 0.2s cubic-bezier(0.2, 0, 0, 1),
    height 0.2s cubic-bezier(0.2, 0, 0, 1),
    background-color 0.2s cubic-bezier(0.2, 0, 0, 1);
}

/* 紧凑型悬停预览气泡 */
.gtr-bubble {
  position: fixed;
  right: 52px;
  transform: translateY(-50%);
  min-width: 200px;
  max-width: 320px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px solid var(--gtr-bubble-border);
  background-color: var(--gtr-bubble-bg);
  color: var(--gtr-text);
  box-shadow: var(--gtr-bubble-shadow);
  font-size: 12px;
  line-height: 1.4;
  pointer-events: auto;
  box-sizing: border-box;
}

/* 透明 Hover Bridge：填补气泡与右侧刻度热区之间的空隙，防断触 */
.gtr-bubble::after {
  content: '';
  position: absolute;
  top: -4px;
  bottom: -4px;
  right: -12px;
  width: 12px;
  background: transparent;
}

.gtr-bubble-body {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.gtr-bubble-note {
  color: var(--gtr-text);
  font-size: 16px;
  font-weight: 500;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.gtr-bubble-sub {
  color: var(--gtr-muted);
  font-size: 14px;
  font-weight: 400;
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gtr-bubble-preview {
  min-width: 0;
  flex: 1;
  color: var(--gtr-text);
  font-size: 16px;
  font-weight: 400;
  line-height: 1.55;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.gtr-bubble-input {
  width: 162px;
  height: 24px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1.5px solid var(--gtr-mark);
  background-color: var(--gtr-input-bg);
  color: var(--gtr-text);
  font-size: 12px;
  line-height: 1.4;
  outline: none;
  box-sizing: border-box;
}

.gtr-bookmark-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  padding: 0;
  border: none;
  border-radius: 9999px;
  background: transparent;
  color: var(--gtr-muted);
  cursor: pointer;
  outline: none;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.gtr-bookmark-btn:hover {
  background-color: var(--gtr-filter-hover-bg);
  color: var(--gtr-text);
}

.gtr-bookmark-btn.is-marked,
.gtr-bookmark-btn.is-marked:hover {
  color: var(--gtr-mark);
}

.gtr-bookmark-icon {
  width: 14px;
  height: 14px;
  display: block;
}

.gtr-action-icon {
  width: 14px;
  height: 14px;
  display: block;
}
</style>