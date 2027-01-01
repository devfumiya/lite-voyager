import {
  DRAG_MIME_TYPE,
  type ChatDragPayload,
  type MessageRole,
  type NativeChatInfo,
  type NativeSidebarTokens,
  type SidebarMountTarget,
  type ThemeMode,
  type TimelineTurn,
} from '../types';

export const GEMINI_SELECTORS = {
  sidebarRoots: [
    'bard-sidenav',
    'mat-sidenav',
    'side-navigation-content',
    'nav[aria-label]',
    '[data-test-id="side-nav"]',
  ],
  sidebarScrollContainers: [
    'infinite-scroller',
    'bard-sidenav .overflow-container',
    'side-navigation-content .overflow-container',
    'side-navigation-content',
    'bard-sidenav [class*="scroll"]',
    'mat-sidenav .mat-drawer-inner-container',
  ],
  chatsSectionAnchors: [
    'expandable-section[data-test-id="chats-expandable-section"]',
    '[data-test-id="chats-expandable-section"]',
  ],
  historyListContainers: [
    'conversations-list',
    '[data-test-id="all-conversations"]',
    '.conversations-container',
    '.conversation-items-container',
  ],
  nativeChatItems: [
    'a[href*="/app/"]',
    '[data-test-id="conversation"]',
    'conversations-list .conversation',
  ],
  nativeChatTitleNodes: [
    'span.title-text',
    '.title-text',
    '.conversation-title',
    '[data-test-id="conversation-title"]',
    '.title',
  ],
  nativeSectionTitleNodes: [
    '.expandable-section-title',
    '.title-container',
    '.conversation-group-title',
    '[data-test-id="conversations-header"]',
    '[class*="section-title"]',
    '[class*="group-title"]',
    'h2',
    'h3',
  ],
  promptInputs: [
    'rich-textarea .ql-editor[contenteditable="true"]',
    'rich-textarea [contenteditable="true"]',
    '.ql-editor[contenteditable="true"]',
    'input-area-v2 [contenteditable="true"]',
    'input-area-v2 textarea',
    '.text-input-field [contenteditable="true"]',
    '.text-input-field textarea',
  ],
  sendButtons: [
    'button.send-button',
    'button[data-test-id="send-button"]',
    '.send-button-container button',
    'button[aria-label*="发送"]',
    'button[aria-label*="Send"]',
  ],
  // 一轮对话 = 一个用户提问节点，集中维护主选择器与降级选择器
  turnPrimaryUser: 'user-query',
  turnUserFallbacks: [
    '[data-test-id="user-query"]',
    '.user-query-container',
    'div[class*="user-query"]',
    'user-query-content',
  ],
} as const;

const NATIVE_CHAT_ITEMS_SELECTOR = GEMINI_SELECTORS.nativeChatItems.join(', ');
const PROMPT_INPUTS_SELECTOR = GEMINI_SELECTORS.promptInputs.join(', ');
const SEND_BUTTONS_SELECTOR = GEMINI_SELECTORS.sendButtons.join(', ');

const CHAT_ID_REGEX = /\/app\/([a-zA-Z0-9_-]+)/;
const ACCOUNT_PREFIX_REGEX = /^(\/u\/\d+)\//;
const DRAGGABLE_MARK_ATTR = 'data-gemini-ext-draggable';
const ICON_FONT_REGEX = /symbol|icon/i;
const STOP_BUTTON_LABEL_REGEX = /停止|stop/i;
const PREVIEW_MAX_LENGTH = 120;

