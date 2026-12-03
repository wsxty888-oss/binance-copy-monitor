// 监控看门狗：检查 monitor.js 是否在跑，没跑则拉起（供计划任务调用）
// 单实例安全：monitor.js 自身带锁，重复拉起会自己退出，不会双开
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const DIR = __dirname;
const LOCK = path.join(DIR, 'monitor.lock');

function pidAlive(pid) {
  if (!pid) return false;
  try {
    const out = execFileSync('tasklist', ['/fi', `PID eq ${pid}`, '/nh'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return /node\.exe/i.test(out);
  } catch { return false; }
}

(async () => {
  // 1) 锁存在且持有者存活 → 已在跑
  if (fs.existsSync(LOCK)) {
    try {
      const owner = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
      if (owner && pidAlive(owner.pid)) {
        console.log(`[watchdog] monitor 已在运行 pid=${owner.pid}，无需拉起`);
        return;
      }
    } catch { /* 锁损坏，按无主处理 */ }
    try { fs.unlinkSync(LOCK); } catch { /* 忽略 */ }
  }

  // 2) 拉起监控（隐藏、追加写 monitor.log，与 start_hidden.cmd 一致）
  const out = fs.openSync(path.join(DIR, 'monitor.log'), 'a');
  const child = spawn(process.execPath, [path.join(DIR, 'monitor.js')], {
    cwd: DIR, detached: true, windowsHide: true,
    stdio: ['ignore', out, out],
  });
  child.unref();
  // watchdog 自日志（Task Scheduler 无控制台，看不到 stdout）
  fs.appendFileSync(path.join(DIR, 'watchdog.log'),
    `[${new Date().toLocaleString('zh-CN', { hour12: false })}] 拉起 monitor pid=${child.pid}\n`);
  child.on('exit', (code, sig) => {
    fs.appendFileSync(path.join(DIR, 'watchdog.log'),
      `[${new Date().toLocaleString('zh-CN', { hour12: false })}] monitor 退出 code=${code} sig=${sig}\n`);
  });
  child.on('error', (e) => {
    fs.appendFileSync(path.join(DIR, 'watchdog.log'),
      `[${new Date().toLocaleString('zh-CN', { hour12: false })}] spawn 错误: ${e.message}\n`);
  });
  console.log(`[watchdog] ${new Date().toLocaleString('zh-CN', { hour12: false })} 拉起 monitor pid=${child.pid}`);
  // 短暂观察：若 3 秒内退出且是锁冲突/报错，打印原因
  setTimeout(() => { try { process.exit(0); } catch { /* 忽略 */ } }, 3000);
})().catch(e => { console.error('[watchdog] 异常:', e.message); process.exit(1); });
