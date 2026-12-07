import path from 'path'
import dotenv from 'dotenv'
import {
  folderExists,
  fileExists,
  readFile,
  copy,
  Target,
  Logger,
  LogLevel,
  generateTimestamp,
  AuthConfig
} from '@sasjs/utils'
import { getAuthConfig } from '../../../utils/config'
import {
  createTestApp,
  mockProcessExit,
  removeTestApp,
  removeTestServerFolder
} from '../../../utils/test'
import SASjs, { NoSessionStateError } from '@sasjs/adapter/node'
import {
  createViyaFixtureTarget,
  createViyaFixtureAdapter
} from '../../../utils/viyaFixture'
import { executeJobViya } from '../internal/execute'
import { prefixAppLoc } from '../../../utils/prefixAppLoc'
import { buildTestFixture } from '../../../utils/testFixtureBuild'
import { jobOutputCases } from '../../../utils/jobOutputCases'
import { deploy } from '../../deploy/deploy'

let target: Target
let sasjs: SASjs
let authConfig: AuthConfig

describe('sasjs job execute with Viya', () => {
  beforeAll(async () => {
    dotenv.config()

    const timestamp = generateTimestamp()
    const targetName = `cli-tests-job-${timestamp}`

    target = createViyaFixtureTarget(
      targetName,
      process.env.VIYA_SERVER_URL,
      process.env
    )

    await createTestApp(__dirname, target.name)
    await copy(
      path.join(__dirname, 'testJob'),
      path.join(__dirname, target.name, 'sasjs', 'testJob')
    )
    await copy(
      path.join(__dirname, 'testServices'),
      path.join(__dirname, target.name, 'sasjs', 'testServices')
    )
    await buildTestFixture(target)
    await deploy(target, false)

    sasjs = createViyaFixtureAdapter(target, true)
    authConfig = await getAuthConfig(target)
    process.logger = new Logger(LogLevel.Off)
  })

  afterAll(async () => {
    await removeTestServerFolder(`/Public/app/cli-tests/${target.name}`, target)
    await removeTestApp(__dirname, target.name)
  })

  it('should submit a job for execution', async () => {
    await expect(
      executeWrapper({
        jobPath: `/Public/app/cli-tests/${target.name}/services/testJob/job`
      })
    ).toResolve()
  })

  it('should submit a job and wait for completion', async () => {
    await expect(
      executeWrapper({
        jobPath: `/Public/app/cli-tests/${target.name}/services/testJob/job`,
        waitForJob: true
      })
    ).toResolve()
  })

  it('should submit a job and wait for its output', async () => {
    await expect(
      executeWrapper({
        jobPath: `/Public/app/cli-tests/${target.name}/jobs/testJob/job`,
        waitForJob: true,
        output: true
      })
    ).toResolve()
  })

  it.each(jobOutputCases)('$title', async ({ run }) => {
    await run(process.projectDir, target.name, executeWrapper)
  })

  it('should submit a job and create a file with job log', async () => {
    const filePath = path.join(process.projectDir, 'job.log')

    await expect(
      executeWrapper({
        jobPath: `/Public/app/cli-tests/${target.name}/jobs/testJob/job`,
        logFile: path.join(process.projectDir, 'job.log')
      })
    ).toResolve()

    await expect(fileExists(filePath)).resolves.toEqual(true)
  })

  it(
    'should submit a job and create a file with job log having large log',
    async () => {
      const sourcePath = path.join(__dirname, 'testSource', 'source.json')
      const largeLogFileLines = 21 * 1000
      const filePath = path.join(process.projectDir, 'largeLogJob.log')

      await expect(
        executeWrapper({
          jobPath: 'jobs/testJob/largeLogJob',
          logFile: path.join(process.projectDir, 'largeLogJob.log'),
          source: sourcePath
        })
      ).toResolve()

      await expect(fileExists(filePath)).resolves.toEqual(true)

      const logContent = await readFile(filePath)
      let count = 0
      for (let i = 0; i < logContent.length; i++)
        if (logContent[i] === '\n') count++

      expect(count).toBeGreaterThan(largeLogFileLines)

      expect(/GLOBAL TEST_VAR_1 test_var_value_1/.test(logContent)).toEqual(
        true
      )
      expect(/GLOBAL TEST_VAR_2 test_var_value_2/.test(logContent)).toEqual(
        true
      )
    },
    30 * 60 * 1000
  )

  it('should submit a job and create a file with provided job log filename', async () => {
    const filePath = path.join(process.projectDir, 'mycustom.log')

    await expect(
      executeWrapper({
        jobPath: 'jobs/testJob/job',
        logFile: path.join(process.projectDir, 'mycustom.log')
      })
    ).toResolve()

    await expect(fileExists(filePath)).resolves.toEqual(true)
  })

  it('should submit a job and create a file with provided job log filename and path', async () => {
    const folderPath = path.join(process.projectDir, 'my/folder')
    const filePath = path.join(process.projectDir, 'my/folder/mycustom.log')

    await expect(
      executeWrapper({
        jobPath: 'jobs/testJob/job',
        logFile: path.join(process.projectDir, 'my/folder/mycustom.log')
      })
    ).toResolve()

    await expect(folderExists(folderPath)).resolves.toEqual(true)
    await expect(fileExists(filePath)).resolves.toEqual(true)
  })

  it('should submit a job and create a file with provided job log filename and status file', async () => {
    const folderPath = path.join(process.projectDir, 'my/folder')
    const filePath = path.join(process.projectDir, 'my/folder/mycustom.log')
    const filePathStatus = path.join(
      process.projectDir,
      'my/folder/testJob.status'
    )

    await expect(
      executeWrapper({
        jobPath: 'jobs/testJob/job',
        logFile: path.join(process.projectDir, 'my/folder/mycustom.log'),
        statusFile: path.join(process.projectDir, 'my/folder/testJob.status')
      })
    ).toResolve()

    await expect(folderExists(folderPath)).resolves.toEqual(true)
    await expect(fileExists(filePath)).resolves.toEqual(true)
    await expect(fileExists(filePathStatus)).resolves.toEqual(true)

    const statusContent = await readFile(filePathStatus)
    expect(statusContent).not.toEqual('')
    expect(statusContent.includes('Job Status: completed')).toEqual(true)
  })

  it("should submit a job that doesn't exist and create a status file", async () => {
    const folderPath = path.join(process.projectDir, 'my/folder')
    const filePathStatus = path.join(process.projectDir, 'my/folder/status.txt')

    jest.spyOn(process.logger, 'error')

    await expect(
      executeWrapper({
        jobPath: prefixAppLoc(target.appLoc, 'job-not-present'),
        waitForJob: true,
        statusFile: path.join(process.projectDir, 'my/folder/status.txt')
      })
    ).resolves.toEqual('Error: Job was not found.')

    await expect(folderExists(folderPath)).resolves.toEqual(true)
    await expect(fileExists(filePathStatus)).resolves.toEqual(true)

    expect(process.logger.error).toHaveBeenNthCalledWith(
      1,
      `An error has occurred when executing a job.
`,
      'Error: Job was not found.'
    )

    const statusContent = await readFile(filePathStatus)
    expect(statusContent).not.toEqual('')
    expect(
      statusContent.includes(
        'Job Status: Not Available\nDetails: Error: Job was not found.'
      )
    ).toEqual(true)
  })

  it('should submit a job that fails and create a status file', async () => {
    const folderPath = path.join(process.projectDir, 'my/folder')
    const filePathStatus = path.join(process.projectDir, 'my/folder/job.status')

    await expect(
      executeWrapper({
        jobPath: 'jobs/testJob/failingJob',
        waitForJob: true,
        statusFile: path.join(process.projectDir, 'my/folder/job.status')
      })
    ).toResolve()

    await expect(folderExists(folderPath)).resolves.toEqual(true)
    await expect(fileExists(filePathStatus)).resolves.toEqual(true)

    const statusContent = await readFile(filePathStatus)
    expect(statusContent).not.toEqual('')
    expect(statusContent.includes('Job Status: error')).toEqual(true)
  })

  it(`should submit a job that completes and return it's status`, async () => {
    const mockExit = mockProcessExit()

    await expect(
      executeWrapper({
        jobPath: 'jobs/testJob/job',
        waitForJob: true
      })
    ).toResolve()

    expect(mockExit).toHaveBeenCalledWith(0)
  })

  it(`should submit a job that completes with a warning and return it's status`, async () => {
    const mockExit = mockProcessExit()

    await expect(
      executeWrapper({
        jobPath: 'jobs/testJob/jobWithWarning',
        waitForJob: true
      })
    ).toResolve()

    expect(mockExit).toHaveBeenCalledWith(1)
  })

  it(`should submit a job that completes with ignored warning and return it's status`, async () => {
    const mockExit = mockProcessExit()

    await expect(
      executeWrapper({
        jobPath: 'jobs/testJob/jobWithWarning',
        waitForJob: true,
        ignoreWarnings: true
      })
    ).toResolve()

    expect(mockExit).toHaveBeenCalledWith(0)
  })

  it(`should submit a job that fails and return its status`, async () => {
    const mockExit = mockProcessExit()

    await expect(
      executeWrapper({
        jobPath: 'jobs/testJob/failingJob',
        waitForJob: true,
        logFile: path.join(process.projectDir, 'failingJob.log')
      })
    ).toResolve()

    expect(mockExit).toHaveBeenCalledWith(2)
    await expect(folderExists(process.projectDir)).resolves.toEqual(true)

    const logPath = path.join(process.projectDir, `failingJob.log`)

    await expect(fileExists(logPath)).resolves.toEqual(true)

    const logData = await readFile(logPath)

    expect(
      logData.match('ERROR: The %ABORT statement is not valid in open code.')
    ).toBeTruthy()
    expect(logData.match(/\* JobTerm end;$/gm)).toBeTruthy()
  })

  it(`should submit a job that does not exist and return it's status`, async () => {
    const mockExit = mockProcessExit()

    await expect(
      executeWrapper({
        jobPath: 'jobs/testJob/failingJob_DOES_NOT_EXIST',
        waitForJob: true
      })
    ).toResolve()

    expect(mockExit).toHaveBeenCalledWith(2)
  })

  it('should terminate the process if server could not get session status', async () => {
    const adapter = new SASjs({
      serverUrl: target.serverUrl,
      httpsAgentOptions: target.httpsAgentOptions,
      appLoc: target.appLoc,
      serverType: target.serverType
    })

    const mockExit = mockProcessExit()

    const errorMessage = `Could not get session state. Server responded with 304 whilst checking state: <sessionStateUrl>`

    const err = new NoSessionStateError(304, '<sessionStateUrl>', '')

    jest.spyOn(process.logger, 'error')
    jest.spyOn(process.logger, 'info')
    jest
      .spyOn(adapter, 'startComputeJob')
      .mockImplementation(() => Promise.reject(err))

    await expect(
      executeWrapper({
        adapter,
        jobPath: 'jobs/testJob/jobWithWarning'
      })
    ).toResolve()

    const terminationCode = 2

    expect(process.logger.info).toHaveBeenCalledWith(
      `Process will be terminated with the status code ${terminationCode}.`
    )
    expect(process.logger.error).toHaveBeenNthCalledWith(1, '', errorMessage)
    expect(mockExit).toHaveBeenCalledWith(terminationCode)
  })
})

interface executeWrapperParams {
  adapter?: SASjs
  jobPath: string
  waitForJob?: boolean
  output?: string | boolean
  logFile?: string
  statusFile?: string
  ignoreWarnings?: boolean
  source?: string
  streamLog?: boolean
}

const executeWrapper = async ({
  adapter = sasjs,
  jobPath,
  waitForJob = false,
  output = false,
  logFile = undefined,
  statusFile = undefined,
  ignoreWarnings = false,
  source = undefined,
  streamLog = false
}: executeWrapperParams) =>
  executeJobViya(
    adapter,
    authConfig,
    jobPath,
    target,
    waitForJob,
    output,
    logFile,
    statusFile,
    ignoreWarnings,
    source,
    streamLog
  )
