import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as http from 'http'
import { spawn } from 'child_process'

const root = path.resolve(__dirname, '../../..')
const keys = ['GRANT_TYPE', 'CLIENT', 'SECRET', 'ACCESS_TOKEN', 'REFRESH_TOKEN']

// Start the real CLI (including its import graph and target loader) in a fresh
// process. Replace only the job execution boundary; OAuth still uses HTTP.
async function invoke(
  dir: string,
  home: string,
  extraEnv: Record<string, string> = {}
) {
  const script = `
    const request = require(${JSON.stringify(path.join(root, 'src/commands/request/request.ts'))});
    request.runSasJob = async (target, local, job, data, config, auth) => {
      console.log('AUTH_RESULT=' + JSON.stringify(auth));
      await require(${JSON.stringify(path.join(root, 'src/utils/config.ts'))}).persistTokensRefreshedByAdapter(target)({access_token:'adapter-token',refresh_token:''});
      return true;
    };
    require(${JSON.stringify(path.join(root, 'src/cli.ts'))}).cli(['node', 'sasjs', 'request', '/job', '-t', 'demo']);
  `
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    TS_NODE_PROJECT: path.join(root, 'tsconfig.json'),
    ...extraEnv
  }
  for (const key of keys) if (!(key in extraEnv)) delete env[key]
  return await new Promise<{ code: number | null; output: string }>(
    (resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          '-r',
          require.resolve('ts-node/register/transpile-only'),
          '-e',
          script
        ],
        { cwd: dir, env }
      )
      let output = ''
      child.stdout.on('data', (chunk) => (output += chunk))
      child.stderr.on('data', (chunk) => (output += chunk))
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, output }))
    }
  )
}

