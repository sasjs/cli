import { create } from '../create'

it('reports a folder request or token renewal failure instead of succeeding', async () => {
  const failure = new Error('renewal failed')
  const sasjs = { createFolder: jest.fn().mockRejectedValue(failure) }
  await expect(
    create('/Public/example', sasjs as any, 'token', false)
  ).rejects.toBe(failure)
})
