import {
  getString,
  getConfirmation,
  getChoice,
  getUrl
} from '@sasjs/utils/input'
import { Target, TargetJson, ServerType } from '@sasjs/utils/types'
import { encodeToBase64, readFile } from '@sasjs/utils'
import path from 'path'
import dotenv from 'dotenv'
import { getInputCredentialSources } from '../../../utils/loadEnvVariables'
import { TargetScope } from '../../../types/targetScope'
import { CommonFields } from '../../../types/commonFields'
import {
  findTargetInConfiguration,
  getSASjs,
  targetWithInsecureHttps
} from '../../../utils'

export async function getCommonFields(): Promise<CommonFields> {
  const scope = await getAndValidateScope()
  const serverType = await getAndValidateServerType()
  const name = await getAndValidateTargetName(serverType)
  const { targetJson: existingTarget, retry } =
    await getAndValidateUpdateExisting(scope, name)

  if (retry) return await getCommonFields()

  if (existingTarget) {
    process.logger?.info(`Updating current target '${name}'`)
  }

  const appLoc = await getAndValidateAppLoc(name, existingTarget)

  const serverUrl = await getAndValidateServerUrl(existingTarget)

  return {
    scope,
    serverType,
    name,
    appLoc,
    serverUrl,
    existingTarget
  }
}

async function getAndValidateScope(): Promise<TargetScope> {
  const errorMessage = 'Target scope must be either 1 or 2.'
  const scope = await getChoice(
    'Please pick a scope for the new target: ',
    'Please choose either option 1 or 2.',
    [
      { title: '1. Local project config file', value: 1 },
      { title: '2. Global config file', value: 2 }
    ]
  ).catch(() => {
    throw new Error(errorMessage)
  })

  if (!scope) {
    throw new Error(errorMessage)
  }

  return scope === 1 ? TargetScope.Local : TargetScope.Global
}

async function getAndValidateServerType(): Promise<ServerType> {
  const serverType = await getChoice(
    'Please pick a server type: ',
    'Please choose either option 1 or 2.',
    [
      { title: '1. SAS Viya', value: 1 },
      { title: '2. SAS 9', value: 2 },
      { title: '3. SAS JS', value: 3 }
    ]
  )

  switch (serverType) {
    case 1:
      return ServerType.SasViya
    case 2:
      return ServerType.Sas9
    default:
      return ServerType.Sasjs
  }
}

export async function getAndValidateServerUrl(target?: TargetJson) {
  const serverUrl = await getUrl(
    'Please enter a target server URL (including port, if relevant): ',
    'Server URL is required.',
    target?.serverUrl
  )

  return serverUrl.replace(/\/$/, '')
}

async function getAndValidateTargetName(
  serverType: ServerType
): Promise<string> {
  const validator = async (value: string) => {
    if (!value) {
      return 'Target name is required.'
    }

    if (value.trim().includes(' ')) {
      return 'Target names cannot include spaces. Please try again with a valid target name.'
    }

    if (!/^[a-z0-9]+$/i.test(value))
      return 'Target names can only contain alphanumeric characters. Please try again with a valid target name.'

    return true
  }

  const defaultName =
    serverType === ServerType.SasViya
      ? 'viya'
      : serverType === ServerType.Sas9
        ? 'sas9'
        : 'server'

  const targetName = await getString(
    'Please enter a target name: ',
    validator,
    defaultName
  )

  return targetName
}

async function getAndValidateUpdateExisting(
  targetScope: TargetScope,
  targetName: string
): Promise<{ targetJson?: TargetJson; retry: boolean }> {
  const targetJson = await findTargetInConfiguration(targetName, targetScope)
    .then((res) => res.target.toJson(false))
    .catch((_) => undefined)

  if (targetJson) {
    process.logger?.info(`Found target with same name: '${targetName}'`)
    const errorMessage = 'Target update choice must be either 1 or 2.'
    const choice = await getChoice(
      'Please pick an option for the current target: ',
      'Please choose either option 1 or 2.',
      [
        { title: '1. Update this target', value: 1 },
        { title: '2. Go back and create a new target', value: 2 }
      ]
    ).catch(() => {
      throw new Error(errorMessage)
    })

    if (!choice) {
      throw new Error(errorMessage)
    }

    return { targetJson, retry: choice === 2 }
  }

  return { targetJson, retry: false }
}