interface NavigationLike extends EventTarget {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

export function extractChatIdFromUrl(url: string = window.location.href): string | null {
  try {
    const parsed = new URL(url, window.location.origin);
    const match = parsed.pathname.match(CHAT_ID_REGEX);
    return match ? match[1] : null;
  } catch {
    const match = url.match(CHAT_ID_REGEX);
    return match ? match[1] : null;
  }
}

export function getCurrentChatId(): string | null {
  return extractChatIdFromUrl(window.location.href);
}

export function buildChatPath(chatId: string): string {
  const prefixMatch = window.location.pathname.match(ACCOUNT_PREFIX_REGEX);
  const prefix = prefixMatch ? prefixMatch[1] : '';
  return `${prefix}/app/${chatId}`;
}

function queryFirst(selectors: readonly string[], root: ParentNode = document): HTMLElement | null {
  for (const selector of selectors) {
    const found = root.querySelector<HTMLElement>(selector);
    if (found) return found;
  }
  return null;
}

function findScrollableAncestor(el: HTMLElement): HTMLElement | null {
  let current: HTMLElement | null = el.parentElement;
  while (current && current !== document.body) {
    const style = window.getComputedStyle(current);
    const overflowY = style.overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

export function findSidebarMountPoint(): SidebarMountTarget | null {
  const sidebar = queryFirst(GEMINI_SELECTORS.sidebarRoots);
  if (!sidebar) return null;

  // 优先挂载在「笔记本」下方的 section-divider 之后、「全部」区块之前
  const chatsSection = queryFirst(GEMINI_SELECTORS.chatsSectionAnchors, sidebar);
  if (chatsSection && chatsSection.parentElement) {
    return {
      anchor: chatsSection,
      sidebar,
      insertMode: 'before',
    };
  }

  const historyList = queryFirst(GEMINI_SELECTORS.historyListContainers, sidebar);
  if (historyList && historyList.parentElement) {
    const expandableAncestor = historyList.closest<HTMLElement>('expandable-section');
    if (expandableAncestor && expandableAncestor.parentElement) {
      return {
        anchor: expandableAncestor,
        sidebar,
        insertMode: 'before',
      };
    }
    return {
      anchor: historyList,
      sidebar,
      insertMode: 'before',
    };
  }

  const firstChatLink = sidebar.querySelector<HTMLElement>('a[href*="/app/"]');
  if (firstChatLink) {
    const listContainer =
      firstChatLink.closest<HTMLElement>('expandable-section, conversations-list, ul, [role="list"]') ??
      firstChatLink.parentElement;
    if (listContainer && listContainer.parentElement) {
      return {
        anchor: listContainer,
        sidebar,
        insertMode: 'before',
      };
    }
  }

  const scrollContainer = queryFirst(GEMINI_SELECTORS.sidebarScrollContainers, sidebar);
  if (scrollContainer) {
    return {
      anchor: scrollContainer,
      sidebar,
      insertMode: 'prepend',
    };
  }

  const fallbackScroll = firstChatLink ? findScrollableAncestor(firstChatLink) : null;
  if (fallbackScroll) {
    return {
      anchor: fallbackScroll,
      sidebar,
      insertMode: 'prepend',
    };
  }

  return null;
}

export function getSidebarWidth(sidebar: HTMLElement): number {
  return sidebar.getBoundingClientRect().width;
}

function parseRgbColor(colorStr: string): [number, number, number, number] | null {
  const match = colorStr.match(
    /rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)/i,
  );
  if (!match) return null;
  return [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    match[4] !== undefined ? Number(match[4]) : 1,
  ];
}

function isDistinctBackground(bg: string, baseBg: string): boolean {
  const rgba = parseRgbColor(bg);
  if (!rgba || rgba[3] <= 0.02) return false;
  const baseRgba = parseRgbColor(baseBg);
  if (!baseRgba || baseRgba[3] <= 0.02) return true;

  const diff =
    Math.abs(rgba[0] - baseRgba[0]) +
    Math.abs(rgba[1] - baseRgba[1]) +
    Math.abs(rgba[2] - baseRgba[2]);
  return diff >= 8 || Math.abs(rgba[3] - baseRgba[3]) >= 0.05;
}

function getEffectiveBackground(el: HTMLElement | null): string {
  let current = el;
  while (current && current !== document.documentElement) {
    const bg = window.getComputedStyle(current).backgroundColor;
    const rgba = parseRgbColor(bg);
    if (rgba && rgba[3] > 0.02) return bg;
    current = current.parentElement;
  }
  return document.body ? window.getComputedStyle(document.body).backgroundColor : '';
}

function findTextElementInChatItem(el: HTMLElement): HTMLElement | null {
  for (const selector of GEMINI_SELECTORS.nativeChatTitleNodes) {
    const node = el.querySelector<HTMLElement>(selector);
    if (!node) continue;
    const text = node.textContent?.trim();
    if (!text) continue;
    const style = window.getComputedStyle(node);
    if (!ICON_FONT_REGEX.test(style.fontFamily)) {
      return node;
    }
  }

  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let bestEl: HTMLElement | null = null;
  let bestLen = 0;

  let current = walker.nextNode();
  while (current) {
    const text = current.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const parent = current.parentElement;
    // 先比较文本长度，避免对更短的节点调用 getComputedStyle / getBoundingClientRect
    if (
      text.length > bestLen &&
      parent &&
      !parent.closest('button, svg, mat-icon, [aria-hidden="true"], .cdk-visually-hidden')
    ) {
      const style = window.getComputedStyle(parent);
      const rect = parent.getBoundingClientRect();
      if (
        !ICON_FONT_REGEX.test(style.fontFamily) &&
        style.visibility !== 'hidden' &&
        rect.width > 0 &&
        rect.height > 0
      ) {
        bestEl = parent;
        bestLen = text.length;
      }
    }
    current = walker.nextNode();
  }

  return bestEl;
}

function getPillAnchorElement(el: HTMLElement): HTMLElement {
  if (el.tagName === 'A') return el;
  return (
    el.querySelector<HTMLElement>('a[href*="/app/"]') ??
    el.closest<HTMLElement>('a[href*="/app/"]') ??
    el
  );
}

function findActivePillInfo(
  el: HTMLElement,
  sidebarBg: string,
): { bg: string; element: HTMLElement } | null {
  const pillAnchor = getPillAnchorElement(el);
  const candidates: Array<HTMLElement | null> = [
    pillAnchor,
    el,
    pillAnchor.parentElement,
  ];

  for (const node of candidates) {
    if (!node) continue;
    const bg = window.getComputedStyle(node).backgroundColor;
    if (isDistinctBackground(bg, sidebarBg)) {
      return { bg, element: node };
    }
  }
  return null;
}

function findNativeSectionTitleElement(
  sidebar: HTMLElement,
  anchor?: HTMLElement | null,
): HTMLElement | null {
  const directSelectors = [
    '.expandable-section-title',
    '[data-test-id="chats-expandable-section"] .expandable-section-title',
  ];

  for (const selector of directSelectors) {
    const found =
      anchor?.querySelector<HTMLElement>(selector) ??
      sidebar.querySelector<HTMLElement>(selector);
    if (found && !found.closest('[data-gemini-ext-root="true"]')) {
      const style = window.getComputedStyle(found);
      if (!ICON_FONT_REGEX.test(style.fontFamily)) {
        return found;
      }
    }
  }

  for (const selector of GEMINI_SELECTORS.nativeSectionTitleNodes) {
    const el = sidebar.querySelector<HTMLElement>(selector);
    if (!el || el.closest('[data-gemini-ext-root="true"]')) continue;
    const text = el.textContent?.trim();
    if (!text || text.length > 16) continue;
    const style = window.getComputedStyle(el);
    if (!ICON_FONT_REGEX.test(style.fontFamily)) {
      return el;
    }
  }

  return null;
}

function resolveChatContainerElement(el: HTMLElement): HTMLElement {
  return (
    el.closest<HTMLElement>('a[href*="/app/"]') ??
    el.closest<HTMLElement>(NATIVE_CHAT_ITEMS_SELECTOR) ??
    el
  );
}

function collectChatsInScope(scope: ParentNode): NativeChatInfo[] {
  const seen = new Set<string>();
  const results: NativeChatInfo[] = [];

  const anchorNodes = scope.querySelectorAll<HTMLElement>('a[href*="/app/"]');
  const nodes =
    anchorNodes.length > 0
      ? anchorNodes
      : scope.querySelectorAll<HTMLElement>(NATIVE_CHAT_ITEMS_SELECTOR);

  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    if (el.closest('[data-gemini-ext-root="true"]')) continue;
    const info = extractChatInfoFromElement(el);
    if (!info || seen.has(info.chatId)) continue;
    seen.add(info.chatId);
    results.push(info);
  }

  return results;
}

export function detectNativeSidebarTokens(
  sidebar?: HTMLElement | null,
  anchor?: HTMLElement | null,
): NativeSidebarTokens {
  const resolvedSidebar = sidebar ?? queryFirst(GEMINI_SELECTORS.sidebarRoots);
  const tokens: NativeSidebarTokens = {};

  if (!resolvedSidebar) return tokens;

  const sidebarBg = getEffectiveBackground(resolvedSidebar);
  const historyScope =
    (anchor && anchor.querySelector('a[href*="/app/"], [data-test-id="conversation"]')
      ? anchor
      : null) ??
    queryFirst(GEMINI_SELECTORS.historyListContainers, resolvedSidebar) ??
    resolvedSidebar;

  const currentChatId = getCurrentChatId();
  const anchorNodes = historyScope.querySelectorAll<HTMLElement>('a[href*="/app/"]');
  const candidateNodes =
    anchorNodes.length > 0
      ? anchorNodes
      : historyScope.querySelectorAll<HTMLElement>(NATIVE_CHAT_ITEMS_SELECTOR);

  const seenChatIds = new Set<string>();
  let activeElement: HTMLElement | null = null;
  let fallbackActiveElement: HTMLElement | null = null;
  let normalElement: HTMLElement | null = null;
  let fallbackNormalElement: HTMLElement | null = null;

  // 仅定位 1 个激活项与 1 个普通项，避免对全量历史列表执行标题提取
  for (let i = 0; i < candidateNodes.length; i += 1) {
    const rawNode = candidateNodes[i];
    if (rawNode.closest('[data-gemini-ext-root="true"]')) continue;

    const container = resolveChatContainerElement(rawNode);
    const chatId = extractChatIdFromElementAttributes(container);
    if (!chatId || seenChatIds.has(chatId)) continue;
    seenChatIds.add(chatId);

    const hasEmphasized = Boolean(container.querySelector('.gds-emphasized-body-s'));
    const isExactActive = Boolean(currentChatId && chatId === currentChatId);

    if (isExactActive) {
      // 若之前把其他项暂存为普通项，将其让位给当前项
      if (normalElement === container) normalElement = null;
      if (fallbackNormalElement === container) fallbackNormalElement = null;
      activeElement = container;
    } else {
      if (!activeElement && !fallbackActiveElement && (hasEmphasized || findActivePillInfo(container, sidebarBg))) {
        fallbackActiveElement = container;
      } else {
        if (!normalElement && !hasEmphasized) {
          normalElement = container;
        }
        if (!fallbackNormalElement) {
          fallbackNormalElement = container;
        }
      }
    }

    if ((activeElement || (!currentChatId && fallbackActiveElement)) && normalElement) {
      break;
    }
  }

  const resolvedActiveEl = activeElement ?? fallbackActiveElement;
  let resolvedNormalEl =
    normalElement && normalElement !== resolvedActiveEl
      ? normalElement
      : fallbackNormalElement && fallbackNormalElement !== resolvedActiveEl
        ? fallbackNormalElement
        : null;

  if (!resolvedNormalEl && seenChatIds.size > 1 && resolvedActiveEl) {
    // 极端情况下 fallbackActiveElement 占用了唯一普通候选，补找首个非激活项
    for (let i = 0; i < candidateNodes.length; i += 1) {
      const container = resolveChatContainerElement(candidateNodes[i]);
      if (container !== resolvedActiveEl && !container.closest('[data-gemini-ext-root="true"]')) {
        resolvedNormalEl = container;
        break;
      }
    }
  }

  const typographySourceEl = resolvedNormalEl ?? resolvedActiveEl;

  if (typographySourceEl) {
    const pillEl = getPillAnchorElement(typographySourceEl);
    const textEl = findTextElementInChatItem(typographySourceEl);

    const rowRect = pillEl.getBoundingClientRect();
    if (rowRect.height >= 28 && rowRect.height <= 42) {
      tokens.rowHeight = `${Math.round(rowRect.height)}px`;
    }

    const padLeft = parseFloat(window.getComputedStyle(pillEl).paddingLeft);
    if (Number.isFinite(padLeft) && padLeft >= 4 && padLeft <= 20) {
      tokens.itemPaddingX = `${Math.round(padLeft)}px`;
    }

    if (textEl) {
      const textStyle = window.getComputedStyle(textEl);

      if (textStyle.fontFamily && !ICON_FONT_REGEX.test(textStyle.fontFamily)) {
        tokens.fontFamily = textStyle.fontFamily;
      }

      const fontSizePx = parseFloat(textStyle.fontSize);
      if (Number.isFinite(fontSizePx) && fontSizePx >= 11 && fontSizePx <= 15) {
        tokens.fontSize = `${fontSizePx}px`;
      }

      const lineHeightPx = parseFloat(textStyle.lineHeight);
      if (Number.isFinite(lineHeightPx) && lineHeightPx >= 16 && lineHeightPx <= 26) {
        tokens.lineHeight = `${lineHeightPx}px`;
      }

      if (textStyle.letterSpacing) {
        tokens.letterSpacing = textStyle.letterSpacing;
      }

      if (textStyle.color) {
        tokens.textColor = textStyle.color;
      }

      if (resolvedNormalEl && textStyle.fontWeight) {
        tokens.fontWeight = textStyle.fontWeight;
      }
    }
  }

  if (!resolvedNormalEl) {
    const bodyS = resolvedSidebar.querySelector<HTMLElement>('.title-text.gds-body-s');
    if (bodyS && !bodyS.closest('[data-gemini-ext-root="true"]')) {
      const cs = window.getComputedStyle(bodyS);
      if (cs.fontFamily && !ICON_FONT_REGEX.test(cs.fontFamily)) {
        tokens.fontFamily = cs.fontFamily;
      }
      const sizePx = parseFloat(cs.fontSize);
      if (Number.isFinite(sizePx) && sizePx >= 11 && sizePx <= 15) {
        tokens.fontSize = `${sizePx}px`;
      }
      if (cs.fontWeight) {
        tokens.fontWeight = cs.fontWeight;
      }
      const lhPx = parseFloat(cs.lineHeight);
      if (Number.isFinite(lhPx) && lhPx >= 16 && lhPx <= 26) {
        tokens.lineHeight = `${lhPx}px`;
      }
      if (cs.color) {
        tokens.textColor = cs.color;
      }
    }
  }

  if (resolvedActiveEl) {
    const pillInfo = findActivePillInfo(resolvedActiveEl, sidebarBg);
    if (pillInfo) {
      tokens.activeBg = pillInfo.bg;
    }

    const activeTextEl = findTextElementInChatItem(resolvedActiveEl);
    if (activeTextEl) {
      const activeTextStyle = window.getComputedStyle(activeTextEl);
      if (activeTextStyle.color) {
        tokens.activeTextColor = activeTextStyle.color;
      }
      if (activeTextStyle.fontWeight) {
        tokens.activeFontWeight = activeTextStyle.fontWeight;
      }
    }
  }

  const sectionEl = findNativeSectionTitleElement(resolvedSidebar, anchor);
  if (sectionEl) {
    const sectionStyle = window.getComputedStyle(sectionEl);
    if (sectionStyle.fontFamily && !ICON_FONT_REGEX.test(sectionStyle.fontFamily) && !tokens.fontFamily) {
      tokens.fontFamily = sectionStyle.fontFamily;
    }
    if (sectionStyle.color) {
      tokens.sectionColor = sectionStyle.color;
    }
    const sectionSizePx = parseFloat(sectionStyle.fontSize);
    if (Number.isFinite(sectionSizePx) && sectionSizePx >= 11 && sectionSizePx <= 15) {
      tokens.sectionFontSize = `${sectionSizePx}px`;
    }
    if (sectionStyle.fontWeight) {
      tokens.sectionFontWeight = sectionStyle.fontWeight;
    }
    if (sectionStyle.letterSpacing) {
      tokens.sectionLetterSpacing = sectionStyle.letterSpacing;
    }
  }

  return tokens;
}

function extractTitleFromChatElement(el: HTMLElement, fallbackId: string): string {
  const leafTextEl = findTextElementInChatItem(el);
  const leafText = leafTextEl?.textContent?.replace(/\s+/g, ' ').trim();
  if (leafText && leafText.length > 0) {
    return leafText;
  }

  const ariaLabel = el.getAttribute('aria-label')?.trim();
  if (ariaLabel) {
    return ariaLabel;
  }

  const rawText = (el.innerText || el.textContent || '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);

  return rawText || fallbackId;
}

function extractChatIdFromElementAttributes(el: HTMLElement): string | null {
  const anchor =
    el.tagName === 'A'
      ? (el as HTMLAnchorElement)
      : el.querySelector<HTMLAnchorElement>('a[href*="/app/"]') ??
        el.closest<HTMLAnchorElement>('a[href*="/app/"]');

  if (anchor?.href) {
    const id = extractChatIdFromUrl(anchor.href);
    if (id) return id;
  }

  const jslog = el.getAttribute('jslog') ?? '';
  const jslogMatch = jslog.match(/["']c_([a-zA-Z0-9_-]{8,})["']/);
  if (jslogMatch) {
    return jslogMatch[1];
  }

  return null;
}

export function extractChatInfoFromElement(el: HTMLElement): NativeChatInfo | null {
  const container = resolveChatContainerElement(el);

  const chatId = extractChatIdFromElementAttributes(container);
  if (!chatId) return null;

  const title = extractTitleFromChatElement(container, chatId);
  const href = buildChatPath(chatId);

  return {
    chatId,
    title,
    href,
    element: container,
  };
}

export function getAllNativeChats(root: ParentNode = document): NativeChatInfo[] {
  const sidebar = queryFirst(GEMINI_SELECTORS.sidebarRoots, root) ?? root;
  return collectChatsInScope(sidebar);
}

export function markNativeChatItemsDraggable(sidebar: HTMLElement): void {
  const nodes = sidebar.querySelectorAll<HTMLElement>(NATIVE_CHAT_ITEMS_SELECTOR);

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node.closest('[data-gemini-ext-root="true"]')) continue;
    if (node.getAttribute(DRAGGABLE_MARK_ATTR) === '1' && node.draggable) continue;
    const container = resolveChatContainerElement(node);
    if (!extractChatIdFromElementAttributes(container)) continue;
    container.setAttribute('draggable', 'true');
    container.setAttribute(DRAGGABLE_MARK_ATTR, '1');
  }
}

export function bindNativeHistoryDragDelegation(
  sidebar: HTMLElement,
  onDragStateChange?: (dragging: boolean) => void,
): () => void {
  markNativeChatItemsDraggable(sidebar);

  let activeDraggedEl: HTMLElement | null = null;

  const handleDragStart = (event: DragEvent): void => {
    const target = event.target as HTMLElement | null;
    if (!target || target.closest('[data-gemini-ext-root="true"]')) return;

    const info = extractChatInfoFromElement(target);
    if (!info || !event.dataTransfer) return;

    const payload: ChatDragPayload = {
      type: 'chat',
      chatId: info.chatId,
      title: info.title,
      sourceFolderId: null,
    };

    const serialized = JSON.stringify(payload);
    event.dataTransfer.setData(DRAG_MIME_TYPE, serialized);
    event.dataTransfer.setData('text/plain', serialized);
    event.dataTransfer.effectAllowed = 'move';

    activeDraggedEl = info.element;
    activeDraggedEl.style.opacity = '0.5';
    onDragStateChange?.(true);
  };

  const handleDragEnd = (): void => {
    if (activeDraggedEl) {
      activeDraggedEl.style.opacity = '';
      activeDraggedEl = null;
    }
    onDragStateChange?.(false);
  };

  sidebar.addEventListener('dragstart', handleDragStart, true);
  sidebar.addEventListener('dragend', handleDragEnd, true);

  return () => {
    sidebar.removeEventListener('dragstart', handleDragStart, true);
    sidebar.removeEventListener('dragend', handleDragEnd, true);
    if (activeDraggedEl) {
      activeDraggedEl.style.opacity = '';
      activeDraggedEl = null;
    }
  };
}

function findGeminiPromptInput(target: HTMLElement | null): HTMLElement | null {
  if (!target) return null;
  if (target.closest('[data-gemini-ext-root="true"]')) return null;

  const matched = target.closest<HTMLElement>(PROMPT_INPUTS_SELECTOR);
  if (matched) return matched;

  const textbox = target.closest<HTMLElement>('[role="textbox"][contenteditable="true"]');
  if (textbox && !textbox.closest('[data-gemini-ext-root="true"]')) {
    return textbox;
  }

  return null;
}

function findGeminiSendButton(inputEl: HTMLElement): HTMLButtonElement | null {
  const scope =
    inputEl.closest<HTMLElement>(
      'input-area-v2, .input-area-container, .input-area, .text-input-field, form',
    ) ?? document;

  const candidates = scope.querySelectorAll<HTMLButtonElement>(SEND_BUTTONS_SELECTOR);

  for (let i = 0; i < candidates.length; i += 1) {
    const btn = candidates[i];
    if (btn.closest('[data-gemini-ext-root="true"]')) continue;
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
    if (btn.classList.contains('stop')) continue;

    const ariaLabel = btn.getAttribute('aria-label') ?? '';
    if (STOP_BUTTON_LABEL_REGEX.test(ariaLabel)) continue;

    const rect = btn.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;

    return btn;
  }

  return null;
}

function insertNewlineInTextarea(textarea: HTMLTextAreaElement): void {
  textarea.focus();
  if (document.execCommand('insertText', false, '\n')) {
    return;
  }
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  textarea.setRangeText('\n', start, end, 'end');
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

export function bindEnterKeyBehavior(): () => void {
  let isSyntheticDispatch = false;
  let lastCompositionEndAt = 0;

  const handleCompositionEnd = (): void => {
    lastCompositionEndAt = Date.now();
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (isSyntheticDispatch || !event.isTrusted) return;
    if (event.key !== 'Enter') return;
    if (event.isComposing || event.keyCode === 229) return;
    if (Date.now() - lastCompositionEndAt < 40) return;

    const path = event.composedPath();
    if (
      path.some(
        (node) => node instanceof HTMLElement && node.hasAttribute('data-gemini-ext-root'),
      )
    ) {
      return;
    }

    const rawTarget = (
      path[0] instanceof HTMLElement ? path[0] : event.target
    ) as HTMLElement | null;
    const inputEl = findGeminiPromptInput(rawTarget);
    if (!inputEl) return;

    const isPlainEnter =
      !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
    const isSendShortcut =
      (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey;

    if (isPlainEnter) {
      event.preventDefault();
      event.stopImmediatePropagation();
      event.stopPropagation();

      if (inputEl instanceof HTMLTextAreaElement) {
        insertNewlineInTextarea(inputEl);
        return;
      }

      let handledByEditor = false;
      isSyntheticDispatch = true;
      try {
        const shiftEnter = new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
          composed: true,
        });
        handledByEditor = !inputEl.dispatchEvent(shiftEnter);
      } finally {
        isSyntheticDispatch = false;
      }

      if (!handledByEditor) {
        const inserted = document.execCommand('insertLineBreak');
        if (!inserted) {
          document.execCommand('insertText', false, '\n');
        }
      }
      return;
    }

    if (isSendShortcut) {
      event.preventDefault();
      event.stopImmediatePropagation();
      event.stopPropagation();

      const sendButton = findGeminiSendButton(inputEl);
      if (sendButton) {
        sendButton.click();
        return;
      }

      isSyntheticDispatch = true;
      try {
        const plainEnter = new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
          composed: true,
        });
        inputEl.dispatchEvent(plainEnter);
      } finally {
        isSyntheticDispatch = false;
      }
    }
  };

