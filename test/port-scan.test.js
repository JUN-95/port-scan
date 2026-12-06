'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const netstat = require('../src/netstat');
const proc = require('../src/process');
const filter = require('../src/filter');
const kill = require('../src/kill');

const BIN = path.resolve(__dirname, '../bin/portx.js');

const WIN_FIXTURE = [
  '',
  '活动连接',
  '',
  '  协议  本地地址          外部地址        状态           PID',
  '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1836',
  '  TCP    [::]:5173              [::]:0                 LISTENING       4242',
  '  TCP    127.0.0.1:6000         0.0.0.0:0              TIME_WAIT       0',
  '  UDP    0.0.0.0:5353           *:*                                    1836'
].join('\n');

const SS_FIXTURE = [
  'State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process',
  'LISTEN 0      128    0.0.0.0:4173       0.0.0.0:*        users:(("node",pid=1234,fd=18))',
  'LISTEN 0      128    [::]:80            [::]:*           users:(("nginx",pid=99,fd=6))'
].join('\n');

const LSOF_FIXTURE = [
  'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME',
  'node 1234 user 18u IPv4 0x1 0t0 TCP *:4173 (LISTEN)'
].join('\n');

const TASKLIST_FIXTURE = [
  '"System Idle Process","0","Services","0","8 K"',
  '"csrss.exe","1244","Services","0","7,128 K"',
  '"node.exe","1234","Console","1","52,000 K"'
].join('\n');

function startLocalServer() {
  const code = "const s=require('http').createServer((q,r)=>r.end('ok'));s.listen(0,'127.0.0.1',()=>{process.stdout.write(process.pid+':'+s.address().port+'\\n');});";
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    const timer = setTimeout(() => reject(new Error('local server did not start in time')), 5000);
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const m = buf.match(/(\d+):(\d+)/);
      if (m && !child.__resolved) {
        child.__resolved = true;
        clearTimeout(timer);
        resolve({ child, pid: Number(m[1]), port: Number(m[2]) });
      }
    });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

test('PS-01 Windows netstat fixture 解析为 Listener，跳过 TIME_WAIT/UDP', () => {
  const list = netstat.parseListeners(WIN_FIXTURE, 'win32');
  assert.equal(list.length, 2);
  assert.deepEqual(list[0], { port: 135, pid: 1836, process: null, cmd: null, cwd: null, protocol: 'tcp', flags: [] });
  assert.equal(list[1].port, 5173);
  assert.equal(list[1].pid, 4242);
});

test('PS-02 Unix ss fixture 解析端口、PID 与进程名', () => {
  const list = netstat.parseSs(SS_FIXTURE);
  const byPort = new Map(list.map((l) => [l.port, l]));
  assert.equal(list.length, 2);
  assert.equal(byPort.get(4173).pid, 1234);
  assert.equal(byPort.get(4173).process, 'node');
  assert.equal(byPort.has(80), true);
});

test('PS-03 Unix lsof fixture 解析端口、PID 与进程名', () => {
  const list = netstat.parseLsof(LSOF_FIXTURE);
  assert.equal(list.length, 1);
  assert.equal(list[0].port, 4173);
  assert.equal(list[0].pid, 1234);
  assert.equal(list[0].process, 'node');
});

test('PS-04 tasklist CSV 映射 PID 到进程名', () => {
  const map = proc.parseTasklist(TASKLIST_FIXTURE);
  assert.equal(map.get(1244), 'csrss.exe');
  assert.equal(map.get(1234), 'node.exe');
  assert.equal(map.has(0), true);
});

test('PS-05 命令行环境变量值被截断，普通参数保留', () => {
  const out = proc.sanitizeCmd('node server.js API_TOKEN=supersecretvalue123 --port=4173');
  assert.equal(out, 'node server.js API_TOKEN=*** --port=4173');
});

