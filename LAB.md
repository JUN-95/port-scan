# 实验手册：portx（端口/进程占用扫描器）

> 工具成熟度：**未实现**。本目录目前只有 `PROMPT.md` / `TECH.md` 规格，没有可执行代码。
> 下方"规格命令"区块的命令**仅作设计展示，不可运行**；真正能跑的是"手工等价实验"。
> 规格来源：`PROMPT.md:58-62`（接口契约）、`TECH.md:68-72`（退出码）。

## 0. 这个实验能让你认识到什么

1. **端口占用排查的日常痛点**：本地服务起不来，要手动 netstat 找 PID 再 taskkill，步骤多且容易杀错进程（`PROMPT.md:15-17`）。
2. **它是标准命令的封装**：采集用 `netstat -ano`（Windows）/ `ss -ltnp`（Unix），进程信息用 `tasklist`——核心判断完全可以手工等价（`PROMPT.md:66` / `TECH.md:81`）。
3. **两道安全设计**：保护名单（csrss / wininit / launchd / systemd）命中则拒绝 kill（`PROMPT.md:86`）；kill 前要二次确认，`--yes` 只有显式传入才跳过（`PROMPT.md:29,85`）。
4. **敏感信息防护**：命令行按 `=` 截断环境变量值，避免把密钥打出来（`PROMPT.md:88`）。

预计耗时：10 分钟。难度：入门。

## 1. 前置条件

| 项 | 要求 | 本机实测 |
| --- | --- | --- |
| Node.js | 起一个测试监听进程 | ✅ v22.22.2 |
| OS 命令 | Windows: `netstat` / `tasklist`；Unix: `ss` / `lsof` | Windows 环境实测可用 |

**重要安全声明**：本实验**只起一个自己创建的 node 测试服务器并查询端口**，不 kill 任何系统进程。 kill 部分只做"保护名单判断"的静态演示，**不执行真实终止**。

## 2. 规格命令（设计展示，尚未实现，不可运行）

```bash
# 来自 PROMPT.md:59-60，当前没有实现
portx list [--port 4173] [--name node] [--json]
portx kill <port> [--yes]
```

退出码：`0` = 成功；`1` = 目标不存在或受保护；`2` = 平台命令不可用（`PROMPT.md:61`）。

**规格不一致点**：接口契约块用 `--json`（`PROMPT.md:59`），但接口纪律泛化写 `--format json`（`TECH.md:77`）。以接口契约块的 `--json` 为准。

## 3. 手工等价实验

### 实验 A：起一个测试监听端口

**步骤 A1**：后台起一个 node HTTP 服务监听 4173。

```bash
LAB=$(mktemp -d)
cat > "$LAB/server.js" <<'EOF'
require('http').createServer((req, res) => res.end('ok')).listen(4173, () => console.log('listening 4173'));
EOF
node "$LAB/server.js" > "$LAB/server.log" 2>&1 &
SERVER_PID=$!
sleep 1
cat "$LAB/server.log"
echo "测试进程 PID=$SERVER_PID"
```

**预期**：`listening 4173`，并打印一个 PID。记住这个 PID，实验结束要清理。

### 实验 B：用 netstat 查端口（等价 `portx list --port 4173`）

**步骤 B1**：Windows 下查监听。

```bash
netstat -ano | grep ':4173' | grep LISTENING
```

**预期输出**（格式因系统而异，要点是最后一列 PID）：

```text
TCP    0.0.0.0:4173    0.0.0.0:0    LISTENING    12345
```

最后一列 PID 应与 `$SERVER_PID` 一致。这就是工具 `portx list --port 4173` 内部做的事（`PROMPT.md:66`）。

**步骤 B2**：用 tasklist 查进程名（等价工具关联 PID → 进程名）。

```bash
tasklist | grep -i node | head -5
```

**预期**：看到 node.exe 的进程，PID 与上一步一致。

**步骤 B3（Unix 用户）**：如果不在 Windows，用 `ss`：

```bash
ss -ltnp | grep ':4173'    # 或 lsof -nP -iTCP:4173 -sTCP:LISTEN
```

