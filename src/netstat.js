'use strict';

const { execFileSync } = require('node:child_process');

function platformError(platform) {
  const err = new Error(`平台命令不可用：不支持的平台 ${platform || 'unknown'}（Windows 需要 netstat/tasklist，Unix 需要 ss 或 lsof）`);
  err.code = 'PLATFORM_UNAVAILABLE';
  return err;
}

function defaultExec(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
}

function portFromAddress(address) {
  const m = String(address || '').match(/:(\d+)\]?$/);
  return m ? Number(m[1]) : null;
}

function makeListener(port, pid, protocol, processName) {
  return {
    port,
    pid,
    process: processName || null,
    cmd: null,
    cwd: null,
    protocol: protocol || 'tcp',
    flags: []
  };
}

function parseWindows(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 5) continue;
    const protocol = parts[0].toLowerCase();
    if (protocol !== 'tcp' && protocol !== 'tcp6') continue;
    const state = parts[3].toUpperCase();
    const pid = Number(parts[parts.length - 1]);
    if (state !== 'LISTENING' || !Number.isInteger(pid)) continue;
    const port = portFromAddress(parts[1]);
    if (!Number.isInteger(port)) continue;
    out.push(makeListener(port, pid, protocol));
  }
  return sortByPort(out);
}

function parseSs(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!/^LISTEN\b/.test(line)) continue;
    const parts = line.split(/\s+/);
    const local = parts[3] || '';
    const port = portFromAddress(local);
    if (!Number.isInteger(port)) continue;
    const m = line.match(/"([^"]+)",pid=(\d+)/) || line.match(/pid=(\d+)/);
    const pid = m && m[2] ? Number(m[2]) : m && m[1] ? Number(m[1]) : null;
    const processName = m && m[1] && m[2] ? m[1] : null;
    out.push(makeListener(port, pid, 'tcp', processName));
  }
  return sortByPort(out);
}

function parseLsof(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^COMMAND\b/.test(line)) continue;
    const m = line.match(/\bTCP\s+(\S+)\s+\(LISTEN\)/);
    if (!m) continue;
    const parts = line.split(/\s+/);
    const pid = Number(parts[1]);
    const port = portFromAddress(m[1]);
    if (!Number.isInteger(pid) || !Number.isInteger(port)) continue;
    out.push(makeListener(port, pid, 'tcp', parts[0]));
  }
  return sortByPort(out);
}

function sortByPort(list) {
  return list.sort((a, b) => a.port - b.port || a.pid - b.pid);
}

function usableListenerList(list) {
  return list.length > 0 && list.some((item) => Number.isInteger(item.pid));
}

function parseListeners(text, platform) {
  if (platform === 'win32') return parseWindows(text);
  if (platform === 'linux' || platform === 'darwin') {
    const fromSs = parseSs(text);
    return usableListenerList(fromSs) ? fromSs : parseLsof(text);
  }
  throw platformError(platform);
}

function collectListeners(options = {}) {
  const platform = options.platform || process.platform;
  const exec = options.exec || defaultExec;
  if (platform === 'win32') {
    try {
      return parseWindows(exec('netstat', ['-ano']));
    } catch (err) {
      const wrapped = platformError('netstat');
      wrapped.cause = err.message;
      throw wrapped;
    }
  }
  if (platform === 'linux' || platform === 'darwin') {
    let fromSs = [];
    let ssErr = null;
    try {
      fromSs = parseSs(exec('ss', ['-ltnp']));
    } catch (err) {
      ssErr = err;
    }
    if (usableListenerList(fromSs)) return fromSs;
    try {
      const fromLsof = parseLsof(exec('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN']));
      return usableListenerList(fromLsof) ? fromLsof : fromSs;
    } catch (lsofErr) {
      if (ssErr) {
        const wrapped = platformError('ss/lsof');
        wrapped.cause = `${ssErr.message} / ${lsofErr.message}`;
        throw wrapped;
      }
      return fromSs;
    }
  }
  throw platformError(platform);
}

module.exports = {
  parseListeners,
  parseWindows,
  parseSs,
  parseLsof,
  collectListeners,
  portFromAddress,
  sortByPort
};
