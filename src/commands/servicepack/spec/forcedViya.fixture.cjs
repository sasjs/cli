// Run the CLI and the installed adapter; stub only the Viya API operations.
const fs = require('fs')
const path = require('path')
process.stdout._handle?.setBlocking?.(true)
process.stderr._handle?.setBlocking?.(true)
const root = process.env.SASJS_CLI_TEST_ROOT
const config = require(path.join(root, 'src/utils/config.ts'))
config.getAuthConfig = async () => ({ access_token: 'fixture-token' })
const { SASViyaApiClient } = require('@sasjs/adapter/node')
const { RequestClient } = require('@sasjs/adapter/request/RequestClient')
// Resolve the bearer at the HTTP boundary: provider-capable adapters supply it
// per request rather than passing it to these higher-level API methods.
RequestClient.prototype.get = async (_url, token) => ({ fixtureToken: token })
const events = []
const save = () =>
  fs.writeFileSync(process.env.SASJS_CLI_EVENTS, JSON.stringify(events))
SASViyaApiClient.prototype.recycleDeploymentFolder = async function (
  appLoc,
  token
) {
  const resolved = await this.requestClient.get('/fixture-token', token)
  events.push({ operation: 'recycle', appLoc, token: resolved.fixtureToken })
  save()
  return {
    parentId: '22222222-2222-4222-8222-222222222222',
    recycled: {
      identity: '/folders/folders/old',
      binId: 'bin',
      recycleName: 'old'
    }
  }
}
SASViyaApiClient.prototype.createFolder = async function (
  name,
  parent,
  parentUri,
  token,
  force
) {
  const resolved = await this.requestClient.get('/fixture-token', token)
  events.push({
    operation: 'create', name, parent, parentUri, token: resolved.fixtureToken, force
  })
  save()
  return {
    name,
    parentFolderUri: parentUri,
    type: 'folder',
    id: '44444444-4444-4444-8444-444444444444'
  }
}
save()
require(path.join(root, 'src/index.ts'))
