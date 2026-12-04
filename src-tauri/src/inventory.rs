use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, DatabaseName, OpenFlags, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
#[cfg(feature = "desktop")]
use tauri::{Manager, State};

const SEED: &str = include_str!("../../inventario.csv");
const SCHEMA: i64 = 1;
const APPLICATION_ID: i64 = 0x56525346;
const MAX_CSV_SIZE: u64 = 16 * 1024 * 1024;
const MAX_PHOTO_SIZE: u64 = 25 * 1024 * 1024;
const MAX_REFERENCE_SIZE: u64 = 10 * 1024 * 1024;

pub fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct Record {
    pub id_planta: String,
    pub nombre_comercial_comun: String,
    pub nombre_cientifico_probable: String,
    pub cantidad: String,
    pub altura_cm: String,
    pub estado_conteo: String,
    pub estado_identificacion: String,
    pub observaciones: String,
    pub ids_fotos: String,
    pub rutas_fotos: String,
    pub fecha_actualizacion: String,
    pub control_sugerido: String,
    pub id_registro: String,
    pub categoria_comercial: String,
    pub estado_foto: String,
    pub foto_individual_confirmada: String,
    pub reservado: bool,
    pub id_registro_origen: String,
}

impl Record {
    fn units(&self) -> Option<u64> {
        let value = self.cantidad.trim().parse::<f64>().ok()?;
        (value.is_finite() && (0.0..=1_000_000.0).contains(&value) && value.fract() == 0.0)
            .then_some(value as u64)
    }

    fn validate(&self) -> Result<(), String> {
        if self.id_registro.trim().is_empty()
            || self.id_planta.trim().is_empty()
            || self.nombre_comercial_comun.trim().is_empty()
        {
            return Err(
                "El ID del registro, el código de planta y el nombre son obligatorios.".into(),
            );
        }
        if !self.cantidad.is_empty() && self.units().is_none() {
            return Err(format!("Cantidad inválida en {}.", self.id_registro));
        }
        if !matches!(self.control_sugerido.as_str(), "Grupo" | "Individual") {
            return Err(format!("Tipo de control inválido en {}.", self.id_registro));
        }
        if self.reservado && (self.control_sugerido != "Individual" || self.units() != Some(1)) {
            return Err(format!(
                "La reserva requiere una ficha individual en {}.",
                self.id_registro
            ));
        }
        Ok(())
    }
}

fn parse_csv(bytes: &[u8]) -> Result<Vec<Record>, String> {
    let mut reader =
        csv::Reader::from_reader(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes));
    let headers = reader.headers().map_err(err)?;
    for field in [
        "id_planta",
        "id_registro",
        "nombre_comercial_comun",
        "cantidad",
        "altura_cm",
        "control_sugerido",
        "estado_conteo",
    ] {
        if !headers.iter().any(|header| header == field) {
            return Err(format!("Falta la columna {field}."));
        }
    }
    let mut ids = std::collections::HashSet::new();
    let mut records = Vec::new();
    for result in reader.deserialize::<Record>() {
        let record = result.map_err(err)?;
        record.validate()?;
        if !ids.insert(record.id_registro.clone()) {
            return Err(format!("ID duplicado en el CSV: {}.", record.id_registro));
        }
        records.push(record);
    }
    Ok(records)
}

pub struct Database {
    pub connection: Mutex<Connection>,
    root: PathBuf,
}

impl Database {
    pub fn open(root: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&root).map_err(err)?;
        let connection = Connection::open(root.join("inventario.sqlite")).map_err(err)?;
        connection
            .execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;")
            .map_err(err)?;
        let version: i64 = pragma(&connection, "user_version")?;
        let mut db = Self {
            connection: Mutex::new(connection),
            root,
        };
        if version > SCHEMA {
            return Err(
                "La base de datos requiere una versión más nueva de Inventario Vivero Rose.".into(),
            );
        }
        if version < SCHEMA {
            db.automatic_backup("antes-de-migrar")?;
            let connection = db.connection.get_mut().map_err(err)?;
            let tx = connection.transaction().map_err(err)?;
            tx.execute_batch("
                CREATE TABLE source_records (id TEXT PRIMARY KEY, data TEXT NOT NULL);
                CREATE TABLE records (id TEXT PRIMARY KEY, data TEXT NOT NULL);
                CREATE TABLE photos (id INTEGER PRIMARY KEY, record_id TEXT NOT NULL REFERENCES records(id), name TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL, UNIQUE(record_id, bytes));
                CREATE TABLE history (id INTEGER PRIMARY KEY, record_id TEXT NOT NULL REFERENCES records(id), field TEXT NOT NULL, previous TEXT, current TEXT, reason TEXT NOT NULL, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
                CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                PRAGMA application_id=1448235846;
                PRAGMA user_version=1;
            ").map_err(err)?;
            for record in parse_csv(SEED.as_bytes())? {
                tx.execute(
                    "INSERT INTO source_records VALUES(?1,?2)",
                    params![record.id_registro, to_json(&record)?],
                )
                .map_err(err)?;
                put(&tx, &record)?;
            }
            tx.commit().map_err(err)?;
        }
        ensure_costs(db.connection.get_mut().map_err(err)?)?;
        Ok(db)
    }

    pub fn reference_dir(&self) -> PathBuf {
        self.root.join("fotos-referencia")
    }

    pub fn automatic_backup(&self, reason: &str) -> Result<PathBuf, String> {
        let dir = self.root.join("respaldos");
        fs::create_dir_all(&dir).map_err(err)?;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(err)?
            .as_nanos();
        let path = dir.join(format!("{reason}-{now}.sqlite"));
        let connection = self.connection.lock().map_err(err)?;
        copy_backup(&connection, &path)?;
        Ok(path)
    }
}

fn pragma(connection: &Connection, name: &str) -> Result<i64, String> {
    connection
        .pragma_query_value(None, name, |row| row.get(0))
        .map_err(err)
}

fn to_json(record: &Record) -> Result<String, String> {
    serde_json::to_string(record).map_err(err)
}

fn record_for(connection: &Connection, id: &str) -> Result<Option<Record>, String> {
    let data = connection
        .query_row("SELECT data FROM records WHERE id=?1", [id], |row| {
            row.get::<_, String>(0)
        })
        .optional()
        .map_err(err)?;
    data.map(|data| serde_json::from_str(&data).map_err(err))
        .transpose()
}

fn all_records(connection: &Connection) -> Result<Vec<Record>, String> {
    let mut statement = connection
        .prepare("SELECT data FROM records ORDER BY id")
        .map_err(err)?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(err)?;
    rows.map(|row| serde_json::from_str(&row.map_err(err)?).map_err(err))
        .collect()
}

fn setting(connection: &Connection, key: &str) -> Result<Option<String>, String> {
    connection
        .query_row("SELECT value FROM settings WHERE key=?1", [key], |row| {
            row.get(0)
        })
        .optional()
        .map_err(err)
}

fn version_tuple(version: &str) -> Option<(u64, u64, u64)> {
    let mut parts = version.trim_start_matches('v').split('.');
    let version = (
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    );
    parts.next().is_none().then_some(version)
}

fn gate(connection: &Connection, app_version: &str) -> Result<Option<String>, String> {
    let required = setting(connection, "update_required")?;
    Ok(required.filter(
        |version| match (version_tuple(app_version), version_tuple(version)) {
            (Some(actual), Some(required)) => actual < required,
            _ => version != app_version,
        },
    ))
}

#[cfg(feature = "desktop")]
fn editable(connection: &Connection, app: &tauri::AppHandle) -> Result<(), String> {
    if gate(connection, &app.package_info().version.to_string())?.is_some() {
        return Err("Actualiza Inventario Vivero Rose para continuar editando.".into());
    }
    Ok(())
}

fn put(connection: &Connection, record: &Record) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO records VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
            params![record.id_registro, to_json(record)?],
        )
        .map_err(err)?;
    Ok(())
}

