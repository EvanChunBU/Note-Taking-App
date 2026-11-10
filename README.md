# Note-Taking-App

A local-first desktop note-taking app for macOS, built with **Tauri v2**, **React**, **TypeScript**, and **CSS**. Write notes in Markdown, organize them into folders, explore connections in an interactive graph, and work with movable images on the page.

## Features

- **Markdown editing and live preview** with GitHub Flavored Markdown and KaTeX math rendering
- **Edit, Split, and Preview modes**
- **Nested folders** and drag-and-drop organization for notes and folders
- **Graph View** with draggable note nodes, global and local views, search, and relationship filters
- **Wiki links** (`[[Note Title]]`) for explicit note-to-note connections
- **Automatic graph relationships** based on shared folders and overlapping note content
- **Floating images** that can be moved, resized, and cropped
- **Image editing shortcuts** for copying, cutting, pasting, duplicating, and undo/redo, plus a right-click context menu
- **Clipboard image pasting** from supported macOS image clipboard sources
- **PDF export** using Pandoc and Typst; exporting from Edit or Split mode temporarily uses the Preview layout
- **Local storage** of notes and image overlays, with autosaving
- **Dark-themed interface** with breadcrumbs and folder hierarchy guides

## Graph View

Explore your notes through an interactive, Obsidian-inspired network visualization.

### Note Connections

- **Wiki links:** Type `[[Note Title]]` inside a note to manually create a connection.
- **Same folder:** Automatically connect notes belonging to the same folder.
- **Similar content:** Identify relationships between notes based on shared content.
- **Global graph:** Display connections across your entire note collection.
- **Local graph:** Focus on the selected note and its connections.

### Graph Appearance and Navigation

- Drag nodes to reposition them.
- Zoom and pan to navigate the graph.
- Click a node to open its corresponding note.
- Search for notes and filter displayed connections.
- Nodes are colored according to their folder.
- Node size reflects the number of connections.

### Graph Physics

Customize the graph's force-directed layout using four adjustable settings:

| Setting | Default | Description |
|---|---|---|
| Center Force | 100 | Pulls nodes toward the graph's center |
| Repel Force | 10 | Pushes nodes away from each other |
| Link Force | 50 | Controls attraction between connected notes |
| Link Distance | 30 | Controls the preferred spacing between connected notes |

Physics adjustments update the graph in real time and are saved locally. Use **Reset physics** to restore the default settings.

### Graph Limitations

- Automatic content relationships use text similarity rather than AI-based semantic understanding.
- Wiki links create graph connections, but clickable wiki links in the Markdown editor and preview are not yet implemented.

## Tech Stack

| Category | Languages & Technologies |
|---|---|
| Frontend | TypeScript, React, HTML, CSS |
| Backend | Rust |
| Desktop Framework | Tauri v2 |
| Build Tools | Vite, Node.js, npm, Cargo |
| Note Formatting | Markdown, GitHub Flavored Markdown (GFM), KaTeX |
| PDF Export | Pandoc, Typst |
| Data Storage | Local filesystem, JSON |
| Setup Automation | Bash |

### Primary Languages

- **TypeScript** — Frontend logic, note editing, and user interactions.
- **Rust** — Native backend functionality and PDF generation integration.
- **CSS** — Application styling and layout.
- **HTML** — Frontend document structure.
- **Bash** — Installation and setup scripts.

## Requirements

