# 技术设计：端口/进程占用扫描器

> 定位：顺手做 · 开发量小，天花板较低，适合练手或补位
> 文档类型：技术设计文档 · 读者：开发者与维护者 · 语言：中文
> 提示词版本见 `tool-ideas/port-scan/PROMPT.md`。本文描述"怎么设计与验证"，提示词描述"让 AI 怎么实现"。

## 1. 概述

### 1.1 一句话目标

扫描本机监听端口，关联 PID、进程名与启动目录，提供"确认后终止"的安全操作，替代零散的 netstat/taskkill 组合。

### 1.2 痛点

- 启动本地服务发现端口被占，要手动 netstat 找 PID 再 taskkill，步骤多且容易杀错。
- 同一台机器上多个项目残留后台进程，分不清哪个属于哪个项目。
- 系统自带命令输出格式在不同平台上不一致。

### 1.3 差异化来源

系统命令体验差；第三方 GUI 工具多为商业软件或功能过重。

## 2. 需求边界

### 2.1 必须实现（MVP）

1. 列出 LISTENING 端口 + PID + 进程名 + 命令行 + 启动目录（尽力而为）
1. 按端口或进程名过滤，支持 --json 输出
1. kill <port> 必须先展示目标详情并要求二次确认（--yes 仅在显式传入时跳过交互）
1. 平台适配：Windows 用 netstat/tasklist，Unix 用 ss/lsof
1. 内置保护名单：系统关键进程名不允许终止

### 2.2 非目标（明确不做）

- 不扫描远程主机
- 不强制终止进程
- 不常驻后台
- 不做流量分析

边界判定原则：任何写操作、联网上传、自动安装、自动执行生成物，都不在 MVP 内；需要时另立任务并先过安全确认。

## 3. 架构与模块

| 模块 | 职责 |
| --- | --- |
| src/netstat.js | 采集监听端口表并归一化 |
| src/process.js | PID → 进程名/命令行/启动目录 |
| src/filter.js | 端口与进程名过滤 |
| src/kill.js | 二次确认 + 保护名单 + 终止 |
| src/cli.js | list / kill 子命令 |

架构约束：与 FormatHub 同构（Node.js 18+ / CommonJS / 单命令单任务）；模块之间只通过第 4 节的数据结构传递，不共享隐式全局状态。

## 4. 数据模型

| 结构 | 职责 | 字段 |
| --- | --- | --- |
| Listener | 一条监听记录 | port, pid, process, cmd, cwd, protocol |
| KillAction | 一次终止动作 | pid, port, confirmed, protected, result |

字段约定：
- 时间统一用 ISO 8601 字符串，带时区偏移；内部计算用 UTC。
- 路径统一用绝对路径字符串，由 `path.resolve` 生成，禁止拼接硬编码盘符。
- 任何可能含敏感值的字段都标记为 sensitive，渲染层负责遮蔽（见第 8 节）。

## 5. 接口设计

```text
portx list [--port 4173] [--name node] [--json]
portx kill <port> [--yes]
exit 0 = 成功；exit 1 = 目标不存在或受保护；exit 2 = 平台命令不可用
```

接口纪律：
- 退出码语义固定：0 成功、1 有命中/有违规、2 输入或环境错误。
- stdout 只输出结构化结果；警告、进度、人工审批提示一律走 stderr。
- 支持 `--format json` 的机器可读输出，字段与第 4 节一致。

## 6. 关键算法

1. 探测平台，选择 netstat -ano / ss -ltnp / lsof -nP -iTCP -sTCP:LISTEN
1. 解析输出到统一 Listener 结构，按端口升序
1. 对每个 PID 查询进程信息；启动目录获取失败时留空并标记 unknown，不臆测
1. 过滤后渲染；kill 前先打印完整目标详情
1. 检查保护名单，命中则拒绝；未传 --yes 时读取 stdin 确认

算法纪律：不臆测缺失信息；信息不足时返回 unknown 并在报告中标注，禁止用默认值静默填充后当作事实。

## 7. 失败模式与处置