fn reason_required(reason: &str) -> Result<(), String> {
    if reason.trim().is_empty() {
        return Err("Escribe el motivo del cambio.".into());
    }
    Ok(())
}

fn log_change(
    tx: &Transaction<'_>,
    id: &str,
    field: &str,
    prior: Option<&str>,
    current: Option<&str>,
    reason: &str,
) -> Result<(), String> {
    tx.execute(
        "INSERT INTO history(record_id,field,previous,current,reason) VALUES(?1,?2,?3,?4,?5)",
        params![id, field, prior, current, reason],
    )
    .map_err(err)?;
    Ok(())
}

fn save(
    tx: &Transaction<'_>,
    record: &Record,
    prior: Option<&Record>,
    reason: &str,
) -> Result<(), String> {
    record.validate()?;
    put(tx, record)?;
    if prior.is_none() {
        log_change(
            tx,
            &record.id_registro,
            "Registro",
            None,
            Some(&record.nombre_comercial_comun),
            reason,
        )?;
    }
    let empty = Record::default();
    let prior = prior.unwrap_or(&empty);
    let changes = [
        (
            "Cantidad",
            prior.cantidad.as_str(),
            record.cantidad.as_str(),
        ),
        (
            "Altura",
            prior.altura_cm.as_str(),
            record.altura_cm.as_str(),
        ),
        (
            "Reserva",
            if prior.reservado {
                "Reservado"
            } else {
                "Libre"
            },
            if record.reservado {
                "Reservado"
            } else {
                "Libre"
            },
        ),
    ];
    for (field, previous, current) in changes {
        if previous != current {
            log_change(
                tx,
                &record.id_registro,
                field,
                Some(previous),
                Some(current),
                reason,
            )?;
        }
    }
    Ok(())
}

#[derive(Serialize)]
struct Photo {
    id: i64,
    record_id: String,
    name: String,
    principal: bool,
}

#[derive(Serialize)]
struct History {
    record_id: String,
    field: String,
    previous: Option<String>,
    current: Option<String>,
    reason: String,
    at: String,
}

