"use strict";

const $ = (id) => document.getElementById(id);
const { invoke } = window.__TAURI__.core;
const { ask, open, save } = window.__TAURI__.dialog;
const confirm = (message) => ask(message, { okLabel: "Sí", cancelLabel: "Cancelar" });
const state = { view: "store", model: null, selected: null, form: null, draft: null, dirty: false, checking: false, installing: false };
const formatter = new Intl.NumberFormat("es-PA");
const searchText = (value) => String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const quantity = (record) => record.cantidad === "" ? null : Number(record.cantidad);
const dialog = $("modal");
const photoCache = new Map();
const photoQueue = [];
let photoBusy = false;
const photoObserver = "IntersectionObserver" in window ? new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    photoObserver.unobserve(entry.target);
    queuePhoto(entry.target);
  }
}, { rootMargin: "300px" }) : null;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action, options = {}) {
  const node = element("button", text, options.primary ? "primary" : "");
  node.type = "button";
  if (options.edit) node.dataset.mutation = "";
  node.addEventListener("click", () => run(action));
  return node;
}

function notify(message, error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", error);
}

async function run(action) {
  try { await action(); }
  catch (error) { notify(String(error), true); }
}

function childCounts() {
  const counts = new Map();
  for (const item of state.model.records) {
    const parent = item.id_registro_origen;
    if (parent) counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  return counts;
}

function hasPhoto(record) {
  return state.model.photos.some((photo) => photo.record_id === record.id_registro);
}

function firstPhoto(record) {
  return state.model.photos.find((photo) => photo.record_id === record.id_registro);
}

function queuePhoto(image) {
  const id = Number(image.dataset.photo);
  if (photoCache.has(id)) { showPhoto(image, photoCache.get(id)); return; }
  photoQueue.push(image);
  nextPhoto();
}

function showPhoto(image, source) {
  image.src = source;
  image.closest(".card-photo")?.classList.add("has-photo");
}

async function nextPhoto() {
  if (photoBusy) return;
  photoBusy = true;
  while (photoQueue.length) {
    const image = photoQueue.shift();
    const id = Number(image.dataset.photo);
    try {
      if (!photoCache.has(id)) photoCache.set(id, await invoke("read_photo", { id }));
      showPhoto(image, photoCache.get(id));
    } catch { /* la tarjeta conserva su imagen provisional */ }
  }
  photoBusy = false;
}

function hue(text) {
  let value = 0;
  for (const char of String(text)) value = (value * 31 + char.codePointAt(0)) % 360;
  return value;
}

function description(record) {
  const notes = (record.observaciones ?? "").trim();
  if (notes) return notes;
  return "Sin descripción todavía.";
}

function card(record, outstanding) {
  const node = element("button", undefined, "card");
  node.type = "button";
  node.dataset.id = record.id_registro;
  node.classList.toggle("selected", record.id_registro === state.selected);
  node.setAttribute("aria-label", record.nombre_comercial_comun + ", " + record.id_registro);
  const frame = element("div", undefined, "card-photo");
  frame.style.setProperty("--tone", String(hue(record.id_planta || record.nombre_comercial_comun)));
  const holder = element("div", undefined, "card-placeholder");
  holder.setAttribute("aria-hidden", "true");
  holder.append(element("span", "🌿", "leaf"), element("small", "Sin foto", "no-photo"));
  frame.append(holder);
  const photo = firstPhoto(record);
  if (photo) {
    const image = element("img");
    image.alt = record.nombre_comercial_comun;
    image.loading = "lazy";
    image.dataset.photo = String(photo.id);
    frame.append(image);
    if (photoCache.has(photo.id)) showPhoto(image, photoCache.get(photo.id));
    else if (photoObserver) photoObserver.observe(image);
    else queuePhoto(image);
  }
  if (record.reservado) frame.append(element("span", "Reservado", "ribbon"));
  const body = element("div", undefined, "card-body");
  const known = quantity(record);
  const chips = element("div", undefined, "chips");
  if (record.altura_cm) chips.append(element("span", record.altura_cm + " cm", "pill"));
  chips.append(element("span", known === null ? "Cantidad pendiente" : formatter.format(known - outstanding) + (known - outstanding === 1 ? " unidad" : " unidades"), "pill"));
  const status = record.reservado ? "Reservado" : record.estado_conteo || "Pendiente";
  chips.append(element("span", status, pending(record, outstanding) ? "pill warn" : "pill"));
  body.append(element("h3", record.nombre_comercial_comun, "card-name"));
  if (record.nombre_cientifico_probable) body.append(element("p", record.nombre_cientifico_probable, "card-science"));
  body.append(element("p", description(record), "card-description"), chips, element("small", record.id_registro, "card-code"));
  node.append(frame, body);
  node.addEventListener("click", () => run(() => select(record.id_registro)));
  return node;
}

function renderCatalog(results, counts) {
  const cards = results.map((record) => card(record, counts.get(record.id_registro) ?? 0));
  if (!cards.length) cards.push(element("p", "No hay registros para esta búsqueda.", "empty"));
  $("catalog").replaceChildren(...cards);
}

function setView(view, remember = true) {
  state.view = view === "table" ? "table" : "store";
  $("layout").dataset.view = state.view;
  $("view-store").setAttribute("aria-pressed", String(state.view === "store"));
  $("view-table").setAttribute("aria-pressed", String(state.view === "table"));
  if (remember) { try { localStorage.setItem("vista-inventario", state.view); } catch { /* sin almacenamiento */ } }
}

function pending(record, children) {
  if (record.reservado) return false;
  if (["Pendiente", "Por conciliar", "Reconteo pendiente", "Nuevo conteo pendiente", "Estimado"].includes(record.estado_conteo)) return true;
  if (!record.cantidad || !record.altura_cm || record.estado_identificacion === "Pendiente") return true;
  if (record.control_sugerido !== "Individual") return false;
  return quantity(record) > 1 ? children < quantity(record) : !hasPhoto(record);
}

function renderRows() {
  if (!state.model) return;
  const counts = childCounts();
  const query = searchText($("search").value.trim());
  const filter = $("filter").value;
  const results = state.model.records.filter((record) => {
    const matchesText = searchText([record.nombre_comercial_comun, record.nombre_cientifico_probable, record.id_registro, record.categoria_comercial].join(" ")).includes(query);
    if (!matchesText) return false;
    if (filter === "pending") return pending(record, counts.get(record.id_registro) ?? 0);
    if (filter === "reserved") return record.reservado;
    return !filter || record.control_sugerido === filter;
  });
  const rows = results.map((record) => {
    const tr = element("tr");
    tr.classList.toggle("selected", record.id_registro === state.selected);
    const name = element("td");
    name.append(button(record.nombre_comercial_comun, () => select(record.id_registro)), element("small", record.id_registro));
    const known = quantity(record);
    const outstanding = counts.get(record.id_registro) ?? 0;
    const label = record.reservado ? "Reservado" : record.estado_conteo;
    const status = element("td");
    status.append(element("span", label || "Pendiente", pending(record, outstanding) ? "pill warn" : "pill"));
    tr.append(name, element("td", record.altura_cm ? record.altura_cm + " cm" : "—"),
      element("td", known === null ? "—" : String(known - outstanding)), status);
    return tr;
  });
  renderCatalog(results, counts);
  $("rows").replaceChildren(...rows);
  if (!rows.length) {
    const row = element("tr");
    const cell = element("td", "No hay registros para esta búsqueda.");
    cell.colSpan = 4;
    row.append(cell);
    $("rows").append(row);
  }
  const count = state.model.records.filter((item) => pending(item, counts.get(item.id_registro) ?? 0)).length;
  $("summary").textContent = formatter.format(state.model.records.length) + " registros · " + formatter.format(count) + " pendientes · v" + state.model.version;
  $("row-count").textContent = formatter.format(results.length) + " registros visibles";
}

function field(name, label, value, options = {}) {
  const wrapper = element("label", label);
  const input = element(options.choices ? "select" : options.multiline ? "textarea" : "input");
  input.name = name;
  if (options.choices) {
    for (const choice of options.choices) {
      const option = element("option", choice || "Pendiente");
      option.value = choice;
      input.append(option);
    }
  }
  input.value = value ?? "";
  input.readOnly = Boolean(options.readonly);
  input.required = Boolean(options.required);
  wrapper.append(input);
  return wrapper;
}

function readDraft() {
  if (!state.form) return null;
  const values = Object.fromEntries(new FormData(state.form));
  return { selected: state.selected, values, expected: state.form.expected };
}

function renderDetails() {
  const detail = $("detail");
  detail.replaceChildren();
  state.form = null;
  const record = state.model.records.find((item) => item.id_registro === state.selected);
  if (!record && state.selected !== "") {
    detail.append(element("p", "Selecciona una planta para ver su ficha."));
    return;
  }
  const draft = state.draft?.selected === state.selected ? state.draft.values : null;
  const values = draft ?? record ?? { control_sugerido: "Grupo", estado_conteo: "Pendiente" };
  detail.append(element("h2", record?.nombre_comercial_comun ?? "Agregar planta"));
  if (record?.id_registro_origen) detail.append(element("small", "Origen: " + record.id_registro_origen));
  const form = element("form");
  form.expected = draft ? state.draft.expected : record ?? null;
  state.form = form;
  const pair = (a, b) => {
    const row = element("div", undefined, "pair");
    row.append(a, b);
    return row;
  };
  form.append(
    field("nombre_comercial_comun", "Nombre comercial", values.nombre_comercial_comun, { required: true }),
    field("nombre_cientifico_probable", "Nombre científico probable", values.nombre_cientifico_probable),
    pair(field("id_registro", "ID del registro", values.id_registro, { readonly: Boolean(record), required: true }),
      field("id_planta", "Código de planta", values.id_planta, { required: true })),
    pair(field("cantidad", "Cantidad registrada", values.cantidad), field("altura_cm", "Altura o rango (cm)", values.altura_cm)),
    pair(field("control_sugerido", "Control", values.control_sugerido, { choices: ["Grupo", "Individual"] }),
      field("estado_conteo", "Conteo", values.estado_conteo, { choices: [...new Set(["Pendiente", "Contado", "Estimado", "Reconteo pendiente", "Por conciliar", "Nuevo conteo pendiente", values.estado_conteo ?? "Pendiente"])] })),
    field("estado_identificacion", "Identificación", values.estado_identificacion, { choices: [...new Set(["", "Pendiente", "Probable", "Confirmada", values.estado_identificacion ?? ""])] }),
    field("categoria_comercial", "Categoría", values.categoria_comercial),
    field("observaciones", "Descripción (se muestra en la tarjeta)", values.observaciones, { multiline: true }),
    field("reason", "Motivo del cambio", values.reason, { required: true }),
    button("Guardar ficha", () => form.requestSubmit(), { primary: true, edit: true }),
  );
  form.addEventListener("input", () => { state.dirty = true; });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      const { reason, ...changes } = readDraft().values;
      const updated = { ...record, ...changes, reservado: record?.reservado ?? false };
      const adjustsCount = record && ["cantidad", "altura_cm", "estado_conteo"].some((key) => record[key] !== updated[key]);
      const approved = adjustsCount ? await confirm("¿Autorizas cambiar los datos de conteo de " + record.id_registro + "?") : false;
      if (adjustsCount && !approved) return;
      await invoke("save_record", { record: updated, expected: form.expected, reason, approved });
      await reload(updated.id_registro);
      notify("Ficha guardada.");
    });
  });
  detail.append(form);
  if (!record) return;
  const controls = element("div", undefined, "actions");
  detail.append(element("h3", "Ejemplar y fotos"), controls);
  const count = childCounts().get(record.id_registro) ?? 0;
  if (record.control_sugerido === "Individual" && quantity(record) > 1) {
    detail.append(element("p", count + " de " + quantity(record) + " ejemplares individualizados."));
    controls.append(button("Identificar ejemplar", () => splitDialog(record), { edit: true }));
  }
  if (record.control_sugerido === "Individual" && quantity(record) === 1 && (record.reservado || hasPhoto(record) && record.altura_cm)) {
    controls.append(button(record.reservado ? "Liberar" : "Reservar", () => reservationDialog(record), { edit: true }));
  }
  controls.append(button("Adjuntar foto original", async () => {
    const path = await open({ filters: [{ name: "Fotos", extensions: ["jpg", "jpeg", "png", "webp"] }] });
    if (!path) return;
    await invoke("add_photo", { recordId: record.id_registro, path });
    await reload(record.id_registro);
    notify("Foto original guardada en el inventario.");
  }, { edit: true }));
  for (const photo of state.model.photos.filter((item) => item.record_id === record.id_registro)) {
    detail.append(button(photo.name, async () => {
      const image = element("img", undefined, "photo");
      image.alt = record.nombre_comercial_comun;
      image.src = await invoke("read_photo", { id: photo.id });
      showDialog(image, button("Cerrar", () => dialog.close()));
    }));
  }
  if (record.rutas_fotos) detail.append(element("small", record.estado_foto + " · originales referenciados en el CSV."));
  const entries = state.model.history.filter((change) => change.record_id === record.id_registro);
  if (entries.length) {
    const list = element("ul", undefined, "history");
    for (const change of entries) {
      const date = new Date(change.at).toLocaleString("es-PA");
      list.append(element("li", date + " · " + change.field + " · " + (change.previous || "—") + " → " + (change.current || "—") + " · " + change.reason));
    }
    detail.append(element("h3", "Historial"), list);
  }
}

