import { ServerType, Target } from '@sasjs/utils'
import * as input from '@sasjs/utils/input'
import prompts from 'prompts'
import { getCredentialsInputForViya } from '../internal/input'
import { TargetScope } from '../../../types/targetScope'

jest.mock('prompts')

describe('interactive Viya credential selection', () => {
  it('does not default the stored secret when the client ID is changed', async () => {
    const oldClient = process.env.CLIENT,
      oldSecret = process.env.SECRET
    delete process.env.CLIENT
    delete process.env.SECRET
    Object.defineProperty(process.stdin, 'isTTY', {
      configurable: true,
      value: true
    })
    jest.spyOn(input, 'getString').mockResolvedValue('new-client')
    ;(prompts as jest.MockedFunction<typeof prompts>).mockResolvedValue({
      secret: 'new-secret'
    } as any)
    try {
      const target = new Target({
        name: 'demo',
        serverType: ServerType.SasViya,
        serverUrl: 'https://example.invalid',
        appLoc: '/',
        authConfig: { client: 'old-client', secret: 'old-secret' } as any
      })
      expect(
        await getCredentialsInputForViya(target, TargetScope.Global)
      ).toEqual({ client: 'new-client', secret: 'new-secret' })
      expect((prompts as unknown as jest.Mock).mock.calls[0][0].initial).toBe(
        ''
      )
    } finally {
      delete (process.stdin as any).isTTY
      if (oldClient === undefined) delete process.env.CLIENT
      else process.env.CLIENT = oldClient
      if (oldSecret === undefined) delete process.env.SECRET
      else process.env.SECRET = oldSecret
    }
  })
})
