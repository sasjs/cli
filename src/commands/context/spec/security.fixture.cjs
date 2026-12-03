if (process.env.SASJS_TEST_ADAPTER_ENTRY) {
  const Module = require('module')
  const resolve = Module._resolveFilename
  Module._resolveFilename = function (request, ...args) {
    if (request === '@sasjs/adapter/node')
      return process.env.SASJS_TEST_ADAPTER_ENTRY
    return resolve.call(this, request, ...args)
  }
}
const adapter = require('@sasjs/adapter/node')
if (process.env.TEST_INJECT) {
  const method = process.env.TEST_INJECT
  if (method === 'getComputeContextById')
    adapter.default.prototype.getComputeContextByName = async () => ({
      id: 'id1'
    })
  if (method === 'getComputeContexts')
    adapter.default.prototype.getExecutableContexts = async () => []
  adapter.default.prototype[method] = async () => {
    if (process.env.TEST_INJECT_UNDEFINED) return undefined
    throw new Error('fixture-secret fixture-token server-secret')
  }
}
require('../../../cli.ts').cli([
  'node',
  'sasjs',
  ...JSON.parse(process.env.TEST_ARGS)
])
