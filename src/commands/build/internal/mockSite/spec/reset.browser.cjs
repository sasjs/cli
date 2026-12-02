#!/usr/bin/env node
/* istanbul ignore file -- browser harness, not unit-test coverage */
// What a reset of the browser mock leaves behind, checked in a real generated
// mock site with its real service worker and headless Chromium.
//
// A reset is meant to be the site as a fresh browser finds it. `fresh` checks
// exactly that, with a second tab open. Each other case puts something of the
// old site in flight - a job held on a local HTTP response, a nested API write
// held at the storage port, a page's IndexedDB write held before it opens -
// resets, lets the old work finish, and checks that none of it is in the new
// site, either in the worker's drive or in what is stored.
//
// After `npm run build`, with a short TMPDIR (Chromium's socket path is limited):
//   node this-file                      every case, each in its own browser
//   RESET_CASE=<case> node this-file    one case
// Cases: fresh | plain | node | nested-commit | persist-two-tab
// Requires Node 24+ and Chromium (CHROMIUM_PATH, default `chromium`).
// No external backend is contacted.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const { spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const os = require('node:os')
const { waitForDevToolsPort } = require('./devToolsPort.cjs')
const {
  buildMockSite
} = require('../../../../../../build/commands/build/internal/mockSite/mockSite')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const CASES = ['fresh', 'plain', 'node', 'nested-commit', 'persist-two-tab']
const CASE = process.env.RESET_CASE
if (CASE === undefined) {
  // every case, each in a process and a browser of its own
  for (const name of CASES) {
    const run = spawnSync(process.execPath, [__filename], {
      env: { ...process.env, RESET_CASE: name },
      stdio: 'inherit'
    })
    if (run.status !== 0) {
      console.error('FAIL reset: ' + name)
      process.exit(run.status || 1)
    }
    console.log('PASS reset: ' + name)
  }
  process.exit(0)
}
if (!CASES.includes(CASE)) {
  console.error('RESET_CASE must be one of: ' + CASES.join(', '))
  process.exit(2)
}
async function main() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'sasjs-reset-'))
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
    path.join(build, 'viya-mock-jobs.json'),
    JSON.stringify([
      'services/plain',
      'services/node',
      'services/persist',
      'services/nested-commit'
    ])
  )
  for (const name of ['plain', 'node']) {
    const module = name === 'plain' ? 'fs' : 'node:fs'
    await fsp.writeFile(
      path.join(build, 'services', name + '.js'),
      `const target = require('${module}'); await fetch('/__reset_barrier'); target.writeFileSync('/sasjs/drive/files/Public/app/corpus/${name}-late.txt', 'late'); _webout = '{}'`
    )
  }
  await fsp.writeFile(
    path.join(build, 'services', 'nested-commit.js'),
    `const form = new FormData(); form.append('file', new Blob(['late']), 'nested-commit-late.txt'); await fetch('/SASjsApi/drive/file?_filePath='+encodeURIComponent('/Public/app/corpus/nested-commit-late.txt'), {method:'POST',body:form}); _webout='{}'`
  )
  await fsp.writeFile(
    path.join(build, 'services', 'persist.js'),
    "fs.writeFileSync('/sasjs/drive/files/Public/app/corpus/persist-late.txt', 'old'); _webout = '{}'"
  )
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
  let barrierStarted = false
  let barrierResponse = null
  const netRequests = []
  try {
    const { outputFolder: site } = await buildMockSite({
      appLoc: '/Public/app/corpus',
      serverType: 'SASVIYA',
      streamConfig: { webSourcePath: 'web', mockApi: false }
    })
    // Hold the real drive port for this one nested write: the API has
    // dispatched and passed its own validation, and the write is all that is
    // left. Everything else, the reset included, is the shipped code.
    if (CASE === 'nested-commit') {
      const workerPath = path.join(site, 'sw.js')
      let worker = await fsp.readFile(workerPath, 'utf8')
      const marker = 'const DRIVE_STORE = R.driveStore'
      assert.ok(worker.includes(marker))
      worker = worker.replace(
        marker,
        marker +
          `\nconst originalWrite = DRIVE_STORE.write;\nDRIVE_STORE.write = async (...args) => {\n  if (String(args[0]).endsWith('/nested-commit-late.txt')) await fetch('/__reset_barrier');\n  return originalWrite(...args);\n};`
      )
      await fsp.writeFile(workerPath, worker)
    }
    server = http.createServer((req, res) => {
      netRequests.push(req.url)
      if (req.url === '/__reset_barrier') {
        barrierStarted = true
        barrierResponse = res
        return
      }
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
        env: { ...process.env, TMPDIR: root }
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
          method: m.params.request.method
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
    const drive = '/sasjs/drive/files/Public/app/corpus/'
    /** Waits until the page is the site, booted, and controlled by a worker. */
    const siteReady = async (evaluate = ev, label = 'page') => {
      for (let i = 0; i < 400; i++) {
        try {
          if (
            await evaluate(
              `(async()=>{if(!window.__sasjsMockReady)return false;await window.__sasjsMockReady;return !!navigator.serviceWorker.controller})()`
            )
          )
            return
        } catch {}
        await sleep(50)
      }
      assert.fail(label + ' did not come back controlled and ready')
    }
    /** A second tab on the same site, as another window of the same browser. */
    const secondTab = async () => {
      const second = await send('Target.createTarget', { url: 'about:blank' })
      const attached = await send('Target.attachToTarget', {
        targetId: second.targetId,
        flatten: true
      })
      const evaluate = async (expression) => {
        const out = await send(
          'Runtime.evaluate',
          { expression, awaitPromise: true, returnByValue: true },
          attached.sessionId
        )
        if (out.exceptionDetails)
          throw Error(JSON.stringify(out.exceptionDetails))
        return out.result.value
      }
      await send('Page.enable', {}, attached.sessionId)
      await send('Runtime.enable', {}, attached.sessionId)
      await send('Page.navigate', { url: origin + '/' }, attached.sessionId)
      await siteReady(evaluate, 'second tab')
      return evaluate
    }
    /** What the new site holds, in the worker and in storage. */
    const siteHolds = async (file) =>
      await ev(
        `(async()=>({live:Object.hasOwn((await window.SASjsMock.snapshot()).files,${JSON.stringify(file)}),stored:Object.hasOwn(await window.SASjsMock.readAll(),${JSON.stringify(file)})}))()`
      )
    /** Starts a registered job without waiting for it. */
    const startJob = (name) =>
      ev(`(async()=>{
        const p=${JSON.stringify('/Public/app/corpus/services/' + name)};
        const definition=await (await fetch('/jobDefinitions/definitions/'+encodeURIComponent(p))).json();
        window.__job=fetch('/jobExecution/jobs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jobDefinition:definition,arguments:{_program:p}})}).then(r=>r.status,()=>'aborted');
      })()`)
    /** Checks now, then again after a page load and a forced worker restart. */
    const assertAbsent = async (file, what) => {
      const now = await siteHolds(file)
      await send('Page.reload', {}, sessionId)
      await siteReady()
      await send('ServiceWorker.enable', {}, sessionId)
      await send('ServiceWorker.stopAllWorkers', {}, sessionId)
      await sleep(200)
      const later = await siteHolds(file)
      console.log('RESET', JSON.stringify({ case: CASE, now, later }))
      assert.deepEqual(
        { now, later },
        {
          now: { live: false, stored: false },
          later: { live: false, stored: false }
        },
        what
      )
    }

    if (CASE === 'fresh') {
      // a site that has been used: a file, an account, a chosen subject, and
      // the application's own keys in local and session storage
      const second = await secondTab()
      const before = await ev(`(async()=>{
        const form=new FormData(); form.append('file', new Blob(['mine']), 'mine.txt');
        const file=(await fetch('/SASjsApi/drive/file?_filePath='+encodeURIComponent('/Public/app/corpus/mine.txt'),{method:'POST',body:form})).status;
        const user=(await fetch('/SASjsApi/user',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'visitor',displayName:'Visitor',password:'visitorpass',isAdmin:false,isActive:true})})).status;
        localStorage.setItem('app-setting','dark'); sessionStorage.setItem('app-session','open');
        window.__beforeReset=true;
        return {file,user,databases:(await indexedDB.databases()).map(d=>d.name).sort()};
      })()`)
      assert.deepEqual(
        { file: before.file, user: before.user },
        { file: 200, user: 200 }
      )
      assert.deepEqual(before.databases, ['sasjs-mock-host'])
      for (let i = 0; i < 200; i++) {
        if ((await siteHolds(drive + 'mine.txt')).stored) break
        await sleep(25)
      }
      assert.equal((await siteHolds(drive + 'mine.txt')).stored, true)
      // session storage is each tab's own, so the other tab has its own to lose
      await second(
        "(()=>{sessionStorage.setItem('app-session','other tab');window.__beforeReset=true})()"
      )

      // the page's own reset: it loads the page again, here and in the other tab
      await ev(`(()=>{window.SASjsMock.reset();return true})()`)
      const reloaded = async (evaluate, label) => {
        for (let i = 0; i < 400; i++) {
          try {
            if (
              await evaluate(
                '!window.__beforeReset && !!window.__sasjsMockReady'
              )
            )
              return
          } catch {}
          await sleep(50)
        }
        assert.fail(label + ' was not loaded again by the reset')
      }
      await reloaded(ev, 'the resetting tab')
      await siteReady()
      await reloaded(second, 'the other tab')
      await siteReady(second, 'second tab')

      const after = await ev(`(async()=>{
        const snapshot=await window.SASjsMock.snapshot();
        return {
          live:Object.hasOwn(snapshot.files,${JSON.stringify(drive + 'mine.txt')}),
          stored:Object.hasOwn(await window.SASjsMock.readAll(),${JSON.stringify(drive + 'mine.txt')}),
          users:(await (await fetch('/SASjsApi/user')).json()).map(u=>u.username).sort(),
          identity:await window.SASjsMock.identity(),
          local:Object.keys(localStorage).filter(k=>!k.startsWith('sasjs-mock-')).sort(),
          counter:localStorage.getItem('sasjs-mock-reset'),
          worker:new URL(navigator.serviceWorker.controller.scriptURL).searchParams.get('reset'),
          session:Object.keys(sessionStorage).sort()
        }
      })()`)
      console.log('RESET', JSON.stringify({ case: CASE, after }))
      assert.equal(after.live, false, 'the file is still in the drive')
      assert.equal(after.stored, false, 'the file is still stored')
      assert.ok(!after.users.includes('visitor'), 'the account survived')
      assert.deepEqual(after.local, [], 'local storage was not cleared')
      assert.equal(after.counter, '1')
      // a new worker, not the old one emptied: its address carries the count
      assert.equal(after.worker, '1', 'the old worker still controls the page')
      assert.deepEqual(after.session, [], 'session storage was not cleared')
      // the other tab is on the new site too, under the new worker
      assert.deepEqual(
        await second(
          `(async()=>({old:Object.hasOwn((await window.SASjsMock.snapshot()).files,${JSON.stringify(drive + 'mine.txt')}),worker:new URL(navigator.serviceWorker.controller.scriptURL).searchParams.get('reset'),session:Object.keys(sessionStorage).sort()}))()`
        ),
        { old: false, worker: '1', session: [] }
      )
      // and the old database is gone once nothing has it open
      let databases
      for (let i = 0; i < 100; i++) {
        databases = await ev(
          '(async()=>(await indexedDB.databases()).map(d=>d.name).sort())()'
        )
        if (databases.length === 1) break
        await sleep(50)
      }
      assert.deepEqual(databases, ['sasjs-mock-host#1'])
      // the reset site works: a new file is written and kept
      const again = await ev(`(async()=>{
        const form=new FormData(); form.append('file', new Blob(['new']), 'new.txt');
        return (await fetch('/SASjsApi/drive/file?_filePath='+encodeURIComponent('/Public/app/corpus/new.txt'),{method:'POST',body:form})).status})()`)
      assert.equal(again, 200)
      return
    }

    if (CASE === 'persist-two-tab') {
      // A job has finished and reported its file; the other tab's write of it
      // to IndexedDB is held before it opens the database.
      const second = await secondTab()
      await second(`(()=>{
        const real = indexedDB.open.bind(indexedDB);
        window.__opensHeld = []; window.__holdStorage = true;
        indexedDB.open = function(...args) {
          if (!window.__holdStorage) return real(...args);
          const proxy = {}; window.__opensHeld.push(()=>{
            const req=real(...args);
            req.onupgradeneeded=e=>proxy.onupgradeneeded?.(e);
            req.onsuccess=e=>{proxy.result=req.result;proxy.onsuccess?.(e)};
            req.onerror=e=>{proxy.error=req.error;proxy.onerror?.(e)};
          }); return proxy;
        };
      })()`)
      await startJob('persist')
      assert.equal(await ev('window.__job'), 201)
      let held = 0
      for (let i = 0; i < 200 && !held; i++) {
        held = await second('window.__opensHeld.length')
        if (!held) await sleep(25)
      }
      assert.ok(held > 0, 'the pre-reset write must be held')
      assert.equal(
        await ev(
          `window.SASjsMock.reset({reload:false}).then(()=>null,e=>String(e))`
        ),
        null
      )
      // released at once: whether or not that tab has been loaded again yet,
      // the write it was holding is for the database the reset left behind
      await second(
        `(()=>{try{window.__holdStorage=false;(window.__opensHeld||[]).splice(0).forEach(release=>release())}catch(e){};return true})()`
      ).catch(() => {})
      await send('Page.reload', {}, sessionId)
      await siteReady()
      await sleep(500)
      await assertAbsent(
        drive + 'persist-late.txt',
        'a write queued before the reset reached the new site'
      )
      return
    }

    // plain | node | nested-commit: a job of the old site is still running
    await startJob(CASE)
    const deadline = Date.now() + 10000
    while (!barrierStarted && Date.now() < deadline) await sleep(25)
    assert.ok(barrierStarted, CASE + ': the job did not reach its barrier')
    assert.equal(
      await ev(
        `window.SASjsMock.reset({reload:false}).then(()=>null,e=>String(e))`
      ),
      null
    )
    await send('Page.reload', {}, sessionId)
    await siteReady()
    // the new site is up; now let the old job finish what it was doing
    barrierResponse.writeHead(200).end('release')
    await sleep(1000)
    await assertAbsent(
      drive + CASE + '-late.txt',
      'a job of the old site wrote into the new one'
    )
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