| 失败场景 | 处置档位与动作 |
| --- | --- |
| 平台命令不可用 | 拒绝，提示安装对应工具 |
| 权限不足读取进程信息 | 放行+标记 unknown-cwd |
| 目标进程在确认期间已退出 | 放行+标记 already-gone，不报错 |
| PID 命中保护名单 | 拒绝终止并说明原因 |

档位定义：
- **拒绝**：阻断当前项并报错，不产出部分结果（用于语法错误、缺依赖、非法输入）。
- **放行 + 标记**：继续产出，但结果中显著标注，供下游消费（用于缺字段、超时、未知类型）。
- **汇总上报**：在报告末尾统一列出，不逐条中断流程（用于批量处理中的局部失败）。

禁止：整批因单条失败静默中止；全部降级为警告而无"拒绝"档。

## 8. 安全与隐私

- kill 默认必须二次确认；--yes 仅在用户显式传入时生效
- 保护名单覆盖系统关键进程（如 csrss、wininit、launchd、systemd）
- list 为只读命令，不修改任何进程状态
- 不把命令行中的环境变量值完整输出（按 = 截断敏感项）

威胁面小结：本工具处理的文件/日志/配置可能含凭据；主要风险是"输出侧泄露"与"越权写操作"。缓解手段是默认只读、默认掩码、写操作显式授权与二次确认。

## 9. 测试策略

### 9.1 必测用例

| 用例 | 预期 |
| --- | --- |
| 固定 netstat 输出 fixture | 解析为正确 Listener 列表 |
| --port 过滤 | 只返回匹配端口 |
| 目标进程已退出 | 标记 already-gone，退出码 0 |
| 保护名单 PID | 拒绝 kill，退出码 1 |
| 启动一个真实本地服务后 list | 能看到该端口与 node 进程 |

### 9.2 分层验证

1. 单元测试：纯函数（解析、归一、规则判定、渲染）用 `node --test` 覆盖正常态与异常态。
2. 集成测试：真实输入文件 → 命令执行 → 退出码与输出断言。
3. 边界/反例：至少一条"看起来像命中但不该命中"的反例，防止规则过宽。
4. 幂等：写回类命令重复执行结果一致；只读类命令重复执行输出一致。
5. 全量回归：与 FormatHub 同仓库时须跑 `npm test` 与 `npm run check`，确认无新增失败。

## 10. 路线图

| 阶段 | 范围 |
| --- | --- |
| M0 | Windows list + JSON 输出 |
| M1 | Unix 适配 + 过滤 |
| M2 | kill + 确认 + 保护名单 |
| M3 | 与 FormatHub 的 stop-server.bat 联动（可选） |

M0 是可验证最小闭环；后续阶段必须在前一阶段有真实使用证据后才启动。插件化、多厂商扩展等"未来可能"不得提前实现。

## 11. 已知限制

- 启动目录属于尽力而为，权限不足时为空
- 不处理 UDP 与 TIME_WAIT 状态
- 不跨机器扫描

限制必须在 README 中逐条披露，禁止在 UI 或输出中宣称未实现的能力。

## 12. 资料来源

- 本会话上一轮「云计算开发效率工具栈」与「自造小工具机会矩阵」结论（2026-12-01）
- FormatHub 项目约定：.ai-memory/project_memory.md（检测可用≠能格式化、本地优先、零账号）
- 行业资料（外部检索，2026-12-01 访问，博客类来源仅作方向参考，非权威统计）：
-   - devhunt.org/free-alternatives：付费工具与开源替代对照
-   - ossalt.com/blog/open-source-devops-stack-complete-guide-2026：开源 DevOps 栈
-   - wpnews.pro/news/agentic-ai-security-starts-before-production：AI Agent 云访问调查摘要
-   - blog.nearsmarter.com/ai-infrastructure-debt-why-devops-teams-are-drowning-in-2026/：IaC 审查与成本治理数据
-   - techresolve.blog/2026/03/09/whats-your-biggest-pain-point-deploying-web-apps：环境变量漂移案例
-   - daily.dev/posts/why-it-worked-on-my-machine-still-happens-in-2026-wu83ivzac：环境漂移成本估算

资料性质声明：行业调查与博客数据仅用于说明痛点方向与优先级，不作为本工具功能正确性的依据；本设计的所有功能判据以第 2、6、7、9 节为准。
