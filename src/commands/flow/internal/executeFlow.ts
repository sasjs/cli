import SASjs, { PollOptions } from '@sasjs/adapter/node'
import { AuthConfig, Target } from '@sasjs/utils'
import {
  displayError,
  displaySuccess,
  millisecondsToDdHhMmSs,
  prefixAppLoc,
  persistTokensRefreshedByAdapter
} from '../../../utils'
import {
  saveLog,
  saveToCsv,
  normalizeFilePath,
  parseJobDetails,
  printError,
  generateFileName
} from '.'
import csvColumns from './csvColumns'
import { FlowWave, FlowWaveJob } from '../../../types'
import { FlowWaveJobStatus } from '../../../types/flow'
import {
  checkLog,
  LogCheckFailure,
  logCheckWantsVerdict
} from '../../../utils/logcheck'
import { freshJobLogToken } from '../../shared/freshJobLogToken'

interface executeFlowReturn {
  jobStatus: boolean
  flowStatus: { terminate: boolean; message: string }
}

export const executeFlow = async (
  flow: FlowWave,
  sasjs: SASjs,
  pollOptions: PollOptions,
  target: Target,
  authConfig: AuthConfig,
  csvFile: string
): Promise<executeFlowReturn> => {
  const logFolder: string = pollOptions.logFolderPath as string
  const flowName: string = flow.name!
  displaySuccess(`'${flowName}' flow started.`)

  let jobStatus = true,
    flowStatus = { terminate: false, message: '' }
  flow.execution = 'started'

  const jobs = flow.jobs.map(async (job: FlowWaveJob) => {
    const jobLocation: string = prefixAppLoc(
      target.appLoc,
      job.location
    ) as string

    displaySuccess(`'${job.location}' has been submitted for execution.`)

    let logName: string = ''

    if (pollOptions.streamLog) {
      logName = `${logFolder}/${generateFileName(flowName, jobLocation)}`
    }

    let submittedJob: any = await sasjs
      .startComputeJob(
        jobLocation,
        null,
        {
          contextName: target.contextName
        },
        authConfig,
        true,
        pollOptions,
        true,
        job.macroVars,
        undefined,
        persistTokensRefreshedByAdapter(target)
      )
      .catch(async (err: any) => {
        printError(job, flowName, err)

        if (
          typeof err === 'string' &&
          err.includes('Could not get session state')
        ) {
          flowStatus = {
            terminate: true,
            message: 'Flow has been terminated.'
          }
        }

        const savedLog = await Promise.resolve()
          .then(async () =>
            saveLog(
              err?.job?.links ?? [],
              flowName,
              jobLocation,
              logFolder,
              sasjs,
              target.serverUrl,
              await freshJobLogToken(sasjs, target, authConfig),
              1000000
            )
          )
          .catch((err) => {
            displayError(err, 'Error while saving log file.')
          })

        logName = savedLog?.fileName ? `${logFolder}/${savedLog.fileName}` : ''

        const predecessors = flow.predecessors?.length
          ? flow.predecessors
          : ['none']
        const data = [
          flowName,
          predecessors.join(' | '),
          jobLocation,
          'failure',
          logName,
          err?.message || ''
        ]
        await saveToCsv(csvFile, data, Object.values(csvColumns), 'id').catch(
          (err) => {
            displayError(err, 'Error while saving CSV file.')
          }
        )

        // after the report and the log file: a check that fails is still a job
        // someone has to find in the CSV, with its log on disk
        if (!savedLog?.fileName && (await logCheckWantsVerdict())) {
          throw new LogCheckFailure(
            `Unable to retrieve the SAS log for ${flowName}/${jobLocation}.`
          )
        }
        if (savedLog?.logText)
          await checkLog(savedLog.logText, `${flowName}/${jobLocation}`)

        job.status = FlowWaveJobStatus.Failure

        if (logName) {
          process.logger?.info(
            `Log file located at: ${normalizeFilePath(logName as string)}`
          )
        }

        if (
          flow.jobs.filter((j: FlowWaveJob) => j.hasOwnProperty('status'))
            .length === flow.jobs.length
        ) {
          displayError({}, `'${flowName}' flow failed!`)
          jobStatus = false
        }
      })

    if (submittedJob?.job) {
      submittedJob = submittedJob.job

      const details = parseJobDetails(submittedJob)

      // If the log was being streamed, it should already be present
      // at the specified log path, and its text never passes through here -
      // so a streamed flow is logged but not checked
      let jobLogText = ''
      let logUnavailable = false

      if (!pollOptions.streamLog) {
        const savedLog = await Promise.resolve()
          .then(async () =>
            saveLog(
              submittedJob.links,
              flowName,
              jobLocation,
              logFolder,
              sasjs,
              target.serverUrl,
              await freshJobLogToken(sasjs, target, authConfig),
              details?.lineCount
            )
          )
          .catch((err: any) => {
            displayError(err, 'Error while saving log file.')
          })

        logUnavailable = !savedLog?.fileName
        logName = savedLog?.fileName ? `${logFolder}/${savedLog.fileName}` : ''

        jobLogText = savedLog?.logText ?? ''
      }

      const predecessors = flow.predecessors?.length
        ? flow.predecessors
        : ['none']
      const data = [
        flowName,
        predecessors.join(' | '),
        jobLocation,
        submittedJob.state || 'failure',
        logName,
        details?.details
      ]
      await saveToCsv(csvFile, data, Object.values(csvColumns), 'id').catch(
        (err) => displayError(err, 'Error while saving CSV file.')
      )

      // after the report and the log file: a check that fails is still a job
      // someone has to find in the CSV, with its log on disk
      if (logUnavailable && (await logCheckWantsVerdict())) {
        throw new LogCheckFailure(
          `Unable to retrieve the SAS log for ${flowName}/${jobLocation}.`
        )
      }
      if (jobLogText) await checkLog(jobLogText, `${flowName}/${jobLocation}`)

      job.status =
        submittedJob.state === 'completed'
          ? 'success'
          : submittedJob.state || 'failure'

      if (job.status === 'success') {
        displaySuccess(
          `'${flowName}' flow's job located at: '${job.location}' completed.`
        )
      } else {
        displayError(
          {},
          `'${flowName}' flow's job located at: '${
            job.location
          }' failed with the status '${job.status}'.${
            job.status === 'running'
              ? ` Job had been aborted due to timeout(${millisecondsToDdHhMmSs(
                  pollOptions.maxPollCount * pollOptions.pollInterval
                )}).`
              : ''
          }`
        )
      }

      if (logName) {
        process.logger?.info(
          `Log file located at: ${normalizeFilePath(logName as string)}`
        )
      }

      if (
        flow.jobs.filter((j: FlowWaveJob) => j.status === 'success').length ===
        flow.jobs.length
      ) {
        displaySuccess(`'${flowName}' flow completed successfully!`)
      } else if (
        flow.jobs.filter((j: FlowWaveJob) => j.hasOwnProperty('status'))
          .length === flow.jobs.length
      ) {
        displayError({}, `'${flowName}' flow failed!`)
        jobStatus = false
      }
    }
  })

  // Each job must finish saving its own log and report before a rejection can
  // reach the command and end the process. Keep the original error's type.
  const outcomes = await Promise.all(
    jobs.map((job) =>
      job.then(
        () => ({ failed: false as const }),
        (error: unknown) => ({ failed: true as const, error })
      )
    )
  )
  const failures = outcomes.filter(
    (outcome): outcome is { failed: true; error: unknown } => outcome.failed
  )
  if (failures.length) {
    for (const failure of failures) displayError(failure.error)
    throw failures[0].error
  }

  flow.execution = 'finished'
  return { jobStatus, flowStatus }
}
