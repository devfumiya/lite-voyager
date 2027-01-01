import '../src/assets/style.css';
import { createApp, h, markRaw, reactive, type App } from 'vue';
import { createShadowRootUi } from 'wxt/client';
import { defineContentScript } from 'wxt/sandbox';
import FolderTree from '../src/components/FolderTree.vue';
import TimelineNav from '../src/components/TimelineNav.vue';
import QuotaBadge from '../src/components/QuotaBadge.vue';
import type { NativeSidebarTokens, SidebarMountTarget, ThemeMode } from '../src/types';
import {
  bindEnterKeyBehavior,
  bindNativeHistoryDragDelegation,
  detectNativeSidebarTokens,
  detectThemeMode,
  findSidebarMountPoint,
  getAllNativeChats,
  getCurrentChatId,
  getSidebarWidth,
  markNativeChatItemsDraggable,
  observeRouteChange,
  observeThemeChange,
} from '../src/utils/geminiDom';
import { syncChatTitlesBatch } from '../src/utils/storage';
import { bindLongCodeBlockCollapse } from '../src/utils/codeCollapse';

const SIDEBAR_MIN_VISIBLE_WIDTH = 120;
const EXT_ROOT_ATTR = 'data-gemini-ext-root';

type MountedUi = Awaited<ReturnType<typeof createShadowRootUi<App<Element>>>>;

