// api/stock.js — 兔兔指標後端 API v3
// 使用 FinMind API（支援海外 IP，無 CORS 問題）
// 資料集：TaiwanStockPrice + TaiwanStockInstitutionalInvestorsBuySell

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { code } = req.query;
  if (!code) return res.status(400).json({ error: '請提供股票代碼' });

  const stockId = code.trim();
  const BASE = 'https://api.finmindtrade.com/api/v4/data';

  // 近 90 天區間（足夠抓 60 個交易日）
  const endDate   = toDateStr(new Date());
  const startDate = toDateStr(daysAgo(90));

  try {
    // ── 1. 股價資料 ──────────────────────────────────────
    const priceResp = await fetchJSON(`${BASE}?dataset=TaiwanStockPrice&data_id=${stockId}&start_date=${startDate}&end_date=${endDate}`);

    if (!priceResp?.data?.length) {
      return res.status(404).json({
        error: `找不到股票代碼 ${stockId} 的資料，請確認代碼（上市/上櫃皆支援）`
      });
    }

    const priceRows = priceResp.data; // [{ date, stock_id, stock_name, open, max, min, close, spread, Trading_Volume, ... }]
    const priceMap  = {};
    let   stockName = stockId;

    for (const r of priceRows) {
      priceMap[r.date] = parseFloat(r.close);
      if (r.stock_name) stockName = r.stock_name;
    }

    const sortedDates = Object.keys(priceMap).sort();
    const latestDate  = sortedDates[sortedDates.length - 1];
    const closePrice  = priceMap[latestDate];
    const prevDate    = sortedDates.length >= 2 ? sortedDates[sortedDates.length - 2] : null;
    const prevClose   = prevDate ? priceMap[prevDate] : null;

    // ── 2. 三大法人資料 ───────────────────────────────────
    // dataset: TaiwanStockInstitutionalInvestorsBuySell
    // 欄位: date, stock_id, buy, sell, name (外資=Foreign_Investor)
    const instResp = await fetchJSON(`${BASE}?dataset=TaiwanStockInstitutionalInvestorsBuySell&data_id=${stockId}&start_date=${startDate}&end_date=${endDate}`);

    let cost     = null;
    let costDays = 0;

    if (instResp?.data?.length) {
      // 只取外資（Foreign_Investor）的買賣張數
      const foreignRows = instResp.data.filter(r => r.name === 'Foreign_Investor');

      // 建立日期→外資買張對照表
      const foreignMap = {};
      for (const r of foreignRows) {
        foreignMap[r.date] = {
          buy:  parseInt(r.buy  || 0, 10),
          sell: parseInt(r.sell || 0, 10),
        };
      }

      // 近 60 個有價格且有外資買進的交易日，計算加權平均成本
      const eligibleDates = Object.keys(foreignMap)
        .filter(d => priceMap[d] && foreignMap[d].buy > 0)
        .sort()
        .reverse()
        .slice(0, 60);

      let totalValue  = 0;
      let totalShares = 0;
      for (const d of eligibleDates) {
        totalValue  += foreignMap[d].buy * priceMap[d];
        totalShares += foreignMap[d].buy;
      }

      if (totalShares > 0) {
        cost     = Math.round(totalValue / totalShares * 100) / 100;
        costDays = eligibleDates.length;
      }
    }

    if (!cost) {
      return res.status(200).json({
        code: stockId, name: stockName,
        closePrice, prevClose, cost: null, costDays: 0, date: latestDate,
        warning: '外資買賣資料不足（近期外資無買進），請改用手動輸入模式'
      });
    }

    return res.status(200).json({
      code: stockId, name: stockName,
      closePrice, prevClose,
      cost, costDays, date: latestDate,
    });

  } catch (err) {
    console.error('API error:', err);
    return res.status(500).json({
      error: '資料抓取失敗，請稍後再試',
      detail: err.message
    });
  }
}

// ── Helpers ─────────────────────────────────────────────

async function fetchJSON(url) {
  const resp = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(10000)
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
