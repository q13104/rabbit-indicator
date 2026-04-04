// api/stock.js — 兔兔指標後端 API v5
// 外資成本：開啟 debug 模式，回傳三種算法結果供比對

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { code, debug } = req.query;
  if (!code) return res.status(400).json({ error: '請提供股票代碼' });

  const stockId = code.trim();
  const BASE = 'https://api.finmindtrade.com/api/v4/data';
  const endDate   = toDateStr(new Date());
  const startDate = toDateStr(daysAgo(1200)); // 抓約3年，更接近業界持倉累積起點

  try {
    // ── 1. 股價 ──
    const priceResp = await fetchJSON(
      `${BASE}?dataset=TaiwanStockPrice&data_id=${stockId}&start_date=${startDate}&end_date=${endDate}`
    );
    if (!priceResp?.data?.length) {
      return res.status(404).json({ error: `找不到股票代碼 ${stockId}` });
    }

    const priceRows = priceResp.data.sort((a, b) => a.date.localeCompare(b.date));
    let stockName = stockId;
    const priceMap = {}, avgMap = {}, highLowAvgMap = {};

    for (const r of priceRows) {
      if (r.stock_name) stockName = r.stock_name;
      const close = parseFloat(r.close);
      const vol   = parseFloat(r.Trading_Volume); // 股
      const val   = parseFloat(r.Trading_money);  // 元
      const high  = parseFloat(r.max);
      const low   = parseFloat(r.min);

      priceMap[r.date]        = close;
      avgMap[r.date]          = (vol > 0 && val > 0) ? val / vol : close;
      highLowAvgMap[r.date]   = (high + low) / 2; // 最高+最低 / 2（另一種均價）
    }

    const sortedDates = Object.keys(priceMap).sort();
    const latestDate  = sortedDates[sortedDates.length - 1];
    const closePrice  = priceMap[latestDate];
    const prevDate    = sortedDates.length >= 2 ? sortedDates[sortedDates.length - 2] : null;
    const prevClose   = prevDate ? priceMap[prevDate] : null;

    // ── 2. 法人資料 ──
    const instResp = await fetchJSON(
      `${BASE}?dataset=TaiwanStockInstitutionalInvestorsBuySell&data_id=${stockId}&start_date=${startDate}&end_date=${endDate}`
    );
    if (!instResp?.data?.length) {
      return res.status(200).json({
        code: stockId, name: stockName, closePrice, prevClose,
        cost: null, costDays: 0, date: latestDate,
        warning: '查無外資資料，請手動輸入'
      });
    }

    const foreignRows = instResp.data
      .filter(r => r.name === 'Foreign_Investor')
      .sort((a, b) => a.date.localeCompare(b.date));

    // ── 3. 六種算法全部跑 ──
    const methods = {
      // A: 近60日買進 × 收盤價
      A_buy60_close:      calcRolling(foreignRows, priceMap,        60,  'buy'),
      // B: 近60日買進 × 均價
      B_buy60_avg:        calcRolling(foreignRows, avgMap,          60,  'buy'),
      // C: 近60日買進 × (高+低)/2
      C_buy60_hl:         calcRolling(foreignRows, highLowAvgMap,   60,  'buy'),
      // D: 移動持倉 × 均價
      D_holding_avg:      calcMovingHolding(foreignRows, avgMap),
      // E: 移動持倉 × 收盤價（主力算法）
      E_holding_close:    calcMovingHolding(foreignRows, priceMap),
      // F: 移動持倉 × (高+低)/2
      F_holding_hl:       calcMovingHolding(foreignRows, highLowAvgMap),
      // G: 移動持倉 × 收盤價，賣出時「不扣成本」（另一種業界做法）
      G_holding_close_v2: calcMovingHoldingV2(foreignRows, priceMap),
    };

    const r2 = (n) => n ? Math.round(n * 100) / 100 : null;
    const allMethods = Object.fromEntries(
      Object.entries(methods).map(([k, v]) => [k, r2(v)])
    );

    // 預設用 E：移動持倉 × 收盤價（最接近籌碼K線、三竹股市算法）
    const cost = r2(methods.E_holding_close ?? methods.D_holding_avg ?? methods.A_buy60_close);

    return res.status(200).json({
      code: stockId, name: stockName,
      closePrice, prevClose,
      cost,
      costDays: foreignRows.length,
      date: latestDate,
      ...(debug === '1' ? { debug: allMethods } : {})  // ?debug=1 可查看所有算法
    });

  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: '資料抓取失敗', detail: err.message });
  }
}

// ── 滾動加權（近N日買/淨買 × 價格）──
function calcRolling(rows, priceMap, days, mode) {
  const recent = rows.slice(-days);
  let val = 0, shares = 0;
  for (const r of recent) {
    const qty = mode === 'buy'
      ? parseInt(r.buy || 0, 10)
      : parseInt(r.buy || 0, 10) - parseInt(r.sell || 0, 10);
    const price = priceMap[r.date];
    if (qty > 0 && price) { val += qty * price; shares += qty; }
  }
  return shares > 0 ? val / shares : null;
}

// ── 移動持倉加權成本 ──
function calcMovingHolding(rows, priceMap) {
  let holdShares = 0, holdValue = 0;
  for (const r of rows) {
    const buy   = parseInt(r.buy  || 0, 10);
    const sell  = parseInt(r.sell || 0, 10);
    const price = priceMap[r.date];
    if (!price) continue;
    if (buy > 0)  { holdValue += buy * price; holdShares += buy; }
    if (sell > 0 && holdShares > 0) {
      const costPs   = holdValue / holdShares;
      const actualSell = Math.min(sell, holdShares);
      holdValue  -= actualSell * costPs;
      holdShares -= actualSell;
    }
    if (holdShares <= 0) { holdShares = 0; holdValue = 0; }
  }
  return holdShares > 0 ? holdValue / holdShares : null;
}

// ── 移動持倉 v2：賣出只減張數，不重算成本（部分工具的做法）──
// 原理：外資賣出視為「已實現」，剩餘持倉成本只看買進的加權
function calcMovingHoldingV2(rows, priceMap) {
  let holdShares = 0, holdValue = 0;
  for (const r of rows) {
    const buy   = parseInt(r.buy  || 0, 10);
    const sell  = parseInt(r.sell || 0, 10);
    const price = priceMap[r.date];
    if (!price) continue;
    if (buy > 0) {
      holdValue  += buy * price;
      holdShares += buy;
    }
    if (sell > 0) {
      // 只減張數，不動 holdValue（讓平均成本因賣出而上升）
      holdShares -= Math.min(sell, holdShares);
    }
    if (holdShares <= 0) { holdShares = 0; holdValue = 0; }
  }
  return holdShares > 0 ? holdValue / holdShares : null;
}

// ── helpers ──
async function fetchJSON(url) {
  const resp = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(15000)
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}
const toDateStr = d => d.toISOString().slice(0, 10);
function daysAgo(n) { const d = new Date(); d.setDate(d.getDate() - n); return d; }
