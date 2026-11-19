# Changelog

## dsh-workspace-shell 0.5.79 · dsh-workspace-guest 0.6.4 · @local/dsh-ssh-remote 0.4.28（2026-11-19）

- **/api 路由改为 job 化，修复 DSH Desktop 应用内更新被长请求阻塞。** DSH Desktop 点「安装更新」时要求 Host 先排空在途 /api 请求，预算硬编码 10 秒；本插件此前注册的多条路由会挂住数秒到一分钟，排空必然超时，报「desktop update: task inspection timed out」。现在所有长路由立即返回 `202 + { ok: true, job: { id } }`，真正的等待在 Host 后台继续，客户端每 150 ms 短轮询 `job/get` 取结果，调用方取消时通过 `job/cancel` 终止后台任务，不再留下悬挂作业。
- 涉及路由：
  - `/api/workspace-session-hosts/{command,attach,status,views}`（跨窗口等待最长 65 s）；
  - `/api/workspace-shell/{web/open,tui/open,runtime/stop,hosts/upgrade,runtime/close-owner}`（子进程启动/退出最长 30 s+）；
  - `/api/ssh-remote/{connect,stop,web/list,web/open,web/attach,web/stop,web/discovered,web/discovered/attach,web/discovered/stop,web/discovered/restart,web/discovered/sync,cleanup-runtime}`（SSH 通道等待）。
- `view/update`、`view/ack`、`view/remove`、`turn-end`、`catalog`、`terminal/*`、`tab-order/*`、`tab-appearance/*`、`ports` 等快路由保持直答，行为不变。
- 上述包的全部 POST 路由 `requestBody` 由 `'streaming'` 改为 `'buffered'`；guest 包里 Desktop 排空范围之外的 `/api/workspace-host/restart` 维持原状。
- 新增 `test/p2/service/api-route-durations.test.mjs`：在慢依赖（永不返回的通道/服务、不回包的 peer socket）下对每个注册路由断言 `fetch()` 在 300 ms 内返回，job 路由断言 202 + id，并断言 `job/get` 能取回最终结果与结构化错误码。

### 升级方式

在 DSH Desktop 里卸载并重装 `dsh-workspace-shell`（会带入新版 `dsh-workspace-guest` 与 `@local/dsh-ssh-remote`），或：

```sh
cd ~/.dsh/plugins/dsh-workspace-shell && git pull && pnpm install && dsh plugin --profile desktop add dsh-workspace-shell@0.5.79
```

装好后确认「SSH Remote」面板正常、工作区标签可开可关，再试一次「安装更新」。
