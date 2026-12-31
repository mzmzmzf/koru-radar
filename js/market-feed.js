// 多市场行情网关与 K 线数据路由模块 (OKX / 东方财富美股 / Yahoo / CryptoCompare / 自定义中继)

function getCustomRelayBase() {
    const raw = (localStorage.getItem("quant_custom_relay_url") || "").trim();
    if (!raw) return "";
    return raw.replace(new RegExp("/+$"), "");
}

function buildRelayTargetUrl(relayBase, targetUrl) {
    const sep = relayBase.includes("?") ? "&" : "?";
    return `${relayBase}${sep}url=${encodeURIComponent(targetUrl)}`;
}

const OKX_API_HOSTS = ["https://www.okx.com", "https://aws.okx.com", "https://my.okx.com"];
const OKX_FAST_HOST_LS_KEY = "quant_okx_fast_host_v1";
let __okxFastHostMem = (() => {
    try {
        const saved = JSON.parse(localStorage.getItem(OKX_FAST_HOST_LS_KEY) || "null");
        if (saved && typeof saved.host === "string" && OKX_API_HOSTS.includes(saved.host) && (Date.now() - Number(saved.ts || 0)) < 3600000) {
            return saved.host;
        }
    } catch (e) {}
    return "";
})();

function rememberOkxFastHost(host) {
    if (!host || !OKX_API_HOSTS.includes(host)) return;
    __okxFastHostMem = host;
    try {
        localStorage.setItem(OKX_FAST_HOST_LS_KEY, JSON.stringify({ host, ts: Date.now() }));
    } catch (e) {}
}

function clearOkxFastHost(host) {
    if (!host || __okxFastHostMem === host) {
        __okxFastHostMem = "";
        try { localStorage.removeItem(OKX_FAST_HOST_LS_KEY); } catch (e) {}
    }
}

function extractOkxApiPath(url) {
    if (typeof url !== "string") return "";
    for (let i = 0; i < OKX_API_HOSTS.length; i++) {
        const prefix = OKX_API_HOSTS[i] + "/";
        if (url.startsWith(prefix)) {
            return url.slice(OKX_API_HOSTS[i].length);
        }
    }
    return "";
}

async function fetchJsonWithTimeout(url, timeoutMs = 2800, externalCtrl = null) {
    const ctrl = externalCtrl || new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) throw new Error("HTTP " + res.status);
        return await res.json();
    } catch (e) {
        clearTimeout(timer);
        throw e;
    }
}

function raceOkxHosts(okxPath, hosts, timeoutMs) {
    return new Promise((resolve, reject) => {
        if (!hosts.length) {
            reject(new Error("No OKX hosts"));
            return;
        }
        const ctrls = hosts.map(() => new AbortController());
        let settled = false;
        let failedCount = 0;
        let lastErr = null;

        hosts.forEach((host, idx) => {
            fetchJsonWithTimeout(host + okxPath, timeoutMs, ctrls[idx])
                .then((data) => {
                    if (settled) return;
                    if (!data || typeof data !== "object") {
                        throw new Error("Invalid OKX JSON");
                    }
                    settled = true;
                    ctrls.forEach((c, j) => {
                        if (j !== idx) {
                            try { c.abort(); } catch (e) {}
                        }
                    });
                    rememberOkxFastHost(host);
                    resolve({ data, host });
                })
                .catch((err) => {
                    if (settled) return;
                    lastErr = err;
                    failedCount += 1;
                    if (failedCount >= hosts.length) {
                        reject(lastErr || new Error("All OKX hosts failed"));
                    }
                });
        });
    });
}

async function smartFetchJson(targetUrl, opts = {}) {
    const timeoutMs = opts.timeoutMs || 2800;
    const customRelay = getCustomRelayBase();

    // 1. 若已配置自定义域名中继，优先走自定义中继（国内免翻墙直通）
    if (customRelay) {
        try {
            const relayedUrl = buildRelayTargetUrl(customRelay, targetUrl);
            const data = await fetchJsonWithTimeout(relayedUrl, timeoutMs);
            return { data, via: "CUSTOM_RELAY" };
        } catch (e) {}
    }

    // 2. OKX 专属：记住最快节点 + 多域名并发竞速（www / aws / my），避免串行死等超时
    const okxPath = extractOkxApiPath(targetUrl);
    if (okxPath) {
        const stickyHost = __okxFastHostMem;
        if (stickyHost) {
            try {
                const data = await fetchJsonWithTimeout(stickyHost + okxPath, Math.min(timeoutMs, 2200));
                if (data && typeof data === "object") {
                    return { data, via: "OKX_STICKY" };
                }
            } catch (e) {
                clearOkxFastHost(stickyHost);
            }
            const fallbackHosts = OKX_API_HOSTS.filter(h => h !== stickyHost);
            try {
                const { data } = await raceOkxHosts(okxPath, fallbackHosts, timeoutMs);
                return { data, via: "OKX_RACE" };
            } catch (e) {}
        } else {
            try {
                const { data } = await raceOkxHosts(okxPath, OKX_API_HOSTS, timeoutMs);
                return { data, via: "OKX_RACE" };
            } catch (e) {}
        }
        if (Array.isArray(opts.extraUrls)) {
            for (const extraUrl of opts.extraUrls) {
                try {
                    const data = await fetchJsonWithTimeout(extraUrl, timeoutMs);
                    return { data, via: "DIRECT" };
                } catch (e) {}
            }
        }
        throw new Error("All OKX routes failed for " + targetUrl);
    }

    // 3. 通用路由（非 OKX）
    const candidates = [targetUrl];
    if (Array.isArray(opts.extraUrls)) {
        opts.extraUrls.forEach(u => candidates.push(u));
    }

    for (const candidateUrl of candidates) {
        try {
            const data = await fetchJsonWithTimeout(candidateUrl, timeoutMs);
            return { data, via: "DIRECT" };
        } catch (e) {}
    }
    throw new Error("All routes failed for " + targetUrl);
}