function showDialog(...nodes) {
  $("modal-body").replaceChildren(...nodes);
  if (!dialog.open) dialog.showModal();
  enforceUpdate();
}

function reservationDialog(record) {
  const action = record.reservado ? "Liberar ejemplar" : "Reservar ejemplar";
  const form = element("form");
  form.append(field("reason", "Motivo", "", { required: true }),
    button(action, () => form.requestSubmit(), { primary: true, edit: true }));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      const reason = new FormData(form).get("reason");
      await invoke("save_record", { record: { ...record, reservado: !record.reservado }, expected: record, reason, approved: false });
      dialog.close();
      await reload(record.id_registro);
      notify(record.reservado ? "Ejemplar liberado." : "Ejemplar reservado.");
    });
  });
  showDialog(element("h2", action), form, button("Cancelar", () => dialog.close()));
}

function splitDialog(record) {
  const form = element("form");
  form.append(field("id", "ID de la etiqueta física", "", { required: true }),
    field("height", "Altura medida (cm)", "", { required: true }),
    field("reason", "Motivo", "Ejemplar identificado físicamente", { required: true }),
    button("Crear ficha", () => form.requestSubmit(), { primary: true, edit: true }));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      const values = new FormData(form);
      await invoke("split_record", { parentId: record.id_registro, newId: values.get("id"), height: values.get("height"), reason: values.get("reason") });
      dialog.close();
      await reload(values.get("id").trim());
      notify("Ejemplar individualizado.");
    });
  });
  showDialog(element("h2", "Identificar ejemplar"), form, button("Cancelar", () => dialog.close()));
}

