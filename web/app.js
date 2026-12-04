"use strict";

/* Inventario Vivero Rose · vista v2
   - Catálogo agrupado por categoría y nombre comercial.
   - Ficha por tipo de planta con ejemplares por altura, fotos, cuidados e historial.
   - Los estados de venta los controla Grok desde fuera; aquí solo se muestran.
   - Sin conexión a Odoo ni a ningún servicio externo. */

const $ = (id) => document.getElementById(id);
const { invoke } = window.__TAURI__.core;
const { ask, open, save } = window.__TAURI__.dialog;
const listen = window.__TAURI__.event?.listen ?? (async () => () => {});
const confirmAsk = (message) => ask(message, { okLabel: "Sí", cancelLabel: "Cancelar" });
const formatter = new Intl.NumberFormat("es-PA");
const fmt = (n) => formatter.format(n);
const moneyFormatter = new Intl.NumberFormat("es-PA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n) => "$" + moneyFormatter.format(n);
const norm = (value) => String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const SALE_STATES = ["Disponible", "Reservada", "Recién vendida", "Vendida", "Enfermería"];
const CARE_FIELDS = [
  ["riego", "Frecuencia de riego"], ["agua", "Cantidad de agua"], ["humedad", "Humedad del sustrato"],
  ["luz", "Luz"], ["limpieza", "Limpieza de hojas"], ["quimicos", "Químicos compatibles"],
  ["fertilizantes", "Fertilizantes"], ["plagas", "Plagas frecuentes"], ["poda", "Poda"],
  ["evitar", "Productos a evitar"],
];
const PENDING_CARE = "Pendiente de verificar";

const state = {
  model: null, refs: { recuperables: [], faltantes: [], recoverable: new Set(), set: new Set() }, compras: null, care: {},
  page: "inventario", sheetType: null, sheetDirty: false, form: null, draft: null,
  checking: false, installing: false, lastCheck: 0, updateInfo: null, offlineReadOnly: false,
  pendingUpload: null,
};

const photoCache = new Map();
const photoQueue = [];
let photoBusy = false;
const photoObserver = "IntersectionObserver" in window ? new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    photoObserver.unobserve(entry.target);
    loadImage(entry.target);
  }
}, { rootMargin: "400px" }) : null;

/* ---------- utilidades de interfaz ---------- */

const ICONS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/>',
  star: '<path d="m12 3 2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.4 6.5 20.3l1-6.2L3 9.7l6.2-.9z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  cloud: '<path d="M7 18a5 5 0 1 1 1-9.9A6 6 0 0 1 19.5 10 4 4 0 0 1 18 18z"/><path d="M12 11v6M9.5 14.5 12 17l2.5-2.5"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  leaf: '<path d="M5 19c0-8 5-14 15-14 0 10-6 15-14 15"/><path d="M5 19 13 11"/>',
  check: '<path d="m5 12 4 4 10-10"/>',
};

function svgIcon(name) {
  const span = document.createElement("span");
  span.className = "icon";
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[name] ?? "") + "</svg>";
  return span;
}

