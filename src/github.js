/**
 * Minimal GitHub REST client plus the OAuth device-flow helpers.
 *
 * Uses Node's global fetch; no octokit dependency, so the bundle stays
 * lightweight and needs no install step.
 */

export class GitHubApiError extends Error {
  constructor(status, statusText, message, url) {
    super(`GitHub API ${status} ${statusText}: ${message}`.trim());
    this.name = 'GitHubApiError';
    this.status = status;
    this.statusText = statusText;
    this.url = url;
  }
}

/** Build a URL with query parameters. `undefined`, `null` and '' are omitted. */
export function buildUrl(baseUrl, path, query = {}) {
  const normalizedBase = String(baseUrl).replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${normalizedBase}${normalizedPath}`);

  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }

  return url;
}

/**
 * Execute one GitHub REST API request.
 *
 * @param {object} options
 * @param {string} options.token - GitHub token.
 * @param {string} options.baseUrl - API base URL, e.g. https://api.github.com.
 * @param {'GET'|'POST'|'PATCH'|'PUT'|'DELETE'} options.method - HTTP method.
 * @param {string} options.path - API path, e.g. /repos/octocat/hello-world/issues.
 * @param {Record<string, unknown>} [options.query] - query parameters.
 * @param {unknown} [options.body] - JSON request body.
 * @param {AbortSignal} [options.signal] - cancellation signal.
 * @returns {Promise<unknown>} parsed JSON response (null for empty responses).
 */
export async function githubFetch({
  token,
  baseUrl,
  method,
  path,
  query,
  body,
  signal,
}) {
  const url = buildUrl(baseUrl, path, query);
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dsh-github-bridge',
  };

  if (token) headers.Authorization = `Bearer ${token}`;

  const request = { method, headers, signal };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    request.body = JSON.stringify(body);
  }

  const response = await fetch(url, request);

  const text = await response.text();
  let data;
  if (text.length === 0) {
    data = null;
  } else {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (response.ok === false) {
    const message = data && typeof data === 'object' && typeof data.message === 'string'
      ? data.message
      : (typeof data === 'string' ? data : response.statusText);
    throw new GitHubApiError(response.status, response.statusText, message, url.toString());
  }

  return data;
}

/** Pretty-print a JSON value for model-facing output. */
export function renderJson(value) {
  return JSON.stringify(value, null, 2);
}

/** Decode base64 content from the GitHub contents API. */
export function decodeBase64Content(value) {
  if (value == null || typeof value !== 'object') return '';
  const { content, encoding } = value;
  if (encoding === 'base64' && typeof content === 'string') {
    return Buffer.from(content, 'base64').toString('utf8');
  }
  if (typeof content === 'string') return content;
  return '';
}

/**
 * Resolve the user a token belongs to, or null when it is rejected.
 *
 * @returns {Promise<{login: string, name?: string, html_url?: string, scopes?: string} | null>}
 */
export async function getAuthenticatedUser({ token, baseUrl, signal }) {
  const url = buildUrl(baseUrl, '/user');
  const response = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'dsh-github-bridge',
      Authorization: `Bearer ${token}`,
    },
    signal,
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) {
    throw new GitHubApiError(response.status, response.statusText, response.statusText, url.toString());
  }
  const data = await response.json().catch(() => ({}));
  const scopes = response.headers.get('x-oauth-scopes');
  return {
    login: typeof data.login === 'string' ? data.login : null,
    name: typeof data.name === 'string' ? data.name : undefined,
    html_url: typeof data.html_url === 'string' ? data.html_url : undefined,
    scopes: scopes !== null && scopes.trim().length > 0 ? scopes : undefined,
  };
}

// ---------------------------------------------------------------------------
// OAuth 2.0 device flow (GitHub OAuth Apps). The plugin shows a verification
// URI plus a one-time user code, then polls for the access token.
// `client_secret` is not required for this grant.
// ---------------------------------------------------------------------------

export class GitHubDeviceFlowError extends Error {
  constructor(code, description, url) {
    super(`GitHub device flow error ${code}: ${description ?? 'no description'}`.trim());
    this.name = 'GitHubDeviceFlowError';
    this.code = code;
    this.description = description ?? null;
    this.url = url;
  }
}

function normalizeBase(baseUrl) {
  return String(baseUrl).replace(/\/+$/, '');
}

const GITHUB_JSON = { Accept: 'application/json', 'Content-Type': 'application/json' };

/** Step 1: request the device and user verification codes. */
export async function startDeviceFlow({ oauthBaseUrl, clientId, scope, signal }) {
  const url = `${normalizeBase(oauthBaseUrl)}/login/device/code`;
  const response = await fetch(url, {
    method: 'POST',
    headers: GITHUB_JSON,
    body: JSON.stringify({ client_id: clientId, scope }),
    signal,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.device_code !== 'string') {
    throw new GitHubDeviceFlowError(
      data.error ?? `http_${response.status}`,
      data.error_description ?? response.statusText,
      url,
    );
  }
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    expiresIn: Number(data.expires_in) || 900,
    interval: Math.max(Number(data.interval) || 5, 1),
  };
}

/** Step 3: one poll for the access token. In-progress states are not errors. */
export async function pollDeviceFlow({ oauthBaseUrl, clientId, deviceCode, signal }) {
  const url = `${normalizeBase(oauthBaseUrl)}/login/oauth/access_token`;
  const response = await fetch(url, {
    method: 'POST',
    headers: GITHUB_JSON,
    body: JSON.stringify({
      client_id: clientId,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    }),
    signal,
  });
  const data = await response.json().catch(() => ({}));
  if (typeof data.access_token === 'string' && data.access_token.length > 0) {
    return { status: 'success', accessToken: data.access_token, scope: data.scope };
  }
  switch (data.error) {
    case 'authorization_pending':
      return { status: 'pending' };
    case 'slow_down':
      return { status: 'slow_down' };
    case 'expired_token':
      return { status: 'expired' };
    case 'access_denied':
      return { status: 'denied' };
    default:
      return {
        status: 'error',
        error: data.error ?? `http_${response.status}`,
        message: data.error_description ?? response.statusText,
      };
  }
}

/** Sleep that honors an abort signal. */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
