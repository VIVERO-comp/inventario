# Plan de vuelta atrás · 0.1.3 (rama inventario-vista-v2)

Criterios de éxito medibles
- `cargo test --locked --no-default-features`: 4 pruebas en verde (incluye 187 registros, 1448 unidades, fotos: alta, principal y borrado).
- `node --check web/app.js` sin errores.
- CI «Inventario de escritorio» por workflow_dispatch SIN publish: compila Mac (universal) y Windows.
- Al abrir: 118 tipos, 187 registros; 60 tipos con foto de referencia; consola sin errores.

Si algo falla ANTES de publicar
- No se fusiona ni se publica. La rama queda aparte; `vista-tienda` (5d7e2d6, v0.1.2) sigue siendo la última versión.
- Borrar la rama solo con OK de Abraham: `git push origin --delete inventario-vista-v2`.

Si algo falla DESPUÉS de publicar 0.1.3 (solo con OK de Abraham)
1. En GitHub: `gh release edit v0.1.2 --repo VIVERO-comp/inventario --latest` y pasar v0.1.3 a borrador: `gh release edit v0.1.3 --repo VIVERO-comp/inventario --draft=true`. Así latest.json vuelve a apuntar a 0.1.2 y nadie más actualiza.
2. Las computadoras que ya instalaron 0.1.3: reinstalar el instalador de v0.1.2 (DMG / NSIS de la release v0.1.2). El actualizador no baja de versión solo.
3. Datos: 0.1.3 NO cambia el esquema SQLite (sigue en versión 1). La foto principal se guarda en `settings` (`foto_principal:<ID>`); 0.1.2 la ignora. Las fotos que se tomen en 0.1.3 siguen en la tabla `photos` y 0.1.2 las muestra.
4. Antes de instalar se crea un respaldo automático en la carpeta de datos de la app, `respaldos/actualizacion-*.sqlite`. Si hiciera falta, se restaura con «Restaurar respaldo».

Qué no se puede probar sin publicar
- La descarga e instalación reales del actualizador firmado (necesitan una release con latest.json). Se probó la ventana, el progreso y el error con una simulación.
