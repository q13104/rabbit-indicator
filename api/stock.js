// api/stock.js — 兔兔指標後端 API v4
// 外資成本計算：業界主流「移動加權平均持股成本」
// 公式：用外資淨買超（買-賣）× 當日均價累積，模擬外資總持倉成本

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { code } = req.query;
  if (!code) return res.status(400).json({ error: '請提供股票代碼' });

  const stockId = code.trim();
  const BASE = 'https://api.finmindtrade.com/api/v4/data';

  // 抓一年資料，模擬外資持倉成本更準確
  const endDate   = toDateStr(new Date());
  const startDate = toDateStr(daysAgo(365));

  try {
    // ── 1. 股價資料 ──────────────────────────────────────
    const priceResp = await fetchJSON(
      `${BASE}?dataset=TaiwanStockPrice&data_id=${stockId}&start_date=${startDate}&end_date=${endDate}`
    );

    if (!priceResp?.data?.length) {
      return res.status(404).json({
        error: `找不到股票代碼 ${stockId}，請確認代碼是否正確`
      });
    }

    const priceRows = priceResp.data.sort((a, b) => a.date.localeCompare(b.date));
    let stockName = stockId;
    const priceMap  = {};   // date -> close
    const avgMap    = {};   // date -> 當日均價 (成交金額/成交股數)

    for (const r of priceRows) {
      if (r.stock_name) stockName = r.stock_name;
      const close = parseFloat(r.close);
      const vol   = parseFloat(r.Trading_Volume); // 股
      const val   = parseFloat(r.Trading_money);  // 元
      priceMap[r.date] = close;
      // 當日均價 = 成交金額 / 成交股數；若無則用收盤價
      avgMap[r.date] = (vol > 0 && val > 0) ? val / vol : close;
    }

    const sortedDates = Object.keys(priceMap).sort();
    const latestDate  = sortedDates[sortedDates.length - 1];
    const closePrice  = priceMap[latestDate];
    const prevDate    = sortedDates.length >= 2 ? sortedDates[sortedDates.length - 2] : null;
    const prevClose   = prevDate ? priceMap[prevDate] : null;

    // ── 2. 三大法人資料 ───────────────────────────────────
    const instResp = await fetchJSON(
      `${BASE}?dataset=TaiwanStockInstitutionalInvestorsBuySell&data_id=${stockId}&start_date=${startDate}&end_date=${endDate}`
    );

    if (!instResp?.data?.length) {
      return res.status(200).json({
        code: stockId, name: stockName,
        closePrice, prevClose, cost: null, costDays: 0, date: latestDate,
        warning: '查無外資買賣資料，請改用手動輸入'
      });
    }

    // 只取外資
    const foreignRows = instResp.data
      .filter(r => r.name === 'Foreign_Investor')
      .sort((a, b) => a.date.localeCompare(b.date));

    // ── 3. 三種成本計算法 ────────────────────────────────

    // 【方法A】近60日買進加權均價（rolling buy cost）
    //   = Σ(買進張×收盤價) / Σ(買進張)  ← FinLab 公式
    const costA = calcRollingBuyCost(foreignRows, priceMap, 60);

    // 【方法B】近60日淨買超加權均價（rolling net cost）
    //   = Σ(淨買超張×收盤價) / Σ(淨買超張)  ← 適合反映持倉方向
    const costB = calcRollingNetCost(foreignRows, priceMap, 60);

    // 【方法C】累積持倉移動加權成本（moving avg cost）
    //   模擬外資真實持股成本：每日依淨買超增減持倉，用均價更新加權成本
    //   這是籌碼K線、XQ等工具最常用的業界主流算法
    const costC = calcMovingHoldingCost(foreignRows, avgMap);

    // 選最接近實際報價的方法（優先用方法C，若無效退到A）
    const cost     = costC ?? costB ?? costA;
    const costDays = foreignRows.length;

    if (!cost) {
      return res.status(200).json({
        code: stockId, name: stockName,
        closePrice, prevClose, cost: null, costDays: 0, date: latestDate,
        warning: '外資持股不足，無法估算成本，請改用手動輸入'
      });
    }

    return res.status(200).json({
      code: stockId, name: stockName,
      closePrice, prevClose,
      cost: Math.round(cost * 100) / 100,
      costDays,
      date: latestDate,
      // debug: { costA, costB, costC }  // 開啟可除錯比對
    });

  } catch (err) {
    console.error('API error:', err);
    return res.status(500).json({
      error: '資料抓取失敗，請稍後再試',
      detail: err.message
    });
  }
}

// ══════════════════════════════════════════
// 成本計算方法
// ══════════════════════════════════════════

// 方法A：近N日買進加權均價
function calcRollingBuyCost(rows, priceMap, days) {
  const recent = rows.slice(-days);
  let val = 0, shares = 0;
  for (const r of recent) {
    const buy   = parseInt(r.buy || 0, 10);
    const price = priceMap[r.date];
    if (buy > 0 && price) { val += buy * price; shares += buy; }
  }
  return shares > 0 ? val / shares : null;
}

// 方法B：近N日淨買超加權均價
function calcRollingNetCost(rows, priceMap, days) {
  const recent = rows.slice(-days);
  let val = 0, shares = 0;
  for (const r of recent) {
    const net   = parseInt(r.buy || 0, 10) - parseInt(r.sell || 0, 10);
    const price = priceMap[r.date];
    if (net > 0 && price) { val += net * price; shares += net; }
  }
  return shares > 0 ? val / shares : null;
}

// 方法C：累積移動持倉加權成本（業界主流）
// 原理：模擬外資「庫存」概念
//   - 買進 → 用當日均價加入持倉，更新加權成本
//   - 賣出 → 減少持倉，成本不變（假設先進先出）
//   - 持倉歸零或轉負 → 重置
function calcMovingHoldingCost(rows, avgMap) {
  let holdShares = 0;  // 目前外資持倉（張）
  let holdValue  = 0;  // 持倉總成本（元）

  for (const r of rows) {
    const buy   = parseInt(r.buy  || 0, 10);
    const sell  = parseInt(r.sell || 0, 10);
    const price = avgMap[r.date];
    if (!price) continue;

    if (buy > 0) {
      // 買進：加權平均更新成本
      holdValue  += buy * price;
      holdShares += buy;
    }
    if (sell > 0) {
      // 賣出：按比例扣除持倉成本
      if (holdShares > 0) {
        const costPerShare = holdValue / holdShares;
        const actualSell   = Math.min(sell, holdShares);
        holdValue  -= actualSell * costPerShare;
        holdShares -= actualSell;
      }
    }

    // 持倉不可為負
    if (holdShares <= 0) { holdShares = 0; holdValue = 0; }
  }

  return holdShares > 0 ? holdValue / holdShares : null;
}

// ══════════════════════════════════════════
// 工具函式
// ══════════════════════════════════════════

async function fetchJSON(url) {
  const resp = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(12000)
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

function toDateStr(d) {
  return d.toISOString().slice(0, 10);
}

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
}
