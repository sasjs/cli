import http from 'http'
import { AddressInfo } from 'net'
import { spawn } from 'child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import os from 'os'
import path from 'path'

it.each([
  [
    'project',
    'local',
    {},
    'CLIENT=project-client\nSECRET=project-secret\n',
    'CLIENT=file-client\nSECRET=file-secret\n',
    'project-client:project-secret'
  ],
  [
    'target file',
    'local',
    {},
    '',
    'CLIENT=file-client\nSECRET=file-secret\n',
    'file-client:file-secret'
  ],
  [
    'global config',
    'global',
    {},
    '',
    'CLIENT=file-client\nSECRET=file-secret\n',
    'config-client:config-secret'
  ]
])(
  'uses the complete %s pair in the spawned CLI',
  async (_label, scope, environment, project, targetFile, expected) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'sasjs-pair-source-'))
    const seen: Array<string | undefined> = []
    const server = http.createServer((req, res) => {
      seen.push(req.headers.authorization)
      req.resume()
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ access_token: 'token', expires_in: 3600 }))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const target = {
      name: 'demo',
      serverType: 'SASVIYA',
      serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      appLoc: '/Public/test',
      ...(scope === 'global'
        ? { authConfig: { client: 'config-client', secret: 'config-secret' } }
        : {})
    }
    if (scope === 'local') {
      mkdirSync(path.join(dir, 'sasjs'))
      writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [target] })
      )
    } else
      writeFileSync(
        path.join(dir, '.sasjsrc'),
        JSON.stringify({ targets: [target] })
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
      expect(result.code).toBe(0)
      expect(seen).toEqual([
        `Basic ${Buffer.from(expected).toString('base64')}`
      ])
      if (scope === 'local')
        expect(readFileSync(path.join(dir, '.env.demo'), 'utf8')).toContain(
          'GRANT_TYPE=client_credentials'
        )
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