function enforceUpdate() {
  const required = state.model?.update_required;
  $("update").hidden = !required;
  if (required) {
    $("update-title").textContent = "Actualización obligatoria · v" + required;
    $("update-note").textContent = state.installing ? "Preparando el respaldo y descargando la actualización…" : "Puedes consultar los registros y crear un respaldo.";
  }
  $("install").disabled = state.installing;
  document.querySelectorAll("[data-mutation], #detail input, #detail select, #detail textarea").forEach((node) => {
    node.disabled = Boolean(required);
  });
}

async function reload(selected = state.selected) {
  state.model = await invoke("snapshot");
  state.dirty = false;
  state.draft = null;
  if (state.model.draft) {
    try { state.draft = JSON.parse(state.model.draft); }
    catch { notify("El borrador guardado no se pudo leer.", true); }
  }
  state.selected = selected ?? state.draft?.selected ?? null;
  renderRows();
  renderDetails();
  enforceUpdate();
}

async function select(id) {
  if (state.selected === id) return;
  if (state.dirty && !(await confirm("¿Descartar los cambios sin guardar en esta ficha?"))) return;
  state.selected = id;
  state.dirty = false;
  renderRows();
  renderDetails();
  enforceUpdate();
}

async function checkUpdate(manual = false) {
  if (!state.model || state.checking || state.installing) return null;
  state.checking = true;
  $("check").disabled = true;
  try {
    const version = await invoke("check_update");
    if (version) {
      if (state.dirty && state.form) {
        state.draft = readDraft();
        await invoke("save_draft", { draft: JSON.stringify(state.draft) });
        state.dirty = false;
      }
      state.model.update_required = version;
      enforceUpdate();
    } else if (manual) notify("Estás usando la versión estable actual.");
    return version;
  } catch (error) {
    if (manual) notify("No se pudo comprobar la actualización. " + error, true);
    return null;
  } finally {
    state.checking = false;
    $("check").disabled = false;
  }
}

