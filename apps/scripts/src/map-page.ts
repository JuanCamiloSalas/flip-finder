/**
 * Self-contained HTML page (Leaflet + OpenStreetMap) to browse search results.
 * Data is embedded, so the file can be opened directly from disk.
 */

export interface MapPageData {
  generatedAt: string
  polygons: { name: string; ring: number[][] }[]
  rows: Record<string, unknown>[]
  visCap: number
  maxPrice: number
}

export function renderMapPage(data: MapPageData): string {
  const json = JSON.stringify(data).replace(/</g, "\\u003c")
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Búsqueda apartamentos</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">
<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>
<style>
  :root {
    --bg: #f7f7f5; --panel: #ffffff; --text: #1d1d1b; --muted: #6b6b66; --line: #e3e3de;
    --ok: #1f9d55; --warn: #d98a00; --comunal: #7c4dcc; --accent: #2563eb; --sel: #eef3ff;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #161615; --panel: #1f1f1d; --text: #ecece8; --muted: #a3a39c; --line: #34342f; --sel: #23304d; }
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text);
    font: 14px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  .app { display: grid; grid-template-columns: 400px 1fr; height: 100vh; }
  aside { display: flex; flex-direction: column; border-right: 1px solid var(--line); background: var(--panel); min-height: 0; }
  header { padding: 14px 16px 10px; border-bottom: 1px solid var(--line); }
  h1 { font-size: 16px; margin: 0 0 4px; }
  .sub { color: var(--muted); font-size: 12px; }
  .filters { display: flex; flex-wrap: wrap; gap: 6px 12px; padding: 10px 16px; border-bottom: 1px solid var(--line); font-size: 13px; }
  .filters label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
  .filters input[type=number] { width: 90px; padding: 3px 6px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--text); }
  .legend { display: flex; gap: 12px; padding: 8px 16px; font-size: 12px; color: var(--muted); border-bottom: 1px solid var(--line); }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 4px; vertical-align: -1px; }
  ul { list-style: none; margin: 0; padding: 0; overflow-y: auto; flex: 1; }
  li { padding: 10px 16px; border-bottom: 1px solid var(--line); cursor: pointer; display: grid; grid-template-columns: 12px 1fr auto; gap: 4px 10px; }
  li:hover, li.sel { background: var(--sel); }
  li .dot { margin-top: 5px; }
  .t { font-weight: 600; }
  .m { color: var(--muted); font-size: 12px; grid-column: 2 / 4; }
  .p { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; }
  .p small { display: block; font-weight: 400; color: var(--muted); }
  .chips { grid-column: 2 / 4; display: flex; flex-wrap: wrap; gap: 4px; }
  .chip { font-size: 11px; padding: 1px 6px; border-radius: 10px; background: var(--bg); border: 1px solid var(--line); color: var(--muted); }
  .chip.vis { border-color: var(--warn); color: var(--warn); }
  #map { height: 100%; }
  .leaflet-popup-content { font-size: 13px; min-width: 240px; }
  .pop h3 { margin: 0 0 6px; font-size: 14px; }
  .pop table { border-collapse: collapse; width: 100%; }
  .pop td { padding: 1px 0; vertical-align: top; }
  .pop td:first-child { color: #666; padding-right: 8px; white-space: nowrap; }
  .pop a { display: inline-block; margin-top: 8px; color: var(--accent); font-weight: 600; }
  @media (max-width: 760px) {
    .app { grid-template-columns: 1fr; grid-template-rows: 55vh 1fr; }
    aside { order: 2; border-right: 0; border-top: 1px solid var(--line); }
  }
</style>
</head>
<body>
<div class="app">
  <aside>
    <header>
      <h1>Apartamentos en venta</h1>
      <div class="sub" id="sub"></div>
    </header>
    <div class="filters">
      <label><input type="checkbox" id="f-fr" checked> FincaRaiz</label>
      <label><input type="checkbox" id="f-mc" checked> Metrocuadrado</label>
      <label><input type="checkbox" id="f-comunal" checked> Parq. comunal</label>
      <label><input type="checkbox" id="f-dudoso" checked> Con dudas</label>
      <label><input type="checkbox" id="f-vis" checked> Riesgo tope VIS</label>
      <label>Máx $/m² <input type="number" id="f-m2" placeholder="sin límite" step="100000"></label>
    </div>
    <div class="legend">
      <span><span class="dot" style="background:var(--ok)"></span>Cumple</span>
      <span><span class="dot" style="background:var(--warn)"></span>Datos dudosos</span>
      <span><span class="dot" style="background:var(--comunal)"></span>Parq. comunal</span>
    </div>
    <ul id="list"></ul>
  </aside>
  <div id="map"></div>
</div>
<script>
const DATA = ${json};
const FLAG_LABELS = {
  piso_desconocido: "piso ?", ascensor_desconocido: "ascensor ?", piso_por_texto: "piso por texto",
  ascensor_por_texto: "ascensor por texto", parqueadero_comunal: "parq. comunal",
  parqueadero_posiblemente_comunal: "parq. ¿comunal?", parqueadero_sin_cantidad: "parq. sin cantidad",
  parqueadero_solo_en_texto: "parq. por texto", habitaciones_desconocidas: "hab ?", banos_desconocidos: "baños ?",
  area_desconocida: "área ?", administracion_sospechosa: "admin rara", ciudad_no_es_bogota: "ciudad ≠ Bogotá",
};
const INFO_FLAGS = new Set(["piso_por_texto", "ascensor_por_texto"]);
const money = (n) => n == null ? "—" : "$" + Math.round(n).toLocaleString("es-CO");
const mill = (n) => n == null ? "—" : "$" + (n / 1e6).toLocaleString("es-CO", { maximumFractionDigits: 1 }) + " M";
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const yn = (v) => v === true || v === "true" ? "Sí" : v === false || v === "false" ? "No" : "?";

function category(r) {
  if (r.flags.includes("parqueadero_comunal")) return "comunal";
  if (r.flags.some((f) => !f.startsWith("tambien_en_") && !INFO_FLAGS.has(f))) return "dudoso";
  return "ok";
}
const COLORS = { ok: "--ok", dudoso: "--warn", comunal: "--comunal" };
const cssVar = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

const rows = DATA.rows.map((r, i) => ({ ...r, i, cat: category(r) }));
const map = L.map("map", { zoomControl: true });
// OSM's tile servers answer 403 to pages opened from file:// (no Referer) and
// CARTO now requires an API key, so use Esri's keyless street basemap.
L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
  maxZoom: 19,
  attribution: "Tiles &copy; Esri &mdash; Esri, HERE, Garmin, OpenStreetMap contributors",
}).addTo(map);

