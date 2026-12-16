import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { createRequire } from 'node:module'

const packageDir = process.env.TEST_PACKAGE_DIR
assert.ok(packageDir, 'Run cargo xtask test to prepare the test package')
const plugin = await import(pathToFileURL(join(packageDir, 'index.js')).href)
const root = process.env.DSH_INSTALL_DIR
const req = createRequire(`${root}/package.json`)
const { CommandRuntime } = req('@deepseek-ai/dsh-commands')
const native = req('@deepseek-ai/dsh-command-compact')
const { BasicCompactionEngine } = req('@deepseek-ai/dsh-compaction-basic')
const { TypertGatewayService } = req('@deepseek-ai/dsh-api-gateway')
const cordis = req('@deepseek-ai/cordis')

// RC1 gateway, command lifecycle and native handler, with a controlled model boundary.
function setup() {
  const commands = Object.create(CommandRuntime.prototype)
  const defs = new Map(),
    events = [],
    cleanup = [],
    calls = [],
    warnings = []
  Object.assign(commands, {
    commandSeq: 0,
    instanceToken: 'test',
    view: () => defs,
    register(definition) {
      defs.set(definition.name, { definition })
      return () => defs.delete(definition.name)
    }
  })
  const held = new Set()
  const ctx = {
    commands,
    effect(gen) {
      cleanup.push(...gen())
    },
    logger: { warn: e => warnings.push(e) },
    provide(key, value) {
      this[key] = value
    },
    compaction: {
      compactNow(agent, signal, id) {
        if (held.has(agent) || agent.status !== 'idle') {
          // Exercise the installed engine's conversion of maintenance contention.
          return BasicCompactionEngine.prototype.compactNow.call(
            {},
            {
              runMaintenance() {
                throw new Error('busy')
              }
            },
            signal,
            id
          )
        }
        held.add(agent)
        const gate = Promise.withResolvers()
        calls.push({ agent, signal, id, ...gate })
        signal.addEventListener('abort', () => gate.reject(signal.reason), { once: true })
        return gate.promise.finally(() => held.delete(agent))
      }
    }
  }
  native.apply(ctx)
  plugin.apply(ctx)
  const client = new AbortController()
  const agent = {
    status: 'idle',
    session: {
      append(type, data) {
        events.push({ type, ...data })
      }
    }
  }
  const other = { status: 'idle', session: { append() {} } }
  const lookup = {
    key: 'agent',
    parameter: 'agent',
    wire: 'agentId',
    resolve: id => ({ abc: agent, other })[id]
  }
  const host = new cordis.Context()
  host.provide('asyncCompact', ctx.asyncCompact)
  host.provide('typert', {
    local: new MapWithHistory(),
    lookups: { definitions: () => [lookup], get: () => lookup }
  })
  const gateway = Object.create(TypertGatewayService.prototype)
  Object.defineProperty(gateway, 'ctx', { value: host })
  const submit = (agentId = 'abc', signal = client.signal) =>
    gateway.invoke({
      namespace: 'asyncCompact',
      method: 'submit',
      args: { agentId },
      signal,
      peer: { principal: { kind: 'owner' }, signal: client.signal }
    })
  return {
    submit,
    service: ctx.asyncCompact,
    commands,
    client,
    calls,
    events,
    agent,
    defs,
    warnings,
    close: async () => {
      for (const f of cleanup.reverse()) await f()
    }
  }
}
class MapWithHistory extends Map {
  hasSeen() {
    return false
  }
}

test('提交拒绝返回业务回执，桥接故障原样抛出', async t => {
  const a = setup()
  t.after(a.close)
  assert.deepEqual(a.service.submit(a.agent, AbortSignal.abort()), {
    kind: 'error',
    text: '未提交后台压缩。'
  })
  assert.equal(a.service.host.active, 0)
  const bridgeFailure = new Error('bridge failure')
  a.service.host.submit = () => {
    throw bridgeFailure
  }
  assert.throws(
    () => a.service.submit(a.agent, a.client.signal),
    error => error === bridgeFailure
  )
})

test('命令明确返回的错误保留原文，缺失结果和异常使用兜底提示', async () => {
  const fallback = '压缩异常，请查看原生命令记录。'
  for (const [execute, expected] of [
    [async () => ({ result: { kind: 'success', text: '已完成' } }), []],
    [
      async () => ({ result: { kind: 'error', text: 'AbortError: 引擎忙' } }),
      ['AbortError: 引擎忙']
    ],
    [async () => ({ result: { kind: 'error', text: '' } }), [fallback]],
    [async () => undefined, [fallback]],
    [async () => Promise.reject(new Error('AbortError: 引擎忙')), [fallback]]
  ]) {
    const a = setup()
    a.commands.execute = execute
    try {
      assert.deepEqual(await a.submit(), {
        kind: 'success',
        text: '已开始后台压缩，结果将在会话中显示。'
      })
      const deadline = performance.now() + 2000
      while (a.service.host.active && performance.now() < deadline) await tick()
      assert.equal(a.service.host.active, 0)
      assert.deepEqual(a.warnings, expected)
    } finally {
      await a.close()
    }
  }
})

