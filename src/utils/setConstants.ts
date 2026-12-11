import path from 'path'
import { readFile, realpath } from 'fs/promises'
import { getNodeModulePath } from './utils'
import { Configuration, getAbsolutePath, Target } from '@sasjs/utils'

export const contextName = 'sasjs cli compute context'

// Dedupe identical warnings within a process, not across separate CLI runs.
const warnedFallbacks = new Set<string>()

/** Warn only at compile/build boundaries, not for unrelated target commands. */
export const warnCoreFallback = async () => {
  const constants = process.sasjsConstants
  const logger = process.logger
  if (!constants?.macroCoreIsFallback || !constants.macroCorePath || !logger)
    return
  const { macroCorePath } = constants
  const projectDir = process.projectDir
  let version = 'unknown'
  let physicalPath = macroCorePath
  try {
    physicalPath = await realpath(macroCorePath)
  } catch (_) {
    // Keep the selected path if the folder cannot be resolved.
  }
  try {
    const metadata = JSON.parse(
      await readFile(path.join(macroCorePath, 'package.json'), 'utf8')
    )
    if (typeof metadata.version === 'string') version = metadata.version
  } catch (_) {
    // The resolved folder may have disappeared; still identify the fallback.
  }
  const identity = JSON.stringify([
    projectDir,
    macroCorePath,
    physicalPath,
    version
  ])
  if (warnedFallbacks.has(identity)) return
  logger.warn(
    `No project @sasjs/core found. Using CLI fallback ${macroCorePath} (version ${version}). Run npm install @sasjs/core to use a project dependency.`
  )
  warnedFallbacks.add(identity)
}

export const setConstants = async (
  isLocal: boolean = true,
  target?: Target,
  configuration?: Configuration
) => {
  const buildOutputFolder =
    target?.sasjsBuildFolder ||
    configuration?.sasjsBuildFolder ||
    (isLocal ? 'sasjsbuild' : '.sasjs/sasjsbuild')

  const buildResultsFolder =
    target?.sasjsResultsFolder ||
    configuration?.sasjsResultsFolder ||
    (isLocal ? 'sasjsresults' : '.sasjs/sasjsresults')

  const homeDir = require('os').homedir()

  // The folder a config's relative paths resolve from, which is the folder the
  // `sasjs/sasjsconfig.json` sits under: the project directory for a local
  // config, and the home directory for the global `~/.sasjsrc`. Outside a
  // project `process.projectDir` is empty, and resolving from an empty path
  // falls back to the process cwd - so `sasjs/build/serviceinit.sas` was read
  // from wherever the CLI was invoked rather than from home, and a
  // `sasjs run --compile` outside a project failed on a file that exists.
  const sourceRoot =
    isLocal && process.projectDir ? process.projectDir : homeDir

  const buildSourceFolder = path.join(sourceRoot)

  const buildSourceDbFolder = path.join(sourceRoot, 'sasjs', 'db')

  const buildDestinationFolder = getAbsolutePath(buildOutputFolder, sourceRoot)

  const buildDestinationServicesFolder = path.join(
    buildDestinationFolder,
    'services'
  )

  const buildDestinationTestFolder = path.join(buildDestinationFolder, 'tests')
  const buildDestinationJobsFolder = path.join(buildDestinationFolder, 'jobs')
  const buildDestinationDbFolder = path.join(buildDestinationFolder, 'db')
  const buildDestinationDocsFolder = path.join(buildDestinationFolder, 'docs')
  // Resolution order for the @sasjs/core macros used by 'sasjs compile' etc:
  //   1. the `macroCorePath` environment variable, if set - an explicit
  //      override, e.g. for developing against a local @sasjs/core checkout.
  //   2. @sasjs/core installed in the user's own project (process.projectDir).
  //   3. @sasjs/cli's own @sasjs/core dependency, as a fallback for projects
  //      that haven't installed @sasjs/core themselves.
  let macroCorePath = (process.env.macroCorePath as string) ?? ''

  if (macroCorePath === '') {
    macroCorePath = await getNodeModulePath('@sasjs/core', process.projectDir)
  }

  let macroCoreIsFallback = false
  if (macroCorePath === '') {
    macroCorePath = await getNodeModulePath('@sasjs/core')
    macroCoreIsFallback = !!macroCorePath && isLocal
  }

  // Through `sourceRoot` like the folders above: the same case applies, a local
  // config with no `process.projectDir` resolving a relative results folder
  // against the process cwd instead of the folder the config sits under.
  const buildDestinationResultsFolder = getAbsolutePath(
    buildResultsFolder,
    sourceRoot
  )
  const buildDestinationResultsLogsFolder = path.join(
    buildDestinationResultsFolder,
    'logs'
  )
  const sas9CredentialsError =
    'The following attributes were not found:' +
    '\n* SAS_USERNAME' +
    '\n* SAS_PASSWORD' +
    '\nPlease run "sasjs auth" for your specified target to apply the correct credentials.'

  const invalidSasError =
    'Url specified does not contain a valid sas program. Please provide valid url.'

  const sas9GUID = 'pZKd6F95jECvRQlN0LCfdA=='

  process.sasjsConstants = {
    buildSourceFolder,
    buildSourceDbFolder,
    buildDestinationFolder,
    buildDestinationServicesFolder,
    buildDestinationJobsFolder,
    buildDestinationDbFolder,
    buildDestinationDocsFolder,
    buildDestinationResultsFolder,
    buildDestinationResultsLogsFolder,
    buildDestinationTestFolder,
    macroCorePath,
    macroCoreIsFallback,
    contextName,
    sas9CredentialsError,
    invalidSasError,
    sas9GUID
  }
}
