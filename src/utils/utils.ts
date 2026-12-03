import { cp, exec, ls, rm, ShellResult, which } from './shell'
import { PowerShell } from 'node-powershell'
import fs from 'fs'
import os from 'os'
import path from 'path'
import ora from 'ora'
import axios from 'axios'
import {
  fileExists,
  folderExists,
  createFile,
  deleteFile,
  readFile,
  copy,
  Target,
  isWindows,
  isLinux,
  MacroVars
} from '@sasjs/utils'
import SASjs from '@sasjs/adapter/node'
import { withoutTrailingSlash } from './url'
import { displayError } from './displayResult'
import { loadDotenv } from './envProvenance'
import { extractZip } from './zip'
import { LogJson } from '../types'
import { getSASjs } from './config'

export async function inExistingProject(folderPath: string) {
  const packageJsonExists = await fileExists(
    path.join(process.projectDir, folderPath, 'package.json')
  )

  return packageJsonExists
}

export function diff(a: any[], b: any[]) {
  const notInA = a.filter((item) =>
    typeof item === 'object'
      ? !JSON.stringify(b).includes(JSON.stringify(item))
      : !b.includes(item)
  )
  const notInB = b.filter((item) =>
    typeof item === 'object'
      ? !JSON.stringify(a).includes(JSON.stringify(item))
      : !a.includes(item)
  )

  return [...notInA, ...notInB]
}

/**
 * The seed apps `sasjs create` downloads, by template name.
 *
 * One map for the commands that fetch them and the specs that compare their
 * output, so a template added here is covered by both rather than downloaded
 * by one and unknown to the other.
 */
export const seedAppUrls: Record<string, string> = {
  angular: 'https://github.com/sasjs/angular-seed-app',
  minimal: 'https://github.com/sasjs/minimal-seed-app',
  react: 'https://github.com/sasjs/react-seed-app'
}

export async function createReactApp(folderPath: string): Promise<void> {
  return new Promise(async (resolve, reject) => {
    await createApp(
      folderPath,
      seedAppUrls.react,
      'https://github.com/sasjs/docs',
      (err: string) => {
        return reject(new Error(err))
      }
    )

    return resolve()
  })
}

export async function createAngularApp(folderPath: string): Promise<void> {
  return new Promise(async (resolve, reject) => {
    await createApp(
      folderPath,
      seedAppUrls.angular,
      'https://github.com/sasjs/docs',
      (err: string) => {
        return reject(new Error(err))
      }
    )
    return resolve()
  })
}

export async function createMinimalApp(folderPath: string): Promise<void> {
  return new Promise(async (resolve, reject) => {
    await createApp(
      folderPath,
      seedAppUrls.minimal,
      'https://github.com/sasjs/docs',
      (err: string) => {
        return reject(new Error(err))
      }
    )
    return resolve()
  })
}

export async function createTemplateApp(folderPath: string, template: string) {
  return new Promise<void>(async (resolve, reject) => {
    // This is only a repo-existence probe - its content is never read, only
    // stderr/code are checked - so the downloaded file is discarded immediately.
    // It goes in its own directory rather than the working directory, which two
    // runs in one process share.
    const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasjs-probe-'))
    const probeFile = path.join(probeDir, 'response.txt')
    const { stderr, code } = downloadFile(
      `https://username:password@github.com/sasjs/template_${template}`,
      probeFile
    )

    await deleteFile(probeFile).catch(() => {})
    rm([probeDir], true)

    if (stderr.includes('404: Not Found') || code) {
      return reject(new Error(`Template "${template}" is not a SASjs template`))
    }

    await createApp(
      folderPath,
      `https://github.com/sasjs/template_${template}`,
      'https://github.com/sasjs/docs',
      (err: string) => {
        return reject(new Error(err))
      }
    )

    return resolve()
  })
}

/**
 * This function will first download / unzip the target app from repoUrl, then download / unzip the sasjs/docs repo into a subdirectory named 'docs'.
 * Finally, if installDependencies is true, the npm install command will be executed.
 * @param folderPath full path of the directory where desired seed app will be created
 * @param repoUrl sasjs/{seed-app} repo url
 * @param docsUrl sasjs/docs repo url
 * @params installDependencies whether or not to do `npm install`
 */
