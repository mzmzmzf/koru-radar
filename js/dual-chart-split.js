// =========================================================================
// 🪟 双图分屏联动引擎 (Dual-Chart Split View, P0-4 + P1-focus) — v140
// 支持一屏同时看 4H + 15m（或锁独立品种），点击画布选中主图/右图独立配置指标
// =========================================================================
(function () {
    const STORAGE_KEY = "quant_dual_chart_split_v2";
    let isOpen = false;
    let secondaryTf = "240"; // 默认右图 4H
    let followMainSymbol = true;
    let lockedSymId = null;
    let focusedPane = "main"; // "main" | "secondary"

    let secIndicators = {
        ma: true,
        vol: true,
        vwap: false,
        boll: false,
        signals: false,
        levels: false,
        rsi: false
    };

    let secChart = null;
    let secCandle = null;
    let secEma10 = null;
    let secEma15 = null;
    let secMa50 = null;
    let secVol = null;
    let secVwap = null;
    let secBollUp = null;
    let secBollMid = null;
    let secBollLow = null;
    let secPriceLines = [];

    let secRsiChart = null;
    let secRsiSeries = null;
    let secCandlesCache = [];
    let resizeObs = null;
    let rsiResizeObs = null;
    let refreshTimer = null;
    let loadSeq = 0;
    let mainClickBound = false;

    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || localStorage.getItem("quant_dual_chart_split_v1") || "null");
        if (saved && typeof saved === "object") {
            if (saved.tf) secondaryTf = saved.tf;
            if (typeof saved.follow === "boolean") followMainSymbol = saved.follow;
            if (saved.lockedSymId) lockedSymId = saved.lockedSymId;
            if (saved.indicators && typeof saved.indicators === "object") {
                secIndicators = Object.assign({}, secIndicators, saved.indicators);
            }
        }
    } catch (_) {}

    function savePrefs() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                tf: secondaryTf,
                follow: followMainSymbol,
                lockedSymId,
                indicators: secIndicators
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

    function calcVwap(candles) {
        const out = [];
        let curDay = "";
        let cumPV = 0;
        let cumV = 0;
        for (let i = 0; i < candles.length; i++) {
            const c = candles[i];
            const d = new Date(c.time * 1000).toISOString().slice(0, 10);
            if (d !== curDay) {
                curDay = d;
                cumPV = 0;
                cumV = 0;
            }
            const tp = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
            const v = Math.max(0.0001, Number(c.vol ?? c.volume ?? 1));
            cumPV += tp * v;
            cumV += v;
            out.push({ time: c.time, value: cumPV / cumV });
        }
        return out;
    }

    function calcBoll(candles, period = 20, mult = 2) {
        const up = [], mid = [], low = [];
        const closes = candles.map(c => Number(c.close));
        for (let i = period - 1; i < candles.length; i++) {
            let sum = 0;
            for (let j = i - period + 1; j <= i; j++) sum += closes[j];
            const mean = sum / period;
            let sq = 0;
            for (let j = i - period + 1; j <= i; j++) {
                const diff = closes[j] - mean;
                sq += diff * diff;
            }
            const std = Math.sqrt(sq / period);
            const t = candles[i].time;
            up.push({ time: t, value: mean + mult * std });
            mid.push({ time: t, value: mean });
            low.push({ time: t, value: mean - mult * std });
        }
        return { up, mid, low };
    }

    function calcRsi(candles, period = 14) {
        if (candles.length <= period) return [];
        const out = [];
        let avgGain = 0;
        let avgLoss = 0;
        for (let i = 1; i <= period; i++) {
            const chg = Number(candles[i].close) - Number(candles[i - 1].close);
            if (chg >= 0) avgGain += chg;
            else avgLoss += -chg;
        }
        avgGain /= period;
        avgLoss /= period;
        const firstRsi = avgLoss === 0 ? 100 : (100 - 100 / (1 + avgGain / avgLoss));
        out.push({ time: candles[period].time, value: firstRsi });
        for (let i = period + 1; i < candles.length; i++) {
            const chg = Number(candles[i].close) - Number(candles[i - 1].close);
            const gain = chg > 0 ? chg : 0;
            const loss = chg < 0 ? -chg : 0;
            avgGain = (avgGain * (period - 1) + gain) / period;
            avgLoss = (avgLoss * (period - 1) + loss) / period;
            const rsi = avgLoss === 0 ? 100 : (100 - 100 / (1 + avgGain / avgLoss));
            out.push({ time: candles[i].time, value: rsi });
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

    function bindMainPaneFocusClick() {
        if (mainClickBound) return;
        const mainWrap = document.getElementById("lwChartWrapper");
        if (!mainWrap) return;
        mainClickBound = true;
        mainWrap.addEventListener("pointerdown", () => {
            if (isOpen && focusedPane !== "main") {
                window.setFocusedChartPane("main");
            }
        }, true);
    }

    function ensureSecondaryPaneDom() {
        const shell = document.getElementById("tvChartShell");
        if (!shell) return null;
        bindMainPaneFocusClick();
        let pane = document.getElementById("lwDualSplitPane");
        if (pane) return pane;

        pane = document.createElement("div");
        pane.id = "lwDualSplitPane";
        pane.className = "lw-dual-split-pane";
        pane.style.display = "none";
        pane.innerHTML = `
            <div class="lw-dual-header">
                <div class="lw-dual-sym-wrap">
                    <span class="lw-dual-pane-badge">图2</span>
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
                    <button type="button" class="btn-sm" id="btnDualOpenIndicators" onclick="openDualSplitIndicators()" style="padding:1px 6px; font-size:10.5px;" title="选中图2并打开指标设置">⚙️ 指标</button>
                    <button type="button" class="btn-sm" onclick="refreshDualSplitChart(true)" style="padding:1px 5px; font-size:10.5px;" title="刷新右图">↻</button>
                    <button type="button" class="btn-sm" onclick="toggleDualChartSplit(false)" style="padding:1px 6px; font-size:10.5px; color:var(--text-muted);" title="关闭双图分屏">✕</button>
                </div>
            </div>
            <div id="lwDualChartContainer" style="width:100%; flex:1; min-height:0; position:relative;"></div>
            <div id="lwDualRsiPane" class="lw-dual-rsi-pane" style="display:none;">
                <div class="lw-dual-rsi-hud">
                    <span style="font-weight:700; color:#c084fc;">RSI(14)</span>
                    <span id="lwDualRsiVal">--</span>
                </div>
                <div id="lwDualRsiContainer" style="width:100%; height:100%;"></div>
            </div>
        `;
        pane.addEventListener("pointerdown", () => {
            if (isOpen && focusedPane !== "secondary") {
                window.setFocusedChartPane("secondary");
            }
        }, true);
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
            height: Math.max(220, container.clientHeight || 400),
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
        secVwap = secChart.addLineSeries({ color: "#facc15", lineWidth: 1.6, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, visible: false });
        secBollUp = secChart.addLineSeries({ color: "rgba(56,189,248,0.75)", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, visible: false });
        secBollMid = secChart.addLineSeries({ color: "rgba(56,189,248,0.5)", lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, visible: false });
        secBollLow = secChart.addLineSeries({ color: "rgba(56,189,248,0.75)", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, visible: false });

        secVol = secChart.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "" });
        secVol.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });

        // 右图时间轴变化同步右图 RSI 副图
        secChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
            if (range && secRsiChart) {
                try { secRsiChart.timeScale().setVisibleLogicalRange(range); } catch (_) {}
            }
        });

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

    function ensureSecondaryRsiChart() {
        const pane = document.getElementById("lwDualRsiPane");
        const container = document.getElementById("lwDualRsiContainer");
        if (!pane || !container || typeof LightweightCharts === "undefined") return;
        pane.style.display = secIndicators.rsi ? "block" : "none";
        if (!secIndicators.rsi) return;
        if (secRsiChart) return;

        const p = typeof getChartPalette === "function" ? getChartPalette() : { bg: "#0b0f19", text: "#cbd5e1", grid: "rgba(148,163,184,0.08)" };
        secRsiChart = LightweightCharts.createChart(container, {
            width: Math.max(240, container.clientWidth || 400),
            height: 112,
            layout: { background: { type: "solid", color: p.bg }, textColor: p.text },
            grid: { vertLines: { visible: false }, horzLines: { color: p.grid } },
            rightPriceScale: { borderColor: "rgba(148,163,184,0.18)", scaleMargins: { top: 0.1, bottom: 0.1 } },
            timeScale: { borderColor: "rgba(148,163,184,0.18)", visible: false }
        });
        secRsiSeries = secRsiChart.addLineSeries({
            color: "#c084fc",
            lineWidth: 1.6,
            priceLineVisible: false,
            lastValueVisible: true
        });
        secRsiSeries.createPriceLine({ price: 70, color: "rgba(239,68,68,0.55)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
        secRsiSeries.createPriceLine({ price: 50, color: "rgba(148,163,184,0.35)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
        secRsiSeries.createPriceLine({ price: 30, color: "rgba(16,185,129,0.55)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });

        if (typeof ResizeObserver !== "undefined") {
            rsiResizeObs = new ResizeObserver(() => {
                if (secRsiChart && container.clientWidth > 0) {
                    try { secRsiChart.applyOptions({ width: container.clientWidth, height: 112 }); } catch (_) {}
                }
            });
            rsiResizeObs.observe(container);
        }
    }

    function clearSecPriceLines() {
        if (!secCandle) { secPriceLines = []; return; }
        secPriceLines.forEach(pl => { try { secCandle.removePriceLine(pl); } catch (_) {} });
        secPriceLines = [];
    }

    function renderSecondaryIndicators() {
        if (!secChart || !secCandle || !secCandlesCache.length) return;
        const sorted = secCandlesCache;
        const closes = sorted.map(c => Number(c.close));

        // 1. 三均线（支持同步自定义三均线参数）
        const maCfg = (typeof window.getCustomMaConfig === "function" && Array.isArray(window.getCustomMaConfig()))
            ? window.getCustomMaConfig()
            : [{ type: "EMA", period: 10 }, { type: "EMA", period: 15 }, { type: "MA", period: 50 }];
        const maSeriesList = [secEma10, secEma15, secMa50];
        maSeriesList.forEach((s, idx) => {
            if (!s) return;
            const cfg = maCfg[idx] || { type: idx < 2 ? "EMA" : "MA", period: idx === 0 ? 10 : (idx === 1 ? 15 : 50) };
            s.applyOptions({ visible: !!secIndicators.ma });
            if (secIndicators.ma) {
                const vals = cfg.type === "EMA" ? calcEma(closes, cfg.period) : calcSma(closes, cfg.period);
                s.setData(sorted.map((c, i) => vals[i] !== null ? { time: c.time, value: vals[i] } : null).filter(Boolean));
            }
        });

        // 2. 成交量
        if (secVol) {
            secVol.applyOptions({ visible: !!secIndicators.vol });
            if (secIndicators.vol) {
                secVol.setData(sorted.map(c => ({
                    time: c.time,
                    value: Number(c.vol ?? c.volume ?? 0),
                    color: c.close >= c.open ? "rgba(16,185,129,0.28)" : "rgba(239,68,68,0.28)"
                })));
            }
        }

        // 3. VWAP
        if (secVwap) {
            secVwap.applyOptions({ visible: !!secIndicators.vwap });
            if (secIndicators.vwap) secVwap.setData(calcVwap(sorted));
        }

        // 4. BOLL(20, 2)
        if (secBollUp && secBollMid && secBollLow) {
            const showBoll = !!secIndicators.boll;
            secBollUp.applyOptions({ visible: showBoll });
            secBollMid.applyOptions({ visible: showBoll });
            secBollLow.applyOptions({ visible: showBoll });
            if (showBoll) {
                const b = calcBoll(sorted, 20, 2);
                secBollUp.setData(b.up);
                secBollMid.setData(b.mid);
                secBollLow.setData(b.low);
            }
        }

        // 5. 破阵3.3信号 & 关键波段支撑/阻力线
        clearSecPriceLines();
        if (secIndicators.signals || secIndicators.levels) {
            try {
                if (typeof computeBreakout33AndSmc === "function") {
                    const norm = sorted.map(c => ({
                        time: c.time, open: Number(c.open), high: Number(c.high),
                        low: Number(c.low), close: Number(c.close), vol: Number(c.vol ?? c.volume ?? 0)
                    }));
                    const res = computeBreakout33AndSmc(norm);
                    secCandle.setMarkers(secIndicators.signals && Array.isArray(res?.markers) ? res.markers : []);
                    if (secIndicators.levels) {
                        if (res?.lastSH > 0) {
                            secPriceLines.push(secCandle.createPriceLine({
                                price: res.lastSH, color: "rgba(239,68,68,0.75)", lineWidth: 1, lineStyle: 2, title: "SH 阻力"
                            }));
                        }
                        if (res?.lastSL > 0) {
                            secPriceLines.push(secCandle.createPriceLine({
                                price: res.lastSL, color: "rgba(16,185,129,0.75)", lineWidth: 1, lineStyle: 2, title: "SL 支撑"
                            }));
                        }
                    }
                } else {
                    secCandle.setMarkers([]);
                }
            } catch (_) {
                try { secCandle.setMarkers([]); } catch (__) {}
            }
        } else {
            try { secCandle.setMarkers([]); } catch (_) {}
        }

        // 6. 右图独立 RSI(14) 副图
        ensureSecondaryRsiChart();
        if (secIndicators.rsi && secRsiSeries && secRsiChart) {
            const rsiData = calcRsi(sorted, 14);
            secRsiSeries.setData(rsiData);
            const lastRsi = rsiData[rsiData.length - 1];
            const valEl = document.getElementById("lwDualRsiVal");
            if (valEl && lastRsi) {
                const v = lastRsi.value;
                const col = v >= 70 ? "#ef4444" : (v <= 30 ? "#10b981" : "#c084fc");
                valEl.innerHTML = `<span style="color:${col}; font-weight:700;">${v.toFixed(1)}</span>`;
            }
            try {
                const rng = secChart.timeScale().getVisibleLogicalRange();
                if (rng) secRsiChart.timeScale().setVisibleLogicalRange(rng);
            } catch (_) {}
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
            if (secRsiChart) {
                secRsiChart.applyOptions({
                    layout: { background: { type: "solid", color: p.bg }, textColor: p.text },
                    grid: { horzLines: { color: p.grid } }
                });
            }
        } catch (_) {}
    }

    function syncFocusAndDrawerUi() {
        const mainWrap = document.getElementById("lwChartWrapper");
        const secPane = document.getElementById("lwDualSplitPane");
        if (mainWrap) mainWrap.classList.toggle("chart-pane-focused", isOpen && focusedPane === "main");
        if (secPane) secPane.classList.toggle("chart-pane-focused", isOpen && focusedPane === "secondary");

        const focusWrap = document.getElementById("dualFocusSwitchWrap");
        if (focusWrap) focusWrap.style.display = isOpen ? "inline-flex" : "none";

        const btnMain = document.getElementById("btnFocusChartMain");
        const btnSec = document.getElementById("btnFocusChartSec");
        if (btnMain) btnMain.classList.toggle("active", focusedPane === "main");
        if (btnSec) btnSec.classList.toggle("active", focusedPane === "secondary");

        const mainPanel = document.getElementById("mainTargetIndicatorPanel");
        const secPanel = document.getElementById("dualTargetIndicatorPanel");
        const showSecPanel = isOpen && focusedPane === "secondary";
        if (mainPanel) mainPanel.style.display = showSecPanel ? "none" : "flex";
        if (secPanel) secPanel.style.display = showSecPanel ? "flex" : "none";

        const map = {
            ma: "btnDualIndMa",
            vol: "btnDualIndVol",
            vwap: "btnDualIndVwap",
            boll: "btnDualIndBoll",
            signals: "btnDualIndSignals",
            levels: "btnDualIndLevels",
            rsi: "btnDualIndRsi"
        };
        Object.keys(map).forEach(k => {
            const el = document.getElementById(map[k]);
            if (el) el.classList.toggle("active", !!secIndicators[k]);
        });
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
        syncFocusAndDrawerUi();
    }

    window.setFocusedChartPane = function (pane) {
        focusedPane = (pane === "secondary" && isOpen) ? "secondary" : "main";
        syncFocusAndDrawerUi();
    };

    window.openDualSplitIndicators = function () {
        if (!isOpen) return;
        window.setFocusedChartPane("secondary");
        const drawer = document.getElementById("omDrawerIndicators");
        if (drawer && !drawer.classList.contains("open")) {
            if (typeof toggleOmDrawer === "function") toggleOmDrawer("omDrawerIndicators", document.getElementById("btnOmCircleInd"));
            else drawer.classList.add("open");
        }
    };

    window.toggleDualSplitIndicator = function (key) {
        if (!(key in secIndicators)) return;
        secIndicators[key] = !secIndicators[key];
        savePrefs();
        syncFocusAndDrawerUi();
        renderSecondaryIndicators();
        // 重新调整主图容器高度（开启/关闭右图 RSI 副图时）
        requestAnimationFrame(() => {
            const c = document.getElementById("lwDualChartContainer");
            if (secChart && c && c.clientWidth > 0 && c.clientHeight > 0) {
                try { secChart.applyOptions({ width: c.clientWidth, height: c.clientHeight }); } catch (_) {}
            }
        });
    };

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
        secCandle.setData(sorted);
        renderSecondaryIndicators();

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
        if (!isOpen) focusedPane = "main";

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
            if (typeof showToast === "function") showToast("🪟 已开启双图分屏联动（点击左/右图可分别配置指标）");
        } else {
            if (typeof showToast === "function") showToast("已关闭双图分屏，恢复单图全宽");
        }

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