function hydrateIcons(root = document) {
  for (const node of root.querySelectorAll("[data-icon]")) {
    if (node.firstChild) continue;
    node.replaceWith(Object.assign(svgIcon(node.dataset.icon), { className: node.className || "icon" }));
  }
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function btn(label, action, options = {}) {
  const node = el("button", undefined, "btn" + (options.variant ? " " + options.variant : "") + (options.small ? " small" : ""));
  node.type = "button";
  if (options.icon) node.append(svgIcon(options.icon));
  if (label) node.append(el("span", label));
  if (options.title) { node.title = options.title; node.setAttribute("aria-label", options.title); }
  if (options.edit) node.dataset.mutation = "";
  node.addEventListener("click", (event) => { event.stopPropagation(); run(action); });
  return node;
}

let toastTimer = 0;
function notify(message, error = false) {
  const node = $("status");
  node.textContent = message;
  node.classList.toggle("error", error);
  node.classList.toggle("show", Boolean(message));
  clearTimeout(toastTimer);
  if (message) toastTimer = setTimeout(() => node.classList.remove("show"), error ? 9000 : 4000);
}

async function run(action) {
  try { await action(); }
  catch (error) { notify(String(error?.message ?? error), true); }
}

/* ---------- datos derivados ---------- */

function quantity(record) {
  return record.cantidad === "" || record.cantidad == null ? null : Number(record.cantidad);
}

function childCounts() {
  const counts = new Map();
  for (const item of state.model.records) {
    if (item.id_registro_origen) counts.set(item.id_registro_origen, (counts.get(item.id_registro_origen) ?? 0) + 1);
  }
  return counts;
}

function externalStates() {
  try { return JSON.parse(state.model.sale_states || "{}") ?? {}; }
  catch { return {}; }
}

/** Estado de venta de un registro. Solo lectura: lo envía Grok (no conectado) o sale de "reservado". */
function saleState(record, external) {
  const value = external[record.id_registro];
  if (SALE_STATES.includes(value)) return value;
  return record.reservado ? "Reservada" : "Disponible";
}

function stateClass(value) {
  return "st-" + norm(value).replace(/[^a-z]+/g, "-");
}

function heightValue(record) {
  const match = String(record.altura_cm ?? "").match(/\d+(?:[.,]\d+)?/);
  return match ? Number(match[0].replace(",", ".")) : null;
}

function category(type) {
  const explicit = type.records.find((r) => r.categoria_comercial)?.categoria_comercial;
  if (explicit) return explicit;
  const first = type.name.split(/[\s/]+/)[0];
  return CATEGORY_WORDS.get(norm(first)) ?? "Otras plantas";
}

// Agrupación visual por la primera palabra del nombre comercial (no es una clasificación botánica).
const CATEGORY_WORDS = new Map(Object.entries({
  palma: "Palmas", ficus: "Ficus", dieffenbachia: "Dieffenbachias", cordyline: "Cordylines", dracena: "Drácenas",
  monstera: "Monsteras", croton: "Crotones", pino: "Pinos y coníferas", cipres: "Pinos y coníferas", araucaria: "Pinos y coníferas",
  agave: "Agaves y suculentas", cactus: "Agaves y suculentas", jade: "Agaves y suculentas", mini: "Miniaturas",
  kalanchoe: "Agaves y suculentas", yuca: "Agaves y suculentas", lengua: "Agaves y suculentas",
  alocasia: "Alocasias", ixora: "Ixoras", millonaria: "Millonarias", pothos: "Pothos", duranta: "Durantas",
  clusia: "Clusias", jazmin: "Jazmines", cinta: "Cintas", palo: "Palo de Brasil", planta: "Por identificar", arbusto: "Por identificar",
}));

function userPhotos(recordId) {
  const list = state.model.photos.filter((photo) => photo.record_id === recordId);
  return list.sort((a, b) => Number(b.principal) - Number(a.principal) || a.id - b.id);
}

function refIds(record) {
  return String(record.ids_fotos ?? "").split(";").map((s) => s.trim()).filter((id) => /^F\d{3}$/.test(id) && state.refs.set.has(id));
}

function photoIds(record) {
  return String(record.ids_fotos ?? "").split(";").map((s) => s.trim()).filter(Boolean);
}

/** Fotos recuperadas que todavía no se importaron en esta computadora. */
function toImport(record) {
  return photoIds(record).filter((id) => /^F\d{3}$/.test(id) && !state.refs.set.has(id) && state.refs.recoverable.has(id));
}

/** Originales citados en el CSV que no aparecieron en ninguna fuente. */
function missingRefs(record) {
  return photoIds(record).filter((id) => !/^F\d{3}$/.test(id) || !state.refs.recoverable.has(id));
}

function emptyLabel(type) {
  if (type.pending.length) return "Foto de referencia por importar";
  if (type.missing.length) return "Foto original sin recuperar";
  return "Foto pendiente";
}

function buildTypes() {
  const counts = childCounts();
  const external = externalStates();
  const shared = new Map();
  for (const record of state.model.records) for (const id of refIds(record)) {
    if (!shared.has(id)) shared.set(id, new Set());
    shared.get(id).add(record.id_planta);
  }
  const costs = new Map((state.model.costs?.records ?? []).map((c) => [c.record_id, c]));
  const byId = new Map();
  for (const record of state.model.records) {
    const key = record.id_planta || record.id_registro;
    if (!byId.has(key)) byId.set(key, { id: key, name: record.nombre_comercial_comun, records: [] });
    byId.get(key).records.push(record);
  }
  const types = [];
  for (const type of byId.values()) {
    type.records.sort((a, b) => (heightValue(a) ?? 1e9) - (heightValue(b) ?? 1e9) || a.id_registro.localeCompare(b.id_registro));
    const first = type.records[0];
    type.science = first.nombre_cientifico_probable;
    type.confirmed = type.records.every((r) => r.estado_identificacion === "Confirmada");
    type.category = category(type);
    const refs = [...new Set(type.records.flatMap(refIds))];
    type.refs = refs.map((id) => ({ kind: "ref", id, shared: [...shared.get(id)].filter((p) => p !== type.id) }));
    type.pending = [...new Set(type.records.flatMap(toImport))];
    type.missing = [...new Set(type.records.flatMap(missingRefs))];
    type.own = type.records.flatMap((record) => userPhotos(record.id_registro).map((photo) => ({ kind: "own", photo, record })));
    const tally = { total: 0, Disponible: 0, Reservada: 0, "Recién vendida": 0, Vendida: 0, Enfermería: 0, unknown: 0 };
    for (const record of type.records) {
      const known = quantity(record);
      const units = known === null ? null : Math.max(known - (counts.get(record.id_registro) ?? 0), 0);
      record._units = units;
      record._state = saleState(record, external);
      const cost = costs.get(record.id_registro);
      record._cost = cost?.costo_unitario ?? null;
      record._costSource = cost?.fuente ?? "";
      record._costTotal = record._cost !== null && units !== null ? record._cost * units : null;
      if (units === null) { tally.unknown += 1; continue; }
      tally.total += units;
      tally[record._state] += units;
    }
    type.tally = tally;
    type.cost = {
      total: type.records.reduce((sum, r) => sum + (r._costTotal ?? 0), 0),
      missing: type.records.filter((r) => r._costTotal === null).length,
    };
    type.search = norm([type.name, type.science, type.id, type.category, ...type.records.map((r) => r.id_registro + " " + r.observaciones)].join(" "));
    types.push(type);
  }
  return types.sort((a, b) => a.name.localeCompare(b.name, "es"));
}

function gallery(type) {
  const own = type.own.map((item) => ({
    kind: "own", id: item.photo.id, caption: "Ejemplar " + item.record.id_registro + (item.record.altura_cm ? " · " + item.record.altura_cm + " cm" : ""),
    principal: item.photo.principal, recordId: item.record.id_registro,
  }));
  own.sort((a, b) => Number(b.principal) - Number(a.principal));
  const refs = type.refs.map((ref) => ({
    kind: "ref", id: ref.id,
    caption: "Referencia del tipo (" + ref.id + ") · no acredita un ejemplar" + (ref.shared.length ? " · compartida con " + ref.shared.join(", ") + ", revisar" : ""),
  }));
  return [...own, ...refs];
}

/* ---------- fotos ---------- */

function loadImage(image) {
  const id = image.dataset.ref ? "ref:" + image.dataset.ref : Number(image.dataset.photo);
  if (!id) return;
  if (photoCache.has(id)) { image.src = photoCache.get(id); markLoaded(image); return; }
  photoQueue.push(image);
  nextPhoto();
}

function markLoaded(image) {
  image.addEventListener("load", () => image.closest(".media")?.classList.add("loaded"), { once: true });
  if (image.complete && image.naturalWidth) image.closest(".media")?.classList.add("loaded");
}

async function nextPhoto() {
  if (photoBusy) return;
  photoBusy = true;
  while (photoQueue.length) {
    const image = photoQueue.shift();
    const id = image.dataset.ref ? "ref:" + image.dataset.ref : Number(image.dataset.photo);
    try {
      if (!photoCache.has(id)) photoCache.set(id, image.dataset.ref ? await invoke("read_reference", { id: image.dataset.ref }) : await invoke("read_photo", { id }));
      image.src = photoCache.get(id);
      markLoaded(image);
    } catch { /* se queda el marcador */ }
  }
  photoBusy = false;
}

function imageFor(slide, alt, eager = false) {
  const image = el("img");
  image.alt = alt;
  image.decoding = "async";
  if (slide.kind === "ref") image.dataset.ref = slide.id;
  else image.dataset.photo = String(slide.id);
  if (eager || !photoObserver) loadImage(image);
  else photoObserver.observe(image);
  return image;
}

function placeholder(label = "Foto pendiente") {
  const holder = el("div", undefined, "placeholder");
  holder.append(svgIcon("leaf"), el("small", label));
  return holder;
}

/** Carrusel con flechas, puntos y pantalla completa. */
function slider(slides, alt, options = {}) {
  const root = el("div", undefined, "slider media" + (options.large ? " large" : ""));
  root.append(placeholder(options.empty ?? "Foto pendiente"));
  if (!slides.length) return root;
  let index = 0;
  const frame = el("div", undefined, "slide-frame");
  const caption = el("p", undefined, "slide-caption");
  root.append(frame);
  const show = (next) => {
    index = (next + slides.length) % slides.length;
    const image = imageFor(slides[index], alt, true);
    frame.replaceChildren(image);
    caption.textContent = slides[index].caption ?? "";
    root.classList.toggle("is-ref", slides[index].kind === "ref");
    dots.forEach((dot, i) => dot.setAttribute("aria-current", String(i === index)));
  };
  const dots = [];
  if (slides.length > 1) {
    root.append(btn("", () => show(index - 1), { icon: "left", variant: "nav prev", title: "Foto anterior" }),
      btn("", () => show(index + 1), { icon: "right", variant: "nav next", title: "Foto siguiente" }));
    const dotBar = el("div", undefined, "dots");
    slides.slice(0, 12).forEach((_, i) => {
      const dot = el("button", undefined, "dot");
      dot.type = "button";
      dot.setAttribute("aria-label", "Foto " + (i + 1) + " de " + slides.length);
      dot.addEventListener("click", (event) => { event.stopPropagation(); show(i); });
      dots.push(dot);
      dotBar.append(dot);
    });
    root.append(dotBar);
    let startX = null;
    root.addEventListener("pointerdown", (event) => { startX = event.clientX; });
    root.addEventListener("pointerup", (event) => {
      if (startX === null) return;
      const delta = event.clientX - startX;
      startX = null;
      if (Math.abs(delta) > 40) show(index + (delta < 0 ? 1 : -1));
    });
  }
  root.append(btn("", () => openLightbox(slides, index, alt), { icon: "expand", variant: "nav full", title: "Ver a pantalla completa" }));
  if (options.caption) root.append(caption);
  if (options.lazy && photoObserver) {
    const probe = imageFor(slides[0], alt);
    frame.append(probe);
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { io.disconnect(); show(0); }
    }, { rootMargin: "400px" });
    io.observe(root);
    if (slides[0].kind === "ref") root.classList.add("is-ref");
    dots[0]?.setAttribute("aria-current", "true");
  } else show(0);
  return root;
}

function openLightbox(slides, start, alt) {
  const box = $("lightbox");
  let index = start;
  const stage = el("div", undefined, "lb-stage");
  const caption = el("p", undefined, "lb-caption");
  const counter = el("span", undefined, "lb-counter");
  const show = (next) => {
    index = (next + slides.length) % slides.length;
    stage.replaceChildren(imageFor(slides[index], alt, true));
    caption.textContent = slides[index].caption ?? "";
    counter.textContent = (index + 1) + " / " + slides.length;
  };
  const close = () => { box.hidden = true; box.replaceChildren(); document.removeEventListener("keydown", keys); };
  const keys = (event) => {
    if (event.key === "Escape") close();
    if (event.key === "ArrowLeft") show(index - 1);
    if (event.key === "ArrowRight") show(index + 1);
  };
  const top = el("div", undefined, "lb-top");
  top.append(counter, btn("", close, { icon: "close", variant: "nav", title: "Cerrar" }));
  box.replaceChildren(top, stage, caption);
  if (slides.length > 1) box.append(btn("", () => show(index - 1), { icon: "left", variant: "nav prev", title: "Anterior" }), btn("", () => show(index + 1), { icon: "right", variant: "nav next", title: "Siguiente" }));
  box.hidden = false;
  document.addEventListener("keydown", keys);
  show(index);
}

/* ---------- catálogo ---------- */

function filters() {
  return {
    query: norm($("search").value),
    category: $("f-category").value,
    height: $("f-height").value,
    availability: $("f-availability").value,
    photos: $("f-photos").value,
  };
}

