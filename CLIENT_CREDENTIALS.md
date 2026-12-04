# Viya client credentials

For a Viya target, use `sasjs add cred -t <target> --grant-type client_credentials` (or `sasjs auth -t <target> --grant-type client_credentials`). In noninteractive use, set `CLIENT` and `SECRET`; the command stores the grant and credentials in `.env.<target>` for a local target or the global target's `authConfig`. `sasjs add --grant-type client_credentials` also selects the grant when authenticating during interactive target setup. Existing authorization-code behaviour remains the default.

Client credentials use the OAuth client identity, not the user's identity; permissions, resource ownership and compute run-as identity depend on the Viya configuration. The server must permit the client-credentials grant and an appropriate compute context.

This worktree requires a compatible adapter implementing `grantType: 'client_credentials'` in execution auth, `SASViyaApiClient.withAccessTokenProvider`, and the provider-valued fourth argument to `deployServicePack`. The adapter pinned in `package.json` (6.2.1) does not implement this contract; the client grant must not be released until a compatible adapter is published and pinned. Long-running execution, folder, context, and service-pack operations rely on adapter renewal support.
