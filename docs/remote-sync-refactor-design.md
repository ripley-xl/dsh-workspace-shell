# 远端同步与 Host 管理重构：实施记录

日期：2026-11-18。对应 2026-11-18 的现状梳理与重构方案（方案正文见当次会话交付）。本文只记录已实施的部分、验证方式和剩余阶段。

## 已实施

### 插件与配置同步

| 问题 | 修复 | 位置 |
| --- | --- | --- |
| 远端 manifest 的 `^x.y.z` 规格让版本比较抛错，被当成「远端更新」静默跳过升级 | 两端规格先归一化（剥 `^~v`）再比较；解析不了的规格记为 `unknown-spec` 跳过 | `packages/manager/src/host/remote-hosts.js` `planDiscoveredSync` |
| desktop 依赖表里的 `file:`/`link:`/绝对路径 spec 被拼成 `name@file:/...` 推给远端安装 | `MACHINE_LOCAL_SPEC` 命中即跳过，记为 `local-source` | 同上 |
| 配置追加的回滚在远端 patch 文件原本不存在时失效（`cp` 备份静默失败，坏文件留在原地） | `appendRemotePatch` 改为显式状态机：先 `test -f` 记录原文件是否存在；备份用 `cp` 且检查退出码，失败即中止；回滚 = `mv` 备份回位或 `rm` 新文件，动作检查退出码并把 `restored` 写进结果 | `packages/manager/src/host/remote-config.js` |
| 校验通过但条目循环 3 轮耗尽后，返回的 `appended` 与文件实际内容不一致 | `kept` 每轮严格递减，循环收敛即返回；安全上限命中时整体回滚，结果不声称任何追加 | 同上 |
| `mv` 落盘之后、`--dump-config` 之前发生异常（断连/中止）不会回滚 | 异常路径统一收尾：已落盘则先回滚再抛错；回滚不带调用方 signal | 同上 |
| 偏好文件每次同步都无条件重写，无变化也计入 `changed` 触发宿主重启 | 远端内容一致时记入 `unchanged`，不重写、不备份；`changed` 只统计真实写入 | `packages/manager/src/host/remote-state.js` `applyPreferenceSync`、`service.js` `syncDiscoveredOnce` |

### Host 行操作

| 问题 | 修复 | 位置 |
| --- | --- | --- |
| 重启按 argv 原样重放，`--port 0` 的宿主每次重启换端口，页签和转发全部失效 | 新增 `pinnedArgv`：`--port 0` 或缺失 `--port` 时替换为卡片端口；显式端口不动；`restartDiscoveredCard` 传入卡片端口 | `packages/manager/src/host/remote-hosts.js`、`service.js` |
| 同步后的重启失败被吞（`.catch(() => null)`），UI 照念「宿主已重启」 | 结果带 `restartFailed` 与 `restartError`；UI 提示 `discoveredSyncRestartFailed` | `service.js`、`packages/manager/src/client/ssh-launcher.js` |
| 多步远端操作绑定在 HTTP 请求上，面板关闭即半途而废 | 新增 `OperationGuard`：每 host 一个操作槽，操作持有自己的 signal，四个入口（sync/restart/stop/cleanup）不再透传 `request.signal`；`close()` 时统一中止 | `packages/manager/src/host/operations.js`、`service.js`、`index.js` 路由 |
| 双窗口可并发两个 sync，备份与 `mv` 交错 | 槽位被占时第二个请求得到 `HOST_BUSY`（409），带进行中的操作类型 | `operations.js`、`publicConnection.operation` 字段 |
| 空闲断开在同步中途掐断通道（60 秒定时器不看运行中的操作） | `scheduleIdleDisconnect` 检查操作槽；操作结束后由 `runOperation` 统一补挂 | `service.js` |
| UI 判断 `connection.connected`，但归一化层根本不产出该字段，导致 1.5 秒无限轮询 | `normalizeConnection` 保留 `connected`；全部连接就绪后轮询停止 | `ssh-launcher.js` |

### 清理与文档

- 删除无人调用的 `scheduleReconnect`、`connect` 的 `reconnectInstanceId` 参数、`maxReconnectAttempts` 选项（`reconnectDelay` 改由 guest 重连真正使用）。
- 删除 `HostSession` 的 `installed/artifact/target/transportMode` 字段与 `runtime()` 的对应拷贝；删除 `guestProfileHost` 里指向不存在字段 `runtime.session` 的死引用（启动 cwd 明确为 `/tmp`）。
- SSE（`/api/ssh-remote/events`）新增 `operation` 事件（start/done/failed）。
- README 第 21 行改为与实现一致：同步源是 desktop profile；校验发生在落盘之后；回滚语义（原文件不存在则删除新文件）；重启钉住卡片端口。

## 验证

