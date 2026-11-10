import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { BaseDirectory, exists, mkdir, readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import "./FloatingPhotos.css";

type Crop = { x: number; y: number; width: number; height: number };
type Photo = {
  id: string;
  src: string;
  x: number;
  y: number;
  width: number;
  height: number;
  crop?: Crop;
};
type Props = {
  noteId: string;
  storageRoot: string;
  editorTarget: HTMLElement | null;
  previewTarget: HTMLElement | null;
};
const DIRECTORY = "photo-overlays";
const FULL_CROP: Crop = { x: 0, y: 0, width: 1, height: 1 };
// Internal clipboard shared by notes while the app is open.
let photoClipboard: Photo | null = null;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export default function FloatingPhotos({ noteId, storageRoot, editorTarget, previewTarget }: Props) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [photoMenu, setPhotoMenu] = useState<{ x: number; y: number } | null>(null);
  const imageClipboardArmed = useRef(false);
  const [cropId, setCropId] = useState<string | null>(null);
  const [draftCrop, setDraftCrop] = useState<Crop>(FULL_CROP);
  const [cropDimensions] = useState({ width: 1, height: 1 });
  const inputRef = useRef<HTMLInputElement>(null);
  const photosRef = useRef<Photo[]>([]);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const undoStack = useRef<Photo[][]>([]);
  const redoStack = useRef<Photo[][]>([]);
  const savedSnapshot = useRef<Photo[]>([]);
  const clonePhotos = (items: Photo[]): Photo[] => items.map(p => ({
    ...p, crop: p.crop ? { ...p.crop } : undefined,
  }));
  const dragRef = useRef<{
    id: string;
    mode: "move" | "resize" | "crop";
    edge?: "left" | "right" | "top" | "bottom";    x: number;
    y: number;
    photo: Photo;
  } | null>(null);
  const cropDragRef = useRef<{
    corner: "tl" | "tr" | "bl" | "br" | "move";
    startX: number;
    startY: number;
    crop: Crop;
  } | null>(null);

  const options = storageRoot ? {} : { baseDir: BaseDirectory.AppData };
  const path = (relative: string) => storageRoot
    ? `${storageRoot.replace(/\/$/, "")}/${relative}` : relative;
  const filePath = path(`${DIRECTORY}/${noteId}.json`);

  function update(next: Photo[]) {
    photosRef.current = next;
    setPhotos(next);
  }
  function save(next: Photo[], recordHistory = true) {
    if (recordHistory && JSON.stringify(savedSnapshot.current) !== JSON.stringify(next)) {
      undoStack.current.push(clonePhotos(savedSnapshot.current));
      if (undoStack.current.length > 100) undoStack.current.shift();
      redoStack.current = [];
    }
    savedSnapshot.current = clonePhotos(next);
    const snapshot = JSON.stringify(next);
    saveQueue.current = saveQueue.current.catch(() => {}).then(async () => {
      await mkdir(path(DIRECTORY), { ...options, recursive: true });
      await writeTextFile(filePath, snapshot, options);
    }).then(() => setError("")).catch((e) => setError(`Photo save failed: ${String(e)}`));
  }
  useEffect(() => {
    let cancelled = false;
    setReady(false);
    undoStack.current = [];
    redoStack.current = [];
    savedSnapshot.current = [];
    setSelected(null);
    setPhotoMenu(null);
    setCropId(null);
    async function load() {
      try {
        const data = (await exists(filePath, options))
          ? JSON.parse(await readTextFile(filePath, options)) : [];
        if (!Array.isArray(data)) throw Error("Invalid photo file");
        if (!cancelled) { update(data); savedSnapshot.current = clonePhotos(data); setReady(true); }
      } catch (e) {
        if (!cancelled) setError(`Could not load photos: ${String(e)}`);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [filePath]);

  async function imageSize(src: string): Promise<{ width: number; height: number }> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => reject(new Error("Could not read image dimensions"));
      img.src = src;
    });
  }

  async function importPhotos(event: ChangeEvent<HTMLInputElement>) {
    if (!ready) return;
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    for (const file of files) {
      if (!file.type.startsWith("image/")) continue;
      if (file.size > 3 * 1024 * 1024) { setError("Each image must be smaller than 3 MB."); continue; }
      if (photosRef.current.length >= 8) { setError("Maximum 8 images per note."); break; }
      try {
        const src = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        const size = await imageSize(src);
        if (!size.width || !size.height) throw new Error("Invalid image size");
        const photo: Photo = {
          id: crypto.randomUUID(), src,
          x: 50 + photosRef.current.length * 20,
          y: 70 + photosRef.current.length * 20,
          width: 240, height: 240 * size.height / size.width,
        };
        const next = [...photosRef.current, photo];
        update(next); save(next);
        setSelected(photo.id);
        imageClipboardArmed.current = true;
      } catch (e) { setError(`Image import failed: ${String(e)}`); }
    }
  }

  // Import images supplied by the operating-system clipboard. Browser/WebKit
  // exposes screenshots and copied image files as image File objects.
  async function importClipboardImages(files: File[]) {
    for (const file of files) {
      if (!file.type.startsWith("image/")) continue;
      if (file.size > 3 * 1024 * 1024) {
        setError("Each image must be smaller than 3 MB.");
        continue;
      }
      if (photosRef.current.length >= 8) {
        setError("Maximum 8 images per note.");
        break;
      }
      try {
        const src = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        const size = await imageSize(src);
        if (!size.width || !size.height) throw new Error("Invalid image size");
        const photo: Photo = {
          id: crypto.randomUUID(), src,
          x: 50 + photosRef.current.length * 20,
          y: 70 + photosRef.current.length * 20,
          width: 240, height: 240 * size.height / size.width,
        };
        const next = [...photosRef.current, photo];
        update(next); save(next); setSelected(photo.id);
        imageClipboardArmed.current = true;
      } catch (e) {
        setError(`Image paste failed: ${String(e)}`);
      }
    }
  }

  function startDrag(
    event: ReactPointerEvent<HTMLDivElement>,
    photo: Photo,
    mode: "move" | "resize" | "crop",
    edge?: "left" | "right" | "top" | "bottom"
  ) {
    if (event.button !== 0) return;

    event.preventDefault();
    event.stopPropagation();

    setSelected(photo.id);
    imageClipboardArmed.current = true;

    dragRef.current = {
      id: photo.id,
      mode,
      edge,
      x: event.clientX,
      y: event.clientY,
      photo: {
        ...photo,
        crop: { ...(photo.crop ?? FULL_CROP) },
      },
    };

    const element = event.currentTarget.closest(
      ".floating-photo"
    ) as HTMLElement | null;

    element?.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;

    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;

    update(
      photosRef.current.map((photo) => {
        if (photo.id !== drag.id) return photo;

        const original = drag.photo;

        if (drag.mode === "move") {
          return {
            ...photo,
            x: Math.max(0, original.x + dx),
            y: Math.max(0, original.y + dy),
          };
        }

        if (drag.mode === "resize") {
          const ratio = original.width / original.height;
          const width = Math.max(60, original.width + dx);

          return {
            ...photo,
            width,
            height: width / ratio,
          };
        }

        if (drag.mode === "crop") {
          const c = original.crop ?? FULL_CROP;

          const minSize = 30;

          let left = 0;
          let top = 0;
          let right = original.width;
          let bottom = original.height;

          switch (drag.edge) {
            case "left":
              left = clamp(
                dx,
                -original.x,
                original.width - minSize
              );
              break;

            case "right":
              right = clamp(
                original.width + dx,
                minSize,
                original.width / c.width * (1 - c.x)
              );
              break;

            case "top":
              top = clamp(
                dy,
                -original.y,
                original.height - minSize
              );
              break;

            case "bottom":
              bottom = clamp(
                original.height + dy,
                minSize,
                original.height / c.height * (1 - c.y)
              );
              break;
          }

          // Prevent cropping beyond the original image.
          const maxLeft = -(c.x / c.width) * original.width;
          const maxTop = -(c.y / c.height) * original.height;

          left = Math.max(left, maxLeft);
          top = Math.max(top, maxTop);

          const newWidth = right - left;
          const newHeight = bottom - top;

          return {
            ...photo,
            x: original.x + left,
            y: original.y + top,
            width: newWidth,
            height: newHeight,
            crop: {
              x: c.x + (left / original.width) * c.width,
              y: c.y + (top / original.height) * c.height,
              width: (newWidth / original.width) * c.width,
              height: (newHeight / original.height) * c.height,
            },
          };
        }

        return photo;
      })
    );
  }

  function finishDrag() {
    if (!dragRef.current) return;
    dragRef.current = null;
    save(photosRef.current);
  }
  useEffect(() => {
    function handleOutsideClick(event: globalThis.PointerEvent) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!target.closest(".photo-context-menu")) setPhotoMenu(null);
      if (!target.closest(".floating-photo, .photo-context-menu, .photo-crop-dialog")) {
        setSelected(null);
        setPhotoMenu(null);
        imageClipboardArmed.current = false;
      }
    }
    document.addEventListener("pointerdown", handleOutsideClick);
    return () => document.removeEventListener("pointerdown", handleOutsideClick);
  }, []);
  function deleteSelected() {
    if (!selected) return;
    const next = photosRef.current.filter(p => p.id !== selected);
    update(next); save(next); setSelected(null); imageClipboardArmed.current = true;
  }

  function undoPhoto() {
    const previous = undoStack.current.pop();
    if (!previous) return;
    redoStack.current.push(clonePhotos(photosRef.current));
    update(clonePhotos(previous));
    save(previous, false);
    setSelected(null);
    imageClipboardArmed.current = true;
  }

  function redoPhoto() {
    const next = redoStack.current.pop();
    if (!next) return;
    undoStack.current.push(clonePhotos(photosRef.current));
    update(clonePhotos(next));
    save(next, false);
    setSelected(null);
    imageClipboardArmed.current = true;
  }

  function copySelected() {
    const photo = photosRef.current.find(p => p.id === selected);
    if (!photo) return;
    photoClipboard = { ...photo, crop: photo.crop ? { ...photo.crop } : undefined };
    imageClipboardArmed.current = true;
  }

  function cutSelected() {
    const photo = photosRef.current.find(p => p.id === selected);
    if (!photo) return;
    photoClipboard = { ...photo, crop: photo.crop ? { ...photo.crop } : undefined };
    imageClipboardArmed.current = true;
    const next = photosRef.current.filter(p => p.id !== photo.id);
    update(next); save(next); setSelected(null);
  }

  function pastePhoto() {
    if (!ready || !photoClipboard) return;
    if (photosRef.current.length >= 8) {
      setError("Maximum 8 images per note.");
      return;
    }
    const source = photoClipboard;
    const photo: Photo = {
      ...source,
      id: crypto.randomUUID(),
      x: source.x + 24,
      y: source.y + 24,
      crop: source.crop ? { ...source.crop } : undefined,
    };
    const next = [...photosRef.current, photo];
    update(next); save(next); setSelected(photo.id);
    imageClipboardArmed.current = true;
    // Offset successive pastes so each new image remains visible.
    photoClipboard = { ...source, x: photo.x, y: photo.y };
  }

  function duplicateSelected() {
    const photo = photosRef.current.find(p => p.id === selected);
    if (!photo || photosRef.current.length >= 8) {
      if (photo) setError("Maximum 8 images per note.");
      return;
    }
    const duplicate: Photo = {
      ...photo, id: crypto.randomUUID(), x: photo.x + 24, y: photo.y + 24,
      crop: photo.crop ? { ...photo.crop } : undefined,
    };
    const next = [...photosRef.current, duplicate];
    update(next); save(next); setSelected(duplicate.id);
    imageClipboardArmed.current = true;
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") { setPhotoMenu(null); return; }
      if (!ready || cropId) return;
      const target = event.target;
      const editing = target instanceof HTMLElement &&
        (target.isContentEditable || !!target.closest('input, textarea, [contenteditable="true"], [role="textbox"]'));
      const command = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      // In Split mode, the Markdown editor can remain focused after selecting
      // a floating photo. Selection takes priority over stale text focus.
      // After Cut, keep image paste armed until the user clicks elsewhere.
      const imageActive = Boolean(selected) || imageClipboardArmed.current;
      if (editing && !imageActive) return;
      if (command && key === "z" && imageActive && !event.shiftKey && undoStack.current.length) {
        event.preventDefault(); undoPhoto();
      }
      else if (command && ((key === "z" && event.shiftKey) || key === "y") && imageActive && redoStack.current.length) {
        event.preventDefault(); redoPhoto();
      }
      else if (command && key === "c" && selected) { event.preventDefault(); copySelected(); }
      else if (command && key === "x" && selected) { event.preventDefault(); cutSelected(); }
      else if (command && key === "d" && selected) { event.preventDefault(); duplicateSelected(); }
      else if (!command && selected && (key === "delete" || key === "backspace")) {
        event.preventDefault(); deleteSelected();
      }
    }
    // Capture shortcuts before the editor or app-level handlers consume Cmd+Z.
    function onPaste(event: ClipboardEvent) {
      if (!ready || cropId || event.defaultPrevented) return;
      const clipboard = event.clipboardData;
      if (!clipboard) return;
      const imageFiles = Array.from(clipboard.items)
        .filter(item => item.kind === "file" && item.type.startsWith("image/"))
        .map(item => item.getAsFile())
        .filter((file): file is File => file !== null);
      // Some clipboard providers expose files without corresponding items.
      if (!imageFiles.length) imageFiles.push(...Array.from(clipboard.files).filter(file => file.type.startsWith("image/")));
      if (imageFiles.length) {
        event.preventDefault();
        event.stopPropagation();
        void importClipboardImages(imageFiles);
        return;
      }
      const target = event.target;
      const editing = target instanceof HTMLElement &&
        (target.isContentEditable || !!target.closest('input, textarea, [contenteditable="true"], [role="textbox"]'));
      if (photoClipboard && (!editing || selected || imageClipboardArmed.current)) {
        event.preventDefault();
        event.stopPropagation();
        pastePhoto();
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("paste", onPaste, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("paste", onPaste, true);
    };
  }, [ready, selected, cropId]);

  function applyCrop(crop: Crop) {
    const photo = photosRef.current.find(p => p.id === cropId);
    if (!photo) return;
    const ratio = (cropDimensions.height * crop.height) / (cropDimensions.width * crop.width);
    const next = photosRef.current.map(p => p.id === photo.id
      ? { ...p, crop, height: p.width * ratio } : p);
    update(next); save(next); setCropId(null);
  }
  function startCropDrag(event: ReactPointerEvent<HTMLDivElement>, corner: "tl" | "tr" | "bl" | "br" | "move") {
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    cropDragRef.current = { corner, startX: event.clientX, startY: event.clientY, crop: { ...draftCrop } };
    (event.currentTarget.closest(".photo-crop-stage") as HTMLElement)?.setPointerCapture(event.pointerId);
  }
  function moveCropDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = cropDragRef.current;
    if (!drag) return;
    const stage = event.currentTarget.getBoundingClientRect();
    const dx = (event.clientX - drag.startX) / stage.width;
    const dy = (event.clientY - drag.startY) / stage.height;
    const c = drag.crop;
    const minimum = 0.05;
    if (drag.corner === "move") {
      setDraftCrop({ ...c, x: clamp(c.x + dx, 0, 1 - c.width), y: clamp(c.y + dy, 0, 1 - c.height) });
      return;
    }
    let l = c.x, t = c.y, r = c.x + c.width, b = c.y + c.height;
    if (drag.corner.includes("l")) l = clamp(c.x + dx, 0, r - minimum);
    if (drag.corner.includes("r")) r = clamp(c.x + c.width + dx, l + minimum, 1);
    if (drag.corner.includes("t")) t = clamp(c.y + dy, 0, b - minimum);
    if (drag.corner.includes("b")) b = clamp(c.y + c.height + dy, t + minimum, 1);
    setDraftCrop({ x: l, y: t, width: r - l, height: b - t });
  }

  const maxBottom = Math.max(0, ...photos.map(p => p.y + p.height + 35));
  function renderPhotos() {
    return <>
      <div className="floating-photo-content">
        {ready && photos.map(photo => {
          const c = photo.crop ?? FULL_CROP;
          return <div key={photo.id} data-photo-id={photo.id}
            className={`floating-photo ${selected === photo.id ? "selected" : ""}`}
            style={{ left: photo.x, top: photo.y, width: photo.width, height: photo.height }}
            onPointerDown={e => {

            if (
              (e.target as HTMLElement).closest(
                ".photo-resize, .photo-edge-crop"
              )
            ) return;

              startDrag(e, photo, "move");
            }}
            onContextMenu={e => {
              e.preventDefault();
              e.stopPropagation();
              setSelected(photo.id);
              imageClipboardArmed.current = true;
              setPhotoMenu({
                x: Math.max(8, Math.min(e.clientX, window.innerWidth - 180)),
                y: Math.max(8, Math.min(e.clientY, window.innerHeight - 290)),
              });
            }}
            onPointerMove={moveDrag} onPointerUp={finishDrag} onPointerCancel={finishDrag}>
            <div className="photo-image-clip">
              <img src={photo.src} alt="Note attachment" draggable={false}
                style={{
                  position: "absolute", width: `${100 / c.width}%`, height: `${100 / c.height}%`,
                  left: `${-c.x / c.width * 100}%`, top: `${-c.y / c.height * 100}%`,
                }}
                onLoad={event => {
                  const img = event.currentTarget;
                  const ratio = (img.naturalHeight * c.height) / (img.naturalWidth * c.width);
                  if (!Number.isFinite(ratio) || ratio <= 0 || dragRef.current) return;
                  const height = photo.width * ratio;
                  if (Math.abs(photo.height - height) > 1) {
                    const next = photosRef.current.map(p => p.id === photo.id ? { ...p, height } : p);
                    update(next); save(next);
                  }
                }} />
            </div>
            {/* Crop handles */}
            {selected === photo.id && (
              <>
                {(["left", "right", "top", "bottom"] as const).map(
                  (edge) => (
                    <div
                      key={edge}
                      className={`photo-edge-crop ${edge}`}
                      onPointerDown={(event) =>
                        startDrag(event, photo, "crop", edge)
                      }
                    />
                  )
                )}
              </>
            )}

            {/* Resize handle */}
            <div
              className="photo-resize"
              onPointerDown={(event) =>
                startDrag(event, photo, "resize")
              }
            />
          </div>;
        })}
      </div>
      {/* Extends native scroll range for images placed below short text. */}
      <div aria-hidden="true" className="photo-scroll-spacer" style={{ height: maxBottom }} />
    </>;
  }
  const cropPhoto = photos.find(p => p.id === cropId);
  useEffect(() => {
    function handleImportPhoto() {
      if (ready) inputRef.current?.click();
    }

    window.addEventListener("notes:import-photo", handleImportPhoto);

    return () => {
      window.removeEventListener("notes:import-photo", handleImportPhoto);
    };
  }, [ready]);
  return <>
    {photoMenu && selected && createPortal(
      <div
        className="photo-context-menu"
        role="menu"
        onContextMenu={e => e.preventDefault()}
        onPointerDown={e => e.stopPropagation()}
        style={{
          position: "fixed", left: photoMenu.x, top: photoMenu.y,
          zIndex: 100000, minWidth: 168, padding: 5,
          borderRadius: 9, background: "#252a35", color: "#f2f3f7",
          border: "1px solid #454b59", boxShadow: "0 10px 28px #0008",
          display: "flex", flexDirection: "column", gap: 2,
        }}
      >
        {([
          ["Copy", copySelected, false],
          ["Cut", cutSelected, false],
          ["Paste", pastePhoto, !photoClipboard],
          ["Duplicate", duplicateSelected, false],
          ["Undo", undoPhoto, !undoStack.current.length],
          ["Redo", redoPhoto, !redoStack.current.length],
          ["Delete Photo", deleteSelected, false],
        ] as const).map(([label, action, disabled]) => (
          <button key={label} type="button" role="menuitem" disabled={disabled}
            onClick={() => { action(); setPhotoMenu(null); }}
            style={{
              textAlign: "left", padding: "7px 10px", border: 0,
              borderRadius: 5, background: "transparent", color: "inherit",
              cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.4 : 1,
            }}
            onMouseEnter={e => { if (!disabled) e.currentTarget.style.background = "#3b4354"; }}
            onMouseLeave={e => { e.currentTarget.style.background = "transparent"; }}
          >{label}</button>
        ))}
      </div>, document.body
    )}
    <input ref={inputRef} type="file" accept="image/*" multiple hidden onChange={importPhotos} />
    {editorTarget && createPortal(renderPhotos(), editorTarget)}
    {previewTarget && createPortal(renderPhotos(), previewTarget)}
    {error && <div className="photo-error">{error}</div>}
    {cropPhoto && createPortal(<div className="photo-crop-backdrop" onPointerDown={e => {
      if (e.target === e.currentTarget) setCropId(null);
    }}>
      <div className="photo-crop-dialog" role="dialog" aria-modal="true" aria-label="Crop image">
        <h3>Crop photo</h3>
        <p>Drag the corners to crop, or drag inside the rectangle to move the crop.</p>
        <div className="photo-crop-stage" onPointerMove={moveCropDrag}
          onPointerUp={() => { cropDragRef.current = null; }}
          onPointerCancel={() => { cropDragRef.current = null; }}>
          <img src={cropPhoto.src} alt="Crop preview" draggable={false} />
          <div className="photo-crop-selection" style={{
            left: `${draftCrop.x * 100}%`, top: `${draftCrop.y * 100}%`,
            width: `${draftCrop.width * 100}%`, height: `${draftCrop.height * 100}%`,
          }} onPointerDown={e => startCropDrag(e, "move")}>
            {(["tl", "tr", "bl", "br"] as const).map(corner =>
              <div key={corner} className={`photo-crop-handle ${corner}`}
                onPointerDown={e => startCropDrag(e, corner)} />)}
          </div>
        </div>
        <div className="photo-crop-actions">
          <button type="button" onClick={() => applyCrop(FULL_CROP)}>Reset crop</button>
          <button type="button" onClick={() => setCropId(null)}>Cancel</button>
          <button type="button" onClick={() => applyCrop(draftCrop)}>Apply crop</button>
        </div>
      </div>
    </div>, document.body)}
  </>;
}