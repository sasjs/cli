import { spawnSync } from 'child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'

describe('Viya servicepack deployment with the installed adapter', () => {
  it.each(['servicepack-force', 'servicepack-default', 'deploy'])(
    'honours forced deployment for %s through the real CLI',
    (mode) => {
      const project = mkdtempSync(path.join(os.tmpdir(), 'forced-viya-'))
      try {
        mkdirSync(path.join(project, 'sasjs'))
        writeFileSync(
          path.join(project, 'sasjs', 'sasjsconfig.json'),
          JSON.stringify({
            defaultTarget: 'test',
            targets: [
              {
                name: 'test',
                serverType: 'SASVIYA',
                serverUrl: 'http://127.0.0.1:1',
                appLoc: '/Public/app'
              }
            ]
          })
        )
        writeFileSync(
          path.join(project, 'pack.json'),
          JSON.stringify({ members: [] })
        )
        mkdirSync(path.join(project, 'sasjsbuild'))
        writeFileSync(
          path.join(project, 'sasjsbuild', 'test.json'),
          JSON.stringify({ members: [] })
        )
        const events = path.join(project, 'events.json')
        const result = spawnSync(
          process.execPath,
          [
            '-r',
            require.resolve('ts-node/register/transpile-only'),
            path.join(__dirname, 'forcedViya.fixture.cjs'),
            ...(mode === 'deploy'
              ? ['deploy', '-t', 'test']
              : [
                  'servicepack',
                  'deploy',
                  '-s',
                  'pack.json',
                  '-t',
                  'test',
                  ...(mode === 'servicepack-force' ? ['--force'] : [])
                ])
          ],
          {
            cwd: project,
            env: {
              ...process.env,
              HOME: project,
              SASJS_CLI_TEST_ROOT: process.cwd(),
              SASJS_CLI_EVENTS: events,
              TS_NODE_PROJECT: path.join(process.cwd(), 'tsconfig.json')
            },
            encoding: 'utf8',
            timeout: 30000
          }
        )
        expect(result.error).toBeUndefined()
        expect({
          status: result.status,
          output: result.stdout + result.stderr
        }).toEqual(expect.objectContaining({ status: 0 }))
        expect(JSON.parse(readFileSync(events, 'utf8'))).toEqual(
          mode !== 'servicepack-default'
            ? [
                {
                  operation: 'recycle',
                  appLoc: '/Public/app',
                  token: 'fixture-token'
                },
                {
                  operation: 'create',
                  name: 'app',
                  parent: '/Public',
                  parentUri:
                    '/folders/folders/22222222-2222-4222-8222-222222222222',
                  token: 'fixture-token',
                  force: false
                }
              ]
            : []
        )
      } finally {
        rmSync(project, { recursive: true, force: true })
      }
    }
  )
})
