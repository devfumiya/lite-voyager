import {
  DEFAULT_FOLDER_COLOR,
  type ChatRef,
  type Folder,
  type FolderTreeNode,
  type MessageMark,
  type MessageRole,
  type StorageSchema,
} from '../types';

export const STORAGE_KEY = 'gemini_folders_timeline_v1';

const createEmptyStorage = (): StorageSchema => ({
  folders: [],
  chats: {},
  marks: {},
});

let writeQueue: Promise<unknown> = Promise.resolve();
let cachedStorage: StorageSchema | null = null;
let isCacheSyncBound = false;

function ensureCacheSyncListener(): void {
  if (isCacheSyncBound) return;
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return;

  isCacheSyncBound = true;
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !(STORAGE_KEY in changes)) return;
    cachedStorage = normalizeStorage(changes[STORAGE_KEY].newValue);
  });
}

export function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function normalizeStorage(raw: unknown): StorageSchema {
  if (!raw || typeof raw !== 'object') {
    return createEmptyStorage();
  }

  const candidate = raw as Partial<StorageSchema>;

  const folders: Folder[] = [];
  if (Array.isArray(candidate.folders)) {
    for (let i = 0; i < candidate.folders.length; i += 1) {
      const item = candidate.folders[i];
      if (
        !item ||
        typeof item !== 'object' ||
        typeof item.id !== 'string' ||
        typeof item.name !== 'string'
      ) {
        continue;
      }
      folders.push({
        id: item.id,
        name: item.name,
        color: typeof item.color === 'string' ? item.color : DEFAULT_FOLDER_COLOR,
        parentId: typeof item.parentId === 'string' ? item.parentId : null,
        collapsed: Boolean(item.collapsed),
        order:
          typeof item.order === 'number' && Number.isFinite(item.order)
            ? item.order
            : folders.length,
      });
    }
  }

  const chats: Record<string, ChatRef> = {};
  if (candidate.chats && typeof candidate.chats === 'object') {
    for (const [key, value] of Object.entries(candidate.chats)) {
      if (
        value &&
        typeof value === 'object' &&
        typeof value.chatId === 'string' &&
        typeof value.folderId === 'string'
      ) {
        chats[key] = {
          chatId: value.chatId,
          title: typeof value.title === 'string' && value.title.trim() ? value.title : value.chatId,
          folderId: value.folderId,
          order: typeof value.order === 'number' && Number.isFinite(value.order) ? value.order : 0,
        };
      }
    }
  }

  const marks: Record<string, MessageMark[]> = {};
  if (candidate.marks && typeof candidate.marks === 'object') {
    for (const [chatId, list] of Object.entries(candidate.marks)) {
      if (!Array.isArray(list)) continue;
      const validMarks: MessageMark[] = [];
      for (let i = 0; i < list.length; i += 1) {
        const item = list[i];
        if (
          !item ||
          typeof item !== 'object' ||
          typeof item.id !== 'string' ||
          typeof item.turnIndex !== 'number' ||
          (item.role !== 'user' && item.role !== 'model')
        ) {
          continue;
        }
        validMarks.push({
          id: item.id,
          chatId: typeof item.chatId === 'string' ? item.chatId : chatId,
          turnIndex: item.turnIndex,
          role: item.role,
          note: typeof item.note === 'string' ? item.note : '',
        });
      }
      if (validMarks.length > 0) {
        marks[chatId] = validMarks;
      }
    }
  }

  return { folders, chats, marks };
}

function cloneStorage(state: StorageSchema): StorageSchema {
  const chats: Record<string, ChatRef> = {};
  for (const [chatId, ref] of Object.entries(state.chats)) {
    chats[chatId] = { ...ref };
  }

  const marks: Record<string, MessageMark[]> = {};
  for (const [chatId, list] of Object.entries(state.marks)) {
    marks[chatId] = list.map((mark) => ({ ...mark }));
  }

  return {
    folders: state.folders.map((folder) => ({ ...folder })),
    chats,
    marks,
  };
}