  window.addEventListener('compositionend', handleCompositionEnd, true);
  window.addEventListener('keydown', handleKeyDown, true);

  return () => {
    window.removeEventListener('compositionend', handleCompositionEnd, true);
    window.removeEventListener('keydown', handleKeyDown, true);
  };
}

export function navigateToChat(chatId: string): void {
  if (!chatId) return;
  if (getCurrentChatId() === chatId) return;

  const sidebar = queryFirst(GEMINI_SELECTORS.sidebarRoots);
  if (sidebar) {
    // 优先直查目标 href 链接，避免全量解析侧边栏所有会话
    const escapedId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(chatId)
        : chatId.replace(/[^a-zA-Z0-9_-]/g, '');
    const directLink = sidebar.querySelector<HTMLElement>(`a[href*="/app/${escapedId}"]`);
    if (directLink && !directLink.closest('[data-gemini-ext-root="true"]')) {
      directLink.click();
      return;
    }

    const nativeChats = getAllNativeChats(sidebar);
    const match = nativeChats.find((item) => item.chatId === chatId);
    if (match) {
      const clickable =
        match.element.tagName === 'A'
          ? match.element
          : match.element.querySelector<HTMLElement>('a[href*="/app/"]') ?? match.element;
      clickable.click();
      return;
    }
  }

  const targetPath = buildChatPath(chatId);
  const previousPath = window.location.pathname;
  window.history.pushState({}, '', targetPath);
  window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));

  window.setTimeout(() => {
    if (window.location.pathname === previousPath) {
      window.location.assign(targetPath);
    }
  }, 250);
}

