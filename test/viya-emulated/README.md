# Viya server specs against an emulated estate

Runs the Viya specs (`job`, `request`, `flow`) against either a real Viya deployment or an emulated one served by `@sasjs/server`. The specs are not edited for either; what changes is the address and, under emulation, a naming clock plus a set of trusted JS twins.

    # emulated: no estate, no credentials, no engine
    SASJS_SERVER_BIN=<path to sasjs-server> node test/viya-emulated/run.mjs

    # a real deployment
    VIYA_SERVER_URL=https://viya.example.com CLIENT=... SECRET=... \
      ACCESS_TOKEN=... REFRESH_TOKEN=... node test/viya-emulated/run.mjs

The normal CI path for the `sasjs` server type is `npm run test:server`; this runner is the Viya equivalent and is wired as its own job.

## How the emulation is made to answer

`@sasjs/server` with `EMULATE_VIYA=true`, `MODE=desktop` and `RUN_TIMES=js` answers the Viya paths the CLI calls. Under `LOCAL_VIYA_JS_JOBS`, a path-to-JS map, the server runs a registered twin instead of submitted SAS. A twin is ordinary JavaScript: `console.log` becomes the job log and `_webout` becomes the result, and a first line of `// SASJS_MOCK_OUTCOME: failed 8` declares a synthetic status. No SAS is executed and no result here is evidence of what a SAS engine would return.

Every answer on the emulated paths carries `x-sasjs-emulated: viya@<version>`, and `run.mjs` refuses to continue without it, so an emulated green can never be mistaken for an estate's.

## The naming clock

Each spec takes its app name from `generateTimestamp()` at module load, but the twins have to be registered before the server starts. `jest-setup.cjs` freezes that value for calls made from the suite's own spec file, so the name is known in advance. It is scoped by call site rather than line number: line pinning turns any edit above the call into a mystery failure. Output-filename timestamps inside the request spec are spied on by the spec itself and are unaffected.

## What this does not cover

- No SAS engine, so a twin's log and status are authored, never produced. The `err` twin checks that the client resolves a promise and reads a log, not that `%abort` behaves as it does on an estate.
- Only three suites run here. `build`, `deploy`, `run`, `servicepack`, `folder` and `cb` need their own fixtures and their own triage.
- The twins live in `test/viya-emulated/fixtures` and are trusted test code loaded by the server, not part of any deployable.
