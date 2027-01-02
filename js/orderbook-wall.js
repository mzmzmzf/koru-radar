// 🧱 多所实时聚合大单墙 & K线水平支撑/阻力挂单线 (Orderbook Wall)
// 纯前端零后端 · 复用终端 smartFetchJson 聚合现货与永续深度 · 实时追踪挂单存活时长与增减幅度

(function () {
    const OKX_SWAP_CTVAL = { BTC: 0.01, ETH: 0.1, ZEC: 0.1 };
    const DEFAULT_CFG = {
        BTC: { step: { low: 50, mid: 100, high: 250 }, threshold: 2000000, presets: [500000, 1000000, 2000000, 5000000, 10000000] },
        ETH: { step: { low: 2, mid: 5, high: 10 }, threshold: 500000, presets: [200000, 500000, 1000000, 2000000, 5000000] },
        ZEC: { step: { low: 0.5, mid: 1, high: 2 }, threshold: 100000, presets: [50000, 100000, 250000, 500000, 1000000] }
    };

    const DRAW_LINES_KEY = "quant_ob_wall_draw_lines_v1";
    let savedDrawLines = true;
    try {
        const rawDraw = localStorage.getItem(DRAW_LINES_KEY);
        if (rawDraw === "0") savedDrawLines = false;
    } catch (_) {}

    const state = {
        isOpen: false,
        asset: "BTC",          // 'BTC' | 'ETH' | 'ZEC'
        mode: "spot",          // 'both' | 'spot' | 'perp'
        exchanges: { bn: true, cb: true, okx: true },
        precision: "mid",      // 'low' | 'mid' | 'high'
        thresholdUsd: 2000000,
        drawLines: savedDrawLines,
        isLoading: false,
        lastUpdated: 0,
        midPrice: 0,
        bidTotalUsd: 0,
        askTotalUsd: 0,
        askWalls: [],
        bidWalls: [],
        activeSources: []
    };

    const wallTracker = new Map();
    let pollTimer = null;
    let activePriceLines = [];
    let attachedSeriesRef = null;
    let panelBuilt = false;

    function buildEndpoint(host, path, paramsObj) {
        const u = new URL(path, "https://" + host);
        if (paramsObj) u.search = new URLSearchParams(paramsObj).toString();
        return u.toString();
    }

    async function fetchBookJson(targetUrl) {
        if (typeof smartFetchJson === "function") {
            try {
                const res = await smartFetchJson(targetUrl, { timeoutMs: 6500 });
                if (res && res.data !== undefined && res.data !== null) return res.data;
            } catch (_) {}
        }
        try {
            const res = await fetch(targetUrl);
            if (res.ok) return await res.json();
        } catch (_) {}
        return null;
    }

    function detectChartBaseAsset() {
        try {
            const id = typeof activeWatchlistId === "string" ? activeWatchlistId.toUpperCase() : "";
            if (id.includes("ETH")) return "ETH";
            if (id.includes("ZEC")) return "ZEC";
            if (id.includes("BTC")) return "BTC";
        } catch (_) {}
        return null;
    }

    function fmtUsdShort(val) {
        const n = Number(val);
        if (!Number.isFinite(n) || n <= 0) return "--";
        if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
        if (n >= 1e6) return `$${(n / 1e6).toFixed(n >= 1e7 ? 1 : 2)}M`;
        if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
        return `$${n.toFixed(0)}`;
    }

    function fmtWallPrice(p, asset) {
        const n = Number(p);
        if (!Number.isFinite(n)) return "--";
        if (asset === "BTC") return Math.round(n).toLocaleString("en-US");
        if (asset === "ETH") return n.toFixed(0);
        return n.toFixed(1);
    }

    function fmtAge(ms) {
        const sec = Math.max(0, Math.floor(ms / 1000));
        if (sec < 60) return sec < 15 ? "新挂" : `${sec}s`;
        const min = Math.floor(sec / 60);
        if (min < 60) return `${min}m`;
        const hr = Math.floor(min / 60);
        return `${hr}h${min % 60}m`;
    }

    function getStepSize() {
        const cfg = DEFAULT_CFG[state.asset] || DEFAULT_CFG.BTC;
        return cfg.step[state.precision] || cfg.step.mid;
    }

    function clearChartWallLines() {
        if (attachedSeriesRef && activePriceLines.length > 0) {
            activePriceLines.forEach(line => {
                try { attachedSeriesRef.removePriceLine(line); } catch (_) {}
            });
        }
        activePriceLines = [];
    }

    function syncChartWallLines() {
        clearChartWallLines();
        if (window.isCleanChartView) return;
        if (!state.drawLines) return;
        if (typeof lwCandleSeries === "undefined" || !lwCandleSeries) return;

        const chartAsset = detectChartBaseAsset();
        if (!chartAsset || !DEFAULT_CFG[chartAsset]) return;
        if (chartAsset !== state.asset) {
            if (state.isOpen || state.askWalls.length > 0 || state.bidWalls.length > 0) {
                state.asset = chartAsset;
                state.thresholdUsd = DEFAULT_CFG[chartAsset].threshold;
                state.askWalls = [];
                state.bidWalls = [];
                if (!state.isLoading) fetchOrderbookWalls();
            }
            return;
        }

        attachedSeriesRef = lwCandleSeries;
        const prefix = state.mode === "spot" ? "现" : (state.mode === "perp" ? "合" : "聚");
        const megaLine = state.thresholdUsd * 3;

        const addLine = (w, side) => {
            const isBid = side === "bid";
            const isMega = w.usd >= megaLine;
            const deltaTag = w.deltaPct !== null && Math.abs(w.deltaPct) >= 10
                ? (w.deltaPct > 0 ? " ↑" : " ↓")
                : "";
            const distTag = Number.isFinite(w.distPct)
                ? ` (${w.distPct >= 0 ? "+" : ""}${w.distPct.toFixed(2)}%)`
                : "";
            const ageStr = w.ageMs >= 60000 ? ` · ${fmtAge(w.ageMs)}` : "";
            const title = `${prefix}${isBid ? "买" : "卖"} ${fmtUsdShort(w.usd)}${distTag}${ageStr}${deltaTag}`;
            try {
                const pl = lwCandleSeries.createPriceLine({
                    price: w.price,
                    color: isBid ? "#06b6d4" : "#f43f5e",
                    lineWidth: isMega ? 2 : 1,
                    lineStyle: isMega ? 0 : 2,
                    axisLabelVisible: true,
                    title
                });
                activePriceLines.push(pl);
            } catch (_) {}
        };

        state.askWalls.slice(0, 5).forEach(w => addLine(w, "ask"));
        state.bidWalls.slice(0, 5).forEach(w => addLine(w, "bid"));
    }

    async function fetchOrderbookWalls() {
        if (state.isLoading) return;
        state.isLoading = true;
        const asset = state.asset;
        const wantSpot = state.mode === "spot" || state.mode === "both";
        const wantPerp = state.mode === "perp" || state.mode === "both";
        const jobs = [];

        if (state.exchanges.bn && wantSpot) {
            const primaryUrl = buildEndpoint("data-api.binance.vision", "/api/v3/depth", { symbol: `${asset}USDT`, limit: "1000" });
            const fallbackUrl = buildEndpoint("api.binance.com", "/api/v3/depth", { symbol: `${asset}USDT`, limit: "1000" });
            jobs.push((async () => {
                let d = await fetchBookJson(primaryUrl);
                if (!d || (!Array.isArray(d.bids) && !Array.isArray(d.asks))) {
                    d = await fetchBookJson(fallbackUrl);
                }
                return { tag: "BN现货", kind: "spot", bids: d?.bids || [], asks: d?.asks || [], mult: 1 };
            })());
        }
        if (state.exchanges.bn && wantPerp) {
            const url = buildEndpoint("fapi.binance.com", "/fapi/v1/depth", { symbol: `${asset}USDT`, limit: "1000" });
            jobs.push(fetchBookJson(url).then(d => ({
                tag: "BN合约", kind: "perp", bids: d?.bids || [], asks: d?.asks || [], mult: 1
            })));
        }
        if (state.exchanges.cb && wantSpot) {
            const url = buildEndpoint("api.exchange.coinbase.com", `/products/${asset}-USD/book`, { level: "2" });
            jobs.push(fetchBookJson(url).then(d => ({
                tag: "CB现货", kind: "spot", bids: d?.bids || [], asks: d?.asks || [], mult: 1
            })));
        }
        if (state.exchanges.okx && wantSpot) {
            const url = buildEndpoint("www.okx.com", "/api/v5/market/books", { instId: `${asset}-USDT`, sz: "400" });
            jobs.push(fetchBookJson(url).then(d => ({
                tag: "OKX现货", kind: "spot", bids: d?.data?.[0]?.bids || [], asks: d?.data?.[0]?.asks || [], mult: 1
            })));
        }
        if (state.exchanges.okx && wantPerp) {
            const ctVal = OKX_SWAP_CTVAL[asset] || 0.01;
            const url = buildEndpoint("www.okx.com", "/api/v5/market/books", { instId: `${asset}-USDT-SWAP`, sz: "400" });
            jobs.push(fetchBookJson(url).then(d => ({
                tag: "OKX合约", kind: "perp", bids: d?.data?.[0]?.bids || [], asks: d?.data?.[0]?.asks || [], mult: ctVal
            })));
        }

        const results = await Promise.allSettled(jobs);
        const books = results
            .filter(r => r.status === "fulfilled" && r.value && (r.value.bids.length > 0 || r.value.asks.length > 0))
            .map(r => r.value);

        let bestBid = 0;
        let bestAsk = Infinity;
        books.forEach(bk => {
            const b0 = Number(bk.bids?.[0]?.[0]);
            const a0 = Number(bk.asks?.[0]?.[0]);
            if (Number.isFinite(b0) && b0 > bestBid) bestBid = b0;
            if (Number.isFinite(a0) && a0 > 0 && a0 < bestAsk) bestAsk = a0;
        });
        const mid = (bestBid > 0 && Number.isFinite(bestAsk)) ? (bestBid + bestAsk) / 2 : (bestBid || (Number.isFinite(bestAsk) ? bestAsk : 0));

        if (mid > 0) {
            const step = getStepSize();
            const minP = mid * 0.84;
            const maxP = mid * 1.16;
            const bidBuckets = new Map();
            const askBuckets = new Map();
            let bidTotalUsd = 0;
            let askTotalUsd = 0;

            books.forEach(bk => {
                bk.bids.forEach(lvl => {
                    const p = Number(lvl[0]);
                    const q = Number(lvl[1]) * bk.mult;
                    if (!Number.isFinite(p) || !Number.isFinite(q) || p < minP || p > mid * 1.005 || q <= 0) return;
                    const usd = p * q;
                    bidTotalUsd += usd;
                    const bp = Math.floor(p / step) * step;
                    const cur = bidBuckets.get(bp) || { price: bp, usd: 0, spotUsd: 0, perpUsd: 0 };
                    cur.usd += usd;
                    if (bk.kind === "spot") cur.spotUsd += usd; else cur.perpUsd += usd;
                    bidBuckets.set(bp, cur);
                });
                bk.asks.forEach(lvl => {
                    const p = Number(lvl[0]);
                    const q = Number(lvl[1]) * bk.mult;
                    if (!Number.isFinite(p) || !Number.isFinite(q) || p > maxP || p < mid * 0.995 || q <= 0) return;
                    const usd = p * q;
                    askTotalUsd += usd;
                    const bp = Math.ceil(p / step) * step;
                    const cur = askBuckets.get(bp) || { price: bp, usd: 0, spotUsd: 0, perpUsd: 0 };
                    cur.usd += usd;
                    if (bk.kind === "spot") cur.spotUsd += usd; else cur.perpUsd += usd;
                    askBuckets.set(bp, cur);
                });
            });

            const now = Date.now();
            const enrichWalls = (bucketMap, side) => {
                const arr = [];
                bucketMap.forEach(item => {
                    if (item.usd < state.thresholdUsd) return;
                    const trackKey = `${asset}_${state.mode}_${step}_${side}_${item.price}`;
                    let rec = wallTracker.get(trackKey);
                    if (!rec || (now - rec.lastSeenTs) > 90000) {
                        rec = { firstSeenTs: now, initialUsd: item.usd, lastUsd: item.usd, lastSeenTs: now };
                        wallTracker.set(trackKey, rec);
                    } else {
                        rec.lastUsd = item.usd;
                        rec.lastSeenTs = now;
                    }
                    const ageMs = now - rec.firstSeenTs;
                    const deltaPct = rec.initialUsd > 0 && ageMs >= 15000
                        ? ((item.usd - rec.initialUsd) / rec.initialUsd) * 100
                        : null;
                    const distPct = ((item.price - mid) / mid) * 100;
                    const kindTag = item.spotUsd >= item.perpUsd ? "现" : "合";
                    arr.push({
                        price: item.price,
                        usd: item.usd,
                        distPct,
                        ageMs,
                        deltaPct,
                        kindTag
                    });
                });
                arr.sort((a, b) => b.usd - a.usd);
                return arr.slice(0, 10);
            };

            state.midPrice = mid;
            state.bidTotalUsd = bidTotalUsd;
            state.askTotalUsd = askTotalUsd;
            state.askWalls = enrichWalls(askBuckets, "ask");
            state.bidWalls = enrichWalls(bidBuckets, "bid");
            state.activeSources = books.map(b => b.tag);
            state.lastUpdated = now;
        }

        state.isLoading = false;
        renderOrderbookWallPanel();
        syncChartWallLines();
    }

    function renderWallRows(walls, side) {
        if (!walls.length) {
            return `<div class="ob-wall-empty">当前门槛 (${fmtUsdShort(state.thresholdUsd)}) 以上暂无${side === "ask" ? "卖" : "买"}单墙</div>`;
        }
        const maxUsd = Math.max(...walls.map(w => w.usd), 1);
        const megaLine = state.thresholdUsd * 3;
        return walls.map(w => {
            const pctW = Math.min(100, Math.round((w.usd / maxUsd) * 100));
            const isMega = w.usd >= megaLine;
            const deltaHtml = w.deltaPct !== null && Math.abs(w.deltaPct) >= 5
                ? `<span class="ob-wall-delta ${w.deltaPct > 0 ? "is-up" : "is-dn"}">${w.deltaPct > 0 ? "↑+" : "↓"}${Math.round(w.deltaPct)}%</span>`
                : `<span class="ob-wall-age">${fmtAge(w.ageMs)}</span>`;
            const distStr = `${w.distPct >= 0 ? "+" : ""}${w.distPct.toFixed(2)}%`;
            return `
                <div class="ob-wall-row ${side === "ask" ? "is-ask" : "is-bid"}${isMega ? " is-mega" : ""}" onclick="focusOrderbookWallPrice(${w.price}, '${side}', '${fmtUsdShort(w.usd)}')" title="点击定位并复制该挂单价位">
                    <div class="ob-wall-bar" style="width:${pctW}%;"></div>
                    <span class="ob-wall-tag ${w.kindTag === "现" ? "is-spot" : "is-perp"}">${w.kindTag}</span>
                    <span class="ob-wall-price">${fmtWallPrice(w.price, state.asset)}</span>
                    <span class="ob-wall-dist">${distStr}</span>
                    <span class="ob-wall-usd">${fmtUsdShort(w.usd)}</span>
                    <span class="ob-wall-meta">${deltaHtml}</span>
                </div>
            `;
        }).join("");
    }

    function renderOrderbookWallPanel() {
        const body = document.getElementById("obWallBody");
        if (!body) return;

        const tot = state.bidTotalUsd + state.askTotalUsd;
        const bidPct = tot > 0 ? (state.bidTotalUsd / tot) * 100 : 50;
        const imbPct = tot > 0 ? ((state.bidTotalUsd - state.askTotalUsd) / tot) * 100 : 0;
        const imbCls = imbPct >= 5 ? "is-bid" : (imbPct <= -5 ? "is-ask" : "");

        const cfg = DEFAULT_CFG[state.asset] || DEFAULT_CFG.BTC;
        const step = getStepSize();
        const tsStr = state.lastUpdated
            ? new Date(state.lastUpdated).toTimeString().slice(0, 8)
            : "--:--:--";
        const nearestAsk = state.askWalls.length
            ? state.askWalls.reduce((best, cur) => (cur.price < best.price ? cur : best), state.askWalls[0])
            : null;
        const nearestBid = state.bidWalls.length
            ? state.bidWalls.reduce((best, cur) => (cur.price > best.price ? cur : best), state.bidWalls[0])
            : null;
        const nearestBarHtml = (nearestAsk || nearestBid)
            ? `<div style="display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:6px; margin-bottom:8px; font-size:10.5px; font-family:monospace;">
                <button type="button" ${nearestAsk ? `onclick="focusOrderbookWallPrice(${nearestAsk.price}, 'ask', '${fmtUsdShort(nearestAsk.usd)}')"` : "disabled"} style="text-align:left; padding:5px 7px; border-radius:6px; border:1px solid rgba(244,63,94,0.32); background:rgba(244,63,94,0.08); color:var(--text-main); cursor:pointer;">
                    <div style="font-size:9.5px; color:#fb7185;">🔴 最近卖墙</div>
                    <div><b>${nearestAsk ? fmtWallPrice(nearestAsk.price, state.asset) : '--'}</b> ${nearestAsk ? `(+${nearestAsk.distPct.toFixed(2)}%)` : ''}</div>
                </button>
                <button type="button" ${nearestBid ? `onclick="focusOrderbookWallPrice(${nearestBid.price}, 'bid', '${fmtUsdShort(nearestBid.usd)}')"` : "disabled"} style="text-align:left; padding:5px 7px; border-radius:6px; border:1px solid rgba(6,182,212,0.32); background:rgba(6,182,212,0.08); color:var(--text-main); cursor:pointer;">
                    <div style="font-size:9.5px; color:#22d3ee;">🟢 最近买墙</div>
                    <div><b>${nearestBid ? fmtWallPrice(nearestBid.price, state.asset) : '--'}</b> ${nearestBid ? `(${nearestBid.distPct.toFixed(2)}%)` : ''}</div>
                </button>
            </div>`
            : "";

        body.innerHTML = `
            <div class="ob-wall-imbalance">
                <div class="ob-wall-imb-text">
                    <span>${state.mode === "spot" ? "现货" : (state.mode === "perp" ? "合约" : "聚合")}盘口 买 <b>${fmtUsdShort(state.bidTotalUsd)}</b> / 卖 <b>${fmtUsdShort(state.askTotalUsd)}</b></span>
                    <span class="ob-wall-imb-pct ${imbCls}">${imbPct >= 0 ? "+" : ""}${imbPct.toFixed(1)}%</span>
                </div>
                <div class="ob-wall-imb-track">
                    <div class="ob-wall-imb-bid" style="width:${bidPct.toFixed(1)}%;"></div>
                </div>
            </div>
            ${nearestBarHtml}

            <div class="ob-wall-section">
                <div class="ob-wall-sec-head is-ask">
                    <span>卖单墙（上方阻力 · 步长 $${step}）</span>
                    <span>门槛 ≥ ${fmtUsdShort(state.thresholdUsd)}</span>
                </div>
                <div class="ob-wall-list">${renderWallRows(state.askWalls, "ask")}</div>
            </div>

            <div class="ob-wall-midbar">
                <span>${state.asset} 现价 <b>$${fmtWallPrice(state.midPrice, state.asset)}</b></span>
                <span>${state.activeSources.length ? state.activeSources.join(" · ") : "正在同步深度..."} · ${tsStr}</span>
            </div>

            <div class="ob-wall-section">
                <div class="ob-wall-sec-head is-bid">
                    <span>买单墙（下方支撑 · 步长 $${step}）</span>
                    <span>覆盖 ±15% 盘口</span>
                </div>
                <div class="ob-wall-list">${renderWallRows(state.bidWalls, "bid")}</div>
            </div>
        `;

        const thSel = document.getElementById("obWallThresholdSel");
        if (thSel && thSel.dataset.asset !== state.asset) {
            thSel.dataset.asset = state.asset;
            thSel.innerHTML = cfg.presets.map(v => `<option value="${v}"${v === state.thresholdUsd ? " selected" : ""}>${fmtUsdShort(v)}</option>`).join("");
        }
    }

    function ensurePanelDom() {
        if (panelBuilt || document.getElementById("obWallPanel")) return;
        panelBuilt = true;

        const host = document.getElementById("tvChartCard") || document.body;
        const panel = document.createElement("div");
        panel.id = "obWallPanel";
        panel.className = "ob-wall-panel";
        panel.style.display = "none";

        panel.innerHTML = `
            <div class="ob-wall-head">
                <div class="ob-wall-title-wrap">
                    <span class="ob-wall-title">🧱 订单墙</span>
                    <div class="ob-wall-asset-pills">
                        <button type="button" class="ob-pill active" data-ob-asset="BTC" onclick="setOrderbookWallAsset('BTC')">BTC</button>
                        <button type="button" class="ob-pill" data-ob-asset="ETH" onclick="setOrderbookWallAsset('ETH')">ETH</button>
                        <button type="button" class="ob-pill" data-ob-asset="ZEC" onclick="setOrderbookWallAsset('ZEC')">ZEC</button>
                    </div>
                </div>
                <div class="ob-wall-head-actions">
                    <button type="button" class="ob-icon-btn" onclick="refreshOrderbookWallNow()" title="立即刷新盘口深度">↻</button>
                    <button type="button" class="ob-icon-btn" onclick="toggleOrderbookWallPanel(false)" title="收起订单墙">✕</button>
                </div>
            </div>
            <div class="ob-wall-controls">
                <div class="ob-ctrl-row">
                    <button type="button" class="ob-mode-btn" data-ob-mode="both" onclick="setOrderbookWallMode('both')">现+合双轨</button>
                    <button type="button" class="ob-mode-btn active" data-ob-mode="spot" onclick="setOrderbookWallMode('spot')">仅现货</button>
                    <button type="button" class="ob-mode-btn" data-ob-mode="perp" onclick="setOrderbookWallMode('perp')">仅合约</button>
                </div>
                <div class="ob-ctrl-row ob-ctrl-ex">
                    <button type="button" class="ob-ex-btn active" data-ob-ex="bn" onclick="toggleOrderbookWallEx('bn')">● Binance</button>
                    <button type="button" class="ob-ex-btn active" data-ob-ex="cb" onclick="toggleOrderbookWallEx('cb')">● Coinbase</button>
                    <button type="button" class="ob-ex-btn active" data-ob-ex="okx" onclick="toggleOrderbookWallEx('okx')">● OKX</button>
                </div>
                <div class="ob-ctrl-row ob-ctrl-params">
                    <label>门槛
                        <select id="obWallThresholdSel" class="ob-select" onchange="setOrderbookWallThreshold(this.value)"></select>
                    </label>
                    <label>精度
                        <select id="obWallPrecSel" class="ob-select" onchange="setOrderbookWallPrecision(this.value)">
                            <option value="low">细</option>
                            <option value="mid" selected>中</option>
                            <option value="high">粗</option>
                        </select>
                    </label>
                    <label class="ob-line-toggle">
                        <input type="checkbox" id="obWallDrawToggle" ${state.drawLines ? "checked" : ""} onchange="toggleOrderbookWallLines(this.checked)" />
                        <span>K线常驻画线</span>
                    </label>
                </div>
            </div>
            <div id="obWallBody" class="ob-wall-body">
                <div class="ob-wall-empty">⏳ 正在聚合多所实时深度盘口...</div>
            </div>
        `;
        host.appendChild(panel);
    }

    function startPolling() {
        stopPolling();
        const intervalMs = state.isOpen ? 8000 : 20000;
        pollTimer = setInterval(() => {
            if (document.visibilityState !== "visible") return;
            if (state.isOpen) {
                fetchOrderbookWalls();
            } else if (state.drawLines) {
                const vc = document.getElementById("view-chart");
                const inChart = !vc || vc.classList.contains("active");
                if (inChart && detectChartBaseAsset() === state.asset) {
                    fetchOrderbookWalls();
                }
            }
        }, intervalMs);
    }

    function stopPolling() {
        if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
    }

    window.toggleOrderbookWallPanel = function (forceState) {
        ensurePanelDom();
        const panel = document.getElementById("obWallPanel");
        const btn = document.getElementById("btnChartOrderbookWall");
        if (!panel) return;
        const wasOpen = state.isOpen;
        state.isOpen = typeof forceState === "boolean" ? forceState : !state.isOpen;
        panel.style.display = state.isOpen ? "flex" : "none";
        if (btn) btn.classList.toggle("active", state.isOpen || (state.drawLines && (state.askWalls.length > 0 || state.bidWalls.length > 0)));

        if (state.isOpen) {
            const detected = detectChartBaseAsset();
            if (detected && detected !== state.asset) {
                window.setOrderbookWallAsset(detected, true);
            }
            fetchOrderbookWalls();
            startPolling();
        } else if (state.drawLines) {
            syncChartWallLines();
            startPolling();
            if (wasOpen && typeof showToast === "function") {
                showToast("🧱 面板已收起，K线厚墙投影保持常驻（取消勾选可关闭）");
            }
        } else {
            clearChartWallLines();
            stopPolling();
        }
    };

    window.setOrderbookWallAsset = function (asset, silent = false) {
        if (!DEFAULT_CFG[asset]) return;
        state.asset = asset;
        state.thresholdUsd = DEFAULT_CFG[asset].threshold;
        document.querySelectorAll(".ob-pill[data-ob-asset]").forEach(b => {
            b.classList.toggle("active", b.dataset.obAsset === asset);
        });
        const thSel = document.getElementById("obWallThresholdSel");
        if (thSel) thSel.dataset.asset = "";
        if (!silent) fetchOrderbookWalls();
    };

    window.setOrderbookWallMode = function (mode) {
        state.mode = ["both", "spot", "perp"].includes(mode) ? mode : "spot";
        document.querySelectorAll(".ob-mode-btn[data-ob-mode]").forEach(b => {
            b.classList.toggle("active", b.dataset.obMode === state.mode);
        });
        fetchOrderbookWalls();
    };

    window.toggleOrderbookWallEx = function (ex) {
        if (!(ex in state.exchanges)) return;
        const enabledCount = Object.values(state.exchanges).filter(Boolean).length;
        if (state.exchanges[ex] && enabledCount <= 1) return;
        state.exchanges[ex] = !state.exchanges[ex];
        document.querySelectorAll(".ob-ex-btn[data-ob-ex]").forEach(b => {
            b.classList.toggle("active", Boolean(state.exchanges[b.dataset.obEx]));
        });
        fetchOrderbookWalls();
    };

    window.setOrderbookWallThreshold = function (val) {
        const n = Number(val);
        if (Number.isFinite(n) && n > 0) {
            state.thresholdUsd = n;
            fetchOrderbookWalls();
        }
    };

    window.setOrderbookWallPrecision = function (prec) {
        state.precision = ["low", "mid", "high"].includes(prec) ? prec : "mid";
        fetchOrderbookWalls();
    };

    window.syncChartWallLines = syncChartWallLines;

    window.toggleOrderbookWallLines = function (checked) {
        state.drawLines = Boolean(checked);
        try { localStorage.setItem(DRAW_LINES_KEY, state.drawLines ? "1" : "0"); } catch (_) {}
        syncChartWallLines();
        if (!state.isOpen) {
            if (state.drawLines) startPolling();
            else stopPolling();
            const btn = document.getElementById("btnChartOrderbookWall");
            if (btn) btn.classList.toggle("active", state.drawLines && (state.askWalls.length > 0 || state.bidWalls.length > 0));
        }
    };

    window.refreshOrderbookWallNow = function () {
        fetchOrderbookWalls();
        if (typeof showToast === "function") showToast("↻ 正在刷新多所大单墙深度...");
    };

    window.focusOrderbookWallPrice = function (price, side, usdLabel) {
        const label = `${state.asset} ${side === "bid" ? "买单支撑墙" : "卖单阻力墙"} $${fmtWallPrice(price, state.asset)} (${usdLabel})`;
        try { navigator.clipboard?.writeText(String(price)); } catch (_) {}
        if (typeof showToast === "function") showToast(`📍 已复制价位：${label}`);
    };
})();