const STRICT_NON_TEXT_SELECTOR =
  'button, mat-icon, svg, script, style, textarea, input, .mat-mdc-tooltip';

const HIDDEN_A11Y_SELECTOR =
  '.cdk-visually-hidden, .visually-hidden, .sr-only, [hidden]';

const NON_TEXT_WITH_HIDDEN_SELECTOR = `${STRICT_NON_TEXT_SELECTOR}, ${HIDDEN_A11Y_SELECTOR}`;

const PRIMARY_QUERY_CONTAINERS = [
  '.query-text',
  '[data-test-id="query-text"]',
  '.user-query-bubble-with-background',
] as const;

const IMAGE_ATTACHMENT_SELECTOR =
  'img:not([class*="avatar"]):not([alt*="avatar" i]):not([alt*="头像"]), user-query-file-preview, [data-test-id*="image"], [data-test-id*="file-preview"], picture, canvas';

const ZERO_WIDTH_REGEX = /[\u200B-\u200D\uFEFF]/g;
const SPEAKER_STANDALONE_REGEX = /^(你说|You said)\s*[:：]?$/i;
const SPEAKER_PREFIX_REGEX = /^(你说|You said)\s*[:：]?\s*/i;

function normalizeSpaces(raw: string): string {
  return raw
    .replace(ZERO_WIDTH_REGEX, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncatePreview(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}

function dedupeSegments(rawSegments: string[]): string[] {
  const cleaned: string[] = [];

  for (const raw of rawSegments) {
    let seg = normalizeSpaces(raw);
    if (!seg) continue;

    if (cleaned.length === 0) {
      if (SPEAKER_STANDALONE_REGEX.test(seg)) continue;
      seg = seg.replace(SPEAKER_PREFIX_REGEX, '').trim();
      if (!seg) continue;
    }

    if (cleaned[cleaned.length - 1] === seg) continue;
    cleaned.push(seg);
  }

  // 处理多行整段重复（如 [A, B, A, B] -> [A, B]）
  if (cleaned.length >= 2 && cleaned.length % 2 === 0) {
    const half = cleaned.length / 2;
    const isDoubled = cleaned
      .slice(0, half)
      .every((item, idx) => item === cleaned[half + idx]);
    if (isDoubled) {
      return cleaned.slice(0, half);
    }
  }

  return cleaned;
}

/**
 * 零 DOM 克隆提取纯文本预览，避免深拷贝大型提问节点造成内存抖动
 */
function extractCleanTextFromNode(
  source: HTMLElement,
  stripHiddenA11y: boolean,
  maxLength: number,
): string {
  const excludeSelector = stripHiddenA11y
    ? NON_TEXT_WITH_HIDDEN_SELECTOR
    : STRICT_NON_TEXT_SELECTOR;

  const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
  const rawSegments: string[] = [];
  // 留出充足冗余以保留去重与说话人前缀剥离能力，同时防止超长提问遍历整棵子树
  const charBudget = Math.max(maxLength * 4, 480);
  let collectedChars = 0;

  let node = walker.nextNode();
  while (node && collectedChars < charBudget) {
    const parent = node.parentElement;
    if (parent) {
      const excludedAncestor = parent.closest(excludeSelector);
      const isExcludedDescendant =
        excludedAncestor !== null &&
        excludedAncestor !== source &&
        source.contains(excludedAncestor);

      if (!isExcludedDescendant) {
        const lines = (node.textContent ?? '').split(/[\r\n]+/);
        for (const line of lines) {
          const normalized = normalizeSpaces(line);
          if (normalized) {
            rawSegments.push(normalized);
            collectedChars += normalized.length;
            if (collectedChars >= charBudget) break;
          }
        }
      }
    }
    node = walker.nextNode();
  }

  const segments = dedupeSegments(rawSegments);
  let text = normalizeSpaces(segments.join(' '))
    .replace(SPEAKER_PREFIX_REGEX, '')
    .trim();

  if (!text) return '';

  // 多文本节点拼接时，再做一次整串折半去重（防 "短文本 短文本"）
  if (rawSegments.length > 1) {
    const repeated = text.match(/^(.{2,}?)\s+\1$/);
    if (repeated) {
      text = repeated[1].trim();
    }
  }

  return truncatePreview(text, maxLength);
}

function hasImageAttachment(el: HTMLElement): boolean {
  return Boolean(el.querySelector(IMAGE_ATTACHMENT_SELECTOR));
}

/**
 * 懒提取单个用户提问节点的预览（供悬停气泡按需调用）
 * 未提取到有效内容时返回空串，避免把 #N 写入缓存
 */
export function extractQueryPreview(
  el: HTMLElement | null,
  _turnIndex?: number,
  maxLength: number = PREVIEW_MAX_LENGTH,
): string {
  if (!el || !el.isConnected) return '';

  // 1. 优先锁定首个命中的主提问容器（只取单份，避免副本重复拼接）
  for (const selector of PRIMARY_QUERY_CONTAINERS) {
    const matches = el.querySelectorAll<HTMLElement>(selector);
    for (let i = 0; i < matches.length; i += 1) {
      const preview = extractCleanTextFromNode(matches[i], true, maxLength);
      if (preview) return preview;
    }
  }

  // 2. 兜底 A：整节点清洗（排除按钮、图标与无障碍隐藏文本）
  const cleanFallback = extractCleanTextFromNode(el, true, maxLength);
  if (cleanFallback) return cleanFallback;

  // 3. 兜底 B：极限提取（仅排除按钮与图标，保留所有文本节点并剔除「你说」）
  const relaxedFallback = extractCleanTextFromNode(el, false, maxLength);
  if (relaxedFallback) return relaxedFallback;

  // 4. 纯图片提问
  if (hasImageAttachment(el)) {
    return '[图片]';
  }

  return '';
}

/**
 * 利用 querySelectorAll 前序遍历特性，O(N) 过滤嵌套后代节点
 */
function filterOutNestedElements(elements: HTMLElement[]): HTMLElement[] {
  if (elements.length <= 1) return elements;

  const result: HTMLElement[] = [];
  let lastKept: HTMLElement | null = null;

  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i];
    if (lastKept && lastKept.contains(el)) {
      continue;
    }
    result.push(el);
    lastKept = el;
  }

  return result;
}

