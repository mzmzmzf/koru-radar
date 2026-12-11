// 📡 跨市场新闻雷达（加密 × 美股 × 宏观 · Monid 实时引擎 + RSS 兜底）(v108)
(function () {
    const state = {
        filter: "all", // 'all' | 'macro_us' | 'crypto' | 'cross_risk'
        loading: false,
        doc: null
    };

    function esc(s) {
        return String(s == null ? "" : s)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function fmtBjt(iso) {
        if (!iso) return "--";
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
        const pad = n => String(n).padStart(2, "0");
        const bjt = new Date(d.getTime() + 8 * 3600 * 1000);
        return `${pad(bjt.getUTCMonth() + 1)}-${pad(bjt.getUTCDate())} ${pad(bjt.getUTCHours())}:${pad(bjt.getUTCMinutes())}`;
    }

    function render() {
        const host = document.getElementById("crossMarketNewsRadarCard");
        if (!host) return;
        const doc = state.doc;

        if (!doc || !Array.isArray(doc.items) || !doc.items.length) {
            host.innerHTML = `
                <div class="card-title" style="flex-wrap:wrap; gap:8px;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                        <span>📡 跨市场新闻雷达（加密 × 美股 × 宏观）</span>
                        <span class="badge" style="color:var(--neon-cyan); border-color:var(--neon-cyan);">${state.loading ? "同步中..." : "待首次运行"}</span>
                    </div>
                    <button type="button" class="btn-sm" onclick="refreshCrossMarketNews(true)">🔄 刷新雷达</button>
                </div>
                <div style="font-size:11.5px; color:var(--text-muted); line-height:1.55;">
                    ⏳ 首次新闻快照将由 GitHub Actions（<b>Auto Update Cross-Market News Radar (Monid)</b>）自动写入。配好 <code>MONID_API_KEY</code> 后，去 GitHub → Actions 手动点一次 <b>Run workflow</b> 即可立刻点亮（此后每日早/欧/美/收盘自动抓 4 次）。
                </div>
            `;
            return;
        }

        const stats = doc.stats || { total: doc.items.length, bull: 0, bear: 0, neutral: 0 };
        const items = state.filter === "all"
            ? doc.items
            : doc.items.filter(it => it.track === state.filter);

        const toneBadge = stats.bear >= stats.bull + 2
            ? { txt: `🔴 风险催化偏多（利空 ${stats.bear} vs 利好 ${stats.bull}）· 防跨市场联动下杀`, col: "var(--neon-red)" }
            : (stats.bull >= stats.bear + 2
                ? { txt: `🟢 利好催化主导（利好 ${stats.bull} vs 利空 ${stats.bear}）· 顺势关注承接`, col: "var(--neon-emerald)" }
                : { txt: `🟡 多空消息交织（利好 ${stats.bull} · 利空 ${stats.bear} · 中性 ${stats.neutral}）`, col: "var(--neon-amber)" });

        const pillStyle = (k) => state.filter === k
            ? "border-color:var(--neon-cyan); color:var(--neon-cyan); background:rgba(6,182,212,0.12); font-weight:700;"
            : "";

        const rowsHtml = items.slice(0, 12).map(it => {
            const sCol = it.sentiment === "BULL" ? "var(--neon-emerald)" : (it.sentiment === "BEAR" ? "var(--neon-red)" : "var(--text-muted)");
            const sTag = it.sentiment === "BULL" ? "🟢 利好" : (it.sentiment === "BEAR" ? "🔴 风险" : "⚪ 中性");
            const impacts = (it.impacts || []).map(tg => `<span style="font-size:9.5px; padding:1px 5px; border-radius:4px; border:1px solid var(--border-color); color:var(--text-muted);">${esc(tg)}</span>`).join(" ");
            const titleHtml = it.url
                ? `<a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--text-main); text-decoration:none; font-weight:700;">${esc(it.title)}</a>`
                : `<span style="color:var(--text-main); font-weight:700;">${esc(it.title)}</span>`;
            return `
                <div style="padding:7px 9px; border-radius:7px; border:1px solid var(--border-color); border-left:3px solid ${sCol}; background:var(--bg-subtle); display:flex; flex-direction:column; gap:3px;">
                    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; font-size:12px; line-height:1.45;">
                        <div>${titleHtml}</div>
                        <span style="flex-shrink:0; font-size:10px; font-weight:800; color:${sCol};">${sTag}</span>
                    </div>
                    ${it.summary ? `<div style="font-size:10.5px; color:var(--text-muted); line-height:1.4;">${esc(it.summary)}</div>` : ""}
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; font-size:10px; color:var(--text-muted);">
                        <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                            <span style="font-weight:700; color:var(--neon-cyan);">${esc(it.trackLabel || "")}</span>
                            ${impacts}
                        </div>
                        <span>${esc(it.source || "")} · ${fmtBjt(it.publishedAt)} BJT</span>
                    </div>
                </div>
            `;
        }).join("");

        host.innerHTML = `
            <div class="card-title" style="flex-wrap:wrap; gap:8px;">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <span>📡 跨市场新闻雷达（加密 × 美股 × 宏观）</span>
                    <span class="badge" style="color:${toneBadge.col}; border-color:${toneBadge.col};">${toneBadge.txt}</span>
                </div>
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                    <span style="font-size:10.5px; color:var(--text-muted);">${esc(doc.engine || "Monid")} · 更新 ${fmtBjt(doc.updatedAt)} BJT</span>
                    <button type="button" class="btn-sm" onclick="refreshCrossMarketNews(true)">${state.loading ? "⏳ 同步中" : "🔄 刷新"}</button>
                </div>
            </div>
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:8px;">
                <button type="button" class="btn-sm" style="${pillStyle("all")}" onclick="setCrossNewsFilter('all')">全部 (${doc.items.length})</button>
                <button type="button" class="btn-sm" style="${pillStyle("macro_us")}" onclick="setCrossNewsFilter('macro_us')">🔥 宏观 × 美股</button>
                <button type="button" class="btn-sm" style="${pillStyle("crypto")}" onclick="setCrossNewsFilter('crypto')">₿ 加密核心催化</button>
                <button type="button" class="btn-sm" style="${pillStyle("cross_risk")}" onclick="setCrossNewsFilter('cross_risk')">⚡ 跨市场突发风险</button>
            </div>
            <div style="display:flex; flex-direction:column; gap:6px; max-height:360px; overflow-y:auto; padding-right:2px;">
                ${rowsHtml || `<div style="font-size:11px; color:var(--text-muted); padding:10px;">该分类暂无最新快讯。</div>`}
            </div>
        `;
    }

    window.setCrossNewsFilter = function (f) {
        state.filter = f || "all";
        render();
    };

    window.refreshCrossMarketNews = async function () {
        state.loading = true;
        render();
        try {
            const res = await fetch(`./data/cross_market_news.json?t=${Math.floor(Date.now() / 60000)}`);
            if (res.ok) {
                state.doc = await res.json();
            }
        } catch (_) {}
        state.loading = false;
        render();
    };

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", () => window.refreshCrossMarketNews(), { once: true });
        } else {
            window.refreshCrossMarketNews();
        }
    }
})();
