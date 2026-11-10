use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::Manager;
use tauri_plugin_fs::FsExt;
use base64::Engine;
use serde::Deserialize;
use std::fs;

#[tauri::command]
fn allow_notes_directory(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let directory = Path::new(&path);
    if !directory.is_absolute() || !directory.is_dir() {
        return Err("The notes folder must be an existing absolute directory".into());
    }
    app.fs_scope()
        .allow_directory(directory, true)
        .map_err(|error| error.to_string())
}

// Tauri packages externalBin sidecars next to the application executable.
// During development, the target-suffixed originals also live in src-tauri/binaries.
fn bundled_tool(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    let target = option_env!("TARGET").unwrap_or(if cfg!(target_arch = "aarch64") {
        "aarch64-apple-darwin"
    } else {
        "x86_64-apple-darwin"
    });
    let suffixed = format!("{name}-{target}");
    let executable_dir = std::env::current_exe()
        .map_err(|e| format!("Cannot locate application executable: {e}"))?
        .parent()
        .ok_or("Cannot locate application executable directory")?
        .to_path_buf();

    let mut candidates = vec![
        executable_dir.join(name),
        executable_dir.join(&suffixed),
        Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries").join(&suffixed),
    ];
    if let Ok(resources) = app.path().resource_dir() {
        candidates.push(resources.join(name));
        candidates.push(resources.join(&suffixed));
        candidates.push(resources.join("binaries").join(name));
        candidates.push(resources.join("binaries").join(&suffixed));
    }

    candidates.into_iter().find(|p| p.is_file()).ok_or_else(|| {
        format!("Bundled {name} executable was not found. Check bundle.externalBin and src-tauri/binaries/{suffixed}.")
    })
}