function matchesHeight(record, range) {
  const value = heightValue(record);
  if (range === "none") return value === null;
  if (value === null) return false;
  const [low, high] = range.split("-").map((n) => (n === "" ? null : Number(n)));
  return (low === null || value >= low) && (high === null || value < high || (high === 50 && value <= 50));
}

function typeMatches(type, f) {
  if (f.query && !type.search.includes(f.query)) return false;
  if (f.category && type.category !== f.category) return false;
  if (f.height && !type.records.some((r) => matchesHeight(r, f.height))) return false;
  if (f.availability === "sin-cantidad" && !type.tally.unknown) return false;
  if (f.availability === "Vendida" && !(type.tally.Vendida + type.tally["Recién vendida"])) return false;
  if (f.availability && !["sin-cantidad", "Vendida"].includes(f.availability) && !type.tally[f.availability]) return false;
  if (f.photos === "pendientes" && (type.own.length || type.refs.length || type.pending.length)) return false;
  if (f.photos === "sin-ejemplar" && !type.records.some((r) => !userPhotos(r.id_registro).length)) return false;
  if (f.photos === "con-foto" && !(type.own.length || type.refs.length)) return false;
  return true;
}

function countsLine(tally) {
  const line = el("div", undefined, "counts");
  const add = (label, value, cls) => { if (value) line.append(el("span", fmt(value) + " " + label, "count " + cls)); };
  add(tally.Disponible === 1 ? "disponible" : "disponibles", tally.Disponible, "ok");
  add(tally.Reservada === 1 ? "reservada" : "reservadas", tally.Reservada, "warn");
  add("recién vendidas", tally["Recién vendida"], "bad");
  add(tally.Vendida === 1 ? "vendida" : "vendidas", tally.Vendida, "muted");
  add("en enfermería", tally["Enfermería"], "nurse");
  if (tally.unknown) line.append(el("span", tally.unknown + (tally.unknown === 1 ? " fila" : " filas") + " sin cantidad", "count pending"));
  if (!line.childElementCount) line.append(el("span", "Sin unidades registradas", "count pending"));
  return line;
}

/* ---------- costos (solo en la base local de esta computadora) ---------- */

const costsLoaded = () => (state.model?.costs?.rows ?? 0) > 0;

function costUnitText(record) {
  return record._cost === null ? "Sin costo" : money(record._cost) + " c/u";
}

function costTotalText(record) {
  if (record._cost === null) return "Sin costo";
  if (record._costTotal === null) return "total pendiente (sin cantidad)";
  return "total " + money(record._costTotal);
}

function typeCostText(type) {
  if (type.cost.missing === type.records.length) return "Sin costo";
  return "Costo " + money(type.cost.total) + (type.cost.missing ? " · " + type.cost.missing + " sin costo" : "");
}

async function importCosts() {
  const path = await open({ filters: [{ name: "Costos CSV", extensions: ["csv"] }] });
  if (!path) return;
  const preview = await invoke("preview_costs", { path });
  const matched = preview.records.filter((c) => c.costo_unitario !== null).length;
  const list = el("ul", undefined, "cost-preview");
  list.append(
    el("li", fmt(preview.rows) + " filas en el archivo, " + fmt(preview.with_cost) + " con costo."),
    el("li", fmt(matched) + " de " + fmt(state.model.records.length) + " registros del inventario recibirán costo."),
  );
  if (preview.unmatched.length) list.append(el("li", fmt(preview.unmatched.length) + " códigos no coinciden con el inventario: " + preview.unmatched.slice(0, 8).join(", ") + (preview.unmatched.length > 8 ? "…" : "")));
  const note = el("p", "Los costos se guardan solo en la base de datos de esta computadora. No se publican, no van al sitio web ni al repositorio. Reemplazan los costos importados antes; se guarda un respaldo automático.", "muted small");
  const actions = el("div", undefined, "dialog-actions");
  actions.append(btn("Cancelar", closeDialog, { variant: "ghost" }), btn("Importar costos", () => run(async () => {
    await invoke("import_costs", { path });
    closeDialog();
    await reload();
    notify("Costos importados en esta computadora.");
  }), { variant: "primary", edit: true }));
  showDialog(el("h2", "Importar costos"), list, note, actions);
}

async function clearCosts() {
  if (!costsLoaded()) return notify("No hay costos importados.");
  if (!(await confirmAsk("¿Borrar los costos importados de esta computadora? Se guardará un respaldo automático antes."))) return;
  await invoke("clear_costs");
  await reload();
  notify("Costos borrados.");
}

function recordMatches(record, f) {
  if (f.height && !matchesHeight(record, f.height)) return false;
  if (f.availability === "sin-cantidad" && record._units !== null) return false;
  if (f.availability === "Vendida" && !["Vendida", "Recién vendida"].includes(record._state)) return false;
  if (f.availability && !["sin-cantidad", "Vendida"].includes(f.availability) && record._state !== f.availability) return false;
  if (f.photos === "sin-ejemplar" && userPhotos(record.id_registro).length) return false;
  return true;
}

/** Tarjeta-producto: un registro (una altura) del tipo. */
function productCard(record, type) {
  const card = el("button", undefined, "product " + stateClass(record._state));
  card.type = "button";
  card.dataset.record = record.id_registro;
  card.setAttribute("aria-label", type.name + ", " + (record.altura_cm ? record.altura_cm + " cm" : "altura pendiente") + ", " + record.id_registro);
  const media = el("div", undefined, "product-photo media");
  media.append(placeholder(emptyLabel(type)));
  const own = userPhotos(record.id_registro)[0];
  if (own) media.append(imageFor({ kind: "own", id: own.id }, type.name));
  else if (type.refs[0]) {
    media.append(imageFor({ kind: "ref", id: type.refs[0].id }, type.name));
    media.append(el("span", "Referencia del tipo", "badge ref"));
  }
  if (record.control_sugerido === "Individual" && record._units === 1) {
    if (record._state === "Reservada") media.append(el("span", undefined, "mark-reserved"));
    if (record._state === "Recién vendida") media.append(el("span", undefined, "mark-sold"));
  }
  if (record._state === "Enfermería") media.append(el("span", "Enfermería", "badge nurse"));
  const body = el("div", undefined, "product-body");
  const top = el("div", undefined, "product-top");
  top.append(el("strong", record.altura_cm ? record.altura_cm + " cm" : "Altura pendiente", "product-height"),
    el("span", record._state, "pill " + stateClass(record._state)));
  body.append(top,
    el("p", record._units === null ? "Cantidad pendiente" : fmt(record._units) + (record._units === 1 ? " unidad" : " unidades"), "product-qty"),
    el("p", record.id_registro, "product-id"));
  if (costsLoaded()) {
    const cost = el("p", undefined, "product-cost" + (record._cost === null ? " none" : ""));
    cost.textContent = record._cost === null ? "Sin costo" : costUnitText(record) + " · " + costTotalText(record);
    body.append(cost);
  }
  card.append(media, body);
  card.addEventListener("click", () => run(() => openSheet(type.id, record.id_registro)));
  return card;
}

function typeSection(type, records) {
  const section = el("section", undefined, "type-row");
  section.dataset.type = type.id;
  const head = el("div", undefined, "type-head");
  const title = el("button", undefined, "type-title");
  title.type = "button";
  title.append(el("span", type.name, "type-name"), el("span", fmt(type.tally.total) + (type.tally.total === 1 ? " unidad" : " unidades") + (type.tally.unknown ? " + " + type.tally.unknown + " sin contar" : ""), "type-total"));
  title.addEventListener("click", () => run(() => openSheet(type.id)));
  const meta = el("div", undefined, "type-meta");
  meta.append(el("span", type.category + " · " + type.id, "muted"));
  if (costsLoaded()) meta.append(el("span", typeCostText(type), "type-cost" + (type.cost.missing === type.records.length ? " none" : "")));
  const tools = el("div", undefined, "type-tools");
  tools.append(
    btn("", () => photoFlow(type, "camera"), { icon: "camera", variant: "icon", title: "Tomar foto", edit: true }),
    btn("", () => photoFlow(type, "gallery"), { icon: "image", variant: "icon", title: "Subir desde galería", edit: true }),
  );
  const prev = btn("", () => scroller.scrollBy({ left: -scroller.clientWidth * 0.85, behavior: "smooth" }), { icon: "left", variant: "icon row-nav", title: "Anteriores" });
  const next = btn("", () => scroller.scrollBy({ left: scroller.clientWidth * 0.85, behavior: "smooth" }), { icon: "right", variant: "icon row-nav", title: "Siguientes" });
  tools.append(prev, next);
  head.append(title, meta, tools);
  const scroller = el("div", undefined, "product-row");
  scroller.append(...records.map((record) => productCard(record, type)));
  const updateNav = () => {
    const overflow = scroller.scrollWidth > scroller.clientWidth + 4;
    prev.hidden = next.hidden = !overflow;
    prev.disabled = scroller.scrollLeft <= 2;
    next.disabled = scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 2;
  };
  scroller.addEventListener("scroll", updateNav, { passive: true });
  requestAnimationFrame(updateNav);
  rowObservers.add(updateNav);
  section.append(head, scroller);
  return section;
}

