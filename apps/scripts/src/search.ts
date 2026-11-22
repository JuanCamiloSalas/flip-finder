/**
 * One-off search: apartments for sale in Bogotá (or inside a KML/GeoJSON
 * polygon) on FincaRaiz + MetroCuadrado. Writes a CSV, no DB involved.
 *
 *   pnpm --filter @flip-finder/scripts search -- [--polygon zona.kml]
 *     [--max-pages N] [--out out/search.csv] [--cache .cache]
 *     [--max-price 250000000] [--status any|used|new]
 */
import { mkdir, writeFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fetchRawPages as fetchFr } from "./platforms/finca-raiz/client.js"
import { fetchRawPages as fetchMc } from "./platforms/metro-cuadrado/client.js"
import { setHttpCacheDir, httpStats } from "./http.js"
import { loadPolygons, pointInPolygon, type NamedPolygon } from "./polygon-file.js"
import { renderMapPage } from "./map-page.js"
import { normalizeText, parseElevator, parseFloor, parseParking, type ParkingText } from "./listing-text.js"
import type { ExtractFilter, ExtractParams } from "./types.js"

// ── CLI ───────────────────────────────────────────────────────
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const today = new Date().toISOString().slice(0, 10)
const POLYGON_FILE = arg("polygon")
const MAX_PAGES = arg("max-pages") ? Number(arg("max-pages")) : Infinity
const OUT = resolve(arg("out") ?? `out/busqueda-${today}.csv`)
const CACHE = resolve(arg("cache") ?? ".cache")
const MAX_PRICE = Number(arg("max-price") ?? 250_000_000)
const STATUS = (arg("status") ?? "any") as ExtractParams["status"]

const MIN_ROOMS = 2
const MIN_BATHS = 2
const MAX_FLOOR_WITHOUT_ELEVATOR = 3
const VIS_CAP = 236_372_000
const MIN_VALID_PRICE = 50_000_000

// ── Normalized row ────────────────────────────────────────────
type Portal = "fincaraiz" | "metrocuadrado"
interface Row {
  portal: Portal
  id: string
  url: string
  titulo: string
  precio: number
  area_m2: number | null
  precio_m2: number | null
  habitaciones: number | null
  banos: number | null
  parqueaderos: number | null
  piso: number | null
  ascensor: boolean | null
  administracion: number | null
  estrato: number | null
  antiguedad: string
  barrio: string
  localidad: string
  ciudad: string
  riesgo_tope_VIS: boolean
  flags: string[]
  fecha_publicacion: string
  latitud: number | null
  longitud: number | null
  // helpers (not exported)
  text: string
  barrioKeys: string[]
  parkingSignal: "count" | "text" | "facility" | "communal" | "explicit_none" | "none"
}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v.replace(/[^\d.]/g, "")) : Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

