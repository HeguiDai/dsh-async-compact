import { CompactJob } from './pkg/async_compact.js'

export const name = 'dsh-async-compact'
export const inject = ['commands']

// Plain JS equivalent of Typert's v1 @Remote marker. The gateway resolves
// agentId into agent and supplies signal; neither comes from the draft.
class CompactService {
  constructor(start) {
    this.start = start
    this.typertRemote = { service: this, serviceKey: 'asyncCompact', namespace: 'asyncCompact' }
  }
  submit(agent, signal) {
    return this.start(agent, signal)
  }
}
Object.defineProperty(CompactService.prototype, '@deepseek-ai/dsh-typert-protocol/remote-methods', {
  value: { version: 1, methods: [{ method: 'submit', invocation: { kind: 'direct' } }] }
})

export function apply(ctx) {
  const active = new Set()
  let closing = false

  function stop(job, reason) {
    if (job.machine.stop(reason)) job.controller.abort()
  }

  async function execute(job, agent, line) {
    let run
    try {
      run = await ctx.commands.execute(agent, line, [], job.controller.signal)
    } catch {
      /* Rust distinguishes cancellation, timeout and native errors. */
    }
    const warning = job.machine.finish(run?.result, performance.now())
    if (warning !== undefined) ctx.logger.warn(warning)
  }

  function start(agent, signal) {
    const definition = ctx.commands.find(agent, CompactJob.command())
    const job = { controller: new AbortController(), machine: new CompactJob() }
    try {
      const { launch, reply } = job.machine.start(
        closing,
        signal.aborted,
        definition?.definitionId,
        performance.now()
      )
      if (launch) {
        job.timer = setTimeout(() => stop(job, 'Timeout'), launch.timeout)
        job.timer.unref?.()
        active.add(job)
        // Reserve native maintenance immediately, independently of the HTTP signal.
        job.done = execute(job, agent, launch.line)
          .catch(error => ctx.logger.warn(error))
          .finally(() => release(job))
      }
      return reply
    } finally {
      if (!job.done) release(job)
    }
  }

  function release(job) {
    clearTimeout(job.timer)
    active.delete(job)
    job.machine.free()
  }

  ctx.effect(function* () {
    yield async () => {
      closing = true
      const jobs = [...active]
      for (const job of jobs) stop(job, 'Unload')
      await Promise.allSettled(jobs.map(job => job.done))
    }
  }, name)
  ctx.provide('asyncCompact', new CompactService(start))
}
