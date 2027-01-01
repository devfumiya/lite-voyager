const STYLE_ID = 'gext-code-collapse-style';
const BOUND_ATTR = 'data-gext-code-bound';
const COLLAPSED_ATTR = 'data-gext-code-collapsed';
const USER_TOGGLED_ATTR = 'data-gext-code-user-toggled';
const LINE_COUNT_ATTR = 'data-gext-code-lines';
const STICKY_HEADER_ATTR = 'data-gext-sticky-header';

const COLLAPSE_LINE_THRESHOLD = 20;
const COLLAPSE_HEIGHT_THRESHOLD = 380;
const COLLAPSED_MAX_HEIGHT = 240;

const CODE_COLLAPSE_CSS = `
/* 解除代码块外层容器的 overflow 裁切，确保顶部栏 position: sticky 生效 */
code-block[${BOUND_ATTR}="1"],
code-block[${BOUND_ATTR}="1"] > .code-block {
  position: relative;
  overflow: visible !important;
}

/* 代码块顶部原生操作区始终保持单行居中，避免下载按钮撑高布局 */
code-block .buttons {
  display: flex !important;
  flex-direction: row !important;
  align-items: center !important;
  justify-content: center !important;
  flex-wrap: nowrap !important;
}

code-block .buttons gem-icon-button {
  display: inline-flex !important;
  align-items: center !important;
  flex: 0 0 auto !important;
  height: 32px !important;
  min-height: 0 !important;
  max-height: 32px !important;
}

/* 顶部语言与操作栏：下滑浏览长代码时吸附在滚动容器顶部 */
[${STICKY_HEADER_ATTR}="1"] {
  position: sticky !important;
  top: var(--gext-sticky-top, 0px) !important;
  z-index: 10 !important;
}

/* 折叠态：限制代码主体高度，并在底部加柔和渐隐遮罩 */
code-block[${COLLAPSED_ATTR}="1"] .formatted-code-block-internal-container,
code-block[${COLLAPSED_ATTR}="1"] pre {
  max-height: ${COLLAPSED_MAX_HEIGHT}px !important;
  overflow: hidden !important;
  position: relative;
}

.gext-code-fade-mask {
  display: none;
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 56px;
  border-bottom-left-radius: 12px;
  border-bottom-right-radius: 12px;
  background: linear-gradient(
    to bottom,
    rgba(24, 25, 27, 0) 0%,
    rgba(24, 25, 27, 0.88) 70%,
    rgba(24, 25, 27, 0.98) 100%
  );
  cursor: pointer;
  z-index: 2;
}

code-block[${COLLAPSED_ATTR}="1"] .gext-code-fade-mask {
  display: block;
}

/* 嵌入顶部下载/复制按钮左侧的折叠开关 */
.gext-code-header-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  margin-right: 4px;
  border-radius: 9999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: inherit;
  font-family: 'Google Sans', 'Segoe UI', 'PingFang SC', system-ui, sans-serif;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  outline: none;
  vertical-align: middle;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.gext-code-header-toggle:hover {
  background: rgba(255, 255, 255, 0.14);
  border-color: rgba(255, 255, 255, 0.26);
}

.gext-code-chevron {
  width: 14px;
  height: 14px;
  display: block;
  flex-shrink: 0;
  transition: transform 0.2s cubic-bezier(0.2, 0, 0, 1);
}

code-block[${COLLAPSED_ATTR}="0"] .gext-code-chevron {
  transform: rotate(180deg);
}
`;

function injectCollapseStyle(): void {
  const existing = document.getElementById(STYLE_ID);
  if (existing) {
    existing.textContent = CODE_COLLAPSE_CSS;
    return;
  }
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CODE_COLLAPSE_CSS;
  document.head.appendChild(style);
}

