import path from 'path'
import { ServerType, Target, HttpsAgentOptions } from '@sasjs/utils/types'
import {
  getNewAccessToken,
  isSasJsServerInServerMode,
  getSASjs,
  targetWithInsecureHttps
} from '../../utils'
import { writeSecretFile } from '../../utils/secretFile'
import {
  getAndValidateServerUrl,
  getCredentialsInputForViya,
  getCredentialsInputSas9,
  getCredentialsInputSasjs
} from './internal/input'
import { TargetScope } from '../../types/targetScope'
import { saveConfig } from './internal/saveConfig'
import { discoverViyaGrants, getClientCredentialsToken } from '../../utils/auth'
import { getChoice } from '@sasjs/utils/input'
import { dotenvValue } from '../../utils/dotenvValue'

export type ViyaGrant = 'authorization_code' | 'client_credentials'

/**
 * Creates a .env file for the specified target.
 * The file will contain the client ID, secret, access token and refresh token if the server type of target is viya.
 * The file will contain the username and password if the server type of target is sas9
 * Its name will be of the form `.env.{targetName}`
 * @param {string} target- the target to create the env file for.
 * @param {boolean} insecure- boolean to use insecure connection, default is false. lf true the server will not reject any connection which is not authorized with the list of supplied CAs
 */
export const addCredential = async (
  target: Target,
  insecure: boolean,
  targetScope: TargetScope,
  selectedGrant?: ViyaGrant
): Promise<Target> => {
  if (selectedGrant && target.serverType !== ServerType.SasViya)
    throw new Error('--grant-type is only supported for Viya targets.')

  if (insecure) process.logger?.warn('Executing with insecure connection.')

  if (!target.serverUrl) {
    const serverUrl = await getAndValidateServerUrl(target)
    target = new Target({ ...target.toJson(false), serverUrl })

    const filePath = await saveConfig(targetScope, target, false, false)
    process.logger?.info(`Target configuration has been saved to ${filePath} .`)
  }

  // Every request this command makes goes through requestTarget: `--insecure`
  // applies to them, while the target that is saved below stays clean.
  const requestTarget = targetWithInsecureHttps(target, insecure)

  switch (target.serverType) {
    case ServerType.SasViya:
      {
        const { client, secret } = await getCredentialsInputForViya(
          target,
          targetScope
        )

        if (
          selectedGrant &&
          !['authorization_code', 'client_credentials'].includes(selectedGrant)
        )
          throw new Error('Invalid grant type.')
        let grant = selectedGrant
        if (!grant) {
          const statuses = await discoverViyaGrants(
            requestTarget,
            client,
            secret
          )
          process.logger?.info(
            `Grant discovery: client_credentials=${statuses.client_credentials}, authorization_code=${statuses.authorization_code}.`
          )
          if (
            statuses.client_credentials === 'supported' &&
            statuses.authorization_code === 'unsupported'
          )
            grant = 'client_credentials'
          else if (
            statuses.authorization_code === 'supported' &&
            statuses.client_credentials === 'unsupported'
          )
            grant = 'authorization_code'
          else {
            if (!process.stdin.isTTY)
              throw new Error(
                'Grant choice is ambiguous or unknown. Specify --grant-type authorization_code or client_credentials.'
              )
            const choice = await getChoice(
              'Choose an OAuth grant (client credentials uses the client identity, not your user identity):',
              'Choose a grant.',
              [
                { title: 'Authorization code (user identity)', value: 1 },
                { title: 'Client credentials (client identity)', value: 2 }
              ]
            )
            if (choice !== 1 && choice !== 2)
              throw new Error('Grant choice cancelled.')
            grant = choice === 1 ? 'authorization_code' : 'client_credentials'
          }
        }
        process.logger?.info(
          `Selected Viya OAuth grant: ${grant} (${grant === 'client_credentials' ? 'client identity' : 'user identity'}). Permissions, ownership and compute runtime identity may differ.`
        )
        if (grant === 'authorization_code' && !process.stdin.isTTY)
          throw new Error(
            'Authorization code authentication requires an interactive TTY.'
          )
        const tokens =
          grant === 'client_credentials'
            ? {
                ...(await getClientCredentialsToken(
                  requestTarget,
                  client,
                  secret
                )),
                refresh_token: ''
              }
            : await getTokens(requestTarget, client, secret)
        const { access_token, refresh_token } = tokens

        if (targetScope === TargetScope.Local) {
          await createEnvFileForViya(
            target.name,
            client,
            secret,
            access_token,
            refresh_token,
            grant === 'client_credentials' ? grant : undefined
          )
        } else {
          target = new Target({
            ...target.toJson(false),
            authConfig: {
              client,
              secret,
              access_token,
              ...(refresh_token ? { refresh_token } : {}),
              ...(grant === 'client_credentials' ? { grantType: grant } : {})
            }
          })
        }
      }

      break
    case ServerType.Sas9:
      {
        const { userName, password } = await getCredentialsInputSas9(
          target,
          targetScope
        )

        if (targetScope === TargetScope.Local) {
          await createEnvFileForSas9(target.name, userName, password)
        } else {
          target = new Target({
            ...target.toJson(false),
            authConfigSas9: { userName, password }
          })
        }
      }
      break
    case ServerType.Sasjs:
      {
        if (!(await isSasJsServerInServerMode(requestTarget))) {
          process.logger.info(
            'No need to authenticate against the sasjs server running in desktop mode.'
          )
          return target
        }

        const { client } = await getCredentialsInputSasjs(target)

        const { access_token, refresh_token } = await getTokens(
          requestTarget,
          client,
          ''
        )

        if (targetScope === TargetScope.Local) {
          await createEnvFileForSasjs(
            target.name,
            client,
            access_token,
            refresh_token
          )
        } else {
          target = new Target({
            ...target.toJson(false),
            authConfig: { client, secret: '', access_token, refresh_token }
          })
        }
      }
      break
    default:
      throw new Error(
        'Target contains invalid serverType. Possible types could be SASVIYA, SAS9 and SASJS'
      )
  }

  const filePath = await saveConfig(targetScope, target, false, false)
  process.logger?.info(`Target configuration has been saved to ${filePath} .`)

  return target
}

