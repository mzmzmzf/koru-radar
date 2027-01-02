(function () {
    'use strict';

    const ASSETS = ['BTC', 'ETH', 'SOL'];
    const CACHE_TTL_MS = 90 * 1000;
    const AUTO_REFRESH_MS = 180 * 1000;

    const VENUE_META = [
        { id: 'binance', name: 'Binance', color: '#f0b90b', contract: (s) => `${s}USDT` },
        { id: 'okx', name: 'OKX', color: '#38bdf8', contract: (s) => `${s}-USDT-SWAP` },
        { id: 'bybit', name: 'Bybit', color: '#fb923c', contract: (s) => `${s}USDT` },
        { id: 'hyperliquid', name: 'Hyperliquid', color: '#34d399', contract: (s) => `${s}-USDC` },
        { id: 'bitget', name: 'Bitget', color: '#22d3ee', contract: (s) => `${s}USDT` },
        { id: 'gate', name: 'Gate', color: '#a78bfa', contract: (s) => `${s}_USDT` }
    ];

    const GATE_QUANTO_FALLBACK = { BTC: 0.0001, ETH: 0.01, SOL: 1 };

    const state = {
        activeAsset: 'BTC',
        perpCache: {},
        breadthCache: null,
        loadingPerp: false,
        loadingBreadth: false,
        timerId: null
    };

    function buildUrl(host, path) {
        return 'https://' + host + path;
    }

    async function fetchJsonDirect(url, options) {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timeoutMs = (options && options.timeoutMs) || 8500;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
        try {
            const init = Object.assign({ method: 'GET' }, options || {});
            delete init.timeoutMs;
            if (ctrl) init.signal = ctrl.signal;
            const res = await fetch(url, init);
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return await res.json();
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    async function fetchGetJson(url, timeoutMs, allowCorsFallback) {
        const ms = timeoutMs || 8500;
        if (typeof window.smartFetchJson === 'function') {
            try {
                const res = await window.smartFetchJson(url, { timeoutMs: ms });
                if (res && res.data !== undefined && res.data !== null) return res.data;
            } catch (_) {
                // fallback to direct fetch
            }
        }
        try {
            return await fetchJsonDirect(url, { method: 'GET', timeoutMs: ms });
        } catch (err) {
            if (allowCorsFallback) {
                const proxyUrl = 'https://corsproxy.io/?url=' + encodeURIComponent(url);
                return await fetchJsonDirect(proxyUrl, { method: 'GET', timeoutMs: ms });
            }
            throw err;
        }
    }

    async function fetchPostJson(url, payload, timeoutMs) {
        return await fetchJsonDirect(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            timeoutMs: timeoutMs || 8500
        });
    }

    function toNum(v) {
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    }

    function fmtUsdCompact(v) {
        if (!Number.isFinite(v) || v <= 0) return '—';
        if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
        if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
        if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
        return '$' + v.toFixed(0);
    }

    function fmtRatePct(rate) {
        if (!Number.isFinite(rate)) return '—';
        const pct = rate * 100;
        const sign = pct > 0 ? '+' : '';
        return sign + pct.toFixed(4) + '%';
    }

    function fmtTime(ts) {
        if (!ts) return '—';
        const d = new Date(ts);
        const pad = (n) => String(n).padStart(2, '0');
        return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    async function fetchBinance(sym) {
        const pair = sym + 'USDT';
        const [prem, oi, ticker] = await Promise.all([
            fetchGetJson(buildUrl('fapi.binance.com', `/fapi/v1/premiumIndex?symbol=${pair}`)),
            fetchGetJson(buildUrl('fapi.binance.com', `/fapi/v1/openInterest?symbol=${pair}`)),
            fetchGetJson(buildUrl('fapi.binance.com', `/fapi/v1/ticker/24hr?symbol=${pair}`))
        ]);
        const funding8h = toNum(prem && prem.lastFundingRate);
        const markPx = toNum(prem && prem.markPrice) || toNum(ticker && ticker.lastPrice);
        const oiQty = toNum(oi && oi.openInterest);
        const oiUsd = oiQty !== null && markPx !== null ? oiQty * markPx : null;
        const vol24hUsd = toNum(ticker && ticker.quoteVolume);
        if (funding8h === null && oiUsd === null && vol24hUsd === null) throw new Error('empty');
        return {
            id: 'binance',
            funding8h,
            rawFunding: funding8h,
            intervalTag: '8h',
            oiUsd,
            vol24hUsd,
            markPx,
            ok: true
        };
    }

    async function fetchOkx(sym) {
        const instId = `${sym}-USDT-SWAP`;
        const [frRes, oiRes, tkRes] = await Promise.all([
            fetchGetJson(buildUrl('www.okx.com', `/api/v5/public/funding-rate?instId=${instId}`)),
            fetchGetJson(buildUrl('www.okx.com', `/api/v5/public/open-interest?instType=SWAP&instId=${instId}`)),
            fetchGetJson(buildUrl('www.okx.com', `/api/v5/market/ticker?instId=${instId}`))
        ]);
        const frRow = frRes && Array.isArray(frRes.data) ? frRes.data[0] : null;
        const oiRow = oiRes && Array.isArray(oiRes.data) ? oiRes.data[0] : null;
        const tkRow = tkRes && Array.isArray(tkRes.data) ? tkRes.data[0] : null;
        const funding8h = toNum(frRow && frRow.fundingRate);
        const lastPx = toNum(tkRow && tkRow.last);
        const oiUsd = toNum(oiRow && oiRow.oiUsd) ?? (toNum(oiRow && oiRow.oiCcy) !== null && lastPx !== null ? toNum(oiRow.oiCcy) * lastPx : null);
        const volCcy = toNum(tkRow && tkRow.volCcy24h);
        const vol24hUsd = volCcy !== null && lastPx !== null ? volCcy * lastPx : null;
        if (funding8h === null && oiUsd === null && vol24hUsd === null) throw new Error('empty');
        return {
            id: 'okx',
            funding8h,
            rawFunding: funding8h,
            intervalTag: '8h',
            oiUsd,
            vol24hUsd,
            markPx: lastPx,
            ok: true
        };
    }

    async function fetchBybit(sym) {
        const res = await fetchGetJson(buildUrl('api.bybit.com', `/v5/market/tickers?category=linear&symbol=${sym}USDT`), 8500, true);
        const row = res && res.result && Array.isArray(res.result.list) ? res.result.list[0] : null;
        if (!row) throw new Error('empty');
        const funding8h = toNum(row.fundingRate);
        const markPx = toNum(row.markPrice) || toNum(row.lastPrice);
        const oiUsd = toNum(row.openInterestValue) ?? (toNum(row.openInterest) !== null && markPx !== null ? toNum(row.openInterest) * markPx : null);
        const vol24hUsd = toNum(row.turnover24h);
        if (funding8h === null && oiUsd === null && vol24hUsd === null) throw new Error('empty');
        return {
            id: 'bybit',
            funding8h,
            rawFunding: funding8h,
            intervalTag: '8h',
            oiUsd,
            vol24hUsd,
            markPx,
            ok: true
        };
    }

    async function fetchHyperliquid(sym) {
        const res = await fetchPostJson(buildUrl('api.hyperliquid.xyz', '/info'), { type: 'metaAndAssetCtxs' });
        if (!Array.isArray(res) || res.length < 2) throw new Error('bad payload');
        const universe = res[0] && Array.isArray(res[0].universe) ? res[0].universe : [];
        const ctxs = Array.isArray(res[1]) ? res[1] : [];
        const idx = universe.findIndex((u) => u && String(u.name || '').toUpperCase() === sym);
        if (idx < 0 || !ctxs[idx]) throw new Error('symbol not found');
        const ctx = ctxs[idx];
        const raw1h = toNum(ctx.funding);
        const funding8h = raw1h !== null ? raw1h * 8 : null;
        const markPx = toNum(ctx.markPx) || toNum(ctx.midPx);
        const oiQty = toNum(ctx.openInterest);
        const oiUsd = oiQty !== null && markPx !== null ? oiQty * markPx : null;
        const vol24hUsd = toNum(ctx.dayNtlVlm);
        return {
            id: 'hyperliquid',
            funding8h,
            rawFunding: raw1h,
            intervalTag: '1h→8h',
            oiUsd,
            vol24hUsd,
            markPx,
            ok: true
        };
    }

    async function fetchBitget(sym) {
        const res = await fetchGetJson(buildUrl('api.bitget.com', `/api/v2/mix/market/ticker?symbol=${sym}USDT&productType=USDT-FUTURES`), 8500, true);
        const row = res && Array.isArray(res.data) ? res.data[0] : (res && res.data && !Array.isArray(res.data) ? res.data : null);
        if (!row) throw new Error('empty');
        const funding8h = toNum(row.fundingRate);
        const lastPx = toNum(row.lastPr) || toNum(row.markPrice);
        const holdingAmt = toNum(row.holdingAmount) ?? toNum(row.openInterest);
        const oiUsd = holdingAmt !== null && lastPx !== null ? holdingAmt * lastPx : null;
        const vol24hUsd = toNum(row.usdtVolume) ?? toNum(row.quoteVolume);
        if (funding8h === null && oiUsd === null && vol24hUsd === null) throw new Error('empty');
        return {
            id: 'bitget',
            funding8h,
            rawFunding: funding8h,
            intervalTag: '8h',
            oiUsd,
            vol24hUsd,
            markPx: lastPx,
            ok: true
        };
    }

    async function fetchGate(sym) {
        const contract = `${sym}_USDT`;
        const [tkRes, ctRes] = await Promise.allSettled([
            fetchGetJson(buildUrl('api.gateio.ws', `/api/v4/futures/usdt/tickers?contract=${contract}`), 8500, true),
            fetchGetJson(buildUrl('api.gateio.ws', `/api/v4/futures/usdt/contracts/${contract}`), 8500, true)
        ]);
        const tkArr = tkRes.status === 'fulfilled' ? tkRes.value : null;
        const tk = Array.isArray(tkArr) ? tkArr[0] : tkArr;
        const ct = ctRes.status === 'fulfilled' ? ctRes.value : null;
        if (!tk && !ct) throw new Error('empty');

        const funding8h = toNum(tk && tk.funding_rate) ?? toNum(ct && ct.funding_rate);
        const markPx = toNum(tk && tk.mark_price) ?? toNum(tk && tk.last) ?? toNum(ct && ct.mark_price);
        const posSize = toNum(ct && ct.position_size) ?? toNum(tk && tk.total_size);
        const quanto = toNum(ct && ct.quanto_multiplier) ?? (GATE_QUANTO_FALLBACK[sym] || 1);
        const oiUsd = posSize !== null && markPx !== null ? posSize * quanto * markPx : null;
        const vol24hUsd = toNum(tk && tk.volume_24h_settle) ?? toNum(tk && tk.volume_24h_quote);
        if (funding8h === null && oiUsd === null && vol24hUsd === null) throw new Error('empty');
        return {
            id: 'gate',
            funding8h,
            rawFunding: funding8h,
            intervalTag: '8h',
            oiUsd,
            vol24hUsd,
            markPx,
            ok: true
        };
    }

    async function fetchAllPerps(sym) {
        const jobs = [
            { id: 'binance', fn: () => fetchBinance(sym) },
            { id: 'okx', fn: () => fetchOkx(sym) },
            { id: 'bybit', fn: () => fetchBybit(sym) },
            { id: 'hyperliquid', fn: () => fetchHyperliquid(sym) },
            { id: 'bitget', fn: () => fetchBitget(sym) },
            { id: 'gate', fn: () => fetchGate(sym) }
        ];
        const settled = await Promise.allSettled(jobs.map((j) => j.fn()));
        const byId = {};
        settled.forEach((res, idx) => {
            const id = jobs[idx].id;
            if (res.status === 'fulfilled' && res.value) {
                byId[id] = res.value;
            } else {
                byId[id] = {
                    id,
                    funding8h: null,
                    rawFunding: null,
                    intervalTag: id === 'hyperliquid' ? '1h→8h' : '8h',
                    oiUsd: null,
                    vol24hUsd: null,
                    markPx: null,
                    ok: false
                };
            }
        });
        return {
            asset: sym,
            updatedAt: Date.now(),
            venues: VENUE_META.map((m) => Object.assign({}, m, byId[m.id]))
        };
    }

    async function fetchTop100Breadth() {
        // Primary: CoinLore Top 100
        try {
            const res = await fetchGetJson(buildUrl('api.coinlore.net', '/api/tickers/?start=0&limit=100'), 9000, true);
            const rows = res && Array.isArray(res.data) ? res.data : [];
            if (rows.length >= 50) {
                let up = 0, down = 0, flat = 0;
                rows.slice(0, 100).forEach((r) => {
                    const p = toNum(r && r.percent_change_24h);
                    if (p === null) { flat++; return; }
                    if (p > 0.05) up++;
                    else if (p < -0.05) down++;
                    else flat++;
                });
                return { up, down, flat, total: up + down + flat, source: 'CoinLore', updatedAt: Date.now(), ok: true };
            }
        } catch (_) {
            // fallback to CoinGecko
        }
        try {
            const rows = await fetchGetJson(
                buildUrl('api.coingecko.com', '/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1&sparkline=false'),
                9000
            );
            if (Array.isArray(rows) && rows.length >= 50) {
                let up = 0, down = 0, flat = 0;
                rows.slice(0, 100).forEach((r) => {
                    const p = toNum(r && r.price_change_percentage_24h);
                    if (p === null) { flat++; return; }
                    if (p > 0.05) up++;
                    else if (p < -0.05) down++;
                    else flat++;
                });
                return { up, down, flat, total: up + down + flat, source: 'CoinGecko', updatedAt: Date.now(), ok: true };
            }
        } catch (_) {
            // both failed
        }
        return { up: 0, down: 0, flat: 0, total: 0, source: '—', updatedAt: Date.now(), ok: false };
    }

    function diagnoseResonance(venues) {
        const validFunding = venues.filter((v) => v.ok && Number.isFinite(v.funding8h));
        const syncedCount = venues.filter((v) => v.ok).length;
        const totalOi = venues.reduce((acc, v) => acc + (Number.isFinite(v.oiUsd) ? v.oiUsd : 0), 0);
        const totalVol = venues.reduce((acc, v) => acc + (Number.isFinite(v.vol24hUsd) ? v.vol24hUsd : 0), 0);

        let oiWeighted8h = null;
        const oiAndRate = validFunding.filter((v) => Number.isFinite(v.oiUsd) && v.oiUsd > 0);
        if (oiAndRate.length > 0) {
            const sumOi = oiAndRate.reduce((a, v) => a + v.oiUsd, 0);
            oiWeighted8h = oiAndRate.reduce((a, v) => a + v.funding8h * v.oiUsd, 0) / sumOi;
        } else if (validFunding.length > 0) {
            oiWeighted8h = validFunding.reduce((a, v) => a + v.funding8h, 0) / validFunding.length;
        }

        if (validFunding.length === 0) {
            return {
                syncedCount,
                totalOi,
                totalVol,
                oiWeighted8h,
                badge: '同步中',
                tone: 'var(--text-muted)',
                bg: 'rgba(148,163,184,0.10)',
                border: 'rgba(148,163,184,0.28)',
                text: '正在拉取 6 所永续合约费率与持仓数据...'
            };
        }

        const negCount = validFunding.filter((v) => v.funding8h < -0.000005).length;
        const posCount = validFunding.filter((v) => v.funding8h > 0.000005).length;
        const hl = validFunding.find((v) => v.id === 'hyperliquid');
        const cexList = validFunding.filter((v) => v.id !== 'hyperliquid');
        const cexAvg = cexList.length > 0 ? cexList.reduce((a, v) => a + v.funding8h, 0) / cexList.length : null;

        const hlDiverged = hl && cexAvg !== null && (
            (hl.funding8h > 0.00005 && cexAvg < -0.00003) ||
            (hl.funding8h < -0.00005 && cexAvg > 0.00003) ||
            Math.abs(hl.funding8h - cexAvg) >= 0.00018
        );

        if (hlDiverged) {
            const hlDir = hl.funding8h > cexAvg ? '链上偏多 / CEX 偏空' : '链上偏空 / CEX 偏多';
            return {
                syncedCount,
                totalOi,
                totalVol,
                oiWeighted8h,
                badge: '⚡ 链上 vs CEX 劈叉',
                tone: '#f59e0b',
                bg: 'rgba(245,158,11,0.12)',
                border: 'rgba(245,158,11,0.38)',
                text: `Hyperliquid (${fmtRatePct(hl.funding8h)}) 与 CEX 均值 (${fmtRatePct(cexAvg)}) 出现分歧（${hlDir}），聪明钱与散户方向不一致，严控追单。`
            };
        }

        if (negCount >= Math.ceil(validFunding.length * 0.6) && oiWeighted8h !== null && oiWeighted8h <= -0.00001) {
            return {
                syncedCount,
                totalOi,
                totalVol,
                oiWeighted8h,
                badge: '🟢 全网偏空负费率共振',
                tone: '#22c55e',
                bg: 'rgba(34,197,94,0.12)',
                border: 'rgba(34,197,94,0.36)',
                text: `${negCount}/${validFunding.length} 所呈负费率（OI 加权 ${fmtRatePct(oiWeighted8h)}），空头拥挤付费，底部易触发轧空反弹，切忌在支撑位追空。`
            };
        }

        if (negCount >= Math.ceil(validFunding.length * 0.6) && oiWeighted8h !== null && oiWeighted8h < 0) {
            return {
                syncedCount,
                totalOi,
                totalVol,
                oiWeighted8h,
                badge: '🟢 偏空负费率占优',
                tone: '#34d399',
                bg: 'rgba(52,211,153,0.11)',
                border: 'rgba(52,211,153,0.34)',
                text: `${negCount}/${validFunding.length} 所转负（OI 加权 ${fmtRatePct(oiWeighted8h)}），空头情绪占优但尚未极端，支撑位谨慎追空、结合现货 CVD 观察。`
            };
        }

        if (posCount >= Math.ceil(validFunding.length * 0.6) && oiWeighted8h !== null && oiWeighted8h >= 0.00015) {
            return {
                syncedCount,
                totalOi,
                totalVol,
                oiWeighted8h,
                badge: '🔴 全网偏多高费率过热',
                tone: '#ef4444',
                bg: 'rgba(239,68,68,0.12)',
                border: 'rgba(239,68,68,0.38)',
                text: `${posCount}/${validFunding.length} 所正费率偏高（OI 加权 ${fmtRatePct(oiWeighted8h)}），多头拥挤付费，警惕高位插针扫杠杆。`
            };
        }

        if (posCount >= Math.ceil(validFunding.length * 0.6) && oiWeighted8h !== null && oiWeighted8h > 0.00001) {
            return {
                syncedCount,
                totalOi,
                totalVol,
                oiWeighted8h,
                badge: '🔵 温和偏多共振',
                tone: '#38bdf8',
                bg: 'rgba(56,189,248,0.11)',
                border: 'rgba(56,189,248,0.34)',
                text: `${posCount}/${validFunding.length} 所温和正费率（OI 加权 ${fmtRatePct(oiWeighted8h)}），杠杆结构未过热，可按关键位顺势观察。`
            };
        }

        return {
            syncedCount,
            totalOi,
            totalVol,
            oiWeighted8h,
            badge: '🟡 多空费率中性分歧',
            tone: '#eab308',
            bg: 'rgba(234,179,8,0.10)',
            border: 'rgba(234,179,8,0.32)',
            text: `多空分布均衡（正 ${posCount} / 负 ${negCount}，OI 加权 ${fmtRatePct(oiWeighted8h)}），各所仓位拉锯，优先以主图厚墙与现货 CVD 为准。`
        };
    }

    function getBreadthRegime(b) {
        if (!b || !b.ok || !b.total) {
            return { label: '加载中', color: 'var(--text-muted)' };
        }
        const downPct = (b.down / b.total) * 100;
        const upPct = (b.up / b.total) * 100;
        if (downPct >= 75) return { label: '🔴 普跌恐慌', color: '#ef4444' };
        if (downPct >= 60) return { label: '🟠 偏空承压', color: '#f97316' };
        if (upPct >= 75) return { label: '🟢 普涨修复', color: '#22c55e' };
        if (upPct >= 60) return { label: '🟢 偏多扩散', color: '#34d399' };
        return { label: '🟡 局部轮动', color: '#eab308' };
    }

    function renderBreadthHtml(b) {
        const regime = getBreadthRegime(b);
        if (!b || !b.ok || !b.total) {
            return `
                <div style="background:rgba(15,23,42,0.55); border:1px solid rgba(148,163,184,0.18); border-radius:10px; padding:10px 12px; margin-bottom:12px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:12px;">
                        <span style="font-weight:700; color:#e2e8f0;">📊 涨跌分布 · TOP 100</span>
                        <span style="color:var(--text-muted);">${state.loadingBreadth ? '正在拉取 TOP 100 广度...' : '暂未获取到 TOP 100 数据'}</span>
                    </div>
                </div>
            `;
        }
        const upW = Math.max(0, (b.up / b.total) * 100);
        const flatW = Math.max(0, (b.flat / b.total) * 100);
        const downW = Math.max(0, 100 - upW - flatW);
        return `
            <div style="background:rgba(15,23,42,0.55); border:1px solid rgba(148,163,184,0.18); border-radius:10px; padding:10px 12px; margin-bottom:12px;">
                <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin-bottom:7px; font-size:12px;">
                    <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                        <span style="font-weight:700; color:#e2e8f0;">📊 涨跌分布 · TOP 100</span>
                        <span style="font-family:var(--font-mono, monospace); font-size:12px;">
                            <span style="color:#22c55e; font-weight:700;">↑ ${b.up}</span>
                            <span style="color:var(--text-muted); margin:0 5px;">·</span>
                            <span style="color:#ef4444; font-weight:700;">↓ ${b.down}</span>
                            <span style="color:var(--text-muted); margin:0 5px;">·</span>
                            <span style="color:#94a3b8;">= ${b.flat}</span>
                        </span>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px;">
                        <span style="font-weight:700; color:${regime.color};">${regime.label}</span>
                        <span style="font-size:11px; color:var(--text-muted);">${b.source} · 24H</span>
                    </div>
                </div>
                <div style="height:8px; border-radius:999px; overflow:hidden; display:flex; background:rgba(148,163,184,0.16);">
                    <div style="width:${upW.toFixed(1)}%; background:linear-gradient(90deg,#16a34a,#22c55e);" title="上涨 ${b.up}"></div>
                    <div style="width:${flatW.toFixed(1)}%; background:#64748b;" title="平盘 ${b.flat}"></div>
                    <div style="width:${downW.toFixed(1)}%; background:linear-gradient(90deg,#f87171,#dc2626);" title="下跌 ${b.down}"></div>
                </div>
            </div>
        `;
    }

    function renderCard() {
        const host = document.getElementById('perpResonanceCard');
        if (!host) return;

        const sym = state.activeAsset;
        const data = state.perpCache[sym];
        const venues = data ? data.venues : VENUE_META.map((m) => Object.assign({}, m, {
            funding8h: null, rawFunding: null, intervalTag: m.id === 'hyperliquid' ? '1h→8h' : '8h',
            oiUsd: null, vol24hUsd: null, ok: false
        }));
        const diag = diagnoseResonance(venues);

        const assetBtns = ASSETS.map((a) => {
            const active = a === sym;
            const style = active
                ? 'background:rgba(34,211,238,0.18); border:1px solid var(--neon-cyan); color:var(--neon-cyan); font-weight:700;'
                : 'background:rgba(15,23,42,0.5); border:1px solid rgba(148,163,184,0.22); color:var(--text-muted);';
            return `<button type="button" class="btn-sm" onclick="window.setPerpResonanceAsset && window.setPerpResonanceAsset('${a}')" style="${style} padding:3px 10px; font-size:12px;">${a}</button>`;
        }).join('');

        const fundingRows = venues.map((v) => {
            const rateColor = !v.ok || !Number.isFinite(v.funding8h)
                ? 'var(--text-muted)'
                : (v.funding8h > 0.000005 ? '#22c55e' : (v.funding8h < -0.000005 ? '#ef4444' : '#cbd5e1'));
            const subTag = v.id === 'hyperliquid' && Number.isFinite(v.rawFunding)
                ? `<span style="font-size:10px; color:#34d399; background:rgba(52,211,153,0.12); border:1px solid rgba(52,211,153,0.3); border-radius:4px; padding:1px 4px; margin-left:5px;">1h→8h</span><div style="font-size:10px; color:var(--text-muted); margin-top:2px;">原始 1h: ${fmtRatePct(v.rawFunding)}</div>`
                : `<span style="font-size:10px; color:var(--text-muted); margin-left:5px;">8h</span>`;
            const statusText = v.ok ? '' : '<span style="font-size:10px; color:#94a3b8; margin-left:4px;">离线</span>';
            return `
                <div style="display:flex; justify-content:space-between; align-items:flex-start; padding:7px 0; border-bottom:1px solid rgba(148,163,184,0.10);">
                    <div>
                        <span style="display:inline-block; width:7px; height:7px; border-radius:50%; background:${v.color}; margin-right:6px;"></span>
                        <span style="font-size:12px; font-weight:600; color:#e2e8f0;">${v.name}</span>${subTag}${statusText}
                    </div>
                    <div style="font-family:var(--font-mono, monospace); font-size:12px; font-weight:700; color:${rateColor};">
                        ${v.ok ? fmtRatePct(v.funding8h) : '—'}
                    </div>
                </div>
            `;
        }).join('');

        const oiRows = venues.map((v) => {
            const share = diag.totalOi > 0 && Number.isFinite(v.oiUsd) ? (v.oiUsd / diag.totalOi) * 100 : 0;
            return `
                <div style="padding:7px 0; border-bottom:1px solid rgba(148,163,184,0.10);">
                    <div style="display:flex; justify-content:space-between; align-items:center; font-size:12px; margin-bottom:4px;">
                        <span style="color:#e2e8f0; font-weight:600;">${v.name} <span style="color:var(--text-muted); font-weight:400; font-size:11px;">${v.ok ? fmtUsdCompact(v.oiUsd) : '—'}</span></span>
                        <span style="font-family:var(--font-mono, monospace); font-size:11px; color:#cbd5e1;">${share > 0 ? share.toFixed(1) + '%' : '—'}</span>
                    </div>
                    <div style="height:5px; border-radius:999px; background:rgba(148,163,184,0.14); overflow:hidden;">
                        <div style="width:${Math.min(100, share).toFixed(1)}%; height:100%; background:${v.color}; border-radius:999px;"></div>
                    </div>
                </div>
            `;
        }).join('');

        const volRows = venues.map((v) => {
            const share = diag.totalVol > 0 && Number.isFinite(v.vol24hUsd) ? (v.vol24hUsd / diag.totalVol) * 100 : 0;
            return `
                <div style="padding:7px 0; border-bottom:1px solid rgba(148,163,184,0.10);">
                    <div style="display:flex; justify-content:space-between; align-items:center; font-size:12px; margin-bottom:4px;">
                        <span style="color:#e2e8f0; font-weight:600;">${v.name} <span style="color:var(--text-muted); font-weight:400; font-size:11px;">${v.ok ? fmtUsdCompact(v.vol24hUsd) : '—'}</span></span>
                        <span style="font-family:var(--font-mono, monospace); font-size:11px; color:#cbd5e1;">${share > 0 ? share.toFixed(1) + '%' : '—'}</span>
                    </div>
                    <div style="height:5px; border-radius:999px; background:rgba(148,163,184,0.14); overflow:hidden;">
                        <div style="width:${Math.min(100, share).toFixed(1)}%; height:100%; background:${v.color}; border-radius:999px;"></div>
                    </div>
                </div>
            `;
        }).join('');

        const syncLabel = state.loadingPerp
            ? '同步中...'
            : `${diag.syncedCount}/6 所已同步 · ${fmtTime(data && data.updatedAt)}`;

        host.innerHTML = `
            <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:10px; margin-bottom:12px;">
                <div>
                    <h3 style="margin:0; font-size:15px; color:#f8fafc;">🌐 6 所永续费率 / OI 共振矩阵 &amp; TOP 100 广度</h3>
                    <div style="font-size:11px; color:var(--text-muted); margin-top:3px;">
                        Binance · OKX · Bybit · Hyperliquid(1h→8h) · Bitget · Gate ｜ ${syncLabel}
                    </div>
                </div>
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                    ${assetBtns}
                    <button type="button" class="btn-sm" onclick="window.refreshPerpResonanceMatrix && window.refreshPerpResonanceMatrix(true)" style="border-color:rgba(148,163,184,0.35); color:#e2e8f0; padding:3px 9px; font-size:12px;">🔄 刷新矩阵</button>
                </div>
            </div>

            ${renderBreadthHtml(state.breadthCache)}

            <div style="background:${diag.bg}; border:1px solid ${diag.border}; border-radius:10px; padding:10px 12px; margin-bottom:12px; display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:10px;">
                <div style="flex:1 1 320px;">
                    <span style="display:inline-block; font-size:11px; font-weight:700; color:${diag.tone}; margin-right:8px;">${diag.badge}</span>
                    <span style="font-size:12px; color:#e2e8f0; line-height:1.5;">${diag.text}</span>
                </div>
                <div style="display:flex; gap:12px; flex-wrap:wrap; font-family:var(--font-mono, monospace); font-size:12px;">
                    <div><span style="color:var(--text-muted); font-size:11px;">6所总OI </span><strong style="color:#f59e0b;">${fmtUsdCompact(diag.totalOi)}</strong></div>
                    <div><span style="color:var(--text-muted); font-size:11px;">24h成交 </span><strong style="color:#38bdf8;">${fmtUsdCompact(diag.totalVol)}</strong></div>
                    <div><span style="color:var(--text-muted); font-size:11px;">OI加权8h </span><strong style="color:${diag.tone};">${fmtRatePct(diag.oiWeighted8h)}</strong></div>
                </div>
            </div>

            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:12px;">
                <div style="background:rgba(15,23,42,0.48); border:1px solid rgba(148,163,184,0.16); border-radius:10px; padding:10px 12px;">
                    <div style="font-size:12px; font-weight:700; color:#cbd5e1; margin-bottom:6px;">交易所资金费率 · 统一 8h (${sym})</div>
                    ${fundingRows}
                </div>
                <div style="background:rgba(15,23,42,0.48); border:1px solid rgba(148,163,184,0.16); border-radius:10px; padding:10px 12px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; font-size:12px; font-weight:700; color:#cbd5e1; margin-bottom:6px;">
                        <span>持仓总额 &amp; 占比 (OI)</span>
                        <span style="color:#f59e0b; font-family:var(--font-mono, monospace);">${fmtUsdCompact(diag.totalOi)}</span>
                    </div>
                    ${oiRows}
                </div>
                <div style="background:rgba(15,23,42,0.48); border:1px solid rgba(148,163,184,0.16); border-radius:10px; padding:10px 12px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; font-size:12px; font-weight:700; color:#cbd5e1; margin-bottom:6px;">
                        <span>24h 永续成交额 &amp; 占比</span>
                        <span style="color:#38bdf8; font-family:var(--font-mono, monospace);">${fmtUsdCompact(diag.totalVol)}</span>
                    </div>
                    ${volRows}
                </div>
            </div>
        `;
    }

    async function refreshPerpResonanceMatrix(force) {
        const sym = state.activeAsset;
        const now = Date.now();
        const cachedPerp = state.perpCache[sym];
        const needPerp = force || !cachedPerp || (now - cachedPerp.updatedAt > CACHE_TTL_MS);
        const needBreadth = force || !state.breadthCache || !state.breadthCache.ok || (now - state.breadthCache.updatedAt > CACHE_TTL_MS);

        if (!needPerp && !needBreadth) {
            renderCard();
            return;
        }

        if (needPerp) state.loadingPerp = true;
        if (needBreadth) state.loadingBreadth = true;
        renderCard();

        const tasks = [];
        if (needPerp) {
            tasks.push(
                fetchAllPerps(sym).then((res) => {
                    state.perpCache[sym] = res;
                }).catch(() => {}).finally(() => {
                    state.loadingPerp = false;
                })
            );
        }
        if (needBreadth) {
            tasks.push(
                fetchTop100Breadth().then((res) => {
                    if (res.ok || !state.breadthCache) state.breadthCache = res;
                }).catch(() => {}).finally(() => {
                    state.loadingBreadth = false;
                })
            );
        }

        await Promise.all(tasks);
        renderCard();
    }

    function setPerpResonanceAsset(sym) {
        const next = String(sym || 'BTC').toUpperCase();
        if (!ASSETS.includes(next)) return;
        state.activeAsset = next;
        renderCard();
        refreshPerpResonanceMatrix(false);
    }

    function initPerpResonance() {
        const host = document.getElementById('perpResonanceCard');
        if (!host) return;
        renderCard();
        refreshPerpResonanceMatrix(false);
        if (!state.timerId) {
            state.timerId = setInterval(() => {
                if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
                refreshPerpResonanceMatrix(false);
            }, AUTO_REFRESH_MS);
        }
    }

    window.refreshPerpResonanceMatrix = refreshPerpResonanceMatrix;
    window.setPerpResonanceAsset = setPerpResonanceAsset;

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initPerpResonance);
        } else {
            initPerpResonance();
        }
    }
})();
