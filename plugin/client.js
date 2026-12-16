window.__ModuleLoader__.load({
  id: 'dsh-async-compact',
  factory(require) {
    const { IconCompactOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const namespace = 'dsh-async-compact'

    function apply(ctx) {
      const t = registerLocales(ctx)
      const sessions = ctx.get('sessions')
      const available = session => sessions.subagentAddress(session.sessionId) === undefined

      overrideCompactDescription(ctx, t)
      registerAsyncCompact(ctx, available, t)
      registerSyncCompact(ctx, available, t)
      registerSyncCompactAlias(ctx, available, t)
    }

    function registerLocales(ctx) {
      const messages = {
        zh: {
          label: '同步压缩',
          async: '异步压缩以上对话内容',
          sync: '同步压缩以上对话内容',
          failed: '未收到确认，请先检查会话记录再重试。'
        },
        en: {
          label: 'Compact synchronously',
          async: 'Compact the conversation above asynchronously',
          sync: 'Compact the conversation above synchronously',
          failed: 'No confirmation. Check session history before retrying.'
        }
      }
      ctx.effect(() => ctx.locale.register(namespace, messages), namespace)
      return ctx.locale.bind(namespace)
    }

    function overrideCompactDescription(ctx, t) {
      // RC1 的 decorate 只能改变执行行为，因此只替换菜单翻译函数，不修改全局词典。
      ctx.effect(() => {
        const menu = ctx.commandUi
        const original = menu.t
        if (typeof original !== 'function' || !Object.getOwnPropertyDescriptor(menu, 't')?.writable)
          return () => {}

        let active = true
        function translate(key, ...args) {
          return active && key === 'description.compact' ? t('async') : original(key, ...args)
        }
        menu.t = translate
        return () => {
          // 其他插件可能已包装本函数。此时只停用本层，不覆盖后续插件的修改。
          active = false
          if (menu.t === translate) menu.t = original
        }
      }, `${namespace}:description`)
    }

    function notifyError(ctx, sessionId, text) {
      const scope = ctx.get('sessions').scope(sessionId)
      scope?.get('conversation')?.input.for(scope).notify('error', text)
    }

    async function submitAsyncCompact(ctx, sessionId) {
      const reply = await ctx
        .get('connection')
        .rpc.call(
          '/api',
          'asyncCompact/submit',
          { args: { agentId: sessionId } },
          new AbortController().signal
        )
      if (!reply.ok || !reply.value) return false
      if (reply.value.kind !== 'success') notifyError(ctx, sessionId, reply.value.text)
      return true
    }

    async function executeSyncCompact(ctx, sessionId) {
      // 直接调用原生命令，绕过网页端对 /compact 的异步替换。
      const reply = await ctx.remote.commands.execute(sessionId, '/compact', [])
      return reply.ok && Boolean(reply.value)
    }

    async function runCompact(ctx, sessionId, t, execute) {
      try {
        if (await execute(ctx, sessionId)) return
      } catch {
        // 连接中断时服务端可能已经接收请求，不能自动重试。
      }
      notifyError(ctx, sessionId, t('failed'))
    }

    function registerAsyncCompact(ctx, available, t) {
      const ui = {
        kind: 'action',
        run({ sessionId }) {
          void runCompact(ctx, sessionId, t, submitAsyncCompact)
        }
      }
      ctx.effect(
        () => ctx.commandUi.decorate({ name: 'compact', available, ui }),
        `${namespace}:default`
      )
    }

    function registerSyncCompact(ctx, available, t) {
      const command = {
        name: 'compact-sync',
        label: () => t('label'),
        description: () => t('sync'),
        icon: IconCompactOutlineRegular,
        available,
        ui: {
          kind: 'action',
          run({ sessionId }) {
            void runCompact(ctx, sessionId, t, executeSyncCompact)
          }
        }
      }
      ctx.effect(() => ctx.commandUi.register(command), `${namespace}:sync`)
    }

    function registerSyncCompactAlias(ctx, available, t) {
      // RC1 的自定义标签只能用于搜索，直接输入中文命令需要单独处理回车。
      const source = {
        trigger: '/',
        name: namespace,
        showGroupTitle: false,
        candidates: async () => [],
        onPick: () => undefined,
        async matchEnter(session, line, signal) {
          if (line !== '/同步压缩' || !available(session)) return
          signal.throwIfAborted()
          const scope = ctx.get('sessions').scope(session.sessionId)
          // 只有输入框仍是这条完整命令且成功消费时才执行，避免重复提交。
          const consumed = scope?.bail(scope, 'slash/input-consume-token', {
            guard: { kind: 'bare-token', token: line }
          })
          if (consumed === true) void runCompact(ctx, session.sessionId, t, executeSyncCompact)
          return 'handled'
        }
      }
      ctx.effect(() => ctx.inputTriggers.registerSource(source), `${namespace}:alias`)
    }

    return {
      inject: [
        'commandUi',
        'inputTriggers',
        'connection',
        'remote',
        'remote.commands',
        'sessions',
        'locale'
      ],
      apply
    }
  }
})
