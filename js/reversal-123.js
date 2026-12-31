// 📐 1-2-3 底部反转状态机 + 自动颈线横线 + 防地板加空刹车 (v125 · 低耦合独立模块)
// 职责：
// 1. 四步状态机：阶段0(寻底L1) -> 阶段1(首次反弹见顶H1) -> 阶段2(二次踩底验真L2>=L1) -> 阶段3(阳线放量突破H1打出「▲ 破前高反转」)
// 2. 自动颈线横线（活跃延伸 / 突破锁定 / 跌破L1自动虚线弱化）+ 局部摆动参考线 + 可配置关键水平线（跌破自动切支撑/阻力样式）
// 3. 防地板加空刹车（本周期 + 4倍高周期支撑区 + RSI/下影线动能衰减检测）+ 联动现有触价提醒中心提醒空单止盈锁利

(function () {
    const CFG_STORAGE_KEY = "quant_reversal_123_cfg_v1";
    const LEVELS_STORAGE_KEY = "quant_reversal_123_levels_v1";

    const DEFAULT_CFG = {
        enabled: false,
        pivotLen: 3,            // 局部波段高点 H1 确认左右窗口（默认 3 根）
        retracePct: 25,         // 有效二次踩底回踩幅度阈值（默认 25% of H1-L1）
        minBounceAtr: 0.8,      // H1 - L1 最小反弹空间（ATR 倍数，过滤贴地毛刺）
        minVolRatio: 0.9,       // 突破 K 线基础量能门槛（× Vol_MA20）
        showSwingRefs: true,    // 显示局部摆动高低点参考横线
        showFixedLevels: true,  // 显示用户配置的固定关键水平线
        showFloorBrake: true,   // 显示防地板加空刹车提示
        alertLinkage: true,     // 破前高反转 / 地板刹车联动提醒中心
        maxHistoryLines: 4      // 历史保留颈线数量上限（防画面杂乱）
    };

    let cfg = loadCfg();
    let fixedLevelsMap = loadFixedLevelsMap();
    const firedAlertKeys = new Set();

    function loadCfg() {
        try {
            const raw = JSON.parse(localStorage.getItem(CFG_STORAGE_KEY) || "null");
            if (raw && typeof raw === "object") {
                return { ...DEFAULT_CFG, ...raw };
            }
        } catch (_) {}
        return { ...DEFAULT_CFG };
    }

    function saveCfg() {
        try {
            localStorage.setItem(CFG_STORAGE_KEY, JSON.stringify(cfg));
        } catch (_) {}
    }

    function loadFixedLevelsMap() {
        try {
            const raw = JSON.parse(localStorage.getItem(LEVELS_STORAGE_KEY) || "{}");
            return (raw && typeof raw === "object") ? raw : {};
        } catch (_) {}
        return {};
    }

    function saveFixedLevelsMap() {
        try {
            localStorage.setItem(LEVELS_STORAGE_KEY, JSON.stringify(fixedLevelsMap));
        } catch (_) {}
    }

    function getActiveSymKeySafe() {
        if (typeof getCurrentSymKey === "function") return String(getCurrentSymKey() || "BTC");
        return "BTC";
    }

    function getActiveIntervalSafe() {
        return (typeof tvInterval !== "undefined" && tvInterval) ? String(tvInterval) : "15";
    }

    function parseFixedLevelsForSymbol(symKey) {
        const raw = String(fixedLevelsMap[symKey] || "").trim();
        if (!raw) return [];
        return raw
            .split(/[,，\s;；]+/)
            .map(s => Number(s.trim()))
            .filter(v => Number.isFinite(v) && v > 0)
            .slice(0, 8);
    }

    function calcAtr14(candles) {
        const n = candles.length;
        const atr = new Array(n).fill(null);
        if (n < 2) return atr;
        let sum = 0;
        const period = 14;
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

    function calcVolMa20(candles) {
        const n = candles.length;
        const ma = new Array(n).fill(null);
        let sum = 0;
        const period = 20;
        for (let i = 0; i < n; i++) {
            sum += (Number(candles[i].vol) || 0);
            if (i >= period) sum -= (Number(candles[i - period].vol) || 0);
            if (i >= period - 1) ma[i] = sum / period;
        }
        return ma;
    }

    function calcRsi14(candles, period = 14) {
        const n = candles.length;
        const rsi = new Array(n).fill(null);
        if (n <= period) return rsi;
        let avgGain = 0, avgLoss = 0;
        for (let i = 1; i <= period; i++) {
            const diff = candles[i].close - candles[i - 1].close;
            if (diff >= 0) avgGain += diff;
            else avgLoss += -diff;
        }
        avgGain /= period;
        avgLoss /= period;
        rsi[period] = avgLoss === 0 ? 100 : (100 - 100 / (1 + avgGain / avgLoss));
        for (let i = period + 1; i < n; i++) {
            const diff = candles[i].close - candles[i - 1].close;
            const gain = diff > 0 ? diff : 0;
            const loss = diff < 0 ? -diff : 0;
            avgGain = (avgGain * (period - 1) + gain) / period;
            avgLoss = (avgLoss * (period - 1) + loss) / period;
            rsi[i] = avgLoss === 0 ? 100 : (100 - 100 / (1 + avgGain / avgLoss));
        }
        return rsi;
    }

    // 合成 4 倍高周期（如 15m -> 1H）最近支撑/阻力参考
    function computeHtfSupportContext(candles) {
        const n = candles.length;
        if (n < 32) return { htfSupport: null, htfAtr: null, htfResist: null };
        const dt = Math.abs(candles[n - 1].time - candles[n - 2].time) || 900;
        const useHourlyBucket = dt >= 800 && dt <= 1000;
        const htfBars = [];
        for (let i = 0; i < n - 1; i++) {
            const c = candles[i];
            const key = useHourlyBucket ? Math.floor(c.time / 3600) : Math.floor(i / 4);
            if (!htfBars.length || htfBars[htfBars.length - 1].key !== key) {
                htfBars.push({ key, open: c.open, high: c.high, low: c.low, close: c.close });
            } else {
                const last = htfBars[htfBars.length - 1];
                last.high = Math.max(last.high, c.high);
                last.low = Math.min(last.low, c.low);
                last.close = c.close;
            }
        }
        const m = htfBars.length;
        if (m < 8) return { htfSupport: null, htfAtr: null, htfResist: null };
        const htfAtrArr = calcAtr14(htfBars);
        const htfAtr = htfAtrArr[m - 1] || (htfBars[m - 1].high - htfBars[m - 1].low);
        const lookback = Math.min(24, m - 1);
        let htfLow = Infinity;
        let htfHigh = -Infinity;
        for (let j = m - lookback; j < m; j++) {
            if (htfBars[j].low < htfLow) htfLow = htfBars[j].low;
            if (htfBars[j].high > htfHigh) htfHigh = htfBars[j].high;
        }
        return {
            htfSupport: Number.isFinite(htfLow) ? htfLow : null,
            htfResist: Number.isFinite(htfHigh) ? htfHigh : null,
            htfAtr: Number.isFinite(htfAtr) && htfAtr > 0 ? htfAtr : null
        };
    }

    /**
     * 核心计算引擎：1-2-3 底部反转四步状态机 + 颈线 + 局部摆动参考线 + 防地板加空刹车
     * 为避免实时未收盘 K 线闪烁，主状态机默认只基于已收盘 K 线 (0 .. n-2) 推进状态，
     * 并在最新实时 K 线 (n-1) 上做只读预览（不提前发出已确认破前高反转信号）。
     */
    window.computeReversal123Engine = function (candles, customCfg) {
        const cCfg = { ...cfg, ...(customCfg || {}) };
        const empty = {
            enabled: Boolean(cCfg.enabled),
            stage: 0,
            stageLabel: "阶段0 · 寻底观察",
            activeNeckline: null,
            necklines: [],
            breakoutMarkers: [],
            swingRefLines: [],
            fixedLevels: [],
            floorShortBrake: { active: false, level: "NONE", text: "", detail: "" },
            latestBreakout: null,
            livePreview: null
        };
        if (!Array.isArray(candles) || candles.length < 35) return empty;

        const n = candles.length;
        const closedEnd = n - 2; // 严格使用已收盘 K 线推进状态，防止实时未收盘柱反复闪烁
        const pivotLen = Math.max(2, Math.min(8, Math.round(Number(cCfg.pivotLen) || 3)));
        const retraceRatioReq = Math.max(0.10, Math.min(0.70, (Number(cCfg.retracePct) || 25) / 100));
        const minBounceAtr = Math.max(0.3, Math.min(3.0, Number(cCfg.minBounceAtr) || 0.8));
        const minVolRatio = Math.max(0.5, Math.min(2.0, Number(cCfg.minVolRatio) || 0.9));
        const maxHistoryLines = Math.max(1, Math.min(8, Math.round(Number(cCfg.maxHistoryLines) || 4)));

        const atrArr = calcAtr14(candles);
        const volMaArr = calcVolMa20(candles);
        const rsiArr = calcRsi14(candles, 14);

        // 识别局部摆动高/低点（用于 H1 确认与局部参考横线）
        const isPivotHigh = (idx) => {
            if (idx - pivotLen < 0 || idx + pivotLen > closedEnd) return false;
            const h = candles[idx].high;
            for (let k = idx - pivotLen; k <= idx + pivotLen; k++) {
                if (k === idx) continue;
                if (candles[k].high > h) return false;
                if (k < idx && candles[k].high >= h) return false;
            }
            return true;
        };

        const isPivotLow = (idx) => {
            if (idx - pivotLen < 0 || idx + pivotLen > closedEnd) return false;
            const l = candles[idx].low;
            for (let k = idx - pivotLen; k <= idx + pivotLen; k++) {
                if (k === idx) continue;
                if (candles[k].low < l) return false;
                if (k < idx && candles[k].low <= l) return false;
            }
            return true;
        };

        // 辅助：判断 idx 处是否处于下跌语境（位于 MA50 下方，或过去 12 根内曾位于 MA50 下方）
        const isBearContext = (idx) => {
            const c = candles[idx];
            if (Number.isFinite(c.ma50) && c.close < c.ma50) return true;
            if (Number.isFinite(c.ema15) && Number.isFinite(c.ma50) && c.ema15 < c.ma50) return true;
            const start = Math.max(0, idx - 12);
            for (let k = start; k <= idx; k++) {
                if (Number.isFinite(candles[k].ma50) && candles[k].close < candles[k].ma50) return true;
            }
            return false;
        };

        // 状态机变量
        // stage: 0 = SEEK_L1 (寻底), 1 = WAIT_H1 (反弹寻顶), 2 = RETEST_L2 (二次踩底验真)
        let stage = 0;
        let l1Price = null, l1Idx = -1, l1Time = null;
        let h1Price = null, h1Idx = -1, h1Time = null;
        let l2Price = null, l2Idx = -1, l2Time = null;
        let retestValid = false;
        let currentNeckline = null;

        const necklines = [];
        const breakoutMarkers = [];
        const recentPivotHighs = [];
        const recentPivotLows = [];

        for (let i = 20; i <= closedEnd; i++) {
            const c = candles[i];
            const atr = atrArr[i];
            const volMa = volMaArr[i];
            if (!Number.isFinite(atr) || atr <= 0) continue;

            // 记录局部摆动高/低点（滞后 pivotLen 根确认，无未来函数）
            const pvIdx = i - pivotLen;
            if (pvIdx >= 20) {
                if (isPivotHigh(pvIdx)) {
                    recentPivotHighs.push({ idx: pvIdx, time: candles[pvIdx].time, price: candles[pvIdx].high });
                    if (recentPivotHighs.length > 6) recentPivotHighs.shift();
                }
                if (isPivotLow(pvIdx)) {
                    recentPivotLows.push({ idx: pvIdx, time: candles[pvIdx].time, price: candles[pvIdx].low });
                    if (recentPivotLows.length > 6) recentPivotLows.shift();
                }
            }

            const bearCtx = isBearContext(i);

            // ========== 阶段 0：寻底 L1 ==========
            if (stage === 0) {
                if (!bearCtx) {
                    l1Price = null; l1Idx = -1; l1Time = null;
                    continue;
                }
                if (l1Price === null || c.low < l1Price) {
                    l1Price = c.low;
                    l1Idx = i;
                    l1Time = c.time;
                } else if (i > l1Idx && c.close > c.open && (c.high - l1Price) >= minBounceAtr * 0.55 * atr) {
                    // 出现向上反弹启动迹象，切入阶段 1 等待局部高点 H1 成形
                    stage = 1;
                }
                continue;
            }

            // ========== 阶段 1：首次反弹见顶 H1 ==========
            if (stage === 1) {
                // 反弹尚未成顶就先跌破 L1 -> 刷新 L1，继续寻底
                if (c.low < l1Price) {
                    l1Price = c.low;
                    l1Idx = i;
                    l1Time = c.time;
                    stage = 0;
                    continue;
                }
                // 检测在 L1 之后确认的局部波段高点 H1
                if (pvIdx > l1Idx && isPivotHigh(pvIdx)) {
                    const candH1 = candles[pvIdx].high;
                    if (candH1 > l1Price && (candH1 - l1Price) >= minBounceAtr * atr) {
                        h1Price = candH1;
                        h1Idx = pvIdx;
                        h1Time = candles[pvIdx].time;
                        l2Price = c.low;
                        l2Idx = i;
                        l2Time = c.time;
                        // 扫描从 h1Idx+1 到当前 i 的最低点作为初始 L2
                        let brokeL1 = false;
                        for (let k = h1Idx + 1; k <= i; k++) {
                            if (candles[k].low < l1Price) {
                                l1Price = candles[k].low;
                                l1Idx = k;
                                l1Time = candles[k].time;
                                brokeL1 = true;
                            } else if (candles[k].low < l2Price) {
                                l2Price = candles[k].low;
                                l2Idx = k;
                                l2Time = candles[k].time;
                            }
                        }
                        if (brokeL1) {
                            h1Price = null; h1Idx = -1; h1Time = null;
                            l2Price = null; l2Idx = -1; l2Time = null;
                            stage = 1;
                            continue;
                        }
                        const span = h1Price - l1Price;
                        retestValid = span > 0 && ((h1Price - l2Price) / span) >= retraceRatioReq;
                        currentNeckline = {
                            h1Price,
                            h1Idx,
                            h1Time,
                            l1Price,
                            l1Idx,
                            l1Time,
                            l2Price,
                            l2Idx,
                            l2Time,
                            endIdx: closedEnd,
                            endTime: candles[closedEnd].time,
                            status: retestValid ? "RETEST_OK" : "PENDING",
                            retestValid
                        };
                        necklines.push(currentNeckline);
                        stage = 2;
                    }
                }
                continue;
            }

            // ========== 阶段 2：二次踩底验真 (L2 >= L1) & 阶段 3：放量突破前高 H1 ==========
            if (stage === 2 && currentNeckline) {
                // 2A. 跌破 L1 -> 踩底失败，下跌未完：自动作废/弱化当前颈线，新低作为 L1 回到阶段 1
                if (c.low < l1Price) {
                    currentNeckline.status = "FAILED";
                    currentNeckline.endIdx = i;
                    currentNeckline.endTime = c.time;
                    currentNeckline = null;

                    l1Price = c.low;
                    l1Idx = i;
                    l1Time = c.time;
                    h1Price = null; h1Idx = -1; h1Time = null;
                    l2Price = null; l2Idx = -1; l2Time = null;
                    retestValid = false;
                    stage = 1;
                    continue;
                }

                // 2B. 更新二次踩底低点 L2 并校验回踩比例
                if (l2Price === null || c.low < l2Price) {
                    l2Price = c.low;
                    l2Idx = i;
                    l2Time = c.time;
                    currentNeckline.l2Price = l2Price;
                    currentNeckline.l2Idx = l2Idx;
                    currentNeckline.l2Time = l2Time;
                }
                const span = h1Price - l1Price;
                const curRetrace = span > 0 ? (h1Price - l2Price) / span : 0;
                if (!retestValid && curRetrace >= retraceRatioReq) {
                    retestValid = true;
                    currentNeckline.retestValid = true;
                    currentNeckline.status = "RETEST_OK";
                }

                // 若踩底尚未有效就被新高直接拉过 H1（单波直拉非 1-2-3 结构），抬升 H1 颈线继续等有效回踩
                if (!retestValid && c.high > h1Price) {
                    h1Price = c.high;
                    h1Idx = i;
                    h1Time = c.time;
                    currentNeckline.h1Price = h1Price;
                    currentNeckline.h1Idx = h1Idx;
                    currentNeckline.h1Time = h1Time;
                    l2Price = c.low;
                    l2Idx = i;
                    l2Time = c.time;
                    continue;
                }

                // 3. 阶段 3：有效踩底后，阳线收盘站上 H1 + 站稳 EMA10/15 + 基础量能配合
                const ema10 = c.ema10;
                const ema15 = c.ema15;
                const emaHold = Number.isFinite(ema10) && Number.isFinite(ema15)
                    ? (c.close >= Math.min(ema10, ema15))
                    : true;
                const volOk = !Number.isFinite(volMa) || volMa <= 0 || !Number.isFinite(c.vol) || c.vol <= 0
                    ? true
                    : (c.vol >= volMa * minVolRatio);

                if (retestValid && c.close > c.open && c.close > h1Price && emaHold && volOk) {
                    currentNeckline.status = "BROKEN";
                    currentNeckline.endIdx = i;
                    currentNeckline.endTime = c.time;
                    currentNeckline.breakoutPrice = c.close;

                    breakoutMarkers.push({
                        barIdx: i,
                        time: c.time,
                        price: c.close,
                        anchorPrice: c.low,
                        h1Price,
                        l1Price,
                        l2Price,
                        retracePct: Math.round(curRetrace * 100),
                        text: "▲ 破前高反转"
                    });

                    // 重置状态机等待下一轮循环
                    currentNeckline = null;
                    l1Price = null; l1Idx = -1; l1Time = null;
                    h1Price = null; h1Idx = -1; h1Time = null;
                    l2Price = null; l2Idx = -1; l2Time = null;
                    retestValid = false;
                    stage = 0;
                }
            }
        }

        // 若仍有活跃颈线，将其右端延伸至最新一根 K 线
        if (currentNeckline) {
            currentNeckline.endIdx = n - 1;
            currentNeckline.endTime = candles[n - 1].time;
        }

        // 最新实时 K 线（未收盘）只读预览：若接近或盘中突破 H1，给出“形成中”提示但不提前写死突破
        const lastBar = candles[n - 1];
        const prevClosed = candles[closedEnd];
        let livePreview = null;
        if (currentNeckline && currentNeckline.retestValid && lastBar.close > currentNeckline.h1Price) {
            livePreview = {
                type: "FORMING_BREAKOUT",
                text: `⏳ 盘中上破颈线 ${currentNeckline.h1Price.toFixed(2)}（待收盘确认）`
            };
        }

        // 局部摆动高低点参考横线（最多保留最近 1 个局部高 + 1 个局部低，避免画面杂乱）
        const swingRefLines = [];
        if (cCfg.showSwingRefs) {
            const latestPh = recentPivotHighs[recentPivotHighs.length - 1];
            const latestPl = recentPivotLows[recentPivotLows.length - 1];
            if (latestPh) {
                const flippedSupport = prevClosed.close > latestPh.price;
                swingRefLines.push({
                    kind: "SWING_H",
                    label: flippedSupport ? "局部前高(转撑)" : "局部前高",
                    price: latestPh.price,
                    startTime: latestPh.time,
                    endTime: lastBar.time,
                    broken: flippedSupport
                });
            }
            if (latestPl) {
                const brokenDown = prevClosed.close < latestPl.price;
                swingRefLines.push({
                    kind: "SWING_L",
                    label: brokenDown ? "局部前低(转压)" : "局部前低",
                    price: latestPl.price,
                    startTime: latestPl.time,
                    endTime: lastBar.time,
                    broken: brokenDown
                });
            }
        }

        // 固定关键水平线（收盘跌破自动切虚线/红阻力，站上为绿实线支撑）
        const symKey = getActiveSymKeySafe();
        const fixedLevels = cCfg.showFixedLevels
            ? parseFixedLevelsForSymbol(symKey).map(lv => {
                const isSupport = prevClosed.close >= lv;
                return {
                    price: lv,
                    isSupport,
                    label: isSupport ? `关键支撑 ${lv}` : `跌破转压 ${lv}`
                };
            })
            : [];

        // ========== 核心功能 3：防地板加空刹车（本周期 + 高一档周期支撑 + 动能衰减） ==========
        const lastAtr = atrArr[closedEnd] || atrArr[n - 1] || 0;
        const lastRsi = rsiArr[closedEnd];
        const prevRsi = rsiArr[Math.max(0, closedEnd - 1)];
        const htfCtx = computeHtfSupportContext(candles);

        // 汇总近期有效支撑位候选（L1 / L2 / 局部前低 / 固定支撑 / SMC 需求块上沿 / 4x高周期低点）
        const supportCandidates = [];
        if (Number.isFinite(l1Price)) supportCandidates.push({ name: "L1底", price: l1Price, tf: "LTF" });
        if (Number.isFinite(l2Price) && retestValid) supportCandidates.push({ name: "L2踩底", price: l2Price, tf: "LTF" });
        if (recentPivotLows.length) {
            const pl = recentPivotLows[recentPivotLows.length - 1];
            supportCandidates.push({ name: "局部低点", price: pl.price, tf: "LTF" });
        }
        if (Number.isFinite(htfCtx.htfSupport)) {
            supportCandidates.push({ name: "高周期支撑", price: htfCtx.htfSupport, tf: "HTF" });
        }
        if (typeof lwLastSmcSnapshot !== "undefined" && lwLastSmcSnapshot && Array.isArray(lwLastSmcSnapshot.demandBlocks)) {
            for (const b of lwLastSmcSnapshot.demandBlocks.slice(-3)) {
                if (Number.isFinite(Number(b.top))) {
                    supportCandidates.push({ name: "SMC需求区", price: Number(b.top), tf: "SMC" });
                }
            }
        }
        fixedLevels.filter(x => x.isSupport).forEach(x => {
            supportCandidates.push({ name: "关键位", price: x.price, tf: "KEY" });
        });

        let nearestSupport = null;
        let nearestDistAtr = Infinity;
        if (lastAtr > 0) {
            for (const cand of supportCandidates) {
                const dist = lastBar.close - cand.price;
                const distAtr = Math.abs(dist) / lastAtr;
                const maxAllowed = cand.tf === "HTF" ? 1.6 : 1.25;
                if (dist >= -0.35 * lastAtr && distAtr <= maxAllowed && distAtr < nearestDistAtr) {
                    nearestDistAtr = distAtr;
                    nearestSupport = cand;
                }
            }
        }

        const barRange = Math.max(1e-9, prevClosed.high - prevClosed.low);
        const lowerWickRatio = (Math.min(prevClosed.open, prevClosed.close) - prevClosed.low) / barRange;
        const rsiOversold = Number.isFinite(lastRsi) && lastRsi <= 35;
        const rsiTurningUp = Number.isFinite(lastRsi) && Number.isFinite(prevRsi) && lastRsi <= 42 && lastRsi > prevRsi + 1.2;
        const momentumExhausted = rsiOversold || rsiTurningUp || lowerWickRatio >= 0.45 || (stage === 2 && retestValid);
        const inBearishZone = isBearContext(closedEnd);

        let floorShortBrake = { active: false, level: "NONE", text: "", detail: "" };
        if (cCfg.showFloorBrake && inBearishZone && nearestSupport && momentumExhausted) {
            const isHigh = (stage === 2 && retestValid) || (rsiOversold && nearestSupport.tf === "HTF");
            const cues = [];
            cues.push(`贴近${nearestSupport.name}(${nearestSupport.price.toFixed(2)}, ${nearestDistAtr.toFixed(1)}×ATR)`);
            if (stage === 2 && retestValid) cues.push("1-2-3二次踩底不破");
            if (rsiOversold) cues.push(`RSI=${lastRsi.toFixed(0)}超卖`);
            else if (rsiTurningUp) cues.push(`RSI=${lastRsi.toFixed(0)}止跌抬头`);
            if (lowerWickRatio >= 0.45) cues.push("下影承接明显");

            floorShortBrake = {
                active: true,
                level: isHigh ? "HIGH" : "WARN",
                text: isHigh ? "🛑 严防地板加空·随时反抽" : "⚠️ 谨慎地板加空·防反抽",
                detail: cues.join(" · "),
                supportPrice: nearestSupport.price,
                supportName: nearestSupport.name
            };
        }

        const latestBreakout = breakoutMarkers.length ? breakoutMarkers[breakoutMarkers.length - 1] : null;
        const recentBreakoutActive = Boolean(latestBreakout && (closedEnd - latestBreakout.barIdx) <= 3);

        const stageLabelMap = {
            0: l1Price !== null ? `阶段0 · 寻底 L1=${l1Price.toFixed(2)}` : "阶段0 · 等待下跌寻底",
            1: `阶段1 · 反弹寻顶 (L1=${l1Price ? l1Price.toFixed(2) : "--"})`,
            2: retestValid
                ? `阶段2 · 有效踩底待破颈线 H1=${h1Price ? h1Price.toFixed(2) : "--"}`
                : `阶段2 · 观察回踩 (颈线 H1=${h1Price ? h1Price.toFixed(2) : "--"})`
        };

        const trimmedNecklines = necklines.slice(-maxHistoryLines);
        if (currentNeckline && !trimmedNecklines.includes(currentNeckline)) {
            trimmedNecklines.push(currentNeckline);
        }

        return {
            enabled: Boolean(cCfg.enabled),
            stage,
            stageLabel: recentBreakoutActive ? "阶段3 · ▲ 破前高反转已确认" : (stageLabelMap[stage] || "阶段0"),
            l1Price,
            h1Price,
            l2Price,
            retestValid,
            activeNeckline: currentNeckline,
            necklines: trimmedNecklines,
            breakoutMarkers: breakoutMarkers.slice(-12),
            swingRefLines,
            fixedLevels,
            floorShortBrake,
            latestBreakout,
            recentBreakoutActive,
            livePreview
        };
    };

    // 联动现有提醒中心（按 标的+周期+K线时间戳 去重，仅对最新已收盘 K 线触发）
    function maybeDispatchReversalAlerts(snap, candles) {
        if (!cfg.enabled || !cfg.alertLinkage || !snap || !Array.isArray(candles) || candles.length < 3) return;
        const symKey = getActiveSymKeySafe();
        const tf = getActiveIntervalSafe();
        const closedIdx = candles.length - 2;

        // 1. 破前高反转触发 -> 提醒顺势空单移动止盈 / 锁利离场
        if (snap.latestBreakout && snap.latestBreakout.barIdx === closedIdx) {
            const key = `BRK_${symKey}_${tf}_${snap.latestBreakout.time}`;
            if (!firedAlertKeys.has(key)) {
                firedAlertKeys.add(key);
                const title = `▲ 破前高反转 · ${symKey} (${tf})`;
                const body = `1-2-3 底部反转已收盘站上颈线 ${snap.latestBreakout.h1Price.toFixed(2)}（L1=${snap.latestBreakout.l1Price.toFixed(2)}，回踩 ${snap.latestBreakout.retracePct}%），顺势空单请及时移动止盈/锁利离场！`;
                if (typeof pushVisualAndSystemAlert === "function") {
                    pushVisualAndSystemAlert(title, body, "tp");
                }
                if (typeof playAlertChime === "function" && (typeof priceAlertsEnabled === "undefined" || priceAlertsEnabled)) {
                    playAlertChime("tp");
                }
            }
        }

        // 2. 高危防地板加空刹车提示
        if (snap.floorShortBrake && snap.floorShortBrake.active && snap.floorShortBrake.level === "HIGH") {
            const key = `FLR_${symKey}_${tf}_${candles[closedIdx].time}`;
            if (!firedAlertKeys.has(key)) {
                firedAlertKeys.add(key);
                const title = `🛑 防地板加空刹车 · ${symKey} (${tf})`;
                const body = `${snap.floorShortBrake.detail}——下跌末端严禁顺手加空，已有空单收紧保护！`;
                if (typeof pushVisualAndSystemAlert === "function") {
                    pushVisualAndSystemAlert(title, body, "hline");
                }
            }
        }
    }

    // 主图 Canvas 叠加渲染（低耦合接入 renderDrawOverlayImmediate）
    window.drawReversal123Overlay = function (ctx, isDark, plotW, canvasH) {
        if (!cfg.enabled || !Array.isArray(lwLastDataCache) || lwLastDataCache.length < 35) {
            window.lwLastReversal123Snapshot = null;
            return;
        }
        const snap = window.computeReversal123Engine(lwLastDataCache, cfg);
        window.lwLastReversal123Snapshot = snap;
        maybeDispatchReversalAlerts(snap, lwLastDataCache);

        if (typeof timeToOverlayX !== "function" || typeof priceToOverlayY !== "function") return;
        const symObj = typeof getActiveSymbolObj === "function" ? getActiveSymbolObj() : null;
        const dec = symObj && Number.isFinite(symObj.dec) ? symObj.dec : 2;

        ctx.save();
        const usedRightYs = [];
        const canPlaceRightY = (y) => {
            if (usedRightYs.some(py => Math.abs(py - y) < 13)) return false;
            usedRightYs.push(y);
            return true;
        };

        // 1. 绘制固定关键水平线（收盘跌破自动切虚线/红阻力，站上为绿实线支撑）
        for (const lv of snap.fixedLevels) {
            const y = priceToOverlayY(lv.price);
            if (y === null || y < 8 || y > canvasH - 8) continue;
            ctx.strokeStyle = lv.isSupport
                ? (isDark ? "rgba(16, 185, 129, 0.72)" : "rgba(5, 150, 105, 0.72)")
                : (isDark ? "rgba(244, 63, 94, 0.72)" : "rgba(225, 29, 72, 0.72)");
            ctx.lineWidth = lv.isSupport ? 1.5 : 1.3;
            ctx.setLineDash(lv.isSupport ? [] : [5, 4]);
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(plotW, y);
            ctx.stroke();

            if (canPlaceRightY(y)) {
                ctx.font = "700 10px monospace";
                const lbl = lv.label;
                const tw = ctx.measureText(lbl).width;
                const lx = Math.max(6, plotW - tw - 8);
                ctx.fillStyle = lv.isSupport
                    ? (isDark ? "rgba(16,185,129,0.9)" : "rgba(5,150,105,0.95)")
                    : (isDark ? "rgba(244,63,94,0.9)" : "rgba(225,29,72,0.95)");
                ctx.fillText(lbl, lx, y - 4);
            }
        }

        // 2. 绘制局部摆动高低点参考横线（精简短虚线）
        for (const sw of snap.swingRefLines) {
            const x1 = timeToOverlayX(sw.startTime);
            const x2 = timeToOverlayX(sw.endTime);
            const y = priceToOverlayY(sw.price);
            if (y === null || y < 8 || y > canvasH - 8) continue;
            const left = x1 !== null ? Math.max(0, x1) : 0;
            const right = x2 !== null ? Math.min(plotW, x2) : plotW;
            if (right <= left + 4) continue;

            ctx.strokeStyle = sw.kind === "SWING_H"
                ? (sw.broken ? "rgba(16,185,129,0.45)" : "rgba(245,158,11,0.48)")
                : (sw.broken ? "rgba(244,63,94,0.45)" : "rgba(56,189,248,0.48)");
            ctx.lineWidth = 1.1;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(left, y);
            ctx.lineTo(right, y);
            ctx.stroke();

            if (canPlaceRightY(y)) {
                ctx.font = "600 9.5px monospace";
                const lbl = `${sw.label} ${sw.price.toFixed(dec)}`;
                const tw = ctx.measureText(lbl).width;
                ctx.fillStyle = isDark ? "rgba(148,163,184,0.85)" : "rgba(71,85,105,0.88)";
                ctx.fillText(lbl, Math.max(left + 4, right - tw - 4), y - 3);
            }
        }

        // v155: 接入全局信号密度分档，自动淡化/过滤早期已结束的 1-2-3 颈线与反转胶囊
        const densityMode = typeof window.getSignalDensityMode === "function" ? window.getSignalDensityMode() : "all";
        const densityWinBars = densityMode === "minimal" ? 18 : 40;

        // 3. 绘制 1-2-3 自动颈线横线（加粗高亮 + 彩色胶囊标签 + L1/L2 醒目点位徽章）
        for (const nl of snap.necklines) {
            if (densityMode !== "all" && (nl.status === "BROKEN" || nl.status === "FAILED") && typeof window.isTimestampInRecentWindow === "function" && !window.isTimestampInRecentWindow(nl.endTime || nl.h1Time, densityWinBars)) {
                continue;
            }
            const x1 = timeToOverlayX(nl.h1Time);
            const x2 = timeToOverlayX(nl.endTime);
            const y = priceToOverlayY(nl.h1Price);
            if (y === null || y < 6 || y > canvasH - 6) continue;
            const left = x1 !== null ? Math.max(0, x1) : 0;
            const right = x2 !== null ? Math.min(plotW, x2) : plotW;
            if (right <= left + 3) continue;

            const isFailed = nl.status === "FAILED";
            const isBroken = nl.status === "BROKEN";
            const isReady = nl.status === "RETEST_OK";

            const mainCol = isFailed
                ? (isDark ? "rgba(148,163,184,0.38)" : "rgba(100,116,139,0.42)")
                : (isBroken ? "#059669" : (isReady ? "#0284c7" : "#d97706"));

            // 非失败颈线先铺一条柔和光带，一眼区别于普通均线/SMC 线
            if (!isFailed) {
                ctx.save();
                ctx.setLineDash([]);
                ctx.lineWidth = 6;
                ctx.strokeStyle = isBroken
                    ? "rgba(16,185,129,0.18)"
                    : (isReady ? "rgba(2,132,199,0.20)" : "rgba(245,158,11,0.16)");
                ctx.beginPath();
                ctx.moveTo(left, y);
                ctx.lineTo(right, y);
                ctx.stroke();
                ctx.restore();
            }

            ctx.lineWidth = isFailed ? 1.1 : 2.5;
            ctx.setLineDash(isFailed ? [4, 4] : (isReady || isBroken ? [] : [7, 4]));
            ctx.strokeStyle = mainCol;
            ctx.beginPath();
            ctx.moveTo(left, y);
            ctx.lineTo(right, y);
            ctx.stroke();

            // 标注 H1 颈线圆角彩色胶囊（白字高对比，绝不融进浅色背景）
            if (!isFailed && densityMode !== "hidden" && canPlaceRightY(y)) {
                ctx.save();
                ctx.globalAlpha = 0.92;
                ctx.setLineDash([]);
                const tag = isBroken
                    ? `H1颈线·已破 ${nl.h1Price.toFixed(dec)}`
                    : (isReady ? `H1颈线·有效踩底 ${nl.h1Price.toFixed(dec)}` : `H1颈线·待回踩 ${nl.h1Price.toFixed(dec)}`);
                ctx.font = "700 8.5px -apple-system, BlinkMacSystemFont, monospace";
                ctx.textBaseline = "middle";
                const tw = ctx.measureText(tag).width;
                const pillW = Math.ceil(tw + 9);
                const pillH = 14;
                const lx = Math.max(left + 4, Math.min(plotW - pillW - 6, right - pillW - 4));
                const ly = Math.max(4, y - pillH - 3);
                ctx.fillStyle = mainCol;
                ctx.beginPath();
                if (ctx.roundRect) ctx.roundRect(lx, ly, pillW, pillH, 3.5);
                else ctx.rect(lx, ly, pillW, pillH);
                ctx.fill();
                ctx.strokeStyle = "rgba(255,255,255,0.75)";
                ctx.lineWidth = 0.9;
                ctx.stroke();
                ctx.fillStyle = "#ffffff";
                ctx.fillText(tag, lx + 4.5, ly + pillH / 2 + 0.5);
                if (Array.isArray(window.__lwSharedPillBoxes)) window.__lwSharedPillBoxes.push({ x: lx, y: ly, w: pillW, h: pillH });
                ctx.restore();
            }

            // 对当前活跃颈线绘制高对比 L1 / L2 圆环与圆角小徽章
            if (!isFailed && !isBroken && densityMode !== "hidden") {
                const drawPivotBadge = (t, p, lbl, bgCol) => {
                    const px = timeToOverlayX(t);
                    const py = priceToOverlayY(p);
                    if (px === null || py === null || px < 8 || px > plotW - 8) return;
                    ctx.save();
                    ctx.globalAlpha = 0.92;
                    ctx.setLineDash([]);
                    ctx.fillStyle = bgCol;
                    ctx.strokeStyle = "#ffffff";
                    ctx.lineWidth = 1.2;
                    ctx.beginPath();
                    ctx.arc(px, py + 4, 3.2, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.stroke();

                    ctx.font = "700 8.5px -apple-system, BlinkMacSystemFont, monospace";
                    ctx.textBaseline = "middle";
                    const tw = ctx.measureText(lbl).width;
                    const bw = Math.ceil(tw + 8);
                    const bh = 13;
                    const bx = Math.max(4, Math.min(plotW - bw - 4, Math.round(px - bw / 2)));
                    const by = Math.min(canvasH - bh - 4, Math.round(py + 9));
                    ctx.fillStyle = bgCol;
                    ctx.beginPath();
                    if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 3.5);
                    else ctx.rect(bx, by, bw, bh);
                    ctx.fill();
                    ctx.fillStyle = "#ffffff";
                    ctx.fillText(lbl, bx + 4, by + bh / 2 + 0.5);
                    ctx.restore();
                };
                drawPivotBadge(nl.l1Time, nl.l1Price, "L1底", "#d97706");
                if (nl.l2Time && nl.l2Price !== null && nl.l2Idx !== nl.l1Idx) {
                    drawPivotBadge(nl.l2Time, nl.l2Price, nl.retestValid ? "L2✓踩底" : "L2回踩", nl.retestValid ? "#059669" : "#0284c7");
                }
            }
        }

        // 4. 绘制「▲ 破前高反转」精简高光主信号胶囊 + 垂直引导虚线
        if (densityMode !== "hidden" && snap.breakoutMarkers.length) {
            ctx.save();
            ctx.globalAlpha = 0.94;
            ctx.font = "700 9px -apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif";
            ctx.textBaseline = "middle";
            const pillH = 16;
            const padX = 6;
            const triH = 3.5;
            const baseGap = (typeof showRollingNav15m !== "undefined" && showRollingNav15m) ? 26 : 14;
            const placedBoxes = window.__lwSharedPillBoxes || (window.__lwSharedPillBoxes = []);

            for (const m of snap.breakoutMarkers) {
                if (densityMode !== "all" && typeof window.isTimestampInRecentWindow === "function" && !window.isTimestampInRecentWindow(m.time, densityWinBars)) {
                    continue;
                }
                const x = timeToOverlayX(m.time);
                const ay = priceToOverlayY(m.anchorPrice);
                if (x === null || ay === null || x < 10 || x > plotW - 10) continue;
                const label = m.text;
                const tw = ctx.measureText(label).width;
                const pillW = Math.ceil(tw + padX * 2);
                const bx = Math.max(6, Math.min(plotW - pillW - 6, Math.round(x - pillW / 2)));
                let by = Math.round(ay + baseGap + triH);
                for (let attempt = 0; attempt < 6; attempt++) {
                    const hit = placedBoxes.some(b =>
                        bx < b.x + b.w + 4 && bx + pillW + 4 > b.x &&
                        by < b.y + b.h + 4 && by + pillH + 4 > b.y
                    );
                    if (!hit) break;
                    by += pillH + 6;
                }
                by = Math.max(10, Math.min(canvasH - pillH - 10, by));
                placedBoxes.push({ x: bx, y: by, w: pillW, h: pillH });

                // 垂直翠绿引导虚线 + 突破柱锚点高光圆环
                ctx.save();
                ctx.setLineDash([3, 2]);
                ctx.strokeStyle = "#059669";
                ctx.lineWidth = 1.6;
                ctx.beginPath();
                ctx.moveTo(x, ay + 4);
                ctx.lineTo(x, by - triH);
                ctx.stroke();

                ctx.setLineDash([]);
                ctx.fillStyle = "#10b981";
                ctx.strokeStyle = "#ffffff";
                ctx.lineWidth = 1.8;
                ctx.beginPath();
                ctx.arc(x, ay + 3, 4.5, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
                ctx.restore();

                // 大号高光胶囊（白描边 + 轻阴影，一眼锁定）
                ctx.save();
                ctx.setLineDash([]);
                ctx.shadowColor = "rgba(5, 150, 105, 0.42)";
                ctx.shadowBlur = 8;
                ctx.shadowOffsetY = 2;
                ctx.fillStyle = "#059669";
                ctx.beginPath();
                if (ctx.roundRect) ctx.roundRect(bx, by, pillW, pillH, 6);
                else ctx.rect(bx, by, pillW, pillH);
                ctx.fill();
                ctx.shadowColor = "transparent";
                ctx.strokeStyle = "#ffffff";
                ctx.lineWidth = 1.8;
                ctx.stroke();

                const tipX = Math.max(bx + 8, Math.min(bx + pillW - 8, x));
                ctx.fillStyle = "#059669";
                ctx.beginPath();
                ctx.moveTo(tipX - 5, by + 0.5);
                ctx.lineTo(tipX + 5, by + 0.5);
                ctx.lineTo(tipX, by - triH);
                ctx.closePath();
                ctx.fill();

                ctx.fillStyle = "#ffffff";
                ctx.fillText(label, bx + padX, by + pillH / 2 + 0.5);
                ctx.restore();
            }
            ctx.restore();
        }

        // 5. 顶部左上显眼浮条（移出底部成交量遮挡区，高对比显示 1-2-3 状态 / 破前高 / 防地板加空刹车）
        const isBrakeActive = Boolean(snap.floorShortBrake && snap.floorShortBrake.active);
        const isRecentBreak = Boolean(snap.recentBreakoutActive);
        const hudParts = [`📐 1-2-3 ${snap.stageLabel}`];
        if (snap.livePreview) hudParts.push(snap.livePreview.text);
        if (isBrakeActive) {
            hudParts.push(`${snap.floorShortBrake.text} · ${snap.floorShortBrake.detail}`);
        } else if (isRecentBreak) {
            hudParts.push("空单及时移动止盈/锁利");
        }
        const hudText = hudParts.join("  |  ");
        if (window.__lwTopHudSummary) {
            window.__lwTopHudSummary.rev123 = {
                text: hudText,
                tone: isBrakeActive ? "red" : (isRecentBreak ? "emerald" : "cyan")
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
        const maxLeftW = Math.max(160, plotW - rightReservedW - 24);
        const hudW = Math.min(maxLeftW, Math.ceil(ctx.measureText(hudText).width + 22));
        const hudH = 26;
        const hudX = 10;
        const hudY = 10;

        ctx.shadowColor = isBrakeActive
            ? "rgba(220, 38, 38, 0.30)"
            : (isRecentBreak ? "rgba(5, 150, 105, 0.28)" : "rgba(15, 23, 42, 0.14)");
        ctx.shadowBlur = 10;
        ctx.shadowOffsetY = 2;

        ctx.fillStyle = isBrakeActive
            ? (isDark ? "rgba(153, 27, 27, 0.94)" : "rgba(220, 38, 38, 0.94)")
            : (isRecentBreak
                ? (isDark ? "rgba(6, 95, 70, 0.94)" : "rgba(5, 150, 105, 0.94)")
                : (isDark ? "rgba(15, 23, 42, 0.90)" : "rgba(15, 23, 42, 0.86)"));
        ctx.strokeStyle = isBrakeActive
            ? "#fecaca"
            : (isRecentBreak ? "#a7f3d0" : "#38bdf8");
        ctx.lineWidth = 1.5;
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
    window.isReversal123Enabled = function () {
        return Boolean(cfg.enabled);
    };

    window.getReversal123Config = function () {
        return { ...cfg, fixedLevelsText: fixedLevelsMap[getActiveSymKeySafe()] || "" };
    };

    window.syncReversal123SettingsUI = function () {
        const btn = document.getElementById("btnToggleReversal123");
        if (btn) btn.classList.toggle("active", Boolean(cfg.enabled));
        const bar = document.getElementById("reversal123SettingsBar");
        if (bar) bar.style.display = cfg.enabled ? "flex" : "none";

        const pivotEl = document.getElementById("rev123PivotLen");
        if (pivotEl) pivotEl.value = String(cfg.pivotLen);
        const retraceEl = document.getElementById("rev123RetracePct");
        if (retraceEl) retraceEl.value = String(cfg.retracePct);
        const swingEl = document.getElementById("rev123ShowSwing");
        if (swingEl) swingEl.checked = Boolean(cfg.showSwingRefs);
        const brakeEl = document.getElementById("rev123ShowBrake");
        if (brakeEl) brakeEl.checked = Boolean(cfg.showFloorBrake);
        const alertEl = document.getElementById("rev123AlertLink");
        if (alertEl) alertEl.checked = Boolean(cfg.alertLinkage);
        const lvEl = document.getElementById("rev123FixedLevels");
        if (lvEl) lvEl.value = fixedLevelsMap[getActiveSymKeySafe()] || "";
    };

    window.toggleReversal123Engine = function (forceState) {
        cfg.enabled = typeof forceState === "boolean" ? forceState : !cfg.enabled;
        saveCfg();
        window.syncReversal123SettingsUI();
        if (typeof renderDrawOverlay === "function") renderDrawOverlay();
        if (typeof window.refreshChartVerdictBarFromCache === "function") window.refreshChartVerdictBarFromCache();
        if (typeof showToast === "function") {
            showToast(cfg.enabled
                ? "📐 已开启【1-2-3 底部反转状态机 + 自动颈线 + 防地板加空刹车】"
                : "已关闭 1-2-3 底部反转指标");
        }
    };

    window.updateReversal123SettingsFromUI = function () {
        const pivotEl = document.getElementById("rev123PivotLen");
        const retraceEl = document.getElementById("rev123RetracePct");
        const swingEl = document.getElementById("rev123ShowSwing");
        const brakeEl = document.getElementById("rev123ShowBrake");
        const alertEl = document.getElementById("rev123AlertLink");
        const lvEl = document.getElementById("rev123FixedLevels");

        if (pivotEl) cfg.pivotLen = Math.max(2, Math.min(8, Math.round(Number(pivotEl.value) || 3)));
        if (retraceEl) cfg.retracePct = Math.max(10, Math.min(70, Math.round(Number(retraceEl.value) || 25)));
        if (swingEl) cfg.showSwingRefs = Boolean(swingEl.checked);
        if (brakeEl) cfg.showFloorBrake = Boolean(brakeEl.checked);
        if (alertEl) cfg.alertLinkage = Boolean(alertEl.checked);
        if (lvEl) {
            const symKey = getActiveSymKeySafe();
            fixedLevelsMap[symKey] = String(lvEl.value || "").trim();
            saveFixedLevelsMap();
        }
        saveCfg();
        if (typeof renderDrawOverlay === "function") renderDrawOverlay();
        if (typeof showToast === "function") showToast("📐 已更新 1-2-3 反转与关键水平线参数");
    };

    window.copyReversal123PineScript = async function () {
        try {
            const res = await fetch(`./pinescript/rolling_nav_15m_v2.pine?t=${Date.now()}`, { cache: "no-store" });
            if (!res.ok) throw new Error("fetch failed");
            const code = await res.text();
            await navigator.clipboard.writeText(code);
            if (typeof showToast === "function") showToast("📋 已复制同步版 Pine Script v5 源码（含 1-2-3 反转 + 自动颈线 + 防地板加空）");
        } catch (e) {
            if (typeof showToast === "function") showToast("⚠️ 请在仓库 pinescript/rolling_nav_15m_v2.pine 中直接打开复制");
        }
    };

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", () => window.syncReversal123SettingsUI(), { once: true });
        } else {
            window.syncReversal123SettingsUI();
        }
    }
})();
