<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import ColorPicker from './ColorPicker.vue';
import {
  DRAG_MIME_TYPE,
  type ChatDragPayload,
  type DragPayload,
  type Folder,
  type FolderDragPayload,
  type FolderTreeNode,
  type ThemeMode,
} from '../types';
import { canMoveFolder } from '../utils/storage';

defineOptions({
  name: 'FolderItem',
});

const props = defineProps<{
  node: FolderTreeNode;
  depth: number;
  allFolders: Folder[];
  currentChatId: string | null;
  editingFolderId: string | null;
  activeDrag: DragPayload | null;
  theme: ThemeMode;
  overlayContainer: HTMLElement | null;
}>();

const emit = defineEmits<{
  (e: 'toggle-collapse', folderId: string, forceCollapsed?: boolean): void;
  (e: 'create-subfolder', parentId: string): void;
  (e: 'start-rename', folderId: string): void;
  (e: 'commit-rename', folderId: string, name: string): void;
  (e: 'cancel-rename'): void;
  (e: 'change-color', folderId: string, color: string): void;
  (e: 'delete-folder', folderId: string): void;
  (e: 'select-chat', chatId: string): void;
  (e: 'remove-chat', chatId: string): void;
  (e: 'drag-start', payload: DragPayload): void;
  (e: 'drag-end'): void;
  (e: 'drop-chat', chatId: string, title: string, targetFolderId: string): void;
  (e: 'drop-folder', sourceFolderId: string, targetParentId: string): void;
}>();

const isEditing = computed(() => props.editingFolderId === props.node.id);
const draftName = ref(props.node.name);
const nameInputRef = ref<HTMLInputElement | null>(null);

const showColorPicker = ref(false);
const showMenu = ref(false);
const menuRef = ref<HTMLElement | null>(null);
const menuTriggerRef = ref<HTMLElement | null>(null);
const menuPosition = ref<{ left: number; top: number }>({ left: 0, top: 0 });

const isDragOver = ref(false);
const isDropForbidden = ref(false);
const dragEnterDepth = ref(0);
let autoExpandTimer: number | null = null;
let menuListenersBound = false;

const hasChildrenOrChats = computed(
  () => props.node.children.length > 0 || props.node.chats.length > 0,
);

const isChildrenExpanded = computed(() => !props.node.collapsed && hasChildrenOrChats.value);
const childrenSettled = ref(isChildrenExpanded.value);
const shouldRenderChildren = ref(isChildrenExpanded.value);
let childrenSettleTimer: number | null = null;

const rowPaddingLeft = computed(
  () => `calc(var(--gft-item-px, 8px) + ${props.depth * 16}px)`,
);

const chatPaddingLeft = computed(
  () => `calc(var(--gft-item-px, 8px) + ${(props.depth + 1) * 16}px)`,
);

function clearChildrenSettleTimer(): void {
  if (childrenSettleTimer !== null) {
    window.clearTimeout(childrenSettleTimer);
    childrenSettleTimer = null;
  }
}

watch(
  isChildrenExpanded,
  (expanded) => {
    clearChildrenSettleTimer();
    childrenSettled.value = false;
    if (expanded) {
      shouldRenderChildren.value = true;
      childrenSettleTimer = window.setTimeout(() => {
        childrenSettleTimer = null;
        if (isChildrenExpanded.value) {
          childrenSettled.value = true;
        }
      }, 220);
    } else {
      childrenSettleTimer = window.setTimeout(() => {
        childrenSettleTimer = null;
        if (!isChildrenExpanded.value) {
          shouldRenderChildren.value = false;
        }
      }, 220);
    }
  },
  { flush: 'sync' },
);

function handleCollapseTransitionEnd(event: TransitionEvent): void {
  if (event.target !== event.currentTarget || event.propertyName !== 'grid-template-rows') {
    return;
  }
  clearChildrenSettleTimer();
  if (isChildrenExpanded.value) {
    childrenSettled.value = true;
  } else {
    shouldRenderChildren.value = false;
  }
}

watch(
  isEditing,
  async (editing) => {
    if (editing) {
      draftName.value = props.node.name;
      showMenu.value = false;
      showColorPicker.value = false;
      await nextTick();
      nameInputRef.value?.focus();
      nameInputRef.value?.select();
    }
  },
  { immediate: true },
);