// ── FincaRaiz ─────────────────────────────────────────────────
function frStructured(hit: any): Row {
  const l = hit._source?.listing ?? {}
  const sheet: { field: string; value: string }[] = l.technicalSheet ?? []
  const tech = (f: string) => sheet.find((s) => s.field === f)?.value ?? ""
  const facilities: string[] = (l.facilities ?? []).map((f: any) => normalizeText(f.name))
  const text = `${l.title ?? ""}\n${l.description ?? ""}`

  const price = num(l.price?.amount) ?? 0
  const area = num(l.m2apto) ?? num(l.m2) ?? num(l.m2Built) ?? num(tech("m2apto").replace(",", "."))
  const garage = num(l.garage) ?? num(tech("garage"))
  const floorStruct = num(l.floor) ?? num(tech("floor"))
  // `neighbourhood` lists the barrio plus nearby ones; the title carries the real one
  const neighbourhoods: string[] = (l.locations?.neighbourhood ?? []).map((n: any) => n.name)
  const landmarks: string[] = (l.locations?.landmark ?? []).map((n: any) => n.name)
  const titleBarrio = (l.title ?? "").match(/^.*\ben\s+(.+?),\s*[^,]+$/i)?.[1]?.trim() ?? ""
  const locMain = l.locations?.location_main?.name ?? ""
  const city = l.locations?.city?.[0]?.name ?? ""
  const locality = l.locations?.locality?.[0]?.name ?? l.locations?.commune?.[0]?.name ?? l.locations?.zone?.[0]?.name ?? ""

  const parkingText = parseParking(text)
  const hasGarageFacility = facilities.some((f) => f.startsWith("garaje"))
  const row = base("fincaraiz", {
    id: String(l.code ?? l.id ?? hit._id ?? ""),
    url: l.link ? `https://www.fincaraiz.com.co${l.link}` : "",
    titulo: l.title ?? "",
    precio: price,
    area_m2: area,
    habitaciones: num(l.bedrooms) ?? num(tech("bedrooms")),
    banos: num(l.bathrooms) ?? num(tech("bathrooms")),
    parqueaderos: garage,
    piso: floorStruct,
    ascensor: facilities.includes("ascensor") ? true : null,
    administracion: num(l.commonExpenses?.amount) ?? num(tech("commonExpenses")),
    estrato: num(l.stratum) ?? num(tech("stratum")),
    antiguedad: tech("constructionYear") || (l.construction_year ? String(l.construction_year) : ""),
    barrio: [titleBarrio || neighbourhoods[0] || locMain, ...landmarks].filter(Boolean).join(" / "),
    localidad: locality,
    ciudad: city,
    fecha_publicacion: l.created_at ?? "",
    latitud: typeof l.latitude === "number" ? l.latitude : null,
    longitud: typeof l.longitude === "number" ? l.longitude : null,
    text,
    barrioKeys: [titleBarrio, ...landmarks, ...neighbourhoods.slice(0, 1)].filter(Boolean),
    ...parkingSignal(garage, parkingText, hasGarageFacility),
  })
  return row
}

// ── MetroCuadrado ─────────────────────────────────────────────
function mcStructured(p: any): Row {
  const features: string[] = p.features ?? []
  const feat = (k: string) => features.find((f) => f.startsWith(`${k}:`))?.split(":")[1] ?? null
  const extra: string[] = p.extraFeatures ?? []
  const text = p.comments ?? ""

  let ascensor: boolean | null = null
  if (feat("ascensor") === "S" || extra.includes("ascensor") || (num(feat("nroAscensores")) ?? 0) >= 1) ascensor = true
  else if (feat("ascensor") === "N") ascensor = false

  const parking = num(p.parkingNumber)
  const parkingText = parseParking(text)
  const nb = p.neighborhood ?? {}
  const row = base("metrocuadrado", {
    id: p.metroId ?? p.id ?? "",
    url: p.url ? `https://www.metrocuadrado.com${p.url}` : "",
    titulo: `${p.propertyType?.name ?? "Apartamento"} en venta en ${nb.commonName || nb.name || ""}`.trim(),
    precio: num(p.salePrice) ?? num(p.price) ?? 0,
    area_m2: num(p.area) ?? num(p.builtArea),
    habitaciones: num(p.roomsNumber),
    banos: num(p.bathroomsNumber),
    parqueaderos: parking,
    piso: num(feat("nroPiso")),
    ascensor,
    administracion: num(p.adminPrice),
    estrato: num(p.stratum),
    antiguedad: p.builtTime?.name ?? "",
    barrio: [nb.commonName, nb.name].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(" / "),
    // MetroCuadrado has no localidad, only a coarse zone ("Norte", "Sur"...)
    localidad: p.zone?.name && p.zone.name !== "Otros" ? `zona ${p.zone.name}` : "",
    ciudad: p.city?.name ?? "",
    fecha_publicacion: (p.publishedDate ?? "").slice(0, 10),
    latitud: typeof p.location?.lat === "number" ? p.location.lat : null,
    longitud: typeof p.location?.lon === "number" ? p.location.lon : null,
    text,
    barrioKeys: [nb.commonName, nb.name].filter(Boolean),
    ...parkingSignal(parking, parkingText, false),
  })
  return row
}

