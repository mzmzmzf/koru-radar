// 🧠 盘面五维联动裁判引擎 (v89)
// 核心原则：主图 K 线结构定方向与进出场 (70%) + 副图/盘外数据做「一票否决」与「仓位油门」 (30%)
// 独立读取底层数据缓存，收起所有副图照样 100% 实时在线；仅在五维全共振时亮起「💎 高确定性机会 · 可放大仓位」

(function () {
    let verdictDetailOpen = false;
    let lastVerdictSnapshot = null;

    function esc(str) {
        return String(str == null ? "" : str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function fmtTfLabel(interval) {
        const map = { "1": "1m", "3": "3m", "5": "5m", "15": "15m", "30": "30m", "60": "1H", "120": "2H", "240": "4H", "D": "1D", "W": "1W" };
        const raw = String(interval || "").trim();
        return map[raw] || raw || "K线";
    }

    function evaluateVerdict(candles, symObj, interval, oiRes) {
        if (!Array.isArray(candles) || candles.length < 25) return null;
        const isUs = String(symObj?.market || "").toUpperCase() === "US";
        const tfLabel = fmtTfLabel(interval);
        const n = candles.length;
        const last = candles[n - 1];
        const prev3 = candles[Math.max(0, n - 4)];

        // 1. 主图结构与均线 (70% 核心权重)
        const close = Number(last.close);
        const ema10 = Number(last.ema10);
        const ema15 = Number(last.ema15);
        const ma50 = Number(last.ma50);
        const hasEma = Number.isFinite(close) && Number.isFinite(ema10) && Number.isFinite(ema15) && Number.isFinite(ma50);
        const emaBull = hasEma && close > ema10 && ema10 > ema15 && close > ma50;
        const emaBear = hasEma && close < ema10 && ema10 < ema15 && close < ma50;
        const aboveMa50 = Number.isFinite(close) && Number.isFinite(ma50) && close > ma50;
        const belowMa50 = Number.isFinite(close) && Number.isFinite(ma50) && close < ma50;
        const smcBias = (typeof lwLastSmcSnapshot !== "undefined" && lwLastSmcSnapshot) ? Number(lwLastSmcSnapshot.marketBias) || 0 : 0;
        const p3Pct = (Number(prev3?.close) > 0) ? ((close - Number(prev3.close)) / Number(prev3.close)) * 100 : 0;

        let structDir = 0; // 1=多, -1=空, 0=震荡
        let structDesc = "均线粘合震荡";
        if (emaBull && smcBias >= 0) {
            structDir = 1;
            structDesc = smcBias > 0 ? "多头排列 + SMC偏多" : "多头均线排列";
        } else if (emaBear && smcBias <= 0) {
            structDir = -1;
            structDesc = smcBias < 0 ? "空头压制 + SMC偏空" : "空头均线压制";
        } else if (aboveMa50 && smcBias > 0) {
            structDir = 1;
            structDesc = "站上MA50 · 偏多";
        } else if (belowMa50 && smcBias < 0) {
            structDir = -1;
            structDesc = "MA50压制 · 偏空";
        }

        // 2. 量能放缩 + OBV/CVD 双核共振（纯本地计算，不依赖副图展开）
        const recent3Vol = candles.slice(-3).reduce((s, c) => s + (Number(c.vol) || 0), 0) / 3;
        const avg20Vol = candles.slice(-20).reduce((s, c) => s + (Number(c.vol) || 0), 0) / 20;
        const volRatio = avg20Vol > 0 ? recent3Vol / avg20Vol : 1;
        const volExpanding = volRatio >= 1.12;
        const volShrinking = volRatio <= 0.82;

        let obvDir = 0;
        let obvDesc = "量能分歧静默";
        if (typeof computeObvCvdResonance === "function") {
            const ocRows = computeObvCvdResonance(candles, 10);
            if (Array.isArray(ocRows) && ocRows.length) {
                const lastOc = ocRows[ocRows.length - 1];
                if (lastOc.normOsc > 12) {
                    obvDir = 1;
                    obvDesc = `OBV+CVD 双多 (${volExpanding ? "放量" : (volShrinking ? "缩量" : "平量")} ${(volRatio * 100).toFixed(0)}%)`;
                } else if (lastOc.normOsc < -12) {
                    obvDir = -1;
                    obvDesc = `OBV+CVD 双空 (${volExpanding ? "放量" : (volShrinking ? "缩量" : "平量")} ${(volRatio * 100).toFixed(0)}%)`;
                } else {
                    obvDesc = `OBV+CVD 分歧 (${(volRatio * 100).toFixed(0)}%均量)`;
                }
            }
        }

        // 3. 币本位 OI（取近 3 根有效 ΔOI 累计，滤掉单根毛刺）
        let oiDir = 0; // 1=增仓, -1=减仓, 0=未知/美股
        let oi3Delta = null;
        let oiDesc = isUs ? "美股品种无合约OI" : "OI 同步中";
        if (!isUs && oiRes && oiRes.ok && Array.isArray(oiRes.rows)) {
            const valid = oiRes.rows.filter(r => r.oiCoins !== null);
            if (valid.length >= 4) {
                const cur = valid[valid.length - 1].oiCoins;
                const base = valid[valid.length - 4].oiCoins;
                oi3Delta = cur - base;
                const oi3Pct = base > 0 ? (oi3Delta / base) * 100 : 0;
                const fmt = typeof formatOiSubchartCoins === "function"
                    ? formatOiSubchartCoins(oi3Delta, oiRes.base || "", true)
                    : `${oi3Delta >= 0 ? "+" : ""}${Math.round(oi3Delta)}`;
                if (oi3Pct >= 0.08) {
                    oiDir = 1;
                    oiDesc = `近3根增仓 ${fmt} (+${oi3Pct.toFixed(2)}%)`;
                } else if (oi3Pct <= -0.08) {
                    oiDir = -1;
                    oiDesc = `近3根减仓 ${fmt} (${oi3Pct.toFixed(2)}%)`;
                } else {
                    oiDesc = `近3根持平 (${oi3Pct >= 0 ? "+" : ""}${oi3Pct.toFixed(2)}%)`;
                }
            }
        }

        // 4. 拥挤度红线 & 美盘现货底盘（与全站唯一主锚定 latestBtcLongPct 同源）
        const longPct = (!isUs && typeof latestBtcLongPct !== "undefined" && Number.isFinite(Number(latestBtcLongPct)) && Number(latestBtcLongPct) > 0)
            ? Number(latestBtcLongPct)
            : null;
        const longCrowded = longPct !== null && longPct >= 63;
        const longCleared = longPct !== null && longPct < 63;
        const cbPrem = (!isUs && typeof window.coinbasePremiumPct === "number" && Number.isFinite(window.coinbasePremiumPct))
            ? window.coinbasePremiumPct
            : null;
        const sentDesc = isUs
            ? "美股情绪参考 VIX / 大盘"
            : `主锚定多头 ${longPct !== null ? longPct.toFixed(1) + "%" : "--"}${longCrowded ? " (≥63%拥挤)" : (longCleared ? " (<63%已出清)" : "")}${cbPrem !== null ? ` · CB溢价 ${cbPrem >= 0 ? "+" : ""}${cbPrem.toFixed(2)}%` : ""}`;

        // 5. 静音事件过滤器（仅当期权交割命中「🔴 重点关注」时才介入）
        let optMagnet = false;
        let optHint = "";
        if (!isUs && typeof window.getOptionsExpiryActionability === "function") {
            const optEv = window.getOptionsExpiryActionability();
            if (optEv && optEv.level === "FOCUS") {
                optMagnet = true;
                optHint = `⚡ 期权48H强磁力（痛点 ${optEv.maxPainStr}），防画门`;
            }
        }

        // ==================== 裁判合成（主图定调 + 盘外否决/油门） ====================
        let tier = "WAIT";
        let badge = "🟡 分歧观望 · 轻仓或不动";
        let advice = "主图结构与量仓信号尚未对齐，胜率不足，管住手等明确破位";
        let color = "#f59e0b";
        let bg = "rgba(245, 158, 11, 0.08)";
        let sizing = "仓位建议：观望 / 0–20% 极轻仓";

        // 情形 1：💎 高确定性多头机会（五维全共振，可考虑放大仓位）
        if (structDir === 1 && obvDir === 1 && volExpanding && !optMagnet && (isUs || (oiDir === 1 && longCleared && (cbPrem === null || cbPrem >= -0.02)))) {
            tier = "HIGH_LONG";
            badge = "💎 高确定性多头 · 可适度放大仓位";
            advice = "主图多头排列 + 放量双多共振" + (isUs ? "，右侧顺势确立" : " + 币本位真多增仓 + 多头拥挤已出清") + "，满足发令枪，可按 5:3:2 计划适度放大仓位推进";
            color = "#10b981";
            bg = "rgba(16, 185, 129, 0.14)";
            sizing = "仓位建议：高确定性 · 可适度放大 / 推进滚仓";
        }
        // 情形 2：💎 高确定性空头机会（顺势空单可放大/持仓保护）
        else if (structDir === -1 && obvDir === -1 && volExpanding && !optMagnet && (isUs || (oiDir === 1 && longCrowded))) {
            tier = "HIGH_SHORT";
            badge = "💎 高确定性空头 · 可顺势放大空仓";
            advice = "均线空头压制 + 放量双空砸盘" + (isUs ? "，空头趋势加速" : " + 币本位空头主动增仓 + 散户>63%燃料充足") + "，严禁接飞刀，顺势空单可适度放大并移动止盈保护";
            color = "#f43f5e";
            bg = "rgba(244, 63, 94, 0.14)";
            sizing = "仓位建议：高确定性 · 顺势空仓可适度放大";
        }
        // 情形 3：⛔ 否决追多（均线压制下的反抽 + OI 减仓或缩量虚火）
        else if (belowMa50 && p3Pct > 0.15 && (!isUs ? (oiDir === -1 || volShrinking || obvDir <= 0) : (volShrinking || obvDir <= 0))) {
            tier = "VETO_LONG";
            badge = "⛔ 否决追多 · 空头回补虚火";
            advice = `价格仍在 MA50 下方反抽（+${p3Pct.toFixed(2)}%），但${oiDir === -1 ? "币本位 OI 同步下降" : "量能未连续放大"}，属空头平仓虚火——不追多、不乱平保护空单`;
            color = "#f97316";
            bg = "rgba(249, 115, 22, 0.11)";
            sizing = "仓位建议：严禁追多 · 保留空单移动止盈";
        }
        // 情形 4：⛔ 否决抄底（空头结构 + 空头增仓或散户仍 >63% 拥挤）
        else if (structDir === -1 && (!isUs ? (oiDir === 1 || longCrowded) : obvDir === -1)) {
            tier = "VETO_DIP";
            badge = "⛔ 否决抄底 · 空头加压未出清";
            advice = `${structDesc}${oiDir === 1 ? " + 空头主动加仓" : ""}${longCrowded ? ` + 全网多头 ${longPct.toFixed(1)}% 未投降` : ""}——严禁左侧接飞刀，耐心等右侧结构拐头`;
            color = "#ef4444";
            bg = "rgba(239, 68, 68, 0.10)";
            sizing = "仓位建议：禁止左侧抄底 · 空单继续保护";
        }
        // 情形 5：✅ 常规共振放行（多头）
        else if (structDir === 1 && obvDir === 1 && (isUs || (!longCrowded && oiDir >= 0))) {
            tier = "PASS_LONG";
            badge = "✅ 多头共振放行 · 常规计划仓位";
            advice = "主图结构与量仓方向一致，但尚未触发全维度放量加速，允许按常规计划执行（坚持 >1:2 盈亏比）";
            color = "#10b981";
            bg = "rgba(16, 185, 129, 0.08)";
            sizing = "仓位建议：常规计划仓位（不盲目加杠杆）";
        }
        // 情形 6：✅ 常规共振放行（空头 / 去杠杆）
        else if (structDir === -1 && obvDir === -1) {
            tier = "PASS_SHORT";
            badge = "✅ 空头顺势放行 · 常规保护持有";
            advice = oiDir === -1
                ? "空头结构延续但 OI 正在减仓去杠杆（多头出清中），持有保护空单，不急于在低位追空"
                : "主图空头与量能双空一致，按计划持有空单并逐步下移止盈保护";
            color = "#fb7185";
            bg = "rgba(244, 63, 94, 0.08)";
            sizing = "仓位建议：常规顺势持有 · 逐步锁盈";
        }
        // 情形 7：期权强磁力覆盖提醒
        else if (optMagnet) {
            tier = "WAIT";
            badge = "🟡 期权48H磁力期 · 防画门观望";
            advice = `${optHint}，周四五容易围绕痛点假突破，等交割落地后再看真方向`;
            color = "#f59e0b";
            bg = "rgba(245, 158, 11, 0.10)";
            sizing = "仓位建议：管住手 · 严防假突破";
        }

        const dotColor = (dir) => dir > 0 ? "#10b981" : (dir < 0 ? "#ef4444" : "#94a3b8");
        const sentDot = isUs ? "#94a3b8" : (longCleared ? "#10b981" : (longCrowded ? "#ef4444" : "#f59e0b"));

        return {
            tfLabel,
            symLabel: symObj?.ticker || symObj?.label || "",
            tier, badge, advice, color, bg, sizing, optHint,
            gates: [
                { name: "结构", color: dotColor(structDir), desc: structDesc },
                { name: "量能", color: dotColor(obvDir), desc: obvDesc },
                { name: "OI", color: isUs ? "#94a3b8" : (oiDir === 1 ? "#38bdf8" : (oiDir === -1 ? "#f59e0b" : "#94a3b8")), desc: oiDesc },
                { name: "情绪", color: sentDot, desc: sentDesc }
            ]
        };
    }

    function renderBar(v) {
        const host = document.getElementById("chartVerdictBar");
        if (!host || !v) return;
        host.style.display = "block";

        const gateChips = v.gates.map(g => `
            <span title="${esc(g.desc)}" style="display:inline-flex; align-items:center; gap:4px; font-size:10.5px; color:var(--text-muted); padding:1px 6px; border-radius:999px; border:1px solid var(--border-color); background:rgba(15,23,42,0.06); white-space:nowrap;">
                <span style="width:6px; height:6px; border-radius:50%; background:${g.color}; display:inline-block;"></span>${esc(g.name)}
            </span>
        `).join("");

        const detailHtml = verdictDetailOpen ? `
            <div style="margin-top:6px; padding-top:6px; border-top:1px dashed var(--border-color); display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:6px; font-size:10.5px;">
                ${v.gates.map(g => `
                    <div style="display:flex; align-items:flex-start; gap:5px; color:var(--text-muted); line-height:1.4;">
                        <span style="width:6px; height:6px; border-radius:50%; background:${g.color}; margin-top:4px; flex-shrink:0;"></span>
                        <div><b style="color:var(--text-main);">${esc(g.name)}：</b>${esc(g.desc)}</div>
                    </div>
                `).join("")}
                <div style="grid-column:1 / -1; color:${v.color}; font-weight:700; padding-top:2px;">
                    🧭 ${esc(v.sizing)}${v.optHint ? ` · ${esc(v.optHint)}` : ""}
                </div>
            </div>
        ` : "";

        host.innerHTML = `
            <div style="background:${v.bg}; border:1px solid ${v.color}44; border-left:3px solid ${v.color}; border-radius:8px; padding:6px 10px;">
                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; flex:1; min-width:240px;">
                        <span style="font-size:11px; font-weight:800; color:${v.color}; padding:1px 7px; border-radius:4px; background:${v.color}1A; white-space:nowrap;">${esc(v.tfLabel)} · ${esc(v.badge)}</span>
                        <span style="font-size:11.5px; color:var(--text-main); font-weight:600; line-height:1.35;">${esc(v.advice)}</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                        ${gateChips}
                        <button type="button" onclick="toggleChartVerdictDetail()" style="padding:1px 7px; font-size:10.5px; color:var(--text-muted); background:transparent; border:1px solid var(--border-color); border-radius:4px; cursor:pointer;">${verdictDetailOpen ? "收起 ▴" : "依据 ▾"}</button>
                    </div>
                </div>
                ${detailHtml}
            </div>
        `;
    }

    window.toggleChartVerdictDetail = function () {
        verdictDetailOpen = !verdictDetailOpen;
        if (lastVerdictSnapshot) renderBar(lastVerdictSnapshot);
    };

    window.updateChartVerdictBar = async function (candles, symObj, interval) {
        const host = document.getElementById("chartVerdictBar");
        if (!host) return;
        if (!Array.isArray(candles) || candles.length < 25) {
            host.style.display = "none";
            return;
        }
        let oiRes = null;
        const isUs = String(symObj?.market || "").toUpperCase() === "US";
        if (!isUs && typeof fetchAlignedOiSubchartData === "function") {
            try {
                oiRes = await fetchAlignedOiSubchartData(candles, symObj, interval);
            } catch (_) {}
        }
        const v = evaluateVerdict(candles, symObj, interval, oiRes);
        if (v) {
            lastVerdictSnapshot = v;
            renderBar(v);
        }
    };
})();