describe('project dotenv identity at CLI startup', () => {
  let dir: string, home: string, server: http.Server, url: string
  let requests: { authorization?: string; body: string }[]
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-env-'))
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'project-env-home-'))
    requests = []
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (part) => (body += part))
      req.on('end', () => {
        requests.push({ authorization: req.headers.authorization, body })
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify({ access_token: 'service-token', expires_in: 3600 })
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(server.address() as any).port}`
  })
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  })
  function setupTarget(authConfig?: object) {
    fs.mkdirSync(path.join(dir, 'sasjs'))
    fs.writeFileSync(
      path.join(dir, 'sasjs/sasjsconfig.json'),
      JSON.stringify({
        targets: [
          {
            name: 'demo',
            serverType: 'SASVIYA',
            serverUrl: url,
            appLoc: '/app',
            authConfig
          }
        ]
      })
    )
    fs.writeFileSync(
      path.join(dir, '.env'),
      'GRANT_TYPE=client_credentials\nCLIENT=project-client\nSECRET=project-secret\n'
    )
  }
  it('selects the project service bundle over stored local user credentials without overwriting them', async () => {
    setupTarget({
      client: 'user-client',
      secret: 'user-secret',
      access_token: 'user-token',
      refresh_token: 'user-refresh'
    })
    const file = path.join(dir, '.env.demo')
    const before =
      'CLIENT=user-client\nSECRET=user-secret\nACCESS_TOKEN=user-token\nREFRESH_TOKEN=user-refresh\n'
    fs.writeFileSync(file, before)
    const result = await invoke(dir, home)
    if (result.code !== 0) throw new Error(result.output)
    expect(result.output).toContain('"grantType":"client_credentials"')
    expect(result.output).toContain('"access_token":"service-token"')
    expect(requests).toEqual([
      {
        authorization: `Basic ${Buffer.from('project-client:project-secret').toString('base64')}`,
        body: 'grant_type=client_credentials'
      }
    ])
    expect(fs.readFileSync(file, 'utf8')).toBe(before)
  })
  it('does not persist a project service bundle when no target credentials exist', async () => {
    setupTarget()
    const result = await invoke(dir, home)
    if (result.code !== 0) throw new Error(result.output)
    expect(result.output).toContain('"grantType":"client_credentials"')
    expect(fs.existsSync(path.join(dir, '.env.demo'))).toBe(false)
  })
  it('does not complete an explicit shell grant using project credentials', async () => {
    setupTarget({
      client: 'stored',
      secret: 'stored-secret',
      access_token: 'user-token'
    })
    const result = await invoke(dir, home, { GRANT_TYPE: 'client_credentials' })
    expect(result.code).not.toBe(0)
    expect(result.output).toContain(
      'requires a Viya target, client ID and secret'
    )
    expect(requests).toEqual([])
  })
  it('rejects an incomplete project service identity rather than borrowing target credentials', async () => {
    setupTarget({
      client: 'stored',
      secret: 'stored-secret',
      access_token: 'user-token'
    })
    fs.writeFileSync(
      path.join(dir, '.env'),
      'GRANT_TYPE=client_credentials\nCLIENT=project-client\n'
    )
    fs.writeFileSync(
      path.join(dir, '.env.demo'),
      'CLIENT=stored\nSECRET=stored-secret\nACCESS_TOKEN=user-token\n'
    )
    const result = await invoke(dir, home)
    expect(result.code).not.toBe(0)
    expect(result.output).toContain(
      'requires a Viya target, client ID and secret'
    )
    expect(requests).toEqual([])
  })
  it('selects project identity over a global user and leaves both stores unchanged', async () => {
    setupTarget()
    const localFile = path.join(dir, 'sasjs/sasjsconfig.json')
    fs.writeFileSync(localFile, JSON.stringify({ targets: [] }))
    const globalFile = path.join(home, '.sasjsrc')
    const before = JSON.stringify({
      targets: [
        {
          name: 'demo',
          serverType: 'SASVIYA',
          serverUrl: url,
          appLoc: '/app',
          authConfig: {
            access_token: 'global-user',
            refresh_token: 'global-refresh'
          }
        }
      ]
    })
    fs.writeFileSync(globalFile, before)
    const targetFile = path.join(dir, '.env.demo')
    const stale =
      'GRANT_TYPE=client_credentials\nCLIENT=stale\nSECRET=stale-secret\nACCESS_TOKEN=stale-token\n'
    fs.writeFileSync(targetFile, stale)
    const result = await invoke(dir, home)
    if (result.code !== 0) throw new Error(result.output)
    expect(result.output).toContain('"access_token":"service-token"')
    expect(requests).toEqual([
      {
        authorization: `Basic ${Buffer.from('project-client:project-secret').toString('base64')}`,
        body: 'grant_type=client_credentials'
      }
    ])
    expect(fs.readFileSync(globalFile, 'utf8')).toBe(before)
    expect(fs.readFileSync(targetFile, 'utf8')).toBe(stale)
  })
  it('keeps the global user identity when only a stale target dotenv specifies a service grant', async () => {
    setupTarget()
    fs.unlinkSync(path.join(dir, '.env'))
    fs.writeFileSync(
      path.join(dir, 'sasjs/sasjsconfig.json'),
      JSON.stringify({ targets: [] })
    )
    const globalFile = path.join(home, '.sasjsrc')
    const before = JSON.stringify({
      targets: [
        {
          name: 'demo',
          serverType: 'SASVIYA',
          serverUrl: url,
          appLoc: '/app',
          authConfig: {
            access_token: 'global-user',
            refresh_token: 'global-refresh'
          }
        }
      ]
    })
    fs.writeFileSync(globalFile, before)
    const targetFile = path.join(dir, '.env.demo')
    const stale =
      'GRANT_TYPE=client_credentials\nCLIENT=stale\nSECRET=stale-secret\nACCESS_TOKEN=stale-token\n'
    fs.writeFileSync(targetFile, stale)
    const result = await invoke(dir, home)
    if (result.code !== 0) throw new Error(result.output)
    expect(result.output).toContain('"access_token":"global-user"')
    expect(result.output).not.toContain('"grantType"')
    expect(requests).toEqual([])
    // The synthetic adapter callback represents a rotated user pair, not a service credential.
    const saved = JSON.parse(fs.readFileSync(globalFile, 'utf8'))
    expect(saved.targets[0].authConfig.grantType).toBeUndefined()
    expect(fs.readFileSync(targetFile, 'utf8')).toBe(stale)
  })
  it('uses the full shell identity in preference to project and stored bundles', async () => {
    setupTarget({ access_token: 'stored-user' })
    fs.writeFileSync(
      path.join(dir, '.env.demo'),
      'CLIENT=stored\nSECRET=stored-secret\nACCESS_TOKEN=stored-user\n'
    )
    const result = await invoke(dir, home, {
      GRANT_TYPE: 'client_credentials',
      CLIENT: 'shell-client',
      SECRET: 'shell-secret'
    })
    if (result.code !== 0) throw new Error(result.output)
    expect(result.output).toContain('"access_token":"service-token"')
    expect(requests).toEqual([
      {
        authorization: `Basic ${Buffer.from('shell-client:shell-secret').toString('base64')}`,
        body: 'grant_type=client_credentials'
      }
    ])
  })
  it('uses and persists a local target service bundle when the project has no identity', async () => {
    setupTarget({ access_token: 'stale-user' })
    fs.unlinkSync(path.join(dir, '.env'))
    const file = path.join(dir, '.env.demo')
    fs.writeFileSync(
      file,
      'GRANT_TYPE=client_credentials\nCLIENT=target-client\nSECRET=target-secret\n'
    )
    const result = await invoke(dir, home)
    if (result.code !== 0) throw new Error(result.output)
    expect(result.output).toContain('"access_token":"service-token"')
    expect(requests).toEqual([
      {
        authorization: `Basic ${Buffer.from('target-client:target-secret').toString('base64')}`,
        body: 'grant_type=client_credentials'
      }
    ])
    expect(require('dotenv').parse(fs.readFileSync(file))).toMatchObject({
      GRANT_TYPE: 'client_credentials',
      CLIENT: 'target-client',
      ACCESS_TOKEN: 'adapter-token'
    })
  })
  it('selects a project dotenv from the parent when invoked in a subdirectory', async () => {
    setupTarget({ access_token: 'user-token' })
    const subdir = path.join(dir, 'sub')
    fs.mkdirSync(subdir)
    const result = await invoke(subdir, home)
    if (result.code !== 0) throw new Error(result.output)
    expect(result.output).toContain('"grantType":"client_credentials"')
    expect(result.output).toContain('"access_token":"service-token"')
    expect(fs.existsSync(path.join(dir, '.env.demo'))).toBe(false)
  })
})