async function importCsv() {
  const path = await open({ filters: [{ name: "Inventario CSV", extensions: ["csv"] }] });
  if (!path) return;
  const entries = await invoke("preview_import", { path });
  if (!entries.length) return notify("El CSV no agrega ni modifica registros.");
  const form = element("form");
  const list = element("div", undefined, "preview");
  const rows = entries.map((entry) => {
    const label = element("label", undefined, "check");
    const checkbox = element("input");
    checkbox.type = "checkbox";
    checkbox.checked = !entry.previous;
    label.append(checkbox);
    const changes = Object.keys(entry.record).filter((key) => entry.previous && entry.previous[key] !== entry.record[key]);
    const description = entry.previous ? changes.map((key) => key + ": " + (entry.previous[key] || "—") + " → " + (entry.record[key] || "—")).join(" · ") : "Nuevo registro";
    label.append(element("span", entry.record.id_registro + " · " + entry.record.nombre_comercial_comun + " · " + description));
    list.append(label);
    return checkbox;
  });
  form.append(list, field("reason", "Motivo de importación", "Importación CSV revisada", { required: true }),
    button("Aplicar seleccionados", () => form.requestSubmit(), { primary: true, edit: true }));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      const selected = entries.filter((_, index) => rows[index].checked);
      if (!selected.length) return notify("Selecciona al menos un registro.", true);
      const updates = selected.filter((entry) => entry.previous).length;
      const approved = updates ? await confirm("¿Autorizas reemplazar " + updates + " registros existentes con los valores mostrados?") : false;
      if (updates && !approved) return;
      await invoke("apply_import", { entries: selected, approved, reason: new FormData(form).get("reason") });
      dialog.close();
      await reload();
      notify(selected.length + " registros importados.");
    });
  });
  showDialog(element("h2", "Vista previa de importación"), form, button("Cancelar", () => dialog.close()));
}

