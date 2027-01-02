// 关键时间节点倒计时 & 宏观/除息/财报提前预警模块 (UTC+8 北京时间基准 · v123)
// 轻量零噪音：支持 T-3 ~ T-1 提前预警 + 当日红灯 + 标的定向 + 与主图五关发令枪联动自动收紧仓位

(function () {
    const CUSTOM_EVENTS_KEY = "quant_custom_macro_events_v1";
    const DEFAULT_RISK_NOTE = "事件窗口期：提高右侧结构确认门槛、维持轻仓侦察兵、不追现价";
    const EX_DIV_RISK_NOTE = "事件日定价调整 · 防跳空与费率畸变（提前核对除息价差与合约基差，切忌把除息跳空误判为破位）";

    // 内置经官方/发行商日历核验的高影响事件 (UTC+8)
    // 注：OKX 映射 ETF 合约在 symObj 中属于 OKX 市场，故 ETF 除息与财报统一设为 market: "BOTH" 以精确命中 EWY/KORU/QQQ/SOXX/SMH
    const BUILTIN_MACRO_EVENTS = [
        // ===== 1. 2027 Q1-Q2 宏观数据 & 央行决议（Fed / BLS / BOJ 官方排期，UTC+8） =====
        { id: "nfp_202701", category: "MACRO", title: "美国 12 月非农就业报告 (NFP)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-01-08T21:30:00+08:00", riskNote: "非农夜高波动，落地前收紧试探仓位，等收盘结构稳住再动" },
        { id: "cpi_202701", category: "MACRO", title: "美国 12 月 CPI 通胀数据", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-01-13T21:30:00+08:00", riskNote: "CPI 窗口期严禁重仓博弈，提前收紧试探仓位与杠杆" },
        { id: "ppi_202701", category: "MACRO", title: "美国 12 月 PPI 生产者物价", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "MED", iso: "2027-01-14T21:30:00+08:00", riskNote: DEFAULT_RISK_NOTE },
        { id: "boj_202701", category: "MACRO", title: "日本央行 BOJ 利率决议 (1/21–22)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-01-22T11:00:00+08:00", riskNote: "日本央行决议窗口，提前收紧试探仓位与杠杆，防日元波动外溢" },
        { id: "fomc_202701", category: "MACRO", title: "美联储 FOMC 利率决议 (1/26–27)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-01-28T03:00:00+08:00", riskNote: "议息前后 24H 易上下扫流动性，提前收紧试探仓位与杠杆预期" },

        { id: "nfp_202702", category: "MACRO", title: "美国 1 月非农就业报告 (NFP)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-02-05T21:30:00+08:00", riskNote: "非农夜高波动，落地前收紧试探仓位，等收盘结构稳住再动" },
        { id: "cpi_202702", category: "MACRO", title: "美国 1 月 CPI 通胀数据", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-02-11T21:30:00+08:00", riskNote: "CPI 窗口期严禁重仓博弈，提前收紧试探仓位与杠杆" },

        { id: "nfp_202703", category: "MACRO", title: "美国 2 月非农就业报告 (NFP)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-03-05T21:30:00+08:00", riskNote: "非农夜高波动，落地前收紧试探仓位，等收盘结构稳住再动" },
        { id: "cpi_202703", category: "MACRO", title: "美国 2 月 CPI 通胀数据", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-03-10T21:30:00+08:00", riskNote: "CPI 窗口期严禁重仓博弈，提前收紧试探仓位与杠杆" },
        { id: "fomc_202703", category: "MACRO", title: "美联储 FOMC 利率决议 + 点阵图 (3/16–17)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-03-18T02:00:00+08:00", riskNote: "含季度经济预测与点阵图，且同日叠加日本央行决议，极易双边扫针" },
        { id: "boj_202703", category: "MACRO", title: "日本央行 BOJ 利率决议 (3/17–18)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-03-18T11:00:00+08:00", riskNote: "紧接美联储议息后数小时公布，防日元与美股/BTC 联动剧震" },

        { id: "nfp_202704", category: "MACRO", title: "美国 3 月非农就业报告 (NFP · 夏令时)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-04-02T20:30:00+08:00", riskNote: "美股夏令时 20:30 公布，落地前收紧试探仓位" },
        { id: "cpi_202704", category: "MACRO", title: "美国 3 月 CPI 通胀数据", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-04-13T20:30:00+08:00", riskNote: "CPI 窗口期严禁重仓博弈，提前收紧试探仓位与杠杆" },
        { id: "boj_202704", category: "MACRO", title: "日本央行 BOJ 利率决议 + 展望报告 (4/27–28)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-04-28T11:00:00+08:00", riskNote: "含季度经济展望报告，防日元套息波动外溢" },
        { id: "fomc_202704", category: "MACRO", title: "美联储 FOMC 利率决议 (4/27–28)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-04-29T02:00:00+08:00", riskNote: "议息前后 24H 易上下扫流动性，提前收紧试探仓位与杠杆预期" },

        { id: "nfp_202705", category: "MACRO", title: "美国 4 月非农就业报告 (NFP)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-05-07T20:30:00+08:00", riskNote: "非农夜高波动，落地前收紧试探仓位，等收盘结构稳住再动" },
        { id: "cpi_202705", category: "MACRO", title: "美国 4 月 CPI 通胀数据", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-05-12T20:30:00+08:00", riskNote: "CPI 窗口期严禁重仓博弈，提前收紧试探仓位与杠杆" },

        { id: "nfp_202706", category: "MACRO", title: "美国 5 月非农就业报告 (NFP)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-06-04T20:30:00+08:00", riskNote: "非农夜高波动，落地前收紧试探仓位，等收盘结构稳住再动" },
        { id: "fomc_202706", category: "MACRO", title: "美联储 FOMC 利率决议 + 点阵图 (6/8–9)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-06-10T02:00:00+08:00", riskNote: "含季度点阵图，且当晚 20:30 紧接公布 5 月 CPI，严控杠杆防连环扫针" },
        { id: "cpi_202706", category: "MACRO", title: "美国 5 月 CPI 通胀数据 (紧接 FOMC)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-06-10T20:30:00+08:00", riskNote: "议息次晚叠加 CPI 双重催化，落地前维持轻仓" },
        { id: "boj_202706", category: "MACRO", title: "日本央行 BOJ 利率决议 (6/10–11)", market: "BOTH", symbols: "ALL", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-06-11T11:00:00+08:00", riskNote: "超级央行周收官，防日元与亚太科技股波动外溢" },

        // ===== 2. 芯片 / AI 龙头财报 & ETF 季度除息窗口 =====
        { id: "tsmc_q4_20270121", category: "EARNINGS", title: "台积电 TSMC Q4 财报与指引 (芯片/AI 龙头)", market: "BOTH", symbols: "AI,SOXX,SMH,NVDA,QQQ,EWY,KORU", stance: "VOLATILE", preWarnDays: 3, windowDays: 1, impact: "HIGH", iso: "2027-01-21T14:00:00+08:00", riskNote: "芯片/AI 龙头财报窗口，落地前收紧试探仓位与杠杆预期，防业绩缺口" },
        { id: "etf_q1_exdiv_202703", category: "EX_DIV", title: "QQQ / SOXX Q1 季度除息窗口 (核对发行商公告)", market: "BOTH", symbols: "QQQ,SOXX", stance: "VOLATILE", preWarnDays: 3, windowDays: 1.5, impact: "MED", iso: "2027-03-22T21:30:00+08:00", riskNote: EX_DIV_RISK_NOTE },
        { id: "etf_q2_exdiv_202706", category: "EX_DIV", title: "EWY / QQQ / SOXX 半年及季度除息窗口 (核对公告)", market: "BOTH", symbols: "EWY,KORU,QQQ,SOXX", stance: "VOLATILE", preWarnDays: 3, windowDays: 1.5, impact: "HIGH", iso: "2027-06-21T21:30:00+08:00", riskNote: EX_DIV_RISK_NOTE }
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
        const preWarnDays = Number.isFinite(Number(ev.preWarnDays)) ? Math.max(windowDays, Number(ev.preWarnDays)) : 3;
        const stance = ["VOLATILE", "BEARISH", "NEUTRAL"].includes(String(ev.stance || "").toUpperCase())
            ? String(ev.stance).toUpperCase()
            : "VOLATILE";
        const catRaw = String(ev.category || "").toUpperCase();
        const category = ["EX_DIV", "MACRO", "EARNINGS"].includes(catRaw)
            ? catRaw
            : (/除息|分红|分配|EX-DIV/i.test(String(ev.title || "")) ? "EX_DIV"
                : (/财报|业绩|EARNINGS/i.test(String(ev.title || "")) ? "EARNINGS" : "MACRO"));
        const symbolsRaw = String(ev.symbols || "ALL").trim().toUpperCase();
        return {
            ...ev,
            ts,
            category,
            preWarnDays,
            windowDays,
            stance,
            symbols: symbolsRaw || "ALL",
            riskNote: String(ev.riskNote || "").trim() || (category === "EX_DIV" ? EX_DIV_RISK_NOTE : DEFAULT_RISK_NOTE)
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

    function classifyEventPhase(ev, nowMs) {
        const diffMs = ev.ts - nowMs;
        const redBeforeMs = Math.min(24 * 3600 * 1000, ev.windowDays * 86400 * 1000);
        const postMs = ev.windowDays * 86400 * 1000;
        const preWarnMs = ev.preWarnDays * 86400 * 1000;

        if (diffMs <= redBeforeMs && diffMs >= -postMs) {
            const isPost = diffMs < 0;
            const phaseLabel = ev.category === "EX_DIV"
                ? (isPost ? "🔴 除息余震" : "🔴 除息日红灯")
                : (ev.category === "EARNINGS" ? (isPost ? "🔴 财报余震" : "🔴 财报窗口") : (isPost ? "⚠️ 余震窗" : "🚨 今日事件"));
            return { inScope: true, isPreWarn: false, isRedLight: true, daysBefore: 0, phaseLabel };
        }
        if (diffMs > redBeforeMs && diffMs <= preWarnMs) {
            const daysBefore = Math.max(1, Math.ceil(diffMs / 86400000));
            const phaseLabel = ev.category === "EX_DIV"
                ? `🟡 T-${daysBefore} 除息预警`
                : (ev.category === "EARNINGS" ? `🟡 T-${daysBefore} 财报预警` : `🟡 T-${daysBefore} 提前预警`);
            return { inScope: true, isPreWarn: true, isRedLight: false, daysBefore, phaseLabel };
        }
        return { inScope: false, isPreWarn: false, isRedLight: false, daysBefore: Math.ceil(diffMs / 86400000), phaseLabel: "" };
    }

    // 供主图五关发令枪调用：返回当前标的处于提前预警（T-3~T-1）或当日红灯/生效窗口内的事件标签
    window.getActiveEventFlagsForSymbol = function (symObj, nowMs = Date.now()) {
        const all = getAllNormalizedEvents();
        const hits = [];
        for (const ev of all) {
            const ph = classifyEventPhase(ev, nowMs);
            if (!ph.inScope) continue;
            if (!matchEventToSymbol(ev, symObj)) continue;
            const stanceLabel = ev.category === "EX_DIV"
                ? "除息定价调整"
                : (ev.stance === "BEARISH" ? "偏空重定价" : (ev.stance === "NEUTRAL" ? "中性观察" : "高波动"));
            hits.push({
                id: ev.id,
                category: ev.category,
                title: ev.title,
                symbols: ev.symbols,
                stance: ev.stance,
                stanceLabel,
                riskNote: ev.riskNote,
                ts: ev.ts,
                diffMs: ev.ts - nowMs,
                isPreWarn: ph.isPreWarn,
                phaseLabel: ph.phaseLabel,
                daysBefore: ph.daysBefore,
                strictLock: !ph.isPreWarn && (ev.stance === "BEARISH" || ev.stance === "VOLATILE")
            });
        }
        hits.sort((a, b) => {
            if (a.isPreWarn !== b.isPreWarn) return a.isPreWarn ? 1 : -1;
            if ((a.category === "EX_DIV") !== (b.category === "EX_DIV")) return a.category === "EX_DIV" ? -1 : 1;
            return Math.abs(a.diffMs) - Math.abs(b.diffMs);
        });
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
            preWarnDays: 3,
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
        if (typeof showToast === "function") showToast(`🚨 已添加事件预警：${title}（提前 T-3 预警 + ±2 天窗口）`);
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

        // 顶部状态栏紧凑预警胶囊：当日除息红灯 > 24H内高危事件 > T-3~T-1提前预警 > 余震窗 > 盘口常规倒计时
        const badge = document.getElementById("btnMacroClockBadge");
        if (badge) {
            const redExDivs = events.filter(ev => ev.category === "EX_DIV" && classifyEventPhase(ev, nowMs).isRedLight);
            const activeCustom = events.find(ev => ev.custom && classifyEventPhase(ev, nowMs).isRedLight && ev.stance !== "NEUTRAL");
            const next24h = events.find(ev => ev.ts > nowMs && (ev.ts - nowMs) <= 24 * 3600 * 1000 && ev.impact === "HIGH");
            const preWarnList = events
                .map(ev => ({ ev, ph: classifyEventPhase(ev, nowMs) }))
                .filter(x => x.ph.isPreWarn && (x.ev.category === "EX_DIV" || x.ev.category === "EARNINGS" || x.ev.impact === "HIGH"));
            const aftershock = events.find(ev => ev.ts <= nowMs && classifyEventPhase(ev, nowMs).isRedLight && ev.stance !== "NEUTRAL");
            const nearestNode = nodes.slice().sort((a, b) => (a.targetMs - nowMs) - (b.targetMs - nowMs))[0];
            const nodeDiff = nearestNode ? (nearestNode.targetMs - nowMs) : Infinity;

            if (redExDivs.length) {
                const syms = Array.from(new Set(redExDivs.map(e => String(e.symbols || "").split(",")[0]).filter(Boolean))).slice(0, 2).join("/");
                badge.textContent = `🔴 除息红灯: ${syms || "ETF"}`;
                badge.style.borderColor = "#ef4444";
                badge.style.color = "#f87171";
                badge.title = `ETF 除息/分配日红灯：${redExDivs.map(e => e.title).join(" | ")} — 事件日定价调整 · 防跳空与费率畸变`;
            } else if (activeCustom) {
                badge.textContent = `🚨 事件窗: ${activeCustom.title.slice(0, 7)}`;
                badge.style.borderColor = "#ef4444";
                badge.style.color = "#f87171";
            } else if (next24h) {
                badge.textContent = `🚨 ${next24h.title.slice(0, 8)} ${formatCountdown(next24h.ts - nowMs)}`;
                badge.style.borderColor = "#ef4444";
                badge.style.color = "#f87171";
            } else if (preWarnList.length) {
                const topPre = preWarnList[0];
                const shortLabel = topPre.ev.category === "EX_DIV"
                    ? `${String(topPre.ev.symbols || "").split(",")[0]}除息`
                    : topPre.ev.title.slice(0, 7);
                badge.textContent = `🟡 T-${topPre.ph.daysBefore}预警: ${shortLabel}`;
                badge.style.borderColor = "#f59e0b";
                badge.style.color = "#fbbf24";
                badge.title = `提前 ${topPre.ph.daysBefore} 天预警：${topPre.ev.title} (${formatBjDateTime(topPre.ev.ts)} UTC+8) · ${topPre.ev.riskNote}`;
            } else if (aftershock) {
                badge.textContent = `⚠️ 余震窗: ${aftershock.title.slice(0, 7)}`;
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

        // 2. 渲染 ETF 除息红灯 + 宏观央行 + 芯片/AI 龙头财报预警列表
        const listEl = document.getElementById("macroEventsList");
        if (listEl) {
            if (!events.length) {
                listEl.innerHTML = `<div style="font-size:11px; color:var(--text-muted); padding:4px 0;">暂无未来或生效中的事件风控标签，可在下方手动添加（默认 T-3 提前预警 + ±2 天窗口自动联动主图发令枪）。</div>`;
            } else {
                listEl.innerHTML = events.slice(0, 14).map(ev => {
                    const diff = ev.ts - nowMs;
                    const ph = classifyEventPhase(ev, nowMs);
                    const isRed = ph.isRedLight;
                    const isPre = ph.isPreWarn;
                    const catBadge = ev.category === "EX_DIV"
                        ? { txt: "📅 ETF除息", color: "#ef4444" }
                        : (ev.category === "EARNINGS" ? { txt: "💻 龙头财报", color: "#a855f7" } : { txt: "🏛️ 宏观央行", color: "#38bdf8" });
                    const symTag = ev.symbols && ev.symbols !== "ALL"
                        ? `<span class="badge" style="padding:0 5px; font-size:10px; border-color:rgba(56,189,248,0.45); color:var(--neon-cyan);">${esc(ev.symbols)}</span>`
                        : "";
                    const phaseColor = isRed ? "#ef4444" : (isPre ? "#f59e0b" : "var(--neon-emerald)");
                    const rowBg = isRed
                        ? "background:rgba(239,68,68,0.08); border-radius:6px;"
                        : (isPre ? "background:rgba(245,158,11,0.07); border-radius:6px;" : "");
                    const statusText = isRed
                        ? (diff <= 0 ? (ev.category === "EX_DIV" ? "🔴 除息日生效" : "🔥 生效余震窗") : `${ph.phaseLabel} · ${formatCountdown(diff)}`)
                        : (isPre ? `${ph.phaseLabel} · ${formatCountdown(diff)}` : formatCountdown(diff));
                    const delBtn = ev.custom
                        ? `<button type="button" class="btn-sm" onclick="deleteCustomMacroEvent('${ev.id}')" style="padding:1px 5px; font-size:10px; color:#f87171;">✕</button>`
                        : "";
                    return `<div style="display:flex; flex-direction:column; gap:3px; padding:6px 8px; border-bottom:1px dashed var(--border-color); font-size:11px; ${rowBg}">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                            <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                                <span class="badge" style="padding:0 5px; font-size:10px; border-color:${catBadge.color}66; color:${catBadge.color};">${catBadge.txt}</span>
                                ${symTag}
                                <b style="color:var(--text-main);">${esc(ev.title)}</b>
                                <span style="color:var(--text-muted); font-family:monospace;">${formatBjDateTime(ev.ts)} (提前T-${ev.preWarnDays}预警)</span>
                            </div>
                            <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                                <span style="font-family:monospace; font-weight:800; color:${phaseColor};">${statusText}</span>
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
