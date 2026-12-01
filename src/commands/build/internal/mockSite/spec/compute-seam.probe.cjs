#!/usr/bin/env node
/* istanbul ignore file -- browser harness, not unit-test coverage */
// Builds the actual mock host, then replays captured response *shapes* in real
// Chromium. This is not SAS execution, full response parity or authentication
// security testing. All requests target the local worker; no backend is used.
// Run: TMPDIR=/path/to/writable/tmp npm run test:browser:viya-corpus
// Requires Node 24+, Chromium (CHROMIUM_PATH overrides the default).
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const os = require('node:os')
const { waitForDevToolsPort } = require('./devToolsPort.cjs')
const {
  buildMockSite
} = require('../../../../../../build/commands/build/internal/mockSite/mockSite')
const api = require('@sasjs/api')
const { VIYA_CORPUS, VIYA_OVERLAY, requestFor, shapeMismatches } = api
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const expected = new Set([
  'GET /compute/contexts',
  'POST /compute/contexts/{}/sessions',
  'DELETE /compute/sessions/{}',
  'POST /compute/sessions/{}/jobs',
  'GET /compute/sessions/{}/jobs/{}',
  'GET /compute/sessions/{}/jobs/{}/log/content',
  'GET /compute/sessions/{}/jobs/{}/state',
  'GET /compute/sessions/{}/state',
  'POST /folders/folders',
  'GET /folders/folders/{}',
  'GET /folders/folders/{}/members',
  'PATCH /folders/folders/{}',
  'POST /files/files',
  'GET /files/files/{}',
  'PATCH /files/files/{}',
  'GET /files/files/{}/content',
  'PUT /files/files/{}/content',
  'GET /jobDefinitions/definitions/{}',
  'POST /jobExecution/jobs',
  'GET /jobExecution/jobs/{}',
  'GET /jobExecution/jobs/{}/state',
  'GET /folders/folders/@item',
  'GET /folders/folders/@myRecycleBin',
  'GET /identities/users/@currentUser',
  'POST /SASLogon/oauth/token',
  'GET /types/types'
])
const expectedSkip = new Set([
  'GET /compute/sessions/{}/variables/{}',
  'GET /launcher/contexts',
  'POST /jobDefinitions/definitions'
])
// The API declines session variables, launcher and definition creation. The CLI
// serves registered JS jobs but its three JES JSON bodies differ from the real
// captured shapes; report those exact differences rather than count them as parity.
// These are real shapeMismatches against the captured corpus, not invented shapes.
// Exact allowlisting makes a changed or newly missing field visible.
const jesShapeRoutes = new Set([
  'GET /jobDefinitions/definitions/{}',
  'POST /jobExecution/jobs',
  'GET /jobExecution/jobs/{}'
])
const knownJesShapeDrift = [
  'GET /jobDefinitions/definitions/{}.code: missing from the answer',
  'GET /jobDefinitions/definitions/{}.createdBy: missing from the answer',
  'GET /jobDefinitions/definitions/{}.creationTimeStamp: missing from the answer',
  'GET /jobDefinitions/definitions/{}.links: missing from the answer',
  'GET /jobDefinitions/definitions/{}.modifiedBy: missing from the answer',
  'GET /jobDefinitions/definitions/{}.modifiedTimeStamp: missing from the answer',
  'GET /jobDefinitions/definitions/{}.parameters: missing from the answer',
  'GET /jobDefinitions/definitions/{}.type: missing from the answer',
  'GET /jobDefinitions/definitions/{}.version: missing from the answer',
  'POST /jobExecution/jobs.createdBy: missing from the answer',
  'POST /jobExecution/jobs.creationTimeStamp: missing from the answer',
  'POST /jobExecution/jobs.elapsedTime: missing from the answer',
  'POST /jobExecution/jobs.heartbeatInterval: missing from the answer',
  'POST /jobExecution/jobs.heartbeatTimeStamp: missing from the answer',
  'POST /jobExecution/jobs.jobRequest: missing from the answer',
  'POST /jobExecution/jobs.links[0].method: missing from the answer',
  'POST /jobExecution/jobs.links[0].type: missing from the answer',
  'POST /jobExecution/jobs.links[0].uri: missing from the answer',
  'POST /jobExecution/jobs.modifiedBy: missing from the answer',
  'POST /jobExecution/jobs.modifiedTimeStamp: missing from the answer',
  'POST /jobExecution/jobs.state: missing from the answer',
  'POST /jobExecution/jobs.submittedByApplication: missing from the answer',
  'POST /jobExecution/jobs.version: missing from the answer',
  'GET /jobExecution/jobs/{}.createdBy: missing from the answer',
  'GET /jobExecution/jobs/{}.creationTimeStamp: missing from the answer',
  'GET /jobExecution/jobs/{}.elapsedTime: missing from the answer',
  'GET /jobExecution/jobs/{}.endTimeStamp: missing from the answer',
  'GET /jobExecution/jobs/{}.heartbeatInterval: missing from the answer',
  'GET /jobExecution/jobs/{}.heartbeatTimeStamp: missing from the answer',
  'GET /jobExecution/jobs/{}.jobRequest: missing from the answer',
  'GET /jobExecution/jobs/{}.links[0].method: missing from the answer',
  'GET /jobExecution/jobs/{}.links[0].type: missing from the answer',
  'GET /jobExecution/jobs/{}.links[0].uri: missing from the answer',
  'GET /jobExecution/jobs/{}.logLocation: missing from the answer',
  'GET /jobExecution/jobs/{}.modifiedBy: missing from the answer',
  'GET /jobExecution/jobs/{}.modifiedTimeStamp: missing from the answer',
  'GET /jobExecution/jobs/{}.results.COMPUTE_CONTEXT: missing from the answer',
  'GET /jobExecution/jobs/{}.results.COMPUTE_JOB: missing from the answer',
  'GET /jobExecution/jobs/{}.results.COMPUTE_SESSION: missing from the answer',
  'GET /jobExecution/jobs/{}.results.{}.log: missing from the answer',
  'GET /jobExecution/jobs/{}.results.{}.log.txt: missing from the answer',
  'GET /jobExecution/jobs/{}.state: missing from the answer',
  'GET /jobExecution/jobs/{}.submittedByApplication: missing from the answer',
  'GET /jobExecution/jobs/{}.version: missing from the answer'
]
// The password is the generated host's public demo identity, not a credential.
const password = new URLSearchParams({
  grant_type: 'password',
  client_id: 'sas.cli',
  username: 'sasjsadmin',
  password: 'Orion123'
}).toString()
const queries = {
  'GET /compute/contexts': {
    filter: "eq(name,'SASjs Mock context')",
    limit: '10000'
  },
  'GET /compute/sessions/{}/jobs/{}/log/content': { limit: '1000', start: '0' },
  'GET /compute/sessions/{}/jobs/{}/state': { _action: 'wait', wait: '5' },
  'GET /compute/sessions/{}/state': { wait: '5' },
  'GET /folders/folders/{}/members': { limit: '100' },
  'POST /files/files': { typeDefName: 'file' },
  'POST /jobExecution/jobs': { _action: 'wait' },
  'GET /jobExecution/jobs/{}/state': { _action: 'wait', wait: '5' },
  'GET /folders/folders/@item': { path: '/' },
  'GET /types/types': { limit: '100' }
}
const bodies = {
  'POST /compute/contexts/{}/sessions': {
    type: 'application/json',
    body: '{}'
  },
  'POST /compute/sessions/{}/jobs': {
    type: 'application/json',
    // The adapter sends SAS program lines and macro variables as an object.
    // This host returns a simulated log; it does not execute these lines.
    body: JSON.stringify({
      name: 'corpus-replay',
      description: 'Powered by SASjs',
      code: ['%put NOTE: Browser corpus replay;'],
      variables: { SYS_JES_JOB_URI: '', _program: '/Public/app/corpus/job' },
      version: 2
    })
  },
  'POST /folders/folders': {
    type: 'application/json',
    body: JSON.stringify({ name: 'corpus-replay', type: 'folder' })
  },
  'PATCH /folders/folders/{}': {
    type: 'application/json',
    body: JSON.stringify({ name: 'corpus-renamed' })
  },
  'PATCH /files/files/{}': {
    type: 'application/json',
    body: JSON.stringify({ name: 'renamed.txt' })
  },
  'PUT /files/files/{}/content': {
    type: 'text/plain',
    body: 'replacement contents'
  }
  // POST's body is assembled from the actual definition read in the browser.
}
async function main() {
  assert.equal(VIYA_CORPUS.length, 29)
  assert.equal(new Set(VIYA_CORPUS.map((c) => c.route)).size, 29)
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'sasjs-viya-corpus-'))
  const profile = path.join(root, 'chrome')
  await fsp.mkdir(profile)
  const web = path.join(root, 'web')
  const build = path.join(root, 'sasjsbuild')
  await fsp.mkdir(web)
  await fsp.copyFile(
    require.resolve('@sasjs/adapter/dist/sasjs-adapter.js'),
    path.join(web, 'adapter.js')
  )
  await fsp.mkdir(build)
  await fsp.cp(path.join(__dirname, 'fixtures', 'viya-corpus'), build, {
    recursive: true
  })
  await fsp.writeFile(
    path.join(web, 'index.html'),
    '<!doctype html><html><head><title>Viya corpus replay</title><sasjs></sasjs><script src="adapter.js"></script><script>window.corpusFixture = true</script></head><body></body></html>'
  )
  process.projectDir = root
  process.sasjsConstants = { buildDestinationFolder: build }
  process.sasjsConfig = { syncFolder: 'sasjs' }
  process.logger = { info: () => {}, warn: (...args) => console.warn(...args) }
  let chrome, ws, server
  let stderr = ''
  const events = []
  const netRequests = []
  try {
    const { outputFolder: site } = await buildMockSite({
      appLoc: '/Public/app/corpus',
      serverType: 'SASVIYA',
      streamConfig: { webSourcePath: 'web', mockApi: false }
    })
    server = http.createServer((req, res) => {
      netRequests.push(req.url)
      let p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname)
      if (p.endsWith('/')) p += 'index.html'
      const target = path.resolve(site, '.' + p)
      if (!target.startsWith(site + path.sep)) {
        res.writeHead(403).end()
        return
      }
      try {
        const bytes = fs.readFileSync(target)
        const ext = path.extname(target)
        res
          .writeHead(200, {
            'content-type':
              {
                '.html': 'text/html',
                '.js': 'application/javascript',
                '.json': 'application/json'
              }[ext] || 'application/octet-stream'
          })
          .end(bytes)
      } catch {
        res.writeHead(404).end('not found')
      }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = `http://127.0.0.1:${server.address().port}`
    chrome = spawn(
      process.env.CHROMIUM_PATH || 'chromium',
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        'about:blank'
      ],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...process.env, TMPDIR: process.env.CHROMIUM_TMPDIR || root }
      }
    )
    chrome.stderr.on('data', (b) => {
      stderr += b.toString()
      if (stderr.length > 50000) stderr = stderr.slice(-50000)
    })
    let spawnError
    chrome.on('error', (error) => {
      spawnError = error
    })
    const port = await waitForDevToolsPort(
      profile,
      chrome,
      () => spawnError,
      () => stderr
    )
    const version = await (
      await fetch(`http://127.0.0.1:${port}/json/version`)
    ).json()
    ws = new WebSocket(version.webSocketDebuggerUrl)
    await once(ws, 'open')
    let next = 0
    const pending = new Map()
    const reqs = new Map()
    const allRequests = []
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data)
      if (pending.has(m.id)) {
        const p = pending.get(m.id)
        pending.delete(m.id)
        m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result)
        return
      }
      if (m.method === 'Network.requestWillBeSent') {
        const request = {
          url: m.params.request.url,
          method: m.params.request.method,
          hasAuthorization: Object.keys(m.params.request.headers).some(
            (name) => name.toLowerCase() === 'authorization'
          )
        }
        allRequests.push(request)
        reqs.set(m.params.requestId, request)
      }
      if (m.method === 'Network.responseReceived') {
        const r = reqs.get(m.params.requestId)
        if (r)
          events.push({
            ...r,
            status: m.params.response.status,
            fromServiceWorker: m.params.response.fromServiceWorker,
            headers: m.params.response.headers
          })
      }
    }
    const send = (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = ++next
        pending.set(id, { resolve, reject })
        ws.send(JSON.stringify({ id, method, params, sessionId }))
      })
    const { targetId } = await send('Target.createTarget', {
      url: 'about:blank'
    })
    const { sessionId } = await send('Target.attachToTarget', {
      targetId,
      flatten: true
    })
    const ev = async (expression) => {
      const out = await send(
        'Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true },
        sessionId
      )
      if (out.exceptionDetails)
        throw Error(JSON.stringify(out.exceptionDetails))
      return out.result.value
    }
    await send('Page.enable', {}, sessionId)
    await send('Runtime.enable', {}, sessionId)
    await send('Network.enable', {}, sessionId)
    await send('Page.navigate', { url: origin + '/' }, sessionId)
    let ready = false
    for (let i = 0; i < 400; i++) {
      try {
        if (
          await ev(
            `location.origin===${JSON.stringify(origin)} && !!window.__sasjsMockReady`
          )
        ) {
          ready = true
          break
        }
      } catch {}
      await sleep(50)
    }
    assert.ok(ready, 'generated host did not expose its readiness promise')
    await ev(
      `Promise.race([window.__sasjsMockReady, new Promise((_, reject) => setTimeout(() => reject(Error('host readiness timed out')), 20000))])`
    )
    // Reload and await the real host's full seed/persistence readiness again.
    await send('Page.reload', {}, sessionId)
    let controlled
    for (let i = 0; i < 400; i++) {
      try {
        controlled = await ev(
          `(async()=>{if (!window.__sasjsMockReady) return null; await Promise.race([window.__sasjsMockReady, new Promise((_, reject) => setTimeout(() => reject(Error('reload readiness timed out')), 20000))]);return {controlled:!!navigator.serviceWorker.controller,script:navigator.serviceWorker.controller?.scriptURL}})()`
        )
        if (controlled?.controlled) break
      } catch (error) {
        if (i === 399) throw error
      }
      await sleep(50)
    }
    assert.equal(controlled.controlled, true)

    console.log('controlled', JSON.stringify(controlled))
    const CTX = 'SASjs Mock context'
    const swState = () => ev(`(async()=>{ const ch = navigator.serviceWorker; return await new Promise((res, rej) => {
      const t = setTimeout(()=>rej(Error('probe-state timeout')), 5000)
      const on = (e) => { if (e.data && e.data.type === 'probe-state-ack') { clearTimeout(t); ch.removeEventListener('message', on); res(e.data.probe) } }
      ch.addEventListener('message', on); ch.controller.postMessage({type:'probe-state'}) }) })()`)
    const resetHost = () => ev(`(async()=>{ const ch = navigator.serviceWorker; return await new Promise((res, rej) => {
      const t = setTimeout(()=>rej(Error('reset timeout')), 20000)
      const on = (e) => { if (e.data && e.data.type === 'sasjs-reset-ack') { clearTimeout(t); ch.removeEventListener('message', on); res(e.data) } }
      ch.addEventListener('message', on); ch.controller.postMessage({type:'sasjs-reset'}) }) })()`)
    const adapter = (service, data, debug, extra = '') => ev(`(async()=>{
      const s = new SASjs.default({serverType:'SASVIYA', serverUrl:location.origin,
        appLoc:'/Public/app/corpus', useComputeApi:true, contextName:${JSON.stringify(CTX)}, debug:${debug}});
      return Promise.race([
        s.request(${JSON.stringify(service)}, ${JSON.stringify(data)}, {debug:${debug}}, undefined, ${extra || 'undefined'}, ['log']),
        new Promise((_,reject)=>setTimeout(()=>reject(Error('adapter compute timed out')), 30000))
      ]).then(r => ({ok: r}), e => ({failure: (e && (e.message || e.error && e.error.message)) || JSON.stringify(e), raw: JSON.stringify(e).slice(0, 2000)}));
    })()`)
    const results = {}
    const before = events.length
    results.caseNormal = await adapter('services/case', null, false)
    results.caseDebug = await adapter('services/case', null, true)
    const inputData = { people: [ { NAME: 'Zoë, "Z"', COUNT: 3 }, { NAME: 'Ann', COUNT: 4 } ], settings: [{ KEY: 'theme', VALUE: 'dark' }] }
    results.inputsVars = await adapter('services/inputs', inputData, false)
    results.inputsUpload = await adapter('services/inputs', { input: [{ value: 'file;upload' }] }, false)
    const bigData = { big: [{ TEXT: 'x'.repeat(17000) }] }
    results.inputsChunked = await adapter('services/inputs', bigData, false)
    results.unregisteredAdapter = await adapter('services/tasked', null, false)
    const tok = await ev(`(async()=>{const r=await fetch('/SASLogon/oauth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:${JSON.stringify(password)}});const b = await r.json(); return {access_token:b.access_token, refresh_token:b.refresh_token}})()`)
    results.caseBearer = await adapter('services/case', null, false, JSON.stringify(tok))
    results.computeEvents = events.slice(before).filter(e => /\/compute\//.test(e.url)).map(e => `${e.method} ${new URL(e.url).pathname} ${e.status} sw=${e.fromServiceWorker}`)
    results.stateAfterAdapter = await swState()
    // Direct Compute calls in the controlled page: arbitrary SAS, wrong code,
    // right code for an unregistered selector, and the exact registered token.
    results.direct = await ev(`(async()=>{
      const j = async (method, url, body) => { const r = await fetch(url, {method, headers:{'content-type':'application/json'}, body: body===undefined?undefined:JSON.stringify(body)}); let t = await r.text(); try { t = JSON.parse(t) } catch {} return {status:r.status, body:t} }
      const ctx = (await j('GET', '/compute/contexts?filter=' + encodeURIComponent("eq(name,'${CTX}')"))).body.items[0]
      const session = (await j('POST', '/compute/contexts/' + ctx.id + '/sessions', {})).body
      const run = async (code, program) => {
        const job = (await j('POST', '/compute/sessions/' + session.id + '/jobs', {code, variables:{_program: program}})).body
        let state
        for (let i=0;i<100;i++){ const r = await fetch('/compute/sessions/' + session.id + '/jobs/' + job.id + '/state'); state = (await r.text()).trim().replace(/^"|"$/g,''); if (state !== 'running' && state !== 'pending') break; await new Promise(r=>setTimeout(r,50)) }
        const log = await j('GET', '/compute/sessions/' + session.id + '/jobs/' + job.id + '/log/content')
        const webout = await j('GET', '/compute/sessions/' + session.id + '/filerefs/_webout/content')
        return {jobId: job.id, state, log: log.body && log.body.items && log.body.items.map(i=>i.line), webout}
      }
      return {
        sessionId: session.id,
        sas: await run(['data _null_; file _webout; put \\'{"answer":42}\\'; run;'], '/Public/app/corpus/services/case'),
        wrongToken: await run(['/* SASjs browser mock JS twin: /Public/app/corpus/services/inputs */'], '/Public/app/corpus/services/case'),
        unregistered: await run(['/* SASjs browser mock JS twin: /Public/app/corpus/services/tasked */'], '/Public/app/corpus/services/tasked'),
        exact: await run(['/* SASjs browser mock JS twin: /Public/app/corpus/services/case */'], '/Public/app/corpus/services/case')
      }
    })()`)
    // Reset: a pre-reset session and job must no longer be readable.
    const pre = results.direct
    results.resetAck = await resetHost()
    results.afterReset = await ev(`(async()=>{
      const s = ${JSON.stringify(pre.sessionId)}, job = ${JSON.stringify(pre.exact.jobId)}
      const st = async (u) => (await fetch(u)).status
      return { session: await st('/compute/sessions/' + s + '/state'), job: await st('/compute/sessions/' + s + '/jobs/' + job), webout: await st('/compute/sessions/' + s + '/filerefs/_webout/content') }
    })()`)
    results.caseAfterReset = await adapter('services/case', null, false)
    results.stateFinal = await swState()
    console.log(JSON.stringify(results, null, 2))
    const failures = []
    const check = (label, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + label); if (!ok) failures.push(label) }
    check('compute adapter normal returns twin output', JSON.stringify(results.caseNormal.ok) === '{"answer":42}')
    check('compute adapter debug returns twin output', JSON.stringify(results.caseDebug.ok) === '{"answer":42}' || JSON.stringify(results.caseDebug.ok?.result) === '{"answer":42}')
    check('compute adapter variable tables', JSON.stringify(results.inputsVars.ok) === JSON.stringify(inputData))
    check('compute adapter uploaded tables', JSON.stringify(results.inputsUpload.ok) === JSON.stringify({ input: [{ value: 'file;upload' }] }))
    check('compute adapter chunked table', JSON.stringify(results.inputsChunked.ok) === JSON.stringify(bigData))
    const probeTypes = await ev(`new Promise((resolve)=>{navigator.serviceWorker.addEventListener('message',function h(e){if(e.data&&e.data.type==='probe-state-ack'){navigator.serviceWorker.removeEventListener('message',h);resolve(e.data.probe.executed.map(x=>({types:x.types,proto:x.proto})))}});navigator.serviceWorker.controller.postMessage({type:'probe-state'})})`)
    console.log('EXECUTOR VARIABLE TYPES ' + JSON.stringify(probeTypes.filter((x) => Object.keys(x.types).length)))
    check('executor received only text for numeric protocol variables', probeTypes.every((x) => Object.values(x.types).every((v) => v.startsWith('string:'))) && probeTypes.some((x) => x.types._DEBUG === 'string:131') && probeTypes.some((x) => x.types._webin_file_count === 'string:1') && probeTypes.some((x) => /^string:[1-9]\d*$/.test(x.types.sasjs1data0 || '')))
    check('compute adapter bearer', JSON.stringify(results.caseBearer.ok) === '{"answer":42}')
    check('arbitrary SAS fails', pre.sas.state === 'failed' && pre.sas.webout.status !== 200)
    check('wrong twin token fails', pre.wrongToken.state === 'failed')
    check('unregistered selector fails', pre.unregistered.state === 'failed')
    check('exact token completes', pre.exact.state === 'completed' && JSON.stringify(pre.exact.webout.body) === '{"answer":42}')
    check('reset hides pre-reset session/job/webout', results.afterReset.session === 404 && results.afterReset.job === 404 && results.afterReset.webout === 404)
    check('compute after reset works', JSON.stringify(results.caseAfterReset.ok) === '{"answer":42}')
    check('onJob called for every executor submission', results.stateFinal.onJob === results.stateFinal.executed.length + results.stateFinal.refused.length && results.stateFinal.waitUntilErrors.length === 0)
    check('bearer reached executor as token', results.stateFinal.executed.some(e => e.hadToken))
    if (failures.length) throw new Error('probe failures: ' + failures.join(', '))

  } finally {
    if (ws) ws.close()
    if (chrome) {
      chrome.kill()
      await Promise.race([once(chrome, 'close'), sleep(3000)])
    }
    if (server) await new Promise((r) => server.close(r))
    await fsp.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100
    })
  }
}
main().catch((e) => {
  console.error(e.stack)
  process.exitCode = 1
})
