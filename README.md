# Inventario Vivero Rose — San Francisco

Aplicación de escritorio en español para el conteo físico. SQLite guarda registros, historial, fotos originales y respaldos en el equipo. El archivo inventario.csv es la fuente inicial y se conserva también en la base como referencia histórica.

## Uso

1. Abre la app. Los 187 registros originales se cargan la primera vez.
2. Usa el buscador y la vista Pendientes para revisar el conteo. Los cambios sobre cantidades, alturas o estados de conteo de origen requieren confirmación.
3. En una fila con varias unidades de control individual, usa **Identificar ejemplar** después de verificarlo físicamente. Escribe el ID de su etiqueta y la altura medida. La cantidad original queda visible en la ficha y la tabla descuenta de esa fila las fichas ya creadas.
4. Adjunta la foto original y reserva el ejemplar desde su ficha. Las rutas de foto históricas del CSV siguen disponibles como referencias.
5. Usa **Respaldar** para copiar la base completa con las fotos. Conserva la copia antes de cambiar de equipo. El CSV permite intercambiar registros. Usa el respaldo SQLite para trasladar también fotos e historial.

## Desarrollo

Con Rust estable y Node instalados, ejecuta `npm ci`, `npm run tauri -- icon web/icon.svg` y `npm run tauri -- dev`. Las pruebas de datos se ejecutan con `cargo test --locked --no-default-features --manifest-path src-tauri/Cargo.toml`.

## Publicación

El workflow **Inventario de escritorio** compila un instalador Mac universal y uno Windows x64. Las compilaciones de prueba se descargan como artefactos de Actions. Una ejecución manual con `publish` prepara una versión firmada en borrador en GitHub Releases.

Para publicar, configura la variable `TAURI_UPDATER_PUBLIC_KEY` y los secretos `TAURI_SIGNING_PRIVATE_KEY` y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Si no hay certificado de Apple, la publicación de Mac usa firma ad-hoc y no se notaria. Para firmar con Developer ID y notariar, configura también `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_PASSWORD` y `APPLE_TEAM_ID`. Usa la misma clave del actualizador en las versiones sucesivas y conserva una copia privada.

Incrementa las versiones de Cargo.toml, tauri.conf.json y package.json, actualiza los archivos lock y añade las notas a CHANGELOG.md. Revisa los instaladores, sus firmas y el manifiesto latest.json antes de publicar el borrador. Prueba la actualización obligatoria con dos versiones firmadas consecutivas y con una base que contenga una reserva, una foto declarada original por el vivero, un cambio con historial y un respaldo. Conserva el mismo identificador de aplicación en ambas versiones.

La app permite conteo local durante una caída de internet si todavía no detectó una nueva versión. Una versión detectada queda registrada en SQLite y restringe la edición hasta que se instale la versión requerida. La consulta y los respaldos siguen disponibles. Los borradores de edición se conservan antes de actualizar.