/**
 * 提取当前对话的所有轮次锚点：一轮对话 = 一个用户提问节点（user-query）
 * 预览文本保持为空字符串，悬停时再通过 extractQueryPreview 懒读取
 */
export function extractConversationTurns(root: ParentNode = document): TimelineTurn[] {
  let matchedNodes = Array.from(
    root.querySelectorAll<HTMLElement>(GEMINI_SELECTORS.turnPrimaryUser),
  ).filter((el) => !el.closest('[data-gemini-ext-root="true"]'));

  if (matchedNodes.length === 0) {
    for (const selector of GEMINI_SELECTORS.turnUserFallbacks) {
      const nodes = Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
        (el) => !el.closest('[data-gemini-ext-root="true"]'),
      );
      if (nodes.length > 0) {
        matchedNodes = nodes;
        break;
      }
    }
  }

  const deduped = filterOutNestedElements(matchedNodes);
  const role: MessageRole = 'user';
  const turns: TimelineTurn[] = [];

  for (let i = 0; i < deduped.length; i += 1) {
    const element = deduped[i];
    if (element.offsetParent !== null || element.getBoundingClientRect().height > 0) {
      turns.push({
        turnIndex: turns.length,
        role,
        preview: '',
        element,
      });
    }
  }

  return turns;
}

