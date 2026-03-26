// api/stock.js
// Vercel Serverless Function
// 抓取台灣證交所三大法人資料，計算外資累計成本

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET');

  const { code } = req.query;
  if (!code) return res.status(400).json({ error: '請提供股票代碼' });

  try {
    // 抓近 60 個交易日資料來估算外資成本
    const today = new Date();
    const results = [];

    // TWSE 三大法人 API：每次最多查一個月
    // 抓最近 3 個月，取近 60 筆
    const months = getRecentMonths(3);

    for (const ym of months) {
      const url = `https://www.twse.com.tw/rwd/zh/fund/T86?date=${ym}01&stockNo=${code}&response=json`;
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' }
      });
      const data = await resp.json();

      if (data.stat === 'OK' && data.data) {
        for (const row of data.data) {
          // row: [日期, 外資買進, 外資賣出, 外資淨買超, ...]
          const date = row[0];
          const buyShares  = parseNum(row[1]); // 外資買進張數
          const sellShares = parseNum(row[2]); // 外資賣出張數
          results.push({ date, buyShares, sellShares });
        }
      }
    }

    if (results.length === 0) {
      return res.status(404).json({ error: `找不到 ${code} 的資料，請確認股票代碼` });
    }

    // 抓收盤價（用來搭配買賣張數算成本）
    const priceMap = await fetchPrices(code, months);

    // 計算外資加權平均成本（近 N 日）
    const costResult = calcCost(results, priceMap);

    // 抓最新收盤價
    const latestPrice = await fetchLatestPrice(code);

    return res.status(200).json({
      code,
      cost: costResult.cost,
      costDays: costResult.days,
      closePrice: latestPrice.close,
      prevClose: latestPrice.prev,
      date: latestPrice.date,
      name: latestPrice.name,
    });

  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: '資料抓取失敗，請稍後再試', detail: err.message });
  }
}

// ── 計算外資加權平均成本 ──
function calcCost(records, priceMap) {
  // 取最近 60 筆有價格的記錄
  let totalBuyValue = 0;
  let totalBuyShares = 0;
  let days = 0;

  // 由新到舊排序
  const sorted = [...records].reverse();

  for (const r of sorted) {
    const price = priceMap[r.date];
    if (!price) continue;
    if (r.buyShares > 0) {
      totalBuyValue  += r.buyShares * price;
      totalBuyShares += r.buyShares;
    }
    days++;
    if (days >= 60) break;
  }

  if (totalBuyShares === 0) return { cost: null, days: 0 };
  return {
    cost: Math.round(totalBuyValue / totalBuyShares * 100) / 100,
    days
  };
}

// ── 抓收盤價 map ──
async function fetchPrices(code, months) {
  const map = {};
  for (const ym of months) {
    try {
      const url = `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${ym}01&stockNo=${code}&response=json`;
      const resp = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      const data = await resp.json();
      if (data.stat === 'OK' && data.data) {
        for (const row of data.data) {
          // row: [日期, 成交股數, 成交金額, 開盤, 最高, 最低, 收盤, 漲跌, 成交筆數]
          const date = row[0];
          const close = parseFloat(row[6].replace(/,/g, ''));
          if (!isNaN(close)) map[date] = close;
        }
      }
    } catch (_) {}
  }
  return map;
}

// ── 抓最新收盤價 ──
async function fetchLatestPrice(code) {
  try {
    const now = new Date();
    const ym = `${now.getFullYear()}${String(now.getMonth()+1).padStart(2,'0')}`;
    const url = `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${ym}01&stockNo=${code}&response=json`;
    const resp = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    const data = await resp.json();

    if (data.stat === 'OK' && data.data && data.data.length > 0) {
      const rows = data.data;
      const last = rows[rows.length - 1];
      const prev = rows.length > 1 ? rows[rows.length - 2] : null;
      return {
        date: last[0],
        name: data.title ? data.title.replace(/.*?\s/, '').trim() : code,
        close: parseFloat(last[6].replace(/,/g, '')),
        prev: prev ? parseFloat(prev[6].replace(/,/g, '')) : null,
      };
    }
  } catch (_) {}
  return { date: '', name: code, close: null, prev: null };
}

// ── 工具函式 ──
function parseNum(s) {
  if (!s) return 0;
  return parseInt(s.replace(/,/g, ''), 10) || 0;
}

function getRecentMonths(n) {
  const months = [];
  const d = new Date();
  for (let i = 0; i < n; i++) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    months.unshift(`${y}${m}`);
    d.setMonth(d.getMonth() - 1);
  }
  return months;
}
