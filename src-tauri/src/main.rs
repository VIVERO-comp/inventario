#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod inventory;
#[cfg(feature = "desktop")]
use inventory::*;
#[cfg(feature = "desktop")]
use std::sync::Mutex;
#[cfg(feature = "desktop")]
use tauri::{Manager, State};
#[cfg(feature = "desktop")]
use tauri_plugin_updater::UpdaterExt;

#[cfg(feature = "desktop")]
#[derive(Default)]
struct Updates {
    checking: bool,
    installing: bool,
    pending: Option<tauri_plugin_updater::Update>,
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn check_update(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    updates: State<'_, Mutex<Updates>>,
) -> Result<Option<String>, String> {
    {
        let mut state = updates.lock().map_err(err)?;
        if state.installing || state.checking {
            return Ok(state.pending.as_ref().map(|update| update.version.clone()));
        }
        state.checking = true;
    }
    let result = match app.updater() {
        Ok(updater) => updater.check().await.map_err(err),
        Err(error) => Err(err(error)),
    };
    let mut state = updates.lock().map_err(err)?;
    state.checking = false;
    if let Some(update) = result? {
        let connection = db.connection.lock().map_err(err)?;
        connection.execute("INSERT INTO settings VALUES('update_required',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [&update.version]).map_err(err)?;
        state.pending = Some(update);
    }
    Ok(state.pending.as_ref().map(|update| update.version.clone()))
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn install_update(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    updates: State<'_, Mutex<Updates>>,
) -> Result<(), String> {
    let update = {
        let mut state = updates.lock().map_err(err)?;
        if state.installing {
            return Err("Ya hay una actualización en curso.".into());
        }
        let update = state
            .pending
            .take()
            .ok_or("Vuelve a buscar la actualización.")?;
        state.installing = true;
        update
    };
    let result = async {
        db.automatic_backup("actualizacion")?;
        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(err)
    }
    .await;
    if let Err(error) = result {
        let mut state = updates.lock().map_err(err)?;
        state.installing = false;
        state.pending = Some(update);
        return Err(error);
    }
    app.restart();
}

#[cfg(feature = "desktop")]
#[derive(Default)]
struct Startup(Mutex<()>);

#[cfg(feature = "desktop")]
#[tauri::command]
fn initialize(app: tauri::AppHandle, startup: State<'_, Startup>) -> Result<(), String> {
    let _guard = startup.0.lock().map_err(err)?;
    if app.try_state::<Database>().is_none() {
        let root = app.path().app_data_dir().map_err(err)?;
        app.manage(Database::open(root)?);
    }
    Ok(())
}

#[cfg(feature = "desktop")]
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Mutex::new(Updates::default()))
        .manage(Startup::default())
        .invoke_handler(tauri::generate_handler![
            initialize,
            snapshot,
            save_record,
            split_record,
            preview_import,
            apply_import,
            export_csv,
            add_photo,
            read_photo,
            backup,
            restore,
            save_draft,
            check_update,
            install_update
        ])
        .run(tauri::generate_context!())
        .expect("No se pudo iniciar Inventario Vivero Rose");
}

#[cfg(not(feature = "desktop"))]
fn main() {}
