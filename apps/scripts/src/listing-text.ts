/**
 * Regex helpers to infer floor / elevator / parking from free text
 * (listing title + description) when structured fields are missing.
 */

export function normalizeText(s: string | null | undefined): string {
  return (s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
}

const ORDINALS: Record<string, number> = {
  primer: 1, primero: 1, segundo: 2, tercer: 3, tercero: 3, cuarto: 4, quinto: 5,
  sexto: 6, septimo: 7, octavo: 8, noveno: 9, decimo: 10,
}

const SUFFIX = "(?:\\s*(?:°|º|o|ro|er|do|to|mo|vo|no))?"

// "piso 12", "piso no. 3", "piso #4", "piso 2do"  ("pisos" is excluded)
const FLOOR_AFTER = new RegExp(`\\bpiso\\s*(?:n(?:o|ro|°|º)?\\.?\\s*|#\\s*)?(\\d{1,2})${SUFFIX}(?![\\d.,])`, "g")
// "4to piso", "3 piso", "12° piso"
const FLOOR_BEFORE = new RegExp(`(?<![\\d.,])(\\d{1,2})${SUFFIX}\\s*piso\\b(?!s)`, "g")
// "cuarto piso", "primer piso"
const FLOOR_WORD = new RegExp(`\\b(${Object.keys(ORDINALS).join("|")})\\s+piso\\b(?!s)`, "g")

/** First floor number mentioned in the text, or null. */
export function parseFloor(text: string | null | undefined): number | null {
  const t = normalizeText(text)
  if (!t) return null
  const candidates: { index: number; floor: number }[] = []
  for (const re of [FLOOR_AFTER, FLOOR_BEFORE]) {
    for (const m of t.matchAll(re)) {
      const n = Number(m[1])
      if (n >= 1 && n <= 40) candidates.push({ index: m.index ?? 0, floor: n })
    }
  }
  for (const m of t.matchAll(FLOOR_WORD)) {
    candidates.push({ index: m.index ?? 0, floor: ORDINALS[m[1]] })
  }
  if (candidates.length === 0) return null
  candidates.sort((a, b) => a.index - b.index)
  return candidates[0].floor
}

/** true = has elevator, false = explicitly none, null = not mentioned. */
export function parseElevator(text: string | null | undefined): boolean | null {
  const t = normalizeText(text)
  if (!t) return null
  if (/\b(sin|no\s+(?:tiene|cuenta\s+con|hay|posee))\s+ascensor/.test(t)) return false
  if (/\bascensor(es)?\b/.test(t)) return true
  return null
}

const PARKING = "(?:parqueaderos?|garajes?|parqueos?|estacionamientos?)\\b"

export interface ParkingText {
  own: boolean
  communal: boolean
  /** Explicitly says there is no (own) parking */
  none: boolean
}

export function parseParking(text: string | null | undefined): ParkingText {
  const raw = normalizeText(text)
  const negation = new RegExp(`\\b(?:sin|no\\s+(?:tiene|cuenta\\s+con|incluye|posee|hay))\\s+(?:un\\s+)?${PARKING}(?:\\s+(?:propio|privado|asignado|independiente))?`, "g")
  const none = negation.test(raw)
  // Drop negated phrases so "no cuenta con parqueadero" isn't read as "con parqueadero"
  const t = raw.replace(negation, " ")
  const communal = new RegExp(`${PARKING}\\s+(?:comunal(?:es)?|comun(?:al)?)\\b`).test(t)
  const own =
    new RegExp(`${PARKING}\\s+(?:propio|privado|independiente|asignado|cubierto|exclusivo|en\\s+propiedad)`).test(t) ||
    new RegExp(`\\b(?:\\d|un|uno|dos|tres)\\s+${PARKING}(?!\\s+(?:de\\s+)?(?:visitantes|comunal))`).test(t) ||
    new RegExp(`\\bcon\\s+${PARKING}(?!\\s+(?:de\\s+)?(?:visitantes|comunal))`).test(t)
  return { own, communal, none }
}
