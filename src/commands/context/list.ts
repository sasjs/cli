import ora from 'ora'
import { AuthConfig, Target } from '@sasjs/utils/types'
import SASjs from '@sasjs/adapter/node'

/**
 * Lists all accessible and inaccessible compute contexts.
 * @param {object} target - SAS server configuration.
 * @param {object} sasjs - configuration object of SAS adapter.
 * @param {string} authConfig - an access token, refresh token, client and secret for an authorized user.
 */
export async function list(
  target: Target,
  sasjs: SASjs,
  authConfig: AuthConfig
) {
  const startTime = new Date().getTime()

  const spinner = ora(
    `Checking the compute contexts on ${target.serverUrl} ...\n`
  )

  spinner.start()

  if (
    (authConfig as AuthConfig & { grantType?: string }).grantType ===
    'client_credentials'
  ) {
    try {
      // Probe routing is tied to the adapter's configured context, not the
      // job command's fallback. Without a resolved target context we cannot
      // safely attribute a probe (or assume a default was used).
      const contexts = target.contextName
        ? await sasjs.getExecutableContexts(authConfig)
        : []
      const allContexts = await sasjs.getComputeContexts(
        authConfig.access_token
      )
      // Some adapter versions reuse the configured context for every probe.
      // Only attribute a successful probe to that configured context.
      const verified = contexts.filter(
        (context) => context.name === target.contextName
      )
      const executableIds = new Set(verified.map((context) => context.id))
      const unknown = allContexts.filter(
        (context) => !executableIds.has(context.id)
      )
      if (verified.length)
        process.logger?.success(
          'Accessible contexts:\n' +
            verified.map((context, i) => `${i + 1}. ${context.name}\n`).join('')
        )
      if (unknown.length)
        process.logger?.info(
          'Unable to determine access:\n' +
            unknown.map((context, i) => `${i + 1}. ${context.name}\n`).join('')
        )
    } catch (err) {
      process.logger?.error('Error listing contexts: ', err)
      throw err
    } finally {
      spinner.stop()
    }
    process.logger?.info(
      `This operation took ${(Date.now() - startTime) / 1000} seconds`
    )
    return
  }

  const contexts = await sasjs
    .getExecutableContexts(authConfig)
    .catch((err) => {
      spinner.stop()
      process.logger?.error('Error listing contexts: ', err)
      throw err
    })

  if (contexts) {
    const accessibleContexts = contexts.map((context) => ({
      createdBy: context.createdBy,
      id: context.id,
      name: context.name,
      version: context.version,
      sysUserId: context.attributes.sysUserId
    }))
    const accessibleContextIds = contexts.map((context) => context.id)

    const allContexts = await sasjs
      .getComputeContexts(authConfig.access_token)
      .catch((err) => {
        spinner.stop()
        process.logger?.error('Error listing contexts: ', err)
        throw err
      })

    const inaccessibleContexts = allContexts
      .filter((context) => !accessibleContextIds.includes(context.id))
      .map((context) => ({
        createdBy: context.createdBy,
        id: context.id,
        name: context.name,
        version: context.version,
        sysUserId: 'NOT ACCESSIBLE'
      }))

    if (accessibleContexts.length) {
      process.logger?.success(
        'Accessible contexts:\n' +
          accessibleContexts.map((c, i) => `${i + 1}. ${c.name}\n`).join('')
      )
    }

    if (inaccessibleContexts.length) {
      process.logger?.success(
        'Inaccessible contexts:\n' +
          inaccessibleContexts.map((c, i) => `${i + 1}. ${c.name}\n`).join('')
      )
    }
  }

  spinner.stop()

  const endTime = new Date().getTime()

  process.logger?.info(
    `This operation took ${(endTime - startTime) / 1000} seconds`
  )
}
