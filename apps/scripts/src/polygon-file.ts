import { readFile } from "node:fs/promises"
import type { GeoJsonPolygon } from "./types.js"

export interface NamedPolygon {
  name: string
  georeference: GeoJsonPolygon
}

/** Rough bounding box of urban Bogotá (includes some of Soacha/Mosquera/Funza). */
export const BOGOTA_BBOX: NamedPolygon = {
  name: "Bogotá (bbox)",
  georeference: {
    type: "Polygon",
    coordinates: [[[-74.23, 4.47], [-74.0, 4.47], [-74.0, 4.84], [-74.23, 4.84], [-74.23, 4.47]]],
  },
}

function parseKml(xml: string): NamedPolygon[] {
  const out: NamedPolygon[] = []
  const placemarks = xml.match(/<Placemark[\s\S]*?<\/Placemark>/g) ?? [xml]
  placemarks.forEach((pm, i) => {
    const name = pm.match(/<name>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/name>/)?.[1]?.trim() || `Polígono ${i + 1}`
    const polygons = pm.match(/<Polygon[\s\S]*?<\/Polygon>/g) ?? []
    polygons.forEach((poly, j) => {
      const outer = poly.match(/<outerBoundaryIs>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/)?.[1]
      if (!outer) return
      const ring = outer
        .trim()
        .split(/\s+/)
        .map((tuple) => tuple.split(",").map(Number))
        .filter((c) => c.length >= 2 && !Number.isNaN(c[0]) && !Number.isNaN(c[1]))
        .map(([lng, lat]) => [lng, lat])
      if (ring.length >= 3) {
        out.push({ name: polygons.length > 1 ? `${name} #${j + 1}` : name, georeference: { type: "Polygon", coordinates: [ring] } })
      }
    })
  })
  return out
}

function parseGeoJson(json: unknown): NamedPolygon[] {
  const out: NamedPolygon[] = []
  const visit = (node: any, name: string) => {
    if (!node) return
    if (node.type === "FeatureCollection") node.features.forEach((f: any, i: number) => visit(f, f.properties?.name ?? `Polígono ${i + 1}`))
    else if (node.type === "Feature") visit(node.geometry, node.properties?.name ?? name)
    else if (node.type === "Polygon") out.push({ name, georeference: { type: "Polygon", coordinates: [node.coordinates[0]] } })
    else if (node.type === "MultiPolygon")
      node.coordinates.forEach((c: number[][][], i: number) => out.push({ name: `${name} #${i + 1}`, georeference: { type: "Polygon", coordinates: [c[0]] } }))
  }
  visit(json, "Polígono")
  return out
}

export async function loadPolygons(path: string | undefined): Promise<NamedPolygon[]> {
  if (!path) return [BOGOTA_BBOX]
  const text = await readFile(path, "utf8")
  const polygons = text.trimStart().startsWith("<") ? parseKml(text) : parseGeoJson(JSON.parse(text))
  if (polygons.length === 0) throw new Error(`No polygons found in ${path}`)
  return polygons
}

/** Ray-casting point-in-polygon on a [lng, lat] ring. */
export function pointInPolygon(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
