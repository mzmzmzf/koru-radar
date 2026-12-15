// 🧠 盘面五维联动裁判引擎 (v95)
// 核心原则：主图 K 线结构定方向与进出场 (70%) + 副图/盘外数据做「一票否决」与「仓位油门」 (30%)
// 新增：持续负资金费率（连负期数 & 累计贴水）空头拥挤/轧空护栏，自动拦截拥挤底部追空并提醒空单收紧止盈/离场
// 独立读取底层数据缓存，收起所有副图照样 100% 实时在线；仅在全维度共振时亮起「💎 高确定性机会 · 可放大仓位」

(function () {
    const VERDICT_HIDDEN_KEY = "quant_verdict_bar_hidden";
    let verdictDetailOpen = false;
    let verdictBarHidden = false;
    try {
        verdictBarHidden = localStorage.getItem(VERDICT_HIDDEN_KEY) === "1";
    } catch (_) {}
    let lastVerdictSnapshot = null;
    const FUNDING_CACHE = new Map();
    const FUNDING_CACHE_TTL_MS = 5 * 60 * 1000;

    function syncVerdictBarToggleButton() {
        const btn = document.getElementById("btnToggleVerdictBar");
        if (btn) btn.classList.toggle("active", !verdictBarHidden);
    }

    function syncVolatilityGuardTopBadge(active, ratio, symObj, tfLabel) {
        const btn = document.getElementById("btnVolatilityGuardBadge");
        if (!btn) return;
        if (!active) {
            btn.style.display = "none";
            return;
        }
        const symTag = symObj?.ticker || symObj?.label || "当前标的";
        btn.style.display = "inline-flex";
        btn.textContent = `🛑 极端波动·降频 (${ratio.toFixed(1)}×ATR)`;
        btn.title = `${symTag} (${tfLabel}) 单根波幅或跳空达 ${ratio.toFixed(1)}×ATR14，建议切回「观望等结构重塑」，严禁极端脉冲中强行做单或扛单（点击查看裁判依据）`;
    }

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

    function resolveCryptoBase(symObj) {
        if (!symObj) return null;
        if (String(symObj.market || "").toUpperCase() === "US") return null;
        const raw = String(symObj.bnSymbol || symObj.ticker || symObj.label || "").toUpperCase();
        const base = raw.replace(/(USDC|USDT|USD|-SWAP|-USDT|-USD|\.P)$/g, "").replace(/[^A-Z0-9]/g, "");
        if (!base || ["EWY", "KORU", "QQQ", "NVDA", "SOXX", "SMH", "SPY", "MSTR", "IBIT"].includes(base)) return null;
        return base;
    }

    async function fetchFundingJson(host, path, paramsObj) {
        const u = new URL(path, "https://" + host);
        if (paramsObj) u.search = new URLSearchParams(paramsObj).toString();
        const url = u.toString();
        if (typeof smartFetchJson === "function") {
            try {
                const res = await smartFetchJson(url, { timeoutMs: 6500 });
                if (res && res.data !== undefined && res.data !== null) return res.data;
            } catch (_) {}
        }
        try {
            const res = await fetch(url);
            if (res.ok) return await res.json();
        } catch (_) {}
        return null;
    }

    async function fetchFundingStreak(symObj) {
        const base = resolveCryptoBase(symObj);
        if (!base) return null;

        const cached = FUNDING_CACHE.get(base);
        if (cached && (Date.now() - cached.ts) < FUNDING_CACHE_TTL_MS) {
            return cached.info;
        }

        let rows = null;
        let source = "";

        // 1. 主源：Binance 永续历史资金费率（最近 12 期 ≈ 96H）
        const bnRes = await fetchFundingJson("fapi.binance.com", "/fapi/v1/fundingRate", {
            symbol: `${base}USDT`,
            limit: "12"
        });
        if (Array.isArray(bnRes) && bnRes.length >= 2) {
            rows = bnRes
                .map(r => ({ ts: Number(r.fundingTime), rate: Number(r.fundingRate) }))
                .filter(r => Number.isFinite(r.ts) && Number.isFinite(r.rate))
                .sort((a, b) => a.ts - b.ts);
            source = "币安";
        }

        // 2. 容灾源：OKX 永续历史资金费率
        if (!rows || rows.length < 2) {
            const okxRes = await fetchFundingJson("www.okx.com", "/api/v5/public/funding-rate-history", {
                instId: `${base}-USDT-SWAP`,
                limit: "12"
            });
            if (okxRes && String(okxRes.code) === "0" && Array.isArray(okxRes.data) && okxRes.data.length >= 2) {
                rows = okxRes.data
                    .map(r => ({ ts: Number(r.fundingTime), rate: Number(r.fundingRate) }))
                    .filter(r => Number.isFinite(r.ts) && Number.isFinite(r.rate))
                    .sort((a, b) => a.ts - b.ts);
                source = "OKX";
            }
        }

        if (!rows || rows.length < 2) return null;

        const latestRatePct = rows[rows.length - 1].rate * 100;
        let negStreak = 0;
        let cumNegPct = 0;
        for (let i = rows.length - 1; i >= 0; i--) {
            if (rows[i].rate < 0) {
                negStreak++;
                cumNegPct += rows[i].rate * 100;
            } else {
                break;
            }
        }

        const last3 = rows.slice(-3);
        const cum24hPct = last3.reduce((s, r) => s + r.rate * 100, 0);
        const intervalHrs = rows.length >= 2
            ? Math.max(1, Math.round((rows[rows.length - 1].ts - rows[rows.length - 2].ts) / 3600000))
            : 8;
        const streakHours = negStreak * intervalHrs;

        let level = "NORMAL"; // 'NORMAL' | 'WARN' | 'HIGH'
        if (negStreak >= 6 || (negStreak >= 3 && cum24hPct <= -0.04)) {
            level = "HIGH";
        } else if (negStreak >= 3 || cum24hPct <= -0.03 || latestRatePct <= -0.015) {
            level = "WARN";
        }

        const info = {
            base,
            source,
            latestRatePct,
            negStreak,
            streakHours,
            cumNegPct,
            cum24hPct,
            level
        };
        FUNDING_CACHE.set(base, { info, ts: Date.now() });
        return info;
    }

    function evaluateVerdict(candles, symObj, interval, oiRes, fundingInfo) {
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

        // 5. 持续负资金费率护栏（空头拥挤 / 轧空燃料检测）
        const negFundLevel = (!isUs && fundingInfo) ? fundingInfo.level : "NORMAL";
        const negFundActive = negFundLevel === "WARN" || negFundLevel === "HIGH";
        const negFundHigh = negFundLevel === "HIGH";
        const negFundTag = (!isUs && fundingInfo && negFundActive)
            ? (fundingInfo.negStreak >= 2
                ? `资费连负 ${fundingInfo.negStreak} 期 (${fundingInfo.streakHours}H · 累计 ${fundingInfo.cumNegPct.toFixed(3)}%)`
                : `负资费加深 (${fundingInfo.latestRatePct.toFixed(4)}%)`)
            : "";
        let fundDesc = isUs ? "美股品种无永续资金费率" : "资金费率同步中";
        let fundDot = "#94a3b8";
        if (!isUs && fundingInfo) {
            const latestStr = `${fundingInfo.latestRatePct >= 0 ? "+" : ""}${fundingInfo.latestRatePct.toFixed(4)}%`;
            if (negFundHigh) {
                fundDot = "#ef4444";
                fundDesc = `${fundingInfo.source}连负 ${fundingInfo.negStreak} 期 (${fundingInfo.streakHours}H · 累计 ${fundingInfo.cumNegPct.toFixed(3)}%) · 空头极度拥挤，轧空高危`;
            } else if (negFundActive) {
                fundDot = "#f59e0b";
                fundDesc = `${fundingInfo.source}${fundingInfo.negStreak >= 2 ? `连负 ${fundingInfo.negStreak} 期 (${fundingInfo.streakHours}H)` : `最新 ${latestStr}`} · 24H累计 ${fundingInfo.cum24hPct.toFixed(3)}% · 警惕轧空，勿追空`;
            } else {
                fundDot = "#10b981";
                fundDesc = `${fundingInfo.source}最新 ${latestStr} · 24H累计 ${fundingInfo.cum24hPct >= 0 ? "+" : ""}${fundingInfo.cum24hPct.toFixed(3)}%（正常）`;
            }
        }

        // 6. 静音事件过滤器（期权48H强磁力 + 命中当前标的的提前预警/当日红灯事件标签）
        let optMagnet = false;
        let optHint = "";
        if (!isUs && typeof window.getOptionsExpiryActionability === "function") {
            const optEv = window.getOptionsExpiryActionability();
            if (optEv && optEv.level === "FOCUS") {
                optMagnet = true;
                optHint = `⚡ 期权48H强磁力（痛点 ${optEv.maxPainStr}），防画门`;
            }
        }
        let activeEventFlag = null;
        if (typeof window.getActiveEventFlagsForSymbol === "function") {
            const flags = window.getActiveEventFlagsForSymbol(symObj);
            if (Array.isArray(flags) && flags.length) {
                activeEventFlag = flags[0];
            }
        }
        const eventFlagLock = Boolean(activeEventFlag && activeEventFlag.strictLock);
        if (activeEventFlag) {
            const evIcon = activeEventFlag.isPreWarn ? "🟡" : "🚨";
            const phaseTag = activeEventFlag.phaseLabel ? `[${activeEventFlag.phaseLabel}] ` : "";
            const evPrefix = `${evIcon} ${phaseTag}${activeEventFlag.title.slice(0, 18)}：${activeEventFlag.riskNote}`;
            optHint = optHint ? `${optHint} · ${evPrefix}` : evPrefix;
        }

        // 7. 高波动 / 跳空日「降频/空仓」纪律灯（ATR14 异常脉冲检测）
        let extremeVolAlert = false;
        let extremeVolRatio = 0;
        let extremeVolDesc = "";
        if (n >= 16) {
            let trSum = 0;
            let trCnt = 0;
            for (let i = n - 15; i < n - 1; i++) {
                const c = candles[i];
                const p = candles[i - 1];
                const hi = Number(c.high), lo = Number(c.low), pc = Number(p.close);
                if (Number.isFinite(hi) && Number.isFinite(lo) && Number.isFinite(pc)) {
                    const tr = Math.max(hi - lo, Math.abs(hi - pc), Math.abs(lo - pc));
                    if (tr > 0) { trSum += tr; trCnt++; }
                }
            }
            const atr14 = trCnt > 0 ? (trSum / trCnt) : 0;
            const prevBar = candles[n - 2];
            const lastHi = Number(last.high), lastLo = Number(last.low), lastOpen = Number(last.open);
            const prevClose = Number(prevBar?.close);
            if (atr14 > 0 && Number.isFinite(lastHi) && Number.isFinite(lastLo) && Number.isFinite(prevClose)) {
                const curTr = Math.max(lastHi - lastLo, Math.abs(lastHi - prevClose), Math.abs(lastLo - prevClose));
                const curBody = Math.abs(close - lastOpen);
                const openGap = Math.abs(lastOpen - prevClose);
                const trRatio = curTr / atr14;
                const bodyRatio = curBody / atr14;
                const gapRatio = openGap / atr14;
                extremeVolRatio = Math.max(trRatio, bodyRatio, gapRatio);
                if (trRatio >= 2.3 || bodyRatio >= 2.0 || gapRatio >= 1.5) {
                    extremeVolAlert = true;
                    const reason = gapRatio >= 1.5
                        ? `跳空缺口达 ${gapRatio.toFixed(1)}×ATR`
                        : `单根波幅达 ${trRatio.toFixed(1)}×ATR`;
                    extremeVolDesc = `🛑 高波动/跳空纪律灯：${reason}（${tfLabel}），切回观望等结构重塑，严禁强行做单或扛单`;
                    optHint = optHint ? `${extremeVolDesc} · ${optHint}` : extremeVolDesc;
                }
            }
        }
        syncVolatilityGuardTopBadge(extremeVolAlert, extremeVolRatio, symObj, tfLabel);

        // 8. 1-2-3 底部反转 & 防地板加空刹车联动（仅在用户开启 1-2-3 模块时生效）
        const rev123Snap = (typeof window.lwLastReversal123Snapshot !== "undefined" && window.lwLastReversal123Snapshot && window.lwLastReversal123Snapshot.enabled)
            ? window.lwLastReversal123Snapshot
            : null;
        const floorBrakeActive = Boolean(rev123Snap && rev123Snap.floorShortBrake && rev123Snap.floorShortBrake.active);
        const rev123BreakActive = Boolean(rev123Snap && rev123Snap.recentBreakoutActive);
        if (rev123BreakActive) {
            const brkNote = "▲ 1-2-3破前高反转已确认，空单优先移动止盈/锁利离场";
            optHint = optHint ? `${brkNote} · ${optHint}` : brkNote;
        } else if (floorBrakeActive) {
            const flrNote = `${rev123Snap.floorShortBrake.text}：${rev123Snap.floorShortBrake.detail}`;
            optHint = optHint ? `${flrNote} · ${optHint}` : flrNote;
        }

        // ==================== 裁判合成（主图定调 + 盘外否决/油门 + 持续负资费护栏 + 高波动降频灯） ====================
        let tier = "WAIT";
        let badge = "🟡 分歧观望 · 轻仓或不动";
        let advice = "主图结构与量仓信号尚未对齐，胜率不足，管住手等明确破位";
        let color = "#f59e0b";
        let bg = "rgba(245, 158, 11, 0.08)";
        let sizing = "仓位建议：观望 / 0–20% 极轻仓";

        // 情形 -1：🛑 极端波动/跳空纪律灯（单根波幅或跳空远超常规均值，强制切回降频观望）
        if (extremeVolAlert) {
            tier = "VOL_STANDDOWN";
            badge = `🛑 高波动/跳空纪律灯 (${extremeVolRatio.toFixed(1)}×ATR) · 降频观望`;
            advice = `当前 ${tfLabel} 周期出现极端波动/跳空脉冲（${extremeVolRatio.toFixed(1)}×ATR14），盘口失真——立即切回「观望等结构重塑」，严禁在极端脉冲中强行做单或扛单`;
            color = "#ef4444";
            bg = "rgba(239, 68, 68, 0.14)";
            sizing = "仓位建议：空仓观望 / 已有持仓仅收紧保护，绝不逆势加仓";
        }
        // 情形 0：🚨 持续负资费 + 价格止跌/买盘抬头（高危轧空区，优先保护空单落袋）
        else if (!isUs && negFundActive && (negFundHigh || (fundingInfo.negStreak >= 3 && (obvDir >= 0 || p3Pct >= 0.1 || oiDir === 1))) && (structDir >= 0 || obvDir >= 0 || p3Pct >= 0.15)) {
            tier = "SQUEEZE_WARN";
            badge = negFundHigh ? "🚨 持续负资费轧空高危 · 空单优先减仓/离场" : "⚠️ 持续负资费警示 · 空单慎重去留";
            advice = `${negFundTag}，空头贴水拥挤且盘面跌势钝化${obvDir > 0 ? "/买盘抬头" : ""}——严禁追新空，持有空单优先分批落袋或收紧保本止损`;
            color = negFundHigh ? "#ef4444" : "#f59e0b";
            bg = negFundHigh ? "rgba(239, 68, 68, 0.12)" : "rgba(245, 158, 11, 0.12)";
            sizing = "仓位建议：严禁追空 · 持空优先减仓 50%+ 或移动保本";
        }
        // 情形 1：💎 高确定性多头机会（五维全共振，事件风控窗口期内自动降级，禁止重仓追高）
        else if (structDir === 1 && obvDir === 1 && volExpanding && !optMagnet && !eventFlagLock && (isUs || (oiDir === 1 && longCleared && (cbPrem === null || cbPrem >= -0.02)))) {
            tier = "HIGH_LONG";
            badge = "💎 高确定性多头 · 可适度放大仓位";
            advice = "主图多头排列 + 放量双多共振" + (isUs ? "，右侧顺势确立" : " + 币本位真多增仓 + 多头拥挤已出清") + (negFundActive ? `（叠加${negFundTag}逼空助推）` : "") + "，满足发令枪，可按 5:3:2 计划适度放大仓位推进";
            color = "#10b981";
            bg = "rgba(16, 185, 129, 0.14)";
            sizing = "仓位建议：高确定性 · 可适度放大 / 推进滚仓";
        }
        // 情形 2：💎 高确定性空头机会（持续负资费、事件窗口或触发防地板加空刹车时自动禁开「放大空仓」）
        else if (structDir === -1 && obvDir === -1 && volExpanding && !optMagnet && !negFundActive && !eventFlagLock && !floorBrakeActive && !rev123BreakActive && (isUs || (oiDir === 1 && longCrowded))) {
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
            advice = `价格仍在 MA50 下方反抽（+${p3Pct.toFixed(2)}%），但${oiDir === -1 ? "币本位 OI 同步下降" : "量能未连续放大"}，属空头平仓虚火——不追多${negFundActive ? `；另注意${negFundTag}，空单收紧移动止盈防深轧` : "、不乱平保护空单"}`;
            color = "#f97316";
            bg = "rgba(249, 115, 22, 0.11)";
            sizing = negFundActive ? "仓位建议：不追多 · 持续负资费下空单收紧止盈" : "仓位建议：严禁追多 · 保留空单移动止盈";
        }
        // 情形 4：⛔ 否决抄底（空头结构 + 空头增仓或散户仍 >63% 拥挤）
        else if (structDir === -1 && (!isUs ? (oiDir === 1 || longCrowded) : obvDir === -1)) {
            tier = "VETO_DIP";
            badge = negFundActive ? "⛔ 勿抄底 · ⚠️ 持续负资费勿追空" : "⛔ 否决抄底 · 空头加压未出清";
            advice = `${structDesc}${oiDir === 1 ? " + 空头主动加仓" : ""}${longCrowded ? ` + 全网多头 ${longPct.toFixed(1)}% 未投降` : ""}${negFundActive ? `；但${negFundTag}，老空单收紧止盈/分批落袋，严禁再追新空` : "——严禁左侧接飞刀，耐心等右侧结构拐头"}`;
            color = "#ef4444";
            bg = "rgba(239, 68, 68, 0.10)";
            sizing = negFundActive ? "仓位建议：禁抄底亦禁追空 · 持空收紧止盈防轧空" : "仓位建议：禁止左侧抄底 · 空单继续保护";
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
            badge = negFundActive ? "⚠️ 空头延续 · 持续负资费收紧止盈" : "✅ 空头顺势放行 · 常规保护持有";
            advice = negFundActive
                ? `主图仍偏空，但${negFundTag}，空头贴水磨损且防反抽轧空——严禁追空，老空单分批止盈并收紧保护`
                : (oiDir === -1
                    ? "空头结构延续但 OI 正在减仓去杠杆（多头出清中），持有保护空单，不急于在低位追空"
                    : "主图空头与量能双空一致，按计划持有空单并逐步下移止盈保护");
            color = negFundActive ? "#f59e0b" : "#fb7185";
            bg = negFundActive ? "rgba(245, 158, 11, 0.10)" : "rgba(244, 63, 94, 0.08)";
            sizing = negFundActive ? "仓位建议：严禁追空 · 持空分批锁盈/慎重去留" : "仓位建议：常规顺势持有 · 逐步锁盈";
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

        if (eventFlagLock) {
            sizing = `🛡️ 事件窗口收紧：提高右侧确认门槛 · 维持轻仓侦察兵 · 不追现价（原建议：${sizing.replace(/^仓位建议：/, "")}）`;
        }

        const dotColor = (dir) => dir > 0 ? "#10b981" : (dir < 0 ? "#ef4444" : "#94a3b8");
        const sentDot = isUs ? "#94a3b8" : (longCleared ? "#10b981" : (longCrowded ? "#ef4444" : "#f59e0b"));
        const gates = [
            { name: "结构", color: dotColor(structDir), desc: structDesc },
            { name: "量能", color: dotColor(obvDir), desc: obvDesc },
            { name: "OI", color: isUs ? "#94a3b8" : (oiDir === 1 ? "#38bdf8" : (oiDir === -1 ? "#f59e0b" : "#94a3b8")), desc: oiDesc },
            { name: "情绪", color: sentDot, desc: sentDesc }
        ];
        if (!isUs) {
            gates.push({
                name: negFundActive ? `资费连负${fundingInfo.negStreak}期` : "资费",
                color: fundDot,
                desc: fundDesc
            });
        }
        if (activeEventFlag) {
            const gateName = activeEventFlag.phaseLabel || (activeEventFlag.isPreWarn ? "🟡 事件预警" : "🚨 事件窗");
            const gateColor = !activeEventFlag.isPreWarn && (activeEventFlag.category === "EX_DIV" || activeEventFlag.stance === "BEARISH")
                ? "#ef4444"
                : "#f59e0b";
            gates.push({
                name: gateName,
                color: gateColor,
                desc: `${activeEventFlag.title} [${activeEventFlag.stanceLabel}] · ${activeEventFlag.riskNote}`
            });
        }
        if (rev123BreakActive) {
            gates.push({
                name: "▲ 破前高反转",
                color: "#10b981",
                desc: `1-2-3 底部反转已收盘站上颈线 ${rev123Snap.latestBreakout?.h1Price?.toFixed(2) || "--"}，顺势空单及时移动止盈/锁利离场`
            });
        } else if (floorBrakeActive) {
            gates.push({
                name: "🛑 防地板加空",
                color: rev123Snap.floorShortBrake.level === "HIGH" ? "#ef4444" : "#f59e0b",
                desc: `${rev123Snap.floorShortBrake.text} · ${rev123Snap.floorShortBrake.detail}`
            });
        }

        const isBtc = !isUs && String(symObj?.bnSymbol || symObj?.ticker || symObj?.label || "").toUpperCase().includes("BTC");

        return {
            tfLabel,
            symLabel: symObj?.ticker || symObj?.label || "",
            isBtc,
            tier, badge, advice, color, bg, sizing, optHint,
            gates
        };
    }

    function renderBar(v) {
        const host = document.getElementById("chartVerdictBar");
        syncVerdictBarToggleButton();
        if (!host || !v) return;
        if (verdictBarHidden) {
            host.style.display = "none";
            return;
        }
        host.style.display = "block";

        let btcChipHtml = "";
        if (v.isBtc && typeof window.getBtcTurnRadarInlineChip === "function") {
            const chip = window.getBtcTurnRadarInlineChip();
            if (chip) {
                btcChipHtml = `
                    <button type="button" onclick="toggleChartVerdictDetail()" title="${esc(chip.title)}" style="display:inline-flex; align-items:center; gap:4px; font-size:10.5px; font-weight:700; color:${chip.color}; padding:1px 7px; border-radius:999px; border:1px solid ${chip.color}55; background:${chip.bg}; white-space:nowrap; cursor:pointer;">${esc(chip.label)}</button>
                `;
            }
        }

        const gateChips = v.gates.map(g => `
            <span title="${esc(g.desc)}" style="display:inline-flex; align-items:center; gap:4px; font-size:10.5px; color:var(--text-muted); padding:1px 6px; border-radius:999px; border:1px solid var(--border-color); background:rgba(15,23,42,0.06); white-space:nowrap;">
                <span style="width:6px; height:6px; border-radius:50%; background:${g.color}; display:inline-block;"></span>${esc(g.name)}
            </span>
        `).join("");

        const btcDetailHtml = (verdictDetailOpen && v.isBtc && typeof window.renderBtcTurnInlineDetailHtml === "function")
            ? window.renderBtcTurnInlineDetailHtml()
            : "";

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
            ${btcDetailHtml}
        ` : "";

        host.innerHTML = `
            <div style="background:${v.bg}; border:1px solid ${v.color}44; border-left:3px solid ${v.color}; border-radius:8px; padding:5px 10px;">
                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                    <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap; flex:1; min-width:220px;">
                        <span style="font-size:11px; font-weight:800; color:${v.color}; padding:1px 7px; border-radius:4px; background:${v.color}1A; white-space:nowrap;">${esc(v.tfLabel)} · ${esc(v.badge)}</span>
                        <span style="font-size:11.5px; color:var(--text-main); font-weight:600; line-height:1.35;">${esc(v.advice)}</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                        ${btcChipHtml}
                        ${gateChips}
                        <button type="button" onclick="toggleChartVerdictDetail()" style="padding:1px 7px; font-size:10.5px; color:var(--text-muted); background:transparent; border:1px solid var(--border-color); border-radius:4px; cursor:pointer;">${verdictDetailOpen ? "收起 ▴" : "依据 ▾"}</button>
                        <button type="button" onclick="toggleChartVerdictBarVisible(false)" title="沉浸式看盘：隐藏顶部裁判条（可在右上角四宫格指标抽屉 → 🧠 裁判条随时恢复）" style="padding:1px 6px; font-size:11px; line-height:1.2; color:var(--text-muted); background:transparent; border:1px solid var(--border-color); border-radius:4px; cursor:pointer;">✕</button>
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

    window.jumpToVolatilityGuard = function () {
        if (typeof switchTab === "function") {
            const chartPane = document.getElementById("tab-chart");
            if (!chartPane || !chartPane.classList.contains("active")) {
                switchTab("chart");
            }
        }
        if (verdictBarHidden && typeof window.toggleChartVerdictBarVisible === "function") {
            window.toggleChartVerdictBarVisible(true);
        }
        verdictDetailOpen = true;
        if (lastVerdictSnapshot) renderBar(lastVerdictSnapshot);
        const host = document.getElementById("chartVerdictBar");
        if (host && typeof host.scrollIntoView === "function") {
            host.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
    };

    window.toggleChartVerdictBarVisible = function (forceShow) {
        verdictBarHidden = typeof forceShow === "boolean" ? !forceShow : !verdictBarHidden;
        try {
            localStorage.setItem(VERDICT_HIDDEN_KEY, verdictBarHidden ? "1" : "0");
        } catch (_) {}
        syncVerdictBarToggleButton();
        const host = document.getElementById("chartVerdictBar");
        if (verdictBarHidden) {
            if (host) host.style.display = "none";
        } else if (lastVerdictSnapshot) {
            renderBar(lastVerdictSnapshot);
        }
        if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
        }
    };

    window.refreshChartVerdictBarFromCache = function () {
        if (lastVerdictSnapshot && !verdictBarHidden) {
            renderBar(lastVerdictSnapshot);
        }
    };

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", syncVerdictBarToggleButton, { once: true });
        } else {
            syncVerdictBarToggleButton();
        }
    }

    window.updateChartVerdictBar = async function (candles, symObj, interval) {
        const host = document.getElementById("chartVerdictBar");
        if (!host) return;
        if (!Array.isArray(candles) || candles.length < 25) {
            host.style.display = "none";
            return;
        }
        let oiRes = null;
        let fundingInfo = null;
        const isUs = String(symObj?.market || "").toUpperCase() === "US";
        if (!isUs) {
            const [oiOut, fundOut] = await Promise.all([
                typeof fetchAlignedOiSubchartData === "function"
                    ? fetchAlignedOiSubchartData(candles, symObj, interval).catch(() => null)
                    : Promise.resolve(null),
                fetchFundingStreak(symObj).catch(() => null)
            ]);
            oiRes = oiOut;
            fundingInfo = fundOut;
        }
        const v = evaluateVerdict(candles, symObj, interval, oiRes, fundingInfo);
        if (v) {
            lastVerdictSnapshot = v;
            renderBar(v);
        }
    };
})();
