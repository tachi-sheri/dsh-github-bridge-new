/**
 * Sign-in helpers that reuse the browser the user is already logged into.
 *
 * The browser's GitHub session cannot be turned into a REST token (cookies are
 * web-only and Chromium seals them with App-Bound Encryption), so the plugin
 * opens GitHub's classic-token page — already authenticated in the user's own
 * Edge session — and reads the token the user copies back from the clipboard.
 * The token never passes through the model or the chat transcript.
 */
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const TOKEN_PATTERNS = [
  /\bgithub_pat_[A-Za-z0-9_]{30,255}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,255}\b/,
]

const TOKEN_DESCRIPTION = 'dsh-github-bridge'

/** Absolute path of the browser executable, when the platform has one. */
export function findBrowser(browser = 'msedge') {
  const candidates = []
  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
    const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
    const localAppData = process.env.LOCALAPPDATA ?? ''
    const named = String(browser).toLowerCase()
    if (named === 'chrome') {
      candidates.push(
        `${programFiles}\\Google\\Chrome\\Application\\chrome.exe`,
        `${programFilesX86}\\Google\\Chrome\\Application\\chrome.exe`,
        `${localAppData}\\Google\\Chrome\\Application\\chrome.exe`,
      )
    } else if (named === 'firefox') {
      candidates.push(`${programFiles}\\Mozilla Firefox\\firefox.exe`)
    } else {
      candidates.push(
        `${programFilesX86}\\Microsoft\\Edge\\Application\\msedge.exe`,
        `${programFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
        `${localAppData}\\Microsoft\\Edge\\Application\\msedge.exe`,
      )
    }
    return candidates.find((candidate) => candidate !== '' && existsSync(candidate)) ?? null
  }
  if (process.platform === 'darwin') {
    const path = browser === 'chrome'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    return existsSync(path) ? path : null
  }
  return null
}

/**
 * Classic-token page prefilled with the scopes the plugin needs.
 * The `scopes` query parameter of that page is comma separated.
 */
export function buildTokenPageUrl({ oauthBaseUrl = 'https://github.com', scopes = 'repo', description = TOKEN_DESCRIPTION } = {}) {
  const base = String(oauthBaseUrl).replace(/\/+$/, '')
  const scopeList = String(scopes).split(/[\s,]+/).filter((scope) => scope !== '').join(',')
  const url = new URL(`${base}/settings/tokens/new`)
  if (scopeList !== '') url.searchParams.set('scopes', scopeList)
  url.searchParams.set('description', description)
  return url.toString()
}

/**
 * Open a URL in the user's browser and return immediately.
 *
 * Detached on purpose: a fresh browser process would otherwise keep the
 * plugin waiting until the user closes the window.
 */
export function openUrl(url, { browser = 'msedge' } = {}) {
  const executable = findBrowser(browser)
  if (executable !== null) {
    const child = spawn(executable, [url], { detached: true, stdio: 'ignore', windowsHide: true })
    child.unref()
    return { opened: true, executable }
  }
  if (process.platform === 'win32') {
    const child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true })
    child.unref()
    return { opened: true, executable: 'default-browser' }
  }
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open'
  const child = spawn(opener, [url], { detached: true, stdio: 'ignore' })
  child.unref()
  return { opened: true, executable: opener }
}

/** Read the clipboard text of the current desktop session. */
export async function readClipboard() {
  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw'],
      { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 },
    )
    return stdout
  }
  const command = process.platform === 'darwin' ? 'pbpaste' : 'xclip'
  const args = process.platform === 'darwin' ? [] : ['-selection', 'clipboard', '-o']
  const { stdout } = await execFileAsync(command, args, { timeout: 15000, maxBuffer: 1024 * 1024 })
  return stdout
}

/** Find a GitHub token inside arbitrary clipboard text. */
export function extractToken(text) {
  if (typeof text !== 'string' || text === '') return null
  for (const pattern of TOKEN_PATTERNS) {
    const match = text.match(pattern)
    if (match !== null) return match[0]
  }
  return null
}

export const tokenDescription = TOKEN_DESCRIPTION
