import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { getWeboutPrelude } from '@sasjs/utils'
import { DRIVE_FORMAT, WEBOUT_SENTINELS } from '../mockSite'

/**
 * The parity claim of a browser-hosted build is that a service runs in the
 * browser exactly as it runs as a stored program. That claim lives in
 * runtime-core.js (parameter emission, WEBIN refs, program resolution, webout
 * precedence, the error shape), so it is tested directly against the file the
 * site ships.
 */
const appLoc = '/Public/app/test'

const drivePath = (relative: string) =>
  `/sasjs/drive/files${appLoc}/${relative}`

const loadRuntime = () => {
  ;(global as any).self = {}
  jest.resetModules()

  const runtime = require('../assets/runtime-core.js')

  // the host declares its run times, and the site's worker does the same from its own
  // `RUN_TIMES` (sw.js): an extension-less program is resolved in that order, so a runtime
  // driven without a declaration resolves exact paths only
  runtime.setRunTimes(['js', 'sas'])

  return runtime
}

const jsonResponse = (body: any) => ({
  ok: true,
  json: async () => body
})

/** The webout() block the build ships, with its sentinels still in place. */
const weboutPrelude = () => ({
  sentinels: WEBOUT_SENTINELS,
  template: getWeboutPrelude({
    weboutPath: WEBOUT_SENTINELS.weboutPath,
    headersPath: WEBOUT_SENTINELS.headersPath,
    program: WEBOUT_SENTINELS.program,
    debug: WEBOUT_SENTINELS.debug,
    username: WEBOUT_SENTINELS.username,
    userId: WEBOUT_SENTINELS.userId,
    apiServerUrl: WEBOUT_SENTINELS.apiServerUrl
  })
})

const seedDrive = async (
  runtime: any,
  files: { [path: string]: string },
  prelude?: { sentinels: any; template: string }
) => {
  ;(global as any).fetch = jest.fn(async (url: string) => {
    if (url.includes('mock-config')) return jsonResponse({ appLoc })
    if (url.includes('vfs-seed')) return jsonResponse({ files })
    if (url.includes('webout-prelude'))
      return prelude
        ? jsonResponse(prelude)
        : { ok: false, json: async () => ({}) }
    return { ok: false, json: async () => ({}) }
  })
  await runtime.seed()
}