function findScrollContainer(el: HTMLElement): HTMLElement | null {
  let parent = el.parentElement;
  while (parent) {
    const style = window.getComputedStyle(parent);
    if (/(auto|scroll|overlay)/.test(style.overflowY)) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return document.documentElement;
}

function getTargetViewportTop(dockBelowTopBar: boolean): number {
  if (!dockBelowTopBar) return 0;

  const topBar = document.querySelector<HTMLElement>(
    'header, [class*="top-bar"], [data-test-id="top-bar"]',
  );
  if (topBar) {
    const barRect = topBar.getBoundingClientRect();
    if (barRect.bottom > 0 && barRect.bottom < 120) {
      return barRect.bottom;
    }
  }
  return 0;
}

/**
 * 计算并同步 sticky 顶部偏移，抵消滚动容器的 padding-top 与 scroll-padding-top
 */
function syncStickyTopOffset(header: HTMLElement, dockBelowTopBar = false): void {
  const scrollContainer = findScrollContainer(header);
  if (!scrollContainer) return;

  const containerStyle = window.getComputedStyle(scrollContainer);
  const paddingTop = parseFloat(containerStyle.paddingTop) || 0;
  const scrollPaddingTop = parseFloat(containerStyle.scrollPaddingTop) || 0;
  const containerTop = scrollContainer.getBoundingClientRect().top;
  const targetViewportTop = getTargetViewportTop(dockBelowTopBar);

  const topOffset = targetViewportTop - containerTop - paddingTop - scrollPaddingTop;
  header.style.setProperty('--gext-sticky-top', `${Math.round(topOffset)}px`);
}

/**
 * 滚动过程中实时校准：若头部已进入吸顶区间但未紧贴目标线，则按实际像素差微调
 */
function calibrateStickyHeaders(dockBelowTopBar = false): void {
  const targetViewportTop = getTargetViewportTop(dockBelowTopBar);
  const headers = document.querySelectorAll<HTMLElement>(`[${STICKY_HEADER_ATTR}="1"]`);

  for (const header of headers) {
    const codeBlock = header.closest<HTMLElement>('code-block');
    if (!codeBlock || codeBlock.getAttribute(COLLAPSED_ATTR) === '1') continue;

    const blockRect = codeBlock.getBoundingClientRect();
    const headerRect = header.getBoundingClientRect();
    if (headerRect.height <= 0) continue;

    // 仅在代码块顶部已滚出目标线、且底部尚未把头部推走时校准
    const isStuckAtTop =
      blockRect.top < targetViewportTop - 2 &&
      blockRect.bottom > targetViewportTop + headerRect.height + 12;
    if (!isStuckAtTop) continue;

    const delta = headerRect.top - targetViewportTop;
    if (Math.abs(delta) >= 1) {
      const currentTop = parseFloat(header.style.getPropertyValue('--gext-sticky-top')) || 0;
      header.style.setProperty('--gext-sticky-top', `${Math.round(currentTop - delta)}px`);
    }
  }
}

function countCodeLines(codeBlock: HTMLElement): number {
  const codeEl = codeBlock.querySelector<HTMLElement>('pre code, code, pre');
  if (!codeEl) return 0;
  const text = codeEl.textContent ?? '';
  if (!text) return 0;
  return text.replace(/\n$/, '').split('\n').length;
}

function findCodeHeader(codeBlock: HTMLElement): HTMLElement | null {
  const direct = codeBlock.querySelector<HTMLElement>(
    '.code-block-decoration, [class*="code-block-header"], [class*="header"]',
  );
  if (direct) return direct;

  // 兜底：找 <pre> 之前第一个包含原生按钮的容器
  const pre = codeBlock.querySelector('pre');
  const firstBtn = codeBlock.querySelector<HTMLButtonElement>('button:not(.gext-code-header-toggle)');
  if (firstBtn && (!pre || !pre.contains(firstBtn))) {
    return firstBtn.closest<HTMLElement>('div');
  }
  return null;
}

function updateToggleButtonLabel(btn: HTMLButtonElement, collapsed: boolean, lines: number): void {
  const labelEl = btn.querySelector<HTMLSpanElement>('.gext-code-toggle-label');
  if (!labelEl) return;
  labelEl.textContent = collapsed ? `展开 (${lines}行)` : `收起 (${lines}行)`;
  btn.title = collapsed ? `展开全部 ${lines} 行代码` : `收起代码块`;
}

function toggleCodeBlock(codeBlock: HTMLElement, btn: HTMLButtonElement): void {
  const currentlyCollapsed = codeBlock.getAttribute(COLLAPSED_ATTR) === '1';
  const nextCollapsed = !currentlyCollapsed;
  const lines = Number(codeBlock.getAttribute(LINE_COUNT_ATTR)) || countCodeLines(codeBlock);

  codeBlock.setAttribute(USER_TOGGLED_ATTR, '1');
  codeBlock.setAttribute(COLLAPSED_ATTR, nextCollapsed ? '1' : '0');
  updateToggleButtonLabel(btn, nextCollapsed, lines);

  // 收起长代码时，若代码块顶部已滚出视口上方，平滑带回顶部
  if (nextCollapsed) {
    const rect = codeBlock.getBoundingClientRect();
    if (rect.top < 72) {
      codeBlock.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
}

function ensureHeaderToggle(codeBlock: HTMLElement): HTMLButtonElement | null {
  const existing = codeBlock.querySelector<HTMLButtonElement>('.gext-code-header-toggle');
  const header = findCodeHeader(codeBlock);
  if (!header) return null;

  // 标记顶部栏开启 sticky 吸附；若顶部栏本身背景透明则补上代码块底色防止透字
  header.setAttribute(STICKY_HEADER_ATTR, '1');
  syncStickyTopOffset(header, false);
  const headerBg = window.getComputedStyle(header).backgroundColor;
  if (!headerBg || headerBg === 'rgba(0, 0, 0, 0)' || headerBg === 'transparent') {
    const pre = codeBlock.querySelector<HTMLElement>('pre');
    const fallbackBg =
      (pre && window.getComputedStyle(pre).backgroundColor) || '#1E1F20';
    header.style.backgroundColor = fallbackBg;
  }

  const btn = existing ?? document.createElement('button');
  if (!existing) {
    btn.type = 'button';
    btn.className = 'gext-code-header-toggle';
    btn.setAttribute('data-gemini-ext-root', 'true');
    btn.innerHTML = `
      <svg viewBox="0 0 16 16" width="14" height="14" class="gext-code-chevron" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 6l4 4 4-4" />
      </svg>
      <span class="gext-code-toggle-label"></span>
    `;

    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleCodeBlock(codeBlock, btn);
    });
  }

  const buttonsContainer = header.querySelector<HTMLElement>('.buttons') ?? header;
  const downloadButton = buttonsContainer.querySelector<HTMLElement>('.download-button');
  if (downloadButton?.parentElement === buttonsContainer) {
    buttonsContainer.insertBefore(btn, downloadButton);
  } else {
    buttonsContainer.prepend(btn);
  }

  // 折叠态底部保留轻遮罩，点击遮罩也可直接展开
  if (!codeBlock.querySelector(':scope > .gext-code-fade-mask')) {
    const mask = document.createElement('div');
    mask.className = 'gext-code-fade-mask';
    mask.setAttribute('data-gemini-ext-root', 'true');
    mask.title = '点击展开全部代码';
    mask.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (codeBlock.getAttribute(COLLAPSED_ATTR) === '1') {
        toggleCodeBlock(codeBlock, btn);
      }
    });
    codeBlock.appendChild(mask);
  }

  return btn;
}

