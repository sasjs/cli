import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { ServerType, Target } from '@sasjs/utils'
import { getAuthConfig, getGlobalRcFile, saveTokens } from '../config'

it('switches a local client-grant target to the saved user login', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sasjs-switch-local-'))
  const previousProjectDir = process.projectDir
  const target = new Target({
    name: 'demo',
    serverType: ServerType.SasViya,
    serverUrl: 'http://127.0.0.1:1',
    appLoc: '/Public/test',
    authConfig: {
      grantType: 'client_credentials',
      client: 'app',
      secret: 'secret'
    } as any
  })
  process.projectDir = dir
  mkdirSync(path.join(dir, 'sasjs'))
  writeFileSync(
    path.join(dir, 'sasjs', 'sasjsconfig.json'),
    JSON.stringify({ targets: [target.toJson()] })
  )
  try {
    await saveTokens('demo', 'user-access', 'user-refresh')
    const auth = await getAuthConfig(target)
    expect(auth.access_token).toBe('user-access')
    expect(auth.refresh_token).toBe('user-refresh')
    expect(auth.client).toBeUndefined()
  } finally {
    process.projectDir = previousProjectDir
    rmSync(dir, { recursive: true, force: true })
  }
})

it('switches a global client-grant target to the saved user login', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sasjs-switch-'))
  const previousHome = process.env.HOME
  const previousProjectDir = process.projectDir
  const previousGrant = process.env.GRANT_TYPE
  jest.spyOn(require('os'), 'homedir').mockReturnValue(dir)
  process.projectDir = dir
  delete process.env.GRANT_TYPE
  writeFileSync(
    path.join(dir, '.sasjsrc'),
    JSON.stringify({
      targets: [
        {
          name: 'demo',
          serverType: ServerType.SasViya,
          serverUrl: 'http://127.0.0.1:1',
          appLoc: '/Public/test',
          authConfig: {
            grantType: 'client_credentials',
            client: 'app',
            secret: 'secret'
          }
        }
      ]
    })
  )
  try {
    await saveTokens('demo', 'user-access', 'user-refresh')
    const saved = (await getGlobalRcFile()).targets[0]
    expect(saved.authConfig.grantType).toBe('password')
    expect(saved.authConfig.client).toBeUndefined()
    const auth = await getAuthConfig(new Target(saved))
    expect(auth.access_token).toBe('user-access')
    expect(auth.refresh_token).toBe('user-refresh')
  } finally {
    process.env.HOME = previousHome
    process.projectDir = previousProjectDir
    if (previousGrant === undefined) delete process.env.GRANT_TYPE
    else process.env.GRANT_TYPE = previousGrant
    rmSync(dir, { recursive: true, force: true })
  }
})
