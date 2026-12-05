// 📊 K 线时间轴 1:1 对齐的币本位持仓量 (OI) + 四色 ΔOI 副图数据引擎 (v88)
// 免费公开接口 · 严格与主图 candles 1:1 等长对齐（早期缺历史 OI 的 K 线使用空白占位点，杜绝逻辑索引左偏）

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
        return { base, bnSymbol: `${base}USDT` };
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

    async function fetchOiJson(host, path, paramsObj) {
        const u = new URL(path, "https://" + host);
        if (paramsObj) u.search = new URLSearchParams(paramsObj).toString();
        const url = u.toString();
        if (typeof smartFetchJson === "function") {
            try {
                const res = await smartFetchJson(url, { timeoutMs: 7500 });
                if (res && res.ok && res.data) return res.data;
            } catch (_) {}
        }
        try {
            const res = await fetch(url);
            if (res.ok) return await res.json();
        } catch (_) {}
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
        let rawBn = null;

        if (cached && (Date.now() - cached.ts) < OI_CACHE_TTL_MS) {
            rawBn = cached.rawBn;
        } else {
            const bnRes = await fetchOiJson("fapi.binance.com", "/futures/data/openInterestHist", {
                symbol: resolved.bnSymbol,
                period,
                limit: "500"
            });
            rawBn = Array.isArray(bnRes) ? bnRes : null;
            if (rawBn && rawBn.length > 0) {
                OI_CACHE.set(cacheKey, { rawBn, ts: Date.now() });
            }
        }

        if (!rawBn || rawBn.length < 2) {
            return { ok: false, reason: "FETCH_FAILED", message: `暂未获取到 ${resolved.base} 币本位持仓量 OI 数据` };
        }

        const bnPoints = rawBn
            .map(r => ({
                sec: Math.floor(Number(r.timestamp) / 1000),
                oiCoins: Number(r.sumOpenInterest),
                oiUsd: Number(r.sumOpenInterestValue)
            }))
            .filter(p => Number.isFinite(p.sec) && Number.isFinite(p.oiCoins) && p.oiCoins > 0)
            .sort((a, b) => a.sec - b.sec);

        if (bnPoints.length < 2) {
            return { ok: false, reason: "EMPTY", message: `${resolved.base} 持仓量历史数据不足` };
        }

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
            sourceLabel: `币本位 (${period})`,
            rows
        };
    };
})();