function aggregateCandlesByStep(candles, step) {
    if (!step || step <= 1) return candles;
    const out = [];
    for (let i = 0; i < candles.length; i += step) {
        const chunk = candles.slice(i, i + step);
        if (!chunk.length) continue;
        let hi = -Infinity, lo = Infinity, volSum = 0;
        chunk.forEach(c => {
            if (c.high > hi) hi = c.high;
            if (c.low < lo) lo = c.low;
            volSum += (c.vol || 0);
        });
        out.push({
            time: chunk[0].time,
            open: chunk[0].open,
            high: hi,
            low: lo,
            close: chunk[chunk.length - 1].close,
            vol: volSum
        });
    }
    return out;
}

async function fetchCryptoCompareFallbackCandles(ticker, interval) {
    const sym = String(ticker || "").toUpperCase();
    if (sym === "KORU") return [];
    const cfgMap = {
        "1":   { ep: "histominute", agg: 1,  limit: 600 },
        "5":   { ep: "histominute", agg: 5,  limit: 600 },
        "15":  { ep: "histominute", agg: 15, limit: 600 },
        "60":  { ep: "histohour",   agg: 1,  limit: 600 },
        "240": { ep: "histohour",   agg: 4,  limit: 600 },
        "D":   { ep: "histoday",    agg: 1,  limit: 600 },
        "3D":  { ep: "histoday",    agg: 3,  limit: 600 },
        "W":   { ep: "histoday",    agg: 7,  limit: 600 },
        "M":   { ep: "histoday",    agg: 30, limit: 600 }
    };
    const cfg = cfgMap[interval] || cfgMap["60"];
    const url = `https://min-api.cryptocompare.com/data/v2/${cfg.ep}?fsym=${encodeURIComponent(sym)}&tsym=USD&limit=${cfg.limit}&aggregate=${cfg.agg}`;
    try {
        const json = await fetchJsonWithTimeout(url, 3200);
        const rows = json?.Data?.Data;
        if (Array.isArray(rows) && rows.length >= 5) {
            const out = [];
            const seen = new Set();
            rows.forEach(r => {
                if (r && r.time && r.close > 0 && !seen.has(r.time)) {
                    seen.add(r.time);
                    out.push({
                        time: Number(r.time),
                        open: Number(r.open),
                        high: Number(r.high),
                        low: Number(r.low),
                        close: Number(r.close),
                        vol: Number(r.volumeto) || Number(r.volumefrom) || 0
                    });
                }
            });
            return out;
        }
    } catch (e) {}
    return [];
}

function parseOkxCandleRows(rows) {
    if (!Array.isArray(rows) || !rows.length) return [];
    const seen = new Set();
    const out = [];
    for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i];
        const t = Math.floor(parseInt(row[0], 10) / 1000);
        if (!isFinite(t) || seen.has(t)) continue;
        seen.add(t);
        out.push({
            time: t,
            open: parseFloat(row[1]),
            high: parseFloat(row[2]),
            low: parseFloat(row[3]),
            close: parseFloat(row[4]),
            vol: parseFloat(row[5]) || 0
        });
    }
    return out;
}