export async function getAndValidateSas9Fields(
  target: Target,
  scope: TargetScope
) {
  const serverName = await getString(
    'Please enter a server name (default is SASApp): ',
    (v) => !!v || 'Server name is required.',
    'SASApp'
  )

  const repositoryName = await getString(
    'Please enter a repository name (default is Foundation): ',
    (v) => !!v || 'Repository name is required.',
    'Foundation'
  )
  const { userName, password } = await getCredentialsInputSas9(target, scope)
  return { serverName, repositoryName, userName, password }
}

export const shouldAuthenticate = async () =>
  getConfirmation('Would you like to authenticate against this target?', true)

export async function getAndValidateSasViyaFields(
  target: Target,
  scope: TargetScope,
  serverUrl: string,
  insecure: boolean,
  authenticateCallback: (
    target: Target,
    insecure: boolean,
    targetScope: TargetScope
  ) => Promise<Target>
): Promise<{
  contextName: string
  target: Target
}> {
  let contextName = 'SAS Job Execution compute context'

  if (await shouldAuthenticate()) {
    target = await authenticateCallback(target, insecure, scope)

    const contexts = await getComputeContexts(target, scope, insecure)

    const contextNumberErrorMessage = `Context number must be between 1 and ${contexts.length}`
    const contextNumber = await getChoice(
      'Please pick your SAS Viya execution context: ',
      contextNumberErrorMessage,
      contexts.map((c: any, i) => ({ title: c.name, value: i }))
    )

    contextName = contexts[contextNumber].name

    return { contextName, target }
  }

  return {
    contextName,
    target
  }
}
export async function getAndValidateSasjsFields(
  target: Target,
  scope: TargetScope,
  insecure: boolean,
  authenticateCallback: (
    target: Target,
    insecure: boolean,
    targetScope: TargetScope
  ) => Promise<Target>
): Promise<{
  target: Target
}> {
  if (await shouldAuthenticate())
    target = await authenticateCallback(target, insecure, scope)

  return { target }
}

/**
 * Lists the compute contexts a target can execute in.
 *
 * `insecure` is the user's `--insecure` choice, and it is carried by the
 * request only: the target that is saved afterwards is the one passed in.
 */
export async function getComputeContexts(
  target: Target,
  scope: TargetScope,
  insecure: boolean
): Promise<any[]> {
  const sasjs = getSASjs(targetWithInsecureHttps(target, insecure))

  if (scope === TargetScope.Local) {
    const content = await readFile(
      path.join(process.projectDir, `.env.${target.name}`)
    )
    const token = dotenv.parse(content).ACCESS_TOKEN
    if (!token)
      throw new Error(`No access token available for target ${target.name}.`)
    return sasjs.getComputeContexts(token)
  }

  if (!target.authConfig || !target.authConfig.access_token) {
    throw new Error(
      `No access token available for target ${target.name}. Please run \`sasjs add cred -t ${target.name}\` to authenticate.`
    )
  }

  return sasjs.getComputeContexts(target.authConfig.access_token)
}

async function getAndValidateAppLoc(
  targetName: string,
  target?: TargetJson
): Promise<string> {
  const errorMessage = 'App location is required.'

  const appLoc = await getString(
    'Please provide an app location: ',
    (v: string) => !!v || errorMessage,
    target?.appLoc ?? `/Public/app/${targetName}`
  )

  return appLoc
}

