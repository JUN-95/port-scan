# portx（port-scan）

本机端口/进程占用扫描器：列出 LISTENING 端口及 PID、进程名、命令行与尽力推断的启动目录；`kill` 默认要求二次确认，只做非强制终止。纯本地、零依赖、Node.js 18+ / CommonJS。

## 安装与运行

无需安装依赖，直接用 Node 运行：

```bash
node bin/portx.js list
node bin/portx.js list --port 4173 --json
node bin/portx.js list --name node
node bin/portx.js kill 4173          # 交互式确认，必须完整输入 yes
node bin/portx.js kill 4173 --yes    # 显式跳过交互
```

Windows 需要 `netstat` 与 `tasklist`；Unix 需要 `ss` 或 `lsof`。`--format json` 与 `--json` 等价。

## 输出契约

`list --json` 输出 `{ "listeners": [...] }`，每条 Listener：

| 字段 | 含义 |
| --- | --- |
| `port` / `pid` | 监听端口与进程号（数字） |
| `process` | 进程名；拿不到为 `null` |
| `cmd` | 命令行，`KEY=value` 的值一律显示为 `***`；拿不到为 `null` |
| `cwd` | 从命令行脚本路径**推断**的目录，不是进程真实 cwd；拿不到为 `null` |
| `protocol` | `tcp` / `tcp6` |
| `flags` | `cmd-unavailable` / `unknown-cwd` / `cwd-inferred` 等标记 |

`kill` 输出 KillAction：`{ pid, port, confirmed, protected, result, note? }`，`result` ∈ `killed` / `cancelled` / `already-gone` / `refused-protected` / `not-found` / `failed`。`note` 为 `terminate-unavailable`（终止命令失败）或 `verify-unavailable`（终止前后无法复核端口状态，禁止假定成功）。

## 退出码

| 命令 | 0 | 1 | 2 |
| --- | --- | --- | --- |
| `list` | 成功 | — | 平台命令不可用或参数错误 |
| `kill` | 已终止 / 已取消 / 目标已退出 | 目标不存在或受保护 | 参数错误、平台命令不可用、终止命令失败 |

stdout 只输出结构化结果；目标详情、确认提示、警告与错误一律走 stderr。

## 失败档位

- **拒绝**：平台命令不可用（exit 2）、目标受保护（exit 1）、参数错误（exit 2）。复检命令不可用时返回 `failed` + `note=verify-unavailable` + exit 2，不误报 `killed`。
- **放行 + 标记**：进程名/cmd/cwd 获取失败保留 `null` 并加 flags，list 继续输出。
- **汇总上报**：`flags` 数组集中列出本条记录的所有降级项，不逐条中断。

## 安全设计

1. 保护名单：`csrss`、`wininit`、`winlogon`、`smss`、`services`、`lsass`、`svchost`、`system`、`registry`、`launchd`、`systemd`、`init`（取路径末段、去 `.exe`、小写匹配）；进程名拿不到时仍按关键系统 PID（0/1/4）兜底拒绝，命中即拒绝。
2. `kill` 默认必须完整输入 `yes`；`--yes` 只有显式传入才跳过。执行前重新核对 PID 仍占用目标端口，防竞态。
3. 只发非强制终止：Windows `taskkill /PID <pid>`（**不加 `/F`**），Unix `SIGTERM`。不会自动使用强制终止。
4. 命令行中的 `KEY=value` 值统一截断为 `***`，不输出环境变量原值。
5. `list` 完全只读，不修改进程状态；不扫描远程主机、不常驻后台、不做流量分析。

## 已知限制（对齐 TECH §11）

- 启动目录是从命令行脚本路径推断的，不是操作系统记录的真实 cwd；已用 `cwd-inferred` 标记，缺失时标 `unknown-cwd`。
- Windows 的 `taskkill` 不带 `/F` 对控制台进程可能失败（`只能强制终止该进程`）。此时工具返回 `result=failed` + `note=terminate-unavailable` + exit 2，**不会**自动改用 `/F`；需要人工决定后续处理。
- 命令行通过 PowerShell CIM 尽力获取；CIM 不可用时标 `cmd-unavailable`，不阻断 list。
- Unix 分支优先用 `ss -ltnp`；输出无 PID 或命令失败时自动回退 `lsof -nP -iTCP -sTCP:LISTEN`。两者只有 fixture 解析测试；本机未安装这两个命令，**未做 Unix 端到端实测**。
- 只处理 TCP LISTENING；不处理 UDP、TIME_WAIT，不跨机器扫描。
- PID 复用等竞态只能靠执行前二次核对降低风险，不能彻底消除。

## 验证证据

| 命令 | 结果 |
| --- | --- |
| `npm run check` | 退出 0（7 个 JS 文件全部 `node --check`） |
| `npm test`（23 条） | 23 pass / 0 fail / exit 0 |
| 真实 netstat + 自启 node 服务 `list --port <port> --json` | 退出 0，定位到自建 PID 与 node 进程 |
| `kill <port>` + 输入 `no` | 退出 0，`result=cancelled`，自建进程存活 |
| `kill <port> --yes`（真实 Windows 控制台进程） | 非强制终止失败时退出 2、`result=failed`、进程仍存活，未使用 `/F` |
| 保护名单 / 目标不存在 / 非法参数 | 分别退出 1 / 1 / 2 |
| 只读 `list` 重复执行 | 两次 JSON 完全一致 |
| 复查：进程名缺失 + PID 4 / 完整路径 svchost | 均 `refused-protected`，未调用 terminate |
| 复查：复检命令失败 | `failed` + `note=verify-unavailable` + exit 2，不误报成功 |
| 复查：`parseListeners(lsof 文本, 'linux')` | 正确解析出端口/PID/进程名 |

详见 `../Plan/22. 三工具_真实使用证据.md`、`../Plan/23. 三工具_实现方案.md` 与 `../Plan/24. 三工具_复查缺陷与修复.md`。
