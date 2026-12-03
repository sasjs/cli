import path from 'path'
import { cp, stat, unlink } from 'fs/promises'
import {
  ServerType,
  Target,
  createFolder,
  readFile,
  fileExists,
  deleteFolder,
  createFile,
  folderExists,
  Logger,
  LogLevel
} from '@sasjs/utils'
import { BuildConfig } from '@sasjs/utils/types/config'
import {
  findTargetInConfiguration,
  getGlobalRcFile,
  getLocalConfig,
  saveGlobalRcFile
} from '../../../utils/config'
import {
  generateUniqueTimestamp,
  createTestApp,
  createTestJobsApp,
  removeTestApp,
  removeAllTargetsFromConfigs,
  verifyCompiledService,
  updateConfig,
  updateTarget
} from '../../../utils/test'
import * as compileModule from '../compile'
import { compileSingleFile } from '../compileSingleFile'
import { build } from '../../build/build'
import * as compileFile from '../internal/compileFile'
import { setConstants } from '../../../utils'
import { CompileCommand } from '../compileCommand'
import { prefixMessage } from '@sasjs/utils/error'
import * as compileTestFileModule from '../internal/compileTestFile'

describe('sasjs compile', () => {
  let sharedAppName: string
  let appName: string
  let target: Target
  const homedir = require('os').homedir()

  beforeAll(async () => {
    sharedAppName = `cli-tests-compile-${generateUniqueTimestamp()}`
    await createTestApp(homedir, sharedAppName)
  })

  beforeEach(async () => {
    appName = `cli-tests-compile-${generateUniqueTimestamp()}`
    await createTestApp(__dirname, appName)
    target = (await findTargetInConfiguration('viya')).target
    jest.spyOn(compileModule, 'copyFilesToBuildFolder')
    jest.spyOn(compileModule, 'compileJobsServicesTests')
  })

  afterEach(async () => {
    await removeTestApp(__dirname, appName)
  })

  afterAll(async () => {
    await removeTestApp(homedir, sharedAppName)
  })

  it('it should compile project from sub folder', async () => {
    const serviceFolder = path.join(
      process.projectDir,
      'sasjs',
      'services',
      'admin'
    )
    const testFile = 'dostuff.test.sas'
    const wrongSasjsBuildFolder = path.join(serviceFolder, 'sasjsbuild')
    const correctSasjsBuildFolder = path.join(process.currentDir, 'sasjsbuild')
    const correctBuildFile = path.join(
      correctSasjsBuildFolder,
      'tests',
      'services',
      'admin',
      testFile
    )

    await createFile(path.join(serviceFolder, testFile), '')

    process.currentDir = serviceFolder

    await expect(compileModule.compile(target)).toResolve()
    await expect(folderExists(wrongSasjsBuildFolder)).resolves.toEqual(false)
    await expect(folderExists(correctSasjsBuildFolder)).resolves.toEqual(true)
    await expect(fileExists(correctBuildFile)).resolves.toEqual(true)
  })

  it('warns at compile, not during target setup', async () => {
    const old = process.sasjsConstants.macroCoreIsFallback
    const previousLogger = process.logger
    process.logger = new Logger(LogLevel.Off)
    const warn = jest.spyOn(process.logger, 'warn')
    process.sasjsConstants.macroCoreIsFallback = true
    try {
      await compileModule.compile(target)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('CLI fallback'))
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(process.sasjsConstants.macroCorePath)
      )
    } finally {
      process.sasjsConstants.macroCoreIsFallback = old
      warn.mockRestore()
      process.logger = previousLogger
    }
  })

  it('should compile an uncompiled project', async () => {
    await expect(compileModule.compile(target)).toResolve()
    expect(compileModule.copyFilesToBuildFolder).toHaveBeenCalled()
    expect(compileModule.compileJobsServicesTests).toHaveBeenCalled()
  })

  it('should compile an uncompiled project with absolute macroPaths', async () => {
    const absolutePathToSharedApp = path.join(homedir, sharedAppName)
    await updateConfig(
      {
        macroFolders: [`${absolutePathToSharedApp}/sasjs/macros`]
      },
      true
    )
    await updateTarget(
      {
        macroFolders: [`${absolutePathToSharedApp}/sasjs/targets/viya/macros`]
      },
      'viya',
      true
    )
    await expect(compileModule.compile(target)).toResolve()
    expect(compileModule.copyFilesToBuildFolder).toHaveBeenCalled()
    expect(compileModule.compileJobsServicesTests).toHaveBeenCalled()
  })

  it('should compile project with having tilde in paths', async () => {
    const tildePathToApp = path.join(__dirname, appName).replace(homedir, '~')

    await updateConfig(prefixConfigWithPath(tildePathToApp), true)
    await updateTarget(prefixTargetConfigWithPath(tildePathToApp), 'viya', true)

    await expect(compileModule.compile(target)).toResolve()
    expect(compileModule.copyFilesToBuildFolder).toHaveBeenCalled()
    expect(compileModule.compileJobsServicesTests).toHaveBeenCalled()
  })

  it('should compile an uncompiled project having no target', async () => {
    await removeAllTargetsFromConfigs()

    await expect(compileModule.compile({} as Target)).toResolve()
    expect(compileModule.copyFilesToBuildFolder).toHaveBeenCalled()
    expect(compileModule.compileJobsServicesTests).toHaveBeenCalled()
  })

  it('should fail to compile for missing program file', async () => {
    const newTarget = new Target({
      ...target.toJson(),
      serviceConfig: {
        serviceFolders: ['../services']
      }
    })

    const errorMessage =
      `Unable to load dependencies for: ${path.join(
        __dirname,
        'services/example.sas'
      )}\n` +
      'The following files were listed under SAS Includes but could not be found:\n' +
      "1. 'doesnotexist.sas' with fileRef 'SOMEREF'\n" +
      'Please check that they exist in the folder(s) listed in the `programFolders` array in your sasjsconfig.json file.\n' +
      'Program Folders:\n' +
      `- ${path.join(__dirname, appName, 'sasjs/programs')}`
    await expect(compileModule.compile(newTarget)).rejects.toThrow(errorMessage)
    expect(compileModule.copyFilesToBuildFolder).toHaveBeenCalled()
    expect(compileModule.compileJobsServicesTests).toHaveBeenCalled()
  })

  it('should skip compilation if a project is already compiled', async () => {
    await expect(compileModule.compile(target)).toResolve()
    expect(compileModule.copyFilesToBuildFolder).toHaveBeenCalled()
    expect(compileModule.compileJobsServicesTests).toHaveBeenCalled()

    jest.resetAllMocks()

    await compileModule.compile(target)
    expect(compileModule.copyFilesToBuildFolder).not.toHaveBeenCalled()
    expect(compileModule.compileJobsServicesTests).not.toHaveBeenCalled()
  })

  it(
    'should recompile when a web asset folder has been deleted from the build',
    async () => {
      // Deleting a build subfolder leaves the web sources unchanged.
      const webSourcePath = 'web-src'
      const streamWebFolder = 'webv'
      const assetSubFolder = 'assets'
      const webSourceFolder = path.join(process.projectDir, webSourcePath)

      await createFile(
        path.join(webSourceFolder, 'index.html'),
        '<html><body><script src="/js/app.js"></script></body></html>'
      )
      await createFile(path.join(webSourceFolder, 'js', 'app.js'), '')
      await createFile(
        path.join(webSourceFolder, assetSubFolder, 'sub', 'thing.js'),
        ''
      )

      await updateConfig({
        streamConfig: {
          assetPaths: [],
          streamWeb: true,
          streamWebFolder,
          webSourcePath,
          streamServiceName: undefined as any
        }
      })
      await updateTarget({ streamConfig: undefined }, 'viya')
      process.sasjsConfig = await getLocalConfig()

      const webTarget = (await findTargetInConfiguration('viya')).target
      const buildWebFolder = path.join(
        process.sasjsConstants.buildDestinationFolder,
        streamWebFolder
      )
      const copiedAsset = path.join(
        buildWebFolder,
        assetSubFolder,
        'sub',
        'thing.js'
      )

      await expect(compileModule.compile(webTarget)).toResolve()
      await expect(fileExists(copiedAsset)).resolves.toBe(true)

      // The step the report is about: the folder is removed from the build, not
      // from the sources.
      await deleteFolder(path.join(buildWebFolder, assetSubFolder))
      await expect(
        folderExists(path.join(buildWebFolder, assetSubFolder))
      ).resolves.toBe(false)

      await expect(compileModule.compile(webTarget)).toResolve()

      await expect(
        folderExists(path.join(buildWebFolder, assetSubFolder))
      ).resolves.toBe(true)
      await expect(fileExists(copiedAsset)).resolves.toBe(true)
    },
    2 * 60 * 1000
  )

  it(
    'should rebuild when a file replaces an empty streamed asset folder',
    async () => {
      const source = path.join(process.projectDir, 'web-src')
      await createFile(path.join(source, 'index.html'), '<html></html>')
      await createFolder(path.join(source, 'empty'))
      await updateConfig({
        streamConfig: {
          assetPaths: [],
          streamWeb: true,
          streamWebFolder: 'webv',
          webSourcePath: 'web-src',
          streamServiceName: 'start'
        }
      })
      await updateTarget({ streamConfig: undefined }, 'viya')
      process.sasjsConfig = await getLocalConfig()
      const webTarget = (await findTargetInConfiguration('viya')).target
      const destination = path.join(
        process.sasjsConstants.buildDestinationFolder,
        'webv',
        'empty'
      )
      await compileModule.compile(webTarget)
      await deleteFolder(destination)
      await createFile(destination, 'not a folder')
      await compileModule.compile(webTarget)
      expect((await stat(destination)).isDirectory()).toBe(true)
    },
    2 * 60 * 1000
  )

  it(
    'should rebuild when an extra asset path has become a file',
    async () => {
      const source = path.join(process.projectDir, 'web-src')
      const extra = path.join(process.projectDir, 'extra-assets')
      await createFile(path.join(source, 'index.html'), '<html></html>')
      await createFile(path.join(extra, 'extra.css'), 'body{}')
      await updateConfig({
        streamConfig: {
          assetPaths: [extra],
          streamWeb: true,
          streamWebFolder: 'webv',
          webSourcePath: 'web-src',
          streamServiceName: 'start'
        }
      })
      await updateTarget({ streamConfig: undefined }, 'viya')
      process.sasjsConfig = await getLocalConfig()
      const webTarget = (await findTargetInConfiguration('viya')).target
      await compileModule.compile(webTarget)
      await deleteFolder(extra)
      await createFile(extra, 'not a folder')
      // A force compile must reach the web compiler, not fail in the skip check.
      await expect(
        compileModule.compile(webTarget, true)
      ).resolves.toBeUndefined()
    },
    2 * 60 * 1000
  )

  it(
    'restores deleted assets when webSourcePath is absolute',
    async () => {
      const source = path.join(process.projectDir, 'absolute-web-source')
      const external = path.join(process.projectDir, 'external-assets')
      await createFile(path.join(source, 'index.html'), '<html></html>')
      await createFile(path.join(source, 'js', 'app.js'), 'app();')
      await createFile(path.join(source, 'extra', 'theme.css'), 'body{}')
      await createFile(path.join(external, 'other.css'), 'body{}')
      await updateConfig({
        streamConfig: {
          assetPaths: ['extra', external],
          streamWeb: true,
          streamWebFolder: 'webv',
          webSourcePath: source,
          streamServiceName: 'start'
        }
      })
      await updateTarget({ streamConfig: undefined }, 'viya')
      process.sasjsConfig = await getLocalConfig()
      const webTarget = (await findTargetInConfiguration('viya')).target
      const destination = path.join(
        process.sasjsConstants.buildDestinationFolder,
        'webv'
      )
      const outputs = ['js/app.js', 'theme.css', 'other.css'].map((name) =>
        path.join(destination, name)
      )
      await compileModule.compile(webTarget)
      for (const output of outputs)
        expect((await stat(output)).isFile()).toBe(true)
      await deleteFolder(path.join(destination, 'js'))
      await compileModule.compile(webTarget)
      expect((await stat(outputs[0])).isFile()).toBe(true)
    },
    2 * 60 * 1000
  )

  it(
    'recompiles when a file in an external asset path changes',
    async () => {
      const source = path.join(process.projectDir, 'web-src')
      const extra = path.join(process.projectDir, 'external-assets')
      await createFile(path.join(source, 'index.html'), '<html></html>')
      await createFile(path.join(extra, 'theme.css'), 'before')
      await updateConfig({
        streamConfig: {
          assetPaths: [extra],
          streamWeb: true,
          streamWebFolder: 'webv',
          webSourcePath: 'web-src',
          streamServiceName: 'start'
        }
      })
      await updateTarget({ streamConfig: undefined }, 'viya')
      process.sasjsConfig = await getLocalConfig()
      const webTarget = (await findTargetInConfiguration('viya')).target
      const output = path.join(
        process.sasjsConstants.buildDestinationFolder,
        'webv',
        'theme.css'
      )
      await compileModule.compile(webTarget)
      expect(await readFile(output)).toEqual('before')
      await createFile(path.join(extra, 'theme.css'), 'after')
      await compileModule.compile(webTarget)
      expect(await readFile(output)).toEqual('after')
    },
    2 * 60 * 1000
  )

  const streamedWebCases = [
    {
      serverType: ServerType.Sas9,
      extension: 'sas',
      assetSuffix: '-js.sas',
      extraSuffix: '-css.sas'
    },
    {
      serverType: ServerType.SasViya,
      extension: 'html',
      assetSuffix: '.js',
      extraSuffix: '.css'
    },
    {
      serverType: ServerType.Sasjs,
      extension: 'html',
      assetSuffix: '.js',
      extraSuffix: '.css'
    }
  ]

  describe.each(streamedWebCases)(
    'streamed web incremental compile for $serverType',
    ({ serverType, extension, assetSuffix, extraSuffix }) => {
      it.each(['nested asset', 'entry page', 'extra asset'])(
        'restores a deleted %s and skips unchanged builds',
        async (missingOutput) => {
          const webSourcePath = 'web-src'
          const streamWebFolder = 'custom-web'
          const streamServiceName = 'custom-entry'
          const webSourceFolder = path.join(process.projectDir, webSourcePath)
          const extraAssetFolder = path.join(process.projectDir, 'extra-assets')
          await createFile(
            path.join(webSourceFolder, 'index.html'),
            '<html><body><script src="js/app.js"></script></body></html>'
          )
          await createFile(path.join(webSourceFolder, 'js', 'app.js'), 'app();')
          await createFile(
            path.join(webSourceFolder, 'assets', 'sub', 'thing.js'),
            'nestedAsset();'
          )
          await createFile(
            path.join(extraAssetFolder, 'shared', 'deep', 'font.css'),
            'body { color: red; }'
          )
          await updateConfig({
            streamConfig: {
              assetPaths: [extraAssetFolder],
              streamWeb: true,
              streamWebFolder,
              webSourcePath,
              streamServiceName
            }
          })
          await updateTarget({ streamConfig: undefined }, 'viya')
          process.sasjsConfig = await getLocalConfig()
          const viyaTarget = (await findTargetInConfiguration('viya')).target
          const webTarget = new Target({ ...viyaTarget.toJson(), serverType })
          const buildFolder = process.sasjsConstants.buildDestinationFolder
          const outputs: Record<string, string> = {
            'nested asset': path.join(
              buildFolder,
              streamWebFolder,
              'assets',
              'sub',
              `thing${assetSuffix}`
            ),
            'entry page': path.join(
              buildFolder,
              `${streamServiceName}.${extension}`
            ),
            'extra asset': path.join(
              buildFolder,
              streamWebFolder,
              'shared',
              'deep',
              `font${extraSuffix}`
            )
          }
          const missingPath = outputs[missingOutput]
          const sentinel = path.join(buildFolder, 'unchanged-build-marker')

          await expect(compileModule.compile(webTarget)).toResolve()
          for (const output of Object.values(outputs)) {
            await expect(fileExists(output)).resolves.toBe(true)
          }
          const original = await readFile(missingPath)
          expect(original.length).toBeGreaterThan(0)

          // A marker outside the expected outputs must not trigger a rebuild.
          await createFile(sentinel, 'keep')
          await expect(compileModule.compile(webTarget)).toResolve()
          await expect(fileExists(sentinel)).resolves.toBe(true)

          await unlink(missingPath)
          await expect(fileExists(missingPath)).resolves.toBe(false)
          await expect(compileModule.compile(webTarget)).toResolve()
          await expect(fileExists(missingPath)).resolves.toBe(true)
          expect(await readFile(missingPath)).toEqual(original)
          await expect(fileExists(sentinel)).resolves.toBe(false)

          await createFile(sentinel, 'keep')
          await expect(compileModule.compile(webTarget)).toResolve()
          await expect(fileExists(sentinel)).resolves.toBe(true)
        },
        2 * 60 * 1000
      )
    }
  )

  it('recompiles and replaces the packed macro when the resolved core changes', async () => {
    // Both copies are present before the first compile. In particular, the
    // project package stamp cannot itself reveal which core was selected.
    const fallbackCore = path.join(
      process.projectDir,
      'fallback',
      'node_modules',
      '@sasjs',
      'core'
    )
    const projectCore = path.join(
      process.projectDir,
      'node_modules',
      '@sasjs',
      'core'
    )
    const service = path.join(
      process.projectDir,
      'sasjs',
      'services',
      'admin',
      'coretest.sas'
    )
    const output = path.join(
      process.sasjsConstants.buildDestinationServicesFolder,
      'admin',
      'coretest.sas'
    )
    const previousCore = process.sasjsConstants.macroCorePath
    const macro = (label: string) =>
      `%macro mf_coretest(); %put ${label}; %mend;`

    try {
      for (const [core, label] of [
        [fallbackCore, 'FALLBACK'],
        [projectCore, 'PROJECT']
      ]) {
        await cp(previousCore, core, { recursive: true })
        await createFile(
          path.join(core, 'package.json'),
          JSON.stringify({ version: '8.0.1' })
        )
        await createFile(
          path.join(core, 'base', 'mf_coretest.sas'),
          macro(label)
        )
      }
      await createFile(
        service,
        '/**\n  @file\n  @brief test\n  <h4> SAS Macros </h4>\n  @li mf_coretest.sas\n**/\n%mf_coretest()'
      )
      process.sasjsConstants.macroCorePath = fallbackCore
      await compileModule.compile(target)
      expect(await readFile(output)).toContain('FALLBACK')
      jest.mocked(compileModule.copyFilesToBuildFolder).mockClear()

      process.sasjsConstants.macroCorePath = projectCore
      await compileModule.compile(target)
      expect(compileModule.copyFilesToBuildFolder).toHaveBeenCalled()
      expect(await readFile(output)).toContain('PROJECT')
      expect(await readFile(output)).not.toContain('FALLBACK')
      await build(target)
      const pack = await readFile(
        path.join(
          process.sasjsConstants.buildDestinationFolder,
          target.buildConfig?.buildOutputFileName ?? `${target.name}.sas`
        )
      )
      expect(pack).toContain('PROJECT')
      expect(pack).not.toContain('FALLBACK')
    } finally {
      process.sasjsConstants.macroCorePath = previousCore
    }
  })

  it('recompiles when the selected core package version changes in place', async () => {
    const previousCore = process.sasjsConstants.macroCorePath
    const core = path.join(
      process.projectDir,
      'fallback',
      'node_modules',
      '@sasjs',
      'core'
    )
    const packageJson = path.join(core, 'package.json')
    const service = path.join(
      process.projectDir,
      'sasjs',
      'services',
      'admin',
      'coretest.sas'
    )
    const output = path.join(
      process.sasjsConstants.buildDestinationServicesFolder,
      'admin',
      'coretest.sas'
    )
    try {
      await cp(previousCore, core, { recursive: true })
      await createFile(packageJson, JSON.stringify({ version: '8.0.1' }))
      await createFile(
        path.join(core, 'base', 'mf_coretest.sas'),
        '%macro mf_coretest(); %put FIRST; %mend;'
      )
      await createFile(
        service,
        '/**\n  @file\n  @brief test\n  <h4> SAS Macros </h4>\n  @li mf_coretest.sas\n**/\n%mf_coretest()'
      )
      process.sasjsConstants.macroCorePath = core
      await compileModule.compile(target)
      expect(await readFile(output)).toContain('FIRST')
      jest.mocked(compileModule.copyFilesToBuildFolder).mockClear()
      await createFile(packageJson, JSON.stringify({ version: '8.0.2' }))
      await createFile(
        path.join(core, 'base', 'mf_coretest.sas'),
        '%macro mf_coretest(); %put SECOND; %mend;'
      )
      await compileModule.compile(target)
      expect(compileModule.copyFilesToBuildFolder).toHaveBeenCalled()
      expect(await readFile(output)).toContain('SECOND')
    } finally {
      process.sasjsConstants.macroCorePath = previousCore
    }
  })

  it('should fail to compile if testSetUp is present and test file compilation failed', async () => {
    const testSetUpFile = 'WRONG.sas'
    const compileTestFileError = `ENOENT: no such file or directory, open '${testSetUpFile}'`

    const testTarget: any = { ...target }
    testTarget.testConfig = { testSetUp: testSetUpFile }

    jest
      .spyOn(compileTestFileModule, 'compileTestFile')
      .mockImplementation(() => Promise.reject(compileTestFileError))

    const expectedError = prefixMessage(
      compileTestFileError,
      'Test set up compilation has failed. '
    )

    await expect(compileModule.compile(testTarget)).rejects.toEqual(
      expectedError
    )
  })

  it('should fail to compile if testTearDown is present and test file compilation failed', async () => {
    const testTearDownFile = 'WRONG.sas'
    const compileTestFileError = `ENOENT: no such file or directory, open '${testTearDownFile}'`

    const testTarget: any = { ...target }
    testTarget.testConfig = { testTearDown: testTearDownFile }

    jest
      .spyOn(compileTestFileModule, 'compileTestFile')
      .mockImplementation(() => Promise.reject(compileTestFileError))

    const expectedError = prefixMessage(
      compileTestFileError,
      'Test tear down compilation has failed. '
    )

    await expect(compileModule.compile(testTarget)).rejects.toEqual(
      expectedError
    )
  })
})

