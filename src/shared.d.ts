// 由 tsc 在编译时内联, 避免浏览器普通脚本产生运行时模块依赖
export declare const enum Shared {
  // 包名须与 package.json 和 Cordis 补丁中的包引用一致
  PluginName = 'dsh-async-compact',
  // Cordis 服务键与 Typert 路由前缀可以不同
  ServiceKey = 'asyncCompact',
  RpcNamespace = 'asyncCompact',
  RpcMethod = 'submit',
  // dsh 原生命令名 (不含命令行开头的斜杠)
  Command = 'compact'
}