watch(
  () => props.node.name,
  (nextName) => {
    if (!isEditing.value) {
      draftName.value = nextName;
    }
  },
);

function clearAutoExpandTimer(): void {
  if (autoExpandTimer !== null) {
    window.clearTimeout(autoExpandTimer);
    autoExpandTimer = null;
  }
}

function scheduleAutoExpand(): void {
  if (!props.node.collapsed || autoExpandTimer !== null) return;
  autoExpandTimer = window.setTimeout(() => {
    autoExpandTimer = null;
    if (isDragOver.value && !isDropForbidden.value && props.node.collapsed) {
      emit('toggle-collapse', props.node.id, false);
    }
  }, 520);
}

function canAcceptActiveDrag(): boolean {
  const drag = props.activeDrag;
  if (!drag) {
    return true;
  }
  if (drag.type === 'chat') {
    return drag.sourceFolderId !== props.node.id;
  }
  return canMoveFolder(props.allFolders, drag.folderId, props.node.id);
}

function parseDragPayload(event: DragEvent): DragPayload | null {
  const dt = event.dataTransfer;
  if (dt) {
    const raw = dt.getData(DRAG_MIME_TYPE) || dt.getData('text/plain');
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<DragPayload>;
        if (
          parsed &&
          parsed.type === 'chat' &&
          typeof parsed.chatId === 'string' &&
          parsed.chatId.length > 0
        ) {
          return {
            type: 'chat',
            chatId: parsed.chatId,
            title: typeof parsed.title === 'string' ? parsed.title : parsed.chatId,
            sourceFolderId:
              typeof parsed.sourceFolderId === 'string' ? parsed.sourceFolderId : null,
          };
        }
        if (
          parsed &&
          parsed.type === 'folder' &&
          typeof parsed.folderId === 'string' &&
          parsed.folderId.length > 0
        ) {
          return {
            type: 'folder',
            folderId: parsed.folderId,
          };
        }
      } catch {
        // 非扩展 JSON 载荷，继续尝试兜底
      }
    }
  }
  return props.activeDrag;
}

function handleFolderDragStart(event: DragEvent): void {
  if (isEditing.value) {
    event.preventDefault();
    return;
  }
  event.stopPropagation();
  showMenu.value = false;
  showColorPicker.value = false;

  const payload: FolderDragPayload = {
    type: 'folder',
    folderId: props.node.id,
  };

  if (event.dataTransfer) {
    const serialized = JSON.stringify(payload);
    event.dataTransfer.setData(DRAG_MIME_TYPE, serialized);
    event.dataTransfer.setData('text/plain', serialized);
    event.dataTransfer.effectAllowed = 'move';
  }
  emit('drag-start', payload);
}

function handleChatDragStart(event: DragEvent, chatId: string, title: string): void {
  event.stopPropagation();
  const payload: ChatDragPayload = {
    type: 'chat',
    chatId,
    title,
    sourceFolderId: props.node.id,
  };

  if (event.dataTransfer) {
    const serialized = JSON.stringify(payload);
    event.dataTransfer.setData(DRAG_MIME_TYPE, serialized);
    event.dataTransfer.setData('text/plain', serialized);
    event.dataTransfer.effectAllowed = 'move';
  }
  emit('drag-start', payload);
}

function handleDragEnd(event: DragEvent): void {
  event.stopPropagation();
  resetDragOverState();
  emit('drag-end');
}

function resetDragOverState(): void {
  dragEnterDepth.value = 0;
  isDragOver.value = false;
  isDropForbidden.value = false;
  clearAutoExpandTimer();
}

function evaluateDropState(): boolean {
  const allowed = canAcceptActiveDrag();
  isDragOver.value = true;
  isDropForbidden.value = !allowed;
  if (allowed) {
    scheduleAutoExpand();
  } else {
    clearAutoExpandTimer();
  }
  return allowed;
}

function handleDragEnter(event: DragEvent): void {
  event.preventDefault();
  event.stopPropagation();
  dragEnterDepth.value += 1;
  evaluateDropState();
}

function handleDragOver(event: DragEvent): void {
  event.preventDefault();
  event.stopPropagation();

  // 复用 dragenter 已判定的可投放状态，避免拖拽移动时高频重复校验祖先环路
  const allowed = isDragOver.value ? !isDropForbidden.value : evaluateDropState();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = allowed ? 'move' : 'none';
  }
}

