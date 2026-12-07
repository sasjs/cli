import fs from 'fs'
import path from 'path'
import { fileExists, folderExists } from '@sasjs/utils'

type Execute = (options: {
  jobPath: string
  waitForJob?: boolean
  output?: string | boolean
  logFile?: string
}) => Promise<unknown>

export const jobOutputCases = [
  {
    id: 'output',
    title: 'should submit a job and create a file with job output',
    run: async (
      projectDir: string,
      targetName: string,
      executeWrapper: Execute
    ) => {
      const folderPath = path.join(projectDir, 'testOutput')
      const filePath = path.join(projectDir, 'testOutput/output.json')

      await fs.promises.rm(filePath, { force: true })
      await expect(
        executeWrapper({
          jobPath: `/Public/app/cli-tests/${targetName}/jobs/testJob/job`,
          output: 'testOutput'
        })
      ).toResolve()

      await expect(folderExists(folderPath)).resolves.toEqual(true)
      if (!(await fileExists(filePath)))
        throw new Error('Job output was not created')
    }
  },
  {
    id: 'wait',
    title: 'should submit a job and create a file with job output and wait',
    run: async (
      projectDir: string,
      targetName: string,
      executeWrapper: Execute
    ) => {
      const folderPath = path.join(projectDir, 'testOutput')
      const filePath = path.join(projectDir, 'testOutput/output.json')

      await fs.promises.rm(filePath, { force: true })
      await expect(
        executeWrapper({
          jobPath: `/Public/app/cli-tests/${targetName}/jobs/testJob/job`,
          waitForJob: true,
          output: 'testOutput'
        })
      ).toResolve()

      await expect(folderExists(folderPath)).resolves.toEqual(true)
      if (!(await fileExists(filePath)))
        throw new Error('Job output was not created')
    }
  },
  {
    id: 'log',
    title:
      'should submit a job and create a file with job output, log and auto-wait',
    run: async (
      projectDir: string,
      targetName: string,
      executeWrapper: Execute
    ) => {
      const folderPathOutput = path.join(projectDir, 'testOutput')
      const filePathOutput = path.join(projectDir, 'testOutput/output.json')

      const filePathLog = path.join(projectDir, 'testLog.txt')

      await fs.promises.rm(filePathOutput, { force: true })
      await fs.promises.rm(filePathLog, { force: true })
      await expect(
        executeWrapper({
          jobPath: `/Public/app/cli-tests/${targetName}/jobs/testJob/job`,
          waitForJob: true,
          output: 'testOutput',
          logFile: path.join(projectDir, 'testLog.txt')
        })
      ).toResolve()

      await expect(folderExists(folderPathOutput)).resolves.toEqual(true)
      if (!(await fileExists(filePathOutput)))
        throw new Error('Job output was not created')

      if (!(await fileExists(filePathLog)))
        throw new Error('Job log was not created')
    }
  }
]
