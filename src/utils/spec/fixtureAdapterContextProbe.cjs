// The fixture factories are importable without registering live deployment hooks.
// Only a validated loopback endpoint is allowed in this subprocess.
const [fixture, serverUrl] = process.argv.slice(2)
if (
  !['job', 'flow'].includes(fixture) ||
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(serverUrl)
)
  throw new Error('Expected job/flow fixture and loopback URL')

require('ts-node/register/transpile-only')
const {
  createViyaFixtureTarget,
  createViyaFixtureAdapter
} = require('../viyaFixture')
const target = createViyaFixtureTarget('fixture-probe', serverUrl, {})
const adapter = createViyaFixtureAdapter(target, fixture === 'job')
adapter
  .executeScript({
    linesOfCode: ['%put test;'],
    fileName: 'probe',
    contextName: target.contextName
  })
  .then(
    () => process.exit(0),
    (error) => {
      console.error(error)
      process.exit(1)
    }
  )