export const validateTargetName = (targetName: string): string => {
  // if targetName contain falsy Value just return that value
  if (!targetName) return targetName

  targetName = targetName.trim()
  if (targetName.includes(' '))
    throw new Error(
      'Target names cannot include spaces. Please try again with a valid target name.'
    )

  if (!/^[a-zA-Z0-9][a-zA-Z0-9\-]+$/i.test(targetName))
    throw Error(
      'Target names can only contain alphanumeric characters. Please try again with a valid target name.'
    )

  return targetName
}
export const getTokens = async (
  target: Target,
  client: string,
  secret: string
) => {
  const adapter = getSASjs(target)
  const { access_token, refresh_token } = await getNewAccessToken(
    adapter,
    client,
    secret,
    target
  ).catch((err) => {
    throw err
  })

  return { access_token, refresh_token }
}

export const createEnvFileForViya = async (
  targetName: string,
  client: string,
  secret: string,
  accessToken: string,
  refreshToken: string,
  grantType?: 'client_credentials'
): Promise<void> => {
  const envFileContent = `CLIENT=${dotenvValue(client)}\nSECRET=${dotenvValue(secret)}\n${grantType ? `GRANT_TYPE=${grantType}\n` : ''}ACCESS_TOKEN=${dotenvValue(accessToken)}\n${refreshToken ? `REFRESH_TOKEN=${dotenvValue(refreshToken)}\n` : ''}`
  const envFilePath = path.join(process.projectDir, `.env.${targetName}`)

  await writeSecretFile(envFilePath, envFileContent)

  process.logger?.success(`Environment file saved at ${envFilePath}`)
}

export const createEnvFileForSas9 = async (
  targetName: string,
  userName: string,
  password: string
): Promise<void> => {
  const envFileContent = `SAS_USERNAME=${userName}\nSAS_PASSWORD=${password}\n`
  const envFilePath = path.join(process.projectDir, `.env.${targetName}`)

  await writeSecretFile(envFilePath, envFileContent)

  process.logger?.success(`Environment file saved at ${envFilePath}`)
}

export const createEnvFileForSasjs = async (
  targetName: string,
  client: string,
  accessToken: string,
  refreshToken: string
): Promise<void> => {
  const envFileContent = `CLIENT=${client}\nACCESS_TOKEN=${accessToken}\nREFRESH_TOKEN=${refreshToken}\n`
  const envFilePath = path.join(process.projectDir, `.env.${targetName}`)

  await writeSecretFile(envFilePath, envFileContent)

  process.logger?.success(`Environment file saved at ${envFilePath}`)
}