const SCROLL_TOP_OFFSET = 80;
const TELEPORT_THRESHOLD = 1600;
const TELEPORT_GLIDE_DISTANCE = 500;
const TELEPORT_GLIDE_DURATION = 380;
const MIN_SCROLL_DURATION = 240;
const MAX_SCROLL_DURATION = 420;
const FOCUS_PULSE_DURATION = 850;

const activeFocusAnimations = new WeakMap<HTMLElement, Animation>();

function easeOutQuint(t: number): number {
  return 1 - Math.pow(1 - t, 5);
}

function isDocumentScrollElement(el: HTMLElement): boolean {
  return el === document.documentElement || el === document.body;
}

function findRealScrollContainer(element: HTMLElement): HTMLElement {
  let current: HTMLElement | null = element.parentElement;

  while (current && current !== document.body && current !== document.documentElement) {
    const { overflowY } = window.getComputedStyle(current);
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      current.scrollHeight > current.clientHeight + 1
    ) {
      return current;
    }
    current = current.parentElement;
  }

  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

function getContainerScrollTop(container: HTMLElement): number {
  return isDocumentScrollElement(container) ? window.scrollY : container.scrollTop;
}

function setContainerScrollTopInstant(container: HTMLElement, top: number): void {
  if (isDocumentScrollElement(container)) {
    window.scrollTo({ top, behavior: 'instant' as ScrollBehavior });
  } else if (typeof container.scrollTo === 'function') {
    container.scrollTo({ top, behavior: 'instant' as ScrollBehavior });
  } else {
    container.scrollTop = top;
  }
}

