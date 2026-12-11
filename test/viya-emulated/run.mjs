/**
 * Runs the Viya server specs against either a running Viya deployment or an
 * emulated estate served by @sasjs/server.
 *
 * No emulation:  VIYA_SERVER_URL=https://viya.example.com \
 *                CLIENT=... SECRET=... node test/viya-emulated/run.mjs
 *
 * Emulated:      SASJS_SERVER_BIN=<path to the sasjs-server binary> \
 *                node test/viya-emulated/run.mjs
 *
 * The specs are the same in both modes and are not edited for either. Under
 * emulation a naming clock freezes the app name per suite so the trusted JS
 * twins can be registered in advance; a real estate generates its own names and
 * runs the deployed SAS.
 *
 * Emulated answers carry `x-sasjs-emulated`, and this runner refuses to proceed
 * unless the server sends it.
 */
import { spawn } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const stamp = process.env.VIYA_STAMP || '20261207010203'
const appLoc = '/Public/app/cli-tests'

const suites = [
  { name: 'job' },
  { name: 'request' },
  { name: 'flow' },
  // Folder and service pack are estate-only: they list, create, move and delete
  // folders and write job definitions, with no SAS to run. They exercise the
  // emulator's Drive surface directly.
  { name: 'folder' },
  // run submits SAS; its fixture carries the twin directive at the end, where a
  // compiler keeps it, and its twin authors the log the spec reads back.
  //
  // One case cannot be emulated: it runs `sasjsbuild/myviyadeploy.sas`, a file
  // `build` generates, so there is no fixture to carry a directive and the twin
  // is never selected. Named here rather than silently tolerated - anything
  // else failing still fails the run.
  {
    name: 'run',
    allowFailures: [
      'sasjs run with Viya runSasCode within vanilla js project should get the log having launch code message'
    ]
  },
  { name: 'servicepack' },
  // cb compiles and builds with a Viya target and sends no estate request at
  // all. It is here because the spec otherwise never runs anywhere.
  { name: 'cb', dir: 'build' }
]

// Not every spec sits in a folder named after itself.
const specPath = (suite) =>
  `src/commands/${suite.dir || suite.name}/spec/${suite.name}.spec.server.viya.ts`

const log = (...args) => console.log('[viya-emulated]', ...args)

const freePort = () =>
  new Promise((ok) => {
    const s = createServer()
    s.listen(0, '127.0.0.1')
    s.on('listening', () => {
      const { port } = s.address()
      s.close(() => ok(port))
    })
  })

