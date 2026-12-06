'use strict';

const { execFileSync } = require('node:child_process');

const PROTECTED = new Set([
  'csrss', 'wininit', 'winlogon', 'smss', 'services', 'lsass', 'svchost',
  'system', 'system idle process', 'registry', 'launchd', 'systemd', 'init'
]);

// 进程名可能因为 tasklist / CIM 不可用而缺失，关键系统 PID 必须独立兜底。
const PROTECTED_PIDS = new Set([0, 1, 4]);

function baseName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/^['"]|['"]$/g, '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/\.exe$/, '');
}

function isProtected(name, pid) {
  if (Number.isInteger(pid) && PROTECTED_PIDS.has(pid)) return true;
  return PROTECTED.has(baseName(name));
}

function isConfirmed(input) {
  return String(input || '').trim().toLowerCase() === 'yes';
}

function defaultTerminate(pid) {
  if (process.platform === 'win32') {
    execFileSync('taskkill', ['/PID', String(pid)], {
      encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
  } else {
    process.kill(pid, 'SIGTERM');
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function action(pid, port, result, extra = {}) {
  return {
    pid: pid ?? null,
    port: port ?? null,
    confirmed: false,
    protected: false,
    result,
    ...extra
  };
}

async function killTarget(options = {}) {
  const {
    pid, port, processName, confirmed, yes = false,
    isStillListening, terminate = defaultTerminate
  } = options;

  if (!confirmed && !yes) return action(pid, port, 'cancelled');
  if (isProtected(processName, pid)) {
    return action(pid, port, 'refused-protected', { protected: true });
  }
  if (!Number.isInteger(pid) || pid <= 0) return action(pid, port, 'not-found');
  if (typeof isStillListening !== 'function') {
    throw new Error('killTarget 需要 isStillListening 回调');
  }
  // 复检不可用时一律按失败处理，不能把“查不到”当成“已终止”或“已退出”。
  const checkListening = () => {
    try {
      return { ok: true, listening: Boolean(isStillListening()) };
    } catch {
      return { ok: false, listening: false };
    }
  };
  const before = checkListening();
  if (!before.ok) return action(pid, port, 'failed', { note: 'verify-unavailable' });
  if (!before.listening) return action(pid, port, 'already-gone');

  try {
    await terminate(pid, processName);
  } catch {
    return action(pid, port, 'failed', { note: 'terminate-unavailable' });
  }
  await wait(250);
  const after = checkListening();
  if (!after.ok) return action(pid, port, 'failed', { note: 'verify-unavailable' });
  return action(pid, port, after.listening ? 'failed' : 'killed', { confirmed: true });
}

module.exports = {
  PROTECTED,
  PROTECTED_PIDS,
  isProtected,
  isConfirmed,
  killTarget
};
