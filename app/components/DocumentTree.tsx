'use client';

import {
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Library,
  Pencil,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState, type DragEvent } from 'react';
import { isImeComposing } from '@/lib/keyboard';
import {
  baseName,
  canMoveFolderInto,
  existingFolders,
  foldersAfterMove,
  parentOf,
  planMoveDocument,
  planMoveFolder,
  planNewFolder,
  planRenameFolder,
  rebaseFolderPaths,
  removeFolderPaths,
  type DocMove,
  type MoveOutcome,
  type MovePlan,
} from '@/lib/tree-moves';
import type { Document } from '../types';

interface DocumentTreeProps {
  modern?: boolean;
  documents: Document[];
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
  /** Deletes a document; resolves once that's done. */
  onDelete: (id: string) => Promise<void>;
  /** Empty folders kept in this browser: made with "New folder", or emptied by a move. */
  folders: string[];
  /** Changes that list; `update` gets the latest one, even after an await. */
  onFoldersChange: (update: (folders: string[]) => string[]) => void;
  /** Saves path changes; resolves to the moves that were saved, and a message unless all were. */
  onMove: (moves: DocMove[]) => Promise<MoveOutcome>;
  /**
   * The change in progress in the sidebar ("Moving…", "Uploading…"), or null. While one
   * runs no other may start, so an upload never replaces a document that's moving.
   */
  working: string | null;
  /** Starts (with what to show) or ends (null) one of the tree's own changes. */
  onWorkingChange: (working: string | null) => void;
}

interface TreeNode {
  name: string;
  path: string;
  type: 'folder' | 'file';
  document?: Document;
  children: TreeNode[];
  documentIds: string[]; // All document IDs in this folder and subfolders
}

/** What is being dragged: a document (by ID) or a folder (by path). */
type Dragged = { kind: 'document'; id: string } | { kind: 'folder'; path: string };

/** The open folder-name input: a new folder inside `parent`, or renaming `path`. */
type Editing = { mode: 'create'; parent: string } | { mode: 'rename'; path: string };

/** The top level of the tree, as a folder path. */
const TOP_LEVEL = '';

/** Why a change can't start yet: another (an upload, a move, a delete) is running. */
const WAIT = "Another change is still running. Try again once it's done.";

/** A private drag type, so dropping on the chat box doesn't paste an ID into it. */
const DRAG_TYPE = 'application/x-mba-copilot-item';

/** Build the folder tree from the documents' paths plus the student's empty folders. */
function buildTree(documents: Document[], folders: string[]): TreeNode {
  const root: TreeNode = {
    name: 'My Documents',
    path: TOP_LEVEL,
    type: 'folder',
    children: [],
    documentIds: [],
  };

  // Find the folder node for `path`, creating it and any missing parents.
  const folderNode = (path: string): TreeNode => {
    let node = root;
    if (!path) return node;
    const parts = path.split('/');
    for (let i = 0; i < parts.length; i++) {
      const folderPath = parts.slice(0, i + 1).join('/');
      let child = node.children.find((c) => c.type === 'folder' && c.path === folderPath);
      if (!child) {
        child = { name: parts[i], path: folderPath, type: 'folder', children: [], documentIds: [] };
        node.children.push(child);
      }
      node = child;
    }
    return node;
  };

  for (const doc of documents) {
    folderNode(parentOf(doc.filename)).children.push({
      name: baseName(doc.filename),
      path: doc.filename,
      type: 'file',
      document: doc,
      children: [],
      documentIds: [doc.id],
    });
  }
  for (const path of folders) folderNode(path);

  // Recursively collect document IDs for each folder
  const collectDocumentIds = (node: TreeNode): string[] => {
    if (node.type === 'file') return node.documentIds;
    node.documentIds = node.children.flatMap(collectDocumentIds);
    return node.documentIds;
  };
  collectDocumentIds(root);

  // Sort: folders first, then files, alphabetically
  const sortChildren = (node: TreeNode) => {
    node.children.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    node.children.forEach(sortChildren);
  };
  sortChildren(root);

  return root;
}

