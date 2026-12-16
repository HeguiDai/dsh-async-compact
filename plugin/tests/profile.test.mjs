import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { inheritCredentials } from './credentials.mjs'
import { inheritProfile } from './profile.mjs'

test('preview imports only selected model settings and referenced local keys', t => {
  const root = mkdtempSync('/tmp/dsh-profile-test-')
  const previous = process.env.DSH_HOME
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(root, { recursive: true })
  })
  const source = (process.env.DSH_HOME = join(root, 'source'))
  const target = join(root, 'target')
  mkdirSync(join(source, 'profiles/lab'), { recursive: true })
  mkdirSync(join(target, 'profiles/web'), { recursive: true })
  const patch = join(source, 'profiles/lab/cordis.patch.yml')
  const settings = `- id: agent-default-model
  config: {provider: example, model: example-model}
- id: llm-pi-ai
  config: {providers: {example: {apiKeyEnv: EXAMPLE_KEY}}}
- id: llm-deepseek
  config: {apiKeyEnv: LAB_KEY}
- id: unrelated-plugin
  config: {apiKeyEnv: OTHER_KEY, path: !!js "dshHomePath('unused')"}
`
  writeFileSync(patch, settings)
  const keys =
    'version: 1\nrefs: {EXAMPLE_KEY: sample, LAB_KEY: demo, OTHER_KEY: excluded, DEEPSEEK_API_KEY: excluded}\n'
  writeFileSync(join(source, '.credentials.yaml'), keys, { mode: 0o600 })
  const load = name => inheritProfile(process.env.DSH_INSTALL_DIR, target, name)
  for (const invalid of ['../lab', 'missing', ''])
    assert.throws(() => load(invalid), /Profile|profile/)
  writeFileSync(patch, settings.replace('example-model', '!!js "unsafe()"'))
  assert.throws(() => load('lab'), /unsupported tag/)
  writeFileSync(patch, settings)
  load('lab')
  const saved = readFileSync(join(target, 'profiles/web/cordis.patch.yml'), 'utf8')
  assert.match(saved, /example-model/)
  assert.doesNotMatch(saved, /unrelated-plugin|OTHER_KEY/)
  assert.deepEqual(JSON.parse(readFileSync(join(target, '.credentials.yaml'))).refs, {
    EXAMPLE_KEY: 'sample',
    LAB_KEY: 'demo'
  })
  assert.equal(readFileSync(patch, 'utf8'), settings)
  assert.equal(readFileSync(join(source, '.credentials.yaml'), 'utf8'), keys)
})

test('account-only preview retains the default grant but no device or unrelated records', t => {
  const source = mkdtempSync('/tmp/dsh-account-test-')
  t.after(() => rmSync(source, { recursive: true }))
  const target = join(source, 'preview')
  mkdirSync(target)
  const install = process.env.DSH_INSTALL_DIR
  const require = createRequire(join(install, 'package.json'))
  const {
    parseCredentialsDocument,
    CREDENTIALS_FILENAME
  } = require('@deepseek-ai/dsh-credentials-local')
  const key = 'deepseek-account-platform/default'
  const grant = {
    kind: 'grant',
    payload: { version: 1, issuer: 'https://example.invalid', token: 'dsh_mock_test' }
  }
  const original = JSON.stringify({
    version: 1,
    records: {
      [key]: grant,
      'deepseek-account-platform/device': { kind: 'grant', payload: { id: 'device' } },
      'other/default': grant
    }
  })
  const file = join(source, CREDENTIALS_FILENAME)
  writeFileSync(file, original, { mode: 0o600 })
  assert.deepEqual(inheritCredentials(install, source, target, []), { count: 0, account: true })
  const copy = join(target, CREDENTIALS_FILENAME)
  const stored = parseCredentialsDocument(readFileSync(copy, 'utf8'), copy)
  assert.deepEqual([...stored.records], [[key, grant]])
  assert.equal(readFileSync(file, 'utf8'), original)
})