function computeTargetScrollTop(
  element: HTMLElement,
  container: HTMLElement,
  topOffset: number,
): number {
  const elRect = element.getBoundingClientRect();
  const currentTop = getContainerScrollTop(container);
  const relativeTop = isDocumentScrollElement(container)
    ? elRect.top
    : elRect.top - container.getBoundingClientRect().top;

  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const rawTarget = currentTop + relativeTop - topOffset;

  return Math.min(maxScrollTop, Math.max(0, rawTarget));
}

function triggerFocusPulse(element: HTMLElement, theme: ThemeMode): Animation | null {
  if (!element.isConnected || typeof element.animate !== 'function') {
    return null;
  }

  activeFocusAnimations.get(element)?.cancel();

  const pulseColor =
    theme === 'dark' ? 'rgba(168, 199, 250, 0.12)' : 'rgba(11, 87, 208, 0.10)';

  const animation = element.animate(
    [
      { backgroundColor: pulseColor, borderRadius: '12px', offset: 0 },
      { backgroundColor: pulseColor, borderRadius: '12px', offset: 0.2 },
      { backgroundColor: 'transparent', borderRadius: '12px', offset: 1 },
    ],
    {
      duration: FOCUS_PULSE_DURATION,
      easing: 'cubic-bezier(0.2, 0, 0, 1)',
      fill: 'none',
    },
  );

  activeFocusAnimations.set(element, animation);
  animation.addEventListener('finish', () => {
    if (activeFocusAnimations.get(element) === animation) {
      activeFocusAnimations.delete(element);
    }
  });
  animation.addEventListener('cancel', () => {
    if (activeFocusAnimations.get(element) === animation) {
      activeFocusAnimations.delete(element);
    }
  });

  return animation;
}