fn bundled_pdf_settings(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Ok(resources) = app.path().resource_dir() {
        candidates.push(resources.join("resources/pdf-settings.yaml"));
        candidates.push(resources.join("pdf-settings.yaml"));
    }
    candidates.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources/pdf-settings.yaml"),
    );
    candidates.into_iter().find(|p| p.is_file()).ok_or_else(|| {
        "Bundled pdf-settings.yaml not found. Check bundle.resources in tauri.conf.json.".into()
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PdfPhoto {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    png: String,
}

#[tauri::command]
async fn export_note_pdf(
    app: tauri::AppHandle,
    destination: String,
    markdown: String,
    photos: Vec<PdfPhoto>,
    source_width: f64,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let destination = destination.trim();
        let path = Path::new(destination);

        if !path.is_absolute() {
            return Err("PDF destination must be an absolute path".into());
        }

        if !path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
        {
            return Err("The export filename must end in .pdf".into());
        }

        let parent = path.parent().ok_or("Invalid PDF destination")?;

        if !parent.is_dir() {
            return Err("The PDF destination folder does not exist".into());
        }

        if !source_width.is_finite() || source_width <= 0.0 {
            return Err("Invalid editor width".into());
        }

        let pandoc = bundled_tool(&app, "pandoc")?;
        let typst = bundled_tool(&app, "typst")?;
        let settings = bundled_pdf_settings(&app)?;

        // Temporary files are removed automatically on success or failure.
        let temp = tempfile::Builder::new()
            .prefix("notes-pdf-")
            .tempdir_in(parent)
            .map_err(|e| format!("Could not create temporary directory: {e}"))?;

        let typst_path = temp.path().join("document.typ");

        // First convert Markdown to Typst, preserving the existing
        // Pandoc defaults and Markdown formatting.
        let mut child = Command::new(&pandoc)
            .arg("--from=markdown+tex_math_dollars")
            .arg("--to=typst")
            .arg("--defaults")
            .arg(&settings)
            .arg("-V")
            .arg("papersize:us-letter")
            .arg("--output")
            .arg(&typst_path)
            .current_dir(parent)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not start Pandoc: {e}"))?;

        {
            let mut stdin = child.stdin.take()
                .ok_or("Could not open Pandoc input")?;

            stdin.write_all(markdown.as_bytes())
                .map_err(|e| format!("Could not send Markdown: {e}"))?;
        }

        let output = child.wait_with_output()
            .map_err(|e| format!("Pandoc failed: {e}"))?;

        if !output.status.success() {
            return Err(format!(
                "Pandoc conversion failed:\n{}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }

        let document = fs::read_to_string(&typst_path)
            .map_err(|e| format!("Could not read generated Typst: {e}"))?;

        // US Letter with 1-inch margins.
        // Content width = 6.5 inches.
        // Content height = 9 inches.
        let scale = 6.5 / source_width;
        let page_height = 9.0_f64;

        let mut overlays = String::new();
        let mut last_photo_page = 0usize;

        // Group image placement instructions by PDF page.
        let mut pages: Vec<Vec<String>> = Vec::new();

        for (index, photo) in photos.iter().enumerate() {
            if !photo.x.is_finite()
                || !photo.y.is_finite()
                || !photo.width.is_finite()
                || !photo.height.is_finite()
                || photo.width <= 0.0
                || photo.height <= 0.0
            {
                return Err(format!("Invalid dimensions for photo {}", index + 1));
            }

            let bytes = base64::engine::general_purpose::STANDARD
                .decode(&photo.png)
                .map_err(|e| format!("Invalid photo data: {e}"))?;

            let filename = format!("photo-{index}.png");
            let image_path = temp.path().join(&filename);

            fs::write(&image_path, bytes)
                .map_err(|e| format!("Could not write temporary photo: {e}"))?;

            let x = 1.0 + photo.x * scale;
            let y = photo.y * scale;
            let width = photo.width * scale;
            let height = photo.height * scale;

            // Images can extend across PDF page boundaries.
            // Repeat the image on each intersected page, shifted so
            // the page itself clips the overflow.
            let first_page = (y / page_height).floor().max(0.0) as usize;
            let last_page =
                ((y + height) / page_height).ceil().max(1.0) as usize - 1;

            if last_page > 999 {
                return Err("Photo position exceeds the PDF page limit".into());
            }

            last_photo_page = last_photo_page.max(last_page);

            while pages.len() <= last_page {
                pages.push(Vec::new());
            }

            for page in first_page..=last_page {
                let local_y = 1.0 + y - page as f64 * page_height + 0.25;
                pages[page].push(format!(
                "place(top + left, dx: {x:.5}in, dy: {local_y:.5}in, image(\"{filename}\", width: {width:.5}in, height: {height:.5}in))"
                ));
            }
        }

        // Render images in the foreground so they float over text,
        // matching the behavior of the React photo overlays.
        if !photos.is_empty() {
            overlays.push_str(
                "#set page(foreground: context {\n\
                 let page_number = counter(page).get().first()\n"
            );

            for (page, commands) in pages.iter().enumerate() {
                if commands.is_empty() {
                    continue;
                }

                overlays.push_str(&format!(
                    "if page_number == {} {{\n",
                    page + 1
                ));

                for command in commands {
                    overlays.push_str("  ");                   
                    overlays.push_str(command);
                    overlays.push('\n');
                }

                overlays.push_str("}\n");
            }

            overlays.push_str("})\n\n");
        }

        // Ensure the document has enough pages for photos extending
        // below the end of the Markdown content.
        //
        // This is a minimum-page approximation: if Markdown already
        // spans multiple pages, extra trailing pages can result.
        let mut final_document = format!("{overlays}{document}");

        if !photos.is_empty() && last_photo_page > 0 {
            final_document.push_str("\n\n");
            for _ in 0..last_photo_page {
                final_document.push_str("\n#pagebreak()\n");
            }
        }

        fs::write(&typst_path, final_document)
            .map_err(|e| format!("Could not prepare PDF layout: {e}"))?;

        let result = Command::new(&typst)
            .arg("compile")
            .arg(&typst_path)
            .arg(path)
            .current_dir(temp.path())
            .output()
            .map_err(|e| format!("Could not start Typst: {e}"))?;

        if !result.status.success() {
            return Err(format!(
                "Typst PDF export failed:\n{}",
                String::from_utf8_lossy(&result.stderr)
            ));
        }

        if !path.is_file() {
            return Err("PDF export completed but no file was created".into());
        }

        Ok(())
    })
    .await
    .map_err(|e| format!("PDF export task failed: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            allow_notes_directory,
            export_note_pdf
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}