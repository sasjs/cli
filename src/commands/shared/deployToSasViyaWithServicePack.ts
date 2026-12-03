import { FileTree, MemberType, readFile, Target } from '@sasjs/utils'
import { DeployProgress } from '@sasjs/adapter'
import { deployProgressLine } from './deployProgress'
import { AuthConfig } from '@sasjs/utils'
import {
  isAccessTokenExpiring,
  isRefreshTokenExpiring
} from '@sasjs/utils/auth'
import { getAuthConfig, getSASjs, saveTokens } from '../../utils'
import {
  getClientCredentialsToken,
  refreshTokens,
  SAS_CLI_CLIENT_ID
} from '../../utils/auth'

export async function deployToSasViyaWithServicePack(
  jsonFilePath: string,
  target: Target,
  isLocal: boolean,
  isForced: boolean = false
): Promise<FileTree> {
  const jsonContent = await readFile(jsonFilePath)

  let jsonObject: FileTree

  try {
    jsonObject = JSON.parse(jsonContent)
  } catch (err) {
    throw new Error('Provided data file must be valid json.')
  }

  populateCodeInServicePack(jsonObject)

  // getAuthConfig (not getAccessToken) is required here: it persists a
  // refreshed access/refresh token pair back to disk, which matters because
  // Viya refresh tokens are single-use/rotating - see getAuthConfig's doc.
  // Authentication failures can carry request headers or server-provided text;
  // never forward untrusted adapter errors into the CLI output.
  const initial = (await getAuthConfig(target, {
    preserveUserIdentity: true
  }).catch(() => {
    throw new Error(
      'Deployment authentication failed. Check credentials and refresh token, or re-authenticate.'
    )
  })) as AuthConfig & { grantType?: string; accessTokenExpiresAt?: number }

  const sasjs = getSASjs(target)
  // Do not hand a function to an older adapter that treats it as a bearer
  // string. Until the provider-capable release is pinned, fail before writes.
  const viyaClient = (sasjs as any).sasViyaApiClient
  const supportsProvider =
    typeof viyaClient?.withAccessTokenProvider === 'function'
  if (!supportsProvider && initial.grantType === 'client_credentials')
    throw new Error(
      'Installed @sasjs/adapter does not support the deploy token provider. Upgrade to a provider-capable adapter.'
    )
  let current = initial
  let inFlight: Promise<string> | undefined
  const tokenProvider = (): Promise<string> => {
    if (inFlight) return inFlight
    inFlight = (async () => {
      if (current.grantType === 'client_credentials') {
        if (
          !current.accessTokenExpiresAt ||
          Date.now() >= current.accessTokenExpiresAt
        ) {
          const token = await getClientCredentialsToken(
            target,
            current.client!,
            current.secret!
          )
          current = { ...current, ...token }
        }
      } else if (isAccessTokenExpiring(current.access_token, 0)) {
        if (
          !current.refresh_token ||
          isRefreshTokenExpiring(current.refresh_token, 0)
        )
          throw new Error(
            'Access token expired and no usable refresh token is available. Re-authenticate and retry deployment.'
          )
        const tokens = await refreshTokens(
          sasjs,
          current.client || SAS_CLI_CLIENT_ID,
          current.secret || '',
          current.refresh_token
        )
        if (!tokens.access_token || !tokens.refresh_token)
          throw new Error(
            'Token refresh did not return an access and refresh token.'
          )
        await saveTokens(
          target.name,
          tokens.access_token,
          tokens.refresh_token,
          current.client,
          current.secret
        )
        current = { ...current, ...tokens }
      }
      if (!current.access_token)
        throw new Error('No access token available for deployment.')
      return current.access_token
    })().finally(() => {
      inFlight = undefined
    })
    return inFlight
  }

  // The published adapter's types may lag its provider support; remove this
  // cast when the provider-capable adapter is released and the dependency bumped.
  await sasjs
    .deployServicePack(
      jsonObject,
      undefined,
      undefined,
      supportsProvider
        ? (tokenProvider as unknown as string)
        : initial.access_token,
      isForced,
      reportProgress
    )
    .catch(() => {
      throw new Error(
        'Deploy service pack failed. Check server permissions and connectivity.'
      )
    })

  return jsonObject
}

/**
 * Reports each member as the adapter writes it.
 *
 * The adapter is the only place that knows the member order and the total, so
 * the deploy passes this in rather than guessing from the tree.
 */
const reportProgress = (progress: DeployProgress) =>
  process.logger?.info(deployProgressLine(progress))

const populateCodeInServicePack = (json: any) =>
  json?.members?.forEach((member: any) => {
    if (member.type === MemberType.file)
      member.code = Buffer.from(member.code!, 'base64')
    if (member.type === MemberType.folder) populateCodeInServicePack(member)
  })