async function createApp(
  folderPath: string,
  repoUrl: string,
  docsUrl: string,
  errorCallback: (err: string) => void,
  installDependencies = true
) {
  //In past we used GIT to clone the repos. But many users potentially won't have GIT installed.
  //So we will use shell tools to set up the apps.
  let zipName = 'main.zip'
  const zipPath = `/archive/refs/heads/`
  const fullZipPath = `${zipPath}${zipName}`
  const spinner = ora(`Creating SASjs project in ${folderPath}.`)
  spinner.start()

  // Each run unpacks into its own directory. The download and the extraction
  // used to happen in the process working directory, which two runs in one
  // process share - two specs creating an app at once would overwrite each
  // other's archive mid-extract and the loser reported an invalid zip.
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'sasjs-create-'))

  //Get repo zip, assuming main branch is called `main`
  const { stderr, code } = downloadFile(
    `${repoUrl}${fullZipPath}`,
    path.join(workspace, zipName)
  )

  // If doesn't exist, we try again, but with master.zip for the zip name.
  // Since that's the name generated from branch name.
  if (stderr.includes('404: Not Found') || code) {
    zipName = 'master.zip'

    const { stderr, code } = downloadFile(
      `${repoUrl}${zipPath}${zipName}`,
      path.join(workspace, zipName)
    )

    if (stderr.includes('404: Not Found') || code) {
      spinner.stop()
      rm([workspace], true)

      errorCallback(
        `Could not download ${repoUrl}${zipPath}main.zip or master.zip - is ${repoUrl} a SASjs repository?`
      )

      return
    }
  }

  const zipWithoutExtension = zipName.replace('.zip', '')

  // Everything from here can fail - a download that was not a zip, an unzip
  // that produced nothing - and this body runs inside an async Promise
  // executor, where a throw does not reach the caller's reject. Each failure is
  // routed to errorCallback instead, which is what settles the promise.
  try {
    await extractZip(path.join(workspace, zipName), workspace, true)

    const extractedFolder = ls(
      path.join(workspace, `*${zipWithoutExtension}`)
    )[0]

    if (!extractedFolder) {
      spinner.stop()

      return errorCallback(
        `Could not find the unzipped ${zipWithoutExtension} folder.`
      )
    }

    await cp(`${extractedFolder}/.`, folderPath)

    await loadDocsSubmodule(docsUrl, folderPath, workspace, fullZipPath)
    rm([path.join(folderPath, '.gitmodules')])
  } catch (err: any) {
    spinner.stop()

    return errorCallback(err?.message ?? String(err))
  } finally {
    rm([workspace], true)
  }

  spinner.stop()

  if (installDependencies) {
    spinner.text = 'Installing dependencies...'
    spinner.start()

    exec(`cd "${folderPath}" && npm install`, {
      silent: true
    })

    spinner.stop()
  }
}

/**
 * It will download and unzip `sasjs/docs` into newly created folder into `docs` subfolder
 * @param docsUrl sasjs/docs repo url
 * @param folderPath full path to the newly created folder that contains the seed app
 * @param workspace directory this run unpacks into
 * @param zipPath fixed path of where github puts zip for repo download
 */
const loadDocsSubmodule = async (
  docsUrl: string,
  folderPath: string,
  workspace: string,
  zipPath: string
) => {
  let docsFolderPath = `${folderPath}/public/docs` // We first look if docs submodule is inside `public` folder. (react-seed-app for example)

  if (!(await fileExists(docsFolderPath))) docsFolderPath = `${folderPath}/docs` // If not, we load submodule in root

  // The docs unpack into their own directory. The seed app's folder is still in
  // the workspace and its name ends in `-main` too, so one shared directory
  // would make the match below ambiguous.
  const docsWorkspace = path.join(workspace, 'docs')
  fs.mkdirSync(docsWorkspace, { recursive: true })

  downloadFile(`${docsUrl}${zipPath}`, path.join(docsWorkspace, 'main.zip'))

  await extractZip(path.join(docsWorkspace, 'main.zip'), docsWorkspace, true)

  const docsFolder = ls(path.join(docsWorkspace, '*-main'))[0]

  if (!docsFolder) {
    throw new Error('Could not find the unzipped docs folder.')
  }

  await cp(`${docsFolder}/.`, docsFolderPath)
}

