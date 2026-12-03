import { ServerType, Target } from '@sasjs/utils'
import * as auth from '../../../utils/auth'
import { enableClientTokenProvider } from '../clientTokenProvider'

describe('client token provider for Viya folder and context calls', () => {
  it('installs an origin-scoped provider on the adapter before operations', async () => {
    const target = new Target({
      name: 'test',
      appLoc: '/',
      serverType: ServerType.SasViya,
      serverUrl: 'https://example.invalid'
    })
    const wrapped = {}
    const withAccessTokenProvider = jest.fn(() => wrapped)
    const sasjs: any = { sasViyaApiClient: { withAccessTokenProvider } }
    enableClientTokenProvider(sasjs, target, {
      client: 'client',
      secret: 'secret',
      access_token: 'old',
      grantType: 'client_credentials'
    } as any)
    expect(withAccessTokenProvider).toHaveBeenCalledWith(expect.any(Function))
    expect(sasjs.sasViyaApiClient).toBe(wrapped)
  })
  it('renews before a known expiry and coalesces concurrent requests', async () => {
    const target = new Target({
      name: 'test',
      appLoc: '/',
      serverType: ServerType.SasViya,
      serverUrl: 'https://example.invalid'
    })
    const clock = jest.spyOn(Date, 'now').mockReturnValue(10000)
    const mint = jest
      .spyOn(auth, 'getClientCredentialsToken')
      .mockResolvedValue({ access_token: 'new', accessTokenExpiresAt: 30000 })
    let provider: () => Promise<string> = async () => ''
    const sasjs: any = {
      sasViyaApiClient: {
        withAccessTokenProvider: (p: any) => {
          provider = p
          return {}
        }
      }
    }
    enableClientTokenProvider(sasjs, target, {
      client: 'client',
      secret: 'secret',
      access_token: 'old',
      grantType: 'client_credentials',
      accessTokenExpiresAt: 10500
    } as any)
    expect(await Promise.all([provider(), provider()])).toEqual(['new', 'new'])
    expect(mint).toHaveBeenCalledTimes(1)
    clock.mockRestore()
  })
  it('fails before writes if the installed adapter cannot renew client tokens', () => {
    const target = new Target({
      name: 'test',
      appLoc: '/',
      serverType: ServerType.SasViya,
      serverUrl: 'https://example.invalid'
    })
    expect(() =>
      enableClientTokenProvider({} as any, target, {
        access_token: 'old',
        grantType: 'client_credentials'
      } as any)
    ).toThrow(/adapter.*provider/i)
  })
})