function isStorageEqual(a: StorageSchema, b: StorageSchema): boolean {
  if (a.folders.length !== b.folders.length) return false;
  for (let i = 0; i < a.folders.length; i += 1) {
    const fa = a.folders[i];
    const fb = b.folders[i];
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

  const chatKeysA = Object.keys(a.chats);
  const chatKeysB = Object.keys(b.chats);
  if (chatKeysA.length !== chatKeysB.length) return false;
  for (let i = 0; i < chatKeysA.length; i += 1) {
    const key = chatKeysA[i];
    const ca = a.chats[key];
    const cb = b.chats[key];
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

  const markKeysA = Object.keys(a.marks);
  const markKeysB = Object.keys(b.marks);
  if (markKeysA.length !== markKeysB.length) return false;
  for (let i = 0; i < markKeysA.length; i += 1) {
    const key = markKeysA[i];
    const listA = a.marks[key];
    const listB = b.marks[key];
    if (!listB || listA.length !== listB.length) return false;
    for (let j = 0; j < listA.length; j += 1) {
      const ma = listA[j];
      const mb = listB[j];
      if (
        ma.id !== mb.id ||
        ma.chatId !== mb.chatId ||
        ma.turnIndex !== mb.turnIndex ||
        ma.role !== mb.role ||
        ma.note !== mb.note
      ) {
        return false;
      }
    }
  }

  return true;
}

async function getCurrentNormalizedStorage(): Promise<StorageSchema> {
  ensureCacheSyncListener();
  if (cachedStorage && isCacheSyncBound) {
    return cachedStorage;
  }
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const normalized = normalizeStorage(result[STORAGE_KEY]);
  if (isCacheSyncBound) {
    cachedStorage = normalized;
  }
  return normalized;
}

export async function loadStorage(): Promise<StorageSchema> {
  const current = await getCurrentNormalizedStorage();
  return cloneStorage(current);
}

export async function saveStorage(data: StorageSchema): Promise<void> {
  ensureCacheSyncListener();
  const normalized = normalizeStorage(data);
  if (isCacheSyncBound) {
    cachedStorage = normalized;
  }
  await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
}

export function updateStorage(
  updater: (draft: StorageSchema) => StorageSchema | void,
): Promise<StorageSchema> {
  const task = writeQueue.then(async () => {
    const current = await getCurrentNormalizedStorage();
    const draft = cloneStorage(current);
    const returned = updater(draft);
    const next = normalizeStorage(returned ?? draft);

    if (isStorageEqual(current, next)) {
      return cloneStorage(current);
    }

    if (isCacheSyncBound) {
      cachedStorage = next;
    }
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
    return cloneStorage(next);
  });

  writeQueue = task.catch(() => undefined);
  return task;
}

export function subscribeStorage(listener: (state: StorageSchema) => void): () => void {
  const handler = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== 'local') return;
    if (!(STORAGE_KEY in changes)) return;
    const normalized = normalizeStorage(changes[STORAGE_KEY].newValue);
    if (isCacheSyncBound) {
      cachedStorage = normalized;
    }
    listener(cloneStorage(normalized));
  };

  chrome.storage.onChanged.addListener(handler);
  return () => {
    chrome.storage.onChanged.removeListener(handler);
  };
}

export function isDescendantFolder(
  folders: Folder[],
  ancestorId: string,
  candidateId: string | null,
): boolean {
  if (!candidateId) return false;
  if (candidateId === ancestorId) return true;

  const folderMap = new Map<string, Folder>();
  for (const folder of folders) {
    folderMap.set(folder.id, folder);
  }

  const visited = new Set<string>();
  let currentId: string | null = candidateId;

  while (currentId) {
    if (currentId === ancestorId) return true;
    if (visited.has(currentId)) return true;
    visited.add(currentId);
    const current = folderMap.get(currentId);
    currentId = current ? current.parentId : null;
  }

  return false;
}

export function canMoveFolder(
  folders: Folder[],
  folderId: string,
  targetParentId: string | null,
): boolean {
  if (folderId === targetParentId) return false;
  if (targetParentId === null) return true;
  const targetExists = folders.some((folder) => folder.id === targetParentId);
  if (!targetExists) return false;
  return !isDescendantFolder(folders, folderId, targetParentId);
}

/**
 * O(N) 收集指定文件夹及其所有子孙文件夹 ID
 */
export function getDescendantFolderIds(folders: Folder[], rootFolderId: string): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (let i = 0; i < folders.length; i += 1) {
    const folder = folders[i];
    if (!folder.parentId) continue;
    let list = childrenByParent.get(folder.parentId);
    if (!list) {
      list = [];
      childrenByParent.set(folder.parentId, list);
    }
    list.push(folder.id);
  }

  const result = new Set<string>([rootFolderId]);
  const queue: string[] = [rootFolderId];

  for (let head = 0; head < queue.length; head += 1) {
    const currentId = queue[head];
    const children = childrenByParent.get(currentId);
    if (!children) continue;
    for (let i = 0; i < children.length; i += 1) {
      const childId = children[i];
      if (!result.has(childId)) {
        result.add(childId);
        queue.push(childId);
      }
    }
  }

  return result;
}

