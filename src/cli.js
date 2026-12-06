'use strict';

const fs = require('node:fs');
const readline = require('node:readline/promises');
const netstat = require('./netstat');
const proc = require('./process');
const filter = require('./filter');
const kill = require('./kill');

function invalid(message) {
  const err = new Error(message);
  err.code = 'INVALID_ARGUMENT';
  return err;
}

function parseListArgs(args) {
  const opts = { port: null, name: null, json: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--format') {
      const value = args[++i];
      if (value !== 'json') throw invalid('--format 只支持 json');
      opts.json = true;
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const value = arg === '--port' ? args[++i] : arg.slice(7);
      opts.port = Number(value);
    } else if (arg === '--name' || arg.startsWith('--name=')) {
      opts.name = arg === '--name' ? args[++i] : arg.slice(7);
      if (typeof opts.name !== 'string' || !opts.name) throw invalid('--name 需要进程名片段');
    } else {
      throw invalid(`未知参数：${arg}`);
    }
  }
  if (opts.port !== null && (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535)) {
    throw invalid('--port 需要 1-65535 的整数');
  }
  return opts;
}

function parseKillArgs(args) {
  const opts = { port: null, yes: false };
  for (const arg of args) {
    if (arg === '--yes') opts.yes = true;
    else if (/^\d+$/.test(arg)) opts.port = Number(arg);
    else throw invalid(`未知参数：${arg}`);
  }
  if (opts.port === null || opts.port < 1 || opts.port > 65535) {
    throw invalid('kill 需要端口参数：portx kill <port> [--yes]');
  }
  return opts;
}

function renderTable(listeners) {
  const rows = [['PORT', 'PID', 'PROCESS', 'PROTOCOL', 'CWD / FLAGS']];
  for (const l of listeners) {
    const location = l.cwd || '-';
    const flags = (l.flags || []).length ? ` [${l.flags.join(',')}]` : '';
    rows.push([String(l.port), String(l.pid), l.process || 'unknown', l.protocol, location + flags]);
  }
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((cell, i) => cell.padEnd(widths[i])).join('  ')).join('\n') + '\n';
}

async function readConfirmation(deps) {
  if (deps.input !== undefined) return deps.input;
  if (process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    try {
      return await rl.question('确认终止？请输入 yes 继续：');
    } finally {
      rl.close();
    }
  }
  return fs.readFileSync(0, 'utf8');
}

async function run(argv, deps = {}) {
  const stdout = deps.stdout || ((text) => process.stdout.write(text));
  const stderr = deps.stderr || ((text) => process.stderr.write(text));
  const platform = deps.platform || process.platform;
  const exec = deps.exec;
  const collect = deps.collectListeners || ((options) => netstat.collectListeners(options));
  const decorate = deps.decorate || ((listeners, options) => proc.decorate(listeners, options));

  try {
    const [command, ...args] = argv || [];
    if (command === 'help' || command === '--help' || command === '-h') {
      stdout('portx list [--port N] [--name substr] [--json]\nportx kill <port> [--yes]\n');
      return 0;
    }
    if (command === 'list') {
      const opts = parseListArgs(args);
      const options = { platform };
      if (exec) options.exec = exec;
      const listeners = filter.filterListeners(decorate(collect(options), options), opts);
      stdout(opts.json ? `${JSON.stringify({ listeners })}\n` : renderTable(listeners));
      return 0;
    }
    if (command === 'kill') {
      const opts = parseKillArgs(args);
      const options = { platform };
      if (exec) options.exec = exec;
      const listeners = decorate(collect(options), options);
      const target = listeners.find((l) => l.port === opts.port);
      if (!target) {
        stdout(`${JSON.stringify({ pid: null, port: opts.port, confirmed: false, protected: false, result: 'not-found' })}\n`);
        stderr(`端口 ${opts.port} 没有监听目标。\n`);
        return 1;
      }
      stderr(`即将终止以下目标，请核对 PID 与归属：\n${renderTable([target])}`);
      const input = opts.yes ? 'yes' : await readConfirmation(deps);
      const confirmed = opts.yes || kill.isConfirmed(input);
      const stillListening = () => collect(options)
        .some((l) => l.port === opts.port && l.pid === target.pid);
      const killOptions = {
        pid: target.pid,
        port: opts.port,
        processName: target.process,
        confirmed,
        yes: opts.yes,
        isStillListening: stillListening
      };
      if (deps.terminate) killOptions.terminate = deps.terminate;
      const result = await kill.killTarget(killOptions);
      stdout(`${JSON.stringify(result)}\n`);
      if (result.result === 'refused-protected') {
        stderr(`拒绝：进程 ${target.process || 'unknown'} 在保护名单中。\n`);
        return 1;
      }
      if (result.result === 'failed') {
        if (result.note === 'verify-unavailable') {
          stderr('无法复核端口状态，请勿假定目标已终止，需人工检查。\n');
        } else {
          stderr('终止命令已执行但端口仍在监听，请人工复核。\n');
        }
        return 2;
      }
      if (result.result === 'already-gone') stderr('目标在确认期间已退出，无需终止。\n');
      if (result.result === 'cancelled') stderr('已取消，未终止任何进程。\n');
      return 0;
    }
    throw invalid(`未知子命令：${command || '(空)'}；可用 list / kill`);
  } catch (err) {
    stderr(`${err.message}\n`);
    return err.code === 'INVALID_ARGUMENT' || err.code === 'PLATFORM_UNAVAILABLE' ? 2 : 2;
  }
}

module.exports = { run, parseListArgs, parseKillArgs };
