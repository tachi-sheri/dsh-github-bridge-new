import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const loaded = new Map()

/**
 * Resolve a harness package from the running installation.
 *
 * A bundle installed as a linked directory keeps its real path outside the
 * profile, so Node cannot resolve the harness' own packages from here. The
 * loader and an anchor at DSH_INSTALL_DIR both can.
 */
async function loadHarnessModule(ctx, specifier) {
  if (loaded.has(specifier)) return loaded.get(specifier)

  const attempts = []
  if (typeof ctx?.loader?.import === 'function') {
    attempts.push(() => ctx.loader.import(specifier))
  }
  const install = process.env.DSH_INSTALL_DIR
  if (typeof install === 'string' && install !== '') {
    attempts.push(async () => {
      const anchor = createRequire(join(install, 'index.js'))
      return import(pathToFileURL(anchor.resolve(specifier)).href)
    })
  }
  attempts.push(() => import(specifier))

  const failures = []
  for (const attempt of attempts) {
    try {
      const mod = await attempt()
      loaded.set(specifier, mod)
      return mod
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error))
    }
  }
  throw new Error(`github-bridge: cannot resolve ${specifier} (${failures.join('; ')})`)
}

/** Resolve the two harness APIs this bundle registers with. */
export async function resolveHarnessApi(ctx) {
  const tools = await loadHarnessModule(ctx, '@deepseek-ai/dsh-tools')
  const defineTool = tools?.defineTool ?? tools?.default?.defineTool
  if (typeof defineTool !== 'function') {
    throw new Error('github-bridge: @deepseek-ai/dsh-tools did not export defineTool')
  }

  let credentialRef = (value) => value
  try {
    const credentials = await loadHarnessModule(ctx, '@deepseek-ai/dsh-credentials')
    const resolved = credentials?.credentialRef ?? credentials?.default?.credentialRef
    if (typeof resolved === 'function') credentialRef = resolved
  } catch {
    // Older installations accept the bare reference name; the plugin still works.
  }

  return { defineTool, credentialRef }
}
