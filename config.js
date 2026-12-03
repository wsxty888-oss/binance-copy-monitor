// 统一配置入口：环境变量 > config.json > 默认值
// 配置项：leadId / proxy / interval / serverchanKey / notifyEnabled / recoEnabled / myCapital
const fs = require('fs');
const path = require('path');

let file = {};
try {
  file = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
} catch { /* 没有 config.json 时全部走环境变量或默认值 */ }

function str(envKey, fileKey, def) {
  const v = process.env[envKey] || file[fileKey];
  return v === undefined || v === null || v === '' ? def : String(v).trim();
}
function num(envKey, fileKey, def) {
  const v = Number(process.env[envKey] || file[fileKey]);
  return Number.isFinite(v) && v > 0 ? v : def;
}

module.exports = {
  leadId: str('LEAD_ID', 'leadId', ''),
  // 本地代理；国内直连币安不稳定时填，例如 http://127.0.0.1:7890。留空 = 直连
  proxy: str('PROXY', 'proxy', ''),
  interval: num('INTERVAL', 'interval', 30000),
  serverchanKey: str('SERVERCHAN_KEY', 'serverchanKey', ''),
  notifyEnabled: file.notifyEnabled !== false,
  recoEnabled: file.recoEnabled !== false,
  myCapital: num('MY_CAPITAL', 'myCapital', 100),
};
