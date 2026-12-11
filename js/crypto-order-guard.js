// 🛡️ BTC 梯形 / 滚仓开单台 · 交易执行与风控升级引擎 (v101)
// 1. 正金字塔 (5:3:2) 50%/30%/20% 递减分布与第2/3档解锁前置条件提示
// 2. 实时加权均价 (P_avg) 与 阶梯锁利 / 移动止损推进建议（含手续费缓冲）
// 3. 整体止盈（全平离场）触发提醒：反向穿越 10/15 EMA + 破坏最近结构拐点 (CHoCH)
// 4. 极度恐慌区 (FNG <= 15) 倒金字塔防插针扫损提醒

(function () {
    const FEE_BUFFER_RATE = 0.0012; // 双边吃单手续费 + 滑点缓冲 (0.12%)

    function esc(str) {
        return String(str == null ? "" : str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function fmtPx(v) {
        if (!Number.isFinite(v) || v <= 0) return "--";
        return v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    }

    function getLiveFngScore() {
        if (typeof latestFngData !== "undefined" && latestFngData && Number.isFinite(Number(latestFngData.value))) {
            return Number(latestFngData.value);
        }
        try {
            const cached = JSON.parse(localStorage.getItem("quant_fng_cache") || "null");
            if (cached && Number.isFinite(Number(cached.value))) return Number(cached.value);
        } catch (_) {}
        return null;
    }

    function getLiveEmaAndChoch(side) {
        const isLong = side === "LONG";
        const liveP = (typeof currentBtcLivePrice !== "undefined" && Number.isFinite(Number(currentBtcLivePrice)) && Number(currentBtcLivePrice) > 0)
            ? Number(currentBtcLivePrice) : null;
        const strat = (typeof activeStrategy !== "undefined" && activeStrategy) ? activeStrategy : null;
        const ema10 = strat && Number.isFinite(Number(strat.ema10)) ? Number(strat.ema10) : null;
        const ema15 = strat && Number.isFinite(Number(strat.ema15)) ? Number(strat.ema15) : null;

        let emaReversed = false;
        if (liveP !== null && ema10 !== null && ema15 !== null) {
            emaReversed = isLong
                ? (liveP < ema10 && liveP < ema15)
                : (liveP > ema10 && liveP > ema15);
        }

        let chochBroken = false;
        let chochSource = "";
        let bosConfirmed = false;
        const smc = (typeof lwLastSmcSnapshot !== "undefined" && lwLastSmcSnapshot) ? lwLastSmcSnapshot : null;
        if (smc) {
            const structs = Array.isArray(smc.structures) ? smc.structures : [];
            const recent = structs.slice(-4);
            const oppDir = isLong ? -1 : 1;
            const sameDir = isLong ? 1 : -1;
            const oppChoch = recent.find(s => s && s.type === "CHoCH" && Number(s.dir) === oppDir);
            if (oppChoch || Number(smc.marketBias) === oppDir) {
                chochBroken = true;
                chochSource = oppChoch ? `主图反向 CHoCH (${fmtPx(Number(oppChoch.price))})` : "SMC 结构偏向已反转";
            }
            const sameBos = recent.find(s => s && s.type === "BOS" && Number(s.dir) === sameDir);
            if (sameBos || Number(smc.marketBias) === sameDir) {
                bosConfirmed = true;
            }
        } else if (strat && strat.bias && strat.bias !== "NEUTRAL") {
            if ((isLong && strat.bias === "SHORT") || (!isLong && strat.bias === "LONG")) {
                chochBroken = true;
                chochSource = "1H 结构偏向已反转";
            }
            if ((isLong && strat.bias === "LONG") || (!isLong && strat.bias === "SHORT")) {
                bosConfirmed = true;
            }
        }

        const emaHoldOk = liveP !== null && ema10 !== null && ema15 !== null
            ? (isLong ? (liveP >= Math.min(ema10, ema15) * 0.997) : (liveP <= Math.max(ema10, ema15) * 1.003))
            : false;

        return { liveP, ema10, ema15, emaReversed, chochBroken, chochSource, bosConfirmed, emaHoldOk };
    }

    // 1. 倒金字塔接单 (2:3:5)：右侧阶梯锁利 / 移动止损推进建议 + 左侧极度恐慌防扫针提醒
    function renderLadderGuard() {
        const trailHost = document.getElementById("btcLadderTrailBox");
        const fearHost = document.getElementById("btcFearWickGuardBox");
        const side = (typeof currentSide !== "undefined" && currentSide === "LONG") ? "LONG" : "SHORT";
        const isLong = side === "LONG";

        const equity = parseFloat(document.getElementById("btcEquity")?.value) || 0;
        const riskPct = parseFloat(document.getElementById("btcRiskPct")?.value) || 0;
        const sl = parseFloat(document.getElementById("btcSlPrice")?.value) || 0;
        const tp = parseFloat(document.getElementById("btcTpPrice")?.value) || 0;
        const p1 = parseFloat(document.getElementById("tier1Price")?.value) || 0;
        const p2 = parseFloat(document.getElementById("tier2Price")?.value) || 0;
        const p3 = parseFloat(document.getElementById("tier3Price")?.value) || 0;
        const riskAmount = equity * (riskPct / 100);

        const avgPrice = (p1 * 0.2) + (p2 * 0.3) + (p3 * 0.5);
        const deltaLoss = isLong ? (avgPrice - sl) : (sl - avgPrice);
        const deltaWin = isLong ? (tp - avgPrice) : (avgPrice - tp);
        const valid = avgPrice > 0 && deltaLoss > 0 && deltaWin > 0;

        if (trailHost) {
            if (!valid) {
                trailHost.innerHTML = `<div style="font-size:11px; color:var(--text-muted); padding:6px 8px;">填齐 3 档价位、结构止损与目标位后，自动计算加权均价与阶梯锁利推进线。</div>`;
            } else {
                const totalQty = riskAmount / deltaLoss;
                const beTrigger = isLong ? (avgPrice + deltaLoss) : (avgPrice - deltaLoss);
                const beSafe = isLong ? (avgPrice * (1 + FEE_BUFFER_RATE)) : (avgPrice * (1 - FEE_BUFFER_RATE));
                const lockTrigger = isLong ? (avgPrice + deltaLoss * 1.5) : (avgPrice - deltaLoss * 1.5);
                const lockStop = isLong ? (avgPrice + deltaLoss * 0.65) : (avgPrice - deltaLoss * 0.65);
                const lockedUsd = Math.max(0, totalQty * Math.abs(lockStop - beSafe));
                const swingWord = isLong ? "对应回调低点" : "对应反弹高点";

                trailHost.innerHTML = `
                    <div style="font-size:11.5px; font-weight:800; color:var(--text-main); margin-bottom:6px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:4px;">
                        <span>🪜 阶梯锁利 / 移动止损推进建议</span>
                        <span style="font-size:10.5px; color:var(--neon-cyan); font-family:monospace;">P̄ = ${fmtPx(avgPrice)} USDT</span>
                    </div>
                    <div style="display:flex; flex-direction:column; gap:5px; font-size:11px; line-height:1.45;">
                        <div style="display:flex; justify-content:space-between; gap:8px; padding:4px 7px; border-radius:6px; background:rgba(239,68,68,0.08); border-left:2px solid #ef4444;">
                            <span style="color:var(--text-muted);">① 首仓结构硬止损</span>
                            <b style="font-family:monospace; color:#f87171;">${fmtPx(sl)}（限亏 -$${riskAmount.toFixed(0)}）</b>
                        </div>
                        <div style="display:flex; justify-content:space-between; gap:8px; padding:4px 7px; border-radius:6px; background:rgba(245,158,11,0.08); border-left:2px solid #f59e0b;">
                            <span style="color:var(--text-muted);">② 浮盈 +1R (${fmtPx(beTrigger)}) 推保本</span>
                            <b style="font-family:monospace; color:#fbbf24;">移至 ${fmtPx(beSafe)}（含0.12%费率缓冲）</b>
                        </div>
                        <div style="display:flex; justify-content:space-between; gap:8px; padding:4px 7px; border-radius:6px; background:rgba(16,185,129,0.08); border-left:2px solid #10b981;">
                            <span style="color:var(--text-muted);">③ 顺势 +1.5R (${fmtPx(lockTrigger)}) 锁利</span>
                            <b style="font-family:monospace; color:#34d399;">推至${swingWord} ${fmtPx(lockStop)}（锁 +$${lockedUsd.toFixed(0)}）</b>
                        </div>
                    </div>
                `;
            }
        }

        // 极度恐慌区 (FNG <= 15) 防扫针提醒
        if (fearHost) {
            const fng = getLiveFngScore();
            if (fng !== null && fng <= 15) {
                const wickBufSl = sl > 0 ? (isLong ? sl * 0.9955 : sl * 1.0045) : 0;
                const zoneLabel = isLong ? "关键需求/支撑带" : "关键供给/压制带";
                fearHost.style.display = "block";
                fearHost.innerHTML = `
                    <div style="background:rgba(245,158,11,0.11); border:1px solid rgba(245,158,11,0.45); border-left:3px solid #f59e0b; border-radius:8px; padding:8px 10px; margin-top:10px; font-size:11px; line-height:1.5;">
                        <div style="font-weight:800; color:#fbbf24; margin-bottom:3px;">
                            ⚠️ 极度恐慌区（恐慌贪婪指数 = ${fng} ≤ 15）· 防插针扫损提醒
                        </div>
                        <div style="color:var(--text-main);">
                            1. <b>挂单分散</b>：倒金字塔 2:3:5 挂单分散铺在${zoneLabel}内，避免扎堆同一价位被单针吃满；<br>
                            2. <b>针尖缓冲</b>：止损位在结构外侧额外预留针尖缓冲空间${wickBufSl > 0 ? `（当前 SL ${fmtPx(sl)} → 防扫参考 <b style="color:#fbbf24; font-family:monospace;">${fmtPx(wickBufSl)}</b>）` : ""}；<br>
                            3. <b>锁死亏额</b>：严格锁死单笔最大亏损 <b style="color:#f87171;">-$${riskAmount.toFixed(2)}</b>，放宽止损时必须同步缩减仓位，严禁扛单。
                        </div>
                    </div>
                `;
            } else if (fng !== null && fng <= 25) {
                fearHost.style.display = "block";
                fearHost.innerHTML = `
                    <div style="background:rgba(56,189,248,0.08); border:1px solid rgba(56,189,248,0.28); border-radius:7px; padding:6px 9px; margin-top:8px; font-size:10.5px; color:var(--text-muted);">
                        🛡️ 当前偏恐慌区（FNG = ${fng}）：倒金字塔挂单保持分散于关键供需带，止损预留针尖余量并锁死 -$${riskAmount.toFixed(0)} 上限。
                    </div>
                `;
            } else {
                fearHost.style.display = "none";
                fearHost.innerHTML = "";
            }
        }
    }

    // 2. 正金字塔滚仓 (5:3:2)：50%/30%/20% 解锁前置条件 + 逐级锁利推进线
    function renderPyramidGuard() {
        const unlockHost = document.getElementById("btcPyrUnlockRulesBox");
        const trailHost = document.getElementById("btcPyrTrailBox");
        const side = (typeof btcPyramidSide !== "undefined" && btcPyramidSide === "SHORT") ? "SHORT" : "LONG";
        const isLong = side === "LONG";

        const p1 = parseFloat(document.getElementById("btcPyrP1")?.value) || 0;
        const sl0 = parseFloat(document.getElementById("btcPyrSl0")?.value) || 0;
        const p2 = parseFloat(document.getElementById("btcPyrP2")?.value) || 0;
        const p3 = parseFloat(document.getElementById("btcPyrP3")?.value) || 0;
        const equity = parseFloat(document.getElementById("btcPyrEquity")?.value) || 10000;
        const riskPct = parseFloat(document.getElementById("btcPyrRiskPct")?.value) || 2.0;
        const riskUsd = equity * (riskPct / 100);
        const rDist = isLong ? (p1 - sl0) : (sl0 - p1);

        const sig = getLiveEmaAndChoch(side);
        const curR = (rDist > 0 && sig.liveP) ? ((isLong ? (sig.liveP - p1) : (p1 - sig.liveP)) / rDist) : 0;
        const step2Unlocked = curR >= 1.0;
        const step3Unlocked = step2Unlocked && sig.bosConfirmed && sig.emaHoldOk;

        if (unlockHost) {
            unlockHost.innerHTML = `
                <div style="background:rgba(6,182,212,0.07); border:1px solid rgba(6,182,212,0.28); border-radius:8px; padding:8px 10px; margin-bottom:10px; font-size:11px; line-height:1.5;">
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:5px;">
                        <span style="font-weight:800; color:var(--neon-cyan);">📐 正金字塔递减仓位分布：50% → 30% → 20%</span>
                        <span style="font-size:10px; color:var(--text-muted);">顺势加仓 · 严禁倒挂重仓</span>
                    </div>
                    <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:6px;">
                        <div style="background:rgba(15,23,42,0.22); border:1px solid var(--border-color); border-radius:6px; padding:5px 8px;">
                            <div style="font-weight:700; color:#38bdf8;">① 底仓 50%（基准 1R）</div>
                            <div style="font-size:10.5px; color:var(--text-muted);">按结构设初始硬止损，限亏 -$${riskUsd.toFixed(0)}</div>
                        </div>
                        <div style="background:rgba(15,23,42,0.22); border:1px solid ${step2Unlocked ? "rgba(16,185,129,0.45)" : "var(--border-color)"}; border-radius:6px; padding:5px 8px;">
                            <div style="font-weight:700; color:${step2Unlocked ? "#34d399" : "#fbbf24"};">② 第 2 档 30% · ${step2Unlocked ? "✅ 已满足解锁" : "🔒 待解锁"}</div>
                            <div style="font-size:10.5px; color:var(--text-muted);">需首仓浮盈并推保本后解锁</div>
                        </div>
                        <div style="background:rgba(15,23,42,0.22); border:1px solid ${step3Unlocked ? "rgba(16,185,129,0.45)" : "var(--border-color)"}; border-radius:6px; padding:5px 8px;">
                            <div style="font-weight:700; color:${step3Unlocked ? "#34d399" : "#94a3b8"};">③ 第 3 档 20% · ${step3Unlocked ? "✅ 已满足解锁" : "🔒 待解锁"}</div>
                            <div style="font-size:10.5px; color:var(--text-muted);">需突破结构（BOS）且回踩 10/15 EMA 企稳后解锁</div>
                        </div>
                    </div>
                </div>
            `;
        }

        if (trailHost) {
            if (p1 <= 0 || rDist <= 0) {
                trailHost.innerHTML = `<div style="font-size:11px; color:var(--text-muted); padding:6px 8px;">输入有效的底仓均价与初始结构止损 SL0 后，自动生成 50%/30%/20% 合并均价与逐级锁利线。</div>`;
                return;
            }
            const avg2 = p2 > 0 ? ((p1 * 5 + p2 * 3) / 8) : p1;
            const avg3 = (p2 > 0 && p3 > 0) ? ((p1 * 5 + p2 * 3 + p3 * 2) / 10) : avg2;
            const bep1 = isLong ? p1 * (1 + FEE_BUFFER_RATE) : p1 * (1 - FEE_BUFFER_RATE);
            const bep2 = isLong ? avg2 * (1 + FEE_BUFFER_RATE) : avg2 * (1 - FEE_BUFFER_RATE);
            const bep3 = isLong ? avg3 * (1 + FEE_BUFFER_RATE) : avg3 * (1 - FEE_BUFFER_RATE);
            const trail2 = isLong ? Math.max(bep2, avg2 + rDist * 0.35) : Math.min(bep2, avg2 - rDist * 0.35);
            const trail3 = isLong ? Math.max(bep3, avg3 + rDist * 0.55) : Math.min(bep3, avg3 - rDist * 0.55);
            const swingWord = isLong ? "回调低点" : "反弹高点";

            trailHost.innerHTML = `
                <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:8px; padding:8px 10px; margin-bottom:10px;">
                    <div style="font-size:11.5px; font-weight:800; color:var(--text-main); margin-bottom:6px; display:flex; justify-content:space-between; flex-wrap:wrap; gap:4px;">
                        <span>🪜 实时合并均价 (P̄) 与逐级锁利推进线</span>
                        <span style="font-size:10.5px; font-family:monospace; color:var(--neon-cyan);">P̄₂ ${fmtPx(avg2)} → P̄₃ ${fmtPx(avg3)}</span>
                    </div>
                    <div style="display:flex; flex-direction:column; gap:5px; font-size:11px; line-height:1.45;">
                        <div style="display:flex; justify-content:space-between; gap:8px; padding:4px 7px; border-radius:6px; background:rgba(239,68,68,0.08); border-left:2px solid #ef4444;">
                            <span style="color:var(--text-muted);">① 首仓 (50%) 初始硬止损 → 推保本</span>
                            <b style="font-family:monospace; color:#f87171;">SL0 ${fmtPx(sl0)} → 保本 ${fmtPx(bep1)}</b>
                        </div>
                        <div style="display:flex; justify-content:space-between; gap:8px; padding:4px 7px; border-radius:6px; background:rgba(245,158,11,0.08); border-left:2px solid #f59e0b;">
                            <span style="color:var(--text-muted);">② 首滚后 (80% · P̄ ${fmtPx(avg2)}) 锁利</span>
                            <b style="font-family:monospace; color:#fbbf24;">推至${swingWord} ≥ ${fmtPx(trail2)}</b>
                        </div>
                        <div style="display:flex; justify-content:space-between; gap:8px; padding:4px 7px; border-radius:6px; background:rgba(16,185,129,0.08); border-left:2px solid #10b981;">
                            <span style="color:var(--text-muted);">③ 尾仓后 (100% · P̄ ${fmtPx(avg3)}) 移动止盈</span>
                            <b style="font-family:monospace; color:#34d399;">随趋势推至 ≥ ${fmtPx(trail3)}（保利润不转亏）</b>
                        </div>
                    </div>
                </div>
            `;
        }
    }

    // 3. 整体止盈（全平离场）触发提醒：反向穿越 10/15 EMA + 破坏最近结构拐点 (CHoCH)
    function renderFullExitAlert() {
        const host = document.getElementById("btcFullExitAlertBanner");
        if (!host) return;
        const mode = (typeof btcOrderMode !== "undefined" && btcOrderMode === "PYRAMID") ? "PYRAMID" : "LADDER";
        const side = mode === "PYRAMID"
            ? ((typeof btcPyramidSide !== "undefined" && btcPyramidSide === "SHORT") ? "SHORT" : "LONG")
            : ((typeof currentSide !== "undefined" && currentSide === "LONG") ? "LONG" : "SHORT");
        const sideCn = side === "LONG" ? "多单" : "空单";
        const sig = getLiveEmaAndChoch(side);

        const emaText = (sig.ema10 && sig.ema15)
            ? `10/15 EMA (${fmtPx(sig.ema10)} / ${fmtPx(sig.ema15)})`
            : "10/15 EMA";

        if (sig.emaReversed && sig.chochBroken) {
            host.innerHTML = `
                <div style="background:rgba(239,68,68,0.16); border:1px solid rgba(239,68,68,0.65); border-left:4px solid #ef4444; border-radius:8px; padding:8px 11px; margin-bottom:8px;">
                    <div style="font-size:12.5px; font-weight:800; color:#fca5a5;">
                        🚨 触发整体止盈 · 建议全平锁利，勿恋战防利润回吐
                    </div>
                    <div style="font-size:11px; color:#fee2e2; margin-top:3px; line-height:1.45;">
                        当前持有方向 [${sideCn}]：现价 ${sig.liveP ? fmtPx(sig.liveP) : "--"} 已反向穿越 ${emaText}，且触发结构拐点破坏（${esc(sig.chochSource || "CHoCH")}）——按纪律立即全平离场，拒绝幻想回调。
                    </div>
                </div>
            `;
        } else if (sig.emaReversed || sig.chochBroken) {
            host.innerHTML = `
                <div style="background:rgba(245,158,11,0.12); border:1px solid rgba(245,158,11,0.45); border-left:4px solid #f59e0b; border-radius:8px; padding:7px 10px; margin-bottom:8px;">
                    <div style="font-size:11.5px; font-weight:800; color:#fbbf24;">
                        ⚠️ 整体止盈预警（1/2 命中 · [${sideCn}]）
                    </div>
                    <div style="font-size:11px; color:var(--text-main); margin-top:2px;">
                        ${sig.emaReversed ? `已反向穿越 ${emaText}，紧盯最近结构拐点（CHoCH）` : `已出现结构拐点预警（${esc(sig.chochSource)}），紧盯 ${emaText}`}——两者共振即刻全平锁利，当前先收紧移动止损。
                    </div>
                </div>
            `;
        } else {
            host.innerHTML = `
                <div style="background:rgba(16,185,129,0.08); border:1px solid rgba(16,185,129,0.28); border-left:3px solid #10b981; border-radius:7px; padding:6px 10px; margin-bottom:8px; font-size:11px; color:#a7f3d0;">
                    🟢 <b>整体止盈监控中（[${sideCn}]）</b>：暂未触发「反向穿越 ${emaText} + 破坏最近结构拐点（CHoCH）」，继续按阶梯锁利线顺势持有。
                </div>
            `;
        }
    }

    window.refreshBtcOrderGuard = function () {
        renderLadderGuard();
        renderPyramidGuard();
        renderFullExitAlert();
    };

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", () => setTimeout(window.refreshBtcOrderGuard, 400), { once: true });
        } else {
            setTimeout(window.refreshBtcOrderGuard, 400);
        }
    }
})();
