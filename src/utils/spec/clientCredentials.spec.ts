import { ServerType, Target } from '@sasjs/utils'
import {
  getAuthConfig,
  persistTokensRefreshedByAdapter,
  saveTokens
} from '../config'
import * as http from 'http'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as auth from '../auth'

describe('client credentials authentication', () => {
  it('returns absolute expiry for an opaque token and rejects missing TTL', async () => {
    let withTtl = true
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify(
          withTtl
            ? { access_token: 'opaque', expires_in: 23 }
            : { access_token: 'opaque' }
        )
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const target = new Target({
      name: 'expiry',
      serverType: ServerType.SasViya,
      serverUrl: `http://127.0.0.1:${(server.address() as any).port}`,
      appLoc: '/'
    })
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000000)
    try {
      expect(
        await auth.getClientCredentialsToken(target, 'client', 'secret')
      ).toEqual({ access_token: 'opaque', accessTokenExpiresAt: 1023000 })
      withTtl = false
      await expect(
        auth.getClientCredentialsToken(target, 'client', 'secret')
      ).rejects.toThrow(/token request failed/i)
    } finally {
      clock.mockRestore()
      server.close()
    }
  })
  it('keeps an explicit authorization-code grant with its own token bundle', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-code-'))
    const old = process.projectDir,
      oldAccess = process.env.ACCESS_TOKEN
    const oldIsTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    try {
      Object.defineProperty(process.stdin, 'isTTY', {
        configurable: true,
        value: false
      })
      process.projectDir = dir
      process.env.ACCESS_TOKEN = 'other-user-token'
      const target = new Target({
        name: 'bundle-code',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/',
        authConfig: {
          grantType: 'authorization_code',
          client: 'my-client',
          secret: 'my-secret'
        } as any
      })
      await expect(getAuthConfig(target)).rejects.toThrow(
        'Authorization code authentication requires an interactive TTY.'
      )
    } finally {
      if (oldIsTTY) Object.defineProperty(process.stdin, 'isTTY', oldIsTTY)
      else delete (process.stdin as any).isTTY
      process.projectDir = old
      if (oldAccess === undefined) delete process.env.ACCESS_TOKEN
      else process.env.ACCESS_TOKEN = oldAccess
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('prefers explicit process client credentials as a complete bundle over config user tokens', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'process-bundle-'))
    const old = {
      dir: process.projectDir,
      grant: process.env.GRANT_TYPE,
      client: process.env.CLIENT,
      secret: process.env.SECRET
    }
    try {
      process.projectDir = dir
      fs.mkdirSync(path.join(dir, 'sasjs'))
      fs.writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [{ name: 'bundle' }] })
      )
      process.env.GRANT_TYPE = 'client_credentials'
      process.env.CLIENT = 'service-client'
      process.env.SECRET = 'service-secret'
      const mint = jest
        .spyOn(auth, 'getClientCredentialsToken')
        .mockResolvedValue({
          access_token: 'service-token',
          accessTokenExpiresAt: Date.now() + 3600000
        })
      const target = new Target({
        name: 'bundle',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/',
        authConfig: {
          client: 'user-client',
          secret: 'user-secret',
          access_token: 'user-token'
        }
      })
      const result = await getAuthConfig(target)
      expect(result).toMatchObject({
        client: 'service-client',
        access_token: 'service-token',
        grantType: 'client_credentials'
      })
      expect(mint).toHaveBeenCalledWith(
        target,
        'service-client',
        'service-secret'
      )
      expect(fs.existsSync(path.join(dir, '.env.bundle'))).toBe(false)
      await persistTokensRefreshedByAdapter(target)({
        access_token: 'renewed',
        refresh_token: ''
      })
      expect(fs.existsSync(path.join(dir, '.env.bundle'))).toBe(false)
    } finally {
      process.projectDir = old.dir
      for (const [key, value] of Object.entries({
        GRANT_TYPE: old.grant,
        CLIENT: old.client,
        SECRET: old.secret
      }))
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('does not fill missing explicit service credentials from a loaded dotenv identity', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'incomplete-env-'))
    const keys = ['CLIENT', 'SECRET', 'GRANT_TYPE']
    const old = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
    const oldDir = process.projectDir
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(dir)
    try {
      keys.forEach((key) => delete process.env[key])
      process.projectDir = dir
      fs.writeFileSync(
        path.join(dir, '.env.target'),
        'CLIENT=stored-client\nSECRET=stored-secret\n'
      )
      await require('../loadEnvVariables').loadTargetEnvVariables('target')
      process.env.GRANT_TYPE = 'client_credentials'
      process.env.CLIENT = 'ci-client'
      const target = new Target({
        name: 'target',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/'
      })
      await expect(getAuthConfig(target)).rejects.toThrow(
        /requires a Viya target, client ID and secret/
      )
    } finally {
      cwd.mockRestore()
      process.projectDir = oldDir
      for (const key of keys) {
        if (old[key] === undefined) delete process.env[key]
        else process.env[key] = old[key]
      }
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a process-only service grant lacking its own credentials', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'incomplete-grant-'))
    const old = {
      dir: process.projectDir,
      grant: process.env.GRANT_TYPE,
      client: process.env.CLIENT,
      secret: process.env.SECRET
    }
    try {
      process.projectDir = dir
      process.env.GRANT_TYPE = 'client_credentials'
      delete process.env.CLIENT
      delete process.env.SECRET
      const target = new Target({
        name: 'incomplete',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/',
        authConfig: { access_token: 'user-token' }
      })
      await expect(getAuthConfig(target)).rejects.toThrow(/client/i)
    } finally {
      process.projectDir = old.dir
      for (const [key, value] of Object.entries({
        GRANT_TYPE: old.grant,
        CLIENT: old.client,
        SECRET: old.secret
      }))
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('does not combine a process grant with a configured user token', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-'))
    const old = process.projectDir,
      oldGrant = process.env.GRANT_TYPE
    try {
      process.projectDir = dir
      fs.mkdirSync(path.join(dir, 'sasjs'))
      fs.writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [{ name: 'bundle' }] })
      )
      process.env.GRANT_TYPE = 'client_credentials'
      const target = new Target({
        name: 'bundle',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/',
        authConfig: { access_token: 'user-token' }
      })
      await expect(getAuthConfig(target)).rejects.toThrow(/client/i)
    } finally {
      process.projectDir = old
      if (oldGrant === undefined) delete process.env.GRANT_TYPE
      else process.env.GRANT_TYPE = oldGrant
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('creates and rewrites credential files with owner-only permissions even with a permissive umask', async () => {
    if (process.platform === 'win32') return
    const { createEnvFileForViya } = require('../../commands/add/addCredential')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secure-creds-'))
    const oldDir = process.projectDir
    const oldMask = process.umask(0)
    const home = jest.spyOn(require('os'), 'homedir').mockReturnValue(dir)
    try {
      process.projectDir = dir
      fs.mkdirSync(path.join(dir, 'sasjs'))
      fs.writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [{ name: 'local' }] })
      )
      await createEnvFileForViya('local', 'client', 'secret', 'token', '')
      const file = path.join(dir, '.env.local')
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      fs.chmodSync(file, 0o644)
      await saveTokens('local', 'token2', '', 'client', 'secret')
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      fs.writeFileSync(
        path.join(dir, '.sasjsrc'),
        JSON.stringify({
          targets: [
            {
              name: 'global',
              serverType: 'SASVIYA',
              serverUrl: 'https://example.invalid',
              appLoc: '/'
            }
          ]
        })
      )
      fs.chmodSync(path.join(dir, '.sasjsrc'), 0o644)
      await saveTokens('global', 'global-token', '', 'client', 'secret')
      expect(fs.statSync(path.join(dir, '.sasjsrc')).mode & 0o777).toBe(0o600)
    } finally {
      home.mockRestore()
      process.umask(oldMask)
      process.projectDir = oldDir
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('safely persists client secret via token rotation', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dotenv-rotation-'))
    const old = process.projectDir
    try {
      process.projectDir = dir
      fs.mkdirSync(path.join(dir, 'sasjs'))
      fs.writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [{ name: 'grant-test' }] })
      )
      await saveTokens(
        'grant-test',
        'token',
        '',
        'client',
        'prefix#secret',
        'client_credentials'
      )
      const parsed = require('dotenv').parse(
        fs.readFileSync(path.join(dir, '.env.grant-test'))
      )
      expect(parsed.SECRET).toBe('prefix#secret')
      await expect(
        saveTokens(
          'grant-test',
          'token',
          '',
          'client',
          'bad\nACCESS_TOKEN=other',
          'client_credentials'
        )
      ).rejects.toThrow(/unsupported/i)
      expect(
        require('dotenv').parse(
          fs.readFileSync(path.join(dir, '.env.grant-test'))
        ).SECRET
      ).toBe('prefix#secret')
    } finally {
      process.projectDir = old
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('treats TLS and network probe failures as unknown for both grants', async () => {
    const server = http.createServer((_req, res) => {
      res.destroy()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const target = new Target({
        name: 'probe',
        serverType: ServerType.SasViya,
        serverUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        appLoc: '/test'
      })
      expect(await auth.discoverViyaGrants(target, 'client', 'secret')).toEqual(
        { client_credentials: 'unknown', authorization_code: 'unknown' }
      )
    } finally {
      server.close()
    }
  })
  it('rejects an unrecognized persisted grant instead of switching identities', async () => {
    process.projectDir = process.cwd()
    const target = new Target({
      name: 'grant-test',
      serverType: ServerType.SasViya,
      serverUrl: 'https://example.invalid',
      appLoc: '/test',
      authConfig: {
        client: 'client',
        secret: 'secret',
        access_token: 'opaque',
        grantType: 'client_credential'
      } as any
    })
    await expect(getAuthConfig(target)).rejects.toThrow(/grant/i)
  })
  it('treats failed client authentication as unknown even if the other probe reports invalid_grant', async () => {
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        res.writeHead(body.includes('client_credentials') ? 401 : 400, {
          'content-type': 'application/json'
        })
        res.end(
          JSON.stringify({
            error: body.includes('client_credentials')
              ? 'invalid_client'
              : 'invalid_grant'
          })
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const target = new Target({
        name: 'probe',
        serverType: ServerType.SasViya,
        serverUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        appLoc: '/test'
      })
      expect(await auth.discoverViyaGrants(target, 'client', 'secret')).toEqual(
        { client_credentials: 'unknown', authorization_code: 'unknown' }
      )
    } finally {
      server.close()
    }
  })
  it('does not disclose client secrets or server response bodies on token failure', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'secret-value access-value' }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const target = new Target({
        name: 'probe',
        serverType: ServerType.SasViya,
        serverUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        appLoc: '/test'
      })
      await expect(
        auth.getClientCredentialsToken(target, 'client', 'secret-value')
      ).rejects.toThrow(
        /^Client credentials token request failed\. Check the client credentials and server configuration\.$/
      )
    } finally {
      server.close()
    }
  })
  it('discovers supported and unsupported grants without logging server responses', async () => {
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        res.writeHead(body.includes('client_credentials') ? 200 : 400, {
          'content-type': 'application/json'
        })
        res.end(
          JSON.stringify(
            body.includes('client_credentials')
              ? { access_token: 'private-token' }
              : { error: 'unauthorized_client' }
          )
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const target = new Target({
        name: 'probe',
        serverType: ServerType.SasViya,
        serverUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        appLoc: '/test'
      })
      expect(
        await (auth as any).discoverViyaGrants(target, 'client', 'secret')
      ).toEqual({
        client_credentials: 'supported',
        authorization_code: 'unsupported'
      })
    } finally {
      server.close()
    }
  })
  it('passes the persisted grant to the adapter with a fresh token', async () => {
    process.projectDir = process.cwd()
    const target = new Target({
      name: 'grant-test',
      serverType: ServerType.SasViya,
      serverUrl: 'https://example.invalid',
      appLoc: '/test',
      authConfig: {
        client: 'client',
        secret: 'secret',
        access_token: 'opaque',
        grantType: 'client_credentials'
      } as any
    })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasjs-grant-fresh-'))
    const old = process.projectDir
    process.projectDir = dir
    fs.mkdirSync(path.join(dir, 'sasjs'))
    fs.writeFileSync(
      path.join(dir, 'sasjs', 'sasjsconfig.json'),
      JSON.stringify({ targets: [{ name: 'grant-test' }] })
    )
    jest.spyOn(auth, 'getClientCredentialsToken').mockResolvedValue({
      access_token: 'opaque',
      accessTokenExpiresAt: Date.now() + 3600000
    })
    try {
      const result = await getAuthConfig(target)
      expect(result).toMatchObject({
        access_token: 'opaque',
        client: 'client',
        secret: 'secret',
        grantType: 'client_credentials',
        accessTokenExpiresAt: expect.any(Number)
      })
    } finally {
      process.projectDir = old
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('uses explicit CI client and secret instead of a global stored pair when adding credentials', async () => {
    const {
      getCredentialsInputForViya
    } = require('../../commands/add/internal/input')
    const { TargetScope } = require('../../types/targetScope')
    const old = { client: process.env.CLIENT, secret: process.env.SECRET }
    const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    try {
      Object.defineProperty(process.stdin, 'isTTY', {
        configurable: true,
        value: false
      })
      process.env.CLIENT = 'ci-client'
      process.env.SECRET = 'ci-secret'
      const target = new Target({
        name: 'ci',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/',
        authConfig: { client: 'stored-client', secret: 'stored-secret' }
      })
      expect(
        await getCredentialsInputForViya(target, TargetScope.Global)
      ).toEqual({ client: 'ci-client', secret: 'ci-secret' })
    } finally {
      if (tty) Object.defineProperty(process.stdin, 'isTTY', tty)
      else delete (process.stdin as any).isTTY
      if (old.client === undefined) delete process.env.CLIENT
      else process.env.CLIENT = old.client
      if (old.secret === undefined) delete process.env.SECRET
      else process.env.SECRET = old.secret
    }
  })

  it('never fills an incomplete selected user bundle with a service access token', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-fallback-'))
    const oldDir = process.projectDir
    const keys = [
      'CLIENT',
      'SECRET',
      'ACCESS_TOKEN',
      'REFRESH_TOKEN',
      'GRANT_TYPE'
    ]
    const old = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
    try {
      keys.forEach((key) => delete process.env[key])
      process.projectDir = dir
      fs.writeFileSync(
        path.join(dir, '.env.identity'),
        'CLIENT=service\nSECRET=secret\nGRANT_TYPE=client_credentials\nACCESS_TOKEN=service-token\n'
      )
      const target = new Target({
        name: 'identity',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/',
        authConfig: { client: 'user-client', secret: 'user-secret' }
      })
      await expect(
        getAuthConfig(target, { preserveUserIdentity: true })
      ).rejects.toThrow(/user refresh token/i)
      await expect(
        require('../config').getAccessToken(target, false)
      ).rejects.toThrow(/access token/i)
    } finally {
      process.projectDir = oldDir
      for (const key of keys) {
        if (old[key] === undefined) delete process.env[key]
        else process.env[key] = old[key]
      }
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps global user credentials after an explicit target-env reload', async () => {
    const { overrideEnvVariables } = require('../config')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'override-bundle-'))
    const oldDir = process.projectDir
    const keys = [
      'CLIENT',
      'SECRET',
      'ACCESS_TOKEN',
      'REFRESH_TOKEN',
      'GRANT_TYPE'
    ]
    const old = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
    try {
      keys.forEach((key) => delete process.env[key])
      process.projectDir = dir
      fs.writeFileSync(
        path.join(dir, '.env.override'),
        'CLIENT=stale-client\nSECRET=stale-secret\nGRANT_TYPE=client_credentials\n'
      )
      await overrideEnvVariables('override')
      const target = new Target({
        name: 'override',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/',
        authConfig: { access_token: 'user-token' }
      })
      expect(await getAuthConfig(target)).toMatchObject({
        access_token: 'user-token'
      })
    } finally {
      process.projectDir = oldDir
      for (const key of keys) {
        if (old[key] === undefined) delete process.env[key]
        else process.env[key] = old[key]
      }
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the global user identity when the target dotenv loader loads a stale service bundle', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loaded-bundle-'))
    const oldDir = process.projectDir
    const keys = [
      'CLIENT',
      'SECRET',
      'ACCESS_TOKEN',
      'REFRESH_TOKEN',
      'GRANT_TYPE'
    ]
    const old = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(dir)
    try {
      keys.forEach((key) => delete process.env[key])
      process.projectDir = dir
      fs.writeFileSync(
        path.join(dir, '.env.grant-test'),
        'CLIENT=service\nSECRET=secret\nGRANT_TYPE=client_credentials\nACCESS_TOKEN=stale\n'
      )
      await require('../loadEnvVariables').loadTargetEnvVariables('grant-test')
      const target = new Target({
        name: 'grant-test',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/',
        authConfig: {
          access_token: 'user-token',
          refresh_token: 'user-refresh'
        }
      })
      expect(await getAuthConfig(target)).toMatchObject({
        access_token: 'user-token',
        refresh_token: 'user-refresh'
      })
    } finally {
      cwd.mockRestore()
      process.projectDir = oldDir
      for (const key of keys) {
        if (old[key] === undefined) delete process.env[key]
        else process.env[key] = old[key]
      }
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not inherit a local grant when global user credentials replace it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasjs-grant-'))
    const old = process.projectDir
    try {
      process.projectDir = dir
      fs.writeFileSync(
        path.join(dir, '.env.grant-test'),
        'CLIENT=service\nSECRET=secret\nACCESS_TOKEN=service-token\nGRANT_TYPE=client_credentials\n'
      )
      const target = new Target({
        name: 'grant-test',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/test',
        authConfig: {
          client: 'user-client',
          secret: 'user-secret',
          access_token: 'user-token',
          refresh_token: 'user-refresh'
        }
      })
      const result = await getAuthConfig(target)
      expect(result).toMatchObject({
        client: 'user-client',
        access_token: 'user-token'
      })
      expect((result as any).grantType).toBeUndefined()
    } finally {
      process.projectDir = old
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persists a service grant in global config and resolves it after reload', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasjs-global-grant-'))
    const old = process.projectDir
    const home = jest.spyOn(require('os'), 'homedir').mockReturnValue(dir)
    try {
      process.projectDir = dir
      const target = new Target({
        name: 'grant-test',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/test'
      })
      fs.writeFileSync(
        path.join(dir, '.sasjsrc'),
        JSON.stringify({ targets: [target.toJson(false)] })
      )
      await saveTokens(
        'grant-test',
        'global-token',
        '',
        'global-client',
        'global-secret',
        'client_credentials'
      )
      const saved = JSON.parse(
        fs.readFileSync(path.join(dir, '.sasjsrc'), 'utf8')
      ).targets[0]
      expect(saved.authConfig).toMatchObject({
        grantType: 'client_credentials',
        access_token: 'global-token'
      })
      expect(saved.authConfig.refresh_token).toBeUndefined()
      jest.spyOn(auth, 'getClientCredentialsToken').mockResolvedValue({
        access_token: 'new-global-token',
        accessTokenExpiresAt: Date.now() + 3600000
      })
      expect(await getAuthConfig(new Target(saved))).toMatchObject({
        grantType: 'client_credentials',
        access_token: 'new-global-token'
      })
    } finally {
      home.mockRestore()
      process.projectDir = old
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not inherit a stale global grant when local user credentials replace it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasjs-grant-'))
    const old = process.projectDir
    try {
      process.projectDir = dir
      fs.mkdirSync(path.join(dir, 'sasjs'))
      fs.writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [{ name: 'grant-test' }] })
      )
      fs.writeFileSync(
        path.join(dir, '.env.grant-test'),
        'CLIENT=user-client\nSECRET=user-secret\nACCESS_TOKEN=user-token\nREFRESH_TOKEN=user-refresh\n'
      )
      const target = new Target({
        name: 'grant-test',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/test',
        authConfig: {
          client: 'old',
          secret: 'old',
          access_token: 'old',
          grantType: 'client_credentials'
        } as any
      })
      const result = await getAuthConfig(target)
      expect(result).toMatchObject({
        client: 'user-client',
        access_token: 'user-token'
      })
      expect((result as any).grantType).toBeUndefined()
    } finally {
      process.projectDir = old
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not reuse a stale process access token when service credentials have no token', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasjs-grant-'))
    const old = process.projectDir
    const oldAccess = process.env.ACCESS_TOKEN
    try {
      process.projectDir = dir
      process.env.ACCESS_TOKEN = 'other-identity-token'
      fs.mkdirSync(path.join(dir, 'sasjs'))
      fs.writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [{ name: 'grant-test' }] })
      )
      fs.writeFileSync(
        path.join(dir, '.env.grant-test'),
        'CLIENT=service\nSECRET=secret\nGRANT_TYPE=client_credentials\n'
      )
      const target = new Target({
        name: 'grant-test',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/test'
      })
      jest.spyOn(auth, 'getClientCredentialsToken').mockResolvedValue({
        access_token: 'service-token',
        accessTokenExpiresAt: Date.now() + 3600000
      })
      expect(await getAuthConfig(target)).toMatchObject({
        access_token: 'service-token',
        grantType: 'client_credentials'
      })
    } finally {
      process.projectDir = old
      if (oldAccess === undefined) delete process.env.ACCESS_TOKEN
      else process.env.ACCESS_TOKEN = oldAccess
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('mints a client token without prompting and persists its grant for the next process', async () => {
    const requests: string[] = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        requests.push(body)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({ access_token: 'new-opaque', expires_in: 3600 })
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasjs-grant-'))
    const originalDir = process.projectDir
    try {
      process.projectDir = dir
      fs.mkdirSync(path.join(dir, 'sasjs'))
      fs.writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [{ name: 'grant-test' }] })
      )
      fs.writeFileSync(
        path.join(dir, '.env.grant-test'),
        'CLIENT=client\nSECRET=secret\nGRANT_TYPE=client_credentials\n'
      )
      const target = new Target({
        name: 'grant-test',
        serverType: ServerType.SasViya,
        serverUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        appLoc: '/test'
      })
      const auth = await getAuthConfig(target)
      expect(auth).toMatchObject({
        access_token: 'new-opaque',
        grantType: 'client_credentials'
      })
      expect(requests).toEqual(['grant_type=client_credentials'])
      expect(
        fs.readFileSync(path.join(dir, '.env.grant-test'), 'utf8')
      ).toContain('GRANT_TYPE=client_credentials')
      await persistTokensRefreshedByAdapter(target)({
        access_token: 'rotated',
        refresh_token: ''
      })
      expect(await getAuthConfig(target)).toMatchObject({
        access_token: 'new-opaque',
        grantType: 'client_credentials'
      })
      expect(requests).toHaveLength(2)
    } finally {
      process.projectDir = originalDir
      fs.rmSync(dir, { recursive: true, force: true })
      server.close()
    }
  })
})