describe('browser runtime', () => {
  it('preserves restored session files when transient runs overlap', async () => {
    const runtime = loadRuntime()
    const old = '/sasjs/sessions/s1/important.txt'
    await runtime.load({ [old]: 'keep' })
    let resume!: () => void
    let started!: () => void
    const ready = new Promise<void>((resolve) => (started = resolve))
    const gate = new Promise<void>((resolve) => (resume = resolve))
    const first = runtime.run({
      code: "fs.writeFileSync(weboutPath, 'first'); await fetch('hold')",
      transientSession: true,
      execution: {
        fetch: () => {
          started()
          return gate
        },
        user: {}
      }
    })
    await ready
    const second = await runtime.run({
      code: "fs.writeFileSync(weboutPath, 'second')",
      transientSession: true,
      execution: { user: {} }
    })
    expect(second.webout).toBe('second')
    resume()
    expect((await first).webout).toBe('first')
    expect(runtime.dumpAll()[old]).toBe('keep')
    expect(runtime.takeDirty()[old]).toBeUndefined()
    expect(
      Object.keys(runtime.dumpAll()).filter((p) =>
        p.startsWith('/sasjs/sessions/')
      )
    ).toEqual([old])
  })
  it('never reports an in-flight transient session while another run persists', async () => {
    const runtime = loadRuntime()
    await runtime.load({})
    let resume!: () => void
    let started!: () => void
    const ready = new Promise<void>((resolve) => {
      started = resolve
    })
    const gate = new Promise<void>((resolve) => {
      resume = resolve
    })
    const transient = runtime.run({
      code: "fs.writeFileSync(weboutPath, 'secret interim'); await fetch('hold'); _webout = 'done'",
      transientSession: true,
      execution: {
        fetch: () => {
          started()
          return gate
        },
        user: {}
      }
    })
    await ready
    const normal = await runtime.run({
      code: "fs.writeFileSync('/sasjs/drive/files/ordinary.txt', 'saved')"
    })
    expect(normal.error).toBeNull()
    const changes = runtime.takeDirty()
    expect(changes['/sasjs/drive/files/ordinary.txt']).toBe('saved')
    expect(JSON.stringify(changes)).not.toContain('secret interim')
    expect(JSON.stringify(runtime.dumpAll())).not.toContain('secret interim')
    resume()
    await transient
  })

  afterEach(() => {
    delete (global as any).self
    delete (global as any).fetch
  })

  /**
   * A sharded drive is read without fetching what the request does not need.
   *
   * The build splits a captured drive so a first page does not download every
   * app's bundle. What must hold here is that the split is invisible: a listing,
   * an existence check and a stat answer for files whose bytes are still on the
   * site, and only a read goes back for them.
   */
  it('answers for a sharded drive without fetching the pieces it does not need', async () => {
    const runtime = loadRuntime()
    const indexShard = `${drivePath('index.json')}`
    const bundleShard = `${drivePath('services/web/index.bundle.js')}`
    const bundle = 'x'.repeat(400)
    const fetched: string[] = []

    ;(global as any).fetch = jest.fn(async (url: string) => {
      fetched.push(url)
      if (url.includes('mock-config')) return jsonResponse({ appLoc })
      if (/vfs-snapshot-\d+\.json/.test(url)) {
        const id = Number(/vfs-snapshot-(\d+)\.json/.exec(url)![1])
        const files =
          id === 0 ? { [indexShard]: '{"apps":[]}' } : { [bundleShard]: bundle }
        return jsonResponse({ format: DRIVE_FORMAT, files })
      }
      if (url.includes('vfs-snapshot'))
        return jsonResponse({
          format: DRIVE_FORMAT,
          sharded: true,
          boot: 0,
          entries: {
            [indexShard]: { shard: 0, bytes: 12 },
            [bundleShard]: { shard: 1, bytes: bundle.length }
          },
          shards: [
            { id: 0, file: 'host/vfs-snapshot-0.json' },
            { id: 1, file: 'host/vfs-snapshot-1.json' }
          ]
        })
      return { ok: false, json: async () => ({}) }
    })

    await runtime.seed()

    // the boot shard came with the drive; the bundle did not
    expect(fetched.some((url) => url.includes('vfs-snapshot-1'))).toBe(false)

    const listing = runtime.run({
      code: [
        `const bundle = '${bundleShard}'`,
        `const folder = '${drivePath('services/web')}'`,
        `const seen = fs.readdirSync(folder).join(',')`,
        `_webout = [seen, fs.existsSync(bundle), fs.statSync(bundle).size].join('|')`
      ].join('\n')
    })
    expect(listing.error).toBeNull()
    expect(listing.webout).toBe(`index.bundle.js|true|${bundle.length}`)

    // a read cannot wait, so it says which file it needs rather than answering
    // with an empty one - that is the signal the host retries on
    const refused = runtime.run({
      code: [
        `let code = 'none'`,
        `try { fs.readFileSync('${bundleShard}') } catch (e) { code = e.code }`,
        `_webout = code`
      ].join('\n')
    })
    expect(refused.webout).toBe(runtime.PENDING_CODE)

    await runtime.ensurePaths([bundleShard])
    expect(fetched.some((url) => url.includes('vfs-snapshot-1'))).toBe(true)

    const read = runtime.run({
      code: `_webout = String(fs.readFileSync('${bundleShard}').length)`
    })
    expect(read.webout).toBe(String(bundle.length))
  })

  /**
   * A shard that cannot be read is named, not silently absent.
   *
   * The drive answers for a file it holds whether or not its bytes are in
   * memory, so a piece that fails to arrive is the one way a read can end up
   * with nothing: saying which file was missing is the difference between a
   * broken deployment and a mystery.
   */
  it('names a shard it cannot fetch, and refuses one of another format', async () => {
    const runtime = loadRuntime()
    const missing = `${drivePath('missing.json')}`
    const foreign = `${drivePath('foreign.bin')}`
    const index = (shardFiles: string[]) => ({
      format: DRIVE_FORMAT,
      sharded: true,
      boot: 0,
      entries: Object.fromEntries(
        shardFiles.map((path, i) => [path, { shard: i + 1, bytes: 4 }])
      ),
      shards: [
        { id: 0, file: 'host/vfs-snapshot-0.json' },
        ...shardFiles.map((_, i) => ({
          id: i + 1,
          file: `host/vfs-snapshot-${i + 1}.json`
        }))
      ]
    })

    ;(global as any).fetch = jest.fn(async (url: string) => {
      if (url.includes('mock-config')) return jsonResponse({ appLoc })
      if (url.includes('vfs-snapshot-0')) return jsonResponse({ files: {} })
      if (url.includes('vfs-snapshot-1')) return { ok: false, status: 404 }
      if (url.includes('vfs-snapshot-2'))
        return jsonResponse({ format: 99, files: {} })
      if (url.includes('vfs-snapshot'))
        return jsonResponse(index([missing, foreign]))
      return { ok: false, json: async () => ({}) }
    })

    await runtime.seed()

    await expect(runtime.ensurePaths([missing])).rejects.toThrow(
      /vfs-snapshot-1\.json.*404/
    )
    await expect(runtime.ensurePaths([foreign])).rejects.toThrow(/format 99/)
  })

  it('boots without its boot shard, and names the piece a read could not fetch', async () => {
    const runtime = loadRuntime()
    const path = `${drivePath('config.json')}`

    ;(global as any).fetch = jest.fn(async (url: string) => {
      if (url.includes('mock-config'))
        return jsonResponse({ appLoc, snapshotShards: 1 })
      if (/vfs-snapshot-0\.json/.test(url)) return { ok: false, status: 404 }
      if (url.includes('vfs-snapshot'))
        return jsonResponse({
          format: DRIVE_FORMAT,
          sharded: true,
          boot: 0,
          entries: { [path]: { shard: 0, bytes: 2 } },
          shards: [{ id: 0, file: 'host/vfs-snapshot-0.json' }]
        })
      return { ok: false, json: async () => ({}) }
    })

    // a half-uploaded deploy must not leave the page with no drive at all
    await expect(runtime.seed()).resolves.toEqual(
      expect.objectContaining({ booted: true, driveError: expect.any(String) })
    )
    await expect(runtime.ensurePaths([path])).rejects.toThrow(
      /vfs-snapshot-0\.json.*404/
    )
  })

  it('counts the pieces still on the site in the drive total', async () => {
    const runtime = loadRuntime()
    const onSite = `${drivePath('bundle.js')}`

    ;(global as any).fetch = jest.fn(async (url: string) => {
      if (url.includes('mock-config'))
        return jsonResponse({ appLoc, snapshotShards: 2 })
      if (/vfs-snapshot-0\.json/.test(url))
        return jsonResponse({ files: { [drivePath('small.txt')]: 'ab' } })
      if (url.includes('vfs-snapshot'))
        return jsonResponse({
          format: DRIVE_FORMAT,
          sharded: true,
          boot: 0,
          entries: {
            [drivePath('small.txt')]: { shard: 0, bytes: 2 },
            [onSite]: { shard: 1, bytes: 4096 }
          },
          shards: [
            { id: 0, file: 'host/vfs-snapshot-0.json' },
            { id: 1, file: 'host/vfs-snapshot-1.json' }
          ]
        })
      return { ok: false, json: async () => ({}) }
    })

    await runtime.seed()

    // the piece nobody read is still part of the drive
    expect(runtime.stats()).toEqual(
      expect.objectContaining({ files: 1, onSite: 1, bytes: 2 + 4096 })
    )
  })

  /**
   * A deletion outlives the page, and the index must not undo it.
   *
   * A sharded site's index lists every file the build ships, so a file the
   * visitor removed would come back with the next page load - the tombstone the
   * page keeps is what stops it.
   */
  it('keeps a deleted file deleted across a restore', async () => {
    const runtime = loadRuntime()
    const captured = `${drivePath('captured.txt')}`
    const kept = `${drivePath('kept.txt')}`

    ;(global as any).fetch = jest.fn(async (url: string) => {
      if (url.includes('mock-config'))
        return jsonResponse({ appLoc, snapshotShards: 1 })
      if (/vfs-snapshot-0\.json/.test(url))
        return jsonResponse({ files: { [kept]: 'kept' } })
      if (url.includes('vfs-snapshot'))
        return jsonResponse({
          format: DRIVE_FORMAT,
          sharded: true,
          boot: 0,
          entries: {
            [captured]: { shard: 0, bytes: 8 },
            [kept]: { shard: 0, bytes: 4 }
          },
          shards: [{ id: 0, file: 'host/vfs-snapshot-0.json' }]
        })
      return { ok: false, json: async () => ({}) }
    })

    await runtime.load({ [kept]: 'kept' }, [captured])

    expect(runtime.stats()).toEqual(
      expect.objectContaining({ files: 1, onSite: 0 })
    )
    const read = runtime.run({
      code: [
        `let seen = 'read'`,
        `try { fs.readFileSync('${captured}') } catch (e) { seen = e.code }`,
        `_webout = [fs.existsSync('${captured}'), seen].join('|')`
      ].join('\n')
    })
    expect(read.webout).toBe('false|ENOENT')
  })

  it('asks for no drive index when the build shipped an unsharded capture', async () => {
    const runtime = loadRuntime()
    const fetched: string[] = []

    ;(global as any).fetch = jest.fn(async (url: string) => {
      fetched.push(url)
      if (url.includes('mock-config')) return jsonResponse({ appLoc })
      return { ok: false, json: async () => ({}) }
    })

    // a site built before the split carries no count, and the warm path must not
    // pay a request for an index that does not exist
    await runtime.load({ [drivePath('a.txt')]: 'a' })

    expect(fetched.some((url) => url.includes('vfs-snapshot'))).toBe(false)
  })

  it('restores a drive whose boot shard did not arrive, and says so', async () => {
    const runtime = loadRuntime()
    const path = `${drivePath('config.json')}`

    ;(global as any).fetch = jest.fn(async (url: string) => {
      if (url.includes('mock-config'))
        return jsonResponse({ appLoc, snapshotShards: 1 })
      if (/vfs-snapshot-0\.json/.test(url)) return { ok: false, status: 404 }
      if (url.includes('vfs-snapshot'))
        return jsonResponse({
          format: DRIVE_FORMAT,
          sharded: true,
          boot: 0,
          entries: { [path]: { shard: 0, bytes: 2 } },
          shards: [{ id: 0, file: 'host/vfs-snapshot-0.json' }]
        })
      return { ok: false, json: async () => ({}) }
    })

    // a returning visitor must not be refused where a fresh visitor is only
    // short: the restore reports the failure and keeps the index
    await expect(runtime.load({})).resolves.toEqual(
      expect.objectContaining({ booted: true, driveError: expect.any(String) })
    )
  })

  /**
   * A write over a captured file replaces it, in both directions.
   *
   * The file's bytes are still on the site, so it is in the index as well as in
   * memory unless the write takes it out - and then a listing names it twice, the
   * drive total counts it twice, and a piece fetched later puts the capture's copy
   * back over the visitor's.
   */
  it('takes a written path out of the capture, so it is counted and listed once', async () => {
    const runtime = loadRuntime()
    const path = `${drivePath('overwritten.txt')}`

    ;(global as any).fetch = jest.fn(async (url: string) => {
      if (url.includes('mock-config'))
        return jsonResponse({ appLoc, snapshotShards: 2 })
      if (/vfs-snapshot-0\.json/.test(url)) return jsonResponse({ files: {} })
      if (/vfs-snapshot-1\.json/.test(url))
        return jsonResponse({
          format: DRIVE_FORMAT,
          files: { [path]: 'captured content' }
        })
      if (url.includes('vfs-snapshot'))
        return jsonResponse({
          format: DRIVE_FORMAT,
          sharded: true,
          boot: 0,
          entries: { [path]: { shard: 1, bytes: 16 } },
          shards: [
            { id: 0, file: 'host/vfs-snapshot-0.json' },
            { id: 1, file: 'host/vfs-snapshot-1.json' }
          ]
        })
      return { ok: false, json: async () => ({}) }
    })

    await runtime.seed()

    const written = runtime.run({
      code: `fs.writeFileSync('${path}', 'mine'); _webout = 'ok'`
    })
    expect(written.webout).toBe('ok')

    // listed once, counted once, and the visitor's copy is what a read returns
    const read = runtime.run({
      code: [
        `const folder = fs.readdirSync('${drivePath('')}').filter((name) => name === 'overwritten.txt')`,
        `_webout = [folder.length, fs.readFileSync('${path}')].join('|')`
      ].join('\n')
    })
    expect(read.webout).toBe('1|mine')
    // nothing of the capture is left unloaded for that path: the run's own session
    // files are the only other entries, so the count of pieces still on the site
    // is what says the write took the path out of the index
    expect(runtime.stats()).toEqual(expect.objectContaining({ onSite: 0 }))
  })

  it('reports an index that failed, rather than restoring the visitor files alone', async () => {
    const runtime = loadRuntime()

    ;(global as any).fetch = jest.fn(async (url: string) => {
      if (url.includes('mock-config'))
        return jsonResponse({ appLoc, snapshotShards: 1 })
      if (url.includes('vfs-snapshot')) return { ok: false, status: 500 }
      return { ok: false, json: async () => ({}) }
    })

    // a 500 is not "this site ships no snapshot": restoring without the index
    // would leave only the files this visitor changed, silently
    await expect(runtime.load({})).resolves.toEqual(
      expect.objectContaining({
        booted: true,
        driveError: expect.stringContaining('answered 500')
      })
    )

    // and 404 still reads as a site with nothing to ship
    ;(global as any).fetch = jest.fn(async (url: string) => {
      if (url.includes('mock-config'))
        return jsonResponse({ appLoc, snapshotShards: 1 })
      if (url.includes('vfs-snapshot')) return { ok: false, status: 404 }
      return { ok: false, json: async () => ({}) }
    })
    await expect(loadRuntime().load({})).resolves.toEqual(
      expect.objectContaining({ booted: true })
    )
  })

  it('refuses an append onto a file whose bytes are still on the site', async () => {
    const runtime = loadRuntime()
    const path = `${drivePath('appended.txt')}`

    ;(global as any).fetch = jest.fn(async (url: string) => {
      if (url.includes('mock-config'))
        return jsonResponse({ appLoc, snapshotShards: 2 })
      if (/vfs-snapshot-0\.json/.test(url)) return jsonResponse({ files: {} })
      if (/vfs-snapshot-1\.json/.test(url))
        return jsonResponse({
          format: DRIVE_FORMAT,
          files: { [path]: 'first' }
        })
      if (url.includes('vfs-snapshot'))
        return jsonResponse({
          format: DRIVE_FORMAT,
          sharded: true,
          boot: 0,
          entries: { [path]: { shard: 1, bytes: 5 } },
          shards: [
            { id: 0, file: 'host/vfs-snapshot-0.json' },
            { id: 1, file: 'host/vfs-snapshot-1.json' }
          ]
        })
      return { ok: false, json: async () => ({}) }
    })

    await runtime.seed()

    // the capture's bytes are still on the site, and appending would replace them
    const refused = runtime.run({
      code: `fs.appendFileSync('${path}', 'plus'); _webout = 'ok'`
    })
    // the statement after the append never ran: the write was refused, not done
    expect(refused.webout).not.toBe('ok')
    expect(runtime.stats()).toEqual(expect.objectContaining({ onSite: 1 }))

    // once the piece is here the append lands on top of what was captured
    await runtime.ensurePaths([path])
    const appended = runtime.run({
      code: `fs.appendFileSync('${path}', 'plus'); _webout = fs.readFileSync('${path}')`
    })
    expect(appended.webout).toBe('firstplus')
  })

  it('refuses a drive file whose format it does not speak', async () => {
    const runtime = loadRuntime()

    // the seed and the snapshot both carry the storage format. A file written by
    // a build that speaks another one would decode its markers as text - a byte
    // file reading as a huge string, or a 500 per entry - with nothing naming
    // the cause, so boot fails and says which numbers disagree.
    ;(global as any).fetch = jest.fn(async (url: string) =>
      url.includes('mock-config')
        ? jsonResponse({ appLoc })
        : jsonResponse({ format: 999, files: {} })
    )

    const result = await runtime.seed()

    expect(result.booted).toBe(false)
    expect(result.error).toContain('format 999')
    expect(result.error).toContain('speaks format 1')
  })

  it('replaces the drive when a seed arrives, rather than merging the two', async () => {
    const runtime = loadRuntime()

    await seedDrive(runtime, { [drivePath('first.txt')]: 'one' })

    // a worker outlives the page that seeded it, so a later seed - a page that
    // found a drive from another build, or a reset - arrives with the previous
    // drive still in memory. A file only that drive had must not survive it.
    ;(global as any).fetch = jest.fn(async (url: string) =>
      url.includes('mock-config')
        ? jsonResponse({ appLoc })
        : jsonResponse({ files: { [drivePath('second.txt')]: 'two' } })
    )

    const info = await runtime.seed()

    expect(info.files).toBe(1)
    expect(Object.keys(runtime.dumpAll())).toEqual([drivePath('second.txt')])
  })

  it('reads a drive file with no format stamp as the current format', async () => {
    const runtime = loadRuntime()

    // every snapshot taken before the stamp existed looks like this
    await seedDrive(runtime, { [drivePath('a.txt')]: 'a' })

    expect(runtime.stats().files).toBe(1)
    expect(runtime.DRIVE_FORMAT).toBe(1)
  })

  it('sends data back the way the server does, through webout()', async () => {
    const runtime = loadRuntime()

    // A mock build ships the same block the server generates, with sentinel
    // values runtime-core fills per run. Without it a service written with
    // webout() fails in a mock build with "webout is not defined", which is the
    // gap this closes.
    await seedDrive(runtime, {}, weboutPrelude())

    const result = runtime.run({
      code: `
webout('OPEN')
webout('OBJ', 'users', [{ name: 'ann' }, { name: 'bob' }])
webout('CLOSE')`
    })

    expect(result.error).toBeNull()

    const parsed = JSON.parse(result.webout)

    expect(parsed.users).toEqual([{ name: 'ann' }, { name: 'bob' }])
    // &SYSDATE is DATE7 - ddMMMyy - which is what %mm_webout writes
    expect(parsed.SYSDATE).toMatch(/^\d{2}[A-Z]{3}\d{2}$/)
    expect(parsed.MF_GETUSER).toEqual('DEMO')
    expect(parsed.SYSPROCESSNAME).toEqual('Browser')
    expect(parsed.SYSSCPL).toEqual('browser')

    // The content type is the point: the block sets it, so the worker hands the
    // app JSON rather than a string. The session seed is text/html, so this
    // record has to come last for the last-line-wins rule to land on JSON.
    expect(result.headers).toContain('content-type: application/json')
    expect(result.headers.trim().split('\n').pop()).toEqual(
      'content-type: application/json'
    )
  })

  it('passes the original request to the shared FETCH prelude', async () => {
    const runtime = loadRuntime()
    // A minimal shared-prelude stand-in proves the host supplies the context,
    // rather than intercepting FETCH with a second implementation.
    await seedDrive(
      runtime,
      {},
      {
        sentinels: {},
        template: `
const _sasjs_webout = (action) => action === 'FETCH' ? _sasjs_fetch_context : null;
_sasjs_webout.finalise = (body) => { if (body) fs.writeFileSync(weboutPath, body); };
globalThis.webout = _sasjs_webout;`
      }
    )
    const params = JSON.parse(
      '{"_program":"/svc","__proto__":"own","text":"\\\"; throw new Error(1); //"}'
    )
    const tables = [
      { name: '__proto__', filename: 'x.csv', csv: 'X:$char8.\r\nhello' },
      { name: 'other', filename: 'other.csv', csv: 'X:$char8.\r\nworld' }
    ]
    const result = runtime.run({
      params,
      tables,
      code: `_webout = JSON.stringify({ context: webout('FETCH'), shared: webout === _sasjs_webout, name: _WEBIN_NAME1, csv: fs.readFileSync(_WEBIN_FILEREF1, 'utf8'), text })`
    })

    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout)).toEqual({
      context: { params, tables },
      shared: true,
      name: tables[0].name,
      csv: tables[0].csv,
      text: params.text
    })
  })

  it('protects host and prelude bindings from colliding request names', async () => {
    const runtime = loadRuntime()
    await seedDrive(
      runtime,
      {},
      {
        sentinels: {},
        template: `
const _sasjs_webout_config = 'config';
const _sasjs_fetch = () => _sasjs_fetch_context;
const _sasjs_webout = (action) => action === 'FETCH' ? _sasjs_fetch() : null;
_sasjs_webout.finalise = (body) => { if (body) fs.writeFileSync(weboutPath, body); };
globalThis.webout = _sasjs_webout;`
      }
    )
    const params = JSON.parse(
      '{"_sasjs_fetch_context":"attack","__sasjsFetchContext":"attack","_sasjs_fetch":"attack","_sasjs_webout_config":"attack","_WEBIN_NAME1":"attack","_WEBIN_FILE_COUNT":"attack","_WEBIN_CUSTOM":"attack","fs":"attack","Buffer":"attack","const":"attack","class":"attack","let":"attack","await":"attack","safe":"ok","__proto__":"own"}'
    )
    const tables = [
      { name: 'real', filename: 'real.csv', csv: 'X:$char1.\r\na' }
    ]
    const result = runtime.run({
      params,
      tables,
      code: `_webout = JSON.stringify({ context: webout('FETCH'), safe, hasProto: Object.prototype.hasOwnProperty.call(_sasjs_fetch_context.params, '__proto__'), name: _WEBIN_NAME1, count: _WEBIN_FILE_COUNT, custom: typeof _WEBIN_CUSTOM, config: _sasjs_webout_config, hasFs: typeof fs.readFileSync })`
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout)).toEqual({
      context: { params, tables },
      safe: 'ok',
      hasProto: true,
      name: 'real',
      count: 1,
      custom: 'undefined',
      config: 'config',
      hasFs: 'function'
    })
  })

  it('returns bytes after an upload is overwritten with text', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {})
    const bytes = new Uint8Array([0, 255])
    const result = runtime.run({
      tables: [{ name: 'input', filename: 'x', bytes }],
      code: `fs.writeFileSync(_WEBIN_FILEREF1, 'abc'); const b = fs.readFileSync(_WEBIN_FILEREF1); _webout = JSON.stringify({buffer: Buffer.isBuffer(b), hex: b.toString('hex'), options: Buffer.isBuffer(fs.readFileSync(_WEBIN_FILEREF1, {})), text: fs.readFileSync(_WEBIN_FILEREF1, 'utf8')})`
    })
    expect(result.error).toBeFalsy()
    expect(JSON.parse(result.webout)).toEqual({
      buffer: true,
      hex: '616263',
      options: true,
      text: 'abc'
    })
  })

  it('removes derived files only within the upload staging namespace', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {})
    const result = runtime.run({
      tables: [
        { name: 'input', filename: 'x', bytes: new Uint8Array([0, 255]) }
      ],
      code: `const path = require('path'); const folder = path.dirname(_WEBIN_FILEREF1); fs.copyFileSync(_WEBIN_FILEREF1, folder + '/copy'); fs.writeFileSync(folder + '/nested/derived', 'secret'); fs.writeFileSync(path.dirname(folder) + '/keep', 'keep'); fs.writeFileSync('/sasjs/drive/files/keep', 'keep'); _webout = folder;`
    })
    expect(result.error).toBeFalsy()
    const folder = result.webout
    const dirty = runtime.takeDirty()
    expect(Object.keys(dirty).some((p) => p.startsWith(folder + '/'))).toBe(
      false
    )
    expect(Object.keys(dirty)).toContain(path.posix.dirname(folder) + '/keep')
    expect(Object.keys(dirty)).toContain('/sasjs/drive/files/keep')
    const probe = runtime.run({
      code: `_webout = JSON.stringify([fs.existsSync(${JSON.stringify(folder + '/copy')}), fs.existsSync(${JSON.stringify(folder + '/nested/derived')})]);`
    })
    expect(JSON.parse(probe.webout)).toEqual([false, false])
  })

  it('cleans the upload staging subtree when a service throws', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {})
    const result = runtime.run({
      tables: [{ name: 'input', filename: 'x', bytes: new Uint8Array([1]) }],
      code: `const dir = require('path').dirname(_WEBIN_FILEREF1); fs.copyFileSync(_WEBIN_FILEREF1, dir + '/copy'); fs.writeFileSync('/sasjs/drive/files/location', dir); throw new Error('failed');`
    })
    expect(result.error).toContain('failed')
    const dirty = runtime.takeDirty()
    const folder = dirty['/sasjs/drive/files/location']
    expect(folder).toBeTruthy()
    expect(Object.keys(dirty).some((p) => p.startsWith(folder + '/'))).toBe(
      false
    )
    expect(runtime.dumpAll()[folder + '/copy']).toBeUndefined()
  })

  it('reports staged upload metadata through fs.statSync', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {})
    const result = runtime.run({
      tables: [
        {
          name: 'binary',
          filename: 'raw.bin',
          bytes: new Uint8Array([0, 255, 128])
        }
      ],
      code: `const file = fs.statSync(_WEBIN_FILEREF1); const dir = fs.statSync(require('path').dirname(_WEBIN_FILEREF1)); _webout = JSON.stringify({ size: file.size, file: file.isFile(), fileDir: file.isDirectory(), dir: dir.isDirectory(), dirFile: dir.isFile() });`
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout)).toEqual({
      size: 3,
      file: true,
      fileDir: false,
      dir: true,
      dirFile: false
    })
  })

  it('exposes uploaded bytes through session-local file references and first aliases', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {})
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0, 0xff, 0x80])
    const result = runtime.run({
      tables: [
        { name: 'field', filename: 'original.bin', csv: 'ignored', bytes },
        {
          name: 'empty',
          filename: 'empty.bin',
          csv: '',
          bytes: new Uint8Array()
        }
      ],
      code: `_webout = JSON.stringify({ count: _WEBIN_FILE_COUNT, name: _WEBIN_NAME, filename: _WEBIN_FILENAME, ref: _WEBIN_FILEREF, first: _WEBIN_FILEREF1, second: _WEBIN_FILEREF2, hex: fs.readFileSync(_WEBIN_FILEREF).toString('hex'), empty: fs.readFileSync(_WEBIN_FILEREF2).length })`
    })
    expect(result.error).toBeNull()
    const output = JSON.parse(result.webout)
    expect(output).toMatchObject({
      count: 2,
      name: 'field',
      filename: 'original.bin',
      hex: 'efbbbf00ff80',
      empty: 0
    })
    expect(output.ref).toBe(output.first)
    expect(output.first).not.toBe(output.second)
    expect(output.first).toMatch(/^\/sasjs\/sessions\//)
    const next = runtime.run({
      code: `_webout = String(_WEBIN_FILE_COUNT) + '|' + typeof _WEBIN_FILEREF + '|' + fs.existsSync(${JSON.stringify(output.first)})`
    })
    expect(next.webout).toBe('0|undefined|false')
    expect(runtime.dumpAll()[output.first]).toBeUndefined()
    expect(runtime.takeDirty()[output.first]).toBeUndefined()
  })

  it('retains a UTF-8 BOM in raw bytes and Node-style text reads', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {})
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x41, 0, 0xff])
    const result = runtime.run({
      tables: [{ name: 'file', filename: 'file.bin', bytes }],
      code: `_webout = JSON.stringify({ hex: fs.readFileSync(_WEBIN_FILEREF1).toString('hex'), text: fs.readFileSync(_WEBIN_FILEREF1, 'utf8'), bufferText: fs.readFileSync(_WEBIN_FILEREF1).toString('utf8') })`
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout)).toEqual({
      hex: Buffer.from(bytes).toString('hex'),
      text: Buffer.from(bytes).toString('utf8'),
      bufferText: Buffer.from(bytes).toString('utf8')
    })
  })

  it.each([
    [
      'overwrite',
      "fs.writeFileSync(_WEBIN_FILEREF1, 'VALUE:$char8.\\nchanged'); _webout = JSON.stringify(webout('FETCH').input)",
      '[{"VALUE":"changed"}]'
    ],
    [
      'delete',
      "fs.unlinkSync(_WEBIN_FILEREF1); try { webout('FETCH') } catch(e) { _webout = e.code }",
      'ENOENT'
    ]
  ])(
    'FETCH reads the staged path after %s',
    async (_operation, code, expected) => {
      const runtime = loadRuntime()
      await seedDrive(runtime, {}, weboutPrelude())
      const result = runtime.run({
        tables: [
          {
            name: 'input',
            filename: 'input.csv',
            bytes: new TextEncoder().encode('VALUE:$char8.\noriginal')
          }
        ],
        code
      })
      expect(result.error).toBeNull()
      expect(result.webout).toBe(expected)
    }
  )

  it('does not decode uploaded CSV until FETCH reads it', async () => {
    const runtime = loadRuntime()
    await seedDrive(
      runtime,
      {},
      {
        sentinels: {},
        template: `const webout = () => _sasjs_fetch_context.tables[0].csv; const _sasjs_webout = { finalise: body => { if (body) fs.writeFileSync(weboutPath, body) } };`
      }
    )
    let decodes = 0
    const table = {
      name: 'file',
      filename: 'file.bin',
      bytes: new Uint8Array([255]),
      get csv() {
        decodes++
        return 'decoded'
      }
    }
    const raw = runtime.run({
      tables: [table],
      code: `_webout = fs.readFileSync(_WEBIN_FILEREF1).toString('hex')`
    })
    expect(raw.error).toBeNull()
    expect(raw.webout).toBe('ff')
    expect(decodes).toBe(0)
    const fetched = runtime.run({
      tables: [table],
      code: `_webout = webout('FETCH')`
    })
    expect(fetched.error).toBeNull()
    expect(fetched.webout).toBe('\ufffd')
    expect(decodes).toBe(0)
  })

  it('fetches a CRLF-terminated multi-column upload without a phantom row', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())
    const result = runtime.run({
      tables: [
        {
          name: 'input',
          filename: 'input.csv',
          csv: 'name:$char8. count:best.\r\nAda,2\r\n'
        }
      ],
      code: "_webout = JSON.stringify(webout('FETCH'))"
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout)).toEqual({
      input: [{ name: 'Ada', count: 2 }]
    })
  })

  it('fetches all uploaded adapter tables without changing their contents', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())
    const convertToCSV =
      require('@sasjs/adapter/utils/convertToCsv').convertToCSV
    const data = {
      people: [
        { NAME: ' Ann', NOTE: 'quote " and, comma\nnext', COUNT: 3 },
        { NAME: 'Zoë', NOTE: '', COUNT: null }
      ],
      settings: [{ KEY: 'theme', VALUE: 'dark' }]
    }
    const tables = Object.keys(data).map((name) => ({
      name,
      filename: `${name}.csv`,
      csv: convertToCSV(data, name)
    }))
    const source = `
const inputs = webout('FETCH')
webout('OPEN')
webout('OBJ', 'people', inputs.people)
webout('OBJ', 'settings', inputs.settings)
webout('OBJ', 'raw', [{ first: fs.readFileSync(_WEBIN_FILEREF1, 'utf8'), second: fs.readFileSync(_WEBIN_FILEREF2, 'utf8') }])
webout('CLOSE')`
    // Both adapter server types use generateFileUploadForm for table uploads.
    const result = runtime.run({
      code: source,
      params: { _program: '/svc' },
      tables
    })
    expect(result.error).toBeNull()
    const output = JSON.parse(result.webout)
    expect(output.people).toEqual(data.people)
    expect(output.settings).toEqual(data.settings)
    expect(output.raw).toEqual([
      { first: tables[0].csv, second: tables[1].csv }
    ])
  })

  it('fetches adapter parameter tables without changing the parameter variables', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())
    const data = {
      people: [
        { NAME: 'Zoë, "Z"', COUNT: 3 },
        { NAME: 'Ann', COUNT: null }
      ],
      settings: [{ KEY: 'theme', VALUE: 'dark' }]
    }
    const params =
      require('@sasjs/adapter/utils/formatDataForRequest').formatDataForRequest(
        data
      )
    const result = runtime.run({
      params,
      code: `
const first = webout('FETCH')
first.people[0].NAME = 'changed'
const again = webout('FETCH')
_webout = JSON.stringify({ again, sasjs_tables, sasjs1data, count: _WEBIN_FILE_COUNT })`
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout)).toEqual({
      again: data,
      sasjs_tables: params.sasjs_tables,
      sasjs1data: params.sasjs1data,
      count: 0
    })
  })

  it('fetches ordered chunks from adapter-formatted parameter tables', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())
    const data = {
      short: [{ TEXT: 'before' }],
      long: [{ TEXT: 'a'.repeat(15980) + ',"Zoë\n' + 'b'.repeat(16500) }],
      last: [{ TEXT: 'after' }]
    }
    const params =
      require('@sasjs/adapter/utils/formatDataForRequest').formatDataForRequest(
        data
      )
    expect(params.sasjs2data0).toBeGreaterThan(1)
    const result = runtime.run({
      params,
      code: "_webout = JSON.stringify(webout('FETCH'))"
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout)).toEqual(data)
  })

  it('fetches small tables from the adapter web form alongside uploaded tables', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())
    const data = { small: [{ TEXT: 'web form', N: 7 }] }
    const fields: Array<[string, string]> = []
    const form = {
      append: (name: string, value: string) => fields.push([name, value])
    }
    const { requestParams } =
      require('@sasjs/adapter/file/generateTableUploadForm').generateTableUploadForm(
        form,
        data
      )
    expect(fields).toEqual([])
    expect(requestParams.sasjs_tables).toBe('small')
    const result = runtime.run({
      params: requestParams,
      tables: [
        { name: 'upload', filename: 'upload.csv', csv: 'VALUE:best.\r\n42' }
      ],
      code: "_webout = JSON.stringify({ inputs: webout('FETCH'), count: _WEBIN_FILE_COUNT })"
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout)).toEqual({
      inputs: { small: data.small, upload: [{ VALUE: 42 }] },
      count: 1
    })
  })

  it('reports a missing parameter chunk instead of returning truncated data', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())
    const result = runtime.run({
      params: {
        sasjs_tables: 'partial',
        sasjs1data0: '2',
        sasjs1data1: 'X:$char10.\r\nabc'
      },
      code: "webout('FETCH')"
    })
    expect(result.error).toContain(
      "webout('FETCH'): missing chunk 2 for partial"
    )
  })

  it('permits a program to declare its own webout binding', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())
    const result = runtime.run({
      code: "const webout = () => 'local'; _webout = webout()"
    })
    expect(result.error).toBeNull()
    expect(result.webout).toBe('local')
  })

  it('treats a trailing empty adapter record as a terminator', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())
    const data = { input: [{ x: 'a' }, { x: '' }] }
    const csv = require('@sasjs/adapter/utils/convertToCsv').convertToCSV(
      data,
      'input'
    )
    expect(csv).toBe('x:$char1.\r\na\r\n')
    const result = runtime.run({
      code: "_webout = JSON.stringify(webout('FETCH'))",
      tables: [{ name: 'input', filename: 'input.csv', csv }]
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout)).toEqual({ input: [{ x: 'a' }] })
  })

  it('discards blank adapter records while retaining distinct and multi-column rows', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())
    const data = {
      empty: [{ x: '' }],
      many: [{ x: 'a' }, { x: '' }, { x: '' }],
      leading: [{ x: '' }, { x: 'a' }],
      middle: [{ x: 'a' }, { x: '' }, { x: 'b' }],
      embedded: [{ x: 'a\nb' }, { x: '' }],
      multi: [
        { x: 'a', y: '' },
        { x: '', y: '' }
      ]
    }
    const convertToCSV =
      require('@sasjs/adapter/utils/convertToCsv').convertToCSV
    expect(() => convertToCSV({ zero: [] }, 'zero')).toThrow()
    const params =
      require('@sasjs/adapter/utils/formatDataForRequest').formatDataForRequest(
        data
      )
    const result = runtime.run({
      code: "_webout = JSON.stringify(webout('FETCH'))",
      params
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout)).toEqual({
      empty: [],
      many: [{ x: 'a' }],
      leading: [{ x: 'a' }],
      middle: [{ x: 'a' }, { x: 'b' }],
      embedded: [{ x: 'a\nb' }],
      multi: data.multi
    })
  })

  it('discards a single bare empty character record generated by the adapter', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())
    const csv = require('@sasjs/adapter/utils/convertToCsv').convertToCSV(
      { empty: [{ VALUE: '' }] },
      'empty'
    )
    const result = runtime.run({
      code: "webout('OPEN'); webout('OBJ', 'empty', webout('FETCH').empty); webout('CLOSE')",
      tables: [{ name: 'empty', filename: 'empty.csv', csv }]
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout).empty).toEqual([])
  })

  it('retains quoted empty cells and numeric special missings in nonblank records', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())
    const result = runtime.run({
      tables: [
        {
          name: 'input',
          filename: 'input.csv',
          csv: 'text:$char8. number:best.\r\n"",.A\r\nnext,.Z\r\n'
        }
      ],
      code: "_webout = JSON.stringify(webout('FETCH'))"
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout)).toEqual({
      input: [
        { text: '', number: '.A' },
        { text: 'next', number: '.Z' }
      ]
    })
  })

  it('refuses an informat it cannot decode instead of returning wrong values', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())
    const result = runtime.run({
      code: "webout('FETCH')",
      tables: [
        { name: 'dates', filename: 'dates.csv', csv: 'DAY:date9.\r\n01JAN2024' }
      ]
    })
    expect(result.error).toContain(
      "webout('FETCH'): unsupported informat date9."
    )
  })

  it('restores a persisted drive with the host files, so webout() still runs', async () => {
    // A visitor who has opened the site before: the page hands this worker the
    // drive it persisted, so seed() never runs here. The webout() block and the
    // site's appLoc are host files rather than drive contents, and used to be
    // loaded on the seed path only - so every service written with webout()
    // failed with "webout is not defined" for exactly those visitors, and one
    // naming its program without a folder could not be resolved either.
    const runtime = loadRuntime()

    ;(global as any).fetch = jest.fn(async (url: string) => {
      if (url.includes('mock-config')) return jsonResponse({ appLoc })
      if (url.includes('webout-prelude')) return jsonResponse(weboutPrelude())
      return { ok: false, json: async () => ({}) }
    })

    await runtime.load({
      [drivePath('services/public/svc.js')]: `
webout('OPEN')
webout('OBJ', 'users', [{ name: 'ann' }])
webout('CLOSE')`
    })

    // the first failure on a restored drive was this one: the block is a host
    // file, so webout() was not defined at all
    const result = runtime.run({
      program: `${appLoc}/services/public/svc.js`
    })

    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout).users).toEqual([{ name: 'ann' }])

    // and the appLoc from the config file is a host file too: without it a
    // program referenced without its folder does not resolve
    const byName = runtime.run({ program: 'public/svc' })
    expect(byName.error).toBeNull()
  })

  it('seeds the headers the way a JS session does, for a service that only assigns _webout', async () => {
    const runtime = loadRuntime()

    const result = runtime.run({ code: `_webout = '<h1>raw</h1>'` })

    expect(result.error).toBeNull()
    expect(result.webout).toEqual('<h1>raw</h1>')
    // A service that declares nothing answers text/html on a server, so the
    // mock starts from the same line rather than from an empty file. The worker
    // treats this value as undeclared for a byte body, which is why the seed
    // does not turn a download into text/html.
    expect(result.headers).toEqual('content-type: text/html; charset=utf-8\n')
    expect(runtime.HEADERS_SEED).toEqual(
      'content-type: text/html; charset=utf-8\n'
    )
  })

  it('exposes request parameters as variables, with JSON escaping', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: '_webout = typeof said + "|" + said + "|" + count;',
      params: { said: 'he said "hi"\nback\\slash', count: '7' }
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe('string|he said "hi"\nback\\slash|7')
  })

  it('reports omitted bindings without logging parameter values', () => {
    const runtime = loadRuntime()
    const params = {
      fetch: 'secret-fetch',
      console: 'secret-console',
      _sasjs_custom: 'secret-internal',
      'not-valid': 'secret-invalid',
      safe: 'ok'
    }
    const result = runtime.run({
      params,
      code: '_webout = JSON.stringify({ safe, fetch: _sasjs_fetch_context.params.fetch })'
    })
    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout)).toEqual({
      safe: 'ok',
      fetch: 'secret-fetch'
    })
    expect(result.log).toContain('fetch')
    expect(result.log).toContain('console')
    expect(result.log).toContain('_sasjs_custom')
    expect(result.log).toContain('not-valid')
    expect(result.log).not.toContain('secret-')
    expect(result.log).not.toContain('safe')
  })

  it('leaves a parameter name that is not an identifier out of the prelude', () => {
    const runtime = loadRuntime()

    // an emitted `const not-an-identifier` would be a syntax error for every
    // service on the drive, so such names are filtered out
    const result = runtime.run({
      code: '_webout = "ran";',
      params: { 'not-an-identifier': 'x', '1leading': 'y' }
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe('ran')
  })

  it.each([
    'webout',
    'String',
    'Object',
    'Number',
    'Array',
    'JSON',
    'Date',
    'Math',
    'Error'
  ])(
    'keeps %s as a runtime binding while preserving the request in FETCH context',
    async (name) => {
      const runtime = loadRuntime()
      await seedDrive(runtime, {}, weboutPrelude())
      const params = { [name]: 'caller value', safe: 'ok' }
      const tables = [
        { name: 'input', filename: 'input.csv', csv: 'N:best.\r\n42' }
      ]
      const result = runtime.run({
        params,
        tables,
        code: `
const input = webout('FETCH')
webout('OPEN')
webout('OBJ', 'input', input.input, { maxobs: 1 })
webout('OBJ', 'context', [{ value: _sasjs_fetch_context.params[${JSON.stringify(name)}], safe, count: _WEBIN_FILE_COUNT }])
webout('CLOSE')`
      })
      expect(result.error).toBeNull()
      const output = JSON.parse(result.webout)
      expect(output.input).toEqual([{ N: 42 }])
      expect(output.context).toEqual([
        { value: 'caller value', safe: 'ok', count: 1 }
      ])
    }
  )

  it('exposes uploaded tables as WEBIN refs', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: '_webout = [_WEBIN_FILE_COUNT, _WEBIN_NAME1, _WEBIN_FILENAME1, fs.readFileSync(_WEBIN_FILEREF1, "utf8")].join(",");',
      tables: [{ name: 'table1', filename: 'data.csv', csv: 'a,b\n1,2\n' }]
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe('1,table1,data.csv,a,b\n1,2\n')
    // the referenced file carries the CSV verbatim
    expect(result.webout).toContain('a,b\n1,2')
  })

  it('reads a webout the service wrote to the fileref directly', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: "require('fs').writeFileSync(weboutPath, 'from-file');"
    })

    expect(result.webout).toBe('from-file')
  })

  it('writes an assigned webout to the fileref, as the generated program does', () => {
    const runtime = loadRuntime()

    const result = runtime.run({ code: "_webout = 'inline';" })

    expect(result.webout).toBe('inline')
  })

  it('reports a thrown error without failing the run', () => {
    const runtime = loadRuntime()

    const result = runtime.run({ code: 'throw new Error("boom")' })

    expect(result.error).toContain('boom')
    expect(result.log).toContain('boom')
    expect(result.webout).toBe('')
  })

  /**
   * mp_abort is a soft abort: it writes the refusal and stops the program, and
   * an estate answers it as a normal response because SYSCC stays 0. A JS
   * service copies that by writing its answer to the fileref and throwing an
   * error marked `mockAbort`; without the marker the worker reports "Job
   * execution failed" and the refusal - the only thing a user can act on - is
   * discarded.
   */
  const refusal = (message: string, mac: string) =>
    [
      `const body = JSON.stringify({ sasjsAbort: [{ MSG: ${JSON.stringify(message)}, MAC: ${JSON.stringify(mac)} }] })`,
      'require("fs").writeFileSync(weboutPath, body)',
      `const stop = new Error(${JSON.stringify(message)})`,
      'stop.mockAbort = true',
      'throw stop'
    ].join('\n')

  it('answers the body an aborted program wrote, instead of failing the run', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: refusal(
        'Problem accessing DC_JSLIB.MPE_USERS table',
        'startupservice.sas'
      )
    })

    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout).sasjsAbort).toEqual([
      {
        MSG: 'Problem accessing DC_JSLIB.MPE_USERS table',
        MAC: 'startupservice.sas'
      }
    ])
    // the log says why the program stopped, as the SAS log does
    expect(result.log).toContain('refused the request')
  })

  it('answers a streamed refusal that stopped before CLOSE', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())

    // the same refusal through webout(): the members are on the fileref and the
    // closing brace is not, so the host closes it as it does for any run that
    // ends before finalise
    const result = runtime.run({
      code: [
        "webout('OPEN')",
        "webout('OBJ', 'sasjsAbort', [{ MSG: 'not authorised', MAC: 'mp_abort.sas' }])",
        "const stop = new Error('not authorised')",
        'stop.mockAbort = true',
        'throw stop'
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(JSON.parse(result.webout).sasjsAbort[0].MSG).toBe('not authorised')
  })

  it('still fails a run whose error is not the program refusing', () => {
    const runtime = loadRuntime()

    // the marker is the program saying "this is my answer"; an unmarked throw -
    // including one that happens to have written a body first - is a defect
    const result = runtime.run({
      code: "_webout = 'half an answer'\nthrow new Error('boom')"
    })

    expect(result.error).toContain('boom')
  })

  /**
   * A service that stops before CLOSE leaves a complete JSON prefix, because
   * webout() streams each member and CLOSE - the closing brace with it - sits
   * after the payload. Served as it is that body is not JSON, so an app reports
   * its own parse error instead of the refusal the service wrote.
   */
  const abortingService = [
    "webout('OPEN')",
    "webout('OBJ', 'sasjsAbort', [{ MSG: 'not authorised', MAC: 'mp_abort.sas' }])"
  ].join('\n')

  it('closes the envelope an aborted run left open', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())

    // what mp_abort does: stream the refusal, then stop the program - so CLOSE,
    // and the closing brace with it, is never reached
    const result = runtime.run({
      code: [abortingService, "throw new Error('not authorised')"].join('\n')
    })

    expect(result.error).toContain('not authorised')
    // the whole point: the refusal is a body the caller can read
    const body = JSON.parse(result.webout)
    expect(body.sasjsAbort[0].MSG).toBe('not authorised')
    expect(result.log).toContain('the host closed the response envelope')
  })

  it('closes it for a service that stops without throwing, too', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())

    // Not every service that aborts throws: a guard clause, or a wrapper that
    // swallowed the throw, ends the program by returning. The run reports no
    // error, so the host would serve the prefix as a 200 with
    // `content-type: application/json` and nothing would name the defect.
    const result = runtime.run({ code: [abortingService, 'return'].join('\n') })

    expect(result.error).toBeNull()
    const body = JSON.parse(result.webout)
    expect(body.sasjsAbort[0].MSG).toBe('not authorised')
  })

  it('closes a streamed envelope a program forgot to close', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())

    const result = runtime.run({
      code: "webout('OPEN')\nwebout('OBJ', 'users', [{ name: 'ann' }])"
    })

    // finalise names the missing CLOSE, and the body is still readable
    expect(result.log).toContain(
      "webout('OPEN') was called but webout('CLOSE') was not"
    )
    expect(JSON.parse(result.webout).users).toEqual([{ name: 'ann' }])
  })

  it('closes a stream that ended on a member whose value ends in a brace', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())

    // showmeta writes the metadata object after its table, so the body's last
    // character is `}` and it is still not closed: deciding by that character
    // would leave the caller a body it cannot parse
    const result = runtime.run({
      code: [
        "webout('OPEN')",
        "webout('OBJ', 'users', [{ NAME: 'ann' }], { showmeta: { vars: { NAME: { format: '$', label: 'Name', length: 8, type: 'char' } } } })"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    const body = JSON.parse(result.webout)
    expect(body.users).toEqual([{ NAME: 'ann' }])
    expect(body.$users.vars.NAME.label).toBe('Name')
  })

  it('leaves a body the host did not open alone', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())

    // a program that writes its own truncated JSON is answering with what it
    // wrote; appending a brace there would be inventing output
    const result = runtime.run({ code: `_webout = '{"mine":1'` })

    expect(result.webout).toBe('{"mine":1')
  })

  it('does not call a body cut mid-member valid JSON', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {}, weboutPrelude())

    // the drive can hold part of a member - an interrupted write - and no brace
    // makes that readable, so the body is served as found and the log says so
    // rather than claiming the host closed it
    const result = runtime.run({
      code: [
        "webout('OPEN')",
        `require('fs').appendFileSync(weboutPath, ',"users":[')`
      ].join('\n')
    })

    expect(result.webout.endsWith('}')).toBe(false)
    expect(result.log).toContain('the response envelope is truncated')
    expect(result.log).not.toContain('so the body is valid JSON')
  })

  it('carries the message when the stack does not, as WebKit reports one', () => {
    const runtime = loadRuntime()

    // WebKit's Error.stack is frames only - V8's opens with the message - so the
    // body a service failure returns had the reason nowhere in it there, which is
    // what a stack of "Function:219:1" in an app's error dialog looks like.
    const result = runtime.run({
      code: [
        'const error = new Error("webout is not defined")',
        'error.stack = "global code@https://host.test/sw.js:1:1"',
        'throw error'
      ].join('\n')
    })

    expect(result.error).toBe(
      'webout is not defined\nglobal code@https://host.test/sw.js:1:1'
    )
  })

  it('does not repeat a message the stack already carries', () => {
    const runtime = loadRuntime()

    const result = runtime.run({ code: 'throw new Error("boom")' })

    expect(result.error.match(/boom/g)).toHaveLength(1)
  })

  /**
   * The shims a service reaches for are node's, refusals included: a mock that
   * answered a copy from a missing file with an empty file, or a hash it does
   * not compute with one that looks plausible, would let a service pass here
   * and be wrong wherever it is really run.
   */
  it("refuses what the fs, path and crypto shims refuse, with node's words", () => {
    const runtime = loadRuntime()
    loadHashes()

    const failure = (code: string) => runtime.run({ code }).error

    expect(failure("fs.copyFileSync('/missing.csv', '/x.csv')")).toMatch(
      /ENOENT: no such file, copy/
    )
    expect(failure("fs.statSync('/missing.csv')")).toMatch(
      /ENOENT: no such file or directory, stat/
    )
    expect(failure("fs.readFileSync('/missing.csv')")).toMatch(
      /ENOENT: no such file or directory, open/
    )
    expect(failure("fs.writeFileSync('/x.csv', 'x', { flag: 'r' })")).toMatch(
      /Unsupported flag 'r' in the browser host/
    )
    expect(failure("require('crypto').createHash('sha512')")).toMatch(
      /Unsupported hash in browser host: sha512/
    )
    expect(
      failure(
        "require('crypto').createHash('md5').update('x').digest('nonsense')"
      )
    ).toMatch(/Unknown encoding: nonsense/)
    expect(failure("require('net')")).toMatch(
      /Cannot find module 'net' in the browser runtime host/
    )
    // the specifier is named as the service wrote it, so a prefixed miss reads
    // the same way a bare one does
    expect(failure("require('node:net')")).toMatch(
      /Cannot find module 'node:net' in the browser runtime host/
    )
  })

  it('answers the path and Buffer helpers a service uses', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        "const path = require('path')",
        '_webout = JSON.stringify({',
        "  ext: path.extname('/data/a.csv'),",
        "  none: path.extname('csv'),",
        "  base: path.basename('/data/a.csv'),",
        "  dir: path.dirname('/data/a.csv')",
        '})'
      ].join('\n')
    })

    expect(JSON.parse(result.webout)).toEqual({
      ext: '.csv',
      none: '',
      base: 'a.csv',
      dir: '/data'
    })
  })

  /**
   * The hash assets declare their functions in the global scope of the worker
   * that imports them; a jest module would hide them, so they are evaluated the
   * way the worker does - which is also what makes these the real digests
   * rather than stubs that merely agree with themselves.
   */
  const loadHashes = () => {
    const load = (asset: string, names: string[]) => {
      const source = fs.readFileSync(
        path.join(__dirname, '..', 'assets', asset),
        'utf8'
      )
      Object.assign(
        global as any,
        new Function(`${source}\nreturn { ${names.join(', ')} }`)()
      )
    }
    load('md5.js', ['MD5'])
    load('sha.js', ['SHA1', 'SHA256'])
  }

  /** Runs one createHash chain in the host and answers the webout. */
  const hashInHost = (runtime: any, alg: string, text: string, enc: string) =>
    runtime.run({
      code: [
        "const { createHash } = require('node:crypto')",
        `_webout = createHash(${JSON.stringify(alg)})`,
        `  .update(${JSON.stringify(text)})`,
        `  .digest(${JSON.stringify(enc)})`
      ].join('\n')
    }).webout

  it('hashes with the md5, sha1 and sha256 the worker imports, as node does', () => {
    const runtime = loadRuntime()
    loadHashes()

    // 'abc' is one block, the empty string is a digest of nothing, and the long
    // inputs cross both the padding boundary and the multi-block chaining
    const texts = [
      'abc',
      '',
      'The quick brown fox jumps over the lazy dog',
      'x'.repeat(64),
      'x'.repeat(400)
    ]

    for (const [hostAlg, nodeAlg] of [
      ['md5', 'md5'],
      ['sha1', 'sha1'],
      ['sha256', 'sha256']
    ]) {
      for (const text of texts) {
        const expected = crypto.createHash(nodeAlg).update(text).digest('hex')
        expect(hashInHost(runtime, hostAlg, text, 'hex')).toBe(expected)
      }
    }
  })

  it('answers the hash names and encodings node answers', () => {
    const runtime = loadRuntime()
    loadHashes()

    // every spelling node's own createHash accepts for the three the host
    // computes; a name node refuses is refused here too (see the case above)
    for (const [name, nodeAlg] of [
      ['MD5', 'md5'],
      ['sha1', 'sha1'],
      ['SHA-1', 'sha1'],
      ['sha256', 'sha256'],
      ['SHA-256', 'sha256'],
      ['sha2-256', 'sha256']
    ]) {
      expect(hashInHost(runtime, name, 'abc', 'hex')).toBe(
        crypto.createHash(nodeAlg).update('abc').digest('hex')
      )
    }

    // the digest encoding is honoured rather than always answered as hex. It is
    // the host Buffer's own decode, so the bytes read as node's do - checked
    // here through a Buffer, whose typing covers the encodings digest()'s
    // signature does not name
    const nodeBytes = crypto.createHash('sha1').update('abc').digest()
    for (const enc of ['base64', 'base64url', 'latin1'] as const) {
      expect(hashInHost(runtime, 'sha-1', 'abc', enc)).toBe(
        (Buffer.from(nodeBytes) as any).toString(enc)
      )
    }

    // a bare digest() is a Buffer in node, not hex - a service writing one to
    // weboutPath must get bytes here as it gets bytes on the server
    expect(
      runtime.run({
        code: [
          "const sum = require('crypto').createHash('md5').update('abc').digest()",
          '_webout = JSON.stringify({',
          "  hex: sum.toString('hex'),",
          '  bytes: ArrayBuffer.isView(sum),',
          '  length: sum.length',
          '})'
        ].join('\n')
      }).webout
    ).toBe(
      JSON.stringify({
        hex: crypto.createHash('md5').update('abc').digest('hex'),
        bytes: true,
        length: 16
      })
    )
  })

  it('reports a write that fails through the callback node hands it', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        'let reported = null',
        "fs.writeFile('/x.csv', 'x', { flag: 'r' }, (err) => { reported = err && err.message })",
        '_webout = String(reported)'
      ].join('\n')
    })

    expect(result.webout).toMatch(/Unsupported flag 'r' in the browser host/)
  })

  it('refuses to boot a worker that has neither a seed nor a snapshot', async () => {
    const runtime = loadRuntime()
    ;(global as any).fetch = jest.fn(async () => ({ ok: false }))

    const info = await runtime.seed()
    expect(info.booted).toBe(false)
    expect(info.error).toMatch(/No drive to load/)
  })

  it('collects service console output into the log', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: 'console.log("hello", { a: 1 }); _webout = "ok";'
    })

    expect(result.log).toContain('hello {"a":1}')
    expect(result.webout).toBe('ok')
  })

  it('resolves the full path the adapter sends', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {
      [drivePath('services/public/getdata.js')]: '_webout = "full";'
    })

    const result = runtime.run({ program: `${appLoc}/services/public/getdata` })

    expect(result.error).toBeNull()
    expect(result.webout).toBe('full')
  })

  it('resolves an appLoc-relative reference under services, jobs or tests', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {
      [drivePath('services/public/getdata.js')]: '_webout = "apploc-relative";',
      [drivePath('jobs/public/loaddata.js')]: '_webout = "job";'
    })

    // the adapter prepends the appLoc when the app passes no leading slash
    expect(runtime.run({ program: `${appLoc}/public/getdata` }).webout).toBe(
      'apploc-relative'
    )
    expect(runtime.run({ program: 'public/loaddata' }).webout).toBe('job')
  })

  it('gives a service the virtual drive to work on', () => {
    const runtime = loadRuntime()
    const folder = `/sasjs/drive/files${appLoc}/data`

    const result = runtime.run({
      code: [
        `fs.mkdirSync('${folder}');`,
        `fs.writeFileSync('${folder}/a.txt', 'hello');`,
        `fs.copyFileSync('${folder}/a.txt', '${folder}/b.txt');`,
        `const seen = [fs.existsSync('${folder}/a.txt'), fs.readFileSync('${folder}/b.txt'), fs.statSync('${folder}/a.txt').size, fs.readdirSync('${folder}').join()];`,
        `fs.unlinkSync('${folder}/b.txt');`,
        `_webout = seen.join('|') + '|' + fs.existsSync('${folder}/b.txt');`
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe('true|hello|5|a.txt,b.txt|false')
  })

  it('reports a missing drive file the way the server does', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: `_webout = String(require('fs').readFileSync('/no/such/file'))`
    })

    expect(result.error).toContain('ENOENT')
  })

  it('hands the headers a service writes back to the host', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: "require('fs').writeFileSync(_SASJS_WEBOUT_HEADERS, 'content-type: application/json');"
    })

    expect(result.headers).toBe('content-type: application/json')
  })

  it('reads headers written as bytes the way the server does', () => {
    const runtime = loadRuntime()

    // The server reads the headers FILE, whatever way the service wrote it, so
    // a byte write must still reach the host as text - handing over the drive's
    // storage marker instead would drop every declared header and leave the
    // download with its default type and name.
    const result = runtime.run({
      code: [
        'fs.writeFileSync(_SASJS_WEBOUT_HEADERS, Buffer.from([',
        "  'Content-type: text/csv',",
        '  \'Content-Disposition: attachment; filename="report.csv"\'',
        '].join(String.fromCharCode(10))))',
        'fs.writeFileSync(weboutPath, Buffer.from([97, 44, 98]))'
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.binary).toBe(true)
    expect(result.headers).toContain('Content-type: text/csv')
    expect(result.headers).toContain('filename="report.csv"')
  })

  it('hands a byte body back to the host as base64', () => {
    const runtime = loadRuntime()

    // the shape a service that streams a file uses on the server: write the
    // body to the fileref, and say in the headers what it is
    const result = runtime.run({
      code: [
        "fs.writeFileSync(_SASJS_WEBOUT_HEADERS, 'Content-type: application/zip')",
        'fs.writeFileSync(weboutPath, Uint8Array.from([80, 75, 3, 4]))'
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.binary).toBe(true)
    expect(result.webout).toBe('UEsDBA==')
    expect(result.headers).toContain('application/zip')
  })

  it('accepts a Buffer, as a program written for the server uses', () => {
    const runtime = loadRuntime()

    expect(
      runtime.run({
        code: 'fs.writeFileSync(weboutPath, Buffer.from([80, 75, 3, 4]))'
      }).webout
    ).toBe('UEsDBA==')

    expect(
      runtime.run({
        code: "fs.writeFileSync(weboutPath, Buffer.from('UEsDBA==', 'base64'))"
      }).webout
    ).toBe('UEsDBA==')
  })

  it('decodes a Buffer from a binary string, from hex and from text', () => {
    const runtime = loadRuntime()

    expect(
      runtime.run({
        code: "fs.writeFileSync(weboutPath, Buffer.from('PK\\u0003\\u0004', 'binary'))"
      }).webout
    ).toBe('UEsDBA==')

    expect(
      runtime.run({
        code: "fs.writeFileSync(weboutPath, Buffer.from('504b0304', 'hex'))"
      }).webout
    ).toBe('UEsDBA==')

    // no encoding given means utf8, as in node
    expect(
      runtime.run({ code: "fs.writeFileSync(weboutPath, Buffer.from('ab'))" })
        .webout
    ).toBe('YWI=')
  })

  it('decodes a chunk of a Buffer, as a service streaming a file does', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        "const file = '/sasjs/drive/files/pack.bin'",
        'fs.writeFileSync(file, Uint8Array.from([80, 75, 3, 4]))',
        'const read = fs.readFileSync(file)',
        'const chunk = read.subarray(0, 2)',
        "_webout = [chunk.toString('base64'), read.slice(0, 2).toString('base64'), read.subarray(2).toString('hex'), Buffer.from([1, 2, 3]).subarray(1).toString('hex'), Buffer.isBuffer(chunk)].join('|')"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe('UEs=|UEs=|0304|0203|true')
  })

  it('decodes hex and base64 the way node does, including what it rejects', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        // node stops at the first pair that is not hex, and ignores a trailing
        // nibble
        "const hexCases = ['zz', 'abc', '0g', '504b0304'].map((text) => Buffer.from(text, 'hex').toString('hex'))",
        // node ignores junk characters, drops a lone trailing character, and
        // decodes unpadded input
        "const b64Cases = ['zz', 'A', '!!!', 'UEsDBA'].map((text) => Buffer.from(text, 'base64').length)",
        "_webout = [hexCases.join(','), b64Cases.join(',')].join('|')"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe(',ab,,504b0304|1,0,0,4')
  })

  it('clamps a toString range the way node does', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        'const buf = Buffer.from([1, 2, 3, 4])',
        "_webout = [buf.toString('hex', -1), buf.toString('hex', 0, -1), buf.toString('hex', 1, 3), buf.toString('hex', 3, 1)].map((value) => JSON.stringify(value)).join('|')"
      ].join('\n')
    })

    expect(result.webout).toBe('"01020304"|""|"0203"|""')
  })

  it('serialises a Buffer the way node does, with no marker in the JSON', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: "_webout = [JSON.stringify(Buffer.from([80, 75])), Object.keys(Buffer.from([1])).join()].join('|')"
    })

    expect(result.webout).toBe('{"type":"Buffer","data":[80,75]}|0')
  })

  it('does not call an empty byte write a byte body', () => {
    const runtime = loadRuntime()

    // a service that writes no bytes and returns a string can only be answered
    // with that string, so the reply is text rather than base64-decoded text
    const result = runtime.run({
      code: [
        'fs.writeFileSync(weboutPath, new Uint8Array(0))',
        "return 'from the return'"
      ].join('\n')
    })

    expect(result.binary).toBe(false)
    expect(result.webout).toBe('from the return')
  })

  it('handles the encodings node handles, and refuses the rest', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        "const codes = ['utf16le', 'ucs2', 'ascii'].map((encoding) => Buffer.from('PK', encoding).toString('hex'))",
        // node encodes 'ascii' as latin1 and keeps the high bits
        "const latin = Buffer.from('\\u00e9\\u00ff', 'ascii').toString('hex')",
        "const url = Buffer.from([251, 255]).toString('base64url')",
        "const back = Buffer.from('-_8', 'base64url').toString('hex')",
        "const high = Buffer.from([0xc8]).toString('ascii').charCodeAt(0)",
        'let refused = "none"',
        "try { Buffer.from('x', 'not-an-encoding') } catch (e) { refused = e.message }",
        "_webout = [codes.join(','), latin, url, back, high, refused].join('|')"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    // 'P' is 0x50 and 'K' is 0x4b, written little-endian for the utf16 pair;
    // ascii encodes as latin1 (e9ff) and drops the high bit only when decoding
    // 0xc8, leaving 0x48
    expect(result.webout).toBe(
      '50004b00,50004b00,504b|e9ff|-_8|fbff|72|Unknown encoding: not-an-encoding'
    )
  })

  it('decodes the url-safe alphabet and keeps a utf16 byte order mark', () => {
    const runtime = loadRuntime()

    // node's base64 decoder accepts the url-safe characters, and its utf16le
    // decoder keeps a leading BOM as a character
    const result = runtime.run({
      code: [
        "const bytes = Buffer.from('-_8', 'base64')",
        'const bom = Buffer.from([0xff, 0xfe, 0x41, 0x00])',
        "_webout = [bytes.toString('hex'), JSON.stringify(bom.toString('utf16le'))].join('|')"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe('fbff|"\ufeffA"')
  })

  it('refuses what node refuses, with the same complaint', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        'const messages = []',
        "try { Buffer.concat(['ab', Buffer.from([1])]) } catch (e) { messages.push(e instanceof TypeError, e.message) }",
        'try { Buffer.byteLength({}) } catch (e) { messages.push(e instanceof TypeError, e.message) }',
        '_webout = messages.join("|")'
      ].join('\n')
    })

    expect(result.webout).toContain(
      'true|The "list[0]" argument must be an instance of Buffer or Uint8Array. Received type string (\'ab\')'
    )
    expect(result.webout).toContain(
      'true|The "string" argument must be of type string or an instance of Buffer or ArrayBuffer. Received an instance of Object'
    )
  })

  it('refuses a write node would refuse, rather than stringifying it', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        'const outcomes = []',
        "try { fs.writeFileSync('/sasjs/drive/files/list.bin', [1, 2, 3]) } catch (e) { outcomes.push(e instanceof TypeError, e.message) }",
        "try { fs.writeFileSync('/sasjs/drive/files/count.txt', 7) } catch (e) { outcomes.push(e instanceof TypeError, e.message) }",
        '_webout = outcomes.join("|")'
      ].join('\n')
    })

    expect(result.webout).toContain(
      'true|The "data" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received an instance of Array'
    )
    expect(result.webout).toContain('Received type number (7)')
  })

  it('reads text with an encoding, and never mistakes a marker-like value for bytes', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        "const file = '/sasjs/drive/files/notes.txt'",
        // a value that begins with the drive's own binary marker
        "fs.writeFileSync(file, '\\u0000base64:AAAA')",
        'const raw = fs.readFileSync(file)',
        "const b64 = fs.readFileSync(file, 'base64')",
        'const size = fs.statSync(file).size',
        "fs.copyFileSync(file, '/sasjs/drive/files/copy.txt')",
        "const copied = fs.readFileSync('/sasjs/drive/files/copy.txt')",
        '_webout = [raw === "\\u0000base64:AAAA", b64, size, copied === raw].join("|")'
      ].join('\n')
    })

    expect(result.error).toBeNull()
    // base64 of "\u0000base64:AAAA" - the text, not a decode of it
    expect(result.webout).toBe('true|AGJhc2U2NDpBQUFB|12|true')
  })

  it('takes an encoding on an options object, and hands an escaped body back unchanged', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        "const file = '/sasjs/drive/files/notes.txt'",
        "fs.writeFileSync(file, 'plain notes')",
        "const options = fs.readFileSync(file, { encoding: 'utf8' })",
        // a body that looks like the drive's own marker
        "_webout = '\\u0000text:not really escaped'"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    // the webout comes back exactly as written, escape and all
    expect(result.webout).toBe('\u0000text:not really escaped')

    const read = runtime.run({
      code: [
        "const file = '/sasjs/drive/files/notes.txt'",
        "fs.writeFileSync(file, 'plain notes')",
        "_webout = fs.readFileSync(file, { encoding: 'utf8' })"
      ].join('\n')
    })
    expect(read.webout).toBe('plain notes')
  })

  it('hands bytes back for an explicit null encoding, as node does', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        "const file = '/sasjs/drive/files/notes.txt'",
        "fs.writeFileSync(file, 'h\\u00e9llo')",
        'const nulled = fs.readFileSync(file, { encoding: null })',
        'const undef = fs.readFileSync(file, { encoding: undefined })',
        'const plain = fs.readFileSync(file)',
        "_webout = [Buffer.isBuffer(nulled), nulled.toString('base64'), nulled.length, Buffer.isBuffer(undef), undef.length, typeof plain].join('|')"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    // node: fs.readFileSync(f, { encoding: null }) is a Buffer of the utf8 bytes
    expect(result.webout).toBe('true|aMOpbGxv|6|true|6|string')
  })

  it('refuses a corrupt byte entry wherever it is read, and measures what it hands back', () => {
    const runtime = loadRuntime()
    runtime.load({
      '/sasjs/drive/files/bad.bin': '\u0000base64:!!!not base64!!!',
      // a snapshot carrying a line break inside the base64 still decodes
      '/sasjs/drive/files/spaced.bin': '\u0000base64:AQID\n'
    })

    const result = runtime.run({
      code: [
        "const bad = '/sasjs/drive/files/bad.bin'",
        'let readError = "none"',
        'try { fs.readFileSync(bad) } catch (e) { readError = [e.status, e.message].join("|") }',
        'let statError = "none"',
        'try { fs.statSync(bad) } catch (e) { statError = e.status }',
        "const spaced = '/sasjs/drive/files/spaced.bin'",
        '_webout = [readError, statError, fs.readFileSync(spaced).length, fs.statSync(spaced).size].join(";")'
      ].join('\n')
    })

    expect(result.error).toBeNull()
    // the same complaint the worker gives when it serves the file, and a size
    // that is the bytes read hands back rather than the stored string
    expect(result.webout).toBe(
      '500|Corrupt binary entry on the drive: not valid base64;500;3;3'
    )
    // the drive total is a read of every entry, so it refuses one too
    expect(() => runtime.stats()).toThrow('Corrupt binary entry')
  })

  it('measures a byte entry from its stored length, whatever the padding', () => {
    const runtime = loadRuntime()
    const entry = (bytes: number[]) =>
      '\u0000base64:' + Buffer.from(bytes).toString('base64')
    runtime.load({
      '/sasjs/drive/files/b4.bin': entry([1, 2, 3, 4]),
      '/sasjs/drive/files/b5.bin': entry([1, 2, 3, 4, 5]),
      '/sasjs/drive/files/b6.bin': entry([1, 2, 3, 4, 5, 6])
    })

    const result = runtime.run({
      code: [
        "const paths = ['b4.bin', 'b5.bin', 'b6.bin']",
        "_webout = paths.map((name) => { const file = '/sasjs/drive/files/' + name; return [fs.readFileSync(file).length, fs.statSync(file).size].join('/') }).join('|')"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    // the size is the bytes the entry decodes to, padding included
    expect(result.webout).toBe('4/4|5/5|6/6')
  })

  it('fails a run whose byte body will not decode, rather than serving it', () => {
    const runtime = loadRuntime()
    runtime.load({
      '/sasjs/drive/files/broken.bin': '\u0000base64:!!!not base64!!!'
    })

    const result = runtime.run({
      code: "fs.copyFileSync('/sasjs/drive/files/broken.bin', weboutPath)"
    })

    // the body is validated where it is read, so a corrupt entry never reaches
    // the worker's decoder as raw base64
    expect(result.binary).toBeFalsy()
    expect(result.error).toContain('Corrupt binary entry')
  })

  it('reports a service that redeclares a prelude name as a program error', () => {
    const runtime = loadRuntime()

    let result: any
    expect(() => {
      result = runtime.run({ code: "const Buffer = 1\n_webout = 'x'" })
    }).not.toThrow()

    expect(result.error).toContain('Buffer')
  })

  it('measures a text file in bytes, as node does', () => {
    const runtime = loadRuntime()

    // a two-byte character: node's statSync().size is the utf8 length
    const result = runtime.run({
      code: [
        "fs.writeFileSync('/sasjs/drive/files/accent.txt', '\\u00e9')",
        "_webout = String(fs.statSync('/sasjs/drive/files/accent.txt').size)"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe('2')
  })

  it('measures a Buffer or a string, and refuses what it cannot encode', () => {
    const runtime = loadRuntime()

    expect(
      runtime.run({
        code: "_webout = [Buffer.isBuffer('no'), Buffer.byteLength('ab'), Buffer.byteLength(Buffer.from([1, 2])), Buffer.allocUnsafe(3).length, Buffer.from([65]).toString()].join('|')"
      }).webout
    ).toBe('false|2|2|3|A')

    const refused = runtime.run({ code: 'Buffer.from({})' })
    expect(refused.error).toContain('unsupported input')
  })

  it('offers the Buffer helpers a service uses to build a body', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        "const joined = Buffer.concat([Buffer.from([80, 75]), Buffer.from('0304', 'hex')])",
        "_webout = [Buffer.isBuffer(joined), Buffer.byteLength(joined), joined.toString('base64'), Buffer.alloc(2).length, joined.toString('latin1').charCodeAt(2)].join('|')"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe('true|4|UEsDBA==|2|3')
  })

  it('fills a Buffer.alloc with the value node repeats', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        "const bytes = Buffer.alloc(4, 0xff).toString('hex')",
        "const pair = Buffer.alloc(3, 'ab').toString()",
        "const latin = Buffer.alloc(3, '\\u00e9', 'latin1').toString('hex')",
        "const zeros = Buffer.alloc(2).toString('hex')",
        'const truncated = Buffer.alloc(1.5).length',
        'let notNumber = "none"',
        "try { Buffer.alloc('x') } catch (e) { notNumber = e.constructor.name }",
        'let range = "none"',
        'try { Buffer.alloc(-1) } catch (e) { range = e.constructor.name }',
        '_webout = [bytes, pair, latin, zeros, truncated, notNumber, range].join("|")'
      ].join('\n')
    })

    expect(result.error).toBeNull()
    // node truncates a fractional size and refuses a non-number or a negative
    expect(result.webout).toBe(
      'ffffffff|aba|e9e9e9|0000|1|TypeError|RangeError'
    )
  })

  it('slices as a view, and names a Buffer method the shim does not carry', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        'const whole = Buffer.from([1, 2, 3])',
        'const part = whole.slice(0, 2)',
        'part[0] = 9',
        'let named = "none"',
        "try { whole.write('x') } catch (e) { named = e.message }",
        '_webout = [whole.toString("hex"), part.length, named].join("|")'
      ].join('\n')
    })

    expect(result.error).toBeNull()
    // node's Buffer#slice is a view, so the edit reaches the original
    expect(result.webout).toBe(
      '090203|2|Buffer.write is not implemented in the browser host'
    )
  })

  it('honours the encoding and the append flag node takes on a write', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        "const file = '/sasjs/drive/files/notes.md'",
        "fs.writeFileSync(file, 'one')",
        "fs.writeFileSync(file, '-two', { flag: 'a' })",
        'const appended = fs.readFileSync(file)',
        "const latin = '/sasjs/drive/files/latin.txt'",
        "fs.writeFileSync(latin, '\\u00e9', 'latin1')",
        "const latinHex = fs.readFileSync(latin).toString('hex')",
        "const latinText = fs.readFileSync(latin, 'latin1')",
        "const chunks = '/sasjs/drive/files/chunks.bin'",
        'fs.writeFileSync(chunks, Buffer.from([1, 2]))',
        "fs.writeFileSync(chunks, Buffer.from([3]), { flag: 'a' })",
        "const chunked = fs.readFileSync(chunks).toString('hex')",
        'let refused = "none"',
        "try { fs.writeFileSync(file, 'x', { flag: 'wx' }) } catch (e) { refused = e.message }",
        "_webout = [appended, latinHex, latinText, chunked, refused].join('|')"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe(
      "one-two|e9|é|010203|Unsupported flag 'wx' in the browser host - 'w' and 'a' only"
    )
  })

  it('lets an assigned webout replace a byte body, as the generated program does', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        'fs.writeFileSync(weboutPath, Uint8Array.from([80, 75, 3, 4]))',
        "_webout = 'text wins'"
      ].join('\n')
    })

    expect(result.binary).toBe(false)
    expect(result.webout).toBe('text wins')
  })

  it('reads a file written as bytes back as bytes', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        "const file = '/sasjs/drive/files/data.bin'",
        'fs.writeFileSync(file, Uint8Array.from([1, 2, 3]))',
        'const read = fs.readFileSync(file)',
        "_webout = [read.length, read.toString('base64'), fs.statSync(file).size].join('|')"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe('3|AQID|3')
  })

  it('takes an ArrayBuffer or a view over one as bytes', () => {
    const runtime = loadRuntime()

    expect(
      runtime.run({
        code: 'fs.writeFileSync(weboutPath, new Uint8Array([80, 75, 3, 4]).buffer)'
      }).webout
    ).toBe('UEsDBA==')

    expect(
      runtime.run({
        code: 'fs.writeFileSync(weboutPath, new DataView(new Uint8Array([80, 75, 3, 4]).buffer))'
      }).webout
    ).toBe('UEsDBA==')

    // and a service can read one back as hex
    expect(
      runtime.run({
        code: 'fs.writeFileSync(weboutPath, Uint8Array.from([80, 75, 3, 4]))'
      }).binary
    ).toBe(true)
    expect(
      runtime.run({
        code: [
          "const file = '/sasjs/drive/files/a.bin'",
          'fs.writeFileSync(file, Uint8Array.from([80, 75, 3, 4]))',
          "_webout = fs.readFileSync(file).toString('hex')"
        ].join('\n')
      }).webout
    ).toBe('504b0304')
  })

  it('does not copy an ArrayBuffer into a Buffer, and does copy a view', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        'const ab = new Uint8Array([1, 2, 3, 4]).buffer',
        'const over = Buffer.from(ab)',
        'over[0] = 9',
        'const source = new Uint8Array([1, 2, 3])',
        'const copy = Buffer.from(source)',
        'copy[0] = 7',
        '_webout = [over.length, new Uint8Array(ab)[0], copy[0], source[0]].join("|")'
      ].join('\n')
    })

    expect(result.error).toBeNull()
    // node returns a view for the ArrayBuffer overload, so the patch is visible
    // in the ArrayBuffer the service kept, and copies a Uint8Array input
    expect(result.webout).toBe('4|9|7|1')
  })

  it('takes the offset and length node takes for an ArrayBuffer, and a length for concat', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        'const ab = new Uint8Array([1, 2, 3, 4, 5]).buffer',
        "const chunk = Buffer.from(ab, 2, 2).toString('hex')",
        "const rest = Buffer.from(ab, 2).toString('hex')",
        "const whole = Buffer.from(ab, 'utf8').toString('hex')",
        'let bounds = "none"',
        'try { Buffer.from(ab, 2, 100) } catch (e) { bounds = e.constructor.name }',
        'let offsetError = "none"',
        'try { Buffer.from(ab, 9) } catch (e) { offsetError = e.constructor.name }',
        "const padded = Buffer.concat([Buffer.from([1, 2])], 4).toString('hex')",
        "const cut = Buffer.concat([Buffer.from([1, 2]), Buffer.from([3])], 2).toString('hex')",
        'let badLength = "none"',
        'try { Buffer.concat([Buffer.from([1])], -1) } catch (e) { badLength = e.constructor.name }',
        '_webout = [chunk, rest, whole, bounds, offsetError, padded, cut, badLength].join("|")'
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe(
      '0304|030405|0102030405|RangeError|RangeError|01020000|0102|RangeError'
    )
  })

  it('reports a directory and a missing file the way node does', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        "fs.mkdirSync('/sasjs/drive/files/folder')",
        "const isDir = fs.statSync('/sasjs/drive/files/folder').isDirectory()",
        'let copyError = "none"',
        "try { fs.copyFileSync('/sasjs/drive/files/none.bin', '/sasjs/drive/files/there.bin') } catch (e) { copyError = e.message }",
        'let statError = "none"',
        "try { fs.statSync('/sasjs/drive/files/none.bin') } catch (e) { statError = e.code }",
        "_webout = [isDir, copyError.includes('ENOENT'), statError].join('|')"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe('true|true|ENOENT')
  })

  it('logs a value it cannot serialise rather than failing the run', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        'const loop = {}',
        'loop.self = loop',
        'console.log(loop)',
        "_webout = 'logged'"
      ].join('\n')
    })

    expect(result.error).toBeNull()
    expect(result.webout).toBe('logged')
    expect(result.log).toContain('[object Object]')
  })

  it('carries a byte file through a copy', () => {
    const runtime = loadRuntime()

    const result = runtime.run({
      code: [
        "const from = '/sasjs/drive/files/a.bin'",
        "const to = '/sasjs/drive/files/b.bin'",
        'fs.writeFileSync(from, Uint8Array.from([1, 2, 3]))',
        'fs.copyFileSync(from, to)',
        "_webout = fs.readFileSync(to).toString('base64')"
      ].join('\n')
    })

    expect(result.webout).toBe('AQID')
  })

  it('hands the API a store over the drive it seeded', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {
      [drivePath('services/public/getdata.js')]: '_webout = "x";',
      [drivePath('data/a.txt')]: 'a'
    })

    // drive-relative paths, the form every @sasjs/api service speaks: the app
    // loc is part of the path, the host's own root is not
    const listing = await runtime.driveStore.list(appLoc + '/services/public')
    expect(listing.files).toEqual(['getdata.js'])

    expect(await runtime.driveStore.read(appLoc + '/data/a.txt')).toBe('a')
    expect(await runtime.driveStore.stat(appLoc + '/data')).toEqual({
      directory: true,
      size: 0
    })
  })

  it('reports the files a run changed, and the whole drive on demand', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {
      [drivePath('services/public/getdata.js')]: '_webout = "x";'
    })

    runtime.takeDirty()
    runtime.run({
      code: `require('fs').writeFileSync('/sasjs/drive/files${appLoc}/data/new.txt', 'n');`
    })

    expect(Object.keys(runtime.takeDirty())).toEqual([
      `/sasjs/drive/files${appLoc}/data/new.txt`
    ])
    expect(
      Object.keys(runtime.dumpAll()).some((k) => k.endsWith('new.txt'))
    ).toBe(true)
    // the seed, the three session files and the one the service wrote
    expect(runtime.stats().files).toBe(5)
  })

  it('reports the drive total in bytes, not in stored characters', () => {
    const runtime = loadRuntime()
    runtime.load({})

    runtime.run({
      code: [
        "const file = '/sasjs/drive/files/data/notes.txt'",
        "fs.writeFileSync('/sasjs/drive/files/data/pack.bin', Uint8Array.from([80, 75, 3, 4]))",
        "fs.writeFileSync(file, 'h\\u00e9llo')"
      ].join('\n')
    })

    // the drive total is measured per entry: a byte entry counts its bytes, not
    // the base64 and marker it is stored behind, and text counts utf8 bytes
    const storedBytes = (contents: string) =>
      contents.startsWith('\u0000base64:')
        ? Buffer.from(contents.slice('\u0000base64:'.length), 'base64').length
        : Buffer.byteLength(contents.replace(/^\u0000text:/, ''))

    const drive = runtime.dumpAll()
    const expected = Object.values(drive).reduce(
      (total: number, contents: any) => total + storedBytes(contents),
      0
    )
    const written = Object.keys(drive).filter((k) => k.includes('/data/'))
    expect(written.length).toBe(2)
    expect(runtime.stats().bytes).toBe(expected)
    // the stored representation is longer than the bytes it holds
    expect(
      Object.values(drive).reduce(
        (total: number, contents: any) => total + contents.length,
        0
      )
    ).toBeGreaterThan(expected)
  })

  it('clears the drive and re-seeds on reset', async () => {
    const runtime = loadRuntime()
    await seedDrive(runtime, {
      [drivePath('services/public/getdata.js')]: '_webout = "seeded";'
    })
    runtime.run({
      code: `require('fs').writeFileSync('/sasjs/drive/files${appLoc}/temp.txt', 't');`
    })
    expect(runtime.dumpAll()[`/sasjs/drive/files${appLoc}/temp.txt`]).toBe('t')

    await runtime.reset()

    expect(runtime.dumpAll()[`/sasjs/drive/files${appLoc}/temp.txt`]).toBe(
      undefined
    )
    expect(
      runtime.run({ program: `${appLoc}/services/public/getdata` }).webout
    ).toBe('seeded')
  })

  it('fails a run that names a program the drive does not hold', () => {
    const runtime = loadRuntime()

    expect(() => runtime.run({ program: 'services/public/missing' })).toThrow(
      /Program not found in drive/
    )
  })

  describe('drive store', () => {
    // the store the API is handed: drive-relative paths in, the drive's own
    // absolute keys behind. What a status or a message should be is the
    // package's business (spec/sw.spec.ts runs its corpus through this worker),
    // so these cases are the storage contract only.
    const root = '/sasjs/drive/files'

    const seededRuntime = async () => {
      const runtime = loadRuntime()
      await seedDrive(runtime, {
        [`${root}/data/keep.csv`]: 'a,b\n1,2\n'
      })
      // boot marks the whole drive dirty, so the page persists a complete
      // snapshot; clearing it here leaves each test with only its own writes
      runtime.takeDirty()
      return runtime
    }

    it('reads text as text and hands back the entry it holds', async () => {
      const runtime = await seededRuntime()
      const store = runtime.driveStore

      expect(await store.exists('/data/keep.csv')).toBe(true)
      expect(await store.exists('/data/missing.csv')).toBe(false)
      expect(await store.read('/data/keep.csv')).toBe('a,b\n1,2\n')
      expect(await store.stat('/data/keep.csv')).toEqual({
        directory: false,
        size: 8
      })
    })

    it('keeps an entry written as bytes as bytes, and measures it in bytes', async () => {
      const runtime = await seededRuntime()
      const store = runtime.driveStore

      await store.write('/data/pack.zip', Uint8Array.from([80, 75, 3, 4]))

      expect(await store.read('/data/pack.zip')).toEqual(
        Uint8Array.from([80, 75, 3, 4])
      )
      expect(await store.stat('/data/pack.zip')).toEqual({
        directory: false,
        size: 4
      })
    })

    it('reports a write to the page, so the entry is persisted', async () => {
      const runtime = await seededRuntime()
      await runtime.driveStore.write('/data/new/deep/up.csv', 'x,y')

      expect(Object.keys(runtime.takeDirty())).toEqual([
        `${root}/data/new/deep/up.csv`
      ])
      expect(runtime.dumpAll()[`${root}/data/new/deep/up.csv`]).toBe('x,y')
    })

    it('reports a deletion, so the page drops the entry', async () => {
      const runtime = await seededRuntime()
      await runtime.driveStore.remove('/data/keep.csv')

      expect(runtime.takeDirty()).toEqual({ [`${root}/data/keep.csv`]: null })
      expect(await runtime.driveStore.exists('/data/keep.csv')).toBe(false)
    })

    it('creates a folder and lists the immediate children of a folder', async () => {
      const runtime = await seededRuntime()
      const store = runtime.driveStore

      await store.mkdirp('/data/reports/nested')
      await store.write('/data/reports/a.csv', 'a')

      expect(await store.list('/data')).toEqual({
        files: ['keep.csv'],
        folders: ['reports']
      })
      expect(await store.list('/data/reports')).toEqual({
        files: ['a.csv'],
        folders: ['nested']
      })
    })

    it('removes a folder with everything under it, and reports each entry', async () => {
      const runtime = await seededRuntime()
      const store = runtime.driveStore
      await store.mkdirp('/data/reports')
      await store.write('/data/reports/a.csv', 'a')
      await store.write('/data/reports/nested/b.csv', 'b')
      runtime.takeDirty()

      await store.remove('/data/reports')

      expect(await store.exists('/data/reports')).toBe(false)
      expect(await store.list('/data')).toEqual({
        files: ['keep.csv'],
        folders: []
      })
      // every file the removal took goes to the page, or IndexedDB keeps it
      expect(runtime.takeDirty()).toEqual({
        [`${root}/data/reports/a.csv`]: null,
        [`${root}/data/reports/nested/b.csv`]: null
      })
    })

    it('moves a file, and marks both ends', async () => {
      const runtime = await seededRuntime()
      await runtime.driveStore.move('/data/keep.csv', '/data/kept.csv')

      expect(await runtime.driveStore.read('/data/kept.csv')).toBe('a,b\n1,2\n')
      expect(await runtime.driveStore.exists('/data/keep.csv')).toBe(false)
      expect(runtime.takeDirty()).toEqual({
        [`${root}/data/kept.csv`]: 'a,b\n1,2\n',
        [`${root}/data/keep.csv`]: null
      })
    })

    it('moves a folder with its contents, bytes and all', async () => {
      const runtime = await seededRuntime()
      const store = runtime.driveStore
      await store.mkdirp('/data/reports')
      await store.write('/data/reports/a.csv', 'a')
      await store.write(
        '/data/reports/nested/pack.zip',
        Uint8Array.from([1, 2, 3])
      )

      await store.move('/data/reports', '/archive')

      expect(await store.list('/archive')).toEqual({
        files: ['a.csv'],
        folders: ['nested']
      })
      expect(await store.read('/archive/nested/pack.zip')).toEqual(
        Uint8Array.from([1, 2, 3])
      )
      expect(await store.exists('/data/reports')).toBe(false)
    })

    it('refuses a write under a path that is a file, rather than writing through it', async () => {
      const runtime = await seededRuntime()

      // mkdirp would otherwise turn the file into a folder to hold the child
      await expect(
        runtime.driveStore.write('/data/keep.csv/child.csv', 'b')
      ).rejects.toThrow(/an ancestor of the path is a file/)
      expect(await runtime.driveStore.read('/data/keep.csv')).toBe('a,b\n1,2\n')
    })

    it("refuses a path it does not hold, in the drive's own words", async () => {
      const runtime = await seededRuntime()
      const store = runtime.driveStore

      // the API checks existence before it reads, so these are the store's own
      // refusals rather than answers a client normally sees
      await expect(store.read('/data/missing.csv')).rejects.toThrow(
        `File doesn't exist.`
      )
      await expect(store.stat('/data/missing.csv')).rejects.toThrow(/ENOENT/)
      await expect(
        store.move('/data/missing.csv', '/data/x.csv')
      ).rejects.toThrow(/no such folder/)
    })

    it('refuses a path that climbs out of the drive, whatever the caller', async () => {
      const runtime = await seededRuntime()
      const store = runtime.driveStore

      // the API refuses these first, with the wording a client sees; this is the
      // storage boundary refusing on its own, because the store is handed out and
      // a caller that skips the package must not be able to leave the drive
      await expect(store.read('/../escape.csv')).rejects.toThrow(
        /Can't reach a path outside the drive/
      )
      await expect(store.write('/data/../../escape.csv', 'x')).rejects.toThrow(
        /Can't reach a path outside the drive/
      )
      await expect(store.list('/..')).rejects.toThrow(
        /Can't reach a path outside the drive/
      )
      expect(await store.exists('/data/keep.csv')).toBe(true)
    })

    it('counts the root as a folder, and its children as the listing', async () => {
      const runtime = await seededRuntime()

      expect(await runtime.driveStore.stat('')).toEqual({
        directory: true,
        size: 0
      })
      // the seed's own folder sits under the root too, alongside the app loc the
      // host creates at boot, so the listing is the drive as it stands
      expect(await runtime.driveStore.list('')).toEqual({
        files: [],
        folders: ['Public', 'data']
      })
    })
  })
})
