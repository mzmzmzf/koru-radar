// 关键时间节点倒计时 & 宏观/事件风控标签模块 (UTC+8 北京时间基准 · v98)
// 轻量零噪音：支持标的定向 + 事件前后生效窗口(±N天) + 与主图五关发令枪联动自动收紧仓位

(function () {
    const CUSTOM_EVENTS_KEY = "quant_custom_macro_events_v1";
    const DEFAULT_RISK_NOTE = "事件窗口期：提高右侧结构确认门槛、维持轻仓侦察兵、不追现价";

    // 内置经官方日历核验的高影响宏观事件 (UTC+8)
    const BUILTIN_MACRO_EVENTS = [
        { id: "msci_20261130", title: "MSCI 指数季度调整生效窗口 (关注 MSTR 权重)", market: "BOTH", symbols: "MSTR,BTC", stance: "VOLATILE", windowDays: 1, impact: "HIGH", iso: "2026-12-01T05:00:00+08:00", riskNote: "被动指数调仓尾盘易剧烈甩动，不追现价" },
        { id: "fomc_202612", title: "美联储 FOMC 利率决议 & 点阵图", market: "BOTH", symbols: "ALL", stance: "VOLATILE", windowDays: 1, impact: "HIGH", iso: "2026-12-10T03:00:00+08:00", riskNote: "议息前后24H易上下扫流动性，维持轻仓侦察兵" },
        { id: "cpi_202612", title: "美国 11 月 CPI 通胀数据", market: "BOTH", symbols: "ALL", stance: "VOLATILE", windowDays: 1, impact: "HIGH", iso: "2026-12-10T21:30:00+08:00", riskNote: "通胀数据落地前后提高右侧确认门槛，不追第一根针" },
        { id: "ppi_202612", title: "美国 11 月 PPI 生产者物价", market: "BOTH", symbols: "ALL", stance: "VOLATILE", windowDays: 1, impact: "MED", iso: "2026-12-15T21:30:00+08:00", riskNote: DEFAULT_RISK_NOTE },
        { id: "nfp_202701", title: "美国 12 月非农就业报告 (NFP)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", windowDays: 1, impact: "HIGH", iso: "2027-01-08T21:30:00+08:00", riskNote: "非农夜高波动，等收盘结构稳住再动" },
        { id: "cpi_202701", title: "美国 12 月 CPI 通胀数据", market: "BOTH", symbols: "ALL", stance: "VOLATILE", windowDays: 1, impact: "HIGH", iso: "2027-01-13T21:30:00+08:00", riskNote: "CPI 窗口期严禁重仓博弈，轻仓侦察兵为主" },
        { id: "ppi_202701", title: "美国 12 月 PPI 生产者物价", market: "BOTH", symbols: "ALL", stance: "VOLATILE", windowDays: 1, impact: "MED", iso: "2027-01-14T21:30:00+08:00", riskNote: DEFAULT_RISK_NOTE }
    ];

    function esc(str) {
        return String(str == null ? "" : str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function loadCustomMacroEvents() {
        try {
            const raw = JSON.parse(localStorage.getItem(CUSTOM_EVENTS_KEY) || "[]");
            return Array.isArray(raw) ? raw : [];
        } catch (e) {
            return [];
        }
    }

    function saveCustomMacroEvents(list) {
        try {
            localStorage.setItem(CUSTOM_EVENTS_KEY, JSON.stringify(list));
        } catch (e) {}
    }

    function isUsDstNow(date) {
        try {
            const parts = new Intl.DateTimeFormat("en-US", {
                timeZone: "America/New_York",
                timeZoneName: "short"
            }).formatToParts(date);
            const tz = parts.find(p => p.type === "timeZoneName")?.value || "";
            return tz.includes("EDT");
        } catch (e) {
            const m = date.getUTCMonth() + 1;
            return m >= 4 && m <= 10;
        }
    }

    function getBjParts(nowMs) {
        const bj = new Date(nowMs + 8 * 3600 * 1000);
        return {
            year: bj.getUTCFullYear(),
            month: bj.getUTCMonth(),
            day: bj.getUTCDate(),
            dow: bj.getUTCDay(), // 0 Sun .. 6 Sat
            hour: bj.getUTCHours(),
            min: bj.getUTCMinutes(),
            sec: bj.getUTCSeconds()
        };
    }

    function bjTimeToMs(year, month, day, hour, min) {
        return Date.UTC(year, month, day, hour - 8, min, 0, 0);
    }

    function formatCountdown(ms) {
        if (ms <= 0) return "00:00:00";
        const totalSec = Math.floor(ms / 1000);
        const days = Math.floor(totalSec / 86400);
        const hrs = Math.floor((totalSec % 86400) / 3600);
        const mins = Math.floor((totalSec % 3600) / 60);
        const secs = totalSec % 60;
        const pad = (n) => String(n).padStart(2, "0");
        if (days > 0) return `${days}天 ${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
        return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
    }

    function computeRecurringNodes(nowMs) {
        const p = getBjParts(nowMs);

        // 1. 下一次加密 8H 资金费率结算 (00:00 / 08:00 / 16:00 UTC+8)
        let nextFundHour = 8;
        let nextFundDayOffset = 0;
        if (p.hour < 8) nextFundHour = 8;
        else if (p.hour < 16) nextFundHour = 16;
        else { nextFundHour = 0; nextFundDayOffset = 1; }
        const fundingMs = bjTimeToMs(p.year, p.month, p.day + nextFundDayOffset, nextFundHour, 0);

        // 2. 加密日线收线 (08:00 UTC+8)
        const dailyCloseOffset = p.hour >= 8 ? 1 : 0;
        const dailyCloseMs = bjTimeToMs(p.year, p.month, p.day + dailyCloseOffset, 8, 0);

        // 3. 美股常规盘开盘 (周一至周五，夏令时 21:30 / 冬令时 22:30 UTC+8)
        const dst = isUsDstNow(new Date(nowMs));
        const usOpenHour = dst ? 21 : 22;
        const usOpenMin = 30;
        let usOffset = 0;
        for (let i = 0; i <= 7; i++) {
            const candMs = bjTimeToMs(p.year, p.month, p.day + i, usOpenHour, usOpenMin);
            const candDow = new Date(candMs + 8 * 3600 * 1000).getUTCDay();
            if (candDow >= 1 && candDow <= 5 && candMs > nowMs) {
                usOffset = i;
                break;
            }
        }
        const usOpenMs = bjTimeToMs(p.year, p.month, p.day + usOffset, usOpenHour, usOpenMin);

        // 4. Deribit 期权周度交割 (每周五 16:00 UTC+8)
        let friOffset = (5 - p.dow + 7) % 7;
        let optMs = bjTimeToMs(p.year, p.month, p.day + friOffset, 16, 0);
        if (optMs <= nowMs) {
            optMs = bjTimeToMs(p.year, p.month, p.day + friOffset + 7, 16, 0);
        }

        return [
            { key: "funding", icon: "💸", label: "资金费率结算", sub: `${String(nextFundHour).padStart(2, "0")}:00 UTC+8`, targetMs: fundingMs, warnMs: 20 * 60 * 1000 },
            { key: "usopen", icon: "🇺🇸", label: `美股开盘 (${dst ? "夏令时" : "冬令时"})`, sub: `${usOpenHour}:30 UTC+8`, targetMs: usOpenMs, warnMs: 30 * 60 * 1000 },
            { key: "daily", icon: "🕯️", label: "加密日线收线", sub: "08:00 UTC+8", targetMs: dailyCloseMs, warnMs: 30 * 60 * 1000 },
            { key: "options", icon: "🎯", label: "周五期权交割", sub: "周五 16:00 UTC+8", targetMs: optMs, warnMs: 2 * 3600 * 1000 }
        ];
    }

    function normalizeEvent(ev) {
        const ts = Date.parse(ev.iso);
        const windowDays = Number.isFinite(Number(ev.windowDays)) ? Math.max(0.5, Number(ev.windowDays)) : (ev.custom ? 2 : 1);
        const stance = ["VOLATILE", "BEARISH", "NEUTRAL"].includes(String(ev.stance || "").toUpperCase())
            ? String(ev.stance).toUpperCase()
            : "VOLATILE";
        const symbolsRaw = String(ev.symbols || "ALL").trim().toUpperCase();
        return {
            ...ev,
            ts,
            windowDays,
            stance,
            symbols: symbolsRaw || "ALL",
            riskNote: String(ev.riskNote || "").trim() || DEFAULT_RISK_NOTE
        };
    }

    function getAllNormalizedEvents() {
        return BUILTIN_MACRO_EVENTS.concat(loadCustomMacroEvents())
            .map(normalizeEvent)
            .filter(ev => isFinite(ev.ts))
            .sort((a, b) => a.ts - b.ts);
    }

    function getUpcomingMacroEvents(nowMs) {
        return getAllNormalizedEvents().filter(ev => {
            const afterWindowMs = Math.max(2 * 3600 * 1000, ev.windowDays * 86400 * 1000);
            return ev.ts + afterWindowMs > nowMs;
        });
    }

    function matchEventToSymbol(ev, symObj) {
        if (!symObj) return true;
        const symMarket = String(symObj.market || "").toUpperCase() === "US" ? "US" : "CRYPTO";
        if (ev.market && ev.market !== "BOTH" && ev.market !== symMarket) {
            return false;
        }
        if (!ev.symbols || ev.symbols === "ALL") return true;

        const rawId = `${symObj.ticker || ""} ${symObj.bnSymbol || ""} ${symObj.label || ""}`.toUpperCase();
        const tokens = ev.symbols.split(/[,，/\s]+/).map(s => s.trim()).filter(Boolean);
        if (!tokens.length || tokens.includes("ALL")) return true;
        return tokens.some(tok => {
            if (tok === "AI" || tok === "AI链") return /(NVDA|SOXX|SMH|QQQ)/.test(rawId);
            if (tok === "韩股" || tok === "KR") return /(EWY|KORU|KOSPI)/.test(rawId);
            return rawId.includes(tok);
        });
    }

    // 供主图五关发令枪调用：返回当前标的处于生效窗口（±windowDays）内的事件风控标签
    window.getActiveEventFlagsForSymbol = function (symObj, nowMs = Date.now()) {
        const all = getAllNormalizedEvents();
        const hits = [];
        for (const ev of all) {
            const winMs = ev.windowDays * 86400 * 1000;
            if (nowMs < ev.ts - winMs || nowMs > ev.ts + winMs) continue;
            if (!matchEventToSymbol(ev, symObj)) continue;
            const stanceLabel = ev.stance === "BEARISH"
                ? "偏空重定价"
                : (ev.stance === "NEUTRAL" ? "中性观察" : "高波动");
            hits.push({
                id: ev.id,
                title: ev.title,
                symbols: ev.symbols,
                stance: ev.stance,
                stanceLabel,
                riskNote: ev.riskNote,
                ts: ev.ts,
                diffMs: ev.ts - nowMs,
                strictLock: ev.stance === "BEARISH" || ev.stance === "VOLATILE"
            });
        }
        hits.sort((a, b) => Math.abs(a.diffMs) - Math.abs(b.diffMs));
        return hits;
    };

    function formatBjDateTime(ts) {
        const d = new Date(ts + 8 * 3600 * 1000);
        const pad = (n) => String(n).padStart(2, "0");
        return `${d.getUTCMonth() + 1}/${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
    }

    window.getUpcomingMacroEventsList = function (limit = 4) {
        return getUpcomingMacroEvents(Date.now()).slice(0, limit);
    };

    window.toggleMacroCalendarDrawer = function (forceState) {
        const el = document.getElementById("macroCalendarDrawer");
        if (!el) return;
        const show = typeof forceState === "boolean" ? forceState : el.style.display === "none";
        if (show && typeof closeAllTopDrawers === "function") closeAllTopDrawers("macroCalendarDrawer");
        el.style.display = show ? "block" : "none";
        if (typeof syncTopDrawerBackdrop === "function") syncTopDrawerBackdrop();
        if (show) window.updateMacroClockUI();
    };

    window.addCustomMacroEvent = function () {
        const titleEl = document.getElementById("customMacroTitle");
        const timeEl = document.getElementById("customMacroTime");
        const marketEl = document.getElementById("customMacroMarket");
        const symEl = document.getElementById("customMacroSymbols");
        const stanceEl = document.getElementById("customMacroStance");
        const noteEl = document.getElementById("customMacroNote");

        const title = (titleEl?.value || "").trim();
        const rawTime = (timeEl?.value || "").trim();
        const market = marketEl?.value || "BOTH";
        const symbols = (symEl?.value || "").trim().toUpperCase() || "ALL";
        const stance = stanceEl?.value || "VOLATILE";
        const riskNote = (noteEl?.value || "").trim() || DEFAULT_RISK_NOTE;

        if (!title || !rawTime) {
            if (typeof showToast === "function") showToast("请填写事件名称与北京时间");
            return;
        }
        const iso = rawTime.length === 16 ? `${rawTime}:00+08:00` : `${rawTime}+08:00`;
        if (!isFinite(Date.parse(iso))) {
            if (typeof showToast === "function") showToast("时间格式无效");
            return;
        }
        const list = loadCustomMacroEvents();
        list.push({
            id: "cust_" + Date.now(),
            title,
            market,
            symbols,
            stance,
            windowDays: 2,
            riskNote,
            impact: stance === "NEUTRAL" ? "MED" : "HIGH",
            iso,
            custom: true
        });
        saveCustomMacroEvents(list);
        if (titleEl) titleEl.value = "";
        if (timeEl) timeEl.value = "";
        if (symEl) symEl.value = "";
        if (noteEl) noteEl.value = "";
        window.updateMacroClockUI();
        if (typeof showToast === "function") showToast(`🚨 已添加事件风控标签：${title}（生效窗口 ±2 天）`);
    };

    window.deleteCustomMacroEvent = function (id) {
        const list = loadCustomMacroEvents().filter(x => x.id !== id);
        saveCustomMacroEvents(list);
        window.updateMacroClockUI();
    };

    window.updateMacroClockUI = function () {
        const nowMs = Date.now();
        const nodes = computeRecurringNodes(nowMs);
        const events = getUpcomingMacroEvents(nowMs);

        // 顶部状态栏紧凑倒计时胶囊（优先高亮当前生效窗口内的事件风控标签）
        const badge = document.getElementById("btnMacroClockBadge");
        if (badge) {
            const activeNow = events.find(ev => Math.abs(ev.ts - nowMs) <= ev.windowDays * 86400 * 1000 && ev.stance !== "NEUTRAL");
            const nextMacro = events.find(ev => ev.ts > nowMs);
            const macroDiff = nextMacro ? (nextMacro.ts - nowMs) : Infinity;
            const nearestNode = nodes.slice().sort((a, b) => (a.targetMs - nowMs) - (b.targetMs - nowMs))[0];
            const nodeDiff = nearestNode ? (nearestNode.targetMs - nowMs) : Infinity;

            if (activeNow && activeNow.custom) {
                badge.textContent = `🚨 事件窗: ${activeNow.title.slice(0, 7)}`;
                badge.style.borderColor = "#ef4444";
                badge.style.color = "#f87171";
            } else if (nextMacro && macroDiff <= 24 * 3600 * 1000 && macroDiff > 0) {
                badge.textContent = `🚨 ${nextMacro.title.slice(0, 8)} ${formatCountdown(macroDiff)}`;
                badge.style.borderColor = "#ef4444";
                badge.style.color = "#f87171";
            } else if (activeNow) {
                badge.textContent = `⚠️ 余震窗: ${activeNow.title.slice(0, 7)}`;
                badge.style.borderColor = "#f59e0b";
                badge.style.color = "#fbbf24";
            } else if (nearestNode && nodeDiff <= nearestNode.warnMs) {
                badge.textContent = `⚡ ${nearestNode.label.slice(0, 4)} ${formatCountdown(nodeDiff)}`;
                badge.style.borderColor = "#f59e0b";
                badge.style.color = "#fbbf24";
            } else if (nearestNode) {
                badge.textContent = `⏱️ ${nearestNode.label.slice(0, 4)} ${formatCountdown(nodeDiff)}`;
                badge.style.borderColor = "var(--border-color)";
                badge.style.color = "var(--text-main)";
            }
        }

        const drawer = document.getElementById("macroCalendarDrawer");
        if (!drawer || drawer.style.display === "none") return;

        // 1. 渲染每日/每周固定盘口节点
        const nodesEl = document.getElementById("macroRecurringNodesGrid");
        if (nodesEl) {
            nodesEl.innerHTML = nodes.map(n => {
                const diff = n.targetMs - nowMs;
                const isSoon = diff <= n.warnMs;
                return `<div class="kpi-mini-box" style="border-color:${isSoon ? '#f59e0b' : 'var(--border-color)'};">
                    <div class="kpi-mini-label">${n.icon} ${n.label}</div>
                    <div class="kpi-mini-val" style="font-size:14px; color:${isSoon ? 'var(--neon-amber)' : 'var(--neon-cyan)'};">${formatCountdown(diff)}</div>
                    <div class="kpi-mini-sub">${n.sub}${isSoon ? " · ⚠️ 临近易插针" : ""}</div>
                </div>`;
            }).join("");
        }

        // 2. 渲染宏观核弹日历 & 事件风控标签列表
        const listEl = document.getElementById("macroEventsList");
        if (listEl) {
            if (!events.length) {
                listEl.innerHTML = `<div style="font-size:11px; color:var(--text-muted); padding:4px 0;">暂无未来或生效中的事件风控标签，可在下方手动添加（默认前后 ±2 天自动联动主图发令枪）。</div>`;
            } else {
                listEl.innerHTML = events.slice(0, 10).map(ev => {
                    const diff = ev.ts - nowMs;
                    const inWindow = Math.abs(diff) <= ev.windowDays * 86400 * 1000;
                    const isLive = diff <= 0;
                    const mTag = ev.market === "CRYPTO" ? "🪙 加密" : (ev.market === "US" ? "🇺🇸 美股" : "🌐 双市场");
                    const symTag = ev.symbols && ev.symbols !== "ALL"
                        ? `<span class="badge" style="padding:0 5px; font-size:10px; border-color:rgba(56,189,248,0.45); color:var(--neon-cyan);">${esc(ev.symbols)}</span>`
                        : "";
                    const stanceColor = ev.stance === "BEARISH" ? "#ef4444" : (ev.stance === "NEUTRAL" ? "#94a3b8" : "#f59e0b");
                    const stanceTxt = ev.stance === "BEARISH" ? "偏空重定价" : (ev.stance === "NEUTRAL" ? "中性" : "高波动");
                    const delBtn = ev.custom
                        ? `<button type="button" class="btn-sm" onclick="deleteCustomMacroEvent('${ev.id}')" style="padding:1px 5px; font-size:10px; color:#f87171;">✕</button>`
                        : "";
                    return `<div style="display:flex; flex-direction:column; gap:3px; padding:6px 8px; border-bottom:1px dashed var(--border-color); font-size:11px; ${inWindow ? "background:rgba(245,158,11,0.06); border-radius:6px;" : ""}">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                            <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                                <span class="badge" style="padding:0 5px; font-size:10px; border-color:${inWindow ? stanceColor : 'var(--border-color)'}; color:${inWindow ? stanceColor : 'var(--text-muted)'};">${mTag}</span>
                                ${symTag}
                                <span class="badge" style="padding:0 5px; font-size:10px; border-color:${stanceColor}66; color:${stanceColor};">${stanceTxt}</span>
                                <b style="color:var(--text-main);">${esc(ev.title)}</b>
                                <span style="color:var(--text-muted); font-family:monospace;">${formatBjDateTime(ev.ts)} (±${ev.windowDays}天)</span>
                            </div>
                            <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                                <span style="font-family:monospace; font-weight:800; color:${inWindow ? stanceColor : 'var(--neon-emerald)'};">${inWindow ? (isLive ? "🔥 生效余震窗" : `🔥 窗口 ${formatCountdown(diff)}`) : formatCountdown(diff)}</span>
                                ${delBtn}
                            </div>
                        </div>
                        <div style="font-size:10.5px; color:var(--text-muted); padding-left:2px;">🛡️ ${esc(ev.riskNote)}</div>
                    </div>`;
                }).join("");
            }
        }
    };
})();
