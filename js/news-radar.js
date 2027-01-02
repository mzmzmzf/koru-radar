// 📡 跨市场新闻雷达（加密 × 美股 × 宏观 × 重点监控 · 中文翻译 + 顶栏高危红点）(v113)
(function () {
    const PQ_MANUAL_KEY = "quant_pq_manual_timeline_v1";
    const state = {
        filter: "all", // 'all' | 'vip' | 'pq' | 'macro_us' | 'crypto' | 'cross_risk'
        showOriginal: false,
        pqChronoAsc: false,
        pqFormOpen: false,
        loading: false,
        doc: null,
        pqArchive: null
    };

    const PQ_RE = /\b(post-quantum|quantum computing|quantum[- ]resistant|quantum threat|bitcoin security consortium|soft fork|adam back|bip[- ]?360|post-ai)\b|抗量子|后量子|软分叉/i;

    const CLIENT_VIP_RULES = [
        { tag: "🛡️ 抗量子软分叉", re: PQ_RE },
        { tag: "👑 特朗普", re: /\b(trump|donald trump|white house|mar-a-lago)\b/i },
        { tag: "🟢 黄仁勋/NVDA", re: /\b(jensen huang|huang|nvidia|nvda|blackwell|cuda|rubin)\b/i },
        { tag: "⚡ 马斯克/TSLA/SpaceX", re: /\b(elon musk|musk|tesla|tsla|spacex|starlink|xai|cybertruck|robotaxi|optimus)\b/i },
        { tag: "🏛️ 美联储/财长/日银", re: /\b(federal reserve|powell|jerome powell|fed chair|bessent|scott bessent|treasury secretary|bank of japan|boj|ueda|kazuo ueda)\b/i },
        { tag: "₿ Saylor/贝莱德/监管", re: /\b(michael saylor|saylor|microstrategy|mstr|blackrock|larry fink|ibit|tether|circle|usdt|usdc|sec|cftc)\b/i },
        { tag: "🤖 OpenAI/台积电/韩芯", re: /\b(sam altman|altman|openai|tsmc|taiwan semiconductor|samsung|sk hynix|hbm)\b/i }
    ];

    function decodeEntities(s) {
        return String(s == null ? "" : s)
            .replace(/&apos;|&#0*39;|&#x0*27;/gi, "'")
            .replace(/&quot;|&#0*34;|&#x0*22;/gi, '"')
            .replace(/&nbsp;/gi, " ")
            .replace(/&#8217;|&#8216;/g, "'")
            .replace(/&#8220;|&#8221;/g, '"')
            .replace(/&#8211;|&#8212;/g, "-")
            .replace(/&amp;/gi, "&");
    }

    function esc(s) {
        return decodeEntities(s)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function isPqItem(it) {
        const full = `${it.title || ""} ${it.summary || ""} ${it.titleZh || ""} ${it.summaryZh || ""}`;
        return PQ_RE.test(full) || (Array.isArray(it.vipTags) && it.vipTags.includes("🛡️ 抗量子软分叉"));
    }

    function resolveVipTags(it) {
        const full = `${it.title || ""} ${it.summary || ""}`;
        const base = Array.isArray(it.vipTags) && it.vipTags.length
            ? it.vipTags.slice()
            : CLIENT_VIP_RULES.filter(r => r.re.test(full)).map(r => r.tag);
        if (isPqItem(it) && !base.includes("🛡️ 抗量子软分叉")) {
            base.unshift("🛡️ 抗量子软分叉");
        }
        return base;
    }

    function fmtBjt(iso) {
        if (!iso) return "--";
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
        const pad = n => String(n).padStart(2, "0");
        const bjt = new Date(d.getTime() + 8 * 3600 * 1000);
        return `${pad(bjt.getUTCMonth() + 1)}-${pad(bjt.getUTCDate())} ${pad(bjt.getUTCHours())}:${pad(bjt.getUTCMinutes())}`;
    }

    function enrichItems(doc) {
        if (!doc || !Array.isArray(doc.items)) return [];
        const nowMs = Date.now();
        return doc.items.map(it => {
            const pq = isPqItem(it);
            const vipTags = resolveVipTags(it);
            const pubMs = it.publishedAt ? new Date(it.publishedAt).getTime() : 0;
            const ageHours = pubMs > 0 && !Number.isNaN(pubMs) ? (nowMs - pubMs) / 3600000 : 999;
            return Object.assign({}, it, {
                vipTags,
                isPq: pq,
                isVip: Boolean(it.vip || vipTags.length || pq),
                ageHours
            });
        });
    }

    function buildSnapshot() {
        const doc = state.doc;
        if (!doc || !Array.isArray(doc.items)) return null;
        const items = enrichItems(doc);
        const recentVipRisks = items.filter(it => it.isVip && it.sentiment === "BEAR" && it.ageHours <= 6);
        const recentPqUpdates = items.filter(it => it.isPq && it.ageHours <= 24);
        const allVipRisks = items.filter(it => it.isVip && it.sentiment === "BEAR");
        const allRisks = items.filter(it => it.sentiment === "BEAR");
        return {
            updatedAt: doc.updatedAt || "",
            engine: doc.engine || "",
            stats: doc.stats || { total: items.length, bull: 0, bear: allRisks.length, neutral: 0, vip: items.filter(i => i.isVip).length },
            items,
            recentVipRisks,
            recentPqUpdates,
            allVipRisks,
            allRisks
        };
    }

    function updateTopVipAlertBadge(snap) {
        const btn = document.getElementById("btnVipNewsAlertBadge");
        if (!btn) return;
        const alerts = snap && Array.isArray(snap.recentVipRisks) ? snap.recentVipRisks : [];
        const pqAlerts = snap && Array.isArray(snap.recentPqUpdates) ? snap.recentPqUpdates : [];
        if (alerts.length > 0) {
            const top = alerts[0];
            const labelTag = (top.vipTags && top.vipTags[0]) ? top.vipTags[0] : "⭐ 重点风险";
            const headline = decodeEntities(top.titleZh || top.title || "");
            btn.style.display = "inline-flex";
            btn.textContent = `🔴 ${labelTag} (${alerts.length})`;
            btn.title = `近 6 小时重点监控风险快讯：${headline}（点击直达新闻雷达）`;
        } else if (pqAlerts.length > 0) {
            const top = pqAlerts[0];
            const headline = decodeEntities(top.titleZh || top.title || "");
            btn.style.display = "inline-flex";
            btn.textContent = `🛡️ 抗量子进展 (${pqAlerts.length})`;
            btn.title = `近 24 小时比特币抗量子软分叉动态：${headline}（点击直达专线）`;
        } else {
            btn.style.display = "none";
        }
    }

    window.jumpToVipNewsRadar = function () {
        if (typeof window.switchMainTab === "function") {
            window.switchMainTab("macro");
        }
        state.filter = "vip";
        render();
        setTimeout(() => {
            const el = document.getElementById("crossMarketNewsRadarCard");
            if (el && typeof el.scrollIntoView === "function") {
                el.scrollIntoView({ behavior: "smooth", block: "center" });
            }
        }, 120);
    };

    window.getCrossMarketNewsSnapshot = function () {
        return buildSnapshot();
    };

    window.toggleCrossNewsLang = function () {
        state.showOriginal = !state.showOriginal;
        render();
    };

    function loadManualPqEvents() {
        try {
            const arr = JSON.parse(localStorage.getItem(PQ_MANUAL_KEY) || "[]");
            return Array.isArray(arr) ? arr : [];
        } catch (_) {
            return [];
        }
    }

    function saveManualPqEvents(arr) {
        try {
            localStorage.setItem(PQ_MANUAL_KEY, JSON.stringify(Array.isArray(arr) ? arr : []));
        } catch (_) {}
    }

    function classifyPqStageClient(text) {
        const l = String(text || "").toLowerCase();
        if (/(activat|live on mainnet|locked in|soft fork goes live|deployed)|激活|落地/.test(l)) return "激活落地";
        if (/(bip|formal plan|proposal|draft|specification|code review|testnet)|提案|正式方案|测试网/.test(l)) return "正式方案";
        if (/(consensus|miner|debate|split|opposition|controversy|delay|capitulation|warning|crisis|threat)|共识|分歧|推迟|恐慌|风险/.test(l)) return "共识博弈";
        return "立项推进";
    }

    function buildMergedPqTimeline(livePqItems) {
        const archiveEvents = (state.pqArchive && Array.isArray(state.pqArchive.events)) ? state.pqArchive.events : [];
        const manualEvents = loadManualPqEvents().map(m => Object.assign({}, m, { isManual: true }));
        const liveEvents = (Array.isArray(livePqItems) ? livePqItems : []).map(it => ({
            id: `live-${it.publishedAt || ""}-${String(it.title || "").slice(0, 16)}`,
            publishedAt: it.publishedAt || "",
            date: String(it.publishedAt || "").slice(0, 10) || fmtBjt(it.publishedAt).slice(0, 5),
            stage: classifyPqStageClient(`${it.title || ""} ${it.summary || ""} ${it.titleZh || ""}`),
            sentiment: it.sentiment || "NEUTRAL",
            title: it.title || "",
            titleZh: it.titleZh || "",
            summary: it.summary || "",
            summaryZh: it.summaryZh || "",
            source: it.source || "",
            url: it.url || "",
            isLive: true
        }));

        const normKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "").slice(0, 60);
        const seenUrl = new Set();
        const seenKey = new Set();
        const merged = [];

        // 优先级：手动节点 > 永久归档 > 实时抓拍（避免重复且保留永久中文归档）
        [...manualEvents, ...archiveEvents, ...liveEvents].forEach(ev => {
            const u = String(ev.url || "").trim();
            const k = normKey(ev.title || ev.titleZh);
            if ((u && seenUrl.has(u)) || (k && seenKey.has(k))) return;
            if (u) seenUrl.add(u);
            if (k) seenKey.add(k);
            merged.push(ev);
        });

        merged.sort((a, b) => {
            const ta = String(a.publishedAt || a.date || "");
            const tb = String(b.publishedAt || b.date || "");
            return state.pqChronoAsc ? ta.localeCompare(tb) : tb.localeCompare(ta);
        });
        return merged;
    }

    window.togglePqSortOrder = function () {
        state.pqChronoAsc = !state.pqChronoAsc;
        render();
    };

    window.togglePqManualForm = function () {
        state.pqFormOpen = !state.pqFormOpen;
        render();
    };

    window.submitPqManualEvent = function () {
        const dateEl = document.getElementById("pqManualDate");
        const stageEl = document.getElementById("pqManualStage");
        const sentEl = document.getElementById("pqManualSent");
        const titleEl = document.getElementById("pqManualTitle");
        const noteEl = document.getElementById("pqManualNote");
        const urlEl = document.getElementById("pqManualUrl");
        const title = titleEl ? titleEl.value.trim() : "";
        if (!title) return;
        const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
        const dateStr = (dateEl && dateEl.value.trim()) ? dateEl.value.trim() : today;
        const item = {
            id: `manual-${Date.now()}`,
            publishedAt: `${dateStr}T12:00:00.000Z`,
            date: dateStr,
            stage: stageEl ? stageEl.value : "手动备忘",
            sentiment: sentEl ? sentEl.value : "NEUTRAL",
            title,
            titleZh: title,
            summary: noteEl ? noteEl.value.trim() : "",
            summaryZh: noteEl ? noteEl.value.trim() : "",
            source: "手动补录",
            url: urlEl ? urlEl.value.trim() : "",
            isManual: true
        };
        const arr = loadManualPqEvents();
        arr.unshift(item);
        saveManualPqEvents(arr.slice(0, 100));
        state.pqFormOpen = false;
        render();
    };

    window.deletePqManualEvent = function (id) {
        const arr = loadManualPqEvents().filter(x => x.id !== id);
        saveManualPqEvents(arr);
        render();
    };

    function renderPqTimelineHtml(pqTimeline) {
        const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
        const formHtml = state.pqFormOpen ? `
            <div style="padding:9px 10px; border-radius:7px; border:1px dashed var(--neon-cyan); background:rgba(6,182,212,0.06); margin-bottom:8px; display:flex; flex-direction:column; gap:6px;">
                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    <input id="pqManualDate" type="date" value="${today}" style="font-size:11px; padding:4px 6px; border-radius:5px; border:1px solid var(--border-color); background:var(--bg-card); color:var(--text-main);" />
                    <select id="pqManualStage" style="font-size:11px; padding:4px 6px; border-radius:5px; border:1px solid var(--border-color); background:var(--bg-card); color:var(--text-main);">
                        <option value="立项推进">立项推进</option>
                        <option value="正式方案">正式方案 (BIP)</option>
                        <option value="共识博弈">共识博弈 / FUD</option>
                        <option value="激活落地">激活落地</option>
                        <option value="手动备忘">手动备忘</option>
                    </select>
                    <select id="pqManualSent" style="font-size:11px; padding:4px 6px; border-radius:5px; border:1px solid var(--border-color); background:var(--bg-card); color:var(--text-main);">
                        <option value="BULL">🟢 推进利好</option>
                        <option value="NEUTRAL" selected>🔵 中性进展</option>
                        <option value="BEAR">🔴 分歧/风险</option>
                    </select>
                </div>
                <input id="pqManualTitle" type="text" placeholder="进展标题（如：Core 发布 BIP-360 抗量子软分叉草案 / Adam Back 最新表态）" style="font-size:11.5px; padding:5px 8px; border-radius:5px; border:1px solid var(--border-color); background:var(--bg-card); color:var(--text-main);" />
                <input id="pqManualNote" type="text" placeholder="核心要点 / 个人交易备忘（选填）" style="font-size:11px; padding:5px 8px; border-radius:5px; border:1px solid var(--border-color); background:var(--bg-card); color:var(--text-main);" />
                <div style="display:flex; gap:6px; align-items:center;">
                    <input id="pqManualUrl" type="url" placeholder="原文链接（选填）" style="flex:1; font-size:11px; padding:5px 8px; border-radius:5px; border:1px solid var(--border-color); background:var(--bg-card); color:var(--text-main);" />
                    <button type="button" class="btn-sm" style="border-color:var(--neon-emerald); color:var(--neon-emerald); font-weight:700;" onclick="submitPqManualEvent()">💾 存入时间线</button>
                    <button type="button" class="btn-sm" onclick="togglePqManualForm()">取消</button>
                </div>
            </div>
        ` : "";

        const nodesHtml = pqTimeline.map(ev => {
            const sCol = ev.sentiment === "BULL" ? "var(--neon-emerald)" : (ev.sentiment === "BEAR" ? "var(--neon-red)" : "var(--neon-cyan)");
            const sTag = ev.sentiment === "BULL" ? "🟢 推进利好" : (ev.sentiment === "BEAR" ? "🔴 分歧/风险" : "🔵 进展记录");
            const primaryTitle = (!state.showOriginal && ev.titleZh) ? ev.titleZh : ev.title;
            const subEn = (!state.showOriginal && ev.titleZh && ev.title && ev.titleZh !== ev.title)
                ? `<div style="font-size:10px; color:var(--text-muted); opacity:0.8; margin-top:1px;">${esc(ev.title)}</div>` : "";
            const primarySum = (!state.showOriginal && ev.summaryZh) ? ev.summaryZh : ev.summary;
            const titleHtml = ev.url
                ? `<a href="${esc(ev.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--text-main); text-decoration:none; font-weight:700;">${esc(primaryTitle)}</a>`
                : `<span style="color:var(--text-main); font-weight:700;">${esc(primaryTitle)}</span>`;
            const dateLabel = ev.date || String(ev.publishedAt || "").slice(0, 10) || "--";
            const delBtn = ev.isManual
                ? `<button type="button" onclick="deletePqManualEvent('${esc(ev.id)}')" title="删除该手动节点" style="background:none; border:none; color:var(--text-muted); cursor:pointer; font-size:10px; padding:0 4px;">✕</button>` : "";
            return `
                <div style="position:relative; padding-left:16px; padding-bottom:10px; border-left:2px solid rgba(6,182,212,0.32); margin-left:5px;">
                    <span style="position:absolute; left:-6px; top:4px; width:10px; height:10px; border-radius:50%; background:${sCol}; box-shadow:0 0 0 2px var(--bg-card);"></span>
                    <div style="padding:7px 9px; border-radius:7px; border:1px solid var(--border-color); background:var(--bg-subtle); display:flex; flex-direction:column; gap:3px;">
                        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; font-size:10px;">
                            <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                                <span style="font-weight:800; color:var(--neon-cyan); font-family:monospace;">${esc(dateLabel)}</span>
                                <span style="padding:1px 6px; border-radius:4px; border:1px solid rgba(6,182,212,0.4); background:rgba(6,182,212,0.1); color:var(--neon-cyan); font-weight:700;">${esc(ev.stage || "进展")}</span>
                                ${ev.pinned ? `<span style="padding:1px 5px; border-radius:4px; border:1px solid rgba(245,158,11,0.45); color:var(--neon-amber); font-weight:700;">📌 里程碑</span>` : ""}
                                ${ev.isManual ? `<span style="padding:1px 5px; border-radius:4px; border:1px solid rgba(16,185,129,0.45); color:var(--neon-emerald); font-weight:700;">✍️ 手动记录</span>` : ""}
                            </div>
                            <div style="display:flex; align-items:center; gap:4px;">
                                <span style="font-weight:800; color:${sCol};">${sTag}</span>
                                ${delBtn}
                            </div>
                        </div>
                        <div style="font-size:12px; line-height:1.45;">${titleHtml}${subEn}</div>
                        ${primarySum ? `<div style="font-size:10.5px; color:var(--text-muted); line-height:1.45;">${esc(primarySum)}</div>` : ""}
                        <div style="font-size:9.5px; color:var(--text-muted);">${esc(ev.source || "归档记录")}</div>
                    </div>
                </div>
            `;
        }).join("");

        return `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:7px; font-size:10.5px; color:var(--text-muted);">
                <span>📜 永久归档时间线 · 共 <b>${pqTimeline.length}</b> 个节点（每 2 小时自动追加，不随快讯覆盖丢失）</span>
                <div style="display:flex; align-items:center; gap:5px;">
                    <button type="button" class="btn-sm" onclick="togglePqSortOrder()">${state.pqChronoAsc ? "⬆️ 时间正序（从起源回溯）" : "⬇️ 最新优先"}</button>
                    <button type="button" class="btn-sm" style="border-color:var(--neon-cyan); color:var(--neon-cyan);" onclick="togglePqManualForm()">➕ 手动补录节点</button>
                </div>
            </div>
            ${formHtml}
            <div style="padding-top:2px;">
                ${nodesHtml || `<div style="font-size:11px; color:var(--text-muted); padding:10px;">暂无归档节点。</div>`}
            </div>
        `;
    }

    function render() {
        const host = document.getElementById("crossMarketNewsRadarCard");
        const snap = buildSnapshot();
        updateTopVipAlertBadge(snap);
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
                    ⏳ 首次新闻快照将由 GitHub Actions（<b>Auto Update Cross-Market News Radar (Monid)</b>）自动写入。去 GitHub → Actions 手动点一次 <b>Run workflow</b> 即可立刻点亮（此后每 2 小时自动同步并附中文翻译）。
                </div>
            `;
            return;
        }

        const enriched = snap.items;
        const vipCount = enriched.filter(it => it.isVip).length;
        const livePqItems = enriched.filter(it => it.isPq);
        const pqTimeline = buildMergedPqTimeline(livePqItems);
        const pqCount = pqTimeline.length;
        const hasZh = enriched.some(it => Boolean(it.titleZh)) || pqTimeline.some(it => Boolean(it.titleZh));

        const stats = doc.stats || { total: enriched.length, bull: 0, bear: 0, neutral: 0 };
        const items = state.filter === "all"
            ? enriched
            : (state.filter === "vip"
                ? enriched.filter(it => it.isVip)
                : enriched.filter(it => it.track === state.filter));

        const toneBadge = stats.bear >= stats.bull + 2
            ? { txt: `🔴 风险催化偏多（利空 ${stats.bear} vs 利好 ${stats.bull}）· 防跨市场联动下杀`, col: "var(--neon-red)" }
            : (stats.bull >= stats.bear + 2
                ? { txt: `🟢 利好催化主导（利好 ${stats.bull} vs 利空 ${stats.bear}）· 顺势关注承接`, col: "var(--neon-emerald)" }
                : { txt: `🟡 多空消息交织（利好 ${stats.bull} · 利空 ${stats.bear} · 中性 ${stats.neutral}）`, col: "var(--neon-amber)" });

        const pillStyle = (k, isAmber) => {
            if (state.filter === k) {
                return isAmber
                    ? "border-color:var(--neon-amber); color:var(--neon-amber); background:rgba(245,158,11,0.14); font-weight:800;"
                    : "border-color:var(--neon-cyan); color:var(--neon-cyan); background:rgba(6,182,212,0.12); font-weight:700;";
            }
            return isAmber ? "border-color:rgba(245,158,11,0.45); color:var(--neon-amber);" : "";
        };

        const latestPq = pqTimeline[0] || null;
        const latestPqTitle = latestPq ? ((!state.showOriginal && latestPq.titleZh) ? latestPq.titleZh : latestPq.title) : "";
        const latestPqDate = latestPq ? (latestPq.date || fmtBjt(latestPq.publishedAt)) : "";
        const pqBannerHtml = `
            <div onclick="setCrossNewsFilter('pq')" title="点击展开比特币抗量子/抗AI软分叉完整可追溯时间线" style="cursor:pointer; margin-bottom:8px; padding:7px 10px; border-radius:7px; border:1px solid ${state.filter === "pq" ? "var(--neon-cyan)" : "rgba(6,182,212,0.45)"}; background:linear-gradient(90deg, rgba(6,182,212,0.08), rgba(16,185,129,0.04)); display:flex; flex-direction:column; gap:4px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; font-size:11px;">
                    <span style="font-weight:800; color:var(--neon-cyan);">🛡️ BTC 抗量子/抗AI 软分叉叙事专线（贝莱德 · Coinbase · Strategy · Adam Back）</span>
                    <span style="font-size:10px; font-weight:700; color:var(--neon-emerald);">📜 已归档 ${pqCount} 个时间线节点 · ${state.filter === "pq" ? "展开中" : "点击追溯"}</span>
                </div>
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:10px; color:var(--text-muted);">
                    <span style="color:var(--neon-emerald); font-weight:700;">✅ 2026.12 联盟立项</span>
                    <span>→</span>
                    <span style="color:var(--neon-amber); font-weight:700;">⏳ 2027.01 正式方案</span>
                    <span>→</span>
                    <span>🔍 Q1–Q2 社区/矿工共识</span>
                    <span>→</span>
                    <span>🎯 2027.06 潜在激活</span>
                </div>
                ${latestPq ? `<div style="font-size:10.5px; color:var(--text-main); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">最新节点：${esc(latestPqTitle)} <span style="color:var(--text-muted);">(${esc(latestPqDate)})</span></div>` : ""}
            </div>
        `;

        const rowsHtml = state.filter === "pq"
            ? renderPqTimelineHtml(pqTimeline)
            : items.slice(0, 16).map(it => {
                const sCol = it.sentiment === "BULL" ? "var(--neon-emerald)" : (it.sentiment === "BEAR" ? "var(--neon-red)" : (it.isVip ? "var(--neon-amber)" : "var(--text-muted)"));
                const sTag = it.sentiment === "BULL" ? "🟢 利好" : (it.sentiment === "BEAR" ? "🔴 风险" : "⚪ 中性");
                const vipBadges = (it.vipTags || []).map(tg => `<span style="font-size:9.5px; padding:1px 6px; border-radius:4px; border:1px solid var(--neon-amber); background:rgba(245,158,11,0.14); color:var(--neon-amber); font-weight:800;">${esc(tg)}</span>`).join(" ");
                const impacts = (it.impacts || []).map(tg => `<span style="font-size:9.5px; padding:1px 5px; border-radius:4px; border:1px solid var(--border-color); color:var(--text-muted);">${esc(tg)}</span>`).join(" ");

                const primaryTitle = (!state.showOriginal && it.titleZh) ? it.titleZh : it.title;
                const subOriginalTitle = (!state.showOriginal && it.titleZh)
                    ? `<div style="font-size:10px; color:var(--text-muted); opacity:0.8; margin-top:1px;">${esc(it.title)}</div>`
                    : "";
                const primarySummary = (!state.showOriginal && it.summaryZh) ? it.summaryZh : it.summary;

                const titleHtml = it.url
                    ? `<a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--text-main); text-decoration:none; font-weight:700;">${esc(primaryTitle)}</a>`
                    : `<span style="color:var(--text-main); font-weight:700;">${esc(primaryTitle)}</span>`;
                const cardBorder = it.isVip ? "border-color:rgba(245,158,11,0.4);" : "border-color:var(--border-color);";
                return `
                    <div style="padding:7px 9px; border-radius:7px; border:1px solid var(--border-color); ${cardBorder} border-left:3px solid ${sCol}; background:var(--bg-subtle); display:flex; flex-direction:column; gap:3px;">
                        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; font-size:12.5px; line-height:1.45;">
                            <div>${titleHtml}${subOriginalTitle}</div>
                            <span style="flex-shrink:0; font-size:10px; font-weight:800; color:${sCol};">${sTag}</span>
                        </div>
                        ${primarySummary ? `<div style="font-size:10.5px; color:var(--text-muted); line-height:1.45;">${esc(primarySummary)}</div>` : ""}
                        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; font-size:10px; color:var(--text-muted);">
                            <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                                ${vipBadges}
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
                    ${hasZh ? `<button type="button" class="btn-sm" onclick="toggleCrossNewsLang()" title="切换中文翻译 / 英文原文">${state.showOriginal ? "🌐 切回中文" : "🔤 纯原文"}</button>` : ""}
                    <button type="button" class="btn-sm" onclick="refreshCrossMarketNews(true)">${state.loading ? "⏳ 同步中" : "🔄 刷新"}</button>
                </div>
            </div>
            ${pqBannerHtml}
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:8px;">
                <button type="button" class="btn-sm" style="${pillStyle("all", false)}" onclick="setCrossNewsFilter('all')">全部 (${enriched.length})</button>
                <button type="button" class="btn-sm" style="${pillStyle("vip", true)}" title="抗量子软分叉 · 特朗普 · 黄仁勋/NVDA · 马斯克/TSLA/SpaceX · 美联储/财长/日银 · Saylor/贝莱德/监管 · OpenAI/台积电/韩芯" onclick="setCrossNewsFilter('vip')">⭐ 重点监控 (${vipCount})</button>
                <button type="button" class="btn-sm" style="${pillStyle("pq", false)}" title="追踪 BTC 抗量子/抗AI 软分叉永久可追溯时间线" onclick="setCrossNewsFilter('pq')">🛡️ 抗量子时间线 (${pqCount})</button>
                <button type="button" class="btn-sm" style="${pillStyle("macro_us", false)}" onclick="setCrossNewsFilter('macro_us')">🔥 宏观 × 美股</button>
                <button type="button" class="btn-sm" style="${pillStyle("crypto", false)}" onclick="setCrossNewsFilter('crypto')">₿ 加密核心催化</button>
                <button type="button" class="btn-sm" style="${pillStyle("cross_risk", false)}" onclick="setCrossNewsFilter('cross_risk')">⚡ 跨市场突发风险</button>
            </div>
            <div class="news-radar-scroll" style="display:flex; flex-direction:column; gap:6px; max-height:440px; overflow-y:auto; padding-right:4px;">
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
        const bust = Math.floor(Date.now() / 60000);
        try {
            const [newsRes, pqRes] = await Promise.all([
                fetch(`./data/cross_market_news.json?t=${bust}`).catch(() => null),
                fetch(`./data/pq_narrative_timeline.json?t=${bust}`).catch(() => null)
            ]);
            if (newsRes && newsRes.ok) {
                state.doc = await newsRes.json();
            }
            if (pqRes && pqRes.ok) {
                state.pqArchive = await pqRes.json();
            }
        } catch (_) {}
        state.loading = false;
        render();
        window.dispatchEvent(new CustomEvent("cross-news-updated"));
    };

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", () => window.refreshCrossMarketNews(), { once: true });
        } else {
            window.refreshCrossMarketNews();
        }
    }
})();
