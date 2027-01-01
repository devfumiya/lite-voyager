<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import FolderItem from './FolderItem.vue';
import {
  DEFAULT_FOLDER_COLOR,
  DRAG_MIME_TYPE,
  type ChatRef,
  type DragPayload,
  type Folder,
  type StorageSchema,
  type ThemeMode,
} from '../types';
import {
  assignChatToFolder,
  buildFolderTree,
  canMoveFolder,
  createFolder,
  deleteFolder,
  loadStorage,
  moveFolder,
  removeChatFromFolder,
  renameFolder,
  subscribeStorage,
  toggleFolderCollapsed,
  updateFolderColor,
} from '../utils/storage';
import { navigateToChat } from '../utils/geminiDom';

const props = defineProps<{
  currentChatId: string | null;
  theme: ThemeMode;
  overlayContainer: HTMLElement | null;
}>();

// 仅追踪文件夹与归类对话，避免时间轴书签 (marks) 变更触发文件夹树重渲染
const folders = shallowRef<Folder[]>([]);
const chats = shallowRef<Record<string, ChatRef>>({});

const rootCollapsed = ref(false);
const rootSettled = ref(true);
const editingFolderId = ref<string | null>(null);
const activeDrag = ref<DragPayload | null>(null);
const isRootDragOver = ref(false);

let unsubscribeStorage: (() => void) | null = null;
let rootSettleTimer: number | null = null;

const folderTree = computed(() =>
  buildFolderTree(folders.value, chats.value),
);

const isRootExpanded = computed(() => !rootCollapsed.value && folderTree.value.length > 0);
const shouldRenderRootChildren = ref(isRootExpanded.value);

function isFoldersEqual(a: Folder[], b: Folder[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const fa = a[i];
    const fb = b[i];
    if (
      fa.id !== fb.id ||
      fa.name !== fb.name ||
      fa.color !== fb.color ||
      fa.parentId !== fb.parentId ||
      fa.collapsed !== fb.collapsed ||
      fa.order !== fb.order
    ) {
      return false;
    }
  }
  return true;
}

function isChatsEqual(
  a: Record<string, ChatRef>,
  b: Record<string, ChatRef>,
): boolean {
  if (a === b) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    const ca = a[key];
    const cb = b[key];
    if (
      !cb ||
      ca.chatId !== cb.chatId ||
      ca.title !== cb.title ||
      ca.folderId !== cb.folderId ||
      ca.order !== cb.order
    ) {
      return false;
    }
  }
  return true;
}

function applyStorageState(next: StorageSchema): void {
  if (!isFoldersEqual(folders.value, next.folders)) {
    folders.value = next.folders;
  }
  if (!isChatsEqual(chats.value, next.chats)) {
    chats.value = next.chats;
  }
}

function clearRootSettleTimer(): void {
  if (rootSettleTimer !== null) {
    window.clearTimeout(rootSettleTimer);
    rootSettleTimer = null;
  }
}

watch(
  isRootExpanded,
  (expanded) => {
    clearRootSettleTimer();
    rootSettled.value = false;
    if (expanded) {
      shouldRenderRootChildren.value = true;
      rootSettleTimer = window.setTimeout(() => {
        rootSettleTimer = null;
        if (isRootExpanded.value) {
          rootSettled.value = true;
        }
      }, 220);
    } else {
      rootSettleTimer = window.setTimeout(() => {
        rootSettleTimer = null;
        if (!isRootExpanded.value) {
          shouldRenderRootChildren.value = false;
        }
      }, 220);
    }
  },
  { flush: 'sync' },
);

function handleRootCollapseTransitionEnd(event: TransitionEvent): void {
  if (event.target !== event.currentTarget || event.propertyName !== 'grid-template-rows') {
    return;
  }
  clearRootSettleTimer();
  if (isRootExpanded.value) {
    rootSettled.value = true;
  } else {
    shouldRenderRootChildren.value = false;
  }
}