function hasParentCycle(nodeMap: Map<string, FolderTreeNode>, startNode: FolderTreeNode): boolean {
  const visited = new Set<string>([startNode.id]);
  let currentId = startNode.parentId;

  while (currentId) {
    if (visited.has(currentId)) return true;
    visited.add(currentId);
    const parent = nodeMap.get(currentId);
    currentId = parent ? parent.parentId : null;
  }

  return false;
}

export function buildFolderTree(
  folders: Folder[],
  chats: Record<string, ChatRef>,
): FolderTreeNode[] {
  const nodeMap = new Map<string, FolderTreeNode>();
  for (const folder of folders) {
    nodeMap.set(folder.id, {
      ...folder,
      children: [],
      chats: [],
    });
  }

  for (const chat of Object.values(chats)) {
    const host = nodeMap.get(chat.folderId);
    if (host) {
      host.chats.push({ ...chat });
    }
  }

  const roots: FolderTreeNode[] = [];
  for (const node of nodeMap.values()) {
    if (
      node.parentId &&
      node.parentId !== node.id &&
      nodeMap.has(node.parentId) &&
      !hasParentCycle(nodeMap, node)
    ) {
      nodeMap.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortRecursive = (nodes: FolderTreeNode[]): void => {
    nodes.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
    for (const node of nodes) {
      node.chats.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
      sortRecursive(node.children);
    }
  };

  sortRecursive(roots);
  return roots;
}

function getNextFolderOrder(folders: Folder[], parentId: string | null): number {
  let maxOrder = -1;
  for (const folder of folders) {
    if (folder.parentId === parentId && folder.order > maxOrder) {
      maxOrder = folder.order;
    }
  }
  return maxOrder + 1;
}

function getNextChatOrder(chats: Record<string, ChatRef>, folderId: string): number {
  let maxOrder = -1;
  for (const chat of Object.values(chats)) {
    if (chat.folderId === folderId && chat.order > maxOrder) {
      maxOrder = chat.order;
    }
  }
  return maxOrder + 1;
}

export async function createFolder(
  name: string,
  parentId: string | null = null,
  color: string = DEFAULT_FOLDER_COLOR,
): Promise<{ state: StorageSchema; folder: Folder }> {
  let createdFolder: Folder | null = null;

  const state = await updateStorage((draft) => {
    const validParentId =
      parentId && draft.folders.some((folder) => folder.id === parentId) ? parentId : null;

    if (validParentId) {
      const parent = draft.folders.find((folder) => folder.id === validParentId);
      if (parent) {
        parent.collapsed = false;
      }
    }

    const folder: Folder = {
      id: generateId('fld'),
      name: name.trim() || '新建文件夹',
      color,
      parentId: validParentId,
      collapsed: false,
      order: getNextFolderOrder(draft.folders, validParentId),
    };

    draft.folders.push(folder);
    createdFolder = { ...folder };
  });

  return { state, folder: createdFolder! };
}

export function renameFolder(folderId: string, newName: string): Promise<StorageSchema> {
  const trimmed = newName.trim();
  return updateStorage((draft) => {
    if (!trimmed) return;
    const target = draft.folders.find((folder) => folder.id === folderId);
    if (target) {
      target.name = trimmed;
    }
  });
}

export function updateFolderColor(folderId: string, color: string): Promise<StorageSchema> {
  return updateStorage((draft) => {
    const target = draft.folders.find((folder) => folder.id === folderId);
    if (target) {
      target.color = color;
    }
  });
}

export function toggleFolderCollapsed(
  folderId: string,
  forceCollapsed?: boolean,
): Promise<StorageSchema> {
  return updateStorage((draft) => {
    const target = draft.folders.find((folder) => folder.id === folderId);
    if (target) {
      target.collapsed =
        typeof forceCollapsed === 'boolean' ? forceCollapsed : !target.collapsed;
    }
  });
}

export function moveFolder(
  folderId: string,
  targetParentId: string | null,
): Promise<StorageSchema> {
  return updateStorage((draft) => {
    if (!canMoveFolder(draft.folders, folderId, targetParentId)) {
      return;
    }
    const target = draft.folders.find((folder) => folder.id === folderId);
    if (!target || target.parentId === targetParentId) {
      return;
    }
    target.parentId = targetParentId;
    target.order = getNextFolderOrder(draft.folders, targetParentId);

    if (targetParentId) {
      const parent = draft.folders.find((folder) => folder.id === targetParentId);
      if (parent) {
        parent.collapsed = false;
      }
    }
  });
}

export function deleteFolder(folderId: string): Promise<StorageSchema> {
  return updateStorage((draft) => {
    const idsToDelete = getDescendantFolderIds(draft.folders, folderId);
    draft.folders = draft.folders.filter((folder) => !idsToDelete.has(folder.id));

    for (const [chatId, chatRef] of Object.entries(draft.chats)) {
      if (idsToDelete.has(chatRef.folderId)) {
        delete draft.chats[chatId];
      }
    }
  });
}

export function assignChatToFolder(
  chatId: string,
  title: string,
  folderId: string,
): Promise<StorageSchema> {
  return updateStorage((draft) => {
    const folder = draft.folders.find((item) => item.id === folderId);
    if (!folder) return;

    const existing = draft.chats[chatId];
    const cleanTitle = title.trim() || existing?.title || chatId;

    if (existing && existing.folderId === folderId) {
      existing.title = cleanTitle;
      return;
    }

    draft.chats[chatId] = {
      chatId,
      title: cleanTitle,
      folderId,
      order: getNextChatOrder(draft.chats, folderId),
    };
    folder.collapsed = false;
  });
}

export function removeChatFromFolder(chatId: string): Promise<StorageSchema> {
  return updateStorage((draft) => {
    delete draft.chats[chatId];
  });
}

export async function syncChatTitle(
  chatId: string,
  title: string,
): Promise<StorageSchema | null> {
  const cleanTitle = title.trim();
  if (!cleanTitle) return null;

  const current = await getCurrentNormalizedStorage();
  const existing = current.chats[chatId];
  if (!existing || existing.title === cleanTitle) {
    return null;
  }

  return updateStorage((draft) => {
    if (draft.chats[chatId]) {
      draft.chats[chatId].title = cleanTitle;
    }
  });
}

/**
 * 批量同步多个对话标题，合并为单次读取和最多一次写入
 */
export async function syncChatTitlesBatch(
  items: ReadonlyArray<{ chatId: string; title: string }>,
): Promise<StorageSchema | null> {
  if (items.length === 0) return null;

  const current = await getCurrentNormalizedStorage();
  const updates: Array<{ chatId: string; title: string }> = [];

  for (let i = 0; i < items.length; i += 1) {
    const { chatId, title } = items[i];
    const cleanTitle = title.trim();
    if (!cleanTitle) continue;
    const existing = current.chats[chatId];
    if (existing && existing.title !== cleanTitle) {
      updates.push({ chatId, title: cleanTitle });
    }
  }

  if (updates.length === 0) return null;

  return updateStorage((draft) => {
    for (let i = 0; i < updates.length; i += 1) {
      const { chatId, title } = updates[i];
      if (draft.chats[chatId]) {
        draft.chats[chatId].title = title;
      }
    }
  });
}

export function getMarksForChat(state: StorageSchema, chatId: string): MessageMark[] {
  return state.marks[chatId] ?? [];
}

export function upsertMessageMark(
  chatId: string,
  turnIndex: number,
  role: MessageRole,
  note: string,
): Promise<StorageSchema> {
  const trimmed = note.trim();
  return updateStorage((draft) => {
    const list = draft.marks[chatId] ? [...draft.marks[chatId]] : [];
    const existingIndex = list.findIndex((item) => item.turnIndex === turnIndex);

    if (!trimmed) {
      if (existingIndex !== -1) {
        list.splice(existingIndex, 1);
      }
    } else if (existingIndex !== -1) {
      list[existingIndex] = {
        ...list[existingIndex],
        role,
        note: trimmed,
      };
    } else {
      list.push({
        id: generateId('mrk'),
        chatId,
        turnIndex,
        role,
        note: trimmed,
      });
    }

    list.sort((a, b) => a.turnIndex - b.turnIndex);

    if (list.length > 0) {
      draft.marks[chatId] = list;
    } else {
      delete draft.marks[chatId];
    }
  });
}

export function deleteMessageMark(
  chatId: string,
  turnIndex: number,
): Promise<StorageSchema> {
  return upsertMessageMark(chatId, turnIndex, 'user', '');
}