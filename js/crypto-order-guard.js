// 🛡️ BTC 梯形 / 滚仓开单台 · 交易执行与风控升级引擎 (v105)
// 1. 正金字塔 (5:3:2) 50%/30%/20% 仓位拆解、单笔最大亏损上限 + R:R > 1:2 盈亏比过滤、逐档模拟激活与解锁状态
// 2. 加权持仓均价 (P_avg) + 阶梯锁利推进参考 + 「单向不回退」防呆拦截（做多只升不降 / 做空只降不升）
// 3. 整体止盈（全平离场）状态灯 + 一键复制全平执行清单 + 一键同步进可折叠复盘抽屉
// 4. 完整保留倒金字塔接单模式与极度恐慌区 (FNG <= 15) 防扫针缓冲及硬止损上限提示

(function () {
    const FEE_BUFFER_RATE = 0.0012; // 双边吃单手续费 + 滑点缓冲 (0.12%)
    const RATCHET_STORE_KEY = "koru_pyr_ratchet_sl_v105";
    const TIER_STATE_KEY = "koru_pyr_active_tiers_v105";

    const activeTiers = (() => {
        try {
            const raw = JSON.parse(sessionStorage.getItem(TIER_STATE_KEY) || "null");
            if (raw && typeof raw === "object") return { t1: true, t2: !!raw.t2, t3: !!raw.t3 };
        } catch (_) {}
        return { t1: true, t2: true, t3: true };
    })();

    const ratchetState = (() => {
        try {
            const raw = JSON.parse(sessionStorage.getItem(RATCHET_STORE_KEY) || "null");
            if (raw && typeof raw === "object") return raw;
        } catch (_) {}
        return { LONG: 0, SHORT: 0 };
    })();

    function saveTierState() {
        try { sessionStorage.setItem(TIER_STATE_KEY, JSON.stringify(activeTiers)); } catch (_) {}
    }

    function saveRatchetState() {
        try { sessionStorage.setItem(RATCHET_STORE_KEY, JSON.stringify(ratchetState)); } catch (_) {}
    }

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

    function fmtQty(v) {
        if (!Number.isFinite(v) || v <= 0) return "0.0000";
        return v.toFixed(4);
    }

    function notify(msg) {
        if (typeof showToast === "function") showToast(msg);
    }

    function buildLiqOrderAlertHtml(side, avgPrice, slPrice, leverage) {
        const lev = Math.max(1, Number(leverage) || 1);
        if (!Number.isFinite(avgPrice) || avgPrice <= 0 || !Number.isFinite(slPrice) || slPrice <= 0 || lev <= 1) return "";
        const isLong = side === "LONG";
        const liq = Math.max(0, isLong ? avgPrice * (1 - 1 / lev + 0.005) : avgPrice * (1 + 1 / lev - 0.005));
        if (!Number.isFinite(liq) || liq <= 0) return "";
        const slBeyondLiq = isLong ? (slPrice <= liq) : (slPrice >= liq);
        const slToLiqPts = isLong ? (slPrice - liq) : (liq - slPrice);
        const slToLiqPct = (slToLiqPts / avgPrice) * 100;
        const isTight = !slBeyondLiq && slToLiqPct < 1.5;
        const slDistRatio = Math.abs(avgPrice - slPrice) / avgPrice;
        const maxSafeLev = slDistRatio > 0 ? Math.max(1, Math.floor(1 / (slDistRatio + 0.01))) : 1;

        if (slBeyondLiq) {
            return `<div style="margin-top:6px; padding:6px 9px; border-radius:6px; background:rgba(239,68,68,0.14); border:1px solid var(--neon-red); border-left:4px solid var(--neon-red); font-size:11px; line-height:1.45;"><div style="font-weight:800; color:var(--neon-red);">🚨 红灯拦截：先强平后止损（止损无效！）</div><div style="color:var(--text-main); margin-top:2px;">按 <b style="font-family:monospace;">${lev}x</b> 估算强平 <b style="font-family:monospace; color:var(--neon-red);">${fmtPx(liq)}</b> 比止损 <b style="font-family:monospace;">${fmtPx(slPrice)}</b> 更早触发（早 <b>${Math.abs(slToLiqPts).toFixed(1)}</b> 点 / ${Math.abs(slToLiqPct).toFixed(2)}%），止损轮不到成交；请将杠杆降至 <b style="color:var(--neon-emerald);">≤ ${maxSafeLev}x</b> 或收紧止损。</div></div>`;
        }
        if (isTight) {
            return `<div style="margin-top:6px; padding:5px 8px; border-radius:6px; background:rgba(245,158,11,0.12); border:1px solid rgba(245,158,11,0.45); border-left:3px solid var(--neon-amber); font-size:10.5px; color:var(--text-main);">⚠️ <b>强平贴近止损</b>：${lev}x 强平 <b style="font-family:monospace;">${fmtPx(liq)}</b> 距止损仅 <b>${slToLiqPts.toFixed(1)}</b> 点（${slToLiqPct.toFixed(2)}%），插针易滑点穿仓，建议杠杆 <b style="color:var(--neon-amber);">≤ ${maxSafeLev}x</b>。</div>`;
        }
        return `<div style="margin-top:6px; padding:4px 8px; border-radius:6px; background:rgba(16,185,129,0.08); border:1px solid rgba(16,185,129,0.3); font-size:10.5px; color:var(--text-main);">✅ <b>先止损后强平校验通过</b>：${lev}x 强平 <b style="font-family:monospace;">${fmtPx(liq)}</b> · 缓冲 <b style="color:var(--neon-emerald);">+${slToLiqPct.toFixed(2)}%</b>（安全杠杆 ≤ ${maxSafeLev}x）</div>`;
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

    // 计算当前开单台上下文，供全平清单复制与一键同步复盘使用
    function buildFullExitSnapshot() {
        const mode = (typeof btcOrderMode !== "undefined" && btcOrderMode === "PYRAMID") ? "PYRAMID" : "LADDER";
        const side = mode === "PYRAMID"
            ? ((typeof btcPyramidSide !== "undefined" && btcPyramidSide === "SHORT") ? "SHORT" : "LONG")
            : ((typeof currentSide !== "undefined" && currentSide === "LONG") ? "LONG" : "SHORT");
        const isLong = side === "LONG";
        const sideCn = isLong ? "做多 (LONG)" : "做空 (SHORT)";
        const sig = getLiveEmaAndChoch(side);

        let avgPrice = 0;
        let slRef = 0;
        if (mode === "PYRAMID") {
            const p1 = parseFloat(document.getElementById("btcPyrP1")?.value) || 0;
            const p2 = parseFloat(document.getElementById("btcPyrP2")?.value) || 0;
            const p3 = parseFloat(document.getElementById("btcPyrP3")?.value) || 0;
            const sl0 = parseFloat(document.getElementById("btcPyrSl0")?.value) || 0;
            const newSl = parseFloat(document.getElementById("btcPyrNewSl")?.value) || 0;
            let wSum = 0;
            let wpSum = 0;
            if (p1 > 0) { wSum += 0.5; wpSum += p1 * 0.5; }
            if (activeTiers.t2 && p2 > 0) { wSum += 0.3; wpSum += p2 * 0.3; }
            if (activeTiers.t3 && p3 > 0) { wSum += 0.2; wpSum += p3 * 0.2; }
            avgPrice = wSum > 0 ? wpSum / wSum : p1;
            slRef = newSl > 0 ? newSl : sl0;
        } else {
            const p1 = parseFloat(document.getElementById("tier1Price")?.value) || 0;
            const p2 = parseFloat(document.getElementById("tier2Price")?.value) || 0;
            const p3 = parseFloat(document.getElementById("tier3Price")?.value) || 0;
            avgPrice = p1 * 0.2 + p2 * 0.3 + p3 * 0.5;
            slRef = parseFloat(document.getElementById("btcSlPrice")?.value) || 0;
        }

        const statusLabel = (sig.emaReversed && sig.chochBroken)
            ? "🚨 触发整体止盈 · 建议全平锁利，勿恋战防利润回吐"
            : (sig.emaReversed || sig.chochBroken)
                ? "⚠️ 整体止盈预警（1/2 命中 · 收紧移动止损）"
                : "🟢 顺势持有监控中（暂未触发全平）";

        return { mode, side, isLong, sideCn, sig, avgPrice, slRef, statusLabel };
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
        const ladderLev = parseFloat(document.getElementById("btcLadderLeverage")?.value) || 10;
        const riskAmount = equity * (riskPct / 100);

        const avgPrice = (p1 * 0.2) + (p2 * 0.3) + (p3 * 0.5);
        const deltaLoss = isLong ? (avgPrice - sl) : (sl - avgPrice);
        const deltaWin = isLong ? (tp - avgPrice) : (avgPrice - tp);
        const valid = avgPrice > 0 && deltaLoss > 0 && deltaWin > 0;
        const rr = valid ? (deltaWin / deltaLoss) : 0;

        if (trailHost) {
            if (!valid) {
                trailHost.innerHTML = `<div style="font-size:11px; color:var(--text-muted); padding:6px 8px;">填齐 3 档价位、结构止损与目标位后，自动计算加权均价（P_avg）与阶梯锁利推进线。</div>`;
            } else {
                const totalQty = riskAmount / deltaLoss;
                const beTrigger = isLong ? (avgPrice + deltaLoss) : (avgPrice - deltaLoss);
                const beSafe = isLong ? (avgPrice * (1 + FEE_BUFFER_RATE)) : (avgPrice * (1 - FEE_BUFFER_RATE));
                const lockTrigger = isLong ? (avgPrice + deltaLoss * 1.5) : (avgPrice - deltaLoss * 1.5);
                const lockStop = isLong ? (avgPrice + deltaLoss * 0.65) : (avgPrice - deltaLoss * 0.65);
                const lockedUsd = Math.max(0, totalQty * Math.abs(lockStop - beSafe));
                const swingWord = isLong ? "对应回调低点" : "对应反弹高点";
                const rrPass = rr >= 2.0;

                trailHost.innerHTML = `
                    <div style="font-size:11.5px; font-weight:800; color:var(--text-main); margin-bottom:6px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:4px;">
                        <span>🪜 阶梯锁利 / 单向移动止损推进建议</span>
                        <span style="font-size:10.5px; font-family:monospace; color:var(--neon-cyan);">P_avg = ${fmtPx(avgPrice)} · <b style="color:${rrPass ? "var(--neon-emerald)" : "var(--neon-red)"};">R:R ${rr.toFixed(2)}:1 ${rrPass ? "✅" : "⛔<2"}</b></span>
                    </div>
                    <div style="display:flex; flex-direction:column; gap:5px; font-size:11px; line-height:1.45;">
                        <div style="display:flex; justify-content:space-between; gap:8px; padding:4px 7px; border-radius:6px; background:rgba(239,68,68,0.08); border-left:2px solid var(--neon-red);">
                            <span style="color:var(--text-muted);">① 首仓结构硬止损</span>
                            <b style="font-family:monospace; color:var(--neon-red);">${fmtPx(sl)}（限亏 -$${riskAmount.toFixed(0)}）</b>
                        </div>
                        <div style="display:flex; justify-content:space-between; gap:8px; padding:4px 7px; border-radius:6px; background:rgba(245,158,11,0.08); border-left:2px solid var(--neon-amber);">
                            <span style="color:var(--text-muted);">② 浮盈 +1R (${fmtPx(beTrigger)}) 推保本</span>
                            <b style="font-family:monospace; color:var(--neon-amber);">移至 ${fmtPx(beSafe)}（含0.12%费率缓冲）</b>
                        </div>
                        <div style="display:flex; justify-content:space-between; gap:8px; padding:4px 7px; border-radius:6px; background:rgba(16,185,129,0.08); border-left:2px solid var(--neon-emerald);">
                            <span style="color:var(--text-muted);">③ 顺势 +1.5R (${fmtPx(lockTrigger)}) 锁利</span>
                            <b style="font-family:monospace; color:var(--neon-emerald);">推至${swingWord} ${fmtPx(lockStop)}（锁 +$${lockedUsd.toFixed(0)}）</b>
                        </div>
                    </div>
                    ${buildLiqOrderAlertHtml(side, avgPrice, sl, ladderLev)}
                    <div style="font-size:10px; color:var(--text-muted); margin-top:5px;">
                        🔒 单向不回退纪律：${isLong ? "做多锁利线只升不降" : "做空锁利线只降不升"}，严禁将已收紧止损往回拉。
                    </div>
                `;
            }
        }

        // 极度恐慌区 (FNG <= 15) 防扫针提醒（完整保留）
        if (fearHost) {
            const fng = getLiveFngScore();
            if (fng !== null && fng <= 15) {
                const wickBufSl = sl > 0 ? (isLong ? sl * 0.9955 : sl * 1.0045) : 0;
                const zoneLabel = isLong ? "关键需求/支撑带" : "关键供给/压制带";
                fearHost.style.display = "block";
                fearHost.innerHTML = `
                    <div style="background:rgba(245,158,11,0.11); border:1px solid rgba(245,158,11,0.45); border-left:3px solid var(--neon-amber); border-radius:8px; padding:8px 10px; margin-top:10px; font-size:11px; line-height:1.5;">
                        <div style="font-weight:800; color:var(--neon-amber); margin-bottom:3px;">
                            ⚠️ 极度恐慌区（恐慌贪婪指数 = ${fng} ≤ 15）· 防插针扫损提醒
                        </div>
                        <div style="color:var(--text-main);">
                            1. <b>挂单分散</b>：倒金字塔 2:3:5 挂单分散铺在${zoneLabel}内，避免扎堆同一价位被单针吃满；<br>
                            2. <b>针尖缓冲</b>：止损位在结构外侧额外预留针尖缓冲空间${wickBufSl > 0 ? `（当前 SL ${fmtPx(sl)} → 防扫参考 <b style="color:var(--neon-amber); font-family:monospace;">${fmtPx(wickBufSl)}</b>）` : ""}；<br>
                            3. <b>锁死亏额</b>：严格锁死单笔最大亏损 <b style="color:var(--neon-red);">-$${riskAmount.toFixed(2)}</b>，放宽止损时必须同步缩减仓位，严禁扛单。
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

    // 2. 正金字塔滚仓 (5:3:2)：50%/30%/20% 仓位拆解 + R:R > 1:2 过滤 + 解锁条件 + 实时 P_avg + 单向不回退防呆
    function renderPyramidGuard() {
        const unlockHost = document.getElementById("btcPyrUnlockRulesBox");
        const trailHost = document.getElementById("btcPyrTrailBox");
        const side = (typeof btcPyramidSide !== "undefined" && btcPyramidSide === "SHORT") ? "SHORT" : "LONG";
        const isLong = side === "LONG";

        const p1 = parseFloat(document.getElementById("btcPyrP1")?.value) || 0;
        const sl0 = parseFloat(document.getElementById("btcPyrSl0")?.value) || 0;
        const p2 = parseFloat(document.getElementById("btcPyrP2")?.value) || 0;
        const p3 = parseFloat(document.getElementById("btcPyrP3")?.value) || 0;
        const newSl = parseFloat(document.getElementById("btcPyrNewSl")?.value) || 0;
        const pyrLev = parseFloat(document.getElementById("btcPyrLeverage")?.value) || 10;
        const equity = parseFloat(document.getElementById("btcPyrEquity")?.value) || 10000;
        const riskPct = parseFloat(document.getElementById("btcPyrRiskPct")?.value) || 2.0;
        const riskUsd = equity * (riskPct / 100);
        const rDist = isLong ? (p1 - sl0) : (sl0 - p1);
        const validBase = p1 > 0 && sl0 > 0 && rDist > 0;

        // 严格按 50% / 30% / 20% (5:3:2) 拆解，首仓(50%)受单笔最大亏损硬上限 -$riskUsd 约束
        const q1 = validBase ? (riskUsd / rDist) : 0;
        const q2 = q1 * (30 / 50);
        const q3 = q1 * (20 / 50);
        const u1 = q1 * p1;
        const u2 = q2 * (p2 > 0 ? p2 : p1);
        const u3 = q3 * (p3 > 0 ? p3 : (p2 > 0 ? p2 : p1));

        // 结合 R:R > 1:2 盈亏比过滤校验（参考目标位：第3档延伸 1R 或至少 2.5R 顺势目标）
        const estTarget = validBase
            ? (p3 > 0
                ? (isLong ? Math.max(p3 + rDist * 0.8, p1 + rDist * 2.2) : Math.min(p3 - rDist * 0.8, p1 - rDist * 2.2))
                : (isLong ? p1 + rDist * 2.5 : p1 - rDist * 2.5))
            : 0;
        const rrBase = (validBase && p3 > 0)
            ? (Math.abs((p3 - p1)) / rDist)
            : (validBase ? (Math.abs(estTarget - p1) / rDist) : 0);
        const rrPass = validBase && rrBase >= 2.0;

        const sig = getLiveEmaAndChoch(side);
        const curR = (validBase && sig.liveP) ? ((isLong ? (sig.liveP - p1) : (p1 - sig.liveP)) / rDist) : 0;
        const bep1 = validBase ? (isLong ? p1 * (1 + FEE_BUFFER_RATE) : p1 * (1 - FEE_BUFFER_RATE)) : 0;
        const slAtBe = validBase && newSl > 0 && (isLong ? newSl >= bep1 : newSl <= bep1);
        const step2Unlocked = curR >= 1.0 || slAtBe;
        const step3Unlocked = step2Unlocked && sig.bosConfirmed && sig.emaHoldOk;

        // 实时加权均价 P_avg（根据已激活/模拟勾选的档位动态计算）
        let activeQty = 0;
        let activeNotional = 0;
        const activeLabels = [];
        if (validBase) {
            activeQty += q1;
            activeNotional += q1 * p1;
            activeLabels.push("①50%");
            if (activeTiers.t2 && p2 > 0) {
                activeQty += q2;
                activeNotional += q2 * p2;
                activeLabels.push("②30%");
            }
            if (activeTiers.t3 && p3 > 0) {
                activeQty += q3;
                activeNotional += q3 * p3;
                activeLabels.push("③20%");
            }
        }
        const livePavg = activeQty > 0 ? (activeNotional / activeQty) : 0;

        // 单向不回退防呆监测（做多只升不降，做空只降不升）
        let ratchetViolation = false;
        let prevBestSl = Number(ratchetState[side]) || 0;
        if (validBase && newSl > 0) {
            const tighterThanSl0 = isLong ? (newSl >= sl0) : (newSl <= sl0);
            if (prevBestSl <= 0 && tighterThanSl0) {
                ratchetState[side] = newSl;
                prevBestSl = newSl;
                saveRatchetState();
            } else if (prevBestSl > 0) {
                const isLoosened = isLong ? (newSl < prevBestSl - 0.05) : (newSl > prevBestSl + 0.05);
                const isTightened = isLong ? (newSl > prevBestSl + 0.05) : (newSl < prevBestSl - 0.05);
                if (isLoosened) {
                    ratchetViolation = true;
                } else if (isTightened) {
                    ratchetState[side] = newSl;
                    prevBestSl = newSl;
                    saveRatchetState();
                }
            }
        }

        if (unlockHost) {
            const rrBadge = !validBase
                ? `<span style="font-size:10px; color:var(--text-muted);">等待输入首仓与 SL0</span>`
                : rrPass
                    ? `<span style="font-size:10px; font-weight:800; color:var(--neon-emerald); background:rgba(16,185,129,0.12); border:1px solid rgba(16,185,129,0.35); border-radius:4px; padding:1px 6px;">🟢 R:R ${rrBase.toFixed(2)}:1 &gt; 1:2 准入</span>`
                    : `<span style="font-size:10px; font-weight:800; color:var(--neon-red); background:rgba(239,68,68,0.12); border:1px solid rgba(239,68,68,0.4); border-radius:4px; padding:1px 6px;">🔴 R:R ${rrBase.toFixed(2)}:1 低于 1:2 · 禁止盲目追高</span>`;

            unlockHost.innerHTML = `
                <div style="background:rgba(6,182,212,0.06); border:1px solid var(--border-color); border-left:3px solid var(--neon-cyan); border-radius:8px; padding:8px 10px; margin-bottom:10px; font-size:11px; line-height:1.5;">
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:6px;">
                        <span style="font-weight:800; color:var(--text-main);">📐 正金字塔滚仓 (5:3:2) · 50% / 30% / 20% 拆解与解锁校验</span>
                        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                            ${rrBadge}
                            <span style="font-size:10px; color:var(--text-muted);">单笔硬上限 -$${riskUsd.toFixed(0)}</span>
                        </div>
                    </div>
                    <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(195px, 1fr)); gap:6px;">
                        <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:6px; padding:6px 8px;">
                            <div style="display:flex; justify-content:space-between; align-items:center; gap:4px;">
                                <span style="font-weight:800; color:var(--neon-cyan);">① 第 1 档首仓 · 50%</span>
                                <span style="font-size:10px; font-family:monospace; color:var(--text-main); font-weight:700;">${fmtQty(q1)} BTC</span>
                            </div>
                            <div style="font-size:10px; font-family:monospace; color:var(--text-muted); margin:2px 0;">参考名义 ≈ $${Math.round(u1).toLocaleString()} · 1R 限亏 -$${riskUsd.toFixed(0)}</div>
                            <div style="font-size:10.5px; color:var(--text-main);">顺势结构确认后轻仓试探，<b>必须带初始硬止损</b>。</div>
                        </div>
                        <div style="background:var(--bg-subtle); border:1px solid ${step2Unlocked ? "rgba(16,185,129,0.5)" : "var(--border-color)"}; border-radius:6px; padding:6px 8px;">
                            <div style="display:flex; justify-content:space-between; align-items:center; gap:4px;">
                                <label style="display:inline-flex; align-items:center; gap:4px; cursor:pointer; font-weight:800; color:${step2Unlocked ? "var(--neon-emerald)" : "var(--neon-amber)"};">
                                    <input type="checkbox" ${activeTiers.t2 ? "checked" : ""} onchange="pyrGuardToggleTier('t2', this.checked)" style="margin:0;">
                                    ② 回踩加仓 · 30% ${step2Unlocked ? "✅" : "🔒"}
                                </label>
                                <span style="font-size:10px; font-family:monospace; color:var(--text-main); font-weight:700;">${fmtQty(q2)} BTC</span>
                            </div>
                            <div style="font-size:10px; font-family:monospace; color:var(--text-muted); margin:2px 0;">参考名义 ≈ $${Math.round(u2).toLocaleString()} · 模拟${activeTiers.t2 ? "已计入 P_avg" : "未计入"}</div>
                            <div style="font-size:10.5px; color:var(--text-main);">仅在<b>首仓已成交且浮盈达标并推进至保本线 (BE)</b> 后解锁。</div>
                        </div>
                        <div style="background:var(--bg-subtle); border:1px solid ${step3Unlocked ? "rgba(16,185,129,0.5)" : "var(--border-color)"}; border-radius:6px; padding:6px 8px;">
                            <div style="display:flex; justify-content:space-between; align-items:center; gap:4px;">
                                <label style="display:inline-flex; align-items:center; gap:4px; cursor:pointer; font-weight:800; color:${step3Unlocked ? "var(--neon-emerald)" : "var(--text-muted)"};">
                                    <input type="checkbox" ${activeTiers.t3 ? "checked" : ""} onchange="pyrGuardToggleTier('t3', this.checked)" style="margin:0;">
                                    ③ 结构延续 · 20% ${step3Unlocked ? "✅" : "🔒"}
                                </label>
                                <span style="font-size:10px; font-family:monospace; color:var(--text-main); font-weight:700;">${fmtQty(q3)} BTC</span>
                            </div>
                            <div style="font-size:10px; font-family:monospace; color:var(--text-muted); margin:2px 0;">参考名义 ≈ $${Math.round(u3).toLocaleString()} · 模拟${activeTiers.t3 ? "已计入 P_avg" : "未计入"}</div>
                            <div style="font-size:10.5px; color:var(--text-main);">仅在趋势延续、回踩 <b>10/15 EMA 企稳不破结构</b>（或突破 BOS 回踩确认）时解锁，<b>严禁阻力区前盲目追高</b>。</div>
                        </div>
                    </div>
                </div>
            `;
        }

        if (trailHost) {
            if (!validBase) {
                trailHost.innerHTML = `<div style="font-size:11px; color:var(--text-muted); padding:6px 8px;">输入有效的底仓均价与初始结构止损 SL0 后，自动计算加权持仓均价（P_avg）与单向移动锁利线。</div>`;
                return;
            }
            const avg2 = p2 > 0 ? ((p1 * 5 + p2 * 3) / 8) : p1;
            const avg3 = (p2 > 0 && p3 > 0) ? ((p1 * 5 + p2 * 3 + p3 * 2) / 10) : avg2;
            const beActive = livePavg > 0 ? (isLong ? livePavg * (1 + FEE_BUFFER_RATE) : livePavg * (1 - FEE_BUFFER_RATE)) : bep1;
            const emaAnchor = (sig.ema10 && sig.ema15)
                ? (isLong ? Math.min(sig.ema10, sig.ema15) : Math.max(sig.ema10, sig.ema15))
                : null;
            const trailStruct = isLong
                ? Math.max(beActive, avg2 + rDist * 0.35, emaAnchor ? Math.min(emaAnchor, livePavg + rDist * 1.2) : 0)
                : Math.min(beActive, avg2 - rDist * 0.35, emaAnchor ? Math.max(emaAnchor, livePavg - rDist * 1.2) : Infinity);
            const trailFinal = isLong ? Math.max(trailStruct, avg3 + rDist * 0.55) : Math.min(trailStruct, avg3 - rDist * 0.55);
            const swingWord = isLong ? "结构回调低点 / 10·15 EMA 下沿" : "结构反弹高点 / 10·15 EMA 上沿";
            const oneWayRule = isLong ? "做多只升不降（严禁下调已收紧锁利线）" : "做空只降不升（严禁上调已收紧锁利线）";

            const ratchetBanner = ratchetViolation
                ? `
                    <div style="background:rgba(239,68,68,0.14); border:1px solid var(--neon-red); border-left:4px solid var(--neon-red); border-radius:6px; padding:6px 9px; margin-top:6px; font-size:11px; color:var(--text-main);">
                        <div style="font-weight:800; color:var(--neon-red);">⛔ 单向不回退防呆拦截 · 严禁将已收紧锁利线往回拉！</div>
                        <div style="margin-top:2px;">你已将保护线推进至 <b style="font-family:monospace;">${fmtPx(prevBestSl)}</b>，当前输入 <b style="font-family:monospace; color:var(--neon-red);">${fmtPx(newSl)}</b> 违背「${oneWayRule}」。</div>
                        <div style="display:flex; gap:6px; margin-top:5px; flex-wrap:wrap;">
                            <button type="button" class="btn-outline" style="padding:2px 8px; font-size:10.5px; border-color:var(--neon-red); color:var(--neon-red);" onclick="pyrGuardRestoreRatchet()">↩ 恢复至 ${fmtPx(prevBestSl)}</button>
                            <button type="button" class="btn-outline" style="padding:2px 8px; font-size:10.5px;" onclick="pyrGuardResetRatchet()">↺ 新开一笔 · 重置单向基准</button>
                        </div>
                    </div>
                `
                : `
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-top:6px; padding:4px 7px; border-radius:6px; background:rgba(16,185,129,0.08); border:1px dashed rgba(16,185,129,0.35); font-size:10.5px; color:var(--text-main);">
                        <span>🔒 <b>单向不回退防呆已开启</b>：${oneWayRule}${prevBestSl > 0 ? `（本轮最高锁利基准 <b style="font-family:monospace; color:var(--neon-emerald);">${fmtPx(prevBestSl)}</b>）` : ""}</span>
                        ${prevBestSl > 0 ? `<button type="button" class="btn-outline" style="padding:1px 6px; font-size:10px;" onclick="pyrGuardResetRatchet()">↺ 重置基准</button>` : ""}
                    </div>
                `;

            trailHost.innerHTML = `
                <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:8px; padding:8px 10px; margin-bottom:10px;">
                    <div style="font-size:11.5px; font-weight:800; color:var(--text-main); margin-bottom:6px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
                        <span>🪜 实时加权均价 (P_avg) 与单向阶梯锁利线</span>
                        <span style="font-size:11px; font-family:monospace; color:var(--neon-cyan); font-weight:800;">
                            已激活 [${activeLabels.join("+")}] P_avg = ${fmtPx(livePavg)} (${fmtQty(activeQty)} BTC)
                        </span>
                    </div>
                    <div style="display:flex; flex-direction:column; gap:5px; font-size:11px; line-height:1.45;">
                        <div style="display:flex; justify-content:space-between; gap:8px; padding:4px 7px; border-radius:6px; background:rgba(239,68,68,0.08); border-left:2px solid var(--neon-red);">
                            <span style="color:var(--text-muted);">① 初始阶段 · 结构硬止损</span>
                            <b style="font-family:monospace; color:var(--neon-red);">SL0 ${fmtPx(sl0)}（严守 -$${riskUsd.toFixed(0)} 红线）</b>
                        </div>
                        <div style="display:flex; justify-content:space-between; gap:8px; padding:4px 7px; border-radius:6px; background:rgba(245,158,11,0.08); border-left:2px solid var(--neon-amber);">
                            <span style="color:var(--text-muted);">② 浮盈达标阶段 · 推保本线 (BE)</span>
                            <b style="font-family:monospace; color:var(--neon-amber);">BE ${fmtPx(beActive)}（含 0.12% 手续费/滑点缓冲）</b>
                        </div>
                        <div style="display:flex; justify-content:space-between; gap:8px; padding:4px 7px; border-radius:6px; background:rgba(16,185,129,0.08); border-left:2px solid var(--neon-emerald);">
                            <span style="color:var(--text-muted);">③ 顺势推进阶段 · 随 ${swingWord}</span>
                            <b style="font-family:monospace; color:var(--neon-emerald);">锁利参考 ${isLong ? "≥" : "≤"} ${fmtPx(trailFinal)}（均价演进 ${fmtPx(p1)}→${fmtPx(avg2)}→${fmtPx(avg3)}）</b>
                        </div>
                    </div>
                    ${buildLiqOrderAlertHtml(side, livePavg, newSl > 0 ? newSl : sl0, pyrLev)}
                    ${ratchetBanner}
                </div>
            `;
        }
    }

    // 3. 整体止盈（全平离场）状态灯 + 一键复制全平清单 + 一键同步进复盘记录
    function renderFullExitAlert() {
        const host = document.getElementById("btcFullExitAlertBanner");
        if (!host) return;
        const snap = buildFullExitSnapshot();
        const sig = snap.sig;
        const emaText = (sig.ema10 && sig.ema15)
            ? `10/15 EMA (${fmtPx(sig.ema10)} / ${fmtPx(sig.ema15)})`
            : "10/15 EMA";

        const actionBtns = `
            <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:6px;">
                <button type="button" class="btn-outline" style="padding:3px 9px; font-size:10.5px; font-weight:700;" onclick="pyrGuardCopyFullExitChecklist()">📋 复制全平执行清单</button>
                <button type="button" class="btn-outline" style="padding:3px 9px; font-size:10.5px; font-weight:700; border-color:var(--neon-cyan); color:var(--neon-cyan);" onclick="pyrGuardSyncExitToJournal()">📝 一键同步进复盘记录</button>
            </div>
        `;

        if (sig.emaReversed && sig.chochBroken) {
            host.innerHTML = `
                <div style="background:rgba(239,68,68,0.14); border:1px solid var(--neon-red); border-left:4px solid var(--neon-red); border-radius:8px; padding:8px 11px; margin-bottom:8px;">
                    <div style="font-size:12.5px; font-weight:800; color:var(--neon-red);">
                        🚨 触发整体止盈 · 建议全平锁利，勿恋战防利润回吐
                    </div>
                    <div style="font-size:11px; color:var(--text-main); margin-top:3px; line-height:1.45;">
                        当前方向 [${snap.sideCn}]：现价 ${sig.liveP ? fmtPx(sig.liveP) : "--"} 已反向穿越 ${emaText}，且破坏最近结构拐点（${esc(sig.chochSource || "CHoCH")}）——按纪律立即全平离场，拒绝幻想回调。
                    </div>
                    ${actionBtns}
                </div>
            `;
        } else if (sig.emaReversed || sig.chochBroken) {
            host.innerHTML = `
                <div style="background:rgba(245,158,11,0.12); border:1px solid var(--neon-amber); border-left:4px solid var(--neon-amber); border-radius:8px; padding:7px 10px; margin-bottom:8px;">
                    <div style="font-size:11.5px; font-weight:800; color:var(--neon-amber);">
                        ⚠️ 整体止盈预警（1/2 命中 · [${snap.sideCn}]）
                    </div>
                    <div style="font-size:11px; color:var(--text-main); margin-top:2px;">
                        ${sig.emaReversed ? `已反向穿越 ${emaText}，紧盯最近结构拐点（CHoCH）` : `已出现结构拐点预警（${esc(sig.chochSource)}），紧盯 ${emaText}`}——两者共振即刻全平锁利，当前先收紧单向移动止损。
                    </div>
                    ${actionBtns}
                </div>
            `;
        } else {
            host.innerHTML = `
                <div style="background:rgba(16,185,129,0.08); border:1px solid rgba(16,185,129,0.35); border-left:3px solid var(--neon-emerald); border-radius:7px; padding:6px 10px; margin-bottom:8px; font-size:11px; color:var(--text-main);">
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
                        <span><b style="color:var(--neon-emerald);">🟢 整体止盈状态灯（[${snap.sideCn}]）</b>：暂未触发「反向穿越 ${emaText} + 破坏最近结构拐点（CHoCH）」，按单向锁利线顺势持有。</span>
                        <span style="display:inline-flex; gap:5px;">
                            <button type="button" class="btn-outline" style="padding:2px 7px; font-size:10px;" onclick="pyrGuardCopyFullExitChecklist()">📋 复制平仓清单</button>
                            <button type="button" class="btn-outline" style="padding:2px 7px; font-size:10px;" onclick="pyrGuardSyncExitToJournal()">📝 记入复盘</button>
                        </span>
                    </div>
                </div>
            `;
        }
    }

    window.pyrGuardToggleTier = function (tierKey, checked) {
        if (tierKey === "t2" || tierKey === "t3") {
            activeTiers[tierKey] = !!checked;
            saveTierState();
            renderPyramidGuard();
        }
    };

    window.pyrGuardRestoreRatchet = function () {
        const side = (typeof btcPyramidSide !== "undefined" && btcPyramidSide === "SHORT") ? "SHORT" : "LONG";
        const best = Number(ratchetState[side]) || 0;
        const el = document.getElementById("btcPyrNewSl");
        if (el && best > 0) {
            el.value = best.toFixed(1);
            if (typeof calculateBtcPyramid === "function") calculateBtcPyramid();
            renderPyramidGuard();
            notify(`🔒 已恢复单向锁利线至 ${fmtPx(best)}（严格遵守不回退纪律）`);
        }
    };

    window.pyrGuardResetRatchet = function () {
        const side = (typeof btcPyramidSide !== "undefined" && btcPyramidSide === "SHORT") ? "SHORT" : "LONG";
        ratchetState[side] = 0;
        saveRatchetState();
        renderPyramidGuard();
        notify("↺ 已重置本轮单向锁利基准线");
    };

    window.pyrGuardCopyFullExitChecklist = function () {
        const snap = buildFullExitSnapshot();
        const sig = snap.sig;
        const lines = [
            `【koru-radar 整体止盈 / 全平离场执行清单】`,
            `状态：${snap.statusLabel}`,
            `模式：${snap.mode === "PYRAMID" ? "正金字塔滚仓 (5:3:2)" : "倒金字塔接单 (2:3:5)"} | 方向：${snap.sideCn}`,
            `现价：${sig.liveP ? fmtPx(sig.liveP) : "--"} USDT | 加权均价 P_avg：${fmtPx(snap.avgPrice)} USDT | 当前锁利线：${fmtPx(snap.slRef)} USDT`,
            `触发依据：10/15 EMA = ${sig.ema10 ? fmtPx(sig.ema10) : "--"} / ${sig.ema15 ? fmtPx(sig.ema15) : "--"}（${sig.emaReversed ? "已反向穿越" : "未穿越"}） + 结构拐点 CHoCH（${sig.chochBroken ? (sig.chochSource || "已破坏") : "未破坏"}）`,
            `执行动作：`,
            `1. 撤销全部剩余加仓/止盈限价委托，防止反手误成交；`,
            `2. 100% 市价（或紧贴盘口限价）全平当前持仓，坚决锁利；`,
            `3. 禁止在跌破/突破 10/15 EMA + CHoCH 后恋战幻想回调，防止利润回吐 50%~100%。`
        ];
        const text = lines.join("\n");
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(() => notify("📋 已复制全平离场执行清单")).catch(() => notify("⚠️ 复制失败，请检查浏览器剪贴板权限"));
        } else {
            notify("⚠️ 当前环境不支持一键复制");
        }
    };

    window.pyrGuardSyncExitToJournal = function () {
        const snap = buildFullExitSnapshot();
        const sig = snap.sig;
        const noteText = `[整体止盈巡检 · ${snap.sideCn}] ${snap.statusLabel} | 现价 ${sig.liveP ? fmtPx(sig.liveP) : "--"} | P_avg ${fmtPx(snap.avgPrice)} | 锁利线 ${fmtPx(snap.slRef)} | 10/15 EMA(${sig.emaReversed ? "反向穿越" : "未破"}) + CHoCH(${sig.chochBroken ? "已破坏" : "未破"})`;
        const inp = document.getElementById("djNoteInput");
        if (inp && typeof window.submitDisciplineNote === "function") {
            inp.value = noteText;
            window.submitDisciplineNote();
            if (typeof window.toggleDisciplineDrawer === "function") {
                window.toggleDisciplineDrawer(true);
            }
        } else {
            notify("⚠️ 未找到复盘抽屉输入框，请先打开纪律复盘抽屉");
        }
    };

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
