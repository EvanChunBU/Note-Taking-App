use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::Manager;
use tauri_plugin_fs::FsExt;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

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

#[tauri::command]
async fn export_note_pdf(
    app: tauri::AppHandle,
    destination: String,
    title: String,
    markdown: String,
    // Accept the existing frontend payload without requiring changes to App.tsx.
    equations: Option<Vec<serde_json::Value>>,
) -> Result<(), String> {
    let _ = (title, equations);
    tauri::async_runtime::spawn_blocking(move || {
        let destination = destination.trim();
        let path = Path::new(destination);
        if !path.is_absolute() {
            return Err(format!("PDF destination must be an absolute path: {destination:?}"));
        }
        if !path.extension().and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("pdf")) {
            return Err("The export filename must end in .pdf".into());
        }
        let parent = path.parent().ok_or("Invalid PDF destination")?;
        if !parent.is_dir() {
            return Err("The PDF destination folder does not exist".into());
        }

        let pandoc = bundled_tool(&app, "pandoc")?;
        let typst = bundled_tool(&app, "typst")?;
        let settings = bundled_pdf_settings(&app)?;

        // Give Pandoc an absolute path to the bundled Typst executable.
        // This avoids relying on the user's PATH or Homebrew installation.
        let mut child = Command::new(&pandoc)
            .arg("--from=markdown+tex_math_dollars")
            .arg("--to=typst")
            .arg(format!("--pdf-engine={}", typst.display()))
            .arg("--defaults")
            .arg(&settings)
            .arg("-V")
            .arg("papersize:us-letter")
            .arg("--output")
            .arg(path)
            .current_dir(parent)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not start bundled Pandoc ({}): {e}", pandoc.display()))?;

        {
            let mut stdin = child.stdin.take().ok_or("Could not open Pandoc input")?;
            stdin.write_all(markdown.as_bytes())
                .map_err(|e| format!("Could not send Markdown to Pandoc: {e}"))?;
        }

        let output = child.wait_with_output()
            .map_err(|e| format!("PDF conversion failed: {e}"))?;
        if !output.status.success() {
            return Err(format!(
                "Bundled Pandoc/Typst PDF export failed:\n{}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }
        if !path.is_file() {
            return Err("Pandoc reported success but no PDF was created".into());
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
            greet,
            allow_notes_directory,
            export_note_pdf
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}