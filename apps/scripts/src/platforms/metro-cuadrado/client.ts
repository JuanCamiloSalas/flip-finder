import {
  PROPERTY_TYPE,
  BUSINESS_TYPE,
  PROPERTY_STATUS,
} from "../dictionary.js"
import { transformMetroCuadrado } from "./transformer.js"
import { postJson } from "../../http.js"
import type {
  ExtractFilter,
  ExtractParams,
  RawProperty,
  PlatformClient,
} from "../../types.js"

const API_URL =
  "https://commons-api.metrocuadrado.com/v1/api/commons/queries"
const API_KEY = "6JgwwXGxlC921DP4SB4ST6Jo6OO7rv3t4yXn5Y8y"

interface McBatch {
  realEstate: { from: number }
  seller: { from: number }
}

// The API requires `status` and accepts a single value per query,
// so "any" is resolved into one query per status.
const ALL_STATUSES = ["Usado", "Nuevo"] as const

function buildFilter(polygon: ExtractFilter, params: ExtractParams, status: string) {
  // Convert GeoJSON [lng, lat] to MetroCuadrado [lat, lng] strings
  const geoShapeValues = polygon.georeference.coordinates[0].map((coord) => [
    String(coord[1]),
    String(coord[0]),
  ])

  const filter: Record<string, { values: unknown[] }> = {
    propertyTypeId: {
      values: [PROPERTY_TYPE[params.propertyType].metroCuadrado],
    },
    businessTypeId: {
      values: [...BUSINESS_TYPE[params.businessType].metroCuadrado],
    },
    geoShape: { values: geoShapeValues },
    status: { values: [status] },
  }

  if (params.priceRange) {
    filter.priceRange = {
      values: [String(params.priceRange[0]), String(params.priceRange[1])],
    }
  }

  if (params.areaRange) {
    filter.builtArea = {
      values: [String(params.areaRange[0]), String(params.areaRange[1])],
    }
  }

  if (params.rooms) {
    filter.roomsNumber = { values: params.rooms.map(String) }
  }

  if (params.bathrooms) {
    filter.bathroomsNumber = { values: params.bathrooms.map(String) }
  }

  if (params.parking) {
    filter.parkingNumber = { values: params.parking.map(String) }
  }

  if (params.stratum) {
    filter.stratum = { values: params.stratum.map(String) }
  }

  return filter
}

interface McResponse {
  data?: {
    result?: {
      propertiesByFiltersQuery?: {
        count: number
        total: number
        batch: {
          realEstate: { from: number; pages?: number[] }
          seller: { from: number; pages?: number[] }
        }
        properties: unknown[]
      }
    }
  }
}

async function fetchPage(
  filter: Record<string, { values: unknown[] }>,
  batch: McBatch,
) {
  const body = {
    queries: [
      {
        types: ["propertiesByFiltersQuery"],
        filter,
        batch: {
          realEstate: { from: batch.realEstate.from },
          seller: { from: batch.seller.from },
        },
      },
    ],
  }

  const json = await postJson<McResponse>(
    API_URL,
    body,
    { "x-api-key": API_KEY },
    "metrocuadrado",
    (j) => !!j.data?.result?.propertiesByFiltersQuery,
  )

  return json.data!.result!.propertiesByFiltersQuery!
}

/**
 * `batch.<source>.pages` lists the start offset of every page plus the
 * source total, e.g. [0, 86, 110]. The echoed `from` is just our request,
 * so the next page starts at the first offset greater than the current one.
 */
function nextFrom(pages: number[] | undefined, current: number): number | null {
  return pages?.find((p) => p > current) ?? null
}

async function fetchRawForStatus(
  polygon: ExtractFilter,
  params: ExtractParams,
  status: string,
  maxPages: number,
): Promise<{ items: unknown[]; total: number }> {
  const filter = buildFilter(polygon, params, status)
  const items: unknown[] = []
  const seen = new Set<string>()
  let batch: McBatch = { realEstate: { from: 0 }, seller: { from: 0 } }
  let total = 0

  for (let page = 1; page <= maxPages; page++) {
    let result: Awaited<ReturnType<typeof fetchPage>>
    try {
      result = await fetchPage(filter, batch)
    } catch (e) {
      // The API answers 406 {"responseCode":1501,"detail":"no data found"} for empty results
      if (e instanceof Error && e.message.includes('"responseCode":1501')) break
      throw e
    }
    total = result.total
    let added = 0
    for (const p of result.properties ?? []) {
      const id = (p as { metroId?: string }).metroId ?? ""
      if (seen.has(id)) continue
      seen.add(id)
      items.push(p)
      added++
    }
    console.log(`  [MetroCuadrado] ${polygon.name} (${status}): ${items.length}/${total}`)
    if (added === 0 || items.length >= total) break

    const re = nextFrom(result.batch.realEstate.pages, batch.realEstate.from)
    const se = nextFrom(result.batch.seller.pages, batch.seller.from)
    if (re === null && se === null) break
    batch = {
      realEstate: { from: re ?? batch.realEstate.from },
      seller: { from: se ?? batch.seller.from },
    }
  }
  return { items, total }
}

/** Raw (untransformed) properties, up to maxPages pages per status. */
export async function fetchRawPages(
  polygon: ExtractFilter,
  params: ExtractParams,
  maxPages = Infinity,
): Promise<{ items: unknown[]; total: number }> {
  const statusVal = PROPERTY_STATUS[params.status].metroCuadrado
  const statuses = statusVal ? [statusVal] : [...ALL_STATUSES]
  const items: unknown[] = []
  let total = 0
  for (const status of statuses) {
    const r = await fetchRawForStatus(polygon, params, status, maxPages)
    items.push(...r.items)
    total += r.total
  }
  return { items, total }
}

async function fetchAllProperties(
  polygon: ExtractFilter,
  params: ExtractParams,
  since: Date | null,
): Promise<RawProperty[]> {
  // TODO: add date filter when MC API field name is discovered
  if (since) {
    console.log(
      `  [MetroCuadrado] Since filter: ${since.toISOString()} (not yet implemented in API)`,
    )
  }
  const { items } = await fetchRawPages(polygon, params)
  return items.map(transformMetroCuadrado)
}

export const metroCuadradoClient: PlatformClient = {
  name: "metroCuadrado",
  fetchProperties: fetchAllProperties,
}
