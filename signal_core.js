// 币安跟单信号监控 - 核心模块 v2
// 数据源: POST /bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/order-history
// 每条 = 一次完整开仓/平仓操作（与页面"最新操作记录"一一对应）
// 无需登录（friendly 端点），走本地代理
const { ProxyAgent, request } = require('undici');
const fs = require('fs');
const path = require('path');

const { leadId: LEAD_ID, proxy: PROXY } = require('./config');
if (!LEAD_ID) {
  console.error('未配置交易员 ID：请在 config.json 填 "leadId"（跟单页面 URL 里 portfolioId= 后面那串数字），或设置环境变量 LEAD_ID。');
  process.exit(1);
}
// 实测：www 与 accounts 是两套 CloudFront 限流桶（同一时刻一个 200 一个 429），轮换可摊薄压力
const HOSTS = ['https://www.binance.com', 'https://accounts.binance.com'];
const ORDER_PATH = '/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/order-history';
const API = HOSTS[0] + ORDER_PATH;
let hostIdx = 0; // 每个进程从不同主机起步（配合看门狗重启自动换轨）
const agent = PROXY ? new ProxyAgent(PROXY) : undefined;
const UA = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
  'Accept': 'application/json',
  'Content-Type': 'application/json',
  'Accept-Language': 'zh-CN,zh;q=0.9',
};

async function fetchOnce(url) {
  const { statusCode, body } = await request(url, {
    method: 'POST',
    headers: UA,
    body: JSON.stringify({ portfolioId: LEAD_ID }),
    dispatcher: agent,
    headersTimeout: 20000,
    bodyTimeout: 20000,
  });
  let text = '';
  for await (const chunk of body) text += chunk;
  if (statusCode !== 200) throw new Error(`HTTP ${statusCode}`);
  const j = JSON.parse(text);
  if (j.code !== '000000') throw new Error(`API code ${j.code}: ${j.message}`);
  // accounts 域名有时返回 200 但 body 只有 214 字节的空壳，不能当成"没有新单"糊过去
  if (!j.data || !Array.isArray(j.data.list)) throw new Error(`空数据（${new URL(url).hostname}）`);
  return j.data; // { indexValue, total, list: [...] }
}

// 每次轮询换一台主机：两台各自有独立的 CDN 限流桶，交替使用等于把频率摊薄一半
async function fetchOrders() {
  const url = HOSTS[hostIdx % HOSTS.length] + ORDER_PATH;
  try {
    const data = await fetchOnce(url);
    hostIdx = (hostIdx + 1) % HOSTS.length;
    return data;
  } catch (e) {
    hostIdx = (hostIdx + 1) % HOSTS.length;
    throw e;
  }
}

// 把订单记录转成统一信号格式
function toSignal(o) {
  const side = o.positionSide === 'SHORT' ? (o.side === 'SELL' ? '开空' : '平空')
    : o.positionSide === 'LONG' ? (o.side === 'BUY' ? '开多' : '平多')
    : (o.side === 'BUY' ? '买入' : '卖出');
  return {
    time: o.orderTime,
    timeText: new Date(o.orderTime).toLocaleString('zh-CN', { hour12: false }),
    symbol: o.symbol.replace('USDT', ''),
    fullSymbol: o.symbol,
    side,
    action: side,
    price: Number(o.avgPrice),
    qty: Number(o.executedQty),
    value: Number(o.executedQty) * Number(o.avgPrice),
    pnl: Number(o.totalPnl) || 0,
    orderType: o.type,
    positionSide: o.positionSide,
  };
}

module.exports = { fetchOrders, fetchOnce, toSignal, LEAD_ID, API, HOSTS, ORDER_PATH };

// 直接运行: 打印最近的操作记录
if (require.main === module) {
  (async () => {
    try {
      const data = await fetchOrders();
      console.log(`API OK: total=${data.total}, 返回 ${data.list.length} 条`);
      for (const o of data.list.slice(0, 8)) {
        const s = toSignal(o);
        console.log(`${s.timeText}  ${s.action} ${s.symbol}  均价=${s.price.toFixed(2)} 数量=${s.qty} 价值=${s.value.toFixed(2)}USDT${s.pnl ? `  盈亏=${s.pnl.toFixed(2)}` : ''}`);
      }
      fs.writeFileSync(path.join(__dirname, 'latest_orders.json'), JSON.stringify(data, null, 2));
      console.log('\n原始数据已存 latest_orders.json');
    } catch (e) {
      console.error('ERROR:', e.message);
      process.exit(1);
    }
  })();
}
