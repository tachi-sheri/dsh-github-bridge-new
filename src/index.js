/**
 * dsh-github-bridge — GitHub tools for DeepSeek Harness.
 *
 * Sign-in has two paths:
 *   - edge:   open GitHub's classic-token page in the browser the user is
 *             already logged into, then read the copied token from the
 *             clipboard. No OAuth App, no password entry, no token in chat.
 *   - device: OAuth device flow, when a clientId is configured.
 *
 * The token is stored in the DSH credential store under `tokenEnv` and is
 * never returned to a caller.
 */
import { randomBytes } from 'node:crypto'
import { resolveHarnessApi } from './dsh-api.js'
import {
  decodeBase64Content,
  getAuthenticatedUser,
  githubFetch,
  pollDeviceFlow,
  renderJson,
  sleep,
  startDeviceFlow,
} from './github.js'
import { buildTokenPageUrl, extractToken, openUrl, readClipboard, tokenDescription } from './edge.js'

const name = 'github-bridge'

const inject = ['tools']

const SETTINGS_KEYS = [
  'tokenEnv',
  'baseUrl',
  'oauthBaseUrl',
  'clientId',
  'scopes',
  'browser',
  'defaultOwner',
  'defaultRepo',
]

const DEVICE_FLOW_MAX_FLOWS = 10
const DEVICE_FLOW_POLL_SLOW_DOWN_STEP = 5

function normalizeConfig(raw) {
  const config = {}
  for (const key of SETTINGS_KEYS) {
    const value = raw?.[key]
    config[key] = typeof value === 'string' ? value.trim() : ''
  }
  if (config.tokenEnv === '') config.tokenEnv = 'GITHUB_TOKEN'
  if (config.baseUrl === '') config.baseUrl = 'https://api.github.com'
  if (config.oauthBaseUrl === '') config.oauthBaseUrl = 'https://github.com'
  if (config.scopes === '') config.scopes = 'repo'
  if (config.browser === '') config.browser = 'msedge'
  return config
}

function requireOwnerRepo(config, args) {
  const owner = args.owner || config.defaultOwner
  const repo = args.repo || config.defaultRepo
  if (owner == null || owner === '') throw new Error('owner is required (or set defaultOwner in the plugin config)')
  if (repo == null || repo === '') throw new Error('repo is required (or set defaultRepo in the plugin config)')
  return { owner, repo }
}

function jsonOutput(schema = { type: 'json' }) {
  return {
    schema,
    render: (_args, value) => [{
      type: 'text',
      text: renderJson(value),
    }],
  }
}