describe('sasjs compile single file', () => {
  let appName: string
  let target: Target

  afterEach(async () => {
    await removeTestApp(__dirname, appName)
  })

  describe('job', () => {
    beforeEach(async () => {
      appName = `cli-tests-compile-${generateUniqueTimestamp()}`
      await createTestJobsApp(__dirname, appName)
      target = (await findTargetInConfiguration('viya')).target
      jest.spyOn(compileFile, 'compileFile')
    })

    it('should compile single file', async () => {
      const command = new CompileCommand([
        'node',
        'sasjs',
        'compile',
        'job',
        '-s',
        './jobs/extract/makedata1.sas'
      ])
      const output = command.getOutputPath()
      await expect(
        compileSingleFile(target, 'job', command.source, output)
      ).toResolve()
      expect(compileFile.compileFile).toHaveBeenCalled()
    })

    it('should compile single file with absolute path', async () => {
      const command = new CompileCommand([
        'node',
        'sasjs',
        'compile',
        'job',
        '-s',
        './jobs/extract/makedata1.sas'
      ])
      const output = command.getOutputPath()
      await expect(
        compileSingleFile(target, 'job', command.source, output)
      ).toResolve()
      expect(compileFile.compileFile).toHaveBeenCalled()
    })
  })

  describe('service', () => {
    beforeEach(async () => {
      appName = `cli-tests-compile-${generateUniqueTimestamp()}`
      await createTestApp(__dirname, appName)
      target = (await findTargetInConfiguration('viya')).target
      jest.spyOn(compileFile, 'compileFile')
    })

    it('should compile single file', async () => {
      const command = new CompileCommand([
        'node',
        'sasjs',
        'compile',
        'service',
        '-s',
        'sasjs/services/common/example.sas'
      ])
      const output = command.getOutputPath()
      await expect(
        compileSingleFile(target, 'service', command.source, output)
      ).toResolve()
      expect(compileFile.compileFile).toHaveBeenCalled()
    })

    it('should compile single file with absolute path', async () => {
      const command = new CompileCommand([
        'node',
        'sasjs',
        'compile',
        'service',
        '-s',
        `${process.projectDir}/sasjs/services/common/example.sas`
      ])

      const output = command.getOutputPath()

      await expect(
        compileSingleFile(target, 'service', command.source, output)
      ).toResolve()
      expect(compileFile.compileFile).toHaveBeenCalled()
    })

    it('should compile service without duplicates', async () => {
      const compiledPath = path.join(
        process.projectDir,
        'sasjsbuild',
        'services',
        'admin',
        'dostuff.sas'
      )

      await compileModule.compile(target)

      const compiledService = await readFile(compiledPath)

      expect(compiledService.match(/%macro mv_webout/g)!.length).toEqual(1)
    })
  })
})

