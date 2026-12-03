// 币安跟单信号监控 - 轮询守护进程
// 用法: node monitor.js [--interval 15] [--baseline-orderTime <ms>]
// 首次运行自动以当前最新订单为基线；之后只输出比基线更新的订单
const { fetchOrders, toSignal, LEAD_ID } = require('./signal_core');
const { sendSignal, sendRaw, getKey } = require('./notify');
const { getPrice } = require('./market_data');
const { buildAdvice } = require('./reco');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const cfg = require('./config');

const INTERVAL = cfg.interval; // 轮询间隔（毫秒），默认 30s，可在 config.json 用 "interval" 调整
// 补推延迟标注：正常轮询滞后 < 30s，超过 2 分钟就认为是被限流/断线后补推，推文里标注实际延迟
const LAG_NOTE_MS = 2 * 60 * 1000;
function fmtLag(ms) {
  const totalMin = Math.round(ms / 60000);
  if (totalMin < 60) return `${totalMin} 分钟`;
  const h = Math.floor(totalMin / 60), m = totalMin % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}
const STATE_FILE = path.join(__dirname, 'monitor_state.json');
const LOG_FILE = path.join(__dirname, 'signals.jsonl');
const LOCK_FILE = path.join(__dirname, 'monitor.lock');
// 心跳：每轮轮询写一次时间戳，看门狗据此判断"进程活着但卡死"的情况
const HEARTBEAT_FILE = path.join(__dirname, 'monitor.heartbeat');

// 单实例锁：防止开机自启/计划任务/手动双击多份同时轮询（会导致重复推送）
function pidAlive(pid) {
  if (!pid) return false;
  try {
    const out = execFileSync('tasklist', ['/fi', `PID eq ${pid}`, '/nh'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return /node\.exe/i.test(out);
  } catch { return false; }
}
function acquireLock() {
  const my = JSON.stringify({ pid: process.pid, start: Date.now() });
  for (let i = 0; i < 3; i++) {
    try {
      const fd = fs.openSync(LOCK_FILE, 'wx');
      fs.writeSync(fd, my); fs.closeSync(fd);
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let owner = null;
      try { owner = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8')); } catch { /* 锁损坏按无主处理 */ }
      if (owner && pidAlive(owner.pid)) {
        console.error(`[monitor] 已有实例在运行 (pid=${owner.pid})，本次退出避免双开。`);
        process.exit(0);
      }
      // 持有者已死或锁损坏：清掉重试
      try { fs.unlinkSync(LOCK_FILE); } catch { /* 忽略 */ }
    }
  }
  console.error('[monitor] 无法获取单实例锁，退出。');
  process.exit(1);
}

// 掉线告警：连续失败超过 DOWN_ALERT_FAILS 次（约 = 分钟数）才推一次，避免刷屏
const DOWN_ALERT_FAILS = 12; // 12 × 30s ≈ 6 分钟
const DOWN_ALERT_MINUTES = Math.round(DOWN_ALERT_FAILS * INTERVAL / 60000);
// 本地代理连不上（ECONNREFUSED 1099）：更早喊，3 分钟就推
const PROXY_ALERT_FAILS = 6; // 6 × 30s ≈ 3 分钟
// 掉线一直没恢复时，每小时补一条「仍未恢复」，避免只喊一次就静默
const REPEAT_ALERT_MS = 60 * 60 * 1000;
// 币安限流（HTTP 429）：连续 3 次就停 5 分钟。被限流后每 30 秒继续撞会把 CDN 的惩罚窗口一直续上，
// 停一会儿反而更容易恢复（2026-11-30 实测：连续 3 小时一次都没成功）
const PAUSE_AFTER_429 = 3;
const RATE_LIMIT_WINDOW_MS = 3 * 60 * 1000; // 3 分钟内累计 3 次 429 就算被限流（中间夹杂 TLS 断连也照算）
// 实测：被 429 惩罚后 5 分钟缓不过来（14:27 静默 20 分钟后 0/12 仍全 429，直到当晚 21:48 才恢复）
// 惩罚窗口是小时级的，所以要停得够久；一小时内二次触发就直接停 1 小时，别去续窗口
const RATE_LIMIT_PAUSE_MS = 15 * 60 * 1000;
const RATE_LIMIT_PAUSE_MAX_MS = 60 * 60 * 1000;
const RATE_LIMIT_REPEAT_MS = 60 * 60 * 1000;

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return { baselineOrderTime: 0, lastSeen: {} }; }
}
function saveState(s) { fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2)); }

