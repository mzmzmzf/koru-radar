// 自动化宏观情报聚合模块：MSTR 情绪锚 + BTC 合约 OI + Coinbase 现货溢价 + DXY / US10Y

(function () {
    const CACHE_KEY = "quant_macro_intel_v1";
    const DEFAULT_STATE = {
        mstrPrice: null,
        mstrChgPct: null,
        mnav: null,
        mstrBtcHoldings: 850849,
        mstrAvgCost: 75452,
        mstrLatest8k: "2026-11-16",
        oiUsd: null,
        oiBtc: null,
        oiChg24hPct: null,
        oiSource: "OKX 币本位",
        btcFundingRate: null,
        btcFundingSource: "",
        cbSpotPrice: null,
        bnSpotPrice: null,
        cbPremiumPct: null,
        dxyPrice: null,
        dxyChgPct: null,
        us10yYield: null,
        us10yChgPct: null,
        vixPrice: null,
        vixChgPct: null,
        brentPrice: null,
        brentChgPct: null,
        wtiPrice: null,
        wtiChgPct: null,
        btcDomPct: null,
        ethDomPct: null,
        usdtDomPct: null,
        prevBtcDomPct: null,
        prevUsdtDomPct: null,
        domRefTs: 0,
        totalMcapUsd: null,
        totalMcapChg24hPct: null,
        updatedAt: 0,
        viaWorker: false
    };

    let intelState = (() => {
        try {
            const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
            if (saved && typeof saved === "object") return { ...DEFAULT_STATE, ...saved };
        } catch (e) {}
        return { ...DEFAULT_STATE };
    })();
    if (Number.isFinite(Number(intelState.vixPrice)) && Number(intelState.vixPrice) > 0 && !Number.isFinite(window.liveVixValue)) {
        window.liveVixValue = Number(intelState.vixPrice);
    }

    let isFetchingIntel = false;

    function saveIntelState() {
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(intelState)); } catch (e) {}
    }

    function getRelayUrl() {
        const custom = typeof getCustomRelayBase === "function" ? (getCustomRelayBase() || "") : "";
        if (custom) return custom;
        return typeof LEGACY_WORKERS_DEV_URL === "string" ? LEGACY_WORKERS_DEV_URL : "";
    }

    async function fetchJsonSafe(url, timeoutMs = 6500) {
        if (typeof smartFetchJson === "function") {
            try {
                const wrapped = await smartFetchJson(url, { timeoutMs });
                if (wrapped && wrapped.data !== undefined) return wrapped.data;
            } catch (e) {}
        }
        const relay = getRelayUrl();
        if (relay) {
            try {
                const sep = relay.includes("?") ? "&" : "?";
                const res = await fetch(`${relay}${sep}url=${encodeURIComponent(url)}`);
                if (res.ok) return await res.json();
            } catch (e) {}
        }
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const res = await fetch(url, { signal: ctrl.signal });
            clearTimeout(t);
            if (!res.ok) return null;
            return await res.json();
        } catch (e) {
            clearTimeout(t);
            return null;
        }
    }

    async function fetchYahooSnapshot(symbol) {
        const enc = encodeURIComponent(symbol);
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${enc}?interval=1d&range=5d`;
        const data = await fetchJsonSafe(url, 6500);
        const meta = data?.chart?.result?.[0]?.meta;
        if (!meta || !isFinite(Number(meta.regularMarketPrice))) return null;
        const price = Number(meta.regularMarketPrice);
        const prev = Number(meta.chartPreviousClose || meta.previousClose || 0);
        const chgPct = prev > 0 ? ((price - prev) / prev) * 100 : null;
        return { price, chgPct };
    }

    async function fetchMstrIntel() {
        const relay = getRelayUrl();
        if (relay) {
            try {
                const ctrl = new AbortController();
                const t = setTimeout(() => ctrl.abort(), 7000);
                const res = await fetch(`${relay}/mstr`, { signal: ctrl.signal });
                clearTimeout(t);
                if (res.ok) {
                    const d = await res.json();
                    if (d && d.ok) {
                        if (isFinite(Number(d.mstrPrice)) && Number(d.mstrPrice) > 0) intelState.mstrPrice = Number(d.mstrPrice);
                        if (isFinite(Number(d.mstrChgPct))) intelState.mstrChgPct = Number(d.mstrChgPct);
                        if (isFinite(Number(d.mnav)) && Number(d.mnav) > 0) intelState.mnav = Number(d.mnav);
                        if (isFinite(Number(d.btcHoldings)) && Number(d.btcHoldings) > 100000) intelState.mstrBtcHoldings = Number(d.btcHoldings);
                        if (isFinite(Number(d.avgCost)) && Number(d.avgCost) > 10000) intelState.mstrAvgCost = Number(d.avgCost);
                        if (d.latest8kDate) intelState.mstrLatest8k = d.latest8kDate;
                        intelState.viaWorker = true;
                        return;
                    }
                }
            } catch (e) {}
        }
        // 无 Worker 或 Worker 未更新 /mstr 时的直连兜底：拉取 MSTR 实时股价
        const snap = await fetchYahooSnapshot("MSTR");
        if (snap) {
            intelState.mstrPrice = snap.price;
            intelState.mstrChgPct = snap.chgPct;
        }
    }

    async function fetchBtcOiIntel() {
        const okxUrl = "https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history?instId=BTC-USDT-SWAP&period=1H&limit=25";
        const bnUrl = "https://fapi.binance.com/futures/data/openInterestHist?symbol=BTCUSDT&period=1h&limit=25";
        const [okxData, bnData] = await Promise.all([
            fetchJsonSafe(okxUrl, 6500),
            fetchJsonSafe(bnUrl, 6500)
        ]);
        let okxCurBtc = 0, okxOldBtc = 0, okxCurUsd = 0;
        const okxRows = Array.isArray(okxData?.data) ? okxData.data : [];
        if (okxRows.length >= 2) {
            // OKX 返回按时间倒序: [ts, oi, oiCcy, oiUsd]
            okxCurBtc = parseFloat(okxRows[0][2]) || 0;
            okxOldBtc = parseFloat(okxRows[okxRows.length - 1][2]) || 0;
            okxCurUsd = parseFloat(okxRows[0][3]) || 0;
        }
        let bnCurBtc = 0, bnOldBtc = 0, bnCurUsd = 0;
        const bnRows = Array.isArray(bnData) ? bnData : [];
        if (bnRows.length >= 2) {
            // Binance 返回按时间正序: [{ sumOpenInterest, sumOpenInterestValue }]
            bnOldBtc = parseFloat(bnRows[0]?.sumOpenInterest) || 0;
            bnCurBtc = parseFloat(bnRows[bnRows.length - 1]?.sumOpenInterest) || 0;
            bnCurUsd = parseFloat(bnRows[bnRows.length - 1]?.sumOpenInterestValue) || 0;
        }
        // 严格使用 BTC 币本位张数算 24H 增减仓幅度，彻底剔除币价涨跌带来的名义美元失真
        if (bnCurBtc > 0 && okxCurBtc > 0) {
            const curBtc = bnCurBtc + okxCurBtc;
            const oldBtc = bnOldBtc + okxOldBtc;
            intelState.oiBtc = curBtc;
            intelState.oiUsd = bnCurUsd + okxCurUsd;
            intelState.oiChg24hPct = oldBtc > 0 ? ((curBtc - oldBtc) / oldBtc) * 100 : null;
            intelState.oiSource = "BN+OKX 币本位";
            return;
        }
        if (okxCurBtc > 0) {
            intelState.oiBtc = okxCurBtc;
            intelState.oiUsd = okxCurUsd;
            intelState.oiChg24hPct = okxOldBtc > 0 ? ((okxCurBtc - okxOldBtc) / okxOldBtc) * 100 : null;
            intelState.oiSource = "OKX 币本位";
            return;
        }
        if (bnCurBtc > 0) {
            intelState.oiBtc = bnCurBtc;
            intelState.oiUsd = bnCurUsd;
            intelState.oiChg24hPct = bnOldBtc > 0 ? ((bnCurBtc - bnOldBtc) / bnOldBtc) * 100 : null;
            intelState.oiSource = "BN 币本位";
            return;
        }
        const fallback = await fetchJsonSafe("https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP", 5000);
        const row = fallback?.data?.[0];
        if (row) {
            const ccy = parseFloat(row.oiCcy) || 0;
            const liveBtc = (typeof currentBtcLivePrice !== "undefined" && currentBtcLivePrice > 0) ? currentBtcLivePrice : 0;
            if (ccy > 0) {
                intelState.oiBtc = ccy;
                intelState.oiSource = "OKX 币本位";
                if (liveBtc > 0) intelState.oiUsd = ccy * liveBtc;
            }
        }
    }

    async function fetchBtcFundingRateIntel() {
        // 独立拉取 BTC 永续实时资金费率，绝不与当前看盘品种（如 KORU/ETH）串台
        const bn = await fetchJsonSafe("https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT", 5500);
        const bnRate = parseFloat(bn?.lastFundingRate);
        if (Number.isFinite(bnRate)) {
            intelState.btcFundingRate = bnRate;
            intelState.btcFundingSource = "BN";
            window.latestBtcFundingRate = bnRate;
            return;
        }
        const okx = await fetchJsonSafe("https://www.okx.com/api/v5/public/funding-rate?instId=BTC-USDT-SWAP", 5500);
        const okxRate = parseFloat(okx?.data?.[0]?.fundingRate);
        if (Number.isFinite(okxRate)) {
            intelState.btcFundingRate = okxRate;
            intelState.btcFundingSource = "OKX";
            window.latestBtcFundingRate = okxRate;
        }
    }

    async function fetchCoinbasePremiumIntel() {
        const cbUrl = "https://api.coinbase.com/v2/prices/BTC-USD/spot";
        const bnSpotUrls = [
            "https://data-api.binance.vision/api/v3/ticker/price?symbol=BTCUSDT",
            "https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT"
        ];
        async function fastGet(url) {
            try {
                const ctrl = new AbortController();
                const t = setTimeout(() => ctrl.abort(), 5000);
                const res = await fetch(url, { signal: ctrl.signal });
                clearTimeout(t);
                if (res.ok) return await res.json();
            } catch (_) {}
            return await fetchJsonSafe(url, 5500);
        }
        async function fetchBnSpot() {
            for (const u of bnSpotUrls) {
                const d = await fastGet(u);
                const p = parseFloat(d?.price);
                if (Number.isFinite(p) && p > 0) return p;
            }
            return 0;
        }
        // 同毫秒并行拉取 Coinbase BTC-USD 现货与 Binance BTC/USDT 现货（严格对齐 CoinGlass 口径，避免合约基差干扰）
        const [cbData, bnSpotPx] = await Promise.all([fastGet(cbUrl), fetchBnSpot()]);
        const cbPx = parseFloat(cbData?.data?.amount) || 0;
        if (cbPx > 0 && bnSpotPx > 0) {
            const diffUsd = cbPx - bnSpotPx;
            const pct = (diffUsd / bnSpotPx) * 100;
            intelState.cbSpotPrice = cbPx;
            intelState.bnSpotPrice = bnSpotPx;
            intelState.cbPremiumPct = pct;
            const snap = { cbPx, bnPx: bnSpotPx, diffUsd, pct, ts: Date.now() };
            window.coinbasePremiumPct = pct;
            window.coinbasePremiumSnap = snap;
            window.dispatchEvent(new CustomEvent("cb-premium-updated", { detail: snap }));
        }
    }

    async function fetchDxyAndUs10yIntel() {
        const [dxy, tnx, vix, brent, wti] = await Promise.all([
            fetchYahooSnapshot("DX-Y.NYB"),
            fetchYahooSnapshot("^TNX"),
            fetchYahooSnapshot("^VIX"),
            fetchYahooSnapshot("BZ=F"),
            fetchYahooSnapshot("CL=F")
        ]);
        if (dxy) {
            intelState.dxyPrice = dxy.price;
            intelState.dxyChgPct = dxy.chgPct;
        }
        if (tnx) {
            intelState.us10yYield = tnx.price;
            intelState.us10yChgPct = tnx.chgPct;
        }
        if (vix && Number.isFinite(vix.price) && vix.price > 0) {
            intelState.vixPrice = vix.price;
            intelState.vixChgPct = vix.chgPct;
            window.liveVixValue = vix.price;
        }
        if (brent && Number.isFinite(brent.price) && brent.price > 0) {
            intelState.brentPrice = brent.price;
            intelState.brentChgPct = brent.chgPct;
        }
        if (wti && Number.isFinite(wti.price) && wti.price > 0) {
            intelState.wtiPrice = wti.price;
            intelState.wtiChgPct = wti.chgPct;
        }
    }

    function getLiveBtc24hChgPct() {
        try {
            if (typeof wlSidebarQuoteMap !== "undefined" && wlSidebarQuoteMap) {
                const q = wlSidebarQuoteMap["BN:BTCUSDC"] || wlSidebarQuoteMap["OKX:BTC"] || wlSidebarQuoteMap["BTCUSDC"];
                if (q && Number.isFinite(Number(q.chgPct))) return Number(q.chgPct);
            }
        } catch (_) {}
        return null;
    }

    function evaluateDominanceQuad(s) {
        const btcD = Number.isFinite(Number(s.btcDomPct)) && Number(s.btcDomPct) > 0 ? Number(s.btcDomPct) : null;
        const usdtD = Number.isFinite(Number(s.usdtDomPct)) && Number(s.usdtDomPct) > 0 ? Number(s.usdtDomPct) : null;
        const mcapChg = Number.isFinite(Number(s.totalMcapChg24hPct)) ? Number(s.totalMcapChg24hPct) : null;
        const btcChg = getLiveBtc24hChgPct();

        let usdtDir = "flat";
        if (usdtD !== null && Number.isFinite(Number(s.prevUsdtDomPct)) && Math.abs(usdtD - Number(s.prevUsdtDomPct)) >= 0.03) {
            usdtDir = usdtD > Number(s.prevUsdtDomPct) ? "up" : "down";
        } else if (mcapChg !== null) {
            if (mcapChg <= -0.3) usdtDir = "up";
            else if (mcapChg >= 0.3) usdtDir = "down";
        }

        let btcDir = "flat";
        if (btcD !== null && Number.isFinite(Number(s.prevBtcDomPct)) && Math.abs(btcD - Number(s.prevBtcDomPct)) >= 0.05) {
            btcDir = btcD > Number(s.prevBtcDomPct) ? "up" : "down";
        } else if (btcChg !== null && mcapChg !== null) {
            if (btcChg - mcapChg >= 0.25) btcDir = "up";
            else if (btcChg - mcapChg <= -0.25) btcDir = "down";
        } else if (btcD !== null && btcD >= 56) {
            btcDir = "up";
        }

        const highCashWarn = usdtD !== null && usdtD >= 8.0;
        let quadKey = "neutral";
        let label = "⚖️ 均衡轮动";
        let meaning = "资金方向未形成单边趋势";
        let action = "以 4H 结构与关键支撑阻力为主";
        let col = "var(--neon-cyan)";

        if (usdtDir === "down" && btcDir === "up") {
            quadKey = "btc_only";
            label = "🟢 USDT.D↓ + BTC.D↑ · 大饼吸血";
            meaning = "现金进场，但全买大饼";
            action = "只做 BTC，别碰 ETH/山寨";
            col = "var(--neon-emerald)";
        } else if (usdtDir === "down" && btcDir === "down") {
            quadKey = "risk_on";
            label = "🟢 USDT.D↓ + BTC.D↓ · 风险回归";
            meaning = "全面风险偏好回归";
            action = "BTC 与 ETH/山寨共振，山寨弹性更大";
            col = "var(--neon-emerald)";
        } else if (usdtDir === "up" && btcDir === "up") {
            quadKey = "risk_off";
            label = "🔴 USDT.D↑ + BTC.D↑ · 避险抛售";
            meaning = "避险抛售，山寨先崩";
            action = "管住手空仓/轻仓防守，严禁左侧接飞刀";
            col = "var(--neon-red)";
        } else if (usdtDir === "up" && btcDir === "down") {
            quadKey = "btc_lag";
            label = "🟡 USDT.D↑ + BTC.D↓ · 大饼补跌";
            meaning = "大饼补跌或局部异动";
            action = "观望为主，等大饼企稳";
            col = "var(--neon-amber)";
        } else if (highCashWarn) {
            col = "var(--neon-amber)";
            label = `🟡 USDT.D ${usdtD.toFixed(1)}% 高避险水位`;
            meaning = "场内观望现金偏重（平时牛市 4%~6%）";
            action = "盯 1H/4H USDT.D 是否跌破支撑，破位才确认反弹";
        }

        return { btcD, usdtD, usdtDir, btcDir, highCashWarn, quadKey, label, meaning, action, col };
    }

    window.getMacroIntelSnapshot = function () {
        return Object.assign({}, intelState, { domQuad: evaluateDominanceQuad(intelState) });
    };

    window.editMstrBaselinePrompt = function () {
        const rawHold = prompt("请输入 Strategy (MSTR) 最新 BTC 持仓总量（枚）：", String(intelState.mstrBtcHoldings || 850849));
        if (rawHold === null) return;
        const rawAvg = prompt("请输入 Strategy (MSTR) 综合平均购入成本（USD）：", String(intelState.mstrAvgCost || 75452));
        if (rawAvg === null) return;
        const h = parseFloat(rawHold);
        const a = parseFloat(rawAvg);
        if (isFinite(h) && h > 0) intelState.mstrBtcHoldings = Math.round(h);
        if (isFinite(a) && a > 0) intelState.mstrAvgCost = Math.round(a);
        intelState.mstrLatest8k = new Date().toISOString().slice(0, 10) + " 手动";
        saveIntelState();
        if (typeof renderMacroOverviewPanel === "function") renderMacroOverviewPanel();
        if (typeof showToast === "function") showToast("✅ 已更新 Strategy (MSTR) 持仓基准参数");
    };

    async function fetchCryptoGlobalIntel() {
        const endpoint = new URL("/api/v3/global", "https://api.coingecko.com").toString();
        let json = null;
        try {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 5500);
            const res = await fetch(endpoint, { signal: ctrl.signal });
            clearTimeout(t);
            if (res.ok) json = await res.json();
        } catch (_) {}
        if (!json) json = await fetchJsonSafe(endpoint, 6500);
        const d = json && json.data ? json.data : null;
        if (!d) return;
        const btcD = Number(d.market_cap_percentage?.btc);
        const ethD = Number(d.market_cap_percentage?.eth);
        const usdtD = Number(d.market_cap_percentage?.usdt);
        const mcap = Number(d.total_market_cap?.usd);
        const mcapChg = Number(d.market_cap_change_percentage_24h_usd);
        const nowMs = Date.now();
        if (!intelState.domRefTs || (nowMs - intelState.domRefTs) >= 4 * 3600 * 1000) {
            if (Number.isFinite(Number(intelState.btcDomPct)) && Number(intelState.btcDomPct) > 0) intelState.prevBtcDomPct = Number(intelState.btcDomPct);
            if (Number.isFinite(Number(intelState.usdtDomPct)) && Number(intelState.usdtDomPct) > 0) intelState.prevUsdtDomPct = Number(intelState.usdtDomPct);
            intelState.domRefTs = nowMs;
        }
        if (Number.isFinite(btcD) && btcD > 0) intelState.btcDomPct = btcD;
        if (Number.isFinite(ethD) && ethD > 0) intelState.ethDomPct = ethD;
        if (Number.isFinite(usdtD) && usdtD > 0) intelState.usdtDomPct = usdtD;
        if (Number.isFinite(mcap) && mcap > 0) intelState.totalMcapUsd = mcap;
        if (Number.isFinite(mcapChg)) intelState.totalMcapChg24hPct = mcapChg;
    }

    window.refreshAutomatedMacroIntel = async function (showMsg = false) {
        if (isFetchingIntel) return;
        isFetchingIntel = true;
        try {
            await Promise.all([
                fetchMstrIntel(),
                fetchBtcOiIntel(),
                fetchBtcFundingRateIntel(),
                fetchCoinbasePremiumIntel(),
                fetchDxyAndUs10yIntel(),
                fetchCryptoGlobalIntel()
            ]);
            intelState.updatedAt = Date.now();
            saveIntelState();
            if (typeof renderMacroOverviewPanel === "function") renderMacroOverviewPanel();
            window.dispatchEvent(new CustomEvent("macro-intel-updated"));
            if (showMsg && typeof showToast === "function") {
                showToast("🧭 已同步 MSTR / BTC OI / CB溢价 / DXY / VIX / 原油 Brent·WTI / BTC.D");
            }
        } finally {
            isFetchingIntel = false;
        }
    };

    window.buildExtraMacroIntelCardsHtml = function () {
        const s = intelState;
        const liveBtc = (typeof currentBtcLivePrice !== "undefined" && currentBtcLivePrice > 0) ? currentBtcLivePrice : 0;

        // 1. Strategy (MSTR) 华尔街情绪锚
        const underwaterPct = (liveBtc > 0 && s.mstrAvgCost > 0) ? ((liveBtc - s.mstrAvgCost) / s.mstrAvgCost) * 100 : null;
        const mstrPriceTxt = s.mstrPrice ? `$${s.mstrPrice.toFixed(2)}` : "--";
        const mstrChgTxt = s.mstrChgPct !== null && isFinite(s.mstrChgPct)
            ? ` (${s.mstrChgPct >= 0 ? "+" : ""}${s.mstrChgPct.toFixed(2)}%)`
            : "";
        const mnavTxt = s.mnav ? `mNAV ${s.mnav.toFixed(2)}x` : `8-K ${s.mstrLatest8k}`;
        const mstrCol = s.mstrChgPct !== null ? (s.mstrChgPct >= 0 ? "var(--neon-emerald)" : "var(--neon-red)") : "var(--neon-cyan)";
        const uwTxt = underwaterPct !== null
            ? `BTC 距成本 $${s.mstrAvgCost.toLocaleString()} ${underwaterPct >= 0 ? "+" : ""}${underwaterPct.toFixed(1)}%`
            : `持仓 ${Number(s.mstrBtcHoldings).toLocaleString()} BTC`;

        // 2. BTC 合约 OI 24H 变化
        const oiUsdB = s.oiUsd ? `$${(s.oiUsd / 1e9).toFixed(2)}B` : "--";
        const oiChgTxt = s.oiChg24hPct !== null && isFinite(s.oiChg24hPct)
            ? ` (${s.oiChg24hPct >= 0 ? "+" : ""}${s.oiChg24hPct.toFixed(1)}%)`
            : "";
        const oiCol = s.oiChg24hPct !== null
            ? (Math.abs(s.oiChg24hPct) > 8 ? "var(--neon-amber)" : (s.oiChg24hPct >= 0 ? "var(--neon-cyan)" : "var(--neon-emerald)"))
            : "var(--text-main)";
        const oiTip = s.oiChg24hPct !== null
            ? (s.oiChg24hPct > 6 ? "⚡ 杠杆快速堆积 · 防双向插针" : (s.oiChg24hPct < -5 ? "🧊 杠杆明显出清 · 抛压减轻" : "🟢 持仓规模平稳"))
            : "OKX BTC 永续未平仓量";

        // 3. Coinbase 现货溢价率（严格对齐 CoinGlass：Coinbase BTC-USD 现货 vs Binance BTC/USDT 现货）
        const cbPrem = (typeof window.coinbasePremiumPct === "number" && isFinite(window.coinbasePremiumPct))
            ? window.coinbasePremiumPct
            : (s.cbPremiumPct !== null && isFinite(Number(s.cbPremiumPct)) ? Number(s.cbPremiumPct) : null);
        const cbValTxt = cbPrem !== null ? `${cbPrem >= 0 ? "+" : ""}${cbPrem.toFixed(3)}%` : "--";
        const cbCol = cbPrem !== null
            ? (cbPrem >= 0.02 ? "var(--neon-emerald)" : (cbPrem <= -0.02 ? "var(--neon-red)" : "var(--neon-amber)"))
            : "var(--text-main)";
        const cbTip = cbPrem !== null
            ? (cbPrem >= 0.02 ? "🟢 美盘现货正溢价 · 欧美真买盘" : (cbPrem <= -0.02 ? "🔴 美盘现货负溢价 · 欧美买盘缺席" : "⚖️ 美亚现货价差中性（对齐 CoinGlass）"))
            : "Coinbase 现货 vs 币安现货（对齐 CoinGlass）";

        // 4. DXY 美元指数 & US10Y 美债收益率
        const dxyTxt = s.dxyPrice ? s.dxyPrice.toFixed(2) : "--";
        const us10yTxt = s.us10yYield ? `${s.us10yYield.toFixed(2)}%` : "--";
        const macroPressure = (s.dxyPrice && s.dxyPrice >= 106) || (s.us10yYield && s.us10yYield >= 4.5);

        // 4.5 原油地缘风向标（Brent BZ=F / WTI CL=F）
        const brentPx = Number.isFinite(Number(s.brentPrice)) && Number(s.brentPrice) > 0 ? Number(s.brentPrice) : null;
        const brentChg = Number.isFinite(Number(s.brentChgPct)) ? Number(s.brentChgPct) : null;
        const wtiPx = Number.isFinite(Number(s.wtiPrice)) && Number(s.wtiPrice) > 0 ? Number(s.wtiPrice) : null;
        const wtiChg = Number.isFinite(Number(s.wtiChgPct)) ? Number(s.wtiChgPct) : null;
        const oilDanger = (brentPx !== null && brentPx >= 100) || (brentChg !== null && brentChg >= 6) || (wtiPx !== null && wtiPx >= 95) || (wtiChg !== null && wtiChg >= 6);
        const oilWarn = !oilDanger && ((brentPx !== null && brentPx >= 95) || (brentChg !== null && brentChg >= 4) || (wtiPx !== null && wtiPx >= 90) || (wtiChg !== null && wtiChg >= 4));
        const oilCol = oilDanger ? "var(--neon-red)" : (oilWarn ? "var(--neon-amber)" : (brentPx !== null ? "var(--neon-emerald)" : "var(--neon-cyan)"));
        const brentTxt = brentPx !== null ? `布 $${brentPx.toFixed(2)}${brentChg !== null ? ` (${brentChg >= 0 ? "+" : ""}${brentChg.toFixed(1)}%)` : ""}` : "--";
        const wtiPart = wtiPx !== null ? `WTI $${wtiPx.toFixed(2)}${wtiChg !== null ? ` (${wtiChg >= 0 ? "+" : ""}${wtiChg.toFixed(1)}%)` : ""}` : "WTI --";
        const oilTip = oilDanger
            ? "🚨 地缘/滞胀红灯 · KORU与美股承压、BTC防插针"
            : (oilWarn ? "⚠️ 能源冲击黄灯 · 警惕二次通胀与韩元走弱" : "🟢 地缘能源冲击温和");

        // 5. BTC.D × USDT.D 双市占率雷达 & 加密总市值
        const domQ = evaluateDominanceQuad(s);
        const btcArr = domQ.btcDir === "up" ? "↑" : (domQ.btcDir === "down" ? "↓" : "");
        const usdtArr = domQ.usdtDir === "up" ? "↑" : (domQ.usdtDir === "down" ? "↓" : "");
        const btcDomTxt = domQ.btcD !== null ? `${domQ.btcD.toFixed(1)}%${btcArr}` : "--";
        const usdtDomTxt = domQ.usdtD !== null ? `${domQ.usdtD.toFixed(1)}%${usdtArr}` : "--";
        const mcapVal = Number(s.totalMcapUsd);
        const mcapTxt = Number.isFinite(mcapVal) && mcapVal > 0 ? `$${(mcapVal / 1e12).toFixed(2)}T` : "--";
        const mcapChg = Number(s.totalMcapChg24hPct);
        const mcapChgTxt = Number.isFinite(mcapChg) ? ` (${mcapChg >= 0 ? "+" : ""}${mcapChg.toFixed(1)}%)` : "";
        const domCol = domQ.col || "var(--neon-cyan)";

        return `
            <div class="kpi-mini-box" style="border-top:2px solid ${mstrCol}; cursor:pointer;" onclick="editMstrBaselinePrompt()" title="点击可手动微调 MSTR 8-K 持仓与均价（配置新版 Worker 后自动同步）">
                <div class="kpi-mini-label">🏢 MSTR 华尔街情绪锚 (${mnavTxt})</div>
                <div class="kpi-mini-val" style="color:${mstrCol};">${mstrPriceTxt}${mstrChgTxt}</div>
                <div class="kpi-mini-sub">${uwTxt} · ${(s.mstrBtcHoldings / 10000).toFixed(1)}万枚</div>
            </div>
            <div class="kpi-mini-box" style="border-top:2px solid ${oiCol};">
                <div class="kpi-mini-label">📊 BTC 合约 OI (${s.oiSource || "币本位"})</div>
                <div class="kpi-mini-val" style="color:${oiCol};">${oiUsdB}${oiChgTxt}</div>
                <div class="kpi-mini-sub">${s.oiBtc ? `${(s.oiBtc / 10000).toFixed(2)}万 BTC · ` : ""}${oiTip}</div>
            </div>
            <div class="kpi-mini-box" style="border-top:2px solid ${cbCol};">
                <div class="kpi-mini-label">🇺🇸 Coinbase 现货溢价率</div>
                <div class="kpi-mini-val" style="color:${cbCol};">${cbValTxt}</div>
                <div class="kpi-mini-sub">${cbTip}</div>
            </div>
            <div class="kpi-mini-box" style="border-top:2px solid ${macroPressure ? 'var(--neon-red)' : 'var(--neon-cyan)'};">
                <div class="kpi-mini-label">💧 美元指数 DXY / 美债 10Y</div>
                <div class="kpi-mini-val" style="color:${macroPressure ? 'var(--neon-amber)' : 'var(--neon-cyan)'};">${dxyTxt} / ${us10yTxt}</div>
                <div class="kpi-mini-sub">${macroPressure ? '⚠️ 流动性收紧 · 压制 BTC 与 KORU' : '🟢 全球美元流动性温和'}</div>
            </div>
            <div class="kpi-mini-box" style="border-top:2px solid ${oilCol};">
                <div class="kpi-mini-label">🛢️ 原油地缘风向标 (Brent / WTI)</div>
                <div class="kpi-mini-val" style="color:${oilCol}; font-size:14px;">${brentTxt}</div>
                <div class="kpi-mini-sub">${wtiPart} · ${oilTip}</div>
            </div>
            <div class="kpi-mini-box" style="border-top:2px solid ${domCol}; cursor:pointer;" onclick="toggleDomPlaybookModal(true)" title="点击查看 BTC.D × USDT.D 四象限实战打法对照表">
                <div class="kpi-mini-label" style="display:flex; justify-content:space-between; align-items:center; gap:4px;">
                    <span>🌐 BTC.D × USDT.D</span>
                    <span style="font-size:9.5px; color:var(--neon-cyan); font-weight:700; white-space:nowrap; flex-shrink:0;">📖 4象限打法</span>
                </div>
                <div class="kpi-mini-val" style="color:${domCol}; font-size:14px;">BTC ${btcDomTxt} · U ${usdtDomTxt}</div>
                <div class="kpi-mini-sub">${domQ.action} · 总市值 ${mcapTxt}${mcapChgTxt}</div>
            </div>
        `;
    };

    window.toggleDomPlaybookModal = function (forceShow) {
        let modal = document.getElementById("domPlaybookModal");
        if (forceShow === false) {
            if (modal) modal.style.display = "none";
            return;
        }
        const domQ = evaluateDominanceQuad(intelState);
        const mcapVal = Number(intelState.totalMcapUsd);
        const mcapTxt = Number.isFinite(mcapVal) && mcapVal > 0 ? `$${(mcapVal / 1e12).toFixed(2)}T` : "--";
        const rows = [
            { key: "btc_only", dir: "USDT.D ↓ + BTC.D ↑", meaning: "现金进场，但全买大饼", action: "只做 BTC，别碰 ETH/山寨", col: "var(--neon-emerald)" },
            { key: "risk_on", dir: "USDT.D ↓ + BTC.D ↓", meaning: "全面风险偏好回归", action: "BTC 与 ETH/山寨共振，山寨弹性更大", col: "var(--neon-emerald)" },
            { key: "risk_off", dir: "USDT.D ↑ + BTC.D ↑", meaning: "避险抛售，山寨先崩", action: "管住手空仓/轻仓防守，严禁左侧接飞刀", col: "var(--neon-red)" },
            { key: "btc_lag", dir: "USDT.D ↑ + BTC.D ↓", meaning: "大饼补跌或局部异动", action: "观望为主，等大饼企稳", col: "var(--neon-amber)" }
        ];
        if (!modal) {
            modal = document.createElement("div");
            modal.id = "domPlaybookModal";
            modal.style.cssText = "position:fixed; inset:0; z-index:9999; background:rgba(0,0,0,0.58); display:flex; align-items:center; justify-content:center; padding:16px;";
            modal.onclick = (e) => { if (e.target === modal) modal.style.display = "none"; };
            document.body.appendChild(modal);
        }
        const rowsHtml = rows.map(r => {
            const active = domQ.quadKey === r.key;
            const rowBg = active ? "background:rgba(6,182,212,0.12); outline:1px solid var(--neon-cyan);" : "";
            return `
                <tr style="${rowBg}">
                    <td style="padding:8px 10px; border-bottom:1px solid var(--border-color); font-family:monospace; font-weight:800; color:${r.col}; white-space:nowrap;">${r.dir}${active ? " ◀ 当前" : ""}</td>
                    <td style="padding:8px 10px; border-bottom:1px solid var(--border-color); color:var(--text-main);">${r.meaning}</td>
                    <td style="padding:8px 10px; border-bottom:1px solid var(--border-color); font-weight:700; color:${active ? r.col : "var(--text-main)"};">${r.action}</td>
                </tr>
            `;
        }).join("");

        modal.innerHTML = `
            <div style="width:100%; max-width:640px; background:var(--card-bg, #0f172a); color:var(--text-main); border:1px solid var(--border-color); border-top:3px solid ${domQ.col}; border-radius:12px; padding:16px 18px; box-shadow:0 18px 48px rgba(0,0,0,0.45);">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:10px;">
                    <div style="font-size:14.5px; font-weight:800;">🌐 BTC.D × USDT.D 四象限实战打法</div>
                    <button type="button" class="btn-sm" onclick="toggleDomPlaybookModal(false)">✕ 关闭</button>
                </div>
                <div style="padding:8px 10px; border-radius:8px; background:var(--bg-subtle); border:1px solid var(--border-color); margin-bottom:10px; font-size:12px; line-height:1.5;">
                    <div><strong>当前读数：</strong>BTC.D <b style="color:var(--neon-cyan);">${domQ.btcD !== null ? domQ.btcD.toFixed(1) + "%" : "--"}</b> · USDT.D <b style="color:${domQ.highCashWarn ? "var(--neon-red)" : "var(--neon-emerald)"};">${domQ.usdtD !== null ? domQ.usdtD.toFixed(1) + "%" : "--"}</b> · 总市值 <b>${mcapTxt}</b></div>
                    <div style="margin-top:3px; color:${domQ.col}; font-weight:800;">当前判定：${domQ.label} → ${domQ.action}</div>
                </div>
                <div style="overflow-x:auto;">
                    <table style="width:100%; border-collapse:collapse; font-size:12px; text-align:left;">
                        <thead>
                            <tr style="color:var(--text-muted); border-bottom:1px solid var(--border-color);">
                                <th style="padding:6px 10px;">组合方向</th>
                                <th style="padding:6px 10px;">盘面含义</th>
                                <th style="padding:6px 10px;">对应打法</th>
                            </tr>
                        </thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>
                <div style="margin-top:10px; font-size:11px; color:var(--text-muted); line-height:1.55;">
                    💡 <b>看图防坑提醒</b>：<code>USDT.D</code> 平时牛市在 4%~6%，冲到 <b>8%~10%+</b> 属高避险水位（和 BTC 呈镜像负相关）。在 TradingView 盯这两个指数时请看 <b>1H / 4H / 日线</b>关键支撑阻力，避开 15m 级别噪音。
                </div>
            </div>
        `;
        modal.style.display = "flex";
    };

    // =========================================================================
    // ⚡ 闪崩脆弱度 & 接飞刀识别雷达（四维微观共振：薄盘期权窗 + 干柴拥挤度 + 现货承接 + 价跌仓增/EQL）
    // =========================================================================
    let flashCrashBannerDismissedUntil = 0;

    window.dismissFlashCrashChartBanner = function () {
        flashCrashBannerDismissedUntil = Date.now() + 30 * 60 * 1000;
        const el = document.getElementById("flashCrashChartBanner");
        if (el) el.style.display = "none";
    };

    window.evaluateFlashCrashAndKnifeRadar = function () {
        const s = intelState;
        const now = new Date();
        // 北京时间 UTC+8
        const bj = new Date(now.getTime() + (now.getTimezoneOffset() + 480) * 60000);
        const dayOfWeek = bj.getDay(); // 0=周日, 6=周六
        const hourBj = bj.getHours();
        const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
        const isOptionsUnpinWindow = hourBj === 16; // 16:00-16:59 UTC+8 (08:00 UTC 期权交割后 1H 撤磁吸)

        // 维度 1：薄盘 & 期权解绑高危窗
        let d1Level = "ok", d1Val = "常规流动性", d1Sub = "非周末且非期权解绑窗";
        if (isWeekend && isOptionsUnpinWindow) {
            d1Level = "danger"; d1Val = "周末 + 期权解绑"; d1Sub = "16:00 交割撤磁吸叠加周末薄盘";
        } else if (isWeekend) {
            d1Level = "warn"; d1Val = "周末薄盘时段"; d1Sub = "订单簿偏薄 · 大单易点火插针";
        } else if (isOptionsUnpinWindow) {
            d1Level = "warn"; d1Val = "16:00 期权解绑窗"; d1Sub = "交割后 1H 护盘磁吸消退";
        }

        // 维度 2：多头干柴拥挤度 (Long% vs 63% 红线)
        const longPct = (typeof latestBtcLongPct !== "undefined" && isFinite(Number(latestBtcLongPct))) ? Number(latestBtcLongPct) : 0;
        let d2Level = "ok", d2Val = longPct > 0 ? `${longPct.toFixed(1)}%` : "--", d2Sub = "多头拥挤度温和 (<63%)";
        if (longPct >= 70) {
            d2Level = "danger"; d2Sub = "干柴极度拥挤 (≥70% · 连环踩踏高危)";
        } else if (longPct >= 63) {
            d2Level = "warn"; d2Sub = "突破 63% 警戒线 · 谨防多杀多";
        }

        // 维度 3：现货承接 & Coinbase 溢价（严格现货对现货，对齐 CoinGlass）+ OBV/CVD
        const cbPrem = (typeof window.coinbasePremiumPct === "number" && isFinite(window.coinbasePremiumPct))
            ? window.coinbasePremiumPct
            : (s.cbPremiumPct !== null && isFinite(Number(s.cbPremiumPct)) ? Number(s.cbPremiumPct) : null);
        const latestObvCvd = (typeof lwObvCvdCache !== "undefined" && Array.isArray(lwObvCvdCache) && lwObvCvdCache.length)
            ? lwObvCvdCache[lwObvCvdCache.length - 1]
            : null;
        const flowWeak = latestObvCvd ? !latestObvCvd.bothBull : false;
        let d3Level = "ok", d3Val = cbPrem !== null ? `${cbPrem >= 0 ? "+" : ""}${cbPrem.toFixed(3)}%` : "--", d3Sub = "欧美现货正溢价 · 承接健康";
        if (cbPrem !== null && (cbPrem <= -0.03 || (cbPrem < 0 && flowWeak))) {
            d3Level = "danger"; d3Sub = "现货负溢价/美盘买盘缺席 · 反抽谨防接飞刀";
        } else if (cbPrem !== null && cbPrem < 0.01) {
            d3Level = "warn"; d3Sub = "现货溢价偏弱 · 未见欧美大买盘回归";
        } else if (cbPrem === null) {
            d3Level = "ok"; d3Sub = "等待 Coinbase 溢价同步";
        }

        // 维度 4：价跌仓增 & 逼近未扫 EQL/SSL 止损池 + 针尖反抽识别
        const oiChg = (s.oiChg24hPct !== null && isFinite(s.oiChg24hPct)) ? Number(s.oiChg24hPct) : null;
        let recentDropPct = 0;
        let hasSpikeRebound = false;
        let nearEqlDistPct = null;
        let nearEqlPrice = null;
        const candles = (typeof lwLastDataCache !== "undefined" && Array.isArray(lwLastDataCache)) ? lwLastDataCache : [];
        if (candles.length >= 12) {
            const win = candles.slice(-12);
            const firstC = win[0].close || 1;
            const lastBar = win[win.length - 1];
            recentDropPct = ((lastBar.close - firstC) / firstC) * 100;
            const tail4 = win.slice(-4);
            hasSpikeRebound = tail4.some(c => {
                const rng = c.high - c.low;
                const lowerWick = Math.min(c.open, c.close) - c.low;
                return rng > 0 && (lowerWick / rng) >= 0.42 && (rng / Math.max(1, c.close)) >= 0.006;
            });
            const liqList = (typeof lwLastSmcSnapshot !== "undefined" && lwLastSmcSnapshot && Array.isArray(lwLastSmcSnapshot.liquidityLines))
                ? lwLastSmcSnapshot.liquidityLines : [];
            const lowerLiqs = liqList.filter(l => !l.swept && (l.type === "EQL" || l.type === "SSL") && l.price < lastBar.close);
            if (lowerLiqs.length) {
                lowerLiqs.sort((a, b) => b.price - a.price);
                nearEqlPrice = lowerLiqs[0].price;
                nearEqlDistPct = ((lastBar.close - nearEqlPrice) / lastBar.close) * 100;
            }
        }
        const priceDownOiUp = recentDropPct <= -0.5 && oiChg !== null && oiChg > 1.5;
        const nearEqlTrap = nearEqlDistPct !== null && nearEqlDistPct <= 1.2 && longPct >= 63;

        let d4Level = "ok", d4Val = oiChg !== null ? `OI ${oiChg >= 0 ? "+" : ""}${oiChg.toFixed(1)}%` : "正常", d4Sub = "未见价跌仓增或贴近止损池";
        if (priceDownOiUp) {
            d4Level = "danger"; d4Val = `价跌仓增 (+${oiChg.toFixed(1)}%)`; d4Sub = "下跌伴随持仓攀升 · 燃料持续堆积";
        } else if (nearEqlTrap) {
            d4Level = "warn"; d4Val = `距EQL ${nearEqlDistPct.toFixed(2)}%`; d4Sub = `贴近下方止损池 ${nearEqlPrice ? nearEqlPrice.toFixed(1) : ""} · 防扫损加速`;
        } else if (oiChg !== null && oiChg > 6) {
            d4Level = "warn"; d4Sub = "24H 杠杆增速偏快 · 防插针清洗";
        }

        // 综合裁决：区分 接飞刀弱反抽 / 防瀑布踩踏 / 轻度脆弱 / 结构健康
        let verdictKey = "CALM";
        let verdictBadge = "🟢 微观结构健康";
        let verdictColor = "#34d399";
        let advice = "四维微观指标平稳，按常规大周期结构、OBV+CVD 共振与 >1:2 盈亏比正常执行。";
        let chartText = "";

        if ((hasSpikeRebound || recentDropPct <= -0.8) && longPct >= 63 && (d3Level === "danger" || priceDownOiUp)) {
            verdictKey = "KNIFE_TRAP";
            verdictBadge = "🔪 散户接飞刀弱反抽 · 禁抄底";
            verdictColor = "#f87171";
            advice = `当前多头拥挤 (${longPct.toFixed(1)}% > 63%) 且现货承接缺席${priceDownOiUp ? " + 价跌仓增" : ""}，针尖反抽多为杠杆接飞刀；未见现货放量回流或 Long% 降至 63% 下方前，严禁抄底开多！`;
            chartText = `🔪 接飞刀预警：Long% ${longPct.toFixed(1)}% 拥挤 + 现货偏弱${priceDownOiUp ? "/价跌仓增" : ""}，反抽禁盲目抄底`;
        } else if ((d2Level === "danger" || d2Level === "warn") && (d1Level !== "ok" || d4Level !== "ok" || d3Level === "danger")) {
            verdictKey = "CASCADE_RISK";
            verdictBadge = "🚨 高危防瀑布踩踏";
            verdictColor = "#f87171";
            advice = `多头拥挤 (${longPct.toFixed(1)}%) 叠加${d1Level !== "ok" ? d1Val : (d4Level !== "ok" ? d4Val : "现货负溢价")}，盘口脆弱易发生向下扫流动性加速瀑布；控杠杆、不逆势接刀。`;
            chartText = `🚨 闪崩脆弱度高危：Long% ${longPct.toFixed(1)}% 叠加 ${d1Level !== "ok" ? d1Val : d4Val}，防向下扫损瀑布`;
        } else if ([d1Level, d2Level, d3Level, d4Level].some(lv => lv !== "ok")) {
            verdictKey = "WATCH";
            verdictBadge = "🟡 轻度脆弱 · 控杠杆";
            verdictColor = "#fbbf24";
            advice = "局部微观指标亮黄灯，顺势单注意压缩杠杆并避开在 EQL/BSL 边缘裸挂止损。";
        }

        return {
            verdictKey, verdictBadge, verdictColor, advice, chartText,
            lamps: [
                { title: "⏱️ 薄盘 / 期权解绑窗", level: d1Level, val: d1Val, sub: d1Sub },
                { title: "🔥 多头干柴拥挤度", level: d2Level, val: d2Val, sub: d2Sub },
                { title: "🇺🇸 现货承接 / 溢价", level: d3Level, val: d3Val, sub: d3Sub },
                { title: "⛽ 价跌仓增 / 止损池", level: d4Level, val: d4Val, sub: d4Sub }
            ]
        };
    };

    window.renderFlashCrashAndKnifeRadar = function () {
        const res = window.evaluateFlashCrashAndKnifeRadar();
        const badgeEl = document.getElementById("flashCrashVerdictBadge");
        const gridEl = document.getElementById("flashCrashGrid");
        const advEl = document.getElementById("flashCrashAdviceBar");
        if (badgeEl) {
            badgeEl.textContent = res.verdictBadge;
            badgeEl.style.color = res.verdictColor;
            badgeEl.style.borderColor = res.verdictColor;
        }
        if (gridEl) {
            const colMap = { danger: "var(--neon-red)", warn: "var(--neon-amber)", ok: "var(--neon-emerald)" };
            const dotMap = { danger: "🔴", warn: "🟡", ok: "🟢" };
            gridEl.innerHTML = res.lamps.map(item => `
                <div class="kpi-mini-box" style="border-top:2px solid ${colMap[item.level]};">
                    <div class="kpi-mini-label">${dotMap[item.level]} ${item.title}</div>
                    <div class="kpi-mini-val" style="color:${colMap[item.level]}; font-size:14px;">${item.val}</div>
                    <div class="kpi-mini-sub">${item.sub}</div>
                </div>
            `).join("");
        }
        if (advEl) {
            advEl.textContent = `🎯 实操校准：${res.advice}`;
            advEl.style.borderLeftColor = res.verdictColor;
        }

        // 主图顶部触发式警示条（平时隐身，仅在 KNIFE_TRAP / CASCADE_RISK 且当前看加密品种时显示）
        const banner = document.getElementById("flashCrashChartBanner");
        const bannerTxt = document.getElementById("flashCrashChartText");
        if (banner && bannerTxt) {
            const curSym = typeof getActiveSymbolObj === "function" ? getActiveSymbolObj() : null;
            const isCrypto = !curSym || curSym.market === "BN" || curSym.market === "OKX";
            const shouldShow = isCrypto
                && (res.verdictKey === "KNIFE_TRAP" || res.verdictKey === "CASCADE_RISK")
                && Date.now() > flashCrashBannerDismissedUntil;
            banner.style.display = shouldShow ? "inline-flex" : "none";
            if (shouldShow) {
                banner.classList.toggle("is-knife", res.verdictKey === "KNIFE_TRAP");
                bannerTxt.textContent = res.chartText;
            }
        }
    };

    // =========================================================================
    // 🎯 周末流动性猎杀 · 4 齿轮狙击参考信号（顺大势 + Long%>63% + 时窗反抽阻力 + R:R≥2:1）
    // =========================================================================
    let weekendSniperPreviewMode = false;

    window.toggleWeekendSniperPreview = function () {
        weekendSniperPreviewMode = !weekendSniperPreviewMode;
        const btn = document.getElementById("btnWsPreviewToggle");
        if (btn) {
            btn.classList.toggle("active", weekendSniperPreviewMode);
            btn.textContent = weekendSniperPreviewMode ? "🧪 预演:开" : "🧪 预演模式";
        }
        window.renderWeekendSniperSignal();
    };

    window.evaluateWeekendSniperSignal = function () {
        const now = new Date();
        const bj = new Date(now.getTime() + (now.getTimezoneOffset() + 480) * 60000);
        const dow = bj.getDay(); // 0=周日, 6=周六
        const hr = bj.getHours();
        const inWindow = (dow === 6 && hr >= 20) || (dow === 0 && hr <= 17);
        const activeWindow = inWindow || weekendSniperPreviewMode;

        const candles = (typeof lwLastDataCache !== "undefined" && Array.isArray(lwLastDataCache)) ? lwLastDataCache : [];
        const smc = (typeof lwLastSmcSnapshot !== "undefined" && lwLastSmcSnapshot) ? lwLastSmcSnapshot : {};
        const lastBar = candles.length ? candles[candles.length - 1] : null;
        const livePx = (lastBar && isFinite(lastBar.close))
            ? Number(lastBar.close)
            : ((typeof currentBtcLivePrice !== "undefined" && Number(currentBtcLivePrice) > 0) ? Number(currentBtcLivePrice) : 0);

        // 计算简易 ATR14 与均线
        let atr14 = livePx * 0.008;
        let ema10 = livePx, ema15 = livePx, ma50 = livePx;
        if (candles.length >= 20) {
            const recent14 = candles.slice(-14);
            let trSum = 0;
            for (let i = 0; i < recent14.length; i++) {
                const c = recent14[i];
                const prevC = i > 0 ? recent14[i - 1].close : c.open;
                trSum += Math.max(c.high - c.low, Math.abs(c.high - prevC), Math.abs(c.low - prevC));
            }
            atr14 = Math.max(livePx * 0.002, trSum / recent14.length);
            if (isFinite(lastBar?.ema10)) ema10 = Number(lastBar.ema10);
            if (isFinite(lastBar?.ema15)) ema15 = Number(lastBar.ema15);
            if (isFinite(lastBar?.ma50)) ma50 = Number(lastBar.ma50);
        }

        // 齿轮 1：大周期/主图重力偏空（均线空头排列且无现货强正溢价）
        const s = intelState;
        const cbPrem = (typeof window.coinbasePremiumPct === "number" && isFinite(window.coinbasePremiumPct)) ? window.coinbasePremiumPct : s.cbPremiumPct;
        const bearEma = livePx > 0 && ema10 <= ema15 && livePx <= ma50 * 1.005;
        const spotNotStrong = cbPrem === null || !isFinite(cbPrem) || cbPrem <= 0.02;
        const g1Pass = bearEma && spotNotStrong;
        const g1Text = bearEma ? "均线空头压制" : "均线未空头/已转强";

        // 齿轮 2：燃料充足（Long% > 63%）
        const longPct = (typeof latestBtcLongPct !== "undefined" && isFinite(Number(latestBtcLongPct))) ? Number(latestBtcLongPct) : 0;
        const g2Pass = longPct > 63.0;
        const g2Text = longPct >= 70 ? `强燃料 ${longPct.toFixed(1)}%` : (g2Pass ? `燃料 ${longPct.toFixed(1)}%` : `燃料不足 ${longPct.toFixed(1)}%`);

        // 提取近端供给块、未扫 EQL/SSL、近端厚需求块
        const supplyAbove = (Array.isArray(smc.supplyBlocks) ? smc.supplyBlocks : [])
            .filter(b => !b.mitigated && b.top > livePx * 0.995)
            .sort((a, b) => a.bottom - b.bottom);
        const demandBelow = (Array.isArray(smc.demandBlocks) ? smc.demandBlocks : [])
            .filter(b => !b.mitigated && b.top < livePx)
            .sort((a, b) => b.top - a.top);
        const lowerLiqs = (Array.isArray(smc.liquidityLines) ? smc.liquidityLines : [])
            .filter(l => !l.swept && (l.type === "EQL" || l.type === "SSL") && l.price < livePx)
            .sort((a, b) => b.price - a.price);

        const nearSup = supplyAbove[0] || null;
        const nearEql = lowerLiqs[0] || null;
        const nearDem = demandBelow[0] || null;

        // 齿轮 3：时窗 + 反抽至阻力带（供给块或 EMA15~MA50 压制区，拒绝地板追空）
        const resistLow = nearSup ? Math.min(nearSup.bottom, Math.max(ema15, livePx)) : Math.max(ema15, livePx * 1.004);
        const resistHigh = nearSup ? nearSup.top : Math.max(ma50, resistLow + atr14 * 0.8);
        const inResistZone = livePx > 0 && (
            (nearSup && livePx >= nearSup.bottom * 0.996 && livePx <= nearSup.top * 1.002)
            || (ema15 > 0 && livePx >= ema15 * 0.997 && livePx <= Math.max(ema15, ma50) * 1.003)
        );
        const g3Pass = activeWindow && inResistZone;
        const g3Text = !activeWindow
            ? "非周末伏击窗"
            : (inResistZone ? "已反抽入阻力带" : "待反抽阻力(不追空)");

        // 齿轮 4：实时测算 Entry / SL / TP1 / TP2 与盈亏比 (R:R >= 2.0)
        const entry = nearSup ? nearSup.bottom : Math.max(ema15, livePx * 1.005);
        const sl = Math.max(resistHigh, entry) + atr14 * 0.5;
        const risk = Math.max(1e-6, sl - entry);
        const tp1 = (nearEql && nearEql.price < entry - risk * 0.5) ? nearEql.price : (entry - risk * 2.2);
        const tp2 = (nearDem && nearDem.top < tp1) ? nearDem.top : (nearDem && nearDem.top < entry ? nearDem.top : tp1 - risk * 1.0);
        const rr = (entry > 0 && tp1 < entry && risk > 0) ? ((entry - tp1) / risk) : 0;
        const g4Pass = rr >= 2.0;
        const g4Text = rr > 0 ? `R:R ${rr.toFixed(2)}:1` : "待K线同步";

        const passCount = [g1Pass, g2Pass, g3Pass, g4Pass].filter(Boolean).length;
        const dec = livePx >= 1000 ? 1 : (livePx >= 1 ? 2 : 4);

        let badgeText = "⚪ 平日休眠（点右侧可预演）";
        let badgeColor = "var(--text-muted)";
        if (activeWindow) {
            if (passCount === 4) {
                badgeText = weekendSniperPreviewMode && !inWindow ? "🎯 4/4 伏击就绪 (预演)" : "🎯 4/4 周末伏击就绪";
                badgeColor = "#34d399";
            } else if (!g2Pass) {
                badgeText = `🧊 熄火 · 多头已出清 (${passCount}/4)`;
                badgeColor = "#38bdf8";
            } else if (!g4Pass && g1Pass && g2Pass) {
                badgeText = `⛔ 赔率不足 ${rr.toFixed(2)}:1 · 跳过`;
                badgeColor = "#f87171";
            } else {
                badgeText = `🟡 ${passCount}/4 条件蓄势 · 等反抽`;
                badgeColor = "#fbbf24";
            }
        }

        return {
            activeWindow, inWindow, passCount, badgeText, badgeColor, dec, livePx,
            entry, sl, tp1, tp2, rr,
            gears: [
                { idx: 1, name: "① 大周期重力", pass: g1Pass, text: g1Text },
                { idx: 2, name: "② 燃料>63%", pass: g2Pass, text: g2Text },
                { idx: 3, name: "③ 时窗+反抽", pass: g3Pass, text: g3Text },
                { idx: 4, name: "④ 盈亏比≥2:1", pass: g4Pass, text: g4Text }
            ]
        };
    };

    window.renderWeekendSniperSignal = function () {
        const badge = document.getElementById("wsStatusBadge");
        const gearsEl = document.getElementById("wsGearsRow");
        const planEl = document.getElementById("wsPlanStrip");
        if (!badge || !gearsEl || !planEl) return;

        const r = window.evaluateWeekendSniperSignal();
        badge.textContent = r.badgeText;
        badge.style.color = r.badgeColor;
        badge.style.borderColor = r.badgeColor;

        gearsEl.innerHTML = r.gears.map(g => `
            <div class="ws-gear-pill ${g.pass ? "is-pass" : ""}">
                <span>${g.pass ? "✅" : "⬜"} <b>${g.name}</b></span>
                <span style="opacity:0.85;">${g.text}</span>
            </div>
        `).join("");

        if (!r.activeWindow) {
            planEl.innerHTML = `⏸️ 当前非周末薄盘伏击窗（周六 20:00 — 周日 17:00 UTC+8 自动激活）；若想提前查看实时 4 齿轮与盈亏比测算，点右上角 <b>🧪 预演模式</b>。`;
            return;
        }
        if (r.livePx <= 0) {
            planEl.innerHTML = `⏳ 请先切到 BTC/ETH 主图加载 K 线与供给块，即可自动测算伏击区、防插针止损与盈亏比。`;
            return;
        }

        const rrColor = r.rr >= 2.0 ? "var(--neon-emerald)" : "var(--neon-red)";
        const rrHint = r.rr >= 2.0 ? "达标" : "不足2:1·放弃";
        planEl.innerHTML = `
            <div class="ws-plan-nums">
                <span>伏击区: <b style="color:var(--neon-amber);">${r.entry.toFixed(r.dec)}</b></span>
                <span>防插针SL: <b style="color:var(--neon-red);">${r.sl.toFixed(r.dec)}</b></span>
                <span>TP1(推保本): <b style="color:var(--neon-cyan);">${r.tp1.toFixed(r.dec)}</b></span>
                <span>TP2(需求带): <b style="color:var(--neon-emerald);">${r.tp2.toFixed(r.dec)}</b></span>
                <span>盈亏比: <b style="color:${rrColor};">${r.rr.toFixed(2)}:1 (${rrHint})</b></span>
            </div>
            <div style="font-size:10.5px; color:var(--text-muted); margin-top:4px;">
                🛡️ 执行铁律：4/4 才用已兑现利润子弹逐仓轻仓试探 (30%)，绝不地板追空；触及 TP1 立即推保本损。
            </div>
        `;
    };

    const _origRenderFlashCrash = window.renderFlashCrashAndKnifeRadar;
    window.renderFlashCrashAndKnifeRadar = function () {
        if (typeof _origRenderFlashCrash === "function") _origRenderFlashCrash();
        window.renderWeekendSniperSignal();
    };

    window.addEventListener("cb-premium-updated", (ev) => {
        const snap = ev?.detail || window.coinbasePremiumSnap;
        if (snap && Number.isFinite(Number(snap.pct))) {
            intelState.cbSpotPrice = snap.cbPx;
            intelState.bnSpotPrice = snap.bnPx;
            intelState.cbPremiumPct = snap.pct;
            window.renderFlashCrashAndKnifeRadar();
            if (typeof window.renderChartEtfSummaryAndDeriv === "function") window.renderChartEtfSummaryAndDeriv();
        }
    });

    document.addEventListener("DOMContentLoaded", () => {
        setTimeout(() => {
            window.refreshAutomatedMacroIntel(false);
            window.renderFlashCrashAndKnifeRadar();
            if (typeof window.initChartEtfPanel === "function") window.initChartEtfPanel();
        }, 1200);
        setInterval(() => {
            if (document.visibilityState === "visible") {
                window.refreshAutomatedMacroIntel(false);
            }
        }, 180000);
        setInterval(() => {
            if (document.visibilityState === "visible") {
                window.renderFlashCrashAndKnifeRadar();
                if (typeof window.renderChartEtfSummaryAndDeriv === "function") window.renderChartEtfSummaryAndDeriv();
            }
        }, 30000);
    });

    // =========================================================================
    // 底部可折叠 ETF 资金流 & 合约情绪看板（Farside Investors + Yahoo + 本机实时衍生品）
    // =========================================================================
    let isChartEtfPanelOpen = false;
    let chartEtfActiveTab = "flow"; // 'flow' | 'deriv' | 'usrank'
    let chartEtfAsset = "btc";      // 'btc' | 'eth' | 'sol'
    let chartEtfWindow = 60;        // 30 | 60 | 120
    const etfDataCache = {};
    const etfIssuerQuoteCache = {};
    window.latestBtcEtfFlow = null;

    const ETF_FARSIDE_URLS = {
        btc: "https://farside.co.uk/bitcoin-etf-flow-all-data/",
        eth: "https://farside.co.uk/ethereum-etf-flow-all-data/",
        sol: "https://farside.co.uk/solana-etf-flow-all-data/"
    };

    function formatFlowM(val, showPlus = true) {
        const n = Number(val);
        if (!isFinite(n)) return "--";
        const sign = n > 0 ? (showPlus ? "+" : "") : (n < 0 ? "-" : "");
        const abs = Math.abs(n);
        if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(2)}B`;
        return `${sign}$${abs.toFixed(1)}M`;
    }

    function extractEtfRowsFromMatrixClient(matrix, asset) {
        const parseVal = (s) => {
            const t = String(s || "").trim().replace(/,/g, "");
            if (!t || t === "-" || t === "—" || t === "N/A") return 0;
            const neg = /^\(.*\)$/.test(t);
            const num = parseFloat(t.replace(/[()]/g, ""));
            if (!isFinite(num)) return null;
            return neg ? -Math.abs(num) : num;
        };
        const monthMap = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
        let headers = [];
        const rows = [];
        for (const cells of matrix) {
            if (cells.length < 3) continue;
            const first = cells[0] || "";
            if (!headers.length && (/date/i.test(first) || cells.some(c => /^(IBIT|FBTC|GBTC|BITB|ETHA|ETHE|FETH|BSOL|GSOL|VSOL|Total)$/i.test(c)))) {
                headers = cells.slice(1);
                continue;
            }
            let isoDate = null;
            const m1 = first.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/);
            const m2 = first.match(/^(\d{4})-(\d{2})-(\d{2})$/);
            if (m1 && monthMap[m1[2].toLowerCase()]) {
                isoDate = `${m1[3]}-${monthMap[m1[2].toLowerCase()]}-${m1[1].padStart(2, "0")}`;
            } else if (m2) {
                isoDate = m2[0];
            }
            if (!isoDate || !headers.length) continue;
            const flows = {};
            let total = null;
            let hasAnyNonZero = false;
            for (let i = 0; i < headers.length; i++) {
                const col = headers[i];
                const val = parseVal(cells[i + 1]);
                if (val === null) continue;
                if (val !== 0) hasAnyNonZero = true;
                if (/^total$/i.test(col)) total = val;
                else if (col && !/^fee$/i.test(col)) flows[col] = val;
            }
            if (total === null) {
                const vals = Object.values(flows);
                if (!vals.length) continue;
                total = vals.reduce((a, b) => a + b, 0);
            }
            if (!hasAnyNonZero && total === 0) continue;
            rows.push({ date: isoDate, total: Math.round(total * 10) / 10, flows });
        }
        const issuers = headers.filter(h => h && !/^total$/i.test(h) && !/^fee$/i.test(h));
        return { ok: rows.length > 0, asset, source: "Farside Investors", updatedAt: Date.now(), issuers, rows };
    }

    function parseFarsideHtmlClient(html, asset) {
        const tables = html.match(/<table[\s\S]*?<\/table>/gi) || [];
        let bestTable = "";
        for (const t of tables) {
            if (/class=["'][^"']*etf/i.test(t) || t.length > bestTable.length) bestTable = t;
        }
        const strip = (s) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
        const trList = bestTable.match(/<tr[\s\S]*?<\/tr>/gi) || [];
        const matrix = trList.map(tr => (tr.match(/<t[hd][\s\S]*?<\/t[hd]>/gi) || []).map(strip));
        return extractEtfRowsFromMatrixClient(matrix, asset);
    }

    function parseFarsideMarkdownClient(md, asset) {
        const lines = String(md || "").split(/\r?\n/);
        const matrix = [];
        for (const line of lines) {
            const t = line.trim();
            if (!t.includes("|")) continue;
            if (/^\|?[\s:\-|]+\|?$/.test(t)) continue;
            const cells = t.replace(/^\|/, "").replace(/\|$/, "").split("|").map(s => s.replace(/\*\*/g, "").trim());
            if (cells.length >= 3) matrix.push(cells);
        }
        return extractEtfRowsFromMatrixClient(matrix, asset);
    }

    function computeEtfMetrics(payload) {
        const rows = Array.isArray(payload?.rows) ? payload.rows : [];
        if (!rows.length) return null;
        let cum = 0;
        const enriched = rows.map(r => {
            cum += Number(r.total) || 0;
            return { ...r, cumM: Math.round(cum * 10) / 10 };
        });
        const latest = enriched[enriched.length - 1];
        const sumLast = (k) => enriched.slice(-k).reduce((a, r) => a + (Number(r.total) || 0), 0);
        const dir = latest.total >= 0 ? 1 : -1;
        let streak = 0;
        for (let i = enriched.length - 1; i >= 0; i--) {
            const v = Number(enriched[i].total) || 0;
            if ((dir > 0 && v > 0) || (dir < 0 && v < 0)) streak++;
            else break;
        }
        const issuerCum = {};
        (payload.issuers || []).forEach(k => { issuerCum[k] = 0; });
        enriched.forEach(r => {
            Object.entries(r.flows || {}).forEach(([k, v]) => {
                issuerCum[k] = (issuerCum[k] || 0) + (Number(v) || 0);
            });
        });
        return {
            enriched,
            latest,
            sum5: sumLast(5),
            sum10: sumLast(10),
            sum30: sumLast(30),
            totalCum: latest.cumM,
            totalDays: enriched.length,
            streak,
            streakDir: dir,
            issuerCum
        };
    }

    async function fetchEtfFlowData(asset = "btc", force = false) {
        const key = String(asset || "btc").toLowerCase();
        const lsKey = `quant_etf_flow_cache_v4_${key}`;
        const minExpectedRows = (key === "btc" || key === "eth") ? 30 : 1;
        const cleanPayloadRows = (payload) => {
            if (!payload || !Array.isArray(payload.rows)) return payload;
            const cleaned = payload.rows.filter(r => {
                const vals = Object.values(r.flows || {});
                const anyNonZero = vals.some(v => Number(v) !== 0);
                return anyNonZero || Number(r.total) !== 0;
            });
            return { ...payload, rows: cleaned };
        };
        if (!force && etfDataCache[key] && (Date.now() - etfDataCache[key].updatedAt) < 15 * 60 * 1000 && etfDataCache[key].rows.length >= minExpectedRows) {
            return etfDataCache[key];
        }
        if (!force) {
            try {
                const saved = JSON.parse(localStorage.getItem(lsKey) || "null");
                if (saved && saved.ok && Array.isArray(saved.rows) && saved.rows.length >= minExpectedRows && (Date.now() - (saved.updatedAt || 0)) < 15 * 60 * 1000) {
                    etfDataCache[key] = saved;
                    return saved;
                }
            } catch (e) {}
        }

        const relayBase = (typeof getCustomRelayBase === "function" && getCustomRelayBase())
            || (typeof LEGACY_WORKERS_DEV_URL !== "undefined" ? LEGACY_WORKERS_DEV_URL : "");
        const target = ETF_FARSIDE_URLS[key] || ETF_FARSIDE_URLS.btc;
        let isOldWorker = false;
        let shortFallback = null;
        const diagErrors = [];

        // 1. 优先走 Cloudflare Worker /etf 专用解析接口（若旧版 Worker 仅返回 13 天短表则自动跳过拉全量）
        if (relayBase) {
            try {
                const url = `${relayBase.replace(/\/+$/, "")}/etf?asset=${encodeURIComponent(key)}${force ? "&refresh=1" : ""}`;
                const res = await fetch(url, { cache: "no-store" });
                let data = null;
                try { data = await res.json(); } catch (e) {}
                if (res.ok && data && data.ok && Array.isArray(data.rows) && data.rows.length > 0) {
                    data = cleanPayloadRows(data);
                    if (data.rows.length >= minExpectedRows) {
                        etfDataCache[key] = data;
                        try { localStorage.setItem(lsKey, JSON.stringify(data)); } catch (e) {}
                        if (key === "btc") syncLatestBtcEtfToGlobal(data);
                        return data;
                    }
                    shortFallback = data;
                    diagErrors.push(`Worker 仍为旧版短表(${data.rows.length}天)，自动拉取全量`);
                } else if (data && data.status === "ok" && !data.etfReady) {
                    isOldWorker = true;
                    diagErrors.push("Worker 尚未部署 /etf 路由");
                } else if (data && data.error) {
                    diagErrors.push(`Worker /etf: ${data.error}`);
                } else {
                    diagErrors.push(`Worker /etf HTTP ${res.status}`);
                }
            } catch (e) {
                diagErrors.push(`Worker 网络异常: ${e?.message || e}`);
            }
        }

        // 2. 零配置全量抓取：浏览器直连 Jina Reader 解析 Farside 全量历史表（天然支持 CORS 且绕过 403）
        try {
            const jinaUrl = `https://r.jina.ai/${target}`;
            const res = await fetch(jinaUrl, { headers: { "Accept": "text/plain" }, cache: "no-store" });
            if (res.ok) {
                const md = await res.text();
                const parsed = cleanPayloadRows(parseFarsideMarkdownClient(md, key));
                if (parsed.ok && parsed.rows.length > 0) {
                    parsed.via = "browser-jina";
                    etfDataCache[key] = parsed;
                    try { localStorage.setItem(lsKey, JSON.stringify(parsed)); } catch (e) {}
                    if (key === "btc") syncLatestBtcEtfToGlobal(parsed);
                    return parsed;
                }
                diagErrors.push("Jina 全量表格解析为空");
            } else {
                diagErrors.push(`Jina HTTP ${res.status}`);
            }
        } catch (e) {
            diagErrors.push("Jina 直连不可达");
        }

        // 3. 兜底：走 Worker ?url= 代理抓取 Farside 全量 HTML 在前端解析
        if (relayBase) {
            try {
                const proxyUrl = `${relayBase.replace(/\/+$/, "")}/?url=${encodeURIComponent(target)}`;
                const res = await fetch(proxyUrl, { cache: "no-store" });
                if (res.ok) {
                    const html = await res.text();
                    const parsed = cleanPayloadRows(parseFarsideHtmlClient(html, key));
                    if (parsed.ok && parsed.rows.length > 0) {
                        etfDataCache[key] = parsed;
                        try { localStorage.setItem(lsKey, JSON.stringify(parsed)); } catch (e) {}
                        if (key === "btc") syncLatestBtcEtfToGlobal(parsed);
                        return parsed;
                    }
                }
            } catch (e) {}
        }

        if (shortFallback && shortFallback.rows.length > 0) {
            etfDataCache[key] = shortFallback;
            if (key === "btc") syncLatestBtcEtfToGlobal(shortFallback);
            return shortFallback;
        }

        return {
            ok: false,
            asset: key,
            error: isOldWorker ? "NEED_WORKER_UPDATE" : "UPSTREAM_FAILED",
            detail: diagErrors.join(" · "),
            relayBase
        };
    }

    function syncLatestBtcEtfToGlobal(payload) {
        const m = computeEtfMetrics(payload);
        if (!m) return;
        window.latestBtcEtfFlow = {
            date: m.latest.date,
            latestM: m.latest.total,
            sum5M: m.sum5,
            sum10M: m.sum10,
            sum30M: m.sum30,
            cumM: m.totalCum,
            streak: m.streak,
            streakDir: m.streakDir
        };
    }

    async function fetchEtfIssuerQuotes(issuers) {
        if (!Array.isArray(issuers) || !issuers.length || typeof smartFetchJson !== "function") return;
        const now = Date.now();
        const stale = issuers.slice(0, 12).filter(sym => {
            const c = etfIssuerQuoteCache[sym];
            return !c || (now - c.ts) > 60000;
        });
        if (!stale.length) return;
        await Promise.allSettled(stale.map(async (sym) => {
            try {
                const res = await smartFetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=2d`, { timeoutMs: 5500 });
                const meta = res?.data?.chart?.result?.[0]?.meta;
                const p = Number(meta?.regularMarketPrice);
                const prev = Number(meta?.chartPreviousClose || meta?.previousClose);
                if (isFinite(p) && p > 0) {
                    const chg = (isFinite(prev) && prev > 0) ? ((p - prev) / prev) * 100 : null;
                    etfIssuerQuoteCache[sym] = { price: p, chgPct: chg, ts: Date.now() };
                }
            } catch (e) {}
        }));
    }

    window.jumpToUsEtfChart = function (ticker) {
        const sym = String(ticker || "").toUpperCase().trim();
        if (!sym) return;
        if (typeof userWatchlist !== "undefined" && Array.isArray(userWatchlist)) {
            const targetId = `US:${sym}`;
            if (!userWatchlist.some(x => x.id === targetId)) {
                userWatchlist.push({
                    id: targetId,
                    ticker: sym,
                    label: sym,
                    icon: "🇺🇸",
                    market: "US",
                    tvSymbol: sym,
                    pinned: false,
                    desc: `美股现货 ETF (${sym})`
                });
                try { localStorage.setItem("quant_user_watchlist", JSON.stringify(userWatchlist)); } catch (e) {}
                if (typeof renderWatchlistSidebar === "function") renderWatchlistSidebar();
            }
            if (typeof selectWatchlistSymbol === "function") selectWatchlistSymbol(targetId);
            if (typeof showToast === "function") showToast(`📈 已切换主图至美股 ETF：${sym}`);
        }
    };

    function renderEtfComboSvg(enrichedRows, asset) {
        const wrap = document.getElementById("etfComboChartWrap");
        if (!wrap) return;
        const rows = enrichedRows.slice(-chartEtfWindow);
        if (!rows.length) {
            wrap.innerHTML = `<div class="etf-empty-msg">暂无足够交易日数据</div>`;
            return;
        }
        const W = 1000;
        const H = 152;
        const padT = 8;
        const padB = 8;
        const plotH = H - padT - padB;

        const maxAbsBar = Math.max(10, ...rows.map(r => Math.abs(r.total || 0))) * 1.12;
        const cumVals = rows.map(r => r.cumM);
        let minCum = Math.min(...cumVals);
        let maxCum = Math.max(...cumVals);
        if (Math.abs(maxCum - minCum) < 1) { maxCum += 10; minCum -= 10; }
        const cumPad = (maxCum - minCum) * 0.1;
        minCum -= cumPad;
        maxCum += cumPad;

        const yZero = padT + plotH / 2;
        const barToY = (v) => yZero - (v / maxAbsBar) * (plotH / 2);
        const cumToY = (v) => padT + plotH - ((v - minCum) / (maxCum - minCum)) * plotH;

        const stepX = W / rows.length;
        const barW = Math.max(2, Math.min(18, stepX * 0.64));

        let barsSvg = "";
        let linePts = [];
        rows.forEach((r, i) => {
            const cx = i * stepX + stepX / 2;
            const yVal = barToY(r.total);
            const yTop = Math.min(yZero, yVal);
            const barH = Math.max(1.2, Math.abs(yVal - yZero));
            const col = r.total >= 0 ? "var(--neon-emerald)" : "var(--neon-red)";
            barsSvg += `<rect class="etf-bar" data-idx="${i}" x="${(cx - barW / 2).toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="1" fill="${col}" fill-opacity="0.86" />`;
            linePts.push(`${cx.toFixed(1)},${cumToY(r.cumM).toFixed(1)}`);
        });

        const xTickCount = Math.min(6, rows.length);
        let xTicksHtml = "";
        for (let k = 0; k < xTickCount; k++) {
            const idx = Math.min(rows.length - 1, Math.round((k / Math.max(1, xTickCount - 1)) * (rows.length - 1)));
            xTicksHtml += `<span>${rows[idx].date.slice(5)}</span>`;
        }

        const assetLabel = asset.toUpperCase();
        wrap.innerHTML = `
            <div class="etf-chart-head">
                <span>${assetLabel} 现货 ETF 每日净流入与累计曲线</span>
                <span class="etf-legend">
                    <span><i style="background:var(--neon-emerald);"></i>净流入</span>
                    <span><i style="background:var(--neon-red);"></i>净流出</span>
                    <span><i style="background:#38bdf8; height:2px;"></i>累计净流入</span>
                </span>
            </div>
            <div class="etf-plot-grid">
                <div class="etf-y-axis etf-y-axis-left">
                    <span style="color:var(--neon-emerald);">${formatFlowM(maxAbsBar)}</span>
                    <span style="color:var(--text-muted);">0</span>
                    <span style="color:var(--neon-red);">${formatFlowM(-maxAbsBar)}</span>
                </div>
                <div class="etf-plot-canvas-wrap">
                    <svg id="etfComboSvg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%; height:152px; display:block;">
                        <line x1="0" y1="${yZero.toFixed(1)}" x2="${W}" y2="${yZero.toFixed(1)}" stroke="var(--border-color)" stroke-dasharray="3,3" vector-effect="non-scaling-stroke" />
                        ${barsSvg}
                        <polyline fill="none" stroke="#38bdf8" stroke-width="1.8" vector-effect="non-scaling-stroke" points="${linePts.join(" ")}" />
                    </svg>
                    <div id="etfChartTooltip" class="etf-chart-tooltip" style="display:none;"></div>
                </div>
                <div class="etf-y-axis etf-y-axis-right">
                    <span style="color:#38bdf8;">${formatFlowM(maxCum, false)}</span>
                    <span></span>
                    <span style="color:#38bdf8;">${formatFlowM(minCum, false)}</span>
                </div>
            </div>
            <div class="etf-x-axis">${xTicksHtml}</div>
        `;

        const svgEl = document.getElementById("etfComboSvg");
        const tipEl = document.getElementById("etfChartTooltip");
        if (svgEl && tipEl) {
            svgEl.addEventListener("mousemove", (ev) => {
                const rect = svgEl.getBoundingClientRect();
                const ratio = Math.max(0, Math.min(0.9999, (ev.clientX - rect.left) / Math.max(1, rect.width)));
                const idx = Math.floor(ratio * rows.length);
                const r = rows[idx];
                if (!r) return;
                const col = r.total >= 0 ? "var(--neon-emerald)" : "var(--neon-red)";
                tipEl.innerHTML = `<b>${r.date}</b> · 当日 <b style="color:${col};">${formatFlowM(r.total)}</b> · 累计 <b style="color:#38bdf8;">${formatFlowM(r.cumM)}</b>`;
                tipEl.style.display = "block";
                const leftPx = Math.max(6, Math.min(rect.width - 245, ev.clientX - rect.left - 105));
                tipEl.style.left = `${leftPx}px`;
            });
            svgEl.addEventListener("mouseleave", () => {
                tipEl.style.display = "none";
            });
        }
    }

    function renderEtfIssuerStrip(payload, metrics) {
        const grid = document.getElementById("etfIssuerGrid");
        if (!grid) return;
        const issuers = (payload.issuers || []).slice(0, 12);
        const latestFlows = metrics.latest.flows || {};
        grid.innerHTML = issuers.map(sym => {
            const dayV = Number(latestFlows[sym] || 0);
            const cumV = Number(metrics.issuerCum[sym] || 0);
            const dayCol = dayV > 0 ? "var(--neon-emerald)" : (dayV < 0 ? "var(--neon-red)" : "var(--text-muted)");
            const q = etfIssuerQuoteCache[sym];
            const qLine = q
                ? `<span class="etf-iss-quote">$${q.price.toFixed(2)} <b style="color:${(q.chgPct || 0) >= 0 ? "var(--neon-emerald)" : "var(--neon-red)"};">${(q.chgPct || 0) >= 0 ? "+" : ""}${(q.chgPct || 0).toFixed(2)}%</b></span>`
                : `<span class="etf-iss-quote">点看美股 K 线 ↗</span>`;
            return `
                <button type="button" class="etf-issuer-card" onclick="jumpToUsEtfChart('${sym}')" title="点击切换主图查看 ${sym} 美股 K 线">
                    <div class="etf-iss-top">
                        <b>${sym}</b>
                        <span style="color:${dayCol}; font-weight:700;">${formatFlowM(dayV)}</span>
                    </div>
                    <div class="etf-iss-mid">累计 ${formatFlowM(cumV)}</div>
                    ${qLine}
                </button>
            `;
        }).join("");
    }

    // ==================== ⚡ 衍生品微观结构引擎 (币本位OI / 大户劈叉 / Taker / 基差) ====================
    const MICRO_CACHE_KEY = "quant_deriv_micro_v1";
    const MICRO_TTL_MS = 2 * 60 * 1000;
    let derivMicroState = (() => {
        try {
            const saved = JSON.parse(localStorage.getItem(MICRO_CACHE_KEY) || "null");
            if (saved && typeof saved === "object") return saved;
        } catch (_) {}
        return {
            oiBtc: null,
            oi24hDeltaBtc: null,
            oi24hDeltaPct: null,
            oi1hDeltaBtc: null,
            retailRatio: null,
            retailLongPct: null,
            whaleRatio: null,
            whaleLongPct: null,
            takerBuyPct12h: null,
            takerSellPct12h: null,
            takerRatio12h: null,
            basisBps: null,
            fundingPct: null,
            bars: [],
            verdict: "",
            verdictColor: "var(--text-muted)",
            updatedAt: 0
        };
    })();
    let isFetchingMicro = false;

    function saveDerivMicroState() {
        try { localStorage.setItem(MICRO_CACHE_KEY, JSON.stringify(derivMicroState)); } catch (_) {}
    }

    function fmtBtcCoins(val, signed = false) {
        const n = Number(val);
        if (!Number.isFinite(n)) return "--";
        const sign = signed ? (n > 0 ? "+" : (n < 0 ? "-" : "")) : (n < 0 ? "-" : "");
        const abs = Math.abs(n);
        if (abs >= 10000) return `${sign}${(abs / 1000).toFixed(1)}K BTC`;
        if (abs >= 1000) return `${sign}${Math.round(abs).toLocaleString("en-US")} BTC`;
        return `${sign}${abs.toFixed(0)} BTC`;
    }

    window.getDerivativesMicrostructure = function () {
        return derivMicroState;
    };

    window.refreshDerivativesMicrostructure = async function (force = false) {
        if (isFetchingMicro) return derivMicroState;
        if (!force && derivMicroState.updatedAt && (Date.now() - derivMicroState.updatedAt) < MICRO_TTL_MS && derivMicroState.oiBtc) {
            return derivMicroState;
        }
        isFetchingMicro = true;
        try {
            const base = "https://fapi.binance.com";
            const [oiRes, retailRes, whaleRes, takerRes, premRes, klineRes] = await Promise.all([
                fetchJsonSafe(`${base}/futures/data/openInterestHist?symbol=BTCUSDT&period=1h&limit=25`, 7000),
                fetchJsonSafe(`${base}/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=1h&limit=2`, 7000),
                fetchJsonSafe(`${base}/futures/data/topLongShortPositionRatio?symbol=BTCUSDT&period=1h&limit=2`, 7000),
                fetchJsonSafe(`${base}/futures/data/takerlongshortRatio?symbol=BTCUSDT&period=1h&limit=12`, 7000),
                fetchJsonSafe(`${base}/fapi/v1/premiumIndex?symbol=BTCUSDT`, 7000),
                fetchJsonSafe(`${base}/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=13`, 7000)
            ]);

            if (Array.isArray(oiRes) && oiRes.length >= 2) {
                const last = oiRes[oiRes.length - 1];
                const prev1 = oiRes[oiRes.length - 2];
                const first = oiRes[0];
                const curBtc = Number(last.sumOpenInterest);
                const prev1Btc = Number(prev1.sumOpenInterest);
                const firstBtc = Number(first.sumOpenInterest);
                if (Number.isFinite(curBtc) && curBtc > 0) {
                    derivMicroState.oiBtc = curBtc;
                    derivMicroState.oi1hDeltaBtc = Number.isFinite(prev1Btc) ? (curBtc - prev1Btc) : null;
                    if (Number.isFinite(firstBtc) && firstBtc > 0) {
                        derivMicroState.oi24hDeltaBtc = curBtc - firstBtc;
                        derivMicroState.oi24hDeltaPct = ((curBtc - firstBtc) / firstBtc) * 100;
                    }
                }
            }

            if (Array.isArray(retailRes) && retailRes.length > 0) {
                const r = retailRes[retailRes.length - 1];
                const ratio = Number(r.longShortRatio);
                const lp = Number(r.longAccount) * 100;
                if (Number.isFinite(ratio)) derivMicroState.retailRatio = ratio;
                if (Number.isFinite(lp)) derivMicroState.retailLongPct = lp;
            }

            if (Array.isArray(whaleRes) && whaleRes.length > 0) {
                const w = whaleRes[whaleRes.length - 1];
                const ratio = Number(w.longShortRatio);
                const lp = Number(w.longAccount) * 100;
                if (Number.isFinite(ratio)) derivMicroState.whaleRatio = ratio;
                if (Number.isFinite(lp)) derivMicroState.whaleLongPct = lp;
            }

            if (Array.isArray(takerRes) && takerRes.length > 0) {
                let buySum = 0;
                let sellSum = 0;
                takerRes.forEach(item => {
                    const b = Number(item.buyVol);
                    const s = Number(item.sellVol);
                    if (Number.isFinite(b)) buySum += b;
                    if (Number.isFinite(s)) sellSum += s;
                });
                const tot = buySum + sellSum;
                if (tot > 0) {
                    derivMicroState.takerBuyPct12h = (buySum / tot) * 100;
                    derivMicroState.takerSellPct12h = (sellSum / tot) * 100;
                    derivMicroState.takerRatio12h = sellSum > 0 ? (buySum / sellSum) : null;
                }
            }

            if (premRes && typeof premRes === "object") {
                const mark = Number(premRes.markPrice);
                const idx = Number(premRes.indexPrice);
                const fr = Number(premRes.lastFundingRate);
                if (Number.isFinite(mark) && Number.isFinite(idx) && idx > 0) {
                    derivMicroState.basisBps = ((mark - idx) / idx) * 10000;
                }
                if (Number.isFinite(fr)) {
                    derivMicroState.fundingPct = fr * 100;
                }
            }

            // 构建近 12H「价格 vs 币本位 ΔOI」联动指纹
            if (Array.isArray(oiRes) && oiRes.length >= 13 && Array.isArray(klineRes) && klineRes.length >= 13) {
                const oiTail = oiRes.slice(-13);
                const klTail = klineRes.slice(-13);
                const bars = [];
                let shortBuildCnt = 0;
                let longBuildCnt = 0;
                let longFlushCnt = 0;
                for (let i = 1; i < 13; i++) {
                    const prevOi = Number(oiTail[i - 1]?.sumOpenInterest);
                    const curOi = Number(oiTail[i]?.sumOpenInterest);
                    const prevClose = Number(klTail[i - 1]?.[4]);
                    const curClose = Number(klTail[i]?.[4]);
                    const ts = Number(oiTail[i]?.timestamp || klTail[i]?.[0] || 0);
                    if (!Number.isFinite(prevOi) || !Number.isFinite(curOi) || !Number.isFinite(prevClose) || !Number.isFinite(curClose) || prevClose <= 0) continue;
                    const deltaOiBtc = curOi - prevOi;
                    const chgPct = ((curClose - prevClose) / prevClose) * 100;
                    let regime = "LONG_FLUSH";
                    if (chgPct < 0 && deltaOiBtc > 0) { regime = "SHORT_BUILD"; shortBuildCnt++; }
                    else if (chgPct >= 0 && deltaOiBtc < 0) { regime = "SHORT_COVER"; }
                    else if (chgPct >= 0 && deltaOiBtc >= 0) { regime = "LONG_BUILD"; longBuildCnt++; }
                    else { regime = "LONG_FLUSH"; longFlushCnt++; }
                    const dt = new Date(ts);
                    const label = `${String(dt.getHours()).padStart(2, "0")}:00`;
                    bars.push({ ts, label, close: curClose, chgPct, deltaOiBtc, regime });
                }
                derivMicroState.bars = bars;

                // 自动微观结构诊断
                const rRatio = derivMicroState.retailRatio;
                const wRatio = derivMicroState.whaleRatio;
                const oi24 = derivMicroState.oi24hDeltaPct;
                const sellDom = Number.isFinite(derivMicroState.takerSellPct12h) && derivMicroState.takerSellPct12h >= 51;
                if (shortBuildCnt >= 4 && sellDom) {
                    derivMicroState.verdict = "跌则增仓 · 空头主动加仓砸盘，谨防被动接飞刀";
                    derivMicroState.verdictColor = "var(--neon-red)";
                } else if (Number.isFinite(rRatio) && Number.isFinite(wRatio) && rRatio >= 2.2 && wRatio <= 1.05) {
                    derivMicroState.verdict = `散户极多 (${rRatio.toFixed(2)}) vs 大户偏空 (${wRatio.toFixed(2)}) · 多空显著劈叉`;
                    derivMicroState.verdictColor = "var(--neon-red)";
                } else if (longBuildCnt >= 5 && Number.isFinite(oi24) && oi24 > 1) {
                    derivMicroState.verdict = "价涨增仓 · 真实多头资金主动进场";
                    derivMicroState.verdictColor = "var(--neon-emerald)";
                } else if (longFlushCnt >= 4) {
                    derivMicroState.verdict = "价跌减仓 · 杠杆多头正在止损出清，等待企稳";
                    derivMicroState.verdictColor = "var(--neon-amber)";
                } else {
                    derivMicroState.verdict = "微观结构震荡换手 · 关注 ΔOI 与现货溢价共振";
                    derivMicroState.verdictColor = "var(--text-muted)";
                }
            }

            derivMicroState.updatedAt = Date.now();
            saveDerivMicroState();
            window.renderChartEtfSummaryAndDeriv();
        } catch (_) {}
        isFetchingMicro = false;
        return derivMicroState;
    };

    function buildDerivFingerprintSvg(bars) {
        if (!Array.isArray(bars) || bars.length < 3) {
            return `<div class="etf-empty-msg" style="padding:14px;">⏳ 正在同步近 12H 价格与币本位 ΔOI 联动指纹...</div>`;
        }
        const W = 680;
        const H = 136;
        const padL = 44;
        const padR = 46;
        const padT = 18;
        const padB = 22;
        const plotW = W - padL - padR;
        const plotH = H - padT - padB;
        const zeroY = padT + plotH * 0.56;

        const maxAbsOi = Math.max(200, ...bars.map(b => Math.abs(b.deltaOiBtc)));
        const prices = bars.map(b => b.close);
        const minP = Math.min(...prices);
        const maxP = Math.max(...prices);
        const pSpan = Math.max(1, maxP - minP);

        const stepX = plotW / bars.length;
        const barW = Math.max(10, Math.min(26, stepX * 0.52));

        const colorMap = {
            SHORT_BUILD: "#ef4444",
            SHORT_COVER: "#0ea5e9",
            LONG_BUILD: "#10b981",
            LONG_FLUSH: "#64748b"
        };

        const barRects = bars.map((b, idx) => {
            const cx = padL + stepX * (idx + 0.5);
            const hRatio = Math.min(1, Math.abs(b.deltaOiBtc) / maxAbsOi);
            const bh = Math.max(3, hRatio * (plotH * 0.44));
            const y = b.deltaOiBtc >= 0 ? (zeroY - bh) : zeroY;
            const fill = colorMap[b.regime] || "#64748b";
            const signTxt = `${b.deltaOiBtc >= 0 ? "+" : ""}${Math.round(b.deltaOiBtc)}`;
            const tipY = b.deltaOiBtc >= 0 ? (y - 3) : (y + bh + 9);
            return `
                <rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${fill}" opacity="0.88">
                    <title>${b.label} · 币本位 ΔOI ${signTxt} BTC · 涨跌 ${b.chgPct >= 0 ? "+" : ""}${b.chgPct.toFixed(2)}% · 收盘 $${Math.round(b.close).toLocaleString()}</title>
                </rect>
                <text x="${cx.toFixed(1)}" y="${tipY.toFixed(1)}" text-anchor="middle" font-size="8.5" fill="${fill}" font-family="monospace">${signTxt}</text>
                <text x="${cx.toFixed(1)}" y="${(H - 6).toFixed(1)}" text-anchor="middle" font-size="9" fill="currentColor" opacity="0.58" font-family="monospace">${b.label}</text>
            `;
        }).join("");

        const linePts = bars.map((b, idx) => {
            const cx = padL + stepX * (idx + 0.5);
            const py = padT + (1 - (b.close - minP) / pSpan) * (plotH * 0.86);
            return `${cx.toFixed(1)},${py.toFixed(1)}`;
        }).join(" ");

        return `
            <svg viewBox="0 0 ${W} ${H}" class="deriv-micro-svg" preserveAspectRatio="xMidYMid meet">
                <line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${W - padR}" y2="${zeroY.toFixed(1)}" stroke="currentColor" stroke-opacity="0.18" stroke-dasharray="3,3" />
                <text x="${padL - 4}" y="${padT + 8}" text-anchor="end" font-size="8.5" fill="currentColor" opacity="0.55" font-family="monospace">+${Math.round(maxAbsOi)}</text>
                <text x="${padL - 4}" y="${zeroY + 3}" text-anchor="end" font-size="8.5" fill="currentColor" opacity="0.55" font-family="monospace">0</text>
                <text x="${W - padR + 4}" y="${padT + 8}" text-anchor="start" font-size="8.5" fill="#f59e0b" font-family="monospace">$${Math.round(maxP).toLocaleString()}</text>
                <text x="${W - padR + 4}" y="${padT + plotH * 0.86 + 3}" text-anchor="start" font-size="8.5" fill="#f59e0b" font-family="monospace">$${Math.round(minP).toLocaleString()}</text>
                ${barRects}
                <polyline fill="none" stroke="#f59e0b" stroke-width="1.8" stroke-linejoin="round" points="${linePts}" />
            </svg>
        `;
    }

    window.renderChartEtfSummaryAndDeriv = function () {
        const strip = document.getElementById("etfSummaryStrip");
        const btcEtf = window.latestBtcEtfFlow;
        const micro = derivMicroState;
        const lp = typeof latestBtcLongPct !== "undefined" && isFinite(latestBtcLongPct) ? latestBtcLongPct : null;
        const fr = typeof latestFundingRate !== "undefined" && isFinite(latestFundingRate)
            ? latestFundingRate * 100
            : (Number.isFinite(micro.fundingPct) ? micro.fundingPct : null);
        const vix = typeof window.liveVixValue !== "undefined" && isFinite(window.liveVixValue)
            ? window.liveVixValue
            : (Number.isFinite(Number(intelState.vixPrice)) ? Number(intelState.vixPrice) : null);

        if (strip) {
            const parts = [];
            if (lp !== null) {
                const c = lp >= 63 ? "var(--neon-red)" : "var(--neon-emerald)";
                parts.push(`<span>多头 <b style="color:${c};">${lp.toFixed(1)}%</b></span>`);
            }
            if (Number.isFinite(micro.oiBtc)) {
                const dPct = Number.isFinite(micro.oi24hDeltaPct) ? ` (${micro.oi24hDeltaPct >= 0 ? "+" : ""}${micro.oi24hDeltaPct.toFixed(1)}%)` : "";
                parts.push(`<span>币本位OI <b>${fmtBtcCoins(micro.oiBtc)}${dPct}</b></span>`);
            }
            if (fr !== null) {
                parts.push(`<span>费率 <b>${fr >= 0 ? "+" : ""}${fr.toFixed(4)}%</b></span>`);
            }
            if (vix !== null) {
                parts.push(`<span>VIX <b>${vix.toFixed(2)}</b></span>`);
            }
            const brentVal = Number.isFinite(Number(intelState.brentPrice)) && Number(intelState.brentPrice) > 0 ? Number(intelState.brentPrice) : null;
            const brentPct = Number.isFinite(Number(intelState.brentChgPct)) ? Number(intelState.brentChgPct) : null;
            if (brentVal !== null) {
                const bCol = (brentVal >= 100 || (brentPct !== null && brentPct >= 6)) ? "var(--neon-red)" : ((brentVal >= 95 || (brentPct !== null && brentPct >= 4)) ? "var(--neon-amber)" : "var(--text-main)");
                const bChg = brentPct !== null ? ` (${brentPct >= 0 ? "+" : ""}${brentPct.toFixed(1)}%)` : "";
                parts.push(`<span>布油 <b style="color:${bCol};">$${brentVal.toFixed(1)}${bChg}</b></span>`);
            }
            if (btcEtf) {
                const c = btcEtf.latestM >= 0 ? "var(--neon-emerald)" : "var(--neon-red)";
                parts.push(`<span>BTC ETF(${btcEtf.date.slice(5)}) <b style="color:${c};">${formatFlowM(btcEtf.latestM)}</b></span>`);
            }
            strip.innerHTML = parts.join(`<span class="etf-sep">|</span>`);
        }

        const derivGrid = document.getElementById("etfDerivGrid");
        if (derivGrid) {
            const cbPrem = typeof window.coinbasePremiumPct === "number" && isFinite(window.coinbasePremiumPct)
                ? `${window.coinbasePremiumPct >= 0 ? "+" : ""}${window.coinbasePremiumPct.toFixed(3)}%` : "--";
            const krw = typeof latestUsdKrw !== "undefined" && isFinite(latestUsdKrw) ? latestUsdKrw.toFixed(2) : "--";
            const jpy = typeof latestUsdJpy !== "undefined" && isFinite(latestUsdJpy) ? latestUsdJpy.toFixed(2) : "--";
            const ws = typeof window.evaluateWeekendSniperSignal === "function" ? window.evaluateWeekendSniperSignal() : null;

            const oiVal = Number.isFinite(micro.oiBtc) ? fmtBtcCoins(micro.oiBtc) : "--";
            const oiSub = Number.isFinite(micro.oi24hDeltaBtc)
                ? `24H ${fmtBtcCoins(micro.oi24hDeltaBtc, true)} (${micro.oi24hDeltaPct >= 0 ? "+" : ""}${micro.oi24hDeltaPct.toFixed(1)}%)`
                : "真实合约张数 · 剔除币价波动";
            const oiCol = Number.isFinite(micro.oi24hDeltaPct) && micro.oi24hDeltaPct > 3 ? "var(--neon-amber)" : "var(--text-main)";

            const hasSplit = Number.isFinite(micro.retailRatio) && Number.isFinite(micro.whaleRatio);
            const splitVal = hasSplit ? `${micro.retailRatio.toFixed(2)} / ${micro.whaleRatio.toFixed(2)}` : (lp !== null ? `${lp.toFixed(1)}%` : "--");
            const splitCol = (hasSplit && micro.retailRatio >= 2.0 && micro.whaleRatio <= 1.05) || (lp !== null && lp >= 63)
                ? "var(--neon-red)" : "var(--neon-emerald)";
            const splitSub = hasSplit
                ? `散户多 ${micro.retailLongPct.toFixed(1)}% vs 大户持仓多 ${micro.whaleLongPct.toFixed(1)}%`
                : (lp !== null && lp >= 63 ? "超过 63% 拥挤警戒线" : "等待散户/大户劈叉数据");

            const hasTaker = Number.isFinite(micro.takerSellPct12h) && Number.isFinite(micro.takerBuyPct12h);
            const takerVal = hasTaker
                ? (micro.takerSellPct12h >= 50 ? `卖 ${micro.takerSellPct12h.toFixed(1)}%` : `买 ${micro.takerBuyPct12h.toFixed(1)}%`)
                : "--";
            const takerCol = hasTaker ? (micro.takerSellPct12h >= 51 ? "var(--neon-red)" : (micro.takerBuyPct12h >= 51 ? "var(--neon-emerald)" : "var(--text-main)")) : "var(--text-muted)";
            const takerSub = hasTaker
                ? `近12H 买 ${micro.takerBuyPct12h.toFixed(1)}% / 卖 ${micro.takerSellPct12h.toFixed(1)}%`
                : "主动吃单买卖失衡度";

            const basisVal = Number.isFinite(micro.basisBps) ? `${micro.basisBps >= 0 ? "+" : ""}${micro.basisBps.toFixed(1)} bps` : "--";
            const basisCol = Number.isFinite(micro.basisBps) ? (micro.basisBps < -1 ? "var(--neon-red)" : (micro.basisBps > 2 ? "var(--neon-emerald)" : "var(--text-main)")) : "var(--text-muted)";
            const basisSub = Number.isFinite(micro.basisBps)
                ? (micro.basisBps < -1 ? "永续贴水 · 无多头追价" : (micro.basisBps > 2 ? "永续升水 · 资金抢筹" : "期现贴近 · 费率 " + (fr !== null ? `${fr >= 0 ? "+" : ""}${fr.toFixed(4)}%` : "--")))
                : "永续标记价 vs 现货指数价";

            derivGrid.innerHTML = `
                <div class="etf-kpi-card">
                    <div class="etf-kpi-label">币本位 OI (BTC 枚数)</div>
                    <div class="etf-kpi-val" style="color:${oiCol};">${oiVal}</div>
                    <div class="etf-kpi-sub">${oiSub}</div>
                </div>
                <div class="etf-kpi-card">
                    <div class="etf-kpi-label">散户账户 vs 大户持仓比</div>
                    <div class="etf-kpi-val" style="color:${splitCol};">${splitVal}</div>
                    <div class="etf-kpi-sub">${splitSub}</div>
                </div>
                <div class="etf-kpi-card">
                    <div class="etf-kpi-label">12H Taker 主动买卖</div>
                    <div class="etf-kpi-val" style="color:${takerCol};">${takerVal}</div>
                    <div class="etf-kpi-sub">${takerSub}</div>
                </div>
                <div class="etf-kpi-card">
                    <div class="etf-kpi-label">永续-现货基差 / 溢价</div>
                    <div class="etf-kpi-val" style="color:${basisCol};">${basisVal}</div>
                    <div class="etf-kpi-sub">北美溢价 ${cbPrem} · ${basisSub.split(" · ")[0]}</div>
                </div>
                <div class="etf-kpi-card">
                    <div class="etf-kpi-label">VIX / 汇率 / 周末4齿轮</div>
                    <div class="etf-kpi-val" style="font-size:15px;">VIX ${vix !== null ? vix.toFixed(2) : "--"} · ${ws ? `${ws.passed}/4` : "--"}</div>
                    <div class="etf-kpi-sub">JPY ${jpy} · KRW ${krw}</div>
                </div>
                <div class="deriv-micro-panel">
                    <div class="deriv-micro-head">
                        <div class="deriv-micro-title">
                            <span>🔬 近 12H 价格 vs 币本位 ΔOI 联动指纹</span>
                            <span class="deriv-micro-verdict" style="color:${micro.verdictColor};">${micro.verdict || "正在同步微观结构..."}</span>
                        </div>
                        <div class="deriv-micro-legend">
                            <span><i style="background:#ef4444;"></i>跌+增仓(空头开空)</span>
                            <span><i style="background:#0ea5e9;"></i>涨+减仓(空头平仓)</span>
                            <span><i style="background:#10b981;"></i>涨+增仓(多头建仓)</span>
                            <span><i style="background:#64748b;"></i>跌+减仓(多头出清)</span>
                            <span><i style="background:#f59e0b;height:2px;"></i>1H 价格</span>
                        </div>
                    </div>
                    ${buildDerivFingerprintSvg(micro.bars)}
                </div>
            `;
        }
    };

    window.refreshChartEtfPanel = async function (force = false) {
        window.renderChartEtfSummaryAndDeriv();
        if (chartEtfActiveTab === "deriv") {
            await window.refreshDerivativesMicrostructure(force);
            return;
        }
        if (chartEtfActiveTab === "capital") {
            if (typeof window.refreshCapitalRadarTab === "function") {
                await window.refreshCapitalRadarTab(force);
            }
            return;
        }
        if (chartEtfActiveTab === "usrank") {
            await window.refreshUsTurnoverRank(force);
            return;
        }
        if (chartEtfActiveTab !== "flow") return;
        const kpiRow = document.getElementById("etfKpiRow");
        const chartWrap = document.getElementById("etfComboChartWrap");
        const issuerGrid = document.getElementById("etfIssuerGrid");
        if (kpiRow && (!etfDataCache[chartEtfAsset] || force)) {
            kpiRow.innerHTML = `<div class="etf-loading-msg">⏳ 正在通过 Cloudflare Worker 同步 Farside Investors ${chartEtfAsset.toUpperCase()} 现货 ETF 资金流...</div>`;
        }

        const payload = await fetchEtfFlowData(chartEtfAsset, force);
        if (!payload || !payload.ok) {
            if (kpiRow) {
                const needDeploy = payload?.error === "NEED_WORKER_UPDATE";
                const titleText = needDeploy
                    ? "⚡ 尚未在你的 Cloudflare Worker 中部署 <code>/etf</code> 抓取路由"
                    : "⚠️ 现货 ETF 数据拉取受阻（Farside 上游拦截或中继未更新）";
                const detailLine = payload?.detail
                    ? `<div style="font-size:11px; color:var(--neon-amber); margin-top:4px; font-family:monospace;">诊断：${payload.detail}${payload.relayBase ? " · 当前中继: " + payload.relayBase : ""}</div>`
                    : "";
                kpiRow.innerHTML = `
                    <div class="etf-setup-box">
                        <div>
                            <b>${titleText}</b>
                            <div style="font-size:11.5px; color:var(--text-muted); margin-top:3px;">
                                点右侧复制新版 Worker 代码（已内置 Jina Reader 防 403 兜底）覆盖部署后点击刷新即可。
                            </div>
                            ${detailLine}
                        </div>
                        <div style="display:flex; gap:6px; flex-shrink:0;">
                            <button type="button" class="btn-sm active" onclick="copyCloudflareWorkerCode()">📋 复制新版 Worker 代码</button>
                            <button type="button" class="btn-sm" onclick="toggleRelayDrawer(true)">🌐 检查中继</button>
                        </div>
                    </div>
                `;
            }
            if (chartWrap) chartWrap.innerHTML = "";
            if (issuerGrid) issuerGrid.innerHTML = "";
            return;
        }

        const m = computeEtfMetrics(payload);
        if (!m) return;
        if (chartEtfAsset === "btc") {
            syncLatestBtcEtfToGlobal(payload);
            window.renderChartEtfSummaryAndDeriv();
        }

        const colOf = (v) => v >= 0 ? "var(--neon-emerald)" : "var(--neon-red)";
        const streakTxt = m.streak >= 2
            ? `连续净${m.streakDir > 0 ? "流入" : "流出"} ${m.streak} 天`
            : (m.latest.total >= 0 ? "当日转为净流入" : "当日转为净流出");

        if (kpiRow) {
            kpiRow.innerHTML = `
                <div class="etf-kpi-card">
                    <div class="etf-kpi-label">最新交易日 (${m.latest.date})</div>
                    <div class="etf-kpi-val" style="color:${colOf(m.latest.total)};">${formatFlowM(m.latest.total)}</div>
                    <div class="etf-kpi-sub">${streakTxt}</div>
                </div>
                <div class="etf-kpi-card">
                    <div class="etf-kpi-label">近 5 交易日净流入</div>
                    <div class="etf-kpi-val" style="color:${colOf(m.sum5)};">${formatFlowM(m.sum5)}</div>
                    <div class="etf-kpi-sub">短期机构动向</div>
                </div>
                <div class="etf-kpi-card">
                    <div class="etf-kpi-label">近 10 交易日净流入</div>
                    <div class="etf-kpi-val" style="color:${colOf(m.sum10)};">${formatFlowM(m.sum10)}</div>
                    <div class="etf-kpi-sub">两周资金净额</div>
                </div>
                <div class="etf-kpi-card">
                    <div class="etf-kpi-label">近 30 交易日净流入</div>
                    <div class="etf-kpi-val" style="color:${colOf(m.sum30)};">${formatFlowM(m.sum30)}</div>
                    <div class="etf-kpi-sub">月度趋势</div>
                </div>
                <div class="etf-kpi-card">
                    <div class="etf-kpi-label">历史累计总净流入</div>
                    <div class="etf-kpi-val" style="color:${colOf(m.totalCum)};">${formatFlowM(m.totalCum)}</div>
                    <div class="etf-kpi-sub">共 ${m.totalDays} 个已结算交易日</div>
                </div>
            `;
        }

        renderEtfComboSvg(m.enriched, chartEtfAsset);
        renderEtfIssuerStrip(payload, m);

        // 异步补全发行商美股实时报价
        fetchEtfIssuerQuotes(payload.issuers).then(() => {
            if (isChartEtfPanelOpen && chartEtfActiveTab === "flow") {
                renderEtfIssuerStrip(payload, m);
            }
        });
    };

    window.toggleChartEtfPanel = function (forceState) {
        const panel = document.getElementById("chartEtfPanel");
        const card = document.getElementById("tvChartCard");
        const btn = document.getElementById("btnChartEtfDock");
        if (!panel) return;
        isChartEtfPanelOpen = typeof forceState === "boolean" ? forceState : !isChartEtfPanelOpen;
        panel.style.display = isChartEtfPanelOpen ? "flex" : "none";
        if (card) card.classList.toggle("etf-panel-open", isChartEtfPanelOpen);
        if (btn) btn.classList.toggle("active", isChartEtfPanelOpen);
        if (isChartEtfPanelOpen) {
            window.refreshChartEtfPanel(false);
        }
        requestAnimationFrame(() => {
            window.dispatchEvent(new Event("resize"));
            if (typeof resizeAndRenderDrawOverlay === "function") resizeAndRenderDrawOverlay();
        });
    };

    window.switchChartEtfTab = function (tab) {
        chartEtfActiveTab = (tab === "deriv" || tab === "usrank" || tab === "capital") ? tab : "flow";
        const fEl = document.getElementById("etfTabFlow");
        const dEl = document.getElementById("etfTabDeriv");
        const cEl = document.getElementById("etfTabCapital");
        const uEl = document.getElementById("etfTabUsRank");
        const bf = document.getElementById("btnEtfTabFlow");
        const bd = document.getElementById("btnEtfTabDeriv");
        const bc = document.getElementById("btnEtfTabCapital");
        const bu = document.getElementById("btnEtfTabUsRank");
        if (fEl) fEl.style.display = chartEtfActiveTab === "flow" ? "flex" : "none";
        if (dEl) dEl.style.display = chartEtfActiveTab === "deriv" ? "flex" : "none";
        if (cEl) cEl.style.display = chartEtfActiveTab === "capital" ? "flex" : "none";
        if (uEl) uEl.style.display = chartEtfActiveTab === "usrank" ? "flex" : "none";
        if (bf) bf.classList.toggle("active", chartEtfActiveTab === "flow");
        if (bd) bd.classList.toggle("active", chartEtfActiveTab === "deriv");
        if (bc) bc.classList.toggle("active", chartEtfActiveTab === "capital");
        if (bu) bu.classList.toggle("active", chartEtfActiveTab === "usrank");
        window.refreshChartEtfPanel(false);
    };

    window.setEtfAsset = function (asset) {
        chartEtfAsset = ["btc", "eth", "sol"].includes(asset) ? asset : "btc";
        document.querySelectorAll(".etf-asset-btn").forEach(b => {
            b.classList.toggle("active", b.dataset.etfAsset === chartEtfAsset);
        });
        window.refreshChartEtfPanel(false);
    };

    window.setEtfWindow = function (days) {
        chartEtfWindow = [30, 60, 120].includes(Number(days)) ? Number(days) : 60;
        document.querySelectorAll(".etf-win-btn").forEach(b => {
            b.classList.toggle("active", Number(b.dataset.etfWin) === chartEtfWindow);
        });
        window.refreshChartEtfPanel(false);
    };

    // ==================== 🇺🇸 美股实时成交额排行榜 ====================
    let usRankMarket = "all"; // 'all' | 'nasdaq' | 'nyse' | 'amex'
    let usRankFid = "f6";     // 'f6' 成交额 | 'f3' 涨跌幅 | 'f5' 成交量 | 'f20' 市值
    const usRankCache = {};
    const US_RANK_CACHE_TTL_MS = 45 * 1000;
    const US_RANK_FS_MAP = {
        all: "m:105,m:106,m:107",
        nasdaq: "m:105",
        nyse: "m:106",
        amex: "m:107"
    };
    const US_RANK_MKT_LABELS = {
        all: "全部美股",
        nasdaq: "纳斯达克",
        nyse: "纽交所",
        amex: "美交所"
    };
    const US_RANK_FOCUS_SET = new Set([
        "NVDA", "QQQ", "SOXL", "SOXX", "SMH", "EWY", "KORU",
        "AMD", "MU", "AVGO", "INTC", "TSM", "SPY", "MSTR", "COIN", "IBIT"
    ]);

    function formatCnUnit(val) {
        const n = Number(val);
        if (!Number.isFinite(n) || n === 0) return "--";
        const abs = Math.abs(n);
        const sign = n < 0 ? "-" : "";
        if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}万亿`;
        if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)}亿`;
        if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(2)}万`;
        return `${sign}${abs.toFixed(0)}`;
    }

    function escapeUsRankHtml(str) {
        return String(str == null ? "" : str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function buildUsRankQuery(market, fid, pz) {
        const fs = US_RANK_FS_MAP[market] || US_RANK_FS_MAP.all;
        const params = new URLSearchParams({
            pn: "1",
            pz: String(pz || 30),
            po: "1",
            np: "1",
            fltt: "2",
            invt: "2",
            fid: fid || "f6",
            fs,
            fields: "f12,f14,f2,f3,f5,f6,f20,f13"
        });
        return params;
    }

    function fetchUsRankJsonp(market, fid, pz = 30) {
        return new Promise((resolve, reject) => {
            const cbName = "__emUsRankCb_" + Date.now() + "_" + Math.floor(Math.random() * 100000);
            const params = buildUsRankQuery(market, fid, pz);
            params.set("cb", cbName);
            const endpoint = new URL("/api/qt/clist/get", "https://push2.eastmoney.com");
            endpoint.search = params.toString();

            const el = document.createElement("script");
            let settled = false;
            const cleanup = () => {
                try { delete window[cbName]; } catch (_) { window[cbName] = undefined; }
                if (el.parentNode) el.parentNode.removeChild(el);
            };
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(new Error("请求超时"));
            }, 9000);

            window[cbName] = (payload) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                cleanup();
                const diff = payload && payload.data && Array.isArray(payload.data.diff) ? payload.data.diff : null;
                if (diff && diff.length > 0) {
                    resolve({ ok: true, rows: diff, source: "东方财富直连 (JSONP)" });
                } else {
                    reject(new Error("返回空数据"));
                }
            };

            el.onerror = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                cleanup();
                reject(new Error("直连加载失败"));
            };

            el.async = true;
            el.src = endpoint.toString();
            document.head.appendChild(el);
        });
    }

    async function fetchUsTurnoverRank(market, fid, force = false) {
        const key = `${market}_${fid}`;
        const cached = usRankCache[key];
        if (!force && cached && (Date.now() - cached.ts) < US_RANK_CACHE_TTL_MS) {
            return { ok: true, rows: cached.rows, source: cached.source, ts: cached.ts };
        }

        try {
            const jsonpRes = await fetchUsRankJsonp(market, fid, 30);
            const ts = Date.now();
            usRankCache[key] = { rows: jsonpRes.rows, source: jsonpRes.source, ts };
            return { ok: true, rows: jsonpRes.rows, source: jsonpRes.source, ts };
        } catch (jsonpErr) {
            try {
                const relayBase = (typeof getRelayBaseUrl === "function"
                    ? getRelayBaseUrl()
                    : (localStorage.getItem("quant_custom_relay") || "https://quant-relay.zhefeng0513.workers.dev")
                ).replace(/\/+$/, "");
                const workerUrl = `${relayBase}/us-rank?market=${encodeURIComponent(market)}&fid=${encodeURIComponent(fid)}&pz=30${force ? "&force=1" : ""}`;
                const res = await fetch(workerUrl, { cache: "no-store" });
                if (!res.ok) throw new Error(`Worker HTTP ${res.status}`);
                const data = await res.json();
                if (data && data.ok && Array.isArray(data.rows) && data.rows.length > 0) {
                    const ts = Date.now();
                    const source = "Cloudflare Worker /us-rank";
                    usRankCache[key] = { rows: data.rows, source, ts };
                    return { ok: true, rows: data.rows, source, ts };
                }
                throw new Error(data?.error || "Worker 返回空列表");
            } catch (workerErr) {
                return {
                    ok: false,
                    error: `${jsonpErr?.message || jsonpErr} / ${workerErr?.message || workerErr}`
                };
            }
        }
    }

    window.refreshUsTurnoverRank = async function (force = false) {
        const wrap = document.getElementById("usRankTableWrap");
        const key = `${usRankMarket}_${usRankFid}`;
        if (wrap && (!usRankCache[key] || force)) {
            const mktLabel = US_RANK_MKT_LABELS[usRankMarket] || "全部美股";
            wrap.innerHTML = `<div class="etf-loading-msg">⏳ 正在同步 ${mktLabel} 实时成交额排行榜...</div>`;
        }
        const res = await fetchUsTurnoverRank(usRankMarket, usRankFid, force);
        if (!res || !res.ok) {
            if (wrap) {
                wrap.innerHTML = `
                    <div class="etf-empty-msg">
                        ⚠️ 美股成交额榜暂时拉取失败（${escapeUsRankHtml(res?.error || "网络异常")}）
                        <button type="button" class="etf-pill-btn" style="margin-left:8px;" onclick="refreshUsTurnoverRank(true)">重试</button>
                    </div>
                `;
            }
            return;
        }
        renderUsTurnoverRank(res.rows, res);
    };

    function renderUsTurnoverRank(rows, meta) {
        const wrap = document.getElementById("usRankTableWrap");
        const hint = document.getElementById("usRankSourceHint");
        if (!wrap) return;

        if (hint && meta) {
            const dt = new Date(meta.ts || Date.now());
            const hh = String(dt.getHours()).padStart(2, "0");
            const mm = String(dt.getMinutes()).padStart(2, "0");
            const ss = String(dt.getSeconds()).padStart(2, "0");
            const mktLabel = US_RANK_MKT_LABELS[usRankMarket] || "全部美股";
            hint.textContent = `${mktLabel} Top ${rows.length} · ${meta.source} · 更新于 ${hh}:${mm}:${ss} · 点击任意行直达美股 K 线`;
        }

        const sortArrow = (fid) => (usRankFid === fid ? " ↓" : "");
        const sortCls = (fid) => (usRankFid === fid ? "is-sorted" : "");

        const bodyHtml = rows.map((r, idx) => {
            const rawTicker = String(r.f12 || "").trim().toUpperCase();
            const safeTicker = rawTicker.replace(/[^A-Z0-9._-]/g, "");
            const name = escapeUsRankHtml(r.f14 || rawTicker || "--");
            const priceNum = Number(r.f2);
            const chgNum = Number(r.f3);
            const isFocus = US_RANK_FOCUS_SET.has(safeTicker);
            const mktTag = r.f13 === 105 ? "NSDQ" : (r.f13 === 106 ? "NYSE" : (r.f13 === 107 ? "AMEX" : ""));

            const priceStr = Number.isFinite(priceNum) && r.f2 !== "-" ? `$${priceNum.toFixed(2)}` : "--";
            let chgStr = "--";
            let chgColor = "var(--text-muted)";
            if (Number.isFinite(chgNum) && r.f3 !== "-") {
                chgStr = `${chgNum > 0 ? "+" : ""}${chgNum.toFixed(2)}%`;
                chgColor = chgNum > 0 ? "var(--neon-green)" : (chgNum < 0 ? "var(--neon-red)" : "var(--text-muted)");
            }

            const volStr = (r.f5 != null && r.f5 !== "-") ? formatCnUnit(r.f5) : "--";
            const amtStr = (r.f6 != null && r.f6 !== "-") ? `$${formatCnUnit(r.f6)}` : "--";
            const mcapStr = (r.f20 != null && r.f20 !== "-") ? `$${formatCnUnit(r.f20)}` : "--";

            return `
                <tr class="us-rank-row${isFocus ? " is-focus" : ""}" onclick="if(typeof jumpToUsEtfChart==='function') jumpToUsEtfChart('${safeTicker}')" title="点击切换主图至美股 ${safeTicker}">
                    <td class="col-rank">${idx + 1}</td>
                    <td class="col-ticker">
                        <span class="us-rank-code">${escapeUsRankHtml(safeTicker)}</span>
                        ${isFocus ? '<span class="us-rank-badge">★</span>' : (mktTag ? `<span class="us-rank-mkt">${mktTag}</span>` : "")}
                    </td>
                    <td class="col-name">${name}</td>
                    <td class="col-num">${priceStr}</td>
                    <td class="col-num" style="color:${chgColor}; font-weight:700;">${chgStr}</td>
                    <td class="col-num">${volStr}</td>
                    <td class="col-num us-rank-turnover">${amtStr}</td>
                    <td class="col-num col-mcap">${mcapStr}</td>
                </tr>
            `;
        }).join("");

        wrap.innerHTML = `
            <table class="us-rank-table">
                <thead>
                    <tr>
                        <th class="col-rank">#</th>
                        <th class="col-ticker">代码</th>
                        <th class="col-name">名称</th>
                        <th class="col-num">现价</th>
                        <th class="col-num sortable ${sortCls("f3")}" onclick="setUsRankSort('f3')">涨跌幅${sortArrow("f3")}</th>
                        <th class="col-num sortable ${sortCls("f5")}" onclick="setUsRankSort('f5')">成交量${sortArrow("f5")}</th>
                        <th class="col-num sortable ${sortCls("f6")}" onclick="setUsRankSort('f6')">成交额${sortArrow("f6")}</th>
                        <th class="col-num col-mcap sortable ${sortCls("f20")}" onclick="setUsRankSort('f20')">市值${sortArrow("f20")}</th>
                    </tr>
                </thead>
                <tbody>${bodyHtml}</tbody>
            </table>
        `;
    }

    window.setUsRankMarket = function (market) {
        usRankMarket = ["all", "nasdaq", "nyse", "amex"].includes(market) ? market : "all";
        document.querySelectorAll(".us-rank-mkt-btn").forEach(b => {
            b.classList.toggle("active", b.dataset.usMkt === usRankMarket);
        });
        window.refreshUsTurnoverRank(false);
    };

    window.setUsRankSort = function (fid) {
        usRankFid = ["f6", "f3", "f5", "f20"].includes(fid) ? fid : "f6";
        document.querySelectorAll(".us-rank-sort-btn").forEach(b => {
            b.classList.toggle("active", b.dataset.usFid === usRankFid);
        });
        window.refreshUsTurnoverRank(false);
    };

    window.getUsRankSnapshot = function () {
        return usRankCache["all_f6"] || null;
    };

    window.ensureUsRankSnapshot = async function (force = false) {
        return await fetchUsTurnoverRank("all", "f6", force);
    };

    window.fetchEtfFlowData = fetchEtfFlowData;

    window.initChartEtfPanel = function () {
        // 静默预拉一次 BTC ETF 缓存与衍生品微观结构供顶部汇总条、简报与周末 4 齿轮过滤器使用
        fetchEtfFlowData("btc", false).then(() => {
            window.renderChartEtfSummaryAndDeriv();
        });
        window.refreshDerivativesMicrostructure(false);
    };
})();
