
#!/bin/bash
set -euo pipefail

# Go to the project's root directory
cd "$(dirname "$0")/.."

# Create the binaries directory
mkdir -p src-tauri/binaries

# Detect macOS architecture
ARCH="$(uname -m)"

if [ "$ARCH" = "arm64" ]; then
  TARGET="aarch64-apple-darwin"
elif [ "$ARCH" = "x86_64" ]; then
  TARGET="x86_64-apple-darwin"
else
  echo "Unsupported architecture: $ARCH"
  exit 1
fi

# Ensure Homebrew is installed
if ! command -v brew >/dev/null 2>&1; then
  echo "Homebrew is required: https://brew.sh"
  exit 1
fi

# Install Pandoc if needed
if ! command -v pandoc >/dev/null 2>&1; then
  brew install pandoc
fi

# Install Typst if needed
if ! command -v typst >/dev/null 2>&1; then
  brew install typst
fi

# Copy executables into Tauri's sidecar directory
if [ ! -f "src-tauri/binaries/pandoc-$TARGET" ]; then
  cp "$(command -v pandoc)" "src-tauri/binaries/pandoc-$TARGET"
fi

if [ ! -f "src-tauri/binaries/typst-$TARGET" ]; then
  cp "$(command -v typst)" "src-tauri/binaries/typst-$TARGET"
fi

# Make executables runnable
chmod +x "src-tauri/binaries/pandoc-$TARGET"
chmod +x "src-tauri/binaries/typst-$TARGET"

echo "PDF export binaries installed successfully!"

