// 🧲 穿透舆论噪音：真实情绪采样 & 增量资金入场（真钱进场）四维监控矩阵 (v83)
// 100% 免费公开接口 · 绝不造假 · 免费拿不到的链上/舆情项诚实标明代理指标并附一键直达

(function () {
    const CAPITAL_CACHE_TTL_MS = 55 * 1000;
    let capitalRadarCache = null;
    let capitalRadarTs = 0;

    function buildUrl(host, path, paramsObj) {
        const u = new URL(path, "https://" + host);
        if (paramsObj) u.search = new URLSearchParams(paramsObj).toString();
        return u.toString();
    }

    async function fetchJson(host, path, paramsObj, timeoutMs = 8000) {
        const url = buildUrl(host, path, paramsObj);
        // 1. 优先尝试直接 fetch（DefiLlama / Alternative.me / Coinbase 原生支持 CORS）
        try {
            const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
            const r = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
            if (timer) clearTimeout(timer);
            if (r && r.ok) return await r.json();
        } catch (_) {}
        // 2. 回退终端内置 smartFetchJson（走 Cloudflare Worker 中继）
        if (typeof smartFetchJson === "function") {
            try {
                const res = await smartFetchJson(url, { timeoutMs });
                if (res && res.data !== undefined && res.data !== null) return res.data;
            } catch (_) {}
        }
        return null;
    }

    function fmtUsdCompact(num, signed = false) {
        const n = Number(num);
        if (!Number.isFinite(n)) return "--";
        const sign = signed ? (n > 0 ? "+" : (n < 0 ? "-" : "")) : (n < 0 ? "-" : "");
        const abs = Math.abs(n);
        if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
        if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(0)}M`;
        if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
        return `${sign}$${abs.toFixed(0)}`;
    }

    function fmtBtcSigned(num) {
        const n = Number(num);
        if (!Number.isFinite(n)) return "--";
        const sign = n > 0 ? "+" : (n < 0 ? "-" : "");
        const abs = Math.abs(n);
        if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(2)}K BTC`;
        return `${sign}${abs.toFixed(0)} BTC`;
    }

    function fmtPct(num, digits = 2, signed = true) {
        const n = Number(num);
        if (!Number.isFinite(n)) return "--";
        return `${signed && n > 0 ? "+" : ""}${n.toFixed(digits)}%`;
    }

    function esc(str) {
        return String(str == null ? "" : str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function extLink(host, path, label) {
        const href = buildUrl(host, path);
        return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" style="font-size:10.5px; color:var(--neon-cyan); text-decoration:none; border:1px solid rgba(56,189,248,0.35); border-radius:4px; padding:1px 6px; white-space:nowrap;">${esc(label)} ↗</a>`;
    }

    async function fetchStablecoinSupply() {
        const data = await fetchJson("stablecoins.llama.fi", "/stablecoins", { includePrices: "false" }, 9000);
        const list = data && Array.isArray(data.peggedAssets) ? data.peggedAssets : null;
        if (!list || !list.length) return null;

        let totalNow = 0, total1d = 0, total7d = 0;
        let usdtNow = 0, usdt7d = 0, usdcNow = 0, usdc7d = 0;

        for (const a of list) {
            if (a.pegType !== "peggedUSD") continue;
            const cur = Number(a.circulating?.peggedUSD) || 0;
            const prevD = Number(a.circulatingPrevDay?.peggedUSD) || cur;
            const prevW = Number(a.circulatingPrevWeek?.peggedUSD) || cur;
            if (cur <= 0) continue;
            totalNow += cur;
            total1d += (cur - prevD);
            total7d += (cur - prevW);
            const sym = String(a.symbol || "").toUpperCase();
            if (sym === "USDT") { usdtNow = cur; usdt7d = cur - prevW; }
            if (sym === "USDC") { usdcNow = cur; usdc7d = cur - prevW; }
        }
        return { totalNow, total1d, total7d, usdtNow, usdt7d, usdcNow, usdc7d };
    }

    async function fetchSpotCvdAndVolume() {
        const [kl1h, kl1d] = await Promise.all([
            fetchJson("api.binance.com", "/api/v3/klines", { symbol: "BTCUSDT", interval: "1h", limit: "24" }, 7000),
            fetchJson("api.binance.com", "/api/v3/klines", { symbol: "BTCUSDT", interval: "1d", limit: "15" }, 7000)
        ]);

        let spotCvd12h = null, spotCvd24h = null, spotCvdFirst6 = 0, spotCvdLast6 = 0, spotPrice = null;
        if (Array.isArray(kl1h) && kl1h.length >= 12) {
            const deltas = kl1h.map(k => {
                const vol = Number(k[5]) || 0;
                const takerBuy = Number(k[9]) || 0;
                return takerBuy - (vol - takerBuy);
            });
            spotCvd24h = deltas.reduce((s, v) => s + v, 0);
            const last12 = deltas.slice(-12);
            spotCvd12h = last12.reduce((s, v) => s + v, 0);
            spotCvdFirst6 = last12.slice(0, 6).reduce((s, v) => s + v, 0);
            spotCvdLast6 = last12.slice(6).reduce((s, v) => s + v, 0);
            spotPrice = Number(kl1h[kl1h.length - 1][4]) || null;
        }

        let volTodayUsd = null, volAvg14Usd = null, volRatioPct = null;
        if (Array.isArray(kl1d) && kl1d.length >= 8) {
            const quoteVols = kl1d.map(k => Number(k[7]) || 0);
            // 用倒数第 2 根（最近一个完整日线）与近 14 日均量比较，若当日进行中成交额已超前日则取较大值
            const completed = quoteVols.slice(0, -1);
            const latestFull = completed[completed.length - 1] || 0;
            const currentLive = quoteVols[quoteVols.length - 1] || 0;
            volTodayUsd = Math.max(latestFull, currentLive);
            volAvg14Usd = completed.reduce((s, v) => s + v, 0) / Math.max(1, completed.length);
            if (volAvg14Usd > 0) volRatioPct = (volTodayUsd / volAvg14Usd) * 100;
        }

        return { spotCvd12h, spotCvd24h, spotCvdTurningUp: spotCvdLast6 > 0 && spotCvdLast6 > spotCvdFirst6, spotPrice, volTodayUsd, volAvg14Usd, volRatioPct };
    }

    async function fetchDerivativesAndCoinbase(spotPriceFallback) {
        const [cbRes, bnSpotRes, oiRes, futKlRes, premRes, globalLsRes, topLsRes, fngRes] = await Promise.all([
            fetchJson("api.coinbase.com", "/v2/prices/BTC-USD/spot", null, 6000),
            fetchJson("data-api.binance.vision", "/api/v3/ticker/price", { symbol: "BTCUSDT" }, 6000),
            fetchJson("fapi.binance.com", "/futures/data/openInterestHist", { symbol: "BTCUSDT", period: "1h", limit: "13" }, 7000),
            fetchJson("fapi.binance.com", "/fapi/v1/klines", { symbol: "BTCUSDT", interval: "1h", limit: "13" }, 7000),
            fetchJson("fapi.binance.com", "/fapi/v1/premiumIndex", { symbol: "BTCUSDT" }, 6000),
            fetchJson("fapi.binance.com", "/futures/data/globalLongShortAccountRatio", { symbol: "BTCUSDT", period: "1h", limit: "2" }, 6000),
            fetchJson("fapi.binance.com", "/futures/data/topLongShortPositionRatio", { symbol: "BTCUSDT", period: "1h", limit: "2" }, 6000),
            fetchJson("api.alternative.me", "/fng/", { limit: "31" }, 6500)
        ]);

        // 严格对齐 CoinGlass 口径：同毫秒 Coinbase BTC-USD 现货 vs 币安 BTC/USDT 现货（绝不用永续 markPrice）
        const cbPx = Number(cbRes?.data?.amount);
        const bnSpotPx = Number(bnSpotRes?.price) || (Number.isFinite(Number(spotPriceFallback)) ? Number(spotPriceFallback) : null);
        let cbPremiumPct = (Number.isFinite(cbPx) && cbPx > 0 && Number.isFinite(bnSpotPx) && bnSpotPx > 0)
            ? ((cbPx - bnSpotPx) / bnSpotPx) * 100
            : (typeof window.coinbasePremiumPct === "number" && Number.isFinite(window.coinbasePremiumPct) ? window.coinbasePremiumPct : null);

        let oiNowBtc = null, oiDelta12hBtc = null, oiDelta12hPct = null, price12hPct = null;
        if (Array.isArray(oiRes) && oiRes.length >= 2) {
            const first = Number(oiRes[0]?.sumOpenInterest);
            const last = Number(oiRes[oiRes.length - 1]?.sumOpenInterest);
            if (Number.isFinite(first) && Number.isFinite(last) && first > 0) {
                oiNowBtc = last;
                oiDelta12hBtc = last - first;
                oiDelta12hPct = ((last - first) / first) * 100;
            }
        }
        if (Array.isArray(futKlRes) && futKlRes.length >= 2) {
            const p0 = Number(futKlRes[0][1]);
            const p1 = Number(futKlRes[futKlRes.length - 1][4]);
            if (Number.isFinite(p0) && Number.isFinite(p1) && p0 > 0) {
                price12hPct = ((p1 - p0) / p0) * 100;
            }
        }

        const fundingPct = Number.isFinite(Number(premRes?.lastFundingRate))
            ? Number(premRes.lastFundingRate) * 100
            : (typeof latestFundingRate === "number" && Number.isFinite(latestFundingRate) ? latestFundingRate * 100 : null);

        let retailLongPct = null, retailLsRatio = null;
        if (Array.isArray(globalLsRes) && globalLsRes.length) {
            const g = globalLsRes[globalLsRes.length - 1];
            const la = Number(g.longAccount);
            const r = Number(g.longShortRatio);
            if (Number.isFinite(la)) retailLongPct = la * 100;
            if (Number.isFinite(r)) retailLsRatio = r;
        }

        let whaleLongPct = null, whaleLsRatio = null;
        if (Array.isArray(topLsRes) && topLsRes.length) {
            const w = topLsRes[topLsRes.length - 1];
            const la = Number(w.longAccount);
            const r = Number(w.longShortRatio);
            if (Number.isFinite(la)) whaleLongPct = la * 100;
            if (Number.isFinite(r)) whaleLsRatio = r;
        }

        let fngVal = null, fngClass = "", fngDelta = null, fngPrev1 = null, fngPrev7 = null, fngPrev30 = null, fngSeries30 = [];
        if (fngRes && Array.isArray(fngRes.data) && fngRes.data.length) {
            fngVal = Number(fngRes.data[0].value);
            fngClass = String(fngRes.data[0].value_classification || "");
            if (fngRes.data[1]) {
                const prev = Number(fngRes.data[1].value);
                if (Number.isFinite(prev)) {
                    fngPrev1 = prev;
                    if (Number.isFinite(fngVal)) fngDelta = fngVal - prev;
                }
            }
            const row7 = fngRes.data[Math.min(7, fngRes.data.length - 1)];
            if (row7 && Number.isFinite(Number(row7.value))) fngPrev7 = Number(row7.value);
            const row30 = fngRes.data[fngRes.data.length - 1];
            if (row30 && Number.isFinite(Number(row30.value))) fngPrev30 = Number(row30.value);
            fngSeries30 = fngRes.data.slice(0, 30).map(r => Number(r.value)).filter(Number.isFinite).reverse();
        }

        return {
            cbPremiumPct,
            oiNowBtc,
            oiDelta12hBtc,
            oiDelta12hPct,
            price12hPct,
            fundingPct,
            retailLongPct,
            retailLsRatio,
            whaleLongPct,
            whaleLsRatio,
            fngVal,
            fngClass,
            fngDelta,
            fngPrev1,
            fngPrev7,
            fngPrev30,
            fngSeries30
        };
    }

    function evaluateMatrix(snap) {
        // 维度 1：子弹装填（稳定币 7D/24H 净变化）
        let d1 = { score: 0, state: "warn", badge: "等待同步", color: "#94a3b8", headline: "--", detail: "正在拉取全网稳定币供应..." };
        if (snap.stable) {
            const s = snap.stable;
            if (s.total7d >= 300e6 && s.total1d >= 0) {
                d1 = { score: 1, state: "bull", badge: "🟢 场外子弹装填", color: "#10b981", headline: `7日 ${fmtUsdCompact(s.total7d, true)}`, detail: `总市值 ${fmtUsdCompact(s.totalNow)} · 24H ${fmtUsdCompact(s.total1d, true)} · USDT 7D ${fmtUsdCompact(s.usdt7d, true)} / USDC 7D ${fmtUsdCompact(s.usdc7d, true)}` };
            } else if (s.total7d >= -200e6) {
                d1 = { score: 0.5, state: "warn", badge: "🟡 存量横盘/观望", color: "#f59e0b", headline: `7日 ${fmtUsdCompact(s.total7d, true)}`, detail: `总市值 ${fmtUsdCompact(s.totalNow)} · 24H ${fmtUsdCompact(s.total1d, true)} · 尚未出现大规模新增铸币` };
            } else {
                d1 = { score: 0, state: "bear", badge: "🔴 稳定币缩水/未装弹", color: "#ef4444", headline: `7日 ${fmtUsdCompact(s.total7d, true)}`, detail: `总市值 ${fmtUsdCompact(s.totalNow)} · 24H ${fmtUsdCompact(s.total1d, true)} · 场外资金仍在净撤离` };
            }
        }

        // 维度 2：主动吃货（现货 CVD + Coinbase 溢价）
        let d2 = { score: 0, state: "warn", badge: "等待同步", color: "#94a3b8", headline: "--", detail: "正在计算 BTC 现货 CVD 与溢价..." };
        const cvd12 = snap.spot?.spotCvd12h;
        const cbP = snap.deriv?.cbPremiumPct;
        if (Number.isFinite(cvd12) || Number.isFinite(cbP)) {
            const cvdOk = Number.isFinite(cvd12) && cvd12 > 0;
            const cbOk = Number.isFinite(cbP) && cbP >= 0;
            const cbNarrow = Number.isFinite(cbP) && cbP > -0.03;
            const cvdStr = Number.isFinite(cvd12) ? `12H 现货CVD ${fmtBtcSigned(cvd12)}` : "现货CVD --";
            const cbStr = Number.isFinite(cbP) ? `Coinbase 溢价 ${fmtPct(cbP, 3)}` : "溢价 --";
            if (cvdOk && cbOk) {
                d2 = { score: 1, state: "bull", badge: "🟢 现货主动吃货", color: "#10b981", headline: `${fmtBtcSigned(cvd12)} · ${fmtPct(cbP, 3)}`, detail: `${cvdStr}（主动买盘抬头）+ ${cbStr}（美盘转正承接）` };
            } else if (cvdOk || cbOk || (snap.spot?.spotCvdTurningUp && cbNarrow)) {
                d2 = { score: 0.5, state: "warn", badge: "🟡 单边企稳/分歧", color: "#f59e0b", headline: `${fmtBtcSigned(cvd12)} · ${fmtPct(cbP, 3)}`, detail: `${cvdStr} · ${cbStr} · 尚未双双转强共振` };
            } else {
                d2 = { score: 0, state: "bear", badge: "🔴 现货与美盘仍在派发", color: "#ef4444", headline: `${fmtBtcSigned(cvd12)} · ${fmtPct(cbP, 3)}`, detail: `${cvdStr} · ${cbStr} · 欧美现货买盘尚未真金白银接手` };
            }
        }

        // 维度 3：筹码锁仓（代理：Farside BTC 现货 ETF 机构托管净流 + 周末休市冻结态）
        const isUsWeekendClosed = (() => {
            // 按北京时间 (UTC+8) 判定美股/ETF 周末休市：周六 05:00 至周一 22:30
            const bj = new Date(Date.now() + 8 * 3600 * 1000);
            const day = bj.getUTCDay(); // 0=周日, 1=周一, 6=周六
            const mins = bj.getUTCHours() * 60 + bj.getUTCMinutes();
            if (day === 0) return true;
            if (day === 6 && mins >= 5 * 60) return true;
            if (day === 1 && mins < 22 * 60 + 30) return true;
            return false;
        })();

        let d3 = { score: 0, state: "warn", badge: "点击 ETF 看板同步", color: "#94a3b8", headline: "--", detail: "代理指标：Farside BTC 现货 ETF 净流（链上热钱包净流出需点右上角 CryptoQuant 核验）" };
        const etf = window.latestBtcEtfFlow;
        if (etf && Number.isFinite(Number(etf.latestM))) {
            const dayM = Number(etf.latestM);
            const s5M = Number(etf.sum5M);
            const fmtM = (v) => `${v >= 0 ? "+" : "-"}$${Math.abs(v).toFixed(0)}M`;
            if (isUsWeekendClosed) {
                d3 = {
                    score: (dayM >= 50 && s5M > 0) ? 0.5 : 0,
                    state: "hold",
                    badge: "⏸ 周末休市锁定（周五结算值）",
                    color: "#94a3b8",
                    headline: `日 ${fmtM(dayM)} · 5日 ${fmtM(s5M)}`,
                    detail: `美股与现货 ETF 休市（结算日 ${etf.date || "--"}）· 周一 22:30 UTC+8 开盘前数据冻结，不亮实时红灯干扰`
                };
            } else if (dayM >= 50 && s5M > 0) {
                d3 = { score: 1, state: "bull", badge: "🟢 机构买完锁仓", color: "#10b981", headline: `日 ${fmtM(dayM)} · 5日 ${fmtM(s5M)}`, detail: `最新结算日 ${etf.date || "--"} · 现货 ETF 托管持续净流入（机构买盘直接锁入冷库）` };
            } else if (dayM > 0 || s5M > 0) {
                d3 = { score: 0.5, state: "warn", badge: "🟡 机构止血观察", color: "#f59e0b", headline: `日 ${fmtM(dayM)} · 5日 ${fmtM(s5M)}`, detail: `最新结算日 ${etf.date || "--"} · 单日与5日尚未同向连续净流入` };
            } else {
                d3 = { score: 0, state: "bear", badge: "🔴 机构仍在净流出", color: "#ef4444", headline: `日 ${fmtM(dayM)} · 5日 ${fmtM(s5M)}`, detail: `最新结算日 ${etf.date || "--"} · 机构端尚未停止派发（美股交易时段重点跟踪）` };
            }
        }

        // 维度 4：衍生品验证（12H 价格 + 币本位 OI 同向共振）
        let d4 = { score: 0, state: "warn", badge: "等待同步", color: "#94a3b8", headline: "--", detail: "正在核验 12H 价格与币本位 OI 共振..." };
        const p12 = snap.deriv?.price12hPct;
        const oi12 = snap.deriv?.oiDelta12hBtc;
        const oi12Pct = snap.deriv?.oiDelta12hPct;
        if (Number.isFinite(p12) && Number.isFinite(oi12)) {
            const priceUp = p12 >= 0;
            const oiUp = oi12 >= 0;
            const baseTxt = `12H 价 ${fmtPct(p12, 2)} · 币本位 OI ${fmtBtcSigned(oi12)} (${fmtPct(oi12Pct, 2)})`;
            if (priceUp && oiUp) {
                d4 = { score: 1, state: "bull", badge: "🟢 价涨增仓 · 真资金布局", color: "#10b981", headline: `价 ${fmtPct(p12, 2)} / OI ${fmtPct(oi12Pct, 2)}`, detail: `${baseTxt} · 新资金低位温和开仓共振` };
            } else if (priceUp && !oiUp) {
                d4 = { score: 0, state: "warn", badge: "🟠 价涨减仓 · 空头回补虚火", color: "#f59e0b", headline: `价 ${fmtPct(p12, 2)} / OI ${fmtPct(oi12Pct, 2)}`, detail: `${baseTxt} · 空头平仓推上去的反抽，严禁追多` };
            } else if (!priceUp && oiUp) {
                d4 = { score: 0, state: "bear", badge: "🔴 价跌增仓 · 空头主动加仓", color: "#ef4444", headline: `价 ${fmtPct(p12, 2)} / OI ${fmtPct(oi12Pct, 2)}`, detail: `${baseTxt} · 空头借跌加压，下行动能仍在` };
            } else {
                d4 = { score: 0.5, state: "warn", badge: "⚪ 价跌减仓 · 多头止损出清", color: "#94a3b8", headline: `价 ${fmtPct(p12, 2)} / OI ${fmtPct(oi12Pct, 2)}`, detail: `${baseTxt} · 杠杆去化中，等待出清完成` };
            }
        }

        const totalScore = d1.score + d2.score + d3.score + d4.score;
        let verdictTitle = "存量博弈 / 空头回补 · 增量真资金尚未进场";
        let verdictColor = "#ef4444";
        let verdictBg = "rgba(239, 68, 68, 0.08)";
        if (totalScore >= 3) {
            verdictTitle = "真资金入场共振确认 · 增量买盘已启动";
            verdictColor = "#10b981";
            verdictBg = "rgba(16, 185, 129, 0.10)";
        } else if (totalScore >= 1.5) {
            verdictTitle = "局部止血观察期 · 尚未形成全面增量接力";
            verdictColor = "#f59e0b";
            verdictBg = "rgba(245, 158, 11, 0.10)";
        }

        // 统一主锚定口径：优先使用全站主锚定 latestBtcLongPct（与顶栏、闪崩横幅、滚仓发令枪完全同源）
        const globalAnchorLong = (typeof latestBtcLongPct !== "undefined" && Number.isFinite(Number(latestBtcLongPct)) && Number(latestBtcLongPct) > 0)
            ? Number(latestBtcLongPct)
            : null;
        const primaryLongPct = globalAnchorLong !== null ? globalAnchorLong : snap.deriv?.retailLongPct;
        const primaryLongSource = globalAnchorLong !== null ? "主锚定 · OKX 全网账户" : "Binance 账户多头占比";
        const longOk = Number.isFinite(primaryLongPct) && primaryLongPct < 63;
        const flowOk = d2.score >= 1 || (d1.score >= 1 && d3.score >= 0.5);

        // 读取主图实时 SMC 结构 + EMA10/15/MA50 排列，升级原静态「4H CHoCH」占位胶囊
        let structOk = null;
        let structText = "主图结构: 同步中";
        try {
            const tfMap = { "1": "1m", "5": "5m", "15": "15m", "30": "30m", "60": "1H", "240": "4H", "D": "1D", "W": "1W" };
            const tfRaw = typeof tvInterval !== "undefined" ? String(tvInterval) : "";
            const tfLabel = tfMap[tfRaw] || tfRaw || "K线";
            const bias = (typeof lwLastSmcSnapshot !== "undefined" && lwLastSmcSnapshot) ? Number(lwLastSmcSnapshot.marketBias) : 0;
            const lastBar = (typeof lwLastDataCache !== "undefined" && Array.isArray(lwLastDataCache) && lwLastDataCache.length)
                ? lwLastDataCache[lwLastDataCache.length - 1]
                : null;
            const c = Number(lastBar?.close), e10 = Number(lastBar?.ema10), e15 = Number(lastBar?.ema15), m50 = Number(lastBar?.ma50);
            const hasEma = Number.isFinite(c) && Number.isFinite(e10) && Number.isFinite(e15) && Number.isFinite(m50);
            const emaBull = hasEma && c > e10 && e10 > e15 && c > m50;
            const emaBear = hasEma && c < e10 && e10 < e15 && c < m50;

            if (bias > 0 && emaBull) {
                structOk = true;
                structText = `${tfLabel}结构: 多头排列`;
            } else if (bias < 0 || emaBear) {
                structOk = false;
                structText = `${tfLabel}结构: 空头压制`;
            } else if (bias > 0) {
                structOk = null;
                structText = `${tfLabel}结构: 偏多震荡`;
            } else {
                structOk = null;
                structText = `${tfLabel}结构: 震荡磨盘`;
            }
        } catch (_) {}

        return {
            d1, d2, d3, d4,
            totalScore, verdictTitle, verdictColor, verdictBg,
            primaryLongPct, primaryLongSource, longOk, flowOk,
            structOk, structText
        };
    }

    function renderCapitalRadarHtml(snap) {
        const ev = evaluateMatrix(snap);
        const deriv = snap.deriv || {};
        const spot = snap.spot || {};
        const updatedAt = snap.ts ? new Date(snap.ts).toLocaleTimeString("zh-CN", { hour12: false }) : "--";

        const pill = (ok, text) => {
            const c = ok === true ? "#10b981" : (ok === false ? "#ef4444" : "#f59e0b");
            const icon = ok === true ? "✅" : (ok === false ? "⛔" : "⏳");
            return `<span style="display:inline-flex; align-items:center; gap:4px; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:700; color:${c}; border:1px solid ${c}44; background:${c}14;">${icon} ${esc(text)}</span>`;
        };

        const radarCard = (num, title, subtitle, item, linkHtml) => `
            <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-left:3px solid ${item.color}; border-radius:8px; padding:10px 12px; display:flex; flex-direction:column; gap:5px;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
                    <div style="font-size:12px; font-weight:800; color:var(--text-main);">${num}. ${esc(title)}</div>
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span style="font-size:10.5px; font-weight:800; color:${item.color}; padding:1px 6px; border-radius:4px; background:${item.color}18;">${esc(item.badge)}</span>
                        ${linkHtml || ""}
                    </div>
                </div>
                <div style="font-size:15px; font-weight:800; font-family:monospace; color:${item.color};">${esc(item.headline)}</div>
                <div style="font-size:11px; color:var(--text-muted); line-height:1.45;">${esc(item.detail)}</div>
                <div style="font-size:10px; color:var(--text-muted); opacity:0.85;">${esc(subtitle)}</div>
            </div>
        `;

        // 情绪温度计 3 项（主多空比与全站 63% 红线严格同源，次级参考放副行）
        const longPctStr = Number.isFinite(ev.primaryLongPct) ? `${ev.primaryLongPct.toFixed(1)}%` : "--";
        const longColor = Number.isFinite(ev.primaryLongPct) ? (ev.primaryLongPct >= 63 ? "#ef4444" : "#10b981") : "var(--text-main)";
        const bnRefParts = [];
        if (Number.isFinite(deriv.retailLongPct)) bnRefParts.push(`币安散户 ${deriv.retailLongPct.toFixed(1)}%`);
        if (Number.isFinite(deriv.whaleLongPct)) bnRefParts.push(`大户 ${deriv.whaleLongPct.toFixed(1)}%`);
        const refLongLine = bnRefParts.length ? `参考：${bnRefParts.join(" / ")} · ` : "";
        const frStr = Number.isFinite(deriv.fundingPct) ? `${deriv.fundingPct >= 0 ? "+" : ""}${deriv.fundingPct.toFixed(4)}%` : "--";
        const frColor = Number.isFinite(deriv.fundingPct) ? (deriv.fundingPct < 0 ? "#f59e0b" : "#10b981") : "var(--text-main)";

        const fngVal = deriv.fngVal;
        const fngColor = Number.isFinite(fngVal) ? (fngVal <= 20 ? "#ef4444" : (fngVal <= 40 ? "#f59e0b" : "#10b981")) : "var(--text-main)";
        const fngDeltaStr = Number.isFinite(deriv.fngDelta) ? `较昨日 ${deriv.fngDelta >= 0 ? "+" : ""}${deriv.fngDelta}` : "Alternative.me 每日采样";
        const fngHint = Number.isFinite(fngVal)
            ? (fngVal <= 20 ? "极度恐慌区（左侧观察，但须等资金流+结构确认）" : (fngVal >= 75 ? "极度贪婪区（警惕派发）" : "中性情绪区间"))
            : "等待拉取";
        const fngCompareStr = (Number.isFinite(deriv.fngPrev1) || Number.isFinite(deriv.fngPrev7) || Number.isFinite(deriv.fngPrev30))
            ? `昨日 ${Number.isFinite(deriv.fngPrev1) ? deriv.fngPrev1 : "--"} · 上周 ${Number.isFinite(deriv.fngPrev7) ? deriv.fngPrev7 : "--"} · 上月 ${Number.isFinite(deriv.fngPrev30) ? deriv.fngPrev30 : "--"}`
            : "";
        let fngSparkHtml = "";
        if (Array.isArray(deriv.fngSeries30) && deriv.fngSeries30.length >= 4) {
            const arr = deriv.fngSeries30;
            const minV = Math.min(10, ...arr);
            const maxV = Math.max(40, ...arr);
            const span = Math.max(10, maxV - minV);
            const pts = arr.map((v, idx) => {
                const x = 3 + (idx / Math.max(1, arr.length - 1)) * 214;
                const y = 24 - ((v - minV) / span) * 20;
                return `${x.toFixed(1)},${y.toFixed(1)}`;
            }).join(" ");
            const lastPt = pts.split(" ").pop().split(",");
            fngSparkHtml = `
                <div style="margin-top:5px;">
                    <div style="display:flex; justify-content:space-between; font-size:9.5px; color:var(--text-muted); margin-bottom:2px;">
                        <span>近 30 天情绪走势</span>
                        <span>${esc(fngCompareStr)}</span>
                    </div>
                    <svg viewBox="0 0 220 28" style="width:100%; height:26px; display:block;">
                        <polyline points="${pts}" fill="none" stroke="${fngColor}" stroke-width="1.8" stroke-linejoin="round"/>
                        <circle cx="${lastPt[0]}" cy="${lastPt[1]}" r="2.6" fill="${fngColor}"/>
                    </svg>
                </div>
            `;
        }

        const volR = spot.volRatioPct;
        const volColor = Number.isFinite(volR) ? (volR <= 65 ? "#10b981" : (volR >= 130 ? "#f59e0b" : "var(--text-main)")) : "var(--text-main)";
        const volHint = Number.isFinite(volR)
            ? (volR <= 65 ? "地量萎缩（情绪接近彻底出清）" : (volR >= 130 ? "放量博弈（恐慌/情绪仍在宣泄）" : "常态换手区间"))
            : "等待计算";

        return `
            <div style="display:flex; flex-direction:column; gap:10px; padding:4px 2px;">
                <!-- BTC 方向掉头/拐点雷达 (4H 5维共振) -->
                <div id="etfBtcTurnRadarWrap"></div>
                <!-- 顶部总判定 & 统帅发令枪 -->
                <div style="background:${ev.verdictBg}; border:1px solid ${ev.verdictColor}55; border-radius:10px; padding:10px 14px; display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
                    <div style="display:flex; flex-direction:column; gap:3px;">
                        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                            <span style="font-size:18px; font-weight:900; font-family:monospace; color:${ev.verdictColor};">${ev.totalScore.toFixed(1).replace(/\.0$/, "")} / 4</span>
                            <span style="font-size:13.5px; font-weight:800; color:${ev.verdictColor};">${esc(ev.verdictTitle)}</span>
                        </div>
                        <div style="font-size:11px; color:var(--text-muted);">
                            四步核验：子弹装填（稳定币）→ 主动吃货（现货CVD+溢价）→ 筹码锁仓（ETF/提币）→ 衍生品共振（价+OI） · 更新 ${esc(updatedAt)}
                        </div>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        ${pill(ev.longOk, `Long% ${longPctStr} (红线<63%)`)}
                        ${pill(ev.flowOk, ev.flowOk ? "资金流止血" : "资金流未止血")}
                        ${pill(ev.structOk, ev.structText)}
                    </div>
                </div>

                <!-- 中部四把雷达网格 -->
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:10px;">
                    ${radarCard(
                        "①",
                        "子弹装填 · 稳定币供应净流",
                        "数据源：DefiLlama 全网美元稳定币（USDT/USDC 实时铸造增发）",
                        ev.d1,
                        extLink("cryptoquant.com", "/asset/btc/chart/exchange-flows/exchange-netflow-total", "CryptoQuant")
                    )}
                    ${radarCard(
                        "②",
                        "主动吃货 · 现货 CVD & Coinbase 溢价",
                        "数据源：BTC 现货 1H 主动买卖差 + Coinbase 现货价差",
                        ev.d2,
                        extLink("www.coinglass.com", "/pro/i/coinbase-bitcoin-premium-index", "CoinGlass")
                    )}
                    ${radarCard(
                        "③",
                        "筹码锁仓 · 机构 ETF 托管净流（代理）",
                        "注：美股周末休市自动冻结降噪；链上交易所热钱包净流出需点右上角核验",
                        ev.d3,
                        extLink("cryptoquant.com", "/asset/btc/chart/exchange-flows/exchange-netflow-total", "查交易所净流")
                    )}
                    ${radarCard(
                        "④",
                        "衍生品验证 · 12H 价格 + 币本位 OI 共振",
                        "数据源：BTC 永续币本位持仓量（可点主图「📊 OI持仓」看 K 线逐根对齐）",
                        ev.d4,
                        `<button type="button" class="btn-sm" onclick="if(typeof toggleOiHistSubchart==='function') toggleOiHistSubchart();" style="padding:1px 6px; font-size:10.5px; color:#38bdf8; border-color:rgba(56,189,248,0.4);">K线OI副图</button>`
                    )}
                </div>

                <!-- 底部真实情绪温度计 -->
                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:8px;">
                    <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:8px; padding:9px 11px;">
                        <div style="display:flex; justify-content:space-between; align-items:center; font-size:11px; color:var(--text-muted);">
                            <span>⚖️ 真金白银赔率 · ${esc(ev.primaryLongSource)}</span>
                            ${extLink("www.coinglass.com", "/LongShortRatio", "CoinGlass")}
                        </div>
                        <div style="display:flex; align-items:baseline; gap:10px; margin-top:4px; font-family:monospace;">
                            <span style="font-size:15px; font-weight:800; color:${longColor};">多头 ${esc(longPctStr)}</span>
                            <span style="font-size:12.5px; font-weight:700; color:${frColor};">费率 ${esc(frStr)}</span>
                        </div>
                        <div style="font-size:10.5px; color:var(--text-muted); margin-top:3px;">${esc(refLongLine)}唯一红线口径：&lt;63% 解锁滚仓</div>
                    </div>

                    <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:8px; padding:9px 11px;">
                        <div style="display:flex; justify-content:space-between; align-items:center; font-size:11px; color:var(--text-muted);">
                            <span>🌡️ 恐惧与贪婪指数 (0–100)</span>
                            ${extLink("alternative.me", "/crypto/fear-and-greed-index/", "Alternative")}
                        </div>
                        <div style="display:flex; align-items:baseline; gap:8px; margin-top:4px; font-family:monospace;">
                            <span style="font-size:16px; font-weight:900; color:${fngColor};">${Number.isFinite(fngVal) ? fngVal : "--"}</span>
                            <span style="font-size:11.5px; font-weight:700; color:${fngColor};">${esc(deriv.fngClass || "--")}</span>
                            <span style="font-size:10.5px; color:var(--text-muted);">(${esc(fngDeltaStr)})</span>
                        </div>
                        ${fngSparkHtml || (fngCompareStr ? `<div style="font-size:10px; color:var(--text-muted); margin-top:3px;">${esc(fngCompareStr)}</div>` : "")}
                        <div style="font-size:10.5px; color:var(--text-muted); margin-top:3px;">${esc(fngHint)}</div>
                    </div>

                    <div style="background:var(--bg-subtle); border:1px solid var(--border-color); border-radius:8px; padding:9px 11px;">
                        <div style="display:flex; justify-content:space-between; align-items:center; font-size:11px; color:var(--text-muted);">
                            <span>🔇 舆情脱水代理 · 现货量能地量度</span>
                            ${extLink("www.coinglass.com", "/pro/i/FearGreedIndex", "舆情外链")}
                        </div>
                        <div style="display:flex; align-items:baseline; gap:8px; margin-top:4px; font-family:monospace;">
                            <span style="font-size:15px; font-weight:800; color:${volColor};">${Number.isFinite(volR) ? `${volR.toFixed(0)}%` : "--"}</span>
                            <span style="font-size:11px; color:var(--text-muted);">vs 14日均额 (${fmtUsdCompact(spot.volTodayUsd)} / ${fmtUsdCompact(spot.volAvg14Usd)})</span>
                        </div>
                        <div style="font-size:10.5px; color:var(--text-muted); margin-top:3px;">${esc(volHint)} · Kaito/Santiment 需付费，此处用真实成交额萎缩度替代</div>
                    </div>
                </div>

                <!-- BTC 期权交割雷达（Deribit 实时） -->
                <div id="etfOptionsExpiryWrap"></div>
            </div>
        `;
    }

    window.getCapitalRadarSnapshot = function () {
        return capitalRadarCache;
    };

    window.refreshCapitalRadarTab = async function (force = false) {
        const wrap = document.getElementById("etfCapitalRadarWrap");
        if (!wrap) return;

        if (!force && capitalRadarCache && (Date.now() - capitalRadarTs) < CAPITAL_CACHE_TTL_MS) {
            wrap.innerHTML = renderCapitalRadarHtml(capitalRadarCache);
            if (typeof window.renderBtcTurnRadarCard === "function") {
                window.renderBtcTurnRadarCard("etfBtcTurnRadarWrap", false);
            }
            if (typeof window.renderOptionsExpirySection === "function") {
                window.renderOptionsExpirySection("etfOptionsExpiryWrap", false);
            }
            return;
        }

        if (!capitalRadarCache) {
            wrap.innerHTML = `<div class="etf-loading-msg">⏳ 正在同步四维真资金雷达（DefiLlama 稳定币 + BTC 现货 CVD + Coinbase 溢价 + 币本位 OI + 情绪温度计）...</div>`;
        }

        const [stable, spot] = await Promise.all([
            fetchStablecoinSupply(),
            fetchSpotCvdAndVolume()
        ]);
        const deriv = await fetchDerivativesAndCoinbase(spot?.spotPrice || null);

        capitalRadarCache = { stable, spot, deriv, ts: Date.now() };
        capitalRadarTs = Date.now();
        wrap.innerHTML = renderCapitalRadarHtml(capitalRadarCache);
        if (typeof window.renderBtcTurnRadarCard === "function") {
            window.renderBtcTurnRadarCard("etfBtcTurnRadarWrap", force);
        }
        if (typeof window.renderOptionsExpirySection === "function") {
            window.renderOptionsExpirySection("etfOptionsExpiryWrap", force);
        }
    };
})();
