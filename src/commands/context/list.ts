import ora from 'ora'
import { AuthConfig, Target } from '@sasjs/utils/types'
import SASjs from '@sasjs/adapter/node'
import { persistTokensRefreshedByAdapter } from '../../utils/config'

type ProbeResult = {
  status: 'accessible' | 'inaccessible' | 'error'
  context: { id: string; name: string }
}

/** List contexts only when every probe produced a reliable classification. */
export async function list(
  target: Target,
  sasjs: SASjs,
  authConfig: AuthConfig
) {
  const startTime = Date.now()
  const spinner = ora(
    `Checking the compute contexts on ${target.serverUrl} ...\n`
  )
  spinner.start()
  let results: ProbeResult[]
  try {
    // The released adapter does not expose structured failures. Its old API
    // silently drops failed probes, so it cannot safely classify inaccessible
    // contexts (even with a user grant). Never infer denial by subtraction.
    const probe = (
      sasjs as SASjs & {
        getContextAccessResults?: (
          auth: AuthConfig,
          callback: ReturnType<typeof persistTokensRefreshedByAdapter>
        ) => Promise<unknown>
      }
    ).getContextAccessResults
    if (typeof probe !== 'function') throw new Error('Missing structured probe')
    let persistenceFailed = false
    const persist = persistTokensRefreshedByAdapter(target)
    const raw = await probe.call(sasjs, authConfig, async (tokens) => {
      try {
        await persist(tokens)
      } catch {
        // The adapter may log callback exceptions and continue; do neither.
        persistenceFailed = true
      }
    })
    if (persistenceFailed || !Array.isArray(raw))
      throw new Error('Invalid probe')
    const ids = new Set<string>()
    for (const result of raw) {
      if (
        !result ||
        (result.status !== 'accessible' && result.status !== 'inaccessible') ||
        !result.context ||
        typeof result.context.id !== 'string' ||
        !result.context.id.trim() ||
        typeof result.context.name !== 'string' ||
        !result.context.name.trim() ||
        ids.has(result.context.id)
      )
        throw new Error('Invalid probe')
      ids.add(result.context.id)
    }
    results = raw
  } catch {
    process.logger?.error(
      'Error listing contexts. Check authentication, permissions, connectivity and adapter support.'
    )
    throw new Error('Error listing contexts.')
  } finally {
    spinner.stop()
  }

  for (const [status, title] of [
    ['accessible', 'Accessible contexts'],
    ['inaccessible', 'Inaccessible contexts']
  ] as const) {
    const contexts = results.filter((result) => result.status === status)
    if (contexts.length)
      process.logger?.success(
        `${title}:\n` +
          contexts.map((c, i) => `${i + 1}. ${c.context.name}\n`).join('')
      )
  }
  process.logger?.info(
    `This operation took ${(Date.now() - startTime) / 1000} seconds`
  )
}
