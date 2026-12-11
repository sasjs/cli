# Viya server specs against an emulated estate

Runs the Viya specs (`job`, `request`, `flow`, `folder`, `servicepack`, `cb`) against either a real Viya deployment or an emulated one served by `@sasjs/server`. The specs are not edited for either; what changes is the address and, under emulation, a naming clock plus a set of trusted JS twins.

    # emulated: no estate, no credentials, no engine
    SASJS_SERVER_BIN=<path to sasjs-server> node test/viya-emulated/run.mjs

    # a real deployment
    VIYA_SERVER_URL=https://viya.example.com CLIENT=... SECRET=... \
      ACCESS_TOKEN=... REFRESH_TOKEN=... node test/viya-emulated/run.mjs

The normal CI path for the `sasjs` server type is `npm run test:server`; this runner is the Viya equivalent and is wired as its own job.

## How the emulation is made to answer

`@sasjs/server` with `EMULATE_VIYA=true`, `MODE=desktop` and `RUN_TIMES=js` answers the Viya paths the CLI calls. Under `LOCAL_VIYA_JS_JOBS`, a path-to-JS map, the server runs a registered twin instead of submitted SAS. A twin is ordinary JavaScript: `console.log` becomes the job log and `_webout` becomes the result. No SAS is executed and no result here is evidence of what a SAS engine would return.

A twin can declare a synthetic status on its first line, and only there:

    // SASJS_MOCK_OUTCOME: <completed|warning|error|failed> [code]

The word is one of those four - `error` for a failed run, `warning` for one that completed with warnings - and the number is optional. Anything else on line 1 is an ordinary comment and the run's real outcome stands.

Every answer on the emulated paths carries `x-sasjs-emulated: viya@<version>`, and `run.mjs` refuses to continue without it, so an emulated green can never be mistaken for an estate's.

## The naming clock

Each spec takes its app name from `generateTimestamp()` at module load, but the twins have to be registered before the server starts. `jest-setup.cjs` freezes that value for calls made from the suite's own spec file, so the name is known in advance. It is scoped by call site rather than line number: line pinning turns any edit above the call into a mystery failure. Output-filename timestamps inside the request spec are spied on by the spec itself and are unaffected.

## What this does not cover

- No SAS engine, so a twin's log and status are authored, never produced. The `err` twin checks that the client resolves a promise and reads a log, not that `%abort` behaves as it does on an estate.
- `cb` sends no estate request at all - it compiles and builds with a Viya target and stops. It is here because the spec runs nowhere else, not because it proves anything about the emulator.
- `run` is excluded today, and the header route was tried rather than assumed. A `/* SASJS_MOCK: <selector> */` line plus a registered twin takes the suite from 4/13 to 8/13 - the four tests that submit the file unmodified, inside and outside a project. The four `compile it first` cases submit the compiled program (`%let _program=...` first, 852 lines), and a compiler keeps comments after the last statement while dropping those before the first, so the directive has to live at the **end** of the fixture; sasjs/server#822 (change: #823) makes the emulator find it anywhere rather than only on line 1, and with both in place the suite reaches 10/13. Three remain, none of them about placement: two `outside project, compile it first` cases die on `ENOENT: sasjs/build/serviceinit.sas`, and the stream case calls `build()` with nothing compiled. Until a `@sasjs/server` release this job pins carries #823, the suite stays out.
- `cbd` is excluded, and not because of the emulator: its tests call `build()` with nothing compiled first, so it fails on a missing `sasjsbuild` folder before any request is sent. That is equally true of a real estate, so the spec is stale rather than estate-blocked and needs its own repair.
- The twins live in `test/viya-emulated/fixtures` and are trusted test code loaded by the server, not part of any deployable.
