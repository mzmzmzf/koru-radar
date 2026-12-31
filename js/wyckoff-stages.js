// 🏛️ 威科夫四阶段 × 三均线状态机插件 (v133 · 清爽实战版 · 低耦合独立模块)
// 与 pinescript/wyckoff_3ema_stages.pine 1:1 对齐：
// 1. 严格基于已收盘 K 线判定四阶段（零重绘）：
//    ① 吸筹 (Accumulation) -> 蓝色支撑箱体（过滤下跌中继假吸筹）
//    ② 拉升 (Markup)       -> 突破放量（默认关闭碎回踩标，减少与三阶回踩重影）
//    ③ 派发 (Distribution) -> 红色阻力箱体 + 高位放量滞涨警告（含下跌中继再派发）
//    ④ 砸盘 (Markdown)     -> 破位放量 + 远离飞刀纪律提示
// 2. 至少横盘 6 根才成箱，图上最多保留最近 2 个大箱体，彻底消灭碎方块

(function () {
    const STORAGE_KEY = "quant_wyckoff_stages_cfg_v2";

    const DEFAULT_CFG = {
        enabled: false,
        ribbonAtrMax: 1.6,      // 三均线粘合带宽上限（× ATR14）
        slopeAtrMax: 0.18,      // 50 MA 走平斜率上限（每根变化 × ATR14）
        rangeLookback: 60,      // 判断相对高低位区间的回看窗口
        volMult: 1.45,          // 放量倍数门槛（× Vol_MA20）
        confirmBars: 2,         // 阶段切换最小连续确认根数
        minZoneBars: 6,         // 最小成箱根数（过滤 3-4 根短暂毛刺）
        showZones: true,        // 显示蓝色吸筹带 / 红色派发带
        showVolMarkers: true,   // 显示 突破放量 / 放量滞涨 / 破位放量
        showPullbacks: false,   // 默认关闭缩量回踩标（避免与三阶回踩重影）
        maxZones: 2             // 图上最多保留最近 2 个大箱体
    };

    const STAGE_META = {
        ACCUM: {
            code: 1,
            name: "① 吸筹 (Accumulation)",
            short: "① 吸筹",
            tip: "50MA走平+三均线粘合 · 底部磨盘，耐心等放量突破",
            bgDark: "rgba(30, 58, 138, 0.92)",
            bgLight: "rgba(37, 99, 235, 0.92)",
            border: "#93c5fd"
        },
        MARKUP: {
            code: 2,
            name: "② 拉升 (Markup)",
            short: "② 拉升",
            tip: "EMA10>EMA15>MA50 多头排列 · 顺势回踩均线，不追单根巨阳",
            bgDark: "rgba(6, 95, 70, 0.92)",
            bgLight: "rgba(5, 150, 105, 0.92)",
            border: "#6ee7b7"
        },
        DISTRIB: {
            code: 3,
            name: "③ 派发 / 再派发 (Distribution)",
            short: "③ 派发",
            tip: "高位滞涨或下跌中继横盘 · 防范假突破与向下破位",
            bgDark: "rgba(146, 64, 14, 0.92)",
            bgLight: "rgba(217, 119, 6, 0.92)",
            border: "#fcd34d"
        },
        MARKDOWN: {
            code: 4,
            name: "④ 砸盘 (Markdown)",
            short: "④ 砸盘",
            tip: "死叉破位放量 · 顺势跌势，严禁接飞刀，空仓观望",
            bgDark: "rgba(153, 27, 27, 0.94)",
            bgLight: "rgba(220, 38, 38, 0.94)",
            border: "#fca5a5"
        }
    };

    let cfg = loadCfg();

    function loadCfg() {
        try {
            const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
            if (raw && typeof raw === "object") return { ...DEFAULT_CFG, ...raw };
        } catch (_) {}
        return { ...DEFAULT_CFG };
    }

    function saveCfg() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
        } catch (_) {}
    }

    function calcEma(values, period) {
        const n = values.length;
        const out = new Array(n).fill(null);
        if (n < period) return out;
        const k = 2 / (period + 1);
        let sum = 0;
        for (let i = 0; i < period; i++) sum += values[i];
        out[period - 1] = sum / period;
        for (let i = period; i < n; i++) {
            out[i] = values[i] * k + out[i - 1] * (1 - k);
        }
        return out;
    }

    function calcSma(values, period) {
        const n = values.length;
        const out = new Array(n).fill(null);
        if (n < period) return out;
        let sum = 0;
        for (let i = 0; i < n; i++) {
            sum += values[i];
            if (i >= period) sum -= values[i - period];
            if (i >= period - 1) out[i] = sum / period;
        }
        return out;
    }

    function calcAtr14(candles) {
        const n = candles.length;
        const atr = new Array(n).fill(null);
        if (n < 2) return atr;
        const period = 14;
        let sum = 0;
        for (let i = 0; i < n; i++) {
            const c = candles[i];
            const prevC = i > 0 ? candles[i - 1].close : c.open;
            const tr = Math.max(c.high - c.low, Math.abs(c.high - prevC), Math.abs(c.low - prevC));
            if (i < period) {
                sum += tr;
                if (i === period - 1) atr[i] = sum / period;
            } else {
                atr[i] = (atr[i - 1] * (period - 1) + tr) / period;
            }
        }
        return atr;
    }

    /**
     * 核心计算引擎：威科夫四阶段 × 三均线状态机（严格基于已收盘 K 线 0..n-2，零重绘）
     */
    window.computeWyckoffStagesEngine = function (candles, customCfg) {
        const cCfg = { ...cfg, ...(customCfg || {}) };
        const empty = {
            enabled: Boolean(cCfg.enabled),
            stage: "ACCUM",
            meta: STAGE_META.ACCUM,
            ribbonAtr: null,
            slopeAtr: null,
            posPct: null,
            zones: [],
            accumZones: [],
            distribZones: [],
            markers: [],
            activeZone: null
        };
        if (!Array.isArray(candles) || candles.length < 72) return empty;

        const n = candles.length;
        const closedEnd = n - 2;
        const closes = candles.map(c => Number(c.close) || 0);
        const vols = candles.map(c => Number(c.vol) || 0);

        const ema10Arr = calcEma(closes, 10);
        const ema15Arr = calcEma(closes, 15);
        const ma50Arr = calcSma(closes, 50);
        const volMa20Arr = calcSma(vols, 20);
        const atrArr = calcAtr14(candles);

        const ribbonAtrMax = Math.max(0.6, Math.min(4.0, Number(cCfg.ribbonAtrMax) || 1.6));
        const slopeAtrMax = Math.max(0.05, Math.min(0.6, Number(cCfg.slopeAtrMax) || 0.18));
        const lookback = Math.max(30, Math.min(180, Math.round(Number(cCfg.rangeLookback) || 60)));
        const volMult = Math.max(1.05, Math.min(3.5, Number(cCfg.volMult) || 1.45));
        const confirmBars = Math.max(1, Math.min(5, Math.round(Number(cCfg.confirmBars) || 2)));
        const minZoneBars = Math.max(4, Math.min(20, Math.round(Number(cCfg.minZoneBars) || 6)));
        const maxZones = Math.max(1, Math.min(4, Math.round(Number(cCfg.maxZones) || 2)));

        let stage = "ACCUM";
        let pendingStage = null;
        let pendingCount = 0;

        const allZones = [];
        let activeZone = null;
        const markers = [];
        let lastMarkerIdx = { BREAKOUT: -99, STALL: -99, BREAKDOWN: -99, PULLBACK: -99 };

        let lastRibbonAtr = null;
        let lastSlopeAtr = null;
        let lastPosPct = null;

        const startIdx = 70;
        for (let i = startIdx; i <= closedEnd; i++) {
            const c = candles[i];
            const ema10 = Number.isFinite(c.ema10) ? c.ema10 : ema10Arr[i];
            const ema15 = Number.isFinite(c.ema15) ? c.ema15 : ema15Arr[i];
            const ma50 = Number.isFinite(c.ma50) ? c.ma50 : ma50Arr[i];
            const ma50Prev5 = Number.isFinite(candles[i - 5].ma50) ? candles[i - 5].ma50 : ma50Arr[i - 5];
            const ma50Prev20 = Number.isFinite(candles[i - 20].ma50) ? candles[i - 20].ma50 : ma50Arr[i - 20];
            const atr = atrArr[i];
            const volMa = volMa20Arr[i];
            if (!Number.isFinite(ema10) || !Number.isFinite(ema15) || !Number.isFinite(ma50) || !Number.isFinite(ma50Prev5) || !Number.isFinite(ma50Prev20) || !Number.isFinite(atr) || atr <= 0) {
                continue;
            }

            const ribbon = Math.max(ema10, ema15, ma50) - Math.min(ema10, ema15, ma50);
            const ribbonAtr = ribbon / atr;
            const slopeAtr = (ma50 - ma50Prev5) / (5 * atr);
            const macroSlopeAtr = (ma50 - ma50Prev20) / (20 * atr);
            // 大趋势下行过滤：MA50 20根趋势仍向下且价格未有效站上 MA50，不允许把半山腰横盘误标成「蓝色吸筹」
            const macroDowntrend = macroSlopeAtr < -0.025 && c.close < ma50 + 0.3 * atr;

            const lbStart = Math.max(0, i - lookback + 1);
            let hh = -Infinity;
            let ll = Infinity;
            for (let k = lbStart; k <= i; k++) {
                if (candles[k].high > hh) hh = candles[k].high;
                if (candles[k].low < ll) ll = candles[k].low;
            }
            const posPct = hh > ll ? (c.close - ll) / (hh - ll) : 0.5;

            lastRibbonAtr = ribbonAtr;
            lastSlopeAtr = slopeAtr;
            lastPosPct = posPct;

            const bullAlign = ema10 > ema15 && ema15 > ma50 && c.close > ma50;
            const bearAlign = ema10 < ema15 && ema15 < ma50 && c.close < ma50;
            const isCompressed = ribbonAtr <= ribbonAtrMax;
            const isFlat = Math.abs(slopeAtr) <= slopeAtrMax;

            const vol = Number(c.vol) || 0;
            const volRatio = (Number.isFinite(volMa) && volMa > 0) ? (vol / volMa) : 1;
            const highVol = volRatio >= volMult;
            const barRange = Math.max(1e-9, c.high - c.low);
            const body = Math.abs(c.close - c.open);
            const upperWick = c.high - Math.max(c.open, c.close);
            const isBullBar = c.close > c.open;
            const isBearBar = c.close < c.open;

            const isStallBar = highVol && posPct >= 0.62 && (
                (body / barRange <= 0.46) ||
                (upperWick / barRange >= 0.38) ||
                (isBearBar && c.close >= ma50)
            );

            // 查找最近已成箱的吸筹/派发参考边界
            let latestAccum = null;
            let latestDistrib = null;
            for (let z = allZones.length - 1; z >= 0; z--) {
                const zn = allZones[z];
                if (!latestAccum && zn.type === "ACCUM" && zn.bars >= minZoneBars) latestAccum = zn;
                if (!latestDistrib && zn.type === "DISTRIB" && zn.bars >= minZoneBars) latestDistrib = zn;
                if (latestAccum && latestDistrib) break;
            }

            const brokeAccumHighVol = Boolean(latestAccum && c.close > latestAccum.high && c.close > ma50 && highVol && isBullBar);
            const brokeDistribLowVol = Boolean(latestDistrib && c.close < latestDistrib.low && c.close < ma50 && highVol && isBearBar);

            let rawStage = stage;
            if ((bullAlign && slopeAtr > 0.035 && (!isCompressed || (latestAccum && c.close > latestAccum.high))) || brokeAccumHighVol) {
                rawStage = "MARKUP";
            } else if ((bearAlign && slopeAtr < -0.035 && (!isCompressed || (latestDistrib && c.close < latestDistrib.low))) || brokeDistribLowVol) {
                rawStage = "MARKDOWN";
            } else if ((isCompressed && isFlat) || (isFlat && Math.abs(c.close - ma50) <= 1.5 * atr)) {
                if (macroDowntrend) {
                    // 下跌通道半山腰横盘 -> 归为再派发警戒，不误标蓝色吸筹
                    rawStage = "DISTRIB";
                } else if (stage === "MARKUP" || stage === "DISTRIB") {
                    rawStage = posPct >= 0.45 ? "DISTRIB" : "ACCUM";
                } else {
                    rawStage = posPct <= 0.55 ? "ACCUM" : "DISTRIB";
                }
            } else if (stage === "MARKUP" && (ema10 <= ema15 || isStallBar) && posPct >= 0.58) {
                rawStage = "DISTRIB";
            } else if (stage === "MARKDOWN" && !macroDowntrend && ema10 >= ema15 && posPct <= 0.45) {
                rawStage = "ACCUM";
            }

            const prevStage = stage;
            const fastSwitch = brokeAccumHighVol || brokeDistribLowVol;

            if (rawStage !== stage) {
                if (fastSwitch) {
                    stage = rawStage;
                    pendingStage = null;
                    pendingCount = 0;
                } else {
                    if (pendingStage === rawStage) pendingCount += 1;
                    else {
                        pendingStage = rawStage;
                        pendingCount = 1;
                    }
                    if (pendingCount >= confirmBars) {
                        stage = rawStage;
                        pendingStage = null;
                        pendingCount = 0;
                    }
                }
            } else {
                pendingStage = null;
                pendingCount = 0;
            }

            // 维护吸筹/派发候选箱体（只有达到 minZoneBars 才会被渲染，防碎框）
            if (stage === "ACCUM" || stage === "DISTRIB") {
                const zoneType = stage;
                if (!activeZone || activeZone.type !== zoneType || (i - activeZone.endIdx) > 10) {
                    activeZone = {
                        type: zoneType,
                        startIdx: i,
                        startTime: c.time,
                        endIdx: i,
                        endTime: c.time,
                        high: c.high,
                        low: c.low,
                        bars: 1,
                        active: true
                    };
                    allZones.push(activeZone);
                } else {
                    activeZone.endIdx = i;
                    activeZone.endTime = c.time;
                    activeZone.high = Math.max(activeZone.high, c.high);
                    activeZone.low = Math.min(activeZone.low, c.low);
                    activeZone.bars += 1;
                }
            } else if (activeZone) {
                activeZone.active = false;
                activeZone = null;
            }

            // 生成核心量价标记（加大间距去重 >=10 根，只留高价值信号）
            if (stage === "MARKUP" && isBullBar && highVol && (i - lastMarkerIdx.BREAKOUT >= 10)) {
                const justEntered = prevStage !== "MARKUP";
                const brokeAccum = latestAccum && c.close > latestAccum.high && candles[i - 1].close <= latestAccum.high * 1.005;
                if (justEntered || brokeAccum) {
                    lastMarkerIdx.BREAKOUT = i;
                    markers.push({
                        kind: "BREAKOUT",
                        barIdx: i,
                        time: c.time,
                        anchorPrice: c.low,
                        text: "▲ 突破放量",
                        volRatio
                    });
                }
            }

            if ((stage === "DISTRIB" || (stage === "MARKUP" && posPct >= 0.72)) && isStallBar && (i - lastMarkerIdx.STALL >= 10)) {
                lastMarkerIdx.STALL = i;
                markers.push({
                    kind: "STALL",
                    barIdx: i,
                    time: c.time,
                    anchorPrice: c.high,
                    text: "⚠️ 放量滞涨",
                    volRatio
                });
            }

            if (stage === "MARKDOWN" && isBearBar && highVol && (i - lastMarkerIdx.BREAKDOWN >= 10)) {
                const justEntered = prevStage !== "MARKDOWN";
                const brokeDistrib = latestDistrib && c.close < latestDistrib.low && candles[i - 1].close >= latestDistrib.low * 0.995;
                if (justEntered || brokeDistrib) {
                    lastMarkerIdx.BREAKDOWN = i;
                    markers.push({
                        kind: "BREAKDOWN",
                        barIdx: i,
                        time: c.time,
                        anchorPrice: c.high,
                        text: "▼ 破位放量",
                        volRatio
                    });
                }
            }

            if (cCfg.showPullbacks && stage === "MARKUP" && bullAlign && (i - lastMarkerIdx.PULLBACK >= 8)) {
                const touchedRibbon = c.low <= ema10 * 1.002 && c.close >= ema15 * 0.998;
                const lowVol = volRatio <= 1.05;
                const notGiantCandle = body <= 1.6 * atr;
                if (touchedRibbon && lowVol && isBullBar && notGiantCandle) {
                    lastMarkerIdx.PULLBACK = i;
                    markers.push({
                        kind: "PULLBACK",
                        barIdx: i,
                        time: c.time,
                        anchorPrice: c.low,
                        text: "◎ 缩量回踩",
                        volRatio
                    });
                }
            }
        }

        const lastBar = candles[n - 1];
        if (activeZone && activeZone.bars >= minZoneBars && lastBar) {
            activeZone.endIdx = n - 1;
            activeZone.endTime = lastBar.time;
        }

        // 只保留满足 minZoneBars 的最近 maxZones 个大箱体，画面极致清爽
        const validZones = allZones.filter(z => z.bars >= minZoneBars).slice(-maxZones);
        const accumZones = validZones.filter(z => z.type === "ACCUM");
        const distribZones = validZones.filter(z => z.type === "DISTRIB");

        return {
            enabled: Boolean(cCfg.enabled),
            stage,
            meta: STAGE_META[stage] || STAGE_META.ACCUM,
            ribbonAtr: lastRibbonAtr,
            slopeAtr: lastSlopeAtr,
            posPct: lastPosPct,
            zones: validZones,
            accumZones,
            distribZones,
            markers: markers.slice(-12),
            activeZone: (activeZone && activeZone.bars >= minZoneBars) ? activeZone : null
        };
    };

    // 主图 Canvas 叠加渲染
    window.drawWyckoffStagesOverlay = function (ctx, isDark, plotW, canvasH) {
        if (!cfg.enabled || !Array.isArray(lwLastDataCache) || lwLastDataCache.length < 72) {
            window.lwLastWyckoffSnapshot = null;
            return;
        }
        const snap = window.computeWyckoffStagesEngine(lwLastDataCache, cfg);
        window.lwLastWyckoffSnapshot = snap;

        if (typeof timeToOverlayX !== "function" || typeof priceToOverlayY !== "function") return;
        const symObj = typeof getActiveSymbolObj === "function" ? getActiveSymbolObj() : null;
        const dec = symObj && Number.isFinite(symObj.dec) ? symObj.dec : 2;

        ctx.save();

        // 1. 绘制最近 2 个大箱体（蓝=吸筹支撑，红=派发/再派发阻力）
        if (cfg.showZones && snap.zones.length) {
            snap.zones.forEach((z) => {
                const x1 = timeToOverlayX(z.startTime);
                const x2 = timeToOverlayX(z.endTime);
                const yTop = priceToOverlayY(z.high);
                const yBot = priceToOverlayY(z.low);
                if (yTop === null || yBot === null) return;
                const left = x1 !== null ? Math.max(0, x1) : 0;
                const right = z.active
                    ? plotW
                    : (x2 !== null ? Math.min(plotW, x2) : plotW);
                if (right <= left + 8) return;
                const boxTop = Math.max(4, Math.min(yTop, yBot));
                const boxH = Math.max(12, Math.abs(yBot - yTop));
                if (boxTop > canvasH - 4 || boxTop + boxH < 4) return;

                const isAccum = z.type === "ACCUM";
                const fillCol = isAccum
                    ? (isDark ? "rgba(59, 130, 246, 0.13)" : "rgba(59, 130, 246, 0.12)")
                    : (isDark ? "rgba(239, 68, 68, 0.13)" : "rgba(239, 68, 68, 0.12)");
                const borderCol = isAccum
                    ? (isDark ? "rgba(96, 165, 250, 0.72)" : "rgba(37, 99, 235, 0.72)")
                    : (isDark ? "rgba(248, 113, 113, 0.72)" : "rgba(220, 38, 38, 0.72)");
                const pillBg = isAccum ? "#2563eb" : "#dc2626";

                ctx.save();
                ctx.fillStyle = fillCol;
                ctx.fillRect(left, boxTop, right - left, boxH);

                ctx.strokeStyle = borderCol;
                ctx.lineWidth = z.active ? 1.5 : 1.1;
                ctx.setLineDash(z.active ? [] : [5, 4]);
                ctx.beginPath();
                ctx.moveTo(left, boxTop);
                ctx.lineTo(right, boxTop);
                ctx.moveTo(left, boxTop + boxH);
                ctx.lineTo(right, boxTop + boxH);
                ctx.stroke();

                const dModeZone = typeof window.getSignalDensityMode === "function" ? window.getSignalDensityMode() : "recent";
                if (dModeZone !== "hidden") {
                    ctx.setLineDash([]);
                    ctx.globalAlpha = 0.9;
                    ctx.font = "700 8.5px -apple-system, BlinkMacSystemFont, monospace";
                    ctx.textBaseline = "middle";
                    const lbl = isAccum
                        ? `① 吸筹支撑区 ${z.low.toFixed(dec)}–${z.high.toFixed(dec)}`
                        : `③ 派发阻力区 ${z.low.toFixed(dec)}–${z.high.toFixed(dec)}`;
                    const tw = ctx.measureText(lbl).width;
                    const pillW = Math.ceil(tw + 9);
                    const pillH = 14;
                    const lx = Math.max(left + 4, Math.min(plotW - pillW - 6, right - pillW - 6));
                    const ly = isAccum
                        ? Math.min(canvasH - pillH - 4, boxTop + boxH - pillH - 3)
                        : Math.max(4, boxTop + 3);
                    ctx.fillStyle = pillBg;
                    ctx.beginPath();
                    if (ctx.roundRect) ctx.roundRect(lx, ly, pillW, pillH, 3.5);
                    else ctx.rect(lx, ly, pillW, pillH);
                    ctx.fill();
                    ctx.fillStyle = "#ffffff";
                    ctx.fillText(lbl, lx + 4.5, ly + pillH / 2 + 0.5);
                    if (Array.isArray(window.__lwSharedPillBoxes)) window.__lwSharedPillBoxes.push({ x: lx, y: ly, w: pillW, h: pillH });
                }
                ctx.restore();
            });
        }

        // 2. 绘制核心量价标记
        const densityMode = typeof window.getSignalDensityMode === "function" ? window.getSignalDensityMode() : "recent";
        if (cfg.showVolMarkers && densityMode !== "hidden" && snap.markers.length) {
            const placedBoxes = window.__lwSharedPillBoxes || (window.__lwSharedPillBoxes = []);
            ctx.save();
            ctx.globalAlpha = 0.92;
            ctx.font = "700 8.5px -apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif";
            ctx.textBaseline = "middle";
            for (const m of snap.markers) {
                if (m.kind === "PULLBACK" && !cfg.showPullbacks) continue;
                if (densityMode === "minimal" && m.kind !== "BREAKOUT" && m.kind !== "BREAKDOWN") continue;
                if (densityMode !== "all" && typeof window.isTimestampInRecentWindow === "function" && !window.isTimestampInRecentWindow(m.time, densityMode === "minimal" ? 18 : 40)) continue;
                const x = timeToOverlayX(m.time);
                const ay = priceToOverlayY(m.anchorPrice);
                if (x === null || ay === null || x < 8 || x > plotW - 8) continue;

                const isBelow = (m.kind === "BREAKOUT" || m.kind === "PULLBACK");
                const bgCol = m.kind === "BREAKOUT"
                    ? "#059669"
                    : (m.kind === "STALL" ? "#d97706" : (m.kind === "BREAKDOWN" ? "#dc2626" : "#0284c7"));
                const tw = ctx.measureText(m.text).width;
                const pillW = Math.ceil(tw + 9);
                const pillH = 14;
                const bx = Math.max(4, Math.min(plotW - pillW - 4, Math.round(x - pillW / 2)));
                let by = isBelow ? Math.round(ay + 14) : Math.round(ay - pillH - 14);

                for (let attempt = 0; attempt < 6; attempt++) {
                    const hit = placedBoxes.some(b =>
                        bx < b.x + b.w + 4 && bx + pillW + 4 > b.x &&
                        by < b.y + b.h + 4 && by + pillH + 4 > b.y
                    );
                    if (!hit) break;
                    by += isBelow ? (pillH + 4) : -(pillH + 4);
                }
                by = Math.max(8, Math.min(canvasH - pillH - 8, by));
                placedBoxes.push({ x: bx, y: by, w: pillW, h: pillH });

                ctx.strokeStyle = bgCol;
                ctx.lineWidth = 1.2;
                ctx.setLineDash([2, 2]);
                ctx.beginPath();
                ctx.moveTo(x, isBelow ? ay + 3 : ay - 3);
                ctx.lineTo(x, isBelow ? by : by + pillH);
                ctx.stroke();

                ctx.setLineDash([]);
                ctx.fillStyle = bgCol;
                ctx.beginPath();
                if (ctx.roundRect) ctx.roundRect(bx, by, pillW, pillH, 5);
                else ctx.rect(bx, by, pillW, pillH);
                ctx.fill();
                ctx.strokeStyle = "rgba(255,255,255,0.85)";
                ctx.lineWidth = 1;
                ctx.stroke();

                ctx.fillStyle = "#ffffff";
                ctx.fillText(m.text, bx + 4.5, by + pillH / 2 + 0.5);
            }
            ctx.restore();
        }

        // 3. 左上角威科夫阶段 HUD 浮条（自动避开 1-2-3 反转浮条）
        const rev123On = typeof window.isReversal123Enabled === "function" && window.isReversal123Enabled();
        const hudY = rev123On ? 42 : 10;
        const meta = snap.meta;
        const metricTxt = Number.isFinite(snap.ribbonAtr) && Number.isFinite(snap.posPct)
            ? `带宽 ${snap.ribbonAtr.toFixed(1)}×ATR · 位阶 ${Math.round(snap.posPct * 100)}%`
            : "";
        const hudText = `🏛️ 威科夫 ${meta.name}  |  ${meta.tip}${metricTxt ? "  |  " + metricTxt : ""}`;
        if (window.__lwTopHudSummary) {
            window.__lwTopHudSummary.wyckoff = {
                text: hudText,
                stage: snap.stage,
                tone: snap.stage === "MARKUP" ? "emerald" : (snap.stage === "MARKDOWN" ? "red" : (snap.stage === "DISTRIBUTION" ? "amber" : "cyan"))
            };
        }
        if (typeof window.isMobileCompactHudActive === "function" && window.isMobileCompactHudActive()) {
            ctx.restore();
            return;
        }

        ctx.save();
        ctx.setLineDash([]);
        ctx.font = "800 11.5px -apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif";
        ctx.textBaseline = "middle";
        const rightReservedW = Number(window.__lwTopRightHudWidth) || 0;
        const maxLeftW = Math.max(180, plotW - rightReservedW - 24);
        const hudW = Math.min(maxLeftW, Math.ceil(ctx.measureText(hudText).width + 22));
        const hudH = 26;
        const hudX = 10;

        ctx.shadowColor = "rgba(15, 23, 42, 0.22)";
        ctx.shadowBlur = 8;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = isDark ? meta.bgDark : meta.bgLight;
        ctx.strokeStyle = meta.border;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(hudX, hudY, hudW, hudH, 7);
        else ctx.rect(hudX, hudY, hudW, hudH);
        ctx.fill();
        ctx.shadowColor = "transparent";
        ctx.stroke();

        ctx.fillStyle = "#ffffff";
        ctx.fillText(hudText, hudX + 11, hudY + hudH / 2 + 0.5, hudW - 22);
        ctx.restore();

        ctx.restore();
    };

    // ==================== 开关与参数面板控制 API ====================
    window.isWyckoffStagesEnabled = function () {
        return Boolean(cfg.enabled);
    };

    window.syncWyckoffStagesSettingsUI = function () {
        const btn = document.getElementById("btnToggleWyckoffStages");
        if (btn) btn.classList.toggle("active", Boolean(cfg.enabled));
        const bar = document.getElementById("wyckoffSettingsBar");
        if (bar) bar.style.display = cfg.enabled ? "flex" : "none";

        const ribEl = document.getElementById("wyckoffRibbonAtr");
        if (ribEl) ribEl.value = String(cfg.ribbonAtrMax);
        const lbEl = document.getElementById("wyckoffLookback");
        if (lbEl) lbEl.value = String(cfg.rangeLookback);
        const volEl = document.getElementById("wyckoffVolMult");
        if (volEl) volEl.value = String(cfg.volMult);
        const zEl = document.getElementById("wyckoffShowZones");
        if (zEl) zEl.checked = Boolean(cfg.showZones);
        const mEl = document.getElementById("wyckoffShowMarkers");
        if (mEl) mEl.checked = Boolean(cfg.showVolMarkers);
        const pEl = document.getElementById("wyckoffShowPullbacks");
        if (pEl) pEl.checked = Boolean(cfg.showPullbacks);
    };

    window.toggleWyckoffStagesEngine = function (forceState) {
        cfg.enabled = typeof forceState === "boolean" ? forceState : !cfg.enabled;
        saveCfg();
        window.syncWyckoffStagesSettingsUI();
        if (typeof renderDrawOverlay === "function") renderDrawOverlay();
        if (typeof showToast === "function") {
            showToast(cfg.enabled
                ? "🏛️ 已开启【威科夫四阶段 × 三均线状态机】（清爽版：过滤假吸筹+最多2箱体）"
                : "已关闭威科夫四阶段指标");
        }
    };

    window.updateWyckoffStagesSettingsFromUI = function () {
        const ribEl = document.getElementById("wyckoffRibbonAtr");
        const lbEl = document.getElementById("wyckoffLookback");
        const volEl = document.getElementById("wyckoffVolMult");
        const zEl = document.getElementById("wyckoffShowZones");
        const mEl = document.getElementById("wyckoffShowMarkers");
        const pEl = document.getElementById("wyckoffShowPullbacks");

        if (ribEl) cfg.ribbonAtrMax = Math.max(0.6, Math.min(4.0, Number(ribEl.value) || 1.6));
        if (lbEl) cfg.rangeLookback = Math.max(30, Math.min(180, Math.round(Number(lbEl.value) || 60)));
        if (volEl) cfg.volMult = Math.max(1.05, Math.min(3.5, Number(volEl.value) || 1.45));
        if (zEl) cfg.showZones = Boolean(zEl.checked);
        if (mEl) cfg.showVolMarkers = Boolean(mEl.checked);
        if (pEl) cfg.showPullbacks = Boolean(pEl.checked);

        saveCfg();
        if (typeof renderDrawOverlay === "function") renderDrawOverlay();
        if (typeof showToast === "function") showToast("🏛️ 已更新威科夫四阶段参数");
    };

    window.copyWyckoffPineScript = async function () {
        try {
            const res = await fetch(`./pinescript/wyckoff_3ema_stages.pine?t=${Date.now()}`, { cache: "no-store" });
            if (!res.ok) throw new Error("fetch failed");
            const code = await res.text();
            await navigator.clipboard.writeText(code);
            if (typeof showToast === "function") showToast("📋 已复制清爽实战版 Pine Script v5（右下角面板 + 防假吸筹 + 最多2大箱体）");
        } catch (e) {
            if (typeof showToast === "function") showToast("⚠️ 请直接打开仓库 pinescript/wyckoff_3ema_stages.pine 复制");
        }
    };

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", () => window.syncWyckoffStagesSettingsUI(), { once: true });
        } else {
            window.syncWyckoffStagesSettingsUI();
        }
    }
})();
