import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

/**
 * Polite JSON POST helper shared by the platform clients.
 * - Optional on-disk cache of raw responses (HTTP_CACHE_DIR or setHttpCacheDir)
 * - Minimum delay between network requests (+ jitter)
 * - Exponential backoff on 429 / 5xx, honouring Retry-After
 */

const MIN_DELAY_MS = 2500
const JITTER_MS = 1000
const MAX_RETRIES = 5

let cacheDir: string | null = process.env.HTTP_CACHE_DIR ?? null
let lastRequestAt = 0
export const httpStats = { network: 0, cached: 0 }

export function setHttpCacheDir(dir: string | null) {
  cacheDir = dir
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function throttle() {
  const wait = lastRequestAt + MIN_DELAY_MS + Math.random() * JITTER_MS - Date.now()
  if (wait > 0) await sleep(wait)
  lastRequestAt = Date.now()
}

export async function postJson<T>(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
  cacheTag = "req",
  isValid: (json: T) => boolean = () => true,
): Promise<T> {
  const payload = JSON.stringify(body)
  const key = createHash("sha256").update(url + "\n" + payload).digest("hex").slice(0, 20)
  const cacheFile = cacheDir ? join(cacheDir, "raw", `${cacheTag}-${key}.json`) : null

  if (cacheFile) {
    try {
      const cached = JSON.parse(await readFile(cacheFile, "utf8")) as { response: T }
      httpStats.cached++
      return cached.response
    } catch {
      // cache miss
    }
  }

  for (let attempt = 0; ; attempt++) {
    await throttle()
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: payload,
    })
    httpStats.network++

    if (res.ok) {
      const json = (await res.json()) as T
      if (!isValid(json)) {
        throw new Error(`Unexpected response from ${url}: ${JSON.stringify(json).slice(0, 300)}`)
      }
      if (cacheFile) {
        await mkdir(join(cacheDir!, "raw"), { recursive: true })
        await writeFile(cacheFile, JSON.stringify({ url, request: body, fetchedAt: new Date().toISOString(), response: json }))
      }
      return json
    }

    const retryable = res.status === 429 || res.status >= 500
    if (!retryable || attempt >= MAX_RETRIES) {
      const text = await res.text().catch(() => "")
      throw new Error(`HTTP ${res.status} from ${url}: ${text.slice(0, 300)}`)
    }
    const retryAfter = Number(res.headers.get("retry-after"))
    const backoff = retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** attempt
    console.warn(`  [http] ${res.status}, retrying in ${Math.round(backoff / 1000)}s`)
    await sleep(backoff)
  }
}
