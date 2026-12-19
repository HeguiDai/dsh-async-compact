/**
 * 把 `等待压缩完成` 改成 `只等待命令提交`, 避免请求超时
 *
 * 大致逻辑:
 * Web
 * -> asyncCompact/submit
 * -> 本进程的 commands.execute
 * -> 当前会话的 /compact
 *
 * 本插件只负责提前返回请求, 除此之外均由 dsh 自己负责
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-commands'

import { Shared } from './shared.js'

/**
 * Cordis 读取的是模块对外导出的 name, inject 和 apply:
 * - name: 插件名
 * - inject: 声明运行时依赖
 * - apply: Cordis 在依赖就绪后调用 apply 函数
 */
export const name = Shared.PluginName
export const inject = ['commands']
export function apply(ctx: Context) {
  // provide 将实例注册到 asyncCompact 服务键,
  // 插件停用时 Cordis 会撤销该注册
  ctx.provide(Shared.ServiceKey, new CompactService(ctx))
}

class CompactService {
  /**
   * typertRemote 及其字段名由 Typert 规定, 不可重命名:
   * - service: 提供远程方法的实例, 即当前对象
   * - serviceKey: Cordis 服务键, 须与 ctx.provide 的第一个参数一致
   * - namespace: 线上路由前缀, 与方法名一起组成客户端调用的 asyncCompact/submit
   */
  readonly typertRemote = {
    service: this,
    serviceKey: Shared.ServiceKey,
    namespace: Shared.RpcNamespace
  }

  constructor(private readonly ctx: Context) {}

  /**
   * Typert 按运行时形参名绑定 agent 和 signal, 不可重命名.
   *
   * @param agent 网关根据客户端 args.agentId 解析出的 Host Agent
   * @param signal 本次 RPC 的取消信号, 只用于判断提交前请求是否已经取消
   * @returns 网关以成功回执结束本次调用, 不等待命令的 Promise
   */
  [Shared.RpcMethod](agent: Agent, signal: AbortSignal): void {
    // 已取消的请求不应再启动可能产生费用的操作, 此处抛错由网关处理
    signal.throwIfAborted()

    // execute 在 Host 内部调用命令服务.
    // '/compact' 是完整命令行, [] 是空附件列表, 最后一个参数必须独立于 RPC:
    // 网页断开不应取消已提交的压缩, 因此不传上面的 signal.
    //
    // void 表示有意不等待, 正常返回的业务结果交给 dsh.
    // catch 只记录异步异常, 避免无人接收的 Promise 拒绝.
    void this.ctx.commands
      .execute(agent, `/${Shared.Command}`, [], new AbortController().signal)
      .catch(error => this.ctx.logger.warn(error))
  }
}

// 下方完整的 remote-methods 属性键, 及 version, methods, method,
// invocation, kind 字段均由 Typert 规定, 不可重命名.
// typertRemote 说明 "哪个服务", 这里说明 "哪些方法可被远程调用"
// version 是清单格式版本; direct 表示直接调用实例方法, 不表示等待压缩结束.
Object.defineProperty(CompactService.prototype, '@deepseek-ai/dsh-typert-protocol/remote-methods', {
  value: { version: 1, methods: [{ method: Shared.RpcMethod, invocation: { kind: 'direct' } }] }
})