const polyLayers = DATA.polygons.map((p) =>
  L.polygon(p.ring.map(([lng, lat]) => [lat, lng]), { color: "#2563eb", weight: 2, fillOpacity: 0.05 }).addTo(map).bindTooltip(p.name));
if (polyLayers.length) map.fitBounds(L.featureGroup(polyLayers).getBounds(), { padding: [20, 20] });
else map.setView([4.65, -74.1], 12);

function popup(r) {
  const dupes = r.flags.filter((f) => f.startsWith("tambien_en_")).map((f) => f.replace(/^tambien_en_[a-z]+:/, ""));
  const flags = r.flags.filter((f) => !f.startsWith("tambien_en_")).map((f) => FLAG_LABELS[f] || f);
  return '<div class="pop"><h3>' + esc(r.titulo) + '</h3><table>' +
    '<tr><td>Precio</td><td><b>' + money(r.precio) + '</b>' + (r.riesgo_tope_VIS ? ' · riesgo tope VIS' : '') + '</td></tr>' +
    '<tr><td>Área</td><td>' + (r.area_m2 ?? "?") + ' m² · ' + money(r.precio_m2) + '/m²</td></tr>' +
    '<tr><td>Hab / baños</td><td>' + (r.habitaciones ?? "?") + ' / ' + (r.banos ?? "?") + '</td></tr>' +
    '<tr><td>Parqueaderos</td><td>' + (r.parqueaderos ?? "?") + '</td></tr>' +
    '<tr><td>Piso / ascensor</td><td>' + (r.piso ?? "?") + ' / ' + yn(r.ascensor) + '</td></tr>' +
    '<tr><td>Administración</td><td>' + money(r.administracion) + '</td></tr>' +
    '<tr><td>Estrato</td><td>' + (r.estrato ?? "?") + '</td></tr>' +
    '<tr><td>Antigüedad</td><td>' + esc(r.antiguedad || "?") + '</td></tr>' +
    '<tr><td>Barrio</td><td>' + esc(r.barrio) + (r.localidad ? ' · ' + esc(r.localidad) : '') + '</td></tr>' +
    '<tr><td>Publicado</td><td>' + esc(r.fecha_publicacion) + ' · ' + esc(r.portal) + '</td></tr>' +
    (flags.length ? '<tr><td>Dudas</td><td>' + esc(flags.join(", ")) + '</td></tr>' : '') +
    '</table><a href="' + esc(r.url) + '" target="_blank" rel="noopener">Ver anuncio →</a>' +
    dupes.map((u) => ' <a href="' + esc(u) + '" target="_blank" rel="noopener">Otro portal →</a>').join("") + '</div>';
}