export const getCredentialsInputForViya = async (
  targetName: string,
  nonInteractiveClientGrant = false,
  target?: Target,
  scope?: TargetScope
) => {
  if (nonInteractiveClientGrant && !process.stdin.isTTY) {
    const { shell, project } = getInputCredentialSources()
    const targetContent = await readFile(
      path.join(process.projectDir, `.env.${targetName}`)
    ).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return undefined
      throw err
    })
    const targetFile = targetContent ? dotenv.parse(targetContent) : {}
    const configured = target?.authConfig
    const pair = [
      { client: shell.CLIENT, secret: shell.SECRET },
      { client: project?.CLIENT, secret: project?.SECRET },
      ...(scope === TargetScope.Global
        ? [{ client: configured?.client, secret: configured?.secret }]
        : []),
      { client: targetFile.CLIENT, secret: targetFile.SECRET }
    ].find(({ client, secret }) => client || secret)
    if (
      !pair?.client ||
      !pair.secret ||
      ['null', 'undefined'].includes(pair.client) ||
      ['null', 'undefined'].includes(pair.secret)
    )
      throw new Error(
        'Set CLIENT and SECRET for non-interactive client credentials.'
      )
    return { client: pair.client, secret: pair.secret }
  }

  const defaultValues = getDefaultValues(targetName)

  const client = await getString(
    'Please enter your Client ID: ',
    (v) => !!v || 'Client ID is required.',
    defaultValues.client
  )
  const secret = await getString(
    'Please enter your Client Secret: ',
    (v) => !!v || 'Client Secret is required.',
    client === defaultValues.client ? defaultValues.secret : ''
  )

  return { client, secret }
}

export const getCredentialsInputSasjs = async (target: Target) => {
  const client = await getString(
    'Please enter your Client ID: ',
    (v) => !!v || 'Client ID is required.',
    getDefaultValues(target.name, ServerType.Sasjs).client
  )
  return { client }
}

export const getCredentialsInputSas9 = async (
  target: Target,
  scope: TargetScope
) => {
  const targetName = target.name
  let name = ''
  if (scope === TargetScope.Local) {
    const result = dotenv.config({
      path: path.join(process.projectDir, `.env.${targetName}`)
    })
    if (result.error) {
      process.logger.info(
        `A .env.${targetName} file does not exist. It will be created.`
      )
    } else {
      name = process.env.SAS_USERNAME as string
    }
  } else {
    name = target.authConfigSas9?.userName ?? ''
  }
  const userName = await getString(
    'Please enter your SAS username',
    (v) => !!v || 'username is required.',
    name
  )

  let password = await getString(
    'Please enter your SAS password',
    (v) => !!v || 'password is required.'
  )

  if (!/{sas00/i.test(password)) {
    process.logger?.warn(
      'Cleartext passwords pose a security risk.  Please consider SAS encoded passwords.  For this a server config change is required (AllowEncodedPassword).  More info here: https://support.sas.com/kb/36/831.html'
    )
  } else if (!/^({sas00)[3-9]/i.test(password)) {
    process.logger?.warn(
      'This password type can be easily decrypted.  Please consider {sas003} or above.'
    )
  }
  password = encodeToBase64(password)
  return { userName, password }
}

export const getDefaultValues = (targetName: string, serverType?: string) => {
  dotenv.config({ path: path.join(process.projectDir, `.env.${targetName}`) })

  let defaultClient =
    process.env.CLIENT === 'undefined' ||
    process.env.CLIENT === 'null' ||
    !process.env.CLIENT
      ? ''
      : process.env.CLIENT
  const defaultSecret =
    process.env.SECRET === 'undefined' ||
    process.env.SECRET === 'null' ||
    !process.env.SECRET
      ? ''
      : process.env.SECRET

  if (serverType === ServerType.Sasjs && defaultClient === '')
    defaultClient = 'clientID1'

  return { client: defaultClient, secret: defaultSecret }
}

export const getIsDefault = async () => {
  return await getConfirmation(
    'Would you like to set this as your default target?',
    false
  )
}
