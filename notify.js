// 信号推送器 - Server酱(微信)
// 用法:
//   node notify.js --test          发一条测试消息到手机（验证 SendKey 配置）
//   由 monitor.js 自动调用 sendSignal(signal)
// 配置: config.json 里的 serverchanKey（在 https://sct.ftqq.com/ 微信扫码注册获取）
const fs = require('fs');
const path = require('path');
const { ProxyAgent, request } = require('undici');

const CONFIG_FILE = path.join(__dirname, 'config.json');

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return { serverchanKey: '', enabled: true };
  }
}

function getKey() {
  return process.env.SERVERCHAN_KEY || (loadConfig().serverchanKey || '').trim();
}

function buildMessage(signal) {
  // 补推标注：延迟超过 2 分钟的信号带 ⏰ 标记，标题里也能一眼看到
  const lagTag = signal.lagText ? `⏰${signal.lagText}前的信号 ` : '';
  const title = `${lagTag}${signal.action} ${signal.symbol} @ ${signal.price}`.slice(0, 32);
  const lines = [
    `## 🔔 跟单信号`,
    ``,
    signal.lagText ? `> ⚠️ **补推信号**：这单实际成交于 ${signal.timeText}，比推送时间早 ${signal.lagText}，延迟期间监控没看到它。` : '',
    `- **操作**: ${signal.action} ${signal.symbol}`,
    `- **价格**: ${signal.price} USDT`,
    `- **数量**: ${signal.qty} ${signal.symbol.replace('USDT', '')}`,
    `- **价值**: ${signal.value.toFixed(2)} USDT`,
    signal.pnl ? `- **已实现盈亏**: ${signal.pnl > 0 ? '+' : ''}${signal.pnl.toFixed(2)} USDT` : '',
    `- **时间**: ${signal.timeText}`,
    signal.lagText ? `- **⚠️ 延迟**: 比实际下单晚 ${signal.lagText}` : '',
    `- **交易员**: 5075281354358777856`,
    signal.advice ? `\n${signal.advice}` : '',
  ].filter(Boolean).join('\n');
  return { title, desp: lines };
}

// 发送到 Server酱
async function sendRaw(title, desp) {
  const key = getKey();
  if (!key) {
    console.log('[notify] 未配置 Server酱 SendKey，跳过推送（在 config.json 填 serverchanKey 即可开启）');
    return { skipped: true };
  }
  const url = `https://sctapi.ftqq.com/${key}.send`;
  const body = new URLSearchParams({ title, desp });
  // Server酱国内直连，不走代理
  const { statusCode, body: res } = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    headersTimeout: 15000,
    bodyTimeout: 15000,
  });
  let text = '';
  for await (const chunk of res) text += chunk;
  const ok = statusCode === 200 && /"code":\s*0/.test(text);
  console.log(`[notify] Server酱推送 ${ok ? '成功' : '失败'}: HTTP ${statusCode} ${text.slice(0, 120)}`);
  return { ok, statusCode, text };
}

async function sendSignal(signal) {
  const { title, desp } = buildMessage(signal);
  return sendRaw(title, desp);
}

module.exports = { sendSignal, sendRaw, getKey, buildMessage };

// 测试推送
if (require.main === module && process.argv.includes('--test')) {
  (async () => {
    const key = getKey();
    if (!key) {
      console.log('未配置 SendKey。请先：');
      console.log('  1. 用微信扫 https://sct.ftqq.com/ 登录，复制 SendKey');
      console.log('  2. 在 config.json 填 "serverchanKey": "你的SendKey"');
      console.log('  3. 重新运行 node notify.js --test');
      process.exit(1);
    }
    console.log(`使用 SendKey: ${key.slice(0, 8)}... 发送测试消息...`);
    await sendRaw('✅ 币安跟单信号监控已连接', '本消息用于验证微信推送通道。\n\n收到即代表配置成功，之后每次交易员开仓/平仓都会推送。\n\n— Binance Copy Monitor');
  })();
}
