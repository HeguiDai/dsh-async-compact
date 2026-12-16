import { chromium } from 'playwright-core'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const { TEST_WORK_DIR: cwd, TEST_PACKAGE_DIR: pkg, DSH_INSTALL_DIR } = process.env
const mode = process.argv[2]
const preview = mode === 'preview'
const profile = preview ? process.argv[3] : undefined
const headed = preview || mode === 'headed'
assert(cwd && pkg && DSH_INSTALL_DIR, 'Use cargo xtask preview or cargo xtask test --ui')
let stopping = false
const interrupted = new Promise(resolve => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.on(signal, () => {
      stopping = true
      resolve()
    })
})
const executablePath =
  process.env.CHROME_BIN ||
  ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync)
assert(executablePath, 'Install Chrome/Chromium or set CHROME_BIN')
const env = {
  HOME: cwd,
  TMPDIR: process.env.TMPDIR,
  DSH_HOME: join(cwd, 'data'),
  PATH: process.env.PATH,
  LANG: 'C.UTF-8'
}
const cli = join(DSH_INSTALL_DIR, 'lib/bin.js')
const work = join(cwd, 'workspace')
mkdirSync(work)
for (const args of [
  ['web', '--help'],
  ['plugin', '--profile', 'web', 'add', `link:${pkg}`]
]) {
  execFileSync(process.execPath, [cli, ...args], { cwd, env, timeout: 20000 })
  if (stopping) process.exit(0)
}
if (profile !== undefined) {
  const { inheritProfile } = await import('./profile.mjs')
  inheritProfile(DSH_INSTALL_DIR, env.DSH_HOME, profile)
}
const host = spawn(
  process.execPath,
  [cli, 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'],
  { env, cwd: work, stdio: ['ignore', 'pipe', 'pipe'] }
)
let output = '',
  browser
for (const stream of [host.stdout, host.stderr])
  stream.on('data', d => {
    output = (output + d).slice(-8192)
  })
const exited = once(host, 'exit')
async function stop() {
  if (host.exitCode !== null || host.signalCode) return
  host.kill('SIGTERM')
  const timer = setTimeout(() => host.kill('SIGKILL'), 5000)
  try {
    await exited
  } finally {
    clearTimeout(timer)
  }
}
async function openSession(page, login) {
  await page.goto(login).catch(() => {
    throw Error('Unable to open temporary DSH login page')
  })
  const text = name => page.getByText(name, { exact: true }),
    button = name => page.getByRole('button', { name, exact: true })
  await text('继续').click()
  if (profile === undefined) await button('关闭').click()
  else
    await button('关闭')
      .click({ timeout: 1500 })
      .catch(error => {
        if (error.name !== 'TimeoutError') throw error
      })
  await button('添加工作区').click()
  await text('workspace').click()
  await text('打开').click()
  await page
    .locator(
      'button[title*="workspace"][title*="新建会话"],button[aria-label*="workspace"][aria-label*="新建会话"]'
    )
    .evaluate(b => b.click())
  const input = page.locator('[contenteditable=true]').first()
  await input.waitFor()
  return { input, text }
}
async function run() {
  let login
  for (let i = 0; i < 200 && !stopping && host.exitCode === null && !host.signalCode; i++) {
    login = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/)?.[0]
    if (login) break
    await delay(75)
  }
  assert(login, 'Temporary DSH did not start')
  const display = {}
  if (headed)
    for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR'])
      if (process.env[k]) display[k] = process.env[k]
  browser = await chromium.launch({
    env: { ...env, HOME: env.TMPDIR, ...display },
    executablePath,
    headless: !headed,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    slowMo: mode === 'headed' ? 100 : 0,
    timeout: 12000,
    args: preview
      ? []
      : [
          '--disable-background-networking',
          '--no-proxy-server',
          '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'
        ]
  })
  if (stopping) return
  const page = await browser.newPage({ locale: 'zh-CN', viewport: preview ? null : undefined })
  interrupted.then(() => browser.close()).catch(() => {})
  if (!preview) {
    const { testCommands } = await import('./ui.mjs')
    return testCommands(page, login, openSession)
  }
  const closed = once(browser, 'disconnected')
  page.context().on('page', watch)
  function watch(p) {
    p.once('close', () => {
      if (!p.context().pages().length) void browser.close()
    })
  }
  watch(page)
  await openSession(page, login)
  console.log(`Preview ready: ${new URL(login).origin} — close the window or press Ctrl+C to stop.`)
  await Promise.race([closed, interrupted, exited])
  if (!stopping && (host.exitCode !== null || host.signalCode))
    throw Error('Temporary DSH stopped unexpectedly')
}
try {
  await run()
} catch (error) {
  if (!stopping) throw error
} finally {
  try {
    await browser?.close()
  } finally {
    await stop()
  }
}
