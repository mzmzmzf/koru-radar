/* ============================================================================
   多周期共振扫描矩阵 (MTF Dashboard · v154)
   - 横轴：5m / 15m / 1h / 4h / 1d 五周期同步扫描
   - 纵轴：三均线趋势 / 威科夫阶段 / RSI(14) / CVD资金动量 / 综合共振评分
   - 点击任意周期列头或单元格，一键切换主图周期
   ============================================================================ */
(function () {
    const MTF_LIST = [
        { tf: "5", label: "5m", bn: "5m", okx: "5m" },
        { tf: "15", label: "15m", bn: "15m", okx: "15m" },
        { tf: "60", label: "1h", bn: "1h", okx: "1H" },
        { tf: "240", label: "4h", bn: "4h", okx: "4H" },
        { tf: "D", label: "1d", bn: "1d", okx: "1D" }
    ];

    const CACHE_TTL_MS = 45000;
    const cacheMap = new Map();
    let isOpen = false;
    let isLoading = false;

    function calcEma(arr, period) {
        if (!arr.length) return [];
        const k = 2 / (period + 1);
        const out = [arr[0]];
        for (let i = 1; i < arr.length; i++) {
            out.push(arr[i] * k + out[i - 1] * (1 - k));
        }
        return out;
    }

    function calcSma(arr, period) {
        const out = [];
        let sum = 0;
        for (let i = 0; i < arr.length; i++) {
            sum += arr[i];
            if (i >= period) sum -= arr[i - period];
            out.push(i >= period - 1 ? sum / period : sum / (i + 1));
        }
        return out;
    }

    function calcRsi(closes, period = 14) {
        if (closes.length <= period) return null;
        let gains = 0, losses = 0;
        for (let i = 1; i <= period; i++) {
            const d = closes[i] - closes[i - 1];
            if (d >= 0) gains += d;
            else losses -= d;
        }
        let avgGain = gains / period;
        let avgLoss = losses / period;
        for (let i = period + 1; i < closes.length; i++) {
            const d = closes[i] - closes[i - 1];
            avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
            avgLoss = (avgLoss * (period - 1) + (d < 0 ? -d : 0)) / period;
        }
        if (avgLoss === 0) return 100;
        const rs = avgGain / avgLoss;
        return 100 - 100 / (1 + rs);
    }

    function resolveCryptoFetchMeta(symObj) {
        if (!symObj) return null;
        if (symObj.market === "US") return null;
        const raw = String(symObj.okxInstId || symObj.binanceSym || symObj.label || "").toUpperCase();
        const binanceSym = symObj.binanceSym
            ? String(symObj.binanceSym).toUpperCase()
            : raw.replace(/-SWAP$/i, "").replace(/[^A-Z0-9]/g, "");
        const okxInstId = symObj.okxInstId || (binanceSym.endsWith("USDC")
            ? `${binanceSym.replace(/USDC$/, "")}-USDC-SWAP`
            : `${binanceSym.replace(/USDT$/, "")}-USDT-SWAP`);
        return { binanceSym, okxInstId };
    }

    async function fetchKlinesForTf(meta, tfObj) {
        // 优先走币安公开现货/合约 K 线，失败自动回退 OKX 公共 K 线
        const urls = [];
        if (meta.binanceSym) {
            urls.push({
                kind: "bn",
                url: `https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(meta.binanceSym)}&interval=${tfObj.bn}&limit=80`
            });
            urls.push({
                kind: "bn",
                url: `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(meta.binanceSym)}&interval=${tfObj.bn}&limit=80`
            });
        }
        if (meta.okxInstId) {
            urls.push({
                kind: "okx",
                url: `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(meta.okxInstId)}&bar=${tfObj.okx}&limit=80`
            });
        }
        for (const src of urls) {
            try {
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 5500);
                const resp = await fetch(src.url, { signal: ctrl.signal });
                clearTimeout(timer);
                if (!resp.ok) continue;
                const data = await resp.json();
                if (src.kind === "bn" && Array.isArray(data) && data.length >= 25) {
                    return data.map(r => ({
                        time: Math.floor(Number(r[0]) / 1000),
                        open: Number(r[1]),
                        high: Number(r[2]),
                        low: Number(r[3]),
                        close: Number(r[4]),
                        volume: Number(r[5])
                    }));
                }
                if (src.kind === "okx" && data && Array.isArray(data.data) && data.data.length >= 25) {
                    return data.data.slice().reverse().map(r => ({
                        time: Math.floor(Number(r[0]) / 1000),
                        open: Number(r[1]),
                        high: Number(r[2]),
                        low: Number(r[3]),
                        close: Number(r[4]),
                        volume: Number(r[5])
                    }));
                }
            } catch (e) {}
        }
        return null;
    }

    function analyzeCandles(candles) {
        if (!Array.isArray(candles) || candles.length < 25) {
            return { ok: false };
        }
        const closes = candles.map(c => c.close);
        const ema10 = calcEma(closes, 10);
        const ema15 = calcEma(closes, 15);
        const ma50 = calcSma(closes, 50);
        const n = closes.length - 1;
        const c = closes[n];
        const e10 = ema10[n];
        const e15 = ema15[n];
        const m50 = ma50[n];
        const m50Prev = ma50[Math.max(0, n - 5)];
        const m50Slope = m50Prev > 0 ? ((m50 - m50Prev) / m50Prev) * 100 : 0;

        let trendLabel = "粘合震荡";
        let trendTone = "muted";
        let score = 0;
        if (e10 > e15 && e15 > m50 && c >= e15) {
            trendLabel = "多头排列";
            trendTone = "emerald";
            score += 2;
        } else if (e10 < e15 && e15 < m50 && c <= e15) {
            trendLabel = "空头排列";
            trendTone = "red";
            score -= 2;
        } else if (c > m50 && e10 >= e15) {
            trendLabel = "偏多修复";
            trendTone = "cyan";
            score += 1;
        } else if (c < m50 && e10 <= e15) {
            trendLabel = "偏空承压";
            trendTone = "amber";
            score -= 1;
        }

        // 威科夫四阶段简判
        let wyLabel = "① 吸筹";
        let wyTone = "cyan";
        const hi30 = Math.max(...candles.slice(-30).map(x => x.high));
        const lo30 = Math.min(...candles.slice(-30).map(x => x.low));
        const pos = hi30 > lo30 ? (c - lo30) / (hi30 - lo30) : 0.5;
        if (e10 > e15 && e15 > m50 && m50Slope > 0.08) {
            wyLabel = "② 拉升";
            wyTone = "emerald";
            score += 1;
        } else if (e10 < e15 && e15 < m50 && m50Slope < -0.08) {
            wyLabel = "④ 派跌";
            wyTone = "red";
            score -= 1;
        } else if (pos >= 0.68) {
            wyLabel = "③ 派发";
            wyTone = "amber";
            score -= 0.5;
        } else {
            wyLabel = "① 吸筹";
            wyTone = "cyan";
        }

        // RSI(14)
        const rsi = calcRsi(closes, 14);
        let rsiLabel = "--";
        let rsiTone = "muted";
        if (rsi !== null && isFinite(rsi)) {
            rsiLabel = rsi.toFixed(1);
            if (rsi >= 70) { rsiTone = "amber"; rsiLabel += " 超买"; }
            else if (rsi <= 30) { rsiTone = "cyan"; rsiLabel += " 超卖"; }
            else if (rsi >= 55) { rsiTone = "emerald"; score += 1; }
            else if (rsi <= 45) { rsiTone = "red"; score -= 1; }
        }

        // 近 10 根推演 CVD 净方向（实体占比 × 成交量）
        let netFlow = 0, totalVol = 0;
        const recent = candles.slice(-10);
        for (const b of recent) {
            const rng = Math.max(1e-9, b.high - b.low);
            const delta = ((b.close - b.open) / rng) * (b.volume || 0);
            netFlow += delta;
            totalVol += (b.volume || 0);
        }
        const flowRatio = totalVol > 0 ? netFlow / totalVol : 0;
        let cvdLabel = "均衡";
        let cvdTone = "muted";
        if (flowRatio > 0.12) { cvdLabel = "买盘占优 ↑"; cvdTone = "emerald"; score += 1; }
        else if (flowRatio < -0.12) { cvdLabel = "卖盘主导 ↓"; cvdTone = "red"; score -= 1; }
        else if (flowRatio > 0.03) { cvdLabel = "小幅净买"; cvdTone = "cyan"; }
        else if (flowRatio < -0.03) { cvdLabel = "小幅净卖"; cvdTone = "amber"; }

        let verdict = "震荡观望";
        let verdictTone = "muted";
        if (score >= 3.5) { verdict = "强多共振"; verdictTone = "emerald"; }
        else if (score >= 1.5) { verdict = "偏多"; verdictTone = "cyan"; }
        else if (score <= -3.5) { verdict = "强空共振"; verdictTone = "red"; }
        else if (score <= -1.5) { verdict = "偏空"; verdictTone = "amber"; }

        return {
            ok: true,
            score,
            trendLabel, trendTone,
            wyLabel, wyTone,
            rsiLabel, rsiTone,
            cvdLabel, cvdTone,
            verdict, verdictTone
        };
    }

    function ensureDom() {
        if (document.getElementById("mtfMatrixDrawer")) return;
        const card = document.getElementById("tvChartCard");
        const target = document.getElementById("omDrawerIndicators");
        if (!card) return;
        const el = document.createElement("div");
        el.id = "mtfMatrixDrawer";
        el.className = "mtf-matrix-drawer";
        el.innerHTML = `
            <div class="mtf-header">
                <div class="mtf-title-wrap">
                    <span class="mtf-title">🧭 多周期共振矩阵</span>
                    <span class="mtf-sym-badge" id="mtfSymBadge">--</span>
                    <span class="mtf-summary-pill" id="mtfSummaryPill">待扫描</span>
                </div>
                <div class="mtf-actions">
                    <button type="button" class="btn-sm" onclick="refreshMtfMatrix(true)" title="强制刷新五周期扫描">🔄 刷新</button>
                    <button type="button" class="btn-sm" onclick="toggleMtfMatrix(false)" title="关闭多周期共振矩阵">✕</button>
                </div>
            </div>
            <div class="mtf-table-wrap" id="mtfTableWrap">
                <div class="mtf-loading">点击刷新开始扫描 5m / 15m / 1h / 4h / 1d 共振状态...</div>
            </div>
        `;
        if (target && target.parentNode) {
            target.parentNode.insertBefore(el, target.nextSibling);
        } else {
            card.appendChild(el);
        }
    }

    function renderMatrix(symLabel, results) {
        const symBadge = document.getElementById("mtfSymBadge");
        const summaryPill = document.getElementById("mtfSummaryPill");
        const wrap = document.getElementById("mtfTableWrap");
        if (!wrap) return;
        if (symBadge) symBadge.textContent = symLabel;

        const curTf = typeof tvInterval !== "undefined" ? String(tvInterval) : "";
        let bullCnt = 0, bearCnt = 0, validCnt = 0;
        results.forEach(r => {
            if (!r.data || !r.data.ok) return;
            validCnt++;
            if (r.data.score >= 1.5) bullCnt++;
            else if (r.data.score <= -1.5) bearCnt++;
        });

        if (summaryPill) {
            if (validCnt === 0) {
                summaryPill.textContent = "美股/现货暂仅支持主图单周期";
                summaryPill.className = "mtf-summary-pill tone-muted";
            } else if (bullCnt >= 4) {
                summaryPill.textContent = `🟢 ${bullCnt}/${validCnt} 多头强共振`;
                summaryPill.className = "mtf-summary-pill tone-emerald";
            } else if (bearCnt >= 4) {
                summaryPill.textContent = `🔴 ${bearCnt}/${validCnt} 空头强共振`;
                summaryPill.className = "mtf-summary-pill tone-red";
            } else if (bullCnt > bearCnt) {
                summaryPill.textContent = `偏多 (${bullCnt}多 / ${bearCnt}空)`;
                summaryPill.className = "mtf-summary-pill tone-cyan";
            } else if (bearCnt > bullCnt) {
                summaryPill.textContent = `偏空 (${bearCnt}空 / ${bullCnt}多)`;
                summaryPill.className = "mtf-summary-pill tone-amber";
            } else {
                summaryPill.textContent = `多空分歧 (${bullCnt}多 / ${bearCnt}空)`;
                summaryPill.className = "mtf-summary-pill tone-muted";
            }
        }

        if (validCnt === 0) {
            wrap.innerHTML = `<div class="mtf-loading">当前品种暂未匹配到加密永续五周期直连源，请切换至 BTC / ETH / SOL 等加密品种扫描。</div>`;
            return;
        }

        const headerCells = results.map(r => {
            const activeCls = r.meta.tf === curTf ? " is-active-tf" : "";
            return `<th class="mtf-tf-th${activeCls}" onclick="mtfJumpToTf('${r.meta.tf}')" title="点击切换主图到 ${r.meta.label}">${r.meta.label}</th>`;
        }).join("");

        const buildRow = (label, keyLabel, keyTone) => {
            const tds = results.map(r => {
                const activeCls = r.meta.tf === curTf ? " is-active-tf" : "";
                if (!r.data || !r.data.ok) {
                    return `<td class="mtf-cell tone-muted${activeCls}" onclick="mtfJumpToTf('${r.meta.tf}')">--</td>`;
                }
                return `<td class="mtf-cell tone-${r.data[keyTone]}${activeCls}" onclick="mtfJumpToTf('${r.meta.tf}')">${r.data[keyLabel]}</td>`;
            }).join("");
            return `<tr><td class="mtf-row-label">${label}</td>${tds}</tr>`;
        };

        wrap.innerHTML = `
            <table class="mtf-table">
                <thead>
                    <tr><th class="mtf-corner">维度 \\ 周期</th>${headerCells}</tr>
                </thead>
                <tbody>
                    ${buildRow("三均线趋势", "trendLabel", "trendTone")}
                    ${buildRow("威科夫阶段", "wyLabel", "wyTone")}
                    ${buildRow("RSI (14)", "rsiLabel", "rsiTone")}
                    ${buildRow("CVD 资金流", "cvdLabel", "cvdTone")}
                    ${buildRow("综合共振", "verdict", "verdictTone")}
                </tbody>
            </table>
        `;
    }

    window.mtfJumpToTf = function (tf) {
        if (typeof switchTvInterval === "function") {
            switchTvInterval(tf);
        }
        const symObj = typeof getActiveSymbolObj === "function" ? getActiveSymbolObj() : null;
        const key = symObj ? symObj.id : "DEFAULT";
        const cached = cacheMap.get(key);
        if (cached) renderMatrix(symObj ? (symObj.label || symObj.id) : key, cached.results);
    };

    window.refreshMtfMatrix = async function (force = false) {
        ensureDom();
        if (isLoading) return;
        const symObj = typeof getActiveSymbolObj === "function" ? getActiveSymbolObj() : null;
        const symId = symObj ? symObj.id : "OKX:BTCUSDC";
        const symLabel = symObj ? (symObj.label || symObj.id) : "BTCUSDC";
        const cached = cacheMap.get(symId);
        if (!force && cached && (Date.now() - cached.ts) < CACHE_TTL_MS) {
            renderMatrix(symLabel, cached.results);
            return;
        }
        const meta = resolveCryptoFetchMeta(symObj);
        const wrap = document.getElementById("mtfTableWrap");
        if (!meta) {
            renderMatrix(symLabel, MTF_LIST.map(m => ({ meta: m, data: { ok: false } })));
            return;
        }
        isLoading = true;
        if (wrap) wrap.innerHTML = `<div class="mtf-loading">正在并行拉取 ${symLabel} 的 5m / 15m / 1h / 4h / 1d K 线并计算共振...</div>`;
        try {
            const results = await Promise.all(MTF_LIST.map(async (m) => {
                const candles = await fetchKlinesForTf(meta, m);
                return { meta: m, data: analyzeCandles(candles) };
            }));
            cacheMap.set(symId, { ts: Date.now(), results });
            renderMatrix(symLabel, results);
        } finally {
            isLoading = false;
        }
    };

    window.toggleMtfMatrix = function (forceState) {
        ensureDom();
        const el = document.getElementById("mtfMatrixDrawer");
        const btn = document.getElementById("btnOmCircleMtf");
        const indBtn = document.getElementById("btnIndMtfMatrix");
        isOpen = typeof forceState === "boolean" ? forceState : !isOpen;
        if (el) el.classList.toggle("open", isOpen);
        if (btn) btn.classList.toggle("active", isOpen);
        if (indBtn) indBtn.classList.toggle("active", isOpen);
        if (isOpen) {
            if (typeof closeAllOmDrawers === "function") closeAllOmDrawers();
            if (el) el.classList.add("open");
            if (btn) btn.classList.add("active");
            if (indBtn) indBtn.classList.add("active");
            window.refreshMtfMatrix(false);
        }
    };
})();
