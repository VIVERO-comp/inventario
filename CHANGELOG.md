# Cambios de Inventario Vivero Rose

## Sin publicar (rama vista-tienda)

- Vista principal tipo tienda: cuadrícula de tarjetas con foto, nombre, descripción, altura, unidades y estado. Al tocar una tarjeta se abre la ficha actual. Se conservan la búsqueda y los filtros, y la vista de tabla sigue disponible con el botón «Tabla».
- Las tarjetas usan las fotos guardadas en la base; sin foto muestran una imagen provisional. La descripción es el campo Observaciones.

## 0.1.1

- Primera versión firmada con actualizador para Mac y Windows. En Mac la firma es ad-hoc, sin notarización de Apple.
- Corrige el cierre al abrir la app: la configuración del actualizador (clave pública y endpoint) ahora está siempre en tauri.conf.json, así las compilaciones de prueba también arrancan.
- Agrega el ícono de la aplicación (src-tauri/icons, referenciado en bundle.icon).
- Mac: se genera también el paquete .app (app.tar.gz y su firma) para que latest.json incluya darwin y la actualización automática funcione en Mac.
- La semilla de una instalación nueva sigue siendo el inventario.csv de e200c49 (los 187 registros originales). El CSV actual de main tiene 18 fichas con control_sugerido vacío que esta versión rechaza («Tipo de control inválido»); esas fichas y los cambios posteriores se incorporan con Importar CSV una vez corregido el archivo o el importador.

## 0.1.0

- Inventario local de San Francisco con 187 registros originales.
- Edición, reconteos pendientes, individualización, reservas y fotografías originales.
- Vista previa de CSV, historial y respaldos SQLite con restauración.
- Preparación de instaladores y flujo de actualización firmada.
