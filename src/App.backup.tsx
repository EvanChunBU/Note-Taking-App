
import { useEffect, useRef, useState } from "react";
import {
  BaseDirectory,
  mkdir,
  readDir,
  readTextFile,
  writeTextFile,
  remove,
  rename,
} from "@tauri-apps/plugin-fs";
import "./App.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";


type Note = {
  id: string;
  title: string;
  content: string;
  folder: string;
};

type Folder = {
  path: string;
  name: string;
};

const VAULT = "notes";
const FILE_OPTIONS = { baseDir: BaseDirectory.AppData };

function parseNoteFile(raw: string, fallbackTitle: string) {
  const match = raw.match(
    /^---\r?\ntitle: ("(?:\\.|[^"\\])*")\r?\n---\r?\n(?:\r?\n)?/
  );

  if (!match) {
    return { title: fallbackTitle, content: raw };
  }

  try {
    const title = JSON.parse(match[1]);
    if (typeof title !== "string") {
      return { title: fallbackTitle, content: raw };
    }

    return {
      title,
      content: raw.slice(match[0].length),
    };
  } catch {
    return { title: fallbackTitle, content: raw };
  }
}

function serializeNoteFile(note: Note) {
  return (
    `---\ntitle: ${JSON.stringify(note.title)}\n---\n\n` +
    note.content
  );
}
function notePath(note: Note) {
  return `${VAULT}/${note.folder ? `${note.folder}/` : ""}${note.id}.md`;
}

function folderPath(folder: string) {
  return folder ? `${VAULT}/${folder}` : VAULT;
}

function parentFolder(path: string) {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

function validFolderName(name: string) {
  return (
    name.length > 0 &&
    name !== "." &&
    name !== ".." &&
    !/[\/\\:]/.test(name) &&
    name.trim() === name
  );
}

function App() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState("Loading...");
  const [viewMode, setViewMode] = useState<
  "edit" | "split" | "preview"
>("split");

  const [folders, setFolders] = useState<Folder[]>([]);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [activeFolder, setActiveFolder] = useState("");

  const closingRef = useRef(false);
  // Always contains the latest note data, even before React rerenders.
  const notesRef = useRef<Note[]>([]);

  // One debounce timer per note.
  const timersRef = useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map());

  // Tracks which notes have unsaved changes.
  const dirtyRef = useRef<Set<string>>(new Set());

  // Tracks the latest requested version of each note.
  const versionsRef = useRef<Map<string, number>>(new Map());

  // Serializes writes for each note.
  const queuesRef = useRef<Map<string, Promise<void>>>(new Map());

  // Prevents saving a deleted note again.
  const deletedRef = useRef<Set<string>>(new Set());

  function updateNotes(next: Note[]) {
    notesRef.current = next;
    setNotes(next);
  }

  function clearNoteTimer(id: string) {
    const timer = timersRef.current.get(id);

    if (timer !== undefined) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
  }

  