- macOS (the PDF setup script currently targets Apple Silicon and Intel Macs)
- Node.js and npm
- Rust and the prerequisites for [Tauri v2](https://v2.tauri.app/start/prerequisites/)
- [Homebrew](https://brew.sh/) for the PDF tools setup

## Getting started

Clone the repository:

```bash
git clone git@github.com:EvanChunBU/Note-Taking-App.git
cd Note-Taking-App
```

Install JavaScript dependencies:

```bash
npm install
```

Install the PDF export tools:

```bash
chmod +x scripts/setup-binaries.sh
./scripts/setup-binaries.sh
```

Start the app in development mode:

```bash
npm run tauri dev
```

> **Note:** Tauri's development server uses port `1420`. If the port is already in use, check whether another instance of the app is running before starting a second one.

## PDF export

PDF generation uses **Pandoc** and **Typst**, bundled as Tauri sidecar executables during development.

The binaries are intentionally excluded from Git because they can exceed GitHub's file-size limits. After cloning, run:

```bash
./scripts/setup-binaries.sh
```

The script installs Pandoc and Typst using Homebrew if needed and places the executables in `src-tauri/binaries/` with the names expected by the Tauri project.

When exporting a PDF, the app uses its Preview-mode layout even if you initiated the export from Edit or Split mode, then returns to your previous mode.

**Distribution note:** The setup script is intended for local macOS development. A packaged release should verify that its bundled executables are portable and compatible with its target architecture; simply copying Homebrew executables is not a guaranteed standalone distribution strategy.

## Graph View and note links

Open **Graph View** from the sidebar to visualize connections between notes. Each node represents a note, and edges represent relationships.

- **Manual links:** Type `[[Note Title]]` in a note to link it to another note with that title. For example, a note about probability can contain `[[Expected Value]]`.
- **Automatic relationships:** The graph can also connect notes that share folders or have overlapping content. These inferred relationships are distinct from explicit wiki links and do not modify note text.
- **Global graph:** Explore connections across the note collection.
- **Local graph:** Focus on the selected note and its nearby connections.
- **Explore:** Pan, zoom, drag nodes, search for notes, and click a node to open it. Use the graph controls to filter relationships or hide isolated notes.

**Current limitations:** Wiki-link syntax creates graph connections, but it does not yet provide clickable links in the Markdown editor/preview or `[[` autocomplete. Automatic content connections use word overlap rather than AI semantic similarity. For reliable manual links, use the exact title of an existing note.

## Working with images

Import images into a note and click an image to select or manipulate it. Right-click an image to open its editing menu.

| Shortcut (macOS) | Action |
| --- | --- |
| `⌘C` | Copy selected image |
| `⌘X` | Cut selected image |
| `⌘V` | Paste copied image |
| `⌘D` | Duplicate selected image |
| `⌘Z` | Undo image edit |
| `⌘⇧Z` | Redo image edit |
| `Delete` | Delete selected image |

Image shortcuts depend on image selection and keyboard focus. Normal text shortcuts remain available while editing Markdown. You can also try pasting screenshots or copied images from other macOS apps using `⌘V`. Availability depends on how the source app exposes the image to the macOS webview clipboard; copying an image file in Finder may behave differently. Normal text pasting remains available in the Markdown editor.

## Project layout

```text
Note-Taking-App/
├── src/
│   ├── App.tsx                 # Main application UI and interactions
│   ├── App.css                 # Application styling
│   └── components/
│       ├── FloatingPhotos.tsx  # Floating image management
│       ├── FloatingPhotos.css  # Floating image styling
│       ├── GraphView.tsx       # Interactive note relationship graph
│       └── GraphView.css       # Graph styling
├── src-tauri/                 # Tauri / Rust backend
│   └── binaries/              # Local PDF tool executables (gitignored)
├── scripts/
│   └── setup-binaries.sh      # Local PDF tools setup
└── package.json
```

## Development

```bash
npm run tauri dev
```

To commit changes:

```bash
git add .
git commit -m "Describe your changes"
git push
```

Before committing, check `git status` and avoid committing generated build files, local secrets, or large PDF tool binaries.

## Current scope

This project is under active development. The setup instructions focus on **macOS development**, not a finalized cross-platform release or installer.

## License

Note-Taking-App is free for personal, educational, and other noncommercial use.

You are welcome to download, modify, and redistribute the application or modified versions **for free**, provided you retain the original copyright notice and license.

**Commercial use, resale, and commercial redistribution are prohibited without prior written permission.**

Copyright © 2026 EvanChunBU. All rights reserved.

See [LICENSE](LICENSE) for the complete terms.
