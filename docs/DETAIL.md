# GitHub bridge

Gives DSH's agent a working set of GitHub tools and a sign-in path that leans on
the browser you are already signed into, instead of making you paste a password
or register an OAuth App.

This is a fork of `gaolei-mark43/dsh-github-bridge` (npm `dsh-github-bridge`
0.1.1, MIT), ported to DSH 0.2.2 and extended with the browser sign-in path; the
package page lists which parts were replaced.

## What it adds

Ten tools on top of the GitHub REST API: read a user, list repositories, read
issues and pull requests, read a file's contents, search repositories, create an
issue, and call any other endpoint through `github_request`. Responses are
returned as JSON; `github_get_file` returns the decoded text.

A sign-in family: `github_login`, `github_auth_status`, `github_logout`.

## Signing in

`github_login` with no arguments opens GitHub's classic-token page in Edge, with
the scopes from the plugin config already selected and "dsh-github-bridge" as the
token name. Because Edge carries your existing GitHub session, the page opens
already signed in — you click **Generate token**, then the copy icon.

Calling `github_login` again with `capture: true` reads the clipboard, checks the
value with `GET /user`, and writes it to the DSH credential store under
`tokenEnv`. The token is never returned to the model and never appears in the
transcript; a clipboard value without a GitHub token shape is rejected without
being stored.

## Configuration

The plugin reads its configuration from the installed row: `tokenEnv`,
`baseUrl`, `oauthBaseUrl`, `clientId`, `scopes`, `browser`, `defaultOwner`,
`defaultRepo`. Set `clientId` to an OAuth App with Device Flow enabled when you
prefer `method: "device"` — the code and verification URL are shown in chat, the
token is stored the same way.

## Limits

- The sign-in paths need an interactive desktop: a browser and, for the Edge
  path, a clipboard.
- Scopes come from `scopes` (default `repo`). Editing GitHub Actions workflow
  files additionally needs the `workflow` scope.
- The plugin stores exactly one token per `tokenEnv` reference; signing in again
  replaces it.
- Reading a browser session's cookies is deliberately not supported: a web
  session is not a REST token, and current Chromium-based browsers encrypt their
  cookie store against other processes.
