// ⚡ 加密战区数据面引擎 (v100)
// 1:1 复刻 KORU/KOSPI 200 数据面交互体验，服务「BTC 主角 + ETH 附带对照」：
// 三层自动同步：静态 data/crypto_etf_history.json 秒开 + Cloudflare Worker/Jina 实时热拼接 + 本地 CSV 导入兜底
// 附带 DeFiLlama 稳定币链上子弹监测 + BTC/ETH 合约强弱对照

(function () {
    const CSV_OVERRIDE_KEY = "quant_crypto_etf_csv_v1";
    const PRICE_CACHE_KEY = "quant_crypto_etf_px_cache_v1";
    const PRICE_CACHE_TTL_MS = 2 * 3600 * 1000;

    function loadCachedPriceMap() {
        try {
            const raw = JSON.parse(localStorage.getItem(PRICE_CACHE_KEY) || "null");
            if (raw && raw.ts && (Date.now() - raw.ts) < PRICE_CACHE_TTL_MS && raw.map) {
                return { btc: raw.map.btc || {}, eth: raw.map.eth || {} };
            }
        } catch (_) {}
        return { btc: {}, eth: {} };
    }
    function saveCachedPriceMap(map) {
        try { localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ ts: Date.now(), map })); } catch (_) {}
    }
    const SUBTAB_STORAGE_KEY = "quant_crypto_subtab_v1";

    const state = {
        activeSubtab: "data",
        asset: "btc",          // 'btc' | 'eth'
        range: "3M",           // '1M' | '3M' | '6M' | 'ALL'
        chartMode: "price",    // 'price' (柱+币价线) | 'combo' (柱+累计线) | 'bar' (纯日净流柱) | 'line' (纯累计折线)
        zoomed: false,
        loadedStatic: false,
        syncing: false,
        btcRows: [],
        ethRows: [],
        btcIssuers: ["IBIT", "FBTC", "BITB", "ARKB", "BTCO", "EZBC", "BRRR", "HODL", "BTCW", "GBTC", "BTC"],
        ethIssuers: ["ETHA", "FETH", "ETHW", "CETH", "ETHV", "QETH", "EZET", "ETHE", "ETH"],
        priceMap: loadCachedPriceMap(),
        stableRows: [],
        stableBreakdown: null,
        onchain: null,
        cexReserves: null,
        cbPremium: null,
        btcSource: "同步中...",
        ethSource: "同步中...",
        hoverIdx: -1,
        derivSnap: null
    };

    function esc(str) {
        return String(str == null ? "" : str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function fmtUsdM(v, withSign = true) {
        if (!Number.isFinite(v)) return "--";
        const sign = withSign && v > 0 ? "+" : "";
        const abs = Math.abs(v);
        if (abs >= 1000) return `${sign}${(v / 1000).toFixed(2)}B`;
        return `${sign}${v.toFixed(1)}M`;
    }

    function normalizeDateStr(raw) {
        const s = String(raw || "").trim().replace(/^["']|["']$/g, "");
        if (!s) return null;
        let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
        if (m) {
            return `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`;
        }
        const months = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
        m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/);
        if (m && months[m[2].slice(0, 3).toLowerCase()]) {
            return `${m[3]}-${months[m[2].slice(0, 3).toLowerCase()]}-${String(m[1]).padStart(2, "0")}`;
        }
        m = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/);
        if (m && months[m[1].slice(0, 3).toLowerCase()]) {
            return `${m[3]}-${months[m[1].slice(0, 3).toLowerCase()]}-${String(m[2]).padStart(2, "0")}`;
        }
        return null;
    }

    function parseFlowVal(raw) {
        let s = String(raw == null ? "" : raw).trim();
        if (!s || s === "-" || s === "--" || s === "—" || s === "N/A") return null;
        let neg = false;
        if (s.startsWith("(") && s.endsWith(")")) {
            neg = true;
            s = s.slice(1, -1).trim();
        }
        s = s.replace(/[,$+]/g, "").trim();
        let mult = 1;
        if (s.endsWith("亿")) { mult = 100; s = s.slice(0, -1).trim(); }
        else if (s.endsWith("万")) { mult = 0.01; s = s.slice(0, -1).trim(); }
        else if (/[Bb]$/.test(s)) { mult = 1000; s = s.slice(0, -1).trim(); }
        else if (/[Mm]$/.test(s)) { mult = 1; s = s.slice(0, -1).trim(); }
        const n = Number(s);
        if (!Number.isFinite(n)) return null;
        return neg ? -Math.abs(n * mult) : (n * mult);
    }

    function mergeRowsByDate(baseRows, incomingRows) {
        const map = new Map();
        (baseRows || []).forEach(r => {
            if (!r || !r.date) return;
            map.set(r.date, {
                date: r.date,
                total: Number(r.total) || 0,
                byIssuer: Object.assign({}, r.byIssuer || {})
            });
        });
        (incomingRows || []).forEach(r => {
            const d = normalizeDateStr(r.date || r.dateStr);
            if (!d) return;
            const tot = Number(r.total);
            if (!Number.isFinite(tot)) return;
            const prev = map.get(d);
            const mergedIssuers = Object.assign({}, prev ? prev.byIssuer : {}, r.byIssuer || r.issuers || {});
            map.set(d, {
                date: d,
                total: Math.round(tot * 100) / 100,
                byIssuer: mergedIssuers
            });
        });
        const sorted = Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
        let cum = 0;
        sorted.forEach(r => {
            cum += r.total;
            r.cum = Math.round(cum * 100) / 100;
        });
        return sorted;
    }

    function loadCsvOverrides() {
        try {
            const raw = localStorage.getItem(CSV_OVERRIDE_KEY);
            if (!raw) return { btc: [], eth: [] };
            const parsed = JSON.parse(raw);
            return {
                btc: Array.isArray(parsed.btc) ? parsed.btc : [],
                eth: Array.isArray(parsed.eth) ? parsed.eth : []
            };
        } catch (_) {
            return { btc: [], eth: [] };
        }
    }

    function saveCsvOverrides(asset, rows) {
        try {
            const cur = loadCsvOverrides();
            cur[asset] = rows;
            localStorage.setItem(CSV_OVERRIDE_KEY, JSON.stringify(cur));
        } catch (_) {}
    }

    async function fetchStaticHistory() {
        try {
            const res = await fetch(`./data/crypto_etf_history.json?t=${Math.floor(Date.now() / 60000)}`);
            if (!res.ok) return;
            const data = await res.json();
            if (data && data.btc && Array.isArray(data.btc.rows)) {
                state.btcRows = mergeRowsByDate(state.btcRows, data.btc.rows);
                if (Array.isArray(data.btc.issuers) && data.btc.issuers.length) state.btcIssuers = data.btc.issuers;
                if (data.btc.rows.length) state.btcSource = data.btc.source || "GitHub 自动库";
            }
            if (data && data.eth && Array.isArray(data.eth.rows)) {
                state.ethRows = mergeRowsByDate(state.ethRows, data.eth.rows);
                if (Array.isArray(data.eth.issuers) && data.eth.issuers.length) state.ethIssuers = data.eth.issuers;
                if (data.eth.rows.length) state.ethSource = data.eth.source || "GitHub 自动库";
            }
            if (data && data.stablecoins && Array.isArray(data.stablecoins.rows) && data.stablecoins.rows.length) {
                state.stableRows = data.stablecoins.rows;
            }
            if (data && data.stablecoinBreakdown && Array.isArray(data.stablecoinBreakdown.coins)) {
                state.stableBreakdown = data.stablecoinBreakdown;
            }
            if (data && data.onchain && typeof data.onchain === "object") {
                state.onchain = Object.assign({}, state.onchain || {}, data.onchain);
            }
            if (data && data.cexReserves && typeof data.cexReserves === "object") {
                state.cexReserves = data.cexReserves;
            }
        } catch (_) {}
        const ov = loadCsvOverrides();
        if (ov.btc.length) state.btcRows = mergeRowsByDate(state.btcRows, ov.btc);
        if (ov.eth.length) state.ethRows = mergeRowsByDate(state.ethRows, ov.eth);
        state.loadedStatic = true;
    }

    async function fetchLiveEtfHotMerge(asset, force = false) {
        // 复用 macro-intel.js 现成的 Cloudflare Worker / Jina Reader / Farside 链路
        if (typeof window.fetchEtfFlowData === "function") {
            try {
                const payload = await window.fetchEtfFlowData(asset, force);
                if (payload && payload.ok && Array.isArray(payload.rows) && payload.rows.length) {
                    const mapped = payload.rows.map(r => ({
                        date: normalizeDateStr(r.date || r.dateStr),
                        total: Number(r.total),
                        byIssuer: r.flows || r.values || r.byIssuer || {}
                    })).filter(r => r.date && Number.isFinite(r.total));
                    if (mapped.length) {
                        if (asset === "btc") {
                            state.btcRows = mergeRowsByDate(state.btcRows, mapped);
                            state.btcSource = "Farside 实时自动同步";
                        } else {
                            state.ethRows = mergeRowsByDate(state.ethRows, mapped);
                            state.ethSource = "Farside 实时自动同步";
                        }
                        return true;
                    }
                }
            } catch (_) {}
        }

        // 直连当前已配置的 Worker 中继兜底
        try {
            const base = (typeof WORKER_RELAY_URL !== "undefined" && WORKER_RELAY_URL)
                ? String(WORKER_RELAY_URL).replace(/\/+$/, "")
                : "";
            if (!base) return false;
            const res = await fetch(`${base}/etf?asset=${asset}`);
            if (res.ok) {
                const payload = await res.json();
                if (payload && payload.ok && Array.isArray(payload.rows) && payload.rows.length) {
                    const mapped = payload.rows.map(r => ({
                        date: normalizeDateStr(r.date || r.dateStr),
                        total: Number(r.total),
                        byIssuer: r.values || r.byIssuer || {}
                    })).filter(r => r.date && Number.isFinite(r.total));
                    if (mapped.length) {
                        if (asset === "btc") {
                            state.btcRows = mergeRowsByDate(state.btcRows, mapped);
                            state.btcSource = "Worker 实时自动同步";
                        } else {
                            state.ethRows = mergeRowsByDate(state.ethRows, mapped);
                            state.ethSource = "Worker 实时自动同步";
                        }
                        return true;
                    }
                }
            }
        } catch (_) {}
        return false;
    }

    async function fetchLiveStablecoins() {
        try {
            const url = "https://stablecoins.llama.fi/stablecoincharts/all";
            let data = null;
            if (typeof smartFetchJson === "function") {
                const res = await smartFetchJson(url, { timeoutMs: 8000 });
                if (res && Array.isArray(res.data)) data = res.data;
            }
            if (!data) {
                const r = await fetch(url);
                if (r.ok) data = await r.json();
            }
            if (Array.isArray(data) && data.length) {
                const rows = [];
                for (let i = 0; i < data.length; i++) {
                    const ts = Number(data[i].date);
                    const usd = Number(data[i]?.totalCirculatingUSD?.peggedUSD ?? data[i]?.totalCirculating?.peggedUSD);
                    if (!Number.isFinite(ts) || !Number.isFinite(usd) || ts <= 0) continue;
                    const d = new Date(ts * 1000).toISOString().slice(0, 10);
                    if (d >= "2024-01-01") {
                        rows.push({ date: d, totalB: Math.round((usd / 1e9) * 1000) / 1000 });
                    }
                }
                if (rows.length) state.stableRows = rows;
            }
        } catch (_) {}
    }

    async function fetchLiveStablecoinBreakdown() {
        try {
            const url = "https://stablecoins.llama.fi/stablecoins?includePrices=false";
            let payload = null;
            if (typeof smartFetchJson === "function") {
                const res = await smartFetchJson(url, { timeoutMs: 8500 });
                if (res && res.data && Array.isArray(res.data.peggedAssets)) payload = res.data;
            }
            if (!payload) {
                const r = await fetch(url);
                if (r.ok) payload = await r.json();
            }
            const assets = payload && Array.isArray(payload.peggedAssets) ? payload.peggedAssets : [];
            if (!assets.length) return;

            const pegVal = (o) => {
                const v = Number(o && o.peggedUSD);
                return Number.isFinite(v) ? v : 0;
            };
            const wanted = new Set(["USDT", "USDC", "USDE", "DAI", "USDS"]);
            const bySym = {};
            const chainMap = { Ethereum: [0, 0], Tron: [0, 0], Solana: [0, 0] };
            let totalAll = 0;

            assets.forEach(a => {
                const symU = String(a?.symbol || "").trim().toUpperCase();
                const cur = pegVal(a?.circulating);
                totalAll += cur;
                if (wanted.has(symU)) {
                    const key = symU === "USDE" ? "USDe" : symU;
                    const d1 = pegVal(a?.circulatingPrevDay);
                    const d7 = pegVal(a?.circulatingPrevWeek);
                    const d30 = pegVal(a?.circulatingPrevMonth);
                    if (!bySym[key] || cur > bySym[key]._cur) {
                        bySym[key] = {
                            _cur: cur,
                            symbol: key,
                            totalB: Math.round((cur / 1e9) * 1000) / 1000,
                            chg1dB: d1 > 0 ? Math.round(((cur - d1) / 1e9) * 1000) / 1000 : 0,
                            chg7dB: d7 > 0 ? Math.round(((cur - d7) / 1e9) * 1000) / 1000 : 0,
                            chg30dB: d30 > 0 ? Math.round(((cur - d30) / 1e9) * 1000) / 1000 : 0
                        };
                    }
                }
                const cc = a?.chainCirculating || {};
                ["Ethereum", "Tron", "Solana"].forEach(cn => {
                    if (cc[cn]) {
                        chainMap[cn][0] += pegVal(cc[cn].current);
                        chainMap[cn][1] += pegVal(cc[cn].circulatingPrevWeek);
                    }
                });
            });

            const coins = ["USDT", "USDC", "USDe", "DAI", "USDS"].filter(k => bySym[k]).map(k => {
                const o = bySym[k];
                return {
                    symbol: o.symbol,
                    totalB: o.totalB,
                    chg1dB: o.chg1dB,
                    chg7dB: o.chg7dB,
                    chg30dB: o.chg30dB,
                    sharePct: totalAll > 0 ? Math.round((o._cur / totalAll) * 1000) / 10 : 0
                };
            });
            const chains = ["Ethereum", "Tron", "Solana"].map(cn => ({
                chain: cn,
                totalB: Math.round((chainMap[cn][0] / 1e9) * 100) / 100,
                chg7dB: chainMap[cn][1] > 0 ? Math.round(((chainMap[cn][0] - chainMap[cn][1]) / 1e9) * 100) / 100 : 0,
                sharePct: totalAll > 0 ? Math.round((chainMap[cn][0] / totalAll) * 1000) / 10 : 0
            }));
            state.stableBreakdown = {
                source: "DeFiLlama 实时",
                updatedAt: new Date().toISOString().slice(0, 10),
                coins,
                chains
            };
        } catch (_) {}
    }

    async function fetchLiveCoinbasePremium() {
        async function getJson(url) {
            if (typeof smartFetchJson === "function") {
                try {
                    const r = await smartFetchJson(url, { timeoutMs: 6000 });
                    if (r && r.data !== undefined) return r.data;
                } catch (_) {}
            }
            try {
                const r = await fetch(url);
                if (r.ok) return await r.json();
            } catch (_) {}
            return null;
        }
        try {
            const [cb, bnVision, bnMain] = await Promise.all([
                getJson("https://api.coinbase.com/v2/prices/BTC-USD/spot"),
                getJson("https://data-api.binance.vision/api/v3/ticker/price?symbol=BTCUSDT"),
                getJson("https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT")
            ]);
            const cbPx = Number(cb?.data?.amount);
            const bnPx = Number(bnVision?.price) || Number(bnMain?.price);
            if (Number.isFinite(cbPx) && cbPx > 0 && Number.isFinite(bnPx) && bnPx > 0) {
                const diffUsd = cbPx - bnPx;
                const pct = (diffUsd / bnPx) * 100;
                const snap = { cbPx, bnPx, diffUsd, pct, ts: Date.now() };
                state.cbPremium = snap;
                window.coinbasePremiumPct = pct;
                window.coinbasePremiumSnap = snap;
                window.dispatchEvent(new CustomEvent("cb-premium-updated", { detail: snap }));
            }
        } catch (_) {}
    }

    async function fetchLiveOnchainNetwork() {
        async function getJson(url) {
            if (typeof smartFetchJson === "function") {
                try {
                    const r = await smartFetchJson(url, { timeoutMs: 6500 });
                    if (r && r.data !== undefined) return r.data;
                } catch (_) {}
            }
            try {
                const r = await fetch(url);
                if (r.ok) return await r.json();
            } catch (_) {}
            return null;
        }
        const mempoolBase = "https://mempool.space";
        const bcBase = "https://api.blockchain.info";
        const hrUrl = new URL("/api/v1/mining/hashrate/3d", mempoolBase).toString();
        const txVolUrl = new URL("/charts/estimated-transaction-volume?timespan=5days&format=json&cors=true", bcBase).toString();
        const minersRevUrl = new URL("/charts/miners-revenue?timespan=5days&format=json&cors=true", bcBase).toString();
        const [fees, mp, hrData, recentBlocks, txVolChart, minersRevChart, bcStats] = await Promise.all([
            getJson(mempoolBase + "/api/v1/fees/recommended"),
            getJson(mempoolBase + "/api/mempool"),
            getJson(hrUrl),
            getJson(mempoolBase + "/api/v1/blocks"),
            getJson(txVolUrl),
            getJson(minersRevUrl),
            getJson(bcBase + "/stats?cors=true")
        ]);
        const next = Object.assign({ source: "mempool.space + blockchain.info" }, state.onchain || {});
        let updated = false;
        if (fees && Number.isFinite(Number(fees.fastestFee))) {
            next.fastestFee = Math.round(Number(fees.fastestFee));
            next.halfHourFee = Math.round(Number(fees.halfHourFee || fees.fastestFee));
            updated = true;
        }
        if (mp && Number.isFinite(Number(mp.count))) {
            next.mempoolTxCount = Math.round(Number(mp.count));
            updated = true;
        }
        // 1. 全网算力优先取 mempool.space 3D 实时算力 (H/s -> EH/s)
        let resolvedHashEhs = null;
        if (hrData && typeof hrData === "object") {
            let rawHr = Number(hrData.currentHashrate);
            if (!(Number.isFinite(rawHr) && rawHr > 0) && Array.isArray(hrData.hashrates) && hrData.hashrates.length) {
                rawHr = Number(hrData.hashrates[hrData.hashrates.length - 1]?.avgHashrate);
            }
            if (Number.isFinite(rawHr) && rawHr > 0) {
                const ehs = Math.round((rawHr / 1e18) * 10) / 10;
                if (ehs >= 100) resolvedHashEhs = ehs;
            }
        }
        if (resolvedHashEhs === null && bcStats && Number(bcStats.hash_rate) > 0) {
            const ehs = Math.round((Number(bcStats.hash_rate) / 1e9) * 10) / 10;
            if (ehs >= 100) resolvedHashEhs = ehs;
        }
        if (resolvedHashEhs !== null) {
            next.hashRateEhs = resolvedHashEhs;
            updated = true;
        } else if (Number(next.hashRateEhs) < 100) {
            delete next.hashRateEhs;
        }
        // 2. 24H 链上真实转移量 (剔除找零) 优先取 blockchain.info charts API (单位直接为 BTC)
        let resolvedBtcSent = null;
        if (txVolChart && Array.isArray(txVolChart.values) && txVolChart.values.length) {
            for (let i = txVolChart.values.length - 1; i >= 0; i--) {
                const y = Number(txVolChart.values[i]?.y);
                if (Number.isFinite(y) && y >= 5000) {
                    resolvedBtcSent = Math.round(y);
                    break;
                }
            }
        }
        if (resolvedBtcSent === null && bcStats && Number(bcStats.estimated_btc_sent) > 0) {
            const btcSent = Math.round(Number(bcStats.estimated_btc_sent) / 1e8);
            if (btcSent >= 5000) resolvedBtcSent = btcSent;
        }
        if (resolvedBtcSent !== null) {
            next.estBtcSent24h = resolvedBtcSent;
            updated = true;
        } else if (Number(next.estBtcSent24h) < 5000) {
            delete next.estBtcSent24h;
        }
        // 3. 矿工 24H 收入 (USD)
        let resolvedMinersM = null;
        if (minersRevChart && Array.isArray(minersRevChart.values) && minersRevChart.values.length) {
            for (let i = minersRevChart.values.length - 1; i >= 0; i--) {
                const y = Number(minersRevChart.values[i]?.y);
                if (Number.isFinite(y) && y >= 1e6) {
                    resolvedMinersM = Math.round((y / 1e6) * 100) / 100;
                    break;
                }
            }
        }
        if (resolvedMinersM === null && bcStats && Number(bcStats.miners_revenue_usd) > 0) {
            const revM = Math.round((Number(bcStats.miners_revenue_usd) / 1e6) * 100) / 100;
            if (revM >= 1) resolvedMinersM = revM;
        }
        if (resolvedMinersM !== null) {
            next.minersRevUsdM = resolvedMinersM;
            updated = true;
        }
        if (Array.isArray(recentBlocks) && recentBlocks.length >= 3) {
            const avgTx = recentBlocks.reduce((s, b) => s + (Number(b && b.tx_count) || 0), 0) / recentBlocks.length;
            if (avgTx > 100) {
                next.estTxCount24h = Math.round(avgTx * 144);
                updated = true;
            }
        }
        if (updated) {
            next.updatedAt = new Date().toISOString().slice(0, 10);
            state.onchain = next;
        }
    }

    async function fetchDerivCompare() {
        async function getJson(url) {
            if (typeof smartFetchJson === "function") {
                try {
                    const r = await smartFetchJson(url, { timeoutMs: 6500 });
                    if (r && r.data !== undefined) return r.data;
                } catch (_) {}
            }
            try {
                const r = await fetch(url);
                if (r.ok) return await r.json();
            } catch (_) {}
            return null;
        }
        const [btcTick, ethTick, btcFund, ethFund] = await Promise.all([
            getJson("https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=BTCUSDT"),
            getJson("https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=ETHUSDT"),
            getJson("https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT"),
            getJson("https://fapi.binance.com/fapi/v1/premiumIndex?symbol=ETHUSDT")
        ]);
        const btcPx = Number(btcTick?.lastPrice);
        const ethPx = Number(ethTick?.lastPrice);
        state.derivSnap = {
            btcPx: Number.isFinite(btcPx) ? btcPx : null,
            btcChg: Number.isFinite(Number(btcTick?.priceChangePercent)) ? Number(btcTick.priceChangePercent) : null,
            ethPx: Number.isFinite(ethPx) ? ethPx : null,
            ethChg: Number.isFinite(Number(ethTick?.priceChangePercent)) ? Number(ethTick.priceChangePercent) : null,
            ethBtc: (Number.isFinite(btcPx) && btcPx > 0 && Number.isFinite(ethPx)) ? (ethPx / btcPx) : null,
            btcFundPct: Number.isFinite(Number(btcFund?.lastFundingRate)) ? Number(btcFund.lastFundingRate) * 100 : null,
            ethFundPct: Number.isFinite(Number(ethFund?.lastFundingRate)) ? Number(ethFund.lastFundingRate) * 100 : null
        };
    }

    async function fetchSpotPriceOverlay(asset) {
        const sym = asset === "eth" ? "ETHUSDT" : "BTCUSDT";
        const urls = [
            `https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1d&limit=1000`,
            `https://api.binance.com/api/v3/klines?symbol=${sym}&interval=1d&limit=1000`
        ];
        for (const url of urls) {
            try {
                let rows = null;
                if (typeof smartFetchJson === "function") {
                    try {
                        const r = await smartFetchJson(url, { timeoutMs: 7000 });
                        if (r && Array.isArray(r.data)) rows = r.data;
                    } catch (_) {}
                }
                if (!rows) {
                    const resp = await fetch(url);
                    if (resp.ok) rows = await resp.json();
                }
                if (Array.isArray(rows) && rows.length >= 20) {
                    const map = {};
                    rows.forEach(k => {
                        const ts = Number(k[0]);
                        const closePx = Number(k[4]);
                        if (Number.isFinite(ts) && Number.isFinite(closePx) && closePx > 0) {
                            const iso = new Date(ts).toISOString().slice(0, 10);
                            map[iso] = closePx;
                        }
                    });
                    state.priceMap[asset] = map;
                    saveCachedPriceMap(state.priceMap);
                    return;
                }
            } catch (_) {}
        }
        // OKX 日线自动兜底（避免币安偶发超时导致柱+币价退回累计线）
        try {
            const instId = asset === "eth" ? "ETH-USDT-SWAP" : "BTC-USDT-SWAP";
            const okxUrl = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=1Dutc&limit=300`;
            let json = null;
            if (typeof smartFetchJson === "function") {
                try {
                    const r = await smartFetchJson(okxUrl, { timeoutMs: 7000 });
                    if (r && r.data) json = r.data;
                } catch (_) {}
            }
            if (!json) {
                const resp = await fetch(okxUrl);
                if (resp.ok) json = await resp.json();
            }
            const okxRows = json && Array.isArray(json.data) ? json.data : [];
            if (okxRows.length >= 20) {
                const map = {};
                okxRows.forEach(k => {
                    const ts = Number(k[0]);
                    const closePx = Number(k[4]);
                    if (Number.isFinite(ts) && Number.isFinite(closePx) && closePx > 0) {
                        const iso = new Date(ts).toISOString().slice(0, 10);
                        map[iso] = closePx;
                    }
                });
                state.priceMap[asset] = map;
                saveCachedPriceMap(state.priceMap);
            }
        } catch (_) {}
    }

    function fmtAxisPrice(px) {
        if (!Number.isFinite(px) || px <= 0) return "--";
        if (px >= 10000) return `$${(px / 1000).toFixed(1)}K`;
        return `$${Math.round(px).toLocaleString("en-US")}`;
    }

    function sliceByRange(rows, range) {
        if (!rows || !rows.length) return [];
        if (range === "ALL") return rows;
        const days = range === "1M" ? 22 : (range === "3M" ? 65 : 130);
        return rows.slice(-days);
    }

    function renderEtfChartSvg(slice) {
        if (!slice || slice.length < 2) {
            return `<div style="padding:38px 12px; text-align:center; color:var(--text-muted); font-size:12px;">
                ⏳ 正在自动同步 ${state.asset.toUpperCase()} 现货 ETF 历史净流（如网络受阻，也可点击上方「📂 导入CSV」秒级导入）
            </div>`;
        }
        const zoomed = state.zoomed;
        const W = zoomed ? 920 : 760;
        const H = zoomed ? 380 : 225;
        const padL = 54, padR = 56, padT = 20, padB = 28;
        const plotW = W - padL - padR;
        const plotH = H - padT - padB;
        const midY = padT + plotH * 0.56;

        const maxBar = Math.max(50, ...slice.map(r => Math.abs(r.total)));
        const cums = slice.map(r => r.cum);
        const minCum = Math.min(...cums);
        const maxCum = Math.max(...cums);
        const cumSpan = Math.max(10, maxCum - minCum);

        const pxMap = state.priceMap[state.asset] || {};
        const matchedPrices = slice.map(r => Number(pxMap[r.date])).filter(v => Number.isFinite(v) && v > 0);
        const usePriceLine = state.chartMode === "price" && matchedPrices.length >= 2;
        const minPx = usePriceLine ? Math.min(...matchedPrices) : 0;
        const maxPx = usePriceLine ? Math.max(...matchedPrices) : 1;
        const pxSpan = Math.max(1, maxPx - minPx);

        const step = plotW / Math.max(1, slice.length - 1);
        const barW = Math.max(2, Math.min(14, (plotW / slice.length) * 0.66));

        let gridHtml = "";
        gridHtml += `<line x1="${padL}" y1="${midY.toFixed(1)}" x2="${W - padR}" y2="${midY.toFixed(1)}" stroke="rgba(148,163,184,0.34)" stroke-dasharray="3,3"/>`;
        gridHtml += `<text x="${padL - 6}" y="${(padT + 4).toFixed(1)}" text-anchor="end" fill="var(--text-muted)" font-size="10">+${fmtUsdM(maxBar, false)}</text>`;
        gridHtml += `<text x="${padL - 6}" y="${(midY + 3).toFixed(1)}" text-anchor="end" fill="var(--text-muted)" font-size="10">0</text>`;
        gridHtml += `<text x="${padL - 6}" y="${(H - padB).toFixed(1)}" text-anchor="end" fill="var(--text-muted)" font-size="10">-${fmtUsdM(maxBar, false)}</text>`;

        if (usePriceLine) {
            gridHtml += `<text x="${W - padR + 6}" y="${(padT + 4).toFixed(1)}" text-anchor="start" fill="#f59e0b" font-size="10">${fmtAxisPrice(maxPx)}</text>`;
            gridHtml += `<text x="${W - padR + 6}" y="${(H - padB).toFixed(1)}" text-anchor="start" fill="#f59e0b" font-size="10">${fmtAxisPrice(minPx)}</text>`;
        } else if (state.chartMode !== "bar") {
            gridHtml += `<text x="${W - padR + 6}" y="${(padT + 4).toFixed(1)}" text-anchor="start" fill="#38bdf8" font-size="10">${fmtUsdM(maxCum, false)}</text>`;
            gridHtml += `<text x="${W - padR + 6}" y="${(H - padB).toFixed(1)}" text-anchor="start" fill="#38bdf8" font-size="10">${fmtUsdM(minCum, false)}</text>`;
        }

        let barsHtml = "";
        const linePts = [];
        const pricePts = [];
        let hitHtml = "";

        slice.forEach((r, i) => {
            const x = padL + i * step;
            if (state.chartMode !== "line") {
                const upMaxH = midY - padT - 4;
                const dnMaxH = (H - padB) - midY - 4;
                const bh = r.total >= 0
                    ? (Math.abs(r.total) / maxBar) * upMaxH
                    : (Math.abs(r.total) / maxBar) * dnMaxH;
                const by = r.total >= 0 ? (midY - bh) : midY;
                const fill = r.total >= 0 ? "rgba(16, 185, 129, 0.82)" : "rgba(239, 68, 68, 0.82)";
                barsHtml += `<rect x="${(x - barW / 2).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1.5, bh).toFixed(1)}" rx="1.5" fill="${fill}"/>`;
            }
            const cy = padT + (1 - (r.cum - minCum) / cumSpan) * (plotH - 6);
            linePts.push(`${x.toFixed(1)},${cy.toFixed(1)}`);
            if (usePriceLine) {
                const px = Number(pxMap[r.date]);
                if (Number.isFinite(px) && px > 0) {
                    const py = padT + (1 - (px - minPx) / pxSpan) * (plotH - 6);
                    pricePts.push(`${x.toFixed(1)},${py.toFixed(1)}`);
                }
            }

            const hitW = Math.max(4, step);
            hitHtml += `<rect x="${(x - hitW / 2).toFixed(1)}" y="${padT}" width="${hitW.toFixed(1)}" height="${plotH}" fill="transparent" style="cursor:crosshair;" onmouseenter="cryptoEtfHoverIdx(${i})"/>`;
        });

        let xLabels = "";
        const tickN = Math.min(6, slice.length);
        for (let t = 0; t < tickN; t++) {
            const idx = Math.round((t / Math.max(1, tickN - 1)) * (slice.length - 1));
            const tx = padL + idx * step;
            xLabels += `<text x="${tx.toFixed(1)}" y="${H - 7}" text-anchor="middle" fill="var(--text-muted)" font-size="10">${slice[idx].date.slice(5)}</text>`;
        }

        const lineHtml = usePriceLine
            ? `<polyline points="${pricePts.join(" ")}" fill="none" stroke="#f59e0b" stroke-width="${zoomed ? 2.4 : 2}" stroke-linejoin="round"/>`
            : (state.chartMode !== "bar"
                ? `<polyline points="${linePts.join(" ")}" fill="none" stroke="#38bdf8" stroke-width="${zoomed ? 2.4 : 2}" stroke-linejoin="round"/>`
                : "");

        let crosshairHtml = "";
        const hi = state.hoverIdx >= 0 && state.hoverIdx < slice.length ? state.hoverIdx : (slice.length - 1);
        if (hi >= 0 && hi < slice.length) {
            const hx = padL + hi * step;
            crosshairHtml = `<line x1="${hx.toFixed(1)}" y1="${padT}" x2="${hx.toFixed(1)}" y2="${H - padB}" stroke="rgba(56,189,248,0.55)" stroke-dasharray="3,3" stroke-width="1"/>`;
        }

        return `
            <svg viewBox="0 0 ${W} ${H}" style="width:100%; height:${H}px; display:block;" onmouseleave="cryptoEtfHoverIdx(-1)">
                ${gridHtml}
                ${barsHtml}
                ${lineHtml}
                ${crosshairHtml}
                ${xLabels}
                ${hitHtml}
            </svg>
        `;
    }

    function buildHoverReadout(slice) {
        if (!slice || !slice.length) return "<span>📅 等待数据同步...</span>";
        const idx = state.hoverIdx >= 0 && state.hoverIdx < slice.length ? state.hoverIdx : (slice.length - 1);
        const r = slice[idx];
        const topIssuers = Object.entries(r.byIssuer || {})
            .filter(([, v]) => Number.isFinite(v) && Math.abs(v) >= 0.1)
            .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
            .slice(0, 4)
            .map(([k, v]) => `<span style="color:${v >= 0 ? "#34d399" : "#f87171"};">${esc(k)} ${fmtUsdM(v)}</span>`)
            .join(" · ");
        const isPending = (idx === slice.length - 1) && Math.abs(Number(r.total) || 0) < 0.05 && !topIssuers;
        let prevSettledHtml = "";
        if (isPending) {
            for (let j = idx - 1; j >= 0; j--) {
                if (Math.abs(Number(slice[j].total) || 0) >= 0.05) {
                    const pr = slice[j];
                    const pCol = pr.total >= 0 ? "#10b981" : "#ef4444";
                    prevSettledHtml = `上一结算日 (${esc(pr.date.slice(5))}): <span style="color:${pCol}; font-weight:700;">${fmtUsdM(pr.total)}</span>`;
                    break;
                }
            }
        }
        const col = isPending ? "var(--neon-amber)" : (r.total >= 0 ? "#10b981" : "#ef4444");
        const flowText = isPending ? "待公布 (Farside 盘后更新)" : fmtUsdM(r.total);
        const dayPx = Number((state.priceMap[state.asset] || {})[r.date]);
        const pxBadge = Number.isFinite(dayPx) && dayPx > 0
            ? `<span style="margin-left:10px; color:#f59e0b;">${state.asset.toUpperCase()}: $${Math.round(dayPx).toLocaleString("en-US")}</span>`
            : "";
        return `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; font-size:11.5px; font-family:monospace;">
                <div>
                    <span style="color:var(--text-muted);">📅 ${esc(r.date)}</span>
                    <span style="margin-left:10px; font-weight:800; color:${col};">日净流: ${flowText}</span>
                    <span style="margin-left:10px; color:#38bdf8;">累计: ${fmtUsdM(r.cum, false)}</span>
                    ${pxBadge}
                </div>
                <div style="font-size:11px; color:var(--text-muted);">${topIssuers || prevSettledHtml || "主发行商拆解待同步"}</div>
            </div>
        `;
    }

    function isPendingEtfRow(r) {
        if (!r) return false;
        const hasIssuer = Object.values(r.byIssuer || {}).some(v => Number.isFinite(Number(v)) && Math.abs(Number(v)) >= 0.05);
        return Math.abs(Number(r.total) || 0) < 0.05 && !hasIssuer;
    }

    function computeEtfStats(rows) {
        if (!rows || !rows.length) return null;
        // 若末日为 Farside 尚未公布的 0.0M 占位行，统计连续天数与 5D/20D 净流时自动剔除，防止把“待公布”误算为“连流入 1 日”
        let settled = rows;
        let pendingDate = null;
        if (rows.length >= 2 && isPendingEtfRow(rows[rows.length - 1])) {
            pendingDate = rows[rows.length - 1].date;
            settled = rows.slice(0, -1);
        }
        const last = settled[settled.length - 1];
        const last5 = settled.slice(-5);
        const sum5 = last5.reduce((s, r) => s + r.total, 0);
        const last20 = settled.slice(-20);
        const sum20 = last20.reduce((s, r) => s + r.total, 0);
        let streak = 0;
        const dir = last.total >= 0 ? 1 : -1;
        for (let i = settled.length - 1; i >= 0; i--) {
            if ((settled[i].total >= 0 ? 1 : -1) === dir) streak++;
            else break;
        }
        const ibit5 = last5.reduce((s, r) => s + (Number(r.byIssuer?.IBIT ?? r.byIssuer?.ETHA) || 0), 0);
        return { last, pendingDate, sum5, sum20, streak: streak * dir, ibit5 };
    }

    function renderIssuerBreakdownTable(rows) {
        if (!rows || !rows.length) return "";
        let settled = rows;
        if (rows.length >= 2 && isPendingEtfRow(rows[rows.length - 1])) {
            settled = rows.slice(0, -1);
        }
        if (!settled.length) return "";
        const isBtc = state.asset === "btc";
        const defs = isBtc ? [
            { code: "IBIT", keys: ["IBIT"], name: "贝莱德", fee: "0.25%", badgeBg: "#1e293b" },
            { code: "FBTC", keys: ["FBTC"], name: "富达", fee: "0.25%", badgeBg: "#166534" },
            { code: "BITB", keys: ["BITB"], name: "Bitwise", fee: "0.20%", badgeBg: "#1d4ed8" },
            { code: "TBIT", keys: ["TBIT", "ARKB"], name: "21Shares (原ARKB)", fee: "0.21%", badgeBg: "#5b21b6" },
            { code: "GBTC", keys: ["GBTC"], name: "灰度", fee: "1.50%", badgeBg: "#475569" }
        ] : [
            { code: "ETHA", keys: ["ETHA"], name: "贝莱德", fee: "0.25%", badgeBg: "#1e293b" },
            { code: "FETH", keys: ["FETH"], name: "富达", fee: "0.25%", badgeBg: "#166534" },
            { code: "ETHW", keys: ["ETHW"], name: "Bitwise", fee: "0.20%", badgeBg: "#1d4ed8" },
            { code: "ETH",  keys: ["ETH"],  name: "灰度 Mini", fee: "0.15%", badgeBg: "#0f766e" },
            { code: "ETHE", keys: ["ETHE"], name: "灰度", fee: "2.50%", badgeBg: "#475569" }
        ];
        const readIssuerVal = (row, keys) => {
            const m = row && row.byIssuer ? row.byIssuer : {};
            let sum = 0;
            let found = false;
            for (const k of keys) {
                const n = Number(m[k]);
                if (Number.isFinite(n)) { sum += n; found = true; }
            }
            return found ? sum : 0;
        };
        const last14 = settled.slice(-14);
        const last5 = settled.slice(-5);
        const last30 = settled.slice(-30);
        const latestRow = settled[settled.length - 1];
        const rowsHtml = defs.map(d => {
            const v1 = readIssuerVal(latestRow, d.keys);
            const v5 = last5.reduce((s, r) => s + readIssuerVal(r, d.keys), 0);
            const v30 = last30.reduce((s, r) => s + readIssuerVal(r, d.keys), 0);
            const arr14 = last14.map(r => readIssuerVal(r, d.keys));
            const maxAbs = Math.max(20, ...arr14.map(v => Math.abs(v)));
            const barsSvg = arr14.map((v, i) => {
                const x = i * 7 + 1;
                const h = Math.max(1.5, (Math.abs(v) / maxAbs) * 11);
                const y = v >= 0 ? (13 - h) : 13;
                const fill = Math.abs(v) < 0.05 ? "rgba(148,163,184,0.35)" : (v > 0 ? "#10b981" : "#ef4444");
                return `<rect x="${x}" y="${y.toFixed(1)}" width="5" height="${h.toFixed(1)}" rx="1" fill="${fill}"/>`;
            }).join("");
            const fmtCell = (v) => {
                const col = Math.abs(v) < 0.05 ? "var(--text-muted)" : (v > 0 ? "#10b981" : "#ef4444");
                return `<span style="color:${col}; font-family:monospace; font-weight:700;">${Math.abs(v) < 0.05 ? "$0.0M" : fmtUsdM(v)}</span>`;
            };
            return `
                <tr style="border-top:1px solid rgba(148,163,184,0.12);">
                    <td style="padding:6px 6px; white-space:nowrap;">
                        <span style="display:inline-block; min-width:36px; text-align:center; font-size:10px; font-weight:800; color:#f8fafc; background:${d.badgeBg}; border-radius:4px; padding:1px 4px; margin-right:6px;">${esc(d.code)}</span>
                        <span style="font-size:11px; color:var(--text-muted);">${esc(d.name)}</span>
                    </td>
                    <td style="padding:6px 4px; font-family:monospace; font-size:11px; color:var(--text-muted);">${esc(d.fee)}</td>
                    <td style="padding:6px 4px;"><svg viewBox="0 0 100 26" style="width:98px; height:24px; display:block;"><line x1="0" y1="13" x2="100" y2="13" stroke="rgba(148,163,184,0.22)" stroke-width="1"/>${barsSvg}</svg></td>
                    <td style="padding:6px 6px; text-align:right; font-size:11.5px; white-space:nowrap;">${fmtCell(v1)}</td>
                    <td style="padding:6px 6px; text-align:right; font-size:11.5px; white-space:nowrap;">${fmtCell(v5)}</td>
                    <td style="padding:6px 6px; text-align:right; font-size:11.5px; white-space:nowrap;">${fmtCell(v30)}</td>
                </tr>
            `;
        }).join("");
        return `
            <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:10px; padding:10px 12px; margin-top:10px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:6px;">
                    <span style="font-size:12px; font-weight:800; color:var(--text-main);">🏛️ ${isBtc ? "BTC" : "ETH"} 主力机构资金明细（近 14 日趋势 · 单日 / 5D / 30D）</span>
                    <span style="font-size:10.5px; color:var(--text-muted);">结算日 ${esc(latestRow.date)} · 抓 30D 流出转 5D 翻绿拐点</span>
                </div>
                <div style="overflow-x:auto;">
                    <table style="width:100%; border-collapse:collapse; font-size:11.5px;">
                        <thead>
                            <tr style="color:var(--text-muted); font-size:10.5px; text-align:left;">
                                <th style="padding:4px 6px; font-weight:600;">基金 / 机构</th>
                                <th style="padding:4px 4px; font-weight:600;">年费率</th>
                                <th style="padding:4px 4px; font-weight:600;">近 14 日趋势</th>
                                <th style="padding:4px 6px; text-align:right; font-weight:600;">单日净流</th>
                                <th style="padding:4px 6px; text-align:right; font-weight:600;">近 5 日</th>
                                <th style="padding:4px 6px; text-align:right; font-weight:600;">近 30 日</th>
                            </tr>
                        </thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>
            </div>
        `;
    }

    function renderStablecoinCard() {
        const rows = state.stableRows;
        if (!rows || rows.length < 8) {
            return `
                <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:10px; padding:10px 12px; margin-top:10px;">
                    <div style="font-size:12px; font-weight:800; color:var(--text-main);">💵 稳定币链上总弹药（USDT + USDC 等全网流通市值）</div>
                    <div style="font-size:11px; color:var(--text-muted); margin-top:4px;">⏳ 正在同步 DeFiLlama 稳定币链上市值数据...</div>
                </div>
            `;
        }
        const last = rows[rows.length - 1];
        const d7 = rows[Math.max(0, rows.length - 8)];
        const d30 = rows[Math.max(0, rows.length - 31)];
        const chg7 = last.totalB - d7.totalB;
        const chg30 = last.totalB - d30.totalB;
        const badge = chg7 >= 0.5
            ? { text: "🟢 弹药扩张 · 场外资金进场", color: "#10b981", bg: "rgba(16,185,129,0.12)" }
            : (chg7 <= -0.5
                ? { text: "🔴 资金抽离 · 警惕存量阴跌", color: "#ef4444", bg: "rgba(239,68,68,0.12)" }
                : { text: "🟡 存量横盘 · 关注 ETF 边际变化", color: "#f59e0b", bg: "rgba(245,158,11,0.12)" });

        const spark = rows.slice(-60);
        const minV = Math.min(...spark.map(r => r.totalB));
        const maxV = Math.max(...spark.map(r => r.totalB));
        const span = Math.max(0.1, maxV - minV);
        const pts = spark.map((r, i) => {
            const x = 4 + (i / Math.max(1, spark.length - 1)) * 232;
            const y = 34 - ((r.totalB - minV) / span) * 28;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
        }).join(" ");

        return `
            <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-left:3px solid ${badge.color}; border-radius:10px; padding:10px 12px; margin-top:10px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                        <span style="font-size:12.5px; font-weight:800; color:var(--text-main);">💵 稳定币链上总弹药（DeFiLlama）</span>
                        <span style="font-size:10.5px; font-weight:800; color:${badge.color}; background:${badge.bg}; border:1px solid ${badge.color}44; padding:1px 7px; border-radius:4px;">${badge.text}</span>
                    </div>
                    <span style="font-size:10.5px; color:var(--text-muted);">截至 ${esc(last.date)}</span>
                </div>
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(145px, 1fr)); gap:8px; margin-top:8px; align-items:center;">
                    <div style="background:rgba(15,23,42,0.18); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">全网稳定币总市值</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:#38bdf8;">$${last.totalB.toFixed(2)}B</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.18); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">近 7 日净增/减</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:${chg7 >= 0 ? "#10b981" : "#ef4444"};">${chg7 >= 0 ? "+" : ""}$${chg7.toFixed(2)}B</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.18); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">近 30 日净增/减</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:${chg30 >= 0 ? "#10b981" : "#ef4444"};">${chg30 >= 0 ? "+" : ""}$${chg30.toFixed(2)}B</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.18); border:1px solid var(--border-color); border-radius:7px; padding:4px 8px;">
                        <div style="font-size:9.5px; color:var(--text-muted); margin-bottom:2px;">近 60 日市值趋势</div>
                        <svg viewBox="0 0 240 38" style="width:100%; height:36px; display:block;">
                            <polyline points="${pts}" fill="none" stroke="${badge.color}" stroke-width="2" stroke-linejoin="round"/>
                        </svg>
                    </div>
                </div>
                ${renderStablecoinBreakdownRows()}
            </div>
        `;
    }

    function renderStablecoinBreakdownRows() {
        const bd = state.stableBreakdown;
        if (!bd || !Array.isArray(bd.coins) || !bd.coins.length) {
            return `<div style="font-size:10.5px; color:var(--text-muted); margin-top:8px; padding-top:6px; border-top:1px dashed var(--border-color);">⏳ 正在拆解 USDT / USDC / USDe 币种结构与公链弹药分布...</div>`;
        }
        const tagMap = {
            USDT: "亚太/币安主力",
            USDC: "欧美机构/CB",
            USDe: "套利杠杆晴雨表",
            DAI: "DeFi 抵押",
            USDS: "Sky 生态"
        };
        const coinCards = bd.coins.slice(0, 3).map(c => {
            const c7 = Number(c.chg7dB) || 0;
            const c30 = Number(c.chg30dB) || 0;
            return `
                <div style="background:rgba(15,23,42,0.12); border:1px solid var(--border-color); border-radius:7px; padding:6px 8px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:4px;">
                        <span style="font-size:11px; font-weight:800; color:var(--text-main);">${esc(c.symbol)} <span style="font-weight:500; font-size:9.5px; color:var(--text-muted);">${tagMap[c.symbol] || ""}</span></span>
                        <span style="font-size:10px; font-family:monospace; color:var(--neon-cyan);">$${Number(c.totalB).toFixed(2)}B (${c.sharePct}%)</span>
                    </div>
                    <div style="display:flex; justify-content:space-between; font-size:10.5px; font-family:monospace; margin-top:3px;">
                        <span style="color:${c7 >= 0 ? "var(--neon-emerald)" : "var(--neon-red)"};">7D ${c7 >= 0 ? "+" : ""}$${c7.toFixed(2)}B</span>
                        <span style="color:${c30 >= 0 ? "var(--neon-emerald)" : "var(--neon-red)"};">30D ${c30 >= 0 ? "+" : ""}$${c30.toFixed(2)}B</span>
                    </div>
                </div>
            `;
        }).join("");

        const chainBadges = (bd.chains || []).map(ch => {
            const d7 = Number(ch.chg7dB) || 0;
            return `<span style="font-family:monospace; font-size:10px; padding:2px 6px; border-radius:4px; border:1px solid var(--border-color); background:rgba(15,23,42,0.08); color:var(--text-main);"><b>${esc(ch.chain)}</b> $${Number(ch.totalB).toFixed(1)}B (${ch.sharePct}%) <span style="color:${d7 >= 0 ? "var(--neon-emerald)" : "var(--neon-red)"};">7D ${d7 >= 0 ? "+" : ""}${d7.toFixed(2)}B</span></span>`;
        }).join(" ");

        return `
            <div style="margin-top:8px; padding-top:8px; border-top:1px dashed var(--border-color);">
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(175px, 1fr)); gap:7px;">
                    ${coinCards}
                </div>
                <div style="display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin-top:7px;">
                    <span style="font-size:10px; color:var(--text-muted); font-weight:700;">🌐 主力公链弹药：</span>
                    ${chainBadges}
                </div>
            </div>
        `;
    }

    function renderOnchainTier1Card() {
        const globalCb = (window.coinbasePremiumSnap && Number.isFinite(Number(window.coinbasePremiumSnap.pct))) ? window.coinbasePremiumSnap : null;
        const cb = (globalCb && (!state.cbPremium || (globalCb.ts || 0) >= (state.cbPremium.ts || 0))) ? globalCb : state.cbPremium;
        const oc = state.onchain || {};
        const fee = Number.isFinite(Number(oc.fastestFee)) ? Number(oc.fastestFee) : null;
        const mpCnt = Number.isFinite(Number(oc.mempoolTxCount)) ? Number(oc.mempoolTxCount) : null;
        const rawHash = Number(oc.hashRateEhs);
        const hashEhs = (Number.isFinite(rawHash) && rawHash >= 100) ? rawHash : null;
        const rawSent = Number(oc.estBtcSent24h);
        const btcSent = (Number.isFinite(rawSent) && rawSent >= 5000) ? rawSent : null;
        const rawTx24h = Number(oc.estTxCount24h);
        const tx24h = (Number.isFinite(rawTx24h) && rawTx24h >= 10000) ? rawTx24h : null;
        const rawMiners = Number(oc.minersRevUsdM);
        const liveBtcPx = Number(state.derivSnap?.btcPx) || Number(cb?.bnPx) || 0;
        const minersM = (Number.isFinite(rawMiners) && rawMiners >= 1)
            ? rawMiners
            : (liveBtcPx > 10000 ? Math.round(((450 * liveBtcPx) / 1e6) * 10) / 10 : null);
        const minersIsEst = !(Number.isFinite(rawMiners) && rawMiners >= 1) && minersM !== null;

        const cbBadge = cb
            ? (cb.pct >= 0.05
                ? { txt: "🟢 美国机构主动扫货", col: "var(--neon-emerald)" }
                : (cb.pct <= -0.05 ? { txt: "🔴 美盘机构抛压主导", col: "var(--neon-red)" } : { txt: "🟡 美亚盘价差平衡", col: "var(--neon-amber)" }))
            : { txt: "同步中...", col: "var(--text-muted)" };

        const feeBadge = fee !== null
            ? (fee >= 25
                ? { txt: "🔥 链上转账拥堵/异动", col: "var(--neon-red)" }
                : (fee >= 8 ? { txt: "🟡 链上活跃换手", col: "var(--neon-amber)" } : { txt: "🟢 低费率静默期", col: "var(--neon-emerald)" }))
            : { txt: "同步中...", col: "var(--text-muted)" };

        // 综合判词：把稳定币主力方向 + Coinbase 溢价 + 链上活跃度合成一句实战结论
        const usdc = state.stableBreakdown?.coins?.find(c => c.symbol === "USDC");
        const usdt = state.stableBreakdown?.coins?.find(c => c.symbol === "USDT");
        const parts = [];
        if (cb) parts.push(`Coinbase 实时溢价 ${cb.pct >= 0 ? "+" : ""}${cb.pct.toFixed(3)}%（${cbBadge.txt.replace(/^[^\s]+\s/, "")}）`);
        if (usdc && usdt) {
            const usdc7 = Number(usdc.chg7dB) || 0;
            const usdt7 = Number(usdt.chg7dB) || 0;
            parts.push(`7D 弹药分流：USDC ${usdc7 >= 0 ? "+" : ""}$${usdc7.toFixed(2)}B vs USDT ${usdt7 >= 0 ? "+" : ""}$${usdt7.toFixed(2)}B`);
        }
        if (fee !== null) parts.push(`链上优先费率 ${fee} sat/vB（${feeBadge.txt.replace(/^[^\s]+\s/, "")}）`);
        const verdict = parts.length ? parts.join(" · ") : "正在聚合 Coinbase 实时溢价与 BTC 链上真实活跃数据...";
        const vCol = cb ? cbBadge.col : "var(--neon-cyan)";

        return `
            <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-left:3px solid ${vCol}; border-radius:10px; padding:10px 12px; margin-top:10px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                    <span style="font-size:12.5px; font-weight:800; color:var(--text-main);">⛓️ BTC 链上真金白银监控（第一档 · 实时零成本直连）</span>
                    <span style="font-size:10.5px; color:var(--text-muted);">Coinbase 溢价 + mempool.space + blockchain.info</span>
                </div>
                <div style="font-size:11px; color:var(--text-main); margin-top:5px; padding:5px 8px; border-radius:6px; background:rgba(15,23,42,0.08); border:1px solid var(--border-color);">
                    ${esc(verdict)}
                </div>
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:8px; margin-top:8px;">
                    <div style="background:rgba(15,23,42,0.14); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">Coinbase 现货溢价（实时）</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:${cbBadge.col};">${cb ? `${cb.pct >= 0 ? "+" : ""}${cb.pct.toFixed(3)}%` : "--"}</div>
                        <div style="font-size:10px; color:${cbBadge.col};">${cb ? `${cb.diffUsd >= 0 ? "+" : ""}$${cb.diffUsd.toFixed(1)} · ${cbBadge.txt}` : "同步中..."}</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.14); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">链上 Gas / 内存池待确认</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:${feeBadge.col};">${fee !== null ? `${fee} sat/vB` : "--"}</div>
                        <div style="font-size:10px; color:var(--text-muted);">${mpCnt !== null ? `待确认 ${mpCnt.toLocaleString()} 笔 · ${feeBadge.txt}` : feeBadge.txt}</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.14); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">${btcSent !== null ? "24H 链上真实转移量" : "24H 链上估算结算笔数"}</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:var(--neon-cyan);">${btcSent !== null ? `${btcSent.toLocaleString()} BTC` : (tx24h !== null ? `${(tx24h / 10000).toFixed(1)}万 笔` : "--")}</div>
                        <div style="font-size:10px; color:var(--text-muted);">${btcSent !== null ? "剔除找零后的真实链上结算" : "mempool.space 近期出块均值估算"}</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.14); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">全网算力 / 矿工24H收入</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:var(--text-main);">${hashEhs !== null ? `${hashEhs} EH/s` : "--"}</div>
                        <div style="font-size:10px; color:var(--text-muted);">${minersM !== null ? `矿工日产值 ${minersIsEst ? "~" : ""}$${minersM.toFixed(1)}M${minersIsEst ? " (450 BTC/日)" : ""}` : "衡量矿工基本盘与抛压基线"}</div>
                    </div>
                </div>
            </div>
        `;
    }

    function renderCexReservesCard() {
        const cex = state.cexReserves;
        if (!cex || !Number.isFinite(Number(cex.btcTotal))) {
            return `
                <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-left:3px solid var(--neon-cyan); border-radius:10px; padding:10px 12px; margin-top:10px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                        <span style="font-size:12.5px; font-weight:800; color:var(--text-main);">🏦 头部交易所 BTC 币本位净流动 &amp; 稳定币干火药（第二档 · 免 Key）</span>
                        <span style="font-size:10.5px; color:var(--text-muted);">Binance / OKX / Bybit / Bitfinex</span>
                    </div>
                    <div style="font-size:11px; color:var(--text-muted); margin-top:5px; line-height:1.5;">
                        ⏳ 首次数据将由 GitHub Actions 自动写入仓库（也可去 GitHub → Actions → <b>Auto Update Crypto ETF &amp; Stablecoin History</b> 手动点一次 <b>Run workflow</b> 立即生成，约 20 秒完成）。
                    </div>
                </div>
            `;
        }

        const btcTot = Number(cex.btcTotal) || 0;
        const btc1d = Number(cex.btcNet1d) || 0;
        const btc7d = Number(cex.btcNet7d) || 0;
        const stTot = Number(cex.stableTotalB) || 0;
        const st1d = Number(cex.stableNet1dB) || 0;
        const st7d = Number(cex.stableNet7dB) || 0;

        // BTC 净流出交易所(负值) = 利多(提币屯币)；大额净流入(正值) = 潜在抛压预警
        const btcCol1d = btc1d <= -500 ? "var(--neon-emerald)" : (btc1d >= 1500 ? "var(--neon-red)" : "var(--text-main)");
        const btcCol7d = btc7d <= -2000 ? "var(--neon-emerald)" : (btc7d >= 4000 ? "var(--neon-red)" : "var(--neon-amber)");
        const stCol7d = st7d >= 0.2 ? "var(--neon-emerald)" : (st7d <= -0.2 ? "var(--neon-red)" : "var(--neon-amber)");

        let badge = { txt: "🟡 存量博弈 · 筹码均衡", col: "var(--neon-amber)", tip: "四大所 BTC 进出与稳定币储备变化温和，以技术结构与 ETF 边际为主。" };
        if (btc7d <= -2000 && st7d >= 0.2) {
            badge = {
                txt: "🟢 提币锁仓 + 干火药进场（强多头共振）",
                col: "var(--neon-emerald)",
                tip: `近 7 日四大所净流出 ${Math.abs(btc7d).toLocaleString()} BTC（筹码被提走屯币），同时稳定币储备净增 +$${st7d.toFixed(2)}B——场内卖压减轻且买盘弹药充足。`
            };
        } else if (btc7d >= 4000 && st7d <= -0.2) {
            badge = {
                txt: "🔴 大额充币 + 现钱撤离（高危砸盘预警）",
                col: "var(--neon-red)",
                tip: `近 7 日四大所净流入 +${btc7d.toLocaleString()} BTC，且稳定币储备减少 $${Math.abs(st7d).toFixed(2)}B——警惕筹码充进交易所派发，严禁左侧硬接飞刀。`
            };
        } else if (btc7d <= -2000) {
            badge = {
                txt: "🟢 筹码持续提币锁仓 · 抛压减轻",
                col: "var(--neon-emerald)",
                tip: `近 7 日四大所净流出 ${Math.abs(btc7d).toLocaleString()} BTC，现货筹码向冷钱包转移，抛压边际减弱。`
            };
        } else if (btc7d >= 4000) {
            badge = {
                txt: "🔴 交易所 BTC 净流入偏高 · 防潜在抛压",
                col: "var(--neon-red)",
                tip: `近 7 日四大所净流入 +${btc7d.toLocaleString()} BTC，留意高位滞涨或反抽受阻时的派发风险。`
            };
        }

        // 联动全网稳定币总水池，零推理一眼判定「真进场 / 链上空转 / 存量搬家 / 真跑路」
        const gRows = Array.isArray(state.stableRows) ? state.stableRows : [];
        const gLast = gRows.length ? Number(gRows[gRows.length - 1].totalB) : 0;
        const g7 = gRows.length >= 8 ? (gLast - Number(gRows[gRows.length - 8].totalB)) : null;
        const cexRatioPct = (gLast > 0 && stTot > 0) ? ((stTot / gLast) * 100) : null;

        let flowQuad = {
            badge: "🟡 资金状态同步中",
            col: "var(--neon-amber)",
            sub: "等待全网稳定币与交易所现金双轨对齐"
        };
        if (g7 !== null) {
            const ratioTxt = cexRatioPct !== null ? ` · 场内现金占比 ${cexRatioPct.toFixed(1)}%` : "";
            const gTxt = `${g7 >= 0 ? "+" : ""}$${g7.toFixed(2)}B`;
            const cTxt = `${st7d >= 0 ? "+" : ""}$${st7d.toFixed(2)}B`;
            if (g7 >= 0 && st7d >= 0) {
                flowQuad = {
                    badge: "🟢 当前状态：真进场（不是跑路）",
                    col: "var(--neon-emerald)",
                    sub: `全网水池 7D ${gTxt} 且冲进交易所 ${cTxt}${ratioTxt} — 场外新钱+链上老钱都在往交易所搬，买盘弹药在变厚`
                };
            } else if (g7 >= 0 && st7d < 0) {
                flowQuad = {
                    badge: "🟡 当前状态：链上空转（没进盘口）",
                    col: "var(--neon-amber)",
                    sub: `全网水池 7D ${gTxt}，但交易所现金反而 ${cTxt}${ratioTxt} — 新印的钱停在链上吃息/结算，暂未变成盘口买力`
                };
            } else if (g7 < 0 && st7d >= 0) {
                flowQuad = {
                    badge: "🟡 当前状态：存量搬家（老钱回流）",
                    col: "var(--neon-amber)",
                    sub: `全网水池 7D ${gTxt}（无新钱），但交易所现金 ${cTxt}${ratioTxt} — 链上老钱正往交易所集中（准备抄底或补保证金）`
                };
            } else {
                flowQuad = {
                    badge: "🔴 当前状态：真跑路（现金离场）",
                    col: "var(--neon-red)",
                    sub: `全网水池 7D ${gTxt} 且交易所现金 ${cTxt}${ratioTxt} — 资金正撤离盘口并赎回法币，易阴跌请管住手`
                };
            }
        }

        const hist = Array.isArray(cex.history) ? cex.history : [];
        const makeSpark = (vals, strokeCol) => {
            if (!vals || vals.length < 2) return `<div style="font-size:10px; color:var(--text-muted);">--</div>`;
            const minV = Math.min(...vals);
            const maxV = Math.max(...vals);
            const span = Math.max(0.001, maxV - minV);
            const pts = vals.map((v, i) => {
                const x = 4 + (i / Math.max(1, vals.length - 1)) * 232;
                const y = 30 - ((v - minV) / span) * 24;
                return `${x.toFixed(1)},${y.toFixed(1)}`;
            }).join(" ");
            return `<svg viewBox="0 0 240 34" style="width:100%; height:30px; display:block;"><polyline points="${pts}" fill="none" stroke="${strokeCol}" stroke-width="2" stroke-linejoin="round"/></svg>`;
        };
        const btcSparkHtml = makeSpark(hist.map(h => Number(h.btc) || 0), btcCol7d);
        const stSparkHtml = makeSpark(hist.map(h => Number(h.stableB) || 0), stCol7d);

        const exRows = (cex.byExchange || []).map(e => {
            const b7 = Number(e.btcNet7d) || 0;
            const s7 = Number(e.stableNet7dB) || 0;
            return `
                <div style="background:rgba(15,23,42,0.1); border:1px solid var(--border-color); border-radius:6px; padding:5px 8px; font-size:10.5px; font-family:monospace;">
                    <div style="display:flex; justify-content:space-between; font-weight:800; color:var(--text-main);">
                        <span>${esc(e.name)}</span>
                        <span style="color:var(--neon-cyan);">${Number(e.btc).toLocaleString()} BTC</span>
                    </div>
                    <div style="display:flex; justify-content:space-between; font-size:10px; margin-top:2px;">
                        <span style="color:${b7 <= 0 ? "var(--neon-emerald)" : "var(--neon-red)"};">7D ${b7 >= 0 ? "+" : ""}${b7.toLocaleString()} BTC</span>
                        <span style="color:${s7 >= 0 ? "var(--neon-emerald)" : "var(--neon-red)"};">U储备 $${Number(e.stableB).toFixed(2)}B (${s7 >= 0 ? "+" : ""}${s7.toFixed(2)}B)</span>
                    </div>
                </div>
            `;
        }).join("");

        return `
            <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-left:3px solid ${badge.col}; border-radius:10px; padding:10px 12px; margin-top:10px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                        <span style="font-size:12.5px; font-weight:800; color:var(--text-main);">🏦 头部交易所 BTC 币本位净流动 &amp; 稳定币干火药（第二档）</span>
                        <span style="font-size:10.5px; font-weight:800; color:${badge.col}; background:rgba(15,23,42,0.1); border:1px solid ${badge.col}; padding:1px 7px; border-radius:4px;">${badge.txt}</span>
                    </div>
                    <span style="font-size:10.5px; color:var(--text-muted);">截至 ${esc(cex.updatedAt || "")} · DeFiLlama CEX 链上钱包</span>
                </div>
                <div style="display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin-top:6px; padding:6px 9px; border-radius:6px; background:rgba(15,23,42,0.09); border:1px solid ${flowQuad.col}55;">
                    <span style="font-size:11.5px; font-weight:800; color:${flowQuad.col}; flex-shrink:0;">💸 ${flowQuad.badge}</span>
                    <span style="font-size:10.5px; color:var(--text-muted); line-height:1.45;">${esc(flowQuad.sub)}</span>
                </div>
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:8px; margin-top:8px; align-items:center;">
                    <div style="background:rgba(15,23,42,0.14); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">四大所 BTC 存量 / 1D净流</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:var(--neon-cyan);">${btcTot.toLocaleString()} BTC</div>
                        <div style="font-size:10px; font-family:monospace; color:${btcCol1d};">1D ${btc1d >= 0 ? "+" : ""}${btc1d.toLocaleString()} BTC（负=提币）</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.14); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">BTC 近 7 日净流入/流出</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:${btcCol7d};">${btc7d >= 0 ? "+" : ""}${btc7d.toLocaleString()} BTC</div>
                        <div style="font-size:10px; color:var(--text-muted);">${btc7d <= 0 ? "提币锁仓 · 抛压减轻" : "充币增加 · 留意派发"}</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.14); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">交易所稳定币干火药 (U)</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:${stCol7d};">$${stTot.toFixed(2)}B</div>
                        <div style="font-size:10px; font-family:monospace; color:${stCol7d};">1D ${st1d >= 0 ? "+" : ""}$${st1d.toFixed(2)}B · 7D ${st7d >= 0 ? "+" : ""}$${st7d.toFixed(2)}B</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.14); border:1px solid var(--border-color); border-radius:7px; padding:4px 8px;">
                        <div style="display:flex; justify-content:space-between; font-size:9.5px; color:var(--text-muted);">
                            <span>30日 BTC存量 (下=提币)</span>
                            <span>30日 交易所U (上=进钱)</span>
                        </div>
                        <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-top:2px;">
                            <div>${btcSparkHtml}</div>
                            <div>${stSparkHtml}</div>
                        </div>
                    </div>
                </div>
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(195px, 1fr)); gap:6px; margin-top:8px;">
                    ${exRows}
                </div>
            </div>
        `;
    }

    function renderDataHub() {
        const host = document.getElementById("cryptoDataHubWrap");
        if (!host) return;
        const rows = state.asset === "btc" ? state.btcRows : state.ethRows;
        const slice = sliceByRange(rows, state.range);
        const curStats = computeEtfStats(rows);
        const ethStats = computeEtfStats(state.ethRows);
        const btcStats = computeEtfStats(state.btcRows);
        const isBtc = state.asset === "btc";
        const srcLabel = isBtc ? state.btcSource : state.ethSource;

        let radarBadge = { text: "🟡 数据同步中", color: "#94a3b8", bg: "rgba(148,163,184,0.12)", tip: "等待 BTC / ETH 现货 ETF 净流数据加载完成。" };
        if (curStats) {
            if (curStats.sum5 >= (isBtc ? 300 : 80) && curStats.streak >= 2) {
                radarBadge = {
                    text: "🟢 机构持续扫货 · 右侧顺势保护",
                    color: "#10b981",
                    bg: "rgba(16,185,129,0.12)",
                    tip: `近 5 日净流入 ${fmtUsdM(curStats.sum5)}（连续 ${curStats.streak} 日正流入）——美盘机构买盘稳健，回踩均线优先看多头承接。`
                };
            } else if (curStats.sum5 <= (isBtc ? -300 : -80) && curStats.streak <= -2) {
                radarBadge = {
                    text: "🔴 机构连续失血 · 防阴跌勿盲目抄底",
                    color: "#ef4444",
                    bg: "rgba(239,68,68,0.12)",
                    tip: `近 5 日净流出 ${fmtUsdM(curStats.sum5)}（连续 ${Math.abs(curStats.streak)} 日流出）——机构筹码仍在派发，管住手不左侧接飞刀，等 4H 掉头雷达确认再动。`
                };
            } else {
                radarBadge = {
                    text: "🟡 机构资金分歧 · 震荡博弈期",
                    color: "#f59e0b",
                    bg: "rgba(245,158,11,0.12)",
                    tip: `近 5 日净流 ${fmtUsdM(curStats.sum5)}，机构未形成单边趋势——以 4H 结构与合约拥挤度为主，严禁追高杀跌。`
                };
            }
        }

        const btnStyle = (active) => active
            ? "border-color:var(--neon-cyan); color:#67e8f9; background:rgba(6,182,212,0.14); font-weight:700;"
            : "";

        host.innerHTML = `
            <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-left:3px solid ${radarBadge.color}; border-radius:10px; padding:10px 12px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                        <span style="font-size:12.5px; font-weight:800; color:var(--text-main);">🧲 现货 ETF 机构资金雷达（BTC 主 + ETH 对照）</span>
                        <span style="font-size:10.5px; font-weight:800; color:${radarBadge.color}; background:${radarBadge.bg}; border:1px solid ${radarBadge.color}44; padding:1px 7px; border-radius:4px;">${radarBadge.text}</span>
                    </div>
                    <span style="font-size:10.5px; color:var(--text-muted);">${curStats ? `最新交易日 ${esc(curStats.last.date)}` : ""}</span>
                </div>
                <div style="margin-top:6px; font-size:11.5px; color:var(--text-main); background:${radarBadge.bg}; border:1px solid ${radarBadge.color}33; border-radius:6px; padding:6px 9px;">
                    ${esc(radarBadge.tip)}
                </div>
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:8px; margin-top:8px;">
                    <div style="background:rgba(15,23,42,0.18); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">BTC ETF 近5日净流</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:${btcStats && btcStats.sum5 >= 0 ? "#10b981" : "#ef4444"};">${btcStats ? fmtUsdM(btcStats.sum5) : "--"}</div>
                        <div style="font-size:10px; color:var(--text-muted);">近20日 ${btcStats ? fmtUsdM(btcStats.sum20) : "--"}</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.18); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">${isBtc ? "连续流入/流出天数" : "ETH 连续天数"}</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:${curStats && curStats.streak > 0 ? "#10b981" : "#ef4444"};">${curStats ? (curStats.streak > 0 ? `连流入 ${curStats.streak} 日` : `连流出 ${Math.abs(curStats.streak)} 日`) : "--"}</div>
                        <div style="font-size:10px; color:var(--text-muted);">最新单日 ${curStats ? fmtUsdM(curStats.last.total) : "--"}</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.18); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">${isBtc ? "贝莱德 IBIT (5D)" : "贝莱德 ETHA (5D)"}</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:${curStats && curStats.ibit5 >= 0 ? "#10b981" : "#ef4444"};">${curStats ? fmtUsdM(curStats.ibit5) : "--"}</div>
                        <div style="font-size:10px; color:var(--text-muted);">机构风向标</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.18); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">${ethStats ? "ETH ETF (5D) · 轮动对照" : "ETH 24H · 轮动对照"}</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:${ethStats ? (ethStats.sum5 >= 0 ? "#10b981" : "#ef4444") : (state.derivSnap && state.derivSnap.ethChg >= 0 ? "#10b981" : "#ef4444")};">${ethStats ? fmtUsdM(ethStats.sum5) : (state.derivSnap && state.derivSnap.ethChg !== null ? `${state.derivSnap.ethChg >= 0 ? "+" : ""}${state.derivSnap.ethChg.toFixed(2)}%` : "--")}</div>
                        <div style="font-size:10px; color:var(--text-muted);">ETH/BTC ${state.derivSnap && state.derivSnap.ethBtc ? state.derivSnap.ethBtc.toFixed(5) : "--"}${ethStats ? "" : " · ETH ETF待更新"}</div>
                    </div>
                </div>
            </div>

            ${renderIssuerBreakdownTable(rows)}
            ${renderStablecoinCard()}
            ${renderOnchainTier1Card()}
            ${renderCexReservesCard()}

            <div class="card" style="margin-top:10px; margin-bottom:0;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                        <span style="font-size:13.5px; font-weight:800; color:var(--text-main);">📊 ${isBtc ? "BTC" : "ETH"} 现货 ETF 历史净流走势 [${state.range}]</span>
                        <span style="font-size:11.5px; color:#38bdf8; font-weight:700;">${curStats ? `累计净流: ${fmtUsdM(curStats.last.cum, false)} (${rows.length}个交易日)` : "同步中..."}</span>
                    </div>
                    <span style="font-size:10.5px; color:var(--text-muted);">${esc(srcLabel)}</span>
                </div>

                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:10px;">
                    <button type="button" class="btn-sm" style="${btnStyle(isBtc)}" onclick="setCryptoEtfAsset('btc')">₿ BTC 现货 ETF</button>
                    <button type="button" class="btn-sm" style="${btnStyle(!isBtc)}" onclick="setCryptoEtfAsset('eth')">Ξ ETH 现货 ETF</button>
                    <span style="width:1px; height:16px; background:var(--border-color); margin:0 2px;"></span>
                    <button type="button" class="btn-sm" style="${btnStyle(state.range === "1M")}" onclick="setCryptoEtfRange('1M')">近1月</button>
                    <button type="button" class="btn-sm" style="${btnStyle(state.range === "3M")}" onclick="setCryptoEtfRange('3M')">近3月</button>
                    <button type="button" class="btn-sm" style="${btnStyle(state.range === "6M")}" onclick="setCryptoEtfRange('6M')">半年(6M)</button>
                    <button type="button" class="btn-sm" style="${btnStyle(state.range === "ALL")}" onclick="setCryptoEtfRange('ALL')">全部</button>
                    <span style="width:1px; height:16px; background:var(--border-color); margin:0 2px;"></span>
                    <button type="button" class="btn-sm" style="${btnStyle(state.chartMode === "price")}" onclick="setCryptoEtfMode('price')">💰 柱+币价</button>
                    <button type="button" class="btn-sm" style="${btnStyle(state.chartMode === "combo")}" onclick="setCryptoEtfMode('combo')">📊 柱+累计</button>
                    <button type="button" class="btn-sm" style="${btnStyle(state.chartMode === "bar")}" onclick="setCryptoEtfMode('bar')">📶 柱状</button>
                    <button type="button" class="btn-sm" style="${btnStyle(state.chartMode === "line")}" onclick="setCryptoEtfMode('line')">📈 累计折线</button>
                    <label class="btn-sm" style="cursor:pointer; border-color:var(--neon-emerald); color:#34d399; margin:0;">
                        📂 导入CSV
                        <input type="file" accept=".csv,text/csv" style="display:none;" onchange="importCryptoEtfCsv(event)">
                    </label>
                    <button type="button" class="btn-sm" onclick="refreshCryptoDataHub(true)">${state.syncing ? "⏳ 同步中" : "🔄 刷新"}</button>
                    <button type="button" class="btn-sm" onclick="toggleCryptoEtfZoom()" style="border-color:${state.zoomed ? "var(--neon-amber)" : "var(--neon-cyan)"}; color:${state.zoomed ? "#fbbf24" : "#67e8f9"};">${state.zoomed ? "🔍 还原视图" : "🔍 放大"}</button>
                </div>

                <div id="cryptoEtfHoverReadout" style="background:rgba(15,23,42,0.22); border:1px solid var(--border-color); border-radius:7px; padding:7px 10px; margin-bottom:8px;">
                    ${buildHoverReadout(slice)}
                </div>

                <div style="background:rgba(15,23,42,0.16); border:1px solid var(--border-color); border-radius:8px; padding:8px;">
                    ${renderEtfChartSvg(slice)}
                </div>
            </div>
        `;
    }

    function renderDerivCompareCard() {
        const box = document.getElementById("cryptoDerivCompareWrap");
        if (!box) return;
        const d = state.derivSnap;
        const longPct = (typeof latestBtcLongPct !== "undefined" && Number.isFinite(Number(latestBtcLongPct)) && Number(latestBtcLongPct) > 0)
            ? Number(latestBtcLongPct) : null;
        const cbPrem = (typeof window.coinbasePremiumPct === "number" && Number.isFinite(window.coinbasePremiumPct))
            ? window.coinbasePremiumPct : null;
        const ethStronger = d && d.ethChg !== null && d.btcChg !== null && d.ethChg > d.btcChg + 0.5;
        const btcDominant = d && d.ethChg !== null && d.btcChg !== null && d.btcChg > d.ethChg + 0.5;
        const rotLabel = ethStronger
            ? "🟢 ETH 相对走强（资金外溢）"
            : (btcDominant ? "🟠 BTC 吸血主导（山寨承压）" : "⚪ BTC / ETH 同步震荡");

        box.innerHTML = `
            <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:10px; padding:10px 12px; margin-top:10px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
                    <span style="font-size:12.5px; font-weight:800; color:var(--text-main);">⚖️ BTC 主角 vs ETH 附带 · 合约资费与强弱对照</span>
                    <span style="font-size:11px; color:var(--text-muted);">${rotLabel}</span>
                </div>
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:8px;">
                    <div style="background:rgba(15,23,42,0.18); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">BTC 永续 · 24H / 资费</div>
                        <div style="font-size:14px; font-weight:800; font-family:monospace; color:var(--text-main);">${d && d.btcPx ? "$" + Math.round(d.btcPx).toLocaleString("en-US") : "--"}</div>
                        <div style="font-size:10px; color:${d && d.btcChg >= 0 ? "#10b981" : "#ef4444"};">${d && d.btcChg !== null ? (d.btcChg >= 0 ? "+" : "") + d.btcChg.toFixed(2) + "%" : "--"} · 资费 ${d && d.btcFundPct !== null ? (d.btcFundPct >= 0 ? "+" : "") + d.btcFundPct.toFixed(4) + "%" : "--"}</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.18); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">ETH 永续 · 24H / 资费</div>
                        <div style="font-size:14px; font-weight:800; font-family:monospace; color:var(--text-main);">${d && d.ethPx ? "$" + d.ethPx.toFixed(1) : "--"}</div>
                        <div style="font-size:10px; color:${d && d.ethChg >= 0 ? "#10b981" : "#ef4444"};">${d && d.ethChg !== null ? (d.ethChg >= 0 ? "+" : "") + d.ethChg.toFixed(2) + "%" : "--"} · 资费 ${d && d.ethFundPct !== null ? (d.ethFundPct >= 0 ? "+" : "") + d.ethFundPct.toFixed(4) + "%" : "--"}</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.18); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">ETH / BTC 汇率</div>
                        <div style="font-size:14px; font-weight:800; font-family:monospace; color:#38bdf8;">${d && d.ethBtc ? d.ethBtc.toFixed(5) : "--"}</div>
                        <div style="font-size:10px; color:var(--text-muted);">判断山寨轮动窗口</div>
                    </div>
                    <div style="background:rgba(15,23,42,0.18); border:1px solid var(--border-color); border-radius:7px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">全网多头拥挤度 / CB 溢价</div>
                        <div style="font-size:14px; font-weight:800; font-family:monospace; color:${longPct !== null && longPct >= 63 ? "#ef4444" : "#10b981"};">${longPct !== null ? longPct.toFixed(1) + "%" : "--"}</div>
                        <div style="font-size:10px; color:var(--text-muted);">${longPct !== null ? (longPct >= 63 ? "≥63% 拥挤勿追多" : "<63% 筹码健康") : "同步中"}${cbPrem !== null ? ` · CB ${cbPrem >= 0 ? "+" : ""}${cbPrem.toFixed(3)}%` : ""}</div>
                    </div>
                </div>
            </div>
        `;
    }

    function parseUploadedCsvText(text) {
        const lines = String(text || "").split(/\r?\n/).filter(l => l.trim());
        if (lines.length < 2) return [];
        const splitCsvLine = (line) => {
            const out = [];
            let cur = "", inQ = false;
            for (let i = 0; i < line.length; i++) {
                const ch = line[i];
                if (ch === '"') { inQ = !inQ; continue; }
                if (ch === "," && !inQ) { out.push(cur.trim()); cur = ""; continue; }
                cur += ch;
            }
            out.push(cur.trim());
            return out;
        };
        const headers = splitCsvLine(lines[0]);
        let dateIdx = 0;
        let totalIdx = -1;
        const known = new Set(["IBIT", "FBTC", "BITB", "ARKB", "BTCO", "EZBC", "BRRR", "HODL", "BTCW", "GBTC", "BTC", "ETHA", "FETH", "ETHW", "CETH", "ETHV", "QETH", "EZET", "ETHE", "ETH"]);
        const issuerCols = [];
        headers.forEach((h, i) => {
            const hu = h.toUpperCase();
            if (/DATE|日期|时间/.test(hu)) dateIdx = i;
            if ((/TOTAL|NET\s*FLOW|净流入|总净流/.test(hu)) && !/累计|CUM/.test(hu) && totalIdx < 0) totalIdx = i;
            const firstTok = hu.split(/\s+/)[0];
            if (known.has(firstTok)) issuerCols.push([i, firstTok]);
        });
        if (totalIdx < 0) totalIdx = headers.length > 1 ? 1 : 0;

        const out = [];
        for (let i = 1; i < lines.length; i++) {
            const cols = splitCsvLine(lines[i]);
            const iso = normalizeDateStr(cols[dateIdx]);
            if (!iso) continue;
            let tot = parseFlowVal(cols[totalIdx]);
            const byIssuer = {};
            let sumIss = 0;
            issuerCols.forEach(([idx, code]) => {
                const v = parseFlowVal(cols[idx]);
                if (v !== null) {
                    byIssuer[code] = Math.round(v * 100) / 100;
                    sumIss += v;
                }
            });
            if (tot === null && Object.keys(byIssuer).length) tot = Math.round(sumIss * 100) / 100;
            if (tot === null) continue;
            out.push({ date: iso, total: Math.round(tot * 100) / 100, byIssuer });
        }
        return out;
    }

    window.switchCryptoSubTab = function (subId, btnEl) {
        const key = ["data", "radar", "order"].includes(subId) ? subId : "data";
        state.activeSubtab = key;
        try { sessionStorage.setItem(SUBTAB_STORAGE_KEY, key); } catch (_) {}

        document.querySelectorAll(".crypto-subtab-btn").forEach(b => b.classList.remove("active"));
        const targetBtn = btnEl || document.querySelector(`.crypto-subtab-btn[data-crypto-subtab="${key}"]`);
        if (targetBtn) targetBtn.classList.add("active");

        document.querySelectorAll(".crypto-subview").forEach(el => {
            el.style.display = el.getAttribute("data-crypto-subview") === key ? "block" : "none";
        });

        if (key === "data") {
            window.initCryptoDataHub(false);
        } else if (key === "radar") {
            if (typeof window.renderBtcTurnRadarCard === "function") {
                window.renderBtcTurnRadarCard("btcTabTurnRadarWrap", false);
            }
            fetchDerivCompare().then(renderDerivCompareCard);
        } else if (key === "order") {
            if (typeof calculateBtcLadder === "function") calculateBtcLadder();
        }
    };

    window.setCryptoEtfAsset = function (asset) {
        state.asset = asset === "eth" ? "eth" : "btc";
        state.hoverIdx = -1;
        renderDataHub();
    };

    window.setCryptoEtfRange = function (range) {
        state.range = range;
        state.hoverIdx = -1;
        renderDataHub();
    };

    window.setCryptoEtfMode = function (mode) {
        state.chartMode = mode;
        renderDataHub();
    };

    window.toggleCryptoEtfZoom = function () {
        state.zoomed = !state.zoomed;
        renderDataHub();
    };

    window.cryptoEtfHoverIdx = function (idx) {
        state.hoverIdx = idx;
        const rows = state.asset === "btc" ? state.btcRows : state.ethRows;
        const slice = sliceByRange(rows, state.range);
        const readout = document.getElementById("cryptoEtfHoverReadout");
        if (readout) readout.innerHTML = buildHoverReadout(slice);
    };

    window.importCryptoEtfCsv = function (ev) {
        const file = ev?.target?.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = function () {
            const parsed = parseUploadedCsvText(reader.result);
            if (!parsed.length) {
                if (typeof showToast === "function") showToast("⚠️ 未识别到有效的日期与净流列，请检查 CSV 格式");
                return;
            }
            if (state.asset === "btc") {
                state.btcRows = mergeRowsByDate(state.btcRows, parsed);
                state.btcSource = `CSV 导入合并 (${file.name})`;
                saveCsvOverrides("btc", state.btcRows);
            } else {
                state.ethRows = mergeRowsByDate(state.ethRows, parsed);
                state.ethSource = `CSV 导入合并 (${file.name})`;
                saveCsvOverrides("eth", state.ethRows);
            }
            renderDataHub();
            if (typeof showToast === "function") {
                showToast(`✅ 已成功合入 ${parsed.length} 条 ${state.asset.toUpperCase()} 现货 ETF 历史记录`);
            }
        };
        reader.readAsText(file, "utf-8");
        ev.target.value = "";
    };

    function computeOnChainCapitalSnapshot() {
        const cex = state.cexReserves;
        const gRows = Array.isArray(state.stableRows) ? state.stableRows : [];
        const gLast = gRows.length ? Number(gRows[gRows.length - 1].totalB) : 0;
        const g7 = gRows.length >= 8 ? (gLast - Number(gRows[gRows.length - 8].totalB)) : null;
        const stTot = cex && Number.isFinite(Number(cex.stableTotalB)) ? Number(cex.stableTotalB) : null;
        const st7d = cex && Number.isFinite(Number(cex.stableNet7dB)) ? Number(cex.stableNet7dB) : null;
        const btcNet7d = cex && Number.isFinite(Number(cex.btcNet7d)) ? Number(cex.btcNet7d) : null;
        const btcTot = cex && Number.isFinite(Number(cex.btcTotal)) ? Number(cex.btcTotal) : null;
        const cexRatioPct = (gLast > 0 && stTot !== null && stTot > 0) ? ((stTot / gLast) * 100) : null;

        let quadKey = null, quadShort = "同步中", quadLabel = "资金状态同步中", quadCol = "var(--neon-amber)";
        if (g7 !== null && st7d !== null) {
            if (g7 >= 0 && st7d >= 0) {
                quadKey = "true_inflow";
                quadShort = "🟢 真进场";
                quadLabel = "真进场（全网+交易所双增）";
                quadCol = "var(--neon-emerald)";
            } else if (g7 >= 0 && st7d < 0) {
                quadKey = "onchain_idle";
                quadShort = "🟡 链上空转";
                quadLabel = "链上空转（未进盘口）";
                quadCol = "var(--neon-amber)";
            } else if (g7 < 0 && st7d >= 0) {
                quadKey = "rotation";
                quadShort = "🟡 存量搬家";
                quadLabel = "存量搬家（老钱回流交易所）";
                quadCol = "var(--neon-amber)";
            } else {
                quadKey = "true_outflow";
                quadShort = "🔴 真跑路";
                quadLabel = "真跑路（现金撤离）";
                quadCol = "var(--neon-red)";
            }
        }
        const btcStats = computeEtfStats(state.btcRows);
        return {
            loaded: state.loadedStatic,
            updatedAt: cex?.updatedAt || (gRows.length ? gRows[gRows.length - 1].date : ""),
            quadKey,
            quadShort,
            quadLabel,
            quadCol,
            globalStableTotalB: gLast || null,
            globalStableNet7dB: g7,
            btcTotal: btcTot,
            btcNet7d,
            stableTotalB: stTot,
            stableNet7dB: st7d,
            cexRatioPct,
            btcEtf5dM: btcStats ? btcStats.sum5 : null
        };
    }

    window.getOnChainCapitalSnapshot = computeOnChainCapitalSnapshot;

    window.refreshCryptoDataHub = async function (force = false) {
        if (state.syncing) return;
        state.syncing = true;
        renderDataHub();
        try {
            if (!state.loadedStatic) await fetchStaticHistory();
            renderDataHub();
            window.dispatchEvent(new CustomEvent("onchain-capital-updated"));
            await Promise.all([
                fetchLiveEtfHotMerge("btc", force),
                fetchLiveEtfHotMerge("eth", force),
                fetchSpotPriceOverlay("btc"),
                fetchSpotPriceOverlay("eth"),
                fetchLiveStablecoins(),
                fetchLiveStablecoinBreakdown(),
                fetchLiveCoinbasePremium(),
                fetchLiveOnchainNetwork(),
                fetchDerivCompare(),
                typeof window.refreshPerpResonanceMatrix === "function" ? window.refreshPerpResonanceMatrix(force) : Promise.resolve()
            ]);
        } finally {
            state.syncing = false;
            renderDataHub();
            renderDerivCompareCard();
            window.dispatchEvent(new CustomEvent("onchain-capital-updated"));
        }
    };

    window.initCryptoDataHub = function (force = false) {
        renderDataHub();
        if (!state.loadedStatic || force || (!state.btcRows.length && !state.syncing)) {
            window.refreshCryptoDataHub(force);
        }
    };

    window.restoreCryptoSubTab = function () {
        let saved = "data";
        try {
            const s = sessionStorage.getItem(SUBTAB_STORAGE_KEY);
            if (["data", "radar", "order"].includes(s)) saved = s;
        } catch (_) {}
        window.switchCryptoSubTab(saved);
    };

    // 首页作战总评与日报长图随时需要链上四象限快照，启动时静默预热本地静态历史库
    if (typeof window !== "undefined") {
        window.addEventListener("cb-premium-updated", (ev) => {
            const snap = ev?.detail || window.coinbasePremiumSnap;
            if (snap && Number.isFinite(Number(snap.pct))) {
                state.cbPremium = snap;
                renderDataHub();
                renderDerivCompareCard();
            }
        });
    }
    if (typeof document !== "undefined") {
        const preload = () => {
            if (!state.loadedStatic) {
                fetchStaticHistory().then(() => {
                    window.dispatchEvent(new CustomEvent("onchain-capital-updated"));
                });
            }
        };
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", preload, { once: true });
        } else {
            preload();
        }
    }
})();
