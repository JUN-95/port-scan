# 提示词：端口/进程占用扫描器

> 定位：顺手做 · 开发量小，天花板较低，适合练手或补位
> 用法：把本文件全文复制给 AI 编码代理（Claude Code / Copilot / WorkBuddy 等）作为首条指令。
> 配套技术设计见 `tool-ideas/port-scan/TECH.md`；本文件是可直接执行的任务书，不是概念介绍。

## 1. 角色与目标

你是资深 Node.js 工具链开发者。请按本任务书从零实现一个名为 `port-scan` 的本地小工具。

一句话目标：扫描本机监听端口，关联 PID、进程名与启动目录，提供"确认后终止"的安全操作，替代零散的 netstat/taskkill 组合。

## 2. 背景与痛点

- 启动本地服务发现端口被占，要手动 netstat 找 PID 再 taskkill，步骤多且容易杀错。
- 同一台机器上多个项目残留后台进程，分不清哪个属于哪个项目。
- 系统自带命令输出格式在不同平台上不一致。

## 3. 为什么值得自造

系统命令体验差；第三方 GUI 工具多为商业软件或功能过重。

## 4. 任务范围

### 4.1 必须实现（MVP）

1. 列出 LISTENING 端口 + PID + 进程名 + 命令行 + 启动目录（尽力而为）
1. 按端口或进程名过滤，支持 --json 输出
1. kill <port> 必须先展示目标详情并要求二次确认（--yes 仅在显式传入时跳过交互）
1. 平台适配：Windows 用 netstat/tasklist，Unix 用 ss/lsof
1. 内置保护名单：系统关键进程名不允许终止

### 4.2 明确不做

- 不扫描远程主机
- 不强制终止进程
- 不常驻后台
- 不做流量分析

## 5. 技术栈与硬约束

1. Node.js 18+，CommonJS，与 FormatHub 同构；零常驻服务，单条命令完成一个任务
1. 本地优先：不上传文件/配置/密钥；网络访问仅限用户显式指定的云 CLI
1. 编排而非重写：调用已有 CLI（terraform / aws / gcloud / k8s 工具），自身只做解析、判断、展示
1. Windows 兼容：路径一律 path.join / path.resolve；.bat/.cmd 用 shell 模式；禁用硬编码本机绝对路径
1. 依赖纪律：默认零新增依赖；确需引入须在 TECH.md 写明理由、许可证与审查结论，并精确锁定版本
1. 验证纪律：沿用 FormatHub 教训——"检测可用 ≠ 能跑"，任何外部命令必须真实样本实跑

## 6. 数据契约

| 结构 | 职责 | 字段 |
| --- | --- | --- |
| Listener | 一条监听记录 | port, pid, process, cmd, cwd, protocol |
| KillAction | 一次终止动作 | pid, port, confirmed, protected, result |

## 7. 接口契约

```text
portx list [--port 4173] [--name node] [--json]
portx kill <port> [--yes]
exit 0 = 成功；exit 1 = 目标不存在或受保护；exit 2 = 平台命令不可用
```

## 8. 核心算法

1. 探测平台，选择 netstat -ano / ss -ltnp / lsof -nP -iTCP -sTCP:LISTEN
1. 解析输出到统一 Listener 结构，按端口升序
1. 对每个 PID 查询进程信息；启动目录获取失败时留空并标记 unknown，不臆测
1. 过滤后渲染；kill 前先打印完整目标详情
1. 检查保护名单，命中则拒绝；未传 --yes 时读取 stdin 确认

## 9. 失败模式与处置

每一条失败必须落到明确档位：拒绝（阻断并报错）、放行 + 标记（产出中显著标注）、汇总上报（统一报告列出）。

| 失败场景 | 处置动作 |
| --- | --- |
| 平台命令不可用 | 拒绝，提示安装对应工具 |
| 权限不足读取进程信息 | 放行+标记 unknown-cwd |
| 目标进程在确认期间已退出 | 放行+标记 already-gone，不报错 |
| PID 命中保护名单 | 拒绝终止并说明原因 |

