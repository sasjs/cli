# SASjs CLI

[![npm package][npm-image]][npm-url] [![Github Workflow][githubworkflow-image]][githubworkflow-url] [![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/sasjs/cli/badge)](https://scorecard.dev/viewer/?uri=github.com/sasjs/cli) [![npm](https://img.shields.io/npm/dt/@sasjs/cli)](<>) ![GitHub top language](https://img.shields.io/github/languages/top/sasjs/cli) [![GitHub closed issues](https://img.shields.io/github/issues-closed-raw/sasjs/cli)](https://github.com/sasjs/cli/issues?q=is%3Aissue+is%3Aclosed) [![GitHub issues](https://img.shields.io/github/issues-raw/sasjs/cli)](https://github.com/sasjs/cli/issues)

[npm-image]: https://img.shields.io/npm/v/@sasjs/cli.svg
[npm-url]: http://npmjs.org/package/@sasjs/cli
[githubworkflow-image]: https://github.com/sasjs/cli/actions/workflows/run-tests.yml/badge.svg
[githubworkflow-url]: https://github.com/sasjs/cli/blob/main/.github/workflows/run-tests.yml

`@sasjs/cli` is a Command-Line Interface to assist with creating, building, and deploying Data Science projects and HTML5 Web Applications on the SAS platform (both SAS 9 and Viya). Features include:

- Scaffold a new SAS App in seconds (`sasjs create myApp -t jobs`)
- Compile / Build SAS Jobs, Services & Macros _locally_ and deploy / execute _remotely_, in isolation from other developers (`sasjs cbd`)
- Build and deploy without recompiling - for when the services on disk are already the ones you want to ship (`sasjs bd`)
- Compile a single Job, Service or Test without touching the rest of the build (`sasjs compile identify --source sasjs/jobs/daily/load.sas`)
- Write the test coverage report to `sasjsbuild/coverage.json` on every compile, ready for a CI job to publish
- No dependency on the server filesystem
- Optionally synchronise a local folder onto the server filesystem using `sasjs fs`
- Trigger Viya Jobs & Flows (`sasjs job execute` / `sasjs flow execute`)
- Enforce code quality rules with `sasjs lint`
- Check what SAS actually printed, and fail a pipeline on it, with `sasjs logcheck` - the same check reports the log of `run`, `request`, `job execute` and `flow execute`, and can fail those commands too via `logCheck.autoCheck`
- Generate HTML5 documentation (requires doxygen) with `sasjs doc`
- Create and execute SAS tests (`sasjs test`)

There is also a feature to let you deploy a frontend application as a set of streaming web services, bypassing the need to deploy to the SAS Web Server.

A quick demonstration of using it to compile, build and deploy a set of SAS Viya jobs is shown below.

[![IMAGE ALT TEXT HERE](https://img.youtube.com/vi/KKfUHTngSFo/0.jpg)](https://www.youtube.com/watch?v=KKfUHTngSFo)

## Installation

Node.js 24.15.0 or later in the 24.x series, or Node.js 26.0.0 or later, is required. Node.js 22 and 25 are not supported; upgrade Node.js before upgrading the CLI.

1. Install globally using `npm` as follows:

```
  npm i -g @sasjs/cli
```

You can also use the tool without deploying through NPX as follows:

```
npx @sasjs/cli <command>
```

## Documentation

Additional documentation can be found on the [SASjs CLI documentation](https://cli.sasjs.io) site. See also [macro snippet generation](docs/snippets.md).

### Viya client-credentials authentication (unreleased)

This worktree requires the unpublished provider-capable `@sasjs/adapter` development build; the pinned published adapter **does not support client-credentials execution and renewal**. Do not deploy this feature from the published dependency until a compatible adapter release is available and pinned. Existing authorization-code and `sasjs auth login` password-grant credentials remain supported, except that `sasjs context list` now requires the structured context-probe API even for user grants. Adapter 6.2.1 silently suppresses probe failures and cannot safely distinguish access denials from errors, so this command fails closed rather than report misleading results.

For a registered Viya client allowed the `client_credentials` grant, choose the mode during `sasjs add cred -t <target>` or explicitly select it with `sasjs add cred -t <target> --grant-type client_credentials`. Non-interactive setup reads `CLIENT` and `SECRET` from the process environment (or saved credentials); do not put secrets in command arguments, logs or source control. Unknown or ambiguous grant discovery requires a choice and fails without a TTY. The authorization-code probe is only an indicator, not proof that browser redirects and consent work.

Local credentials are stored in `.env.<target>`, global credentials in `~/.sasjsrc`; protect these files. The selected client grant is persisted as `GRANT_TYPE=client_credentials` locally (or `grantType` globally). Process `GRANT_TYPE`, `CLIENT` and `SECRET` can supply a complete CI identity without persisting it. Do not mix client credentials with a user's token bundle. The CLI mints new tokens without assuming a refresh token; no grant or identity switch occurs when renewal fails.

Client tokens act as the client identity, not your interactive user. Permissions, ownership and the Compute runtime account may differ; an appropriately authorized Compute context must be selected separately. Folder/context and deploy operations need the provider-capable adapter to renew between requests. Errors depend on server responses; check client registration, scopes, network/TLS and context permissions without sharing credentials. Real Viya end-to-end coverage of all commands is still required.

### Mock site app readiness

The host generated by `sasjs build mock` sets `window.__sasjsMockReady` synchronously before application scripts run. The promise resolves when the service worker, persistence and API bridge are ready; it rejects if startup fails or times out. The property is absent on normal, non-mock hosting.

This is a **breaking change** from the previous mock host, which delayed application scripts until the host was ready. Update each app before upgrading the CLI used to build its mock site: render immediately, but await the optional promise before every mock API request. If it rejects, show an error asking the user to refresh instead of making the request. For example, using app-specific rendering and loading functions:

```js
renderApp()

async function startApp() {
  try {
    const result = await window.__sasjsMockReady // absent outside the mock host
    const failure =
      result?.error || result?.driveError || result?.boot?.driveError
    if (failure) throw new Error(String(failure)) // older mock hosts may resolve errors
  } catch (error) {
    showStartupError('Mock site failed to start. Please refresh the page.')
    return
  }

  await loadInitialData() // makes a mock API request
}

startApp().catch(showLoadError)
```

Apply the same readiness gate to other request paths, not just initial loading. Application scripts now follow the browser's normal lifecycle; the host does not synthesize or redispatch `DOMContentLoaded` or `load` events.

### Browser Viya corpus replay

With dependencies installed and Chromium available (`CHROMIUM_PATH` overrides `chromium`), run `npm run test:browser:viya-corpus`. The script builds the CLI and a fresh mock host in a temporary directory, then replays the pinned `@sasjs/api` Viya corpus in headless Chromium against its real service worker. `TMPDIR` can select the temporary directory; no backend is contacted. The output names every replayed and skipped route and fails if either set changes unexpectedly.

The harness pins the corpus size and asserts the exact replayed and skipped route sets. Session variables, launcher contexts and job-definition creation are not modelled. The project-owned JavaScript fixture and opt-in manifest exercise registered job definition, execution and polling routes; they do not create a Viya definition or execute SAS.

Replayed statuses must match, and shape differences must match the explicit allowlist, including the missing `id_token` on refresh and enumerated missing fields in registered JES responses. Array comparisons are non-vacuous for the folder members, contexts, types and simulated log. Separate readbacks verify the replacement file and the JavaScript job's output; they are not corpus cases. This is not full value, security or real Viya parity. Each request must carry the emulation header and be observed from the service worker; the static server must receive no API requests. The Linux browser CI job runs this test. If Chromium fails with `Socket path too long`, choose a short writable `TMPDIR` (for example, `$HOME/t`).

### Mock service API access

A JavaScript mock service can use top-level `await fetch(_SASJS_APISERVERURL + '/SASjsApi/...')` to call the site's mock API. The URL includes the site's mount path. Same-site API calls are dispatched through the worker's API, including its authorization checks; other fetches use the browser's network and CORS rules. A nested API request without an explicit credential uses the original service caller, even if the selected mock account changes while it runs. An explicit bearer token is checked normally.

`_SASJS_TOKENFILE` names a session-local file containing `Authorization: Bearer <token>` when the incoming request supplied a token (including `access_token`); otherwise it is empty. Read it synchronously with `fs.readFileSync(_SASJS_TOKENFILE, 'utf8')`. `_SASJS_USERNAME`, `_SASJS_USERID`, `_SASJS_DISPLAYNAME`, `_METAUSER` and `_METAPERSON` come from the mock identity fixture for the authenticated caller, or are empty for an anonymous caller. The token file is cleared when the run completes; a service is responsible for not writing its contents elsewhere. These are mock credentials, not a security boundary.

The host waits for top-level `await` before finalising webout and removing staged uploads. Work launched without awaiting it is not part of the run and cannot safely use its uploads after the run ends. The browser mock does not support `fs.createReadStream` or Node-specific networking modules.

### Mock site uploaded files

JavaScript mock services receive `_WEBIN_FILEREF1`, `_WEBIN_FILEREF2`, etc. as session-local file paths. Read bytes with `fs.readFileSync(_WEBIN_FILEREF1)` or text with `fs.readFileSync(_WEBIN_FILEREF1, 'utf8')`. `_WEBIN_NAME1` is the multipart field name and `_WEBIN_FILENAME1` the original filename. The unsuffixed names alias the first upload when present; `_WEBIN_FILE_COUNT` is zero without uploads. Uploads and derived files inside the per-request upload staging directory are transient; files a service writes elsewhere remain persistent. The browser mock supplies `fs` automatically: a top-level `const fs = require('fs')` currently collides with the host prelude and must be omitted. `webout('FETCH')` reads the current staged file lazily and decodes adapter CSV; it is not a binary interface. UTF-8 reads preserve a BOM, as in Node. The browser host limits each upload to 10 MiB and keeps its data in memory, including base64 conversion for bridged XHR. `fs.createReadStream` is not supported; use synchronous reads in mock services. Server stream-based services require a separate browser-compatible implementation.

### Mock site SAS formatting

The mock code-format API uses the browser SAS language formatter. Every generated mock site includes the complete language vocabulary, even if formatting is never called, so it can serve DATA and PROC formatting without an external service. With `@sasjs/sas-language` 0.7.2, the `data` and `pubsdata` files add approximately 22 MB (21 MiB) uncompressed per site; the size can change with the language package version. The worker fetches vocabulary on demand, and reports an error if a required file is missing.

## Notes

Running `npm i -g @sasjs/cli@latest` does not always upgrade properly. This is due to a known bug in npm, which is fixed in npm 7.

If you are running NPM in version 6 or below, you can try running `npm update -g @sasjs/cli` instead, or - the sledgehammer approach - delete the files from the NPM folder and then do a fresh install.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup.

## Star Gazing

If you find this library useful, please leave a star and help us grow our star graph!

![](https://starchart.cc/sasjs/cli.svg)

## Contributors ✨

Thanks goes to these wonderful people ([emoji key](https://allcontributors.org/docs/en/emoji-key)):

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/saadjutt01"><img src="https://avatars.githubusercontent.com/u/8914650?v=4?s=100" width="100px;" alt="Muhammad Saad "/><br /><sub><b>Muhammad Saad </b></sub></a><br /><a href="https://github.com/sasjs/cli/commits?author=saadjutt01" title="Code">💻</a> <a href="https://github.com/sasjs/cli/commits?author=saadjutt01" title="Tests">⚠️</a> <a href="https://github.com/sasjs/cli/pulls?q=is%3Apr+reviewed-by%3Asaadjutt01" title="Reviewed Pull Requests">👀</a> <a href="#mentoring-saadjutt01" title="Mentoring">🧑‍🏫</a> <a href="https://github.com/sasjs/cli/commits?author=saadjutt01" title="Documentation">📖</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://www.erudicat.com"><img src="https://avatars.githubusercontent.com/u/25773492?v=4?s=100" width="100px;" alt="Yury Shkoda"/><br /><sub><b>Yury Shkoda</b></sub></a><br /><a href="https://github.com/sasjs/cli/commits?author=YuryShkoda" title="Code">💻</a> <a href="#projectManagement-YuryShkoda" title="Project Management">📆</a> <a href="https://github.com/sasjs/cli/commits?author=YuryShkoda" title="Tests">⚠️</a> <a href="#video-YuryShkoda" title="Videos">📹</a> <a href="https://github.com/sasjs/cli/commits?author=YuryShkoda" title="Documentation">📖</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://krishna-acondy.io/"><img src="https://avatars.githubusercontent.com/u/2980428?v=4?s=100" width="100px;" alt="Krishna Acondy"/><br /><sub><b>Krishna Acondy</b></sub></a><br /><a href="https://github.com/sasjs/cli/commits?author=krishna-acondy" title="Code">💻</a> <a href="https://github.com/sasjs/cli/commits?author=krishna-acondy" title="Tests">⚠️</a> <a href="#infra-krishna-acondy" title="Infrastructure (Hosting, Build-Tools, etc)">🚇</a> <a href="#content-krishna-acondy" title="Content">🖋</a> <a href="#maintenance-krishna-acondy" title="Maintenance">🚧</a> <a href="#platform-krishna-acondy" title="Packaging/porting to new platform">📦</a> <a href="https://github.com/sasjs/cli/pulls?q=is%3Apr+reviewed-by%3Akrishna-acondy" title="Reviewed Pull Requests">👀</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/medjedovicm"><img src="https://avatars.githubusercontent.com/u/18329105?v=4?s=100" width="100px;" alt="Mihajlo Medjedovic"/><br /><sub><b>Mihajlo Medjedovic</b></sub></a><br /><a href="https://github.com/sasjs/cli/commits?author=medjedovicm" title="Code">💻</a> <a href="#infra-medjedovicm" title="Infrastructure (Hosting, Build-Tools, etc)">🚇</a> <a href="https://github.com/sasjs/cli/commits?author=medjedovicm" title="Tests">⚠️</a> <a href="https://github.com/sasjs/cli/pulls?q=is%3Apr+reviewed-by%3Amedjedovicm" title="Reviewed Pull Requests">👀</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/allanbowe"><img src="https://avatars.githubusercontent.com/u/4420615?v=4?s=100" width="100px;" alt="Allan Bowe"/><br /><sub><b>Allan Bowe</b></sub></a><br /><a href="https://github.com/sasjs/cli/commits?author=allanbowe" title="Code">💻</a> <a href="https://github.com/sasjs/cli/pulls?q=is%3Apr+reviewed-by%3Aallanbowe" title="Reviewed Pull Requests">👀</a> <a href="https://github.com/sasjs/cli/commits?author=allanbowe" title="Tests">⚠️</a> <a href="#video-allanbowe" title="Videos">📹</a> <a href="https://github.com/sasjs/cli/commits?author=allanbowe" title="Documentation">📖</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/sabhas"><img src="https://avatars.githubusercontent.com/u/82647447?v=4?s=100" width="100px;" alt="Sabir Hassan"/><br /><sub><b>Sabir Hassan</b></sub></a><br /><a href="https://github.com/sasjs/cli/commits?author=sabhas" title="Code">💻</a> <a href="https://github.com/sasjs/cli/pulls?q=is%3Apr+reviewed-by%3Asabhas" title="Reviewed Pull Requests">👀</a> <a href="https://github.com/sasjs/cli/commits?author=sabhas" title="Tests">⚠️</a> <a href="#ideas-sabhas" title="Ideas, Planning, & Feedback">🤔</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/VladislavParhomchik"><img src="https://avatars.githubusercontent.com/u/83717836?v=4?s=100" width="100px;" alt="VladislavParhomchik"/><br /><sub><b>VladislavParhomchik</b></sub></a><br /><a href="https://github.com/sasjs/cli/commits?author=VladislavParhomchik" title="Tests">⚠️</a> <a href="https://github.com/sasjs/cli/pulls?q=is%3Apr+reviewed-by%3AVladislavParhomchik" title="Reviewed Pull Requests">👀</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="http://rudvfaden.github.io/"><img src="https://avatars.githubusercontent.com/u/2445577?v=4?s=100" width="100px;" alt="Rud Faden"/><br /><sub><b>Rud Faden</b></sub></a><br /><a href="https://github.com/sasjs/cli/issues?q=author%3Arudvfaden" title="Bug reports">🐛</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://sead.dev"><img src="https://avatars.githubusercontent.com/u/8067014?v=4?s=100" width="100px;" alt="Sead Mulahasanović"/><br /><sub><b>Sead Mulahasanović</b></sub></a><br /><a href="https://github.com/sasjs/cli/commits?author=mulahasanovic" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/tmoody"><img src="https://avatars.githubusercontent.com/u/79837106?v=4?s=100" width="100px;" alt="Trevor Moody"/><br /><sub><b>Trevor Moody</b></sub></a><br /><a href="https://github.com/sasjs/cli/commits?author=tmoody" title="Code">💻</a></td>
    </tr>
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

This project follows the [all-contributors](https://github.com/all-contributors/all-contributors) specification. Contributions of any kind welcome!