/**
 * Priority: structured count > own-parking text > communal text >
 * explicit "sin parqueadero" > generic "Garaje(s)" facility > nothing.
 */
function parkingSignal(count: number | null, t: ParkingText, facility: boolean): Pick<Row, "parkingSignal"> & { flags0: string[] } {
  if (count) return { parkingSignal: "count", flags0: t.communal && !t.own ? ["parqueadero_posiblemente_comunal"] : [] }
  if (t.own) return { parkingSignal: "text", flags0: [] }
  if (t.communal) return { parkingSignal: "communal", flags0: ["parqueadero_comunal"] }
  if (t.none) return { parkingSignal: "explicit_none", flags0: [] }
  if (facility) return { parkingSignal: "facility", flags0: [] }
  return { parkingSignal: "none", flags0: [] }
}

function base(portal: Portal, input: Omit<Row, "portal" | "precio_m2" | "riesgo_tope_VIS" | "flags"> & { flags0: string[] }): Row {
  const { flags0, ...r } = input
  return {
    portal,
    ...r,
    precio_m2: r.area_m2 ? Math.round(r.precio / r.area_m2) : null,
    riesgo_tope_VIS: r.precio > VIS_CAP,
    flags: [...flags0],
  }
}

// ── Filters ───────────────────────────────────────────────────
type Verdict = { keep: true } | { keep: false; reason: string }

function applyFilters(row: Row): Verdict {
  if (!row.precio) return { keep: false, reason: "sin_precio" }
  if (row.precio > MAX_PRICE) return { keep: false, reason: "precio" }
  // Prices typed in thousands (e.g. 1.300.000 for a 247 m² estrato 6) are data errors
  if (row.precio < MIN_VALID_PRICE) return { keep: false, reason: "precio_invalido" }
  if (row.administracion !== null && row.administracion > 0.03 * row.precio) row.flags.push("administracion_sospechosa")
  if (row.habitaciones !== null && row.habitaciones < MIN_ROOMS) return { keep: false, reason: "habitaciones" }
  if (row.banos !== null && row.banos < MIN_BATHS) return { keep: false, reason: "banos" }
  if (row.habitaciones === null) row.flags.push("habitaciones_desconocidas")
  if (row.banos === null) row.flags.push("banos_desconocidos")
  if (row.area_m2 === null) row.flags.push("area_desconocida")
  if (row.ciudad && !normalizeText(row.ciudad).includes("bogota")) row.flags.push("ciudad_no_es_bogota")

  switch (row.parkingSignal) {
    case "count":
      break
    case "text":
      row.flags.push("parqueadero_solo_en_texto")
      break
    case "facility":
      row.flags.push("parqueadero_sin_cantidad")
      break
    case "communal":
      break // flagged as parqueadero_comunal, kept apart
    case "explicit_none":
      return { keep: false, reason: "dice_sin_parqueadero" }
    case "none":
      return { keep: false, reason: "parqueadero_no_mencionado" }
  }

  // Floor / elevator: fall back to free text, never discard on unknowns
  if (row.piso === null) {
    const inferred = parseFloor(row.text)
    if (inferred !== null) {
      row.piso = inferred
      row.flags.push("piso_por_texto")
    }
  }
  if (row.ascensor === null) {
    const inferred = parseElevator(row.text)
    if (inferred !== null) {
      row.ascensor = inferred
      row.flags.push("ascensor_por_texto")
    }
  }

  if (row.piso === null) {
    row.flags.push("piso_desconocido")
    if (row.ascensor === null) row.flags.push("ascensor_desconocido")
  } else if (row.piso > MAX_FLOOR_WITHOUT_ELEVATOR) {
    if (row.ascensor === false) return { keep: false, reason: "piso_alto_sin_ascensor" }
    if (row.ascensor === null) row.flags.push("ascensor_desconocido")
  }
  return { keep: true }
}

