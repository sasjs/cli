import { create } from '../create'
import { FolderCommand } from '../folderCommand'
import { ReturnCode } from '../../../types/command'
import { ServerType, Target } from '@sasjs/utils'
import * as config from '../../../utils/config'
import * as setConstants from '../../../utils/setConstants'
import { inspect } from 'util'

describe('folder create failure propagation', () => {
  it('rejects an empty adapter result', async () => {
    const adapter = { createFolder: jest.fn().mockResolvedValue(undefined) }
    await expect(
      create('/Public/new', adapter as any, 'token', false)
    ).rejects.toThrow('Folder creation failed')
  })

  it('does not print errors returned while obtaining initial authentication', async () => {
    const target = new Target({
      name: 'demo',
      serverType: ServerType.SasViya,
      serverUrl: 'https://example.invalid',
      appLoc: '/Public'
    })
    const logger = { error: jest.fn(), info: jest.fn(), success: jest.fn() }
    const old = process.logger
    process.logger = logger as any
    jest
      .spyOn(config, 'findTargetInConfiguration')
      .mockResolvedValue({ target, isLocal: true })
    jest.spyOn(config, 'getLocalConfig').mockResolvedValue({} as any)
    jest.spyOn(setConstants, 'setConstants').mockResolvedValue(undefined)
    jest
      .spyOn(config, 'getAuthConfig')
      .mockRejectedValue(new Error('sensitive-token'))
    try {
      const command = new FolderCommand([
        'node',
        'sasjs',
        'folder',
        'create',
        '/Public/new',
        '-t',
        'demo'
      ])
      expect(await command.execute()).toBe(ReturnCode.InternalError)
      expect(inspect(logger.error.mock.calls)).not.toContain('sensitive-token')
    } finally {
      process.logger = old
    }
  })
})