test('PS-06 启动目录只能从脚本路径推断并带标记', () => {
  const cmd = String.raw`"C:\Program Files\nodejs\node.exe" "E:\repo\server.js"`;
  const got = proc.inferCwd(cmd);
  assert.equal(got.cwd, 'E:\\repo');
  assert.ok(got.flags.includes('cwd-inferred'));
  const unknown = proc.inferCwd('node -e console.log(1)');
  assert.equal(unknown.cwd, null);
  assert.ok(unknown.flags.includes('unknown-cwd'));
});

test('PS-07 端口与进程名过滤互不干扰', () => {
  const listeners = [
    { port: 4173, pid: 1, process: 'node.exe', cmd: '', cwd: null, protocol: 'tcp', flags: [] },
    { port: 8080, pid: 2, process: 'java.exe', cmd: '', cwd: null, protocol: 'tcp', flags: [] },
    { port: 4174, pid: 3, process: 'NODE.EXE', cmd: '', cwd: null, protocol: 'tcp', flags: [] }
  ];
  assert.deepEqual(filter.filterListeners(listeners, { port: 4173 }).map((x) => x.pid), [1]);
  assert.deepEqual(filter.filterListeners(listeners, { name: 'node' }).map((x) => x.pid), [1, 3]);
  assert.equal(filter.filterListeners(listeners, { port: 9999 }).length, 0);
});

test('PS-08 保护名单按去后缀小写名匹配', () => {
  assert.equal(kill.isProtected('csrss.exe'), true);
  assert.equal(kill.isProtected('SVCHOST'), true);
  assert.equal(kill.isProtected('node.exe'), false);
});

test('PS-09 二次确认只接受完整 yes', () => {
  assert.equal(kill.isConfirmed('yes\n'), true);
  assert.equal(kill.isConfirmed('y\n'), false);
  assert.equal(kill.isConfirmed(''), false);
});

test('PS-10 受保护目标拒绝终止且不调用 terminate', async () => {
  let called = false;
  const result = await kill.killTarget({
    pid: 1244, port: 445, processName: 'csrss.exe', confirmed: true,
    isStillListening: () => true, terminate: () => { called = true; }
  });
  assert.equal(result.result, 'refused-protected');
  assert.equal(called, false);
});

test('PS-11 确认期间进程退出标 already-gone，不报错', async () => {
  let called = false;
  const result = await kill.killTarget({
    pid: 99999, port: 4173, processName: 'node.exe', confirmed: true,
    isStillListening: () => false, terminate: () => { called = true; }
  });
  assert.equal(result.result, 'already-gone');
  assert.equal(called, false);
});

test('PS-12 未确认直接取消，不终止进程', async () => {
  let called = false;
  const result = await kill.killTarget({
    pid: 1, port: 4173, processName: 'node.exe', confirmed: false,
    isStillListening: () => true, terminate: () => { called = true; }
  });
  assert.equal(result.result, 'cancelled');
  assert.equal(called, false);
});

test('PS-13 不支持的平台命令不可用退出 2', () => {
  assert.throws(() => netstat.collectListeners({ platform: 'plan9', exec: () => '' }), (err) => {
    assert.equal(err.code, 'PLATFORM_UNAVAILABLE');
    return true;
  });
});