export function downloadFile(url: string, filename?: string): ShellResult {
  if (isLinux() && which('wget')) {
    // -O <filename> writes to the given name; without it, wget defaults to the
    // remote URL's basename, which silently ignores the caller's `filename` and
    // can leave an unexpectedly-named file behind (e.g. a repo-existence probe
    // meant to be discarded as `response.txt` instead landing as the repo name).
    return exec(`wget ${url}${filename ? ' -O ' + filename : ''}`, {
      silent: true
    })
  } else if (isWindows()) {
    // First We set TLS12 & then we invoke request to download file.
    return exec(
      `powershell.exe "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest ${url} ${
        filename ? '-O ' + filename : ''
      }"`,
      { silent: true }
    )
  } else {
    // curl, on macOS and on Linux hosts without wget. -o <filename> writes to
    // the given name; -O instead saves under the remote URL's basename, ignoring
    // `filename` - see the wget note above for the same issue.
    return exec(`curl ${url} -L -f${filename ? ' -o ' + filename : ' -O'}`, {
      silent: true
    })
  }
}

export async function setupNpmProject(folderName: string): Promise<void> {
  const folderPath = path.join(process.projectDir, folderName)
  return new Promise(async (resolve, _) => {
    const isExistingProject = await inExistingProject(folderName)
    if (!isExistingProject) {
      process.logger?.info(`Initialising NPM project in ${folderPath}`)
      exec(`cd "${folderPath}" && npm init --yes`, {
        silent: true
      })
    } else {
      process.logger?.success('Existing NPM project detected.')
    }
    process.logger?.info('Installing @sasjs/core')
    exec(`cd "${folderPath}" && npm i @sasjs/core --save`, {
      silent: true
    })
    return resolve()
  })
}

export async function setupGitIgnore(folderName: string): Promise<void> {
  const gitIgnoreFilePath = path.join(
    process.projectDir,
    folderName,
    '.gitignore'
  )
  const gitIgnoreExists = await fileExists(gitIgnoreFilePath)

  if (gitIgnoreExists) {
    const gitIgnoreContent = await readFile(gitIgnoreFilePath)
    let newgitIgnoreContent = gitIgnoreContent

    const regExpSasjsBuild = new RegExp(`^sasjsbuild`, 'gm')
    const regExpSasjsResults = new RegExp(`^sasjsresults`, 'gm')
    const regExpNodeModules = new RegExp(`^node_modules`, 'gm')
    const regExpEnv = new RegExp(`^\.env\*`, 'gm')

    if (newgitIgnoreContent) {
      if (!regExpSasjsBuild.test(newgitIgnoreContent)) {
        newgitIgnoreContent += '\nsasjsbuild'
      }

      if (!regExpSasjsResults.test(newgitIgnoreContent)) {
        newgitIgnoreContent += '\nsasjsresults'
      }

      if (!regExpNodeModules.test(newgitIgnoreContent)) {
        newgitIgnoreContent += '\nnode_modules'
      }

      if (!regExpEnv.test(newgitIgnoreContent)) {
        newgitIgnoreContent += '\n.env*'
      }
    } else {
      newgitIgnoreContent = 'node_modules\nsasjsbuild\nsasjsresults\n.env*\n'
    }

    if (gitIgnoreContent !== newgitIgnoreContent) {
      await createFile(gitIgnoreFilePath, newgitIgnoreContent)
      process.logger?.success('Existing .gitignore has been updated.')
    }
  } else {
    await createFile(
      gitIgnoreFilePath,
      'node_modules\nsasjsbuild\nsasjsresults\n.env*\n'
    )

    process.logger?.success('.gitignore file has been created.')
  }
}

export async function setupDoxygen(folderPath: string): Promise<void> {
  const doxyFilesPath = '../doxy'
  const doxyFolderPathSource = path.join(__dirname, doxyFilesPath)
  const doxyFolderPath = path.join(
    process.projectDir,
    folderPath,
    'sasjs',
    'doxy'
  )
  await copy(doxyFolderPathSource, doxyFolderPath)
}

export function getUniqServicesObj(services: string[]) {
  let returnObj: any = {}
  if (!services) return returnObj
  services.forEach((service) => {
    const serviceName = service.split('/').pop()
    if (returnObj[serviceName!]) return
    returnObj[serviceName!] = service
  })
  return returnObj
}

