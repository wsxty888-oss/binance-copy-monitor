// 币安合约行情模块（fapi.binance.com，走本地代理，免费无需 key）
// 用法:
//   node market_data.js <symbol> [interval] [limit]   查询价格/K线
//   getPrice(symbol)  getKlines(symbol, interval, limit)
const { ProxyAgent, request } = require('undici');
const { proxy } = require('./config');
const agent = proxy ? new ProxyAgent(proxy) : undefined;
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36' };
const BASE = 'https://fapi.binance.com';

async function getPrice(symbol) {
  const { statusCode, body } = await request(`${BASE}/fapi/v1/ticker/price?symbol=${symbol}`, { headers: UA, dispatcher: agent, headersTimeout: 15000 });
  let text = '';
  for await (const chunk of body) text += chunk;
  if (statusCode !== 200) throw new Error(`price ${statusCode}: ${text.slice(0, 100)}`);
  return JSON.parse(text); // { symbol, price, time }
}

// opts: { startTime, endTime } 毫秒时间戳（可选），用于取历史某段时间的 K 线
async function getKlines(symbol, interval = '1h', limit = 100, opts = {}) {
  let qs = `symbol=${symbol}&interval=${interval}&limit=${limit}`;
  if (opts.startTime) qs += `&startTime=${opts.startTime}`;
  if (opts.endTime) qs += `&endTime=${opts.endTime}`;
  const { statusCode, body } = await request(`${BASE}/fapi/v1/klines?${qs}`, { headers: UA, dispatcher: agent, headersTimeout: 15000 });
  let text = '';
  for await (const chunk of body) text += chunk;
  if (statusCode !== 200) throw new Error(`klines ${statusCode}: ${text.slice(0, 100)}`);
  const raw = JSON.parse(text);
  // 转成 {time, open, high, low, close, volume}
  return raw.map(k => ({ time: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] }));
}

module.exports = { getPrice, getKlines };

if (require.main === module) {
  (async () => {
    const sym = (process.argv[2] || 'XAUUSDT').toUpperCase();
    const interval = process.argv[3] || '1h';
    const limit = +(process.argv[4] || 10);
    try {
      const price = await getPrice(sym);
      console.log(`${sym} 当前价: ${price.price} (${new Date(price.time).toLocaleString('zh-CN', { hour12: false })})`);
      const ks = await getKlines(sym, interval, limit);
      console.log(`最近 ${limit} 根 ${interval} K线:`);
      for (const k of ks) {
        const dir = k.close >= k.open ? '▲' : '▼';
        console.log(`  ${new Date(k.time).toLocaleString('zh-CN', { hour12: false })} ${dir} O=${k.open} H=${k.high} L=${k.low} C=${k.close} 量=${k.volume.toFixed(1)}`);
      }
    } catch (e) { console.error('ERROR:', e.message); process.exit(1); }
  })();
}