const rowObservers = new Set();
window.addEventListener("resize", () => rowObservers.forEach((fn) => fn()));

function renderCatalog() {
  if (!state.model) return;
  state.types = buildTypes();
  const f = filters();
  const order = (c) => (c === "Por identificar" ? 2 : c === "Otras plantas" ? 1 : 0);
  const visible = state.types.filter((type) => typeMatches(type, f))
    .sort((a, b) => order(a.category) - order(b.category) || a.category.localeCompare(b.category, "es") || a.name.localeCompare(b.name, "es"));
  rowObservers.clear();
  const nodes = [];
  for (const type of visible) {
    const records = type.records.filter((r) => recordMatches(r, f));
    if (records.length) nodes.push(typeSection(type, records));
  }
  if (!nodes.length) nodes.push(el("p", "No hay plantas para esta búsqueda o filtros.", "empty"));
  $("catalog").replaceChildren(...nodes);
  const categories = [...new Set(state.types.map((t) => t.category))].sort((a, b) => a.localeCompare(b, "es"));
  const select = $("f-category");
  const current = select.value;
  select.replaceChildren(new Option("Todas las categorías", ""), ...categories.map((c) => new Option(c, c)));
  select.value = categories.includes(current) ? current : "";
  const records = state.model.records.length;
  const units = state.types.reduce((sum, t) => sum + t.tally.total, 0);
  const withPhoto = state.types.filter((t) => t.own.length || t.refs.length).length;
  $("summary").textContent = fmt(nodes.filter((n) => n.classList.contains("type-row")).length) + " de " + fmt(state.types.length) + " tipos · " + fmt(records) + " registros · " + fmt(units) + " unidades · " + fmt(withPhoto) + " tipos con foto" + (costsLoaded() ? " · costo total " + money(state.types.reduce((sum, t) => sum + t.cost.total, 0)) + " (" + fmt(state.types.reduce((sum, t) => sum + t.cost.missing, 0)) + " registros sin costo)" : "") + " · v" + state.model.version;
  $("f-clear").hidden = !Object.values(f).some(Boolean);
  enforceUpdate();
}

/* ---------- ficha del tipo ---------- */

function currentType() {
  return state.types?.find((t) => t.id === state.sheetType) ?? null;
}

function openSheet(typeId, recordId = null) {
  state.sheetType = typeId;
  renderSheet();
  $("sheet").hidden = false;
  document.body.classList.add("locked");
  $("sheet-panel").focus();
  if (recordId) {
    const target = $("sheet-panel").querySelector('.specimen[data-record="' + CSS.escape(recordId) + '"]');
    if (target) {
      target.classList.add("focus");
      requestAnimationFrame(() => target.scrollIntoView({ block: "center" }));
    }
  } else $("sheet").scrollTop = 0;
}

function closeSheet() {
  state.sheetType = null;
  $("sheet").hidden = true;
  document.body.classList.remove("locked");
}

function stat(label, value, cls = "") {
  const box = el("div", undefined, "stat " + cls);
  box.append(el("strong", value), el("span", label));
  return box;
}

function photoTile(photo, record) {
  const tile = el("figure", undefined, "tile media" + (photo.principal ? " principal" : ""));
  tile.append(placeholder(""));
  const image = imageFor({ kind: "own", id: photo.id }, record.nombre_comercial_comun);
  tile.append(image);
  image.addEventListener("click", () => openLightbox(userPhotos(record.id_registro).map((p) => ({ kind: "own", id: p.id, caption: "Ejemplar " + record.id_registro })), userPhotos(record.id_registro).findIndex((p) => p.id === photo.id), record.nombre_comercial_comun));
  if (photo.principal) tile.append(el("span", "Principal", "badge main"));
  const tools = el("div", undefined, "tile-tools");
  if (!photo.principal) tools.append(btn("", async () => {
    await invoke("set_main_photo", { id: photo.id });
    await reload();
    notify("Foto principal cambiada.");
  }, { icon: "star", variant: "icon light", title: "Usar como principal", edit: true }));
  tools.append(btn("", () => deletePhotoDialog(photo, record), { icon: "trash", variant: "icon light danger", title: "Eliminar foto", edit: true }));
  tile.append(tools);
  return tile;
}

function specimenCard(record) {
  const card = el("div", undefined, "specimen " + stateClass(record._state));
  card.dataset.record = record.id_registro;
  const media = el("div", undefined, "specimen-photo media");
  const photos = userPhotos(record.id_registro);
  media.append(placeholder("Sin foto del ejemplar"));
  if (photos[0]) media.append(imageFor({ kind: "own", id: photos[0].id }, record.nombre_comercial_comun));
  if (record.control_sugerido === "Individual" && record._units === 1) {
    if (record._state === "Reservada") media.append(el("span", undefined, "mark-reserved"));
    if (record._state === "Recién vendida") media.append(el("span", undefined, "mark-sold"));
  }
  if (record._state === "Enfermería") media.append(el("span", "Enfermería · en recuperación", "badge nurse"));
  const info = el("div", undefined, "specimen-info");
  const head = el("div", undefined, "specimen-head");
  head.append(el("strong", record.id_registro), el("span", record._state, "pill " + stateClass(record._state)));
  info.append(head);
  const facts = [
    record.altura_cm ? record.altura_cm + " cm" : "Altura pendiente",
    record._units === null ? "Cantidad pendiente" : fmt(record._units) + (record._units === 1 ? " unidad" : " unidades"),
    record.control_sugerido, record.estado_conteo || "Conteo pendiente",
  ];
  info.append(el("p", facts.join(" · "), "muted small"));
  if (costsLoaded()) info.append(el("p", record._cost === null ? "Sin costo" : "Costo unitario " + money(record._cost) + " · " + (record._costTotal === null ? "costo total pendiente (sin cantidad)" : "costo total " + money(record._costTotal)) + (record._costSource ? " · fuente: " + record._costSource : ""), "specimen-cost small" + (record._cost === null ? " none" : "")));
  if (record.observaciones) info.append(el("p", record.observaciones, "small"));
  if (record.id_registro_origen) info.append(el("p", "Derivado de " + record.id_registro_origen, "muted small"));
  if (photos.length) {
    const strip = el("div", undefined, "tiles");
    strip.append(...photos.map((photo) => photoTile(photo, record)));
    info.append(strip);
  }
  const actions = el("div", undefined, "specimen-actions");
  actions.append(
    btn("Tomar foto", () => pickPhoto(record, "camera"), { icon: "camera", small: true, edit: true }),
    btn(photos.length ? "Añadir más" : "Subir de galería", () => pickPhoto(record, "gallery"), { icon: photos.length ? "plus" : "image", small: true, edit: true }),
    btn("Editar ficha", () => editDialog(record), { icon: "edit", small: true, variant: "ghost", edit: true }),
  );
  const outstanding = childCounts().get(record.id_registro) ?? 0;
  if (record.control_sugerido === "Individual" && quantity(record) > 1 && outstanding < quantity(record)) {
    actions.append(btn("Identificar ejemplar", () => splitDialog(record), { small: true, variant: "ghost", edit: true }));
  }
  info.append(actions);
  card.append(media, info);
  return card;
}

function careSection(type) {
  const section = el("section", undefined, "sheet-section");
  section.append(el("h3", "Manual de cuidado"));
  const care = state.care[type.id] ?? {};
  const list = el("dl", undefined, "care-list");
  let verified = 0;
  for (const [key, label] of CARE_FIELDS) {
    const item = care[key];
    const ok = item && item.valor && item.fuente;
    if (ok) verified += 1;
    list.append(el("dt", label));
    const dd = el("dd", ok ? item.valor : PENDING_CARE, ok ? "" : "pending");
    if (ok) dd.append(el("small", " · Fuente: " + item.fuente, "muted"));
    list.append(dd);
  }
  list.append(el("dt", "Historial de mantenimiento"), el("dd", "Sin registros de mantenimiento todavía.", "pending"));
  section.append(list);
  section.append(el("p", verified ? "Solo se muestran datos verificados para la especie y el clima de Panamá, con su fuente." :
    "Sin datos verificados. La especie está marcada como " + (type.confirmed ? "confirmada" : "probable o pendiente") + "; los cuidados se completarán solo con fuente verificada para el clima de Panamá.", "muted small"));
  return section;
}

