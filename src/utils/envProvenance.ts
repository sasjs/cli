import dotenv from 'dotenv'

// Record only values this process loaded, without mistaking them for shell overrides.
const loaded = new Map<
  string,
  { value: string; source: 'project' | 'target' }
>()

export function setLoadedEnv(key: string, value: string) {
  process.env[key] = value
  loaded.set(key, { value, source: 'target' })
}

export function loadDotenv(
  path: string,
  source: 'project' | 'target' = 'target'
) {
  const before = { ...process.env }
  const result = dotenv.config({ path })
  for (const key of Object.keys(result.parsed || {})) {
    if (before[key] === undefined && process.env[key] !== undefined)
      loaded.set(key, { value: process.env[key]!, source })
  }
  return result
}

export function explicitEnv(key: string): string | undefined {
  const value = process.env[key]
  return value !== undefined && loaded.get(key)?.value === value
    ? undefined
    : value
}

export function projectEnv(key: string): string | undefined {
  const value = process.env[key]
  const provenance = loaded.get(key)
  return value !== undefined &&
    provenance?.value === value &&
    provenance.source === 'project'
    ? value
    : undefined
}
