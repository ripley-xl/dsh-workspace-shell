## dsh-workspace-shell 0.5.99 · dsh-workspace-guest 0.5.99（2026-12-19）

- **按 DSH 插件配置规则重构同步（设计见 `docs/dsh-config-sync-design.md`）。** 只同步能由插件 Config schema 解释的 `cordis.patch.yml` 配置项：从活动 Loader 的 `Config` schema / `dsh-settings.describe()` 读取字段语义，字段级投影。`role('secret')` 丢弃本地值并保留远端字段，`role('credential-ref')`（OpenCode Go 的 `apiKeyEnv`、`accounts[].apiKeyEnv`）作为普通配置同步，字符串绝对路径/`file:`/`link:` 视为机器本地值保留远端，未声明字段不进入同步；未变化条目保留远端原始文本。
- **移除整个偏好文件镜像与猜名启发式。** 删除 `PREFERENCE_ALLOWLIST`、`PREFERENCE_STATE_FIELDS`、`planPreferenceMirror`、`preferenceOwner`、`remote-state.js` 及自动/手动同步中的 `storages/*`、`.dsh-*.json` 扫描、上传、删除和字段猜测。Composer Plus 等把设置存放于私有存储的插件不再自动同步其设置；远端已有文件不删除、不覆盖。
- **自动与手动同步共用单一引擎。** 手动“同步并更新”改用 `readDesktopState → buildTargetProjection → applyRemoteProjection`，保留旧 UI 返回结构但不再使用 append-only patch 与独立偏好规划；远端状态读取脚本只返回 manifest、patch 文本、凭据引用名。手动同步会把拒绝记录回写到共享同步状态。
- **移除无 schema 条目的猜测与陈旧特判。** OpenCode Go 配置直接由真实 Config schema 驱动；没有 schema 的配置项标记 `unsupported-config-schema` 并保持远端原样。`autoIncompatible` 在目标版本匹配后清除；新增 `yaml` 依赖用于结构化解析。
- **测试与文档。** 新增 schema 投影（序列化 schemastery 图、嵌套对象/数组/dict、secret/credential-ref/机器本地/未声明字段）与策略/手动同步回归测试；全量具名测试通过。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.99.tgz
```

# Changelog

## dsh-workspace-shell 0.5.98 · dsh-workspace-guest 0.5.98（2026-12-19）

- **修复 OpenCode Go 配置未同步到远端。** `apiKeyEnv` 这类凭据引用字段（值为环境变量/凭据引用名）被旧的密钥关键词规则误判为秘密值，导致整个 `opencode-go` 配置条目被跳过，远端仍保留不含账号池的旧配置。现在引用字段随插件配置同步，真正的密钥字段仍按原规则排除；对应凭据继续由凭据镜像单独同步。
- **修复 Composer Plus 配置未同步到远端。** 该插件把多个用户开关分别存成 `storages/dsh-composer-plus/*.json`，其中 `board-progress`、`predict`、`resume`、`goal-check`、`board-switch`、`auto-backup` 等被“状态文件”命名启发式误排除。现在显式分类该插件的设置文件并同步；混合文件中的 `sessions`、`grants`、`version` 等机器本地状态字段保留远端的值，不会用本机会话状态覆盖远端；`active`、`idea-history`、`later`、`installed`、`session-branches` 等运行时状态仍不同步。
- **修复陈旧的不兼容记录。** 远端依赖已经与 Desktop 规格一致时，旧的 `autoIncompatible` 记录会被清除，不再长期影响插件状态展示。
- **日志脱敏精度修正。** 只对敏感字段名本身脱敏（如 `credentials`、`token`、`apiKey`），不再把 `credentialsSet`、`credentialError` 等统计/错误字段误涂黑，同时保持 `apiKeyEnv` 这类引用名可见以方便排查。
- **测试更新。** 覆盖凭据引用配置同步、Composer Plus 设置同步与状态字段保留、远端读取脚本白名单、陈旧不兼容记录清理；Guest 版本随统一版本号同步，无功能改动。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.98.tgz
```

## dsh-workspace-shell 0.5.97 · dsh-workspace-guest 0.5.97（2026-12-19）

- **补齐 Host 结构化日志。** 新增 `src/host/logging.js`，统一把 `debug`/`info`/`warn`/`error` 写成 JSON Lines：全部级别写入 `~/.dsh/ssh-remote/logs/manager.log`，`error` 同时写入 `~/.dsh/ssh-remote/logs/manager-errors.log`，并保留原有 `auto-connect.log` 纯文本传输跟踪。每条日志包含时间、级别、模块、事件名、上下文与脱敏后的错误对象（完整错误链、`code`、`stack`、`details`）。
- **所有路由、Job 与后台异常落盘。** SSH Remote 与 workspace-shell 路由的同步失败和 Job 失败都会记录原始错误（含堆栈和耗时），不再只回传 `REMOTE_OPERATION_FAILED` 通用错误码；SSH 建连/认证/通道/exec/SFTP/端口转发、远端 DSH/Guest 对齐、插件与偏好同步、Desktop 自动同步、本地运行时启动/停止/升级失败，以及本地 Guest 打包失败都会写入日志。
- **补充 info 与 debug 运行记录。** 记录服务生命周期、连接过程、通道关闭与重连计划、端口恢复、远端 Host 打开/附着/停止、同步计划与结果、Job 接收/完成、路由完成、SSH exec/SFTP 结果和自动同步状态转换。脱敏所有 token、密码、私钥、Cookie、凭据与带认证信息的 URL；日志默认 `debug`，每类文件最多保留 4 个分片（`manager.log` 单文件 4 MiB、`manager-errors.log` 2 MiB、`auto-connect.log` 4 MiB），可用 `DSH_WORKSPACE_SHELL_LOG_LEVEL`、`DSH_WORKSPACE_SHELL_LOG_DIR` 调整。
- **测试更新。** 新增日志分级/错误双写/脱敏/轮转/错误链单元测试，以及真实 SSH Remote 路由与 Job 失败落盘的集成测试；现有传输、服务、路由和 UI 测试通过。Guest 版本随统一版本号同步，无功能改动。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.97.tgz
```

## dsh-workspace-shell 0.5.96 · dsh-workspace-guest 0.5.96（2026-12-19）

- **修复取消 SSH 握手后 host 进程崩溃。** 连接在 TCP 已建立、SSH banner 尚未收到时被取消（断开、关闭或超时），ssh2 会在对端关闭后补发 `Connection lost before handshake`。原清理流程已经移除了 client 的 `error` 监听，这个迟到的错误因此成为未捕获异常，使 DSH host 以 1 退出。现在失败清理会保留一个 `error` 监听直到连接销毁；新增基于真实 ssh2 client 与本地 TCP 服务端的回归测试。Guest 版本随统一版本号同步，无功能改动。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.96.tgz
```

## dsh-workspace-shell 0.5.95 · dsh-workspace-guest 0.5.95（2026-12-17）

- **修复「自动排除项」点击后只有箭头旋转、内容不展开。** 补上折叠面板的展开规则（`.details.open .details-panel { grid-template-rows: 1fr }`），并加回归测试同时验证 `aria-expanded`、展开类名和样式规则。
- **修复旧告警在重启后仍残留「需要处理」。** 协调器在状态指纹一致、无需重新应用时会清理持久化的 `apply` 作用域陈旧告警与 `lastError`，保留需要用户处理的凭据告警；因此旧版本写下的 `SSH_CONNECTION_FAILED` 会在加载新版后的首次轮询自动恢复为「已同步」。新增免重复应用的回归测试。
- **改进同步中与错误展示。** 后端仍在 `syncing` 时也禁用重试按钮并显示「同步中…」，同时隐藏旧的临时应用告警；SSH 连接、通道、执行、上传等原始错误码显示为可读的中文说明。
- **设置页跟随当前 DSH 皮肤。** 去掉 `card-fluid` 自带的纯黑底、固定冷色渐变与装饰纹理，改为透明背景、继承宿主文字颜色、使用 `color-mix` 的半透明表面/描边与 Catppuccin 风格柔和状态色（蓝紫强调、薄荷绿已同步、暖黄待同步、蜜桃/玫瑰告警）。面板、搜索框、列表、远端状态卡、标签、复选框与 toast 均改为皮肤自适应的视觉；列表底部改为透明渐隐遮罩，不再出现生硬的半截行。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.95.tgz
```

## dsh-workspace-shell 0.5.94 · dsh-workspace-guest 0.5.94（2026-12-17）

- **「Desktop 同步」设置页按抽卡胜出的 `card-fluid` 重做。** 深色原生流体视觉，全部样式作用域限定在 `.desktop-sync-page` 内，不污染 DSH 设置外壳；标题、本机到 Web Host 流程提示、基础设施锁定区、白名单可滚动列表与双列远端状态卡重新排版。
- **交互升级。** 插件勾选/取消先乐观更新白名单计数与行状态，再调用真实接口；保存中有行内 spinner「保存中」，成功切换「已保存」并显示轻量 toast，失败自动回滚并提示；连续快速切换只接受最后一次响应。搜索同时匹配中文名、英文名、包名，带结果计数、清空按钮、空状态，以及 `⌘/Ctrl+K`、`/` 聚焦快捷键，列表过滤和折叠区使用平滑过渡。
- **远端状态卡。** 展示已同步/待同步/同步中/需要处理/同步出错状态、最近同步时间、插件/配置/偏好计数；点击重试立即进入「同步中…」并禁用重复点击，后续轮询成功时柔和切换状态与动画高亮。保留并重新排版了需要处理原因、自动不兼容条目、OAuth/Cookie 只读提示，以及可折叠、低对比度只读的自动排除项（无原始值、无红色告警）。支持 `prefers-reduced-motion`、键盘焦点高亮、聚焦定位远端卡和窄屏自适应。
- **测试更新。** 新增断言覆盖乐观保存后的轻量 toast、平滑过滤保留行的可见性判定与无结果空状态；原有锁定基础设施只读、双语插件名、搜索、重试、聚焦远端等测试全部通过。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.94.tgz
```

## dsh-workspace-shell 0.5.93 · dsh-workspace-guest 0.5.93（2026-12-17）

- **修复 Desktop 同步重试成功后仍停在「需要处理」。** 成功应用分支原先保留了旧的 `apply` 告警，因此一次 SSH 连接中断即使后续已成功同步并写入偏好，卡片仍显示 `需要处理` 与旧的 `SSH_CONNECTION_FAILED`。现在成功应用会清除旧的临时告警与 `lastError`，只保留本次凭据写入失败的告警；点击重试会先清空旧告警并进入「待同步」。
- **SSH 传输中断不再被当作永久配置问题。** 应用过程中遇到 SSH 连接/通道/上传等传输失败时，目标保持「待同步」且不产生「需要处理」计数；重连后从最新 Desktop 状态重新计算并补齐。新增成功重试清理旧告警、传输失败保持待同步的协调器测试。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.93.tgz
```

## dsh-workspace-shell 0.5.92 · dsh-workspace-guest 0.5.92（2026-12-17）

- **更新插件中文名称与描述。** 中文名称改为「工作区与 SSH 远程」，描述改为面向使用场景的说明：在同一窗口管理本地与远端工作区，支持 SSH 连接、远端页签、端口转发，并把 Desktop 的插件、设置和 API Key 自动同步到远端 Web Host。英文名称与描述同步更新为 “Workspace & SSH Remote”。
- **「Desktop 同步」列表同时显示中文名称与英文包名。** 后端从 Desktop 已安装插件的 `locale/zh.json`、`locale/en.json` 读取 `meta.title` 并随同步状态返回；缺少本地化元数据的内部或常见插件使用内置中文名称回退。界面主行显示本地化名称，次行以等宽小字显示原始 npm 包名；搜索同时匹配中文名、英文名和包名。锁定项保持只读，白名单勾选与同步状态数据格式不变。
- **补充显示名称与列表渲染测试。** 覆盖插件本地化标题读取、缺省回退、中文/英文/包名搜索以及中英文两种列表渲染。全量 1,197 项（1,194 通过、3 跳过、0 失败），Shell 与 Guest Client 构建校验通过。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.92.tgz
```

## dsh-workspace-shell 0.5.91 · dsh-workspace-guest 0.5.91（2026-12-17）

- **修复重启后右上角 `WORKSPACE_UNREACHABLE`。** Shell 合并 SSH 管理器后直接读取了父上下文未声明的 `storageDomain` 等属性，Cordis 抛出 `cannot get property "storageDomain" without inject`，导致整个 Shell Host 插件激活失败，`/api/workspace-shell/catalog` 返回 404。是否触发取决于启动时依赖服务的就绪顺序，因此首次启动可能正常、再次启动才报错。
- **现在统一通过 `ctx.inject([...])` 的已注入子作用域挂载 SSH 管理器。** 依赖都已就绪时等待子作用域挂载完成，确保 Host 初始启动就注册 SSH 与管理路由；依赖稍后才出现时仍保留 Shell 核心启动，并在服务到达后自动挂载。真实 Cordis 启动测试继续覆盖服务就绪时的 SSH 路由注册。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.91.tgz
```

## dsh-workspace-shell 0.5.90 · dsh-workspace-guest 0.5.90（2026-12-17）

- **修复合并后「插件」页面报 `single slot "settings.launcher" already has a registration at priority 0`。** `settings.launcher` 是 DSH 账号菜单占用的单值 Slot；0.5.89 的隐藏桥接组件也注册了这个 Slot，导致插件页同步报错。现在完全移除该注册，账号菜单继续由 DSH 自己渲染。
- **远端同步快捷入口改走现有设置页 Store。** anydev 连接菜单的「同步设置」仍触发 `dsh-desktop-sync-open`；Shell 监听事件后从 `sidebar.settings` 已挂载的 Store 调用 `actions.openSection('desktop-sync')`，同时记住连接行 `hostId` 让「Desktop 同步」页定位对应目标，不再占用单值 Slot。
- **补齐防回归测试。** 生成后的 Shell Client 断言不存在 `settings.launcher` 注册；UI 测试验证快捷键通过设置 Store 打开 `desktop-sync`、销毁后移除监听，以及页面聚焦上次连接对应的远端卡片。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.90.tgz
```

## dsh-workspace-shell 0.5.89 · dsh-workspace-guest 0.5.89（2026-12-16）

- **SSH Remote 并入 `dsh-workspace-shell`，不再有独立的 `@local/dsh-ssh-remote` 包。** Host 侧的 SSH 连接、端口转发、远端 Host 控制、Guest 对齐和 Desktop 自动同步协调器迁入 `packages/shell/src/host/ssh-remote/`；launcher、`Desktop 同步` 设置页与启动器快捷入口迁入 `packages/shell/src/ssh-client/`，由同一个 Shell Client bundle 加载。DSH 插件列表只显示 `dsh-workspace-shell`。
- **安装与打包收敛为两个包。** `dsh-workspace-shell` 直接声明 `ssh2` 与 `dsh-workspace-guest` 依赖；打包只生成 Shell 与 Guest 两个 tgz，不再生成 manager tarball 或第二份 Client 构建产物。`/api/ssh-remote/*` 路由与界面行为保持不变。
- **兼容旧 profile 与同步状态。** Shell 会忽略旧配置里残留的嵌套 `ssh-remote` 子插件；自动同步状态与插件列表过滤旧的 `@local/dsh-ssh-remote` 名称，基础设施锁定只保留 Desktop 侧 `dsh-workspace-shell` 与 Web 侧 `dsh-workspace-guest`。Guest 包继续保持独立，供远端 Web 单独安装。
- **测试与构建同步更新。** 真实 Cordis 加载测试验证单 Shell bundle 同时拥有核心与 SSH 路由；UI 测试验证生成产物只有 `dsh-workspace-shell` 一个 Client 模块，并保留 launcher 与设置页注册。全量 1,195 项（1,192 通过、3 跳过、0 失败），Shell 与 Guest Client 构建校验通过。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.89.tgz
```

## dsh-workspace-shell 0.5.88 · dsh-workspace-guest 0.5.88 · @local/dsh-ssh-remote 0.5.88（2026-12-16）

- **正式发布 Desktop 到远端 Web 的自动同步。** 包含 Desktop 全局「设置 → Desktop 同步」页、全局不同步白名单、锁定基础设施、预置 Desktop 专属插件、严格镜像插件/配置/偏好、机器专属字段过滤与只读排除记录、API Key / 静态 Token 同步与托管删除、失败回滚、自动不兼容记录、离线待同步补齐，以及旧手动同步入口清理。
- **包含真实 anydev 验收修复。** 远端偏好扫描按名称、256 KiB 大小与根 JSON 运行态标记过滤，避免大文件导致 SSH 输出超限；patch 重写保留远端已有的凭据字段与机器专属条目；条目等价时沿用远端原始字节，不再因空白差异重写并重启 Host。
- **补齐验收回归测试。** 新增远端扫描脚本过滤、远端独有及同名凭据/机器 patch 条目保留、纯格式差异不上传不安装不重启的投影层与执行器层断言。三包统一为 `0.5.88`，全量 1,193 项（1,190 通过、3 跳过、0 失败），三包 Client 构建校验通过。
- 仍未收尾：远端凭据由 SSH stdin 辅助程序原子更新远端凭据文件，尚未改走远端 credentials 服务接口；OAuth/订阅登录尚无逐目标打开登录页按钮。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.88.tgz
```

## dsh-workspace-shell 0.5.87 · dsh-workspace-guest 0.5.87 · @local/dsh-ssh-remote 0.5.87（2026-12-16）

- **Desktop 自动同步到远端 Web Host（首版）。** Desktop 是唯一来源。协调器轮询 Desktop profile 的 `package.json`、`cordis.patch.yml`、`.dsh-*.json` 与 `storages/<plugin>/*.json`，有变化或重试请求时合并一轮，通过 SSH 读取目标远端 Web profile，计算严格镜像差异后写入；需要时立即按 Host 卡片原 argv 与端口重启，不等待任务空闲。远端离线时目标保留为待同步，重连后重新按最新 Desktop 状态计算。
- **全局不同步白名单。** DSH 全局「设置」新增「Desktop 同步」页。白名单对所有远端共用，勾选表示整项插件不同步，取消勾选恢复严格镜像。`dsh-workspace-shell`、`@local/dsh-ssh-remote` 锁定为仅 Desktop，`dsh-workspace-guest` 锁定为仅 Web。Computer Use（`dsh-codex-cua`）等已知 Desktop 专属插件预置为已勾选，可取消勾选尝试同步。服务端拒绝修改锁定项。
- **插件、配置、偏好与凭据投影。** 未列入白名单的第三方插件严格镜像依赖 spec、启用 bundle、自有配置项与偏好，远端多出的项删除；官方插件不安装、不升级、不卸载包，只同步启用/停用状态和自有配置。白名单插件在白名单内时其包、配置、偏好和显式引用的专属凭据都不参与同步。API Key / 静态 Token 通过本地 credentials 解析值，经 SSH stdin 交给远端 Node 辅助程序原子更新凭据文件的 `refs`，不进入命令行参数、状态文件、日志或界面；只删除 Shell 曾托管过的凭据，远端独有凭据保留。同步状态只记录名称、指纹与归属。
- **机器专属值与自动排除记录。** 本机绝对路径、`file:`/`link:` 本地包源、本机命令、端口、会话/设备标识及凭据字段等按条目或字段跳过，保留远端原值；桌面端状态只记录归属、字段标识和原因，不保存原值。页面只在折叠的只读「自动排除项」里展示。
- **失败回滚与自动不兼容记录。** 写入前备份 profile 文件；补丁由远端 `dsh --dump-config` 验证，未知条目单独丢弃并记录，其他验证或安装失败时恢复备份。新变更插件导致安装或重启失败时按插件名与 spec 记录自动不兼容，下一轮跳过该版本；Desktop spec 变化后自动重试，页面也提供重试入口。凭据写入失败单独记录，不回滚已成功的插件与设置。
- **移除重复旧同步入口。** SSH 连接行与「其他 Web Host」的旧「同步并更新」按钮、确认窗和进度文案不再显示；本机 launcher 的「同步并升级」按钮改为只读状态说明，由 Desktop 自动同步负责插件与配置。DSH/Guest 打开时的版本自动对齐 `alignForOpen` 保留。anydev 连接 `⋯` 菜单新增「同步设置」/「Desktop sync settings」，通过设置的 launcher bridge 打开「Desktop 同步」并定位对应远端卡片。
- **真实 anydev 验收通过并修复两处实测问题。** 用实际 manager SSH 栈与协调器、受控 Desktop profile 直连 anydev `web` 实测：初始无差异不写入、不重启；卸载 `dsh-sidebar-control` 后远端依赖、bundle 与 `node_modules` 移除并重启；重新安装 `0.2.2`、升级 `0.2.3` 后远端版本与 bundle 一致并重启，Host 保持原端口 `32893`。白名单插件 `dsh-context` 在 Desktop 删除包、bundle、patch 与修改偏好时远端完全不变；取消勾选后严格镜像移除包与配置并同步新偏好。机器专属 `pnpmCommand`、本机路径与凭据字段被跳过，远端原 patch 块与偏好原值保留，状态不含原值且仍为 `synced`。凭据实测新增两个测试 key、更新值、逐个删除与全部删除：只修改托管 key，远端独有 key 保留，凭据-only 变更不重启 Host，凭据文件权限保持 `600`，状态不出现秘密。离线时目标标记 `pending`，重连后按最新 Desktop 状态补齐。注入无效 YAML 补丁时返回 `REMOTE_SYNC_CONFIG_INVALID` 并恢复原 patch 与可用 Host。实测发现并修复：远端偏好扫描会读出 `storages` 大体积运行态文件导致 SSH 输出超限，现按名称、大小与根 JSON 运行态标记过滤；远端已有的凭据/机器专属 patch 条目与仅空白差异会被误删或改写并触发不必要重启，现保留远端原条目，条目等价时沿用远端原字节。
- **自动化验证。** 新增纯投影、持久化状态、协调器、远端执行器回滚/未知条目/凭据隔离、设置页渲染与快捷入口测试，并补充真实验收发现的边界回归测试；全量测试与三包 Client 构建通过。验收完成后已把 anydev 的 `profiles/web`、`storages` 与 `.credentials.yaml` 恢复到测试前备份（远端备份保留在 `~/.dsh/backups/desktop-auto-sync-20261216T115610Z`），清理全部测试文件与测试凭据并重新拉起原 `web` Host（端口 `32893`，健康）。远端凭据目前由 SSH stdin 辅助程序更新远端凭据文件，尚未改为调用远端 credentials 服务接口；OAuth/订阅登录目前只在页面提示，尚未提供逐目标打开登录页按钮。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.87.tgz
```

## dsh-workspace-shell 0.5.86 · dsh-workspace-guest 0.5.86 · @local/dsh-ssh-remote 0.5.86（2026-12-16）

- **修复远端首次打开偶发 `DESKTOP_GUEST_LOAD_FAILED` 的时序问题。** 实测确认：anydev 的 SSH 通道在远端 Web Host 启动、本地端口转发刚建立后偶发断开（`channel closed (client)`），管理器随后自动重连并在约 1 秒内恢复同一本地端口，但 Electron `<webview>` 的首次加载已因 `ERR_CONNECTION_REFUSED (-102)` 失败，不会自行重试。
- Desktop Guest 的首次加载现在只对瞬时传输错误（连接拒绝/重置/关闭/中止、超时、网络切换、空响应）自动重试最多 3 次，间隔 400 / 800 / 1600 ms；HTTP、证书、TLS、渲染进程崩溃等错误仍立即失败并保持固定错误码。取消或销毁会清除重试定时器。
- 新增自动重试、重试耗尽仍失败、销毁取消重试的测试。排查中也在隔离 Electron 实例里用完整复制的 `web` profile 连续 5 次打开并停止本机 Web Host，均约 1 秒内完成，未复现 `停止 Host` 卡死。

## dsh-workspace-shell 0.5.85 · dsh-workspace-guest 0.5.85 · @local/dsh-ssh-remote 0.5.85（2026-12-16）

- **打开远程或本机 Web 时自动对齐 Guest 组件。** 本机 Shell 更新后，打开远端页签或本机 Web Host 都会检查 `dsh-workspace-guest` 版本，把它更新到与本机 Shell 一致的版本；远端和本机 Web profile 只安装 Guest 组件，不安装完整的 `dsh-workspace-shell`。
- **严格按顺序对齐。** 先对齐 DSH 版本，再对齐 Guest 组件版本；两步都完成后才启动 Host，已运行的 Host 只需重启一次。已有 Host 版本一致时不重装、不重启。
- **远端对齐 Guest。** manager 从本机已安装的 Shell 依赖定位 Guest tarball，上传到远端 `~/.dsh/workspace-shell/guest-packages/`，通过远端 `dsh plugin --profile <p> add file:...` 安装并复验版本，然后按原 argv 和端口重启 Host。
- **本机 Web 对齐 Guest。** Shell 的本地升级服务新增 `alignForOpen`：DSH 使用本机精确版本（Desktop 内置 CLI 不执行全局安装），Guest 从已安装包复制到 `~/.dsh/workspace-shell/guest-packages/<版本>` 后写入 Web profile；保留无关插件依赖，修改前备份，安装或配置校验失败时恢复。
- **两边都显示分阶段进度。** manager 的 `web/open`、`web/discovered/attach` 与本机 Shell 的 `web/open` 任务都通过 `job/get` 上报进度；远端 launcher 详情区和本机 Web 页签加载提示会显示“检查 DSH 与 Guest 版本 → 对齐 DSH → 对齐 Guest → 重启 Host（运行中的任务会被中断）→ 启动 Host → 打开页签”。
- 新增中英文文案与测试，覆盖远端/本机 Guest 安装顺序、只安装 Guest、版本一致跳过、运行中 Host 重启一次及两边进度显示。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.85.tgz
```

## dsh-workspace-shell 0.5.84 · dsh-workspace-guest 0.5.84 · @local/dsh-ssh-remote 0.5.84（2026-12-16）

- **Shell、SSH manager 与 Guest 统一版本号。** 三个包的 `package.json` 统一为 `0.5.84`，以后每次发布使用同一个版本号；打包脚本在生成 tarball 前校验三个清单版本一致，另有测试防止再次各自递增。
- **打开远程页签时自动对齐 DSH 版本。** 本机以 Desktop 的 DSH 版本为目标，远端的 `dsh` 无论是旧版还是新版，都通过远端 npm 全局安装为与本机完全一致的 `@deepseek-ai/dsh@<版本>`，并复验 `--version`。
- **版本不一致时直接重启已运行的 Host。** 不再检查或等待 Host 空闲；重启复用卡片里的原始 argv，并把 `--port 0` 钉回当前端口，页签、转发和登录 cookie 保持不变。该 Host 上正在运行的 Agent、终端和后台任务会被中断。
- **打开过程显示当前步骤。** `/web/open` 与 `/web/discovered/attach` 的异步任务通过 `job/get` 上报进度，launcher 在详情区依次显示“正在检查远端 DSH 版本 → 正在对齐远端 DSH 版本：X → Y → 正在重启远端 Host 以加载 DSH Y；该 Host 上正在运行的任务会被中断 → 正在打开远程页签”，对应按钮同步显示当前阶段。
- **范围覆盖两种打开方式。** `web/open`（新建页签）与 `web/discovered/attach`（其他 Host）都会在返回 URL 前对齐版本并显示进度；版本探测失败或无本机版本时保持原有行为。
- 新增中英文文案与测试，覆盖升级、降级、直接重启、`dshVersion` 与 CLI 版本不一致时重启、服务端进度、客户端轮询进度与统一版本校验。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.84.tgz
```

## dsh-workspace-shell 0.5.83 · dsh-workspace-guest 0.6.5 · @local/dsh-ssh-remote 0.4.31（2026-12-16）

- **语义级精简：** 在保留原有说明性注释和可读排版的前提下，简化 Shell 客户端与 Host 侧实现，生产源码从 11,375 行降到 5,464 行，删除重复分支、抽取共享 helper/数据表、收敛生命周期与清理流程。
- **行为等价验证：** 全量具名测试 1,130 项（1,126 通过、4 跳过、0 失败）；交叉审查发现并修复了重启轮询容错、菜单 Escape 冒泡、TUI 非字符串消息类型、Web timing 时钟调用次数、Guest 重启校验顺序与超时结果对象共享、关闭页签后的弹窗状态残留等潜在差异。
- Guest 与 SSH manager 版本和代码未变；本地 `web` 与远端 `anydev` 继续使用 `dsh-workspace-guest@0.6.5`。

### 升级方式

```sh
~/.dsh/bin/pnpm11 add file:/path/to/dsh-workspace-shell-0.5.83.tgz
```

只需更新 Desktop 的 `desktop` profile；`web` 与远端 profile 的 Guest 包不变。

## dsh-workspace-shell 0.5.82 · dsh-workspace-guest 0.6.5 · @local/dsh-ssh-remote 0.4.31（2026-12-13）

- **适配 DSH 0.3.0-rc.1。** 三个包的 `engines.dsh` 改为 `^0.3.0-rc.1`，peer 依赖跟进 cordis 4.2.0 与 cordis-plugin-loader 1.2.0。之前的范围把 0.3.0 整条线拒之门外，插件在升级后的 Desktop 上根本不会加载。
- **Guest 不再依赖已被删除的 `ctx.connection.authenticatedUrl`。** 0.3.0 把登录令牌收进认证插件内部，Host 卡片与跨 Host 接入改从 `webserver/entry-url` 捕获认证插件发布的带 `token` 的本机入口 URL；捕获不到（例如 Desktop 用自己的私有 cookie 认证）时退回纯 origin，行为与旧版一致。捕获在插件挂载时就开始，Web Server 稍后才挂载也能拿到。
- **Client 端补 `uiSession.sessionStatus` 注入。** 0.2.2-rc.2 起会话状态表是独立服务，未注入就读取会抛错。Shell 的通知监控改为可选注入两个服务，Guest 的通知桥改为在注入子作用域里创建；缺少状态表时只少通知，其余功能照常。
- **AppFrame 样式探测跟进 0.2.2-rc.2 的新写法。** 生成的样式标签从 `data-plugin-css` 改为 `data-plugin` + `data-path`，CSS Modules 类名从 `_<local>_<hash>` 改为 `<hash>_<local>`；两种写法都识别。
- **修复 0.3.0 上帧适配器不生效。** 0.3.0 先挂载 Client 插件、后渲染首帧，适配器首次校验时 DOM 里还没有 AppFrame，旧代码一次失败就永久放弃。现在在 10 秒内按 100 ms 重试，帧出现后正常接管。
- **测试跟随新包结构。** SlotCore 改为从 `dsh-client-ui-slots/client` 产物加载（0.3.0 的包根只是空的 Host 入口）；新增 entry-url 捕获（含后注册的 Token 监听器、跨 origin 忽略、延迟 origin）、状态服务注入、通知桥降级测试。
- 新增回归说明：`test/p2/session-host-boot.test.mjs` 的全局 CLI 锚点若早于包声明的范围会跳过并给出原因，0.3.x 的真实校验由 Desktop 自带 CLI 承担。

### 升级方式

```sh
dsh plugin --profile desktop add /path/to/dsh-workspace-shell-0.5.82.tgz
```

装好后完全退出并重开 DSH Desktop；远端 Guest 用同一份 `dsh-workspace-guest@0.6.5`。

## dsh-workspace-shell 0.5.81 · dsh-workspace-guest 0.6.4 · @local/dsh-ssh-remote 0.4.30（2026-11-19）

- **连接开关改为期望状态，手动连接与刷新按钮删除。** 打开开关即连接（走可交互路径，能弹认证提示），连接成功后才写入 `autoConnect`；失败则把开关拨回并显示错误，不再出现「开关亮着但没连上」。关闭开关会断开 SSH，远端 Host 保持运行。
- **去掉空闲断开。** 连接不再因为 60 秒没有活跃端口转发而自动断开；需要断开时用开关或菜单。
- **掉线自动重连。** 开关为开的连接在通道断开后按退避重连（上限 20 次，间隔封顶 30 秒），开关为关的连接不重连。
- **面板自动刷新。** 移除「刷新 Web Host」与「连接并刷新」两个按钮。面板在前台且当前来源是 SSH 时固定周期刷新（连接中 1.5 秒、就绪后 5 秒），切回页面立即刷新一次，连接刚就绪时立刻补一次列表读取；页面隐藏或切到其它来源时不轮询，避免空转的 SSH exec。
- **「同步并更新」在确认无需同步后隐藏。** 判据改为「还有可应用的差异」：远端加载器拒绝的 patch 条目会被记住（按远端依赖集合取指纹），不再每次列表都重复提议，因此同一次同步之后按钮消失。远端插件集合变化时会清空这份记忆，让条目再试一次。`lastSyncedAt` 现在真的会被写入。
- **同步结果不再谎称已对齐。** 被拒绝的条目以「N 项配置被跳过：远端没有对应的插件行」显示在行内。
- 新增/更新测试：拒绝条目的收敛与重试、开关连接与失败回拨、无空闲断开、掉线重连与关闭态不重连、面板自刷新与暂停、去掉两个按钮的断言。

### 升级方式

```sh
dsh plugin --profile desktop add dsh-workspace-shell@0.5.81
```

## dsh-workspace-shell 0.5.80 · dsh-workspace-guest 0.6.4 · @local/dsh-ssh-remote 0.4.29（2026-11-19）

- **修复 0.5.79 未能解决的同一个故障：SSE 事件通道让排空永远等不完。** DSH Desktop 的排空实现是 `ctx.on('connection/request', ... await next())`，官方注释写明 `next()` 要等到 **响应完成**。`GET /api/ssh-remote/events` 是常驻的 `text/event-stream`：客户端一加载扩展就打开 `EventSource`，这条响应永不结束，于是每次点「安装更新」都必然等满 10 秒报 `desktop update: task inspection timed out`。0.5.79 把长事务改成 job 后仍失败，原因就在这里——job 化解决的是「响应慢」，这条是「响应永不结束」。
- 事件通道改为**游标短轮询**：`POST /api/ssh-remote/events` 接收 `{ cursor }`，立即返回 `{ ok, cursor, reset, events }`。首次请求无游标，返回一次 `status` 快照；此后只返回游标之后的增量。客户端每 500 ms 轮询一次，`interaction` 与 `interaction-ended` 事件按原语义分发，`status`/`connection`/`removed` 触发一次快照刷新。游标落后于保留窗口时返回 `reset: true` 并附完整保留日志，客户端做一次全量刷新。
- 移除 `EventSource`、SSE 心跳与 `MAX_EVENT_CLIENTS`（并发流上限随之取消）。事件日志上限 256 条，插件卸载时一并释放。
- 新增回归测试：`api-route-durations.test.mjs` 遍历全部注册路由，断言响应**与响应体**都在 300 ms 内结束，且没有任何路由返回 `text/event-stream`——正是这次漏掉的判据。
- 其余路由与 job 语义不变。

### 升级方式

```sh
dsh plugin --profile desktop add dsh-workspace-shell@0.5.80
```

装好后完全退出并重开 DSH Desktop，再点一次「安装更新」。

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
