import {
  PROPERTY_TYPE,
  BUSINESS_TYPE,
  PROPERTY_STATUS,
} from "../dictionary.js"
import { transformFincaRaiz } from "./transformer.js"
import { postJson } from "../../http.js"
import type {
  ExtractFilter,
  ExtractParams,
  RawProperty,
  PlatformClient,
} from "../../types.js"

const API_URL =
  "https://search-service.fincaraiz.com.co/api/v1/properties/search"
const ROWS_PER_PAGE = 22

function buildParams(polygon: ExtractFilter, params: ExtractParams, page: number) {
  // Convert GeoJSON [lng, lat] to FincaRaiz { latitude, longitude } objects
  const mapPolygons = [
    polygon.georeference.coordinates[0].map((coord) => ({
      latitude: coord[1],
      longitude: coord[0],
    })),
  ]

  const searchParams: Record<string, unknown> = {
    page,
    order: 2,
    bedroomsExactMode: false,
    bathroomsExactMode: false,
    operation_type_id: BUSINESS_TYPE[params.businessType].fincaRaiz,
    property_type_id: [PROPERTY_TYPE[params.propertyType].fincaRaiz],
    currencyID: 4,
    m2Currency: 4,
    mapView: true,
    map_polygons: mapPolygons,
  }

  const statusVal = PROPERTY_STATUS[params.status].fincaRaiz
  if (statusVal !== null) {
    searchParams.constStatesID = [statusVal]
  }

  if (params.rooms) {
    searchParams.bedrooms = params.rooms
  }

  if (params.bathrooms) {
    searchParams.bathrooms = params.bathrooms
  }

  if (params.stratum) {
    searchParams.stratum = params.stratum
  }

  if (params.parking) {
    searchParams.garage = params.parking
  }

  if (params.priceRange) {
    searchParams.minPrice = params.priceRange[0]
    searchParams.maxPrice = params.priceRange[1]
  }

  if (params.areaRange) {
    searchParams.m2Min = params.areaRange[0]
    searchParams.m2Max = params.areaRange[1]
  }

  return searchParams
}

interface FrResponse {
  hits?: {
    total: { value: number }
    hits: unknown[]
  }
}

async function fetchPage(
  polygon: ExtractFilter,
  params: ExtractParams,
  page: number,
  rows = ROWS_PER_PAGE,
): Promise<{
  properties: unknown[]
  total: number
}> {
  const searchParams = buildParams(polygon, params, page)

  const body = {
    variables: {
      rows,
      params: searchParams,
      page,
      source: 10,
    },
    query: "",
  }

  const json = await postJson<FrResponse>(API_URL, body, {}, "fincaraiz", (j) => !!j.hits)

  return {
    properties: json.hits!.hits ?? [],
    total: json.hits!.total.value,
  }
}

/** Raw (untransformed) hits, up to maxPages pages of `rows` items. */
export async function fetchRawPages(
  polygon: ExtractFilter,
  params: ExtractParams,
  maxPages = Infinity,
  rows = 100,
): Promise<{ items: unknown[]; total: number }> {
  const items: unknown[] = []
  let total = 0
  for (let page = 1; page <= maxPages; page++) {
    const result = await fetchPage(polygon, params, page, rows)
    total = result.total
    if (result.properties.length === 0) break
    items.push(...result.properties)
    console.log(`  [FincaRaiz] ${polygon.name}: ${items.length}/${total}`)
    if (page * rows >= total) break
  }
  return { items, total }
}

async function fetchAllProperties(
  polygon: ExtractFilter,
  params: ExtractParams,
  since: Date | null,
): Promise<RawProperty[]> {
  // TODO: add date filter when FR API field name is discovered
  if (since) {
    console.log(
      `  [FincaRaiz] Since filter: ${since.toISOString()} (not yet implemented in API)`,
    )
  }

  const allProperties: RawProperty[] = []

  let page = 1
  let total = 0

  while (true) {
    const result = await fetchPage(polygon, params, page)
    total = result.total

    if (result.properties.length === 0) break

    const transformed = result.properties.map(transformFincaRaiz)
    allProperties.push(...transformed)

    console.log(
      `  [FincaRaiz] ${polygon.name}: ${allProperties.length}/${total} properties`,
    )

    if (page * ROWS_PER_PAGE >= total) break

    page++
  }

  return allProperties
}

export const fincaRaizClient: PlatformClient = {
  name: "fincaRaiz",
  fetchProperties: fetchAllProperties,
}
