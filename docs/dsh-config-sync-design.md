# 按 DSH 插件配置规则重构 Desktop → 远端同步

日期：2026-12-19  
状态：边界已确认，取代 `auto-sync` 中按字段名/文件名猜测的分类实现。

## 1. 目标与边界

Desktop 是同步源。同步只处理 DSH 已有明确契约的配置，插件私有存储不再自动推断：

1. 插件依赖、安装 spec 与 bundle 启用状态继续严格镜像；白名单、基础设施锁定规则不变。
2. 只同步能由 DSH 插件 Config schema 解释的 `cordis.patch.yml` 配置项；字段语义来自 schema。
3. 凭据继续按明确引用同步，值只走 credentials 通道，不进入配置或日志。
4. `storages/<plugin>/*.json` 与 profile 下 `.dsh-*.json` 不从 Desktop 镜像。插件私有数据不属于 DSH Config；已有远端文件保持原样，不删除、不覆盖。
5. 没有 Config schema 的配置项明确记为不支持同步并跳过；不按关键词、文件名或路径名猜。

## 2. 配置字段规则

### 2.1 Schema 来源

- 活动 Loader 条目的插件 `Config` schema；若运行时拿不到完整 schema，使用 `dsh-settings.describe()` 返回的 schema 描述符。
- schema 按条目 id（settings namespace）登记。支持 schemastery `toJSON()` 的图结构（`uid` / `refs`）。
- 没有 schema 的条目：不写远端、不覆盖旧值，记录 `unsupported-config-schema`。

### 2.2 字段级投影

对每个有 schema 的本地 patch 条目，读取本地 `config` 与远端的同 id `config`：

- `meta.role === 'secret'`：本地值不进入同步结果；远端同路径旧值保留。记录 `secret-or-credential`。
- `meta.role === 'credential-ref'`（如 OpenCode Go 的 `apiKeyEnv`）：视为普通可移植配置，原样同步引用名。
- 字符串值符合机器本地形态（绝对用户路径、`file:`/`link:` 等）：该字段不覆盖远端；远端旧值保留。记录 `machine-specific`。
- schema 声明的普通字段：本地有则覆盖远端，本地没有则从同步结果中移除，和原“严格镜像”一致。
- schema 未声明的字段：不同步；保留远端旧值并记录 `unsupported-config-field`。
- 对象按 schema `dict` 递归投影；字典（`dict`）按值 schema 投影；数组（`array`）按下标投影；`union` 选择与值形态匹配的分支。
- 只同步字段，不复制整块原始文本。被过滤字段只保留该字段的远端值，不再导致整个条目被跳过。

### 2.3 patch 文本合并

- 使用 YAML 解析器读取条目对象，不再用正则判断键名。
- 未变化的条目保留远端原始文本（含注释和格式）；需要更新的条目按投影后的对象重新序列化。
- 远端独有的条目仍按原有规则处理：白名单、不兼容、被拒绝或没有 schema 的条目保留；其余按插件归属清理。
- 白名单、锁定插件、被远端拒绝（`rejected`）和 `autoIncompatible` 条目的处置不变。

## 3. 移除偏好文件镜像

删除以下实现及调用：

- `PREFERENCE_ALLOWLIST`、`PREFERENCE_STATE_FIELDS`、`isPreferenceCandidatePath`、`planPreferenceMirror`、`preferenceOwner`；
- `remote-state.js` 的 `planPreferenceSync` / `applyPreferenceSync` 在自动同步和手动同步中的调用；
- `remote-ops.js` 的远端偏好文件扫描、整文件上传、偏好删除与失败回滚项；
- `desktop-state.js` 的 preference 采集和指纹输入。

同步投影中的 `preferences` 固定为空，不再产生偏好写入或删除；远端已存在的文件不动。凭据同步保留原实现。

## 4. 单一引擎

- 自动同步协调器与手动 `/web/discovered/sync` 共用：`readDesktopState` → `buildTargetProjection` → `applyRemoteProjection`。
- 手动同步入口只负责适配旧 UI 返回结构（items / config / preferences 空对象 / restarted），不再使用 append-only `appendRemotePatch` 和独立的偏好规划。
- 远端状态读取脚本只返回原始 manifest、patch 文本、凭据引用名；所有过滤、分类、差异计算都在 Host 侧纯函数完成。
- `autoIncompatible` 在目标依赖已与 Desktop 一致时清除；`rejectedConfig` 继续按 Desktop 内容哈希失效。

## 5. 日志与错误

- 继续使用 `logging.js`：
  - `job.failed` / `http.route.failed` / `auto-sync.target.*` 记录错误与耗时；
  - 字段级排除记录到目标状态的 `autoExcluded`（reason / target / field / detail），日志 debug 级别记录投影结果摘要；
  - 不记录凭据值、私钥或完整 patch 内容。
- schema 缺失、YAML 含不支持的自定义 tag（如 `!!js`）按条目跳过并记录原因，不影响其他条目。
- 远端校验拒绝条目时沿用回滚与 `rejectedConfig` 记录，不把被拒绝的条目反复写入。

## 6. 迁移与兼容

- 移除上一轮针对 `opencode-go` 的 `apiKeyEnv` 名称特例和针对 `dsh-composer-plus` 的文件白名单/状态字段表。
- Remote 端已有的 `storages/dsh-composer-plus/*.json` 等文件保留，不清理；从此不再由同步更新。
- OpenCode Go 因 Config schema 中 `apiKeyEnv` / `accounts[].apiKeyEnv` 为 `credential-ref`，继续同步账号池与所有 schema 字段。
- 版本、Guest 版本同步升级；更新日志与 README 说明新的支持边界。

## 7. 测试

- schema 投影：`secret` 丢弃、`credential-ref` 保留、普通字段覆盖、机器本地字段保留远端、未知字段忽略并保留远端；嵌套对象/字典/数组。
- patch 合并：只改一个字段不影响其他字段；远端机器/秘密字段保留；无 schema 条目跳过；未变化条目保留原始字节。
- 私有存储：自动同步与手动同步都不再写/删 `storages` 文件；Composer Plus 文件不进入计划。
- 单一引擎：手动同步结果与自动投影一致。
- 全量既有测试（更新受影响的策略测试）与真实部署验证。