export function scrollToTurnElement(
  element: HTMLElement,
  theme?: ThemeMode,
): () => void {
  const resolvedTheme = theme ?? detectThemeMode();
  const container = findRealScrollContainer(element);
  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);

  const initialScrollTop = getContainerScrollTop(container);
  let targetTop = computeTargetScrollTop(element, container, SCROLL_TOP_OFFSET);
  const diff = targetTop - initialScrollTop;
  const absDiff = Math.abs(diff);

  let rafId: number | null = null;
  let pulseAnimation: Animation | null = null;
  let cancelled = false;

  // 已处于目标位置附近时，直接触发落地微光提示
  if (absDiff < 2) {
    pulseAnimation = triggerFocusPulse(element, resolvedTheme);
    return () => {
      cancelled = true;
      pulseAnimation?.cancel();
      pulseAnimation = null;
    };
  }

  let fromTop = initialScrollTop;
  let duration: number;

  if (absDiff > TELEPORT_THRESHOLD) {
    // 远距离瞬移接滑行（Teleport + Glide）
    const direction = Math.sign(diff);
    const teleportTop = Math.min(
      maxScrollTop,
      Math.max(0, targetTop - direction * TELEPORT_GLIDE_DISTANCE),
    );
    setContainerScrollTopInstant(container, teleportTop);
    fromTop = getContainerScrollTop(container);
    targetTop = computeTargetScrollTop(element, container, SCROLL_TOP_OFFSET);
    duration = TELEPORT_GLIDE_DURATION;
  } else {
    const ratio = absDiff / TELEPORT_THRESHOLD;
    duration = Math.round(
      MIN_SCROLL_DURATION + ratio * (MAX_SCROLL_DURATION - MIN_SCROLL_DURATION),
    );
  }

  const cleanupInterruptListeners = (): void => {
    window.removeEventListener('wheel', handleUserInterrupt, true);
    window.removeEventListener('touchstart', handleUserInterrupt, true);
    window.removeEventListener('keydown', handleUserInterrupt, true);
  };

  const stopScroll = (): void => {
    cancelled = true;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    cleanupInterruptListeners();
  };

  function handleUserInterrupt(): void {
    stopScroll();
  }

  const listenerOptions: AddEventListenerOptions = {
    capture: true,
    passive: true,
    once: true,
  };
  window.addEventListener('wheel', handleUserInterrupt, listenerOptions);
  window.addEventListener('touchstart', handleUserInterrupt, listenerOptions);
  window.addEventListener('keydown', handleUserInterrupt, listenerOptions);

  let startTime: number | null = null;

  const step = (now: number): void => {
    if (cancelled || !element.isConnected) {
      stopScroll();
      return;
    }

    if (startTime === null) {
      startTime = now;
    }

    const progress = Math.min(1, (now - startTime) / duration);
    const eased = easeOutQuint(progress);
    const currentTop = fromTop + (targetTop - fromTop) * eased;

    setContainerScrollTopInstant(container, currentTop);

    if (progress < 1) {
      rafId = window.requestAnimationFrame(step);
    } else {
      rafId = null;
      cleanupInterruptListeners();
      pulseAnimation = triggerFocusPulse(element, resolvedTheme);
    }
  };

  rafId = window.requestAnimationFrame(step);

  return () => {
    stopScroll();
    pulseAnimation?.cancel();
    pulseAnimation = null;
  };
}

export function observeRouteChange(
  callback: (url: string, chatId: string | null) => void,
): () => void {
  let lastUrl = window.location.href;

  const notifyIfChanged = (): void => {
    const currentUrl = window.location.href;
    if (currentUrl === lastUrl) return;
    lastUrl = currentUrl;
    callback(currentUrl, extractChatIdFromUrl(currentUrl));
  };

  const nav = (window as Window & { navigation?: NavigationLike }).navigation;
  if (nav && typeof nav.addEventListener === 'function') {
    const onNavigate = (): void => {
      window.queueMicrotask(notifyIfChanged);
    };
    nav.addEventListener('navigatesuccess', onNavigate);
    nav.addEventListener('currententrychange', onNavigate);
    window.addEventListener('popstate', onNavigate);

    return () => {
      nav.removeEventListener('navigatesuccess', onNavigate);
      nav.removeEventListener('currententrychange', onNavigate);
      window.removeEventListener('popstate', onNavigate);
    };
  }

  const originalPushState = window.history.pushState.bind(window.history);
  const originalReplaceState = window.history.replaceState.bind(window.history);

  window.history.pushState = function patchedPushState(
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ): void {
    originalPushState(data, unused, url);
    window.queueMicrotask(notifyIfChanged);
  };

  window.history.replaceState = function patchedReplaceState(
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ): void {
    originalReplaceState(data, unused, url);
    window.queueMicrotask(notifyIfChanged);
  };

  const onPopState = (): void => {
    window.queueMicrotask(notifyIfChanged);
  };

  window.addEventListener('popstate', onPopState);

  return () => {
    window.history.pushState = originalPushState;
    window.history.replaceState = originalReplaceState;
    window.removeEventListener('popstate', onPopState);
  };
}

export function detectThemeMode(): ThemeMode {
  const candidates = [document.body, document.documentElement];

  for (const el of candidates) {
    if (!el) continue;
    const bg = window.getComputedStyle(el).backgroundColor;
    const rgba = parseRgbColor(bg);
    if (!rgba || rgba[3] === 0) continue;

    const luminance = 0.299 * rgba[0] + 0.587 * rgba[1] + 0.114 * rgba[2];
    return luminance < 128 ? 'dark' : 'light';
  }

  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function observeThemeChange(callback: (theme: ThemeMode) => void): () => void {
  let currentTheme = detectThemeMode();
  let checkRafId: number | null = null;
  callback(currentTheme);

  const checkTheme = (): void => {
    const nextTheme = detectThemeMode();
    if (nextTheme !== currentTheme) {
      currentTheme = nextTheme;
      callback(nextTheme);
    }
  };

  const scheduleThemeCheck = (): void => {
    if (checkRafId !== null) return;
    checkRafId = window.requestAnimationFrame(() => {
      checkRafId = null;
      checkTheme();
    });
  };

  const observer = new MutationObserver(scheduleThemeCheck);
  if (document.body) {
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
  }
  if (document.documentElement) {
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
  }

  const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  mediaQuery.addEventListener('change', checkTheme);

  return () => {
    observer.disconnect();
    mediaQuery.removeEventListener('change', checkTheme);
    if (checkRafId !== null) {
      window.cancelAnimationFrame(checkRafId);
      checkRafId = null;
    }
  };
}