- 全量具名测试：`node scripts/test.mjs`（1103 项，1100 通过、3 项 VM 门控跳过）。
- 本轮新增回归测试：规格归一化与本地 spec 过滤、钉端口、回滚三种路径（拒绝/不存在/异常）、条目收敛、相同偏好不重写、操作互斥、调用方 signal 不中断、空闲断开抑制、UI 轮询停机、重启失败文案（`remote-hosts.test.mjs`、`remote-config.test.mjs`、`remote-discovery.test.mjs`、`remote-state.test.mjs`、`shell-ssh-launcher.test.mjs`）。
- 构建产物：`node scripts/build-manager-client.mjs --check`、`node scripts/build-shell-client.mjs --check` 通过。

真机验收项（需要远端机器，尚未执行）：

1. 远端 manifest 为 `^` 规格、本地更新 → 「同步并更新」升级真实生效。
2. 全新远端 profile 首次同步，本地塞一个宿主拒绝的条目 → 回滚后 profile 仍可启动。
3. 同步中途关闭 Web GUI → 远端无半途状态，操作在服务端跑完。
4. 重启本管理器启动的宿主（`--port 0`）→ 端口不变、页签不失效。
5. 面板挂机数分钟 → SSH 无持续 exec 风暴。

## 剩余阶段（未实施）

1. **真机验收后半部分**：五项清单里与真实远端 dsh 宿主相关的条目（升级真实生效、新 profile 首次同步回滚、面板关闭后远端无半途状态、`--port 0` 宿主重启不换端口、挂机无 exec 风暴）需要一台装了 `node` + `dsh` 的远端机器执行；传输层部分已用 Lima VM 套件覆盖（见下）。
2. **SSE 驱动的列表刷新**：操作完成目前由 UI 的 `await loadDetail` 刷新；`operation` 事件已在 SSE 上广播，订阅它做主动推送是后续增强。

## 模块拆分（2026-11-18 第二轮追加）

`remote-hosts.js` 已按职责拆开，原文件保留为 re-export 门面（`service.js`、`guest-hosts.js` 与全部测试的导入不变）：

| 文件 | 职责 |
| --- | --- |
| `packages/manager/src/host/cards.js` | 卡片读取、校验、投影、转发 URL 改写 |
| `packages/manager/src/host/process.js` | pid 存活、终止、detached 重放（钉端口）、重启等待 |
| `packages/manager/src/host/sync-plan.js` | 插件清单差异（`planDiscoveredSync`）、远端 manifest 读取、远端插件安装 |
| `packages/manager/src/host/shell.js` | `shellQuote`、`searchPathPrefix`、`interpreterBinDirectory`、`resolveRemoteHome`——远端 shell 文本的唯一出口 |

`remote-config.js` 与 `remote-state.js` 的私有引用与 `$HOME` 解析已改为使用 `shell.js`；`guest-hosts.js` 里从未被调用的 `shellQuote` 副本已删除。`ssh/exec.js` 的 `shellQuote` 保留：它是传输层（带自己的参数校验契约），与域层的这份语义不同。

## 传输层与 UI（2026-11-18 第三轮追加）

- **传输状态单源**：`runtime(hostId)` 的 `channel`/`controller` 改为读取所属 `HostSession` 的活引用 getter，删除了每次调用时的手工拷贝——两个容器不再各存一份传输状态。`publicConnection` 只读 session 的 channel。
- **phase 词汇**：guest 连接从 `installing`（UI 显示「安装远端 DSH」）改为 `connecting`（「正在连接」），服务端 `ACTIVE_PHASES`/`PHASE_PRIORITY` 与客户端词汇表同步；`installing` 等旧词条保留仅作兼容。
- **UI 拆分**：`ssh-launcher.js`（1950 行）拆为 `launcher/messages.js`（216 行，双语文案与错误/通知键表）、`launcher/normalize.js`（339 行，纯数据归一）、`launcher/components.js`（186 行，展示原语工厂 `createComponents` 与 `buildCss`）与主文件（约 1210 行）。`scripts/build-manager-client.mjs` 支持 fragment 按依赖序拼接并抹掉组内单行 import；守卫测试改为断言「只允许组内 fragment import」。
- **per-row busy**：全局单字符串 `busy` 改为作用域集合（`sync:<connectionId>` 等），按钮按所属连接禁用——一个连接的长时间同步不再冻结其它连接的行；新增测试覆盖（Alpha 同步中 Beta 的开关与菜单可用）。
- **行内进度**：行上的「重启 / 同步并更新」按钮在操作进行中显示「正在重启… / 正在同步…」并带 `aria-busy`，不再出现点了确认后无任何反馈的窗口。
- **验证**：`node scripts/test.mjs` 1105 项（1102 通过、3 项 VM 门控跳过）；Lima VM 真机套件 `DSH_SSH_REMOTE_P0_VM=1 node --test test/p0/transport/*.test.mjs`（49 项）与 `DSH_SSH_REMOTE_P2_VM=1 node --test test/p2/transport/*.test.mjs`（39 项，含真实认证回调与 ProxyJump）全部通过；`build-manager-client --check` 与 `build-shell-client --check` 通过。
