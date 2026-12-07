import fs from 'fs'
import os from 'os'
import path from 'path'
import { jobOutputCases } from '../jobOutputCases'

test('covers output, wait and log variants', () => {
  expect(jobOutputCases.map(({ id }) => id)).toEqual(
    expect.arrayContaining(['output', 'wait', 'log'])
  )
})

test.each(jobOutputCases)(
  '$id requires fresh job output',
  async ({ id, run }) => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-output-'))
    try {
      fs.mkdirSync(path.join(projectDir, 'testOutput'))
      fs.writeFileSync(path.join(projectDir, 'testOutput/output.json'), 'stale')
      const noOutput = async () => {
        fs.writeFileSync(path.join(projectDir, 'testLog.txt'), 'log')
      }
      await expect(run(projectDir, 'fixture', noOutput)).rejects.toThrow(
        'Job output was not created'
      )
      expect(
        fs.existsSync(path.join(projectDir, 'testOutput/output.json'))
      ).toBe(false)
      const newOutput = async () => {
        await noOutput()
        fs.writeFileSync(path.join(projectDir, 'testOutput/output.json'), 'new')
      }
      await expect(
        run(projectDir, 'fixture', newOutput)
      ).resolves.toBeUndefined()
      expect(
        fs.readFileSync(path.join(projectDir, 'testOutput/output.json'), 'utf8')
      ).toBe('new')
      if (id === 'log') {
        fs.writeFileSync(path.join(projectDir, 'testLog.txt'), 'stale log')
        const outputWithoutLog = async () => {
          fs.writeFileSync(
            path.join(projectDir, 'testOutput/output.json'),
            'new'
          )
        }
        await expect(
          run(projectDir, 'fixture', outputWithoutLog)
        ).rejects.toThrow('Job log was not created')
        expect(fs.existsSync(path.join(projectDir, 'testLog.txt'))).toBe(false)
      }
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true })
    }
  }
)
