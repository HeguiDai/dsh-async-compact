import native from './native/index.cjs'

export const name = 'dsh-async-compact'
export const inject = ['commands']

export function apply(ctx) {
  const service = new CompactService(ctx, new native.CompactHost())
  // 将清理函数交给 Cordis，插件停用时由 Rust 取消并回收后台任务。
  ctx.effect(function* () {
    yield () => service.host.shutdown()
  }, name)
  ctx.provide('asyncCompact', service)
}

class CompactService {
  constructor(ctx, host) {
    this.ctx = ctx
    this.host = host
    // Typert 用这份描述将客户端的 asyncCompact/submit 路由到当前服务。
    this.typertRemote = { service: this, serviceKey: 'asyncCompact', namespace: 'asyncCompact' }
  }

  // Typert v1 按参数名解析会话和请求取消信号，不要重命名 agent 和 signal。
  submit(agent, signal) {
    const { ctx, host } = this
    // Rust 校验命令定义标识，避免误调用其他插件替换后的同名命令。
    const definition = ctx.commands.find(agent, host.command)
    // 提交时只检查请求是否已取消。提交后即使网页断开，压缩也应继续，
    // 因此用独立信号让 Rust 在超时或插件停用时取消原生命令。
    const controller = new AbortController()
    const execute = async line => {
      const reply = await ctx.commands.execute(agent, line, [], controller.signal)
      // 成功不返回值，业务失败返回原文。没有明确结果时拒绝 Promise，
      // 由 Rust 根据超时或停用原因决定提示，不解析异常文本。
      const result = reply?.result
      if (result?.kind === 'success') return
      if (typeof result?.text === 'string' && result.text) return result.text
      throw new Error('原生命令未返回有效结果')
    }
    const cancel = () => controller.abort()
    const warn = (error, text) => ctx.logger.warn(error ?? text)

    try {
      host.submit(signal.aborted, definition?.definitionId, execute, cancel, warn)
    } catch (submissionError) {
      // 仅将提交校验拒绝转换为业务回执，意外的桥接故障交给网关处理。
      if (submissionError?.code !== 'Cancelled') throw submissionError
      return { kind: 'error', text: submissionError.message }
    }
    return { kind: 'success', text: '已开始后台压缩，结果将在会话中显示。' }
  }
}

// 手动声明 Typert v1 远程方法元数据，只向客户端开放 submit。
Object.defineProperty(CompactService.prototype, '@deepseek-ai/dsh-typert-protocol/remote-methods', {
  value: { version: 1, methods: [{ method: 'submit', invocation: { kind: 'direct' } }] }
})