### 实验 C：保护名单判断（静态演示，不真 kill）

**步骤 C1**：理解为什么要有保护名单。

```bash
cat > "$LAB/protect.js" <<'EOF'
const PROTECTED = ['csrss', 'wininit', 'launchd', 'systemd', 'svchost'];
const target = process.argv[2] || 'node';
if (PROTECTED.some(p => target.toLowerCase().includes(p))) {
  console.log(`拒绝：${target} 在保护名单中`);
  process.exit(1);   // 对应工具退出码 1 = 受保护
}
console.log(`允许：${target} 不在保护名单中（本演示不执行 kill）`);
process.exit(0);
EOF
node "$LAB/protect.js" csrss; echo "csrss 退出码=$?"
node "$LAB/protect.js" node; echo "node 退出码=$?"
```

**预期输出**：

```text
拒绝：csrss 在保护名单中
csrss 退出码=1
允许：node 不在保护名单中（本演示不执行 kill）
node 退出码=0
```

**观察点**：保护名单命中 → 退出码 1，对应工具的"目标受保护"契约（`PROMPT.md:99`）。这一步纯字符串判断，**没有终止任何进程**。

### 实验 D：理解二次确认与敏感值截断

**步骤 D1**：规格要求 kill 前读 stdin 二次确认（`PROMPT.md:70`），`--yes` 仅显式传入才跳过（`PROMPT.md:85`）。手工模拟确认逻辑：

```bash
printf 'n\n' | grep -qi '^y' && echo "确认终止" || echo "已取消（安全默认）"
printf 'y\n' | grep -qi '^y' && echo "确认终止（本演示不执行）" || echo "已取消"
```

**预期**：第一行 `已取消（安全默认）`，第二行 `确认终止（本演示不执行）`。

**步骤 D2**：敏感值截断演示。工具把命令行里 `=` 后的值截断（`PROMPT.md:88`）：

```bash
echo 'node server.js API_TOKEN=supersecretvalue123 --port 4173' | sed -E 's/=([^ ]+)/=***/g'
```

**预期**：`node server.js API_TOKEN=*** --port 4173`——值被遮盖，避免泄露。

## 4. 排错清单

| 现象 | 原因 | 解决 |
| --- | --- | --- |
| `portx` 命令不存在 | 工具未实现 | 用 netstat/tasklist 手工等价；等实现后再跑规格命令 |
| netstat 看不到 4173 | 测试进程没起来或端口被占 | 看 `server.log`；换一个未占用端口 |
| 实验结束端口还占着 | 测试进程没清理 | 执行下面清理步骤的 `kill $SERVER_PID` |
| `--json` vs `--format json` | 规格内部不一致 | 以接口契约块 `--json` 为准 |

## 5. 清理

```bash
kill $SERVER_PID 2>/dev/null && echo "测试服务器已停止"
rm -rf "$LAB"
netstat -ano | grep ':4173' | grep LISTENING || echo "4173 已释放 ✅"
cd "E:/Tools/tool-ideas"
```

## 6. 边界与诚实声明

- `portx` 命令、`Listener` / `KillAction` 数据契约全部来自规格，**当前没有实现**（`PROMPT.md:53-62`）。
- 手工命令就是工具封装的系统命令本身；工具的增量价值是跨平台格式归一化、cwd 关联、unknown 标记、保护名单与确认流程（`PROMPT.md:68,86-88`）。
- 本实验**没有终止任何进程**；`kill` 部分只做判断逻辑演示。真实 kill 有风险，务必确认 PID 归属。
- 启动目录（cwd）获取失败时工具留空并标 unknown，不臆测（`PROMPT.md:68`）。

## 7. 资料来源

- `port-scan/PROMPT.md:15-17`：端口排查痛点。
- `port-scan/PROMPT.md:53-62`：数据契约与接口契约。
- `port-scan/PROMPT.md:66` / `TECH.md:81`：netstat/ss/lsof 采集命令。
- `port-scan/PROMPT.md:85-88`：二次确认、`--yes`、保护名单、敏感值截断。
- `port-scan/TECH.md:68-72`：退出码。
