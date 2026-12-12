// 🧲 KOSPI 200 / EWY 资金流向 & 方向掉头雷达 (v96)
// 基于 KRX / Naver 日频 OHLCV + 外资/机构净买卖，自动计算 CLV、CMF(20)、底/顶背离、量能偏离度与 5/20 日净流
// 服务“不追高、防缩量弱修复、提前捕捉方向掉头”

(function () {
    const MANUAL_KEY = "quant_kospi_manual_flow_v1";
    let manualBoxOpen = false;
    let flowChartZoomed = false;
    let lastHistoryRef = [];

    function esc(str) {
        return String(str == null ? "" : str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function loadManualFlowMap() {
        try {
            const raw = JSON.parse(localStorage.getItem(MANUAL_KEY) || "{}");
            return raw && typeof raw === "object" ? raw : {};
        } catch (_) {
            return {};
        }
    }

    function saveManualFlowEntry(dateKey, foreignNet, instNet) {
        const map = loadManualFlowMap();
        map[dateKey] = {
            foreignNet: Number.isFinite(foreignNet) ? foreignNet : null,
            instNet: Number.isFinite(instNet) ? instNet : null,
            ts: Date.now()
        };
        try { localStorage.setItem(MANUAL_KEY, JSON.stringify(map)); } catch (_) {}
    }

    function computeFlowMetrics(rawList) {
        if (!Array.isArray(rawList) || rawList.length < 5) return null;
        const manualMap = loadManualFlowMap();

        // 统一 CMF(20) 权重口径：严禁把「万亿韩元 val (~14)」和「千股 vol (~100,000)」混在同一窗口相加
        // 仅当全部历史或近 20 日均具备 val 时使用 val，否则全序列统一采用标准成交量 vol 计算 Chaikin Money Flow
        const recent20Raw = rawList.slice(-20);
        const useValWeight = recent20Raw.length > 0 && recent20Raw.every(r => Number.isFinite(Number(r.val)) && Number(r.val) > 0)
            && rawList.every(r => Number.isFinite(Number(r.val)) && Number(r.val) > 0);
        const parseOptionalNum = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))) ? Number(v) : null;

        const rows = rawList.map((r, idx) => {
            const close = Number(r.point) || Number(r.cap) || 0;
            const prevClose = idx > 0 ? (Number(rawList[idx - 1].point) || Number(rawList[idx - 1].cap) || close) : close;
            const high = Number(r.high);
            const low = Number(r.low);
            const open = Number(r.open);
            const vol = Number(r.vol);
            const val = Number(r.val);

            const hasHlc = Number.isFinite(high) && Number.isFinite(low) && high > low && close > 0;
            let clv = 0;
            if (hasHlc) {
                clv = ((close - low) - (high - close)) / (high - low);
                clv = Math.max(-1, Math.min(1, clv));
            } else if (prevClose > 0) {
                clv = close > prevClose ? 0.5 : (close < prevClose ? -0.5 : 0);
            }

            const weight = useValWeight
                ? ((Number.isFinite(val) && val > 0) ? val : 1)
                : ((Number.isFinite(vol) && vol > 0) ? vol : 1);
            const signDir = close >= prevClose ? 1 : -1;
            const signedVal = (Number.isFinite(val) && val > 0) ? signDir * val : null;

            const dk = r.fullDate || r.date || "";
            const manual = manualMap[dk] || manualMap[r.date];
            const rawForeign = parseOptionalNum(r.foreignNet);
            const rawInst = parseOptionalNum(r.instNet);
            const foreignNet = manual && Number.isFinite(manual.foreignNet)
                ? manual.foreignNet
                : rawForeign;
            const instNet = manual && Number.isFinite(manual.instNet)
                ? manual.instNet
                : rawInst;

            return {
                date: r.date || dk.slice(5).replace("-", "/"),
                fullDate: dk,
                close,
                prevClose,
                chgPct: prevClose > 0 ? ((close - prevClose) / prevClose) * 100 : 0,
                open: Number.isFinite(open) ? open : null,
                high: Number.isFinite(high) ? high : null,
                low: Number.isFinite(low) ? low : null,
                vol: Number.isFinite(vol) && vol > 0 ? vol : null,
                val: Number.isFinite(val) && val > 0 ? val : null,
                hasHlc,
                clv,
                weight,
                mfv: clv * weight,
                signedVal,
                foreignNet,
                instNet
            };
        });

        // 逐日滚动计算 CMF(20)
        for (let i = 0; i < rows.length; i++) {
            const start = Math.max(0, i - 19);
            let sumMfv = 0;
            let sumW = 0;
            for (let j = start; j <= i; j++) {
                sumMfv += rows[j].mfv;
                sumW += rows[j].weight;
            }
            rows[i].cmf20 = sumW > 0 ? (sumMfv / sumW) : 0;
        }

        const n = rows.length;
        const latest = rows[n - 1];
        const prev5 = rows[Math.max(0, n - 6)];

        const cmf20 = latest.cmf20;
        const cmfSlope5 = cmf20 - prev5.cmf20;
        const clv5Avg = rows.slice(-5).reduce((s, r) => s + r.clv, 0) / Math.min(5, n);

        // 量能偏离度 (vs 20D & 126D)
        const metricKey = latest.val ? "val" : "vol";
        const valid20 = rows.slice(-20).map(r => r[metricKey]).filter(v => Number.isFinite(v) && v > 0);
        const validAll = rows.map(r => r[metricKey]).filter(v => Number.isFinite(v) && v > 0);
        const avg20 = valid20.length ? valid20.reduce((s, v) => s + v, 0) / valid20.length : null;
        const avgAll = validAll.length ? validAll.reduce((s, v) => s + v, 0) / validAll.length : null;
        const curVolMetric = latest[metricKey];
        const volRatio20 = (avg20 && curVolMetric) ? (curVolMetric / avg20) : null;
        const volRatioAll = (avgAll && curVolMetric) ? (curVolMetric / avgAll) : null;

        // 5日 / 20日涨跌符号净成交额 (万亿韩元)
        const signed5List = rows.slice(-5).map(r => r.signedVal).filter(v => v !== null);
        const signed20List = rows.slice(-20).map(r => r.signedVal).filter(v => v !== null);
        const netSigned5 = signed5List.length ? signed5List.reduce((s, v) => s + v, 0) : null;
        const netSigned20 = signed20List.length ? signed20List.reduce((s, v) => s + v, 0) : null;

        // 外资 / 机构 1D & 5D
        const fValid = rows.filter(r => r.foreignNet !== null);
        const foreign1d = fValid.length ? fValid[fValid.length - 1].foreignNet : null;
        const foreign5d = fValid.length ? fValid.slice(-5).reduce((s, r) => s + r.foreignNet, 0) : null;
        const iValid = rows.filter(r => r.instNet !== null);
        const inst1d = iValid.length ? iValid[iValid.length - 1].instNet : null;
        const inst5d = iValid.length ? iValid.slice(-5).reduce((s, r) => s + r.instNet, 0) : null;

        // 底背离 / 顶背离检测（近 10 日区间位置 + CMF(20) 5日斜率）
        const win10 = rows.slice(-10);
        const low10 = Math.min(...win10.map(r => r.close));
        const high10 = Math.max(...win10.map(r => r.close));
        const span10 = Math.max(1e-6, high10 - low10);
        const posIn10 = (latest.close - low10) / span10; // 0=10日最低, 1=10日最高

        const bullDivergence = posIn10 <= 0.40 && cmfSlope5 >= 0.04;
        const bearDivergence = posIn10 >= 0.70 && cmfSlope5 <= -0.04;
        const foreignTurningIn = (foreign1d !== null && foreign1d > 0) && (foreign5d !== null && foreign5d > -500);
        const foreignBleeding = (foreign1d !== null && foreign1d < -1000) && (foreign5d !== null && foreign5d < -3000);
        const shrinkRebound = latest.chgPct > 0.25 && volRatio20 !== null && volRatio20 < 0.85;

        // 综合掉头判定灯
        let status = "NEUTRAL";
        let badge = "🟡 存量拉锯 · 等待量价表态";
        let color = "#f59e0b";
        let bg = "rgba(245, 158, 11, 0.09)";
        let summary = "CMF(20) 与量能未出现明确单边拐点，继续跟踪外资流向与关键支撑区。";

        if (bullDivergence || (cmf20 > 0.03 && cmfSlope5 > 0.02 && (!volRatio20 || volRatio20 >= 0.88)) || (foreignTurningIn && latest.clv >= 0.4)) {
            status = "TURN_UP";
            badge = bullDivergence ? "🟢 吸筹底背离 · 疑似提前掉头向上" : "🟢 资金拐头回流 · 关注右侧结构";
            color = "#10b981";
            bg = "rgba(16, 185, 129, 0.11)";
            summary = bullDivergence
                ? `指数仍在近10日低位区，但 CMF(20) 近5日逆势抬头 +${cmfSlope5.toFixed(3)}，尾盘 CLV ${latest.clv >= 0 ? "+" : ""}${latest.clv.toFixed(2)}——主力疑似低位吸筹，密切盯右侧均线突破！`
                : `CMF(20) 转强 (${cmf20 >= 0 ? "+" : ""}${cmf20.toFixed(3)}) 且尾盘承接偏强${foreign1d !== null ? `，外资当日 ${foreign1d >= 0 ? "+" : ""}${Math.round(foreign1d)} 亿韩元` : ""}，资金面支持向右转强。`;
        } else if (bearDivergence) {
            status = "TURN_DOWN";
            badge = "🟠 高位派发背离 · 警惕掉头回落";
            color = "#f97316";
            bg = "rgba(249, 115, 22, 0.11)";
            summary = `指数处在近10日高位区，但 CMF(20) 近5日回落 ${cmfSlope5.toFixed(3)}，资金暗中撤离——严禁追高，多单优先分批止盈。`;
        } else if (shrinkRebound && cmf20 < 0) {
            status = "SHRINK_BOUNCE";
            badge = "🟡 缩量弱修复 · 勿追高防诱多";
            color = "#f59e0b";
            bg = "rgba(245, 158, 11, 0.11)";
            summary = `当日虽收涨 +${latest.chgPct.toFixed(2)}%，但量能仅为 20日均量 ${(volRatio20 * 100).toFixed(0)}%（<85%）且 CMF(20) 仍为负 (${cmf20.toFixed(3)})，属缩量反抽，耐心等放量确认或回调支撑区。`;
        } else if (cmf20 <= -0.05 || foreignBleeding) {
            status = "BLEEDING";
            badge = "🔴 资金持续失血 · 防阴跌等底部";
            color = "#ef4444";
            bg = "rgba(239, 68, 68, 0.10)";
            summary = `CMF(20) 处于负值失血区 (${cmf20.toFixed(3)})${foreign5d !== null ? `，近5日外资净流 ${foreign5d >= 0 ? "+" : ""}${Math.round(foreign5d)} 亿韩元` : ""}——尚未止血，管住手不提前抄底，等 EWY 目标支撑区触发后再看形态。`;
        }

        return {
            latest,
            rows20: rows.slice(-20),
            rows60: rows.slice(-60),
            cmf20,
            cmfSlope5,
            clv5Avg,
            volRatio20,
            volRatioAll,
            netSigned5,
            netSigned20,
            foreign1d,
            foreign5d,
            inst1d,
            inst5d,
            bullDivergence,
            bearDivergence,
            hasHlc: latest.hasHlc,
            status,
            badge,
            color,
            bg,
            summary
        };
    }

    function buildMiniChartSvg(rowsList, zoomed) {
        if (!rowsList || rowsList.length < 3) return "";
        const w = zoomed ? 720 : 460;
        const h = zoomed ? 210 : 76;
        const topPad = zoomed ? 24 : 14;
        const botPad = zoomed ? 24 : 6;
        const plotH = h - topPad - botPad;
        const midY = topPad + plotH / 2;
        const padX = zoomed ? 34 : 12;
        const usableW = w - padX * 2;
        const step = usableW / Math.max(1, rowsList.length - 1);
        const barW = Math.max(3, Math.min(zoomed ? 9 : 12, usableW / rowsList.length * 0.58));
        const halfBarMax = plotH * 0.42;
        const halfLineMax = plotH * 0.46;

        const maxAbsCmf = Math.max(0.18, ...rowsList.map(r => Math.abs(r.cmf20 || 0)));
        let barsHtml = "";
        const linePts = [];

        rowsList.forEach((r, i) => {
            const x = padX + i * step;
            const clvH = Math.abs(r.clv) * halfBarMax;
            const by = r.clv >= 0 ? (midY - clvH) : midY;
            const bColor = r.clv >= 0 ? "rgba(16,185,129,0.44)" : "rgba(239,68,68,0.44)";
            barsHtml += `<rect x="${(x - barW / 2).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1.5, clvH).toFixed(1)}" rx="1.5" fill="${bColor}"><title>${r.fullDate || r.date} 收盘:${r.close} CLV:${r.clv.toFixed(2)} CMF20:${r.cmf20.toFixed(3)}</title></rect>`;

            const cy = midY - ((r.cmf20 || 0) / maxAbsCmf) * halfLineMax;
            linePts.push(`${x.toFixed(1)},${cy.toFixed(1)}`);
        });

        const lastPt = linePts[linePts.length - 1].split(",");
        const lastRow = rowsList[rowsList.length - 1];
        const lastCmf = lastRow.cmf20 || 0;
        const lineColor = lastCmf >= 0 ? "#10b981" : "#f59e0b";

        let axisHtml = "";
        if (zoomed) {
            const yTop = topPad + 4;
            const yBot = h - botPad - 2;
            axisHtml += `<line x1="${padX}" y1="${yTop}" x2="${w - padX}" y2="${yTop}" stroke="rgba(148,163,184,0.16)" stroke-dasharray="2,3"/>`;
            axisHtml += `<line x1="${padX}" y1="${yBot}" x2="${w - padX}" y2="${yBot}" stroke="rgba(148,163,184,0.16)" stroke-dasharray="2,3"/>`;
            axisHtml += `<text x="${padX - 4}" y="${yTop + 3}" text-anchor="end" fill="var(--text-muted)" font-size="9">+${maxAbsCmf.toFixed(2)}</text>`;
            axisHtml += `<text x="${padX - 4}" y="${midY + 3}" text-anchor="end" fill="var(--text-muted)" font-size="9">0</text>`;
            axisHtml += `<text x="${padX - 4}" y="${yBot + 3}" text-anchor="end" fill="var(--text-muted)" font-size="9">-${maxAbsCmf.toFixed(2)}</text>`;
            const tickCount = Math.min(6, rowsList.length);
            for (let t = 0; t < tickCount; t++) {
                const idx = Math.round((t / Math.max(1, tickCount - 1)) * (rowsList.length - 1));
                const tx = padX + idx * step;
                axisHtml += `<text x="${tx.toFixed(1)}" y="${h - 6}" text-anchor="middle" fill="var(--text-muted)" font-size="9.5">${rowsList[idx].date}</text>`;
            }
        }

        return `
            <svg viewBox="0 0 ${w} ${h}" style="width:100%; height:${h}px; display:block; overflow:visible;">
                ${axisHtml}
                <line x1="${padX}" y1="${midY}" x2="${w - padX}" y2="${midY}" stroke="rgba(148,163,184,0.38)" stroke-dasharray="3,3" stroke-width="1"/>
                ${barsHtml}
                <polyline points="${linePts.join(" ")}" fill="none" stroke="${lineColor}" stroke-width="${zoomed ? 2.4 : 2}" stroke-linejoin="round"/>
                <circle cx="${lastPt[0]}" cy="${lastPt[1]}" r="${zoomed ? 4.2 : 3.5}" fill="${lineColor}" stroke="#0f172a" stroke-width="1.2"/>
                <text x="${padX}" y="12" fill="var(--text-muted)" font-size="${zoomed ? 10.5 : 9}">近${rowsList.length}日 柱=当日CLV(吸筹/派发) · 线=CMF(20)资金池${zoomed ? "（悬停柱子看精确读数）" : ""}</text>
                <text x="${w - padX}" y="12" text-anchor="end" fill="${lineColor}" font-size="${zoomed ? 10.5 : 9}" font-weight="700">最新 ${lastRow.date} · CMF ${lastCmf >= 0 ? "+" : ""}${lastCmf.toFixed(3)}</text>
            </svg>
        `;
    }

    function fmtSigned(num, digits = 2, suffix = "") {
        if (num === null || !Number.isFinite(Number(num))) return "--";
        const n = Number(num);
        return `${n > 0 ? "+" : ""}${n.toFixed(digits)}${suffix}`;
    }

    function fmtKrwYi(num) {
        if (num === null || !Number.isFinite(Number(num))) return "--";
        const n = Math.round(Number(num));
        return `${n > 0 ? "+" : ""}${n.toLocaleString("en-US")}亿`;
    }

    window.toggleKospiManualFlowBox = function () {
        manualBoxOpen = !manualBoxOpen;
        if (lastHistoryRef.length) window.renderKospiFlowRadar(lastHistoryRef);
    };

    window.toggleKospiFlowChartZoom = function () {
        flowChartZoomed = !flowChartZoomed;
        if (lastHistoryRef.length) window.renderKospiFlowRadar(lastHistoryRef);
    };

    window.saveKospiManualFlowForm = function () {
        const latest = lastHistoryRef[lastHistoryRef.length - 1];
        if (!latest) return;
        const fEl = document.getElementById("kospiManualForeignInput");
        const iEl = document.getElementById("kospiManualInstInput");
        const fVal = fEl && fEl.value.trim() !== "" ? Number(fEl.value.trim()) : NaN;
        const iVal = iEl && iEl.value.trim() !== "" ? Number(iEl.value.trim()) : NaN;
        if (!Number.isFinite(fVal) && !Number.isFinite(iVal)) {
            if (typeof showToast === "function") showToast("⚠️ 请至少填写外资或机构净买卖额（单位：亿韩元）");
            return;
        }
        const dk = latest.fullDate || latest.date;
        saveManualFlowEntry(dk, fVal, iVal);
        manualBoxOpen = false;
        window.renderKospiFlowRadar(lastHistoryRef);
        if (typeof showToast === "function") showToast(`✅ 已保存 ${latest.date} 外资/机构净流快照`);
    };

    window.renderKospiFlowRadar = function (historyList) {
        const host = document.getElementById("kospiFlowRadarCard");
        if (!host) return;
        if (!Array.isArray(historyList) || historyList.length < 5) {
            host.style.display = "none";
            return;
        }
        lastHistoryRef = historyList.slice();
        const m = computeFlowMetrics(historyList);
        if (!m) {
            host.style.display = "none";
            return;
        }
        host.style.display = "block";

        const cmfColor = m.cmf20 >= 0.02 ? "#10b981" : (m.cmf20 <= -0.04 ? "#ef4444" : "#f59e0b");
        const clvColor = m.latest.clv >= 0.35 ? "#10b981" : (m.latest.clv <= -0.35 ? "#ef4444" : "#f59e0b");
        const volColor = m.volRatio20 === null ? "var(--text-main)" : (m.volRatio20 >= 1.15 ? "#10b981" : (m.volRatio20 < 0.85 ? "#f59e0b" : "var(--text-main)"));
        const fColor = m.foreign1d === null ? "var(--text-muted)" : (m.foreign1d >= 0 ? "#10b981" : "#ef4444");

        const manualHtml = manualBoxOpen ? `
            <div style="margin-top:8px; padding:8px 10px; border-radius:6px; background:rgba(15,23,42,0.22); border:1px dashed var(--border-color); display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-size:11px;">
                <span style="color:var(--text-muted);">补录 ${esc(m.latest.date)} 净买卖(亿韩元):</span>
                <input id="kospiManualForeignInput" type="number" step="10" placeholder="外资 如 -1850 或 2400" value="${m.foreign1d !== null ? m.foreign1d : ""}" style="width:140px; padding:3px 6px; font-size:11px; background:var(--bg-card); color:var(--text-main); border:1px solid var(--border-color); border-radius:4px;" />
                <input id="kospiManualInstInput" type="number" step="10" placeholder="机构 如 920" value="${m.inst1d !== null ? m.inst1d : ""}" style="width:115px; padding:3px 6px; font-size:11px; background:var(--bg-card); color:var(--text-main); border:1px solid var(--border-color); border-radius:4px;" />
                <button type="button" class="btn-sm" onclick="saveKospiManualFlowForm()" style="border-color:#10b981; color:#10b981;">保存</button>
            </div>
        ` : "";

        host.innerHTML = `
            <div class="card" style="margin-top:12px; border-left:3px solid ${m.color};">
                <div class="card-title" style="margin-bottom:8px; flex-wrap:wrap; gap:6px;">
                    <span style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        <span>🧲 KOSPI 200 / EWY 资金流向 & 掉头雷达</span>
                        <span class="badge" style="color:${m.color}; border-color:${m.color}66; background:${m.bg};">${esc(m.badge)}</span>
                    </span>
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        <span style="font-size:10.5px; color:var(--text-muted);">截至 ${esc(m.latest.fullDate || m.latest.date)}</span>
                        <button type="button" class="btn-sm" onclick="toggleKospiManualFlowBox()" style="padding:1px 7px; font-size:10.5px;">${manualBoxOpen ? "收起补录" : "✏️ 补录外资"}</button>
                        <button type="button" class="btn-sm" onclick="toggleKospiFlowChartZoom()" style="padding:1px 7px; font-size:10.5px; border-color:${flowChartZoomed ? "var(--neon-amber)" : "var(--neon-cyan)"}; color:${flowChartZoomed ? "#fbbf24" : "#67e8f9"};">${flowChartZoomed ? "🔍 还原视图" : "🔍 放大"}</button>
                    </div>
                </div>

                <div style="background:${m.bg}; border:1px solid ${m.color}33; border-radius:6px; padding:7px 10px; font-size:11.5px; color:var(--text-main); line-height:1.45; margin-bottom:10px;">
                    ${esc(m.summary)}
                </div>

                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:8px; margin-bottom:10px;">
                    <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:7px; padding:8px 10px;">
                        <div style="font-size:10.5px; color:var(--text-muted);">CMF(20) 资金池</div>
                        <div style="font-size:16px; font-weight:800; font-family:monospace; color:${cmfColor}; margin-top:2px;">${fmtSigned(m.cmf20, 3)}</div>
                        <div style="font-size:10px; color:var(--text-muted); margin-top:2px;">5日斜率 ${fmtSigned(m.cmfSlope5, 3)}${m.bullDivergence ? " · 🟢底背离" : (m.bearDivergence ? " · 🟠顶背离" : "")}</div>
                    </div>

                    <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:7px; padding:8px 10px;">
                        <div style="font-size:10.5px; color:var(--text-muted);">收盘位置值 CLV</div>
                        <div style="font-size:16px; font-weight:800; font-family:monospace; color:${clvColor}; margin-top:2px;">${fmtSigned(m.latest.clv, 2)}</div>
                        <div style="font-size:10px; color:var(--text-muted); margin-top:2px;">5日均值 ${fmtSigned(m.clv5Avg, 2)} (${m.latest.clv >= 0.5 ? "尾盘抢筹" : (m.latest.clv <= -0.5 ? "尾盘抛压" : "中性换手")})</div>
                    </div>

                    <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:7px; padding:8px 10px;">
                        <div style="font-size:10.5px; color:var(--text-muted);">量能偏离 (vs 20D)</div>
                        <div style="font-size:16px; font-weight:800; font-family:monospace; color:${volColor}; margin-top:2px;">${m.volRatio20 !== null ? (m.volRatio20 * 100).toFixed(0) + "%" : "--"}</div>
                        <div style="font-size:10px; color:var(--text-muted); margin-top:2px;">${m.netSigned5 !== null ? `5日净流 ${fmtSigned(m.netSigned5, 1, "T")}` : (m.volRatioAll !== null ? `vs 半年均 ${(m.volRatioAll * 100).toFixed(0)}%` : "日更同步中")}</div>
                    </div>

                    <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:7px; padding:8px 10px;">
                        <div style="font-size:10.5px; color:var(--text-muted);">外资 / 机构净买卖</div>
                        <div style="font-size:15px; font-weight:800; font-family:monospace; color:${fColor}; margin-top:2px;">外资 ${fmtKrwYi(m.foreign1d)}</div>
                        <div style="font-size:10px; color:var(--text-muted); margin-top:2px;">${m.foreign5d !== null ? `5日外资 ${fmtKrwYi(m.foreign5d)} · 机构 ${fmtKrwYi(m.inst1d)}` : "每日15:15自动抓取 / 可右上角补录"}</div>
                    </div>
                </div>

                <div style="background:rgba(15,23,42,0.16); border:1px solid var(--border-color); border-radius:7px; padding:8px 10px;">
                    ${buildMiniChartSvg(flowChartZoomed ? m.rows60 : m.rows20, flowChartZoomed)}
                </div>
                ${manualHtml}
            </div>
        `;
    };
})();
