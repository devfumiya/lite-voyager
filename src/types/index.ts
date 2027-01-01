export const FOLDER_COLORS = [
  '#8AB4F8',
  '#F28B82',
  '#FDD663',
  '#81C995',
  '#C58AF9',
  '#FF8BCB',
  '#78D9EC',
  '#9AA0A6',
] as const;

export type FolderColor = (typeof FOLDER_COLORS)[number];

export const DEFAULT_FOLDER_COLOR: FolderColor = '#8AB4F8';

export const DRAG_MIME_TYPE = 'application/x-gemini-folders-drag';

export interface Folder {
  id: string;
  name: string;
  color: string;
  parentId: string | null;
  collapsed: boolean;
  order: number;
}

export interface ChatRef {
  chatId: string;
  title: string;
  folderId: string;
  order: number;
}

export type MessageRole = 'user' | 'model';

export interface MessageMark {
  id: string;
  chatId: string;
  turnIndex: number;
  role: MessageRole;
  note: string;
}

export interface StorageSchema {
  folders: Folder[];
  chats: Record<string, ChatRef>;
  marks: Record<string, MessageMark[]>;
}

export interface FolderTreeNode extends Folder {
  children: FolderTreeNode[];
  chats: ChatRef[];
}

export type ThemeMode = 'light' | 'dark';

export interface NativeSidebarTokens {
  fontFamily?: string;
  fontSize?: string;
  fontWeight?: string;
  lineHeight?: string;
  letterSpacing?: string;
  textColor?: string;
  rowHeight?: string;
  itemPaddingX?: string;
  activeBg?: string;
  activeTextColor?: string;
  activeFontWeight?: string;
  sectionColor?: string;
  sectionFontSize?: string;
  sectionFontWeight?: string;
  sectionLetterSpacing?: string;
}

export interface ChatDragPayload {
  type: 'chat';
  chatId: string;
  title: string;
  sourceFolderId: string | null;
}

export interface FolderDragPayload {
  type: 'folder';
  folderId: string;
}

export type DragPayload = ChatDragPayload | FolderDragPayload;

export interface TimelineTurn {
  turnIndex: number;
  role: MessageRole;
  preview: string;
  element: HTMLElement;
}

export interface NativeChatInfo {
  chatId: string;
  title: string;
  href: string;
  element: HTMLElement;
}

export interface SidebarMountTarget {
  anchor: HTMLElement;
  sidebar: HTMLElement;
  insertMode: 'before' | 'prepend';
}