async function refreshStorage(): Promise<void> {
  const state = await loadStorage();
  applyStorageState(state);
}

async function handleCreateRootFolder(): Promise<void> {
  rootCollapsed.value = false;
  const { state, folder } = await createFolder('新建文件夹', null, DEFAULT_FOLDER_COLOR);
  applyStorageState(state);
  editingFolderId.value = folder.id;
}

async function handleCreateSubfolder(parentId: string): Promise<void> {
  const parent = folders.value.find((item) => item.id === parentId);
  const color = parent ? parent.color : DEFAULT_FOLDER_COLOR;
  const { state, folder } = await createFolder('新建文件夹', parentId, color);
  applyStorageState(state);
  editingFolderId.value = folder.id;
}

async function handleToggleCollapse(folderId: string, forceCollapsed?: boolean): Promise<void> {
  const state = await toggleFolderCollapsed(folderId, forceCollapsed);
  applyStorageState(state);
}

function handleStartRename(folderId: string): void {
  editingFolderId.value = folderId;
}

async function handleCommitRename(folderId: string, newName: string): Promise<void> {
  editingFolderId.value = null;
  const state = await renameFolder(folderId, newName);
  applyStorageState(state);
}

function handleCancelRename(): void {
  editingFolderId.value = null;
}

async function handleChangeColor(folderId: string, color: string): Promise<void> {
  const state = await updateFolderColor(folderId, color);
  applyStorageState(state);
}

async function handleDeleteFolder(folderId: string): Promise<void> {
  if (editingFolderId.value === folderId) {
    editingFolderId.value = null;
  }
  const state = await deleteFolder(folderId);
  applyStorageState(state);
}

function handleSelectChat(chatId: string): void {
  navigateToChat(chatId);
}

async function handleRemoveChat(chatId: string): Promise<void> {
  const state = await removeChatFromFolder(chatId);
  applyStorageState(state);
}

function handleDragStart(payload: DragPayload): void {
  activeDrag.value = payload;
}

function handleDragEnd(): void {
  activeDrag.value = null;
  isRootDragOver.value = false;
}

async function handleDropChat(
  chatId: string,
  title: string,
  targetFolderId: string,
): Promise<void> {
  activeDrag.value = null;
  isRootDragOver.value = false;
  const state = await assignChatToFolder(chatId, title, targetFolderId);
  applyStorageState(state);
}

async function handleDropFolder(
  sourceFolderId: string,
  targetParentId: string | null,
): Promise<void> {
  activeDrag.value = null;
  isRootDragOver.value = false;
  if (!canMoveFolder(folders.value, sourceFolderId, targetParentId)) {
    return;
  }
  const state = await moveFolder(sourceFolderId, targetParentId);
  applyStorageState(state);
}

function parseRootDropPayload(event: DragEvent): DragPayload | null {
  const dt = event.dataTransfer;
  if (dt) {
    const raw = dt.getData(DRAG_MIME_TYPE) || dt.getData('text/plain');
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<DragPayload>;
        if (parsed && parsed.type === 'folder' && typeof parsed.folderId === 'string') {
          return {
            type: 'folder',
            folderId: parsed.folderId,
          };
        }
      } catch {
        // 忽略非法载荷
      }
    }
  }
  return activeDrag.value;
}

function handleRootHeaderDragOver(event: DragEvent): void {
  const drag = activeDrag.value;
  if (!drag || drag.type !== 'folder') return;

  if (!isRootDragOver.value) {
    const folder = folders.value.find((item) => item.id === drag.folderId);
    if (!folder || folder.parentId === null) return;
    isRootDragOver.value = true;
  }

  event.preventDefault();
  event.stopPropagation();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move';
  }
}

function handleRootHeaderDragLeave(): void {
  isRootDragOver.value = false;
}