function historySection(type) {
  const section = el("section", undefined, "sheet-section");
  section.append(el("h3", "Historial de movimientos"));
  const ids = new Set(type.records.map((r) => r.id_registro));
  const entries = state.model.history.filter((h) => ids.has(h.record_id));
  if (!entries.length) {
    section.append(el("p", "Sin movimientos registrados en esta computadora.", "muted small"));
    return section;
  }
  const list = el("ul", undefined, "timeline");
  for (const change of entries.slice(0, 60)) {
    const item = el("li");
    item.append(el("time", new Date(change.at).toLocaleString("es-PA", { timeZone: "America/Panama", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })),
      el("span", change.record_id + " · " + change.field + ": " + (change.previous || "—") + " → " + (change.current || "—")),
      el("small", change.reason, "muted"));
    list.append(item);
  }
  section.append(list);
  return section;
}

function renderSheet() {
  const type = currentType();
  const panel = $("sheet-panel");
  panel.tabIndex = -1;
  if (!type) { closeSheet(); return; }
  const header = el("header", undefined, "sheet-head");
  const titles = el("div");
  titles.append(el("p", type.category + " · " + type.id, "eyebrow"));
  const title = el("h2", type.name);
  title.id = "sheet-title";
  titles.append(title);
  titles.append(el("p", type.confirmed && type.science ? type.science : "Nombre científico por confirmar" + (type.science ? " (probable: " + type.science + ")" : ""), type.confirmed ? "science" : "science muted"));
  header.append(titles, btn("", closeSheet, { icon: "close", variant: "icon", title: "Cerrar ficha" }));
  const hero = el("div", undefined, "sheet-hero");
  hero.append(slider(gallery(type), type.name, { large: true, caption: true, empty: emptyLabel(type) }));
  const stats = el("div", undefined, "stats");
  const sold = type.tally.Vendida + type.tally["Recién vendida"];
  stats.append(stat("Total", fmt(type.tally.total)), stat("Disponibles", fmt(type.tally.Disponible), "ok"), stat("Reservadas", fmt(type.tally.Reservada), "warn"),
    stat("Vendidas", fmt(sold), "muted"), stat("Enfermería", fmt(type.tally["Enfermería"]), "nurse"));
  if (type.tally.unknown) stats.append(stat("Filas sin cantidad", fmt(type.tally.unknown), "pending"));
  if (costsLoaded()) stats.append(stat(type.cost.missing ? "Costo total · " + type.cost.missing + " sin costo" : "Costo total", type.cost.missing === type.records.length ? "Sin costo" : money(type.cost.total), "cost"));
  const photoNote = el("p", undefined, "muted small");
  photoNote.textContent = [
    type.refs.length ? type.refs.length + " foto(s) de referencia del tipo, recuperadas de las originales del 1/12; no acreditan a un ejemplar concreto." : "",
    type.pending.length ? type.pending.length + " foto(s) de referencia no están en el paquete; puedes importarlas a mano (Más › Importar fotos de referencia)." : "",
    type.missing.length ? type.missing.length + " foto(s) original(es) citadas en el CSV no se encontraron (" + type.missing.slice(0, 3).join(", ") + (type.missing.length > 3 ? "…" : "") + ")." : "",
  ].filter(Boolean).join(" ");
  hero.append(stats, photoNote);
  const specimens = el("section", undefined, "sheet-section");
  specimens.append(el("h3", "Ejemplares por altura"));
  const byHeight = new Map();
  for (const record of type.records) {
    const key = record.altura_cm ? record.altura_cm + " cm" : "Altura pendiente";
    if (!byHeight.has(key)) byHeight.set(key, []);
    byHeight.get(key).push(record);
  }
  for (const [height, records] of byHeight) {
    const block = el("div", undefined, "height-block");
    const units = records.reduce((sum, r) => sum + (r._units ?? 0), 0);
    block.append(el("h4", height + " · " + fmt(units) + (units === 1 ? " unidad" : " unidades") + " · " + records.length + (records.length === 1 ? " registro" : " registros")));
    const list = el("div", undefined, "specimens");
    list.append(...records.map(specimenCard));
    block.append(list);
    specimens.append(block);
  }
  panel.replaceChildren(header, hero, specimens, careSection(type), historySection(type));
  enforceUpdate();
}

/* ---------- fotos: tomar, subir, principal, eliminar ---------- */

function photoFlow(type, mode) {
  if (type.records.length === 1) return pickPhoto(type.records[0], mode);
  const list = el("div", undefined, "choice-list");
  for (const record of type.records) {
    list.append(btn(record.id_registro + " · " + (record.altura_cm ? record.altura_cm + " cm" : "altura pendiente") + " · " + (record._units === null ? "cantidad pendiente" : fmt(record._units) + " u."), () => {
      closeDialog();
      return pickPhoto(record, mode);
    }, { variant: "choice" }));
  }
  showDialog(el("h2", "¿A qué ejemplar va la foto?"), el("p", "La foto queda solo en el ejemplar elegido. No se copia a otras alturas.", "muted small"), list, btn("Cancelar", closeDialog, { variant: "ghost" }));
}

function pickPhoto(record, mode) {
  state.pendingUpload = record.id_registro;
  const input = mode === "camera" ? $("camera-input") : $("gallery-input");
  input.value = "";
  input.click();
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function uploadFiles(files) {
  const recordId = state.pendingUpload;
  state.pendingUpload = null;
  if (!recordId || !files.length) return;
  let saved = 0;
  for (const file of files) {
    if (file.size > 25 * 1024 * 1024) { notify(file.name + " supera 25 MB.", true); continue; }
    const data = toBase64(await file.arrayBuffer());
    const name = file.name || "foto-" + new Date().toISOString().replace(/[:.]/g, "-") + ".jpg";
    await invoke("add_photo_data", { recordId, name, data });
    saved += 1;
  }
  await reload();
  if (saved) notify(saved === 1 ? "Foto guardada en " + recordId + "." : saved + " fotos guardadas en " + recordId + ".");
}

function deletePhotoDialog(photo, record) {
  const form = el("form");
  form.append(field("reason", "Motivo", "Foto eliminada desde la ficha", { required: true }));
  const actions = el("div", undefined, "dialog-actions");
  actions.append(btn("Cancelar", closeDialog, { variant: "ghost" }), btn("Eliminar foto", () => form.requestSubmit(), { variant: "danger", edit: true }));
  form.append(actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      await invoke("delete_photo", { id: photo.id, reason: new FormData(form).get("reason") });
      photoCache.delete(photo.id);
      closeDialog();
      await reload();
      notify("Foto eliminada. Queda constancia en el historial.");
    });
  });
  showDialog(el("h2", "¿Eliminar esta foto?"), el("p", photo.name + " · ejemplar " + record.id_registro + ". Esta acción no se puede deshacer (salvo restaurando un respaldo).", "muted small"), form);
}

/* ---------- formularios ---------- */

function field(name, label, value, options = {}) {
  const wrapper = el("label", undefined, "field");
  wrapper.append(el("span", label));
  const input = el(options.choices ? "select" : options.multiline ? "textarea" : "input");
  input.name = name;
  if (options.choices) for (const choice of options.choices) input.append(new Option(choice || "Pendiente", choice));
  input.value = value ?? "";
  input.readOnly = Boolean(options.readonly);
  input.required = Boolean(options.required);
  wrapper.append(input);
  return wrapper;
}

function showDialog(...nodes) {
  $("modal-body").replaceChildren(...nodes);
  const dialog = $("modal");
  if (!dialog.open) dialog.showModal();
  enforceUpdate();
}

function closeDialog() {
  const dialog = $("modal");
  if (dialog.open) dialog.close();
  state.form = null;
}