test('duplicate gets a native record; first job survives contention and disconnect', async () => {
  const a = setup()
  assert.equal((await a.submit()).kind, 'success')
  assert.equal((await a.submit()).kind, 'success')
  await tick()
  assert.equal(a.calls.length, 1)
  a.client.abort()
  const job = a.calls[0]
  assert.equal(job.signal.aborted, false)
  assert.equal(job.agent, a.agent)
  assert.equal(a.events.length, 3)
  assert.notEqual(a.events.at(-1).commandId, job.id)
  assert.match(a.events.at(-1).text, /active compaction/)
  job.resolve({ shadowedSeqs: [2], shadowedTokenCount: 50, summarySeq: 8 })
  await tick()
  assert.equal(a.events.at(-1).commandId, job.id)
  assert.equal(a.events.at(-1).sourceEventSeq, 8)
  await a.close()
})
test('no range releases slot, unload aborts running job', async () => {
  const a = setup()
  await a.submit()
  a.calls[0].resolve(null)
  await tick()
  assert.match(a.events.at(-1).text, /No compactable/)
  await a.submit()
  await a.close()
  assert(a.calls[1].signal.aborted)
})
test('busy matches synchronous command; missing native command fails submission', async () => {
  const a = setup()
  a.agent.status = 'running'
  const sync = await a.commands.execute(a.agent, '/compact', [], a.client.signal)
  assert.equal(sync.result.kind, 'error')
  assert.equal((await a.submit()).kind, 'success')
  await tick()
  assert.equal(a.events.length, 4)
  assert.equal(a.events[3].type, a.events[1].type)
  assert.equal(a.events[3].text, sync.result.text)
  a.agent.status = 'idle'
  a.defs.delete('compact')
  assert.equal((await a.submit()).kind, 'error')
  assert.equal(a.calls.length, 0)
  await a.close()
})
test('parallel sessions keep independent jobs', async () => {
  const a = setup()
  await a.submit()
  await a.submit('other')
  assert.equal(a.calls.length, 2)
  a.calls[0].resolve(null)
  await tick()
  assert.equal((await a.submit('other')).kind, 'success')
  assert.equal((await a.submit()).kind, 'success')
  assert.equal(a.calls.length, 3)
  await a.close()
  assert(a.calls[1].signal.aborted && a.calls[2].signal.aborted)
})
test('shutdown rejects new work and waits for native settlement after abort', async () => {
  const a = setup()
  const aborted = Promise.withResolvers()
  const done = Promise.withResolvers()
  a.commands.execute = (_, line, files, signal) => {
    assert.equal(line, '/compact')
    signal.addEventListener('abort', () => aborted.resolve(), { once: true })
    return done.promise
  }
  await a.submit()
  let closed = false
  const closing = a.close().then(() => {
    closed = true
  })
  await aborted.promise
  assert.equal((await a.submit()).kind, 'error')
  await tick()
  assert.equal(closed, false)
  assert.equal(a.service.host.active, 1)
  done.resolve({ result: { kind: 'success' } })
  await closing
  assert.deepEqual(a.warnings, [])
  assert.equal(a.service.host.active, 0)
})

test('native task tracker drains after success, failure, rejection and unload', async () => {
  const a = setup()
  const { host } = a.service
  const idle = async () => {
    const deadline = performance.now() + 2000
    while (host.active && performance.now() < deadline) await tick()
    assert.equal(host.active, 0)
  }
  assert.equal(a.service.submit(a.agent, AbortSignal.abort()).kind, 'error')
  assert.equal(a.calls.length, 0)
  await a.submit()
  assert.equal(host.active, 1)
  a.calls[0].resolve({ shadowedSeqs: [2], shadowedTokenCount: 50, summarySeq: 8 })
  await idle()
  assert.deepEqual(a.warnings, [])
  const execute = a.commands.execute
  a.commands.execute = () => {
    throw new Error('failed')
  }
  await a.submit()
  await idle()
  assert.match(a.warnings.at(-1), /压缩异常/)
  a.commands.execute = execute
  await a.submit()
  a.defs.delete('compact')
  assert.equal((await a.submit()).kind, 'error')
  assert.equal(host.active, 1)
  await a.close()
  assert.equal(host.active, 0)
  assert.match(a.warnings.at(-1), /插件停用/)
})