#[derive(Serialize)]
pub struct Snapshot {
    version: String,
    records: Vec<Record>,
    photos: Vec<Photo>,
    history: Vec<History>,
    draft: Option<String>,
    update_required: Option<String>,
    sale_states: Option<String>,
    costs: CostView,
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn snapshot(app: tauri::AppHandle, db: State<'_, Database>) -> Result<Snapshot, String> {
    let connection = db.connection.lock().map_err(err)?;
    let photos = photo_list(&connection)?;
    let mut history_query = connection
        .prepare("SELECT record_id,field,previous,current,reason,at FROM history ORDER BY id DESC")
        .map_err(err)?;
    let history = history_query
        .query_map([], |r| {
            Ok(History {
                record_id: r.get(0)?,
                field: r.get(1)?,
                previous: r.get(2)?,
                current: r.get(3)?,
                reason: r.get(4)?,
                at: r.get(5)?,
            })
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    let version = app.package_info().version.to_string();
    Ok(Snapshot {
        update_required: gate(&connection, &version)?,
        version,
        records: all_records(&connection)?,
        photos,
        history,
        draft: setting(&connection, "draft")?,
        sale_states: setting(&connection, "estados_externos")?,
        costs: cost_view(&connection)?,
    })
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn save_record(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    record: Record,
    expected: Option<Record>,
    reason: String,
    approved: bool,
) -> Result<(), String> {
    reason_required(&reason)?;
    let mut connection = db.connection.lock().map_err(err)?;
    editable(&connection, &app)?;
    let tx = connection.transaction().map_err(err)?;
    let current = record_for(&tx, &record.id_registro)?;
    if current != expected {
        return Err("El registro cambió. Recarga antes de guardar.".into());
    }
    if let Some(prior) = &current {
        if prior.id_registro_origen != record.id_registro_origen {
            return Err("El origen de la ficha se conserva.".into());
        }
    }
    verify_edit(&tx, &record, current.as_ref(), approved)?;
    save(&tx, &record, current.as_ref(), &reason)?;
    tx.execute("DELETE FROM settings WHERE key='draft'", [])
        .map_err(err)?;
    tx.commit().map_err(err)
}

fn verify_edit(
    tx: &Transaction<'_>,
    record: &Record,
    prior: Option<&Record>,
    approved: bool,
) -> Result<(), String> {
    let base: Option<String> = tx
        .query_row(
            "SELECT data FROM source_records WHERE id=?1",
            [&record.id_registro],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let prior_origin = prior.map_or("", |item| item.id_registro_origen.as_str());
    if record.id_registro_origen != prior_origin {
        return Err("Registra los ejemplares derivados desde la ficha de origen.".into());
    }
    if !prior_origin.is_empty()
        && (record.control_sugerido != "Individual" || record.units() != Some(1))
    {
        return Err("Una ficha derivada representa exactamente un ejemplar.".into());
    }
    let children: u64 = tx
        .query_row(
            "SELECT count(*) FROM records WHERE json_extract(data,'$.id_registro_origen')=?1",
            [&record.id_registro],
            |row| row.get(0),
        )
        .map_err(err)?;
    if children > 0
        && (record.control_sugerido != "Individual"
            || record.units().unwrap_or(0) < children
            || record.reservado)
    {
        return Err(
            "Conserva la cantidad de ejemplares ya individualizados en el registro de origen."
                .into(),
        );
    }
    if let Some(base) = base {
        let base: Record = serde_json::from_str(&base).map_err(err)?;
        let prior = prior.unwrap_or(&base);
        let changed = prior.cantidad != record.cantidad
            || prior.altura_cm != record.altura_cm
            || prior.estado_conteo != record.estado_conteo;
        if changed && !approved {
            return Err(format!(
                "Autoriza explícitamente el ajuste de conteo de {}.",
                record.id_registro
            ));
        }
    }
    if record.reservado {
        let has_photo: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM photos WHERE record_id=?1)",
                [&record.id_registro],
                |r| r.get(0),
            )
            .map_err(err)?;
        if record.altura_cm.trim().is_empty() || !has_photo {
            return Err(format!(
                "Registra la altura y la foto original de {} antes de reservar.",
                record.id_registro
            ));
        }
    }
    Ok(())
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn split_record(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    parent_id: String,
    new_id: String,
    height: String,
    reason: String,
) -> Result<(), String> {
    reason_required(&reason)?;
    if height.trim().is_empty() || new_id.trim().is_empty() {
        return Err("Indica el ID físico y la altura del ejemplar.".into());
    }
    let mut connection = db.connection.lock().map_err(err)?;
    editable(&connection, &app)?;
    let tx = connection.transaction().map_err(err)?;
    let parent = record_for(&tx, &parent_id)?.ok_or("Registro de origen inexistente.")?;
    let quantity = parent
        .units()
        .filter(|n| *n > 1)
        .ok_or("El registro no es un conjunto individualizable.")?;
    if parent.control_sugerido != "Individual" || record_for(&tx, &new_id)?.is_some() {
        return Err("El tipo de registro o el ID físico no permite crear la ficha.".into());
    }
    let count = all_records(&tx)?
        .iter()
        .filter(|r| r.id_registro_origen == parent_id)
        .count() as u64;
    if count >= quantity {
        return Err("Ya se individualizó toda la cantidad de esta fila.".into());
    }
    let item = Record {
        id_registro: new_id.trim().into(),
        cantidad: "1".into(),
        altura_cm: height.trim().into(),
        estado_conteo: "Contado".into(),
        ids_fotos: String::new(),
        rutas_fotos: String::new(),
        estado_foto: "Sin foto original adjunta".into(),
        foto_individual_confirmada: String::new(),
        id_registro_origen: parent_id,
        reservado: false,
        ..parent
    };
    if record_for(&tx, &item.id_registro)?.is_some() {
        return Err("Ese ID ya existe.".into());
    }
    save(&tx, &item, None, &reason)?;
    tx.commit().map_err(err)
}

fn read_limited(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(err)?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() as u64 > limit {
        return Err("El archivo supera el tamaño admitido.".into());
    }
    Ok(bytes)
}

#[derive(Serialize, Deserialize, PartialEq)]
pub struct ImportRow {
    record: Record,
    previous: Option<Record>,
}

fn import_plan(connection: &Connection, parsed: Vec<Record>) -> Result<Vec<ImportRow>, String> {
    let mut changes = Vec::new();
    for record in parsed {
        let previous = record_for(connection, &record.id_registro)?;
        if previous.as_ref() != Some(&record) {
            changes.push(ImportRow { record, previous });
        }
    }
    Ok(changes)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn preview_import(db: State<'_, Database>, path: PathBuf) -> Result<Vec<ImportRow>, String> {
    let incoming = parse_csv(&read_limited(&path, MAX_CSV_SIZE)?)?;
    let connection = db.connection.lock().map_err(err)?;
    import_plan(&connection, incoming)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn apply_import(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    entries: Vec<ImportRow>,
    reason: String,
    approved: bool,
) -> Result<(), String> {
    reason_required(&reason)?;
    let mut connection = db.connection.lock().map_err(err)?;
    editable(&connection, &app)?;
    let tx = connection.transaction().map_err(err)?;
    for item in &entries {
        let current = record_for(&tx, &item.record.id_registro)?;
        if current != item.previous {
            return Err("El inventario cambió. Vuelve a generar la vista previa.".into());
        }
        if current.is_some() && !approved {
            return Err("Autoriza la sustitución de los registros seleccionados.".into());
        }
        verify_edit(&tx, &item.record, current.as_ref(), approved)?;
        save(&tx, &item.record, current.as_ref(), &reason)?;
    }
    tx.commit().map_err(err)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn export_csv(db: State<'_, Database>, path: PathBuf) -> Result<(), String> {
    let connection = db.connection.lock().map_err(err)?;
    let mut writer = csv::Writer::from_writer(Vec::new());
    for row in all_records(&connection)? {
        writer.serialize(row).map_err(err)?;
    }
    let contents = writer.into_inner().map_err(err)?;
    fs::write(path, contents).map_err(err)
}

fn photo_mime(bytes: &[u8]) -> Result<&'static str, String> {
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Ok("image/jpeg")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok("image/png")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Ok("image/webp")
    } else {
        Err("Selecciona una foto JPEG, PNG o WebP.".into())
    }
}

fn principal_key(record_id: &str) -> String {
    format!("foto_principal:{record_id}")
}

/// Guarda una foto en la ficha indicada. Devuelve el ID de la foto (la existente si ya estaba).
pub fn insert_photo(
    connection: &Connection,
    record_id: &str,
    name: &str,
    bytes: &[u8],
) -> Result<i64, String> {
    if bytes.len() as u64 > MAX_PHOTO_SIZE {
        return Err("El archivo supera el tamaño admitido.".into());
    }
    let mime = photo_mime(bytes)?;
    let name = name.trim();
    if name.is_empty() || name.len() > 200 {
        return Err("La foto no tiene un nombre válido.".into());
    }
    if record_for(connection, record_id)?.is_none() {
        return Err("La ficha de la foto no existe.".into());
    }
    connection.execute("INSERT INTO photos(record_id,name,mime,bytes) VALUES(?1,?2,?3,?4) ON CONFLICT(record_id,bytes) DO NOTHING", params![record_id, name, mime, bytes]).map_err(err)?;
    connection
        .query_row(
            "SELECT id FROM photos WHERE record_id=?1 AND bytes=?2",
            params![record_id, bytes],
            |r| r.get(0),
        )
        .map_err(err)
}

/// Elimina una foto adjunta y deja constancia en el historial.
pub fn remove_photo(tx: &Transaction<'_>, id: i64, reason: &str) -> Result<(), String> {
    reason_required(reason)?;
    let (record_id, name): (String, String) = tx
        .query_row("SELECT record_id,name FROM photos WHERE id=?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()
        .map_err(err)?
        .ok_or("La foto ya no existe.")?;
    tx.execute("DELETE FROM photos WHERE id=?1", [id])
        .map_err(err)?;
    tx.execute(
        "DELETE FROM settings WHERE key=?1 AND value=?2",
        params![principal_key(&record_id), id.to_string()],
    )
    .map_err(err)?;
    log_change(
        tx,
        &record_id,
        "Foto",
        Some(&name),
        Some("Eliminada"),
        reason,
    )
}

/// Marca la foto como principal de su ficha.
pub fn choose_principal(connection: &Connection, id: i64) -> Result<(), String> {
    let record_id: String = connection
        .query_row("SELECT record_id FROM photos WHERE id=?1", [id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(err)?
        .ok_or("La foto ya no existe.")?;
    connection.execute("INSERT INTO settings VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![principal_key(&record_id), id.to_string()]).map_err(err)?;
    Ok(())
}

fn photo_list(connection: &Connection) -> Result<Vec<Photo>, String> {
    let mut query = connection
        .prepare("SELECT p.id,p.record_id,p.name,COALESCE(s.value = CAST(p.id AS TEXT),0) FROM photos p LEFT JOIN settings s ON s.key = 'foto_principal:' || p.record_id ORDER BY p.id")
        .map_err(err)?;
    let photos = query
        .query_map([], |r| {
            Ok(Photo {
                id: r.get(0)?,
                record_id: r.get(1)?,
                name: r.get(2)?,
                principal: r.get::<_, i64>(3)? != 0,
            })
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err);
    photos
}

/// Nombre válido de foto de referencia: F + 3 dígitos + .jpg (p. ej. F006.jpg).
fn reference_id(name: &str) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    let stem = lower
        .strip_suffix(".jpg")
        .or_else(|| lower.strip_suffix(".jpeg"))?;
    let digits = stem.strip_prefix('f')?;
    (digits.len() == 3 && digits.bytes().all(|b| b.is_ascii_digit())).then(|| format!("F{digits}"))
}

/// Copia las fotos de referencia (F###.jpg) de una carpeta elegida por el usuario
/// (o de su subcarpeta «fotos») a la carpeta privada de la app. Devuelve cuántas copió.
pub fn import_references(source: &Path, dest: &Path) -> Result<usize, String> {
    fs::create_dir_all(dest).map_err(err)?;
    let mut folders = vec![source.to_path_buf()];
    if source.join("fotos").is_dir() {
        folders.push(source.join("fotos"));
    }
    let mut copied = 0;
    for folder in folders {
        for entry in fs::read_dir(&folder).map_err(err)? {
            let path = entry.map_err(err)?.path();
            if !path.is_file() {
                continue;
            }
            let Some(id) = path
                .file_name()
                .and_then(|n| n.to_str())
                .and_then(reference_id)
            else {
                continue;
            };
            let bytes = read_limited(&path, MAX_REFERENCE_SIZE)?;
            if photo_mime(&bytes) != Ok("image/jpeg") {
                continue;
            }
            fs::write(dest.join(format!("{id}.jpg")), bytes).map_err(err)?;
            copied += 1;
        }
    }
    Ok(copied)
}

pub fn list_references(dest: &Path) -> Result<Vec<String>, String> {
    if !dest.is_dir() {
        return Ok(Vec::new());
    }
    let mut ids = fs::read_dir(dest)
        .map_err(err)?
        .filter_map(|entry| entry.ok()?.file_name().to_str().and_then(reference_id))
        .collect::<Vec<_>>();
    ids.sort();
    Ok(ids)
}

/// Une las fotos del paquete de la app con las importadas a mano. Las importadas sustituyen a las del paquete.
pub fn available_references(local: &Path, bundled: &Path) -> Result<Vec<String>, String> {
    let mut ids: std::collections::BTreeSet<String> = list_references(local)?.into_iter().collect();
    ids.extend(list_references(bundled)?);
    Ok(ids.into_iter().collect())
}

/// Lee una foto de referencia: primero la carpeta local (importada) y, si no está, la del paquete.
pub fn read_reference_bytes(local: &Path, bundled: &Path, id: &str) -> Result<Vec<u8>, String> {
    let id = reference_id(&format!("{id}.jpg")).ok_or("Foto de referencia inválida.")?;
    let name = format!("{id}.jpg");
    let imported = local.join(&name);
    let path = if imported.is_file() {
        imported
    } else {
        bundled.join(name)
    };
    read_limited(&path, MAX_REFERENCE_SIZE)
}

#[cfg(feature = "desktop")]
fn bundled_photos_dir(app: &tauri::AppHandle) -> PathBuf {
    let Ok(root) = app.path().resource_dir() else {
        return PathBuf::new();
    };
    for candidate in [root.join("fotos"), root.join("resources").join("fotos")] {
        if candidate.is_dir() {
            return candidate;
        }
    }
    // En desarrollo el directorio de recursos suele ser src-tauri/.
    root.join("resources").join("fotos")
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn reference_photos(
    app: tauri::AppHandle,
    db: State<'_, Database>,
) -> Result<Vec<String>, String> {
    available_references(&db.reference_dir(), &bundled_photos_dir(&app))
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn read_reference(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    id: String,
) -> Result<String, String> {
    let bytes = read_reference_bytes(&db.reference_dir(), &bundled_photos_dir(&app), &id)?;
    Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn import_reference_photos(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    path: PathBuf,
) -> Result<usize, String> {
    {
        let connection = db.connection.lock().map_err(err)?;
        editable(&connection, &app)?;
    }
    import_references(&path, &db.reference_dir())
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn add_photo(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    record_id: String,
    path: PathBuf,
) -> Result<i64, String> {
    let bytes = read_limited(&path, MAX_PHOTO_SIZE)?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("La foto no tiene un nombre válido.")?
        .to_owned();
    let connection = db.connection.lock().map_err(err)?;
    editable(&connection, &app)?;
    insert_photo(&connection, &record_id, &name, &bytes)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn add_photo_data(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    record_id: String,
    name: String,
    data: String,
) -> Result<i64, String> {
    if data.len() as u64 > MAX_PHOTO_SIZE * 4 / 3 + 8 {
        return Err("El archivo supera el tamaño admitido.".into());
    }
    let bytes = STANDARD.decode(data.trim()).map_err(err)?;
    let connection = db.connection.lock().map_err(err)?;
    editable(&connection, &app)?;
    insert_photo(&connection, &record_id, &name, &bytes)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn delete_photo(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    id: i64,
    reason: String,
) -> Result<(), String> {
    let mut connection = db.connection.lock().map_err(err)?;
    editable(&connection, &app)?;
    let tx = connection.transaction().map_err(err)?;
    remove_photo(&tx, id, &reason)?;
    tx.commit().map_err(err)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn set_main_photo(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    id: i64,
) -> Result<(), String> {
    let connection = db.connection.lock().map_err(err)?;
    editable(&connection, &app)?;
    choose_principal(&connection, id)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn read_photo(db: State<'_, Database>, id: i64) -> Result<String, String> {
    let connection = db.connection.lock().map_err(err)?;
    let (mime, bytes): (String, Vec<u8>) = connection
        .query_row("SELECT mime,bytes FROM photos WHERE id=?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(err)?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

fn copy_backup(connection: &Connection, path: &Path) -> Result<(), String> {
    fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .map_err(err)?;
    if let Err(error) = connection.backup(DatabaseName::Main, path, None) {
        let _ = fs::remove_file(path);
        return Err(err(error));
    }
    Ok(())
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn backup(db: State<'_, Database>, path: PathBuf) -> Result<(), String> {
    let connection = db.connection.lock().map_err(err)?;
    copy_backup(&connection, &path)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn restore(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    path: PathBuf,
) -> Result<(), String> {
    let source =
        Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
    if pragma(&source, "application_id")? != APPLICATION_ID
        || pragma(&source, "user_version")? != SCHEMA
    {
        return Err("El archivo no es un respaldo compatible de Inventario Vivero Rose.".into());
    }
    let integrity: String = source
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .map_err(err)?;
    if integrity != "ok" {
        return Err("El respaldo está dañado.".into());
    }
    all_records(&source)?;
    db.automatic_backup("antes-de-restaurar")?;
    let mut connection = db.connection.lock().map_err(err)?;
    editable(&connection, &app)?;
    let operation = rusqlite::backup::Backup::new(&source, &mut connection).map_err(err)?;
    operation
        .run_to_completion(64, std::time::Duration::from_millis(20), None)
        .map_err(err)?;
    drop(operation);
    ensure_costs(&connection)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn save_draft(db: State<'_, Database>, draft: String) -> Result<(), String> {
    if draft.len() > 128 * 1024 {
        return Err("El borrador supera el máximo admitido.".into());
    }
    let connection = db.connection.lock().map_err(err)?;
    if draft.is_empty() {
        connection
            .execute("DELETE FROM settings WHERE key='draft'", [])
            .map_err(err)?;
    } else {
        connection.execute("INSERT INTO settings VALUES('draft',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [draft]).map_err(err)?;
    }
    Ok(())
}

/* ---------- costos: solo en la base local de esta computadora ---------- */
// Los costos nunca viajan en el paquete, el repositorio ni las publicaciones:
// el usuario los importa desde un CSV local y quedan en la SQLite local.

const COST_COLUMNS: [&str; 5] = ["codigo", "planta", "altura", "costo_unitario", "fuente"];

fn ensure_costs(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS costs (codigo TEXT NOT NULL, altura TEXT NOT NULL, planta TEXT NOT NULL, costo_unitario REAL, fuente TEXT NOT NULL, PRIMARY KEY(codigo, altura));",
        )
        .map_err(err)
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct CostRow {
    pub codigo: String,
    pub planta: String,
    pub altura: String,
    pub costo_unitario: Option<f64>,
    pub fuente: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct RecordCost {
    record_id: String,
    costo_unitario: Option<f64>,
    fuente: String,
    coincidencia: &'static str,
}

#[derive(Debug, Default, Serialize, PartialEq)]
pub struct CostView {
    rows: usize,
    with_cost: usize,
    records: Vec<RecordCost>,
    unmatched: Vec<String>,
    imported_at: Option<String>,
}

fn normalize_height(value: &str) -> String {
    value
        .to_lowercase()
        .replace(['–', '—'], "-")
        .replace("cm", "")
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect()
}

fn parse_money(raw: &str, line: usize) -> Result<Option<f64>, String> {
    let mut text: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    for prefix in ["B/.", "US$", "USD", "$"] {
        if let Some(rest) = text.strip_prefix(prefix) {
            text = rest.to_string();
        }
    }
    // Vacío o «sin costo» significa que no hay costo (no es cero).
    if text.is_empty() || text.to_lowercase() == "sincosto" {
        return Ok(None);
    }
    let text = if text.contains(',') && !text.contains('.') {
        text.replace(',', ".")
    } else {
        text.replace(',', "")
    };
    match text.parse::<f64>() {
        Ok(value) if value.is_finite() && (0.0..=10_000_000.0).contains(&value) => Ok(Some(value)),
        _ => Err(format!("Costo inválido en la fila {line}: «{raw}».")),
    }
}

fn parse_costs(bytes: &[u8]) -> Result<Vec<CostRow>, String> {
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .from_reader(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes));
    let headers = reader.headers().map_err(err)?.clone();
    let mut index = [0usize; 5];
    for (slot, column) in index.iter_mut().zip(COST_COLUMNS) {
        *slot = headers
            .iter()
            .position(|header| header.trim().eq_ignore_ascii_case(column))
            .ok_or(format!(
                "Falta la columna {column}. Se esperan: codigo,planta,altura,costo_unitario,fuente."
            ))?;
    }
    let mut keys = std::collections::HashSet::new();
    let mut rows = Vec::new();
    for (number, result) in reader.records().enumerate() {
        let line = number + 2;
        let record = result.map_err(err)?;
        let get = |i: usize| record.get(index[i]).unwrap_or("").trim().to_string();
        if record.iter().all(|value| value.trim().is_empty()) {
            continue;
        }
        let row = CostRow {
            codigo: get(0),
            planta: get(1),
            altura: get(2),
            costo_unitario: parse_money(&get(3), line)?,
            fuente: get(4),
        };
        if row.codigo.is_empty() {
            return Err(format!("Falta el código en la fila {line}."));
        }
        if !keys.insert((row.codigo.clone(), normalize_height(&row.altura))) {
            return Err(format!(
                "Código y altura repetidos en la fila {line}: {} {}.",
                row.codigo, row.altura
            ));
        }
        rows.push(row);
    }
    if rows.is_empty() {
        return Err("El CSV de costos no tiene filas.".into());
    }
    Ok(rows)
}

/// Asigna a cada registro el costo más específico: ID de registro, registro de
/// origen, código de planta + altura y, por último, código de planta sin altura.
fn match_costs(records: &[Record], costs: &[CostRow]) -> (Vec<RecordCost>, Vec<String>) {
    let mut used = vec![false; costs.len()];
    let mut matched = Vec::new();
    for record in records {
        let height = normalize_height(&record.altura_cm);
        let rules: [(&'static str, Box<dyn Fn(&CostRow) -> bool>); 4] = [
            (
                "registro",
                Box::new(|c: &CostRow| c.codigo == record.id_registro),
            ),
            (
                "registro de origen",
                Box::new(|c: &CostRow| {
                    !record.id_registro_origen.is_empty() && c.codigo == record.id_registro_origen
                }),
            ),
            (
                "planta y altura",
                Box::new(|c: &CostRow| {
                    c.codigo == record.id_planta
                        && !height.is_empty()
                        && normalize_height(&c.altura) == height
                }),
            ),
            (
                "planta",
                Box::new(|c: &CostRow| c.codigo == record.id_planta && c.altura.is_empty()),
            ),
        ];
        for (label, rule) in rules.iter() {
            if let Some(position) = costs.iter().position(|cost| rule(cost)) {
                used[position] = true;
                matched.push(RecordCost {
                    record_id: record.id_registro.clone(),
                    costo_unitario: costs[position].costo_unitario,
                    fuente: costs[position].fuente.clone(),
                    coincidencia: label,
                });
                break;
            }
        }
    }
    let unmatched = costs
        .iter()
        .zip(used)
        .filter(|(_, used)| !used)
        .map(|(cost, _)| {
            [cost.codigo.as_str(), cost.altura.as_str()]
                .iter()
                .filter(|v| !v.is_empty())
                .copied()
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect();
    (matched, unmatched)
}

fn load_costs(connection: &Connection) -> Result<Vec<CostRow>, String> {
    let mut statement = connection
        .prepare("SELECT codigo, planta, altura, costo_unitario, fuente FROM costs ORDER BY rowid")
        .map_err(err)?;
    let rows = statement
        .query_map([], |r| {
            Ok(CostRow {
                codigo: r.get(0)?,
                planta: r.get(1)?,
                altura: r.get(2)?,
                costo_unitario: r.get(3)?,
                fuente: r.get(4)?,
            })
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    Ok(rows)
}

fn build_cost_view(records: &[Record], costs: &[CostRow], imported_at: Option<String>) -> CostView {
    let (matched, unmatched) = match_costs(records, costs);
    CostView {
        rows: costs.len(),
        with_cost: costs.iter().filter(|c| c.costo_unitario.is_some()).count(),
        records: matched,
        unmatched,
        imported_at,
    }
}

fn cost_view(connection: &Connection) -> Result<CostView, String> {
    let costs = load_costs(connection)?;
    if costs.is_empty() {
        return Ok(CostView::default());
    }
    Ok(build_cost_view(
        &all_records(connection)?,
        &costs,
        setting(connection, "costos_importados")?,
    ))
}

fn replace_costs(tx: &Transaction<'_>, costs: &[CostRow]) -> Result<(), String> {
    tx.execute("DELETE FROM costs", []).map_err(err)?;
    for cost in costs {
        tx.execute(
            "INSERT INTO costs(codigo, planta, altura, costo_unitario, fuente) VALUES(?1,?2,?3,?4,?5)",
            params![cost.codigo, cost.planta, cost.altura, cost.costo_unitario, cost.fuente],
        )
        .map_err(err)?;
    }
    tx.execute(
        "INSERT INTO settings VALUES('costos_importados', strftime('%Y-%m-%dT%H:%M:%SZ','now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [],
    )
    .map_err(err)?;
    Ok(())
}

fn clear_cost_rows(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch("DELETE FROM costs; DELETE FROM settings WHERE key='costos_importados';")
        .map_err(err)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn preview_costs(db: State<'_, Database>, path: PathBuf) -> Result<CostView, String> {
    let costs = parse_costs(&read_limited(&path, MAX_CSV_SIZE)?)?;
    let connection = db.connection.lock().map_err(err)?;
    Ok(build_cost_view(&all_records(&connection)?, &costs, None))
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn import_costs(
    app: tauri::AppHandle,
    db: State<'_, Database>,
    path: PathBuf,
) -> Result<CostView, String> {
    let costs = parse_costs(&read_limited(&path, MAX_CSV_SIZE)?)?;
    {
        let connection = db.connection.lock().map_err(err)?;
        editable(&connection, &app)?;
    }
    db.automatic_backup("antes-de-importar-costos")?;
    let mut connection = db.connection.lock().map_err(err)?;
    let tx = connection.transaction().map_err(err)?;
    replace_costs(&tx, &costs)?;
    tx.commit().map_err(err)?;
    cost_view(&connection)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub fn clear_costs(app: tauri::AppHandle, db: State<'_, Database>) -> Result<(), String> {
    {
        let connection = db.connection.lock().map_err(err)?;
        editable(&connection, &app)?;
    }
    db.automatic_backup("antes-de-borrar-costos")?;
    let connection = db.connection.lock().map_err(err)?;
    clear_cost_rows(&connection)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn original_csv_import_and_reimport_preserve_source() {
        let records = parse_csv(SEED.as_bytes()).unwrap();
        assert_eq!(records.len(), 187);
        assert_eq!(
            records.iter().filter(|row| row.units().is_none()).count(),
            14
        );
        assert_eq!(records.iter().filter_map(Record::units).sum::<u64>(), 1448);
        let root = test_root("seed");
        let db = Database::open(root.clone()).unwrap();
        let stored = db.connection.lock().unwrap();
        assert_eq!(all_records(&stored).unwrap(), records);
        assert!(import_plan(&stored, parse_csv(SEED.as_bytes()).unwrap())
            .unwrap()
            .is_empty());
        drop(stored);
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }

    fn test_root(label: &str) -> PathBuf {
        let time = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("vivero-{label}-{time}"))
    }

    #[test]
    fn backup_and_reopen_keep_authorized_edit_and_original() {
        let root = test_root("backup");
        let db = Database::open(root.clone()).unwrap();
        {
            let mut connection = db.connection.lock().unwrap();
            let tx = connection.transaction().unwrap();
            let previous = record_for(&tx, "SF-089-002").unwrap().unwrap();
            let edited = Record {
                altura_cm: "181".into(),
                ..previous.clone()
            };
            assert!(verify_edit(&tx, &edited, Some(&previous), false).is_err());
            verify_edit(&tx, &edited, Some(&previous), true).unwrap();
            save(&tx, &edited, Some(&previous), "Prueba de medición").unwrap();
            tx.commit().unwrap();
        }
        let path = db.automatic_backup("prueba").unwrap();
        let copy = Connection::open(path).unwrap();
        let history: u64 = copy
            .query_row(
                "SELECT count(*) FROM history WHERE field='Altura'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(history, 1);
        assert_eq!(
            record_for(&copy, "SF-089-002").unwrap().unwrap().altura_cm,
            "181"
        );
        assert_eq!(pragma(&copy, "application_id").unwrap(), APPLICATION_ID);
        let source: String = copy
            .query_row(
                "SELECT data FROM source_records WHERE id='SF-089-002'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Record>(&source).unwrap().altura_cm,
            "180"
        );
        drop(copy);
        drop(db);
        let reopened = Database::open(root.clone()).unwrap();
        assert_eq!(
            record_for(&reopened.connection.lock().unwrap(), "SF-089-002")
                .unwrap()
                .unwrap()
                .altura_cm,
            "181"
        );
        drop(reopened);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_outdated_versions_remain_blocked() {
        let root = test_root("update");
        let db = Database::open(root.clone()).unwrap();
        let connection = db.connection.lock().unwrap();
        connection
            .execute("INSERT INTO settings VALUES('update_required','0.2.0')", [])
            .unwrap();
        assert_eq!(
            gate(&connection, "0.1.0").unwrap().as_deref(),
            Some("0.2.0")
        );
        assert_eq!(gate(&connection, "0.2.0").unwrap(), None);
        assert_eq!(gate(&connection, "0.10.0").unwrap(), None);
        drop(connection);
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn photos_can_be_added_marked_and_removed() {
        let root = test_root("fotos");
        let db = Database::open(root.clone()).unwrap();
        let mut connection = db.connection.lock().unwrap();
        let jpeg = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];
        let png = *b"\x89PNG\r\n\x1a\n1234";
        assert!(insert_photo(&connection, "SF-001-001", "x.txt", b"hola").is_err());
        assert!(insert_photo(&connection, "NO-EXISTE", "a.jpg", &jpeg).is_err());
        let first = insert_photo(&connection, "SF-001-001", "a.jpg", &jpeg).unwrap();
        assert_eq!(
            insert_photo(&connection, "SF-001-001", "a.jpg", &jpeg).unwrap(),
            first
        );
        let second = insert_photo(&connection, "SF-001-001", "b.png", &png).unwrap();
        choose_principal(&connection, second).unwrap();
        let photos = photo_list(&connection).unwrap();
        assert_eq!(photos.len(), 2);
        assert!(photos.iter().any(|p| p.id == second && p.principal));
        assert!(photos.iter().any(|p| p.id == first && !p.principal));
        let tx = connection.transaction().unwrap();
        assert!(remove_photo(&tx, second, " ").is_err());
        remove_photo(&tx, second, "Foto equivocada").unwrap();
        tx.commit().unwrap();
        let photos = photo_list(&connection).unwrap();
        assert_eq!(photos.len(), 1);
        assert!(setting(&connection, "foto_principal:SF-001-001")
            .unwrap()
            .is_none());
        let logged: u64 = connection
            .query_row("SELECT count(*) FROM history WHERE field='Foto'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(logged, 1);
        assert_eq!(all_records(&connection).unwrap().len(), 187);
        drop(connection);
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reference_photos_import_only_valid_jpegs() {
        let root = test_root("referencias");
        let source = root.join("zip");
        fs::create_dir_all(source.join("fotos")).unwrap();
        let jpeg = [0xff, 0xd8, 0xff, 0xe0, 9, 9];
        fs::write(source.join("fotos").join("F006.jpg"), jpeg).unwrap();
        fs::write(source.join("F007.JPEG"), jpeg).unwrap();
        fs::write(source.join("F008.jpg"), b"no es jpeg").unwrap();
        fs::write(source.join("SF-001.jpg"), jpeg).unwrap();
        fs::write(source.join("F1234.jpg"), jpeg).unwrap();
        let dest = root.join("app").join("fotos-referencia");
        assert_eq!(list_references(&dest).unwrap(), Vec::<String>::new());
        assert_eq!(import_references(&source, &dest).unwrap(), 2);
        assert_eq!(list_references(&dest).unwrap(), vec!["F006", "F007"]);
        assert_eq!(reference_id("../F001.jpg"), None);

        let bundled = root.join("paquete").join("fotos");
        fs::create_dir_all(&bundled).unwrap();
        fs::write(bundled.join("F006.jpg"), b"\xff\xd8\xffbundled-old").unwrap();
        fs::write(bundled.join("F010.jpg"), jpeg).unwrap();
        let available = available_references(&dest, &bundled).unwrap();
        assert_eq!(available, vec!["F006", "F007", "F010"]);
        let preferred = read_reference_bytes(&dest, &bundled, "F006").unwrap();
        assert_eq!(
            preferred, jpeg,
            "la foto importada a mano prevalece sobre la del paquete"
        );
        assert_eq!(read_reference_bytes(&dest, &bundled, "F010").unwrap(), jpeg);
        assert!(read_reference_bytes(&dest, &bundled, "../F001").is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn bundled_reference_photos_are_complete_jpegs_without_exif() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/fotos");
        let ids = list_references(&dir).unwrap();
        assert_eq!(ids.len(), 104);
        assert!(ids.contains(&"F006".to_string()));
        assert!(ids.contains(&"F149".to_string()));
        for id in &ids {
            let bytes = fs::read(dir.join(format!("{id}.jpg"))).unwrap();
            assert_eq!(photo_mime(&bytes).as_deref(), Ok("image/jpeg"));
            assert!(
                !bytes.windows(2).any(|w| w == [0xff, 0xe1])
                    && !bytes.windows(4).any(|w| w == *b"Exif"),
                "{id} todavía tiene metadatos EXIF"
            );
        }
    }

    // Datos de EJEMPLO, inventados para la prueba: no son costos reales.
    const EJEMPLO_COSTOS: &str = "codigo,planta,altura,costo_unitario,fuente\n\
SF-001,Palma múltiple (EJEMPLO),150,$12.50,EJEMPLO\n\
SF-001,Palma múltiple (EJEMPLO),,\"9,75\",EJEMPLO\n\
SF-089-002,Ejemplo,,40,EJEMPLO\n\
SF-002,Palma roja (EJEMPLO),40–60 cm,,EJEMPLO sin costo\n\
SF-001-003,Palma múltiple (EJEMPLO),200,Sin costo,EJEMPLO\n\
SF-999,No existe (EJEMPLO),,1,EJEMPLO\n";

    #[test]
    fn example_costs_match_records_and_survive_backup_and_reopen() {
        let costs = parse_costs(EJEMPLO_COSTOS.as_bytes()).unwrap();
        assert_eq!(costs.len(), 6);
        assert_eq!(costs[4].costo_unitario, None);
        assert_eq!(costs[0].costo_unitario, Some(12.5));
        assert_eq!(costs[1].costo_unitario, Some(9.75));
        assert_eq!(costs[3].costo_unitario, None);
        let records = parse_csv(SEED.as_bytes()).unwrap();
        let view = build_cost_view(&records, &costs, None);
        let find = |id: &str| view.records.iter().find(|c| c.record_id == id).cloned();
        let exact = find("SF-001-002").unwrap();
        assert_eq!(
            (exact.costo_unitario, exact.coincidencia),
            (Some(12.5), "planta y altura")
        );
        let general = find("SF-001-001").unwrap();
        assert_eq!(
            (general.costo_unitario, general.coincidencia),
            (Some(9.75), "planta")
        );
        assert_eq!(find("SF-089-002").unwrap().coincidencia, "registro");
        let blank = find("SF-002-001").unwrap();
        assert_eq!(
            (blank.costo_unitario, blank.coincidencia),
            (None, "planta y altura")
        );
        assert!(find("SF-002-002").is_none());
        let explicit = find("SF-001-003").unwrap();
        assert_eq!(
            (explicit.costo_unitario, explicit.coincidencia),
            (None, "registro")
        );
        assert_eq!(view.unmatched, vec!["SF-999".to_string()]);
        assert!(parse_costs(
            b"codigo,planta,altura,costo_unitario,fuente\nSF-001,x,10,abc,EJEMPLO\n"
        )
        .is_err());
        assert!(parse_costs(b"codigo,planta,costo_unitario\nSF-001,x,1\n").is_err());
        assert!(parse_costs(
            b"codigo,planta,altura,costo_unitario,fuente\nSF-001,x,150,1,E\nSF-001,x,150 cm,2,E\n"
        )
        .is_err());

        let root = test_root("costos");
        let db = Database::open(root.clone()).unwrap();
        {
            let mut connection = db.connection.lock().unwrap();
            let tx = connection.transaction().unwrap();
            replace_costs(&tx, &costs).unwrap();
            tx.commit().unwrap();
            let view = cost_view(&connection).unwrap();
            assert_eq!((view.rows, view.with_cost), (6, 4));
            assert!(view.imported_at.is_some());
        }
        // El respaldo previo a una actualización conserva los costos.
        let path = db.automatic_backup("actualizacion").unwrap();
        let copy = Connection::open(&path).unwrap();
        assert_eq!(load_costs(&copy).unwrap().len(), 6);
        drop(copy);
        drop(db);
        // Al reabrir (como tras instalar una versión nueva) siguen ahí.
        let reopened = Database::open(root.clone()).unwrap();
        {
            let connection = reopened.connection.lock().unwrap();
            assert_eq!(load_costs(&connection).unwrap(), costs);
            clear_cost_rows(&connection).unwrap();
            assert_eq!(cost_view(&connection).unwrap(), CostView::default());
        }
        drop(reopened);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn no_real_cost_files_are_bundled() {
        let ignore = include_str!("../../.gitignore");
        assert!(ignore.lines().any(|l| l.trim() == "costos*.csv"));
        assert!(ignore
            .lines()
            .any(|l| l.trim() == "inventario-costos-privado/"));
        assert!(!SEED.contains("costo"));
    }

    /// Valida un CSV privado sin copiarlo al repositorio. Solo imprime conteos.
    /// VIVERO_COSTOS_CSV=/ruta/costos.csv cargo test -- --ignored validar_costos_privados
    #[test]
    #[ignore]
    fn validar_costos_privados() {
        let path = std::env::var("VIVERO_COSTOS_CSV").expect("Falta VIVERO_COSTOS_CSV");
        let costs = parse_costs(&fs::read(path).unwrap()).unwrap();
        let records = parse_csv(SEED.as_bytes()).unwrap();
        let view = build_cost_view(&records, &costs, None);
        let by_record = view
            .records
            .iter()
            .filter(|c| c.coincidencia == "registro")
            .count();
        let priced = view
            .records
            .iter()
            .filter(|c| c.costo_unitario.is_some())
            .count();
        println!(
            "filas={} con_costo={} sin_costo={} registros_empatados={} por_id_registro={} registros_con_costo={} codigos_sin_registro={}",
            view.rows, view.with_cost, view.rows - view.with_cost, view.records.len(), by_record, priced, view.unmatched.len()
        );
    }
}
