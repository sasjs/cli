import SASjs, { SasjsRequestClient } from '@sasjs/adapter/node'
import { getTokens } from '@sasjs/adapter/auth/getTokens'
import { isAccessTokenExpiring } from '@sasjs/utils/auth'
import { AuthConfig, ServerType, Target } from '@sasjs/utils'
import { persistTokensRefreshedByAdapter } from '../../utils/config'

// getTokens shares rotating-token refreshes across adapter request clients at
// the same origin when they use the same auth object. Reuse the log client to
// preserve the adapter's client-credentials TTL cache too.
const clients = new WeakMap<SASjs, SasjsRequestClient>()

export const freshJobLogToken = async (
  sasjs: SASjs,
  target: Target,
  auth: AuthConfig
): Promise<string> => {
  if (target.serverType !== ServerType.SasViya) return auth.access_token
  const grant = (auth as AuthConfig & { grantType?: string }).grantType
  // Existing static bearer users may not have a refresh token. Retain their
  // token unless it is known to be expired; never switch identities.
  if (grant !== 'client_credentials' && !auth.refresh_token) {
    if (!auth.access_token || isAccessTokenExpiring(auth.access_token, 0))
      throw new Error('Access token expired and no refresh token is available.')
    return auth.access_token
  }
  let client = clients.get(sasjs)
  if (!client) {
    client = new SasjsRequestClient(target.serverUrl, target.httpsAgentOptions)
    clients.set(sasjs, client)
  }
  const tokens = await getTokens(
    client,
    auth,
    ServerType.SasViya,
    persistTokensRefreshedByAdapter(target)
  )
  if (!tokens.access_token)
    throw new Error('No access token is available for job log retrieval.')
  return tokens.access_token
}