const defaultBuildConfig: BuildConfig = {
  buildOutputFileName: 'test.sas',
  initProgram: '',
  termProgram: '',
  macroVars: {}
}

describe('sasjs compile outside project', () => {
  let sharedAppName: string
  let appName: string
  let parentOutputFolder: string
  const homedir = require('os').homedir()

  describe('with global config', () => {
    beforeAll(async () => {
      sharedAppName = `cli-tests-compile-${generateUniqueTimestamp()}`
      await createTestApp(homedir, sharedAppName)
    })

    beforeEach(async () => {
      appName = `cli-tests-compile-${generateUniqueTimestamp()}`
      await updateConfig(
        {
          macroFolders: [
            `./${sharedAppName}/sasjs/macros`,
            `./${sharedAppName}/sasjs/targets/viya/macros`
          ]
        },
        false
      )
      process.projectDir = ''
      const configuration = await getGlobalRcFile()
      await setConstants(false, undefined, configuration)
      process.sasjsConfig = configuration

      process.currentDir = path.join(__dirname, appName)
      await createFolder(process.currentDir)
    })

    afterEach(async () => {
      await updateConfig(
        {
          macroFolders: [],
          buildConfig: defaultBuildConfig
        },
        false
      )
      await deleteFolder(parentOutputFolder)
      await deleteFolder(process.currentDir)
    })

    afterAll(async () => {
      await removeTestApp(homedir, sharedAppName)
      await deleteFolder(path.join(homedir, '.sasjs'))
    })

    it('should compile single file', async () => {
      const buildOutputFolder = path.join(homedir, '.sasjs', 'sasjsbuild')
      const destinationPath = path.join(
        buildOutputFolder,
        'services',
        'services',
        'example1.sas'
      )

      parentOutputFolder = buildOutputFolder

      const command = new CompileCommand([
        'node',
        'sasjs',
        'compile',
        'service',
        '-s',
        '../services/example1.sas'
      ])
      const output = command.getOutputPath()

      await expect(
        compileSingleFile(
          undefined as unknown as Target,
          'service',
          command.source,
          output
        )
      ).resolves.toEqual({
        destinationPath
      })

      await expect(fileExists(destinationPath)).resolves.toEqual(true)

      const compiledContent = await readFile(destinationPath)

      const macrosToTest: string[] = [
        'mf_nobs',
        'examplemacro',
        'yetanothermacro'
      ]

      await verifyCompiledService(compiledContent, macrosToTest, false, false)
    })

    it('should compile single file with absolute macroFolder paths', async () => {
      const buildOutputFolder = path.join(homedir, '.sasjs', 'sasjsbuild')
      const destinationPath = path.join(
        buildOutputFolder,
        'services',
        'services',
        'example1.sas'
      )
      const absolutePathToSharedApp = path.join(homedir, sharedAppName)

      parentOutputFolder = buildOutputFolder

      await updateConfig(
        {
          macroFolders: [
            `${absolutePathToSharedApp}/sasjs/macros`,
            `${absolutePathToSharedApp}/sasjs/targets/viya/macros`
          ]
        },
        false
      )

      const command = new CompileCommand([
        'node',
        'sasjs',
        'compile',
        'service',
        '-s',
        '../services/example1.sas'
      ])
      const output = command.getOutputPath()
      await expect(
        compileSingleFile(
          undefined as unknown as Target,
          'service',
          command.source,
          output
        )
      ).resolves.toEqual({
        destinationPath
      })

      await expect(fileExists(destinationPath)).resolves.toEqual(true)

      const compiledContent = await readFile(destinationPath)

      const macrosToTest: string[] = [
        'mf_nobs',
        'examplemacro',
        'yetanothermacro'
      ]

      await verifyCompiledService(compiledContent, macrosToTest, false, false)
    })

    it('should fail to compile single file', async () => {
      const buildOutputFolder = path.join(homedir, '.sasjs', 'sasjsbuild')
      parentOutputFolder = buildOutputFolder
      const dependencies = ['examplemacro.sas', 'yetanothermacro.sas']
      await updateConfig(
        {
          macroFolders: []
        },
        false
      )
      const configuration = await getGlobalRcFile()
      process.sasjsConfig = configuration

      const command = new CompileCommand([
        'node',
        'sasjs',
        'compile',
        'service',
        '-s',
        '../services/example1.sas'
      ])
      const output = command.getOutputPath()
      await expect(
        compileSingleFile(
          undefined as unknown as Target,
          'service',
          command.source,
          output
        )
      ).rejects.toEqual(
        `Unable to locate dependencies: ${dependencies.join(', ')}`
      )
    })

    it('should compile single file at absolute path in global config.sasjsBuildFolder', async () => {
      const buildOutputFolder = path.join(__dirname, 'random-folder', appName)
      const destinationPath = path.join(
        buildOutputFolder,
        'services',
        'services',
        'example1.sas'
      )

      parentOutputFolder = path.join(__dirname, 'random-folder')

      await updateConfig(
        {
          sasjsBuildFolder: buildOutputFolder,
          buildConfig: defaultBuildConfig
        },
        false
      )
      const configuration = await getGlobalRcFile()
      await setConstants(false, undefined, configuration)

      const command = new CompileCommand([
        'node',
        'sasjs',
        'compile',
        'service',
        '-s',
        '../services/example1.sas'
      ])
      const output = command.getOutputPath()
      await expect(
        compileSingleFile(
          undefined as unknown as Target,
          'service',
          command.source,
          output
        )
      ).resolves.toEqual({
        destinationPath
      })

      await expect(fileExists(destinationPath)).resolves.toEqual(true)

      const compiledContent = await readFile(destinationPath)

      const macrosToTest: string[] = [
        'mf_nobs',
        'examplemacro',
        'yetanothermacro'
      ]

      await verifyCompiledService(compiledContent, macrosToTest, false, false)
    })

    it('should compile single file at relative path in global config.sasjsBuildFolder', async () => {
      const buildOutputFolder = path.join(homedir, appName, 'random-folder')
      const destinationPath = path.join(
        buildOutputFolder,
        'services',
        'services',
        'example1.sas'
      )

      parentOutputFolder = path.join(homedir, appName)

      await updateConfig(
        {
          sasjsBuildFolder: appName + '/random-folder',
          buildConfig: defaultBuildConfig
        },
        false
      )
      const configuration = await getGlobalRcFile()
      await setConstants(false, undefined, configuration)

      const command = new CompileCommand([
        'node',
        'sasjs',
        'compile',
        'service',
        '-s',
        '../services/example1.sas'
      ])
      const output = command.getOutputPath()
      await expect(
        compileSingleFile(
          undefined as unknown as Target,
          'service',
          command.source,
          output
        )
      ).resolves.toEqual({
        destinationPath
      })

      await expect(fileExists(destinationPath)).resolves.toEqual(true)

      const compiledContent = await readFile(destinationPath)

      const macrosToTest: string[] = [
        'mf_nobs',
        'examplemacro',
        'yetanothermacro'
      ]

      await verifyCompiledService(compiledContent, macrosToTest, false, false)
    })
  })

  describe('without global config', () => {
    beforeEach(async () => {
      appName = `cli-tests-compile-${generateUniqueTimestamp()}`

      await saveGlobalRcFile('')
      await setConstants(false)

      process.sasjsConfig = {}
      process.projectDir = ''
      process.currentDir = path.join(__dirname, appName)

      await createFolder(process.currentDir)
    })

    afterEach(async () => {
      await deleteFolder(process.currentDir)
    })

    it('should fail to compile single file', async () => {
      const dependencies = ['examplemacro.sas', 'yetanothermacro.sas']
      const command = new CompileCommand([
        'node',
        'sasjs',
        'compile',
        'service',
        '-s',
        '../services/example1.sas'
      ])
      const output = command.getOutputPath()
      await expect(
        compileSingleFile(
          undefined as unknown as Target,
          'service',
          command.source,
          output
        )
      ).rejects.toEqual(
        `Unable to locate dependencies: ${dependencies.join(', ')}`
      )
    })

    it('should compile without duplicates', async () => {
      const testServicePath = path.join('services', 'admin', 'test.sas')
      const appPath = path.join(__dirname, appName)

      await createTestApp(__dirname, appName)
      await createFile(
        path.join(appPath, 'sasjs', 'targets', 'viya', testServicePath),
        ''
      )

      const command = new CompileCommand([
        'node',
        'sasjs',
        'compile',
        '-t',
        'viya'
      ])
      await command.executeCompile()

      const compiledTestService = await readFile(
        path.join(appPath, 'sasjsbuild', testServicePath)
      )

      expect(
        compiledTestService.match(/^\*\sService start;$/gm)?.length
      ).toEqual(1)
    })
  })
})

