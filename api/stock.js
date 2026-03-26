// api/stock.js — 兔兔指標後端 API
// 使用 openapi.twse.com.tw 新版 API（支援跨國 IP）

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { code } = req.query;
  if (!code) return res.status(400).json({ error: '請提供股票代碼' });

  const stockNo = code.trim().toUpperCase();

  try {
    // ── 1. 抓當日收盤價（openapi 新版，無 IP 限制）
    const dayResp = await fetchJSON(
      `https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL`
    );
    // 回傳格式：[{ 證券代號, 證券名稱, 收盤價, ... }, ...]
    const dayAll = Array.isArray(dayResp) ? dayResp : [];
    const dayRow = dayAll.find(r => r['證券代號'] === stockNo);

    if (!dayRow) {
      return res.status(404).json({
        error: `找不到股票代碼 ${stockNo}，請確認是否為上市股票（上櫃請用手動輸入）`
      });
    }

    const closePrice = parsePrice(dayRow['收盤價']);
    const stockName  = dayRow['證券名稱'] || stockNo;

    if (!closePrice) {
      return res.status(404).json({ error: `${stockNo} 今日無收盤資料（可能休市或暫停交易）` });
    }

    // ── 2. 抓近 3 個月三大法人資料計算外資成本
    //    新版 openapi 提供當日全市場法人資料
    //    歷史資料需用舊版按月查詢
    const months   = getRecentMonths(3);
    const buyMap   = {};  // date -> { buyShares, sellShares }
    const priceMap = {};  // date -> closePrice

    for (const ym of months) {
      // 三大法人（T86 個股）
      try {
        const t86 = await fetchJSON(
          `https://www.twse.com.tw/rwd/zh/fund/T86?date=${ym}01&stockNo=${stockNo}&response=json`,
          { 'Referer': 'https://www.twse.com.tw/zh/trading/foreign/t86.html' }
        );
        if (t86?.stat === 'OK' && Array.isArray(t86.data)) {
          for (const row of t86.data) {
            // [日期, 外資買進, 外資賣出, 外資淨買超, 投信買進, ...]
            const date  = normalizeDate(row[0]);
            const buy   = parseShares(row[1]);
            const sell  = parseShares(row[2]);
            buyMap[date] = { buyShares: buy, sellShares: sell };
          }
        }
      } catch (_) {}

      // 個股月成交（收盤價）
      try {
        const stock = await fetchJSON(
          `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${ym}01&stockNo=${stockNo}&response=json`,
          { 'Referer': 'https://www.twse.com.tw/zh/trading/historical/stock-day.html' }
        );
        if (stock?.stat === 'OK' && Array.isArray(stock.data)) {
          for (const row of stock.data) {
            // [日期, 成交股數, 成交金額, 開盤價, 最高價, 最低價, 收盤價, 漲跌, 成交筆數]
            const date  = normalizeDate(row[0]);
            const price = parsePrice(row[6]);
            if (price) priceMap[date] = price;
          }
        }
      } catch (_) {}
    }

    // ── 3. 計算外資加權平均成本（近 60 個有資料的交易日）
    const dates = Object.keys(buyMap)
      .filter(d => priceMap[d] && buyMap[d].buyShares > 0)
      .sort()
      .reverse()
      .slice(0, 60);

    let totalValue  = 0;
    let totalShares = 0;
    for (const d of dates) {
      totalValue  += buyMap[d].buyShares * priceMap[d];
      totalShares += buyMap[d].buyShares;
    }

    const cost = totalShares > 0
      ? Math.round(totalValue / totalShares * 100) / 100
      : null;

    if (!cost) {
      // 法人資料取不到時，回傳收盤價但提示成本無法計算
      return res.status(200).json({
        code: stockNo,
        name: stockName,
        closePrice,
        prevClose: null,
        cost: null,
        costDays: 0,
        date: dayRow['日期'] || '',
        warning: '外資買賣資料不足，無法估算成本，請改用手動輸入'
      });
    }

    // ── 4. 前日收盤（priceMap 裡最後兩筆）
    const allPriceDates = Object.keys(priceMap).sort();
    const prevClose = allPriceDates.length >= 2
      ? priceMap[allPriceDates[allPriceDates.length - 2]]
      : null;

    return res.status(200).json({
      code: stockNo,
      name: stockName,
      closePrice,
      prevClose,
      cost,
      costDays: dates.length,
      date: allPriceDates[allPriceDates.length - 1] || '',
    });

  } catch (err) {
    console.error('API error:', err);
    return res.status(500).json({
      error: '資料抓取失敗，請稍後再試或改用手動輸入',
      detail: err.message
    });
  }
}

// ── Helpers ──────────────────────────────

async function fetchJSON(url, extraHeaders = {}) {
  const resp = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'zh-TW,zh;q=0.9',
      ...extraHeaders
    },
    signal: AbortSignal.timeout(8000)
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} from ${url}`);
  return resp.json();
}

function parsePrice(s) {
  if (!s) return null;
  const n = parseFloat(String(s).replace(/,/g, ''));
  return isNaN(n) || n <= 0 ? null : n;
}

function parseShares(s) {
  if (!s) return 0;
  const n = parseInt(String(s).replace(/,/g, ''), 10);
  return isNaN(n) ? 0 : n;
}

// 民國年轉西元：112/03/15 → 2023-03-15
function normalizeDate(s) {
  if (!s) return s;
  s = String(s).trim();
  // 民國格式 YYY/MM/DD 或 YYY年MM月DD日
  const m = s.match(/^(\d{3})[\/年](\d{2})[\/月](\d{2})/);
  if (m) return `${parseInt(m[1]) + 1911}-${m[2]}-${m[3]}`;
  return s;
}

function getRecentMonths(n) {
  const months = [];
  const d = new Date();
  for (let i = 0; i < n; i++) {
    const y = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    months.unshift(`${y}${mo}`);
    d.setMonth(d.getMonth() - 1);
  }
  return months;
}