const ready = async (url, child) => {
  for (let i = 0; i < 300; i++) {
    if (child.exitCode !== null) throw new Error('server exited during startup')
    try {
      if ((await fetch(url)).ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`server did not answer ${url}`)
}

// Every name a spec will deploy to, per suite, so the twins are authorised.
// Suites that run no program need no entry; an empty registry is correct for
// them, and registering twins they never reach would hide a rename.
const registryFor = (suite) => {
  const root = `${appLoc}/cli-tests-${suite.name}-${stamp}`
  const registry = {}
  if (suite.name === 'run') {
    registry['/run/logJob'] = '/__cli_twins/runLogJob.js'
    // The streaming case submits a generated deploy script, so its directive
    // travels inside the term program the build appends rather than on line 1.
    registry['/run/stream'] = '/__cli_twins/runStream.js'
  }
  else if (suite.name === 'request')
    for (const name of ['sendArr', 'sendObj', 'err'])
      registry[`${root}/services/runRequest/${name}`] =
        `/__cli_twins/${name}.js`
  else if (suite.name === 'job' || suite.name === 'flow')
    for (const dir of ['jobs', 'services'])
      for (const name of ['job', 'largeLogJob', 'jobWithWarning', 'failingJob'])
        registry[`${root}/${dir}/testJob/${name}`] = `/__cli_twins/${name}.js`
  return registry
}

const jest = (suite, env) =>
  new Promise((ok, fail) => {
    const report = join(env.EVIDENCE_DIR, `${suite.name}.json`)
    // A stale report from an earlier run must not be mistaken for this one.
    rmSync(report, { force: true })
    const child = spawn(
      process.execPath,
      [
        '--experimental-vm-modules',
        './node_modules/jest/bin/jest.js',
        '--runInBand',
        '--config=jest.server.config.js',
        '--bail=0',
        '--testTimeout=90000',
        '--forceExit',
        '--setupFiles',
        join(here, 'jest-setup.cjs'),
        '--runTestsByPath',
        specPath(suite),
        '--json',
        `--outputFile=${report}`
      ],
      {
        cwd: repoRoot,
        env: {
          ...env,
          VIYA_SUITE: suite.name,
          VIYA_SPEC: specPath(suite),
          TEST_SERVER_TYPES: 'viya'
        },
        stdio: 'inherit'
      }
    )
    child.on('error', fail)
    child.on('exit', () => ok(report))
  })

// A run counts only if the report is this suite's own and it is not empty: jest
// can exit 0 having written nothing, and a report left by an earlier run is
// otherwise indistinguishable from this one.
//
// `allowFailures` names cases this runner cannot make pass, each with its reason
// beside the suite. Naming them is the point: an unnamed failure fails the run,
// and an allowed case that starts passing is reported so the list cannot rot.
const check = (report, suite) => {
  const result = JSON.parse(readFileSync(report, 'utf8'))
  const expected = resolve(repoRoot, specPath(suite))
  const allowed = suite.allowFailures || []
  const cases = (result.testResults || []).flatMap(
    (file) => file.assertionResults || []
  )
  const tolerated = cases.filter(
    (test) => test.status === 'failed' && allowed.includes(test.fullName)
  )
  const failed = cases.filter(
    (test) => test.status === 'failed' && !allowed.includes(test.fullName)
  )
  const unexpectedPasses = cases.filter(
    (test) => test.status === 'passed' && allowed.includes(test.fullName)
  )

  const problems = []
  if (result.wasInterrupted) problems.push('interrupted')
  if (!result.success && !failed.length && !tolerated.length)
    problems.push('jest reported failure')
  if (!result.numTotalTests) problems.push('no tests ran')
  if (failed.length)
    problems.push(
      `${failed.length} failed: ${failed.map((test) => test.fullName).join(' | ')}`
    )
  if (result.numPendingTests) problems.push(`${result.numPendingTests} pending`)
  if (result.numTodoTests) problems.push(`${result.numTodoTests} todo`)
  const reported = (result.testResults || []).map((file) => resolve(file.name))
  if (!reported.includes(expected))
    problems.push(
      `the report is not ${specPath(suite)} (it lists ${reported.join(', ') || 'nothing'})`
    )
  if (problems.length) throw new Error(`${suite.name}: ${problems.join('; ')}`)

  for (const test of tolerated)
    log(`${suite.name}: known failure, allowed - ${test.fullName}`)
  for (const test of unexpectedPasses)
    log(
      `${suite.name}: allowed case now passes, remove it from allowFailures - ${test.fullName}`
    )
  log(
    `${suite.name}: ${result.numPassedTests}/${result.numTotalTests} passed${
      tolerated.length ? `, ${tolerated.length} allowed` : ''
    }`
  )
}

const main = async () => {
  const estate = process.env.VIYA_SERVER_URL
  const work = mkdtempSync(join(tmpdir(), 'cli-viya-'))
  const evidenceDir = join(work, 'evidence')
  mkdirSync(evidenceDir, { recursive: true })

  let server
  let base = estate

  const env = {
    PATH: process.env.PATH,
    HOME: join(work, 'home'),
    TMPDIR: join(work, 'tmp'),
    NO_PROXY: '*',
    no_proxy: '*',
    EVIDENCE_DIR: evidenceDir,
    // The naming clock reads the same value, so a custom stamp has to travel
    // with the child: registering twins under one name while the spec deploys
    // under another leaves the run looking for twins that are not there.
    VIYA_STAMP: stamp,
    CI: process.env.CI || '',
    // Opaque fixtures the desktop estate accepts; not an authentication test.
    ACCESS_TOKEN: process.env.ACCESS_TOKEN || 'isolated-only',
    REFRESH_TOKEN: process.env.REFRESH_TOKEN || 'isolated-only',
    CLIENT: process.env.CLIENT || 'isolated',
    SECRET: process.env.SECRET || 'isolated',
    SAS_USERNAME: process.env.SAS_USERNAME || '',
    SAS_PASSWORD: process.env.SAS_PASSWORD || ''
  }
  for (const dir of ['home', 'tmp'])
    mkdirSync(join(work, dir), { recursive: true })

  try {
    if (!estate) {
      const bin = process.env.SASJS_SERVER_BIN
      if (!bin || !existsSync(bin))
        throw new Error(
          'SASJS_SERVER_BIN must name a sasjs-server binary, or VIYA_SERVER_URL must be set'
        )
      const port = await freePort()
      base = `http://127.0.0.1:${port}`
      const drive = join(work, 'root/drive/files')
      cpSync(join(here, 'fixtures'), join(drive, '__cli_twins'), {
        recursive: true
      })
      mkdirSync(join(drive, 'Public/app/cli-tests'), { recursive: true })

      const registry = Object.assign(
        {},
        ...suites.map((suite) => registryFor(suite))
      )

      server = spawn(bin, {
        env: {
          ...process.env,
          HOME: env.HOME,
          TMPDIR: env.TMPDIR,
          MODE: 'desktop',
          RUN_TIMES: 'js',
          // Not module resolution: @sasjs/server reads NODE_PATH as the path to
          // the node executable it launches `js` run times with, and prompts on
          // stdin without it, which under a spawned server is a hang.
          NODE_PATH: process.execPath,
          HTTP_PORT: String(port),
          HTTP_BIND_ADDRESS: '127.0.0.1',
          SASJS_ROOT: join(work, 'root'),
          EMULATE_VIYA: 'true',
          LOCAL_VIYA_JS_JOBS: JSON.stringify(registry)
        },
        stdio: 'inherit'
      })
      await ready(`${base}/compute/contexts`, server)
      const header = (await fetch(`${base}/compute/contexts`)).headers.get(
        'x-sasjs-emulated'
      )
      if (!header)
        throw new Error(
          'the server answered without x-sasjs-emulated: this run is not against an emulated estate'
        )
      log(`emulated estate at ${base} (${header})`)
    } else {
      log(`real estate at ${estate}`)
    }

    env.VIYA_SERVER_URL = base

    for (const suite of suites) {
      const report = await jest(suite, env)
      check(report, suite)
    }
  } finally {
    if (server) server.kill('SIGTERM')
    if (process.env.KEEP_VIYA_WORK) log(`evidence kept at ${evidenceDir}`)
    else rmSync(work, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error('[viya-emulated]', error.message)
  process.exitCode = 1
})
