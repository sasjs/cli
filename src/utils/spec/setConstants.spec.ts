import { Configuration } from '@sasjs/utils'
import path from 'path'
import { mkdtemp, mkdir, rm, symlink, unlink, writeFile } from 'fs/promises'
import os from 'os'
import * as configUtils from '../config'
import { setConstants, warnCoreFallback } from '../setConstants'
import * as fileModule from '@sasjs/utils/file'
import * as utils from '../utils'

describe('setConstants', () => {
  let config: Configuration
  const origProcessEnv = process.env

  beforeAll(async () => {
    ;({ config } = JSON.parse(
      await fileModule.readFile(path.join(__dirname, '..', '..', 'config.json'))
    ))
  })

  afterEach(() => {
    process.env = { ...origProcessEnv }
  })

  test('should set constants inside appFolder when @sasjs/core dependency is present', async () => {
    process.projectDir = process.cwd()

    jest
      .spyOn(configUtils, 'getLocalOrGlobalConfig')
      .mockImplementation(async () =>
        Promise.resolve({
          configuration: config,
          isLocal: true
        })
      )

    const hasSasjsCore = true

    await setConstants()

    verifySasjsConstants(process.projectDir, hasSasjsCore)
  })

  test('should set constants inside appFolder when @sasjs/core dependency is not present', async () => {
    const appFolder = ['some', 'app', 'folder'].join(path.sep)
    process.projectDir = appFolder
    process.env.macroCorePath = undefined

    jest
      .spyOn(configUtils, 'getLocalOrGlobalConfig')
      .mockImplementation(async () =>
        Promise.resolve({
          configuration: config,
          isLocal: true
        })
      )

    jest.spyOn(process, 'cwd').mockImplementation(() => appFolder)

    jest.spyOn(utils, 'getNodeModulePath').mockImplementation(async () => '')

    await setConstants()

    verifySasjsConstants(process.projectDir)
  })

  test('should set constants outside appFolder', async () => {
    process.env.macroCorePath = undefined

    jest
      .spyOn(configUtils, 'getLocalOrGlobalConfig')
      .mockImplementation(async () =>
        Promise.resolve({
          configuration: config,
          isLocal: false
        })
      )

    jest.spyOn(utils, 'getNodeModulePath').mockImplementation(async () => '')

    await setConstants(false)

    verifySasjsConstants(undefined, false, false)
  })

  test('resolves relative paths from the home directory when no project is open', async () => {
    // A global config's relative paths (`sasjs/build/buildinit.sas` and so on)
    // sit under the folder that config lives in - the home directory - not
    // under whatever directory the CLI happened to be started from.
    process.projectDir = ''

    jest
      .spyOn(configUtils, 'getLocalOrGlobalConfig')
      .mockImplementation(async () =>
        Promise.resolve({
          configuration: config,
          isLocal: true
        })
      )

    jest.spyOn(utils, 'getNodeModulePath').mockImplementation(async () => '')

    await setConstants()

    const home = require('os').homedir()

    expect(process.sasjsConstants.buildSourceFolder).toEqual(home)
    expect(process.sasjsConstants.buildSourceDbFolder).toEqual(
      [home, 'sasjs', 'db'].join(path.sep)
    )
    expect(process.sasjsConstants.buildDestinationFolder).toEqual(
      path.join(home, 'sasjsbuild')
    )
    // The results folder resolves through the same root. It was the one folder
    // still reading `process.projectDir` directly, so it was the one that fell
    // back to the process cwd in exactly this case.
    expect(process.sasjsConstants.buildDestinationResultsFolder).toEqual(
      path.join(home, 'sasjsresults')
    )
    expect(process.sasjsConstants.buildDestinationResultsLogsFolder).toEqual(
      path.join(home, 'sasjsresults', 'logs')
    )

    process.projectDir = process.cwd()
  })

  test('should look up @sasjs/core scoped to process.projectDir, then fall back unscoped, when environment variable macroCorePath is undefined', async () => {
    process.env.macroCorePath = undefined

    const getNodeModulePathSpy = jest
      .spyOn(utils, 'getNodeModulePath')
      .mockImplementation(async () => Promise.resolve(''))

    await setConstants()

    expect(getNodeModulePathSpy).toHaveBeenNthCalledWith(
      1,
      '@sasjs/core',
      process.projectDir
    )
    expect(getNodeModulePathSpy).toHaveBeenNthCalledWith(2, '@sasjs/core')
    expect(getNodeModulePathSpy).toHaveBeenCalledTimes(2)
  })

  test('should look up @sasjs/core scoped to process.projectDir, then fall back unscoped, when environment variable macroCorePath is blank', async () => {
    process.env.macroCorePath = ''

    const getNodeModulePathSpy = jest
      .spyOn(utils, 'getNodeModulePath')
      .mockImplementation(async () => Promise.resolve(''))

    await setConstants()

    expect(getNodeModulePathSpy).toHaveBeenNthCalledWith(
      1,
      '@sasjs/core',
      process.projectDir
    )
    expect(getNodeModulePathSpy).toHaveBeenNthCalledWith(2, '@sasjs/core')
    expect(getNodeModulePathSpy).toHaveBeenCalledTimes(2)
  })

  test('should not call getNodeModulePath when environment variable macroCorePath is populated', async () => {
    process.env.macroCorePath = '../core'

    const getNodeModulePathSpy = jest
      .spyOn(utils, 'getNodeModulePath')
      .mockImplementation(async (packageName: string) => Promise.resolve(''))

    await setConstants()

    expect(getNodeModulePathSpy).toHaveBeenCalledTimes(0)
  })

  test('warns with the fallback path and version only when no project core is found', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sasjs-fallback-'))
    const fallback = path.join(dir, 'node_modules', '@sasjs', 'core')
    const previousLogger = process.logger
    const previousProjectDir = process.projectDir
    process.projectDir = dir
    const warn = jest.fn()
    process.logger = { warn } as unknown as typeof process.logger
    try {
      await mkdir(fallback, { recursive: true })
      await writeFile(
        path.join(fallback, 'package.json'),
        JSON.stringify({ version: '8.0.1' })
      )
      delete process.env.macroCorePath
      jest
        .spyOn(utils, 'getNodeModulePath')
        .mockImplementation(async (_name, fromDir) => (fromDir ? '' : fallback))
      await setConstants()
      expect(warn).not.toHaveBeenCalled()
      await warnCoreFallback()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(fallback))
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('8.0.1'))
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('npm install @sasjs/core')
      )
    } finally {
      process.logger = previousLogger
      process.projectDir = previousProjectDir
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('warns on a later fallback and again when its identity changes', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sasjs-warning-'))
    const first = path.join(dir, 'first')
    const second = path.join(dir, 'second')
    const selected = path.join(dir, 'core')
    const previousLogger = process.logger
    const previousProjectDir = process.projectDir
    const previousConstants = process.sasjsConstants
    const warn = jest.fn()
    process.logger = { warn } as unknown as typeof process.logger
    try {
      await mkdir(first)
      await mkdir(second)
      await writeFile(path.join(first, 'package.json'), '{"version":"1"}')
      await writeFile(path.join(second, 'package.json'), '{"version":"1"}')
      await symlink(first, selected, 'dir')
      process.projectDir = dir
      process.sasjsConstants = {
        ...previousConstants,
        macroCorePath: selected,
        macroCoreIsFallback: false
      }
      await warnCoreFallback()
      expect(warn).not.toHaveBeenCalled()
      process.sasjsConstants.macroCoreIsFallback = true
      process.logger = undefined as unknown as typeof process.logger
      await warnCoreFallback()
      process.logger = { warn } as unknown as typeof process.logger
      await Promise.all([warnCoreFallback(), warnCoreFallback()])
      expect(warn).toHaveBeenCalledTimes(1)
      await writeFile(path.join(first, 'package.json'), '{"version":"2"}')
      await warnCoreFallback()
      expect(warn).toHaveBeenCalledTimes(2)
      await unlink(selected)
      await symlink(second, selected, 'dir')
      await writeFile(path.join(second, 'package.json'), '{"version":"2"}')
      await warnCoreFallback()
      expect(warn).toHaveBeenCalledTimes(3)
      process.projectDir = path.join(dir, 'another-project')
      await warnCoreFallback()
      expect(warn).toHaveBeenCalledTimes(4)
    } finally {
      process.logger = previousLogger
      process.projectDir = previousProjectDir
      process.sasjsConstants = previousConstants
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('should prefer @sasjs/core resolved relative to process.projectDir over the CLI-relative fallback', async () => {
    process.env.macroCorePath = undefined
    const projectCorePath = path.join(
      'some',
      'project',
      'node_modules',
      '@sasjs',
      'core'
    )

    const getNodeModulePathSpy = jest
      .spyOn(utils, 'getNodeModulePath')
      .mockImplementation(async (_packageName: string, fromDir?: string) =>
        Promise.resolve(fromDir ? projectCorePath : 'cli-relative-core-path')
      )

    const previousLogger = process.logger
    const warn = jest.fn()
    process.logger = { warn } as unknown as typeof process.logger
    try {
      await setConstants()
      await warnCoreFallback()

      // found on the first, project-scoped lookup - the unscoped fallback
      // should never be reached
      expect(warn).not.toHaveBeenCalled()
      expect(getNodeModulePathSpy).toHaveBeenCalledTimes(1)
      expect(process.sasjsConstants.macroCorePath).toEqual(projectCorePath)
    } finally {
      process.logger = previousLogger
    }
  })

  test('should fall back to the CLI-relative @sasjs/core when the project has none installed', async () => {
    process.env.macroCorePath = undefined
    const fallbackCorePath = path.join('cli', 'node_modules', '@sasjs', 'core')

    const getNodeModulePathSpy = jest
      .spyOn(utils, 'getNodeModulePath')
      .mockImplementation(async (_packageName: string, fromDir?: string) =>
        Promise.resolve(fromDir ? '' : fallbackCorePath)
      )

    await setConstants()

    expect(getNodeModulePathSpy).toHaveBeenNthCalledWith(
      1,
      '@sasjs/core',
      process.projectDir
    )
    expect(getNodeModulePathSpy).toHaveBeenNthCalledWith(2, '@sasjs/core')
    expect(process.sasjsConstants.macroCorePath).toEqual(fallbackCorePath)
  })
})

const verifySasjsConstants = (
  appFolder?: string,
  hasSasjsCore = false,
  isLocal = true
) => {
  const prefixAppFolder = appFolder ?? require('os').homedir()

  const { sasjsConstants } = process

  expect(sasjsConstants.buildSourceFolder).toEqual(prefixAppFolder)
  expect(sasjsConstants.buildSourceDbFolder).toEqual(
    [prefixAppFolder, 'sasjs', 'db'].join(path.sep)
  )
  expect(sasjsConstants.buildDestinationFolder).toEqual(
    path.join(prefixAppFolder, isLocal ? '' : '.sasjs', 'sasjsbuild')
  )
  expect(sasjsConstants.buildDestinationServicesFolder).toEqual(
    path.join(
      prefixAppFolder,
      isLocal ? '' : '.sasjs',
      'sasjsbuild',
      'services'
    )
  )
  expect(sasjsConstants.buildDestinationJobsFolder).toEqual(
    path.join(prefixAppFolder, isLocal ? '' : '.sasjs', 'sasjsbuild', 'jobs')
  )
  expect(sasjsConstants.buildDestinationDbFolder).toEqual(
    path.join(prefixAppFolder, isLocal ? '' : '.sasjs', 'sasjsbuild', 'db')
  )
  expect(sasjsConstants.buildDestinationDocsFolder).toEqual(
    path.join(prefixAppFolder, isLocal ? '' : '.sasjs', 'sasjsbuild', 'docs')
  )
  expect(sasjsConstants.buildDestinationResultsFolder).toEqual(
    path.join(prefixAppFolder, isLocal ? '' : '.sasjs', 'sasjsresults')
  )
  expect(sasjsConstants.buildDestinationResultsLogsFolder).toEqual(
    path.join(prefixAppFolder, isLocal ? '' : '.sasjs', 'sasjsresults', 'logs')
  )
  expect(sasjsConstants.buildDestinationTestFolder).toEqual(
    path.join(prefixAppFolder, isLocal ? '' : '.sasjs', 'sasjsbuild', 'tests')
  )

  const corePath = hasSasjsCore ? 'core' : ''

  if (hasSasjsCore) {
    if (appFolder) {
      expect(sasjsConstants.macroCorePath).toEqual(
        path.join(prefixAppFolder, 'node_modules', '@sasjs', corePath)
      )
    } else {
      expect(sasjsConstants.macroCorePath).toEqual(expect.toEndWith(corePath))
    }
  } else {
    expect(sasjsConstants.macroCorePath).toEqual(corePath)
  }
}
