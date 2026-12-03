import SASjs from '@sasjs/adapter/node'

/**
 * Creates compute context using provided config.
 * @param {object} config - context configuration.
 * @param {object} sasjs - configuration object of SAS adapter.
 * @param {string} accessToken - an access token for an authorized user.
 */
export async function create(config: any, sasjs: SASjs, accessToken: string) {
  const { name } = config
  const launchName = config.launchContext && config.launchContext.contextName
  const autoExecLines = config.environment && config.environment.autoExecLines
  const sharedAccountId = config.attributes && config.attributes.runServerAs

  const createdContext = await sasjs
    .createComputeContext(
      name,
      launchName,
      sharedAccountId,
      autoExecLines,
      accessToken
    )
    .catch(() => {
      process.logger?.error(
        'Error creating context. Check server permissions and connectivity.'
      )
      throw new Error('Error creating context.')
    })

  if (!createdContext) {
    process.logger?.error(
      'Error creating context. Check server permissions and connectivity.'
    )
    throw new Error('Error creating context.')
  }
  if (createdContext) {
    process.logger?.success(
      `Context '${name}' with id '${createdContext.id}' successfully created!`
    )
  }
}