function queueSave(id: string): Promise<void> {
  clearNoteTimer(id);

  if (deletedRef.current.has(id)) {
    return Promise.resolve();
  }

  const previous =
    queuesRef.current.get(id) ?? Promise.resolve();

  const operation = previous
    .catch(() => {
      // Allow a new attempt after a failed save.
    })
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
          `${VAULT}/${id}.md`,
          serializeNoteFile(snapshot),
          FILE_OPTIONS
        );

        if (deletedRef.current.has(id)) return;

        if (versionsRef.current.get(id) === version) {
          dirtyRef.current.delete(id);
          setStatus("Saved");
        }

        // If the version changed during the write,
        // repeat the loop with the newest note.
      }
    })
    .catch((error) => {
      dirtyRef.current.add(id);
      setStatus(`Save failed: ${String(error)}`);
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

    clearNoteTimer(id);
    setStatus("Unsaved changes...");

    const timer = setTimeout(() => {
      timersRef.current.delete(id);
      void queueSave(id).catch(console.error);
    }, 500);

    timersRef.current.set(id, timer);
  }

  async function flushNote(id: string) {
    clearNoteTimer(id);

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
      [...ids].map((id) => flushNote(id))
    );

    const failures = results.filter(
      (result) => result.status === "rejected"
    );

    if (failures.length > 0) {
      throw new Error(
        `Failed to save ${failures.length} note(s)`
      );
    }
  }

  async function initializeVault() {
    try {
      await mkdir(VAULT, {
        ...FILE_OPTIONS,
        recursive: true,
      });

      const loadedNotes: Note[] = [];
      const loadedFolders: Folder[] = [];

      async function scan(relativeFolder: string) {
        const entries = await readDir(
          folderPath(relativeFolder),
          FILE_OPTIONS
        );

        for (const entry of entries) {
          if (entry.isDirectory) {
            const childPath = relativeFolder
              ? `${relativeFolder}/${entry.name}`
              : entry.name;

            loadedFolders.push({
              path: childPath,
              name: entry.name,
            });

            await scan(childPath);
          } else if (
            entry.isFile &&
            entry.name.endsWith(".md")
          ) {
            const id = entry.name.slice(0, -3);

            const raw = await readTextFile(
              `${folderPath(relativeFolder)}/${entry.name}`,
              FILE_OPTIONS
            );

            const parsed = parseNoteFile(raw, id);

            loadedNotes.push({
              id,
              title: parsed.title,
              content: parsed.content,
              folder: relativeFolder,
            });
          }
        }
      }

    await scan("");

    loadedNotes.sort((a, b) =>
      a.title.localeCompare(b.title)
    );

    loadedFolders.sort((a, b) =>
      a.path.localeCompare(b.path)
    );

    updateNotes(loadedNotes);
    setFolders(loadedFolders);
    setExpandedFolders(
      new Set(loadedFolders.map((folder) => folder.path))
    );

    setSelectedId(loadedNotes[0]?.id ?? null);
    setStatus("All notes loaded");
  } catch (error) {
    setStatus(`Load failed: ${String(error)}`);
  } finally {
    setLoaded(true);
  }
}

  useEffect(() => {
    void initializeVault();

    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;

    async function setupCloseHandler() {
      const stopListening = await appWindow.onCloseRequested(
        async (event) => {
          event.preventDefault();

          if (closingRef.current) return;

          closingRef.current = true;
          setStatus("Saving before closing...");

          try {
            await flushAllNotes();

            setStatus("All notes saved");

            // destroy() closes the window without triggering
            // another close-request event.
            await appWindow.destroy();
          } catch (error) {
            console.error("Close canceled:", error);

            setStatus(
              `Could not save notes: ${String(error)}`
            );

            // Keep the window open if saving fails.
            closingRef.current = false;
          }
        }
      );

      if (disposed) {
        stopListening();
      } else {
        unlisten = stopListening;
      }
    }

    void setupCloseHandler().catch((error) => {
      console.error("Could not register close handler:", error);
      setStatus(`Close protection unavailable: ${String(error)}`);
    });

  return () => {
    disposed = true;
    unlisten?.();
  };
}, []);

  async function createNote() {
  const id = crypto.randomUUID();

  const note: Note = {
    id,
    title: "Untitled Note",
    content: "",
    folder: activeFolder,
  };

  try {
    await writeTextFile(
      notePath(note),
      serializeNoteFile(note),
      FILE_OPTIONS
    );

    updateNotes([...notesRef.current, note]);
    setSelectedId(id);
    setStatus("Note created");
  } catch (error) {
    setStatus(`Create failed: ${String(error)}`);
  }
}

  function updateNote(content: string) {
    if (!selectedId) return;

    const id = selectedId;

    updateNotes(
      notesRef.current.map((note) =>
        note.id === id ? { ...note, content } : note
      )
    );

    scheduleSave(id);
  }

  function renameNote(title: string) {
    if (!selectedId) return;

    const id = selectedId;

    updateNotes(
      notesRef.current.map((note) =>
        note.id === id ? { ...note, title } : note
      )
    );

    scheduleSave(id);
  }

  async function selectNote(id: string) {
    const previousId = selectedId;

    setSelectedId(id);

    if (previousId && previousId !== id) {
      try {
        await flushNote(previousId);
      } catch (error) {
        console.error("Could not flush previous note:", error);
      }
    }
  }

  async function deleteNote() {
    if (!selectedId) return;

    const id = selectedId;

    clearNoteTimer(id);

    // Block new saves for this note.
    deletedRef.current.add(id);

    try {
      // Wait for an existing write before deleting the file.
      await queuesRef.current.get(id)?.catch(() => {});

      await remove(`${VAULT}/${id}.md`, FILE_OPTIONS);

      const remaining = notesRef.current.filter(
        (note) => note.id !== id
      );

      updateNotes(remaining);
      setSelectedId(remaining[0]?.id ?? null);

      dirtyRef.current.delete(id);
      versionsRef.current.delete(id);
      queuesRef.current.delete(id);

      setStatus("Note deleted");
    } catch (error) {
      deletedRef.current.delete(id);
      setStatus(`Delete failed: ${String(error)}`);
    }
  }

  const selectedNote = notes.find(
    (note) => note.id === selectedId
  );

  if (!loaded) {
    return <div className="loading">Loading notes...</div>;
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <h2>My Notes</h2>

        <button onClick={createNote}>+ New Note</button>

        <div className="note-list">
          {notes.map((note) => (
            <div
              key={note.id}
              className={`note-item ${
                selectedId === note.id ? "active" : ""
              }`}
              onClick={() => void selectNote(note.id)}
            >
              <div className="note-title">{note.title}</div>
              <div className="note-id">{note.id}</div>
            </div>
          ))}
        </div>
      </aside>


<main className="editor">
  {selectedNote ? (
    <>
      <div className="editor-header">
        <input
          className="title-input"
          value={selectedNote.title}
          onChange={(e) => renameNote(e.target.value)}
          placeholder="Note title"
        />

        <button
          className="delete-button"
          onClick={() => void deleteNote()}
        >
          Delete
        </button>
      </div>

      <div className="view-toolbar">
        <button
          className={viewMode === "edit" ? "selected" : ""}
          onClick={() => setViewMode("edit")}
        >
          Edit
        </button>

        <button
          className={viewMode === "split" ? "selected" : ""}
          onClick={() => setViewMode("split")}
        >
          Split
        </button>

        <button
          className={viewMode === "preview" ? "selected" : ""}
          onClick={() => setViewMode("preview")}
        >
          Preview
        </button>
      </div>

      <div className={`note-workspace ${viewMode}`}>
        {viewMode !== "preview" && (
          <textarea
            className="markdown-editor"
            value={selectedNote.content}
            onChange={(e) => updateNote(e.target.value)}
            placeholder="Start writing in Markdown..."
            spellCheck={false}
          />
        )}

        {viewMode !== "edit" && (
          <div className="markdown-preview">
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkMath]}
              rehypePlugins={[rehypeKatex]}
            >
              {selectedNote.content}
            </ReactMarkdown>
          </div>
        )}
      </div>
    </>
  ) : (
    <p>Create a note to get started.</p>
  )}

  <div className="status-bar">{status}</div>
</main>
    </div>
  );
}

export default App;