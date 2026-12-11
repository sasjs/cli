// Bootstraps a Viya server spec run: the working directory the CLI's config
// helpers expect, and a frozen app name per suite.
//
// The suites build their app name from `generateTimestamp()` at module load, so
// the name is not knowable until the spec runs, and the twins must be registered
// before the server starts. Freezing it here is what makes the two ends meet.
//
// Scoped by call site rather than by line number: the file the call came from
// has to be the suite's own spec. Line numbers move with every edit above the
// call, which is why pinning them would turn a rename into a mystery failure.
// The output-filename timestamps the request spec computes are spied on inside
// the spec itself and are unaffected by this mock.
const path = require('node:path')

// The CLI's config helpers read `process.projectDir`, which the mocked suites
// get from `createTestApp`. The flow spec asks for a target's `.env` file before
// it creates that app, so the value has to exist up front.
process.projectDir = process.cwd()
process.currentDir = process.cwd()

const suite = process.env.VIYA_SUITE
const stamp = process.env.VIYA_STAMP || '20261207010203'
// The spec's path relative to the repo root. The runner passes it because the
// folder is not always named after the suite (`cb` lives in `build/`), and a
// marker that names the wrong file silently stops freezing the name.
const spec =
  process.env.VIYA_SPEC ||
  `src/commands/${suite}/spec/${suite}.spec.server.viya.ts`

if (!suite) throw new Error('VIYA_SUITE must name the suite being run')

const timestampModule = require.resolve(
  path.join(process.cwd(), 'node_modules/@sasjs/utils/time/timestamp.js')
)

jest.mock(timestampModule, () => {
  const actual = jest.requireActual(timestampModule)
  const marker = `/${spec}:`
  return {
    ...actual,
    generateTimestamp: (...args) =>
      new Error().stack.includes(marker)
        ? stamp
        : actual.generateTimestamp(...args)
  }
})