function processCodeBlock(codeBlock: HTMLElement): void {
  if (codeBlock.closest('[data-gemini-ext-root="true"]')) return;

  const pre = codeBlock.querySelector<HTMLElement>('pre');
  if (!pre) return;

  const lines = countCodeLines(codeBlock);
  const prevLines = Number(codeBlock.getAttribute(LINE_COUNT_ATTR) || '0');
  const alreadyBound = codeBlock.getAttribute(BOUND_ATTR) === '1';
  const existingToggle = codeBlock.querySelector<HTMLButtonElement>('.gext-code-header-toggle');

  if (alreadyBound && lines === prevLines && existingToggle?.isConnected) return;

  const exceedsThreshold =
    lines >= COLLAPSE_LINE_THRESHOLD ||
    (!alreadyBound && pre.scrollHeight >= COLLAPSE_HEIGHT_THRESHOLD);

  if (!exceedsThreshold && !alreadyBound) return;

  const btn = ensureHeaderToggle(codeBlock);
  if (!btn) return;

  codeBlock.setAttribute(BOUND_ATTR, '1');
  codeBlock.setAttribute(LINE_COUNT_ATTR, String(lines));

  if (codeBlock.getAttribute(USER_TOGGLED_ATTR) !== '1') {
    codeBlock.setAttribute(COLLAPSED_ATTR, '1');
  }

  const isCollapsed = codeBlock.getAttribute(COLLAPSED_ATTR) === '1';
  updateToggleButtonLabel(btn, isCollapsed, lines);
}

export function bindLongCodeBlockCollapse(): () => void {
  injectCollapseStyle();

  let scanRafId: number | null = null;
  let scrollRafId: number | null = null;

  const scanAll = (): void => {
    const blocks = document.querySelectorAll<HTMLElement>('code-block');
    for (const block of blocks) {
      processCodeBlock(block);
      const header = block.querySelector<HTMLElement>(`[${STICKY_HEADER_ATTR}="1"]`);
      if (header) {
        syncStickyTopOffset(header, false);
      }
    }
  };

  const scheduleScan = (): void => {
    if (scanRafId !== null) return;
    scanRafId = window.requestAnimationFrame(() => {
      scanRafId = null;
      scanAll();
    });
  };

  const onScroll = (): void => {
    if (scrollRafId !== null) return;
    scrollRafId = window.requestAnimationFrame(() => {
      scrollRafId = null;
      calibrateStickyHeaders(false);
    });
  };

  scanAll();

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      const target = mutation.target as HTMLElement | null;
      if (target && target.closest?.('[data-gemini-ext-root="true"]')) {
        continue;
      }
      scheduleScan();
      break;
    }
  });

  if (document.body) {
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  const onResize = (): void => {
    document
      .querySelectorAll<HTMLElement>(`[${STICKY_HEADER_ATTR}="1"]`)
      .forEach((header) => syncStickyTopOffset(header, false));
    calibrateStickyHeaders(false);
  };

  window.addEventListener('scroll', onScroll, { capture: true, passive: true });
  window.addEventListener('resize', onResize, { passive: true });

  return () => {
    observer.disconnect();
    window.removeEventListener('scroll', onScroll, { capture: true });
    window.removeEventListener('resize', onResize);
    if (scanRafId !== null) {
      window.cancelAnimationFrame(scanRafId);
      scanRafId = null;
    }
    if (scrollRafId !== null) {
      window.cancelAnimationFrame(scrollRafId);
      scrollRafId = null;
    }
  };
}