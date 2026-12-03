// Permit testing the unreleased adapter without replacing the installed package.
if (process.env.SASJS_TEST_ADAPTER_ENTRY) {
  const Module = require('module')
  const resolve = Module._resolveFilename
  Module._resolveFilename = function (request, ...args) {
    if (request === '@sasjs/adapter/node')
      return process.env.SASJS_TEST_ADAPTER_ENTRY
    return resolve.call(this, request, ...args)
  }
}
require('../../../cli.ts').cli([
  'node',
  'sasjs',
  'folder',
  'create',
  '/Public/test/new',
  '-t',
  'demo'
])
