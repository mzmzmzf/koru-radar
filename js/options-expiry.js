// 🎯 BTC 期权交割雷达（Deribit 实时免费公开数据）(v84)
// 自动计算最近交割与最大月/季交割的名义金额、最大痛点 (Max Pain)、Call/Put 墙与 P/C 比，支持一键投射到 K 线主图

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
                if (res && res.ok && res.data && Array.isArray(res.data.result)) return res.data.result;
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

        // 最近一次有实质体量（>= 500 BTC）的交割，若无则取最近一个
        const nearest = summaries.find(s => s.totalOi >= 500) || summaries[0];
        // 未来 90 天内名义价值最大的月度/季度交割
        const within90d = summaries.filter(s => (s.expiryMs - now) <= 95 * 86400 * 1000);
        const pool = within90d.length ? within90d : summaries;
        const biggest = pool.reduce((best, cur) => (cur.totalOi > best.totalOi ? cur : best), pool[0]);

        return { spotPrice, nearest, biggest, allCount: summaries.length, ts: now };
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
        if (!drawLinesOnChart || !cachedData) return;
        if (typeof lwCandleSeries === "undefined" || !lwCandleSeries) return;
        if (!detectIsBtcChart()) return;

        const target = selectedMode === "biggest" ? cachedData.biggest : cachedData.nearest;
        if (!target) return;

        attachedSeriesRef = lwCandleSeries;
        const tag = target.dateKey.slice(5); // MM-DD

        const specs = [
            { price: target.maxPain, color: "#f59e0b", lineWidth: 2, lineStyle: 2, title: `🎯 期权痛点 ${tag} ${fmtPrice(target.maxPain)}` },
            { price: target.callWallStrike, color: "#f43f5e", lineWidth: 1, lineStyle: 3, title: `🧱 Call墙 ${tag} ${fmtPrice(target.callWallStrike)}` },
            { price: target.putWallStrike, color: "#10b981", lineWidth: 1, lineStyle: 3, title: `🛡️ Put墙 ${tag} ${fmtPrice(target.putWallStrike)}` }
        ];

        specs.forEach(sp => {
            if (!Number.isFinite(sp.price) || sp.price <= 0) return;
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
        const hrsLeft = Math.max(0, (item.expiryMs - Date.now()) / 3600000);
        const inMagnetWindow = hrsLeft <= 48;

        let scaleBadge = "⚪ 常规周度交割（影响有限）";
        let scaleColor = "#94a3b8";
        if (item.notionalUsd >= 5e9) {
            scaleBadge = "🔴 巨量月/季交割（高警戒）";
            scaleColor = "#ef4444";
        } else if (item.notionalUsd >= 2e9) {
            scaleBadge = "🟠 中大型交割（防周四五画门）";
            scaleColor = "#f59e0b";
        }

        const mpDiffPct = (data.spotPrice > 0 && item.maxPain > 0)
            ? ((item.maxPain - data.spotPrice) / data.spotPrice) * 100
            : null;
        const mpDiffStr = Number.isFinite(mpDiffPct)
            ? `${mpDiffPct >= 0 ? "+" : ""}${mpDiffPct.toFixed(2)}%`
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

        const deribitHref = buildUrl("www.coinglass.com", "/pro/options/max-pain");

        return `
            <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-left:3px solid ${scaleColor}; border-radius:8px; padding:10px 12px; display:flex; flex-direction:column; gap:8px;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                        <span style="font-size:12.5px; font-weight:800; color:var(--text-main);">🎯 BTC 期权交割雷达（Deribit 实时）</span>
                        <span style="font-size:10.5px; font-weight:800; color:${scaleColor}; padding:1px 6px; border-radius:4px; background:${scaleColor}18;">${scaleBadge}</span>
                        ${inMagnetWindow ? `<span style="font-size:10.5px; font-weight:800; color:#f59e0b; padding:1px 6px; border-radius:4px; background:rgba(245,158,11,0.16);">⚡ 已进入 48H 交割磁力窗口</span>` : ""}
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        <button type="button" onclick="selectOptionsExpiryMode('nearest')" style="${btnStyle(selectedMode === "nearest")}">最近交割 (${data.nearest.dateKey.slice(5)})</button>
                        ${!sameExpiry ? `<button type="button" onclick="selectOptionsExpiryMode('biggest')" style="${btnStyle(selectedMode === "biggest")}">最大月/季 (${data.biggest.dateKey.slice(5)})</button>` : ""}
                        <button type="button" onclick="toggleOptionsExpiryChartLines()" style="${lineBtnStyle}" title="在 BTC K 线主图上画出最大痛点 / Call墙 / Put墙三条虚线">${drawLinesOnChart ? "✓ 已投射K线" : "🎯 投射到K线"}</button>
                        <a href="${deribitHref}" target="_blank" rel="noopener noreferrer" style="font-size:10.5px; color:var(--neon-cyan); text-decoration:none; border:1px solid rgba(56,189,248,0.35); border-radius:4px; padding:1px 6px;">CoinGlass 期权 ↗</a>
                    </div>
                </div>

                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:8px; font-family:monospace;">
                    <div style="background:rgba(15,23,42,0.06); border:1px solid var(--border-color); border-radius:6px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted); font-family:sans-serif;">交割时间 (UTC+8 16:00)</div>
                        <div style="font-size:14px; font-weight:800; color:var(--text-main); margin-top:2px;">${item.dateKey}</div>
                        <div style="font-size:10.5px; color:${inMagnetWindow ? "#f59e0b" : "var(--text-muted)"}; margin-top:2px;">倒计时 ${fmtCountdown(item.expiryMs)}</div>
                    </div>

                    <div style="background:rgba(15,23,42,0.06); border:1px solid var(--border-color); border-radius:6px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted); font-family:sans-serif;">名义总价值 / 总持仓</div>
                        <div style="font-size:14px; font-weight:800; color:${scaleColor}; margin-top:2px;">${fmtUsdB(item.notionalUsd)}</div>
                        <div style="font-size:10.5px; color:var(--text-muted); margin-top:2px;">${Math.round(item.totalOi).toLocaleString("en-US")} BTC 合约</div>
                    </div>

                    <div style="background:rgba(15,23,42,0.06); border:1px solid var(--border-color); border-radius:6px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted); font-family:sans-serif;">最大痛点 (Max Pain)</div>
                        <div style="font-size:14px; font-weight:800; color:#f59e0b; margin-top:2px;">${fmtPrice(item.maxPain)}</div>
                        <div style="font-size:10.5px; color:var(--text-muted); margin-top:2px;">距现价 ${mpDiffStr}</div>
                    </div>

                    <div style="background:rgba(15,23,42,0.06); border:1px solid var(--border-color); border-radius:6px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted); font-family:sans-serif;">最大 Call 墙 / Put 墙</div>
                        <div style="font-size:12.5px; font-weight:800; margin-top:2px;">
                            <span style="color:#f43f5e;">阻 ${fmtPrice(item.callWallStrike)}</span>
                            <span style="color:var(--text-muted); margin:0 3px;">/</span>
                            <span style="color:#10b981;">支 ${fmtPrice(item.putWallStrike)}</span>
                        </div>
                        <div style="font-size:10px; color:var(--text-muted); margin-top:2px;">Call ${Math.round(item.callWallOi).toLocaleString()} · Put ${Math.round(item.putWallOi).toLocaleString()} BTC</div>
                    </div>

                    <div style="background:rgba(15,23,42,0.06); border:1px solid var(--border-color); border-radius:6px; padding:7px 9px;">
                        <div style="font-size:10px; color:var(--text-muted); font-family:sans-serif;">Put / Call 持仓比</div>
                        <div style="font-size:14px; font-weight:800; color:${pcColor}; margin-top:2px;">${item.pcRatio.toFixed(2)}</div>
                        <div style="font-size:10px; color:var(--text-muted); margin-top:2px; font-family:sans-serif;">${pcHint}</div>
                    </div>
                </div>

                <div style="font-size:10.5px; color:var(--text-muted); line-height:1.45;">
                    💡 实战用法：中大型/巨量交割前 48H（周四～周五 16:00 UTC+8）做市商 Gamma 对冲强，防假突破画门；交割落地后枷锁解除，再配合成交量与结构看真方向。
                </div>
            </div>
        `;
    }

    window.selectOptionsExpiryMode = function (mode) {
        selectedMode = mode === "biggest" ? "biggest" : "nearest";
        const box = document.getElementById(lastTargetId);
        if (box && cachedData) box.innerHTML = renderHtml(cachedData);
        syncOptionsChartLines();
    };

    window.toggleOptionsExpiryChartLines = function () {
        drawLinesOnChart = !drawLinesOnChart;
        localStorage.setItem("quant_show_options_lines", drawLinesOnChart ? "true" : "false");
        const box = document.getElementById(lastTargetId);
        if (box && cachedData) box.innerHTML = renderHtml(cachedData);
        syncOptionsChartLines();
        if (typeof showToast === "function") {
            if (drawLinesOnChart) {
                showToast(detectIsBtcChart()
                    ? "🎯 已将 BTC 期权最大痛点 / Call墙 / Put墙 投射到 K 线主图"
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
