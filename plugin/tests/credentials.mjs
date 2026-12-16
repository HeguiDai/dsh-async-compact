import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

// Read only the managed store, never the invoking shell's environment or dotenv files.
export function inheritCredentials(dshInstallDir, sourceHome, targetHome, names) {
  const empty = { count: 0, account: false }
  const require = createRequire(join(dshInstallDir, 'package.json'))
  const {
    CREDENTIALS_FILENAME,
    DOCUMENT_VERSION,
    parseCredentialsDocument
  } = require('@deepseek-ai/dsh-credentials-local')
  const source = join(sourceHome, CREDENTIALS_FILENAME)
  let fd
  try {
    fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') return empty
    throw error
  }
  let store
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.mode & 0o077) throw Error('Expected private DSH credentials (0600)')
    try {
      store = parseCredentialsDocument(readFileSync(fd, 'utf8'), source)
    } catch {
      // Parser diagnostics may contain source data.
      throw Error('Unable to parse source DSH credentials')
    }
  } finally {
    closeSync(fd)
  }
  const { refs, records } = store
  const selected = new Map()
  for (const name of names) if (refs.has(name)) selected.set(name, refs.get(name))
  // The default grant belongs to DSH_HOME, not to a single Web profile.
  const accountKey = 'deepseek-account-platform/default'
  const account = records.get(accountKey)
  const document = { version: DOCUMENT_VERSION, refs: Object.fromEntries(selected) }
  if (account) {
    const { version, issuer, token } = account.payload ?? {}
    if (
      account.kind !== 'grant' ||
      version !== 1 ||
      typeof token !== 'string' ||
      !token ||
      typeof issuer !== 'string' ||
      !URL.canParse(issuer)
    )
      throw Error('Unsupported DeepSeek account grant in source DSH')
    document.records = { [accountKey]: { kind: 'grant', payload: { version, issuer, token } } }
  }
  if (!selected.size && !account) return empty
  // JSON is valid YAML; rebuild from scratch to exclude unrelated refs, records and comments.
  writeFileSync(join(targetHome, CREDENTIALS_FILENAME), JSON.stringify(document), {
    flag: 'wx',
    mode: 0o600
  })
  return { count: selected.size, account: Boolean(account) }
}
