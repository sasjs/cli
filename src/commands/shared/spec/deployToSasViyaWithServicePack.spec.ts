import path from 'path'
import os from 'os'
import {
  AuthConfig,
  ServerType,
  Target,
  createFile,
  deleteFile
} from '@sasjs/utils'
import * as configUtils from '../../../utils/config'
import { deployToSasViyaWithServicePack } from '../deployToSasViyaWithServicePack'

const target = new Target({
  name: 'test',
  appLoc: '/Public/test/',
  serverType: ServerType.SasViya,
  serverUrl: 'https://server.com',
  contextName: 'test context'
})

const mockAuthConfig: AuthConfig = {
  client: 'cl13nt',
  secret: '53cr3t',
  access_token: 'acc355',
  refresh_token: 'r3fr35h'
}

describe('deployToSasViyaWithServicePack', () => {
  let jsonFilePath: string
  let deployServicePack: jest.Mock

  beforeEach(async () => {
    jsonFilePath = path.join(os.tmpdir(), `servicepack-${Date.now()}.json`)
    await createFile(jsonFilePath, JSON.stringify({ members: [] }))

    deployServicePack = jest.fn().mockResolvedValue({})
    jest.spyOn(configUtils, 'getSASjs').mockImplementation(
      () =>
        ({
          deployServicePack,
          sasViyaApiClient: { withAccessTokenProvider() {} }
        }) as any
    )
  })

  afterEach(async () => {
    await deleteFile(jsonFilePath)
    jest.restoreAllMocks()
  })

  it('refreshes and persists the access token via getAuthConfig instead of the non-persisting getAccessToken', async () => {
    const getAuthConfigSpy = jest
      .spyOn(configUtils, 'getAuthConfig')
      .mockImplementation(() => Promise.resolve(mockAuthConfig))

    await expect(
      deployToSasViyaWithServicePack(jsonFilePath, target, true, false)
    ).toResolve()

    expect(getAuthConfigSpy).toHaveBeenCalledWith(target, {
      preserveUserIdentity: true
    })
    expect(deployServicePack).toHaveBeenCalledWith(
      { members: [] },
      undefined,
      undefined,
      expect.any(Function),
      false,
      expect.any(Function)
    )
    expect(await deployServicePack.mock.calls[0][3]()).toBe(
      mockAuthConfig.access_token
    )
  })

  it('never exposes arbitrary adapter errors through logs or thrown errors', async () => {
    const logger = process.logger
    const error = jest.fn()
    ;(process as any).logger = { error }
    jest.spyOn(configUtils, 'getAuthConfig').mockResolvedValue(mockAuthConfig)
    const sensitive = 'private-secret-in-message-and-response'
    const failure = Object.assign(new Error(sensitive), {
      response: { data: sensitive },
      config: { headers: { Authorization: sensitive } }
    })
    deployServicePack.mockRejectedValue(failure)
    try {
      let thrown: any
      try {
        await deployToSasViyaWithServicePack(jsonFilePath, target, true)
      } catch (err) {
        thrown = err
      }
      expect(thrown).toBeInstanceOf(Error)
      expect(String(thrown)).not.toContain(sensitive)
      expect(JSON.stringify(error.mock.calls)).not.toContain(sensitive)
    } finally {
      process.logger = logger
    }
  })

  it('logs each member as the deploy writes it', async () => {
    const logger = process.logger
    const info = jest.fn()
    ;(process as any).logger = { info }
    try {
      jest.spyOn(configUtils, 'getAuthConfig').mockResolvedValue(mockAuthConfig)
      await deployToSasViyaWithServicePack(jsonFilePath, target, true, false)
      const report = deployServicePack.mock.calls[0][5]
      report({
        type: 'service',
        name: 'getdata',
        parentFolder: '/Public/test/services',
        index: 2,
        total: 5
      })
      expect(info).toHaveBeenCalledWith(
        'Creating service 2/5: getdata in /Public/test/services'
      )
    } finally {
      process.logger = logger
    }
  })

  it('uses a static bearer with the published adapter for existing user grants', async () => {
    jest.spyOn(configUtils, 'getAuthConfig').mockResolvedValue(mockAuthConfig)
    jest
      .spyOn(configUtils, 'getSASjs')
      .mockReturnValue({ deployServicePack, sasViyaApiClient: {} } as any)
    await deployToSasViyaWithServicePack(jsonFilePath, target, true)
    expect(deployServicePack).toHaveBeenCalledWith(
      { members: [] },
      undefined,
      undefined,
      mockAuthConfig.access_token,
      false,
      expect.any(Function)
    )
  })

  it('restores interactive authorization-code deployment for an expired user grant', async () => {
    const expired = `e30.${Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url')}.sig`
    jest.spyOn(configUtils, 'getAuthConfig').mockRestore()
    jest
      .spyOn(configUtils, 'getSASjs')
      .mockReturnValue({ deployServicePack } as any)
    const authUtils = require('../../../utils/auth')
    const fallback = jest
      .spyOn(authUtils, 'getNewAccessToken')
      .mockResolvedValue({
        access_token: 'reauthorized-user',
        refresh_token: 'new-refresh'
      })
    const fs = require('fs')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-auth-code-'))
    const oldProject = process.projectDir
    const oldEnv = { ...process.env }
    const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    try {
      for (const key of [
        'CLIENT',
        'SECRET',
        'ACCESS_TOKEN',
        'REFRESH_TOKEN',
        'GRANT_TYPE'
      ])
        delete process.env[key]
      Object.defineProperty(process.stdin, 'isTTY', {
        value: true,
        configurable: true
      })
      process.projectDir = dir
      fs.mkdirSync(path.join(dir, 'sasjs'))
      fs.writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [target.toJson()] })
      )
      fs.writeFileSync(
        path.join(dir, '.env.test'),
        `CLIENT=client\nSECRET=secret\nACCESS_TOKEN=${expired}\n`
      )
      await deployToSasViyaWithServicePack(jsonFilePath, target, true)
      expect(fallback).toHaveBeenCalledWith(
        expect.anything(),
        'client',
        'secret',
        target
      )
      expect(deployServicePack.mock.calls[0][3]).toBe('reauthorized-user')
    } finally {
      if (tty) Object.defineProperty(process.stdin, 'isTTY', tty)
      else delete (process.stdin as any).isTTY
      process.projectDir = oldProject
      process.env = oldEnv
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not fall back to a new client identity when the user refresh token is unavailable', async () => {
    const expired = `e30.${Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url')}.sig`
    jest.spyOn(configUtils, 'getAuthConfig').mockRestore()
    jest
      .spyOn(configUtils, 'getSASjs')
      .mockReturnValue({ deployServicePack } as any)
    const authUtils = require('../../../utils/auth')
    const fallback = jest
      .spyOn(authUtils, 'getNewAccessToken')
      .mockResolvedValue({ access_token: 'other-identity', refresh_token: '' })
    const fs = require('fs')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-user-'))
    const oldProject = process.projectDir
    const oldEnv = { ...process.env }
    try {
      for (const key of [
        'CLIENT',
        'SECRET',
        'ACCESS_TOKEN',
        'REFRESH_TOKEN',
        'GRANT_TYPE'
      ])
        delete process.env[key]
      process.projectDir = dir
      fs.mkdirSync(path.join(dir, 'sasjs'))
      fs.writeFileSync(
        path.join(dir, 'sasjs', 'sasjsconfig.json'),
        JSON.stringify({ targets: [target.toJson()] })
      )
      fs.writeFileSync(
        path.join(dir, '.env.test'),
        `CLIENT=client\nSECRET=secret\nACCESS_TOKEN=${expired}\n`
      )
      await expect(
        deployToSasViyaWithServicePack(jsonFilePath, target, true)
      ).rejects.toThrow(/refresh token/i)
      expect(fallback).not.toHaveBeenCalled()
      expect(deployServicePack).not.toHaveBeenCalled()
    } finally {
      process.projectDir = oldProject
      process.env = oldEnv
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not expose arbitrary authentication errors', async () => {
    const sensitive = 'authentication-secret-from-server'
    jest
      .spyOn(configUtils, 'getAuthConfig')
      .mockRejectedValue(new Error(sensitive))
    await expect(
      deployToSasViyaWithServicePack(jsonFilePath, target, true, false)
    ).rejects.not.toThrow(sensitive)
  })

  it('provides safe guidance when authentication fails', async () => {
    jest
      .spyOn(configUtils, 'getAuthConfig')
      .mockRejectedValue(
        new Error('invalid_grant: refresh token has already been used')
      )
    await expect(
      deployToSasViyaWithServicePack(jsonFilePath, target, true, false)
    ).rejects.toThrow(/authentication failed.*re-authenticate/i)
  })
})