async function handleRootHeaderDrop(event: DragEvent): Promise<void> {
  const payload = parseRootDropPayload(event);
  isRootDragOver.value = false;
  if (!payload || payload.type !== 'folder') return;

  event.preventDefault();
  event.stopPropagation();
  await handleDropFolder(payload.folderId, null);
}

onMounted(() => {
  void refreshStorage();
  unsubscribeStorage = subscribeStorage((next) => {
    applyStorageState(next);
  });
});

onBeforeUnmount(() => {
  clearRootSettleTimer();
  unsubscribeStorage?.();
  unsubscribeStorage = null;
});
</script>

<template>
  <section
    class="gf-root w-full"
    :data-theme="props.theme"
    aria-label="文件夹"
  >
    <!-- 顶部行：严格复刻「笔记本 / 全部」的 expandable-section-header-row -->
    <div
      class="gf-section-header-row flex w-full select-none items-center justify-between"
      :class="{ 'gf-drop-valid rounded-full': isRootDragOver }"
      @dragover="handleRootHeaderDragOver"
      @dragleave="handleRootHeaderDragLeave"
      @drop="handleRootHeaderDrop"
    >
      <button
        type="button"
        class="gf-section-trigger flex min-w-0 flex-1 items-center gap-1 bg-transparent text-left focus:outline-none"
        :aria-expanded="!rootCollapsed"
        @click="rootCollapsed = !rootCollapsed"
      >
        <span class="gf-section-text shrink-0">文件夹</span>
        <svg
          viewBox="0 0 16 16"
          class="gf-section-toggle-icon h-4 w-4 shrink-0 -translate-y-[0.5px]"
          :class="{
            'rotate-90': !rootCollapsed,
            'gf-is-expanded': !rootCollapsed,
          }"
          fill="none"
          stroke="currentColor"
          stroke-width="1.05"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M6.6 4.8L9.8 8L6.6 11.2" />
        </svg>
      </button>

      <button
        type="button"
        class="gf-icon-btn gf-section-icon flex h-6 w-6 shrink-0 items-center justify-center rounded-full focus:outline-none"
        @click.stop="handleCreateRootFolder"
      >
        <svg
          viewBox="0 0 20 20"
          class="h-[18px] w-[18px]"
          fill="none"
          stroke="currentColor"
          stroke-width="1.2"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <path d="M10 4.5V15.5M4.5 10H15.5" />
        </svg>
      </button>
    </div>

    <!-- 文件夹树主体（与原生 expandable-section-content 同款 grid-template-rows 0.2s 动画） -->
    <div
      class="gf-collapse"
      :class="{
        'gf-expanded': isRootExpanded,
        'gf-settled': rootSettled && isRootExpanded,
      }"
      :aria-hidden="!isRootExpanded"
      @transitionend="handleRootCollapseTransitionEnd"
    >
      <div class="gf-collapse-inner">
        <div v-if="shouldRenderRootChildren" class="gf-list space-y-0.5">
          <FolderItem
            v-for="node in folderTree"
            :key="node.id"
            :node="node"
            :depth="0"
            :all-folders="folders"
            :current-chat-id="props.currentChatId"
            :editing-folder-id="editingFolderId"
            :active-drag="activeDrag"
            :theme="props.theme"
            :overlay-container="props.overlayContainer"
            @toggle-collapse="handleToggleCollapse"
            @create-subfolder="handleCreateSubfolder"
            @start-rename="handleStartRename"
            @commit-rename="handleCommitRename"
            @cancel-rename="handleCancelRename"
            @change-color="handleChangeColor"
            @delete-folder="handleDeleteFolder"
            @select-chat="handleSelectChat"
            @remove-chat="handleRemoveChat"
            @drag-start="handleDragStart"
            @drag-end="handleDragEnd"
            @drop-chat="handleDropChat"
            @drop-folder="handleDropFolder"
          />
        </div>
      </div>
    </div>

    <!-- 与原生 section-divider 相同的 12px 分组间距 -->
    <div class="gf-section-divider" aria-hidden="true" />
  </section>
</template>