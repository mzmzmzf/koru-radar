// 📐 多空趋势滚仓四阶段实战模型 (v102)
// 严格基于 4 张滚仓纪律图谱打造：
// 1. 做多右侧反转 / 做空左侧破位（支持「图谱实战 40/20/15」与「标准 5:3:2」双递减模板）
// 2. 实时交互式 SVG 滚仓路径图（10/15 EMA + 供需带 + 阶梯均价线 + 移动止盈警戒线 + 利润大幅回吐风险区）
// 3. 峰值浮盈 vs 最佳整体止盈点锁利对比（70%-80%锁利 vs 迟疑未平回吐50%-100%）
// 4. 高位滞涨/量能萎缩监控 + 一键同步到「⚡ 加密战区 → 正金字塔开单台」

(function () {
    const STORE_KEY = "quant_pyramid_blueprint_v1";

    const st = (() => {
        try {
            const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
            if (raw && typeof raw === "object") return raw;
        } catch (_) {}
        return {
            side: "LONG",        // 'LONG' | 'SHORT'
            preset: "40_20_15",  // '40_20_15' | '50_30_20'
            zoomed: false,
            equity: 10000,
            riskPct: 2.0,
            p1: 72000,
            sl0: 70500,
            p2: 74200,
            p3: 76500,
            peak: 80800,
            exitPx: 78600
        };
    })();

    function save() {
        try { localStorage.setItem(STORE_KEY, JSON.stringify(st)); } catch (_) {}
    }

    function fmtPx(v) {
        if (!Number.isFinite(v) || v <= 0) return "--";
        return v >= 1000 ? Math.round(v).toLocaleString("en-US") : v.toFixed(2);
    }

    function getWeights() {
        return st.preset === "50_30_20"
            ? { w1: 0.50, w2: 0.30, w3: 0.20, label: "50% / 30% / 20% (5:3:2)", totalCap: "100%" }
            : { w1: 0.40, w2: 0.20, w3: 0.15, label: "40% / 20% / 15% (图谱实战 · 留25%缓冲)", totalCap: "75%" };
    }

    function computeModel() {
        const isLong = st.side !== "SHORT";
        const { w1, w2, w3 } = getWeights();
        const wSum = w1 + w2 + w3;
        const p1 = Number(st.p1) || 0;
        const sl0 = Number(st.sl0) || 0;
        const p2 = Number(st.p2) || 0;
        const p3 = Number(st.p3) || 0;
        const peak = Number(st.peak) || 0;
        const exitPx = Number(st.exitPx) || 0;
        const riskUsd = (Number(st.equity) || 10000) * ((Number(st.riskPct) || 2) / 100);

        const rDist = isLong ? (p1 - sl0) : (sl0 - p1);
        const valid = p1 > 0 && sl0 > 0 && rDist > 0;
        if (!valid) return { valid: false, isLong };

        // 首仓按 1R 风险限额反推数量，后续 2/3 档严格按递减权重折算
        const q1 = riskUsd / rDist;
        const q2 = q1 * (w2 / w1);
        const q3 = q1 * (w3 / w1);
        const q12 = q1 + q2;
        const q123 = q1 + q2 + q3;

        const avg1 = p1;
        const avg2 = p2 > 0 ? ((p1 * q1 + p2 * q2) / q12) : p1;
        const avg3 = (p2 > 0 && p3 > 0) ? ((p1 * q1 + p2 * q2 + p3 * q3) / q123) : avg2;

        const feeBuf = 0.0012;
        const be1 = isLong ? avg1 * (1 + feeBuf) : avg1 * (1 - feeBuf);
        const trail2 = isLong ? Math.max(be1, avg2 * (1 + feeBuf)) : Math.min(be1, avg2 * (1 - feeBuf));

        const peakPnl = peak > 0 ? ((isLong ? (peak - avg3) : (avg3 - peak)) * q123) : 0;
        const exitPnl = exitPx > 0 ? ((isLong ? (exitPx - avg3) : (avg3 - exitPx)) * q123) : 0;
        const lockRatioPct = peakPnl > 0 ? Math.max(0, Math.min(100, (exitPnl / peakPnl) * 100)) : 0;
        const givebackAtExit = Math.max(0, peakPnl - exitPnl);
        const hesitateLoss = Math.max(0, peakPnl); // 迟疑跌回均价线即回吐 100% 峰值浮盈
        const costSafe = isLong ? (exitPx > avg3 && peak > avg3) : (exitPx < avg3 && peak < avg3);
        const rrExit = (rDist > 0 && exitPx > 0) ? (Math.abs(exitPx - p1) / rDist) : 0;
        const rrPass = rrExit >= 2.0;

        return {
            valid: true, isLong, w1, w2, w3, wSum, riskUsd, rDist,
            p1, sl0, p2, p3, peak, exitPx,
            q1, q2, q3, q12, q123,
            avg1, avg2, avg3, be1, trail2,
            peakPnl, exitPnl, lockRatioPct, givebackAtExit, hesitateLoss, costSafe,
            rrExit, rrPass
        };
    }

    function detectLiveStagnation(isLong) {
        const strat = (typeof activeStrategy !== "undefined" && activeStrategy) ? activeStrategy : null;
        const liveP = (typeof currentBtcLivePrice !== "undefined" && Number(currentBtcLivePrice) > 0) ? Number(currentBtcLivePrice) : null;
        const ema10 = strat && Number.isFinite(Number(strat.ema10)) ? Number(strat.ema10) : null;
        const ema15 = strat && Number.isFinite(Number(strat.ema15)) ? Number(strat.ema15) : null;
        const emaBroken = (liveP && ema10 && ema15)
            ? (isLong ? (liveP < ema10 && liveP < ema15) : (liveP > ema10 && liveP > ema15))
            : false;

        let chochHit = false;
        const smc = (typeof lwLastSmcSnapshot !== "undefined" && lwLastSmcSnapshot) ? lwLastSmcSnapshot : null;
        if (smc) {
            const oppDir = isLong ? -1 : 1;
            const structs = Array.isArray(smc.structures) ? smc.structures.slice(-4) : [];
            if (structs.some(s => s && s.type === "CHoCH" && Number(s.dir) === oppDir) || Number(smc.marketBias) === oppDir) {
                chochHit = true;
            }
        }

        let volDrying = false;
        if (typeof lwLastDataCache !== "undefined" && Array.isArray(lwLastDataCache) && lwLastDataCache.length >= 20) {
            const r3 = lwLastDataCache.slice(-3).reduce((s, c) => s + (Number(c.vol) || 0), 0) / 3;
            const r20 = lwLastDataCache.slice(-20).reduce((s, c) => s + (Number(c.vol) || 0), 0) / 20;
            if (r20 > 0 && r3 / r20 <= 0.78) volDrying = true;
        }

        if (emaBroken && chochHit) {
            return { level: "EXIT", color: "#ef4444", bg: "rgba(239,68,68,0.14)", title: "★ 触发最佳整体止盈（10/15 EMA + CHoCH 破位）", desc: "建议 100% 坚决全平锁利，避免跌入利润大幅回吐区！" };
        }
        if (emaBroken || volDrying) {
            return { level: "WARN", color: "#f59e0b", bg: "rgba(245,158,11,0.12)", title: "⚠️ 高位滞涨 / 量能萎缩预警", desc: `${volDrying ? "近3根成交量缩至20均量78%以下" : "已触及10/15 EMA警戒"}，收紧移动止盈至 CHoCH 结构拐点防回吐。` };
        }
        return { level: "OK", color: "#10b981", bg: "rgba(16,185,129,0.10)", title: "🟢 顺势推进中 · 成本位于安全侧", desc: "未触发反向破位 10/15 EMA + CHoCH，按阶梯移动止盈线继续保护浮盈。" };
    }

    function buildBlueprintSvg(m) {
        if (!m.valid) {
            return `<div style="padding:36px 12px; text-align:center; color:var(--text-muted); font-size:12px;">请填写合理的方向价位（做多需 SL0 &lt; 首仓；做空需 SL0 &gt; 首仓），即可实时渲染四阶段滚仓路径图谱。</div>`;
        }
        const isLong = m.isLong;
        const W = 860;
        const H = st.zoomed ? 350 : 255;
        const padL = 58, padR = 64, padT = 28, padB = 30;
        const plotW = W - padL - padR;
        const plotH = H - padT - padB;

        const allVals = [m.sl0, m.p1, m.p2, m.p3, m.peak, m.exitPx, m.avg3].filter(v => Number.isFinite(v) && v > 0);
        const rawMin = Math.min(...allVals);
        const rawMax = Math.max(...allVals);
        const padVal = Math.max((rawMax - rawMin) * 0.14, m.rDist * 0.35);
        const minY = rawMin - padVal;
        const maxY = rawMax + padVal;
        const yOf = (val) => padT + (1 - (val - minY) / Math.max(1e-6, maxY - minY)) * plotH;
        const xOf = (t) => padL + t * plotW;

        // 构造价格路径关键控制点（还原图1/2/3四阶段节奏）
        const pullback1 = isLong ? (m.p2 - m.rDist * 0.18) : (m.p2 + m.rDist * 0.18);
        const givebackEnd = isLong ? (m.avg3 - m.rDist * 0.35) : (m.avg3 + m.rDist * 0.35);
        const pts = [
            { t: 0.04, p: isLong ? m.p1 - m.rDist * 0.35 : m.p1 + m.rDist * 0.35 },
            { t: 0.14, p: m.p1 },
            { t: 0.25, p: isLong ? (m.p1 + m.p2) / 2 + m.rDist * 0.35 : (m.p1 + m.p2) / 2 - m.rDist * 0.35 },
            { t: 0.35, p: m.p2 },
            { t: 0.45, p: pullback1 },
            { t: 0.54, p: m.p3 },
            { t: 0.68, p: m.peak },
            { t: 0.78, p: m.exitPx },
            { t: 0.94, p: givebackEnd }
        ];

        const pricePoly = pts.map(pt => `${xOf(pt.t).toFixed(1)},${yOf(pt.p).toFixed(1)}`).join(" ");
        const ema10Poly = pts.map((pt, i) => {
            const offset = i >= 7 ? 0 : (isLong ? -m.rDist * 0.28 : m.rDist * 0.28);
            return `${xOf(pt.t).toFixed(1)},${yOf(pt.p + offset).toFixed(1)}`;
        }).join(" ");
        const ema15Poly = pts.map((pt, i) => {
            const offset = i >= 7 ? (isLong ? m.rDist * 0.15 : -m.rDist * 0.15) : (isLong ? -m.rDist * 0.48 : m.rDist * 0.48);
            return `${xOf(pt.t).toFixed(1)},${yOf(pt.p + offset).toFixed(1)}`;
        }).join(" ");

        // 阶梯均价折线：① P1 -> ② Avg2 -> ③ Avg3
        const avgPoly = [
            `${xOf(0.14).toFixed(1)},${yOf(m.avg1).toFixed(1)}`,
            `${xOf(0.35).toFixed(1)},${yOf(m.avg1).toFixed(1)}`,
            `${xOf(0.35).toFixed(1)},${yOf(m.avg2).toFixed(1)}`,
            `${xOf(0.54).toFixed(1)},${yOf(m.avg2).toFixed(1)}`,
            `${xOf(0.54).toFixed(1)},${yOf(m.avg3).toFixed(1)}`,
            `${xOf(0.94).toFixed(1)},${yOf(m.avg3).toFixed(1)}`
        ].join(" ");

        // 供需带区域（图1蓝色需求带 / 图2红色供给带）
        const zoneTop = isLong ? yOf(m.p1 + m.rDist * 0.15) : yOf(m.sl0 + m.rDist * 0.12);
        const zoneBot = isLong ? yOf(m.sl0 - m.rDist * 0.12) : yOf(m.p1 - m.rDist * 0.15);
        const zoneFill = isLong ? "rgba(56, 189, 248, 0.12)" : "rgba(239, 68, 68, 0.12)";
        const zoneStroke = isLong ? "rgba(56, 189, 248, 0.35)" : "rgba(239, 68, 68, 0.35)";
        const zoneName = isLong ? "蓝色需求带 / 关键支撑区" : "红色供给带 / 关键阻力区";

        // 利润大幅回吐风险区阴影（右侧 x: 0.78 -> 0.96，位于 exitPx 之外）
        const gbTop = isLong ? yOf(m.exitPx) : yOf(givebackEnd);
        const gbBot = isLong ? yOf(givebackEnd) : yOf(m.exitPx);

        const ySl0 = yOf(m.sl0);
        const yExit = yOf(m.exitPx);
        const yAvg3 = yOf(m.avg3);
        const yPeak = yOf(m.peak);

        const tag = (x, y, text, color, align = "middle", dy = -10) =>
            `<text x="${x.toFixed(1)}" y="${(y + dy).toFixed(1)}" text-anchor="${align}" fill="${color}" font-size="10.5" font-weight="700">${text}</text>`;

        return `
            <svg viewBox="0 0 ${W} ${H}" style="width:100%; height:${H}px; display:block;">
                <!-- 供需带 -->
                <rect x="${padL}" y="${Math.min(zoneTop, zoneBot).toFixed(1)}" width="${(plotW * 0.32).toFixed(1)}" height="${Math.max(14, Math.abs(zoneBot - zoneTop)).toFixed(1)}" fill="${zoneFill}" stroke="${zoneStroke}" stroke-dasharray="3,3" rx="4"/>
                <text x="${padL + 6}" y="${(Math.min(zoneTop, zoneBot) + 13).toFixed(1)}" fill="${isLong ? "#38bdf8" : "#f87171"}" font-size="9.5" font-weight="700">${zoneName}</text>

                <!-- 利润大幅回吐风险区（图3） -->
                <rect x="${xOf(0.78).toFixed(1)}" y="${Math.min(gbTop, gbBot).toFixed(1)}" width="${(xOf(0.96) - xOf(0.78)).toFixed(1)}" height="${Math.max(18, Math.abs(gbBot - gbTop)).toFixed(1)}" fill="rgba(239,68,68,0.14)" stroke="rgba(239,68,68,0.35)" stroke-dasharray="3,3" rx="4"/>
                <text x="${xOf(0.87).toFixed(1)}" y="${(Math.min(gbTop, gbBot) + 14).toFixed(1)}" text-anchor="middle" fill="#fca5a5" font-size="9.5" font-weight="700">利润大幅回吐区</text>
                <text x="${xOf(0.87).toFixed(1)}" y="${(Math.min(gbTop, gbBot) + 27).toFixed(1)}" text-anchor="middle" fill="#f87171" font-size="9">迟疑未平回吐50-100%</text>

                <!-- 初始硬止损线 -->
                <line x1="${xOf(0.08).toFixed(1)}" y1="${ySl0.toFixed(1)}" x2="${xOf(0.34).toFixed(1)}" y2="${ySl0.toFixed(1)}" stroke="#ef4444" stroke-width="1.6" stroke-dasharray="4,3"/>
                <text x="${padL - 5}" y="${(ySl0 + 3).toFixed(1)}" text-anchor="end" fill="#f87171" font-size="9.5" font-family="monospace">${fmtPx(m.sl0)}</text>

                <!-- 移动止盈 / 锁利警戒线 -->
                <line x1="${xOf(0.64).toFixed(1)}" y1="${yExit.toFixed(1)}" x2="${xOf(0.95).toFixed(1)}" y2="${yExit.toFixed(1)}" stroke="#f59e0b" stroke-width="1.8" stroke-dasharray="5,3"/>
                <text x="${W - padR + 5}" y="${(yExit + 3).toFixed(1)}" text-anchor="start" fill="#fbbf24" font-size="9.5" font-family="monospace">${fmtPx(m.exitPx)}</text>

                <!-- 10 EMA & 15 EMA -->
                <polyline points="${ema10Poly}" fill="none" stroke="#06b6d4" stroke-width="1.6" opacity="0.85"/>
                <polyline points="${ema15Poly}" fill="none" stroke="#d946ef" stroke-width="1.6" opacity="0.75"/>

                <!-- 整体持仓均价阶梯线 -->
                <polyline points="${avgPoly}" fill="none" stroke="#34d399" stroke-width="1.8" stroke-dasharray="3,3"/>
                <text x="${W - padR + 5}" y="${(yAvg3 + 3).toFixed(1)}" text-anchor="start" fill="#34d399" font-size="9.5" font-family="monospace">均价 ${fmtPx(m.avg3)}</text>

                <!-- 主价格趋势路径 -->
                <polyline points="${pricePoly}" fill="none" stroke="${isLong ? "#10b981" : "#f43f5e"}" stroke-width="2.6" stroke-linejoin="round"/>

                <!-- 节点标注 ① ② ③ Peak ★Exit -->
                <circle cx="${xOf(0.14).toFixed(1)}" cy="${yOf(m.p1).toFixed(1)}" r="5" fill="#38bdf8" stroke="#0f172a" stroke-width="1.5"/>
                ${tag(xOf(0.14), yOf(m.p1), `①首仓 ${(m.w1 * 100).toFixed(0)}% (${fmtPx(m.p1)})`, "#38bdf8", "middle", isLong ? 16 : -10)}

                <circle cx="${xOf(0.35).toFixed(1)}" cy="${yOf(m.p2).toFixed(1)}" r="5" fill="#fbbf24" stroke="#0f172a" stroke-width="1.5"/>
                ${tag(xOf(0.35), yOf(m.p2), `②EMA加仓 ${(m.w2 * 100).toFixed(0)}% (${fmtPx(m.p2)})`, "#fbbf24", "middle", isLong ? 16 : -10)}

                <circle cx="${xOf(0.54).toFixed(1)}" cy="${yOf(m.p3).toFixed(1)}" r="5" fill="#34d399" stroke="#0f172a" stroke-width="1.5"/>
                ${tag(xOf(0.54), yOf(m.p3), `③BOS加仓 ${(m.w3 * 100).toFixed(0)}% (${fmtPx(m.p3)})`, "#34d399", "middle", isLong ? 16 : -10)}

                <circle cx="${xOf(0.68).toFixed(1)}" cy="${yPeak.toFixed(1)}" r="4.5" fill="#e2e8f0" stroke="#0f172a" stroke-width="1.5"/>
                ${tag(xOf(0.68), yPeak, `峰值 ${fmtPx(m.peak)} (+$${Math.round(m.peakPnl)})`, "#e2e8f0", "middle", isLong ? -10 : 16)}

                <circle cx="${xOf(0.78).toFixed(1)}" cy="${yExit.toFixed(1)}" r="6" fill="#f59e0b" stroke="#fff" stroke-width="1.6"/>
                ${tag(xOf(0.78), yExit, `★最佳整体止盈 (${m.lockRatioPct.toFixed(0)}%锁利)`, "#fbbf24", "middle", isLong ? -12 : 18)}

                <!-- 图例 -->
                <text x="${padL}" y="14" fill="var(--text-muted)" font-size="10">青线=10EMA · 紫线=15EMA · 绿虚线=整体持仓均价 · 黄虚线=CHoCH移动止盈警戒线</text>
            </svg>
        `;
    }

    function render() {
        const host = document.getElementById("phBlueprintWrap");
        if (!host) return;
        const m = computeModel();
        const isLong = st.side !== "SHORT";
        const w = getWeights();
        const stag = detectLiveStagnation(isLong);
        const btnAct = (on) => on ? "border-color:var(--neon-cyan); color:#67e8f9; background:rgba(6,182,212,0.14); font-weight:700;" : "";

        host.innerHTML = `
            <div class="card" style="border-top: 3px solid ${isLong ? "#10b981" : "#f43f5e"}; margin-bottom:12px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                        <span style="font-size:13.5px; font-weight:800; color:var(--text-main);">📐 多空趋势滚仓四阶段实战模型（图谱推演 + 利润回吐风控）</span>
                        <span style="font-size:10.5px; padding:1px 7px; border-radius:4px; background:${stag.bg}; color:${stag.color}; border:1px solid ${stag.color}44; font-weight:700;">${stag.title}</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        <button type="button" class="btn-sm" style="${btnAct(isLong)}" onclick="pyrBpSetSide('LONG')">🟢 右侧做多滚仓</button>
                        <button type="button" class="btn-sm" style="${btnAct(!isLong)}" onclick="pyrBpSetSide('SHORT')">🔴 左侧破位空头滚仓</button>
                        <button type="button" class="btn-sm" style="${btnAct(st.preset === "40_20_15")}" onclick="pyrBpSetPreset('40_20_15')">40/20/15 图谱模板</button>
                        <button type="button" class="btn-sm" style="${btnAct(st.preset === "50_30_20")}" onclick="pyrBpSetPreset('50_30_20')">50/30/20 标准模板</button>
                        <button type="button" class="btn-sm" onclick="pyrBpSnapLive()" style="border-color:var(--neon-cyan); color:var(--neon-cyan); font-weight:700;">🧲 吸附现价与EMA</button>
                        <button type="button" class="btn-sm" onclick="pyrBpSyncToCryptoOrder()" style="border-color:var(--neon-emerald); color:#34d399; font-weight:700;">⚡ 同步到加密开单台</button>
                        <button type="button" class="btn-sm" onclick="pyrBpToggleZoom()" style="border-color:${st.zoomed ? "var(--neon-amber)" : "var(--neon-cyan)"}; color:${st.zoomed ? "#fbbf24" : "#67e8f9"};">${st.zoomed ? "🔍 还原" : "🔍 放大"}</button>
                    </div>
                </div>

                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(125px, 1fr)); gap:6px; margin-bottom:10px;">
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:10px;">① 首仓试探 (${(w.w1 * 100).toFixed(0)}%)</label>
                        <input type="number" step="10" value="${st.p1}" class="form-input" style="padding:4px 7px; font-size:12px;" oninput="pyrBpUpdateField('p1', this.value)">
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:10px;">初始硬止损 (Initial SL)</label>
                        <input type="number" step="10" value="${st.sl0}" class="form-input" style="padding:4px 7px; font-size:12px; color:#f87171;" oninput="pyrBpUpdateField('sl0', this.value)">
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:10px;">② EMA加仓 (${(w.w2 * 100).toFixed(0)}%)</label>
                        <input type="number" step="10" value="${st.p2}" class="form-input" style="padding:4px 7px; font-size:12px; color:#fbbf24;" oninput="pyrBpUpdateField('p2', this.value)">
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:10px;">③ BOS加仓 (${(w.w3 * 100).toFixed(0)}%)</label>
                        <input type="number" step="10" value="${st.p3}" class="form-input" style="padding:4px 7px; font-size:12px; color:#34d399;" oninput="pyrBpUpdateField('p3', this.value)">
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:10px;">最高浮盈点 (Peak)</label>
                        <input type="number" step="10" value="${st.peak}" class="form-input" style="padding:4px 7px; font-size:12px;" oninput="pyrBpUpdateField('peak', this.value)">
                    </div>
                    <div class="form-group" style="margin:0;">
                        <label class="form-label" style="font-size:10px;">★ 最佳整体止盈 (CHoCH)</label>
                        <input type="number" step="10" value="${st.exitPx}" class="form-input" style="padding:4px 7px; font-size:12px; color:#fbbf24;" oninput="pyrBpUpdateField('exitPx', this.value)">
                    </div>
                </div>

                <div style="background:rgba(15,23,42,0.22); border:1px solid var(--border-color); border-radius:8px; padding:8px; margin-bottom:10px;">
                    ${buildBlueprintSvg(m)}
                </div>

                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:8px;">
                    <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:8px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted);">整体持仓均价 P_avg (${w.totalCap} 仓位)</div>
                        <div style="font-size:13.5px; font-weight:800; font-family:monospace; color:var(--neon-emerald); margin-top:2px;">${m.valid ? `${fmtPx(m.avg1)} → ${fmtPx(m.avg2)} → ${fmtPx(m.avg3)}` : "--"}</div>
                        <div style="font-size:10px; color:${m.costSafe ? "var(--neon-emerald)" : "var(--neon-red)"};">${m.valid ? (m.costSafe ? (isLong ? "✅ 成本始终在下方安全侧 · 单向只升不降" : "✅ 成本始终在上方安全侧 · 单向只降不升") : "⚠️ 成本偏近现价，严禁盲目追高") : ""}</div>
                    </div>
                    <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:8px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted); display:flex; justify-content:space-between;"><span>★ 最佳整体止盈点锁利</span><b style="color:${m.rrPass ? "var(--neon-emerald)" : "var(--neon-red)"};">R:R ${m.valid ? m.rrExit.toFixed(2) : "--"}:1</b></div>
                        <div style="font-size:14.5px; font-weight:800; font-family:monospace; color:var(--neon-amber); margin-top:2px;">${m.valid ? `+$${Math.round(m.exitPnl).toLocaleString()} (${m.lockRatioPct.toFixed(0)}%)` : "--"}</div>
                        <div style="font-size:10px; color:var(--text-muted);">${m.valid ? `峰值 +$${Math.round(m.peakPnl).toLocaleString()} · 含费 BE ${fmtPx(m.be1)}` : ""}</div>
                    </div>
                    <div style="background:rgba(239,68,68,0.08); border:1px solid rgba(239,68,68,0.35); border-radius:8px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--neon-red); font-weight:700;">迟疑未平 → 利润大幅回吐风险</div>
                        <div style="font-size:14.5px; font-weight:800; font-family:monospace; color:var(--neon-red); margin-top:2px;">${m.valid ? `回吐 -$${Math.round(m.hesitateLoss).toLocaleString()} (100%)` : "--"}</div>
                        <div style="font-size:10px; color:var(--text-muted);">破位 10/15 EMA + CHoCH 绝不恋战</div>
                    </div>
                    <div style="background:${stag.bg}; border:1px solid ${stag.color}55; border-radius:8px; padding:7px 9px;">
                        <div style="font-size:10px; color:${stag.color}; font-weight:700;">实时整体止盈 / CHoCH 状态灯</div>
                        <div style="font-size:11px; color:var(--text-main); margin-top:3px; line-height:1.4;">${stag.desc}</div>
                        <div style="display:flex; gap:5px; margin-top:5px; flex-wrap:wrap;">
                            <button type="button" class="btn-outline" style="padding:2px 6px; font-size:10px;" onclick="pyrBpCopyExitChecklist()">📋 复制平仓清单</button>
                            <button type="button" class="btn-outline" style="padding:2px 6px; font-size:10px; border-color:var(--neon-cyan); color:var(--neon-cyan);" onclick="pyrBpSyncExitToJournal()">📝 同步进复盘</button>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    window.pyrBpSetSide = function (side) {
        const next = side === "SHORT" ? "SHORT" : "LONG";
        if (st.side !== next) {
            st.side = next;
            window.pyrBpSnapLive(true);
            return;
        }
        save();
        render();
    };

    window.pyrBpSetPreset = function (preset) {
        st.preset = preset === "50_30_20" ? "50_30_20" : "40_20_15";
        save();
        render();
    };

    window.pyrBpToggleZoom = function () {
        st.zoomed = !st.zoomed;
        save();
        render();
    };

    window.pyrBpUpdateField = function (key, val) {
        const n = parseFloat(val);
        if (Number.isFinite(n)) {
            st[key] = n;
            save();
            render();
        }
    };

    window.pyrBpSnapLive = function (silent = false) {
        const liveP = (typeof currentBtcLivePrice !== "undefined" && Number(currentBtcLivePrice) > 0) ? Number(currentBtcLivePrice) : 74000;
        const strat = (typeof activeStrategy !== "undefined" && activeStrategy) ? activeStrategy : null;
        const isLong = st.side !== "SHORT";
        const base = (strat && Number(strat.ema15) > 0) ? Number(strat.ema15) : liveP;
        const r = Math.max(400, Math.round(base * 0.022));

        st.p1 = Math.round(isLong ? base * 0.99 : base * 1.01);
        st.sl0 = Math.round(isLong ? st.p1 - r : st.p1 + r);
        st.p2 = Math.round(isLong ? st.p1 + r * 1.5 : st.p1 - r * 1.5);
        st.p3 = Math.round(isLong ? st.p1 + r * 2.8 : st.p1 - r * 2.8);
        st.peak = Math.round(isLong ? st.p1 + r * 5.2 : st.p1 - r * 5.2);
        st.exitPx = Math.round(isLong ? st.p1 + r * 4.0 : st.p1 - r * 4.0);
        save();
        render();
        if (!silent && typeof showToast === "function") {
            showToast(`🧲 已按当前现价与 10/15 EMA 对齐 ${isLong ? "右侧做多" : "左侧做空"} 四阶段滚仓图谱`);
        }
    };

    window.pyrBpSyncToCryptoOrder = function () {
        const setV = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        if (typeof setBtcPyramidSide === "function") setBtcPyramidSide(st.side);
        setV("btcPyrP1", st.p1);
        setV("btcPyrSl0", st.sl0);
        setV("btcPyrP2", st.p2);
        setV("btcPyrP3", st.p3);
        setV("btcPyrNewSl", st.exitPx);
        if (typeof calculateBtcPyramid === "function") calculateBtcPyramid();
        if (typeof switchMainTab === "function") switchMainTab("btc");
        if (typeof switchCryptoSubTab === "function") switchCryptoSubTab("order");
        if (typeof switchBtcOrderMode === "function") switchBtcOrderMode("PYRAMID");
        if (typeof showToast === "function") {
            showToast("⚡ 已将四阶段滚仓参数一键同步至「加密战区 → 正金字塔滚仓开单台」");
        }
    };

    window.pyrBpCopyExitChecklist = function () {
        const m = computeModel();
        const isLong = st.side !== "SHORT";
        const w = getWeights();
        const stag = detectLiveStagnation(isLong);
        const lines = [
            `【koru-radar 滚仓沙盒 · 整体止盈全平执行清单】`,
            `方向：${isLong ? "做多 (LONG)" : "做空 (SHORT)"} | 仓位模板：${w.label}`,
            `三档价位：① ${fmtPx(st.p1)} / ② ${fmtPx(st.p2)} / ③ ${fmtPx(st.p3)} | 合并均价 P_avg：${m.valid ? fmtPx(m.avg3) : "--"}`,
            `初始硬止损 SL0：${fmtPx(st.sl0)} | 含费保本线 BE：${m.valid ? fmtPx(m.be1) : "--"} | 最佳整体止盈 (CHoCH)：${fmtPx(st.exitPx)}`,
            `当前状态灯：${stag.level === "EXIT" ? "🚨 触发整体止盈 · 建议全平锁利，勿恋战防利润回吐" : stag.desc}`,
            `单向纪律：${isLong ? "做多锁利线只升不降" : "做空锁利线只降不升"}；一旦反向穿越 10/15 EMA + 破坏 CHoCH 立即 100% 全平。`
        ];
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(lines.join("\n")).then(() => {
                if (typeof showToast === "function") showToast("📋 已复制滚仓沙盒全平执行清单");
            });
        }
    };

    window.pyrBpSyncExitToJournal = function () {
        const m = computeModel();
        const isLong = st.side !== "SHORT";
        const stag = detectLiveStagnation(isLong);
        const note = `[滚仓沙盒 · ${isLong ? "做多" : "做空"}] P_avg ${m.valid ? fmtPx(m.avg3) : "--"} | 整体止盈位 ${fmtPx(st.exitPx)} (R:R ${m.valid ? m.rrExit.toFixed(2) : "--"}:1) | ${stag.level === "EXIT" ? "🚨 触发整体止盈·建议全平锁利" : stag.desc}`;
        const inp = document.getElementById("djNoteInput");
        if (inp && typeof window.submitDisciplineNote === "function") {
            inp.value = note;
            window.submitDisciplineNote();
            if (typeof window.toggleDisciplineDrawer === "function") window.toggleDisciplineDrawer(true);
        } else if (typeof showToast === "function") {
            showToast("⚠️ 未找到复盘抽屉输入框");
        }
    };

    window.initPyramidBlueprint = function () {
        render();
    };
})();
