import SASjs from '@sasjs/adapter/node'
import { AuthConfig, Target } from '@sasjs/utils'
import { getClientCredentialsToken } from '../../utils/auth'

/** Install a per-request provider only for client identities. */
export function enableClientTokenProvider(
  sasjs: SASjs,
  target: Target,
  auth: AuthConfig
): void {
  const clientAuth = auth as AuthConfig & {
    grantType?: string
    accessTokenExpiresAt?: number
  }
  if (clientAuth.grantType !== 'client_credentials') return
  const instance = sasjs as any
  const api = instance.sasViyaApiClient
  if (typeof api?.withAccessTokenProvider !== 'function')
    throw new Error(
      'Installed @sasjs/adapter does not support the required token provider.'
    )
  let current = {
    access_token: clientAuth.access_token,
    accessTokenExpiresAt: clientAuth.accessTokenExpiresAt || 0
  }
  let inFlight: Promise<string> | undefined
  const provider = () => {
    if (inFlight) return inFlight
    inFlight = (async () => {
      if (
        !current.access_token ||
        Date.now() >= current.accessTokenExpiresAt - 1000
      ) {
        const fresh = await getClientCredentialsToken(
          target,
          clientAuth.client!,
          clientAuth.secret!
        )
        current = fresh
      }
      return current.access_token
    })().finally(() => {
      inFlight = undefined
    })
    return inFlight
  }
  instance.sasViyaApiClient = api.withAccessTokenProvider(provider)
}