function editDialog(record) {
  const draft = state.draft?.selected === (record?.id_registro ?? "") ? state.draft.values : null;
  const values = draft ?? record ?? { control_sugerido: "Grupo", estado_conteo: "Pendiente" };
  const form = el("form", undefined, "edit-form");
  form.expected = draft ? state.draft.expected : record ?? null;
  form.selected = record?.id_registro ?? "";
  state.form = form;
  form.dirty = false;
  const pair = (a, b) => { const row = el("div", undefined, "pair"); row.append(a, b); return row; };
  form.append(
    field("nombre_comercial_comun", "Nombre comercial", values.nombre_comercial_comun, { required: true }),
    field("nombre_cientifico_probable", "Nombre científico probable", values.nombre_cientifico_probable),
    pair(field("id_registro", "ID del registro", values.id_registro, { readonly: Boolean(record), required: true }),
      field("id_planta", "Código de planta", values.id_planta, { required: true })),
    pair(field("cantidad", "Cantidad registrada", values.cantidad), field("altura_cm", "Altura o rango (cm)", values.altura_cm)),
    pair(field("control_sugerido", "Control", values.control_sugerido, { choices: ["Grupo", "Individual"] }),
      field("estado_conteo", "Conteo", values.estado_conteo, { choices: [...new Set(["Pendiente", "Contado", "Estimado", "Reconteo pendiente", "Por conciliar", "Nuevo conteo pendiente", values.estado_conteo ?? "Pendiente"])] })),
    pair(field("estado_identificacion", "Identificación", values.estado_identificacion, { choices: [...new Set(["", "Pendiente", "Probable", "Confirmada", values.estado_identificacion ?? ""])] }),
      field("categoria_comercial", "Categoría", values.categoria_comercial)),
    field("observaciones", "Descripción", values.observaciones, { multiline: true }),
    field("reason", "Motivo del cambio", values.reason, { required: true }),
  );
  const actions = el("div", undefined, "dialog-actions");
  actions.append(btn("Cancelar", async () => {
    if (form.dirty && !(await confirmAsk("¿Descartar los cambios sin guardar?"))) return;
    closeDialog();
  }, { variant: "ghost" }), btn("Guardar ficha", () => form.requestSubmit(), { variant: "primary", edit: true }));
  form.append(actions);
  form.addEventListener("input", () => { form.dirty = true; });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      const { reason, ...changes } = Object.fromEntries(new FormData(form));
      const updated = { ...record, ...changes, reservado: record?.reservado ?? false };
      const adjustsCount = record && ["cantidad", "altura_cm", "estado_conteo"].some((key) => record[key] !== updated[key]);
      const approved = adjustsCount ? await confirmAsk("¿Autorizas cambiar los datos de conteo de " + record.id_registro + "?") : false;
      if (adjustsCount && !approved) return;
      await invoke("save_record", { record: updated, expected: form.expected, reason, approved });
      closeDialog();
      await reload();
      notify("Ficha guardada.");
    });
  });
  showDialog(el("h2", record ? "Editar " + record.id_registro : "Agregar planta"), form);
}

function splitDialog(record) {
  const form = el("form");
  form.append(field("id", "ID de la etiqueta física", "", { required: true }),
    field("height", "Altura medida (cm)", "", { required: true }),
    field("reason", "Motivo", "Ejemplar identificado físicamente", { required: true }));
  const actions = el("div", undefined, "dialog-actions");
  actions.append(btn("Cancelar", closeDialog, { variant: "ghost" }), btn("Crear ficha", () => form.requestSubmit(), { variant: "primary", edit: true }));
  form.append(actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      const values = new FormData(form);
      await invoke("split_record", { parentId: record.id_registro, newId: values.get("id"), height: values.get("height"), reason: values.get("reason") });
      closeDialog();
      await reload();
      notify("Ejemplar individualizado.");
    });
  });
  showDialog(el("h2", "Identificar ejemplar de " + record.id_registro), form);
}

async function importCsv() {
  const path = await open({ filters: [{ name: "Inventario CSV", extensions: ["csv"] }] });
  if (!path) return;
  const entries = await invoke("preview_import", { path });
  if (!entries.length) return notify("El CSV no agrega ni modifica registros.");
  const form = el("form");
  const list = el("div", undefined, "preview");
  const boxes = entries.map((entry) => {
    const label = el("label", undefined, "check");
    const checkbox = el("input");
    checkbox.type = "checkbox";
    checkbox.checked = !entry.previous;
    const changes = Object.keys(entry.record).filter((key) => entry.previous && entry.previous[key] !== entry.record[key]);
    const text = entry.previous ? changes.map((key) => key + ": " + (entry.previous[key] || "—") + " → " + (entry.record[key] || "—")).join(" · ") : "Nuevo registro";
    label.append(checkbox, el("span", entry.record.id_registro + " · " + entry.record.nombre_comercial_comun + " · " + text));
    list.append(label);
    return checkbox;
  });
  form.append(list, field("reason", "Motivo de importación", "Importación CSV revisada", { required: true }));
  const actions = el("div", undefined, "dialog-actions");
  actions.append(btn("Cancelar", closeDialog, { variant: "ghost" }), btn("Aplicar seleccionados", () => form.requestSubmit(), { variant: "primary", edit: true }));
  form.append(actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      const selected = entries.filter((_, index) => boxes[index].checked);
      if (!selected.length) return notify("Selecciona al menos un registro.", true);
      const updates = selected.filter((entry) => entry.previous).length;
      const approved = updates ? await confirmAsk("¿Autorizas reemplazar " + updates + " registros existentes con los valores mostrados?") : false;
      if (updates && !approved) return;
      await invoke("apply_import", { entries: selected, approved, reason: new FormData(form).get("reason") });
      closeDialog();
      await reload();
      notify(selected.length + " registros importados.");
    });
  });
  showDialog(el("h2", "Vista previa de importación"), form);
}

/* ---------- compras vs inventario (solo vista / propuesta) ---------- */

const SYNONYMS = [[/\bcordilina\b/g, "cordyline"], [/\bcrotos?\b/g, "croton"], [/\bpalma del viajero\b/g, "palma viajera"], [/\bpalma lica\b/g, "palma licuala"], [/\bcheflera\b/g, "cheflera"]];
const STOP = new Set(["grande", "mediana", "mediano", "pequena", "pequeno", "xxl", "gal", "pote", "cm", "de", "la", "el", "y", "surtida", "surtidos", "normal", "posible", "hoja", "ancha", "enana", "1", "2", "28", "50", "80", "150"]);

function tokens(text) {
  let value = norm(text).replace(/[^a-z0-9 ]+/g, " ");
  for (const [pattern, replacement] of SYNONYMS) value = value.replace(pattern, replacement);
  return value.split(/\s+/).filter((t) => t && !STOP.has(t));
}

function compareStocks() {
  const types = state.types ?? buildTypes();
  const lines = state.compras?.lineas ?? [];
  const typeTokens = types.map((type) => ({ type, tokens: new Set(tokens(type.name)) }));
  const rows = lines.map((line) => {
    const t = tokens(line.planta);
    const scored = typeTokens.map((entry) => {
      const hits = t.filter((x) => entry.tokens.has(x)).length;
      const full = hits && [...entry.tokens].every((x) => t.includes(x));
      return { type: entry.type, score: hits / Math.max(t.length, 1) + (full ? 1 : 0), hits };
    }).filter((s) => s.hits).sort((a, b) => b.score - a.score);
    const top = scored.filter((s) => s.score === scored[0]?.score);
    return { line, best: scored[0]?.score >= 1 && top.length === 1 ? top[0].type : null, candidates: scored.slice(0, 4).map((s) => s.type) };
  });
  const nuevas = rows.filter((r) => !r.candidates.length);
  const ambiguas = rows.filter((r) => !r.best && r.candidates.length);
  const repeated = new Map();
  for (const r of rows) {
    const key = norm(r.line.planta);
    repeated.set(key, [...(repeated.get(key) ?? []), r]);
  }
  const duplicates = [...repeated.values()].filter((group) => group.length > 1);
  const byType = new Map();
  for (const r of rows.filter((r) => r.best)) {
    byType.set(r.best.id, [...(byType.get(r.best.id) ?? []), r]);
  }
  const differences = [...byType.entries()].map(([id, group]) => {
    const type = types.find((t) => t.id === id);
    const bought = group.reduce((sum, r) => sum + (Number(r.line.cantidad) || 0), 0);
    return { type, bought, stock: type.tally.total, unknown: type.tally.unknown, lines: group };
  }).filter((d) => d.bought !== d.stock || d.unknown);
  const pendingPhotos = [...byType.keys()].map((id) => types.find((t) => t.id === id)).filter((t) => !t.own.length);
  return { rows, nuevas, ambiguas, duplicates, differences, pendingPhotos };
}

