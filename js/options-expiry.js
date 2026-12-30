// 🎯 BTC 期权交割雷达（Deribit 实时免费公开数据 + 实战有效性智能筛选）(v85)
// 自动按「体量门槛 / 48H时间窗口 / 痛点偏离度」三维度给出【重点关注 / 仅作参考 / 建议忽略】结论，自动识别跌破的 Put 墙转压力

(function () {
    const CACHE_TTL_MS = 60 * 1000;
    const MONTHS = {
        JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
        JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11
    };

    let cachedData = null;
    let cachedTs = 0;
    let selectedMode = "nearest"; // 'nearest' | 'biggest'
    let drawLinesOnChart = localStorage.getItem("quant_show_options_lines") === "true";
    let activePriceLines = [];
    let attachedSeriesRef = null;
    let lastTargetId = "etfOptionsExpiryWrap";

    function buildUrl(host, path, paramsObj) {
        const u = new URL(path, "https://" + host);
        if (paramsObj) u.search = new URLSearchParams(paramsObj).toString();
        return u.toString();
    }

    async function fetchDeribitOptions() {
        const url = buildUrl("www.deribit.com", "/api/v2/public/get_book_summary_by_currency", {
            currency: "BTC",
            kind: "option"
        });
        try {
            const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), 9000) : null;
            const r = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
            if (timer) clearTimeout(timer);
            if (r && r.ok) {
                const json = await r.json();
                if (json && Array.isArray(json.result)) return json.result;
            }
        } catch (_) {}
        if (typeof smartFetchJson === "function") {
            try {
                const res = await smartFetchJson(url, { timeoutMs: 9000 });
                if (res && res.data && Array.isArray(res.data.result)) return res.data.result;
            } catch (_) {}
        }
        return null;
    }

    function parseInstrument(name) {
        const m = String(name || "").match(/^BTC-(\d{1,2})([A-Z]{3})(\d{2})-(\d+)-(C|P)$/);
        if (!m) return null;
        const day = parseInt(m[1], 10);
        const mon = MONTHS[m[2]];
        const yr = 2000 + parseInt(m[3], 10);
        const strike = parseInt(m[4], 10);
        const type = m[5];
        if (!Number.isFinite(day) || mon === undefined || !Number.isFinite(strike)) return null;
        // Deribit 期权统一在到期日 08:00 UTC (= 16:00 UTC+8) 交割
        const expiryMs = Date.UTC(yr, mon, day, 8, 0, 0);
        const dateKey = `${yr}-${String(mon + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        return { dateKey, expiryMs, strike, type };
    }

    function computeMaxPain(strikeMap) {
        const strikes = Array.from(strikeMap.keys()).sort((a, b) => a - b);
        if (!strikes.length) return null;
        let bestStrike = strikes[0];
        let minPayout = Infinity;
        for (let i = 0; i < strikes.length; i++) {
            const settle = strikes[i];
            let payout = 0;
            for (let j = 0; j < strikes.length; j++) {
                const k = strikes[j];
                const entry = strikeMap.get(k);
                if (settle > k && entry.c > 0) payout += (settle - k) * entry.c;
                if (settle < k && entry.p > 0) payout += (k - settle) * entry.p;
            }
            if (payout < minPayout) {
                minPayout = payout;
                bestStrike = settle;
            }
        }
        return bestStrike;
    }

    function analyzeOptionsBook(list) {
        if (!Array.isArray(list) || !list.length) return null;
        const now = Date.now();
        let spotPrice = 0;
        const groups = new Map();

        for (const item of list) {
            const oi = Number(item.open_interest) || 0;
            const up = Number(item.underlying_price) || Number(item.estimated_delivery_price) || 0;
            if (up > 0 && spotPrice === 0) spotPrice = up;
            if (oi <= 0) continue;

            const parsed = parseInstrument(item.instrument_name);
            if (!parsed || parsed.expiryMs <= now) continue;

            let g = groups.get(parsed.dateKey);
            if (!g) {
                g = {
                    dateKey: parsed.dateKey,
                    expiryMs: parsed.expiryMs,
                    callOi: 0,
                    putOi: 0,
                    strikes: new Map()
                };
                groups.set(parsed.dateKey, g);
            }
            if (parsed.type === "C") g.callOi += oi;
            else g.putOi += oi;

            let st = g.strikes.get(parsed.strike);
            if (!st) {
                st = { c: 0, p: 0 };
                g.strikes.set(parsed.strike, st);
            }
            if (parsed.type === "C") st.c += oi;
            else st.p += oi;
        }

        if (spotPrice <= 0) {
            try {
                if (typeof lwLastDataCache !== "undefined" && lwLastDataCache.length) {
                    spotPrice = Number(lwLastDataCache[lwLastDataCache.length - 1].close) || 0;
                }
            } catch (_) {}
        }

        const summaries = [];
        groups.forEach(g => {
            const totalOi = g.callOi + g.putOi;
            if (totalOi < 100) return;
            let callWallStrike = 0, callWallOi = 0;
            let putWallStrike = 0, putWallOi = 0;
            g.strikes.forEach((v, k) => {
                if (v.c > callWallOi) { callWallOi = v.c; callWallStrike = k; }
                if (v.p > putWallOi) { putWallOi = v.p; putWallStrike = k; }
            });
            const maxPain = computeMaxPain(g.strikes);
            summaries.push({
                dateKey: g.dateKey,
                expiryMs: g.expiryMs,
                callOi: g.callOi,
                putOi: g.putOi,
                totalOi,
                notionalUsd: totalOi * spotPrice,
                pcRatio: g.callOi > 0 ? g.putOi / g.callOi : 0,
                maxPain,
                callWallStrike,
                callWallOi,
                putWallStrike,
                putWallOi
            });
        });

        if (!summaries.length) return null;
        summaries.sort((a, b) => a.expiryMs - b.expiryMs);

        const nearest = summaries.find(s => s.totalOi >= 500) || summaries[0];
        const within90d = summaries.filter(s => (s.expiryMs - now) <= 95 * 86400 * 1000);
        const pool = within90d.length ? within90d : summaries;
        const biggest = pool.reduce((best, cur) => (cur.totalOi > best.totalOi ? cur : best), pool[0]);

        return { spotPrice, nearest, biggest, allCount: summaries.length, ts: now };
    }

    // 三维实战有效性智能筛选器：体量 (>= $1.5B) × 时间窗口 (<= 48H) × 痛点偏离 (<= 8%)
    function evaluateExpiryActionability(item, spotPrice) {
        const hrsLeft = Math.max(0, (item.expiryMs - Date.now()) / 3600000);
        const daysLeft = hrsLeft / 24;
        const mpDiffPct = (spotPrice > 0 && item.maxPain > 0)
            ? ((item.maxPain - spotPrice) / spotPrice) * 100
            : null;
        const absDiff = Number.isFinite(mpDiffPct) ? Math.abs(mpDiffPct) : 999;

        const sizePass = item.notionalUsd >= 1.5e9;
        const sizeMega = item.notionalUsd >= 5e9;
        const timePass = hrsLeft <= 48;
        const timeNear = hrsLeft <= 120;
        const distPass = absDiff <= 8;
        const distFar = absDiff > 15;

        const putBroken = spotPrice > 0 && item.putWallStrike > 0 && spotPrice < item.putWallStrike;
        const callBroken = spotPrice > 0 && item.callWallStrike > 0 && spotPrice > item.callWallStrike;

        let level = "IGNORE"; // 'FOCUS' | 'WATCH' | 'IGNORE'
        let badge = "⚪ 建议忽略 · 痛点无牵引力";
        let color = "#94a3b8";
        let bg = "rgba(148, 163, 184, 0.08)";
        let reason = "";

        if (sizePass && timePass && distPass) {
            level = "FOCUS";
            badge = "🔴 重点关注 · 交割磁力生效";
            color = "#ef4444";
            bg = "rgba(239, 68, 68, 0.10)";
            reason = `体量 ${fmtUsdB(item.notionalUsd)} 达标 + 已进 48H 窗口 + 痛点偏离仅 ${absDiff.toFixed(1)}%（≤8%射程内），周四五极易围绕 ${fmtPrice(item.maxPain)} 画门钉价，严禁追突破，等 16:00 交割落地后再看真方向。`;
        } else if (!sizePass) {
            level = "IGNORE";
            badge = "⚪ 建议忽略 · 体量过小";
            color = "#94a3b8";
            bg = "rgba(148, 163, 184, 0.08)";
            reason = `名义总价值仅 ${fmtUsdB(item.notionalUsd)}（低于 $1.5B 有效门槛）${distFar ? `且痛点偏离 ${absDiff.toFixed(1)}%（>15%失效区）` : ""}，无法左右现货趋势，直接忽略不计${putBroken ? `；仅留意跌破的 Put 墙 ${fmtPrice(item.putWallStrike)} 转短线反弹阻力` : ""}。`;
        } else if (distFar) {
            level = sizeMega ? "WATCH" : "IGNORE";
            badge = sizeMega ? "🟡 痛点已失效 · 仅记大交割日" : "⚪ 建议忽略 · 偏离过远失效";
            color = sizeMega ? "#f59e0b" : "#94a3b8";
            bg = sizeMega ? "rgba(245, 158, 11, 0.10)" : "rgba(148, 163, 184, 0.08)";
            reason = `虽然体量达 ${fmtUsdB(item.notionalUsd)}，但痛点偏离现价高达 ${absDiff.toFixed(1)}%（>15% 属历史旧仓位，绝不幻想拉回）${!timeNear ? `且距交割还有 ${Math.round(daysLeft)} 天，痛点会随新仓动态下移` : ""}${putBroken ? `；实战仅把已跌破的 Put 墙 ${fmtPrice(item.putWallStrike)} 视作上方强压力位` : ""}。`;
        } else if (!timePass) {
            level = "WATCH";
            badge = "🟡 暂未进窗口 · 提前观察";
            color = "#f59e0b";
            bg = "rgba(245, 158, 11, 0.10)";
            reason = `体量（${fmtUsdB(item.notionalUsd)}）与偏离度（${absDiff.toFixed(1)}%）有效，但距交割还有 ${daysLeft.toFixed(1)} 天（>48H 窗外），等临近交割前 2 天再看最新痛点即可。`;
        } else {
            level = "WATCH";
            badge = "🟡 边缘射程 · 轻度留意";
            color = "#f59e0b";
            bg = "rgba(245, 158, 11, 0.10)";
            reason = `已进 48H 窗口且体量达标（${fmtUsdB(item.notionalUsd)}），但痛点偏离 ${absDiff.toFixed(1)}%（处于 8%–15% 边缘区），仅作方向阻力参考，不强求回归痛点。`;
        }

        return {
            level, badge, color, bg, reason,
            hrsLeft, mpDiffPct, absDiff,
            sizePass, timePass, distPass, distFar,
            putBroken, callBroken
        };
    }

    function fmtUsdB(val) {
        const n = Number(val);
        if (!Number.isFinite(n) || n <= 0) return "--";
        if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
        if (n >= 1e6) return `$${(n / 1e6).toFixed(0)}M`;
        return `$${Math.round(n).toLocaleString("en-US")}`;
    }

    function fmtPrice(p) {
        const n = Number(p);
        if (!Number.isFinite(n) || n <= 0) return "--";
        return `$${Math.round(n).toLocaleString("en-US")}`;
    }

    function fmtCountdown(expiryMs) {
        const diff = Math.max(0, expiryMs - Date.now());
        const totalHrs = Math.floor(diff / 3600000);
        const days = Math.floor(totalHrs / 24);
        const hrs = totalHrs % 24;
        if (days > 0) return `${days}天 ${hrs}小时`;
        const mins = Math.floor((diff % 3600000) / 60000);
        return `${hrs}小时 ${mins}分`;
    }

    function clearChartOptionLines() {
        if (attachedSeriesRef && activePriceLines.length > 0) {
            activePriceLines.forEach(line => {
                try { attachedSeriesRef.removePriceLine(line); } catch (_) {}
            });
        }
        activePriceLines = [];
    }

    function detectIsBtcChart() {
        try {
            const id = typeof activeWatchlistId === "string" ? activeWatchlistId.toUpperCase() : "";
            return id.includes("BTC");
        } catch (_) {
            return false;
        }
    }

    function syncOptionsChartLines() {
        clearChartOptionLines();
        if (window.isCleanChartView) return;
        if (!drawLinesOnChart || !cachedData) return;
        if (typeof lwCandleSeries === "undefined" || !lwCandleSeries) return;
        if (!detectIsBtcChart()) return;

        const target = selectedMode === "biggest" ? cachedData.biggest : cachedData.nearest;
        if (!target) return;
        const spot = cachedData.spotPrice || 0;
        const ev = evaluateExpiryActionability(target, spot);

        attachedSeriesRef = lwCandleSeries;
        const tag = target.dateKey.slice(5);
        const withinRange = (px) => !(spot > 0 && Math.abs((px - spot) / spot) > 0.25);

        const specs = [
            {
                price: target.maxPain,
                color: ev.distFar ? "#94a3b8" : "#f59e0b",
                lineWidth: ev.level === "FOCUS" ? 2 : 1,
                lineStyle: 2,
                title: ev.distFar ? `⚪ 旧痛点(偏远) ${tag} ${fmtPrice(target.maxPain)}` : `🎯 期权痛点 ${tag} ${fmtPrice(target.maxPain)}`
            },
            {
                price: target.callWallStrike,
                color: ev.callBroken ? "#10b981" : "#f43f5e",
                lineWidth: 1,
                lineStyle: 3,
                title: ev.callBroken ? `🛡️ 已破Call转支 ${tag} ${fmtPrice(target.callWallStrike)}` : `🧱 Call墙 ${tag} ${fmtPrice(target.callWallStrike)}`
            },
            {
                price: target.putWallStrike,
                color: ev.putBroken ? "#f97316" : "#10b981",
                lineWidth: 1,
                lineStyle: 3,
                title: ev.putBroken ? `⚠️ 已破Put转压 ${tag} ${fmtPrice(target.putWallStrike)}` : `🛡️ Put墙 ${tag} ${fmtPrice(target.putWallStrike)}`
            }
        ];

        specs.forEach(sp => {
            if (!Number.isFinite(sp.price) || sp.price <= 0 || !withinRange(sp.price)) return;
            try {
                const pl = lwCandleSeries.createPriceLine({
                    price: sp.price,
                    color: sp.color,
                    lineWidth: sp.lineWidth,
                    lineStyle: sp.lineStyle,
                    axisLabelVisible: true,
                    title: sp.title
                });
                activePriceLines.push(pl);
            } catch (_) {}
        });
    }

    function renderHtml(data) {
        if (!data) {
            return `
                <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:8px; padding:10px 12px; font-size:11.5px; color:var(--text-muted);">
                    ⚠️ 暂未获取到 Deribit BTC 期权交割数据，点右上角刷新重试。
                </div>
            `;
        }

        const item = selectedMode === "biggest" ? data.biggest : data.nearest;
        const ev = evaluateExpiryActionability(item, data.spotPrice);

        const mpDiffStr = Number.isFinite(ev.mpDiffPct)
            ? `${ev.mpDiffPct >= 0 ? "+" : ""}${ev.mpDiffPct.toFixed(2)}%`
            : "--";

        const pcColor = item.pcRatio >= 0.8 ? "#f59e0b" : (item.pcRatio <= 0.5 ? "#10b981" : "var(--text-main)");
        const pcHint = item.pcRatio >= 0.8
            ? "偏防下跌（Put 保护盘较重）"
            : (item.pcRatio <= 0.5 ? "偏看涨（Call 押注占优）" : "多空对冲相对均衡");

        const sameExpiry = data.nearest.dateKey === data.biggest.dateKey;
        const btnStyle = (active) => active
            ? "padding:2px 8px; font-size:10.5px; font-weight:700; color:#fff; background:#3b82f6; border:1px solid #3b82f6; border-radius:4px; cursor:pointer;"
            : "padding:2px 8px; font-size:10.5px; font-weight:600; color:var(--text-muted); background:transparent; border:1px solid var(--border-color); border-radius:4px; cursor:pointer;";

        const lineBtnStyle = drawLinesOnChart
            ? "padding:2px 8px; font-size:10.5px; font-weight:700; color:#f59e0b; background:rgba(245,158,11,0.14); border:1px solid rgba(245,158,11,0.55); border-radius:4px; cursor:pointer;"
            : "padding:2px 8px; font-size:10.5px; font-weight:600; color:var(--text-muted); background:transparent; border:1px solid var(--border-color); border-radius:4px; cursor:pointer;";

        const checkChip = (ok, label) => {
            const c = ok ? "#10b981" : "#94a3b8";
            return `<span style="font-size:10px; font-weight:700; color:${c}; padding:1px 6px; border-radius:999px; border:1px solid ${c}44; background:${c}12;">${ok ? "✓" : "✕"} ${label}</span>`;
        };

        const putLabel = ev.putBroken ? "已破转压" : "支";
        const putColor = ev.putBroken ? "#f97316" : "#10b981";
        const callLabel = ev.callBroken ? "已破转支" : "阻";
        const callColor = ev.callBroken ? "#10b981" : "#f43f5e";

        const deribitHref = buildUrl("www.coinglass.com", "/pro/options/max-pain");

        return `
            <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-left:3px solid ${ev.color}; border-radius:8px; padding:10px 12px; display:flex; flex-direction:column; gap:8px;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                    <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap;">
                        <span style="font-size:12.5px; font-weight:800; color:var(--text-main);">🎯 BTC 期权交割雷达（Deribit 实时）</span>
                        <span style="font-size:10.5px; font-weight:800; color:${ev.color}; padding:1px 7px; border-radius:4px; background:${ev.bg}; border:1px solid ${ev.color}44;">${ev.badge}</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        <button type="button" onclick="selectOptionsExpiryMode('nearest')" style="${btnStyle(selectedMode === "nearest")}">最近交割 (${data.nearest.dateKey.slice(5)})</button>
                        ${!sameExpiry ? `<button type="button" onclick="selectOptionsExpiryMode('biggest')" style="${btnStyle(selectedMode === "biggest")}">最大月/季 (${data.biggest.dateKey.slice(5)})</button>` : ""}
                        <button type="button" onclick="toggleOptionsExpiryChartLines()" style="${lineBtnStyle}" title="仅投射距现价 ±25% 内的有效价位线，自动标出跌破转压力">${drawLinesOnChart ? "✓ 已投射K线" : "🎯 投射到K线"}</button>
                        <a href="${deribitHref}" target="_blank" rel="noopener noreferrer" style="font-size:10.5px; color:var(--neon-cyan); text-decoration:none; border:1px solid rgba(56,189,248,0.35); border-radius:4px; padding:1px 6px;">CoinGlass 期权 ↗</a>
                    </div>
                </div>

                <!-- 智能筛选判定条：三门槛同时达标才值得重点盯 -->
                <div style="background:${ev.bg}; border:1px solid ${ev.color}33; border-radius:6px; padding:7px 10px; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                    <div style="font-size:11px; color:var(--text-main); line-height:1.45; flex:1; min-width:240px;">
                        <b style="color:${ev.color};">筛选结论：</b>${ev.reason}
                    </div>
                    <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                        ${checkChip(ev.sizePass, "体量≥$1.5B")}
                        ${checkChip(ev.timePass, "≤48H窗口")}
                        ${checkChip(ev.distPass, "痛点偏离≤8%")}
                    </div>
                </div>

                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:8px; font-family:monospace;">
                    <div style="background:rgba(15,23,42,0.06); border:1px solid var(--border-color); border-radius:6px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted); font-family:sans-serif;">交割时间 (UTC+8 16:00)</div>
                        <div style="font-size:14px; font-weight:800; color:var(--text-main); margin-top:2px;">${item.dateKey}</div>
                        <div style="font-size:10.5px; color:${ev.timePass ? "#f59e0b" : "var(--text-muted)"}; margin-top:2px;">倒计时 ${fmtCountdown(item.expiryMs)}</div>
                    </div>

                    <div style="background:rgba(15,23,42,0.06); border:1px solid var(--border-color); border-radius:6px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted); font-family:sans-serif;">名义总价值 / 总持仓</div>
                        <div style="font-size:14px; font-weight:800; color:${ev.sizePass ? "#f59e0b" : "#94a3b8"}; margin-top:2px;">${fmtUsdB(item.notionalUsd)}</div>
                        <div style="font-size:10.5px; color:var(--text-muted); margin-top:2px;">${Math.round(item.totalOi).toLocaleString("en-US")} BTC 合约</div>
                    </div>

                    <div style="background:rgba(15,23,42,0.06); border:1px solid var(--border-color); border-radius:6px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted); font-family:sans-serif;">最大痛点 (Max Pain)</div>
                        <div style="font-size:14px; font-weight:800; color:${ev.distFar ? "#94a3b8" : "#f59e0b"}; margin-top:2px; ${ev.distFar ? "text-decoration:line-through; opacity:0.75;" : ""}">${fmtPrice(item.maxPain)}</div>
                        <div style="font-size:10.5px; color:${ev.distFar ? "#94a3b8" : "var(--text-muted)"}; margin-top:2px;">距现价 ${mpDiffStr}${ev.distFar ? " (失效)" : ""}</div>
                    </div>

                    <div style="background:rgba(15,23,42,0.06); border:1px solid var(--border-color); border-radius:6px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted); font-family:sans-serif;">最大 Call 墙 / Put 墙</div>
                        <div style="font-size:12px; font-weight:800; margin-top:2px;">
                            <span style="color:${callColor};">${callLabel} ${fmtPrice(item.callWallStrike)}</span>
                            <span style="color:var(--text-muted); margin:0 3px;">/</span>
                            <span style="color:${putColor};">${putLabel} ${fmtPrice(item.putWallStrike)}</span>
                        </div>
                        <div style="font-size:10px; color:var(--text-muted); margin-top:2px;">Call ${Math.round(item.callWallOi).toLocaleString()} · Put ${Math.round(item.putWallOi).toLocaleString()} BTC</div>
                    </div>

                    <div style="background:rgba(15,23,42,0.06); border:1px solid var(--border-color); border-radius:6px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted); font-family:sans-serif;">Put / Call 持仓比</div>
                        <div style="font-size:14px; font-weight:800; color:${pcColor}; margin-top:2px;">${item.pcRatio.toFixed(2)}</div>
                        <div style="font-size:10px; color:var(--text-muted); margin-top:2px; font-family:sans-serif;">${pcHint}</div>
                    </div>
                </div>
            </div>
        `;
    }

    window.getOptionsExpiryActionability = function () {
        if (!cachedData) return null;
        const nEv = evaluateExpiryActionability(cachedData.nearest, cachedData.spotPrice);
        const bEv = evaluateExpiryActionability(cachedData.biggest, cachedData.spotPrice);
        const pick = (bEv.level === "FOCUS") ? { item: cachedData.biggest, ev: bEv } : { item: cachedData.nearest, ev: nEv };
        return {
            level: pick.ev.level,
            badge: pick.ev.badge,
            maxPainStr: fmtPrice(pick.item.maxPain),
            notionalStr: fmtUsdB(pick.item.notionalUsd)
        };
    };

    window.selectOptionsExpiryMode = function (mode) {
        selectedMode = mode === "biggest" ? "biggest" : "nearest";
        const box = document.getElementById(lastTargetId);
        if (box && cachedData) box.innerHTML = renderHtml(cachedData);
        syncOptionsChartLines();
    };

    window.syncOptionsChartLines = syncOptionsChartLines;

    window.toggleOptionsExpiryChartLines = function () {
        drawLinesOnChart = !drawLinesOnChart;
        localStorage.setItem("quant_show_options_lines", drawLinesOnChart ? "true" : "false");
        const box = document.getElementById(lastTargetId);
        if (box && cachedData) box.innerHTML = renderHtml(cachedData);
        syncOptionsChartLines();
        if (typeof showToast === "function") {
            if (drawLinesOnChart) {
                showToast(detectIsBtcChart()
                    ? "🎯 已将 ±25% 射程内的有效 BTC 期权墙投射到 K 线主图"
                    : "🎯 已开启期权墙投射（切换至 BTC K 线自动显示）");
            } else {
                showToast("已清除 K 线上的期权交割墙虚线");
            }
        }
    };

    window.renderOptionsExpirySection = async function (targetId = "etfOptionsExpiryWrap", force = false) {
        lastTargetId = targetId;
        const box = document.getElementById(targetId);
        if (!box) return;

        if (!force && cachedData && (Date.now() - cachedTs) < CACHE_TTL_MS) {
            box.innerHTML = renderHtml(cachedData);
            syncOptionsChartLines();
            return;
        }

        if (!cachedData) {
            box.innerHTML = `<div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:8px; padding:10px 12px; font-size:11.5px; color:var(--text-muted);">⏳ 正在拉取 Deribit 全网 BTC 期权交割持仓与最大痛点...</div>`;
        }

        const raw = await fetchDeribitOptions();
        const parsed = analyzeOptionsBook(raw);
        if (parsed) {
            cachedData = parsed;
            cachedTs = Date.now();
        }
        box.innerHTML = renderHtml(cachedData);
        syncOptionsChartLines();
    };
})();