/** An inline folder-name field: Enter saves, Escape or clicking away cancels. */
function NameInput({
  initial,
  onSubmit,
  onCancel,
}: {
  initial: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <input
      autoFocus
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (isImeComposing(e.nativeEvent)) return; // the key picks or drops an IME word
        if (e.key === 'Enter') {
          e.preventDefault();
          onSubmit(value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
      onBlur={onCancel}
      onClick={(e) => e.stopPropagation()}
      placeholder="Folder name"
      aria-label="Folder name"
      maxLength={100}
      className="flex-1 min-w-0 px-2 py-1 text-sm border border-columbia-400 rounded focus:outline-none focus:ring-2 focus:ring-columbia-300"
    />
  );
}

export default function DocumentTree({
  modern = false,
  documents,
  selectedIds,
  onSelectionChange,
  onDelete,
  folders,
  onFoldersChange,
  onMove,
  working,
  onWorkingChange,
}: DocumentTreeProps) {
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Editing | null>(null);
  // The drag in progress: the ref drives the logic from the very first event, the state
  // only what's drawn (set a frame later, see startDrag).
  const draggedRef = useRef<Dragged | null>(null);
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [course, setCourse] = useState('');
  const [search, setSearch] = useState('');
  const [moveEditor, setMoveEditor] = useState<{ key: string; target: string } | null>(null);
  const busy = working !== null; // see the `working` prop

  const tree = useMemo(() => buildTree(documents, folders), [documents, folders]);
  const courses = tree.children.filter((node) => node.type === 'folder');
  const activeCourse = modern && courses.some((node) => node.path === course) ? course : '';
  const query = modern ? search.trim().toLowerCase() : '';
  const matchingPaths = new Set<string>();
  if (query) {
    for (const doc of documents) {
      if (!baseName(doc.filename).toLowerCase().includes(query)) continue;
      for (let path = doc.filename; path && !matchingPaths.has(path); path = parentOf(path)) {
        matchingPaths.add(path);
      }
    }
  }
  const visibleChildren = (children: TreeNode[]) =>
    query ? children.filter((node) => matchingPaths.has(node.path)) : children;
  const visibleRoots = visibleChildren(
    activeCourse ? courses.filter((node) => node.path === activeCourse) : tree.children,
  );
  const moveDestinations = useMemo(() => [
    TOP_LEVEL,
    ...Array.from(existingFolders(documents, folders)).sort((a, b) => a.localeCompare(b)),
  ], [documents, folders]);

  const expand = (path: string) => {
    if (path) setExpandedFolders((prev) => new Set(prev).add(path));
  };

  const toggleDocument = (id: string) => {
    if (selectedIds.includes(id)) {
      onSelectionChange(selectedIds.filter((sid) => sid !== id));
    } else {
      onSelectionChange([...selectedIds, id]);
    }
  };

  const toggleFolder = (path: string) => {
    const newExpanded = new Set(expandedFolders);
    if (newExpanded.has(path)) {
      newExpanded.delete(path);
    } else {
      newExpanded.add(path);
    }
    setExpandedFolders(newExpanded);
  };

  const toggleFolderSelection = (node: TreeNode) => {
    const folderDocIds = node.documentIds;
    const allFolderSelected = folderDocIds.every((id) => selectedIds.includes(id));

    if (allFolderSelected) {
      // Deselect all docs in this folder
      onSelectionChange(selectedIds.filter((id) => !folderDocIds.includes(id)));
    } else {
      // Select all docs in this folder
      const newSelection = new Set([...selectedIds, ...folderDocIds]);
      onSelectionChange(Array.from(newSelection));
    }
  };

  /**
   * Run a plan: show why it's refused, or save its moves. Unless none could be saved, keep
   * the empty folders and the open folders in step with what moved. `from` is the old path
   * of a folder that moved or was renamed as a whole (the plan's `folder` is its new one).
   */
  const run = async (plan: MovePlan, from?: string) => {
    if (busy) {
      setError(WAIT); // say, a drag that began before an upload started
      return;
    }
    if ('error' in plan) {
      setError(plan.error);
      return;
    }
    setError(null);
    let saved = plan.moves;
    if (plan.moves.length > 0) {
      onWorkingChange('Moving…');
      const outcome = await onMove(plan.moves).finally(() => onWorkingChange(null));
      setError(outcome.error);
      saved = outcome.saved;
      if (saved.length === 0) return; // nothing moved, so no folder changed
    }
    const folder = from === undefined ? undefined : { from, to: plan.folder };
    onFoldersChange((latest) => foldersAfterMove(latest, documents, saved, folder));
    if (folder) {
      setExpandedFolders((prev) => new Set(rebaseFolderPaths([...prev], folder.from, folder.to)));
    }
    expand(folder ? parentOf(folder.to) : plan.folder);
  };

  const startCreate = (parent: string) => {
    setSearch('');
    if (!parent) setCourse('');
    setEditing({ mode: 'create', parent });
    setError(null);
    expand(parent);
  };

  const submitName = (value: string) => {
    if (!editing) return;
    if (busy) {
      setError(WAIT); // the input opened before the change began; it stays open
      return;
    }
    if (editing.mode === 'create') {
      const plan = planNewFolder(documents, folders, editing.parent, value);
      if ('error' in plan) {
        setError(plan.error);
        return;
      }
      onFoldersChange((latest) => (latest.includes(plan.folder) ? latest : [...latest, plan.folder]));
      expand(parentOf(plan.folder)); // its cleaned parent, should that differ from the one shown
      setEditing(null);
      setError(null);
      return;
    }
    const from = editing.path;
    const plan = planRenameFolder(documents, from, value, folders);
    if ('error' in plan) {
      setError(plan.error); // keep the input open, so the name can be fixed
      return;
    }
    setEditing(null);
    if (plan.folder !== from) void run(plan, from);
  };

  const deleteFolder = async (node: TreeNode) => {
    if (busy) return;
    const docCount = node.documentIds.length;
    if (
      docCount > 0 &&
      !confirm(
        `Delete folder "${node.name}" and all ${docCount} document${docCount !== 1 ? 's' : ''} inside?`,
      )
    ) {
      return;
    }
    setError(null);
    if (docCount > 0) {
      onWorkingChange('Deleting…');
      await Promise.all(node.documentIds.map((id) => onDelete(id))).finally(() =>
        onWorkingChange(null),
      );
    }
    // From the latest list, not the one read before the await.
    onFoldersChange((latest) => removeFolderPaths(latest, node.path));
  };

  const deleteDocument = async (id: string) => {
    if (busy) return;
    setError(null);
    onWorkingChange('Deleting…');
    await onDelete(id).finally(() => onWorkingChange(null));
  };

  const startDrag = (event: DragEvent<HTMLDivElement>, item: Dragged) => {
    if (busy || editing) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'move';
    // Firefox only starts a drag once some data is set.
    event.dataTransfer.setData(DRAG_TYPE, item.kind === 'document' ? item.id : item.path);
    draggedRef.current = item;
    // Nothing on screen may change during dragstart: Chrome and Safari cancel the drag
    // when the row has moved out from under the cursor by the time the drag begins.
    // Draw the drag state on the next frame instead, unless the drag already ended.
    requestAnimationFrame(() => {
      if (draggedRef.current === item) setDragged(item);
    });
  };

  const endDrag = () => {
    draggedRef.current = null;
    setDragged(null);
    setDropTarget(null);
  };

  /** True when what's being dragged may go into `folderPath`: a folder can't go into itself. */
  const canDrop = (folderPath: string): boolean => {
    const item = draggedRef.current;
    return item !== null && (item.kind === 'document' || canMoveFolderInto(item.path, folderPath));
  };

  // Accepting dragenter as well as dragover is what lets Safari drop here.
  const dragEnter = (event: DragEvent<HTMLDivElement>, folderPath: string) => {
    if (canDrop(folderPath)) event.preventDefault();
  };

  const dragOver = (event: DragEvent<HTMLDivElement>, folderPath: string) => {
    if (!draggedRef.current) return;
    if (!canDrop(folderPath)) {
      // A no-drop cursor. Not cancelling the event refuses the drop, and 'none' still
      // refuses it after the upload area's page-wide handler (react-dropzone) cancels it.
      event.dataTransfer.dropEffect = 'none';
      return;
    }
    event.preventDefault(); // allow the drop
    event.dataTransfer.dropEffect = 'move';
    if (dropTarget !== folderPath) setDropTarget(folderPath);
  };

  // The highlight goes when the pointer leaves the row itself, not when it crosses into
  // one of the row's own children.
  const dragLeave = (event: DragEvent<HTMLDivElement>, folderPath: string) => {
    const { relatedTarget } = event;
    if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) return;
    setDropTarget((current) => (current === folderPath ? null : current));
  };

  const drop = (event: DragEvent<HTMLDivElement>, folderPath: string) => {
    event.preventDefault();
    const item = draggedRef.current;
    endDrag();
    if (!item) return;
    if (item.kind === 'document') {
      void run(planMoveDocument(documents, item.id, folderPath));
      return;
    }
    // Dropped where it already is, or into itself (the cursor said no drop): nothing to do.
    if (folderPath === parentOf(item.path) || !canMoveFolderInto(item.path, folderPath)) return;
    void run(planMoveFolder(documents, item.path, folderPath, folders), item.path);
  };

  const createRow = (parent: string, depth: number) => (
    <div
      key={`new:${parent}`}
      className="flex items-center gap-2 px-3 py-2 bg-columbia-50 dark:bg-columbia-900/35"
      style={{ paddingLeft: `${depth * 1.5 + 0.75}rem` }}
    >
      <FolderPlus className="w-4 h-4 text-amber-500 flex-shrink-0" />
      <NameInput initial="" onSubmit={submitName} onCancel={() => setEditing(null)} />
    </div>
  );

  const moveToggle = (node: TreeNode) => {
    if (!modern) return null;
    const key = node.document ? `file:${node.document.id}` : `folder:${node.path}`;
    return (
      <button
        type="button"
        className="document-action p-1.5 rounded"
        disabled={busy}
        aria-label={`Move ${node.name}`}
        aria-expanded={moveEditor?.key === key}
        title="Move to…"
        onClick={() => setMoveEditor((current) => current?.key === key
          ? null
          : { key, target: parentOf(node.path) })}
      >
        <FolderInput className="h-4 w-4" aria-hidden="true" />
      </button>
    );
  };

  const renderMoveEditor = (node: TreeNode) => {
    const key = node.document ? `file:${node.document.id}` : `folder:${node.path}`;
    if (!modern || moveEditor?.key !== key) return null;
    const currentFolder = parentOf(node.path);
    const destinations = moveDestinations.filter((path) =>
      node.type === 'file' || canMoveFolderInto(node.path, path));

    return (
      <form className="workspace-move" onSubmit={(event) => {
        event.preventDefault();
        if (busy || moveEditor.target === currentFolder || !destinations.includes(moveEditor.target)) return;
        const target = moveEditor.target;
        setMoveEditor(null);
        if (node.type === 'file' && node.document) {
          void run(planMoveDocument(documents, node.document.id, target));
        } else {
          void run(planMoveFolder(documents, node.path, target, folders), node.path);
        }
      }}>
        <select
          aria-label={`Destination for ${node.name}`}
          value={moveEditor.target}
          onChange={(event) => setMoveEditor({ key, target: event.target.value })}
          disabled={busy}
        >
          {destinations.map((path) => <option key={path} value={path}>{path || 'Top level'}</option>)}
        </select>
        <button type="submit" disabled={busy || moveEditor.target === currentFolder}>Move</button>
        <button type="button" onClick={() => setMoveEditor(null)} aria-label="Cancel move">
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </form>
    );
  };

  const renderNode = (node: TreeNode, depth: number = 0) => {
    if (node.type === 'file' && node.document) {
      const doc = node.document;
      const isSelected = selectedIds.includes(doc.id);
      const isDragged = dragged?.kind === 'document' && dragged.id === doc.id;
      const paddingLeft = modern ? `${Math.min(depth, 4) * .55 + .5}rem` : `${depth * 1.5 + 2.25}rem`;

      return (
        <div key={`file:${doc.id}`}>
          <div
            draggable={!busy}
            onDragStart={(e) => startDrag(e, { kind: 'document', id: doc.id })}
            onDragEnd={endDrag}
            className={`document-row flex items-center gap-2.5 px-3 py-2.5 hover:bg-columbia-50 dark:hover:bg-columbia-900/40 group transition-colors ${
              isSelected ? 'bg-blue-50/50 dark:bg-columbia-900/25' : 'bg-white dark:bg-slate-900'
            } ${isDragged ? 'opacity-50' : ''}`}
            style={{ paddingLeft }}
          >
            <button
              type="button"
              aria-label={`Include ${node.name} in search`}
              aria-pressed={isSelected}
              className={`w-5 h-5 shrink-0 rounded border-2 flex items-center justify-center cursor-pointer transition-all ${
                isSelected
                  ? 'bg-columbia-600 border-columbia-600 shadow-sm'
                  : 'border-slate-400 hover:border-columbia-500 hover:shadow-sm'
              }`}
              onClick={() => toggleDocument(doc.id)}
            >
              {isSelected && <Check className="w-3.5 h-3.5 text-white font-bold" />}
            </button>
            <FileText className={`w-4 h-4 flex-shrink-0 ${isSelected ? 'text-columbia-600 dark:text-columbia-300' : 'text-slate-500 dark:text-slate-400'}`} />
            <div className="flex-1 min-w-0" title={`${doc.filename}\n${doc.chunks} chunk${doc.chunks !== 1 ? 's' : ''}`}>
              <p
                className={`text-sm truncate cursor-pointer hover:text-columbia-600 dark:hover:text-columbia-200 transition-colors font-medium ${
                  isSelected ? 'text-slate-800 dark:text-slate-100' : 'text-slate-700 dark:text-slate-200'
                }`}
                onClick={() => toggleDocument(doc.id)}
              >
                {node.name}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium truncate">
                {modern ? parentOf(doc.filename) || 'Top level'
                  : `${doc.chunks} chunk${doc.chunks !== 1 ? 's' : ''} • ${doc.filename}`}
              </p>
            </div>
            {moveToggle(node)}
            <button
              onClick={() => void deleteDocument(doc.id)}
              disabled={busy}
              className="document-action opacity-0 group-hover:opacity-100 p-1.5 hover:bg-red-50 dark:hover:bg-red-950/50 rounded transition-all"
              title="Delete document"
            >
              <Trash2 className="w-4 h-4 text-red-500 hover:text-red-600" />
            </button>
          </div>
          {renderMoveEditor(node)}
        </div>
      );
    }

    if (node.type === 'folder') {
      const isExpanded = query !== '' || node.path === activeCourse || expandedFolders.has(node.path);
      const folderDocIds = node.documentIds;
      const allFolderSelected = folderDocIds.length > 0 && folderDocIds.every((id) => selectedIds.includes(id));
      const someFolderSelected = folderDocIds.some((id) => selectedIds.includes(id)) && !allFolderSelected;
      const isRenaming = editing?.mode === 'rename' && editing.path === node.path;
      const isDropTarget = dropTarget === node.path;
      const paddingLeft = modern ? `${Math.min(depth, 4) * .55 + .5}rem` : `${depth * 1.5 + 0.75}rem`;

      return (
        <div key={`folder:${node.path}`}>
          <div
            draggable={!busy && !isRenaming}
            data-drop-target={isDropTarget}
            onDragStart={(e) => startDrag(e, { kind: 'folder', path: node.path })}
            onDragEnd={endDrag}
            onDragEnter={(e) => dragEnter(e, node.path)}
            onDragOver={(e) => dragOver(e, node.path)}
            onDragLeave={(e) => dragLeave(e, node.path)}
            onDrop={(e) => drop(e, node.path)}
            className={`document-row flex items-center gap-2 px-3 py-2.5 group transition-colors ${
              isDropTarget ? 'bg-columbia-100 dark:bg-columbia-900/60 ring-2 ring-inset ring-columbia-400' : 'bg-white dark:bg-slate-900 hover:bg-columbia-50 dark:hover:bg-columbia-900/40'
            }`}
            style={{ paddingLeft }}
          >
            <div className="flex items-center gap-2 flex-1 min-w-0">
              {isRenaming ? (
                <NameInput initial={node.name} onSubmit={submitName} onCancel={() => setEditing(null)} />
              ) : (
                <button
                  type="button"
                  className="flex flex-1 min-w-0 items-center gap-2 text-left"
                  aria-expanded={isExpanded}
                  aria-disabled={query !== '' || node.path === activeCourse || undefined}
                  onClick={() => {
                    if (!query && node.path !== activeCourse) toggleFolder(node.path);
                  }}
                >
                  {isExpanded ? (
                    <ChevronDown className="w-4 h-4 text-slate-600 dark:text-slate-300 flex-shrink-0" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-600 dark:text-slate-300 flex-shrink-0" />
                  )}
                  {isExpanded ? (
                    <FolderOpen className="w-4 h-4 text-amber-500 flex-shrink-0" />
                  ) : (
                    <Folder className="w-4 h-4 text-amber-500 flex-shrink-0" />
                  )}
                    <span
                      className="text-sm font-medium text-slate-700 dark:text-slate-200 flex-1 truncate"
                      title={
                        folderDocIds.length === 0
                          ? 'Empty folder: kept in this browser until you move a document into it'
                          : node.path
                      }
                    >
                      {node.name}
                    </span>
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400">{folderDocIds.length}</span>
                </button>
              )}
            </div>
            {!isRenaming && (
              <>
                <button
                  onClick={() => startCreate(node.path)}
                  disabled={busy}
                  className="document-action opacity-0 group-hover:opacity-100 p-1.5 hover:bg-columbia-100 dark:hover:bg-columbia-900/60 rounded transition-all"
                  title="New folder inside"
                >
                  <FolderPlus className="w-4 h-4 text-columbia-600 dark:text-columbia-300" />
                </button>
                <button
                  onClick={() => {
                    setEditing({ mode: 'rename', path: node.path });
                    setError(null);
                  }}
                  disabled={busy}
                  className="document-action opacity-0 group-hover:opacity-100 p-1.5 hover:bg-columbia-100 dark:hover:bg-columbia-900/60 rounded transition-all"
                  title="Rename folder"
                >
                  <Pencil className="w-4 h-4 text-columbia-600 dark:text-columbia-300" />
                </button>
                {folderDocIds.length > 0 && (
                  <button
                    type="button"
                    aria-label={`Include all of ${node.name} in search`}
                    aria-pressed={someFolderSelected ? 'mixed' : allFolderSelected}
                    className={`w-5 h-5 rounded border-2 flex items-center justify-center cursor-pointer transition-all opacity-0 group-hover:opacity-100 ${
                      allFolderSelected
                        ? 'bg-columbia-600 border-columbia-600 shadow-sm opacity-100'
                        : someFolderSelected
                        ? 'bg-columbia-300 border-columbia-500 shadow-sm opacity-100'
                        : 'border-slate-400 hover:border-columbia-500 hover:shadow-sm'
                    }`}
                    onClick={() => toggleFolderSelection(node)}
                    title={allFolderSelected ? 'Deselect folder' : 'Select folder'}
                  >
                    {(allFolderSelected || someFolderSelected) && (
                      <Check className="w-3.5 h-3.5 text-white font-bold" />
                    )}
                  </button>
                )}
                {moveToggle(node)}
                <button
                  onClick={() => deleteFolder(node)}
                  disabled={busy}
                  className="document-action opacity-0 group-hover:opacity-100 p-1.5 hover:bg-red-50 dark:hover:bg-red-950/50 rounded transition-all"
                  title="Delete folder"
                >
                  <Trash2 className="w-4 h-4 text-red-500 hover:text-red-600" />
                </button>
              </>
            )}
          </div>
          {renderMoveEditor(node)}
          {isExpanded && (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {editing?.mode === 'create' && editing.parent === node.path && createRow(node.path, depth + 1)}
              {visibleChildren(node.children).map((child) => renderNode(child, depth + 1))}
            </div>
          )}
        </div>
      );
    }

    return null;
  };

  const isEmpty = documents.length === 0 && folders.length === 0;

  // The artificial "My Documents" root isn't shown: its children are the top level.
  // overflow-clip, unlike overflow-hidden, still rounds the corners without becoming the
  // header's scroll container, so the sticky header pins to the sidebar's scrolling.
  return (
    <>
      {modern && (
        <nav className="workspace-library-nav" aria-label="Courses and documents">
          <button type="button" aria-pressed={!activeCourse} onClick={() => { setCourse(''); setSearch(''); }}>
            <Library className="h-4 w-4" aria-hidden="true" />
            All documents
          </button>
          <h3>Courses</h3>
          {courses.length === 0 && <p>Create a folder to organize a course.</p>}
          {courses.map((node) => (
            <button key={node.path} type="button" aria-pressed={activeCourse === node.path}
              onClick={() => { setCourse(node.path); setSearch(''); }}>
              <Folder className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-left" title={node.name}>{node.name}</span>
              <span>{node.documentIds.length}</span>
            </button>
          ))}
          <label className="workspace-search">
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <input type="search" aria-label="Find a document" placeholder="Find a document" value={search}
              onChange={(event) => setSearch(event.target.value)} />
          </label>
        </nav>
      )}
      <div className="document-tree border-2 border-slate-300 dark:border-slate-600 rounded-lg overflow-clip shadow-sm">
        {/* The header doubles as the "top level" drop target while dragging, and stays in
            view while the tree scrolls. It keeps one height either way, so nothing shifts
            under the cursor. */}
        <div
          onDragEnter={(e) => dragEnter(e, TOP_LEVEL)}
          onDragOver={(e) => dragOver(e, TOP_LEVEL)}
          onDragLeave={(e) => dragLeave(e, TOP_LEVEL)}
          onDrop={(e) => drop(e, TOP_LEVEL)}
          className={`sticky top-0 z-10 flex items-center justify-between gap-2 h-9 px-3 border-b ${
            dragged
              ? dropTarget === TOP_LEVEL
                ? 'bg-columbia-100 dark:bg-columbia-900/60 border-columbia-400 text-columbia-800 dark:text-columbia-200'
                : 'bg-columbia-50 dark:bg-columbia-900/35 border-dashed border-columbia-300 text-columbia-700 dark:text-columbia-300'
              : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700'
          }`}
        >
          {dragged ? (
            <span className="flex-1 text-xs text-center">Drop here to move to the top level</span>
          ) : (
            <>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {modern ? 'Documents' : isEmpty ? 'Your documents' : 'Drag to move documents and folders'}
              </span>
              <button
                onClick={() => startCreate(TOP_LEVEL)}
                disabled={busy}
                className="flex items-center gap-1 text-xs font-medium text-columbia-700 dark:text-columbia-300 hover:text-columbia-800 dark:hover:text-columbia-200 disabled:opacity-50"
                title="New folder"
              >
                <FolderPlus className="w-4 h-4" />
                New folder
              </button>
          </>
        )}
      </div>
      {error && (
        <div role="alert" className="flex items-start gap-2 px-3 py-2 text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 border-b border-red-200 dark:border-red-800">
          <span className="flex-1">{error}</span>
          <button onClick={() => setError(null)} aria-label="Dismiss" title="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      <div className="divide-y divide-slate-100 dark:divide-slate-800">
        {editing?.mode === 'create' && editing.parent === TOP_LEVEL && createRow(TOP_LEVEL, 0)}
        {visibleRoots.map((child) => renderNode(child, 0))}
      </div>
      {isEmpty && !editing && (
        <p className="text-sm text-slate-400 text-center py-4">
          No documents yet. Upload some to get started!
        </p>
      )}
      {!isEmpty && visibleRoots.length === 0 && query && (
        <p className="px-3 py-4 text-sm text-slate-500 dark:text-slate-400">No matching documents.</p>
      )}
      {working && <p className="px-3 py-1.5 text-xs text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800">{working}</p>}
    </div>
    </>
  );
}
