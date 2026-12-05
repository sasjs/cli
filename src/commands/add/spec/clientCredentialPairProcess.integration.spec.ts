import { spawn } from 'child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import os from 'os'
import path from 'path'

it.each([
  [
    'shell and target',
    { CLIENT: 'shell-client' },
    '',
    'CLIENT=file-client\nSECRET=file-secret\n'
  ],
  [
    'project and target',
    {},
    'CLIENT=project-client\n',
    'CLIENT=file-client\nSECRET=file-secret\n'
  ]
])(
  'does not mix an incomplete %s credential pair in the CLI',
  async (_case, environment, project, targetFile) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'sasjs-pair-cli-'))
    mkdirSync(path.join(dir, 'sasjs'))
    writeFileSync(
      path.join(dir, 'sasjs', 'sasjsconfig.json'),
      JSON.stringify({
        targets: [
          {
            name: 'demo',
            serverType: 'SASVIYA',
            serverUrl: 'http://127.0.0.1:1',
            appLoc: '/Public/test'
          }
        ]
      })
    )
    writeFileSync(path.join(dir, '.env'), project)
    writeFileSync(path.join(dir, '.env.demo'), targetFile)
    try {
      const result = await new Promise<{ code: number | null; output: string }>(
        (resolve, reject) => {
          const child = spawn(
            process.execPath,
            [
              path.resolve(__dirname, '../../../../build/index.js'),
              'add',
              'cred',
              '-t',
              'demo',
              '--grant-type',
              'client_credentials'
            ],
            {
              cwd: dir,
              env: {
                PATH: process.env.PATH,
                HOME: dir,
                USERPROFILE: dir,
                TMPDIR: process.env.TMPDIR,
                ...environment
              }
            }
          )
          let output = ''
          child.stdout.on('data', (data) => (output += data))
          child.stderr.on('data', (data) => (output += data))
          child.on('error', reject)
          child.on('close', (code) => resolve({ code, output }))
        }
      )
      expect(result.code).not.toBe(0)
      expect(result.output).toContain(
        'Set CLIENT and SECRET for non-interactive client credentials.'
      )
      expect(readFileSync(path.join(dir, '.env.demo'), 'utf8')).toBe(targetFile)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
