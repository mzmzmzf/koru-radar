// =========================================================================
// 🛠️ Pro Charting Tools (P0-1 / P0-2 / P0-3) — v137
// 1. 多头/空头盈亏比仓位尺 (longpos / shortpos) + 单笔风险额自动算仓
// 2. 磁铁吸附 OHLC (Magnet) + Undo/Redo (Cmd+Z / Cmd+Shift+Z) + 文字标注 (text)
// 3. K 线主图右键快捷菜单 (画线 / 触价提醒 / 多空盈亏尺 / 文字 / 复制价格 / 复位)
// =========================================================================
(function () {
    const MAGNET_KEY = "quant_draw_magnet_ohlc_v1";
    const RISK_USD_KEY = "quant_pos_tool_risk_usd_v1";

    let magnetEnabled = false;
    try { magnetEnabled = localStorage.getItem(MAGNET_KEY) === "1"; } catch (_) {}

    let riskUsd = 100;
    try {
        const savedRisk = parseFloat(localStorage.getItem(RISK_USD_KEY));
        if (isFinite(savedRisk) && savedRisk > 0) riskUsd = savedRisk;
    } catch (_) {}

    // Undo / Redo 历史栈（每个品种独立维护快照，最多 40 步）
    const undoStack = [];
    const redoStack = [];
    const MAX_HISTORY = 40;
    let isRestoringHistory = false;

    function cloneState() {
        try {
            return JSON.stringify({
                h: typeof customHorizontalLines !== "undefined" ? customHorizontalLines : {},
                s: typeof customShapeDrawings !== "undefined" ? customShapeDrawings : {}
            });
        } catch (_) {
            return null;
        }
    }

    function pushUndoSnapshot() {
        if (isRestoringHistory) return;
        const snap = cloneState();
        if (!snap) return;
        if (undoStack.length && undoStack[undoStack.length - 1] === snap) return;
        undoStack.push(snap);
        if (undoStack.length > MAX_HISTORY) undoStack.shift();
        redoStack.length = 0;
        syncUndoRedoButtons();
    }

    function applyHistorySnapshot(snapStr) {
        if (!snapStr) return;
        try {
            const parsed = JSON.parse(snapStr);
            isRestoringHistory = true;
            if (typeof customHorizontalLines !== "undefined" && parsed.h) {
                Object.keys(customHorizontalLines).forEach(k => delete customHorizontalLines[k]);
                Object.assign(customHorizontalLines, parsed.h);
                if (typeof saveCustomHLinesToStorage === "function") saveCustomHLinesToStorage(true);
            }
            if (typeof customShapeDrawings !== "undefined" && parsed.s) {
                Object.keys(customShapeDrawings).forEach(k => delete customShapeDrawings[k]);
                Object.assign(customShapeDrawings, parsed.s);
                if (typeof saveCustomShapesToStorage === "function") saveCustomShapesToStorage(true);
            }
            if (typeof selectedDrawingId !== "undefined") selectedDrawingId = null;
            if (typeof renderAllLwPriceLines === "function") renderAllLwPriceLines();
            if (typeof renderDrawingToolbarState === "function") renderDrawingToolbarState();
            if (typeof renderDrawOverlay === "function") renderDrawOverlay();
        } catch (_) {
        } finally {
            isRestoringHistory = false;
            syncUndoRedoButtons();
        }
    }

    window.recordDrawingUndoSnapshot = pushUndoSnapshot;

    window.undoLastDrawingAction = function () {
        if (!undoStack.length) {
            if (typeof showToast === "function") showToast("没有可撤销的画线操作");
            return;
        }
        const cur = cloneState();
        const prev = undoStack.pop();
        if (cur && cur !== prev) redoStack.push(cur);
        applyHistorySnapshot(prev);
        if (typeof showToast === "function") showToast("↶ 已撤销上一步画线");
    };

    window.redoLastDrawingAction = function () {
        if (!redoStack.length) {
            if (typeof showToast === "function") showToast("没有可重做的画线操作");
            return;
        }
        const cur = cloneState();
        const next = redoStack.pop();
        if (cur && cur !== next) undoStack.push(cur);
        applyHistorySnapshot(next);
        if (typeof showToast === "function") showToast("↷ 已重做画线");
    };

    function syncUndoRedoButtons() {
        const uBtn = document.getElementById("btnDrawUndo");
        const rBtn = document.getElementById("btnDrawRedo");
        if (uBtn) uBtn.disabled = undoStack.length === 0;
        if (rBtn) rBtn.disabled = redoStack.length === 0;
    }

    // =========================================================================
    // 磁铁吸附 OHLC
    // =========================================================================
    function syncMagnetUi() {
        const btns = [
            document.getElementById("btnDrawMagnet"),
            document.getElementById("btnFloatMagnet")
        ];
        btns.forEach(b => {
            if (!b) return;
            b.classList.toggle("active", magnetEnabled);
            b.title = magnetEnabled
                ? "磁铁吸附 OHLC：已开启（自动吸附最近 K 线高低开收，快捷键 Alt+M）"
                : "磁铁吸附 OHLC：已关闭（点击或按 Alt+M 开启自动吸附 K 线高低点）";
        });
    }

    window.isDrawMagnetEnabled = function () {
        return magnetEnabled;
    };

    window.toggleDrawMagnet = function (forceState) {
        magnetEnabled = typeof forceState === "boolean" ? forceState : !magnetEnabled;
        try { localStorage.setItem(MAGNET_KEY, magnetEnabled ? "1" : "0"); } catch (_) {}
        syncMagnetUi();
        if (typeof showToast === "function") {
            showToast(magnetEnabled ? "🧲 磁铁吸附 OHLC 已开启（画线自动吸到影线高低点）" : "磁铁吸附已关闭");
        }
    };

    window.snapPointToOhlcIfMagnet = function (pt, sy) {
        if (!magnetEnabled || !pt || typeof lwLastDataCache === "undefined" || !Array.isArray(lwLastDataCache) || !lwLastDataCache.length) {
            return pt;
        }
        if (typeof lwCandleSeries === "undefined" || !lwCandleSeries) return pt;
        const idx = Math.round(pt.logical);
        if (idx < 0 || idx >= lwLastDataCache.length) return pt;
        const bar = lwLastDataCache[idx];
        if (!bar) return pt;

        const candidates = [bar.high, bar.low, bar.open, bar.close].filter(v => isFinite(v) && v > 0);
        let bestPrice = pt.price;
        let bestDistPx = 22; // 22px 磁吸半径
        for (let i = 0; i < candidates.length; i++) {
            const cy = lwCandleSeries.priceToCoordinate(candidates[i]);
            if (cy === null || cy === undefined) continue;
            const d = Math.abs(cy - sy);
            if (d < bestDistPx) {
                bestDistPx = d;
                bestPrice = candidates[i];
            }
        }
        const dec = typeof getActiveSymbolDecimals === "function" ? getActiveSymbolDecimals(bestPrice) : 2;
        return {
            time: bar.time,
            price: parseFloat(Number(bestPrice).toFixed(dec)),
            logical: idx,
            snapped: bestDistPx < 22
        };
    };

    // =========================================================================
    // 单笔风险额配置（供多空盈亏比尺自动算建议仓位）
    // =========================================================================
    window.getPositionToolRiskUsd = function () {
        return riskUsd;
    };

    window.promptPositionToolRiskUsd = function () {
        const val = window.prompt("设置多/空盈亏比尺的单笔最大止损金额 (USD)，用于自动换算建议仓位：", String(riskUsd));
        if (val === null) return;
        const num = parseFloat(val);
        if (!isFinite(num) || num <= 0) {
            if (typeof showToast === "function") showToast("请输入大于 0 的金额");
            return;
        }
        riskUsd = Math.round(num * 100) / 100;
        try { localStorage.setItem(RISK_USD_KEY, String(riskUsd)); } catch (_) {}
        if (typeof renderDrawOverlay === "function") renderDrawOverlay();
        if (typeof showToast === "function") showToast(`已将盈亏比尺单笔风险额设为 $${riskUsd}`);
    };

    // =========================================================================
    // 快捷创建：多头/空头盈亏比尺 & 文字标注
    // =========================================================================
    function computeDefaultAtrPct(entryPrice) {
        if (typeof lwLastDataCache !== "undefined" && Array.isArray(lwLastDataCache) && lwLastDataCache.length >= 15) {
            const slice = lwLastDataCache.slice(-14);
            let sum = 0;
            for (let i = 0; i < slice.length; i++) {
                sum += Math.max(0, (Number(slice[i].high) || 0) - (Number(slice[i].low) || 0));
            }
            const avg = sum / slice.length;
            if (avg > 0 && entryPrice > 0) {
                return Math.min(0.06, Math.max(0.004, (avg * 1.35) / entryPrice));
            }
        }
        return 0.012;
    }

    window.createPositionBoxAtPoint = function (type, pt) {
        if (!pt || !isFinite(pt.price) || pt.price <= 0) return null;
        const isLong = type === "longpos";
        const dec = typeof getActiveSymbolDecimals === "function" ? getActiveSymbolDecimals(pt.price) : 2;
        const slPct = computeDefaultAtrPct(pt.price);
        const tpPct = slPct * 2.2;
        const entry = parseFloat(pt.price.toFixed(dec));
        const tpPrice = parseFloat((isLong ? entry * (1 + tpPct) : entry * (1 - tpPct)).toFixed(dec));
        const slPrice = parseFloat((isLong ? entry * (1 - slPct) : entry * (1 + slPct)).toFixed(dec));
        const endLogical = (isFinite(pt.logical) ? pt.logical : 0) + 22;
        const endTime = typeof logicalToApproxTimestamp === "function" ? logicalToApproxTimestamp(endLogical) : (pt.time + 3600 * 12);

        pushUndoSnapshot();
        const item = {
            id: "d_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
            type: isLong ? "longpos" : "shortpos",
            p1: { time: pt.time, price: entry, logical: pt.logical },
            p2: { time: endTime, price: entry, logical: endLogical },
            tpPrice,
            slPrice,
            locked: false,
            createdTf: typeof tvInterval !== "undefined" ? tvInterval : "60",
            visibleTfs: [typeof tvInterval !== "undefined" ? tvInterval : "60"],
            color: isLong ? "#10b981" : "#ef4444",
            lineWidth: 1.5
        };

        const symKey = typeof getCurrentSymKey === "function" ? getCurrentSymKey() : "BTC";
        if (!Array.isArray(customShapeDrawings[symKey])) customShapeDrawings[symKey] = [];
        customShapeDrawings[symKey].push(item);
        if (typeof saveCustomShapesToStorage === "function") saveCustomShapesToStorage(true);
        if (typeof selectDrawTool === "function") selectDrawTool("none");
        if (typeof selectedDrawingId !== "undefined") selectedDrawingId = item.id;
        if (typeof renderDrawingToolbarState === "function") renderDrawingToolbarState();
        if (typeof renderDrawOverlay === "function") renderDrawOverlay();
        if (typeof showToast === "function") {
            showToast(`${isLong ? "📈 已放置多头盈亏比尺" : "📉 已放置空头盈亏比尺"}（拖动上下圆点可自由调整止盈/止损）`);
        }
        return item;
    };

    window.createTextNoteAtPoint = function (pt, presetText) {
        if (!pt || !isFinite(pt.price) || pt.price <= 0) return null;
        const text = typeof presetText === "string"
            ? presetText.trim()
            : (window.prompt("输入 K 线文字标注内容：", "") || "").trim();
        if (!text) {
            if (typeof selectDrawTool === "function") selectDrawTool("none");
            return null;
        }
        pushUndoSnapshot();
        const item = {
            id: "d_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
            type: "text",
            p1: { time: pt.time, price: pt.price, logical: pt.logical },
            p2: { time: pt.time, price: pt.price, logical: pt.logical },
            text,
            locked: false,
            createdTf: typeof tvInterval !== "undefined" ? tvInterval : "60",
            visibleTfs: [typeof tvInterval !== "undefined" ? tvInterval : "60"],
            color: (typeof activeDrawColor !== "undefined" && activeDrawColor) ? activeDrawColor : "#38bdf8",
            lineWidth: 2
        };
        const symKey = typeof getCurrentSymKey === "function" ? getCurrentSymKey() : "BTC";
        if (!Array.isArray(customShapeDrawings[symKey])) customShapeDrawings[symKey] = [];
        customShapeDrawings[symKey].push(item);
        if (typeof saveCustomShapesToStorage === "function") saveCustomShapesToStorage(true);
        if (typeof selectDrawTool === "function") selectDrawTool("none");
        if (typeof selectedDrawingId !== "undefined") selectedDrawingId = item.id;
        if (typeof renderDrawingToolbarState === "function") renderDrawingToolbarState();
        if (typeof renderDrawOverlay === "function") renderDrawOverlay();
        if (typeof showToast === "function") showToast(`🏷️ 已添加文字标注「${text}」`);
        return item;
    };

    // =========================================================================
    // Canvas 绘制：多空盈亏比仓位尺 & 文字标注
    // =========================================================================
    window.drawProShapeOnCanvas = function (ctx, item, isHighlighted, dec, isDark, plotW) {
        if (!item) return false;
        if (item.type === "longpos" || item.type === "shortpos") {
            const x1 = timeToOverlayX(item.p1.time);
            const x2 = timeToOverlayX(item.p2.time);
            const yEntry = priceToOverlayY(item.p1.price);
            const yTp = priceToOverlayY(item.tpPrice);
            const ySl = priceToOverlayY(item.slPrice);
            if (x1 === null || x2 === null || yEntry === null || yTp === null || ySl === null) return true;

            const left = Math.min(x1, x2);
            const right = Math.max(x1, x2);
            const rw = Math.max(46, right - left);
            const entry = Number(item.p1.price);
            const tp = Number(item.tpPrice);
            const sl = Number(item.slPrice);
            const isLong = item.type === "longpos";

            const tpDist = Math.abs(tp - entry);
            const slDist = Math.abs(entry - sl);
            const tpPct = entry > 0 ? (tpDist / entry) * 100 : 0;
            const slPct = entry > 0 ? (slDist / entry) * 100 : 0;
            const rr = slDist > 0 ? (tpDist / slDist) : 0;
            const notionalUsd = slPct > 0 ? (riskUsd / (slPct / 100)) : 0;

            ctx.save();
            // 止盈绿区
            const tpTop = Math.min(yEntry, yTp);
            const tpH = Math.max(2, Math.abs(yTp - yEntry));
            ctx.fillStyle = isDark ? "rgba(16, 185, 129, 0.20)" : "rgba(5, 150, 105, 0.16)";
            ctx.fillRect(left, tpTop, rw, tpH);
            ctx.strokeStyle = isDark ? "rgba(16, 185, 129, 0.85)" : "rgba(4, 120, 87, 0.85)";
            ctx.lineWidth = isHighlighted ? 1.8 : 1.2;
            ctx.strokeRect(left, tpTop, rw, tpH);

            // 止损红区
            const slTop = Math.min(yEntry, ySl);
            const slH = Math.max(2, Math.abs(ySl - yEntry));
            ctx.fillStyle = isDark ? "rgba(239, 68, 68, 0.20)" : "rgba(220, 38, 38, 0.15)";
            ctx.fillRect(left, slTop, rw, slH);
            ctx.strokeStyle = isDark ? "rgba(239, 68, 68, 0.85)" : "rgba(220, 38, 38, 0.85)";
            ctx.lineWidth = isHighlighted ? 1.8 : 1.2;
            ctx.strokeRect(left, slTop, rw, slH);

            // 入场中线
            ctx.strokeStyle = isDark ? "#e2e8f0" : "#0f172a";
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(left, yEntry);
            ctx.lineTo(left + rw, yEntry);
            ctx.stroke();

            // 文字标签
            ctx.font = "700 10.5px -apple-system, BlinkMacSystemFont, ui-monospace, monospace";
            const drawPill = (txt, px, py, bg, fg) => {
                const tw = ctx.measureText(txt).width;
                const bw = tw + 12;
                const bh = 18;
                const bx = Math.max(4, Math.min(plotW - bw - 4, px));
                const by = py - bh / 2;
                ctx.fillStyle = bg;
                ctx.beginPath();
                if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 4);
                else ctx.rect(bx, by, bw, bh);
                ctx.fill();
                ctx.fillStyle = fg;
                ctx.fillText(txt, bx + 6, by + 12.5);
            };

            const tpTxt = `止盈 ${tp.toFixed(dec)} (${isLong ? "+" : "-"}${tpPct.toFixed(2)}%)`;
            const slTxt = `止损 ${sl.toFixed(dec)} (${isLong ? "-" : "+"}${slPct.toFixed(2)}%)`;
            const sizeTxt = notionalUsd > 0 ? ` · 仓位 $${Math.round(notionalUsd).toLocaleString()}(亏$${riskUsd})` : "";
            const midTxt = `${isLong ? "多单" : "空单"} ${entry.toFixed(dec)} · R:R ${rr.toFixed(2)}${sizeTxt}`;

            drawPill(tpTxt, left + 4, yTp + (isLong ? -11 : 11), isDark ? "rgba(6, 78, 59, 0.92)" : "rgba(4, 120, 87, 0.92)", "#ffffff");
            drawPill(slTxt, left + 4, ySl + (isLong ? 11 : -11), isDark ? "rgba(127, 29, 29, 0.92)" : "rgba(185, 28, 28, 0.92)", "#ffffff");
            drawPill(midTxt, left + 4, yEntry, isDark ? "rgba(15, 23, 42, 0.92)" : "rgba(15, 23, 42, 0.88)", "#f8fafc");

            // 未锁定时绘制 4 个可拖拽圆锚（入场 / 止盈 / 止损 / 右宽）
            if (item.locked === false) {
                const midX = left + rw * 0.5;
                const anchors = [
                    { x: left, y: yEntry, c: "#38bdf8" },
                    { x: midX, y: yTp, c: "#10b981" },
                    { x: midX, y: ySl, c: "#ef4444" },
                    { x: left + rw, y: yEntry, c: "#94a3b8" }
                ];
                anchors.forEach(a => {
                    ctx.beginPath();
                    ctx.arc(a.x, a.y, 4.8, 0, Math.PI * 2);
                    ctx.fillStyle = isDark ? "#0f172a" : "#ffffff";
                    ctx.fill();
                    ctx.strokeStyle = a.c;
                    ctx.lineWidth = 2;
                    ctx.stroke();
                });
            }
            ctx.restore();
            return true;
        }

        if (item.type === "text") {
            const x1 = timeToOverlayX(item.p1.time);
            const y1 = priceToOverlayY(item.p1.price);
            if (x1 === null || y1 === null) return true;
            const txt = String(item.text || "标注");
            const color = item.color || "#38bdf8";

            ctx.save();
            ctx.font = "700 11.5px -apple-system, BlinkMacSystemFont, sans-serif";
            const tw = ctx.measureText(txt).width;
            const bw = tw + 16;
            const bh = 22;
            const bx = Math.max(4, Math.min(plotW - bw - 4, x1 - bw / 2));
            const by = y1 - bh / 2;

            ctx.fillStyle = isDark ? "rgba(15, 23, 42, 0.90)" : "rgba(255, 255, 255, 0.95)";
            ctx.strokeStyle = isHighlighted ? "#f59e0b" : color;
            ctx.lineWidth = isHighlighted ? 2 : 1.4;
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 6);
            else ctx.rect(bx, by, bw, bh);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = isDark ? "#f8fafc" : "#0f172a";
            ctx.fillText(txt, bx + 8, by + 15);

            // 左侧色条
            ctx.fillStyle = color;
            ctx.fillRect(bx + 1, by + 3, 3, bh - 6);
            ctx.restore();
            return true;
        }
        return false;
    };

    // =========================================================================
    // K 线右键快捷菜单 (P0-3)
    // =========================================================================
    let ctxMenuEl = null;
    let ctxMenuPoint = null;

    function ensureContextMenu() {
        if (ctxMenuEl) return ctxMenuEl;
        ctxMenuEl = document.createElement("div");
        ctxMenuEl.id = "lwChartContextMenu";
        ctxMenuEl.className = "lw-context-menu";
        ctxMenuEl.style.display = "none";
        document.body.appendChild(ctxMenuEl);

        document.addEventListener("pointerdown", (e) => {
            if (ctxMenuEl && ctxMenuEl.style.display !== "none" && !ctxMenuEl.contains(e.target)) {
                ctxMenuEl.style.display = "none";
            }
        });
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && ctxMenuEl) ctxMenuEl.style.display = "none";
        });
        return ctxMenuEl;
    }

    function hideContextMenu() {
        if (ctxMenuEl) ctxMenuEl.style.display = "none";
    }

    function openChartContextMenu(clientX, clientY, pt) {
        const menu = ensureContextMenu();
        ctxMenuPoint = pt;
        const dec = typeof getActiveSymbolDecimals === "function" ? getActiveSymbolDecimals(pt.price) : 2;
        const pStr = pt.price.toFixed(dec);
        const curSym = typeof getActiveSymbolObj === "function" ? (getActiveSymbolObj().ticker || "") : "";

        menu.innerHTML = `
            <div class="lw-ctx-header">${curSym} · 价格 <b>${pStr}</b></div>
            <button type="button" class="lw-ctx-item" data-act="hline">📏 在 ${pStr} 画水平线</button>
            <button type="button" class="lw-ctx-item" data-act="alert">🔔 在 ${pStr} 设触价提醒</button>
            <div class="lw-ctx-sep"></div>
            <button type="button" class="lw-ctx-item" data-act="set_sl">🛑 设为开单/滚仓止损 SL (${pStr})</button>
            <button type="button" class="lw-ctx-item" data-act="set_tp">🎯 设为目标止盈 TP (${pStr})</button>
            <div class="lw-ctx-sep"></div>
            <button type="button" class="lw-ctx-item" data-act="longpos">📈 在此放多头盈亏比尺</button>
            <button type="button" class="lw-ctx-item" data-act="shortpos">📉 在此放空头盈亏比尺</button>
            <button type="button" class="lw-ctx-item" data-act="text">🏷️ 在此处添加文字标注</button>
            <button type="button" class="lw-ctx-item" data-act="risk">💰 设置盈亏尺风控额 (当前 $${riskUsd})</button>
            <div class="lw-ctx-sep"></div>
            <button type="button" class="lw-ctx-item" data-act="copy">📋 复制价格 ${pStr}</button>
            <button type="button" class="lw-ctx-item" data-act="magnet">🧲 磁铁吸附 OHLC：${magnetEnabled ? "开 ✓" : "关"}</button>
            <button type="button" class="lw-ctx-item" data-act="clean">👁️ 切换纯净看盘 (3MA / 裸K / 复原)</button>
            <button type="button" class="lw-ctx-item" data-act="reset">↺ 复位图表缩放 (Alt+R)</button>
            <div class="lw-ctx-sep"></div>
            <div style="padding:4px 10px; font-size:10px; color:var(--text-muted); line-height:1.4;">⌨️ 1-6切周期 · Alt+H水平线 · Alt+M磁铁 · Alt+R复位 · Esc退出</div>
        `;

        menu.querySelectorAll(".lw-ctx-item").forEach(btn => {
            btn.onclick = () => {
                const act = btn.getAttribute("data-act");
                hideContextMenu();
                if (!ctxMenuPoint) return;
                if (act === "hline") {
                    pushUndoSnapshot();
                    if (typeof addCustomHLineValue === "function") addCustomHLineValue(ctxMenuPoint.price, true);
                } else if (act === "alert") {
                    pushUndoSnapshot();
                    if (typeof priceAlertsEnabled !== "undefined" && !priceAlertsEnabled && typeof togglePriceAlertSystem === "function") {
                        togglePriceAlertSystem();
                    }
                    if (typeof addCustomHLineValue === "function") addCustomHLineValue(ctxMenuPoint.price, true);
                    if (typeof showToast === "function") showToast(`🔔 已在 ${pStr} 设触价提醒水平线`);
                } else if (act === "set_sl") {
                    const slTargets = [];
                    const elBtcSl = document.getElementById("btcSlPrice");
                    if (elBtcSl) { elBtcSl.value = pStr; slTargets.push("开单计算器"); }
                    const elPyrNewSl = document.getElementById("btcPyrNewSl");
                    if (elPyrNewSl) { elPyrNewSl.value = pStr; slTargets.push("滚仓新SL"); }
                    const elPyrSl0 = document.getElementById("btcPyrSl0");
                    if (elPyrSl0 && !String(elPyrSl0.value || "").trim()) { elPyrSl0.value = pStr; }
                    const elHubSl = document.getElementById("phActNewSl");
                    if (elHubSl) { elHubSl.value = pStr; slTargets.push("滚仓沙盒"); }
                    if (typeof calculateBtcLadder === "function") calculateBtcLadder();
                    if (typeof calculateBtcPyramid === "function") calculateBtcPyramid();
                    if (typeof window.pyrHubEvaluatePreview === "function") window.pyrHubEvaluatePreview();
                    if (typeof window.refreshBtcOrderGuard === "function") window.refreshBtcOrderGuard();
                    if (typeof renderAllLwPriceLines === "function") renderAllLwPriceLines();
                    if (typeof showToast === "function") {
                        showToast(`🛑 已将 ${pStr} 回填为止损 SL（${slTargets.join(" / ") || "主图联动"}）`);
                    }
                } else if (act === "set_tp") {
                    const elBtcTp = document.getElementById("btcTpPrice");
                    if (elBtcTp) elBtcTp.value = pStr;
                    if (typeof calculateBtcLadder === "function") calculateBtcLadder();
                    if (typeof window.refreshBtcOrderGuard === "function") window.refreshBtcOrderGuard();
                    if (typeof renderAllLwPriceLines === "function") renderAllLwPriceLines();
                    if (typeof showToast === "function") {
                        showToast(`🎯 已将 ${pStr} 回填为目标止盈 TP（开单计算器 + 主图联动）`);
                    }
                } else if (act === "longpos") {
                    window.createPositionBoxAtPoint("longpos", ctxMenuPoint);
                } else if (act === "shortpos") {
                    window.createPositionBoxAtPoint("shortpos", ctxMenuPoint);
                } else if (act === "text") {
                    window.createTextNoteAtPoint(ctxMenuPoint);
                } else if (act === "risk") {
                    window.promptPositionToolRiskUsd();
                } else if (act === "copy") {
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                        navigator.clipboard.writeText(pStr).then(() => {
                            if (typeof showToast === "function") showToast(`📋 已复制价格 ${pStr}`);
                        }).catch(() => {});
                    }
                } else if (act === "magnet") {
                    window.toggleDrawMagnet();
                } else if (act === "clean") {
                    if (typeof window.toggleCleanChartView === "function") window.toggleCleanChartView();
                } else if (act === "reset") {
                    if (typeof resetChartViewport === "function") resetChartViewport();
                }
            };
        });

        menu.style.display = "block";
        const mw = menu.offsetWidth || 220;
        const mh = menu.offsetHeight || 320;
        const left = Math.min(window.innerWidth - mw - 10, Math.max(8, clientX));
        const top = Math.min(window.innerHeight - mh - 10, Math.max(8, clientY));
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
    }

    function bindProShortcutsAndContextMenu() {
        const mainPane = document.getElementById("lwMainPane");
        const overlay = document.getElementById("lwDrawOverlay");
        if (mainPane && mainPane.dataset.proCtxBound !== "1") {
            mainPane.dataset.proCtxBound = "1";
            mainPane.addEventListener("contextmenu", (e) => {
                if (typeof chartEngineMode !== "undefined" && chartEngineMode !== "STRAT") return;
                if (!overlay || typeof screenToChartPoint !== "function") return;
                e.preventDefault();
                const rect = overlay.getBoundingClientRect();
                const sx = e.clientX - rect.left;
                const sy = e.clientY - rect.top;
                const pt = screenToChartPoint(sx, sy);
                if (!pt) return;
                openChartContextMenu(e.clientX, e.clientY, pt);
            });
        }

        if (!window.__proChartKeysBound) {
            window.__proChartKeysBound = true;
            document.addEventListener("keydown", (e) => {
                const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : "";
                if (tag === "input" || tag === "textarea" || tag === "select") return;
                const mod = e.metaKey || e.ctrlKey;
                const key = (e.key || "").toLowerCase();
                const vc = document.getElementById("view-chart");
                const inChartView = !!(vc && vc.classList.contains("active"));
                // Cmd+Z / Ctrl+Z 撤销画线；Cmd+Shift+Z / Ctrl+Y 重做
                if (mod && key === "z" && !e.altKey) {
                    if (inChartView) {
                        e.preventDefault();
                        if (e.shiftKey) window.redoLastDrawingAction();
                        else window.undoLastDrawingAction();
                    }
                } else if (mod && key === "y" && !e.altKey) {
                    if (inChartView) {
                        e.preventDefault();
                        window.redoLastDrawingAction();
                    }
                } else if (e.altKey && !mod && key === "m") {
                    e.preventDefault();
                    window.toggleDrawMagnet();
                } else if (e.altKey && !mod && key === "h" && inChartView) {
                    e.preventDefault();
                    let targetPx = window.__lwLastHoverPt && isFinite(window.__lwLastHoverPt.price) ? window.__lwLastHoverPt.price : 0;
                    if (!(targetPx > 0) && typeof lwLastDataCache !== "undefined" && Array.isArray(lwLastDataCache) && lwLastDataCache.length) {
                        targetPx = Number(lwLastDataCache[lwLastDataCache.length - 1].close) || 0;
                    }
                    if (targetPx > 0 && typeof addCustomHLineValue === "function") {
                        pushUndoSnapshot();
                        addCustomHLineValue(targetPx, true);
                        const dec = typeof getActiveSymbolDecimals === "function" ? getActiveSymbolDecimals(targetPx) : 2;
                        if (typeof showToast === "function") showToast(`📏 已在 ${targetPx.toFixed(dec)} 落水平线 (Alt+H)`);
                    }
                } else if (e.altKey && !mod && key === "r" && inChartView) {
                    e.preventDefault();
                    if (typeof resetChartViewport === "function") {
                        resetChartViewport();
                        if (typeof showToast === "function") showToast("↺ 已复位图表缩放 (Alt+R)");
                    }
                } else if (!mod && !e.altKey && !e.shiftKey && inChartView && /^[1-6]$/.test(key)) {
                    const tfMap = { "1": "1", "2": "5", "3": "15", "4": "60", "5": "240", "6": "D" };
                    const tfLabelMap = { "1": "1m", "2": "5m", "3": "15m", "4": "1h", "5": "4h", "6": "1d" };
                    const nextTf = tfMap[key];
                    if (nextTf && typeof switchTvInterval === "function") {
                        e.preventDefault();
                        const btn = document.querySelector(`.tv-tf-btn[data-tf="${nextTf}"]`);
                        switchTvInterval(nextTf, btn);
                        if (typeof showToast === "function") showToast(`⏱️ 快捷键切换周期：${tfLabelMap[key]}`);
                    }
                } else if (key === "escape" && inChartView) {
                    let handled = false;
                    if (typeof activeDrawTool !== "undefined" && activeDrawTool !== "none" && typeof selectDrawTool === "function") {
                        selectDrawTool("none");
                        handled = true;
                    }
                    if (typeof selectedDrawingId !== "undefined" && selectedDrawingId) {
                        selectedDrawingId = null;
                        if (typeof renderDrawingToolbarState === "function") renderDrawingToolbarState();
                        if (typeof renderAllLwPriceLines === "function") renderAllLwPriceLines();
                        if (typeof renderDrawOverlay === "function") renderDrawOverlay();
                        handled = true;
                    }
                    if (typeof closeAllTopDrawers === "function") {
                        closeAllTopDrawers();
                    }
                    if (handled && typeof showToast === "function") showToast("已退出画线/取消选中 (Esc)");
                }
            });
        }
        syncMagnetUi();
        syncUndoRedoButtons();
    }

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", bindProShortcutsAndContextMenu, { once: true });
        } else {
            bindProShortcutsAndContextMenu();
        }
    }
})();
