// 🌊 主图 K 线「现货 CVD + 合约 OI」四象限叠加层 (v104)
// 绑定到主图 right 价格坐标轴（autoscaleInfoProvider: null 不挤压 K 线），上下左右拖拽缩放时 100% 与 K 线同步联动：
// - 绿/红实线：币安现货 CVD (TakerBuy - TakerSell 累加，随近16根斜率自动变绿/红)
// - 琥珀黄虚线：币本位合约持仓量 OI (复用 fetchAlignedOiSubchartData 1:1 时间戳对齐)
// - 主图左下角紧凑图例 + 四象限剧本自动识别（真去杠杆 / 主力派发 / 威科夫吸筹 / 下跌中继）

(function () {
    const STORAGE_KEY = "quant_main_cvd_oi_overlay_v1";
    let enabled = true;
    let suppressed = false;
    try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved === "0") enabled = false;
    } catch (_) {}

    let boundChart = null;
    let cvdSeries = null;
    let oiSeries = null;
    let lastArgs = null; // { candles, symObj, interval }
    let reqSeq = 0;

    const SPOT_CACHE = new Map();
    const SPOT_TTL_MS = 45 * 1000;

    function resolveBase(symObj) {
        if (!symObj || String(symObj.market || "").toUpperCase() === "US") return null;
        const raw = String(symObj.bnSymbol || symObj.ticker || symObj.label || "").toUpperCase();
        const base = raw.replace(/(USDC|USDT|USD|-SWAP|-USDT|-USD|\.P)$/g, "").replace(/[^A-Z0-9]/g, "");
        if (!base || ["EWY", "KORU", "QQQ", "NVDA", "SOXX", "SMH", "SPY", "MSTR", "IBIT"].includes(base)) return null;
        return base;
    }

    function mapBnInterval(interval) {
        const m = { "1": "1m", "3": "3m", "5": "5m", "15": "15m", "30": "30m", "60": "1h", "120": "2h", "240": "4h", "D": "1d", "W": "1w" };
        return m[String(interval || "").trim()] || "1h";
    }

    function sanitizeSeriesPoints(rows) {
        if (!Array.isArray(rows) || !rows.length) return [];
        const byTime = new Map();
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            if (!r) continue;
            const t = Number(r.time);
            const v = Number(r.value);
            if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
            byTime.set(t, v);
        }
        return Array.from(byTime.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([time, value]) => ({ time, value }));
    }

    function projectSeriesToPriceEnvelope(rawRows, targetMin, targetMax) {
        const clean = sanitizeSeriesPoints(rawRows);
        if (clean.length < 2) return [];
        let vMin = Infinity, vMax = -Infinity;
        for (let i = 0; i < clean.length; i++) {
            const v = clean[i].value;
            if (v < vMin) vMin = v;
            if (v > vMax) vMax = v;
        }
        if (!Number.isFinite(vMin) || !Number.isFinite(vMax)) return [];
        const vSpan = vMax - vMin;
        const tSpan = Math.max(1e-9, targetMax - targetMin);
        const tMid = (targetMin + targetMax) / 2;
        return clean.map(r => {
            const norm = vSpan > 1e-12 ? ((r.value - vMin) / vSpan) : 0.5;
            return {
                time: r.time,
                value: vSpan > 1e-12 ? (targetMin + norm * tSpan) : tMid
            };
        });
    }

    async function fetchSpotCvdAligned(candles, symObj, interval) {
        const base = resolveBase(symObj);
        if (!base || !Array.isArray(candles) || candles.length < 10) return null;
        const bnInt = mapBnInterval(interval);
        const cacheKey = `${base}_${bnInt}_${candles.length}_${candles[candles.length - 1]?.time}`;
        const hit = SPOT_CACHE.get(cacheKey);
        if (hit && (Date.now() - hit.ts) < SPOT_TTL_MS) return hit.rows;

        const limit = Math.min(500, Math.max(120, candles.length + 20));
        const qs = `symbol=${encodeURIComponent(base + "USDT")}&interval=${encodeURIComponent(bnInt)}&limit=${limit}`;
        const hosts = ["data-api.binance.vision", "api.binance.com"];
        let raw = null;
        for (let u = 0; u < hosts.length && !raw; u++) {
            const url = `https://${hosts[u]}/api/v3/klines?${qs}`;
            if (typeof smartFetchJson === "function") {
                try {
                    const res = await smartFetchJson(url, { timeoutMs: 6500 });
                    if (res && Array.isArray(res.data) && res.data.length >= 10) raw = res.data;
                } catch (_) {}
            }
            if (!raw) {
                try {
                    const r = await fetch(url);
                    if (r.ok) {
                        const j = await r.json();
                        if (Array.isArray(j) && j.length >= 10) raw = j;
                    }
                } catch (_) {}
            }
        }

        const deltaByTime = new Map();
        let source = "币安现货";
        if (Array.isArray(raw) && raw.length >= 10) {
            raw.forEach(k => {
                const tSec = Math.floor(Number(k[0]) / 1000);
                const vol = Number(k[5]) || 0;
                const takerBuy = Number(k[9]) || 0;
                if (Number.isFinite(tSec)) {
                    deltaByTime.set(tSec, takerBuy - (vol - takerBuy));
                }
            });
        } else {
            source = "量价估算";
            candles.forEach(c => {
                const rng = Math.max(1e-9, (Number(c.high) || 0) - (Number(c.low) || 0));
                const bodyBias = ((Number(c.close) || 0) - (Number(c.open) || 0)) / rng;
                deltaByTime.set(Number(c.time), (Number(c.vol) || 0) * bodyBias);
            });
        }

        let cum = 0;
        const rows = [];
        for (let i = 0; i < candles.length; i++) {
            const t = Number(candles[i].time);
            const d = deltaByTime.has(t) ? deltaByTime.get(t) : 0;
            cum += d;
            rows.push({ time: t, value: cum });
        }
        const pack = { source, rows };
        SPOT_CACHE.set(cacheKey, { ts: Date.now(), rows: pack });
        return pack;
    }

    function ensureLegendBox() {
        const host = document.getElementById("lwMainPane") || document.getElementById("lwChartWrapper");
        if (!host) return null;
        let box = document.getElementById("lwMainCvdOiLegend");
        if (box) {
            if (box.parentElement !== host) host.appendChild(box);
            return box;
        }
        box = document.createElement("div");
        box.id = "lwMainCvdOiLegend";
        box.style.cssText = [
            "position:absolute",
            "left:46px",
            "bottom:10px",
            "z-index:12",
            "pointer-events:none",
            "display:none",
            "padding:4px 9px",
            "border-radius:7px",
            "background:rgba(15,23,42,0.78)",
            "backdrop-filter:blur(6px)",
            "border:1px solid rgba(148,163,184,0.24)",
            "font-size:10.5px",
            "line-height:1.35",
            "color:#cbd5e1",
            "max-width:calc(100% - 130px)"
        ].join(";");
        host.appendChild(box);
        return box;
    }

    function syncButtonUI() {
        const btn = document.getElementById("btnToggleMainCvdOi");
        if (btn) btn.classList.toggle("active", enabled);
    }

    function clearOverlay() {
        try { if (cvdSeries) cvdSeries.setData([]); } catch (_) {}
        try { if (oiSeries) oiSeries.setData([]); } catch (_) {}
        const box = document.getElementById("lwMainCvdOiLegend");
        if (box) box.style.display = "none";
    }

    function classifyQuadrant(candles, cvdRows, oiRows) {
        if (!candles || candles.length < 25 || !cvdRows || cvdRows.length < 20) return null;
        const win = candles.slice(-40);
        const hi = Math.max(...win.map(c => Number(c.high) || 0));
        const lo = Math.min(...win.map(c => Number(c.low) || 0));
        const lastP = Number(candles[candles.length - 1].close) || 0;
        const pos = (lastP - lo) / Math.max(1e-9, hi - lo);
        const isHighZone = pos >= 0.52;

        const cNow = cvdRows[cvdRows.length - 1].value;
        const cPrev = cvdRows[Math.max(0, cvdRows.length - 16)].value;
        const cSpan = Math.max(1e-6, Math.max(...cvdRows.slice(-30).map(r => r.value)) - Math.min(...cvdRows.slice(-30).map(r => r.value)));
        const cvdSlope = (cNow - cPrev) / cSpan;
        const cvdUp = cvdSlope >= 0.08;
        const cvdDown = cvdSlope <= -0.08;

        let oiUp = false, oiDown = false;
        if (Array.isArray(oiRows) && oiRows.length >= 12) {
            const oNow = oiRows[oiRows.length - 1].value;
            const oPrev = oiRows[Math.max(0, oiRows.length - 12)].value;
            const oChg = oPrev > 0 ? ((oNow - oPrev) / oPrev) * 100 : 0;
            oiUp = oChg >= 0.25;
            oiDown = oChg <= -0.25;
        }

        let tag = "⚪ 订单流均衡观察";
        let color = "#94a3b8";
        if (isHighZone && cvdUp && oiDown) {
            tag = "🟢 剧本① 高位真去杠杆（中继洗盘 · 偏多）";
            color = "#34d399";
        } else if (isHighZone && cvdDown && oiUp) {
            tag = "🔴 剧本② 高位主力派发（顶部诱多 · 严禁追高）";
            color = "#f87171";
        } else if (!isHighZone && cvdUp && !oiUp) {
            tag = "🟢 剧本③ 低位威科夫吸筹（真筑底酝酿）";
            color = "#34d399";
        } else if (!isHighZone && cvdDown && oiUp) {
            tag = "🔴 剧本④ 低位下跌中继（抄底过早 · 防接飞刀）";
            color = "#f87171";
        } else if (cvdUp) {
            tag = "🟢 现货 CVD 抬头承接";
            color = "#34d399";
        } else if (cvdDown) {
            tag = "🔴 现货 CVD 持续流出";
            color = "#f87171";
        }

        return { tag, color, cvdUp, cvdDown, oiUp, oiDown };
    }

    window.attachMainChartCvdOiOverlay = function (chart) {
        if (!chart || typeof chart.addLineSeries !== "function") return;
        boundChart = chart;
        try {
            // 绑定到主图 right 价格轴，但通过 autoscaleInfoProvider: null 不参与 K 线缩放
            // 这样上下拖拽、缩放纵轴时，两条曲线会 100% 跟随 K 线同步移动！
            cvdSeries = chart.addLineSeries({
                priceScaleId: "right",
                color: "#10b981",
                lineWidth: 2,
                priceLineVisible: false,
                lastValueVisible: false,
                crosshairMarkerVisible: false,
                autoscaleInfoProvider: () => null
            });

            oiSeries = chart.addLineSeries({
                priceScaleId: "right",
                color: "#f59e0b",
                lineWidth: 2,
                lineStyle: 2,
                priceLineVisible: false,
                lastValueVisible: false,
                crosshairMarkerVisible: false,
                autoscaleInfoProvider: () => null
            });
        } catch (_) {
            cvdSeries = null;
            oiSeries = null;
        }
        syncButtonUI();
    };

    window.setMainChartCvdOiSuppressed = function (flag) {
        suppressed = !!flag;
        if (suppressed) {
            clearOverlay();
        } else if (enabled && lastArgs) {
            window.updateMainChartCvdOiOverlay(lastArgs.candles, lastArgs.symObj, lastArgs.interval);
        }
    };

    window.updateMainChartCvdOiOverlay = async function (candles, symObj, interval) {
        lastArgs = { candles, symObj, interval };
        syncButtonUI();
        if (!enabled || suppressed || !boundChart || !cvdSeries || !oiSeries) {
            clearOverlay();
            return;
        }
        const base = resolveBase(symObj);
        if (!base || !Array.isArray(candles) || candles.length < 10) {
            clearOverlay();
            return;
        }

        const mySeq = ++reqSeq;
        const [spotPack, oiRes] = await Promise.all([
            fetchSpotCvdAligned(candles, symObj, interval).catch(() => null),
            typeof window.fetchAlignedOiSubchartData === "function"
                ? window.fetchAlignedOiSubchartData(candles, symObj, interval).catch(() => null)
                : Promise.resolve(null)
        ]);
        if (mySeq !== reqSeq || !enabled) return;

        const rawCvdRows = spotPack && Array.isArray(spotPack.rows) ? spotPack.rows : [];
        const rawOiRows = (oiRes && oiRes.ok && Array.isArray(oiRes.rows))
            ? oiRes.rows.filter(r => r.oiCoins !== null && Number.isFinite(Number(r.oiCoins)))
                .map(r => ({ time: Number(r.time), value: Number(r.oiCoins) }))
            : [];

        // 将原始 CVD / OI 映射到近期 K 线价格包络区间内（保留 100% 形态与背离斜率，同时跟主图纵轴死锁联动）
        const refBars = candles.slice(-120);
        let pMin = Infinity, pMax = -Infinity;
        for (let i = 0; i < refBars.length; i++) {
            const lo = Number(refBars[i].low);
            const hi = Number(refBars[i].high);
            if (Number.isFinite(lo) && lo < pMin) pMin = lo;
            if (Number.isFinite(hi) && hi > pMax) pMax = hi;
        }
        const pSpan = Math.max(1e-6, pMax - pMin);
        const envMin = pMin + pSpan * 0.08;
        const envMax = pMax - pSpan * 0.08;

        const projCvd = projectSeriesToPriceEnvelope(rawCvdRows, envMin, envMax);
        const projOi = projectSeriesToPriceEnvelope(rawOiRows, envMin, envMax);

        const quad = classifyQuadrant(candles, rawCvdRows, rawOiRows);
        const cvdColor = quad && quad.cvdDown ? "#ef4444" : "#10b981";

        try {
            cvdSeries.applyOptions({ color: cvdColor });
            cvdSeries.setData(projCvd);
            oiSeries.setData(projOi);
        } catch (_) {}

        const box = ensureLegendBox();
        if (box) {
            const cvdDirTxt = quad ? (quad.cvdUp ? "↗" : (quad.cvdDown ? "↘" : "→")) : "";
            const oiDirTxt = quad ? (quad.oiUp ? "↗" : (quad.oiDown ? "↘" : "→")) : "";
            box.style.display = "block";
            box.innerHTML = `
                <div style="display:flex; align-items:center; gap:9px; flex-wrap:wrap;">
                    <span style="color:${cvdColor}; font-weight:700;">━━ 现货CVD(${spotPack?.source || "Spot"}) ${cvdDirTxt}</span>
                    <span style="color:#f59e0b; font-weight:700;">┄┄ 合约OI ${rawOiRows.length ? oiDirTxt : "(同步中)"}</span>
                    ${quad ? `<span style="color:${quad.color}; font-weight:800;">${quad.tag}</span>` : ""}
                </div>
            `;
        }
    };

    window.toggleMainChartCvdOi = function () {
        enabled = !enabled;
        try { localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0"); } catch (_) {}
        syncButtonUI();
        if (!enabled) {
            clearOverlay();
            if (typeof showToast === "function") showToast("已隐藏主图「现货 CVD + 合约 OI」叠加曲线");
        } else {
            if (lastArgs) {
                window.updateMainChartCvdOiOverlay(lastArgs.candles, lastArgs.symObj, lastArgs.interval);
            }
            if (typeof showToast === "function") showToast("🌊 已开启主图「现货 CVD + 合约 OI」四象限叠加层");
        }
    };

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", syncButtonUI, { once: true });
        } else {
            syncButtonUI();
        }
    }
})();
