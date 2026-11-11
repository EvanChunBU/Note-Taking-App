import * as React from "react";

import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { appDataDir, join } from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import { open as openFolderDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
  BaseDirectory,
  mkdir as nativeMkdir,
  readDir as nativeReadDir,
  readTextFile as nativeReadTextFile,
  writeTextFile as nativeWriteTextFile,
  remove as nativeRemove,
  rename,
  exists as nativeExists,
} from "@tauri-apps/plugin-fs";
import { getCurrentWindow } from "@tauri-apps/api/window";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import "./App.css";
import FloatingPhotos from "./components/FloatingPhotos";
import GraphView from "./components/GraphView";


type Note = {
  id: string;
  title: string;
  content: string;
  folder: string;
};

// Shared search text for the quick switcher and All Notes view.
function searchableNoteText(note: Note): string {
  return `${note.title} ${note.folder} ${note.content}`.toLocaleLowerCase();
}

type Folder = {
  path: string;
  name: string;
};

type DragItem =
  | { type: "note"; id: string }
  | { type: "folder"; path: string };

type ViewMode = "edit" | "split" | "preview";

const VAULT = "notes";
const SIDEBAR_ORDER_FILE = "sidebar-order.json";
const TRASH = "trash";

type TrashedNote = Note & { deletedAt: string };
type TrashedFolder = {
  id: string;
  path: string;
  deletedAt: string;
  noteTitles: string[];
  nestedFolders: string[];
};
const TRASH_FOLDERS = `${TRASH}/folders`;
function trashedFolderPath(id: string) { return `${TRASH_FOLDERS}/${id}`; }
function trashedFolderMetadataPath(id: string) { return `${TRASH_FOLDERS}/${id}.json`; }


function trashNotePath(id: string) {
  return `${TRASH}/${id}.md`;
}

function trashMetadataPath(id: string) {
  return `${TRASH}/${id}.json`;
}
const FS = {
  baseDir: BaseDirectory.AppData,
} as const;

// The selected directory is a vault container: notes/, trash/, and sidebar-order.json.
// The default continues to use Tauri's existing AppData location.
const STORAGE_KEY = "notes-storage-root";
let selectedStorageRoot = (() => {
  try { return window.localStorage.getItem(STORAGE_KEY) || ""; }
  catch { return ""; }
})();
function storagePath(relative: string) {
  return selectedStorageRoot ? `${selectedStorageRoot.replace(/\/$/, "")}/${relative}` : relative;
}
function storageOptions() { return selectedStorageRoot ? {} : FS; }
async function storageRootDir() { return selectedStorageRoot || await appDataDir(); }
const mkdir = (path: string, options?: { recursive?: boolean; baseDir?: BaseDirectory }) =>
  nativeMkdir(storagePath(path), selectedStorageRoot ? { recursive: options?.recursive } : options);
const readDir = (path: string, _options?: typeof FS) => nativeReadDir(storagePath(path), storageOptions());
const readTextFile = (path: string, _options?: typeof FS) => nativeReadTextFile(storagePath(path), storageOptions());
const writeTextFile = (path: string, contents: string, _options?: typeof FS) => nativeWriteTextFile(storagePath(path), contents, storageOptions());
const exists = (path: string, _options?: typeof FS) => nativeExists(storagePath(path), storageOptions());
const remove = (path: string, options?: { recursive?: boolean; baseDir?: BaseDirectory }) =>
  nativeRemove(storagePath(path), selectedStorageRoot ? { recursive: options?.recursive } : options);

function folderPath(folder: string) {
  return folder ? `${VAULT}/${folder}` : VAULT;
}

// A folder contains itself and all nested folders, but not similarly named siblings.
function isWithinFolder(folder: string, ancestor: string): boolean {
  return folder === ancestor || folder.startsWith(`${ancestor}/`);
}

function notePath(note: Note) {
  return `${folderPath(note.folder)}/${note.id}.md`;
}

function parentFolder(path: string) {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

function validFolderName(name: string) {
  return (
    name.length > 0 &&
    name.trim() === name &&
    name !== "." &&
    name !== ".." &&
    !/[\/\\:]/.test(name)
  );
}

function parseNote(raw: string, fallback: string) {
  const match = raw.match(
    /^---\r?\ntitle: ("(?:\\.|[^"\\])*")\r?\n---\r?\n(?:\r?\n)?/
  );

  if (!match) return { title: fallback, content: raw };

  try {
    const title = JSON.parse(match[1]);
    if (typeof title !== "string") throw Error();

    return {
      title,
      content: raw.slice(match[0].length),
    };
  } catch {
    return { title: fallback, content: raw };
  }
}

function serializeNote(note: Note) {
  return (
    `---\ntitle: ${JSON.stringify(note.title)}\n---\n\n` +
    note.content
  );
}

type PdfPhoto = {
  x: number;
  y: number;
  width: number;
  height: number;
  png: string;
};

type SavedPhoto = {
  id: string;
  src: string;
  x: number;
  y: number;
  width: number;
  height: number;
  crop?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
};

async function preparePdfPhoto(photo: SavedPhoto): Promise<PdfPhoto> {
  const image = new Image();

  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Could not load a photo"));
    image.src = photo.src;
  });

  const crop = photo.crop ?? {
    x: 0, y: 0, width: 1, height: 1,
  };

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * crop.width));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * crop.height));

  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create image canvas");

  context.drawImage(
    image,
    image.naturalWidth * crop.x,
    image.naturalHeight * crop.y,
    image.naturalWidth * crop.width,
    image.naturalHeight * crop.height,
    0,
    0,
    canvas.width,
    canvas.height
  );

  return {
    x: photo.x,
    y: photo.y,
    width: photo.width,
    height: photo.height,
    png: canvas.toDataURL("image/png").split(",")[1],
  };
}

