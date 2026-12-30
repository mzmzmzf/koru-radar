// =========================================================================
// 🪟 双图分屏联动引擎 (Dual-Chart Split View, P0-4) — v137
// 支持一屏同时看 4H + 15m（或锁独立品种如 BTC + ETH），十字光标自动时间联动
// =========================================================================
(function () {
    const STORAGE_KEY = "quant_dual_chart_split_v1";
    let isOpen = false;
    let secondaryTf = "240"; // 默认右图 4H
    let followMainSymbol = true;
    let lockedSymId = null;

    let secChart = null;
    let secCandle = null;
    let secEma10 = null;
    let secEma15 = null;
    let secMa50 = null;
    let secVol = null;
    let secCandlesCache = [];
    let resizeObs = null;
    let refreshTimer = null;
    let loadSeq = 0;

    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
        if (saved && typeof saved === "object") {
            if (saved.tf) secondaryTf = saved.tf;
            if (typeof saved.follow === "boolean") followMainSymbol = saved.follow;
            if (saved.lockedSymId) lockedSymId = saved.lockedSymId;
        }
    } catch (_) {}

    function savePrefs() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                tf: secondaryTf,
                follow: followMainSymbol,
                lockedSymId
            }));
        } catch (_) {}
    }

    function pickSmartDefaultTf() {
        const mainTf = typeof tvInterval !== "undefined" ? String(tvInterval) : "60";
        if (mainTf === "240" || mainTf === "D" || mainTf === "3D" || mainTf === "W") return "15";
        return "240";
    }

    function calcEma(vals, period) {
        const out = [];
        const k = 2 / (period + 1);
        let ema = null;
        for (let i = 0; i < vals.length; i++) {
            const v = vals[i];
            ema = ema === null ? v : (v * k + ema * (1 - k));
            out.push(ema);
        }
        return out;
    }

    function calcSma(vals, period) {
        const out = [];
        let sum = 0;
        for (let i = 0; i < vals.length; i++) {
            sum += vals[i];
            if (i >= period) sum -= vals[i - period];
            out.push(i >= period - 1 ? sum / period : null);
        }
        return out;
    }

    function getTargetSymbolObj() {
        if (!followMainSymbol && lockedSymId && typeof userWatchlist !== "undefined" && Array.isArray(userWatchlist)) {
            const hit = userWatchlist.find(x => x.id === lockedSymId);
            if (hit) return hit;
        }
        if (typeof getActiveSymbolObj === "function") return getActiveSymbolObj();
        return null;
    }

    async function fetchSecondaryCandles(symObj, interval) {
        if (!symObj) return [];
        try {
            if (symObj.market === "US" && typeof fetchUsEquityCandlesForSymbol === "function") {
                const res = await fetchUsEquityCandlesForSymbol(symObj, interval);
                return Array.isArray(res?.candles) ? res.candles : (Array.isArray(res) ? res : []);
            }
            if (symObj.market === "BN" && typeof window.fetchBinanceCandlesForSymbol === "function") {
                const res = await window.fetchBinanceCandlesForSymbol(symObj, interval);
                return Array.isArray(res?.candles) ? res.candles : (Array.isArray(res) ? res : []);
            }
            if (typeof fetchOkxCandlesForSymbol === "function") {
                const res = await fetchOkxCandlesForSymbol(symObj, interval);
                return Array.isArray(res?.candles) ? res.candles : (Array.isArray(res) ? res : []);
            }
        } catch (_) {}
        return [];
    }

    function ensureSecondaryPaneDom() {
        const shell = document.getElementById("tvChartShell");
        if (!shell) return null;
        let pane = document.getElementById("lwDualSplitPane");
        if (pane) return pane;

        pane = document.createElement("div");
        pane.id = "lwDualSplitPane";
        pane.className = "lw-dual-split-pane";
        pane.style.display = "none";
        pane.innerHTML = `
            <div class="lw-dual-header">
                <div class="lw-dual-sym-wrap">
                    <span id="dualSplitSymLabel" class="lw-dual-sym-label">BTCUSDC</span>
                    <button type="button" class="btn-sm" id="btnDualFollowSym" onclick="toggleDualSplitFollowSymbol()" style="padding:1px 6px; font-size:10px;" title="锁定/跟随主图品种">🔗 跟随主图</button>
                </div>
                <div class="lw-dual-tf-group" id="dualSplitTfGroup">
                    <button type="button" class="btn-sm dual-tf-btn" data-dtf="5" onclick="setDualSplitInterval('5')">5m</button>
                    <button type="button" class="btn-sm dual-tf-btn" data-dtf="15" onclick="setDualSplitInterval('15')">15m</button>
                    <button type="button" class="btn-sm dual-tf-btn" data-dtf="60" onclick="setDualSplitInterval('60')">1h</button>
                    <button type="button" class="btn-sm dual-tf-btn" data-dtf="240" onclick="setDualSplitInterval('240')">4h</button>
                    <button type="button" class="btn-sm dual-tf-btn" data-dtf="D" onclick="setDualSplitInterval('D')">1d</button>
                </div>
                <div class="lw-dual-actions">
                    <span id="dualSplitOhlc" class="lw-dual-ohlc">--</span>
                    <button type="button" class="btn-sm" onclick="refreshDualSplitChart(true)" style="padding:1px 5px; font-size:10.5px;" title="刷新右图">↻</button>
                    <button type="button" class="btn-sm" onclick="toggleDualChartSplit(false)" style="padding:1px 6px; font-size:10.5px; color:var(--text-muted);" title="关闭双图分屏">✕</button>
                </div>
            </div>
            <div id="lwDualChartContainer" style="width:100%; flex:1; min-height:0; position:relative;"></div>
        `;
        shell.appendChild(pane);
        return pane;
    }

    function initSecondaryChartIfNeeded() {
        const container = document.getElementById("lwDualChartContainer");
        if (!container || typeof LightweightCharts === "undefined") return;
        if (secChart) return;

        const p = typeof getChartPalette === "function" ? getChartPalette() : {
            bg: "#0b0f19", text: "#cbd5e1", grid: "rgba(148,163,184,0.08)",
            upColor: "#10b981", downColor: "#ef4444", borderUpColor: "#10b981", borderDownColor: "#ef4444",
            wickUpColor: "#10b981", wickDownColor: "#ef4444",
            ema10: "#facc15", ema15: "#38bdf8", ma50: "#f87171"
        };

        secChart = LightweightCharts.createChart(container, {
            width: Math.max(240, container.clientWidth || 400),
            height: Math.max(240, container.clientHeight || 420),
            layout: { background: { type: "solid", color: p.bg }, textColor: p.text },
            grid: {
                vertLines: { color: p.grid, visible: typeof showTvGrid !== "undefined" ? !!showTvGrid : false },
                horzLines: { color: p.grid, visible: typeof showTvGrid !== "undefined" ? !!showTvGrid : false }
            },
            crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
            rightPriceScale: {
                borderColor: "rgba(148,163,184,0.18)",
                mode: (typeof isTvLogScale !== "undefined" && isTvLogScale) ? LightweightCharts.PriceScaleMode.Logarithmic : LightweightCharts.PriceScaleMode.Normal
            },
            timeScale: { borderColor: "rgba(148,163,184,0.18)", timeVisible: true, secondsVisible: false }
        });

        secCandle = secChart.addCandlestickSeries({
            upColor: p.upColor,
            downColor: p.downColor,
            borderUpColor: p.borderUpColor,
            borderDownColor: p.borderDownColor,
            wickUpColor: p.wickUpColor,
            wickDownColor: p.wickDownColor
        });
        secEma10 = secChart.addLineSeries({ color: p.ema10, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false });
        secEma15 = secChart.addLineSeries({ color: p.ema15, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false });
        secMa50 = secChart.addLineSeries({ color: p.ma50, lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
        secVol = secChart.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "" });
        secVol.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });

        // 右图十字光标联动左图
        secChart.subscribeCrosshairMove((param) => {
            const ohlcEl = document.getElementById("dualSplitOhlc");
            if (param && param.time && secCandlesCache.length) {
                const bar = secCandlesCache.find(c => c.time === param.time);
                if (bar && ohlcEl) {
                    const dec = typeof getActiveSymbolDecimals === "function" ? getActiveSymbolDecimals(bar.close) : 2;
                    const chg = bar.open > 0 ? ((bar.close - bar.open) / bar.open * 100) : 0;
                    const col = chg >= 0 ? "var(--neon-emerald)" : "var(--neon-red)";
                    ohlcEl.innerHTML = `<span style="color:${col}; font-weight:700;">${bar.close.toFixed(dec)} (${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%)</span>`;
                }
                if (typeof lwChart !== "undefined" && lwChart && typeof lwCandleSeries !== "undefined" && lwCandleSeries && typeof lwLastDataCache !== "undefined" && lwLastDataCache.length) {
                    const nearest = lwLastDataCache.reduce((best, c) => Math.abs(c.time - param.time) < Math.abs(best.time - param.time) ? c : best, lwLastDataCache[0]);
                    if (nearest && typeof lwChart.setCrosshairPosition === "function") {
                        try { lwChart.setCrosshairPosition(nearest.close, nearest.time, lwCandleSeries); } catch (_) {}
                    }
                }
            }
        });

        if (typeof ResizeObserver !== "undefined") {
            resizeObs = new ResizeObserver(() => {
                if (secChart && container.clientWidth > 0 && container.clientHeight > 0) {
                    try { secChart.applyOptions({ width: container.clientWidth, height: container.clientHeight }); } catch (_) {}
                }
            });
            resizeObs.observe(container);
        }
    }

    function applySecondaryTheme() {
        if (!secChart || typeof getChartPalette !== "function") return;
        const p = getChartPalette();
        try {
            secChart.applyOptions({
                layout: { background: { type: "solid", color: p.bg }, textColor: p.text },
                grid: {
                    vertLines: { color: p.grid, visible: typeof showTvGrid !== "undefined" ? !!showTvGrid : false },
                    horzLines: { color: p.grid, visible: typeof showTvGrid !== "undefined" ? !!showTvGrid : false }
                },
                rightPriceScale: {
                    mode: (typeof isTvLogScale !== "undefined" && isTvLogScale) ? LightweightCharts.PriceScaleMode.Logarithmic : LightweightCharts.PriceScaleMode.Normal
                }
            });
            if (secCandle) {
                secCandle.applyOptions({
                    upColor: p.upColor, downColor: p.downColor,
                    borderUpColor: p.borderUpColor, borderDownColor: p.borderDownColor,
                    wickUpColor: p.wickUpColor, wickDownColor: p.wickDownColor
                });
            }
            if (secEma10) secEma10.applyOptions({ color: p.ema10 });
            if (secEma15) secEma15.applyOptions({ color: p.ema15 });
            if (secMa50) secMa50.applyOptions({ color: p.ma50 });
        } catch (_) {}
    }

    function syncDualHeaderUi() {
        const sym = getTargetSymbolObj();
        const label = document.getElementById("dualSplitSymLabel");
        if (label && sym) label.textContent = sym.label || sym.ticker || "BTC";

        const followBtn = document.getElementById("btnDualFollowSym");
        if (followBtn) {
            followBtn.classList.toggle("active", followMainSymbol);
            followBtn.textContent = followMainSymbol ? "🔗 跟随主图" : "🔒 独立锁定";
        }
        document.querySelectorAll(".dual-tf-btn").forEach(b => {
            b.classList.toggle("active", b.getAttribute("data-dtf") === String(secondaryTf));
        });
        const topBtn = document.getElementById("btnTvDualSplit");
        if (topBtn) topBtn.classList.toggle("active", isOpen);
    }

    window.refreshDualSplitChart = async function (fitContent = false) {
        if (!isOpen) return;
        const pane = ensureSecondaryPaneDom();
        if (!pane) return;
        initSecondaryChartIfNeeded();
        applySecondaryTheme();
        syncDualHeaderUi();

        const sym = getTargetSymbolObj();
        if (!sym || !secCandle) return;
        const mySeq = ++loadSeq;
        const raw = await fetchSecondaryCandles(sym, secondaryTf);
        if (mySeq !== loadSeq || !isOpen || !Array.isArray(raw) || raw.length < 5) return;

        const sorted = raw.slice().sort((a, b) => a.time - b.time);
        secCandlesCache = sorted;
        const closes = sorted.map(c => Number(c.close));
        const e10 = calcEma(closes, 10);
        const e15 = calcEma(closes, 15);
        const m50 = calcSma(closes, 50);

        const p = typeof getChartPalette === "function" ? getChartPalette() : { upColor: "#10b981", downColor: "#ef4444" };
        secCandle.setData(sorted);
        secEma10.setData(sorted.map((c, i) => ({ time: c.time, value: e10[i] })));
        secEma15.setData(sorted.map((c, i) => ({ time: c.time, value: e15[i] })));
        secMa50.setData(sorted.map((c, i) => m50[i] !== null ? { time: c.time, value: m50[i] } : null).filter(Boolean));
        secVol.setData(sorted.map(c => ({
            time: c.time,
            value: Number(c.volume || 0),
            color: c.close >= c.open ? "rgba(16,185,129,0.28)" : "rgba(239,68,68,0.28)"
        })));

        const last = sorted[sorted.length - 1];
        const ohlcEl = document.getElementById("dualSplitOhlc");
        if (last && ohlcEl) {
            const dec = typeof getActiveSymbolDecimals === "function" ? getActiveSymbolDecimals(last.close) : 2;
            const chg = last.open > 0 ? ((last.close - last.open) / last.open * 100) : 0;
            const col = chg >= 0 ? "var(--neon-emerald)" : "var(--neon-red)";
            ohlcEl.innerHTML = `<span style="color:${col}; font-weight:700;">${last.close.toFixed(dec)} (${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%)</span>`;
        }
        if (fitContent && secChart) {
            try { secChart.timeScale().scrollToRealTime(); } catch (_) {}
        }
    };

    window.syncDualSplitCrosshairFromMain = function (unixSec) {
        if (!isOpen || !secChart || !secCandle || !secCandlesCache.length || !unixSec) return;
        const nearest = secCandlesCache.reduce((best, c) => Math.abs(c.time - unixSec) < Math.abs(best.time - unixSec) ? c : best, secCandlesCache[0]);
        if (nearest && typeof secChart.setCrosshairPosition === "function") {
            try { secChart.setCrosshairPosition(nearest.close, nearest.time, secCandle); } catch (_) {}
        }
    };

    window.setDualSplitInterval = function (tf) {
        secondaryTf = String(tf);
        savePrefs();
        window.refreshDualSplitChart(true);
    };

    window.toggleDualSplitFollowSymbol = function () {
        followMainSymbol = !followMainSymbol;
        if (!followMainSymbol && typeof getActiveSymbolObj === "function") {
            const cur = getActiveSymbolObj();
            lockedSymId = cur ? cur.id : null;
        }
        savePrefs();
        syncDualHeaderUi();
        window.refreshDualSplitChart(true);
        if (typeof showToast === "function") {
            showToast(followMainSymbol ? "🔗 右图已设为跟随主图品种" : "🔒 右图已锁定当前品种，左图切别的品种时右图不动");
        }
    };

    window.toggleDualChartSplit = function (forceState) {
        const next = typeof forceState === "boolean" ? forceState : !isOpen;
        if (next && !isOpen) {
            const mainTf = typeof tvInterval !== "undefined" ? String(tvInterval) : "60";
            if (secondaryTf === mainTf) secondaryTf = pickSmartDefaultTf();
        }
        isOpen = next;

        const shell = document.getElementById("tvChartShell");
        const pane = ensureSecondaryPaneDom();
        if (shell) shell.classList.toggle("dual-split-active", isOpen);
        if (pane) pane.style.display = isOpen ? "flex" : "none";
        syncDualHeaderUi();

        if (refreshTimer) {
            clearInterval(refreshTimer);
            refreshTimer = null;
        }

        if (isOpen) {
            window.refreshDualSplitChart(true);
            refreshTimer = setInterval(() => window.refreshDualSplitChart(false), 18000);
            if (typeof showToast === "function") showToast("🪟 已开启双图分屏联动（Alt+2 开关）");
        } else {
            if (typeof showToast === "function") showToast("已关闭双图分屏，恢复单图全宽");
        }

        // 通知左图主画布重新计算宽度
        requestAnimationFrame(() => {
            const c = document.getElementById("lwChartContainer");
            if (typeof lwChart !== "undefined" && lwChart && c && c.clientWidth > 0 && c.clientHeight > 0) {
                try { lwChart.applyOptions({ width: c.clientWidth, height: c.clientHeight }); } catch (_) {}
            }
            if (typeof resizeAndRenderDrawOverlay === "function") resizeAndRenderDrawOverlay();
        });
    };

    window.onMainChartSymbolOrThemeChanged = function () {
        if (!isOpen) return;
        applySecondaryTheme();
        if (followMainSymbol) window.refreshDualSplitChart(true);
    };

    document.addEventListener("keydown", (e) => {
        if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === "2") {
            const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : "";
            if (tag === "input" || tag === "textarea" || tag === "select") return;
            e.preventDefault();
            window.toggleDualChartSplit();
        }
    });
})();
