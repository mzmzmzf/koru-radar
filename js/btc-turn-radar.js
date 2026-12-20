// 🧭 BTC 方向掉头/拐点雷达 (v96)
// 专为解决「行情调转时摸不着头脑」设计：将 4H CMF(20)底/顶背离 + 现货CVD/Coinbase溢价 + OI去杠杆/负资费挤压 + 多头出清度 + 4H均线结构
// 合成清晰的三阶段结论：【趋势延续(未见拐点) → 左侧酝酿(资金先动) → 右侧掉头确认(顺势切换)】

(function () {
    const CACHE_TTL_MS = 60 * 1000;
    let cachedSnap = null;
    let cachedTs = 0;
    let stripExpanded = false;
    let btcChartZoomed = false;
    const activeCardTargets = new Set();

    function esc(str) {
        return String(str == null ? "" : str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    async function fetchTurnJson(host, path, paramsObj, timeoutMs = 7000) {
        const u = new URL(path, "https://" + host);
        if (paramsObj) u.search = new URLSearchParams(paramsObj).toString();
        const url = u.toString();
        if (typeof smartFetchJson === "function") {
            try {
                const res = await smartFetchJson(url, { timeoutMs });
                if (res && res.data !== undefined && res.data !== null) return res.data;
            } catch (_) {}
        }
        try {
            const res = await fetch(url);
            if (res.ok) return await res.json();
        } catch (_) {}
        return null;
    }

    async function fetchBtc4hKlines() {
        // 1. Binance BTCUSDT 现货 4H (自带主动买入成交量 takerBuyVol，一步算出 CMF(20) + 现货CVD！)
        const bn = await fetchTurnJson("api.binance.com", "/api/v3/klines", {
            symbol: "BTCUSDT",
            interval: "4h",
            limit: "60"
        });
        if (Array.isArray(bn) && bn.length >= 30) {
            return {
                source: "币安现货4H",
                bars: bn.map(k => {
                    const vol = Number(k[5]) || 0;
                    const takerBuy = Number(k[9]) || 0;
                    return {
                        ts: Number(k[0]),
                        open: Number(k[1]),
                        high: Number(k[2]),
                        low: Number(k[3]),
                        close: Number(k[4]),
                        vol,
                        deltaBtc: takerBuy - (vol - takerBuy)
                    };
                }).filter(b => Number.isFinite(b.close) && b.close > 0)
            };
        }

        // 2. OKX 容灾
        const okx = await fetchTurnJson("www.okx.com", "/api/v5/market/candles", {
            instId: "BTC-USDT",
            bar: "4H",
            limit: "60"
        });
        if (okx && String(okx.code) === "0" && Array.isArray(okx.data) && okx.data.length >= 30) {
            const bars = okx.data.slice().reverse().map(k => ({
                ts: Number(k[0]),
                open: Number(k[1]),
                high: Number(k[2]),
                low: Number(k[3]),
                close: Number(k[4]),
                vol: Number(k[5]) || 0,
                deltaBtc: null
            })).filter(b => Number.isFinite(b.close) && b.close > 0);
            return { source: "OKX现货4H", bars };
        }
        return null;
    }

    async function fetchFundingAndOi4h() {
        const [fundRes, oiRes] = await Promise.all([
            fetchTurnJson("fapi.binance.com", "/fapi/v1/fundingRate", { symbol: "BTCUSDT", limit: "12" }),
            fetchTurnJson("fapi.binance.com", "/futures/data/openInterestHist", { symbol: "BTCUSDT", period: "4h", limit: "12" })
        ]);

        let negStreak = 0;
        let latestRatePct = null;
        if (Array.isArray(fundRes) && fundRes.length >= 2) {
            const sorted = fundRes.map(r => ({ ts: Number(r.fundingTime), rate: Number(r.fundingRate) }))
                .filter(r => Number.isFinite(r.rate))
                .sort((a, b) => a.ts - b.ts);
            if (sorted.length) {
                latestRatePct = sorted[sorted.length - 1].rate * 100;
                for (let i = sorted.length - 1; i >= 0; i--) {
                    if (sorted[i].rate < 0) negStreak++;
                    else break;
                }
            }
        }

        let oiChg24hPct = null;
        if (Array.isArray(oiRes) && oiRes.length >= 7) {
            const cur = Number(oiRes[oiRes.length - 1]?.sumOpenInterest);
            const prev = Number(oiRes[oiRes.length - 7]?.sumOpenInterest);
            if (Number.isFinite(cur) && Number.isFinite(prev) && prev > 0) {
                oiChg24hPct = ((cur - prev) / prev) * 100;
            }
        }

        return { negStreak, latestRatePct, oiChg24hPct };
    }

    function calcEma(values, period) {
        const out = [];
        const k = 2 / (period + 1);
        let ema = values[0];
        for (let i = 0; i < values.length; i++) {
            ema = i === 0 ? values[0] : (values[i] * k + ema * (1 - k));
            out.push(ema);
        }
        return out;
    }

    function analyzeBtcTurn(klinePack, derivPack) {
        if (!klinePack || !Array.isArray(klinePack.bars) || klinePack.bars.length < 30) return null;
        const bars = klinePack.bars.map(b => {
            const clv = (b.high > b.low) ? (((b.close - b.low) - (b.high - b.close)) / (b.high - b.low)) : 0;
            return { ...b, clv, mfv: clv * (b.vol || 1) };
        });

        for (let i = 0; i < bars.length; i++) {
            const s = Math.max(0, i - 19);
            let sumMfv = 0, sumV = 0;
            for (let j = s; j <= i; j++) {
                sumMfv += bars[j].mfv;
                sumV += (bars[j].vol || 1);
            }
            bars[i].cmf20 = sumV > 0 ? (sumMfv / sumV) : 0;
        }

        const closes = bars.map(b => b.close);
        const ema10Arr = calcEma(closes, 10);
        const ema15Arr = calcEma(closes, 15);
        const n = bars.length;
        const last = bars[n - 1];
        const prev6 = bars[n - 7]; // 24H ago (6 x 4H)
        const ma50Slice = closes.slice(-50);
        const ma50 = ma50Slice.reduce((s, v) => s + v, 0) / ma50Slice.length;
        const ema10 = ema10Arr[n - 1];
        const ema15 = ema15Arr[n - 1];

        const cmf20 = last.cmf20;
        const cmfSlope24h = cmf20 - prev6.cmf20;
        const clv3Avg = bars.slice(-3).reduce((s, b) => s + b.clv, 0) / 3;

        // 1. 4H CMF(20) 吸筹/派发背离检测（近 12 根 = 48H 区间位置）
        const win12 = bars.slice(-12);
        const low12 = Math.min(...win12.map(b => b.low));
        const high12 = Math.max(...win12.map(b => b.high));
        const pos12 = (last.close - low12) / Math.max(1e-6, high12 - low12);

        const bullDiv = pos12 <= 0.42 && cmfSlope24h >= 0.035;
        const bearDiv = pos12 >= 0.68 && cmfSlope24h <= -0.035;

        // 2. 现货 CVD (近 24H = 6 根 4H，对比前 3 根 vs 后 3 根是否拐头)
        const hasDelta = bars.slice(-6).every(b => b.deltaBtc !== null);
        let spotCvd24h = null, spotTurningUp = false, spotTurningDown = false;
        if (hasDelta) {
            const last6 = bars.slice(-6).map(b => b.deltaBtc);
            spotCvd24h = last6.reduce((s, v) => s + v, 0);
            const first3 = last6.slice(0, 3).reduce((s, v) => s + v, 0);
            const next3 = last6.slice(3).reduce((s, v) => s + v, 0);
            spotTurningUp = next3 > 0 && next3 > first3;
            spotTurningDown = next3 < 0 && next3 < first3;
        }
        const cbPrem = (typeof window.coinbasePremiumPct === "number" && Number.isFinite(window.coinbasePremiumPct))
            ? window.coinbasePremiumPct : null;

        // 3. 合约挤压 & 去杠杆（持续负资费 + 24H OI 变化）
        const negStreak = derivPack?.negStreak || 0;
        const latestRatePct = derivPack?.latestRatePct ?? null;
        const oiChg24hPct = derivPack?.oiChg24hPct ?? null;
        const squeezeFuel = negStreak >= 3 || (latestRatePct !== null && latestRatePct <= -0.012);
        const longOverheat = latestRatePct !== null && latestRatePct >= 0.02;

        // 4. 全网主锚定多头占比（<63% 出清 vs ≥63% 拥挤）
        const longPct = (typeof latestBtcLongPct !== "undefined" && Number.isFinite(Number(latestBtcLongPct)) && Number(latestBtcLongPct) > 0)
            ? Number(latestBtcLongPct) : null;
        const longCleared = longPct !== null && longPct < 63;
        const longCrowded = longPct !== null && longPct >= 63;

        // 5. 4H 右侧结构（是否已站上 EMA10/15 或 跌破 EMA10/15）
        const structBull = last.close > ema10 && ema10 > ema15 && last.close > ma50;
        const structReclaim = last.close > ema15 && ema10 >= ema15 * 0.999;
        const structBear = last.close < ema10 && ema10 < ema15 && last.close < ma50;
        const structBreakDown = last.close < ema15 && ema10 <= ema15 * 1.001;

        // ==================== 打分合成：看涨掉头分 vs 看跌掉头分 ====================
        let bullScore = 0;
        if (bullDiv || (cmf20 > 0.02 && cmfSlope24h > 0.015)) bullScore += 1;
        if (spotTurningUp || (spotCvd24h !== null && spotCvd24h > 0) || (cbPrem !== null && cbPrem > 0)) bullScore += 1;
        if (squeezeFuel || (oiChg24hPct !== null && oiChg24hPct < -1.5 && clv3Avg > 0)) bullScore += 1;
        if (longCleared) bullScore += 1;
        if (structReclaim) bullScore += 1;

        let bearScore = 0;
        if (bearDiv || (cmf20 < -0.02 && cmfSlope24h < -0.015)) bearScore += 1;
        if (spotTurningDown || (spotCvd24h !== null && spotCvd24h < 0 && cbPrem !== null && cbPrem < -0.02)) bearScore += 1;
        if (longOverheat || (oiChg24hPct !== null && oiChg24hPct < -1.5 && clv3Avg < 0)) bearScore += 1;
        if (longCrowded) bearScore += 1;
        if (structBreakDown) bearScore += 1;

        // 三阶段状态输出
        let stage = "TREND_HOLD";
        let badge = "⚪ 趋势延续 · 暂未出现明确掉头信号";
        let color = "#94a3b8";
        let bg = "rgba(148, 163, 184, 0.09)";
        let action = "当前多空拐点信号不足，按原方向顺势持有或观望，避免凭感觉猜顶摸底。";

        if (bullScore >= 4 && structReclaim) {
            stage = "TURN_UP_CONFIRMED";
            badge = `🚀 跌转涨右侧确认 (${bullScore}/5) · 空单离场/切换多头`;
            color = "#10b981";
            bg = "rgba(16, 185, 129, 0.13)";
            action = "资金流回暖 + 筹码出清 + 4H 收复 EMA15，方向已由跌转涨确认——剩余空单果断止盈，按右侧计划顺势做多。";
        } else if (bullScore >= 3) {
            stage = "TURN_UP_BREWING";
            badge = `🟢 筑底酝酿掉头 (${bullScore}/5) · 空单收紧止盈/备战右侧`;
            color = "#34d399";
            bg = "rgba(16, 185, 129, 0.09)";
            action = `左侧资金已先动（${bullDiv ? "4H CMF底背离" : "买盘抬头"}${squeezeFuel ? ` + 负资费连负${negStreak}期逼空` : ""}），但 4H 结构尚未完全站稳——严禁追空，老空单先减仓/收紧保护，等 4H 站稳 EMA15($${Math.round(ema15).toLocaleString("en-US")}) 再右侧进多。`;
        } else if (bearScore >= 4 && structBreakDown) {
            stage = "TURN_DOWN_CONFIRMED";
            badge = `🔻 涨转跌右侧确认 (${bearScore}/5) · 多单离场/切换空头`;
            color = "#ef4444";
            bg = "rgba(239, 68, 68, 0.13)";
            action = "高位资金派发 + 现货转弱 + 4H 跌破 EMA15，方向已由涨转跌确认——多单果断止盈离场，顺势关注反弹做空。";
        } else if (bearScore >= 3) {
            stage = "TURN_DOWN_BREWING";
            badge = `🟠 见顶酝酿掉头 (${bearScore}/5) · 严禁追多/分批锁盈`;
            color = "#f97316";
            bg = "rgba(249, 115, 22, 0.10)";
            action = `上方派发信号浮现（${bearDiv ? "4H CMF顶背离" : "现货买盘转弱"}${longCrowded ? ` + 多头拥挤 ${longPct.toFixed(1)}%` : ""}），多单严禁加仓追高，跌破 4H EMA15($${Math.round(ema15).toLocaleString("en-US")}) 立即切换防守。`;
        }

        const pillars = [
            {
                name: "4H CMF(20)",
                ok: bullDiv || cmf20 > 0.02,
                warn: bearDiv || cmf20 < -0.02,
                val: `${cmf20 >= 0 ? "+" : ""}${cmf20.toFixed(3)}`,
                sub: `24H斜率 ${cmfSlope24h >= 0 ? "+" : ""}${cmfSlope24h.toFixed(3)}${bullDiv ? " · 🟢底背离" : (bearDiv ? " · 🟠顶背离" : "")}`
            },
            {
                name: "现货主动流",
                ok: spotTurningUp || (spotCvd24h !== null && spotCvd24h > 0),
                warn: spotTurningDown || (spotCvd24h !== null && spotCvd24h < 0),
                val: spotCvd24h !== null ? `${spotCvd24h >= 0 ? "+" : ""}${Math.round(spotCvd24h)} BTC` : "--",
                sub: `${spotTurningUp ? "近12H转强" : (spotTurningDown ? "近12H转弱" : "24H平稳")}${cbPrem !== null ? ` · CB ${cbPrem >= 0 ? "+" : ""}${cbPrem.toFixed(3)}%` : ""}`,
                _spotFlowLabel: spotTurningUp ? "近12H转强" : (spotTurningDown ? "近12H转弱" : "24H平稳")
            },
            {
                name: "资费 & OI",
                ok: squeezeFuel,
                warn: longOverheat,
                val: negStreak >= 2 ? `连负 ${negStreak} 期` : (latestRatePct !== null ? `${latestRatePct >= 0 ? "+" : ""}${latestRatePct.toFixed(3)}%` : "--"),
                sub: `24H OI ${oiChg24hPct !== null ? (oiChg24hPct >= 0 ? "+" : "") + oiChg24hPct.toFixed(1) + "%" : "--"}${squeezeFuel ? " · 逼空燃料" : ""}`
            },
            {
                name: "筹码出清",
                ok: longCleared,
                warn: longCrowded,
                val: longPct !== null ? `多头 ${longPct.toFixed(1)}%` : "--",
                sub: longCleared ? "<63% 已出清" : (longCrowded ? "≥63% 偏拥挤" : "同步中")
            },
            {
                name: "4H 右侧线",
                ok: structBull || structReclaim,
                warn: structBear || structBreakDown,
                val: `EMA15 $${Math.round(ema15).toLocaleString("en-US")}`,
                sub: structReclaim ? "已收复 · 偏多" : (structBreakDown ? "已跌破 · 偏空" : "贴线争夺")
            }
        ];

        return {
            ts: Date.now(),
            source: klinePack.source,
            bars20: bars.slice(-20),
            bars60: bars.slice(-60),
            stage,
            badge,
            color,
            bg,
            action,
            bullScore,
            bearScore,
            pillars
        };
    }

    function fmtBarDate(ts) {
        const d = new Date(ts);
        if (!Number.isFinite(d.getTime())) return "";
        const m = String(d.getMonth() + 1).padStart(2, "0");
        const day = String(d.getDate()).padStart(2, "0");
        const hr = String(d.getHours()).padStart(2, "0");
        return `${m}/${day} ${hr}h`;
    }

    function buildMiniCmfSvg(barsList, zoomed) {
        if (!barsList || barsList.length < 3) return "";
        const w = zoomed ? 720 : 460;
        const h = zoomed ? 195 : 64;
        const topPad = zoomed ? 22 : 12;
        const botPad = zoomed ? 22 : 4;
        const plotH = h - topPad - botPad;
        const midY = topPad + plotH / 2;
        const padX = zoomed ? 34 : 10;
        const usableW = w - padX * 2;
        const step = usableW / Math.max(1, barsList.length - 1);
        const barW = Math.max(3, Math.min(zoomed ? 9 : 11, usableW / barsList.length * 0.56));
        const maxAbs = Math.max(0.18, ...barsList.map(b => Math.abs(b.cmf20 || 0)));

        let barsHtml = "";
        const pts = [];
        barsList.forEach((b, i) => {
            const x = padX + i * step;
            const ch = Math.abs(b.clv) * (plotH * 0.42);
            const by = b.clv >= 0 ? (midY - ch) : midY;
            const bc = b.clv >= 0 ? "rgba(16,185,129,0.44)" : "rgba(239,68,68,0.44)";
            barsHtml += `<rect x="${(x - barW / 2).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1.5, ch).toFixed(1)}" rx="1.5" fill="${bc}"><title>${fmtBarDate(b.ts)} 收盘:$${Math.round(b.close)} CLV:${b.clv.toFixed(2)} CMF20:${b.cmf20.toFixed(3)}</title></rect>`;
            const cy = midY - ((b.cmf20 || 0) / maxAbs) * (plotH * 0.46);
            pts.push(`${x.toFixed(1)},${cy.toFixed(1)}`);
        });
        const last = barsList[barsList.length - 1];
        const lc = last.cmf20 >= 0 ? "#10b981" : "#f59e0b";
        const lp = pts[pts.length - 1].split(",");

        let axisHtml = "";
        if (zoomed) {
            const yTop = topPad + 4;
            const yBot = h - botPad - 2;
            axisHtml += `<line x1="${padX}" y1="${yTop}" x2="${w - padX}" y2="${yTop}" stroke="rgba(148,163,184,0.16)" stroke-dasharray="2,3"/>`;
            axisHtml += `<line x1="${padX}" y1="${yBot}" x2="${w - padX}" y2="${yBot}" stroke="rgba(148,163,184,0.16)" stroke-dasharray="2,3"/>`;
            axisHtml += `<text x="${padX - 4}" y="${yTop + 3}" text-anchor="end" fill="var(--text-muted)" font-size="9">+${maxAbs.toFixed(2)}</text>`;
            axisHtml += `<text x="${padX - 4}" y="${midY + 3}" text-anchor="end" fill="var(--text-muted)" font-size="9">0</text>`;
            axisHtml += `<text x="${padX - 4}" y="${yBot + 3}" text-anchor="end" fill="var(--text-muted)" font-size="9">-${maxAbs.toFixed(2)}</text>`;
            const tickCount = Math.min(6, barsList.length);
            for (let t = 0; t < tickCount; t++) {
                const idx = Math.round((t / Math.max(1, tickCount - 1)) * (barsList.length - 1));
                const tx = padX + idx * step;
                axisHtml += `<text x="${tx.toFixed(1)}" y="${h - 5}" text-anchor="middle" fill="var(--text-muted)" font-size="9">${fmtBarDate(barsList[idx].ts)}</text>`;
            }
        }

        return `
            <svg viewBox="0 0 ${w} ${h}" style="width:100%; height:${h}px; display:block; overflow:visible;">
                ${axisHtml}
                <line x1="${padX}" y1="${midY}" x2="${w - padX}" y2="${midY}" stroke="rgba(148,163,184,0.38)" stroke-dasharray="3,3" stroke-width="1"/>
                ${barsHtml}
                <polyline points="${pts.join(" ")}" fill="none" stroke="${lc}" stroke-width="${zoomed ? 2.4 : 2}" stroke-linejoin="round"/>
                <circle cx="${lp[0]}" cy="${lp[1]}" r="${zoomed ? 4 : 3}" fill="${lc}" stroke="#0f172a" stroke-width="1"/>
                <text x="${padX}" y="11" fill="var(--text-muted)" font-size="${zoomed ? 10.5 : 9}">BTC 4H 近${barsList.length}根 柱=CLV · 线=CMF(20)${zoomed ? "（悬停柱子看精确读数）" : ""}</text>
                <text x="${w - padX}" y="11" text-anchor="end" fill="${lc}" font-size="${zoomed ? 10.5 : 9}" font-weight="700">CMF ${last.cmf20 >= 0 ? "+" : ""}${last.cmf20.toFixed(3)}</text>
            </svg>
        `;
    }

    function renderDetailGrid(snap) {
        return `
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(135px, 1fr)); gap:6px; margin-top:7px;">
                ${snap.pillars.map(p => {
                    const c = p.ok ? "#10b981" : (p.warn ? "#ef4444" : "var(--text-main)");
                    return `
                        <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:6px; padding:6px 8px;">
                            <div style="font-size:10px; color:var(--text-muted);">${esc(p.name)}</div>
                            <div style="font-size:13px; font-weight:800; font-family:monospace; color:${c}; margin-top:1px;">${esc(p.val)}</div>
                            <div style="font-size:9.5px; color:var(--text-muted); margin-top:1px;">${esc(p.sub)}</div>
                        </div>
                    `;
                }).join("")}
            </div>
            <div style="margin-top:6px; background:rgba(15,23,42,0.16); border:1px solid var(--border-color); border-radius:6px; padding:6px 8px;">
                ${buildMiniCmfSvg(btcChartZoomed ? snap.bars60 : snap.bars20, btcChartZoomed)}
            </div>
        `;
    }

    function renderStrip() {
        // v99: 主图顶部与 #chartVerdictBar 合并为单行，独立条始终隐藏以节省看盘版面
        const host = document.getElementById("btcTurnRadarStrip");
        if (host) host.style.display = "none";
    }

    function getCompactChipMeta(snap) {
        if (!snap) return null;
        let label = "🧭 趋势延续";
        if (snap.stage === "TURN_UP_CONFIRMED") label = `🧭 跌转涨 ${snap.bullScore}/5`;
        else if (snap.stage === "TURN_UP_BREWING") label = `🧭 筑底酝酿 ${snap.bullScore}/5`;
        else if (snap.stage === "TURN_DOWN_CONFIRMED") label = `🧭 涨转跌 ${snap.bearScore}/5`;
        else if (snap.stage === "TURN_DOWN_BREWING") label = `🧭 见顶酝酿 ${snap.bearScore}/5`;
        return {
            label,
            title: `${snap.badge}\n${snap.action}`,
            color: snap.color,
            bg: snap.bg
        };
    }

    function renderCard(snap, targetId) {
        const box = document.getElementById(targetId);
        if (!box || !snap) return;
        activeCardTargets.add(targetId);
        box.innerHTML = `
            <div style="background:var(--bg-card); border:1px solid var(--border-color); border-left:3px solid ${snap.color}; border-radius:10px; padding:11px 13px; margin-bottom:12px; box-shadow:var(--glass-shadow);">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                    <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap;">
                        <span style="font-size:12.5px; font-weight:800; color:var(--text-main);">🧭 BTC 方向掉头/拐点雷达（4H 5维共振）</span>
                        <span style="font-size:10.5px; font-weight:800; color:${snap.color}; padding:1px 7px; border-radius:4px; background:${snap.bg}; border:1px solid ${snap.color}44;">${esc(snap.badge)}</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span style="font-size:10px; color:var(--text-muted);">${esc(snap.source)} + 合约资金流</span>
                        <button type="button" class="btn-sm" onclick="toggleBtcTurnChartZoom()" style="padding:1px 7px; font-size:10px; border-color:${btcChartZoomed ? "var(--neon-amber)" : "var(--neon-cyan)"}; color:${btcChartZoomed ? "var(--neon-amber)" : "var(--neon-cyan)"};">${btcChartZoomed ? "🔍 还原视图" : "🔍 放大"}</button>
                    </div>
                </div>
                <div style="margin-top:6px; font-size:11.5px; color:var(--text-main); line-height:1.45;">${esc(snap.action)}</div>
                ${renderDetailGrid(snap)}
            </div>
        `;
    }

    async function getOrFetchSnap(force = false) {
        if (!force && cachedSnap && (Date.now() - cachedTs) < CACHE_TTL_MS) {
            return cachedSnap;
        }
        const [kl, deriv] = await Promise.all([
            fetchBtc4hKlines(),
            fetchFundingAndOi4h()
        ]);
        const snap = analyzeBtcTurn(kl, deriv);
        if (snap) {
            cachedSnap = snap;
            cachedTs = Date.now();
        }
        return cachedSnap;
    }

    window.getBtcTurnRadarSnapshot = function () {
        return cachedSnap;
    };

    window.getBtcTurnRadarInlineChip = function () {
        return getCompactChipMeta(cachedSnap);
    };

    window.renderBtcTurnInlineDetailHtml = function () {
        if (!cachedSnap) return "";
        const snap = cachedSnap;
        return `
            <div style="margin-top:7px; padding-top:7px; border-top:1px dashed var(--border-color);">
                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        <span style="font-size:10.5px; font-weight:800; color:${snap.color}; padding:1px 6px; border-radius:4px; background:${snap.color}1A; white-space:nowrap;">🧭 BTC掉头雷达 · ${esc(snap.badge)}</span>
                        <span style="font-size:11px; color:var(--text-main); line-height:1.35;">${esc(snap.action)}</span>
                    </div>
                    <button type="button" class="btn-sm" onclick="toggleBtcTurnChartZoom()" style="padding:1px 7px; font-size:10px; border-color:${btcChartZoomed ? "var(--neon-amber)" : "var(--neon-cyan)"}; color:${btcChartZoomed ? "#fbbf24" : "#67e8f9"}; white-space:nowrap;">${btcChartZoomed ? "🔍 还原视图" : "🔍 放大"}</button>
                </div>
                ${renderDetailGrid(snap)}
            </div>
        `;
    };

    window.toggleBtcTurnRadarStrip = function () {
        if (typeof window.toggleChartVerdictDetail === "function") {
            window.toggleChartVerdictDetail();
        }
    };

    window.toggleBtcTurnChartZoom = function () {
        btcChartZoomed = !btcChartZoomed;
        if (cachedSnap) {
            activeCardTargets.forEach(id => renderCard(cachedSnap, id));
            if (typeof window.refreshChartVerdictBarFromCache === "function") {
                window.refreshChartVerdictBarFromCache();
            }
        }
    };

    window.updateBtcTurnRadarStrip = async function (symObj) {
        renderStrip();
        const raw = String(symObj?.bnSymbol || symObj?.ticker || symObj?.label || "").toUpperCase();
        const isBtc = raw.includes("BTC");
        if (!isBtc) return;
        await getOrFetchSnap(false);
        if (typeof window.refreshChartVerdictBarFromCache === "function") {
            window.refreshChartVerdictBarFromCache();
        }
    };

    window.renderBtcTurnRadarCard = async function (targetId = "etfBtcTurnRadarWrap", force = false) {
        const snap = await getOrFetchSnap(force);
        renderCard(snap, targetId);
    };

    if (typeof window !== "undefined") {
        window.addEventListener("cb-premium-updated", (ev) => {
            const pct = Number(ev?.detail?.pct ?? window.coinbasePremiumPct);
            if (!cachedSnap || !Number.isFinite(pct)) return;
            const spotPillar = Array.isArray(cachedSnap.pillars) ? cachedSnap.pillars.find(p => p.name === "现货主动流") : null;
            if (spotPillar) {
                const baseLbl = spotPillar._spotFlowLabel || String(spotPillar.sub || "").split(" · CB ")[0];
                spotPillar.sub = `${baseLbl} · CB ${pct >= 0 ? "+" : ""}${pct.toFixed(3)}%`;
                activeCardTargets.forEach(id => renderCard(cachedSnap, id));
            }
        });
    }
})();
