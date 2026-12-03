// 跟单推荐器 - 按比例建议（不代下单）
// 思路：
//   交易员开 X 名义价值、用 L 倍杠杆 → 占用保证金 = X / L
//   占用比例 = 占用保证金 / 他本金(marginBalance)
//   推荐：你的保证金 = 你的本金 × 该比例（可再打折扣，默认建议 0.5）
const { ProxyAgent, request } = require('undici');
const fs = require('fs');
const path = require('path');

const { leadId: LEAD_ID, proxy: PROXY } = require('./config');
const agent = PROXY ? new ProxyAgent(PROXY) : undefined;
const UA = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
  'Accept': 'application/json', 'Content-Type': 'application/json', 'Accept-Language': 'zh-CN,zh;q=0.9'
};
const DETAIL_URL = `https://www.binance.com/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/detail?portfolioId=${LEAD_ID}`;
const HISTORY_URL = 'https://www.binance.com/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/position-history';
const CACHE_FILE = path.join(__dirname, 'reco_cache.json');
const TTL = 5 * 60 * 1000; // 缓存 5 分钟，避免每次信号都打接口

function loadConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')); }
  catch { return { myCapital: 100, recoEnabled: true }; }
}
function loadCache() {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { return { margin: { v: 0, t: 0 }, lev: {}, histT: 0 }; }
}
function saveCache(c) { fs.writeFileSync(CACHE_FILE, JSON.stringify(c, null, 1)); }

async function getJson(url, body) {
  const { statusCode, body: b } = await request(url, {
    method: body ? 'POST' : 'GET', headers: UA,
    ...(body ? { body: JSON.stringify(body) } : {}),
    dispatcher: agent, headersTimeout: 15000, bodyTimeout: 15000,
  });
  let text = '';
  for await (const chunk of b) text += chunk;
  if (statusCode !== 200) throw new Error(`HTTP ${statusCode}`);
  const j = JSON.parse(text);
  if (j.code !== '000000') throw new Error(`code ${j.code}`);
  return j.data;
}

// 交易员当前本金（marginBalance），缓存 TTL
async function getLeaderMargin() {
  const c = loadCache();
  if (Date.now() - c.margin.t < TTL && c.margin.v) return c.margin.v;
  const d = await getJson(DETAIL_URL);
  const m = Number(d.marginBalance);
  if (!m) throw new Error('marginBalance 为空');
  c.margin = { v: m, t: Date.now() };
  saveCache(c);
  return m;
}

// 该币种最近一次历史仓位的杠杆（参考值）
async function getRecentLeverage(symbol) {
  const c = loadCache();
  if (c.lev[symbol] && Date.now() - c.lev[symbol].t < TTL) return c.lev[symbol].v;
  // 仓位历史缓存整个列表 10 分钟
  let list = [];
  if (Date.now() - c.histT < 10 * 60 * 1000) {
    list = c.list || [];
  } else {
    const d = await getJson(HISTORY_URL, { portfolioId: LEAD_ID, pageSize: 200 });
    list = d.list || [];
    c.list = list; c.histT = Date.now();
  }
  const hit = list.filter(p => p.symbol === symbol && Number(p.leverage) > 0)
    .sort((a, b) => (b.closed || b.updateTime || 0) - (a.closed || a.updateTime || 0))[0];
  const lev = hit ? Number(hit.leverage) : 0;
  c.lev[symbol] = { v: lev, t: Date.now() };
  saveCache(c);
  return lev;
}

// 生成一条建议文本；非开仓操作返回 null
// signal: { action, symbol, price, qty, value }
async function buildAdvice(signal) {
  const cfg = loadConfig();
  if (!cfg.recoEnabled) return null;
  const isOpen = /开|买入/.test(signal.action) && !/平/.test(signal.action);
  if (!isOpen) return null;

  let margin, lev;
  try { margin = await getLeaderMargin(); } catch { margin = 0; }
  try { lev = await getRecentLeverage(signal.fullSymbol || (signal.symbol + 'USDT')); } catch { lev = 0; }

  const notional = signal.value || (signal.price * signal.qty);
  if (!margin || !notional) return null;

  const hisMarginUsed = lev ? notional / lev : notional; // 他占用保证金
  const ratio = hisMarginUsed / margin;                  // 占他本金比例
  const lines = [
    `📐 跟单建议（仓位比例参考）`,
    ``,
    `- 他本单名义 ≈ ${fmtUsd(notional)}，参考杠杆 ${lev || '未知'}x`,
    `- 占用他本金约 ${(ratio * 100).toFixed(0)}%（他本金 ≈ ${fmtUsd(margin)}）`,
    `- 你可按此比例 × 你的当时本金 ≈ 应出保证金；本金不足时自行缩比例`,
    `- ⚠️ 他常重仓（30-60%），建议你先按 5 折、且单仓不超你本金一半`,
  ];
  return lines.join('\n');
}

function fmtUsd(n) {
  if (n >= 10000) return (n / 10000).toFixed(1) + '万';
  if (n >= 1000) return (n / 1000).toFixed(2) + 'k';
  return n.toFixed(n < 10 ? 2 : 1);
}

module.exports = { buildAdvice, getLeaderMargin, getRecentLeverage };

// 命令行自测：node reco.js <symbol> <price> <qty> <lev?>
if (require.main === module) {
  (async () => {
    const sym = (process.argv[2] || 'ZECUSDT').toUpperCase();
    const price = +process.argv[3] || 1000;
    const qty = +process.argv[4] || 10;
    const sig = { action: '开多', symbol: sym.replace('USDT', ''), fullSymbol: sym, price, qty, value: price * qty };
    console.log('测试信号:', JSON.stringify(sig));
    const m = await getLeaderMargin();
    const lev = await getRecentLeverage(sym);
    console.log(`交易员本金: ${fmtUsd(m)} USDT | ${sym} 参考杠杆: ${lev || '未知'}x`);
    console.log('--- 建议 ---');
    console.log(await buildAdvice(sig));
  })().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
}
