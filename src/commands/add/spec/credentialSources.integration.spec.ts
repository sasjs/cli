import { spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const root = path.resolve(__dirname, '../../../..')

describe('Viya setup credential source isolation', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-sources-'))
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  function run(
    project: string,
    targetFile: string,
    shell: Record<string, string> = {},
    global = false,
    expected?: { client: string; secret: string }
  ) {
    fs.writeFileSync(path.join(dir, '.env'), project)
    fs.writeFileSync(path.join(dir, '.env.demo'), targetFile)
    const script = `
      process.projectDir = process.cwd();
      const {loadDotenv} = require(${JSON.stringify(path.join(root, 'src/utils/envProvenance.ts'))});
      loadDotenv('.env', 'project');
      const {getCredentialsInputForViya} = require(${JSON.stringify(path.join(root, 'src/commands/add/internal/input.ts'))});
      const {Target, ServerType} = require('@sasjs/utils');
      const {TargetScope} = require(${JSON.stringify(path.join(root, 'src/types/targetScope.ts'))});
      const target = new Target({name:'demo', serverType:ServerType.SasViya, appLoc:'/', authConfig:{client:'global-client',secret:'global-secret'}});
      const expected = ${JSON.stringify(expected || null)};
      getCredentialsInputForViya(target, ${global ? 'TargetScope.Global' : 'TargetScope.Local'}).then(x => { if (!expected || x.client !== expected.client || x.secret !== expected.secret) process.exit(8); console.log('pair matched'); }, () => process.exit(7));
    `
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: dir,
      TS_NODE_PROJECT: path.join(root, 'tsconfig.json'),
      NODE_PATH: path.join(root, 'node_modules'),
      ...shell
    }
    return spawnSync(
      process.execPath,
      ['-r', require.resolve('ts-node/register/transpile-only'), '-e', script],
      { cwd: dir, env, encoding: 'utf8', timeout: 30000 }
    )
  }

  it('refuses a partial project pair rather than borrowing target secret', () => {
    const result = run(
      'CLIENT=project-client\n',
      'CLIENT=target-client\nSECRET=target-secret\n'
    )
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(7)
    expect(result.stdout).not.toContain('target-secret')
  })
  it.each([
    [
      'CLIENT=project-client\nSECRET=project-secret\n',
      'CLIENT=target-client\nSECRET=target-secret\n',
      {},
      false,
      'project-client',
      'project-secret'
    ],
    [
      '',
      'CLIENT=target-client\nSECRET=target-secret\n',
      {},
      false,
      'target-client',
      'target-secret'
    ],
    [
      'CLIENT=project-client\nSECRET=project-secret\n',
      'CLIENT=target-client\nSECRET=target-secret\n',
      { CLIENT: 'shell-client', SECRET: 'shell-secret' },
      false,
      'shell-client',
      'shell-secret'
    ],
    [
      '',
      'CLIENT=target-client\nSECRET=target-secret\n',
      {},
      true,
      'global-client',
      'global-secret'
    ]
  ])(
    'selects a coherent pair from the highest priority source %#',
    (project, targetFile, shell, global, client, secret) => {
      const result = run(project, targetFile, shell, global, { client, secret })
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('pair matched')
      expect(result.stdout).not.toContain(client)
      expect(result.stdout).not.toContain(secret)
    }
  )
  it.each([
    [
      'SECRET=project-secret\n',
      'CLIENT=target-client\nSECRET=target-secret\n',
      {},
      false
    ],
    [
      'CLIENT=project-client\nSECRET=project-secret\n',
      'CLIENT=target-client\nSECRET=target-secret\n',
      { CLIENT: 'shell-client' },
      false
    ],
    ['', 'CLIENT=target-client\n', {}, false]
  ])(
    'rejects other partial sources %#',
    (project, targetFile, shell, global) => {
      const result = run(project, targetFile, shell, global)
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(7)
    }
  )
})
