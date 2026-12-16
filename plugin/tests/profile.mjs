import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { inheritCredentials } from './credentials.mjs'

// Settings written by the built-in Web model cards. Never apply the source
// composition, plugin registrations, JS tags or arbitrary Cordis operations.
const adapters = new Map([
  ['agent-default-model', 'agent-default-model'],
  ['llm-deepseek', 'llm-deepseek-api-key'],
  ['llm-pi-ai', 'llm-pi-ai'],
  ['compaction-basic', 'compaction-basic']
])

export function inheritProfile(install, target, profile) {
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(profile)) throw Error('Invalid --profile name')
  const require = createRequire(join(install, 'package.json'))
  const source = require('@deepseek-ai/dsh-home-paths').resolveDshHome()
  const profiles = join(source, 'profiles')
  const dir = join(profiles, profile)
  const file = join(dir, 'cordis.patch.yml')
  if (
    !lstatSync(profiles, { throwIfNoEntry: false })?.isDirectory() ||
    !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ||
    !lstatSync(file, { throwIfNoEntry: false })?.isFile()
  )
    throw Error(`Missing or invalid DSH Profile: ${profile}`)
  const yaml = require('yaml')
  let entries
  try {
    const doc = yaml.parseDocument(readFileSync(file, 'utf8'), { logLevel: 'silent' })
    if (doc.errors.length || doc.warnings.some(w => w.code !== 'TAG_RESOLVE_FAILED')) throw Error()
    if (!yaml.isSeq(doc.contents) || doc.contents.tag) throw Error()
    // Cordis tags in unrelated plugins must neither run nor block model import.
    doc.contents.items = doc.contents.items.filter(
      item => yaml.isMap(item) && adapters.has(item.get('id'))
    )
    yaml.visit(doc.contents, (_, node) => {
      if (node?.tag || yaml.isAlias(node)) throw Error()
    })
    entries = doc.toJS({ maxAliasCount: 0 })
  } catch {
    throw Error('Invalid DSH profile patch or unsupported tag/alias in model settings')
  }
  const rows = []
  const keys = []
  let deepseek = 'DEEPSEEK_API_KEY'
  for (const entry of entries) {
    const adapter = adapters.get(entry?.id)
    if (!adapter) continue
    const name = `@deepseek-ai/dsh-${adapter}`
    if (entry.name && entry.name !== name) throw Error('Unexpected model adapter in source Profile')
    if (entry.disabled === true) {
      if (entry.id === 'llm-deepseek') deepseek = undefined
      if (entry.id.startsWith('llm-')) rows.push({ id: entry.id, name, disabled: true })
      continue
    }
    const config = entry.config
    if (!config) continue
    if (typeof config !== 'object' || Array.isArray(config)) throw Error('Invalid model config')
    if (entry.id === 'llm-deepseek') deepseek = config.apiKeyEnv ?? deepseek
    if (entry.id === 'llm-pi-ai') {
      for (const provider of Object.values(config.providers ?? {})) {
        if (typeof provider?.apiKeyEnv === 'string') keys.push(provider.apiKeyEnv)
      }
    }
    rows.push({ id: entry.id, name, config })
  }
  if (deepseek) keys.push(deepseek)
  const { count, account } = inheritCredentials(install, source, target, keys)
  writeFileSync(join(target, 'profiles/web/cordis.patch.yml'), yaml.stringify(rows), {
    mode: 0o600
  })
  console.log(`Preview: ${profile} (${count} local API keys)`)
  if (account)
    console.warn(
      '复用 DeepSeek 官方账号授权。请关闭窗口结束预览；点击「退出登录」可能同时注销日常实例。'
    )
}