export async function executeShellScript(
  filePath: string,
  logFilePath: string
) {
  return new Promise(async (resolve, reject) => {
    const shellCommand = isWindows() ? `${filePath}` : `bash ${filePath}`
    const result = exec(shellCommand, { silent: true })

    if (result.code) {
      process.logger?.error(`Error: ${result.stderr}`)
      reject(result.code)
      throw new Error('Error executing shell script: Code ' + result.code)
    } else {
      if (logFilePath) {
        await createFile(logFilePath, result.stdout)
      }
      resolve(result.stdout)
    }
  })
}

export async function executePowerShellScript(
  filePath: string,
  logFilePath: string
) {
  const ps = new PowerShell({
    executableOptions: {
      '-ExecutionPolicy': 'Bypass',
      '-NoProfile': true
    }
  })

  const scriptCommand = PowerShell.command`. ${filePath}`
  await ps
    .invoke(scriptCommand)
    .then(async (result) => {
      if (result.hadErrors) {
        process.logger?.error(`Error: ${result.stderr}`)
        throw new Error('Error executing shell script:' + result.stderr)
      }

      if (logFilePath) {
        // removed some junk characters. https://github.com/rannn505/child-shell/issues/147#issuecomment-1113799669
        const content = result.stdout
          ?.toString()
          .replace(/\u001b\[\?1h\u001b\[\?1l/g, '')

        await createFile(logFilePath, content ?? '')
      }
    })
    .catch((error) => {
      process.logger?.error(`Error: ${error}`)
      throw new Error('Error executing shell script: ' + error)
    })
    .finally(async () => {
      await ps.dispose()
    })
}

/**
 * Extracts plain text job log from fetched json log
 * @param {object} logJson
 */
export function parseLogLines(logJson: LogJson) {
  let logLines = ''

  for (let item of logJson.items) {
    logLines += `${item.line}\n`
  }

  return logLines
}

/**
 * Converts MacroVars JSON from command source param to sas statements
 * The JSON must have the following structure:
 *     {"macroVars": {"var1": "val1", "var2": "val2"}}
 *
 * @param {object} json
 */
export function convertToSASStatements(json: MacroVars): string {
  let sasStatements: string = ''

  for (let macroVar of Object.keys(json.macroVars)) {
    const key = macroVar
    const value = json.macroVars[macroVar]

    const line = `%let ${key}=${value};\n`
    sasStatements += line
  }

  return sasStatements
}

export const arrToObj = (arr: any[]): any =>
  arr.reduce((o, key) => ({ ...o, [key]: key }), {})

export const millisecondsToDdHhMmSs = (milliseconds: number): string => {
  if (typeof milliseconds !== 'number') throw 'Not supported attribute type.'

  milliseconds = Math.abs(milliseconds)

  const days = Math.floor(milliseconds / 1000 / 60 / 60 / 24)
  const hours = Math.floor(milliseconds / 1000 / 60 / 60) % 24
  const minutes = Math.floor(milliseconds / 1000 / 60) % 60
  const seconds = Math.floor(milliseconds / 1000) % 60

  return `${days} day(s); ${hours} hour(s); ${minutes} minute(s); ${seconds} second(s)`
}

export function getAdapterInstance(target: Target): SASjs {
  if (!target) {
    throw new Error('Unable to create SASjs adapter instance: Invalid target.')
  }

  if (!target.serverUrl) {
    throw new Error(
      `Unable to create SASjs adapter instance: Target ${target.name} is missing a \`serverUrl\`.`
    )
  }

  if (!target.serverType) {
    throw new Error(
      `Unable to create SASjs adapter instance: Target ${target.name} is missing a \`serverType\`.`
    )
  }

  const sasjs = getSASjs(target)

  return sasjs
}

export function displaySasjsRunnerError(username: string) {
  const sasjsRunnerCode = `
filename mc url "https://raw.githubusercontent.com/sasjs/core/main/all.sas";
%inc mc;
filename ft15f001 temp;
parmcards4;
%macro sasjs_runner();
%if %symexist(_webin_fileref) %then %do;
%inc &_webin_fileref;
%end;
%mend sasjs_runner;
%sasjs_runner()
;;;;
%mm_createwebservice(path=/User Folders/&_metauser/My Folder/sasjs,name=runner)
`

  const message = `The SASjs runner was not found in your user folder at /User Folders/&_metauser/My Folder/sasjs/runner.`
  displayError(message, 'An error occurred while executing the request.')
  process.logger?.info(
    `Please deploy the SASjs runner by running the code below and try again:\n${sasjsRunnerCode}`
  )
}

export const loadEnvVariables = async (fileName: string) => {
  const envFileExistsInCurrentPath = await fileExists(
    path.join(process.cwd(), fileName)
  )
  const envFileExistsInParentPath = await fileExists(
    path.join(process.cwd(), '..', fileName)
  )
  const envFilePath = envFileExistsInCurrentPath
    ? path.join(process.cwd(), fileName)
    : envFileExistsInParentPath
      ? path.join(process.cwd(), '..', fileName)
      : null
  if (envFilePath) {
    loadDotenv(envFilePath)
  }
}

export function prefixAppLoc(appLoc = '', path = '') {
  if (!path) return null

  if (!/^\//.test(appLoc)) appLoc = '/' + appLoc

  if (Array.isArray(path)) path = path.join(' ')

  return path
    .split(' ')
    .map((p) => (/^\//.test(p) ? p : `${appLoc}/${p}`))
    .join(' ')
}

export const terminateProcess = (status: number) => {
  process.logger?.info(
    `Process will be terminated with the status code ${status}.`
  )

  process.exit(status)
}

/**
 * This function checks whether the current directory, or any of the parent
 * directories, are part of a SASjs project.  This is done by testing for
 * the existence of a ./sasjs/sasjsconfig.json file.
 *
 * @returns boolean
 */
export const isSASjsProject = async () => {
  let i = 1
  let currentLocation = process.projectDir

  const maxLevels = currentLocation.split(path.sep).length

  while (i <= maxLevels) {
    if (
      (await folderExists(path.join(currentLocation, 'sasjs'))) &&
      (await fileExists(
        path.join(currentLocation, 'sasjs', 'sasjsconfig.json')
      ))
    ) {
      return true
    } else {
      currentLocation = path.join(currentLocation, '..')
      i++
    }
  }
  return false
}

/**
 * Locates an installed npm module and returns its root folder.
 *
 * Without `fromDir`, `require.resolve` searches relative to *this file's own*
 * location on disk - i.e. wherever @sasjs/cli itself is installed - not the
 * user's project. That's fine for CLI-internal dependencies, but wrong for
 * anything the user is expected to manage in their own project's
 * node_modules (e.g. @sasjs/core): since @sasjs/cli also depends on that
 * same package, default resolution finds the CLI's own bundled copy first
 * and never reaches the project's. Passing `fromDir` anchors the search at
 * that directory instead (Node's `paths` option replaces, rather than
 * extends, the default resolution paths), so callers that need
 * project-first resolution should pass `process.projectDir` and fall back to
 * an unscoped call if that returns nothing.
 * @param {string} module - the name of the npm module to locate.
 * @param {string} fromDir - optional directory to resolve `module` from,
 * instead of this file's own location.
 */
export const getNodeModulePath = async (
  module: string,
  fromDir?: string
): Promise<string> => {
  // Look for ${module}/package.json, then return only the path
  try {
    const nodePackagePath = path.dirname(
      require.resolve(
        path.join(module, 'package.json'),
        fromDir ? { paths: [fromDir] } : undefined
      )
    )

    if (nodePackagePath) return nodePackagePath
  } catch (e: any) {
    if (e.code !== 'MODULE_NOT_FOUND') throw e
  }

  // Return default value
  return ''
}

export const isSasJsServerInServerMode = async (target: Target) => {
  // the probe is an address composed from the target's own field, so it takes
  // the same join as the printed ones: a `https://host/` config would otherwise
  // request `https://host//SASjsApi/info`
  const infoUrl = `${withoutTrailingSlash(target.serverUrl)}/SASjsApi/info`

  try {
    const res = await axios.get(infoUrl)

    return res.data.mode === 'server'
  } catch (error) {
    const message = `An error occurred while fetching server info from ${infoUrl}`

    displayError(error, message)

    throw new Error(message)
  }
}
