import assert from 'node:assert/strict'

export async function testCommands(page, login, openSession) {
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const origin = new URL(login).origin
  const calls = []
  const asyncPath = '/api/asyncCompact/submit',
    syncPath = '/api/commands/execute'
  await page.route('**/*', route => {
    const request = route.request(),
      url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if ([asyncPath, syncPath].includes(url.pathname)) {
      calls.push({ path: url.pathname, ...request.postDataJSON() })
      return route.fulfill({ status: 503, body: 'unavailable' })
    }
    return route.continue()
  })
  const { input, text } = await openSession(page, login)
  let session
  for (const [action, path] of [
    ['压缩', asyncPath],
    ['同步压缩', syncPath],
    ['/压缩', asyncPath],
    ['/compact', asyncPath],
    ['/同步压缩', syncPath],
    ['/compact-sync', syncPath]
  ]) {
    const count = calls.length
    await input.click()
    await page.keyboard.type('/')
    for (const label of ['异步压缩以上对话内容', '同步压缩以上对话内容'])
      await text(label).waitFor()
    await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === path && r.status() === 503),
      action.startsWith('/')
        ? page.keyboard.insertText(action.slice(1)).then(() => page.keyboard.press('Enter'))
        : text(action).click()
    ])
    if (count === 0) await text('未收到确认，请先检查会话记录再重试。').first().waitFor()
    assert.equal(calls.length, count + 1, action)
    const call = calls[count]
    assert.equal(call.path, path)
    assert.equal(call.method, path.slice(5))
    const args = call.payload.args
    session ??= args.agentId
    assert.ok(session)
    assert.equal(args.agentId, session)
    if (path === syncPath) assert.equal(args.line, '/compact')
    console.log('✓', action, path)
  }
  assert.equal(calls.length, 6)
  assert.deepEqual(errors, [])
}
