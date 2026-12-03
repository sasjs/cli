import { Logger, LogLevel, ServerType, Target } from '@sasjs/utils'
import { mockAuthConfig } from '../../job/spec/mocks'
import { list } from '../list'
import * as configUtils from '../../../utils/config'

const target = new Target({
  name: 'test',
  appLoc: '/Public/test/',
  serverType: ServerType.SasViya,
  contextName: 'test'
})
const context = { id: '1', name: 'One', attributes: { sysUserId: 'service' } }
const logger = new Logger(LogLevel.Off)
let sasjs: any

beforeEach(() => {
  process.logger = logger
  jest.spyOn(logger, 'success').mockImplementation(() => {})
  jest.spyOn(logger, 'error').mockImplementation(() => {})
  jest.spyOn(logger, 'info').mockImplementation(() => {})
  jest.spyOn(logger, 'warn').mockImplementation(() => {})
  sasjs = {
    getContextAccessResults: jest.fn(),
    getExecutableContexts: jest.fn(),
    getComputeContexts: jest.fn()
  }
})

it('lists structured results without subtracting or accessing internals', async () => {
  sasjs.getContextAccessResults.mockResolvedValue([
    { status: 'accessible', context },
    { status: 'inaccessible', context: { id: '2', name: 'Two' } }
  ])
  await list(target, sasjs, mockAuthConfig)
  expect(sasjs.getContextAccessResults).toHaveBeenCalledWith(
    mockAuthConfig,
    expect.any(Function)
  )
  expect(sasjs.getExecutableContexts).not.toHaveBeenCalled()
  expect(sasjs.getComputeContexts).not.toHaveBeenCalled()
  expect(logger.success).toHaveBeenCalledWith('Accessible contexts:\n1. One\n')
  expect(logger.success).toHaveBeenCalledWith(
    'Inaccessible contexts:\n1. Two\n'
  )
})

it.each([
  [{ status: 'error', context, error: new Error('server-secret') }],
  [
    { status: 'accessible', context },
    { status: 'error', context, error: 'server-secret' }
  ],
  [{ status: 'unknown', context }],
  [{ status: 'accessible', context: null }],
  [{ status: 'accessible', context: { id: '1' } }],
  null
])('fails closed for invalid structured results %#', async (result) => {
  sasjs.getContextAccessResults.mockResolvedValue(result)
  await expect(list(target, sasjs, mockAuthConfig)).rejects.toThrow(
    'Error listing contexts.'
  )
  expect(logger.success).not.toHaveBeenCalled()
  expect(JSON.stringify((logger.error as jest.Mock).mock.calls)).not.toContain(
    'server-secret'
  )
})

it('sanitizes structured probe rejection', async () => {
  sasjs.getContextAccessResults.mockRejectedValue(new Error('server-secret'))
  await expect(list(target, sasjs, mockAuthConfig)).rejects.toThrow(
    'Error listing contexts.'
  )
  expect(logger.success).not.toHaveBeenCalled()
  expect(JSON.stringify((logger.error as jest.Mock).mock.calls)).not.toContain(
    'server-secret'
  )
})

it('fails closed for legacy static user grant when structured probing is unavailable', async () => {
  delete sasjs.getContextAccessResults
  sasjs.getExecutableContexts.mockResolvedValue([context])
  await expect(list(target, sasjs, mockAuthConfig)).rejects.toThrow(
    'Error listing contexts.'
  )
  expect(sasjs.getExecutableContexts).not.toHaveBeenCalled()
  expect(sasjs.getComputeContexts).not.toHaveBeenCalled()
  expect(logger.success).not.toHaveBeenCalled()
})

it('never downgrades client credentials to the legacy probe', async () => {
  delete sasjs.getContextAccessResults
  await expect(
    list(target, sasjs, {
      ...mockAuthConfig,
      grantType: 'client_credentials'
    } as any)
  ).rejects.toThrow('Error listing contexts.')
  expect(sasjs.getExecutableContexts).not.toHaveBeenCalled()
  expect(logger.success).not.toHaveBeenCalled()
})

it('fails safely if persistence of rotated tokens fails', async () => {
  jest
    .spyOn(configUtils, 'persistTokensRefreshedByAdapter')
    .mockReturnValue(async () => {
      throw new Error('server-secret')
    })
  sasjs.getContextAccessResults.mockImplementation(
    async (_auth: unknown, callback: Function) => {
      await callback({ access_token: 'new', refresh_token: 'rotated' })
      return [{ status: 'accessible', context }]
    }
  )
  await expect(list(target, sasjs, mockAuthConfig)).rejects.toThrow(
    'Error listing contexts.'
  )
  expect(logger.success).not.toHaveBeenCalled()
  expect(JSON.stringify((logger.error as jest.Mock).mock.calls)).not.toContain(
    'server-secret'
  )
})
