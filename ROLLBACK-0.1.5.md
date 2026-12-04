# Plan de vuelta atrás · 0.1.5 (rama inventario-vista-v2, sin publicar)

Qué cambia
- Tabla nueva `costs` en la SQLite local (se crea con `CREATE TABLE IF NOT EXISTS`; el esquema sigue en versión 1).
- Comandos `preview_costs`, `import_costs`, `clear_costs` y menú «Importar costos» / «Borrar costos importados».
- Ningún costo real va en el repositorio, el paquete ni las publicaciones: `.gitignore` excluye `costos*.csv` e `inventario-costos-privado/`; las pruebas usan solo datos marcados EJEMPLO.

Criterios de éxito medibles
- `cargo test --locked --no-default-features`: 8 pruebas en verde (incluye costos de EJEMPLO: empate, «sin costo», respaldo y reapertura conservan los costos, borrado).
- `node --check web/app.js` sin errores.
- `git grep -i costo_unitario` solo muestra código y datos EJEMPLO; ningún CSV de costos versionado.
- Captura con costos de EJEMPLO: tarjetas con costo unitario y total, «Sin costo», total por tipo y general.

Si algo falla ANTES de publicar
- No se fusiona ni se publica. Revertir el commit en la rama: `git revert <sha>`; 0.1.4 sigue siendo la última versión.

Si algo falla DESPUÉS de publicar 0.1.5 (solo con OK de Abraham)
1. `gh release edit v0.1.4 --repo VIVERO-comp/inventario --latest` y pasar v0.1.5 a borrador (`--draft=true`) para que nadie más actualice.
2. Quien ya instaló 0.1.5: reinstalar el instalador de v0.1.4. 0.1.4 ignora la tabla `costs` (no la lee ni la borra), así que los costos quedan guardados por si se vuelve a 0.1.5.
3. Para quitar los costos de una computadora: «Borrar costos importados» (hace respaldo automático antes) o restaurar un respaldo anterior a la importación (`respaldos/antes-de-importar-costos-*.sqlite`).

Aviso
- «Respaldar» guarda la base completa, costos incluidos: guardar esos respaldos solo en lugares privados.
