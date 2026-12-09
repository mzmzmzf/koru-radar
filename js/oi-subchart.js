// 📊 K 线时间轴 1:1 对齐的币本位持仓量 (OI) + 四色 ΔOI 副图数据引擎 (v95)
// 免费公开接口 · 修复 smartFetchJson 中继返回值判定 + Binance→OKX→Bybit 单源自动容灾（严禁混源跳变）
// 严格与主图 candles 1:1 等长对齐（早期缺历史 OI 的 K 线使用空白占位点，杜绝逻辑索引左偏）

(function () {
    const OI_CACHE = new Map();
    const OI_CACHE_TTL_MS = 45 * 1000;

    function resolveCryptoOiSymbol(symObj) {
        if (!symObj) return null;
        const mkt = String(symObj.market || "").toUpperCase();
        if (mkt === "US") return null;
        const raw = String(symObj.bnSymbol || symObj.ticker || symObj.label || "").toUpperCase();
        const base = raw.replace(/(USDC|USDT|USD|-SWAP|-USDT|-USD|\.P)$/g, "").replace(/[^A-Z0-9]/g, "");
        if (!base || ["EWY", "KORU", "QQQ", "NVDA", "SOXX", "SMH", "SPY", "MSTR", "IBIT"].includes(base)) {
            return null;
        }
        return { base, bnSymbol: `${base}USDT`, okxInstId: `${base}-USDT-SWAP` };
    }

    function mapIntervalToOiPeriod(interval) {
        const raw = String(interval || "60").trim();
        const iv = raw.toLowerCase();
        if (iv === "1" || iv === "3" || iv === "5" || iv === "1m" || iv === "3m" || iv === "5m") return "5m";
        if (iv === "15" || iv === "15m") return "15m";
        if (iv === "30" || iv === "30m") return "30m";
        if (iv === "60" || iv === "120" || iv === "1h" || iv === "2h") return "1h";
        if (iv === "240" || iv === "360" || iv === "720" || iv === "4h" || iv === "6h" || iv === "12h") return "4h";
        return "1d";
    }

    function mapPeriodToOkx(period) {
        const m = { "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1H", "4h": "4H", "1d": "1D" };
        return m[period] || "1H";
    }

    function mapPeriodToBybit(period) {
        const m = { "5m": "5min", "15m": "15min", "30m": "30min", "1h": "1h", "4h": "4h", "1d": "1d" };
        return m[period] || "1h";
    }

    async function fetchOiJson(host, path, paramsObj) {
        const u = new URL(path, "https://" + host);
        if (paramsObj) u.search = new URLSearchParams(paramsObj).toString();
        const url = u.toString();
        if (typeof smartFetchJson === "function") {
            try {
                const res = await smartFetchJson(url, { timeoutMs: 7500 });
                if (res && res.data !== undefined && res.data !== null) return res.data;
            } catch (_) {}
        }
        try {
            const res = await fetch(url);
            if (res.ok) return await res.json();
        } catch (_) {}
        return null;
    }

    async function fetchSingleSourceOiPoints(resolved, period) {
        // 1. 主源：Binance 永续币本位历史持仓量
        const bnRes = await fetchOiJson("fapi.binance.com", "/futures/data/openInterestHist", {
            symbol: resolved.bnSymbol,
            period,
            limit: "500"
        });
        if (Array.isArray(bnRes) && bnRes.length >= 2) {
            const pts = bnRes
                .map(r => ({
                    sec: Math.floor(Number(r.timestamp) / 1000),
                    oiCoins: Number(r.sumOpenInterest),
                    oiUsd: Number(r.sumOpenInterestValue)
                }))
                .filter(p => Number.isFinite(p.sec) && Number.isFinite(p.oiCoins) && p.oiCoins > 0)
                .sort((a, b) => a.sec - b.sec);
            if (pts.length >= 2) {
                return { points: pts, exchangeTag: "币安币本位" };
            }
        }

        // 2. 容灾源 1：OKX 永续币本位历史持仓量（独立单源，绝不与币安混拼）
        const okxRes = await fetchOiJson("www.okx.com", "/api/v5/rubik/stat/contracts/open-interest-history", {
            instId: resolved.okxInstId,
            period: mapPeriodToOkx(period),
            limit: "100"
        });
        if (okxRes && String(okxRes.code) === "0" && Array.isArray(okxRes.data) && okxRes.data.length >= 2) {
            const pts = okxRes.data
                .map(r => ({
                    sec: Math.floor(Number(r[0]) / 1000),
                    oiCoins: Number(r[2]),
                    oiUsd: Number(r[3])
                }))
                .filter(p => Number.isFinite(p.sec) && Number.isFinite(p.oiCoins) && p.oiCoins > 0)
                .sort((a, b) => a.sec - b.sec);
            if (pts.length >= 2) {
                return { points: pts, exchangeTag: "OKX币本位" };
            }
        }

        // 3. 容灾源 2：Bybit 线性永续币本位历史持仓量（独立单源）
        const bybitRes = await fetchOiJson("api.bybit.com", "/v5/market/open-interest", {
            category: "linear",
            symbol: resolved.bnSymbol,
            intervalTime: mapPeriodToBybit(period),
            limit: "200"
        });
        const bybitList = bybitRes && Number(bybitRes.retCode) === 0 && Array.isArray(bybitRes.result?.list)
            ? bybitRes.result.list
            : null;
        if (bybitList && bybitList.length >= 2) {
            const pts = bybitList
                .map(r => ({
                    sec: Math.floor(Number(r.timestamp) / 1000),
                    oiCoins: Number(r.openInterest),
                    oiUsd: null
                }))
                .filter(p => Number.isFinite(p.sec) && Number.isFinite(p.oiCoins) && p.oiCoins > 0)
                .sort((a, b) => a.sec - b.sec);
            if (pts.length >= 2) {
                return { points: pts, exchangeTag: "Bybit币本位" };
            }
        }

        return null;
    }

    function fmtOiCoins(val, base, signed = false) {
        const n = Number(val);
        if (!Number.isFinite(n)) return "--";
        const sign = signed ? (n > 0 ? "+" : (n < 0 ? "-" : "")) : (n < 0 ? "-" : "");
        const abs = Math.abs(n);
        if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M ${base}`;
        if (abs >= 1e4) return `${sign}${(abs / 1e3).toFixed(1)}K ${base}`;
        if (abs >= 1e3) return `${sign}${Math.round(abs).toLocaleString("en-US")} ${base}`;
        return `${sign}${abs.toFixed(0)} ${base}`;
    }

    window.formatOiSubchartCoins = fmtOiCoins;

    window.fetchAlignedOiSubchartData = async function (candles, symObj, interval) {
        const resolved = resolveCryptoOiSymbol(symObj);
        if (!resolved) {
            return { ok: false, reason: "NON_CRYPTO", message: "当前为美股/ETF 品种，暂无合约持仓量 OI（切至 BTC / ETH / ZEC 自动显示）" };
        }
        if (!Array.isArray(candles) || candles.length < 2) {
            return { ok: false, reason: "NO_CANDLES", message: "等待 K 线数据加载..." };
        }

        const period = mapIntervalToOiPeriod(interval);
        const cacheKey = `${resolved.bnSymbol}_${period}`;
        const cached = OI_CACHE.get(cacheKey);
        let fetched = null;

        if (cached && (Date.now() - cached.ts) < OI_CACHE_TTL_MS) {
            fetched = cached.fetched;
        } else {
            fetched = await fetchSingleSourceOiPoints(resolved, period);
            if (fetched && fetched.points.length >= 2) {
                OI_CACHE.set(cacheKey, { fetched, ts: Date.now() });
            }
        }

        if (!fetched || fetched.points.length < 2) {
            return { ok: false, reason: "FETCH_FAILED", message: `暂未获取到 ${resolved.base} 币本位持仓量 OI 数据` };
        }

        const bnPoints = fetched.points;
        const exchangeTag = fetched.exchangeTag || "币本位";

        const periodSec = period === "5m" ? 300 : (period === "15m" ? 900 : (period === "30m" ? 1800 : (period === "1h" ? 3600 : (period === "4h" ? 14400 : 86400))));
        const maxGap = Math.max(periodSec * 1.6, 1800);

        let ptr = 0;
        let lastValidOi = null;
        let validCount = 0;
        const rows = [];

        // 严格保持与主图 candles 1:1 等长（缺历史 OI 的早期 K 线用 oiCoins:null 空白占位，确保逻辑索引完全对齐）
        for (let i = 0; i < candles.length; i++) {
            const c = candles[i];
            const t = Number(c.time);
            while (ptr + 1 < bnPoints.length && bnPoints[ptr + 1].sec <= t) {
                ptr++;
            }
            const pt = bnPoints[ptr];
            if (!pt || t < pt.sec || (t - pt.sec) > maxGap) {
                rows.push({
                    time: t,
                    oiCoins: null,
                    deltaCoins: null,
                    deltaPct: null,
                    priceUp: c.close >= c.open,
                    regime: "NONE",
                    label: "",
                    color: "transparent"
                });
                continue;
            }

            const totalCoins = pt.oiCoins;
            const deltaCoins = lastValidOi !== null ? (totalCoins - lastValidOi) : 0;
            const deltaPct = (lastValidOi !== null && lastValidOi > 0) ? (deltaCoins / lastValidOi) * 100 : 0;
            lastValidOi = totalCoins;
            validCount++;
            const priceUp = c.close >= c.open;

            let regime = "FLAT";
            let label = "⚪ 持仓持平";
            let color = "#94a3b8";

            if (Math.abs(deltaCoins) < 1e-6) {
                regime = "FLAT";
                label = "⚪ 持仓持平";
                color = "#94a3b8";
            } else if (priceUp && deltaCoins < 0) {
                regime = "SHORT_COVER";
                label = "🟠 价涨减仓（空头回补虚火 · 勿追多）";
                color = "#f59e0b";
            } else if (priceUp && deltaCoins > 0) {
                regime = "LONG_BUILD";
                label = "🟢 价涨增仓（真多头进场）";
                color = "#10b981";
            } else if (!priceUp && deltaCoins > 0) {
                regime = "SHORT_BUILD";
                label = "🔴 价跌增仓（空头主动加仓）";
                color = "#ef4444";
            } else {
                regime = "LONG_FLUSH";
                label = "⚪ 价跌减仓（多头出清）";
                color = "#94a3b8";
            }

            rows.push({
                time: t,
                oiCoins: totalCoins,
                deltaCoins,
                deltaPct,
                priceUp,
                regime,
                label,
                color
            });
        }

        return {
            ok: validCount >= 2,
            base: resolved.base,
            period,
            sourceLabel: `${exchangeTag} (${period})`,
            rows
        };
    };
})();