function handleDragLeave(event: DragEvent): void {
  event.stopPropagation();
  dragEnterDepth.value = Math.max(0, dragEnterDepth.value - 1);
  if (dragEnterDepth.value === 0) {
    resetDragOverState();
  }
}

function handleDrop(event: DragEvent): void {
  event.preventDefault();
  event.stopPropagation();

  const payload = parseDragPayload(event);
  resetDragOverState();

  if (!payload) return;

  if (payload.type === 'chat') {
    if (payload.sourceFolderId !== props.node.id) {
      emit('drop-chat', payload.chatId, payload.title, props.node.id);
    }
    return;
  }

  if (payload.type === 'folder') {
    if (canMoveFolder(props.allFolders, payload.folderId, props.node.id)) {
      emit('drop-folder', payload.folderId, props.node.id);
    }
  }
}

function handleRowClick(): void {
  if (isEditing.value) return;
  emit('toggle-collapse', props.node.id);
}

function handleNameDblClick(event: MouseEvent): void {
  event.stopPropagation();
  emit('start-rename', props.node.id);
}

function commitRename(): void {
  if (!isEditing.value) return;
  const trimmed = draftName.value.trim();
  if (trimmed) {
    emit('commit-rename', props.node.id, trimmed);
  } else {
    emit('cancel-rename');
  }
}

function cancelRename(): void {
  draftName.value = props.node.name;
  emit('cancel-rename');
}

function handleInputKeyDown(event: KeyboardEvent): void {
  event.stopPropagation();
  if (event.key === 'Enter') {
    event.preventDefault();
    commitRename();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    cancelRename();
  }
}

function toggleColorPicker(): void {
  showMenu.value = false;
  showColorPicker.value = !showColorPicker.value;
}

async function updateMenuPosition(): Promise<void> {
  const trigger = menuTriggerRef.value;
  if (!trigger) return;

  const rect = trigger.getBoundingClientRect();
  const gap = 6;
  const margin = 8;

  let left = rect.right + gap;
  let top = rect.top - 4;
  menuPosition.value = { left, top };

  await nextTick();
  const menuEl = menuRef.value;
  if (!menuEl) return;

  const menuRect = menuEl.getBoundingClientRect();

  if (left + menuRect.width > window.innerWidth - margin) {
    left = Math.max(margin, rect.left - menuRect.width - gap);
  }

  if (top + menuRect.height > window.innerHeight - margin) {
    top = Math.max(margin, window.innerHeight - menuRect.height - margin);
  }

  if (top < margin) {
    top = margin;
  }

  menuPosition.value = { left, top };
}

function toggleMenu(): void {
  showColorPicker.value = false;
  if (showMenu.value) {
    showMenu.value = false;
    return;
  }
  showMenu.value = true;
  void updateMenuPosition();
}

function openRenameFromMenu(): void {
  showMenu.value = false;
  emit('start-rename', props.node.id);
}

function handleDeleteFromMenu(): void {
  showMenu.value = false;
  emit('delete-folder', props.node.id);
}

function handleWindowPointerDown(event: PointerEvent): void {
  const path = event.composedPath();
  if (
    (menuRef.value && path.includes(menuRef.value)) ||
    (menuTriggerRef.value && path.includes(menuTriggerRef.value))
  ) {
    return;
  }
  showMenu.value = false;
}

function handleWindowKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.stopPropagation();
    showMenu.value = false;
  }
}

function handleWindowScroll(event: Event): void {
  const path = event.composedPath();
  if (menuRef.value && path.includes(menuRef.value)) {
    return;
  }
  showMenu.value = false;
}

function handleWindowResize(): void {
  showMenu.value = false;
}

function bindMenuListeners(): void {
  if (menuListenersBound) return;
  menuListenersBound = true;
  window.addEventListener('pointerdown', handleWindowPointerDown, true);
  window.addEventListener('keydown', handleWindowKeyDown, true);
  window.addEventListener('scroll', handleWindowScroll, true);
  window.addEventListener('resize', handleWindowResize);
}

function unbindMenuListeners(): void {
  if (!menuListenersBound) return;
  menuListenersBound = false;
  window.removeEventListener('pointerdown', handleWindowPointerDown, true);
  window.removeEventListener('keydown', handleWindowKeyDown, true);
  window.removeEventListener('scroll', handleWindowScroll, true);
  window.removeEventListener('resize', handleWindowResize);
}