const markers = new Map();
for (const r of rows) {
  if (r.latitud == null || r.longitud == null) continue;
  const m = L.circleMarker([r.latitud, r.longitud], {
    radius: 7, weight: 1.5, color: "#fff", fillColor: cssVar(COLORS[r.cat]), fillOpacity: 0.9,
  }).bindPopup(popup(r));
  m.on("click", () => select(r.i, false));
  markers.set(r.i, m);
}

const $ = (id) => document.getElementById(id);
function visible(r) {
  if (r.portal === "fincaraiz" && !$("f-fr").checked) return false;
  if (r.portal === "metrocuadrado" && !$("f-mc").checked) return false;
  if (r.cat === "comunal" && !$("f-comunal").checked) return false;
  if (r.cat === "dudoso" && !$("f-dudoso").checked) return false;
  if (r.riesgo_tope_VIS && !$("f-vis").checked) return false;
  const maxM2 = Number($("f-m2").value);
  if (maxM2 > 0 && (r.precio_m2 == null || r.precio_m2 > maxM2)) return false;
  return true;
}

function render() {
  const shown = rows.filter(visible);
  for (const r of rows) {
    const m = markers.get(r.i);
    if (!m) continue;
    if (shown.includes(r)) m.addTo(map); else m.remove();
  }
  const noLoc = shown.filter((r) => !markers.has(r.i)).length;
  $("sub").textContent = shown.length + " de " + rows.length + " inmuebles" + (noLoc ? " · " + noLoc + " sin ubicación" : "") +
    " · ≤ " + mill(DATA.maxPrice) + " · " + new Date(DATA.generatedAt).toLocaleString("es-CO");
  $("list").innerHTML = shown.map((r) => {
    const chips = r.flags.filter((f) => !f.startsWith("tambien_en_") && !INFO_FLAGS.has(f)).map((f) => '<span class="chip">' + esc(FLAG_LABELS[f] || f) + '</span>');
    if (r.riesgo_tope_VIS) chips.unshift('<span class="chip vis">tope VIS</span>');
    if (r.flags.some((f) => f.startsWith("tambien_en_"))) chips.push('<span class="chip">en ambos portales</span>');
    if (!markers.has(r.i)) chips.push('<span class="chip">sin ubicación</span>');
    return '<li data-i="' + r.i + '"><span class="dot" style="background:var(' + COLORS[r.cat] + ')"></span>' +
      '<div><div class="t">' + esc(r.barrio || r.titulo) + '</div></div>' +
      '<div class="p">' + mill(r.precio) + '<small>' + money(r.precio_m2) + '/m²</small></div>' +
      '<div class="m">' + (r.area_m2 ?? "?") + ' m² · ' + (r.habitaciones ?? "?") + ' hab · ' + (r.banos ?? "?") + ' baños · piso ' + (r.piso ?? "?") +
      ' · ' + (r.portal === "fincaraiz" ? "FR" : "M2") + (r.localidad ? ' · ' + esc(r.localidad) : '') + '</div>' +
      (chips.length ? '<div class="chips">' + chips.join("") + '</div>' : '') + '</li>';
  }).join("");
}

function select(i, fly = true) {
  document.querySelectorAll("li.sel").forEach((el) => el.classList.remove("sel"));
  const li = document.querySelector('li[data-i="' + i + '"]');
  if (li) { li.classList.add("sel"); if (!fly) li.scrollIntoView({ block: "nearest" }); }
  const m = markers.get(i);
  if (m && fly) { map.flyTo(m.getLatLng(), Math.max(map.getZoom(), 16), { duration: 0.5 }); m.openPopup(); }
  else if (!m && fly) { window.open(rows[i].url, "_blank", "noopener"); }
}

$("list").addEventListener("click", (e) => {
  const li = e.target.closest("li");
  if (li) select(Number(li.dataset.i));
});
document.querySelectorAll(".filters input").forEach((el) => el.addEventListener("input", render));
render();
</script>
</body>
</html>
`
}
