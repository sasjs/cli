import { Target, ServerType } from '@sasjs/utils'
import { executeJobViya } from '../internal/execute'
import { runWithExpectedExit } from './jobExitHarness'

const target = new Target({
  name: 'test',
  serverType: ServerType.SasViya,
  appLoc: '/test'
})

const runJob = (state: string, ignoreWarnings = false) =>
  executeJobViya(
    { startComputeJob: async () => ({ job: { state, links: [] } }) } as any,
    {} as any,
    '/test/job',
    target,
    true,
    false,
    undefined,
    undefined,
    ignoreWarnings,
    undefined,
    false
  )

describe('job exit harness', () => {
  it.each([
    ['completed', false, 0],
    ['warning', false, 1],
    ['warning', true, 0],
    ['error', false, 2],
    ['failed', false, 2]
  ])(
    'captures the first exit for %s (ignoreWarnings=%s)',
    async (state, ignoreWarnings, code) => {
      const original = process.exit
      await expect(
        runWithExpectedExit(() => runJob(state, ignoreWarnings), code)
      ).resolves.toBeUndefined()
      expect(process.exit).toBe(original)
    }
  )

  it('does not continue executing after exit', async () => {
    let continued = false
    await runWithExpectedExit(async () => {
      process.exit(0)
      continued = true
    }, 0)
    expect(continued).toBe(false)
  })

  it('rejects a later matching status when the first exit differs', async () => {
    await expect(
      runWithExpectedExit(async () => {
        process.exit(0)
        process.exit(1)
      }, 1)
    ).rejects.toThrow()
  })

  it('rejects an unexpected status instead of accepting any exit', async () => {
    await expect(
      runWithExpectedExit(() => runJob('warning'), 0)
    ).rejects.toThrow()
  })

  it('rejects an exit when none was expected', async () => {
    await expect(
      runWithExpectedExit(() => runJob('completed'))
    ).rejects.toThrow()
  })

  it('rejects when an expected exit never happens', async () => {
    await expect(runWithExpectedExit(async () => 'ok', 0)).rejects.toThrow()
  })

  it('preserves unrelated failures and restores process.exit', async () => {
    const original = process.exit
    const error = new Error('other failure')
    await expect(
      runWithExpectedExit(async () => {
        throw error
      }, 0)
    ).rejects.toBe(error)
    expect(process.exit).toBe(original)
  })
})