// 仅在菜单打开时挂载全局监听，空闲状态下零 window 事件监听器占用
watch(showMenu, (open) => {
  if (open) {
    bindMenuListeners();
  } else {
    unbindMenuListeners();
  }
});

// 稳定子级事件转发引用，避免递归渲染时每次分配闭包
const forwardToggleCollapse = (id: string, force?: boolean): void =>
  emit('toggle-collapse', id, force);
const forwardCreateSubfolder = (id: string): void => emit('create-subfolder', id);
const forwardStartRename = (id: string): void => emit('start-rename', id);
const forwardCommitRename = (id: string, name: string): void => emit('commit-rename', id, name);
const forwardCancelRename = (): void => emit('cancel-rename');
const forwardChangeColor = (id: string, color: string): void => emit('change-color', id, color);
const forwardDeleteFolder = (id: string): void => emit('delete-folder', id);
const forwardSelectChat = (chatId: string): void => emit('select-chat', chatId);
const forwardRemoveChat = (chatId: string): void => emit('remove-chat', chatId);
const forwardDragStart = (payload: DragPayload): void => emit('drag-start', payload);
const forwardDragEnd = (): void => emit('drag-end');
const forwardDropChat = (chatId: string, title: string, folderId: string): void =>
  emit('drop-chat', chatId, title, folderId);
const forwardDropFolder = (srcId: string, dstId: string): void =>
  emit('drop-folder', srcId, dstId);

onBeforeUnmount(() => {
  clearAutoExpandTimer();
  clearChildrenSettleTimer();
  unbindMenuListeners();
});
</script>

