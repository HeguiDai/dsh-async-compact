/**
 * 仅替换原生压缩执行时的动作, UI要素完全保留
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { DshWindow } from '@deepseek-ai/dsh-client-modules/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-commands/client'

import { Shared } from './shared.js'

// __ModuleLoader__ 是 dsh 注入的全局加载器, load 是它的注册方法.
// 插件加载时加载器已就绪, 故使用非空断言 `!`
//
// 行首分号用于避免被当作前一条语句的延续.
;(window as DshWindow).__ModuleLoader__!.load({
  id: Shared.PluginName,
  // factory 返回插件定义, 不在这里注册命令装饰.
  factory() {
    // Cordis 按属性名读取 inject 和 apply, 不可重命名.
    // inject 声明插件依赖的服务.
    // 服务就绪后, Cordis 调用 apply(ctx) 注册命令装饰.
    return { inject: ['commandUi', 'connection', 'sessions'], apply }

    function apply(ctx: Context) {
      // effect 托管返回的清理函数, 在停用或热重载时撤销装饰
      ctx.effect(
        // decorate 只改变已有 Host 命令在菜单选择或无参数回车时的动作
        () =>
          ctx.commandUi.decorate({
            name: Shared.Command,
            // 只在非子 Agent 会话中启用
            available: ({ sessionId }) => ctx.sessions.subagentAddress(sessionId) === undefined,
            ui: {
              // ActionSpec: 直接执行, 不弹出选项
              kind: 'action',
              // run 收到的是会话信息而非 Host Agent, 发起提交后立即返回
              run: ({ sessionId }) => void submit(sessionId)
            }
          }),
        `${Shared.PluginName}:${Shared.Command}`
      )

      // 提交失败只记日志, 不提示也不重试
      async function submit(sessionId: SessionId) {
        // args 和 agentId 是 Typert 传输字段, 不可重命名.
        // 网关根据 args.agentId 查找 Host 的 agent 实例
        const payload = { args: { agentId: sessionId } }
        // connection 是客户端连接服务, rpc 是它提供的请求接口
        const { rpc } = ctx.get('connection') as ConnectionHandle

        try {
          const reply = await rpc.call(
            '/api', // '/api' 是 dsh 的逻辑通道
            // 路径由 Host 的命名空间和远程方法名组成.
            `${Shared.RpcNamespace}/${Shared.RpcMethod}`,
            payload
          )

          if (!reply.ok) ctx.logger.warn(reply.error)
        } catch (error) {
          ctx.logger.warn(error)
        }
      }
    }
  }
})