test('one instance draining does not stop another owner of the same image', async () => {
  const a = setup()
  const b = setup()
  await a.submit()
  await b.submit()
  await a.close()
  assert.equal(b.calls[0].signal.aborted, false)
  assert.equal(b.service.host.active, 1)
  assert.equal((await b.submit('other')).kind, 'success')
  await b.close()
  assert.ok(b.calls.every(c => c.signal.aborted))
})

test('Cordis disposal drains native work and reactivation creates a fresh host', async () => {
  const ctx = new cordis.Context()
  let aborts = 0
  ctx.provide('commands', {
    find: () => ({ definitionId: '@deepseek-ai/dsh-command-compact' }),
    execute: (_, line, files, signal) =>
      new Promise(resolve => {
        signal.addEventListener(
          'abort',
          () => {
            aborts++
            resolve({ result: { kind: 'success' } })
          },
          { once: true }
        )
      })
  })
  for (let i = 1; i <= 20; i++) {
    const fiber = await ctx.plugin(plugin)
    const service = ctx.get('asyncCompact')
    assert.equal(service.submit({}, new AbortController().signal).kind, 'success')
    assert.equal(service.host.active, 1)
    await fiber.dispose()
    assert.equal(ctx.get('asyncCompact'), undefined)
    assert.equal(service.host.active, 0)
    assert.equal(aborts, i)
  }
})

test('one sync row, native default, Chinese alias and disposal', async () => {
  const { resolveCommand } = req('@deepseek-ai/dsh-commands/builtin')
  const a = setup(),
    rows = new Map(),
    effects = [],
    notices = [],
    sources = []
  const add = row => {
    rows.set(row.name, row)
    return () => rows.delete(row.name)
  }
  const scope = {
    bail: (_, event, { guard }) =>
      event === 'slash/input-consume-token' && guard.token === '/同步压缩',
    get: () => ({ input: { for: () => ({ notify: (...args) => notices.push(args) }) } })
  }
  const session = { sessionId: 'abc' }
  const ctx = {
    sessions: { scope: () => scope, subagentAddress: () => undefined },
    get(key) {
      return this[key]
    },
    effect: fn => effects.push(fn()),
    commandUi: { decorate: add, register: add, t: key => key },
    inputTriggers: {
      registerSource(src) {
        sources.push(src)
        return () => sources.pop()
      }
    },
    locale: {
      register(_, dict) {
        this.dict = dict.zh
        return () => {}
      },
      bind() {
        return k => this.dict[k]
      }
    },
    connection: {
      rpc: {
        async call(path, method, { args }, signal) {
          assert.equal(path, '/api')
          assert.equal(method, 'asyncCompact/submit')
          return { ok: true, value: await a.submit(args.agentId, signal) }
        }
      }
    },
    remote: {
      commands: {
        async execute(id, line, files) {
          assert.equal(id, 'abc')
          return {
            ok: true,
            value: await a.commands.execute(a.agent, line, files, a.client.signal)
          }
        }
      }
    }
  }
  const icon = () => null
  const load = module => module.factory(() => ({ IconCompactOutlineRegular: icon })).apply(ctx)
  runInNewContext(await readFile(join(packageDir, 'client.js'), 'utf8'), {
    AbortController,
    window: { __ModuleLoader__: { load } }
  })
  assert.deepEqual([...a.defs.keys()], ['compact'])
  assert.deepEqual([...rows.keys()], ['compact', 'compact-sync'])
  assert.equal(rows.get('compact-sync').label(), '同步压缩')
  assert.equal(rows.get('compact-sync').description(), '同步压缩以上对话内容')
  assert.equal(ctx.commandUi.t('description.compact'), '异步压缩以上对话内容')
  assert.equal(ctx.commandUi.t('description.export'), 'description.export')
  assert.equal(rows.get('compact-sync').icon, icon)
  assert.equal((await sources[0].candidates()).length, 0)
  const catalog = [...a.defs.values()].map(d => d.definition)
  for (const token of ['压缩', 'compact', '同步压缩', 'compact-sync']) {
    const count = a.calls.length
    const row = rows.get(resolveCommand(token, catalog)?.name ?? token)
    if (row) row.ui.run(session)
    else assert.equal(await sources[0].matchEnter(session, `/${token}`, a.client.signal), 'handled')
    await tick()
    assert.equal(a.calls.length, count + 1)
    assert.equal(a.calls.at(-1).signal === a.client.signal, count >= 2)
    a.calls.at(-1).resolve(null)
    await tick()
  }
  rows.get('compact').ui.run(session)
  await tick()
  rows.get('compact').ui.run(session)
  await tick()
  assert.match(a.events.at(-1).text, /active compaction/)
  assert.deepEqual(notices, [])
  for (const dispose of effects.reverse()) dispose()
  assert.equal(ctx.commandUi.t('description.compact'), 'description.compact')
  assert.equal(rows.size + sources.length, 0)
  assert.equal(resolveCommand('压缩', catalog).name, 'compact')
  await a.close()
})
