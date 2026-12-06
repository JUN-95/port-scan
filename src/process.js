'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function defaultExec(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
}

function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (ch === ',' && !quoted) {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

function parseTasklist(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const fields = parseCsvLine(line);
    if (fields.length < 2) continue;
    const pid = Number(fields[1]);
    if (Number.isInteger(pid)) map.set(pid, fields[0]);
  }
  return map;
}

function sanitizeCmd(cmd) {
  if (typeof cmd !== 'string' || !cmd) return '';
  return cmd.replace(/(^|\s)([A-Za-z_][A-Za-z0-9_]*)=(\S+)/g, '$1$2=***');
}

function inferCwd(cmd) {
  if (typeof cmd !== 'string' || !cmd) return { cwd: null, flags: ['unknown-cwd'] };
  const match = cmd.match(/[A-Za-z]:\\[^\s"']+\.(?:js|cjs|mjs|ts)|\/[^\s"']+\.(?:js|cjs|mjs|ts)/);
  if (!match) return { cwd: null, flags: ['unknown-cwd'] };
  const token = match[0];
  const cwd = token.includes('\\') ? path.win32.dirname(token) : path.posix.dirname(token);
  return { cwd, flags: ['cwd-inferred'] };
}

function cimCommandLines(pids, exec) {
  if (!pids.length) return new Map();
  const script = `$pids = @(${pids.join(',')}); Get-CimInstance Win32_Process | Where-Object { $pids -contains $_.ProcessId } | ForEach-Object { "$($_.ProcessId) :: $($_.CommandLine)" }`;
  const raw = exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
  const map = new Map();
  for (const line of String(raw || '').split(/\r?\n/)) {
    const idx = line.indexOf(' :: ');
    if (idx < 0) continue;
    const pid = Number(line.slice(0, idx).trim());
    if (Number.isInteger(pid)) map.set(pid, line.slice(idx + 4).trim());
  }
  return map;
}

function procCmdlines(pids) {
  const map = new Map();
  for (const pid of pids) {
    try {
      const raw = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      map.set(pid, raw.split('\0').filter(Boolean).join(' '));
    } catch {
      // 权限不足或进程已退出：保持 unknown，不臆测
    }
  }
  return map;
}

function decorate(listeners, options = {}) {
  const platform = options.platform || process.platform;
  const exec = options.exec || defaultExec;
  const pids = [...new Set(listeners.map((l) => l.pid).filter((pid) => Number.isInteger(pid) && pid > 0))];

  let names = new Map();
  let cmdlines = new Map();
  let cmdUnavailable = false;

  if (platform === 'win32') {
    try {
      names = parseTasklist(exec('tasklist', ['/FO', 'CSV', '/NH']));
    } catch {
      names = new Map();
    }
    try {
      cmdlines = cimCommandLines(pids, exec);
    } catch {
      cmdUnavailable = true;
    }
  } else {
    cmdlines = procCmdlines(pids);
  }

  return listeners.map((listener) => {
    const flags = [...(listener.flags || [])];
    const rawCmd = cmdlines.get(listener.pid) || '';
    const cmd = sanitizeCmd(rawCmd);
    if (!rawCmd && platform === 'win32') flags.push('cmd-unavailable');
    const inferred = inferCwd(rawCmd);
    flags.push(...inferred.flags);
    if (cmdUnavailable && !flags.includes('cmd-unavailable')) flags.push('cmd-unavailable');
    return {
      ...listener,
      process: listener.process || names.get(listener.pid) || null,
      cmd: cmd || null,
      cwd: inferred.cwd,
      flags
    };
  });
}

module.exports = {
  parseCsvLine,
  parseTasklist,
  sanitizeCmd,
  inferCwd,
  decorate,
  cimCommandLines
};