// ── Dedupe across portals ─────────────────────────────────────
const key = (s: string) => normalizeText(s).replace(/[^a-z0-9]/g, "")
function sameBarrio(a: Row, b: Row): boolean {
  const ka = a.barrioKeys.map(key).filter((k) => k.length >= 3)
  const kb = b.barrioKeys.map(key).filter((k) => k.length >= 3)
  return ka.some((x) => kb.some((y) => x === y || x.includes(y) || y.includes(x)))
}
function isDuplicate(a: Row, b: Row): boolean {
  if (a.portal === b.portal) return false
  if (Math.abs(a.precio - b.precio) > 0.01 * Math.max(a.precio, b.precio)) return false
  if (a.area_m2 === null || b.area_m2 === null || Math.abs(a.area_m2 - b.area_m2) > 2) return false
  return sameBarrio(a, b)
}

// ── CSV ───────────────────────────────────────────────────────
const COLUMNS = [
  "portal", "id", "url", "titulo", "precio", "area_m2", "precio_m2", "habitaciones", "banos",
  "parqueaderos", "piso", "ascensor", "administracion", "estrato", "antiguedad", "barrio",
  "localidad", "riesgo_tope_VIS", "flags_dudosos", "fecha_publicacion", "latitud", "longitud",
] as const

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return ""
  const s = typeof v === "boolean" ? String(v) : String(v)
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
function toCsv(rows: Row[]): string {
  const lines = rows.map((r) =>
    COLUMNS.map((c) => csvCell(c === "flags_dudosos" ? r.flags.join("|") : (r as any)[c])).join(","),
  )
  return [COLUMNS.join(","), ...lines].join("\n") + "\n"
}

// ── Main ──────────────────────────────────────────────────────
function asFilter(p: NamedPolygon): ExtractFilter {
  return { id: "search", polygon_id: "search", name: p.name, georeference: p.georeference, city: "Bogotá" } as ExtractFilter
}