export default defineContentScript({
  matches: ['https://gemini.google.com/*'],
  runAt: 'document_idle',
  cssInjectionMode: 'ui',

  async main(ctx) {
    const sharedState = reactive<{
      currentChatId: string | null;
      theme: ThemeMode;
      overlayContainer: HTMLElement | null;
    }>({
      currentChatId: getCurrentChatId(),
      theme: detectThemeMode(),
      overlayContainer: null,
    });

    let sidebarUi: MountedUi | null = null;
    let timelineUi: MountedUi | null = null;
    let currentSidebarEl: HTMLElement | null = null;
    let currentAnchorEl: HTMLElement | null = null;
    let sidebarResizeObserver: ResizeObserver | null = null;
    let unbindDragDelegation: (() => void) | null = null;
    let isMountingSidebar = false;
    let isMountingTimeline = false;
    let guardTimer: number | null = null;
    let lastTitleSyncAt = 0;

    let cachedTokens: NativeSidebarTokens = {};
    let cachedTokensTheme: ThemeMode = sharedState.theme;
    let needsTokenSync = true;

    function setHostVar(host: HTMLElement, name: string, value?: string): void {
      if (value) {
        host.style.setProperty(name, value);
      } else {
        host.style.removeProperty(name);
      }
    }

    function applyTokensToHosts(tokens: NativeSidebarTokens): void {
      if (sidebarUi) {
        const host = sidebarUi.shadowHost;
        setHostVar(host, '--gft-font', tokens.fontFamily);
        setHostVar(host, '--gft-font-size', tokens.fontSize);
        setHostVar(host, '--gft-font-weight', tokens.fontWeight);
        setHostVar(host, '--gft-line-height', tokens.lineHeight);
        setHostVar(host, '--gft-letter-spacing', tokens.letterSpacing);
        setHostVar(host, '--gft-native-text', tokens.textColor);
        setHostVar(host, '--gft-row-height', tokens.rowHeight);
        setHostVar(host, '--gft-item-px', tokens.itemPaddingX);
        setHostVar(host, '--gft-native-active', tokens.activeBg);
        setHostVar(host, '--gft-native-active-text', tokens.activeTextColor);
        setHostVar(host, '--gft-native-active-weight', tokens.activeFontWeight);
        setHostVar(host, '--gft-native-section-color', tokens.sectionColor);
        setHostVar(host, '--gft-native-section-size', tokens.sectionFontSize);
        setHostVar(host, '--gft-native-section-weight', tokens.sectionFontWeight);
        setHostVar(host, '--gft-native-section-tracking', tokens.sectionLetterSpacing);
      }

      if (timelineUi) {
        const host = timelineUi.shadowHost;
        setHostVar(host, '--gft-font', tokens.fontFamily);
      }
    }

    function syncNativeStyles(
      sidebar?: HTMLElement | null,
      anchor?: HTMLElement | null,
      force = false,
    ): void {
      if (cachedTokensTheme !== sharedState.theme) {
        cachedTokens = {};
        cachedTokensTheme = sharedState.theme;
        needsTokenSync = true;
      }

      // 若基础样式已提取且未强制刷新，仅在缺少激活态背景色时补充探测，避免高频 getComputedStyle
      if (!force && !needsTokenSync && cachedTokens.activeBg) {
        return;
      }

      const detected = detectNativeSidebarTokens(
        sidebar ?? currentSidebarEl,
        anchor ?? currentAnchorEl,
      );

      for (const [key, value] of Object.entries(detected)) {
        if (value) {
          cachedTokens[key as keyof NativeSidebarTokens] = value;
        }
      }

      if (cachedTokens.fontFamily && cachedTokens.textColor) {
        needsTokenSync = false;
      }

      applyTokensToHosts(cachedTokens);
    }

    function updateSidebarVisibility(sidebar: HTMLElement): void {
      if (!sidebarUi) return;
      const width = getSidebarWidth(sidebar);
      const nextDisplay = width < SIDEBAR_MIN_VISIBLE_WIDTH ? 'none' : 'block';
      if (sidebarUi.shadowHost.style.display !== nextDisplay) {
        sidebarUi.shadowHost.style.display = nextDisplay;
      }
    }

    function teardownSidebarUi(): void {
      sidebarResizeObserver?.disconnect();
      sidebarResizeObserver = null;
      unbindDragDelegation?.();
      unbindDragDelegation = null;
      sidebarUi?.remove();
      sidebarUi = null;
      currentSidebarEl = null;
      currentAnchorEl = null;
    }

    function isSidebarMountHealthy(target: SidebarMountTarget): boolean {
      if (!sidebarUi || !sidebarUi.shadowHost.isConnected) {
        return false;
      }
      if (currentSidebarEl !== target.sidebar || currentAnchorEl !== target.anchor) {
        return false;
      }
      if (target.insertMode === 'before') {
        return sidebarUi.shadowHost.parentElement === target.anchor.parentElement;
      }
      return sidebarUi.shadowHost.parentElement === target.anchor;
    }

    async function ensureSidebarMounted(): Promise<void> {
      if (ctx.isInvalid || isMountingSidebar) return;

      const target = findSidebarMountPoint();
      if (!target) {
        if (sidebarUi && !sidebarUi.shadowHost.isConnected) {
          teardownSidebarUi();
        }
        return;
      }

      if (isSidebarMountHealthy(target)) {
        markNativeChatItemsDraggable(target.sidebar);
        updateSidebarVisibility(target.sidebar);
        syncNativeStyles(target.sidebar, target.anchor, false);
        return;
      }

      isMountingSidebar = true;
      try {
        teardownSidebarUi();

        const ui = await createShadowRootUi(ctx, {
          name: 'gemini-folders-ui',
          position: 'inline',
          anchor: target.anchor,
          append: target.insertMode === 'before' ? 'before' : 'first',
          onMount(uiContainer, _shadow, shadowHost) {
            shadowHost.setAttribute(EXT_ROOT_ATTR, 'true');
            shadowHost.style.display = 'block';
            shadowHost.style.width = '100%';
            uiContainer.style.width = '100%';

            const app = createApp({
              render: () =>
                h(FolderTree, {
                  currentChatId: sharedState.currentChatId,
                  theme: sharedState.theme,
                  overlayContainer: sharedState.overlayContainer,
                }),
            });
            app.mount(uiContainer);
            return app;
          },
          onRemove(app) {
            app?.unmount();
          },
        });

        if (ctx.isInvalid) {
          ui.remove();
          return;
        }

        ui.mount();
        sidebarUi = ui;
        currentSidebarEl = target.sidebar;
        currentAnchorEl = target.anchor;
        needsTokenSync = true;

        syncNativeStyles(target.sidebar, target.anchor, true);
        updateSidebarVisibility(target.sidebar);
        sidebarResizeObserver = new ResizeObserver(() => {
          updateSidebarVisibility(target.sidebar);
        });
        sidebarResizeObserver.observe(target.sidebar);

        unbindDragDelegation = bindNativeHistoryDragDelegation(target.sidebar);
      } finally {
        isMountingSidebar = false;
      }
    }

    async function ensureTimelineMounted(): Promise<void> {
      if (ctx.isInvalid || isMountingTimeline) return;
      if (timelineUi && timelineUi.shadowHost.isConnected) {
        return;
      }
      if (!document.body) return;

      isMountingTimeline = true;
      try {
        timelineUi?.remove();
        timelineUi = null;
        sharedState.overlayContainer = null;

        const ui = await createShadowRootUi(ctx, {
          name: 'gemini-timeline-ui',
          position: 'overlay',
          anchor: 'body',
          zIndex: 2147483640,
          onMount(uiContainer, _shadow, shadowHost) {
            shadowHost.setAttribute(EXT_ROOT_ATTR, 'true');
            uiContainer.style.position = 'fixed';
            uiContainer.style.inset = '0';
            uiContainer.style.pointerEvents = 'none';
            uiContainer.style.zIndex = '2147483640';

            sharedState.overlayContainer = markRaw(uiContainer);

            const app = createApp({
              render: () => [
                h(TimelineNav, {
                  chatId: sharedState.currentChatId,
                  theme: sharedState.theme,
                }),
                h(QuotaBadge, {
                  chatId: sharedState.currentChatId,
                  theme: sharedState.theme,
                }),
              ],
            });
            app.mount(uiContainer);
            return app;
          },
          onRemove(app) {
            sharedState.overlayContainer = null;
            app?.unmount();
          },
        });

        if (ctx.isInvalid) {
          ui.remove();
          return;
        }

        ui.mount();
        timelineUi = ui;
        applyTokensToHosts(cachedTokens);
      } finally {
        isMountingTimeline = false;
      }
    }

    function syncNativeChatTitlesThrottled(): void {
      const now = Date.now();
      if (now - lastTitleSyncAt < 3000) return;
      lastTitleSyncAt = now;

      const nativeChats = getAllNativeChats(currentSidebarEl ?? document);
      void syncChatTitlesBatch(nativeChats);
    }

    function scheduleGuardCheck(): void {
      if (guardTimer !== null || ctx.isInvalid) return;
      guardTimer = window.setTimeout(() => {
        guardTimer = null;
        void ensureSidebarMounted();
        void ensureTimelineMounted();
        syncNativeChatTitlesThrottled();
      }, 150);
    }

    const stopEnterKeyBehavior = bindEnterKeyBehavior();
    const stopCodeCollapse = bindLongCodeBlockCollapse();

    const stopThemeObserver = observeThemeChange((theme) => {
      sharedState.theme = theme;
      cachedTokens = {};
      cachedTokensTheme = theme;
      needsTokenSync = true;
      scheduleGuardCheck();
    });

    const stopRouteObserver = observeRouteChange((_url, chatId) => {
      sharedState.currentChatId = chatId;
      needsTokenSync = true;
      scheduleGuardCheck();
    });

    const globalObserver = new MutationObserver((mutations) => {
      const bothUiHealthy = Boolean(
        sidebarUi?.shadowHost.isConnected && timelineUi?.shadowHost.isConnected,
      );

      for (let i = 0; i < mutations.length; i++) {
        const target = mutations[i].target as HTMLElement | null;
        if (!target) continue;
        if (target.closest?.(`[${EXT_ROOT_ATTR}="true"]`)) {
          continue;
        }
        // 双方 UI 均正常挂载时，忽略对话主区域内部的流式输出变更
        if (bothUiHealthy && target.closest?.('main, chat-window, infinite-scroller')) {
          continue;
        }
        scheduleGuardCheck();
        break;
      }
    });

    if (document.body) {
      globalObserver.observe(document.body, {
        childList: true,
        subtree: true,
      });
    }

    await Promise.all([ensureTimelineMounted(), ensureSidebarMounted()]);

    ctx.onInvalidated(() => {
      if (guardTimer !== null) {
        window.clearTimeout(guardTimer);
        guardTimer = null;
      }
      globalObserver.disconnect();
      stopEnterKeyBehavior();
      stopCodeCollapse();
      stopRouteObserver();
      stopThemeObserver();
      teardownSidebarUi();
      sharedState.overlayContainer = null;
      timelineUi?.remove();
      timelineUi = null;
    });
  },
});