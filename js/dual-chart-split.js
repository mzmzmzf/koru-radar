// =========================================================================
// 🪟 双图分屏联动引擎 (Dual-Chart Split View + Dedicated Overlay Canvas) — v143
// 支持一屏双周期/双品种联动，图2拥有独立叠加画布（SMC/FVG/流动性/威科夫/1-2-3/追踪丝带）及 RSI/MACD 副图
// =========================================================================
(function () {
    const STORAGE_KEY = "quant_dual_chart_split_v3";
    let isOpen = false;
    let secondaryTf = "240"; // 默认右图 4H
    let followMainSymbol = true;
    let lockedSymId = null;
    let focusedPane = "main"; // "main" | "secondary"

    let secIndicators = {
        ma: true,
        vol: true,
        smc: true,
        fvg: false,
        liquidity: false,
        vwap: false,
        boll: false,
        trail: false,
        wyckoff: false,
        rev123: false,
        signals: false,
        levels: false,
        rsi: false,
        macd: false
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
    let secMacdChart = null;
    let secMacdDif = null;
    let secMacdDea = null;
    let secMacdHist = null;

    let secCandlesCache = [];
    let secSmcSnap = null;
    let secTrailData = [];
    let secWyckoffSnap = null;
    let secRev123Snap = null;

    let resizeObs = null;
    let rsiResizeObs = null;
    let macdResizeObs = null;
    let refreshTimer = null;
    let loadSeq = 0;
    let mainClickBound = false;
    let overlayRaf = 0;

    try {
        const saved = JSON.parse(
            localStorage.getItem(STORAGE_KEY) ||
            localStorage.getItem("quant_dual_chart_split_v2") ||
            localStorage.getItem("quant_dual_chart_split_v1") ||
            "null"
        );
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
            <div id="lwDualChartWrap" style="width:100%; flex:1; min-height:0; position:relative;">
                <div id="lwDualChartContainer" style="width:100%; height:100%;"></div>
                <canvas id="lwDualOverlay" class="lw-dual-overlay"></canvas>
            </div>
            <div id="lwDualRsiPane" class="lw-dual-sub-pane" style="display:none;">
                <div class="lw-dual-rsi-hud">
                    <span style="font-weight:700; color:#c084fc;">RSI(14)</span>
                    <span id="lwDualRsiVal">--</span>
                </div>
                <div id="lwDualRsiContainer" style="width:100%; height:100%;"></div>
            </div>
            <div id="lwDualMacdPane" class="lw-dual-sub-pane" style="display:none;">
                <div class="lw-dual-rsi-hud">
                    <span style="font-weight:700; color:#38bdf8;">MACD(12,26,9)</span>
                    <span id="lwDualMacdVal">--</span>
                </div>
                <div id="lwDualMacdContainer" style="width:100%; height:100%;"></div>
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

    function scheduleDualOverlayRender() {
        if (overlayRaf) return;
        overlayRaf = requestAnimationFrame(() => {
            overlayRaf = 0;
            renderDualOverlayImmediate();
        });
    }

    function timeToDualX(unixSec) {
        if (!secChart || !unixSec) return null;
        try {
            const x = secChart.timeScale().timeToCoordinate(unixSec);
            if (x !== null && isFinite(x)) return x;
        } catch (_) {}
        return null;
    }

    function priceToDualY(price) {
        if (!secCandle || !isFinite(price)) return null;
        try {
            const y = secCandle.priceToCoordinate(price);
            if (y !== null && isFinite(y)) return y;
        } catch (_) {}
        return null;
    }

    function renderDualOverlayImmediate() {
        const canvas = document.getElementById("lwDualOverlay");
        const wrap = document.getElementById("lwDualChartWrap");
        if (!canvas || !wrap || !secChart || !secCandle) return;
        const w = wrap.clientWidth;
        const h = wrap.clientHeight;
        if (w <= 0 || h <= 0) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);
        }
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, w, h);

        const isDark = !document.body.classList.contains("light-theme");
        const plotW = Math.max(80, w - 62);
        const plotH = Math.max(80, h - 26);
        const lastClose = secCandlesCache.length ? Number(secCandlesCache[secCandlesCache.length - 1].close) : 0;
        const dec = typeof getActiveSymbolDecimals === "function" ? getActiveSymbolDecimals(lastClose) : 2;

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, plotW, plotH);
        ctx.clip();

        // 1. 威科夫四阶段箱体（吸筹蓝带 / 派发红带）
        if (secIndicators.wyckoff && secWyckoffSnap) {
            const drawZone = (z, isAccum) => {
                const x1 = timeToDualX(z.startTime);
                const x2 = timeToDualX(z.endTime);
                const yTop = priceToDualY(z.top);
                const yBot = priceToDualY(z.bottom);
                if (yTop === null || yBot === null) return;
                const sx = x1 !== null ? Math.max(0, x1) : 0;
                const ex = x2 !== null ? Math.min(plotW, x2) : plotW;
                if (ex <= sx + 2) return;
                const topY = Math.min(yTop, yBot);
                const boxH = Math.max(4, Math.abs(yBot - yTop));
                ctx.fillStyle = isAccum ? "rgba(56, 189, 248, 0.12)" : "rgba(239, 68, 68, 0.12)";
                ctx.strokeStyle = isAccum ? "rgba(56, 189, 248, 0.52)" : "rgba(239, 68, 68, 0.52)";
                ctx.lineWidth = 1;
                ctx.fillRect(sx, topY, ex - sx, boxH);
                ctx.strokeRect(sx, topY, ex - sx, boxH);
                ctx.fillStyle = isAccum ? "#38bdf8" : "#f87171";
                ctx.font = "700 10px -apple-system, BlinkMacSystemFont, sans-serif";
                ctx.fillText(isAccum ? "① 吸筹区" : "③ 派发区", sx + 5, topY + 12);
            };
            (secWyckoffSnap.accumZones || []).forEach(z => drawZone(z, true));
            (secWyckoffSnap.distribZones || []).forEach(z => drawZone(z, false));
        }

        // 2. SMC 量能订单块 + BOS/CHoCH 结构线
        if (secIndicators.smc && secSmcSnap) {
            const drawOb = (ob, isSupply) => {
                const yTop = priceToDualY(ob.top);
                const yBot = priceToDualY(ob.bottom);
                if (yTop === null || yBot === null) return;
                const rawX = timeToDualX(ob.startTime);
                const sx = rawX !== null ? Math.max(0, rawX) : 0;
                const topY = Math.min(yTop, yBot);
                const boxH = Math.max(6, Math.abs(yBot - yTop));
                ctx.fillStyle = isSupply ? "rgba(239, 68, 68, 0.15)" : "rgba(16, 185, 129, 0.15)";
                ctx.strokeStyle = isSupply ? "rgba(239, 68, 68, 0.58)" : "rgba(16, 185, 129, 0.58)";
                ctx.lineWidth = 1;
                ctx.fillRect(sx, topY, plotW - sx, boxH);
                ctx.strokeRect(sx, topY, plotW - sx, boxH);
                ctx.fillStyle = isSupply ? (isDark ? "#fca5a5" : "#b91c1c") : (isDark ? "#6ee7b7" : "#047857");
                ctx.font = "700 9.5px ui-monospace, Menlo, monospace";
                const lbl = isSupply ? `SMC供给 ${ob.bottom.toFixed(dec)}-${ob.top.toFixed(dec)}` : `SMC需求 ${ob.bottom.toFixed(dec)}-${ob.top.toFixed(dec)}`;
                ctx.fillText(lbl, Math.max(6, plotW - 185), topY + Math.min(12, boxH - 2));
            };
            (secSmcSnap.supplyBlocks || []).forEach(b => drawOb(b, true));
            (secSmcSnap.demandBlocks || []).forEach(b => drawOb(b, false));

            (secSmcSnap.structureLines || []).slice(-6).forEach(st => {
                const y = priceToDualY(st.price);
                const x1 = timeToDualX(st.startTime);
                const x2 = timeToDualX(st.endTime);
                if (y === null || x1 === null || x2 === null) return;
                ctx.save();
                ctx.setLineDash([4, 3]);
                ctx.strokeStyle = st.side === "bull" ? "rgba(16,185,129,0.75)" : "rgba(239,68,68,0.75)";
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(x1, y);
                ctx.lineTo(x2, y);
                ctx.stroke();
                ctx.fillStyle = st.side === "bull" ? "#10b981" : "#ef4444";
                ctx.font = "700 9px ui-monospace, Menlo, monospace";
                ctx.fillText(st.label || st.type || "BOS", (x1 + x2) / 2 - 12, y - 3);
                ctx.restore();
            });
        }

        // 3. FVG 公允价值失衡缺口
        if (secIndicators.fvg && secSmcSnap) {
            (secSmcSnap.fvgBlocks || []).forEach(fvg => {
                const yTop = priceToDualY(fvg.top);
                const yBot = priceToDualY(fvg.bottom);
                if (yTop === null || yBot === null) return;
                const rawX = timeToDualX(fvg.startTime);
                const sx = rawX !== null ? Math.max(0, rawX) : 0;
                const topY = Math.min(yTop, yBot);
                const boxH = Math.max(4, Math.abs(yBot - yTop));
                const isBull = fvg.side === "bull";
                ctx.fillStyle = isBull ? "rgba(34, 197, 94, 0.14)" : "rgba(244, 63, 94, 0.14)";
                ctx.strokeStyle = isBull ? "rgba(34, 197, 94, 0.45)" : "rgba(244, 63, 94, 0.45)";
                ctx.lineWidth = 0.8;
                ctx.fillRect(sx, topY, plotW - sx, boxH);
                ctx.strokeRect(sx, topY, plotW - sx, boxH);
                ctx.fillStyle = isBull ? "#4ade80" : "#fb7185";
                ctx.font = "700 9px ui-monospace, Menlo, monospace";
                ctx.fillText(isBull ? "FVG多" : "FVG空", sx + 4, topY + 10);
            });
        }

        // 4. 流动性磁铁线 (EQH/EQL/BSL/SSL)
        if (secIndicators.liquidity && secSmcSnap) {
            (secSmcSnap.liquidityLines || []).forEach(liq => {
                const y = priceToDualY(liq.price);
                if (y === null) return;
                const rawX = timeToDualX(liq.startTime);
                const sx = rawX !== null ? Math.max(0, rawX) : 0;
                const isUpper = liq.type === "EQH" || liq.type === "BSL";
                ctx.save();
                ctx.setLineDash([3, 3]);
                ctx.strokeStyle = isUpper ? "rgba(251, 191, 36, 0.72)" : "rgba(56, 189, 248, 0.72)";
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(sx, y);
                ctx.lineTo(plotW, y);
                ctx.stroke();
                ctx.fillStyle = isUpper ? "#fbbf24" : "#38bdf8";
                ctx.font = "700 9.5px ui-monospace, Menlo, monospace";
                ctx.fillText(`${liq.type} ${liq.price.toFixed(dec)}`, Math.max(6, plotW - 115), y - 3);
                ctx.restore();
            });
        }

        // 5. ATR 自适应追踪丝带
        if (secIndicators.trail && Array.isArray(secTrailData) && secTrailData.length > 2) {
            for (let i = 1; i < secTrailData.length; i++) {
                const a = secTrailData[i - 1];
                const b = secTrailData[i];
                if (a.dir !== b.dir) continue;
                const x1 = timeToDualX(a.time);
                const x2 = timeToDualX(b.time);
                const y1a = priceToDualY(a.trail), y2a = priceToDualY(b.trail);
                const y1b = priceToDualY(a.edge), y2b = priceToDualY(b.edge);
                if (x1 === null || x2 === null || y1a === null || y2a === null || y1b === null || y2b === null) continue;
                const isBull = b.dir === 1;
                ctx.fillStyle = isBull ? "rgba(16, 185, 129, 0.16)" : "rgba(249, 115, 22, 0.16)";
                ctx.beginPath();
                ctx.moveTo(x1, y1a);
                ctx.lineTo(x2, y2a);
                ctx.lineTo(x2, y2b);
                ctx.lineTo(x1, y1b);
                ctx.closePath();
                ctx.fill();
                ctx.strokeStyle = isBull ? "rgba(16, 185, 129, 0.8)" : "rgba(249, 115, 22, 0.8)";
                ctx.lineWidth = 1.4;
                ctx.beginPath();
                ctx.moveTo(x1, y1a);
                ctx.lineTo(x2, y2a);
                ctx.stroke();
            }
        }

        // 6. 1-2-3 反转颈线
        if (secIndicators.rev123 && secRev123Snap) {
            (secRev123Snap.necklines || []).forEach(nk => {
                const y = priceToDualY(nk.price);
                if (y === null) return;
                const sx = timeToDualX(nk.startTime) ?? 0;
                ctx.save();
                ctx.setLineDash(nk.broken ? [2, 2] : [6, 3]);
                ctx.strokeStyle = nk.broken ? "rgba(16, 185, 129, 0.85)" : "rgba(250, 204, 21, 0.88)";
                ctx.lineWidth = 1.4;
                ctx.beginPath();
                ctx.moveTo(Math.max(0, sx), y);
                ctx.lineTo(plotW, y);
                ctx.stroke();
                ctx.fillStyle = nk.broken ? "#10b981" : "#facc15";
                ctx.font = "700 9.5px ui-monospace, Menlo, monospace";
                ctx.fillText(`H1颈线 ${Number(nk.price).toFixed(dec)}`, Math.max(6, plotW - 122), y - 3);
                ctx.restore();
            });
        }

        ctx.restore();

        // 右上/左上精简状态胶囊（威科夫 / 1-2-3）
        let pillY = 8;
        const drawBadge = (text, bg, border, fg) => {
            ctx.font = "700 10px -apple-system, BlinkMacSystemFont, sans-serif";
            const tw = ctx.measureText(text).width;
            const bw = tw + 14;
            ctx.fillStyle = bg;
            ctx.strokeStyle = border;
            ctx.lineWidth = 1;
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(8, pillY, bw, 19, 6);
            else ctx.rect(8, pillY, bw, 19);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = fg;
            ctx.fillText(text, 15, pillY + 13);
            pillY += 23;
        };
        if (secIndicators.wyckoff && secWyckoffSnap && secWyckoffSnap.meta) {
            drawBadge(
                `🏛️ 威科夫: ${secWyckoffSnap.meta.label || secWyckoffSnap.stage}`,
                isDark ? "rgba(15,23,42,0.82)" : "rgba(255,255,255,0.9)",
                "rgba(245,158,11,0.55)",
                isDark ? "#fbbf24" : "#b45309"
            );
        }
        if (secIndicators.rev123 && secRev123Snap && secRev123Snap.stageLabel) {
            drawBadge(
                `📐 1-2-3: ${secRev123Snap.stageLabel}`,
                isDark ? "rgba(15,23,42,0.82)" : "rgba(255,255,255,0.9)",
                "rgba(56,189,248,0.55)",
                isDark ? "#38bdf8" : "#0369a1"
            );
        }

        ctx.restore();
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
            upColor: p.upColor, downColor: p.downColor,
            borderUpColor: p.borderUpColor, borderDownColor: p.borderDownColor,
            wickUpColor: p.wickUpColor, wickDownColor: p.wickDownColor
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

        secChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
            scheduleDualOverlayRender();
            if (range && secRsiChart) {
                try { secRsiChart.timeScale().setVisibleLogicalRange(range); } catch (_) {}
            }
            if (range && secMacdChart) {
                try { secMacdChart.timeScale().setVisibleLogicalRange(range); } catch (_) {}
            }
        });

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
                    scheduleDualOverlayRender();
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
        if (!secIndicators.rsi || secRsiChart) return;

        const p = typeof getChartPalette === "function" ? getChartPalette() : { bg: "#0b0f19", text: "#cbd5e1", grid: "rgba(148,163,184,0.08)" };
        secRsiChart = LightweightCharts.createChart(container, {
            width: Math.max(240, container.clientWidth || 400),
            height: 108,
            layout: { background: { type: "solid", color: p.bg }, textColor: p.text },
            grid: { vertLines: { visible: false }, horzLines: { color: p.grid } },
            rightPriceScale: { borderColor: "rgba(148,163,184,0.18)", scaleMargins: { top: 0.1, bottom: 0.1 } },
            timeScale: { borderColor: "rgba(148,163,184,0.18)", visible: false }
        });
        secRsiSeries = secRsiChart.addLineSeries({ color: "#c084fc", lineWidth: 1.6, priceLineVisible: false, lastValueVisible: true });
        secRsiSeries.createPriceLine({ price: 70, color: "rgba(239,68,68,0.55)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
        secRsiSeries.createPriceLine({ price: 50, color: "rgba(148,163,184,0.35)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
        secRsiSeries.createPriceLine({ price: 30, color: "rgba(16,185,129,0.55)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });

        if (typeof ResizeObserver !== "undefined") {
            rsiResizeObs = new ResizeObserver(() => {
                if (secRsiChart && container.clientWidth > 0) {
                    try { secRsiChart.applyOptions({ width: container.clientWidth, height: 108 }); } catch (_) {}
                }
            });
            rsiResizeObs.observe(container);
        }
    }

    function ensureSecondaryMacdChart() {
        const pane = document.getElementById("lwDualMacdPane");
        const container = document.getElementById("lwDualMacdContainer");
        if (!pane || !container || typeof LightweightCharts === "undefined") return;
        pane.style.display = secIndicators.macd ? "block" : "none";
        if (!secIndicators.macd || secMacdChart) return;

        const p = typeof getChartPalette === "function" ? getChartPalette() : { bg: "#0b0f19", text: "#cbd5e1", grid: "rgba(148,163,184,0.08)" };
        secMacdChart = LightweightCharts.createChart(container, {
            width: Math.max(240, container.clientWidth || 400),
            height: 108,
            layout: { background: { type: "solid", color: p.bg }, textColor: p.text },
            grid: { vertLines: { visible: false }, horzLines: { color: p.grid } },
            rightPriceScale: { borderColor: "rgba(148,163,184,0.18)", scaleMargins: { top: 0.12, bottom: 0.12 } },
            timeScale: { borderColor: "rgba(148,163,184,0.18)", visible: false }
        });
        secMacdHist = secMacdChart.addHistogramSeries({ priceLineVisible: false, lastValueVisible: false });
        secMacdDif = secMacdChart.addLineSeries({ color: "#facc15", lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false });
        secMacdDea = secMacdChart.addLineSeries({ color: "#38bdf8", lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false });

        if (typeof ResizeObserver !== "undefined") {
            macdResizeObs = new ResizeObserver(() => {
                if (secMacdChart && container.clientWidth > 0) {
                    try { secMacdChart.applyOptions({ width: container.clientWidth, height: 108 }); } catch (_) {}
                }
            });
            macdResizeObs.observe(container);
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
        const norm = sorted.map(c => ({
            time: c.time, open: Number(c.open), high: Number(c.high),
            low: Number(c.low), close: Number(c.close), vol: Number(c.vol ?? c.volume ?? 0)
        }));

        // 1. 三均线
        const maCfg = (typeof window.getCustomMaConfig === "function" && Array.isArray(window.getCustomMaConfig()))
            ? window.getCustomMaConfig()
            : [{ type: "EMA", period: 10 }, { type: "EMA", period: 15 }, { type: "MA", period: 50 }];
        [secEma10, secEma15, secMa50].forEach((s, idx) => {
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
                secVol.setData(norm.map(c => ({
                    time: c.time,
                    value: c.vol,
                    color: c.close >= c.open ? "rgba(16,185,129,0.28)" : "rgba(239,68,68,0.28)"
                })));
            }
        }

        // 3. VWAP & BOLL
        if (secVwap) {
            secVwap.applyOptions({ visible: !!secIndicators.vwap });
            if (secIndicators.vwap) secVwap.setData(calcVwap(norm));
        }
        if (secBollUp && secBollMid && secBollLow) {
            const showBoll = !!secIndicators.boll;
            secBollUp.applyOptions({ visible: showBoll });
            secBollMid.applyOptions({ visible: showBoll });
            secBollLow.applyOptions({ visible: showBoll });
            if (showBoll) {
                const b = calcBoll(norm, 20, 2);
                secBollUp.setData(b.up);
                secBollMid.setData(b.mid);
                secBollLow.setData(b.low);
            }
        }

        // 4. SMC / FVG / 流动性 / 波段阻支 / 破阵信号（纯计算，零额外接口）
        clearSecPriceLines();
        const needSmcEngine = secIndicators.smc || secIndicators.fvg || secIndicators.liquidity || secIndicators.signals || secIndicators.levels;
        secSmcSnap = null;
        if (needSmcEngine && typeof computeBreakout33AndSmc === "function") {
            try {
                secSmcSnap = computeBreakout33AndSmc(norm);
                secCandle.setMarkers(secIndicators.signals && Array.isArray(secSmcSnap?.markers) ? secSmcSnap.markers : []);
                if (secIndicators.levels) {
                    if (secSmcSnap?.lastSH > 0) {
                        secPriceLines.push(secCandle.createPriceLine({
                            price: secSmcSnap.lastSH, color: "rgba(239,68,68,0.75)", lineWidth: 1, lineStyle: 2, title: "SH 阻力"
                        }));
                    }
                    if (secSmcSnap?.lastSL > 0) {
                        secPriceLines.push(secCandle.createPriceLine({
                            price: secSmcSnap.lastSL, color: "rgba(16,185,129,0.75)", lineWidth: 1, lineStyle: 2, title: "SL 支撑"
                        }));
                    }
                }
            } catch (_) {
                try { secCandle.setMarkers([]); } catch (__) {}
            }
        } else {
            try { secCandle.setMarkers([]); } catch (_) {}
        }

        // 5. 追踪丝带 / 威科夫 / 1-2-3 反转
        secTrailData = (secIndicators.trail && typeof computeAdaptiveTrailSeries === "function")
            ? (computeAdaptiveTrailSeries(norm, 14, 2.6) || [])
            : [];
        secWyckoffSnap = (secIndicators.wyckoff && typeof window.computeWyckoffStagesEngine === "function")
            ? window.computeWyckoffStagesEngine(norm, { enabled: true })
            : null;
        secRev123Snap = (secIndicators.rev123 && typeof window.computeReversal123Engine === "function")
            ? window.computeReversal123Engine(norm, { enabled: true })
            : null;

        // 6. 右图独立 RSI(14) 副图
        ensureSecondaryRsiChart();
        if (secIndicators.rsi && secRsiSeries && secRsiChart) {
            const rsiData = calcRsi(norm, 14);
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

        // 7. 右图独立 MACD 副图
        ensureSecondaryMacdChart();
        if (secIndicators.macd && secMacdChart && secMacdDif && secMacdDea && secMacdHist && typeof computeMacdSeries === "function") {
            try {
                const macdArr = computeMacdSeries(norm, 12, 26, 9) || [];
                secMacdDif.setData(macdArr.map(m => ({ time: m.time, value: m.dif })));
                secMacdDea.setData(macdArr.map(m => ({ time: m.time, value: m.dea })));
                secMacdHist.setData(macdArr.map(m => ({
                    time: m.time,
                    value: m.hist,
                    color: m.hist >= 0 ? "rgba(16,185,129,0.72)" : "rgba(239,68,68,0.72)"
                })));
                const lastM = macdArr[macdArr.length - 1];
                const mEl = document.getElementById("lwDualMacdVal");
                if (mEl && lastM) {
                    mEl.innerHTML = `DIF:${lastM.dif.toFixed(1)} DEA:${lastM.dea.toFixed(1)}`;
                }
                const rng = secChart.timeScale().getVisibleLogicalRange();
                if (rng) secMacdChart.timeScale().setVisibleLogicalRange(rng);
            } catch (_) {}
        }

        scheduleDualOverlayRender();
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
            [secRsiChart, secMacdChart].forEach(ch => {
                if (ch) {
                    ch.applyOptions({
                        layout: { background: { type: "solid", color: p.bg }, textColor: p.text },
                        grid: { horzLines: { color: p.grid } }
                    });
                }
            });
            scheduleDualOverlayRender();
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
            smc: "btnDualIndSmc",
            fvg: "btnDualIndFvg",
            liquidity: "btnDualIndLiq",
            vwap: "btnDualIndVwap",
            boll: "btnDualIndBoll",
            trail: "btnDualIndTrail",
            wyckoff: "btnDualIndWyckoff",
            rev123: "btnDualIndRev123",
            signals: "btnDualIndSignals",
            levels: "btnDualIndLevels",
            rsi: "btnDualIndRsi",
            macd: "btnDualIndMacd"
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
        requestAnimationFrame(() => {
            const c = document.getElementById("lwDualChartContainer");
            if (secChart && c && c.clientWidth > 0 && c.clientHeight > 0) {
                try { secChart.applyOptions({ width: c.clientWidth, height: c.clientHeight }); } catch (_) {}
            }
            scheduleDualOverlayRender();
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
            const totalBars = sorted.length;
            const visibleSpan = Math.min(totalBars, 95);
            const rightPad = Math.max(18, Math.round(visibleSpan * 0.24));
            try {
                secChart.timeScale().setVisibleLogicalRange({
                    from: Math.max(-2, totalBars - visibleSpan),
                    to: (totalBars - 1) + rightPad
                });
            } catch (_) {}
            scheduleDualOverlayRender();
        }
    };

    window.applyLiveWsTickToDualChart = function (mainSymId, bar) {
        if (!isOpen || !secCandle || !secCandlesCache.length || !bar || !isFinite(bar.close)) return;
        const sym = getTargetSymbolObj();
        if (!sym || sym.id !== mainSymId) return;
        const last = secCandlesCache[secCandlesCache.length - 1];
        if (!last) return;
        last.close = bar.close;
        if (bar.close > last.high) last.high = bar.close;
        if (bar.close < last.low) last.low = bar.close;
        try {
            secCandle.update({
                time: last.time,
                open: last.open,
                high: last.high,
                low: last.low,
                close: last.close
            });
        } catch (_) {}
        const ohlcEl = document.getElementById("dualSplitOhlc");
        if (ohlcEl) {
            const dec = typeof getActiveSymbolDecimals === "function" ? getActiveSymbolDecimals(last.close) : 2;
            const chg = last.open > 0 ? ((last.close - last.open) / last.open * 100) : 0;
            const col = chg >= 0 ? "var(--neon-emerald)" : "var(--neon-red)";
            ohlcEl.innerHTML = `<span style="color:${col}; font-weight:700;">${last.close.toFixed(dec)} (${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%)</span>`;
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
            refreshTimer = setInterval(() => {
                if (document.visibilityState === "visible") {
                    window.refreshDualSplitChart(false);
                }
            }, 18000);
            if (!window.__dualSplitVisBound) {
                window.__dualSplitVisBound = true;
                document.addEventListener("visibilitychange", () => {
                    if (document.visibilityState === "visible" && isOpen) {
                        window.refreshDualSplitChart(false);
                    }
                });
            }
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
            scheduleDualOverlayRender();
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