async function poll(state) {
  const data = await fetchOrders();
  const list = data.list || [];
  const newest = list[0];
  if (!newest) return { state, signals: [] };

  // 初始化基线：首次运行取当前最新订单时间
  if (!state.baselineOrderTime) {
    state.baselineOrderTime = newest.orderTime;
    saveState(state);
    console.log(`[init] 基线已设置: ${new Date(newest.orderTime).toLocaleString('zh-CN', { hour12: false })} (最新订单 ${newest.symbol})`);
    return { state, signals: [] };
  }

  // 找出比基线新的订单（list 是时间倒序，取 orderTime > baseline 的）
  const fresh = [];
  for (const o of list) {
    if (o.orderTime > state.baselineOrderTime) fresh.push(o);
    else break; // list 倒序，遇到 <= 基线就停
  }
  // 按时间正序输出（从旧到新）
  fresh.sort((a, b) => a.orderTime - b.orderTime);

  const signals = fresh.map(toSignal);
  if (signals.length) {
    state.baselineOrderTime = fresh[fresh.length - 1].orderTime;
    saveState(state);
  }
  return { state, signals };
}

// 配置缺失时不能静默：写标记文件 + 弹一条桌面通知（微信推送本身依赖这个 key，推不出去）
function alertConfigMissing() {
  const msg = 'config.json 缺少 serverchanKey，信号只会写日志、不会推到微信。请补回配置后重启监控。';
  console.error(`[config-error] ${msg}`);
  try {
    fs.writeFileSync(path.join(__dirname, 'CONFIG_MISSING.txt'), `${new Date().toLocaleString('zh-CN', { hour12: false })} ${msg}\n`);
  } catch { /* 写标记文件失败不影响监控 */ }
}