async function fetchOkxCandlesForSymbol(symObj, interval, opts = {}) {
    const barMap = { "1": "1m", "5": "5m", "15": "15m", "60": "1H", "240": "4H", "D": "1Dutc", "3D": "3Dutc", "W": "1Wutc", "M": "1Mutc" };
    const bar = barMap[interval] || "1H";
    const pages = Math.max(1, Math.min(5, Number(opts.pages) || 3));
    const tk = String(symObj.ticker || symObj.id || "").toUpperCase().replace(/^OKX:/, "");
    const hasExplicitInstId = Boolean(symObj._resolvedOkxInstId || symObj.okxInstId);
    const candidates = [...new Set([
        symObj._resolvedOkxInstId,
        symObj.okxInstId || `${tk}-USDT-SWAP`,
        `${tk}-USDT-SWAP`,
        `X${tk}-USDT-SWAP`,
        `${tk}-USDT`
    ].filter(Boolean))];

    for (let ci = 0; ci < candidates.length; ci++) {
        const instId = candidates[ci];
        try {
            let activeBar = bar;
            const primaryUrl = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${activeBar}&limit=300`;
            let { data: json } = await smartFetchJson(primaryUrl, { timeoutMs: 2800 });
            if ((json?.code !== "0" || !Array.isArray(json.data) || json.data.length === 0) && activeBar.endsWith("utc")) {
                activeBar = activeBar.replace("utc", "");
                const fbUrl = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${activeBar}&limit=300`;
                const fbOut = await smartFetchJson(fbUrl, { timeoutMs: 2800 });
                json = fbOut.data;
            }
            if (json?.code === "0" && Array.isArray(json.data) && json.data.length >= 5) {
                symObj._resolvedOkxInstId = instId;
                symObj._resolvedOkxBar = activeBar;
                let merged = parseOkxCandleRows(json.data);

                // 自动续拉更早的历史分页（首屏传 pages: 1 时立刻返回秒出图，不阻塞）
                for (let p = 1; p < pages; p++) {
                    if (!merged.length) break;
                    const oldestMs = merged[0].time * 1000;
                    const histUrl = `https://www.okx.com/api/v5/market/history-candles?instId=${instId}&bar=${activeBar}&after=${oldestMs}&limit=300`;
                    try {
                        let { data: hJson } = await smartFetchJson(histUrl, { timeoutMs: 2600 });
                        if (hJson?.code !== "0" || !Array.isArray(hJson.data) || hJson.data.length === 0) {
                            const altUrl = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${activeBar}&after=${oldestMs}&limit=300`;
                            const altOut = await smartFetchJson(altUrl, { timeoutMs: 2600 });
                            hJson = altOut.data;
                        }
                        if (hJson?.code === "0" && Array.isArray(hJson.data) && hJson.data.length > 0) {
                            const older = parseOkxCandleRows(hJson.data).filter(x => x.time < merged[0].time);
                            if (!older.length) break;
                            merged = older.concat(merged);
                        } else {
                            break;
                        }
                    } catch (e) {
                        break;
                    }
                }
                return merged;
            }
        } catch (e) {
            // 网络层全域名失败时，若已知明确合约名，直接中止避免重复超时浪费时间
            if (hasExplicitInstId && ci === 0) break;
        }
    }

    // 仅对纯加密货币（BTC/ETH/SOL等）回退至 CryptoCompare 现货K线，避免误用错误数据源
    if (KNOWN_CRYPTO_ONLY.has(tk)) {
        return await fetchCryptoCompareFallbackCandles(tk, interval);
    }
    return [];
}

// 供主图向左拖动至边界时懒加载更早历史 K 线（支持单次续拉 2 页 ≈ 600 根，一路翻到上市起点）
window.fetchOlderOkxCandles = async function (symObj, interval, beforeSec, limit = 300, pages = 2) {
    if (!symObj || symObj.market !== "OKX" || !isFinite(beforeSec) || beforeSec <= 0) return [];
    const barMap = { "1": "1m", "5": "5m", "15": "15m", "60": "1H", "240": "4H", "D": "1Dutc", "3D": "3Dutc", "W": "1Wutc", "M": "1Mutc" };
    const tk = String(symObj.ticker || symObj.id || "").toUpperCase().replace(/^OKX:/, "");
    const instId = symObj._resolvedOkxInstId || symObj.okxInstId || `${tk}-USDT-SWAP`;
    const bar = symObj._resolvedOkxBar || barMap[interval] || "1H";
    let cursorSec = beforeSec;
    let collected = [];
    for (let p = 0; p < pages; p++) {
        const afterMs = Math.floor(cursorSec * 1000);
        try {
            const histUrl = `https://www.okx.com/api/v5/market/history-candles?instId=${instId}&bar=${bar}&after=${afterMs}&limit=${limit}`;
            let { data: json } = await smartFetchJson(histUrl, { timeoutMs: 3000 });
            if (json?.code !== "0" || !Array.isArray(json.data) || json.data.length === 0) {
                const altUrl = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${bar}&after=${afterMs}&limit=${limit}`;
                const altOut = await smartFetchJson(altUrl, { timeoutMs: 3000 });
                json = altOut.data;
            }
            if (json?.code === "0" && Array.isArray(json.data) && json.data.length > 0) {
                const batch = parseOkxCandleRows(json.data).filter(x => x.time < cursorSec);
                if (!batch.length) break;
                collected = batch.concat(collected);
                cursorSec = batch[0].time;
            } else {
                break;
            }
        } catch (e) {
            break;
        }
    }
    return collected;
};

// =========================================================================
// 币安永续合约（如 BTCUSDC · Maker 挂单 0 费率）K 线与全历史懒加载
// =========================================================================
function parseBinanceKlineRows(rows) {
    if (!Array.isArray(rows) || !rows.length) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const t = Math.floor(Number(r[0]) / 1000);
        if (!isFinite(t) || seen.has(t)) continue;
        seen.add(t);
        out.push({
            time: t,
            open: parseFloat(r[1]),
            high: parseFloat(r[2]),
            low: parseFloat(r[3]),
            close: parseFloat(r[4]),
            vol: parseFloat(r[5]) || 0
        });
    }
    return out;
}

window.fetchBinanceCandlesForSymbol = async function (symObj, interval, opts = {}) {
    const intMap = { "1": "1m", "5": "5m", "15": "15m", "60": "1h", "240": "4h", "D": "1d", "3D": "3d", "W": "1w", "M": "1M" };
    const bnInt = intMap[interval] || "15m";
    const symbol = String(symObj?.bnSymbol || symObj?.ticker || "BTCUSDC").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const pages = Math.max(1, Math.min(3, Number(opts.pages) || 2));

    try {
        const url1 = `https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${bnInt}&limit=1000`;
        const { data: rows1 } = await smartFetchJson(url1, { timeoutMs: 3200 });
        let merged = parseBinanceKlineRows(rows1);
        if (merged.length >= 5) {
            for (let p = 1; p < pages; p++) {
                const endMs = merged[0].time * 1000 - 1;
                const urlOlder = `https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${bnInt}&endTime=${endMs}&limit=1000`;
                try {
                    const { data: rowsOlder } = await smartFetchJson(urlOlder, { timeoutMs: 3000 });
                    const older = parseBinanceKlineRows(rowsOlder).filter(x => x.time < merged[0].time);
                    if (!older.length) break;
                    merged = older.concat(merged);
                } catch (e) {
                    break;
                }
            }
            return merged;
        }
    } catch (e) {}

    // 兜底：若币安接口暂不可达，回退到 OKX 对应永续合约以保证不断图
    if (symbol.startsWith("BTC")) {
        return await fetchOkxCandlesForSymbol({ ticker: "BTC", okxInstId: "BTC-USDT-SWAP", market: "OKX" }, interval, { pages: 2 });
    }
    if (symbol.startsWith("ETH")) {
        return await fetchOkxCandlesForSymbol({ ticker: "ETH", okxInstId: "ETH-USDT-SWAP", market: "OKX" }, interval, { pages: 2 });
    }
    return [];
};

window.fetchOlderBinanceCandles = async function (symObj, interval, beforeSec, limit = 1000) {
    if (!symObj || symObj.market !== "BN" || !isFinite(beforeSec) || beforeSec <= 0) return [];
    const intMap = { "1": "1m", "5": "5m", "15": "15m", "60": "1h", "240": "4h", "D": "1d", "3D": "3d", "W": "1w", "M": "1M" };
    const bnInt = intMap[interval] || "15m";
    const symbol = String(symObj.bnSymbol || symObj.ticker || "BTCUSDC").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const endMs = Math.floor(beforeSec * 1000) - 1;
    try {
        const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${bnInt}&endTime=${endMs}&limit=${limit}`;
        const { data: rows } = await smartFetchJson(url, { timeoutMs: 3200 });
        return parseBinanceKlineRows(rows).filter(x => x.time < beforeSec);
    } catch (e) {}
    return [];
};

window.fetchBinanceLivePrice = async function (symbol = "BTCUSDC") {
    const sym = String(symbol || "BTCUSDC").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const url = `https://fapi.binance.com/fapi/v1/ticker/price?symbol=${encodeURIComponent(sym)}`;
    try {
        const { data } = await smartFetchJson(url, { timeoutMs: 3000 });
        const px = parseFloat(data?.price) || 0;
        if (px > 0) return px;
    } catch (e) {}
    return 0;
};

function parseYahooChartPayload(json, aggStep = 1) {
    const result = json?.chart?.result?.[0];
    if (!result || !Array.isArray(result.timestamp) || !result.indicators?.quote?.[0]) return [];
    const tsArr = result.timestamp;
    const q = result.indicators.quote[0];
    const seenTimes = new Set();
    const rawCandles = [];

    for (let i = 0; i < tsArr.length; i++) {
        const t = tsArr[i];
        const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
        if (t == null || o == null || h == null || l == null || c == null) continue;
        if (!seenTimes.has(t)) {
            seenTimes.add(t);
            rawCandles.push({
                time: Number(t),
                open: Number(o),
                high: Number(h),
                low: Number(l),
                close: Number(c),
                vol: Number(q.volume?.[i]) || 0
            });
        }
    }
    if (rawCandles.length < 5) return [];
    return aggregateCandlesByStep(rawCandles, aggStep).slice(-5000);
}

function parseEastmoneyUsKlineRows(klines, aggStep = 1) {
    if (!Array.isArray(klines) || klines.length < 5) return [];
    const parsed = [];
    const seen = new Set();

    klines.forEach(line => {
        // fields2=f51,f52,f53,f54,f55,f56 -> 时间,开盘,收盘,最高,最低,成交量
        const parts = String(line).split(",");
        if (parts.length < 5) return;
        const m = parts[0].trim().match(/(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}):(\d{2}))?/);
        if (!m) return;

        const yr = Number(m[1]), mo = Number(m[2]), dy = Number(m[3]);
        const hr = m[4] !== undefined ? Number(m[4]) : 16;
        const mi = m[5] !== undefined ? Number(m[5]) : 0;
        // 美东时间 (America/New_York) 精确换算为 UTC 秒时间戳，使图表 UTC+8 坐标完全准确
        const isDst = (mo > 3 && mo < 11) || (mo === 3 && dy >= 8) || (mo === 11 && dy <= 7);
        const utcOffsetHours = isDst ? 4 : 5;
        const ts = Math.floor(Date.UTC(yr, mo - 1, dy, hr + utcOffsetHours, mi, 0) / 1000);

        const o = parseFloat(parts[1]);
        const c = parseFloat(parts[2]);
        const h = parseFloat(parts[3]);
        const l = parseFloat(parts[4]);
        const v = parseFloat(parts[5]) || 0;
        if (!isFinite(o) || !isFinite(c) || !isFinite(h) || !isFinite(l) || c <= 0) return;
        if (!seen.has(ts)) {
            seen.add(ts);
            parsed.push({ time: ts, open: o, high: h, low: l, close: c, vol: v });
        }
    });

    parsed.sort((a, b) => a.time - b.time);
    if (parsed.length < 5) return [];
    return aggregateCandlesByStep(parsed, aggStep).slice(-5000);
}

async function resolveEastmoneyUsSecId(ticker) {
    const tk = String(ticker || "").toUpperCase();
    if (EM_US_SECID_MAP[tk]) return EM_US_SECID_MAP[tk];
    try {
        const cachedMap = JSON.parse(localStorage.getItem("quant_em_secid_cache") || "{}");
        if (cachedMap[tk]) return cachedMap[tk];
    } catch (e) {}

    try {
        const suggestUrl = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(tk)}&type=14&token=D43BF722C8E33BDC906FB84D85E756E8&count=6`;
        const json = await fetchJsonWithTimeout(suggestUrl, 2600);
        const items = json?.QuotationCodeTable?.Data;
        if (Array.isArray(items)) {
            const hit = items.find(x =>
                String(x.Code || "").toUpperCase() === tk &&
                ["105", "106", "107"].includes(String(x.MktNum || ""))
            );
            if (hit && hit.QuoteID) {
                try {
                    const cachedMap = JSON.parse(localStorage.getItem("quant_em_secid_cache") || "{}");
                    cachedMap[tk] = hit.QuoteID;
                    localStorage.setItem("quant_em_secid_cache", JSON.stringify(cachedMap));
                } catch (e) {}
                return hit.QuoteID;
            }
        }
    } catch (e) {}
    return "";
}

async function fetchEastmoneyUsCandles(symObj, interval) {
    const tk = String(symObj.ticker || symObj.id || "").toUpperCase().replace(/^US:/, "");
    if (!tk) return [];

    // 东方财富 K 线周期代码: 1=1m, 5=5m, 15=15m, 60=1H, 101=1D, 102=1W, 103=1M
    const kltMap = { "1": "1", "5": "5", "15": "15", "60": "60", "240": "60", "D": "101", "3D": "101", "W": "102", "M": "103" };
    const aggMap = { "1": 1,   "5": 1,   "15": 1,    "60": 1,    "240": 4,    "D": 1,     "3D": 3,     "W": 1,     "M": 1 };
    const klt = kltMap[interval] || "60";
    const aggStep = aggMap[interval] || 1;
    const isMacroTf = ["D", "3D", "W", "M"].includes(interval);
    const lmt = isMacroTf ? 5000 : Math.min(2400, 1000 * aggStep);

    const knownSecId = symObj.emSecId || await resolveEastmoneyUsSecId(tk);
    const secIdCandidates = [...new Set([
        knownSecId,
        `105.${tk}`,
        `107.${tk}`,
        `106.${tk}`
    ].filter(Boolean))];

    for (const secid of secIdCandidates) {
        try {
            const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(secid)}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56&klt=${klt}&fqt=1&end=20500101&lmt=${lmt}`;
            const json = await fetchJsonWithTimeout(url, 3200);
            const klines = json?.data?.klines;
            const candles = parseEastmoneyUsKlineRows(klines, aggStep);
            if (candles.length >= 5) {
                symObj.emSecId = secid;
                return candles;
            }
        } catch (e) {}
    }
    return [];
}

async function fetchUsEquityCandlesForSymbol(symObj, interval) {
    const ticker = String(symObj.ticker || symObj.id || "").toUpperCase().replace(/^US:/, "");
    const cfgMap = {
        "1":   { yfInt: "1m",  yfRange: "5d",  agg: 1 },
        "5":   { yfInt: "5m",  yfRange: "1mo", agg: 1 },
        "15":  { yfInt: "15m", yfRange: "1mo", agg: 1 },
        "60":  { yfInt: "60m", yfRange: "3mo", agg: 1 },
        "240": { yfInt: "60m", yfRange: "6mo", agg: 4 },
        "D":   { yfInt: "1d",  yfRange: "max", agg: 1 },
        "3D":  { yfInt: "1d",  yfRange: "max", agg: 3 },
        "W":   { yfInt: "1wk", yfRange: "max", agg: 1 },
        "M":   { yfInt: "1mo", yfRange: "max", agg: 1 }
    };
    const cfg = cfgMap[interval] || cfgMap["60"];
    const yfUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${cfg.yfInt}&range=${cfg.yfRange}&includePrePost=false`;

    // 1. 优先通过国内三网直连的东方财富美股/ETF K线接口获取（全周期 1m/5m/15m/1H/4H/1D/1W/1M 免翻墙秒出）
    const emCandles = await fetchEastmoneyUsCandles(symObj, interval);
    if (emCandles.length >= 5) return emCandles;

    // 2. 若已配置自定义中继，走自定义中继请求 Yahoo Finance
    const customRelay = getCustomRelayBase();
    if (customRelay) {
        try {
            const json = await fetchJsonWithTimeout(buildRelayTargetUrl(customRelay, yfUrl), 4000);
            const candles = parseYahooChartPayload(json, cfg.agg);
            if (candles.length >= 5) return candles;
        } catch (e) {}
    }

    // 3. 备用公共镜像代理
    const candidateUrls = [
        `https://corsproxy.io/?url=${encodeURIComponent(yfUrl)}`,
        `https://api.allorigins.win/raw?url=${encodeURIComponent(yfUrl)}`
    ];
    for (const u of candidateUrls) {
        try {
            const json = await fetchJsonWithTimeout(u, 2800);
            const candles = parseYahooChartPayload(json, cfg.agg);
            if (candles.length >= 5) return candles;
        } catch (e) {}
    }
    return [];
}

