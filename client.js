window.__ModuleLoader__.load({
  id: 'dsh-async-compact',
  factory(require) {
    const { IconCompactOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives/client')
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
      apply(ctx) {
        const ns = 'dsh-async-compact'
        ctx.effect(
          () =>
            ctx.locale.register(ns, {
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
            }),
          ns
        )
        const t = ctx.locale.bind(ns)
        // RC1 decorate() controls invocation only. Scope the override to the
        // command menu translator; leave global locale dictionaries untouched.
        ctx.effect(() => {
          const menu = ctx.commandUi
          const original = menu.t
          if (
            typeof original !== 'function' ||
            !Object.getOwnPropertyDescriptor(menu, 't')?.writable
          )
            return () => {}
          let active = true
          const translate = (key, ...args) =>
            active && key === 'description.compact' ? t('async') : original(key, ...args)
          menu.t = translate
          return () => {
            active = false
            if (menu.t === translate) menu.t = original
          }
        }, `${ns}:description`)
        const sessions = ctx.get('sessions')
        const available = session => sessions.subagentAddress(session.sessionId) === undefined
        function notify(id, kind, text) {
          const scope = sessions.scope(id)
          scope?.get('conversation')?.input.for(scope).notify(kind, text)
        }
        async function submit(id, sync) {
          try {
            if (sync) {
              // Direct Host execution bypasses the Web decoration.
              const reply = await ctx.remote.commands.execute(id, '/compact', [])
              if (reply.ok && reply.value) return
            } else {
              const reply = await ctx
                .get('connection')
                .rpc.call(
                  '/api',
                  'asyncCompact/submit',
                  { args: { agentId: id } },
                  new AbortController().signal
                )
              if (reply.ok && reply.value) {
                if (reply.value.kind !== 'success') notify(id, 'error', reply.value.text)
                return
              }
            }
          } catch {
            /* Never retry an ambiguous submission. */
          }
          notify(id, 'error', t('failed'))
        }
        const action = sync => ({
          kind: 'action',
          run: ({ sessionId }) => {
            void submit(sessionId, sync)
          }
        })
        ctx.effect(
          () => ctx.commandUi.decorate({ name: 'compact', available, ui: action(false) }),
          `${ns}:default`
        )
        ctx.effect(
          () =>
            ctx.commandUi.register({
              name: 'compact-sync',
              label: () => t('label'),
              description: () => t('sync'),
              icon: IconCompactOutlineRegular,
              available,
              ui: action(true)
            }),
          `${ns}:sync`
        )
        // Custom labels are searchable but not executable aliases in RC1.
        ctx.effect(
          () =>
            ctx.inputTriggers.registerSource({
              trigger: '/',
              name: ns,
              showGroupTitle: false,
              candidates: async () => [],
              onPick: () => undefined,
              async matchEnter(session, line, signal) {
                if (line !== '/同步压缩' || !available(session)) return
                signal.throwIfAborted()
                const scope = sessions.scope(session.sessionId)
                if (
                  scope?.bail(scope, 'slash/input-consume-token', {
                    guard: { kind: 'bare-token', token: line }
                  }) === true
                ) {
                  void submit(session.sessionId, true)
                }
                return 'handled'
              }
            }),
          `${ns}:alias`
        )
      }
    }
  }
})