function table(headers, rows) {
  const wrap = el("div", undefined, "table-wrap");
  const t = el("table");
  const head = el("tr");
  for (const h of headers) head.append(el("th", h));
  const thead = el("thead");
  thead.append(head);
  const body = el("tbody");
  for (const row of rows) {
    const tr = el("tr");
    for (const cell of row) {
      const td = el("td");
      if (cell instanceof Node) td.append(cell); else td.textContent = cell;
      tr.append(td);
    }
    body.append(tr);
  }
  if (!rows.length) { const tr = el("tr"); const td = el("td", "Nada que revisar."); td.colSpan = headers.length; tr.append(td); body.append(tr); }
  t.append(thead, body);
  wrap.append(t);
  return wrap;
}

function renderCompras() {
  const page = $("page-compras");
  if (!state.model) return;
  if (!state.compras) { page.replaceChildren(el("p", "No se encontró la lista de compras incluida en la app.", "empty")); return; }
  const result = compareStocks();
  const head = el("div", undefined, "page-head");
  head.append(el("h1", "Compras vs inventario"), el("p", "Propuesta de revisión a partir de " + state.compras.fuente + " (" + state.compras.lineas.length + " líneas). Solo vista: no cambia el inventario ni se conecta a Odoo. Las coincidencias por nombre son aproximadas y hay que confirmarlas.", "muted"));
  const cards = el("div", undefined, "stats wide");
  cards.append(stat("Posibles plantas nuevas", fmt(result.nuevas.length), "warn"), stat("Diferencias de cantidad", fmt(result.differences.length), "bad"),
    stat("Posibles duplicados", fmt(result.duplicates.length + result.ambiguas.length), "nurse"), stat("Fotos pendientes", fmt(result.pendingPhotos.length), "pending"));
  const section = (title, note, content) => {
    const s = el("section", undefined, "sheet-section");
    s.append(el("h3", title));
    if (note) s.append(el("p", note, "muted small"));
    s.append(content);
    return s;
  };
  page.replaceChildren(head, cards,
    section("Posibles plantas nuevas", "Compradas sin ningún tipo parecido en el inventario.", table(["Proveedor", "Planta comprada", "Cant.", "Nota"], result.nuevas.map((r) => [r.line.proveedor, r.line.planta, r.line.cantidad, r.line.estado]))),
    section("Diferencias de cantidad", "Unidades compradas frente a unidades registradas del tipo que coincide por nombre.", table(["Tipo en inventario", "Compradas", "En inventario", "Líneas de compra"], result.differences.map((d) => [d.type.name + " (" + d.type.id + ")", fmt(d.bought), fmt(d.stock) + (d.unknown ? " + " + d.unknown + " fila(s) sin cantidad" : ""), d.lines.map((l) => l.line.proveedor + ": " + l.line.planta + " ×" + l.line.cantidad).join(" · ")]))),
    section("Posibles duplicados", "Líneas repetidas en la compra o que coinciden con varios tipos del inventario.", table(["Planta comprada", "Motivo", "Tipos posibles"], [
      ...result.duplicates.map((group) => [group[0].line.planta, "Aparece " + group.length + " veces en la compra (" + group.map((r) => r.line.proveedor + " ×" + r.line.cantidad).join(", ") + ")", group[0].candidates.map((t) => t.name).join(", ") || "—"]),
      ...result.ambiguas.map((r) => [r.line.planta, "Coincide con varios tipos", r.candidates.map((t) => t.name + " (" + t.id + ")").join(", ")]),
    ])),
    section("Fotos pendientes", "Tipos comprados que no tienen foto propia de ningún ejemplar.", table(["Tipo", "Fotos de referencia", "Ejemplares"], result.pendingPhotos.map((t) => [t.name + " (" + t.id + ")", t.refs.length ? t.refs.length + " de referencia" : "Ninguna", String(t.records.length)]))),
  );
}

/* ---------- inventario móvil compartido (preparado, no conectado) ---------- */

function renderMovil() {
  const page = $("page-movil");
  const head = el("div", undefined, "page-head");
  head.append(el("h1", "Inventario móvil compartido"), el("p", "Interfaz preparada para usar el inventario desde el celular y entre varios equipos.", "muted"));
  const status = el("div", undefined, "sync-card");
  status.append(el("p", undefined, "sync-state"));
  status.firstChild.append(el("span", undefined, "dot off"), el("strong", "Sincronización: no conectada"));
  status.append(el("p", "Hoy todo se guarda solo en esta computadora (SQLite local). No hay servidor, ni Odoo, ni Drive conectados. Lo que cambies aquí no aparece en otros equipos.", "muted"));
  const list = el("ul", undefined, "checklist");
  for (const [done, text] of [[true, "Diseño adaptable: 2 tarjetas por fila en el celular."], [true, "Tomar foto con la cámara del celular (en la computadora abre el selector de archivos)."], [true, "Fotos por ejemplar, foto principal y borrado con confirmación."],
    [false, "Servidor compartido y usuarios: pendiente de decidir y aprobar."], [false, "Sincronización entre equipos: no conectada."], [false, "Estados de venta desde Grok: no conectados."]]) {
    const item = el("li", undefined, done ? "done" : "todo");
    item.append(svgIcon(done ? "check" : "close"), el("span", text));
    list.append(item);
  }
  status.append(list);
  page.replaceChildren(head, status);
}

function setPage(page) {
  state.page = ["inventario", "compras", "movil"].includes(page) ? page : "inventario";
  for (const tab of document.querySelectorAll("[data-page]")) tab.setAttribute("aria-pressed", String(tab.dataset.page === state.page));
  for (const name of ["inventario", "compras", "movil"]) $("page-" + name).hidden = name !== state.page;
  if (state.page === "compras") renderCompras();
  if (state.page === "movil") renderMovil();
}

/* ---------- actualización obligatoria ---------- */

function enforceUpdate() {
  const required = state.model?.update_required;
  const overlay = $("update-overlay");
  overlay.hidden = !required || (state.offlineReadOnly && !state.installing);
  $("update-banner").hidden = !required || !state.offlineReadOnly;
  if (required) {
    const info = state.updateInfo;
    $("update-from").textContent = "v" + (info?.current ?? state.model.version);
    $("update-to").textContent = "v" + (info?.version ?? required);
    const notes = String(info?.notes ?? "").split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d+\.)\s*/, "").replace(/^#+\s*/, "").trim()).filter((l) => l && !/^v?\d+\.\d+\.\d+/.test(l));
    const list = $("update-notes");
    list.replaceChildren(...(notes.length ? notes.slice(0, 6) : ["Detalle de cambios no disponible sin conexión."]).map((text) => {
      const item = el("li");
      item.append(svgIcon("check"), el("span", text));
      return item;
    }));
    if ($("modal").open && !overlay.hidden) $("modal").close();
  }
  document.body.classList.toggle("read-only", Boolean(required));
  document.querySelectorAll("[data-mutation], .edit-form input, .edit-form select, .edit-form textarea").forEach((node) => { node.disabled = Boolean(required); });
  $("install").disabled = state.installing;
}

function updateProgress(payload) {
  const box = $("update-progress");
  box.hidden = false;
  const bar = $("update-bar");
  const stage = $("update-stage");
  const pctLabel = $("update-pct");
  const set = (pct, text, label = pct === null ? "" : pct + " %") => {
    if (pct !== null) { bar.style.setProperty("width", pct + "%"); bar.parentElement.setAttribute("aria-valuenow", String(pct)); }
    stage.textContent = text;
    pctLabel.textContent = label;
  };
  if (payload.stage === "backup") set(3, "Creando respaldo de tus datos…", "");
  if (payload.stage === "download") {
    const pct = payload.total ? Math.min(100, Math.round((payload.downloaded / payload.total) * 100)) : null;
    if (pct === null) set(null, "Descargando…", (payload.downloaded / 1048576).toFixed(1) + " MB");
    else set(pct, "Descargando la actualización…");
  }
  if (payload.stage === "install") set(100, "Instalando…", "100 %");
  if (payload.stage === "restart") set(100, "Reiniciando la app…", "100 %");
}