// 本地只读实盘仓位与挂单同步客户端（仅向本机只读服务发 GET 请求）
(function initLiveReadonlyBridgeClient() {
    const LS_ENABLED = "quant_live_readonly_enabled";
    const LS_BRIDGE_URL = "quant_readonly_bridge_url";
    const DEFAULT_BRIDGE_URL = "http://localhost:8787";

    let enabled = localStorage.getItem(LS_ENABLED) === "true";
    let pollTimer = null;
    let lastSnapshot = null;
    let lastOnline = false;
    let lastErrorToastTs = 0;

    function getBridgeBaseUrl() {
        const saved = (localStorage.getItem(LS_BRIDGE_URL) || "").trim().replace(/\/+$/, "");
        return saved || DEFAULT_BRIDGE_URL;
    }

    function syncReadonlyButtonUI() {
        const btn = document.getElementById("btnToggleLiveReadonly");
        if (!btn) return;
        btn.classList.toggle("active", enabled);
        if (!enabled) {
            btn.textContent = "🔌 实盘仓位";
        } else if (lastOnline) {
            const bnCnt = (lastSnapshot?.binance?.positions || []).length;
            const okxCnt = (lastSnapshot?.okx?.positions || []).length;
            const ordCnt = (lastSnapshot?.binance?.orders || []).length + (lastSnapshot?.okx?.orders || []).length;
            const errMsg = [lastSnapshot?.binance?.error, lastSnapshot?.okx?.error].filter(Boolean).join(" | ");
            const total = bnCnt + okxCnt;
            if (errMsg) {
                btn.textContent = "⚠️ 实盘:异常";
                btn.title = `只读接口返回异常：${errMsg}`;
            } else if (total > 0) {
                btn.textContent = `🔌 实盘仓位(${total})`;
                btn.title = `实盘只读已同步：${total} 个持仓 · ${ordCnt} 笔挂单`;
            } else if (ordCnt > 0) {
                btn.textContent = `🔌 实盘挂单(${ordCnt})`;
                btn.title = `当前空仓，有 ${ordCnt} 笔未成交挂单`;
            } else {
                btn.textContent = "🔌 实盘:空仓";
                btn.title = "本地只读桥在线，当前账户无持仓与挂单";
            }
        } else {
            btn.textContent = "🔌 实盘:待连";
            btn.title = "未连接到本地只读桥 (http://localhost:8787)";
        }
    }

    async function pollLiveReadonlySnapshot(manualTrigger = false) {
        if (!enabled) return null;
        const baseUrl = getBridgeBaseUrl();
        try {
            const ctrl = new AbortController();
            const tid = setTimeout(() => ctrl.abort(), 4500);
            const resp = await fetch(`${baseUrl}/api/readonly/snapshot`, {
                method: "GET",
                cache: "no-store",
                signal: ctrl.signal
            });
            clearTimeout(tid);
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const data = await resp.json();
            if (!data || !data.ok) throw new Error("Invalid bridge payload");
            lastSnapshot = data;
            lastOnline = true;
            syncReadonlyButtonUI();
            if (typeof renderAllLwPriceLines === "function") renderAllLwPriceLines();
            if (manualTrigger && typeof showToast === "function") {
                const bnCfg = data.binance?.configured;
                const okxCfg = data.okx?.configured;
                const posCnt = (data.binance?.positions?.length || 0) + (data.okx?.positions?.length || 0);
                const ordCnt = (data.binance?.orders?.length || 0) + (data.okx?.orders?.length || 0);
                if (!bnCfg && !okxCfg) {
                    showToast("🔌 本地桥已连通，请在配置文件中填入币安或 OKX 只读凭证");
                } else {
                    const errs = [data.binance?.error, data.okx?.error].filter(Boolean);
                    if (errs.length) {
                        showToast(`⚠️ 只读同步部分异常: ${errs[0].slice(0, 48)}`);
                    } else {
                        showToast(`🔌 实盘只读已同步：${posCnt} 个持仓 · ${ordCnt} 笔挂单`);
                    }
                }
            }
            return data;
        } catch (err) {
            lastOnline = false;
            syncReadonlyButtonUI();
            const now = Date.now();
            if ((manualTrigger || now - lastErrorToastTs > 60000) && typeof showToast === "function") {
                lastErrorToastTs = now;
                showToast("🔌 未检测到本地只读桥，请先在 Mac 终端启动本地只读服务");
            }
            return null;
        }
    }

    function stopPolling() {
        if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
    }

    function startPolling() {
        stopPolling();
        pollLiveReadonlySnapshot(true);
        pollTimer = setInterval(() => {
            if (document.visibilityState === "visible" && enabled) {
                pollLiveReadonlySnapshot(false);
            }
        }, 10000);
    }

    function toggleLiveReadonlyPositions(forceState) {
        enabled = typeof forceState === "boolean" ? forceState : !enabled;
        try { localStorage.setItem(LS_ENABLED, enabled ? "true" : "false"); } catch (e) {}
        if (enabled) {
            startPolling();
        } else {
            stopPolling();
            lastOnline = false;
            if (typeof showToast === "function") showToast("已关闭实盘只读仓位线");
        }
        syncReadonlyButtonUI();
        if (typeof renderAllLwPriceLines === "function") renderAllLwPriceLines();
    }

    function matchActiveSymbol(row, symObj) {
        if (!row || !symObj) return false;
        const rowSym = String(row.symbol || "").toUpperCase();
        if (symObj.market === "BN" && row.exchange === "BN") {
            const target = String(symObj.bnSymbol || symObj.ticker || "").toUpperCase();
            return rowSym === target;
        }
        if (symObj.market === "OKX" && row.exchange === "OKX") {
            const target = String(symObj.okxInstId || `${symObj.ticker}-USDT-SWAP`).toUpperCase();
            return rowSym === target;
        }
        return false;
    }

    const LS_STYLE = "quant_live_readonly_style_v1";
    const DEFAULT_STYLE = {
        entryWidth: 2,
        entryStyle: "solid",
        entryColor: "auto",
        orderStyle: "dotted",
        showLimitOrders: true
    };
    let styleCfg = (() => {
        try {
            const saved = JSON.parse(localStorage.getItem(LS_STYLE) || "null");
            if (saved && typeof saved === "object") return { ...DEFAULT_STYLE, ...saved };
        } catch (e) {}
        return { ...DEFAULT_STYLE };
    })();

    function saveStyleCfg() {
        try { localStorage.setItem(LS_STYLE, JSON.stringify(styleCfg)); } catch (e) {}
    }

    function syncLiveReadonlyStyleUI() {
        document.querySelectorAll(".lr-style-btn").forEach(b => {
            b.classList.toggle("active", b.dataset.lrStyle === styleCfg.entryStyle);
        });
        document.querySelectorAll(".lr-width-btn").forEach(b => {
            b.classList.toggle("active", Number(b.dataset.lrWidth) === Number(styleCfg.entryWidth));
        });
        document.querySelectorAll(".lr-color-btn").forEach(b => {
            b.classList.toggle("active", b.dataset.lrColor === styleCfg.entryColor);
        });
        document.querySelectorAll(".lr-ordstyle-btn").forEach(b => {
            b.classList.toggle("active", b.dataset.lrOrdstyle === styleCfg.orderStyle);
        });
        const limBtn = document.getElementById("btnLrToggleLimitOrders");
        if (limBtn) {
            limBtn.classList.toggle("active", Boolean(styleCfg.showLimitOrders));
            limBtn.textContent = styleCfg.showLimitOrders ? "限价挂单:开" : "限价挂单:关";
        }
    }

    function toggleLiveReadonlyStyleBar(forceState) {
        const bar = document.getElementById("liveReadonlyStyleBar");
        const btn = document.getElementById("btnToggleLiveStyleBar");
        if (!bar) return;
        const nextOpen = typeof forceState === "boolean" ? forceState : bar.style.display === "none";
        bar.style.display = nextOpen ? "flex" : "none";
        if (btn) btn.classList.toggle("active", nextOpen);
        syncLiveReadonlyStyleUI();
    }

    function setLiveReadonlyStyle(patch) {
        if (!patch || typeof patch !== "object") return;
        if (patch.reset) {
            styleCfg = { ...DEFAULT_STYLE };
        } else {
            if (patch.entryStyle) styleCfg.entryStyle = patch.entryStyle;
            if (patch.entryWidth) styleCfg.entryWidth = Math.max(1, Math.min(4, Number(patch.entryWidth) || 2));
            if (patch.entryColor) styleCfg.entryColor = patch.entryColor;
            if (patch.orderStyle) styleCfg.orderStyle = patch.orderStyle;
            if (patch.toggleLimitOrders) styleCfg.showLimitOrders = !styleCfg.showLimitOrders;
        }
        saveStyleCfg();
        syncLiveReadonlyStyleUI();
        if (typeof renderAllLwPriceLines === "function") renderAllLwPriceLines();
    }

    function getLiveReadonlyChartLines(symObj) {
        if (!enabled || !lastSnapshot || !symObj) return [];
        const bucket = symObj.market === "BN" ? lastSnapshot.binance : (symObj.market === "OKX" ? lastSnapshot.okx : null);
        if (!bucket) return [];

        const lines = [];
        const positions = (bucket.positions || []).filter(p => matchActiveSymbol(p, symObj));
        const orders = (bucket.orders || []).filter(o => matchActiveSymbol(o, symObj));

        positions.forEach(pos => {
            const isLong = pos.side === "LONG";
            const pnl = Number(pos.unrealizedPnl || 0);
            const pnlStr = `${pnl >= 0 ? "+" : "-"}$${Math.abs(pnl).toFixed(1)}`;
            const levStr = pos.leverage > 0 ? `${Math.round(pos.leverage)}x ` : "";
            const entryCol = (styleCfg.entryColor && styleCfg.entryColor !== "auto")
                ? styleCfg.entryColor
                : (isLong ? "#10b981" : "#ef4444");
            if (isFinite(pos.entryPrice) && pos.entryPrice > 0) {
                lines.push({
                    price: pos.entryPrice,
                    color: entryCol,
                    lineWidth: Number(styleCfg.entryWidth) || 2,
                    style: styleCfg.entryStyle || "solid",
                    title: `${isLong ? "🟢实盘多" : "🔴实盘空"} ${levStr}${pnlStr}`
                });
            }
            if (isFinite(pos.liqPrice) && pos.liqPrice > 0) {
                lines.push({
                    price: pos.liqPrice,
                    color: "#f97316",
                    lineWidth: 1,
                    style: "dashed",
                    title: "☠️实盘强平"
                });
            }
        });

        orders.slice(0, 8).forEach(ord => {
            if (!isFinite(ord.price) || ord.price <= 0) return;
            const t = String(ord.type || "").toUpperCase();
            const isSl = t.includes("STOP") && !t.includes("TAKE_PROFIT");
            const isTp = t.includes("TAKE_PROFIT");
            if (!isSl && !isTp && !styleCfg.showLimitOrders) return;
            const isBuy = String(ord.side || "").toUpperCase() === "BUY";
            let title = isBuy ? "📥实盘买单" : "📤实盘卖单";
            let color = isBuy ? "#34d399" : "#fb7185";
            if (isSl) { title = "🛑实盘止损"; color = "#ef4444"; }
            else if (isTp) { title = "🎯实盘止盈"; color = "#10b981"; }
            lines.push({
                price: ord.price,
                color,
                lineWidth: 1,
                style: styleCfg.orderStyle || "dotted",
                title
            });
        });

        return lines;
    }

    window.toggleLiveReadonlyPositions = toggleLiveReadonlyPositions;
    window.pollLiveReadonlySnapshot = pollLiveReadonlySnapshot;
    window.getLiveReadonlyChartLines = getLiveReadonlyChartLines;
    window.syncReadonlyButtonUI = syncReadonlyButtonUI;
    window.toggleLiveReadonlyStyleBar = toggleLiveReadonlyStyleBar;
    window.setLiveReadonlyStyle = setLiveReadonlyStyle;

    document.addEventListener("DOMContentLoaded", () => {
        syncReadonlyButtonUI();
        syncLiveReadonlyStyleUI();
        if (enabled) {
            setTimeout(() => startPolling(), 900);
        }
    });
})();