function App() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  // Sidebar order uses stable note IDs and folder paths, never note titles.
  const [, setSidebarOrder] = useState<Record<string, string[]>>({});
  const sidebarOrderRef = useRef<Record<string, string[]>>({});
  const sidebarOrderQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [reorderTarget, setReorderTarget] = useState<{ key: string; side: "before" | "after" } | null>(null);

  const [trashedNotes, setTrashedNotes] = useState<TrashedNote[]>([]);
  const [trashedFolders, setTrashedFolders] = useState<TrashedFolder[]>([]);
  const [expandedTrashFolders, setExpandedTrashFolders] = useState<Set<string>>(new Set());
  const [trashPreview, setTrashPreview] = useState<{ type: "note" | "folder"; id: string } | null>(null);
  const [trashPreviewVisible, setTrashPreviewVisible] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(
    new Set()
  );

  const [selectedId, setSelectedId] = useState<string | null>(
    null
  );
  const [activeFolder, setActiveFolder] = useState("");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [folderPendingDeletion, setFolderPendingDeletion] = useState<string | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const value = Number(window.localStorage.getItem("notes-sidebar-width"));
    return Number.isFinite(value) && value >= 170 && value <= 700 ? value : 250;
  });
  const [splitWidth, setSplitWidth] = useState(() => {
    const value = Number(window.localStorage.getItem("notes-split-width"));
    return Number.isFinite(value) && value >= 20 && value <= 80 ? value : 50;
  });
  type EditorBounds = { left: number; top: number; width: number | null; height: number | null; anchorSidebarWidth?: number };
  const [editorSize, setEditorSize] = useState<EditorBounds>(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem("notes-editor-dimensions") || "null");
      return {
        left: typeof stored?.left === "number" && stored.left >= 0 ? stored.left : 0,
        top: typeof stored?.top === "number" && stored.top >= 0 ? stored.top : 0,
        width: typeof stored?.width === "number" && stored.width >= 280 ? stored.width : null,
        height: typeof stored?.height === "number" && stored.height >= 180 ? stored.height : null,
        anchorSidebarWidth: typeof stored?.anchorSidebarWidth === "number" ? stored.anchorSidebarWidth : undefined,
      };
    } catch { return { left: 0, top: 0, width: null, height: null }; }
  });
  type ResizeEdge = "top" | "bottom" | "left" | "right" | "top-left" | "top-right" | "bottom-left" | "bottom-right";
  const editorResizeRef = useRef<{ edge: ResizeEdge; x: number; y: number; left: number; top: number; width: number; height: number; maxWidth: number; maxHeight: number } | null>(null);
  useEffect(() => {
    try { window.localStorage.setItem("notes-editor-dimensions", JSON.stringify(editorSize)); } catch { /* storage unavailable */ }
  }, [editorSize]);
  function resetEditorSize() { setEditorSize({ left: 0, top: 0, width: null, height: null }); }
  function resetUiLayout() {
    setSidebarWidth(250);
    setSplitWidth(50);
    resetEditorSize();
    setViewMode("edit");
    setNoteActionsOpen(false);
    setMoveToOpen(false);
    setSelectMenuOpen(false);
    setColorMenuOpen(false);
  }
  const editorIsCustomized = editorSize.left !== 0 || editorSize.top !== 0 || editorSize.width !== null || editorSize.height !== null;
  const editorAnchorSidebarWidth = editorSize.anchorSidebarWidth ?? sidebarWidth;
  function startEditorResize(event: ReactPointerEvent<HTMLDivElement>, edge: ResizeEdge) {
    if (event.button !== 0 || !workspaceRef.current) return;
    const element = workspaceRef.current;
    const parent = element.parentElement;
    if (!parent) return;
    event.preventDefault();
    event.stopPropagation();
    const parentStyle = getComputedStyle(parent);
    const maxWidth = parent.clientWidth - parseFloat(parentStyle.paddingLeft) - parseFloat(parentStyle.paddingRight);
    const maxHeight = parent.clientHeight - element.offsetTop + editorSize.top - parseFloat(parentStyle.paddingBottom);
    editorResizeRef.current = { edge, x: event.clientX, y: event.clientY, left: editorSize.left, top: editorSize.top, width: element.offsetWidth, height: element.offsetHeight, maxWidth, maxHeight };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function updateEditorResize(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = editorResizeRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const fromLeft = drag.edge.includes("left");
    const fromRight = drag.edge.includes("right");
    const fromTop = drag.edge.includes("top");
    const fromBottom = drag.edge.includes("bottom");
    let left = drag.left, top = drag.top, width = drag.width, height = drag.height;
    if (fromLeft) {
      left = Math.max(0, Math.min(drag.left + drag.width - 280, drag.left + dx));
      width = drag.width + drag.left - left;
    }
    if (fromRight) width = Math.max(280, Math.min(drag.maxWidth - left, drag.width + dx));
    if (fromTop) {
      top = Math.max(0, Math.min(drag.top + drag.height - 180, drag.top + dy));
      height = drag.height + drag.top - top;
    }
    if (fromBottom) height = Math.max(180, Math.min(drag.maxHeight - top, drag.height + dy));
    setEditorSize((previous) => ({ left, top, width, height, anchorSidebarWidth: previous.anchorSidebarWidth ?? sidebarWidth }));
  }
  function finishEditorResize() { editorResizeRef.current = null; }
  const resizeRef = useRef<{ kind: "sidebar" | "split"; startX: number; startWidth: number; totalWidth: number } | null>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const syncedScrollRef = useRef<{
    pane: "editor" | "preview";
    target: number;
  } | null>(null);

  function startResize(event: ReactPointerEvent<HTMLDivElement>, kind: "sidebar" | "split") {
    if (event.button !== 0) return;
    event.preventDefault();
    const totalWidth = workspaceRef.current?.clientWidth ?? 0;
    resizeRef.current = { kind, startX: event.clientX, startWidth: kind === "sidebar" ? sidebarWidth : splitWidth, totalWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function updateResize(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = resizeRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    if (drag.kind === "sidebar") {
      // Legacy custom layouts may still have an auto width. Freeze the current
      // pixel width before changing the flex-based sidebar size.
      if (editorIsCustomized && editorSize.width === null && workspaceRef.current) {
        const fixedWidth = workspaceRef.current.getBoundingClientRect().width;
        setEditorSize((previous) => previous.width === null ? { ...previous, width: fixedWidth, anchorSidebarWidth: previous.anchorSidebarWidth ?? sidebarWidth } : previous);
      }
      let maxSidebarWidth = Math.min(700, window.innerWidth - 280);
      if (editorIsCustomized && workspaceRef.current) {
        // The customized editor stays fixed in viewport coordinates. Stop the
        // sidebar divider before it can cross the editor's left edge.
        const appLeft = workspaceRef.current.closest(".app")?.getBoundingClientRect().left ?? 0;
        const editorLeft = workspaceRef.current.getBoundingClientRect().left;
        const dividerWidth = Math.max(4, lineThickness);
        const clearance = 8;
        maxSidebarWidth = Math.min(maxSidebarWidth, Math.floor(editorLeft - appLeft - dividerWidth - clearance));
      }
      const next = Math.max(170, Math.min(maxSidebarWidth, drag.startWidth + dx));
      setSidebarWidth(next);
    } else if (drag.totalWidth > 0) {
      setSplitWidth(Math.max(20, Math.min(80, drag.startWidth + dx / drag.totalWidth * 100)));
    }
  }
  function finishResize() {
    if (!resizeRef.current) return;
    resizeRef.current = null;
  }
  useEffect(() => { window.localStorage.setItem("notes-sidebar-width", String(sidebarWidth)); }, [sidebarWidth]);
  useEffect(() => { window.localStorage.setItem("notes-split-width", String(splitWidth)); }, [splitWidth]);

  // In-app clipboard: note/folder copies do not replace the system text clipboard.
  const copiedItemRef = useRef<DragItem | null>(null);
  const focusedSidebarItemRef = useRef<DragItem | null>(null);
  const [bulkSelecting, setBulkSelecting] = useState(false);
  const [bulkSelectedIds, setBulkSelectedIds] = useState<Set<string>>(new Set());
  const [bulkSelectedFolders, setBulkSelectedFolders] = useState<Set<string>>(new Set());
  const [confirmBulkTrash, setConfirmBulkTrash] = useState(false);
  const [noteActionsOpen, setNoteActionsOpen] = useState(false);
  const [moveToOpen, setMoveToOpen] = useState(false);
  const [selectMenuOpen, setSelectMenuOpen] = useState(false);
  const [colorMenuOpen, setColorMenuOpen] = useState(false);
  type ColorSetting = "app" | "menu" | "line" | "text";
  const [uiColors, setUiColors] = useState<Record<ColorSetting, string>>(() => {
    const defaults = { app: "#050505", menu: "#242424", line: "#292929", text: "#f5f5f5" };
    try {
      const saved = JSON.parse(window.localStorage.getItem("notes-ui-colors") || "null");
      if (saved && typeof saved === "object") {
        for (const key of ["app", "menu", "line", "text"] as const) {
          if (typeof saved[key] === "string" && /^#[0-9a-fA-F]{6}$/.test(saved[key])) defaults[key] = saved[key];
        }
      } else {
        const legacy = window.localStorage.getItem("notes-ui-shade");
        if (legacy && /^#[0-9a-fA-F]{6}$/.test(legacy)) defaults.app = legacy;
      }
    } catch { /* Storage unavailable */ }
    return defaults;
  });
  const appearancePresets = [
    { name: "Dark mode", colors: { app: "#050505", menu: "#242424", line: "#292929", text: "#f5f5f5" } },
    { name: "Light mode", colors: { app: "#ffffff", menu: "#f0f0f0", line: "#000000", text: "#111111" } },
  ] as const;
  function applyAppearancePreset(colors: Record<ColorSetting, string>) {
    const next = { ...colors };
    setUiColors(next);
    try { window.localStorage.setItem("notes-ui-colors", JSON.stringify(next)); } catch { /* Storage unavailable */ }
  }
  const lightAppearance = (() => {
    const hex = uiColors.app.replace("#", "");
    const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return (rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722) > 165;
  })();
  function updateUiColor(key: ColorSetting, value: string) {
    if (!/^#[0-9a-fA-F]{6}$/.test(value)) return;
    setUiColors(previous => {
      const next = { ...previous, [key]: value };
      try { window.localStorage.setItem("notes-ui-colors", JSON.stringify(next)); } catch { /* Storage unavailable */ }
      return next;
    });
  }
  const [lineThickness, setLineThickness] = useState<number>(() => {
    try {
      const stored = Number(window.localStorage.getItem("notes-line-thickness"));
      return Number.isInteger(stored) && stored >= 1 && stored <= 6 ? stored : 1;
    } catch { return 1; }
  });
  function updateLineThickness(value: number) {
    const next = Math.max(1, Math.min(6, Math.round(value)));
    setLineThickness(next);
    try { window.localStorage.setItem("notes-line-thickness", String(next)); } catch { /* Storage unavailable */ }
  }
  const [moveToExpanded, setMoveToExpanded] = useState<Set<string>>(new Set());
  const noteActionsRef = useRef<HTMLDivElement>(null);
  const [trashPendingDeletion, setTrashPendingDeletion] = useState<
    | { type: "note"; id: string; label: string }
    | { type: "folder"; id: string; label: string }
    | { type: "all"; label: string }
    | null
  >(null);
  const [folderRenameValue, setFolderRenameValue] = useState("");
  const [newFolderName, setNewFolderName] = useState("");
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [syncSplitScrolling, setSyncSplitScrolling] = useState(() => {
    return window.localStorage.getItem("notes-sync-split-scrolling") === "true";
  });

  function toggleSyncSplitScrolling() {
    setSyncSplitScrolling(previous => {
      const next = !previous;

      window.localStorage.setItem(
        "notes-sync-split-scrolling",
        String(next)
      );

      return next;
    });
  }
  const [mainView, setMainView] = useState<"note" | "all" | "trash" | "graph">("note");
  const [showAllNotesNav, setShowAllNotesNav] = useState(() => {
    try { return window.localStorage.getItem("notes-show-all-notes-nav") !== "false"; }
    catch { return true; }
  });
  function toggleAllNotesNav() {
    setShowAllNotesNav((previous) => {
      const next = !previous;
      try { window.localStorage.setItem("notes-show-all-notes-nav", String(next)); }
      catch (error) { console.warn("Could not persist All Notes visibility:", error); }
      return next;
    });
  }

  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [quickQuery, setQuickQuery] = useState("");
  const [quickIndex, setQuickIndex] = useState(0);
  const quickInputRef = useRef<HTMLInputElement>(null);
  const quickResultsRef = useRef<HTMLDivElement>(null);
  const markdownEditorRef = useRef<HTMLTextAreaElement>(null);
  // Photos portal into the same native scroll documents as the text.
  const [editorPhotoTarget, setEditorPhotoTarget] = useState<HTMLDivElement | null>(null);
  const [previewPhotoTarget, setPreviewPhotoTarget] = useState<HTMLDivElement | null>(null);

  type EditorSnapshot = { content: string; start: number; end: number };
  type EditorHistory = { undo: EditorSnapshot[]; redo: EditorSnapshot[]; lastTypeAt: number; lastKind: "typing" | "command" | null };
  const editorHistoryRef = useRef<Map<string, EditorHistory>>(new Map());

  const [allNotesSearch, setAllNotesSearch] = useState("");
  const [allNotesSort, setAllNotesSort] = useState<"title" | "folder">("title");
  const [status, setStatus] = useState("Loading...");
  const [loaded, setLoaded] = useState(false);
  const [moving, setMoving] = useState(false);
  const [storageRoot, setStorageRoot] = useState(selectedStorageRoot);
  const [choosingStorage, setChoosingStorage] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  const [dropTarget, setDropTarget] = useState<string | null>(
    null
  );

  const notesRef = useRef<Note[]>([]);
  const dirtyRef = useRef<Set<string>>(new Set());
  const versionsRef = useRef<Map<string, number>>(new Map());
  const timersRef = useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map());
  const queuesRef = useRef<Map<string, Promise<void>>>(
    new Map()
  );
  const deletedRef = useRef<Set<string>>(new Set());

  const closingRef = useRef(false);
  const movePromiseRef = useRef<Promise<void> | null>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);

  function setSidebarOrderAndSave(next: Record<string, string[]>) {
    sidebarOrderRef.current = next;
    setSidebarOrder(next);
    const snapshot = JSON.stringify(next, null, 2);
    sidebarOrderQueueRef.current = sidebarOrderQueueRef.current
      .catch(() => {})
      .then(() => writeTextFile(SIDEBAR_ORDER_FILE, snapshot, FS));
    void sidebarOrderQueueRef.current.catch((error) =>
      setStatus(`Sidebar order save failed: ${String(error)}`)
    );
  }

  function sidebarKey(item: DragItem) {
    return item.type === "note" ? `n:${item.id}` : `f:${item.path}`;
  }

  function siblingItems(folder: string): DragItem[] {
    const children: DragItem[] = [
      ...folders.filter((f) => parentFolder(f.path) === folder).map((f): DragItem => ({ type: "folder", path: f.path })),
      ...notesRef.current.filter((n) => n.folder === folder).map((n): DragItem => ({ type: "note", id: n.id })),
    ];
    const order = sidebarOrderRef.current[folder] ?? [];
    const position = new Map(order.map((key, index) => [key, index]));
    return children.sort((a, b) => {
      const aIndex = position.get(sidebarKey(a));
      const bIndex = position.get(sidebarKey(b));
      if (aIndex !== undefined && bIndex !== undefined) return aIndex - bIndex;
      if (aIndex !== undefined) return -1;
      if (bIndex !== undefined) return 1;
      const name = (item: DragItem) => item.type === "folder"
        ? item.path.split("/").pop() ?? "" : notesRef.current.find((n) => n.id === item.id)?.title ?? "";
      return name(a).localeCompare(name(b));
    });
  }

  function itemParent(item: DragItem): string | undefined {
    return item.type === "note"
      ? notesRef.current.find((note) => note.id === item.id)?.folder
      : parentFolder(item.path);
  }

  // Insert at an exact position, even when moving between different folders.
  function insertAt(item: DragItem, target: DragItem, side: "before" | "after") {
    if (sidebarKey(item) === sidebarKey(target)) return;
    const destination = itemParent(target);
    const source = itemParent(item);
    if (destination === undefined || source === undefined) return;
    if (item.type === "folder" && (destination === item.path || destination.startsWith(`${item.path}/`))) return;
    const destinationKeys = siblingItems(destination).map(sidebarKey);
    const sourceKeys = siblingItems(source).map(sidebarKey);
    const oldKey = sidebarKey(item);
    const targetKey = sidebarKey(target);
    const index = destinationKeys.indexOf(targetKey);
    if (index < 0) return;
    const newPath = item.type === "folder"
      ? (destination ? `${destination}/${item.path.split("/").pop()}` : item.path.split("/").pop()!)
      : undefined;
    const newKey = newPath ? `f:${newPath}` : oldKey;
    const targetOrder = destinationKeys.filter((key) => key !== oldKey);
    const targetIndex = targetOrder.indexOf(targetKey);
    targetOrder.splice(targetIndex + (side === "after" ? 1 : 0), 0, newKey);
    const sourceOrder = sourceKeys.filter((key) => key !== oldKey);
    const commitOrder = () => {
      const next = { ...sidebarOrderRef.current, [destination]: targetOrder };
      if (source !== destination) next[source] = sourceOrder;
      setSidebarOrderAndSave(next);
      setStatus("Sidebar order updated");
    };
    if (source === destination) {
      commitOrder();
    } else {
      performMove(item, destination, commitOrder);
    }
  }

  function appendToFolder(item: DragItem, destination: string) {
    const source = itemParent(item);
    if (source === undefined || source === destination || !canDrop(item, destination)) return;
    const oldKey = sidebarKey(item);
    const newKey = item.type === "folder"
      ? `f:${destination ? `${destination}/${item.path.split("/").pop()}` : item.path.split("/").pop()}`
      : oldKey;
    const sourceOrder = siblingItems(source).map(sidebarKey).filter((key) => key !== oldKey);
    const destinationOrder = siblingItems(destination).map(sidebarKey).filter((key) => key !== oldKey);
    destinationOrder.push(newKey);
    performMove(item, destination, () => {
      setSidebarOrderAndSave({ ...sidebarOrderRef.current, [source]: sourceOrder, [destination]: destinationOrder });
    });
  }

  function updateNotes(next: Note[]) {
    notesRef.current = next;
    setNotes(next);
  }

  function clearTimer(id: string) {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
  }

  // AUTOSAVE

  function queueSave(id: string): Promise<void> {
    clearTimer(id);

    if (deletedRef.current.has(id)) {
      return Promise.resolve();
    }

    const previous =
      queuesRef.current.get(id) ?? Promise.resolve();

    const operation = previous
      .catch(() => {})
      .then(async () => {
        while (
          dirtyRef.current.has(id) &&
          !deletedRef.current.has(id)
        ) {
          const note = notesRef.current.find(
            (n) => n.id === id
          );
          if (!note) return;

          const version = versionsRef.current.get(id) ?? 0;
          const snapshot = { ...note };

          await writeTextFile(
            notePath(snapshot),
            serializeNote(snapshot),
            FS
          );

          if (deletedRef.current.has(id)) return;

          if (versionsRef.current.get(id) === version) {
            dirtyRef.current.delete(id);
            if (dirtyRef.current.size === 0) {
              setStatus("Saved");
            }
          }
        }
      })
      .catch((error) => {
        if (!deletedRef.current.has(id)) {
          dirtyRef.current.add(id);
          setStatus(`Save failed: ${String(error)}`);
        }
        throw error;
      });

    queuesRef.current.set(id, operation);
    return operation;
  }

  function scheduleSave(id: string) {
    if (deletedRef.current.has(id)) return;

    dirtyRef.current.add(id);
    versionsRef.current.set(
      id,
      (versionsRef.current.get(id) ?? 0) + 1
    );

    clearTimer(id);
    setStatus("Unsaved changes...");

    const timer = setTimeout(() => {
      timersRef.current.delete(id);
      void queueSave(id).catch(console.error);
    }, 500);

    timersRef.current.set(id, timer);
  }

  async function flushNote(id: string) {
    clearTimer(id);

    if (dirtyRef.current.has(id)) {
      await queueSave(id);
    } else {
      await queuesRef.current.get(id);
    }

    if (dirtyRef.current.has(id)) {
      throw new Error(`Note ${id} is still unsaved`);
    }
  }

  async function flushAllNotes() {
    const ids = new Set([
      ...dirtyRef.current,
      ...timersRef.current.keys(),
      ...queuesRef.current.keys(),
    ]);

    const results = await Promise.allSettled(
      [...ids].map(flushNote)
    );

    if (results.some((r) => r.status === "rejected")) {
      throw new Error("Some notes could not be saved");
    }
  }

  async function chooseNotesFolder() {
    if (choosingStorage || moving || closingRef.current) return;
    try {
      const picked = await openFolderDialog({ directory: true, multiple: false, title: "Choose notes storage folder" });
      if (typeof picked !== "string" || picked === selectedStorageRoot) return;
      const shouldCopy = window.confirm(
        "Copy your existing notes, folders, Trash, and sidebar ordering to this folder?\n\n" +
        "OK: copy everything, then switch.\nCancel: leave the current storage unchanged.\n\n" +
        "Original files will not be deleted."
      );
      if (!shouldCopy) return;
      setChoosingStorage(true);
      setStatus("Copying notes to chosen folder...");
      await flushAllNotes();
      await sidebarOrderQueueRef.current;
      // Grant access to all descendants before checking or writing files.
      await invoke("allow_notes_directory", { path: picked });
      // Always copy from the original AppData vault. Do not use the storage
      // wrappers here: they point at the currently selected external folder.
      // This also prevents a previously failed migration from copying itself.
      const appRoot = (await appDataDir()).replace(/\/$/, "");
      const destination = picked.replace(/\/$/, "");
      if (destination === appRoot || destination.startsWith(`${appRoot}/`)) {
        throw new Error("Choose a folder outside the original app data directory.");
      }
      const targetPath = (name: string) => `${destination}/${name}`;
      for (const name of [VAULT, TRASH, SIDEBAR_ORDER_FILE]) {
        if (!(await nativeExists(targetPath(name)))) continue;
        if (name === SIDEBAR_ORDER_FILE || (await nativeReadDir(targetPath(name))).length) {
          throw new Error(`Destination already contains ${name}. Choose a new empty folder.`);
        }
      }
      let copiedNotes = 0;
      async function copyTreeFromAppData(relative: string) {
        // AppData paths are relative to BaseDirectory.AppData, regardless of
        // any previously selected storage root.
        const sourceExists = await nativeExists(relative, FS);
        if (!sourceExists) return;
        await nativeMkdir(targetPath(relative), { recursive: true });
        for (const entry of await nativeReadDir(relative, FS)) {
          const child = `${relative}/${entry.name}`;
          if (entry.isDirectory) {
            await copyTreeFromAppData(child);
          } else if (entry.isFile) {
            const contents = await nativeReadTextFile(child, FS);
            await nativeWriteTextFile(targetPath(child), contents);
            if (child.startsWith(`${VAULT}/`) && child.endsWith(".md")) copiedNotes++;
          }
        }
      }
      await copyTreeFromAppData(VAULT);
      await copyTreeFromAppData(TRASH);
      if (await nativeExists(SIDEBAR_ORDER_FILE, FS)) {
        await nativeWriteTextFile(targetPath(SIDEBAR_ORDER_FILE), await nativeReadTextFile(SIDEBAR_ORDER_FILE, FS));
      }
      // Verify before switching the saved storage preference.
      async function countNotes(relative: string): Promise<number> {
        if (!(await nativeExists(targetPath(relative)))) return 0;
        let count = 0;
        for (const entry of await nativeReadDir(targetPath(relative))) {
          if (entry.isDirectory) count += await countNotes(`${relative}/${entry.name}`);
          else if (entry.isFile && entry.name.endsWith(".md")) count++;
        }
        return count;
      }
      const verifiedCount = await countNotes(VAULT);
      if (verifiedCount !== copiedNotes || copiedNotes === 0) {
        throw new Error(`Copy verification failed (${copiedNotes} copied, ${verifiedCount} found). Original notes were not changed.`);
      }
      selectedStorageRoot = picked;
      window.localStorage.setItem(STORAGE_KEY, picked);
      setStorageRoot(picked);
      setStatus(`Notes folder changed: ${copiedNotes} notes copied. Original files preserved.`);
      setNoteActionsOpen(false);
    } catch (error) {
      setStatus(`Could not change notes folder: ${String(error)}`);
    } finally { setChoosingStorage(false); }
  }

  // PDF generation runs in Rust; no HTML canvas or CSS snapshot is involved.
  async function exportNoteAsPdf() {
    const note = notesRef.current.find((item) => item.id === selectedId);
    if (!note || moving || closingRef.current || exportingPdf) return;
    setNoteActionsOpen(false);
    setMoveToOpen(false);
    setColorMenuOpen(false);
    setSelectMenuOpen(false);
    setExportingPdf(true);
    const originalViewMode = viewMode;
    if (originalViewMode !== "preview") {
      setViewMode("preview");

      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      });
    }
    try {
      const name = (note.title || "Untitled Note")
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").trim().slice(0, 100) || "Untitled Note";
      const destination = await saveFileDialog({
        title: "Export note as PDF",
        defaultPath: `${name}.pdf`,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!destination) {
        setStatus("PDF export canceled");
        return;
      }
      setStatus("Generating PDF...");

      const photoFile = `photo-overlays/${note.id}.json`;

      let savedPhotos: SavedPhoto[] = [];

      if (await exists(photoFile, FS)) {
        const parsed: unknown = JSON.parse(
          await readTextFile(photoFile, FS)
        );

        if (!Array.isArray(parsed)) {
          throw new Error("Invalid photo overlay file");
        }

        savedPhotos = parsed as SavedPhoto[];
      }

      const pdfPhotos = await Promise.all(
        savedPhotos.map(preparePdfPhoto)
      );

      const previewWidth =
      workspaceRef.current
        ?.querySelector<HTMLElement>(
          ".preview-photo-pane .photo-scroll-document"
        )
        ?.clientWidth ?? 624;

      await invoke("export_note_pdf", {
        destination,
        markdown: note.content,
        photos: pdfPhotos,
        sourceWidth: previewWidth,
      });

      setStatus(`PDF exported to ${destination}`);
    } catch (error) {
      console.error("Native PDF export failed:", error);
      setStatus(`PDF export failed: ${String(error)}`);
    } finally {
      // Switch back to the mode you were using
      if (originalViewMode !== "preview") {
        setViewMode(originalViewMode);
      }

      setExportingPdf(false);
    }
  }

  // LOAD VAULT

  async function initializeVault() {
    try {
      await mkdir(VAULT, { ...FS, recursive: true });
      try {
        if (await exists(SIDEBAR_ORDER_FILE, FS)) {
          const rawOrder = JSON.parse(await readTextFile(SIDEBAR_ORDER_FILE, FS));
          if (rawOrder && typeof rawOrder === "object" && !Array.isArray(rawOrder)) {
            const cleaned: Record<string, string[]> = {};
            for (const [folder, keys] of Object.entries(rawOrder)) {
              if (Array.isArray(keys)) cleaned[folder] = keys.filter((key): key is string => typeof key === "string");
            }
            sidebarOrderRef.current = cleaned;
            setSidebarOrder(cleaned);
          }
        }
      } catch (error) {
        console.error("Could not load sidebar ordering:", error);
      }
      await mkdir(TRASH, { ...FS, recursive: true });
      await mkdir(TRASH_FOLDERS, { ...FS, recursive: true });

      const loadedNotes: Note[] = [];
      const loadedFolders: Folder[] = [];

      async function scan(current: string) {
        const entries = await readDir(folderPath(current), FS);

        for (const entry of entries) {
          if (entry.isDirectory) {
            const path = current
              ? `${current}/${entry.name}`
              : entry.name;

            loadedFolders.push({
              path,
              name: entry.name,
            });

            await scan(path);
          } else if (
            entry.isFile &&
            entry.name.endsWith(".md")
          ) {
            const id = entry.name.slice(0, -3);
            const raw = await readTextFile(
              `${folderPath(current)}/${entry.name}`,
              FS
            );
            const parsed = parseNote(raw, id);

            loadedNotes.push({
              id,
              title: parsed.title,
              content: parsed.content,
              folder: current,
            });
          }
        }
      }

      await scan("");

      const trashEntries = await readDir(TRASH, FS);
      const loadedTrash: TrashedNote[] = [];
      for (const entry of trashEntries) {
        if (!entry.isFile || !entry.name.endsWith(".json")) continue;
        try {
          const id = entry.name.slice(0, -5);
          if (!(await exists(trashNotePath(id), FS))) continue;
          const metadata = JSON.parse(await readTextFile(trashMetadataPath(id), FS));
          if (typeof metadata.folder !== "string" || typeof metadata.deletedAt !== "string") continue;
          const raw = await readTextFile(trashNotePath(id), FS);
          const parsed = parseNote(raw, id);
          loadedTrash.push({ id, title: parsed.title, content: parsed.content, folder: metadata.folder, deletedAt: metadata.deletedAt });
        } catch (error) {
          console.error("Unable to load trashed note:", entry.name, error);
        }
      }
      setTrashedNotes(loadedTrash);
      // Folder deletions are archived as whole directories, retaining their
      // hierarchy (including empty subfolders). Older individually trashed
      // notes above remain compatible.
      const loadedFolderTrash: TrashedFolder[] = [];
      for (const entry of await readDir(TRASH_FOLDERS, FS)) {
        if (!entry.isFile || !entry.name.endsWith(".json")) continue;
        try {
          const id = entry.name.slice(0, -5);
          if (!(await exists(trashedFolderPath(id), FS))) continue;
          const data = JSON.parse(await readTextFile(trashedFolderMetadataPath(id), FS));
          if (typeof data.path !== "string" || typeof data.deletedAt !== "string") continue;
          const contents = await scanTrashedFolder(id);
          loadedFolderTrash.push({ id, path: data.path, deletedAt: data.deletedAt, ...contents });
        } catch (error) { console.error("Unable to load trashed folder:", entry.name, error); }
      }
      setTrashedFolders(loadedFolderTrash);


      loadedNotes.sort((a, b) =>
        a.title.localeCompare(b.title)
      );
      loadedFolders.sort((a, b) =>
        a.path.localeCompare(b.path)
      );

      updateNotes(loadedNotes);
      setFolders(loadedFolders);
      setExpanded(new Set(loadedFolders.map((f) => f.path)));
      setSelectedId(loadedNotes[0]?.id ?? null);
      setStatus("All notes loaded");
    } catch (error) {
      setStatus(`Load failed: ${String(error)}`);
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    // Runtime filesystem scopes reset when Tauri restarts. Reauthorize the
    // previously chosen directory BEFORE loading or autosaving notes.
    async function initializeStorage() {
      try {
        if (selectedStorageRoot) {
          await invoke("allow_notes_directory", { path: selectedStorageRoot });
        }
        await initializeVault();
      } catch (error) {
        setStatus(`Could not access notes folder: ${String(error)}`);
        setLoaded(true);
      }
    }
    void initializeStorage();

    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;

    async function registerCloseHandler() {
      const stop = await appWindow.onCloseRequested(
        async (event) => {
          event.preventDefault();

          if (closingRef.current) return;
          closingRef.current = true;

          setStatus("Saving before closing...");

          try {
            pointerCleanupRef.current?.();

            if (movePromiseRef.current) {
              await movePromiseRef.current;
            }

            await flushAllNotes();
            await sidebarOrderQueueRef.current;
            await appWindow.destroy();
          } catch (error) {
            setStatus(`Close canceled: ${String(error)}`);
            closingRef.current = false;
          }
        }
      );

      if (disposed) stop();
      else unlisten = stop;
    }

    void registerCloseHandler().catch(console.error);

    return () => {
      disposed = true;
      unlisten?.();
      pointerCleanupRef.current?.();
    };
  }, []);

  // NOTE OPERATIONS

  async function createNote() {
    if (moving || closingRef.current) return;

    const note: Note = {
      id: crypto.randomUUID(),
      title: "Untitled Note",
      content: "",
      folder: activeFolder,
    };

    try {
      await writeTextFile(notePath(note), serializeNote(note), FS);
      updateNotes([...notesRef.current, note]);
      setSelectedId(note.id);
      setMainView("note");
      setStatus("Note created");
    } catch (error) {
      setStatus(`Create failed: ${String(error)}`);
    }
  }

  async function createFolder() {
    if (moving || closingRef.current) return;

    const name = newFolderName.trim();

    if (!validFolderName(name)) {
      setStatus("Invalid folder name");
      return;
    }

    const path = activeFolder
      ? `${activeFolder}/${name}`
      : name;

    try {
      if (await exists(folderPath(path), FS)) {
        setStatus("Folder already exists");
        return;
      }

      await mkdir(folderPath(path), FS);

      setFolders((previous) =>
        [...previous, { path, name }].sort((a, b) =>
          a.path.localeCompare(b.path)
        )
      );

      setExpanded((previous) => {
        const next = new Set(previous);
        if (activeFolder) next.add(activeFolder);
        next.add(path);
        return next;
      });

      setActiveFolder(path);
      setCreatingFolder(false);
      setNewFolderName("");
      setStatus("Folder created");
    } catch (error) {
      setStatus(`Folder creation failed: ${String(error)}`);
    }
  }

  // Folder operations are tracked like drag-and-drop moves, so the window
  // waits for them before closing. Notes always retain their UUID filenames.
  function runFolderOperation(operation: () => Promise<void>) {
    if (movePromiseRef.current || closingRef.current) return;
    setMoving(true);
    const task = operation()
      .catch((error) => setStatus(`Folder operation failed: ${String(error)}`))
      .finally(() => {
        movePromiseRef.current = null;
        setMoving(false);
      });
    movePromiseRef.current = task;
  }

  function startFolderRename(path: string) {
    if (moving || movePromiseRef.current || closingRef.current) return;
    setRenamingFolder(path);
    setFolderRenameValue(path.split("/").pop() ?? "");
  }

  function renameFolder(oldPath: string) {
    const newName = folderRenameValue.trim();
    if (!validFolderName(newName)) {
      setStatus("Invalid folder name");
      return;
    }
    const parent = parentFolder(oldPath);
    const newPath = parent ? `${parent}/${newName}` : newName;
    if (newPath === oldPath) {
      setRenamingFolder(null);
      return;
    }

    runFolderOperation(async () => {
      await flushAllNotes();
      if (await exists(folderPath(newPath), FS)) {
        throw new Error("A folder with that name already exists");
      }
      const base = await storageRootDir();
      await rename(
        await join(base, folderPath(oldPath)),
        await join(base, folderPath(newPath))
      );
      const relocate = (path: string) =>
        path === oldPath ? newPath :
        path.startsWith(`${oldPath}/`) ? newPath + path.slice(oldPath.length) : path;
      updateNotes(notesRef.current.map((note) => ({
        ...note, folder: relocate(note.folder),
      })));
      setFolders((previous) => previous.map((folder) => {
        const path = relocate(folder.path);
        return { path, name: path.split("/").pop() ?? path };
      }).sort((a, b) => a.path.localeCompare(b.path)));
      setExpanded((previous) => new Set([...previous].map(relocate)));
      setActiveFolder((previous) => relocate(previous));
      setRenamingFolder(null);
      setStatus("Folder renamed");
    });
  }

  // Scan an archived directory to show all its notes and nested folders.
  async function scanTrashedFolder(id: string) {
    const noteTitles: string[] = [];
    const nestedFolders: string[] = [];
    async function scan(relative: string) {
      const directory = relative ? `${trashedFolderPath(id)}/${relative}` : trashedFolderPath(id);
      for (const entry of await readDir(directory, FS)) {
        const child = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory) {
          nestedFolders.push(child);
          await scan(child);
        } else if (entry.isFile && entry.name.endsWith(".md")) {
          const raw = await readTextFile(`${directory}/${entry.name}`, FS);
          const parsed = parseNote(raw, entry.name.slice(0, -3));
          noteTitles.push(`${relative ? `${relative} / ` : ""}${parsed.title}`);
        }
      }
    }
    await scan("");
    return { noteTitles, nestedFolders };
  }

  function deleteFolder(path: string) {
    if (moving || movePromiseRef.current || closingRef.current) return;
    setFolderPendingDeletion(path);
  }

  function confirmDeleteFolder(path: string) {
    if (moving || movePromiseRef.current || closingRef.current) return;
    setFolderPendingDeletion(null);
    const affected = notesRef.current.filter(
      (note) => isWithinFolder(note.folder, path)
    );
    runFolderOperation(async () => {
      await flushAllNotes();
      const id = crypto.randomUUID();
      const metadata = { path, deletedAt: new Date().toISOString() };
      const base = await storageRootDir();
      // Write metadata first, then move the entire folder in one filesystem
      // rename. On failure the original folder remains in the vault.
      await writeTextFile(trashedFolderMetadataPath(id), JSON.stringify(metadata), FS);
      try {
        await rename(await join(base, folderPath(path)), await join(base, trashedFolderPath(id)));
      } catch (error) {
        await remove(trashedFolderMetadataPath(id), FS).catch(console.error);
        throw error;
      }
      for (const note of affected) {
        deletedRef.current.add(note.id);
        clearTimer(note.id);
        dirtyRef.current.delete(note.id);
        versionsRef.current.delete(note.id);
        queuesRef.current.delete(note.id);
      }
      updateNotes(notesRef.current.filter(
        (note) => !isWithinFolder(note.folder, path)
      ));
      setFolders((previous) => previous.filter(
        (folder) => !isWithinFolder(folder.path, path)
      ));
      setExpanded((previous) => new Set([...previous].filter(
        (folder) => !isWithinFolder(folder, path)
      )));
      setActiveFolder((previous) =>
        isWithinFolder(previous, path) ? parentFolder(path) : previous
      );
      if (affected.some((note) => note.id === selectedId)) {
        setSelectedId(notesRef.current[0]?.id ?? null);
      }
      setRenamingFolder(null);
      const contents = await scanTrashedFolder(id);
      setTrashedFolders((previous) => [...previous, { id, ...metadata, ...contents }]);
      setStatus("Folder moved to Trash");
    });
  }

  function restoreFolder(folder: TrashedFolder) {
    if (moving || movePromiseRef.current || closingRef.current) return;
    runFolderOperation(async () => {
      const target = folderPath(folder.path);
      if (await exists(target, FS)) {
        throw new Error(`Cannot restore: folder "${folder.path}" already exists`);
      }
      // Check UUID collisions before moving any files back.
      const restoredNotes: Note[] = [];
      const restoredFolders: Folder[] = [];
      async function scan(relative: string) {
        const dir = relative ? `${trashedFolderPath(folder.id)}/${relative}` : trashedFolderPath(folder.id);
        for (const entry of await readDir(dir, FS)) {
          const child = relative ? `${relative}/${entry.name}` : entry.name;
          if (entry.isDirectory) {
            const folderPathInVault = `${folder.path}/${child}`;
            restoredFolders.push({ path: folderPathInVault, name: entry.name });
            await scan(child);
          } else if (entry.isFile && entry.name.endsWith(".md")) {
            const id = entry.name.slice(0, -3);
            if (notesRef.current.some((n) => n.id === id)) {
              throw new Error(`Cannot restore: note ID ${id} already exists`);
            }
            const raw = await readTextFile(`${dir}/${entry.name}`, FS);
            const parsed = parseNote(raw, id);
            restoredNotes.push({ id, ...parsed, folder: relative ? `${folder.path}/${relative}` : folder.path });
          }
        }
      }
      await scan("");
      await mkdir(folderPath(parentFolder(folder.path)), { ...FS, recursive: true });
      const base = await storageRootDir();
      await rename(await join(base, trashedFolderPath(folder.id)), await join(base, target));
      await remove(trashedFolderMetadataPath(folder.id), FS).catch(console.error);
      restoredNotes.forEach((note) => deletedRef.current.delete(note.id));
      updateNotes([...notesRef.current, ...restoredNotes]);
      setTrashedFolders((previous) => previous.filter((f) => f.id !== folder.id));
      const ancestors = folder.path.split("/").filter(Boolean).map((_, index, parts) => parts.slice(0, index + 1).join("/"));
      setFolders((previous) => {
        const byPath = new Map(previous.map((f) => [f.path, f]));
        for (const path of ancestors) byPath.set(path, { path, name: path.split("/").pop() ?? path });
        for (const f of restoredFolders) byPath.set(f.path, f);
        return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
      });
      setExpanded((previous) => new Set([...previous, ...ancestors]));
      setActiveFolder(folder.path);
      setSelectedId(restoredNotes[0]?.id ?? selectedId);
      setMainView("note");
      setStatus("Entire folder restored");
    });
  }

  function permanentlyDeleteFolder(folder: TrashedFolder) {
    if (moving || movePromiseRef.current || closingRef.current) return;
    runFolderOperation(async () => {
      await remove(trashedFolderPath(folder.id), { ...FS, recursive: true });
      await remove(trashedFolderMetadataPath(folder.id), FS).catch(console.error);
      setTrashedFolders((previous) => previous.filter((f) => f.id !== folder.id));
      setStatus("Folder permanently deleted");
    });
  }

  function toggleFolder(path: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function changeNote(changes: Partial<Pick<Note, "title" | "content">>) {
    if (
      !selectedId ||
      moving ||
      closingRef.current
    ) return;

    updateNotes(
      notesRef.current.map((note) =>
        note.id === selectedId
          ? { ...note, ...changes }
          : note
      )
    );
    scheduleSave(selectedId);
  }

  function historyFor(id: string): EditorHistory {
    let history = editorHistoryRef.current.get(id);
    if (!history) {
      history = { undo: [], redo: [], lastTypeAt: 0, lastKind: null };
      editorHistoryRef.current.set(id, history);
    }
    return history;
  }

  function rememberEdit(id: string, snapshot: EditorSnapshot, kind: "typing" | "command") {
    const history = historyFor(id);
    const now = Date.now();
    const grouped = kind === "typing" && history.lastKind === "typing" && now - history.lastTypeAt < 700;
    if (!grouped) {
      history.undo.push(snapshot);
      if (history.undo.length > 150) history.undo.shift();
    }
    history.redo = [];
    history.lastKind = kind;
    history.lastTypeAt = now;
  }

  function restoreEditorSnapshot(id: string, direction: "undo" | "redo", editor: HTMLTextAreaElement) {
    const history = historyFor(id);
    const source = direction === "undo" ? history.undo : history.redo;
    const target = direction === "undo" ? history.redo : history.undo;
    const snapshot = source.pop();
    if (!snapshot) return;
    const note = notesRef.current.find((n) => n.id === id);
    if (!note) return;
    target.push({ content: note.content, start: editor.selectionStart, end: editor.selectionEnd });
    history.lastKind = null;
    changeNote({ content: snapshot.content });
    requestAnimationFrame(() => {
      if (markdownEditorRef.current === editor) {
        editor.focus();
        editor.setSelectionRange(snapshot.start, snapshot.end);
      }
    });
  }

  function handleMarkdownInput(event: React.ChangeEvent<HTMLTextAreaElement>) {
    if (!selectedId || moving || closingRef.current) return;
    const editor = event.currentTarget;
    const previous = notesRef.current.find((n) => n.id === selectedId);
    if (!previous || previous.content === editor.value) return;
    const oldPosition = Math.min(editor.selectionStart, previous.content.length);
    rememberEdit(selectedId, { content: previous.content, start: oldPosition, end: oldPosition }, "typing");
    changeNote({ content: editor.value });
  }

  // All Markdown commands operate on the textarea selection and use the
  // existing changeNote/autosave pipeline.
  
  function handleSplitScroll(
    event: React.UIEvent<HTMLDivElement>,
    source: "editor" | "preview"
  ) {
    if (!syncSplitScrolling || viewMode !== "split") return;

    const current = event.currentTarget;

    // Ignore scroll events caused by synchronization.
    const pending = syncedScrollRef.current;

    if (pending && pending.pane === source) {
      syncedScrollRef.current = null;
      return;
    }

    const otherPane: "editor" | "preview" =
      source === "editor" ? "preview" : "editor";

    const other = workspaceRef.current?.querySelector<HTMLElement>(
      otherPane === "editor"
        ? ".editor-photo-pane"
        : ".preview-photo-pane"
    );

    if (!other) return;

    const currentMax = Math.max(
      0,
      current.scrollHeight - current.clientHeight
    );

    const otherMax = Math.max(
      0,
      other.scrollHeight - other.clientHeight
    );

    const progress =
      currentMax > 0 ? current.scrollTop / currentMax : 0;

    const targetScroll = progress * otherMax;

    if (Math.abs(other.scrollTop - targetScroll) < 1) return;

    syncedScrollRef.current = {
      pane: otherPane,
      target: targetScroll,
    };

    other.scrollTop = targetScroll;
  }

  function handleMarkdownKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (!selectedId || moving || closingRef.current || event.nativeEvent.isComposing) return;
    const editor = event.currentTarget;
    const text = editor.value;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    const key = event.key.toLowerCase();
    const command = event.metaKey || event.ctrlKey;
    if (command && !event.altKey && key === "z") {
      event.preventDefault();
      restoreEditorSnapshot(selectedId, event.shiftKey ? "redo" : "undo", editor);
      return;
    }
    if (command && !event.altKey && key === "y") {
      event.preventDefault();
      restoreEditorSnapshot(selectedId, "redo", editor);
      return;
    }

    function apply(next: string, from: number, to: number) {
      if (next === text) return;
      rememberEdit(selectedId!, { content: text, start, end }, "command");
      changeNote({ content: next });
      requestAnimationFrame(() => {
        if (markdownEditorRef.current !== editor) return;
        editor.focus();
        editor.setSelectionRange(from, to);
      });
    }

    function wrap(before: string, after = before, placeholder = "text") {
      const selected = text.slice(start, end);
      const inner = selected || placeholder;
      apply(text.slice(0, start) + before + inner + after + text.slice(end),
        start + before.length, start + before.length + inner.length);
    }

    function prefixLines(prefix: string) {
      const lineStart = text.lastIndexOf("\n", start - 1) + 1;
      const lineEndIndex = text.indexOf("\n", end);
      const lineEnd = lineEndIndex === -1 ? text.length : lineEndIndex;
      const segment = text.slice(lineStart, lineEnd);
      const lines = segment.split("\n");
      const result = lines.map((line, index) => {
        if (prefix === "1. ") return `${index + 1}. ${line}`;
        return prefix + line;
      }).join("\n");
      apply(text.slice(0, lineStart) + result + text.slice(lineEnd),
        lineStart, lineStart + result.length);
    }

    if (command && !event.altKey) {
      if (!event.shiftKey && key === "b") {
        event.preventDefault(); wrap("**"); return;
      }
      if (!event.shiftKey && key === "i") {
        event.preventDefault(); wrap("*"); return;
      }
      if (!event.shiftKey && key === "e") {
        event.preventDefault(); wrap("`", "`", "code"); return;
      }
      if (event.shiftKey && key === "c") {
        event.preventDefault();
        const selected = text.slice(start, end);
        const inner = selected || "code";
        const before = "```\n";
        const after = "\n```";
        apply(text.slice(0, start) + before + inner + after + text.slice(end),
          start + before.length, start + before.length + inner.length);
        return;
      }
      if (event.shiftKey && key === "h") {
        event.preventDefault(); prefixLines("## "); return;
      }
      if (event.shiftKey && key === "7") {
        event.preventDefault(); prefixLines("1. "); return;
      }
      if (event.shiftKey && key === "8") {
        event.preventDefault(); prefixLines("- "); return;
      }
    }

    if (event.key === "Tab") {
      event.preventDefault();
      const lineStart = text.lastIndexOf("\n", start - 1) + 1;
      const selectionEnd = end > start && text[end - 1] === "\n" ? end - 1 : end;
      const spansLines = text.slice(start, selectionEnd).includes("\n");
      if (spansLines || event.shiftKey) {
        const lastLineEndIndex = text.indexOf("\n", selectionEnd);
        const lastLineEnd = lastLineEndIndex < 0 ? text.length : lastLineEndIndex;
        const lines = text.slice(lineStart, lastLineEnd).split("\n");
        let firstDelta = 0;
        let totalDelta = 0;
        const replaced = lines.map((line, index) => {
          const remove = event.shiftKey ? (line.match(/^(?: {1,2}|\t)/)?.[0].length ?? 0) : 0;
          const next = event.shiftKey ? line.slice(remove) : "  " + line;
          const delta = next.length - line.length;
          if (index === 0) firstDelta = delta;
          totalDelta += delta;
          return next;
        }).join("\n");
        apply(text.slice(0, lineStart) + replaced + text.slice(lastLineEnd),
          Math.max(lineStart, start + firstDelta), Math.max(lineStart, end + totalDelta));
      } else {
        apply(text.slice(0, start) + "  " + text.slice(end), start + 2, start + 2);
      }
      return;
    }

    if (event.key === "Enter" && !event.shiftKey && start === end) {
      const lineStart = text.lastIndexOf("\n", start - 1) + 1;
      const beforeCursor = text.slice(lineStart, start);
      const match = beforeCursor.match(/^(\s*)([-*+]|\d+[.)])(\s+)(.*)$/);
      if (!match) return;
      const [, indent, marker, spacing, body] = match;
      event.preventDefault();
      if (!body.trim()) {
        // Press Enter on an empty list item to exit the list.
        apply(text.slice(0, lineStart) + text.slice(start), lineStart, lineStart);
      } else {
        const nextMarker = /^\d+[.)]$/.test(marker)
          ? `${Number.parseInt(marker, 10) + 1}${marker.slice(-1)}`
          : marker;
        const continuation = `\n${indent}${nextMarker}${spacing}`;
        apply(text.slice(0, start) + continuation + text.slice(end),
          start + continuation.length, start + continuation.length);
      }
    }
  }

  async function selectNote(id: string) {
    if (moving) return;

    const previous = selectedId;
    setSelectedId(id);
    setMainView("note");

    if (previous && previous !== id) {
      try {
        await flushNote(previous);
      } catch (error) {
        setStatus(`Save failed: ${String(error)}`);
      }
    }
  }

  useEffect(() => {
    if (!noteActionsOpen) return;
    function closeActionMenus() {
      setNoteActionsOpen(false);
      setMoveToOpen(false);
      setColorMenuOpen(false);
      setSelectMenuOpen(false);
    }
    function dismiss(event: MouseEvent) {
      if (!noteActionsRef.current?.contains(event.target as Node)) closeActionMenus();
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") closeActionMenus();
    }
    document.addEventListener("mousedown", dismiss);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("mousedown", dismiss);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [noteActionsOpen]);

  // Move the selected folders as complete trees, then any selected notes that
  // are not already contained in one of those folders. Never trash a note twice.
  function moveSelectionToTrash() {
    if (moving || movePromiseRef.current || closingRef.current) return;
    const selectedFolders = [...bulkSelectedFolders].filter((path) =>
      folders.some((folder) => folder.path === path)
    );
    const topFolders = selectedFolders.filter((path) =>
      !selectedFolders.some((parent) => parent !== path && path.startsWith(`${parent}/`))
    );
    const selectedNotes = [...bulkSelectedIds].filter((id) => {
      const note = notesRef.current.find((item) => item.id === id);
      return note && !topFolders.some((path) => isWithinFolder(note.folder, path));
    });
    if (topFolders.length === 0 && selectedNotes.length === 0) return;

    setConfirmBulkTrash(false);
    runFolderOperation(async () => {
      await flushAllNotes();
      const base = await storageRootDir();
      const removedIds = new Set<string>();
      const removedFolderPaths: string[] = [];
      const trashedNotesBatch: TrashedNote[] = [];
      const trashedFoldersBatch: TrashedFolder[] = [];
      let failure: string | null = null;
      for (const path of topFolders) {
        try {
          const id = crypto.randomUUID();
          const metadata = { path, deletedAt: new Date().toISOString() };
          await writeTextFile(trashedFolderMetadataPath(id), JSON.stringify(metadata), FS);
          try {
            await rename(await join(base, folderPath(path)), await join(base, trashedFolderPath(id)));
          } catch (error) {
            await remove(trashedFolderMetadataPath(id), FS).catch(console.error);
            throw error;
          }
          removedFolderPaths.push(path);
          notesRef.current.forEach((note) => {
            if (isWithinFolder(note.folder, path)) removedIds.add(note.id);
          });
          const contents = await scanTrashedFolder(id).catch(() => ({ noteTitles: [], nestedFolders: [] }));
          trashedFoldersBatch.push({ id, ...metadata, ...contents });
        } catch (error) { failure = String(error); break; }
      }
      if (!failure) for (const id of selectedNotes) {
        const note = notesRef.current.find((item) => item.id === id);
        if (!note || removedIds.has(id)) continue;
        try {
          if (await exists(trashNotePath(id), FS) || await exists(trashMetadataPath(id), FS)) {
            throw new Error(`Trash already contains ${note.title || "Untitled Note"}`);
          }
          const metadata = { folder: note.folder, deletedAt: new Date().toISOString() };
          await writeTextFile(trashMetadataPath(id), JSON.stringify(metadata), FS);
          try {
            await rename(await join(base, notePath(note)), await join(base, trashNotePath(id)));
          } catch (error) {
            await remove(trashMetadataPath(id), FS).catch(console.error);
            throw error;
          }
          removedIds.add(id);
          trashedNotesBatch.push({ ...note, ...metadata });
        } catch (error) { failure = String(error); break; }
      }
      // Commit all successful filesystem moves even if a later item fails.
      for (const id of removedIds) {
        deletedRef.current.add(id);
        clearTimer(id);
        dirtyRef.current.delete(id);
        versionsRef.current.delete(id);
        queuesRef.current.delete(id);
      }
      if (removedIds.size) {
        updateNotes(notesRef.current.filter((note) => !removedIds.has(note.id)));
        setTrashedNotes((previous) => [...previous, ...trashedNotesBatch]);
      }
      if (removedFolderPaths.length) {
        const insideRemoved = (path: string) => removedFolderPaths.some((folder) => path === folder || path.startsWith(`${folder}/`));
        setFolders((previous) => previous.filter((folder) => !insideRemoved(folder.path)));
        setExpanded((previous) => new Set([...previous].filter((path) => !insideRemoved(path))));
        setActiveFolder((previous) => insideRemoved(previous) ? "" : previous);
        setTrashedFolders((previous) => [...previous, ...trashedFoldersBatch]);
      }
      if (selectedId && removedIds.has(selectedId)) {
        setSelectedId(notesRef.current.find((note) => !removedIds.has(note.id))?.id ?? null);
      }
      setBulkSelectedIds(new Set());
      setBulkSelectedFolders(new Set());
      setBulkSelecting(false);
      setStatus(failure
        ? `Moved ${removedIds.size} notes and ${removedFolderPaths.length} folders; stopped: ${failure}`
        : `Moved ${removedIds.size} notes and ${removedFolderPaths.length} folders to Trash`);
    });
  }

  function requestMoveToTrash() {
    if (moving || movePromiseRef.current || closingRef.current) return;
    if (bulkSelectedIds.size > 0 || bulkSelectedFolders.size > 0) {
      setConfirmBulkTrash(true);
    } else {
      void deleteNote();
    }
  }

  async function deleteNote() {
    if (!selectedId || moving || closingRef.current) return;
    const id = selectedId;
    const note = notesRef.current.find((n) => n.id === id);
    if (!note) return;

    setMoving(true);
    try {
      // Save first: deleting must never discard unsaved edits.
      await flushNote(id);
      const base = await storageRootDir();
      const metadata = { folder: note.folder, deletedAt: new Date().toISOString() };
      if (await exists(trashNotePath(id), FS) || await exists(trashMetadataPath(id), FS)) {
        throw new Error("A trash entry already uses this note ID");
      }
      await writeTextFile(trashMetadataPath(id), JSON.stringify(metadata), FS);
      try {
        await rename(await join(base, notePath(note)), await join(base, trashNotePath(id)));
      } catch (error) {
        await remove(trashMetadataPath(id), FS).catch(console.error);
        throw error;
      }

      deletedRef.current.add(id);
      clearTimer(id);
      dirtyRef.current.delete(id);
      versionsRef.current.delete(id);
      queuesRef.current.delete(id);
      updateNotes(notesRef.current.filter((n) => n.id !== id));
      setTrashedNotes((previous) => [...previous, { ...note, ...metadata }]);
      setSelectedId(notesRef.current[0]?.id ?? null);
      setStatus("Moved to Trash");
    } catch (error) {
      setStatus(`Move to Trash failed: ${String(error)}`);
    } finally {
      setMoving(false);
    }
  }

  async function restoreNote(note: TrashedNote) {
    if (moving || closingRef.current) return;
    setMoving(true);
    try {
      const target = notePath(note);
      if (notesRef.current.some((n) => n.id === note.id) || await exists(target, FS)) {
        throw new Error("A note with this ID already exists in the vault");
      }
      await mkdir(folderPath(note.folder), { ...FS, recursive: true });
      const base = await storageRootDir();
      await rename(await join(base, trashNotePath(note.id)), await join(base, target));
      // A metadata cleanup failure is non-fatal: the note is already restored.
      await remove(trashMetadataPath(note.id), FS).catch(console.error);
      const restored: Note = { id: note.id, title: note.title, content: note.content, folder: note.folder };
      deletedRef.current.delete(note.id);
      updateNotes([...notesRef.current, restored]);
      setTrashedNotes((previous) => previous.filter((n) => n.id !== note.id));
      const paths = note.folder.split("/").filter(Boolean);
      setFolders((previous) => {
        const byPath = new Map(previous.map((f) => [f.path, f]));
        paths.forEach((_, index) => {
          const path = paths.slice(0, index + 1).join("/");
          byPath.set(path, { path, name: paths[index] });
        });
        return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
      });
      setExpanded((previous) => new Set([...previous, ...paths.map((_, i) => paths.slice(0, i + 1).join("/"))]));
      setSelectedId(note.id);
      setActiveFolder(note.folder);
      setMainView("note");
      setStatus("Note restored");
    } catch (error) {
      setStatus(`Restore failed: ${String(error)}`);
    } finally {
      setMoving(false);
    }
  }

  async function permanentlyDeleteNote(note: TrashedNote) {
    if (moving || closingRef.current) return;
    setMoving(true);
    try {
      await remove(trashNotePath(note.id), FS);
      await remove(trashMetadataPath(note.id), FS).catch(console.error);
      setTrashedNotes((previous) => previous.filter((n) => n.id !== note.id));
      setStatus("Note permanently deleted");
    } catch (error) {
      setStatus(`Permanent deletion failed: ${String(error)}`);
    } finally {
      setMoving(false);
    }
  }

  async function emptyTrash() {
    if (moving || closingRef.current || (trashedNotes.length === 0 && trashedFolders.length === 0)) return;
    setMoving(true);
    let removedCount = 0;
    try {
      for (const note of trashedNotes) {
        await remove(trashNotePath(note.id), FS);
        await remove(trashMetadataPath(note.id), FS).catch(console.error);
        setTrashedNotes((previous) => previous.filter((n) => n.id !== note.id));
        removedCount++;
      }
      for (const folder of trashedFolders) {
        await remove(trashedFolderPath(folder.id), { ...FS, recursive: true });
        await remove(trashedFolderMetadataPath(folder.id), FS).catch(console.error);
        setTrashedFolders((previous) => previous.filter((f) => f.id !== folder.id));
      }
      setStatus(`Emptied Trash`);
    } catch (error) {
      setStatus(`Empty Trash stopped after ${removedCount} notes: ${String(error)}`);
    } finally {
      setMoving(false);
    }
  }

  function confirmTrashPermanentDeletion() {
    const pending = trashPendingDeletion;
    if (!pending || moving || closingRef.current) return;
    setTrashPendingDeletion(null);
    if (pending.type === "all") {
      void emptyTrash();
    } else if (pending.type === "folder") {
      const folder = trashedFolders.find((item) => item.id === pending.id);
      if (folder) permanentlyDeleteFolder(folder);
    } else {
      const note = trashedNotes.find((item) => item.id === pending.id);
      if (note) void permanentlyDeleteNote(note);
    }
  }

  // MOVE FILES AND FOLDERS

  function canDrop(item: DragItem, destination: string) {
    if (item.type === "note") {
      const note = notesRef.current.find(
        (n) => n.id === item.id
      );
      return !!note && note.folder !== destination;
    }

    return (
      item.path !== destination &&
      !destination.startsWith(`${item.path}/`) &&
      parentFolder(item.path) !== destination
    );
  }

  async function moveItem(
    item: DragItem,
    destination: string
  ) {
    if (!canDrop(item, destination)) return;

    await flushAllNotes();

    if (item.type === "note") {
      const note = notesRef.current.find(
        (n) => n.id === item.id
      );
      if (!note) return;

      const updated = { ...note, folder: destination };

      if (await exists(notePath(updated), FS)) {
        throw new Error(
          "A note with this filename already exists"
        );
      }

      const base = await storageRootDir();
      await rename(
        await join(base, notePath(note)),
        await join(base, notePath(updated))
      );

      updateNotes(
        notesRef.current.map((n) =>
          n.id === note.id ? updated : n
        )
      );
    } else {
      const oldPath = item.path;
      const name = oldPath.split("/").pop();
      if (!name) return;

      const newPath = destination
        ? `${destination}/${name}`
        : name;

      if (await exists(folderPath(newPath), FS)) {
        throw new Error(
          "A folder with that name already exists"
        );
      }

      const base = await storageRootDir();
      await rename(
        await join(base, folderPath(oldPath)),
        await join(base, folderPath(newPath))
      );

      function relocate(path: string) {
        if (path === oldPath) return newPath;
        if (path.startsWith(`${oldPath}/`)) {
          return newPath + path.slice(oldPath.length);
        }
        return path;
      }

      updateNotes(
        notesRef.current.map((note) => ({
          ...note,
          folder: relocate(note.folder),
        }))
      );

      setFolders((previous) =>
        previous.map((folder) => {
          const path = relocate(folder.path);
          return {
            path,
            name: path.split("/").pop() ?? path,
          };
        })
      );

      setExpanded((previous) => {
        const next = new Set<string>();

        for (const path of previous) {
          next.add(relocate(path));
        }

        next.add(newPath);
        return next;
      });

      setActiveFolder((previous) => relocate(previous));
    }

    if (destination) {
      setExpanded((previous) => {
        const next = new Set(previous);
        next.add(destination);
        return next;
      });
    }
  }

  function performMove(
    item: DragItem,
    destination: string,
    afterMove?: () => void
  ) {
    if (
      !canDrop(item, destination) ||
      movePromiseRef.current ||
      closingRef.current
    ) return;

    setMoving(true);
    setStatus("Moving...");

    const operation = moveItem(item, destination)
      .then(() => {
        afterMove?.();
        setStatus("Moved successfully");
      })
      .catch((error) => {
        console.error("Move failed:", error);
        setStatus(`Move failed: ${String(error)}`);
      })
      .finally(() => {
        movePromiseRef.current = null;
        setMoving(false);
      });

    movePromiseRef.current = operation;
  }

  function moveSelectedNoteTo(destination: string) {
    if (!selectedId || moving || movePromiseRef.current || closingRef.current) return;
    const item: DragItem = { type: "note", id: selectedId };
    if (!canDrop(item, destination)) return;
    setNoteActionsOpen(false);
    setMoveToOpen(false);
    appendToFolder(item, destination);
  }

  function renderMoveToFolders(parent: string, depth = 0): React.ReactNode {
    return folders
      .filter((folder) => parentFolder(folder.path) === parent)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((folder) => {
        const hasChildren = folders.some((child) => parentFolder(child.path) === folder.path);
        const isExpanded = moveToExpanded.has(folder.path);
        const current = selectedNote?.folder === folder.path;
        return (
          <React.Fragment key={folder.path}>
            <div className="move-to-folder-row" style={{ paddingLeft: `${8 + depth * 15}px` }}>
              <button type="button" className="move-to-expand" disabled={!hasChildren}
                aria-label={`${isExpanded ? "Collapse" : "Expand"} ${folder.name}`}
                onClick={() => setMoveToExpanded((previous) => {
                  const next = new Set(previous);
                  if (next.has(folder.path)) next.delete(folder.path); else next.add(folder.path);
                  return next;
                })}>{hasChildren ? (isExpanded ? "▾" : "▸") : " "}</button>
              <button type="button" className="move-to-folder-choice"
                disabled={current || moving} title={folder.path}
                onClick={() => moveSelectedNoteTo(folder.path)}>
                <span>▱</span><span className="move-to-folder-label">{folder.name}</span>
                {current && <span className="move-to-current">✓</span>}
              </button>
            </div>
            {hasChildren && isExpanded && renderMoveToFolders(folder.path, depth + 1)}
          </React.Fragment>
        );
      });
  }

  // POINTER DRAG AND DROP

  function beginPointerDrag(
    event: ReactPointerEvent<HTMLElement>,
    item: DragItem
  ) {
    if (
      event.button !== 0 ||
      movePromiseRef.current ||
      closingRef.current
    ) return;

    if (
      (event.target as HTMLElement).closest(
        "button, input, form"
      )
    ) return;

    pointerCleanupRef.current?.();

    const startX = event.clientX;
    const startY = event.clientY;
    const pointerId = event.pointerId;

    let started = false;

    function destinationAt(
      x: number,
      y: number
    ): string | null {
      const element = document.elementFromPoint(x, y);
      // A folder's expanded content area (and the blank root list)
      // is also a drop target, not just the folder heading.
      const row = element?.closest<HTMLElement>(
        "[data-drop-folder]"
      );

      if (!row) return null;

      const destination = row.dataset.dropFolder;

      if (
        destination === undefined ||
        !canDrop(item, destination)
      ) return null;

      return destination;
    }

    function reorderAt(x: number, y: number) {
      const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-sort-key]");
      if (!row) return null;
      const key = row.dataset.sortKey;
      if (!key || key === sidebarKey(item)) return null;
      const target: DragItem = key.startsWith("n:")
        ? { type: "note", id: key.slice(2) }
        : { type: "folder", path: key.slice(2) };
      const targetParent = itemParent(target);
      if (targetParent === undefined) return null;
      if (item.type === "folder" &&
          (targetParent === item.path || targetParent.startsWith(`${item.path}/`))) return null;
      const rect = row.getBoundingClientRect();
      const fraction = (y - rect.top) / rect.height;
      // Folder heading center = move inside; its edges = place alongside it.
      if (target.type === "folder" && fraction >= .28 && fraction <= .72) return null;
      return { target, side: fraction < .5 ? "before" as const : "after" as const };
    }

    function onMove(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;

      if (
        !started &&
        Math.hypot(
          e.clientX - startX,
          e.clientY - startY
        ) < 6
      ) return;

      if (!started) {
        started = true;
        document.body.classList.add(
          "notes-pointer-dragging"
        );
        setStatus(
          `Dragging ${item.type} — drop on a folder, its contents, or the root list`
        );
      }

      const insertion = reorderAt(e.clientX, e.clientY);
      setReorderTarget(insertion ? { key: sidebarKey(insertion.target), side: insertion.side } : null);
      setDropTarget(insertion ? null : destinationAt(e.clientX, e.clientY));
    }

    function cleanup() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener(
        "pointercancel",
        onCancel
      );

      document.body.classList.remove(
        "notes-pointer-dragging"
      );

      setDropTarget(null);
      setReorderTarget(null);
      pointerCleanupRef.current = null;
    }

    function onUp(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;

      if (started) {
        suppressClickRef.current = true;

        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);

        const insertion = reorderAt(e.clientX, e.clientY);
        const destination = insertion ? null : destinationAt(e.clientX, e.clientY);

        cleanup();

        if (insertion) {
          insertAt(item, insertion.target, insertion.side);
        } else if (destination !== null) {
          appendToFolder(item, destination);
        } else {
          setStatus(
            "Drop canceled — release over a different folder"
          );
        }
      } else {
        cleanup();
      }
    }

    function onCancel(e: PointerEvent) {
      if (e.pointerId === pointerId) cleanup();
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener(
      "pointercancel",
      onCancel
    );

    pointerCleanupRef.current = cleanup;
  }

  // SIDEBAR

  function renderFolderContents(
    current: string,
    depth: number
  ) {
    const children = siblingItems(current);
    return (
      <>
        {children.map((child) => {
          if (child.type === "note") {
            // The toggle controls only the root-level All Notes listing.
            // Notes inside folders remain visible whenever their folders are expanded.
            if (!showAllNotesNav && current === "" && !bulkSelecting) return null;
            const note = notes.find((n) => n.id === child.id);
            if (!note) return null;
            return (
              <div
                key={note.id}
                data-sort-key={`n:${note.id}`}
                className={`note-item ${bulkSelecting && bulkSelectedIds.has(note.id) ? "bulk-sidebar-selected" : ""} ${!bulkSelecting && selectedId === note.id ? "active" : ""} ${reorderTarget?.key === `n:${note.id}` ? `sort-${reorderTarget.side}` : ""}`}
                style={{ marginLeft: `${depth * 16}px` }}
                onPointerDown={(event) => { if (!bulkSelecting) { focusedSidebarItemRef.current = { type: "note", id: note.id }; beginPointerDrag(event, { type: "note", id: note.id }); } }}
                onClick={() => {
                  if (moving || suppressClickRef.current) return;
                  if (bulkSelecting) {
                    setBulkSelectedIds((previous) => {
                      const next = new Set(previous);
                      if (next.has(note.id)) next.delete(note.id);
                      else next.add(note.id);
                      return next;
                    });
                    return;
                  }
                  setActiveFolder(note.folder);
                  void selectNote(note.id);
                }}
              >
                {bulkSelecting && <span className="sidebar-bulk-checkbox" aria-hidden="true">{bulkSelectedIds.has(note.id) ? "☑" : "☐"}</span>}
                <div className="note-title">{note.title}</div>
                <div className="note-id">{note.id}</div>
              </div>
            );
          }
          const folder = folders.find((f) => f.path === child.path);
          if (!folder) return null;
          const isExpanded = expanded.has(folder.path);

          return (
            <div key={folder.path}>
              <div
                className={[
                  "folder-item",
                  reorderTarget?.key === `f:${folder.path}` ? `sort-${reorderTarget.side}` : "",
                   bulkSelecting && bulkSelectedFolders.has(folder.path) ? "bulk-sidebar-selected" : "",
                  mainView !== "all" && activeFolder === folder.path
                    ? "folder-active"
                    : "",
                  dropTarget === folder.path
                    ? "drop-target"
                    : "",
                ].join(" ")}
                style={{
                  paddingLeft: `${12 + depth * 16}px`,
                }}
                data-drop-folder={folder.path}
                data-sort-key={`f:${folder.path}`}
                onPointerDown={(event) => {
                  if (!bulkSelecting) { focusedSidebarItemRef.current = { type: "folder", path: folder.path }; beginPointerDrag(event, { type: "folder", path: folder.path }); }
                }}
              >
                {bulkSelecting && <span className="sidebar-bulk-checkbox" role="checkbox" aria-checked={bulkSelectedFolders.has(folder.path)} aria-label={`Select folder ${folder.name}`} onClick={(event) => { event.stopPropagation(); setBulkSelectedFolders((previous) => { const next = new Set(previous); if (next.has(folder.path)) next.delete(folder.path); else next.add(folder.path); return next; }); }}>{bulkSelectedFolders.has(folder.path) ? "☑" : "☐"}</span>}
                <button
                  className="folder-toggle"
                  onClick={() => toggleFolder(folder.path)}
                  aria-label={
                    isExpanded
                      ? "Collapse folder"
                      : "Expand folder"
                  }
                >
                  {isExpanded ? "▾" : "▸"}
                </button>

                {renamingFolder === folder.path ? (
                  <form
                    className="folder-rename-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      renameFolder(folder.path);
                    }}
                  >
                    <input
                      autoFocus
                      aria-label={`Rename ${folder.name}`}
                      value={folderRenameValue}
                      onChange={(event) => setFolderRenameValue(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setRenamingFolder(null);
                      }}
                    />
                    <button type="submit" disabled={moving} title="Save name">✓</button>
                    <button type="button" onClick={() => setRenamingFolder(null)} title="Cancel">×</button>
                  </form>
                ) : (
                  <>
                    <span
                      className="folder-name"
                      onClick={() => {
                        if (suppressClickRef.current) return;
                        setActiveFolder(folder.path);
                        setMainView("note");
                        setExpanded((previous) => new Set(previous).add(folder.path));
                      }}
                    >
                      <svg className="sidebar-folder-outline" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg> {folder.name}
                    </span>
                    <button
                      type="button"
                      className="folder-action"
                      title={`Rename ${folder.name}`}
                      aria-label={`Rename ${folder.name}`}
                      disabled={moving}
                      onClick={() => startFolderRename(folder.path)}
                    >✎</button>
                    <button
                      type="button"
                      className="folder-action folder-action-delete"
                      title={`Delete ${folder.name}`}
                      aria-label={`Delete ${folder.name}`}
                      disabled={moving}
                      onClick={() => deleteFolder(folder.path)}
                    >×</button>
                  </>
                )}
              </div>

              {isExpanded && (
                <div
                  className={`folder-contents-drop-zone ${dropTarget === folder.path ? "contents-drop-target" : ""}`}
                  data-drop-folder={folder.path}
                >
                  {renderFolderContents(folder.path, depth + 1)}
                  <div className="folder-drop-end" data-drop-folder={folder.path} aria-hidden="true" />
                </div>
              )}
            </div>
          );
        })}


      </>
    );
  }

  // Quick switcher searches active notes only (never Trash).
  const quickTerms = quickQuery.trim().toLocaleLowerCase().split(/\\s+/).filter(Boolean);
  const quickResults = notes
    .filter((note) => {
      const searchable = searchableNoteText(note);
      return quickTerms.every((term) => searchable.includes(term));
    })
    .sort((a, b) => {
      const score = (note: Note) => {
        const title = note.title.toLocaleLowerCase();
        const folder = note.folder.toLocaleLowerCase();
        const query = quickQuery.trim().toLocaleLowerCase();
        if (!query) return 3;
        if (title === query) return 0;
        if (title.startsWith(query)) return 1;
        if (title.includes(query) || folder.includes(query)) return 2;
        return 3;
      };
      return score(a) - score(b) || a.title.localeCompare(b.title);
    })
    .slice(0, 30);

  function openQuickSwitcher() {
    if (closingRef.current || moving || folderPendingDeletion !== null) return;
    setQuickQuery("");
    setQuickIndex(0);
    setQuickSwitcherOpen(true);
  }

  function openQuickNote(note: Note) {
    if (moving || closingRef.current) return;
    setQuickSwitcherOpen(false);
    setActiveFolder(note.folder);
    setExpanded((previous) => {
      const next = new Set(previous);
      let path = note.folder;
      while (path) {
        next.add(path);
        path = parentFolder(path);
      }
      return next;
    });
    void selectNote(note.id);
  }

  // Cmd/Ctrl+C copies the selected sidebar note or folder. Cmd/Ctrl+V creates
  // independent copies in the currently active folder, including nested trees.
  // Never intercept clipboard shortcuts inside editors, inputs, or dialogs.
  useEffect(() => {
    const editable = (target: EventTarget | null) => {
      const el = target instanceof Element ? target : null;
      return !!el?.closest('input, textarea, [contenteditable="true"], [role="textbox"], [role="dialog"], [role="alertdialog"]');
    };
    async function onClipboardShortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || editable(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === "c") {
        const item = focusedSidebarItemRef.current;
        if (!item || (item.type === "note" ? !notesRef.current.some(n => n.id === item.id) : !folders.some(f => f.path === item.path))) return;
        copiedItemRef.current = { ...item };
        event.preventDefault();
        setStatus(item.type === "note" ? "Note copied — select a destination folder and paste" : "Folder copied — select a destination folder and paste");
      } else if (key === "v" && copiedItemRef.current) {
        event.preventDefault();
        if (moving || closingRef.current || movePromiseRef.current) return;
        const item = copiedItemRef.current;
        // Clicking a folder makes it active. When copying that same folder,
        // paste beside it (into its parent) instead of nesting it inside itself.
        // A different explicitly selected folder remains the paste destination.
        const destination = item.type === "folder" && activeFolder === item.path
          ? parentFolder(item.path)
          : activeFolder;
        try {
          await flushAllNotes();
          if (item.type === "note") {
            const source = notesRef.current.find(n => n.id === item.id);
            if (!source) { setStatus("Original note no longer exists"); return; }
            const copy: Note = { ...source, id: crypto.randomUUID(), folder: destination };
            await writeTextFile(notePath(copy), serializeNote(copy), FS);
            updateNotes([...notesRef.current, copy]);
            setSelectedId(copy.id);
            focusedSidebarItemRef.current = { type: "note", id: copy.id };
            setStatus("Note pasted");
          } else {
            const original = item.path;
            if (!folders.some(f => f.path === original)) { setStatus("Original folder no longer exists"); return; }
            const basename = original.split("/").pop()!;
            let candidate = destination ? `${destination}/${basename}` : basename;
            let index = 1;
            while (await exists(folderPath(candidate), FS)) {
              candidate = destination ? `${destination}/${basename} copy${index > 1 ? ` ${index}` : ""}` : `${basename} copy${index > 1 ? ` ${index}` : ""}`;
              index++;
            }
            const sourceFolders = folders.filter(f => isWithinFolder(f.path, original)).sort((a,b) => a.path.length - b.path.length);
            const sourceNotes = notesRef.current.filter(n => isWithinFolder(n.folder, original));
            const copiedFolders: Folder[] = [];
            const copiedNotes: Note[] = [];
            for (const folder of sourceFolders) {
              const path = candidate + folder.path.slice(original.length);
              await mkdir(folderPath(path), { ...FS, recursive: true });
              copiedFolders.push({ path, name: path.split("/").pop()! });
            }
            for (const note of sourceNotes) {
              const copy: Note = { ...note, id: crypto.randomUUID(), folder: candidate + note.folder.slice(original.length) };
              await writeTextFile(notePath(copy), serializeNote(copy), FS);
              copiedNotes.push(copy);
            }
            setFolders(previous => [...previous, ...copiedFolders].sort((a,b) => a.path.localeCompare(b.path)));
            updateNotes([...notesRef.current, ...copiedNotes]);
            setExpanded(previous => new Set([...previous, destination, candidate]));
            setActiveFolder(candidate);
            focusedSidebarItemRef.current = { type: "folder", path: candidate };
            setStatus(`Folder pasted (${copiedNotes.length} notes)`);
          }
        } catch (error) {
          setStatus(`Paste failed: ${String(error)}`);
        }
      }
    }
    window.addEventListener("keydown", onClipboardShortcut);
    return () => window.removeEventListener("keydown", onClipboardShortcut);
  }, [folders, activeFolder, moving]);

  useEffect(() => {
    function onShortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (quickSwitcherOpen) setQuickSwitcherOpen(false);
        else openQuickSwitcher();
      } else if (event.key === "Escape" && quickSwitcherOpen) {
        event.preventDefault();
        setQuickSwitcherOpen(false);
      }
    }
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [quickSwitcherOpen, moving, folderPendingDeletion]);

  useEffect(() => {
    if (quickSwitcherOpen) quickInputRef.current?.focus();
  }, [quickSwitcherOpen]);

  // Keep keyboard-selected search results visible inside the scrollable list.
  useEffect(() => {
    if (!quickSwitcherOpen) return;
    const list = quickResultsRef.current;
    const selected = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !selected) return;

    const listBounds = list.getBoundingClientRect();
    const selectedBounds = selected.getBoundingClientRect();
    if (selectedBounds.bottom > listBounds.bottom) {
      list.scrollTop += selectedBounds.bottom - listBounds.bottom;
    } else if (selectedBounds.top < listBounds.top) {
      list.scrollTop -= listBounds.top - selectedBounds.top;
    }
  }, [quickSwitcherOpen, quickIndex, quickQuery]);

  const selectedNote = notes.find(
    (note) => note.id === selectedId
  );

  // Textareas normally own their scrolling, which makes sibling photo overlays
  // lag. Expand the textarea to its content height and scroll the common pane.
  useEffect(() => {
    const editor = markdownEditorRef.current;
    if (!editor) return;
    const adjustHeight = () => {
      editor.style.height = "0px";
      editor.style.height = `${Math.max(editor.scrollHeight, editor.parentElement?.clientHeight ?? 0)}px`;
    };
    adjustHeight();
    const observer = new ResizeObserver(adjustHeight);
    if (editor.parentElement) observer.observe(editor.parentElement);
    return () => observer.disconnect();
  }, [selectedNote?.id, selectedNote?.content, viewMode, splitWidth]);


  const searchQuery = allNotesSearch.trim().toLocaleLowerCase();
  const visibleNotes = notes
    .filter((note) =>
      !searchQuery ||
      searchableNoteText(note).includes(searchQuery)
    )
    .sort((a, b) =>
      allNotesSort === "folder"
        ? a.folder.localeCompare(b.folder) || a.title.localeCompare(b.title)
        : a.title.localeCompare(b.title) || a.folder.localeCompare(b.folder)
    );

  if (!loaded) {
    return (
      <div className="loading">
        Loading notes...
      </div>
    );
  }

  return (
    <>

    <div className={`app ${lightAppearance ? "notes-light-theme" : ""} ${editorIsCustomized ? "editor-customized" : ""} ${editorIsCustomized && editorSize.width === null ? "editor-freeze-auto-width" : ""}`} style={{ "--notes-editor-left": `${editorSize.left}px`, "--notes-editor-sidebar-shift": editorIsCustomized ? `${editorAnchorSidebarWidth - sidebarWidth}px` : "0px", "--notes-editor-top": `${editorSize.top}px`, "--notes-editor-width": editorSize.width === null ? "100%" : `${editorSize.width}px`, "--notes-editor-height": editorSize.height === null ? "auto" : `${editorSize.height}px`, "--notes-sidebar-width": `${sidebarWidth}px`, "--notes-split-width": `${splitWidth}%`, "--notes-app-color": uiColors.app, "--notes-menu-color": uiColors.menu, "--notes-line-color": uiColors.line, "--notes-text-color": uiColors.text, "--notes-line-thickness": `${lineThickness}px` } as React.CSSProperties}>
      <aside className="sidebar">
        <div className="sidebar-heading-row">
          <h2>My Notes</h2>
        </div>

        <button
          onClick={() => void createNote()}
          disabled={moving}
        >
          + New Note
        </button>

        <button
          className="new-folder-button"
          onClick={() => setCreatingFolder(true)}
          disabled={moving}
        >
          + New Folder
        </button>

        {creatingFolder && (
          <form
            className="folder-create-form"
            onSubmit={(event) => {
              event.preventDefault();
              void createFolder();
            }}
          >
            <input
              autoFocus
              className="folder-create-input"
              value={newFolderName}
              onChange={(event) =>
                setNewFolderName(event.target.value)
              }
              placeholder="Folder name..."
            />

            <div className="folder-create-actions">
              <button type="submit" disabled={moving}>
                Create
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingFolder(false);
                  setNewFolderName("");
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {showAllNotesNav && (
        <div
          className={[
            "root-folder",
            mainView === "all" ? "folder-active" : "",
            dropTarget === "" ? "drop-target" : "",
          ].join(" ")}
          data-drop-folder=""
          onClick={() => {
            if (!suppressClickRef.current) {
              setActiveFolder("");
              setMainView("all");
            }
          }}
        >
          <span>⌂</span> All Notes
        </div>
        )}

        <div className={`trash-nav graph-nav ${mainView === "graph" ? "folder-active" : ""}`}
          role="button" tabIndex={0} onClick={() => { if (!moving) setMainView("graph"); }}
          onKeyDown={(event) => { if ((event.key === "Enter" || event.key === " ") && !moving) { event.preventDefault(); setMainView("graph"); } }}>
          <span>◉</span> Graph View
        </div>

        <div
          className={`trash-nav ${mainView === "trash" ? "folder-active" : ""}`}
          onClick={() => { if (!moving) setMainView("trash"); }}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => { if ((event.key === "Enter" || event.key === " ") && !moving) { event.preventDefault(); setMainView("trash"); } }}
        >
          <span>▤</span> Trash <span className="trash-count">{trashedNotes.length + trashedFolders.length}</span>
        </div>


        <div
          className={`note-list ${dropTarget === "" ? "root-list-drop-target" : ""}`}
          data-drop-folder=""
        >
          {renderFolderContents("", 0)}
          <div className="folder-drop-end root-drop-end" data-drop-folder="" aria-hidden="true" />
        </div>
      </aside>
      <div className="resize-handle sidebar-resize-handle" role="separator" aria-label="Resize sidebar" aria-orientation="vertical" tabIndex={0}
        onPointerDown={(event) => startResize(event, "sidebar")}
        onPointerMove={updateResize} onPointerUp={finishResize} onPointerCancel={finishResize}
        onDoubleClick={() => setSidebarWidth(250)}
        onKeyDown={(event) => { if (event.key === "ArrowLeft") setSidebarWidth((v) => Math.max(170, v - 15)); if (event.key === "ArrowRight") setSidebarWidth((v) => Math.min(700, v + 15)); }}
      />

      <main className="editor">
        {mainView === "graph" ? (
          <GraphView notes={notes} folders={folders} selectedId={selectedId} onOpenNote={(id) => void selectNote(id)} />
        ) : mainView === "trash" ? (
          <section className="all-notes-view">
            <div className="all-notes-heading">
              <div><h1>Trash</h1><p>Restore deleted notes or remove them permanently.</p></div>
              <div className="trash-heading-controls">
                <button type="button" className="trash-empty-button trash-preview-toggle" aria-pressed={trashPreviewVisible} onClick={() => setTrashPreviewVisible((visible) => !visible)}>{trashPreviewVisible ? "Hide Preview" : "Show Preview"}</button>
                <button className="trash-empty-button" disabled={moving || (trashedNotes.length === 0 && trashedFolders.length === 0)} onClick={() => setTrashPendingDeletion({ type: "all", label: "everything in Trash" })}>Empty Trash</button>
              </div>
            </div>
            <div className={`trash-browser ${trashPreviewVisible ? "" : "trash-browser-full"}`}>
            <div className="all-notes-results trash-browser-list">
              {[...trashedFolders].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)).map((folder) => (
                <div className={`trash-result trash-folder-result ${trashPreview?.type === "folder" && trashPreview.id === folder.id ? "trash-preview-selected" : ""}`} key={folder.id} onClick={(event) => {
                  if ((event.target as HTMLElement).closest("button")) return;
                  setTrashPreview({ type: "folder", id: folder.id });
                  setTrashPreviewVisible(true);
                }}>
                  <div className="trash-result-details">
                    <button type="button" className="trash-preview-trigger" onClick={() => { setTrashPreview({ type: "folder", id: folder.id }); setTrashPreviewVisible(true); }} aria-label={`Preview folder ${folder.path}`}><strong><svg className="sidebar-folder-outline" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg> {folder.path.split("/").pop()}</strong></button>
                    <span>Original location: {folder.path}</span>
                    <span>{folder.noteTitles.length} notes · {folder.nestedFolders.length} subfolders · Deleted: {new Date(folder.deletedAt).toLocaleString()}</span>
                    <button className="trash-folder-toggle" type="button" onClick={() => setExpandedTrashFolders((previous) => {
                      const next = new Set(previous);
                      if (next.has(folder.id)) next.delete(folder.id); else next.add(folder.id);
                      return next;
                    })}>{expandedTrashFolders.has(folder.id) ? "▾ Hide contents" : "▸ Show contents"}</button>
                    {expandedTrashFolders.has(folder.id) && (
                      <div className="trash-folder-contents">
                        {folder.nestedFolders.map((path) => <span key={`folder-${path}`}><svg className="sidebar-folder-outline" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg> {path}</span>)}
                        {folder.noteTitles.map((title, i) => <span key={`note-${i}`}>▤ {title}</span>)}
                        {folder.noteTitles.length === 0 && folder.nestedFolders.length === 0 && <span>Empty folder</span>}
                      </div>
                    )}
                  </div>
                  <div className="trash-actions">
                    <button disabled={moving} onClick={() => restoreFolder(folder)}>Restore Folder</button>
                    <button className="trash-delete-button" disabled={moving} onClick={() => setTrashPendingDeletion({ type: "folder", id: folder.id, label: folder.path })}>Delete Permanently</button>
                  </div>
                </div>
              ))}
              {[...trashedNotes].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)).map((note) => (
                <div className={`trash-result ${trashPreview?.type === "note" && trashPreview.id === note.id ? "trash-preview-selected" : ""}`} key={note.id} onClick={(event) => {
                  if ((event.target as HTMLElement).closest("button")) return;
                  setTrashPreview({ type: "note", id: note.id });
                  setTrashPreviewVisible(true);
                }}>
                  <div className="trash-result-details">
                    <button type="button" className="trash-preview-trigger" onClick={() => { setTrashPreview({ type: "note", id: note.id }); setTrashPreviewVisible(true); }} aria-label={`Preview ${note.title || "Untitled Note"}`}><strong>{note.title || "Untitled Note"}</strong></button>
                    <span>Original folder: {note.folder || "All Notes"}</span>
                    <span>Deleted: {new Date(note.deletedAt).toLocaleString()}</span>
                  </div>
                  <div className="trash-actions">
                    <button disabled={moving} onClick={() => void restoreNote(note)}>Restore</button>
                    <button className="trash-delete-button" disabled={moving} onClick={() => setTrashPendingDeletion({ type: "note", id: note.id, label: note.title || "Untitled Note" })}>Delete Permanently</button>
                  </div>
                </div>
              ))}
              {trashedNotes.length === 0 && trashedFolders.length === 0 && <p className="all-notes-empty">Trash is empty.</p>}
            </div>
            {trashPreviewVisible && <aside className="trash-preview-pane" aria-label="Trash preview">
              {trashPreview?.type === "note" && trashedNotes.some((note) => note.id === trashPreview.id) ? (() => {
                const note = trashedNotes.find((item) => item.id === trashPreview.id)!;
                return <>
                  <div className="trash-preview-heading"><span>READ-ONLY PREVIEW</span><button type="button" onClick={() => setTrashPreview(null)} aria-label="Close preview">×</button></div>
                  <h2>{note.title || "Untitled Note"}</h2>
                  <p className="trash-preview-meta">Original folder: {note.folder || "All Notes"} · Deleted {new Date(note.deletedAt).toLocaleString()}</p>
                  <div className="markdown-preview trash-preview-markdown"><ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]}>{note.content}</ReactMarkdown></div>
                  <div className="trash-preview-actions"><button disabled={moving} onClick={() => { setTrashPreview(null); void restoreNote(note); }}>Restore</button><button className="trash-delete-button" disabled={moving} onClick={() => setTrashPendingDeletion({ type: "note", id: note.id, label: note.title || "Untitled Note" })}>Delete Permanently</button></div>
                </>;
              })() : trashPreview?.type === "folder" && trashedFolders.some((folder) => folder.id === trashPreview.id) ? (() => {
                const folder = trashedFolders.find((item) => item.id === trashPreview.id)!;
                return <>
                  <div className="trash-preview-heading"><span>FOLDER CONTENTS</span><button type="button" onClick={() => setTrashPreview(null)} aria-label="Close preview">×</button></div>
                  <h2>{folder.path.split("/").pop()}</h2>
                  <p className="trash-preview-meta">Original location: {folder.path} · Deleted {new Date(folder.deletedAt).toLocaleString()}</p>
                  <div className="trash-preview-folder-items">{folder.nestedFolders.map((path) => <div key={`folder-${path}`}>▸ {path}</div>)}{folder.noteTitles.map((title, index) => <div key={`note-${index}`}>▤ {title}</div>)}{folder.noteTitles.length === 0 && folder.nestedFolders.length === 0 && <p>Empty folder</p>}</div>
                  <div className="trash-preview-actions"><button disabled={moving} onClick={() => { setTrashPreview(null); restoreFolder(folder); }}>Restore Folder</button><button className="trash-delete-button" disabled={moving} onClick={() => setTrashPendingDeletion({ type: "folder", id: folder.id, label: folder.path })}>Delete Permanently</button></div>
                </>;
              })() : <div className="trash-preview-placeholder"><h2>Preview deleted items</h2><p>Click a note or folder name to inspect it before restoring or permanently deleting it.</p></div>}
            </aside>}
            </div>
          </section>
        ) : mainView === "all" ? (
          <section className="all-notes-view">
            <div className="all-notes-heading">
              <div>
                <h1>All Notes</h1>
                <p>Browse every note in your vault, across all folders.</p>
              </div>
              <span className="all-notes-count">{notes.length} {notes.length === 1 ? "note" : "notes"}</span>
            </div>
            {bulkSelecting && (
              <div className="bulk-select-toolbar">
                <span>{bulkSelectedIds.size} selected</span>
                <button type="button" disabled={moving} onClick={() => setBulkSelectedIds(new Set(visibleNotes.map((note) => note.id)))}>Select all shown</button>
                <button type="button" disabled={moving} onClick={() => setBulkSelectedIds(new Set())}>Clear</button>
                <button type="button" className="bulk-trash-button" disabled={moving || (bulkSelectedIds.size === 0 && bulkSelectedFolders.size === 0)} onClick={() => setConfirmBulkTrash(true)}>Move selected to Trash</button>
                <button type="button" disabled={moving} onClick={() => { setBulkSelecting(false); setBulkSelectedIds(new Set()); setBulkSelectedFolders(new Set()); }}>Done</button>
              </div>
            )}
            <div className="all-notes-controls">
              <input
                type="search"
                aria-label="Search all notes"
                placeholder="Search titles, folders, or content..."
                value={allNotesSearch}
                onChange={(event) => setAllNotesSearch(event.target.value)}
              />
              <select
                aria-label="Sort all notes"
                value={allNotesSort}
                onChange={(event) => setAllNotesSort(event.target.value as "title" | "folder")}
              >
                <option value="title">Sort by title</option>
                <option value="folder">Sort by folder</option>
              </select>
            </div>
            <div className="all-notes-results">
              {visibleNotes
                .map((note) => (
                  <button
                    type="button"
                    className={`all-notes-result ${bulkSelecting && bulkSelectedIds.has(note.id) ? "bulk-selected" : ""}`}
                    key={note.id}
                    aria-pressed={bulkSelecting ? bulkSelectedIds.has(note.id) : undefined}
                    onClick={() => {
                      if (bulkSelecting) {
                        setBulkSelectedIds((previous) => {
                          const next = new Set(previous);
                          if (next.has(note.id)) next.delete(note.id); else next.add(note.id);
                          return next;
                        });
                      } else {
                        setActiveFolder(note.folder);
                        void selectNote(note.id);
                      }
                    }}
                  >
                    {bulkSelecting && <span className="bulk-checkbox" aria-hidden="true">{bulkSelectedIds.has(note.id) ? "☑" : "☐"}</span>}
                    <span className="all-notes-result-icon">▤</span>
                    <span className="all-notes-result-details">
                      <span className="all-notes-result-title">{note.title || "Untitled Note"}</span>
                      <span className="all-notes-result-folder">⌂ All Notes{note.folder ? ` / ${note.folder.split("/").join(" / ")}` : ""}</span>
                      <span className="all-notes-result-excerpt">{note.content.replace(/[#*`_>\[\]\r\n]+/g, " ").trim().slice(0, 140) || "Empty note"}</span>
                    </span>
                  </button>
                ))}
              {visibleNotes.length === 0 && (
                <p className="all-notes-empty">{notes.length === 0 ? "No notes yet. Create your first note using the sidebar." : "No notes match your search."}</p>
              )}
            </div>
          </section>
        ) : selectedNote ? (
          <>
            <div className="folder-breadcrumb">
              <span>⌂ All Notes</span>
              {selectedNote.folder
                .split("/")
                .filter(Boolean)
                .map((part, index) => (
                  <span key={index}>
                    <span className="breadcrumb-separator"> / </span>
                    {part}
                  </span>
                ))}
            </div>
            <div className="editor-header">
              <input
                className="title-input"
                value={selectedNote.title}
                disabled={moving}
                onChange={(event) =>
                  changeNote({
                    title: event.target.value,
                  })
                }
                placeholder="Note title"
              />

              <div className="note-actions" ref={noteActionsRef}>
                <button
                  type="button"
                  className="note-actions-trigger"
                  aria-label="Note options"
                  aria-haspopup="menu"
                  aria-expanded={noteActionsOpen}
                  disabled={moving}
                  onClick={() => { setNoteActionsOpen((open) => !open); setMoveToOpen(false); setColorMenuOpen(false); setSelectMenuOpen(false); }}
                >
                  ⋮
                </button>
                {noteActionsOpen && (
                  <div className="note-actions-menu" role="menu">
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={showAllNotesNav}
                      className="note-actions-toggle"
                      onClick={() => {
                        toggleAllNotesNav();
                        setNoteActionsOpen(false);
                      }}
                    >
                      <span>Toggle All Notes</span>
                      <span className="note-actions-toggle-state">{showAllNotesNav ? "On" : "Off"}</span>
                    </button>
                    <div className="note-actions-color-wrap"
                      onMouseEnter={() => { setColorMenuOpen(true); setMoveToOpen(false); setSelectMenuOpen(false); }}>
                      <button type="button" role="menuitem" className="note-actions-toggle"
                        aria-haspopup="menu" aria-expanded={colorMenuOpen}
                        onClick={() => { setColorMenuOpen(true); setMoveToOpen(false); setSelectMenuOpen(false); }}>
                        <span className="note-menu-item-label"><svg className="note-menu-outline-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="8" cy="10" r="1"/><circle cx="12" cy="7" r="1"/><circle cx="16" cy="10" r="1"/><path d="M13 16.5a2 2 0 0 0 2.8 1.8"/></svg>Change color</span><span aria-hidden="true">‹</span>
                      </button>
                      {colorMenuOpen && (
                        <div className="note-color-submenu" role="menu" aria-label="Change interface color">
                          <div className="note-color-title">Appearance colors</div>
                          <div className="note-theme-presets" aria-label="Appearance presets">
                            {appearancePresets.map((preset) => (
                              <button key={preset.name} type="button" className="note-theme-preset"
                                aria-pressed={(Object.keys(preset.colors) as ColorSetting[]).every((key) => uiColors[key].toLowerCase() === preset.colors[key].toLowerCase())}
                                onClick={() => applyAppearancePreset(preset.colors)}>
                                <span className="note-theme-preset-swatch" style={{ background: preset.colors.app, color: preset.colors.text, borderColor: preset.colors.line }}>Aa</span>
                                {preset.name}
                              </button>
                            ))}
                          </div>
                          {(["app", "menu", "line", "text"] as const).map((key) => (
                            <div className="note-color-setting" key={key}>
                              <div className="note-color-setting-header">
                                <span>{key === "app" ? "App color" : key === "menu" ? "Menu color" : key === "line" ? "Line color" : "Text color"}</span>
                                <input className="note-custom-color-input" type="color" value={uiColors[key]}
                                  aria-label={`${key} color picker`}
                                  onChange={(event) => updateUiColor(key, event.target.value)} />
                              </div>
                              <div className="note-color-presets">
                                {(key === "app" ? ["#050505", "#141414", "#292929", "#172334", "#291b30", "#183025"] :
                                  key === "menu" ? ["#242424", "#343434", "#474747", "#26394b", "#40304b", "#304638"] :
                                  key === "line" ? ["#292929", "#454545", "#666666", "#344e66", "#5c4568", "#47604f"] :
                                  ["#f5f5f5", "#ffffff", "#d1d5db", "#f3c969", "#72cbb5", "#8b9cf7"]).map((shade) => (
                                  <button key={shade} type="button" className="note-color-swatch"
                                    style={{ backgroundColor: shade }} title={shade}
                                    aria-label={`Set ${key} color to ${shade}`}
                                    aria-pressed={uiColors[key].toLowerCase() === shade}
                                    onClick={() => updateUiColor(key, shade)}>
                                    {uiColors[key].toLowerCase() === shade ? "✓" : ""}
                                  </button>
                                ))}
                              </div>
                            </div>
                          ))}
                          <div className="note-line-thickness-setting">
                            <label htmlFor="notes-line-thickness">Line thickness <strong>{lineThickness}px</strong></label>
                            <input id="notes-line-thickness" type="range" min="1" max="6" step="1"
                              value={lineThickness} onChange={(event) => updateLineThickness(Number(event.target.value))}
                              aria-label="Line thickness" />
                          </div>
                          <button type="button" className="note-color-reset"
                            onClick={() => { updateUiColor("app", "#050505"); updateUiColor("menu", "#242424"); updateUiColor("line", "#292929"); updateUiColor("text", "#f5f5f5"); updateLineThickness(1); }}>
                            Reset appearance
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="note-actions-move-wrap"
                      onMouseEnter={() => { setMoveToOpen(true); setColorMenuOpen(false); setSelectMenuOpen(false); }}
                      onMouseLeave={() => setMoveToOpen(false)}>
                      <button type="button" role="menuitem" className="note-actions-toggle"
                        aria-haspopup="menu" aria-expanded={moveToOpen}
                        onClick={() => { setMoveToOpen(true); setColorMenuOpen(false); setSelectMenuOpen(false); }}>
                        <span className="note-menu-item-label"><svg className="note-menu-outline-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>Move to</span><span aria-hidden="true">‹</span>
                      </button>
                      {moveToOpen && (
                        <div className="move-to-submenu" role="menu" aria-label="Move note to folder">
                          <div className="move-to-submenu-title">Move note to</div>
                          <button type="button" className="move-to-root"
                            disabled={selectedNote.folder === "" || moving}
                            onClick={() => moveSelectedNoteTo("")}>
                            <svg className="note-menu-outline-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 10 9-7 9 7v10H3z"/><path d="M9 20v-7h6v7"/></svg> All Notes (root)
                            {selectedNote.folder === "" && <span className="move-to-current">✓</span>}
                          </button>
                          <div className="move-to-submenu-scroll">
                            {folders.length ? renderMoveToFolders("") : <div className="move-to-empty">No folders yet</div>}
                          </div>
                        </div>
                      )}
                    </div>
                    <button type="button" role="menuitem" className="note-actions-toggle"
                      disabled={moving}
                      onClick={exportNoteAsPdf}
                      title="Save this note as a PDF">
                      <span className="note-menu-item-label">Export as PDF...</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="note-actions-toggle"
                      disabled={moving}
                      onClick={() => {
                        setNoteActionsOpen(false);
                        window.dispatchEvent(new Event("notes:import-photo"));
                      }}
                    >
                      <span className="note-menu-item-label">
                        Import Photo...
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={syncSplitScrolling}
                      className="note-actions-toggle"
                      onClick={toggleSyncSplitScrolling}
                    >
                      <span className="note-menu-item-label">
                        Sync Split Scrolling
                      </span>

                      <span className="note-actions-toggle-state">
                        {syncSplitScrolling ? "On" : "Off"}
                      </span>
                    </button>
                    <button type="button" role="menuitem" className="note-actions-toggle"
                      disabled={choosingStorage || moving}
                      onClick={() => { void chooseNotesFolder(); }}
                      title={storageRoot || "Default app data folder"}>
                      <span className="note-menu-item-label">{choosingStorage ? "Copying notes..." : "Choose notes folder..."}</span>
                    </button>
                    <button type="button" role="menuitem" className="note-actions-toggle"
                      onClick={resetUiLayout} title="Reset sidebar, editor, split divider, and view mode to their defaults">
                      <span className="note-menu-item-label">Reset UI layout</span>
                    </button>
                    <div className="note-actions-divider" />
                    <div className="note-actions-select-wrap"
                      onMouseLeave={() => setSelectMenuOpen(false)}>
                      <button type="button" role="menuitem" className="note-actions-toggle"
                        aria-haspopup="menu" aria-expanded={selectMenuOpen}
                        onClick={() => { setSelectMenuOpen((open) => !open); setBulkSelecting(true); setMoveToOpen(false); setColorMenuOpen(false); }}>
                        <span className="note-menu-item-label"><svg className="note-menu-outline-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="m7 12 3 3 7-7"/></svg>Select notes</span>
                        <span aria-hidden="true">‹</span>
                      </button>
                      {selectMenuOpen && (
                        <div className="note-select-submenu" role="menu" aria-label="Select notes">
                          <div className="note-select-submenu-title">Select notes</div>
                          <div className="note-menu-selection-controls" role="group" aria-label="Select notes controls">
                              <div className="note-menu-selection-count">{bulkSelectedIds.size} notes, {bulkSelectedFolders.size} folders selected</div>
                              <button type="button" role="menuitem" disabled={moving}
                                onClick={() => { setBulkSelectedIds(new Set(notes.map((note) => note.id))); setBulkSelectedFolders(new Set(folders.map((folder) => folder.path))); }}>Select all notes and folders</button>
                              <button type="button" role="menuitem" disabled={moving || bulkSelectedIds.size === 0}
                                onClick={() => { setBulkSelectedIds(new Set()); setBulkSelectedFolders(new Set()); }}>Clear selection</button>
                              <button type="button" role="menuitem" className="note-menu-bulk-trash"
                                disabled={moving || (bulkSelectedIds.size === 0 && bulkSelectedFolders.size === 0)}
                                onClick={() => { setConfirmBulkTrash(true); setNoteActionsOpen(false); setSelectMenuOpen(false); }}>Move selected to Trash</button>
                              <button type="button" role="menuitem" disabled={moving}
                                onClick={() => { setBulkSelecting(false); setBulkSelectedIds(new Set()); setBulkSelectedFolders(new Set()); setNoteActionsOpen(false); setSelectMenuOpen(false); }}>Done selecting</button>
                          </div>
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      className="note-actions-delete"
                      disabled={moving}
                      onClick={() => {
                        setNoteActionsOpen(false);
                        requestMoveToTrash();
                      }}
                    >
                      Move to Trash
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="view-toolbar">
              {(["edit", "split", "preview"] as const).map(
                (mode) => (
                  <button
                    key={mode}
                    className={
                      viewMode === mode ? "selected" : ""
                    }
                    onClick={() => setViewMode(mode)}
                  >
                    {mode[0].toUpperCase() + mode.slice(1)}
                  </button>
                )
              )}
            </div>

            <div
              ref={workspaceRef}
              className={`note-workspace ${viewMode} ${
                editorSize.height !== null ? "custom-editor-height" : ""
                } resizable-workspace`}
              >
              {/* One photo manager, rendered into both native scroll documents. */}
              <FloatingPhotos
                key={`${storageRoot}:${selectedNote.id}`}
                noteId={selectedNote.id}
                storageRoot={storageRoot}
                editorTarget={editorPhotoTarget}
                previewTarget={previewPhotoTarget}
              />
              {viewMode !== "preview" && (
                <div
                  className="photo-scroll-pane editor-photo-pane"
                  onScroll={(event) => handleSplitScroll(event, "editor")}
                >
                  <div className="photo-scroll-document" ref={setEditorPhotoTarget}>
                    <textarea
                      ref={markdownEditorRef}
                      className="markdown-editor"
                      onKeyDown={handleMarkdownKeyDown}
                      value={selectedNote.content}
                      disabled={moving}
                      onChange={handleMarkdownInput}
                      placeholder="Start writing in Markdown..."
                      spellCheck={false}
                    />
                  </div>
                </div>
              )}

              {viewMode === "split" && (
                <div className="resize-handle split-resize-handle" role="separator" aria-label="Resize editor and preview" aria-orientation="vertical" tabIndex={0}
                  onPointerDown={(event) => startResize(event, "split")}
                  onPointerMove={updateResize} onPointerUp={finishResize} onPointerCancel={finishResize}
                  onDoubleClick={() => setSplitWidth(50)}
                  onKeyDown={(event) => { if (event.key === "ArrowLeft") setSplitWidth((v) => Math.max(20, v - 5)); if (event.key === "ArrowRight") setSplitWidth((v) => Math.min(80, v + 5)); }}
                />
              )}
              {viewMode !== "edit" && (
                <div
                  className="photo-scroll-pane preview-photo-pane"
                  onScroll={(event) => handleSplitScroll(event, "preview")}
                >
                  <div className="photo-scroll-document" ref={setPreviewPhotoTarget}>
                    <div className="markdown-preview">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm, remarkMath]}
                        rehypePlugins={[rehypeKatex]}
                      >
                        {selectedNote.content}
                      </ReactMarkdown>
                    </div>
                  </div>
                </div>
              )}
              {(["top", "bottom", "left", "right", "top-left", "top-right", "bottom-left", "bottom-right"] as const).map((edge) => (
                <div key={edge} className={`editor-resize-zone editor-resize-${edge}`} role="separator"
                  aria-label={`Resize editor from ${edge}`} title="Drag to resize; double-click any outer edge or corner to reset"
                  onPointerDown={(event) => startEditorResize(event, edge)}
                  onPointerMove={updateEditorResize} onPointerUp={finishEditorResize} onPointerCancel={finishEditorResize}
                  onDoubleClick={resetEditorSize}
                />
              ))}
            </div>
          </>
        ) : (
          <div className="empty-state">
            <h2>No note selected</h2>
            <p>Create a note to get started.</p>
          </div>
        )}

        {quickSwitcherOpen && (
          <div className="quick-switcher-overlay" onMouseDown={(event) => {
            if (event.target === event.currentTarget) setQuickSwitcherOpen(false);
          }}>
            <section className="quick-switcher-dialog" role="dialog" aria-modal="true" aria-label="Quick switcher">
              <div className="quick-switcher-search">
                <span aria-hidden="true">⌕</span>
                <input
                  ref={quickInputRef}
                  type="search"
                  value={quickQuery}
                  placeholder="Search notes by title, folder, or content..."
                  aria-label="Search notes"
                  onChange={(event) => {
                    setQuickQuery(event.target.value);
                    setQuickIndex(0);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      setQuickIndex((index) => Math.min(index + 1, quickResults.length - 1));
                    } else if (event.key === "ArrowUp") {
                      event.preventDefault();
                      setQuickIndex((index) => Math.max(index - 1, 0));
                    } else if (event.key === "Enter" && quickResults.length > 0) {
                      event.preventDefault();
                      openQuickNote(quickResults[Math.min(quickIndex, quickResults.length - 1)]);
                    }
                  }}
                />
                <button type="button" onClick={() => setQuickSwitcherOpen(false)} aria-label="Close quick switcher">Esc</button>
              </div>
              <div ref={quickResultsRef} className="quick-switcher-results" role="listbox" aria-label="Matching notes">
                {quickResults.map((note, index) => (
                  <button
                    type="button"
                    key={note.id}
                    role="option"
                    aria-selected={index === quickIndex}
                    className={`quick-switcher-result ${index === quickIndex ? "quick-switcher-active" : ""}`}
                    onMouseEnter={() => setQuickIndex(index)}
                    onClick={() => openQuickNote(note)}
                  >
                    <span className="quick-switcher-result-title">{note.title || "Untitled Note"}</span>
                    <span className="quick-switcher-result-folder">{note.folder ? note.folder.split("/").join(" / ") : "All Notes"}</span>
                  </button>
                ))}
                {quickResults.length === 0 && <p className="quick-switcher-empty">No matching notes</p>}
              </div>
              <div className="quick-switcher-footer">↑ ↓ Navigate <span>↵ Open</span> <span>Esc Close</span></div>
            </section>
          </div>
        )}
        {confirmBulkTrash && (
          <div className="folder-delete-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !moving) setConfirmBulkTrash(false); }}>
            <div className="folder-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="bulk-trash-title">
              <h2 id="bulk-trash-title">Move {bulkSelectedIds.size} selected notes and {bulkSelectedFolders.size} selected folders to Trash?</h2>
              <p>Selected folders include their contents. You can restore everything later from Trash.</p>
              <div className="folder-delete-actions">
                <button type="button" autoFocus disabled={moving} onClick={() => setConfirmBulkTrash(false)}>Cancel</button>
                <button type="button" className="folder-delete-confirm" disabled={moving} onClick={moveSelectionToTrash}>Move to Trash</button>
              </div>
            </div>
          </div>
        )}
        {trashPendingDeletion !== null && (
          <div className="folder-delete-overlay" onMouseDown={(event) => {
            if (event.target === event.currentTarget && !moving) setTrashPendingDeletion(null);
          }}>
            <div className="folder-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="trash-permanent-title" aria-describedby="trash-permanent-description" onKeyDown={(event) => {
              if (event.key === "Escape" && !moving) {
                event.stopPropagation();
                setTrashPendingDeletion(null);
              }
            }}>
              <h2 id="trash-permanent-title">Delete permanently?</h2>
              <p id="trash-permanent-description">
                {trashPendingDeletion.type === "all"
                  ? "Permanently delete all notes and folders in Trash, including their contents?"
                  : <>Permanently delete <strong>{trashPendingDeletion.label}</strong>{trashPendingDeletion.type === "folder" ? " and everything inside it" : ""}?</>}
                {" "}This cannot be undone.
              </p>
              <div className="folder-delete-actions">
                <button type="button" autoFocus disabled={moving} onClick={() => setTrashPendingDeletion(null)}>Cancel</button>
                <button type="button" className="folder-delete-confirm" disabled={moving} onClick={confirmTrashPermanentDeletion}>Delete Permanently</button>
              </div>
            </div>
          </div>
        )}
        {folderPendingDeletion !== null && (
          <div className="folder-delete-overlay" onClick={() => setFolderPendingDeletion(null)}>
            <div className="folder-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="folder-delete-title" aria-describedby="folder-delete-description" onClick={(event) => event.stopPropagation()}>
              <h2 id="folder-delete-title">Move folder to Trash?</h2>
              <p id="folder-delete-description">Move <strong>{folderPendingDeletion}</strong> and everything inside it to Trash? You can restore the whole folder later.</p>
              <div className="folder-delete-actions">
                <button type="button" autoFocus onClick={() => setFolderPendingDeletion(null)}>Cancel</button>
                <button type="button" className="folder-delete-confirm" disabled={moving} onClick={() => confirmDeleteFolder(folderPendingDeletion)}>Move to Trash</button>
              </div>
            </div>
          </div>
        )}
        <div className="status-bar">{status}</div>
      </main>
    </div>
    </>
  );
}

export default App;