async function main() {
  setHttpCacheDir(CACHE)
  const polygons = await loadPolygons(POLYGON_FILE)
  const bogotaOnly = !POLYGON_FILE
  console.log(`Polígonos: ${polygons.map((p) => p.name).join(", ")}${bogotaOnly ? " (solo ciudad = Bogotá)" : ""}`)
  console.log(`Páginas máx. por portal/polígono: ${MAX_PAGES}\n`)

  const range = (lo: number) => Array.from({ length: 10 - lo + 1 }, (_, i) => lo + i)
  const common: ExtractParams = {
    propertyType: "apartment",
    businessType: "sale",
    status: STATUS,
    priceRange: [0, MAX_PRICE],
    rooms: range(MIN_ROOMS),
    bathrooms: range(MIN_BATHS),
  }
  // FincaRaiz's `garage` filter is an exact match and ~90% of listings leave it
  // at 0, so parking is checked client-side there. MetroCuadrado fills
  // parkingNumber reliably, so it is filtered in the API.
  const frParams: ExtractParams = { ...common }
  const mcParams: ExtractParams = { ...common, parking: range(1) }

  const stats: Record<Portal, { apiTotal: number; fetched: number; outside: number; passed: number; doubtful: number; dupes: number; discarded: Record<string, number> }> = {
    fincaraiz: { apiTotal: 0, fetched: 0, outside: 0, passed: 0, doubtful: 0, dupes: 0, discarded: {} },
    metrocuadrado: { apiTotal: 0, fetched: 0, outside: 0, passed: 0, doubtful: 0, dupes: 0, discarded: {} },
  }

  const rows = new Map<string, Row>()
  for (const polygon of polygons) {
    const filter = asFilter(polygon)
    const sources: [Portal, () => Promise<{ items: unknown[]; total: number }>, (r: any) => Row][] = [
      ["fincaraiz", () => fetchFr(filter, frParams, MAX_PAGES), frStructured],
      ["metrocuadrado", () => fetchMc(filter, mcParams, MAX_PAGES), mcStructured],
    ]
    for (const [portal, fetchRaw, normalize] of sources) {
      try {
        const { items, total } = await fetchRaw()
        stats[portal].apiTotal += total
        for (const item of items) {
          const row = normalize(item)
          const k = `${portal}:${row.id}`
          if (rows.has(k)) continue
          stats[portal].fetched++
          if (bogotaOnly && !normalizeText(row.ciudad).includes("bogota")) {
            stats[portal].outside++
            continue
          }
          // The portals match polygons loosely; double-check locally
          if (
            !bogotaOnly &&
            row.latitud !== null &&
            row.longitud !== null &&
            !polygons.some((pg) => pointInPolygon(row.longitud!, row.latitud!, pg.georeference.coordinates[0]))
          ) {
            stats[portal].outside++
            continue
          }
          rows.set(k, row)
        }
      } catch (e) {
        console.error(`  ${portal}: error`, e instanceof Error ? e.message : e)
      }
    }
  }

  const kept: Row[] = []
  for (const row of rows.values()) {
    const v = applyFilters(row)
    if (v.keep) kept.push(row)
    else stats[row.portal].discarded[v.reason] = (stats[row.portal].discarded[v.reason] ?? 0) + 1
  }

  // Dedupe: keep the row with more structured data, note the other one
  const filled = (r: Row) => [r.area_m2, r.piso, r.ascensor, r.parqueaderos, r.administracion, r.estrato].filter((v) => v !== null).length
  const final: Row[] = []
  for (const row of kept.sort((a, b) => filled(b) - filled(a))) {
    const dup = final.find((f) => isDuplicate(f, row))
    if (dup) {
      dup.flags.push(`tambien_en_${row.portal}:${row.url}`)
      stats[row.portal].dupes++
      continue
    }
    final.push(row)
  }

  final.sort((a, b) => (a.precio_m2 ?? Infinity) - (b.precio_m2 ?? Infinity))
  const isDoubtful = (r: Row) => r.flags.some((f) => !f.startsWith("tambien_en_") && f !== "piso_por_texto" && f !== "ascensor_por_texto")
  for (const r of final) {
    stats[r.portal].passed++
    if (isDoubtful(r)) stats[r.portal].doubtful++
  }

  await mkdir(dirname(OUT), { recursive: true })
  await writeFile(OUT, toCsv(final))
  const mapFile = OUT.replace(/\.csv$/i, "") + ".html"
  await writeFile(
    mapFile,
    renderMapPage({
      generatedAt: new Date().toISOString(),
      polygons: polygons.map((p) => ({ name: p.name, ring: p.georeference.coordinates[0] })),
      rows: final.map(({ text: _t, barrioKeys: _b, parkingSignal: _p, ciudad: _c, ...r }) => r),
      visCap: VIS_CAP,
      maxPrice: MAX_PRICE,
    }),
  )

  // ── Summary ──
  console.log("\n══════ Resumen ══════")
  for (const [portal, s] of Object.entries(stats)) {
    console.log(`${portal}:`)
    console.log(`  total reportado por la API: ${s.apiTotal}`)
    console.log(`  descargados: ${s.fetched} (${bogotaOnly ? "fuera de Bogotá" : "fuera del polígono"}: ${s.outside})`)
    console.log(`  descartados: ${JSON.stringify(s.discarded)}`)
    console.log(`  duplicados con el otro portal: ${s.dupes}`)
    console.log(`  pasaron filtros: ${s.passed} (con datos dudosos: ${s.doubtful})`)
  }
  const flagCounts: Record<string, number> = {}
  for (const r of final) for (const f of r.flags) {
    const k = f.startsWith("tambien_en_") ? "duplicado_en_otro_portal" : f
    flagCounts[k] = (flagCounts[k] ?? 0) + 1
  }
  console.log(`\nTOTAL: ${final.length} inmuebles · riesgo tope VIS: ${final.filter((r) => r.riesgo_tope_VIS).length}`)
  console.log(`Flags: ${JSON.stringify(flagCounts)}`)
  console.log(`HTTP: ${httpStats.network} peticiones de red, ${httpStats.cached} desde cache (${CACHE})`)
  console.log(`CSV: ${OUT}`)
  console.log(`Mapa: ${mapFile}`)
}

main().catch((e) => {
  console.error("Fatal:", e)
  process.exit(1)
})