const prefixConfigWithPath = (prefixPath: string) => ({
  buildConfig: {
    initProgram: `${prefixPath}/sasjs/build/buildinit.sas`,
    termProgram: `${prefixPath}/sasjs/build/buildterm.sas`,
    buildOutputFolder: `${prefixPath}/sasjsbuild`,
    buildResultsFolder: `${prefixPath}/sasjsresults`,
    macroVars: {
      name: 'value',
      numvar: '42'
    },
    buildOutputFileName: 'undefined'
  },
  deployConfig: {
    deployServicePack: false,
    deployScripts: [`${prefixPath}/sasjs/build/deployscript.sh`]
  },
  serviceConfig: {
    serviceFolders: [
      `${prefixPath}/sasjs/services/common`,
      `${prefixPath}/sasjs/services/admin`
    ],
    initProgram: `${prefixPath}/sasjs/build/serviceinit.sas`,
    termProgram: `${prefixPath}/sasjs/build/serviceterm.sas`,
    macroVars: {
      name: 'value',
      numvar: '42'
    }
  },
  macroFolders: [`${prefixPath}/sasjs/macros`],
  programFolders: [`${prefixPath}/sasjs/programs`]
})

const prefixTargetConfigWithPath = (prefixPath: string) => ({
  buildConfig: {
    buildOutputFileName: 'myviyadeploy.sas',
    initProgram: `${prefixPath}/sasjs/build/buildinitviya.sas`,
    termProgram: `${prefixPath}/sasjs/targets/viya/viyabuildterm.sas`,
    macroVars: {
      name: 'viyavalue',
      extravar: 'this too'
    }
  },
  deployConfig: {
    deployServicePack: true,
    deployScripts: [`${prefixPath}/sasjsbuild/myviyadeploy.sas`]
  },
  serviceConfig: {
    serviceFolders: [`${prefixPath}/sasjs/targets/viya/services/admin`],
    initProgram: `${prefixPath}/sasjs/build/serviceinit.sas`,
    termProgram: `${prefixPath}/sasjs/build/serviceinit.sas`,
    macroVars: {
      name: 'viyavalue',
      extravar: 'this too'
    }
  },

  macroFolders: [`${prefixPath}/sasjs/targets/viya/macros`]
})
