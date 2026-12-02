# The three web artefacts a SASjs build can produce

A project with a frontend has up to three outputs, and they are not
interchangeable. Two are deployed to a server; one is a local site that runs in a
browser with no server at all. Each has its own setting, its own location, and
its own way of being opened.

| Setting                                  | What it is                                                           | Where it is built                                    | Where it goes                                              |
| ---------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------- |
| `streamWeb: true`                        | the frontend streamed through the SAS web tier                       | `<build>/web` and `<build>/<streamServiceName>.html` | `<appLoc>/web/...` and `<appLoc>/<streamServiceName>.html` |
| `streamWeb: true` on `serverType: SASJS` | the compiled frontend published by the SASjs Server app stream       | `<build>/publish`                                    | `apps/<streamServiceName>`, opened at `/app/<id>/`         |
| `mockWeb: true`                          | a standalone site whose "backend" is a service worker in the browser | `sasjsresults/mock` by default                       | nowhere - it is served locally and never deployed          |

`mockWeb` is not the server's frontend and is never published. A target may set
both `streamWeb` and `mockWeb`: it then gets all three artefacts.

## Streamed frontend (`streamWeb`)

`compile` (and therefore `cbd`) copies the built app into `<build>/<streamWebFolder>`

- `web` by default - and writes the entry page at the root of the build. After a
  deploy:

- the entry page is `<appLoc>/<streamServiceName>.html`, or a stored process at
  `<appLoc>/<streamServiceName>` on SAS 9;
- every asset is fetched through the server's own file route, with the appLoc
  baked into the page (`/SASJobExecution?_FILE=<appLoc>/web/...` on Viya,
  `/StoredProgram?_FILE=<appLoc>/web/...` on SASjs Server, and
  `/SASStoredProcess/?_PROGRAM=...` on SAS 9);
- the backend services stay under `<appLoc>/services/`.

`streamWebFolder` still chooses the folder, but it is relative to the appLoc:
`streamWebFolder: "assets"` puts the assets at `<appLoc>/assets/...`.

A streamed app works only at the appLoc it was built against. Moving the
deployed files somewhere else breaks their links; redeploy instead.

## Published frontend (`serverType: SASJS` with `streamWeb`)

`build` copies the compiled frontend from `streamConfig.webSourcePath` into
`<build>/publish`, adjusts it to be served from an app URL rather than the server
root, and packs it as the `web/` half of the deploy bundle. The adjustments are:

- root-absolute asset references become relative: HTML `src`/`href`/`srcset`/
  `poster`/`data` attributes and a `<base href>`;
- CSS `url(...)` and `@import` become relative too, and are computed against the
  stylesheet's own folder (which is what a browser resolves them against): a
  stylesheet in `assets/` naming `/assets/f.woff2` gets `./f.woff2`, one in
  `css/deep/` gets `../../assets/f.woff2`. An inline `<style>` block or a
  `style=""` attribute uses the document, as the browser does;
- a bundler runtime's public path becomes `./`, so chunks load from the app's
  folder;
- the `<sasjs>` adapter tag names the target's `appLoc` and server type.

Anchor `href`s are left alone: navigation is not an asset, and an absolute link
may name the server's API or another site.

The bundle is:

```
sasjs.app.json    {"name": "<streamServiceName>", "appLoc": "<appLoc>"}
web/              the published frontend
backend/          the deployment written to <appLoc> (services, streamed assets, entry page)
```

The server writes `backend/` to the appLoc, publishes `web/` as
`apps/<name>`, and answers with the app's URL (`/app/<id>/`), which `sasjs deploy`
prints. The id survives a redeploy, so the URL does.

This bundle shape needs **sasjs/server v8.6.0 or later** (the release that carries
`@sasjs/api` 0.48.0, whose `splitAppBundle` reads the halves). An older server does
not recognise the bundle: it writes `web/` and `backend/` to the appLoc as ordinary
folders and publishes nothing. Keep a `serverType: SASJS` target with `streamWeb`
on v8.6.0+.

`<build>/publish` is an input to the pack, not deployment content, and the folder
name is reserved: it is never included in a deployment tree.

## Standalone mock (`mockWeb`)

`build` writes the mock site to `sasjsresults/mock` (or `streamConfig.mockWebFolder`
when set). It is a folder of static files that runs the project's services in a
service worker and keeps its drive in IndexedDB. Page-side writes rejected by
IndexedDB are not retried, and overlapping writes or concurrent tabs can race.

A reset (`window.SASjsMock.reset()`, or `?reset=1` on the API console) leaves the
site as a browser that has never visited it finds it: the service worker is
replaced by a new one, the drive and the accounts move to a new, empty database,
local and session storage are cleared, and the page is loaded again - as is every
other open tab of the site. Work the old site still had in flight is not waited
for: its requests are answered `409` at once, and anything it goes on to write
lands in the old worker and the old database, which nothing reads again. Local
storage belongs to the whole origin, so a reset also clears the keys of any other
application served from the same host.

```
npx http-server sasjsresults/mock     # or any static server
```

Serve it over HTTP: a service worker does not run from `file://`. Without a
service worker (opening index.html directly, or a host that blocks workers) the
app falls back to the real backend, which is not what this site is for.

The site is not a deployment artefact:

- it is never included in `<name>.json`, `<name>.json.zip`, or a service pack;
- it is never published as the server app;
- `sasjs deploy` does not deploy it.