async function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const { defineTool, credentialRef } = await resolveHarnessApi(ctx)
  const ref = credentialRef(config.tokenEnv)

  return ctx.effect(() => {

    /** @returns {Promise<{token: string, source: string} | null>} */
    const resolveToken = async () => {
      const credentials = ctx.get?.('credentials')
      if (credentials && typeof credentials.resolve === 'function') {
        const hit = await credentials.resolve(ref)
        if (hit && typeof hit.value === 'string' && hit.value.length > 0) {
          return { token: hit.value, source: 'credential store' }
        }
      }
      const fromEnv = process.env[config.tokenEnv]
      if (typeof fromEnv === 'string' && fromEnv.length > 0) {
        return { token: fromEnv, source: `environment ${config.tokenEnv}` }
      }
      return null
    }

    const requireToken = async () => {
      const resolved = await resolveToken()
      if (resolved === null) {
        throw new Error(
          `GitHub is not signed in. Run github_login first (method "edge" opens the token page in your logged-in browser) `
          + `or set the DSH credential ${config.tokenEnv}.`,
        )
      }
      return resolved.token
    }

    const storeToken = async (token) => {
      const credentials = ctx.get?.('credentials')
      if (!credentials || typeof credentials.set !== 'function') {
        throw new Error('the DSH credentials service is unavailable: cannot persist the GitHub token')
      }
      await credentials.set(ref, token)
    }

    const clearToken = async () => {
      const credentials = ctx.get?.('credentials')
      if (credentials && typeof credentials.unset === 'function') {
        await credentials.unset(ref)
      }
    }

    const api = {
      async request(method, path, { query, body, signal } = {}) {
        const token = await requireToken()
        return githubFetch({ token, baseUrl: config.baseUrl, method, path, query, body, signal })
      },
    }

    /** In-memory device-flow sessions; codes never leave the host. */
    class DeviceFlowManager {
      constructor() {
        this.flows = new Map()
      }

      effectiveConfig() {
        return config
      }

      async start() {
        if (!config.clientId) {
          throw new Error(
            'No OAuth client id is configured, so the device flow is unavailable. Use github_login with method "edge" '
            + `(opens ${buildTokenPageUrl({ oauthBaseUrl: config.oauthBaseUrl, scopes: config.scopes })}) `
            + 'or set clientId in the plugin config: create an OAuth App at '
            + `${config.oauthBaseUrl}/settings/applications/new and enable "Device Flow".`,
          )
        }
        const flow = await startDeviceFlow({
          oauthBaseUrl: config.oauthBaseUrl,
          clientId: config.clientId,
          scope: config.scopes,
        })
        const flowId = randomBytes(16).toString('hex')
        this.flows.set(flowId, { ...flow, startedAt: Date.now() })
        while (this.flows.size > DEVICE_FLOW_MAX_FLOWS) {
          this.flows.delete(this.flows.keys().next().value)
        }
        return { flowId, ...flow }
      }

      cancel(flowId) {
        this.flows.delete(flowId)
      }

      async poll(flowId) {
        const flow = this.flows.get(flowId)
        if (!flow) {
          return { status: 'error', error: 'flow_not_found', message: 'no such device flow (it may have been cancelled)' }
        }
        if (Date.now() - flow.startedAt > flow.expiresIn * 1000) {
          this.flows.delete(flowId)
          return { status: 'expired' }
        }
        const result = await pollDeviceFlow({
          oauthBaseUrl: config.oauthBaseUrl,
          clientId: config.clientId,
          deviceCode: flow.deviceCode,
        })
        if (result.status === 'success') {
          this.flows.delete(flowId)
          await storeToken(result.accessToken)
          const user = await getAuthenticatedUser({ token: result.accessToken, baseUrl: config.baseUrl })
          return { status: 'success', login: user?.login ?? null, scope: result.scope }
        }
        if (result.status === 'slow_down') {
          flow.interval += DEVICE_FLOW_POLL_SLOW_DOWN_STEP
          return { status: 'slow_down', interval: flow.interval }
        }
        if (result.status === 'expired' || result.status === 'denied') {
          this.flows.delete(flowId)
        }
        return result
      }
    }

    const deviceFlows = new DeviceFlowManager()

    const describe = async () => {
      let resolved
      try {
        resolved = await resolveToken()
      } catch {
        resolved = null
      }
      if (resolved === null) {
        return { configured: false, login: null, scope: null, source: null }
      }
      const user = await getAuthenticatedUser({ token: resolved.token, baseUrl: config.baseUrl })
      if (user === null) {
        return { configured: false, login: null, scope: null, source: resolved.source, invalid: true }
      }
      return { configured: true, login: user.login, scope: user.scopes ?? null, source: resolved.source }
    }

    const disposers = []
    const systemPrompt = ctx.get?.('systemPrompt')
    if (systemPrompt && typeof systemPrompt.section === 'function') {
      disposers.push(systemPrompt.section({
        name: 'tool:github-bridge',
        order: 120,
        text: [
          'The github_* tools reach GitHub (repositories, issues, pull requests, files, search, raw REST calls).',
          'When a call fails with 401/403 the stored token is missing, expired, or lacks scopes; with 404 check the owner/repo spelling and access.',
          'To sign in, run github_login: method "edge" (default when no OAuth client id is configured) opens the GitHub token page in the browser the user is already logged into — then the user generates and copies the token and you call github_login again with capture: true, which reads it from the clipboard and stores it without ever showing it to you. method "device" runs the OAuth device flow when a clientId is configured.',
          'github_auth_status reports who is signed in; github_logout removes the stored token.',
          'For write operations confirm the intended owner/repo and never invent issue or PR numbers.',
        ].join(' '),
      }))
    }

    const register = (tool) => disposers.push(ctx.tools.register(defineTool(tool)))

    register({
      name: 'github_request',
      description: 'Call the GitHub REST API directly, for endpoints without a dedicated github_* helper. The path starts with /, e.g. /repos/{owner}/{repo}/issues. Returns JSON.',
      parameters: {
        method: {
          type: 'string',
          required: true,
          enum: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
          description: 'HTTP method for the GitHub API call.',
        },
        path: {
          type: 'string',
          required: true,
          description: 'GitHub REST API path, starting with /, e.g. /repos/octocat/hello-world/issues.',
        },
        query: {
          type: 'object',
          additionalProperties: true,
          description: 'Optional query parameters as an object, e.g. {"per_page": 10, "state": "open"}.',
        },
        body: {
          type: 'json',
          description: 'Optional JSON request body for POST/PATCH/PUT, e.g. {"title": "Bug", "body": "Details"}.',
        },
      },
      output: jsonOutput(),
      async execute(args, exec) {
        return api.request(args.method, args.path, { query: args.query, body: args.body, signal: exec.signal })
      },
    })

    register({
      name: 'github_get_user',
      description: 'Get a GitHub user, or the signed-in user when username is omitted.',
      parameters: {
        username: { type: 'string', description: 'GitHub username. Omit for the authenticated user.' },
      },
      output: jsonOutput({ type: 'object', additionalProperties: true }),
      async execute(args, exec) {
        const path = args.username ? `/users/${encodeURIComponent(args.username)}` : '/user'
        return api.request('GET', path, { signal: exec.signal })
      },
    })

    register({
      name: 'github_list_repos',
      description: 'List repositories for the signed-in user, another user, or an organization.',
      parameters: {
        owner: { type: 'string', description: 'User name. Omit to list repositories for the authenticated user.' },
        org: { type: 'string', description: 'Organization name.' },
        type: { type: 'string', enum: ['all', 'owner', 'public', 'private', 'member'], description: 'Repository type filter.' },
        sort: { type: 'string', enum: ['created', 'updated', 'pushed', 'full_name'], description: 'Sort order.' },
        per_page: { type: 'integer', description: 'Results per page, max 100.' },
        page: { type: 'integer', description: 'Page number.' },
      },
      output: jsonOutput({ type: 'array' }),
      async execute(args, exec) {
        const query = {}
        if (args.type) query.type = args.type
        if (args.sort) query.sort = args.sort
        if (args.per_page) query.per_page = args.per_page
        if (args.page) query.page = args.page

        let path = '/user/repos'
        if (args.org) path = `/orgs/${encodeURIComponent(args.org)}/repos`
        else if (args.owner) path = `/users/${encodeURIComponent(args.owner)}/repos`
        return api.request('GET', path, { query, signal: exec.signal })
      },
    })

    register({
      name: 'github_get_repo',
      description: 'Get details of a GitHub repository.',
      parameters: {
        owner: { type: 'string', description: 'Repository owner. Defaults to the configured defaultOwner.' },
        repo: { type: 'string', description: 'Repository name. Defaults to the configured defaultRepo.' },
      },
      output: jsonOutput({ type: 'object', additionalProperties: true }),
      async execute(args, exec) {
        const { owner, repo } = requireOwnerRepo(config, args)
        return api.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, { signal: exec.signal })
      },
    })

    register({
      name: 'github_list_issues',
      description: 'List issues in a repository. GitHub treats every pull request as an issue, so items carrying a pull_request field are pull requests; filter them out when only issues are wanted.',
      parameters: {
        owner: { type: 'string', description: 'Repository owner. Defaults to the configured defaultOwner.' },
        repo: { type: 'string', description: 'Repository name. Defaults to the configured defaultRepo.' },
        state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Issue state. Defaults to open.' },
        per_page: { type: 'integer', description: 'Results per page, max 100.' },
        page: { type: 'integer', description: 'Page number.' },
      },
      output: jsonOutput({ type: 'array' }),
      async execute(args, exec) {
        const { owner, repo } = requireOwnerRepo(config, args)
        const query = {}
        if (args.state) query.state = args.state
        if (args.per_page) query.per_page = args.per_page
        if (args.page) query.page = args.page
        return api.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`, {
          query,
          signal: exec.signal,
        })
      },
    })

    register({
      name: 'github_get_issue',
      description: 'Get a single GitHub issue by number.',
      parameters: {
        owner: { type: 'string', description: 'Repository owner. Defaults to the configured defaultOwner.' },
        repo: { type: 'string', description: 'Repository name. Defaults to the configured defaultRepo.' },
        issue_number: { type: 'integer', required: true, description: 'Issue number.' },
      },
      output: jsonOutput({ type: 'object', additionalProperties: true }),
      async execute(args, exec) {
        const { owner, repo } = requireOwnerRepo(config, args)
        return api.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${args.issue_number}`, {
          signal: exec.signal,
        })
      },
    })

    register({
      name: 'github_create_issue',
      description: 'Create an issue in a GitHub repository.',
      parameters: {
        owner: { type: 'string', description: 'Repository owner. Defaults to the configured defaultOwner.' },
        repo: { type: 'string', description: 'Repository name. Defaults to the configured defaultRepo.' },
        title: { type: 'string', required: true, description: 'Issue title.' },
        body: { type: 'string', description: 'Issue body in Markdown.' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Optional label names.' },
      },
      output: jsonOutput({ type: 'object', additionalProperties: true }),
      async execute(args, exec) {
        const { owner, repo } = requireOwnerRepo(config, args)
        const body = { title: args.title }
        if (args.body !== undefined) body.body = args.body
        if (args.labels !== undefined) body.labels = args.labels
        return api.request('POST', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`, {
          body,
          signal: exec.signal,
        })
      },
    })

    register({
      name: 'github_list_pull_requests',
      description: 'List pull requests in a GitHub repository.',
      parameters: {
        owner: { type: 'string', description: 'Repository owner. Defaults to the configured defaultOwner.' },
        repo: { type: 'string', description: 'Repository name. Defaults to the configured defaultRepo.' },
        state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Pull request state. Defaults to open.' },
        per_page: { type: 'integer', description: 'Results per page, max 100.' },
        page: { type: 'integer', description: 'Page number.' },
      },
      output: jsonOutput({ type: 'array' }),
      async execute(args, exec) {
        const { owner, repo } = requireOwnerRepo(config, args)
        const query = {}
        if (args.state) query.state = args.state
        if (args.per_page) query.per_page = args.per_page
        if (args.page) query.page = args.page
        return api.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, {
          query,
          signal: exec.signal,
        })
      },
    })

    register({
      name: 'github_get_file',
      description: 'Read a file from a GitHub repository through the contents API. Returns the decoded text.',
      parameters: {
        owner: { type: 'string', description: 'Repository owner. Defaults to the configured defaultOwner.' },
        repo: { type: 'string', description: 'Repository name. Defaults to the configured defaultRepo.' },
        path: { type: 'string', required: true, description: 'Path to the file, e.g. README.md or src/index.js.' },
        ref: { type: 'string', description: 'Branch, tag, or commit SHA. Defaults to the default branch.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { content: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: value.content.length > 0 ? value.content : '(empty file)' }],
      },
      async execute(args, exec) {
        const { owner, repo } = requireOwnerRepo(config, args)
        const query = args.ref ? { ref: args.ref } : {}
        const path = args.path.split('/').map(encodeURIComponent).join('/')
        const data = await api.request(
          'GET',
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path}`,
          { query, signal: exec.signal },
        )
        return { content: decodeBase64Content(data) }
      },
    })

    register({
      name: 'github_search_repositories',
      description: 'Search GitHub repositories by query.',
      parameters: {
        query: { type: 'string', required: true, description: 'Repository search query, e.g. "dsh plugin language:TypeScript".' },
        per_page: { type: 'integer', description: 'Results per page, max 100.' },
        page: { type: 'integer', description: 'Page number.' },
      },
      output: jsonOutput({ type: 'object', additionalProperties: true }),
      async execute(args, exec) {
        const query = { q: args.query }
        if (args.per_page) query.per_page = args.per_page
        if (args.page) query.page = args.page
        return api.request('GET', '/search/repositories', { query, signal: exec.signal })
      },
    })

    register({
      name: 'github_login',
      description: 'Sign in to GitHub. method "edge" (default) opens the GitHub token page in the browser the user is already logged into; the user clicks Generate token and copies it, then you call this tool again with capture: true — it reads the token from the clipboard, verifies it, and stores it in DSH credentials without showing it to you. method "device" runs the OAuth device flow when a clientId is configured.',
      parameters: {
        method: {
          type: 'string',
          enum: ['edge', 'device'],
          description: 'Sign-in path. Defaults to "device" when a clientId is configured, otherwise "edge".',
        },
        capture: {
          type: 'boolean',
          description: 'With method "edge": read the token the user copied to the clipboard, verify it, and store it. Omit for the first call that opens the page.',
        },
        waitSeconds: {
          type: 'integer',
          description: 'With method "device": how long to poll before returning pending instructions. Defaults to 120, max 900.',
        },
      },
      output: jsonOutput({ type: 'object', additionalProperties: true }),
      async execute(args, exec) {
        const method = args.method ?? (config.clientId === '' ? 'edge' : 'device')

        if (method === 'device') {
          const started = await deviceFlows.start()
          const waitSeconds = Math.min(Math.max(args.waitSeconds ?? 120, 1), 900)
          const deadline = Date.now() + waitSeconds * 1000
          while (Date.now() < deadline) {
            const result = await deviceFlows.poll(started.flowId)
            if (result.status === 'success') {
              return { status: 'success', login: result.login, scope: result.scope }
            }
            if (result.status === 'expired' || result.status === 'denied' || result.status === 'error') {
              return { ...started, ...result, message: result.message ?? 'authorization did not complete' }
            }
            const intervalMs = (result.status === 'slow_down' ? result.interval : started.interval) * 1000
            await sleep(Math.min(intervalMs, Math.max(deadline - Date.now(), 0)), exec.signal)
          }
          return {
            status: 'pending',
            ...started,
            message: `Waiting for you to authorize at ${started.verificationUri} with code ${started.userCode}. `
              + 'Ask again, or run github_auth_status, to finish.',
          }
        }

        if (args.capture === true) {
          const clipboard = await readClipboard()
          const token = extractToken(clipboard)
          if (token === null) {
            return {
              status: 'no_token',
              message: 'No GitHub token was found in the clipboard. Generate the token on the GitHub page, click its copy button, then run github_login with capture: true again.',
            }
          }
          const user = await getAuthenticatedUser({ token, baseUrl: config.baseUrl })
          if (user === null) {
            return {
              status: 'invalid',
              message: 'The clipboard held a GitHub-looking value but the API rejected it. Create the token again (classic token with the repo scope) and retry.',
            }
          }
          await storeToken(token)
          return {
            status: 'success',
            login: user.login,
            scope: user.scopes ?? null,
            source: 'credential store',
          }
        }

        const url = buildTokenPageUrl({ oauthBaseUrl: config.oauthBaseUrl, scopes: config.scopes, description: tokenDescription })
        const opened = openUrl(url, { browser: config.browser })
        return {
          status: 'awaiting_token',
          url,
          browser: opened.executable,
          scopes: config.scopes,
          message: 'The GitHub token page is open in your browser. The scopes are already selected: click "Generate token", then click the copy icon next to the new token, and tell DSH to finish signing in (github_login with capture: true).',
        }
      },
    })

    register({
      name: 'github_auth_status',
      description: 'Report the GitHub authentication state: who is signed in, where the token comes from, and whether an OAuth client id allows the device flow.',
      parameters: {},
      output: jsonOutput({ type: 'object', additionalProperties: true }),
      async execute() {
        const described = await describe()
        return {
          authenticated: described.configured,
          login: described.login,
          scope: described.scope,
          source: described.source,
          tokenRejected: described.invalid === true,
          tokenEnv: config.tokenEnv,
          clientIdConfigured: config.clientId !== '',
          pendingFlow: deviceFlows.flows.size > 0,
          message: described.configured
            ? `Signed in to GitHub as ${described.login}${described.scope ? ` (scopes: ${described.scope})` : ''}.`
            : 'Not signed in to GitHub. Run github_login to sign in.',
        }
      },
    })

    register({
      name: 'github_logout',
      description: 'Sign out of GitHub: removes the stored token from the DSH credential store. GitHub calls fail with 401 until the next sign-in.',
      parameters: {},
      output: jsonOutput({ type: 'object', additionalProperties: true }),
      async execute() {
        await clearToken()
        return { ok: true }
      },
    })

    return () => {
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch {
          // An already-disposed registration must not block teardown.
        }
      }
    }
  }, 'github-bridge: tools and prompt section')
}

export { apply, inject, name }