<template>
  <div class="select-none">
    <div
      class="gf-row gf-item-row group relative flex items-center gap-1 rounded-full pr-1.5 transition-colors duration-150"
      :class="{
        'z-30': showMenu || showColorPicker,
        'gf-drop-valid': isDragOver && !isDropForbidden,
        'gf-drop-invalid': isDragOver && isDropForbidden,
      }"
      :style="{ paddingLeft: rowPaddingLeft }"
      :draggable="!isEditing"
      @click="handleRowClick"
      @dragstart="handleFolderDragStart"
      @dragend="handleDragEnd"
      @dragenter="handleDragEnter"
      @dragover="handleDragOver"
      @dragleave="handleDragLeave"
      @drop="handleDrop"
    >
      <!-- 折叠箭头（与原生同款 0.2s cubic-bezier(0.2, 0, 0, 1) 旋转） -->
      <button
        type="button"
        class="gf-icon-btn flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
        @click.stop="emit('toggle-collapse', props.node.id)"
      >
        <svg
          viewBox="0 0 16 16"
          class="gf-toggle-icon h-4 w-4 opacity-90"
          :class="{
            'rotate-90': !props.node.collapsed,
            'opacity-40': !hasChildrenOrChats,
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

      <!-- 彩色文件夹图标 + 原地色板 -->
      <div class="relative flex shrink-0 items-center">
        <button
          type="button"
          class="flex h-5 w-5 items-center justify-center rounded-full transition-transform duration-150 hover:scale-105 focus:outline-none"
          @click.stop="toggleColorPicker"
        >
          <svg
            viewBox="0 0 24 24"
            class="h-[15px] w-[15px] fill-current"
            :style="{ color: props.node.color }"
            aria-hidden="true"
          >
            <path
              v-if="props.node.collapsed"
              d="M4 20q-.825 0-1.412-.587A1.93 1.93 0 0 1 2 18V6q0-.825.588-1.412A1.93 1.93 0 0 1 4 4h5.175q.4 0 .763.15.362.15.637.425L12 6h8q.825 0 1.413.588Q22 7.175 22 8v10q0 .825-.587 1.413A1.93 1.93 0 0 1 20 20H4Z"
            />
            <path
              v-else
              d="M4 20q-.825 0-1.412-.587A1.93 1.93 0 0 1 2 18V6q0-.825.588-1.412A1.93 1.93 0 0 1 4 4h5.175q.4 0 .763.15.362.15.637.425L12 6h8q.825 0 1.413.588Q22 7.175 22 8H4v10l1.95-7.45q.15-.575.625-.962Q7.05 9.2 7.65 9.2h12.6q.85 0 1.388.625t.337 1.475l-1.575 7.15q-.15.675-.7 1.112-.55.438-1.25.438H4Z"
            />
          </svg>
        </button>

        <ColorPicker
          v-if="showColorPicker"
          :model-value="props.node.color"
          @select="(color) => emit('change-color', props.node.id, color)"
          @close="showColorPicker = false"
        />
      </div>

      <!-- 名称 / 就地编辑输入框 -->
      <div class="min-w-0 flex-1 pl-0.5">
        <input
          v-if="isEditing"
          ref="nameInputRef"
          v-model="draftName"
          type="text"
          maxlength="60"
          class="gf-input h-6 w-full rounded-md px-1.5 outline-none"
          @click.stop
          @dblclick.stop
          @keydown="handleInputKeyDown"
          @blur="commitRename"
        />
        <span
          v-else
          class="gf-item-text block truncate"
          @dblclick="handleNameDblClick"
        >
          {{ props.node.name }}
        </span>
      </div>

      <!-- 悬停操作区：+ 与 ⋮ -->
      <div
        v-if="!isEditing"
        class="relative flex shrink-0 items-center gap-0.5 transition-opacity duration-150"
        :class="showMenu ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'"
      >
        <button
          type="button"
          class="gf-icon-btn flex h-6 w-6 items-center justify-center rounded-full"
          @click.stop="emit('create-subfolder', props.node.id)"
        >
          <svg
            viewBox="0 0 20 20"
            class="h-4 w-4"
            fill="none"
            stroke="currentColor"
            stroke-width="1.2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path d="M10 4.5V15.5M4.5 10H15.5" />
          </svg>
        </button>

        <button
          ref="menuTriggerRef"
          type="button"
          class="gf-icon-btn flex h-6 w-6 items-center justify-center rounded-full"
          @click.stop="toggleMenu"
        >
          <svg viewBox="0 0 24 24" class="h-3.5 w-3.5 fill-current" aria-hidden="true">
            <path
              d="M12 20q-.825 0-1.412-.587A1.93 1.93 0 0 1 10 18q0-.825.588-1.412A1.93 1.93 0 0 1 12 16q.825 0 1.413.588Q14 17.175 14 18q0 .825-.587 1.413A1.93 1.93 0 0 1 12 20Zm0-6q-.825 0-1.412-.587A1.93 1.93 0 0 1 10 12q0-.825.588-1.412A1.93 1.93 0 0 1 12 10q.825 0 1.413.588Q14 11.175 14 12q0 .825-.587 1.413A1.93 1.93 0 0 1 12 14Zm0-6q-.825 0-1.412-.587A1.93 1.93 0 0 1 10 6q0-.825.588-1.412A1.93 1.93 0 0 1 12 4q.825 0 1.413.588Q14 5.175 14 6q0 .825-.587 1.413A1.93 1.93 0 0 1 12 8Z"
            />
          </svg>
        </button>

        <!-- 更多操作菜单（仅在展开菜单时挂载 Teleport，避免空闲实例占位） -->
        <Teleport
          v-if="showMenu"
          :to="props.overlayContainer ?? undefined"
          :disabled="!props.overlayContainer"
        >
          <div
            class="gf-root pointer-events-auto fixed z-[2147483645]"
            :data-theme="props.theme"
            :style="{
              left: `${menuPosition.left}px`,
              top: `${menuPosition.top}px`,
            }"
          >
            <div
              ref="menuRef"
              class="gf-menu-popover gf-menu-open-right flex w-max flex-col"
              role="menu"
              @click.stop
            >
              <button
                type="button"
                role="menuitem"
                class="gf-menu-item flex w-full items-center text-left focus:outline-none"
                @click.stop="openRenameFromMenu"
              >
                <span class="gf-menu-item-icon" aria-hidden="true">
                  <svg
                    viewBox="0 0 24 24"
                    class="h-[18px] w-[18px]"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.55"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M16.4 4.6a2.1 2.1 0 0 1 3 3L9.3 17.7a1.5 1.5 0 0 1-.65.38l-3.15.85.85-3.15a1.5 1.5 0 0 1 .38-.65L16.4 4.6Z" />
                  </svg>
                </span>
                <span>重命名</span>
              </button>

              <button
                type="button"
                role="menuitem"
                class="gf-menu-item flex w-full items-center text-left focus:outline-none"
                @click.stop="handleDeleteFromMenu"
              >
                <span class="gf-menu-item-icon" aria-hidden="true">
                  <svg
                    viewBox="0 0 24 24"
                    class="h-[18px] w-[18px]"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.55"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M5.5 7.5h13" />
                    <path d="M9.5 7.5V5.75A1.25 1.25 0 0 1 10.75 4.5h2.5A1.25 1.25 0 0 1 14.5 5.75V7.5" />
                    <path d="M7.25 7.5l.65 10.2A1.8 1.8 0 0 0 9.7 19.4h4.6a1.8 1.8 0 0 0 1.8-1.7l.65-10.2" />
                  </svg>
                </span>
                <span>删除</span>
              </button>
            </div>
          </div>
        </Teleport>
      </div>
    </div>

    <!-- 展开的子文件夹与归类对话（与原生同款 grid-template-rows 0.2s 动画，完全收起后卸载不可见子树） -->
    <div
      class="gf-collapse"
      :class="{
        'gf-expanded': isChildrenExpanded,
        'gf-settled': childrenSettled && isChildrenExpanded,
      }"
      :aria-hidden="!isChildrenExpanded"
      @transitionend="handleCollapseTransitionEnd"
    >
      <div class="gf-collapse-inner">
        <div v-if="hasChildrenOrChats && shouldRenderChildren" class="space-y-0.5 pt-0.5">
          <FolderItem
            v-for="child in props.node.children"
            :key="child.id"
            :node="child"
            :depth="props.depth + 1"
            :all-folders="props.allFolders"
            :current-chat-id="props.currentChatId"
            :editing-folder-id="props.editingFolderId"
            :active-drag="props.activeDrag"
            :theme="props.theme"
            :overlay-container="props.overlayContainer"
            @toggle-collapse="forwardToggleCollapse"
            @create-subfolder="forwardCreateSubfolder"
            @start-rename="forwardStartRename"
            @commit-rename="forwardCommitRename"
            @cancel-rename="forwardCancelRename"
            @change-color="forwardChangeColor"
            @delete-folder="forwardDeleteFolder"
            @select-chat="forwardSelectChat"
            @remove-chat="forwardRemoveChat"
            @drag-start="forwardDragStart"
            @drag-end="forwardDragEnd"
            @drop-chat="forwardDropChat"
            @drop-folder="forwardDropFolder"
          />

          <div
            v-for="chat in props.node.chats"
            :key="chat.chatId"
            class="gf-row gf-item-row group flex cursor-pointer items-center gap-1 rounded-full pr-1.5 transition-colors duration-150"
            :class="{ 'gf-row-active': chat.chatId === props.currentChatId }"
            :style="{ paddingLeft: chatPaddingLeft }"
            draggable="true"
            @click.stop="emit('select-chat', chat.chatId)"
            @dragstart="(e) => handleChatDragStart(e, chat.chatId, chat.title)"
            @dragend="handleDragEnd"
          >
            <span
              class="gf-chat-text min-w-0 flex-1 truncate"
            >
              {{ chat.title }}
            </span>

            <button
              type="button"
              class="gf-icon-btn flex h-6 w-6 shrink-0 items-center justify-center rounded-full opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus:opacity-100"
              @click.stop="emit('remove-chat', chat.chatId)"
            >
              <svg viewBox="0 0 24 24" class="h-3.5 w-3.5 fill-current" aria-hidden="true">
                <path
                  d="m12 13.4-4.9 4.9a.95.95 0 0 1-.7.275.95.95 0 0 1-.7-.275.95.95 0 0 1-.275-.7q0-.425.275-.7l4.9-4.9-4.9-4.9a.95.95 0 0 1-.275-.7q0-.425.275-.7a.95.95 0 0 1 .7-.275q.425 0 .7.275l4.9 4.9 4.9-4.9a.95.95 0 0 1 .7-.275q.425 0 .7.275a.95.95 0 0 1 .275.7q0 .425-.275.7L13.4 12l4.9 4.9a.95.95 0 0 1 .275.7q0 .425-.275.7a.95.95 0 0 1-.7.275.95.95 0 0 1-.7-.275L12 13.4Z"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>