JavaScript programs called through the mock web tiers and run APIs receive
`_URL`, the route path without origin, query or static-site mount. Viya's web
route reports `/SASJobExecution/` even when called without its trailing slash;
`/StoredProgram`, `/SASStoredProcess/do`, and API routes retain their request
spelling, including the `/api` alias. Request parameters named `_URL`, in any
letter case, do not create bindings or override `_URL`; their values remain
available in `_sasjs_fetch_context.params`. This applies to JavaScript execution,
not recorded SAS sessions or the mock's separate JES jobs API.

### Viya adapter jobs in a browser mock

A Viya `mockWeb` build exposes the project's compiled JavaScript service twins
through the adapter's JES path (`useComputeApi: false`). Every compiled
`services/.../*.js` in the drive seed is registered, which is the same set the
SASJS and SAS 9 mocks resolve, so a new service needs no separate registration.
SAS source and synced data files are never registered, and registration applies
to a `SASVIYA` target only.

To register a different set - one job while another service stays callable only
through the web tier, or a JavaScript-only service with no compiled SAS - put a
JSON array of extensionless service paths in `<syncFolder>/viya-mock-jobs.json`.
The manifest replaces the derived list for that build, for example:

```json
["services/common/appinit", "services/common/getdata"]
```

Each entry must have a corresponding compiled `services/.../*.js` in the drive
seed. Missing, malformed, or unsafe paths fail the build before replacing the
previous site. The project supplies the JavaScript implementations and any
fixture data. The worker never executes SAS.

This is not a general JES implementation: it covers registered services, adapter
CSV table uploads, completion polling, webout and JavaScript console logs. Results
are in worker memory and can disappear if the worker is terminated; arbitrary jobs
are not supported. Raw adapter CSV uploads are held in worker memory, not
persisted on the drive; ordinary Viya file uploads still use the drive. Completed
results and raw uploads each expire ten minutes after creation, and each store is
limited to 100 entries and 20 MiB. At capacity new requests receive 429 rather
than evicting an unexpired result or upload that a concurrent request may need.
An oversized result can be refused after the service has run; its drive writes
may already have occurred. Web-tier debug output uses a separate store with the
same limits: entry slots are reserved before execution, including concurrent runs,
but the byte limit can only be checked after execution and may reject a result
whose writes already occurred. Worker termination clears these stores. These limits
are for the intended single-user mock, not a production job service.

Adapter 6.2.1 does not forward its bearer token when fetching the Viya web debug
iframe. The mock refuses a debug execution with 409 before running the service if
its owner (including an inherited job caller) differs from the site's implicit
caller. Sign in as the bearer user, use the implicit caller, or use the adapter's
JES path instead; debug output remains owner-bound and subject to the same
authorization checks.

Persisted definitions that collide with registered twins are refused rather than
executed or discovered.

Adapter `runAsTask: true` on the web path appends `_executionTasks=true` (and
`_debug=128` when debugging). A service posted as `_program` still runs as it
did before job registration, with those controls ignored. A registered `_job`
selector carrying `_executionTasks`, `_form`, `_prompts`, a `_debug` that is
neither `0`, `131` nor a keyword list, or an `_action` other than `execute` is
refused with 400 `Unsupported Viya web-job request.` before execution, matching
sasjs/server's local JS jobs; use `runAsTask: false` or the JES path
(`useComputeApi: false`) for registered jobs.

Viya's `_debug` is a level or a comma-separated list of keywords (`log`, `fields`, `time`, `trace`). On a `POST` to `/SASJobExecution`, with either selector, a list that names `log` (`_debug=log`, `_debug=log,results`) is answered with the same debug page as `_debug=131`, and a list without it runs with no debug output. The service reads a keyword list as the text that was sent, here and on the JES path. Answering a keyword list with the 131 page is this mock's choice; it has not been compared with a captured Viya response.

The registered JavaScript runs with the existing mock runtime's drive access, so
only register code the project trusts. Responses identify the emulation with
`x-sasjs-emulated`.

A `mockWebFolder` inside the build folder is allowed, but the build refuses one that
overlaps what it wrote - `services`, `jobs`, `tests`, `db`, `docs`, the streamed
assets folder or `publish` - because the mock build deletes its output folder
before writing, and those folders are not its to replace.

`build` excludes a mock site from the pack by its marker file
(`sasjs.mock.json`), so an explicit `mockWebFolder` inside the build folder - or
one an earlier build left there under a path no longer configured - cannot
contaminate a later pack. A site written before the marker existed, when the
default was `<build>/mock`, is recognised by its shape (a service worker at its
root with the `host/` folder beside it) and excluded too. Other project content
in the build folder is untouched.

## Inspecting and changing an artefact between compile and deploy

`compile` writes the build folder and `build` packs it; `deploy` sends the pack.
The boundary matters:

- Editing anything under `<build>` before `sasjs build` changes the pack.
- Editing or deleting `<build>/publish` before `sasjs build` changes only the
  published frontend inside the pack.
- Changing anything after `sasjs build` does not update `<name>.json`,
  `<name>.json.zip`, or what a server already has. Re-run `sasjs build` (or
  `sasjs cbd`) to repack, and `sasjs deploy` to send it.
- Deleting a local folder does not delete a deployed copy. Redeploy, or remove
  the folder on the server.
