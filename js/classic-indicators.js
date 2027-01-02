// =========================================================================
// 📊 经典基础指标包 (P1-2) — v139
// 1. 主图锚定 VWAP（每日 UTC+0 重置，机构日内均价线）
// 2. 主图布林带 BOLL(20, 2) 上/中/下轨
// 3. 独立 RSI(14) 副图（含 70 超买 / 30 超卖虚线 + 十字光标联动）
// 4. 自定义三均线参数（默认 EMA10 / EMA15 / MA50，可随时改成 EMA20 / EMA50 / MA200 等）
// =========================================================================
(function () {
    const VWAP_KEY = "quant_show_vwap_v1";
    const BOLL_KEY = "quant_show_boll_v1";
    const RSI_KEY = "quant_show_rsi_subchart_v1";
    const MA_CFG_KEY = "quant_custom_ma_cfg_v1";

    let showVwap = false;
    let showBoll = false;
    let showRsi = false;
    let maConfig = [
        { type: "EMA", period: 10 },
        { type: "EMA", period: 15 },
        { type: "MA", period: 50 }
    ];

    try { showVwap = localStorage.getItem(VWAP_KEY) === "1"; } catch (_) {}
    try { showBoll = localStorage.getItem(BOLL_KEY) === "1"; } catch (_) {}
    try { showRsi = localStorage.getItem(RSI_KEY) === "1"; } catch (_) {}
    try {
        const savedMa = JSON.parse(localStorage.getItem(MA_CFG_KEY) || "null");
        if (Array.isArray(savedMa) && savedMa.length === 3 && savedMa.every(x => x && isFinite(x.period) && x.period >= 2)) {
            maConfig = savedMa.map(x => ({ type: String(x.type || "EMA").toUpperCase() === "MA" ? "MA" : "EMA", period: Math.min(500, Math.max(2, Math.round(Number(x.period)))) }));
        }
    } catch (_) {}

    let vwapSeries = null;
    let bollUpperSeries = null;
    let bollMidSeries = null;
    let bollLowerSeries = null;

    let rsiChart = null;
    let rsiLineSeries = null;
    let rsiResizeObs = null;
    let lastCandles = [];
    let lastRsiMap = new Map();

    function sanitizeSeriesPoints(rows) {
        if (!Array.isArray(rows) || !rows.length) return [];
        const byTime = new Map();
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            if (!r) continue;
            const t = Number(r.time);
            const v = Number(r.value);
            if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
            byTime.set(t, v);
        }
        return Array.from(byTime.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([time, value]) => ({ time, value }));
    }

    function calcEmaArr(vals, period) {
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

    function calcSmaArr(vals, period) {
        const out = [];
        let sum = 0;
        for (let i = 0; i < vals.length; i++) {
            sum += vals[i];
            if (i >= period) sum -= vals[i - period];
            out.push(i >= period - 1 ? sum / period : null);
        }
        return out;
    }

    function computeVwap(candles) {
        const out = [];
        let curDay = null;
        let cumPV = 0;
        let cumV = 0;
        for (let i = 0; i < candles.length; i++) {
            const c = candles[i];
            const dayKey = Math.floor(Number(c.time) / 86400);
            if (dayKey !== curDay) {
                curDay = dayKey;
                cumPV = 0;
                cumV = 0;
            }
            const typical = ((Number(c.high) || 0) + (Number(c.low) || 0) + (Number(c.close) || 0)) / 3;
            const vol = Math.max(0.0001, Number(c.volume) || 1);
            cumPV += typical * vol;
            cumV += vol;
            out.push({ time: c.time, value: cumPV / cumV });
        }
        return out;
    }

    function computeBoll(candles, period = 20, mult = 2) {
        const upper = [], mid = [], lower = [];
        for (let i = 0; i < candles.length; i++) {
            if (i < period - 1) continue;
            let sum = 0;
            for (let j = i - period + 1; j <= i; j++) sum += Number(candles[j].close);
            const mean = sum / period;
            let sq = 0;
            for (let j = i - period + 1; j <= i; j++) {
                const d = Number(candles[j].close) - mean;
                sq += d * d;
            }
            const std = Math.sqrt(sq / period);
            const t = candles[i].time;
            upper.push({ time: t, value: mean + mult * std });
            mid.push({ time: t, value: mean });
            lower.push({ time: t, value: mean - mult * std });
        }
        return { upper, mid, lower };
    }

    function computeRsi(candles, period = 14) {
        const out = [];
        if (candles.length <= period) return out;
        let avgGain = 0, avgLoss = 0;
        for (let i = 1; i <= period; i++) {
            const diff = Number(candles[i].close) - Number(candles[i - 1].close);
            if (diff >= 0) avgGain += diff;
            else avgLoss += -diff;
        }
        avgGain /= period;
        avgLoss /= period;
        const firstRs = avgLoss === 0 ? 100 : avgGain / avgLoss;
        out.push({ time: candles[period].time, value: avgLoss === 0 ? 100 : (100 - 100 / (1 + firstRs)) });

        for (let i = period + 1; i < candles.length; i++) {
            const diff = Number(candles[i].close) - Number(candles[i - 1].close);
            const g = diff > 0 ? diff : 0;
            const l = diff < 0 ? -diff : 0;
            avgGain = (avgGain * (period - 1) + g) / period;
            avgLoss = (avgLoss * (period - 1) + l) / period;
            const rsi = avgLoss === 0 ? 100 : (100 - 100 / (1 + avgGain / avgLoss));
            out.push({ time: candles[i].time, value: rsi });
        }
        return out;
    }

    function syncClassicButtonsUi() {
        const bV = document.getElementById("btnToggleVwap");
        const bB = document.getElementById("btnToggleBoll");
        const bR = document.getElementById("btnSubchartRsi");
        const bM = document.getElementById("btnConfigMaPeriods");
        if (bV) bV.classList.toggle("active", showVwap);
        if (bB) bB.classList.toggle("active", showBoll);
        if (bR) bR.classList.toggle("active", showRsi);
        if (bM) {
            const label = maConfig.map(x => `${x.type === "MA" ? "M" : "E"}${x.period}`).join("/");
            bM.textContent = `⚙️ 均线(${label})`;
        }
    }

    function ensureRsiChart() {
        const container = document.getElementById("lwRsiChartContainer");
        if (!container || typeof LightweightCharts === "undefined") return;
        if (rsiChart) return;

        const p = typeof getChartPalette === "function" ? getChartPalette() : { bg: "#0b0f19", text: "#cbd5e1", grid: "rgba(148,163,184,0.08)" };
        rsiChart = LightweightCharts.createChart(container, {
            width: Math.max(200, container.clientWidth || 600),
            height: Math.max(85, container.clientHeight || 110),
            layout: { background: { type: "solid", color: p.bg }, textColor: p.text, attributionLogo: false },
            grid: {
                vertLines: { color: p.grid, visible: false },
                horzLines: { color: p.grid, visible: true }
            },
            rightPriceScale: { borderColor: "rgba(148,163,184,0.18)" },
            timeScale: { borderColor: "rgba(148,163,184,0.18)", visible: false }
        });

        rsiLineSeries = rsiChart.addLineSeries({
            color: "#a855f7",
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: true
        });
        rsiLineSeries.createPriceLine({ price: 70, color: "rgba(239,68,68,0.65)", lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: "70" });
        rsiLineSeries.createPriceLine({ price: 50, color: "rgba(148,163,184,0.35)", lineWidth: 1, lineStyle: 3, axisLabelVisible: false, title: "" });
        rsiLineSeries.createPriceLine({ price: 30, color: "rgba(16,185,129,0.65)", lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: "30" });

        rsiChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
            if (range && typeof syncAllTimeScalesFrom === "function") syncAllTimeScalesFrom(rsiChart, range);
        });
        rsiChart.subscribeCrosshairMove((param) => {
            if (param && param.time && typeof syncCrosshairAcrossCharts === "function") {
                syncCrosshairAcrossCharts(rsiChart, param.time);
            }
            const valEl = document.getElementById("lwRsiValues");
            if (valEl && param && param.time && lastRsiMap.has(param.time)) {
                const v = lastRsiMap.get(param.time);
                const col = v >= 70 ? "#ef4444" : (v <= 30 ? "#10b981" : "#c084fc");
                valEl.innerHTML = `<span style="color:${col}; font-weight:800;">RSI(14): ${v.toFixed(1)}</span>`;
            }
        });

        if (typeof ResizeObserver !== "undefined") {
            rsiResizeObs = new ResizeObserver(() => {
                if (rsiChart && container.clientWidth > 0 && container.clientHeight > 0) {
                    try { rsiChart.applyOptions({ width: container.clientWidth, height: container.clientHeight }); } catch (_) {}
                }
            });
            rsiResizeObs.observe(container);
        }
    }

    window.destroyClassicRsiSubchart = function () {
        if (rsiResizeObs) { try { rsiResizeObs.disconnect(); } catch (_) {} rsiResizeObs = null; }
        if (rsiChart) { try { rsiChart.remove(); } catch (_) {} rsiChart = null; rsiLineSeries = null; }
    };

    window.getRsiValueAtTime = function (time) {
        if (time && lastRsiMap.has(time)) return lastRsiMap.get(time);
        return null;
    };

    window.syncRsiSubchartCrosshair = function (sourceChart, time) {
        if (!rsiChart || !rsiLineSeries) return;
        const valEl = document.getElementById("lwRsiValues");
        if (!time) {
            if (typeof rsiChart.clearCrosshairPosition === "function") {
                try { rsiChart.clearCrosshairPosition(); } catch (_) {}
            }
            const vals = Array.from(lastRsiMap.values());
            if (valEl && vals.length) {
                const v = vals[vals.length - 1];
                const col = v >= 70 ? "#ef4444" : (v <= 30 ? "#10b981" : "#c084fc");
                valEl.innerHTML = `<span style="color:${col}; font-weight:800;">RSI(14): ${v.toFixed(1)}</span>`;
            }
            return;
        }
        if (lastRsiMap.has(time)) {
            const v = lastRsiMap.get(time);
            if (valEl) {
                const col = v >= 70 ? "#ef4444" : (v <= 30 ? "#10b981" : "#c084fc");
                valEl.innerHTML = `<span style="color:${col}; font-weight:800;">RSI(14): ${v.toFixed(1)}</span>`;
            }
            if (sourceChart !== rsiChart && typeof rsiChart.setCrosshairPosition === "function") {
                try { rsiChart.setCrosshairPosition(v, time, rsiLineSeries); } catch (_) {}
            }
        }
    };

    window.attachClassicIndicatorsToChart = function (chart) {
        if (!chart || typeof chart.addLineSeries !== "function") return;
        vwapSeries = chart.addLineSeries({
            color: "#c084fc",
            lineWidth: 2,
            lineStyle: 2,
            priceLineVisible: false,
            lastValueVisible: true,
            title: "VWAP"
        });
        bollUpperSeries = chart.addLineSeries({
            color: "rgba(56, 189, 248, 0.72)",
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false
        });
        bollMidSeries = chart.addLineSeries({
            color: "rgba(148, 163, 184, 0.65)",
            lineWidth: 1,
            lineStyle: 2,
            priceLineVisible: false,
            lastValueVisible: false
        });
        bollLowerSeries = chart.addLineSeries({
            color: "rgba(56, 189, 248, 0.72)",
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false
        });
    };

    window.applyCustomMaSeriesData = function (candles) {
        if (!Array.isArray(candles) || candles.length < 2) return;
        const closes = candles.map(c => Number(c.close));
        const seriesList = [
            typeof lwEma10Series !== "undefined" ? lwEma10Series : null,
            typeof lwEma15Series !== "undefined" ? lwEma15Series : null,
            typeof lwMa50Series !== "undefined" ? lwMa50Series : null
        ];
        const latestVals = [];
        for (let idx = 0; idx < 3; idx++) {
            const cfg = maConfig[idx];
            const arr = cfg.type === "MA" ? calcSmaArr(closes, cfg.period) : calcEmaArr(closes, cfg.period);
            const s = seriesList[idx];
            if (s) {
                try {
                    s.applyOptions({ title: `${cfg.type}${cfg.period}` });
                    s.setData(sanitizeSeriesPoints(candles.map((c, i) => arr[i] !== null ? { time: c.time, value: arr[i] } : null)));
                } catch (_) {}
            }
            latestVals.push({ label: `${cfg.type}${cfg.period}`, val: arr[arr.length - 1] });
        }
        const maLineEl = document.getElementById("lwMaLine");
        if (maLineEl && latestVals.length === 3) {
            const dec = typeof getActiveSymbolDecimals === "function" ? getActiveSymbolDecimals(closes[closes.length - 1]) : 2;
            const p = typeof getChartPalette === "function" ? getChartPalette() : { ema10: "#facc15", ema15: "#38bdf8", ma50: "#f87171" };
            maLineEl.innerHTML =
                `<span style="color:${p.ema10}; font-weight:700;">${latestVals[0].label}: ${latestVals[0].val !== null ? latestVals[0].val.toFixed(dec) : "--"}</span>` +
                `<span style="color:${p.ema15}; font-weight:700;">${latestVals[1].label}: ${latestVals[1].val !== null ? latestVals[1].val.toFixed(dec) : "--"}</span>` +
                `<span style="color:${p.ma50}; font-weight:800;">${latestVals[2].label}: ${latestVals[2].val !== null ? latestVals[2].val.toFixed(dec) : "--"}</span>`;
        }
    };

    window.updateClassicIndicators = function (candles) {
        if (Array.isArray(candles) && candles.length >= 2) lastCandles = candles;
        syncClassicButtonsUi();
        const suppressed = !!window.isCleanChartView;

        if (vwapSeries) {
            try { vwapSeries.setData((showVwap && !suppressed && lastCandles.length) ? sanitizeSeriesPoints(computeVwap(lastCandles)) : []); } catch (_) {}
        }
        if (bollUpperSeries && bollMidSeries && bollLowerSeries) {
            if (showBoll && !suppressed && lastCandles.length >= 20) {
                const b = computeBoll(lastCandles, 20, 2);
                try {
                    bollUpperSeries.setData(sanitizeSeriesPoints(b.upper));
                    bollMidSeries.setData(sanitizeSeriesPoints(b.mid));
                    bollLowerSeries.setData(sanitizeSeriesPoints(b.lower));
                } catch (_) {}
            } else {
                try {
                    bollUpperSeries.setData([]);
                    bollMidSeries.setData([]);
                    bollLowerSeries.setData([]);
                } catch (_) {}
            }
        }

        const rsiPane = document.getElementById("lwRsiPane");
        const isStrat = (typeof chartEngineMode === "undefined" || chartEngineMode === "STRAT") && !suppressed;
        const activeRsi = showRsi && isStrat;
        if (rsiPane) {
            rsiPane.style.display = activeRsi ? "block" : "none";
            if (activeRsi) {
                const p = typeof getChartPalette === "function" ? getChartPalette() : { bg: "#0b0f19" };
                rsiPane.style.background = p.bg;
                rsiPane.style.height = "112px";
                ensureRsiChart();
                if (rsiChart && rsiLineSeries && lastCandles.length > 15) {
                    const rsiRows = sanitizeSeriesPoints(computeRsi(lastCandles, 14));
                    lastRsiMap = new Map(rsiRows.map(r => [r.time, r.value]));
                    try {
                        rsiLineSeries.setData(rsiRows);
                        if (typeof lwChart !== "undefined" && lwChart) {
                            const r = lwChart.timeScale().getVisibleLogicalRange();
                            if (r) rsiChart.timeScale().setVisibleLogicalRange(r);
                        }
                    } catch (_) {}
                    const last = rsiRows[rsiRows.length - 1];
                    const valEl = document.getElementById("lwRsiValues");
                    if (last && valEl) {
                        const col = last.value >= 70 ? "#ef4444" : (last.value <= 30 ? "#10b981" : "#c084fc");
                        const stateTxt = last.value >= 70 ? "超买区" : (last.value <= 30 ? "超卖区" : "中性区");
                        valEl.innerHTML = `<span style="color:${col}; font-weight:800;">RSI(14): ${last.value.toFixed(1)} · ${stateTxt}</span>`;
                    }
                }
            }
        }
    };

    window.syncClassicRsiRange = function (range) {
        if (showRsi && !window.isCleanChartView && rsiChart && range) {
            try { rsiChart.timeScale().setVisibleLogicalRange(range); } catch (_) {}
        }
    };

    window.toggleVwapIndicator = function (force) {
        showVwap = typeof force === "boolean" ? force : !showVwap;
        try { localStorage.setItem(VWAP_KEY, showVwap ? "1" : "0"); } catch (_) {}
        window.updateClassicIndicators(lastCandles);
        if (typeof showToast === "function") showToast(showVwap ? "📊 已开启主图锚定 VWAP（紫色虚线）" : "已关闭 VWAP");
    };

    window.toggleBollIndicator = function (force) {
        showBoll = typeof force === "boolean" ? force : !showBoll;
        try { localStorage.setItem(BOLL_KEY, showBoll ? "1" : "0"); } catch (_) {}
        window.updateClassicIndicators(lastCandles);
        if (typeof showToast === "function") showToast(showBoll ? "〰️ 已开启布林带 BOLL(20, 2)" : "已关闭布林带");
    };

    window.toggleRsiSubchart = function (force) {
        showRsi = typeof force === "boolean" ? force : !showRsi;
        try { localStorage.setItem(RSI_KEY, showRsi ? "1" : "0"); } catch (_) {}
        window.updateClassicIndicators(lastCandles);
        if (typeof applyCustomChartHeights === "function") applyCustomChartHeights();
        if (typeof showToast === "function") showToast(showRsi ? "📐 已开启底部 RSI(14) 副图" : "已关闭 RSI(14) 副图");
    };

    window.isRsiSubchartEnabled = function () { return showRsi; };
    window.isVwapEnabled = function () { return showVwap; };
    window.isBollEnabled = function () { return showBoll; };
    window.getCustomMaConfig = function () { return maConfig.slice(); };

    window.setCustomMaConfig = function (arr) {
        if (!Array.isArray(arr) || arr.length !== 3) return;
        maConfig = arr.map(x => ({
            type: String(x.type || "EMA").toUpperCase() === "MA" ? "MA" : "EMA",
            period: Math.min(500, Math.max(2, Math.round(Number(x.period) || 10)))
        }));
        try { localStorage.setItem(MA_CFG_KEY, JSON.stringify(maConfig)); } catch (_) {}
        syncClassicButtonsUi();
        if (lastCandles.length) window.applyCustomMaSeriesData(lastCandles);
    };

    window.openCustomMaConfigPrompt = function () {
        const curStr = maConfig.map(x => `${x.type}${x.period}`).join(",");
        const raw = window.prompt(
            "自定义主图 3 条均线（格式如 EMA10,EMA15,MA50 或 EMA20,EMA50,MA200；留空恢复默认）：",
            curStr
        );
        if (raw === null) return;
        const trimmed = raw.trim();
        if (!trimmed) {
            window.setCustomMaConfig([{ type: "EMA", period: 10 }, { type: "EMA", period: 15 }, { type: "MA", period: 50 }]);
            if (typeof showToast === "function") showToast("已恢复默认三均线：EMA10 / EMA15 / MA50");
            return;
        }
        const parts = trimmed.split(/[,，\s/]+/).filter(Boolean);
        if (parts.length !== 3) {
            if (typeof showToast === "function") showToast("格式错误：请输入 3 个均线参数，例如 EMA20,EMA50,MA200");
            return;
        }
        const parsed = [];
        for (const p of parts) {
            const m = p.toUpperCase().match(/^(EMA|MA|SMA|E|M)?(\d{1,3})$/);
            if (!m) {
                if (typeof showToast === "function") showToast(`无法识别均线参数：${p}`);
                return;
            }
            const t = (m[1] === "MA" || m[1] === "SMA" || m[1] === "M") ? "MA" : "EMA";
            const n = parseInt(m[2], 10);
            if (!isFinite(n) || n < 2 || n > 500) {
                if (typeof showToast === "function") showToast("均线周期需在 2~500 之间");
                return;
            }
            parsed.push({ type: t, period: n });
        }
        window.setCustomMaConfig(parsed);
        if (typeof showToast === "function") showToast(`⚙️ 主图均线已更新为 ${parsed.map(x => x.type + x.period).join(" / ")}`);
    };

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", syncClassicButtonsUi, { once: true });
        } else {
            syncClassicButtonsUi();
        }
    }
})();
