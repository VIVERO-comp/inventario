# Cambios de Inventario Vivero Rose

## 0.1.5

- Importar costos desde un CSV de esta computadora (Más › Importar costos). Se empatan por ID de registro y se guardan solo en la base local.
- Costo unitario y costo total (cantidad × costo) en cada tarjeta y en la ficha; total por tipo y total general. Donde no hay costo dice «Sin costo».
- Opción «Borrar costos importados». Las actualizaciones y los respaldos conservan los costos.

## 0.1.4

- Catálogo por tipo de planta: título grande con el total y debajo una fila de tarjetas, una por altura.
- Cada tarjeta muestra foto, altura, cantidad y estado; al tocarla se abre ese ejemplar en la ficha.
- Filas deslizables: flechas en la computadora y deslizar con el dedo en el celular.
- Ventana de actualización renovada, con animaciones suaves y progreso en porcentaje.
- Las novedades de cada versión se muestran en la ventana de actualización.

## 0.1.3

- Catálogo nuevo a todo el ancho, sin barra lateral: tarjetas agrupadas por categoría y nombre comercial, búsqueda instantánea y filtros de categoría, altura, disponibilidad y fotos pendientes. 4–5 tarjetas por fila en computadora y 2 en el celular.
- Ficha por tipo de planta al tocar el nombre: galería, totales (disponibles, reservadas, vendidas, enfermería), ejemplares agrupados por altura con su ID, fotos propias de cada ejemplar, manual de cuidado e historial.
- Fotos: carrusel con flechas, puntos y pantalla completa; tomar foto, subir de la galería, añadir más, elegir la principal y eliminar con confirmación (queda en el historial). La foto queda solo en el ejemplar elegido.
- Se recuperan 104 fotos originales del 1/12 (Drive «Inventario San Francisco (privado)»), comprimidas a 1200 px y calidad 80, sin metadatos EXIF ni GPS, e incluidas en el paquete de la app. Se muestran al abrir, como «referencia del tipo»: no se asignan a un ejemplar ni a una altura. El menú «Importar fotos de referencia» sigue disponible. 56 archivos citados en el CSV siguen sin aparecer.
- Estados de venta (Disponible, Reservada, Recién vendida, Vendida, Enfermería) solo se muestran; los controla Grok desde fuera y la conexión todavía no existe. Sin botones de vender ni reservar.
- Manual de cuidado por planta: todo queda «Pendiente de verificar» hasta tener datos verificados con fuente.
- Pestaña «Compras»: comparación de la recepción del 30/11 con el inventario (plantas nuevas, diferencias, posibles duplicados, fotos pendientes). Solo vista.
- Pestaña «Móvil»: interfaz preparada; sincronización marcada como no conectada.
- Actualización obligatoria con ventana central que no se puede cerrar: versión instalada → nueva, novedades, porcentaje de descarga e instalación, respaldo previo, reintento ante error y modo consulta si no hay conexión. Busca actualización al abrir, al volver a la app y cada 5 minutos.

## 0.1.2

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