async function installUpdate() {
  if (state.installing) return;
  $("update-error").hidden = true;
  $("update-offline").hidden = true;
  state.installing = true;
  state.offlineReadOnly = false;
  enforceUpdate();
  $("install").textContent = "Actualizando…";
  updateProgress({ stage: "backup" });
  try {
    await saveOpenDraft();
    await invoke("check_update");
    await invoke("install_update");
  } catch (error) {
    $("update-error").textContent = "No se pudo completar la actualización: " + String(error?.message ?? error) + ". Tus datos no se tocaron. Revisa la conexión y vuelve a intentar.";
    $("update-error").hidden = false;
    $("update-offline").hidden = false;
    $("update-progress").hidden = true;
    $("install").textContent = "Reintentar";
  } finally {
    state.installing = false;
    enforceUpdate();
  }
}

async function saveOpenDraft() {
  const form = state.form;
  if (!form || !form.dirty) return;
  state.draft = { selected: form.selected, values: Object.fromEntries(new FormData(form)), expected: form.expected };
  await invoke("save_draft", { draft: JSON.stringify(state.draft) });
  form.dirty = false;
}

async function checkUpdate(manual = false) {
  if (!state.model || state.checking || state.installing) return null;
  state.checking = true;
  state.lastCheck = Date.now();
  try {
    const version = await invoke("check_update");
    if (version) {
      await saveOpenDraft();
      state.model.update_required = version;
      try { state.updateInfo = await invoke("update_info"); } catch { state.updateInfo = null; }
      enforceUpdate();
    } else if (manual) notify("Estás usando la versión más reciente (v" + state.model.version + ").");
    return version;
  } catch (error) {
    if (manual) notify("No se pudo comprobar la actualización: " + String(error?.message ?? error), true);
    return null;
  } finally {
    state.checking = false;
  }
}

/* ---------- carga ---------- */

async function loadBundled() {
  const get = async (path) => { try { const r = await fetch(path); return r.ok ? r.json() : null; } catch { return null; } };
  const [refs, compras, care] = await Promise.all([get("datos/fotos.json"), get("datos/compras.json"), get("datos/cuidados.json")]);
  state.refs = refs ?? { recuperables: [], faltantes: [] };
  state.refs.recoverable = new Set(state.refs.recuperables ?? []);
  state.refs.set = new Set();
  state.compras = compras;
  state.care = care?.tipos ?? {};
}

async function loadReferences() {
  try { state.refs.set = new Set(await invoke("reference_photos")); }
  catch { state.refs.set = new Set(); }
}

async function importReferences() {
  const path = await open({ directory: true, title: "Carpeta con las fotos de referencia (F001.jpg…)" });
  if (!path) return;
  const count = await invoke("import_reference_photos", { path });
  for (const key of [...photoCache.keys()]) if (String(key).startsWith("ref:")) photoCache.delete(key);
  await loadReferences();
  await reload();
  notify(count ? count + " fotos de referencia importadas. Sustituyen o completan las que ya vienen en la app, solo en esta computadora." : "No se encontraron fotos F###.jpg en esa carpeta.", !count);
}

function renderRefsNote() {
  const note = $("refs-note");
  const pending = [...state.refs.recoverable].filter((id) => !state.refs.set.has(id)).length;
  note.hidden = !pending;
  if (!pending) return;
  note.replaceChildren(el("span", pending + " fotos de referencia no vienen en este paquete. Puedes importarlas a mano; siguen siendo referencia del tipo, no de un ejemplar."),
    btn("Importar fotos de referencia", importReferences, { small: true, edit: true }));
}

async function reload() {
  state.model = await invoke("snapshot");
  state.draft = null;
  if (state.model.draft) {
    try { state.draft = JSON.parse(state.model.draft); }
    catch { notify("El borrador guardado no se pudo leer.", true); }
  }
  renderCatalog();
  renderDraftNote();
  renderRefsNote();
  if (state.sheetType) renderSheet();
  if (state.page === "compras") renderCompras();
  enforceUpdate();
}

function renderDraftNote() {
  const note = $("draft-note");
  const draft = state.draft;
  note.hidden = !draft;
  if (!draft) return;
  const record = state.model.records.find((r) => r.id_registro === draft.selected);
  note.replaceChildren(el("span", "Hay cambios sin guardar de " + (record ? record.id_registro + " · " + record.nombre_comercial_comun : "una planta nueva") + "."),
    btn("Abrir borrador", () => editDialog(record ?? null), { small: true, edit: true }),
    btn("Descartar", async () => { await invoke("save_draft", { draft: "" }); await reload(); }, { small: true, variant: "ghost", edit: true }));
}

async function initialize() {
  $("startup-error").hidden = true;
  $("summary").textContent = "Abriendo inventario…";
  try {
    await Promise.all([invoke("initialize"), loadBundled()]);
    await loadReferences();
    await reload();
  } catch (error) {
    $("startup-message").textContent = "No se pudo abrir o migrar la base de datos local. " + String(error?.message ?? error);
    $("startup-error").hidden = false;
    $("summary").textContent = "El inventario está pendiente de abrir.";
    return;
  }
  if (state.model.update_required) { try { state.updateInfo = await invoke("update_info"); } catch { /* sin datos */ } enforceUpdate(); }
  await checkUpdate();
}

/* ---------- eventos ---------- */

hydrateIcons();
for (const id of ["search", "f-category", "f-height", "f-availability", "f-photos"]) $(id).addEventListener(id === "search" ? "input" : "change", renderCatalog);
$("f-clear").addEventListener("click", () => {
  for (const id of ["search", "f-category", "f-height", "f-availability", "f-photos"]) $(id).value = "";
  renderCatalog();
});
$("search").addEventListener("input", () => { if (state.page !== "inventario") setPage("inventario"); });
for (const tab of document.querySelectorAll("[data-page]")) tab.addEventListener("click", () => setPage(tab.dataset.page));
$("new").addEventListener("click", () => run(() => editDialog(null)));
$("import-costs").addEventListener("click", () => { $("menu").open = false; run(importCosts); });
$("clear-costs").addEventListener("click", () => { $("menu").open = false; run(clearCosts); });
$("import-refs").addEventListener("click", () => { $("menu").open = false; run(importReferences); });
$("check").addEventListener("click", () => { $("menu").open = false; run(() => checkUpdate(true)); });
$("import").addEventListener("click", () => { $("menu").open = false; run(importCsv); });
$("export").addEventListener("click", () => { $("menu").open = false; run(async () => {
  const path = await save({ defaultPath: "inventario.csv", filters: [{ name: "CSV", extensions: ["csv"] }] });
  if (path) { await invoke("export_csv", { path }); notify("Inventario exportado."); }
}); });
$("backup").addEventListener("click", () => { $("menu").open = false; run(async () => {
  const date = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
  const path = await save({ defaultPath: "vivero-rose-" + date + ".sqlite", filters: [{ name: "Respaldo", extensions: ["sqlite"] }] });
  if (path) { await invoke("backup", { path }); notify("Respaldo guardado con las fotos y el historial."); }
}); });
$("restore").addEventListener("click", () => { $("menu").open = false; run(async () => {
  const path = await open({ filters: [{ name: "Respaldo", extensions: ["sqlite"] }] });
  if (!path || !(await confirmAsk("¿Restaurar este respaldo? Se guardará una copia de la base actual."))) return;
  await invoke("restore", { path });
  await reload();
  notify("Respaldo restaurado.");
}); });
for (const id of ["camera-input", "gallery-input"]) $(id).addEventListener("change", (event) => run(() => uploadFiles([...event.target.files])));
$("sheet").addEventListener("click", (event) => { if (event.target === $("sheet")) closeSheet(); });
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("sheet").hidden && $("lightbox").hidden && !$("modal").open) closeSheet();
});
$("modal").addEventListener("cancel", (event) => { if (state.form?.dirty) { event.preventDefault(); } });
document.addEventListener("click", (event) => { if (!$("menu").contains(event.target)) $("menu").open = false; });
$("install").addEventListener("click", () => run(installUpdate));
$("update-offline").addEventListener("click", () => { state.offlineReadOnly = true; enforceUpdate(); notify("Modo consulta: la edición sigue bloqueada hasta actualizar."); });
$("update-reopen").addEventListener("click", () => { state.offlineReadOnly = false; enforceUpdate(); });
$("retry").addEventListener("click", () => run(initialize));
listen("update-progress", (event) => updateProgress(event.payload ?? {}));
const throttledCheck = () => { if (Date.now() - state.lastCheck > 60_000) run(() => checkUpdate()); };
window.addEventListener("online", () => run(() => checkUpdate()));
window.addEventListener("focus", throttledCheck);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") throttledCheck(); });
window.setInterval(() => run(() => checkUpdate()), 300_000);
run(initialize);