## 10. 安全边界

- kill 默认必须二次确认；--yes 仅在用户显式传入时生效
- 保护名单覆盖系统关键进程（如 csrss、wininit、launchd、systemd）
- list 为只读命令，不修改任何进程状态
- 不把命令行中的环境变量值完整输出（按 = 截断敏感项）

## 11. 测试与验收

### 11.1 必须覆盖的用例

| 用例 | 预期 |
| --- | --- |
| 固定 netstat 输出 fixture | 解析为正确 Listener 列表 |
| --port 过滤 | 只返回匹配端口 |
| 目标进程已退出 | 标记 already-gone，退出码 0 |
| 保护名单 PID | 拒绝 kill，退出码 1 |
| 启动一个真实本地服务后 list | 能看到该端口与 node 进程 |

### 11.2 验收标准

1. 真实启动一个端口占用后能被定位到
1. kill 的二次确认与保护名单均有用例
1. Windows 与 Unix 解析各有 fixture

### 11.3 验证方式

- 单元测试：Node 内置 `node --test`，与 FormatHub 的 `test/*.test.js` 同构。
- 真实样本：至少一条基于真实输入（真实 `.env` / plan JSON / 日志等）的端到端用例；禁止只用自造的最小样本。
- 静态检查：`node --check` 全部源文件；新增依赖须 `npm audit` 无高危。
- 无证据不算完成：交付时给出命令 + 退出码 + 输出摘要。

## 12. 交付物清单

- `src/netstat.js` — 采集监听端口表并归一化
- `src/process.js` — PID → 进程名/命令行/启动目录
- `src/filter.js` — 端口与进程名过滤
- `src/kill.js` — 二次确认 + 保护名单 + 终止
- `src/cli.js` — list / kill 子命令
- `test/port-scan.test.js` — 覆盖第 11.1 节全部用例
- `README.md` — 安装、命令示例、退出码、已知限制
- `TECH.md` 中"已知限制"逐条与本实现核对，不得宣称未实现的能力

## 13. 禁止事项

- 禁止把敏感值写进日志、stdout 或报告（除非用户显式传入 --show-values 并有警告）
- 禁止静默吞异常：每条失败必须有明确处置（拒绝 / 放行+标记 / 汇总上报）
- 禁止自动修改用户文件：写回必须显式参数 + 备份，默认只读
- 禁止臆测：信息不足时保持沉默并标注 unknown，不猜测语言、字段或资源类型
- 禁止过度设计：不为"未来可能"引入框架、插件机制或抽象层

## 14. 资料来源

- 本会话上一轮「云计算开发效率工具栈」与「自造小工具机会矩阵」结论（2026-12-01）
- FormatHub 项目约定：.ai-memory/project_memory.md（检测可用≠能格式化、本地优先、零账号）
- 行业资料（外部检索，2026-12-01 访问，博客类来源仅作方向参考，非权威统计）：
-   - devhunt.org/free-alternatives：付费工具与开源替代对照
-   - ossalt.com/blog/open-source-devops-stack-complete-guide-2026：开源 DevOps 栈
-   - wpnews.pro/news/agentic-ai-security-starts-before-production：AI Agent 云访问调查摘要
-   - blog.nearsmarter.com/ai-infrastructure-debt-why-devops-teams-are-drowning-in-2026/：IaC 审查与成本治理数据
-   - techresolve.blog/2026/03/09/whats-your-biggest-pain-point-deploying-web-apps：环境变量漂移案例
-   - daily.dev/posts/why-it-worked-on-my-machine-still-happens-in-2026-wu83ivzac：环境漂移成本估算

## 15. 开始执行

1. 先按第 6、7 节冻结数据契约与接口，再写代码。
2. 按第 11.1 节先写失败用例（红灯），再实现（绿灯）。
3. 实现完成后按第 11.2 节逐条自检，并把命令与输出写进交付说明。
4. 若第 4.2 节"明确不做"中出现实现冲动，停下来向人类确认，不要自行扩大范围。
