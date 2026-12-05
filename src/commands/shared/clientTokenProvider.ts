import SASjs from '@sasjs/adapter/node'
import { AuthConfig, Target } from '@sasjs/utils'
import { getClientCredentialsToken } from '../../utils/auth'

type ClientAuth = AuthConfig & {
  grantType?: string
  accessTokenExpiresAt?: number
}

export function clientTokenProvider(
  target: Target,
  auth: ClientAuth
): () => Promise<string> {
  let token = auth.access_token
  let expiresAt = auth.accessTokenExpiresAt || 0
  let pending: Promise<string> | undefined
  return () => {
    if (!pending)
      pending = (async () => {
        if (!token || Date.now() >= expiresAt) {
          const next = await getClientCredentialsToken(
            target,
            auth.client!,
            auth.secret!
          )
          token = next.access_token
          expiresAt = next.accessTokenExpiresAt
        }
        return token
      })().finally(() => {
        pending = undefined
      })
    return pending
  }
}

const logProviders = new WeakMap<object, () => Promise<string>>()

/** Log retrieval happens after polling and needs its own fresh bearer. */
export async function freshJobLogToken(
  target: Target,
  auth: ClientAuth
): Promise<string> {
  if (auth.grantType !== 'client_credentials') return auth.access_token
  let provider = logProviders.get(auth)
  if (!provider) {
    provider = clientTokenProvider(target, auth)
    logProviders.set(auth, provider)
  }
  return provider()
}

export function enableClientTokenProvider(
  sasjs: SASjs,
  target: Target,
  auth: ClientAuth
): void {
  if (auth.grantType !== 'client_credentials') return
  const instance = sasjs as any
  if (typeof instance.sasViyaApiClient?.withAccessTokenProvider !== 'function')
    throw new Error(
      'Client credentials require a compatible @sasjs/adapter with token provider support.'
    )
  instance.sasViyaApiClient = instance.sasViyaApiClient.withAccessTokenProvider(
    clientTokenProvider(target, auth)
  )
}
