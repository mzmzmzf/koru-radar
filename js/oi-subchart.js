// 📊 K 线时间轴 1:1 对齐的币本位持仓量 (OI) + 四色 ΔOI 副图数据引擎
// 免费公开接口 · 复用终端 smartFetchJson · 专为「价涨 OI 减 = 空头平仓虚火」实战自测打造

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
        const iv = String(interval || "1h").toLowerCase();
        if (iv === "1m" || iv === "5m") return "5m";
        if (iv === "15m") return "15m";
        if (iv === "30m") return "30m";
        if (iv === "1h" || iv === "2h") return "1h";
        if (iv === "4h" || iv === "6h" || iv === "12h") return "4h";
        return "1d";
    }

    function mapPeriodToOkx(period) {
        if (period === "5m") return "5m";
        if (period === "1h") return "1H";
        if (period === "1d") return "1D";
        return null;
    }

    async function fetchOiJson(host, path, paramsObj) {
        const u = new URL(path, "https://" + host);
        if (paramsObj) u.search = new URLSearchParams(paramsObj).toString();
        const url = u.toString();
        if (typeof smartFetchJson === "function") {
            try {
                const res = await smartFetchJson(url, { timeoutMs: 7000 });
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
        let rawOkx = null;

        if (cached && (Date.now() - cached.ts) < OI_CACHE_TTL_MS) {
            rawBn = cached.rawBn;
            rawOkx = cached.rawOkx;
        } else {
            const okxPeriod = mapPeriodToOkx(period);
            const jobs = [
                fetchOiJson("fapi.binance.com", "/futures/data/openInterestHist", {
                    symbol: resolved.bnSymbol,
                    period,
                    limit: "200"
                })
            ];
            if (okxPeriod) {
                jobs.push(fetchOiJson("www.okx.com", "/api/v5/rubik/stat/contracts/open-interest-volume", {
                    ccy: resolved.base,
                    period: okxPeriod
                }));
            }
            const [bnRes, okxRes] = await Promise.all(jobs);
            rawBn = Array.isArray(bnRes) ? bnRes : null;
            rawOkx = (okxRes && Array.isArray(okxRes.data)) ? okxRes.data : null;
            if (rawBn && rawBn.length > 0) {
                OI_CACHE.set(cacheKey, { rawBn, rawOkx, ts: Date.now() });
            }
        }

        if (!rawBn || rawBn.length < 2) {
            return { ok: false, reason: "FETCH_FAILED", message: `暂未获取到 ${resolved.base} 币本位持仓量 OI 数据` };
        }

        // 建立 OKX 币本位 OI 时间映射（OKX 返回 [tsMs, oiUsd, volUsd]，折算为币本位约 oiUsd / close）
        const okxBySec = new Map();
        if (Array.isArray(rawOkx)) {
            rawOkx.forEach(item => {
                const sec = Math.floor(Number(item[0]) / 1000);
                const oiUsd = Number(item[1]);
                if (Number.isFinite(sec) && Number.isFinite(oiUsd) && oiUsd > 0) {
                    okxBySec.set(sec, oiUsd);
                }
            });
        }

        // 建立 Binance 币本位 OI 时间序列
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

        // 对齐到主图 K 线时间戳（找每个 K 线时间点最近且 <= 它的 OI 快照，跨度不超过 1.5 个周期）
        const periodSec = period === "5m" ? 300 : (period === "15m" ? 900 : (period === "30m" ? 1800 : (period === "1h" ? 3600 : (period === "4h" ? 14400 : 86400))));
        const maxGap = Math.max(periodSec * 1.6, 3600);

        let ptr = 0;
        let okxMatchedCount = 0;
        const rows = [];

        for (let i = 0; i < candles.length; i++) {
            const c = candles[i];
            const t = Number(c.time);
            while (ptr + 1 < bnPoints.length && bnPoints[ptr + 1].sec <= t) {
                ptr++;
            }
            const pt = bnPoints[ptr];
            if (!pt || Math.abs(t - pt.sec) > maxGap) continue;

            let totalCoins = pt.oiCoins;
            const okxUsd = okxBySec.get(pt.sec);
            if (Number.isFinite(okxUsd) && Number.isFinite(c.close) && c.close > 0) {
                totalCoins += okxUsd / c.close;
                okxMatchedCount++;
            }

            const prevRow = rows.length > 0 ? rows[rows.length - 1] : null;
            const deltaCoins = prevRow ? (totalCoins - prevRow.oiCoins) : 0;
            const deltaPct = prevRow && prevRow.oiCoins > 0 ? (deltaCoins / prevRow.oiCoins) * 100 : 0;
            const priceUp = c.close >= c.open;

            let regime = "LONG_FLUSH";
            let label = "⚪ 价跌减仓（多头出清）";
            let color = "#94a3b8";

            if (priceUp && deltaCoins < 0) {
                regime = "SHORT_COVER";
                label = "🟠 价涨减仓（空头回补虚火 · 勿追多）";
                color = "#f59e0b";
            } else if (priceUp && deltaCoins >= 0) {
                regime = "LONG_BUILD";
                label = "🟢 价涨增仓（真多头进场）";
                color = "#10b981";
            } else if (!priceUp && deltaCoins > 0) {
                regime = "SHORT_BUILD";
                label = "🔴 价跌增仓（空头主动加仓）";
                color = "#ef4444";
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

        const sourceLabel = okxMatchedCount >= Math.floor(rows.length * 0.5)
            ? `双所聚合 · 币本位 (${period})`
            : `主力合约 · 币本位 (${period})`;

        return {
            ok: rows.length >= 2,
            base: resolved.base,
            period,
            sourceLabel,
            rows
        };
    };
})();