async function main() {
  acquireLock(); // 单实例保护：已有一份在跑就直接退出
  const state = loadState();
  console.log(`[monitor] 跟单信号监控启动 | 交易员ID=${LEAD_ID} | 间隔=${INTERVAL / 1000}s | 日志=${LOG_FILE}`);
  console.log(`[monitor] 当前基线: ${state.baselineOrderTime ? new Date(state.baselineOrderTime).toLocaleString('zh-CN', { hour12: false }) : '(未设置，首次运行将自动初始化)'}`);
  if (!getKey()) alertConfigMissing();

  // 立即跑一次
  let first = true;
  let consecFails = 0;      // 连续失败次数
  let alertedDown = false;  // 本次掉线是否已推送过告警（防刷屏）
  let downStartedAt = 0;    // 掉线起始时间
  let lastAlertAt = 0;      // 上次掉线告警时间（用于每小时的"仍未恢复"补推）
  let rateLimitHits = [];   // 最近 3 分钟内的 429 时间点（达到阈值就暂停，避免续上 CDN 惩罚窗口）
  let lastRateTripAt = 0;   // 上次因 429 暂停的时刻（用于叠加惩罚时加长暂停）
  while (true) {
    try {
      const { signals } = await poll(state);
      // 本轮成功：若之前处于"已告警"状态，说明代理恢复，推送一条恢复通知
      if (alertedDown) {
        const mins = Math.round((Date.now() - downStartedAt) / 60000);
        const recovered = signals.length
          ? `代理已恢复。本次掉线约 ${mins} 分钟，期间漏掉 ${signals.length} 条信号已全部补报并推送（每条都标注了实际延迟）。`
          : `代理已恢复。本次掉线约 ${mins} 分钟，期间交易员无新操作。`;
        try { await sendRaw('✅ 监控已恢复', recovered); } catch { /* 通知失败不影响 */ }
        alertedDown = false;
      }
      consecFails = 0;
      rateLimitHits = [];
      for (const s of signals) {
        // 附带当前实时价（失败不影响）
        let priceNote = '';
        try {
          const cur = await getPrice(s.fullSymbol);
          if (cur && cur.price) {
            const diff = ((cur.price - s.price) / s.price * 100);
            const side = s.action.includes('多') ? (diff >= 0 ? '浮盈' : '浮亏') : (s.action.includes('空') ? (diff <= 0 ? '浮盈' : '浮亏') : '');
            priceNote = ` 现价=${cur.price}${diff >= 0 ? '+' : ''}${diff.toFixed(2)}%${side ? ` ${side}` : ''}`;
          }
        } catch { /* 行情失败跳过 */ }
        // 延迟标注：成交时间 → 本次推送时刻（限流/断线恢复后补推时会很大）
        const lagMs = Date.now() - s.time;
        if (lagMs >= LAG_NOTE_MS) s.lagText = fmtLag(lagMs);
        const line = JSON.stringify(s);
        console.log(`\n🔔 新信号: ${s.timeText}  ${s.action} ${s.symbol}  均价=${s.price} 数量=${s.qty} 价值=${s.value.toFixed(2)}USDT${s.pnl ? ` 盈亏=${s.pnl.toFixed(2)}` : ''}${priceNote}${s.lagText ? `  ⏰延迟=${s.lagText}` : ''}`);
        fs.appendFileSync(LOG_FILE, line + '\n');
        // 开仓单附加按比例跟单建议（拉实时本金/杠杆，失败不影响推送）
        if (!s.advice) {
          try { s.advice = await buildAdvice(s); } catch (e) { console.error(`[reco-error] ${e.message}`); }
        }
        // 微信推送（Server酱）；失败不影响监控
        try { await sendSignal(s); } catch (e) { console.error(`[notify-error] ${e.message}`); }
        // TODO(第②步): 这里接入信号解析与执行回调
      }
    } catch (e) {
      console.error(`[error] ${new Date().toLocaleTimeString('zh-CN', { hour12: false })} ${e.message}`);
      // 掉线告警：连续失败达到阈值才推（≈ DOWN_ALERT_MINUTES 分钟），仅一次
      consecFails++;
      const isProxyDown = e.message.includes('ECONNREFUSED');
      const is429 = /HTTP 429/.test(e.message);
      if (is429) rateLimitHits.push(Date.now());
      const threshold = isProxyDown ? PROXY_ALERT_FAILS : DOWN_ALERT_FAILS;
      if (!alertedDown && consecFails >= threshold) {
        alertedDown = true;
        downStartedAt = Date.now();
        lastAlertAt = Date.now();
        const waited = Math.round(threshold * INTERVAL / 60000);
        const title = isProxyDown ? '🔌 本地代理没开' : '⚠️ 跟单监控掉线';
        const body = isProxyDown
          ? `连不上币安（本地代理 ${cfg.proxy || '未配置，当前直连'} 不可用），已 ${waited} 分钟拉不到数据——请检查网络或代理是否正常。\n\n期间新开仓不会被监控到，恢复后会补推。`
          : `已连续 ${DOWN_ALERT_MINUTES} 分钟无法访问币安，期间新开仓不会被监控到。\n\n错误: ${e.message}\n\n— Binance Copy Monitor`;
        try {
          await sendRaw(title, body);
        } catch (ne) { console.error(`[notify-error] ${ne.message}`); }
      } else if (alertedDown && lastAlertAt && Date.now() - lastAlertAt >= REPEAT_ALERT_MS) {
        // 一直没恢复：每小时补一条，避免"只喊一次然后静默"
        lastAlertAt = Date.now();
        const mins = Math.round((Date.now() - downStartedAt) / 60000);
        const why = isProxyDown ? '本地代理仍不可用。' : `错误: ${e.message}`;
        try {
          await sendRaw('⚠️ 跟单监控仍未恢复', `已连续 ${mins} 分钟拉不到币安数据。\n\n${why}\n\n— Binance Copy Monitor`);
        } catch (ne) { console.error(`[notify-error] ${ne.message}`); }
      }
    }
    // 心跳：无论成功失败每轮都写，看门狗用它判断进程是否还在正常轮询
    try { fs.writeFileSync(HEARTBEAT_FILE, `${new Date().toISOString()} pid=${process.pid} fails=${consecFails}\n`); } catch { /* 忽略 */ }
    let sleepMs = first ? 1000 : INTERVAL;
    const now = Date.now();
    rateLimitHits = rateLimitHits.filter(t => now - t <= RATE_LIMIT_WINDOW_MS);
    if (rateLimitHits.length >= PAUSE_AFTER_429) {
      // 一小时内再次触发 → 惩罚已经叠上了，直接停 1 小时
      const repeating = lastRateTripAt > 0 && (now - lastRateTripAt) < RATE_LIMIT_REPEAT_MS;
      sleepMs = repeating ? RATE_LIMIT_PAUSE_MAX_MS : RATE_LIMIT_PAUSE_MS;
      lastRateTripAt = now;
      console.log(`[monitor] ${RATE_LIMIT_WINDOW_MS / 60000} 分钟内 ${rateLimitHits.length} 次 429（币安限流）${repeating ? '，且一小时内已触发过' : ''}，暂停 ${sleepMs / 60000} 分钟再试，避免续上 CDN 惩罚窗口`);
      rateLimitHits = [];
    }
    await new Promise(r => setTimeout(r, sleepMs));
    first = false;
  }
}

main();