$("search").addEventListener("input", renderRows);
$("filter").addEventListener("change", renderRows);
$("new").addEventListener("click", () => run(() => select("")));
$("check").addEventListener("click", () => run(() => checkUpdate(true)));
$("import").addEventListener("click", () => run(importCsv));
$("export").addEventListener("click", () => run(async () => {
  const path = await save({ defaultPath: "inventario.csv", filters: [{ name: "CSV", extensions: ["csv"] }] });
  if (path) {
    await invoke("export_csv", { path });
    notify("Inventario exportado.");
  }
}));
$("backup").addEventListener("click", () => run(async () => {
  const date = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
  const path = await save({ defaultPath: "vivero-rose-" + date + ".sqlite", filters: [{ name: "Respaldo", extensions: ["sqlite"] }] });
  if (path) {
    await invoke("backup", { path });
    notify("Respaldo guardado con las fotos y el historial.");
  }
}));
$("restore").addEventListener("click", () => run(async () => {
  const path = await open({ filters: [{ name: "Respaldo", extensions: ["sqlite"] }] });
  if (!path || !(await confirm("¿Restaurar este respaldo? Se guardará una copia de la base actual."))) return;
  await invoke("restore", { path });
  await reload();
  notify("Respaldo restaurado.");
}));
$("restore").dataset.mutation = "";
$("import").dataset.mutation = "";
$("install").addEventListener("click", () => run(async () => {
  await checkUpdate();
  state.installing = true;
  enforceUpdate();
  try { await invoke("install_update"); }
  finally { state.installing = false; enforceUpdate(); }
}));
window.addEventListener("online", () => run(() => checkUpdate()));
window.setInterval(() => run(() => checkUpdate()), 300_000);
async function initialize() {
  const buttons = [...document.querySelectorAll("header button, #check")];
  for (const node of buttons) node.disabled = true;
  $("retry").hidden = true;
  $("summary").textContent = "Abriendo inventario…";
  notify("");
  try {
    await invoke("initialize");
    await reload();
  } catch (error) {
    $("summary").textContent = "El inventario está pendiente de abrir.";
    notify("No se pudo abrir o migrar SQLite. " + error, true);
    $("retry").hidden = false;
    return;
  }
  for (const node of buttons) node.disabled = false;
  enforceUpdate();
  await checkUpdate();
}

$("view-store").addEventListener("click", () => setView("store"));
$("view-table").addEventListener("click", () => setView("table"));
try { setView(localStorage.getItem("vista-inventario") ?? "store", false); } catch { setView("store", false); }
$("retry").addEventListener("click", () => run(initialize));
run(initialize);
