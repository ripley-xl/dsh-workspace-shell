# DSH 0.3.0-rc.1 适配记录

## 结论

0.5.82 / 0.6.5 / 0.4.31 起只支持 DSH 0.3.0-rc.1（`engines.dsh: ^0.3.0-rc.1`）。三处硬性变化必须改，其余是探测与测试跟随：

| 面 | 0.2.x | 0.3.0-rc.1 | 处理 |
| --- | --- | --- | --- |
| 版本门 | `<0.3.0-0` | 0.3.0 整条线 | `engines.dsh` 改为 `^0.3.0-rc.1` |
| 登录 URL | `ctx.connection.authenticatedUrl(base)` | 方法删除，令牌归认证插件 | 监听 `webserver/entry-url`，按本机 origin 捕获带凭据的入口 URL |
| 会话状态 | `ctx.uiSession.sessionStatus` 直接读 | 独立服务 `uiSession.sessionStatus`，未注入即抛错 | 注入 `['uiSession', 'uiSession.sessionStatus']` |
| 生成样式 | `style[data-plugin-css]`、`_<local>_<hash>` | `style[data-plugin][data-path]`、`<hash>_<local>` | 两套标记都识别 |
| Client 挂载时序 | 帧先渲染、插件后挂载 | 插件先挂载、帧后渲染 | 帧适配器首次探测失败后 10 秒内重试 |

## 登录 URL 为什么换成 entry-url

0.3.0 的进程启动令牌存在认证插件（Web Host 上是 Token）内部，`Connection` 只保留 RPC、fetch、Peer 与认证注册，`authenticatedUrl` 被删除。认证插件在 Web App 就绪时向 `webserver/entry-url` 追加：

```
{ label: 'dsh web', url: 'http://127.0.0.1:<port>/?token=<launch token>', open: true }
```

`packages/guest/src/host/authenticated-url.js` 在插件挂载时注册监听（此时 Web Server 可能还没挂载，所以 origin 用 getter 延迟解析），微任务里读同一个数组，因此 Token 的监听器排在我们后面也能读到。Host 卡片与跨 Host 接入都走同一个来源：

- 卡片：等一次公告（最多 5 秒，`announcedUrl`）后写 URL；没有公告的 Host（Desktop 用私有 cookie）退回纯 origin。
- 接入：`attachUrl` 每次调用时取当前 origin 的捕获值，Web Server 晚挂载也能接入。

验证：Guest Host 启动后 `workspace-hosts/<id>.json` 的 `url` 带 `token=`，`/api/workspace-session-hosts/status` 的 `host.canAttach` 为 `true`。

## 帧适配器为什么要重试

0.3.0 的 Client 插件在首帧渲染之前挂载。旧校验在 `document` 里找不到 `[data-shell-overlay]` 就返回 `false`，适配器发布一次 `unsupported` 后不再重试，于是整个页面停在原生框架上。现在校验失败时在 10 秒窗口内每 100 ms 调一次 `controller.setEnabled(true)`，帧出现后接管；源码里找不到 `data-shell-overlay` / `data-sidebar-collapsed` 的组件仍然直接判为不支持，不做无意义重试。

## 测试口径

- SlotCore 从 `@deepseek-ai/dsh-client-ui-slots/client` 的产物加载（包根在 0.3.0 是空的 Host 入口）。
- 新增 `test/p2/authenticated-url.test.mjs`：后注册的 Token 监听器、跨 origin 忽略、无凭据入口、延迟 origin、超时兜底。
- 新增通知桥降级测试：`uiSession.sessionStatus` 读取抛错时，桥仍然可用。
- `test/p2/session-host-boot.test.mjs` 的全局 CLI 锚点若早于 `engines.dsh` 范围会跳过并说明原因；真实 0.3.x 校验用 Desktop 自带 CLI（`runtime/cli/bin/dsh`）在临时 DSH_HOME 里起 Host 完成。