test('PS-14 真实本地监听端口可被 list 定位（真实 netstat + node 服务）', async (t) => {
  const server = await startLocalServer();
  t.after(() => server.child.kill());
  const run = spawnSync(process.execPath, [BIN, 'list', '--port', String(server.port), '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);
  assert.equal(out.listeners.length, 1);
  assert.equal(out.listeners[0].port, server.port);
  assert.equal(out.listeners[0].pid, server.pid);
  assert.match(out.listeners[0].process, /node/i);
  for (const key of ['port', 'pid', 'process', 'cmd', 'cwd', 'protocol', 'flags']) {
    assert.ok(Object.hasOwn(out.listeners[0], key), `missing ${key}`);
  }
});

test('PS-15 取消 kill 保持目标进程存活，输出 KillAction', async (t) => {
  const server = await startLocalServer();
  t.after(() => server.child.kill());
  const run = spawnSync(process.execPath, [BIN, 'kill', String(server.port)], { input: 'no\n', encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).result, 'cancelled');
  assert.equal(server.child.exitCode, null);
});

test('PS-16 不存在的端口 kill 退出 1', () => {
  const run = spawnSync(process.execPath, [BIN, 'kill', '65534'], { input: 'yes\n', encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.equal(JSON.parse(run.stdout).result, 'not-found');
});

test('PS-17 非法参数退出 2 且 stdout 无结构化结果', () => {
  const run = spawnSync(process.execPath, [BIN, 'frobnicate'], { encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.equal(run.stdout.trim(), '');
});

test('PS-19 --yes 走非强制终止；控制台进程拒绝时如实报 failed，不偷偷用 /F', async (t) => {
  const server = await startLocalServer();
  t.after(() => { if (server.child.exitCode === null) server.child.kill(); });
  const run = spawnSync(process.execPath, [BIN, 'kill', String(server.port), '--yes'], { encoding: 'utf8', input: '' });
  const result = JSON.parse(run.stdout);
  assert.ok(['killed', 'failed'].includes(result.result));
  if (result.result === 'failed') {
    assert.equal(run.status, 2);
    assert.equal(result.note, 'terminate-unavailable');
    assert.equal(server.child.exitCode, null, '非强制终止失败时进程必须仍在');
  } else {
    assert.equal(run.status, 0);
    assert.equal(server.child.exitCode !== null, true);
  }
  assert.doesNotMatch(run.stderr, /\/F\b/);
});

test('PS-18 只读 list 重复执行输出一致', async (t) => {
  const server = await startLocalServer();
  t.after(() => server.child.kill());
  const args = [BIN, 'list', '--port', String(server.port), '--json'];
  const a = spawnSync(process.execPath, args, { encoding: 'utf8' });
  const b = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(a.status, 0);
  assert.equal(b.status, 0);
  assert.deepEqual(JSON.parse(a.stdout), JSON.parse(b.stdout));
});

test('PS-20 parseListeners 在 Unix 平台能识别 lsof 输出', () => {
  const list = netstat.parseListeners(LSOF_FIXTURE, 'linux');
  assert.equal(list.length, 1);
  assert.equal(list[0].port, 4173);
  assert.equal(list[0].pid, 1234);
});

test('PS-21 进程名未知时仍按系统 PID 与完整路径拒绝终止', async () => {
  assert.equal(kill.isProtected('C:\\Windows\\System32\\svchost.exe'), true);
  let called = false;
  const result = await kill.killTarget({
    pid: 4, port: 80, processName: null, yes: true,
    isStillListening: () => true, terminate: () => { called = true; }
  });
  assert.equal(result.result, 'refused-protected');
  assert.equal(result.protected, true);
  assert.equal(called, false);
});

test('PS-22 复检失败不得误报 killed', async () => {
  let calls = 0;
  const result = await kill.killTarget({
    pid: 4242, port: 8080, processName: 'node.exe', yes: true,
    isStillListening: () => {
      calls += 1;
      if (calls === 2) throw new Error('collect failed');
      return true;
    },
    terminate: () => {}
  });
  assert.equal(result.result, 'failed');
  assert.equal(result.note, 'verify-unavailable');
});

test('PS-23 CLI 复检失败退出 2 且报告 verify-unavailable', async () => {
  const cli = require('../src/cli');
  let calls = 0;
  let output = '';
  const listeners = [{ port: 8080, pid: 2147483640, process: 'node.exe', protocol: 'tcp', cmd: null, cwd: null, flags: [] }];
  const code = await cli.run(['kill', '8080'], {
    platform: 'test',
    collectListeners: () => {
      calls += 1;
      if (calls === 3) throw new Error('collect failed');
      return listeners;
    },
    decorate: (list) => list,
    terminate: () => {},
    input: 'yes',
    stdout: (text) => { output += text; },
    stderr: () => {}
  });
  assert.equal(code, 2);
  assert.equal(JSON.parse(output).note, 'verify-unavailable');
});
