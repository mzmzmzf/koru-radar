// 《轻装见天地 · DAILY BRIEF》报刊编辑部风格一键高清长图生成模块
// 零外部依赖 · 原生 2x HiDPI Canvas 排版 · 直读 QUANT TERMINAL 实时数据

(function () {
    const META_KEY = "quant_daily_brief_meta_v1";
    const AVATAR_KEY = "quant_daily_brief_avatar_v1";
    const NEWS_KEY = "quant_daily_brief_news_v1";

    const PALETTE = {
        bg: "#F8F7F2",
        card: "#F1EFE6",
        rule: "#E2DDD1",
        ruleStrong: "#CFC8B8",
        ink: "#1C1917",
        inkSub: "#57534E",
        inkMuted: "#8C857B",
        red: "#B91C1C",
        green: "#15803D",
        gold: "#9A7B4F",
        goldBg: "#EFECE1"
    };

    const SERIF = '"Songti SC", "STSong", "Noto Serif SC", Georgia, "Times New Roman", serif';
    const SANS = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif';
    const MONO = '"SF Mono", Menlo, Monaco, Consolas, monospace';

    let avatarImgObj = null;
    let briefModalBuilt = false;

    function getTodayDateStr() {
        const now = new Date();
        const y = now.getFullYear();
        const m = String(now.getMonth() + 1).padStart(2, "0");
        const d = String(now.getDate()).padStart(2, "0");
        return `${y}.${m}.${d}`;
    }

    function loadMeta() {
        const today = getTodayDateStr();
        try {
            const raw = JSON.parse(localStorage.getItem(META_KEY) || "null");
            if (raw && typeof raw === "object") {
                let issueNo = Number(raw.issueNo) || 1;
                if (raw.lastDate && raw.lastDate !== today) {
                    issueNo += 1;
                }
                return { issueNo, lastDate: today, line1: raw.line1 || "", line2: raw.line2 || "", lineDate: raw.lineDate || "" };
            }
        } catch (_) {}
        return { issueNo: 1, lastDate: today, line1: "", line2: "", lineDate: "" };
    }

    function saveMeta(meta) {
        try { localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch (_) {}
    }

    function loadNews() {
        const today = getTodayDateStr();
        try {
            const raw = JSON.parse(localStorage.getItem(NEWS_KEY) || "null");
            if (raw && raw.date === today && Array.isArray(raw.items)) return raw.items;
        } catch (_) {}
        return [
            { tag: "美股", text: "", source: "" },
            { tag: "宏观", text: "", source: "" },
            { tag: "币圈", text: "", source: "" }
        ];
    }

    function saveNews(items) {
        try { localStorage.setItem(NEWS_KEY, JSON.stringify({ date: getTodayDateStr(), items })); } catch (_) {}
    }

    function loadAvatarDataUrl() {
        try { return localStorage.getItem(AVATAR_KEY) || ""; } catch (_) { return ""; }
    }

    function preloadAvatar(cb) {
        const url = loadAvatarDataUrl();
        if (!url) { avatarImgObj = null; if (cb) cb(); return; }
        const img = new Image();
        img.onload = () => { avatarImgObj = img; if (cb) cb(); };
        img.onerror = () => { avatarImgObj = null; if (cb) cb(); };
        img.src = url;
    }

    function fmtUsdPrice(p, dec) {
        const n = Number(p);
        if (!Number.isFinite(n) || n <= 0) return "--";
        if (typeof dec === "number") return "$" + n.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
        if (n >= 1000) return "$" + Math.round(n).toLocaleString("en-US");
        if (n >= 100) return "$" + n.toFixed(1);
        return "$" + n.toFixed(2);
    }

    function fmtPct(v, dec = 2) {
        const n = Number(v);
        if (!Number.isFinite(n)) return "--";
        return `${n >= 0 ? "+" : ""}${n.toFixed(dec)}%`;
    }

    function fmtFlowM(val) {
        const n = Number(val);
        if (!Number.isFinite(n)) return "--";
        const sign = n >= 0 ? "+" : "-";
        const abs = Math.abs(n);
        if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(2)}B`;
        return `${sign}$${abs.toFixed(abs >= 100 ? 0 : 1)}M`;
    }

    function fmtCnDollar(val) {
        const n = Number(val);
        if (!Number.isFinite(n) || n === 0) return "--";
        const abs = Math.abs(n);
        if (abs >= 1e12) return `$${(abs / 1e12).toFixed(2)}万亿`;
        if (abs >= 1e8) return `$${(abs / 1e8).toFixed(1)}亿`;
        if (abs >= 1e4) return `$${(abs / 1e4).toFixed(0)}万`;
        return `$${abs.toFixed(0)}`;
    }

    function getQuote(ids) {
        const qMap = typeof wlSidebarQuoteMap !== "undefined" ? wlSidebarQuoteMap : null;
        if (!qMap) return null;
        for (const id of ids) {
            if (qMap[id] && Number.isFinite(qMap[id].price)) return qMap[id];
        }
        return null;
    }

    function collectBriefData() {
        const intel = typeof window.getMacroIntelSnapshot === "function" ? (window.getMacroIntelSnapshot() || {}) : {};
        const micro = typeof window.getDerivativesMicrostructure === "function" ? (window.getDerivativesMicrostructure() || {}) : {};
        const etf = window.latestBtcEtfFlow || null;
        const flash = typeof window.evaluateFlashCrashAndKnifeRadar === "function" ? window.evaluateFlashCrashAndKnifeRadar() : null;
        const onchain = typeof window.getOnChainCapitalSnapshot === "function" ? window.getOnChainCapitalSnapshot() : null;
        const newsDoc = typeof window.getCrossMarketNewsSnapshot === "function" ? window.getCrossMarketNewsSnapshot() : null;
        const usRankSnap = typeof window.getUsRankSnapshot === "function" ? window.getUsRankSnapshot() : null;
        const macroEvents = typeof window.getUpcomingMacroEventsList === "function" ? window.getUpcomingMacroEventsList(4) : [];

        const btcQ = getQuote(["BN:BTCUSDC", "OKX:BTC", "BTCUSDC"]);
        const ethQ = getQuote(["BN:ETHUSDC", "OKX:ETH", "ETHUSDC"]);
        const zecQ = getQuote(["BN:ZECUSDC", "OKX:ZEC"]);
        const ewyQ = getQuote(["OKX:EWY", "US:EWY"]);
        const koruQ = getQuote(["OKX:KORU", "US:KORU"]);
        const qqqQ = getQuote(["OKX:QQQ", "US:QQQ"]);
        const nvdaQ = getQuote(["OKX:NVDA", "US:NVDA"]);
        const soxxQ = getQuote(["OKX:SOXX", "US:SOXX"]);
        const smhQ = getQuote(["OKX:SMH", "US:SMH"]);

        const longPct = (typeof latestBtcLongPct !== "undefined" && Number.isFinite(latestBtcLongPct)) ? latestBtcLongPct : null;
        const fundingPct = (typeof latestFundingRate !== "undefined" && Number.isFinite(latestFundingRate)) ? latestFundingRate * 100 : null;
        const cbPrem = (typeof window.coinbasePremiumPct === "number" && Number.isFinite(window.coinbasePremiumPct))
            ? window.coinbasePremiumPct
            : (Number.isFinite(intel.cbPremiumPct) ? intel.cbPremiumPct : null);
        const vix = (typeof window.liveVixValue !== "undefined" && Number.isFinite(window.liveVixValue) && window.liveVixValue > 0)
            ? window.liveVixValue
            : (Number.isFinite(Number(intel.vixPrice)) && Number(intel.vixPrice) > 0 ? Number(intel.vixPrice) : null);
        const vixChgPct = Number.isFinite(Number(intel.vixChgPct)) ? Number(intel.vixChgPct) : null;
        const brentPrice = Number.isFinite(Number(intel.brentPrice)) && Number(intel.brentPrice) > 0 ? Number(intel.brentPrice) : null;
        const brentChgPct = Number.isFinite(Number(intel.brentChgPct)) ? Number(intel.brentChgPct) : null;
        const wtiPrice = Number.isFinite(Number(intel.wtiPrice)) && Number(intel.wtiPrice) > 0 ? Number(intel.wtiPrice) : null;
        const wtiChgPct = Number.isFinite(Number(intel.wtiChgPct)) ? Number(intel.wtiChgPct) : null;
        const usdJpy = (typeof latestUsdJpy !== "undefined" && Number.isFinite(latestUsdJpy)) ? latestUsdJpy : null;
        const usdKrw = (typeof latestUsdKrw !== "undefined" && Number.isFinite(latestUsdKrw)) ? latestUsdKrw : null;

        const usTop3 = (usRankSnap && Array.isArray(usRankSnap.rows)) ? usRankSnap.rows.slice(0, 3) : [];

        // 自动生成默认的 TODAY 两行风控定调
        let autoLine1 = "市场结构观察中";
        if (longPct !== null) {
            if (longPct >= 68) autoLine1 = `多头极度拥挤 ${longPct.toFixed(1)}% 未出清`;
            else if (longPct >= 63) autoLine1 = `多头占比 ${longPct.toFixed(1)}% 触及警戒线`;
            else if (btcQ && Number.isFinite(btcQ.chgPct)) autoLine1 = `BTC 24H ${btcQ.chgPct >= 0 ? "涨" : "跌"} ${Math.abs(btcQ.chgPct).toFixed(2)}%`;
        } else if (btcQ && Number.isFinite(btcQ.chgPct)) {
            autoLine1 = `BTC 24H ${btcQ.chgPct >= 0 ? "上涨" : "回落"} ${Math.abs(btcQ.chgPct).toFixed(2)}%`;
        }

        let autoLine2 = "严格风控 · 等待右侧共振信号";
        if (etf && Number.isFinite(etf.latestM)) {
            if (etf.streak >= 2 && etf.streakDir === "out") {
                autoLine2 = `ETF 连续 ${etf.streak} 日净流出 (${fmtFlowM(etf.latestM)})`;
            } else if (etf.streak >= 2 && etf.streakDir === "in") {
                autoLine2 = `ETF 连续 ${etf.streak} 日净流入 (${fmtFlowM(etf.latestM)})`;
            } else {
                autoLine2 = `BTC ETF 单日 ${fmtFlowM(etf.latestM)} · 5日 ${fmtFlowM(etf.sum5M)}`;
            }
        } else if (vix !== null) {
            autoLine2 = `VIX ${vix.toFixed(2)} · 关注盘前宏观联动`;
        }

        // 市场温度定调标签
        let regimeTag = "→ 震荡观望";
        let regimeColor = PALETTE.inkSub;
        if (longPct !== null && longPct >= 65 && etf && etf.latestM < 0) {
            regimeTag = "↘ 拥挤防守";
            regimeColor = PALETTE.red;
        } else if (btcQ && Number.isFinite(btcQ.chgPct)) {
            if (btcQ.chgPct >= 2) { regimeTag = "↗ 偏强上行"; regimeColor = PALETTE.green; }
            else if (btcQ.chgPct <= -2) { regimeTag = "↘ 承压下行"; regimeColor = PALETTE.red; }
            else if (btcQ.chgPct < 0) { regimeTag = "↘ 温和下行"; regimeColor = PALETTE.inkSub; }
            else { regimeTag = "↗ 温和修复"; regimeColor = PALETTE.green; }
        }

        return {
            dateStr: getTodayDateStr(),
            btcQ, ethQ, zecQ, ewyQ, koruQ, qqqQ, nvdaQ, soxxQ, smhQ,
            intel, micro, etf, flash, onchain, newsDoc,
            longPct, fundingPct, cbPrem, vix, vixChgPct, brentPrice, brentChgPct, wtiPrice, wtiChgPct, usdJpy, usdKrw,
            usTop3, macroEvents,
            autoLine1, autoLine2, regimeTag, regimeColor
        };
    }

    function drawRoundedRect(ctx, x, y, w, h, r) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - r, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h - r);
        ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        ctx.lineTo(x + r, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - r);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
    }

    function drawAvatar(ctx, cx, cy, r) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        if (avatarImgObj) {
            const iw = avatarImgObj.naturalWidth || avatarImgObj.width;
            const ih = avatarImgObj.naturalHeight || avatarImgObj.height;
            const side = Math.min(iw, ih);
            const sx = (iw - side) / 2;
            const sy = (ih - side) / 2;
            ctx.drawImage(avatarImgObj, sx, sy, side, side, cx - r, cy - r, r * 2, r * 2);
        } else {
            ctx.fillStyle = PALETTE.ink;
            ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
            ctx.fillStyle = PALETTE.bg;
            ctx.font = `600 ${Math.round(r * 1.05)}px ${SERIF}`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText("轻", cx, cy + 1);
        }
        ctx.restore();
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.strokeStyle = PALETTE.ruleStrong;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
    }

    function drawLine(ctx, x1, y1, x2, y2, color = PALETTE.rule, width = 1) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.stroke();
        ctx.restore();
    }

    function fitText(ctx, text, maxW) {
        const s = String(text || "");
        if (ctx.measureText(s).width <= maxW) return s;
        let out = s;
        while (out.length > 1 && ctx.measureText(out + "…").width > maxW) {
            out = out.slice(0, -1);
        }
        return out + "…";
    }

    function renderBriefCanvas() {
        const canvas = document.getElementById("dailyBriefCanvas");
        if (!canvas) return;
        const data = collectBriefData();

        const issueInput = document.getElementById("briefIssueNo");
        const l1Input = document.getElementById("briefLine1");
        const l2Input = document.getElementById("briefLine2");

        const issueNum = Math.max(1, Number(issueInput?.value) || 1);
        const issueStr = "NO." + String(issueNum).padStart(3, "0");
        const line1 = (l1Input?.value || "").trim() || data.autoLine1;
        const line2 = (l2Input?.value || "").trim() || data.autoLine2;

        const newsItems = [0, 1, 2].map(i => ({
            tag: (document.getElementById(`briefNewsTag${i}`)?.value || "").trim() || ["美股", "宏观", "币圈"][i],
            text: (document.getElementById(`briefNewsText${i}`)?.value || "").trim(),
            source: (document.getElementById(`briefNewsSrc${i}`)?.value || "").trim()
        })).filter(it => it.text.length > 0);

        // 动态计算画布总高度（逻辑宽度 750px，2x 导出 = 1500px）
        const W = 750;
        const PAD = 34;
        const CONTENT_W = W - PAD * 2;
        const newsHeight = newsItems.length > 0 ? (34 + newsItems.length * 54 + 14) : 0;
        const calRows = Math.min(4, Math.max(1, data.macroEvents.length));
        const calHeight = 32 + calRows * 24 + 18;
        const H = 685 + newsHeight + calHeight + 66;

        const DPR = 2;
        canvas.width = W * DPR;
        canvas.height = H * DPR;
        canvas.style.width = "100%";
        canvas.style.height = "auto";

        const ctx = canvas.getContext("2d");
        ctx.scale(DPR, DPR);
        ctx.textBaseline = "alphabetic";

        // 纸张底色
        ctx.fillStyle = PALETTE.bg;
        ctx.fillRect(0, 0, W, H);

        // ==================== 1. 报头期号区 ====================
        let y = 38;
        ctx.fillStyle = PALETTE.gold;
        ctx.font = `600 18px ${SERIF}`;
        ctx.textAlign = "left";
        ctx.fillText("L I G H T  &  F R E E   ·   D A I L Y   B R I E F", PAD, y);

        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = `400 11.5px ${SANS}`;
        ctx.fillText("轻装见天地  ·  币圈  ·  美股  ·  每日风控简报", PAD, y + 20);

        // 右上角头像 + 日期 + 期号
        ctx.textAlign = "right";
        ctx.fillStyle = PALETTE.ink;
        ctx.font = `600 15px ${SERIF}`;
        ctx.fillText(data.dateStr, W - PAD, y);
        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = `500 11px ${MONO}`;
        ctx.fillText(`${issueStr} · UTC+8`, W - PAD, y + 18);
        drawAvatar(ctx, W - PAD - 136, y + 4, 15);

        y += 34;
        drawLine(ctx, PAD, y, W - PAD, y, PALETTE.ruleStrong, 1);

        // ==================== 2. TODAY 核心定调 ====================
        y += 22;
        drawRoundedRect(ctx, PAD, y - 13, 52, 18, 3);
        ctx.fillStyle = PALETTE.goldBg;
        ctx.fill();
        ctx.strokeStyle = PALETTE.ruleStrong;
        ctx.lineWidth = 0.8;
        ctx.stroke();

        ctx.textAlign = "center";
        ctx.fillStyle = PALETTE.gold;
        ctx.font = `600 9.5px ${MONO}`;
        ctx.fillText("TODAY", PAD + 26, y - 1);

        y += 34;
        ctx.textAlign = "left";
        ctx.fillStyle = PALETTE.ink;
        ctx.font = `600 26px ${SERIF}`;
        ctx.fillText(fitText(ctx, line1, CONTENT_W), PAD, y);

        y += 34;
        ctx.fillText(fitText(ctx, line2, CONTENT_W), PAD, y);

        // ==================== 3. 主锚点大数字区 ====================
        y += 28;
        const mcapVal = Number(data.intel?.totalMcapUsd);
        const mcapChg = Number(data.intel?.totalMcapChg24hPct);
        const btcDom = Number(data.intel?.btcDomPct);
        const domParts = ["BTC / USD"];
        if (Number.isFinite(mcapVal) && mcapVal > 0) {
            domParts.push(`总市值 $${(mcapVal / 1e12).toFixed(2)}T${Number.isFinite(mcapChg) ? ` (${mcapChg >= 0 ? "+" : ""}${mcapChg.toFixed(1)}%)` : ""}`);
        }
        if (Number.isFinite(btcDom) && btcDom > 0) {
            domParts.push(`BTC.D ${btcDom.toFixed(1)}%`);
        }
        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = `500 11px ${MONO}`;
        ctx.fillText(domParts.join("  ·  "), PAD, y);

        const btcPriceStr = data.btcQ ? fmtUsdPrice(data.btcQ.price, 0) : "--";
        const btcChgStr = data.btcQ ? fmtPct(data.btcQ.chgPct) : "--";
        const btcChgColor = (data.btcQ && data.btcQ.chgPct > 0) ? PALETTE.green : ((data.btcQ && data.btcQ.chgPct < 0) ? PALETTE.red : PALETTE.inkMuted);

        ctx.fillStyle = PALETTE.ink;
        ctx.font = `700 46px ${SERIF}`;
        ctx.fillText(btcPriceStr, PAD, y + 48);

        ctx.fillStyle = btcChgColor;
        ctx.font = `600 14px ${MONO}`;
        ctx.fillText(btcChgStr, PAD, y + 70);

        // 右侧三枚横向小锚点：ETH / OKX多空比 / 盘面定调
        const m1X = PAD + 228;
        const m2X = PAD + 365;
        const m3X = PAD + 515;

        // ETH
        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = `500 11px ${SANS}`;
        ctx.fillText("ETH", m1X, y + 12);
        ctx.fillStyle = PALETTE.ink;
        ctx.font = `700 24px ${SERIF}`;
        ctx.fillText(data.ethQ ? fmtUsdPrice(data.ethQ.price, 0) : "--", m1X, y + 42);
        const ethChgColor = (data.ethQ && data.ethQ.chgPct > 0) ? PALETTE.green : ((data.ethQ && data.ethQ.chgPct < 0) ? PALETTE.red : PALETTE.inkMuted);
        ctx.fillStyle = ethChgColor;
        ctx.font = `600 12px ${MONO}`;
        ctx.fillText(data.ethQ ? fmtPct(data.ethQ.chgPct) : "--", m1X, y + 62);

        // 全网/OKX 多头占比 vs 63% 红线
        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = `500 11px ${SANS}`;
        ctx.fillText("多头占比 (红线63%)", m2X, y + 12);
        ctx.fillStyle = (data.longPct !== null && data.longPct >= 63) ? PALETTE.red : PALETTE.ink;
        ctx.font = `700 24px ${SERIF}`;
        ctx.fillText(data.longPct !== null ? `${data.longPct.toFixed(1)}%` : "--", m2X, y + 42);
        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = `500 11.5px ${SANS}`;
        ctx.fillText(data.longPct !== null ? (data.longPct >= 63 ? "超过拥挤红线" : "处于安全区间") : "等待同步", m2X, y + 62);

        // 盘面定调
        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = `500 11px ${SANS}`;
        ctx.fillText("风控定调", m3X, y + 12);
        ctx.fillStyle = data.regimeColor;
        ctx.font = `700 22px ${SERIF}`;
        ctx.fillText(data.regimeTag, m3X, y + 42);
        let flashTxt = "四层隔离 · 宁缺毋滥";
        if (data.flash && Array.isArray(data.flash.lamps)) {
            const warnCnt = data.flash.lamps.filter(l => l.level !== "ok").length;
            const dangerCnt = data.flash.lamps.filter(l => l.level === "danger").length;
            flashTxt = dangerCnt > 0
                ? `闪崩预警 ${warnCnt}/4 项亮灯`
                : (warnCnt > 0 ? `轻度脆弱 ${warnCnt}/4 项预警` : "微观结构 0/4 正常");
        }
        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = `500 11.5px ${SANS}`;
        ctx.fillText(flashTxt, m3X, y + 62);

        y += 90;
        drawLine(ctx, PAD, y, W - PAD, y, PALETTE.rule, 1);

        // ==================== 4. 三栏高密度核心矩阵 ====================
        const colTop = y + 18;
        const colGap = 20;
        const colW = (CONTENT_W - colGap * 2) / 3;
        const c1X = PAD;
        const c2X = PAD + colW + colGap;
        const c3X = PAD + (colW + colGap) * 2;
        const colBot = colTop + 216;

        // 两条竖向极细分割线
        drawLine(ctx, c2X - colGap / 2, colTop, c2X - colGap / 2, colBot, PALETTE.rule, 1);
        drawLine(ctx, c3X - colGap / 2, colTop, c3X - colGap / 2, colBot, PALETTE.rule, 1);

        // --- 左栏：情绪与拥挤度 ---
        let cy = colTop + 10;
        ctx.fillStyle = PALETTE.gold;
        ctx.font = `600 11px ${SANS}`;
        ctx.textAlign = "left";
        ctx.fillText("情绪与拥挤度", c1X, cy);

        cy += 24;
        const longRatio = (data.longPct !== null && data.longPct > 0 && data.longPct < 100)
            ? (data.longPct / (100 - data.longPct)).toFixed(2)
            : "--";
        ctx.fillStyle = PALETTE.ink;
        ctx.font = `500 13px ${SANS}`;
        ctx.fillText("合约多空比", c1X, cy);
        ctx.textAlign = "right";
        ctx.font = `700 14px ${MONO}`;
        ctx.fillText(longRatio, c1X + colW, cy);

        // 多空进度条
        cy += 11;
        const barW = colW;
        const longFrac = data.longPct !== null ? Math.min(0.95, Math.max(0.05, data.longPct / 100)) : 0.5;
        ctx.fillStyle = PALETTE.green;
        ctx.fillRect(c1X, cy, barW * longFrac, 3.5);
        ctx.fillStyle = PALETTE.red;
        ctx.fillRect(c1X + barW * longFrac, cy, barW * (1 - longFrac), 3.5);

        cy += 18;
        ctx.textAlign = "left";
        ctx.fillStyle = PALETTE.inkSub;
        ctx.font = `400 11px ${SANS}`;
        const shortPct = data.longPct !== null ? (100 - data.longPct).toFixed(1) : "--";
        ctx.fillText(data.longPct !== null ? `多 ${data.longPct.toFixed(1)}% · 空 ${shortPct}%` : "等待多空数据", c1X, cy);
        ctx.textAlign = "right";
        ctx.fillStyle = (data.longPct !== null && data.longPct >= 63) ? PALETTE.red : PALETTE.green;
        ctx.font = `600 11px ${SANS}`;
        ctx.fillText(data.longPct !== null ? (data.longPct >= 68 ? "极多" : (data.longPct >= 63 ? "偏挤" : "均衡")) : "--", c1X + colW, cy);

        // 大户持仓比 vs 散户劈叉（无交易所名称）
        cy += 24;
        ctx.textAlign = "left";
        ctx.fillStyle = PALETTE.inkSub;
        ctx.font = `400 12.5px ${SANS}`;
        ctx.fillText("大户持仓比", c1X, cy);
        ctx.textAlign = "right";
        const wRatio = Number(data.micro?.whaleRatio);
        const wCol = Number.isFinite(wRatio) ? (wRatio < 1 ? PALETTE.red : (wRatio > 1.2 ? PALETTE.green : PALETTE.ink)) : PALETTE.inkMuted;
        ctx.fillStyle = wCol;
        ctx.font = `700 12.5px ${MONO}`;
        const wTag = Number.isFinite(wRatio) ? (wRatio < 0.95 ? " 偏空" : (wRatio > 1.25 ? " 偏多" : " 中性")) : "";
        ctx.fillText(Number.isFinite(wRatio) ? `${wRatio.toFixed(2)}${wTag}` : "--", c1X + colW, cy);

        // 币本位 OI（BTC 枚数 + 24H 变动）
        cy += 23;
        ctx.textAlign = "left";
        ctx.fillStyle = PALETTE.inkSub;
        ctx.font = `400 12.5px ${SANS}`;
        ctx.fillText("币本位 OI", c1X, cy);
        ctx.textAlign = "right";
        const oiBtc = Number(data.micro?.oiBtc);
        const oi24Pct = Number(data.micro?.oi24hDeltaPct);
        let oiTxt = Number.isFinite(data.intel.oiUsd) ? fmtCnDollar(data.intel.oiUsd) : "--";
        if (Number.isFinite(oiBtc) && oiBtc > 0) {
            const kStr = oiBtc >= 10000 ? `${(oiBtc / 1000).toFixed(1)}K` : Math.round(oiBtc).toLocaleString("en-US");
            const dStr = Number.isFinite(oi24Pct) ? ` (${oi24Pct >= 0 ? "+" : ""}${oi24Pct.toFixed(1)}%)` : "";
            oiTxt = `${kStr} BTC${dStr}`;
        }
        ctx.fillStyle = PALETTE.ink;
        ctx.font = `600 12px ${MONO}`;
        ctx.fillText(oiTxt, c1X + colW, cy);

        // 主动买卖 / 永续基差
        cy += 23;
        ctx.textAlign = "left";
        ctx.fillStyle = PALETTE.inkSub;
        ctx.font = `400 12.5px ${SANS}`;
        ctx.fillText("主动吃单 / 基差", c1X, cy);
        ctx.textAlign = "right";
        const tSell = Number(data.micro?.takerSellPct12h);
        const tBuy = Number(data.micro?.takerBuyPct12h);
        const basis = Number(data.micro?.basisBps);
        const tPart = Number.isFinite(tSell) && Number.isFinite(tBuy)
            ? (tSell >= 50 ? `卖${tSell.toFixed(1)}%` : `买${tBuy.toFixed(1)}%`)
            : "--";
        const bPart = Number.isFinite(basis) ? `${basis >= 0 ? "+" : ""}${basis.toFixed(1)}bp` : "--";
        ctx.fillStyle = Number.isFinite(tSell) && tSell >= 51 ? PALETTE.red : (Number.isFinite(tBuy) && tBuy >= 51 ? PALETTE.green : PALETTE.ink);
        ctx.font = `600 11.5px ${MONO}`;
        ctx.fillText(`${tPart} · ${bPart}`, c1X + colW, cy);

        // 资金费率 + 汇率总阀
        cy += 23;
        ctx.textAlign = "left";
        ctx.fillStyle = PALETTE.inkSub;
        ctx.font = `400 12px ${SANS}`;
        ctx.fillText("8H 费率 · JPY/KRW", c1X, cy);
        ctx.textAlign = "right";
        ctx.fillStyle = PALETTE.ink;
        ctx.font = `600 11.5px ${MONO}`;
        const frVal = data.fundingPct !== null ? data.fundingPct : (Number.isFinite(data.micro?.fundingPct) ? data.micro.fundingPct : null);
        const frShort = frVal !== null ? `${frVal >= 0 ? "+" : ""}${frVal.toFixed(3)}%` : "--";
        ctx.fillText(`${frShort} · ${data.usdJpy ? data.usdJpy.toFixed(0) : "--"}/${data.usdKrw ? Math.round(data.usdKrw) : "--"}`, c1X + colW, cy);

        // 风控纪律提示
        cy += 22;
        ctx.textAlign = "left";
        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = `400 10.5px ${SANS}`;
        ctx.fillText("底仓物理锁死 · 顺势浮盈才加仓", c1X, cy);
        ctx.fillText("多单等 4H CHoCH + Long%<63%", c1X, cy + 15);

        // --- 中栏：ETF 与资金流向 ---
        cy = colTop + 10;
        ctx.fillStyle = PALETTE.gold;
        ctx.font = `600 11px ${SANS}`;
        ctx.textAlign = "left";
        ctx.fillText("ETF 与资金流向", c2X, cy);

        const drawKv = (x, rowY, label, val, color = PALETTE.ink) => {
            ctx.textAlign = "left";
            ctx.fillStyle = PALETTE.inkSub;
            ctx.font = `400 12.5px ${SANS}`;
            ctx.fillText(label, x, rowY);
            ctx.textAlign = "right";
            ctx.fillStyle = color;
            ctx.font = `700 13px ${MONO}`;
            ctx.fillText(val, x + colW, rowY);
        };

        const etf1 = data.etf ? fmtFlowM(data.etf.latestM) : "--";
        const etf1Col = data.etf ? (data.etf.latestM >= 0 ? PALETTE.green : PALETTE.red) : PALETTE.inkMuted;
        const etf5 = data.etf ? fmtFlowM(data.etf.sum5M) : "--";
        const etf5Col = data.etf ? (data.etf.sum5M >= 0 ? PALETTE.green : PALETTE.red) : PALETTE.inkMuted;
        const etf10 = data.etf ? fmtFlowM(data.etf.sum10M) : "--";
        const etf10Col = data.etf ? (data.etf.sum10M >= 0 ? PALETTE.green : PALETTE.red) : PALETTE.inkMuted;
        const etfCum = data.etf ? fmtFlowM(data.etf.cumM) : "--";
        const cbStr = data.cbPrem !== null ? `${data.cbPrem >= 0 ? "+" : ""}${data.cbPrem.toFixed(3)}%` : "--";
        const cbCol = data.cbPrem !== null ? (data.cbPrem >= 0 ? PALETTE.green : PALETTE.red) : PALETTE.inkMuted;

        drawKv(c2X, cy + 26, `ETF 日净流${data.etf?.date ? "(" + data.etf.date.slice(5) + ")" : ""}`, etf1, etf1Col);
        drawKv(c2X, cy + 54, "ETF 5日累计", etf5, etf5Col);
        drawKv(c2X, cy + 82, "ETF 10日累计", etf10, etf10Col);
        drawKv(c2X, cy + 110, "历史累计总流入", etfCum, PALETTE.ink);
        drawKv(c2X, cy + 138, "北美现货溢价", cbStr, cbCol);

        ctx.textAlign = "left";
        const oc = data.onchain;
        if (oc && oc.quadKey) {
            const qCol = oc.quadKey === "true_inflow" ? PALETTE.green : (oc.quadKey === "true_outflow" ? PALETTE.red : PALETTE.gold);
            ctx.fillStyle = qCol;
            ctx.font = `600 10.5px ${SANS}`;
            ctx.fillText(`链上四象限: ${oc.quadLabel}`, c2X, cy + 168);
            ctx.fillStyle = PALETTE.inkMuted;
            ctx.font = `400 10.5px ${SANS}`;
            const btc7 = Number.isFinite(oc.btcNet7d) ? `BTC ${oc.btcNet7d >= 0 ? "+" : ""}${oc.btcNet7d.toLocaleString()}` : "BTC --";
            const u7 = Number.isFinite(oc.stableNet7dB) ? `U ${oc.stableNet7dB >= 0 ? "+" : ""}$${oc.stableNet7dB.toFixed(2)}B` : "U --";
            ctx.fillText(`四大所7D: ${btc7} · ${u7}`, c2X, cy + 184);
        } else {
            ctx.fillStyle = PALETTE.inkMuted;
            ctx.font = `400 10.5px ${SANS}`;
            const streakTxt = data.etf && data.etf.streak >= 2
                ? `当前连续净${data.etf.streakDir === "in" ? "流入" : "流出"} ${data.etf.streak} 个交易日`
                : "数据源: Farside Investors";
            ctx.fillText(streakTxt, c2X, cy + 168);
            ctx.fillText(Number.isFinite(data.intel.mnav) ? `MSTR mNAV 溢价: ${data.intel.mnav.toFixed(2)}x` : "北美机构承接与溢价监控", c2X, cy + 184);
        }

        // --- 右栏：美股成交额 Top 3 & 宏观 ---
        cy = colTop + 10;
        ctx.fillStyle = PALETTE.gold;
        ctx.font = `600 11px ${SANS}`;
        ctx.textAlign = "left";
        ctx.fillText("美股成交额 Top 3 & 宏观", c3X, cy);

        if (data.usTop3.length > 0) {
            data.usTop3.forEach((row, idx) => {
                const ry = cy + 26 + idx * 28;
                const tk = String(row.f12 || "").toUpperCase();
                const chg = Number(row.f3);
                const amt = fmtCnDollar(row.f6);
                ctx.textAlign = "left";
                ctx.fillStyle = PALETTE.inkMuted;
                ctx.font = `600 11px ${MONO}`;
                ctx.fillText(`${idx + 1}.`, c3X, ry);
                ctx.fillStyle = PALETTE.ink;
                ctx.font = `700 12.5px ${MONO}`;
                ctx.fillText(tk, c3X + 18, ry);
                ctx.textAlign = "right";
                ctx.fillStyle = PALETTE.ink;
                ctx.font = `600 12px ${MONO}`;
                ctx.fillText(amt, c3X + colW - 56, ry);
                ctx.fillStyle = Number.isFinite(chg) ? (chg >= 0 ? PALETTE.green : PALETTE.red) : PALETTE.inkMuted;
                ctx.font = `600 11.5px ${MONO}`;
                ctx.fillText(Number.isFinite(chg) ? fmtPct(chg, 1) : "--", c3X + colW, ry);
            });
        } else {
            ctx.fillStyle = PALETTE.inkMuted;
            ctx.font = `400 11.5px ${SANS}`;
            ctx.fillText("点击「刷新数据」同步美股成交榜", c3X, cy + 32);
        }

        drawLine(ctx, c3X, cy + 104, c3X + colW, cy + 104, PALETTE.rule, 0.8);
        drawKv(c3X, cy + 124, "美元指数 DXY", Number.isFinite(data.intel.dxyPrice) ? data.intel.dxyPrice.toFixed(2) : "--", PALETTE.ink);
        drawKv(c3X, cy + 148, "美债 10Y 收益率", Number.isFinite(data.intel.us10yYield) ? `${data.intel.us10yYield.toFixed(2)}%` : "--", PALETTE.ink);
        drawKv(c3X, cy + 172, "恐慌指数 VIX", data.vix !== null ? data.vix.toFixed(2) : "--", data.vix !== null && data.vix >= 20 ? PALETTE.red : PALETTE.ink);
        const brentHot = (data.brentPrice !== null && data.brentPrice >= 95) || (data.brentChgPct !== null && data.brentChgPct >= 4);
        const brentKvTxt = data.brentPrice !== null ? `$${data.brentPrice.toFixed(2)}${data.brentChgPct !== null ? ` ${fmtPct(data.brentChgPct, 1)}` : ""}` : "--";
        drawKv(c3X, cy + 196, "布伦特原油", brentKvTxt, brentHot ? PALETTE.red : PALETTE.ink);

        y = colBot + 16;
        drawLine(ctx, PAD, y, W - PAD, y, PALETTE.rule, 1);

        // ==================== 5. 底部两排跨市场核心资产条 ====================
        y += 20;
        const stripRow1 = [
            { label: "NVDA", val: data.nvdaQ ? fmtUsdPrice(data.nvdaQ.price, 2) : "--", chg: data.nvdaQ?.chgPct },
            { label: "QQQ", val: data.qqqQ ? fmtUsdPrice(data.qqqQ.price, 2) : "--", chg: data.qqqQ?.chgPct },
            { label: "EWY (韩国)", val: data.ewyQ ? fmtUsdPrice(data.ewyQ.price, 2) : "--", chg: data.ewyQ?.chgPct },
            { label: "KORU (3x)", val: data.koruQ ? fmtUsdPrice(data.koruQ.price, 2) : "--", chg: data.koruQ?.chgPct },
            { label: "SOXX", val: data.soxxQ ? fmtUsdPrice(data.soxxQ.price, 2) : "--", chg: data.soxxQ?.chgPct },
            { label: "SMH", val: data.smhQ ? fmtUsdPrice(data.smhQ.price, 2) : "--", chg: data.smhQ?.chgPct }
        ];
        const stripRow2 = [
            { label: "MSTR", val: Number.isFinite(data.intel.mstrPrice) ? fmtUsdPrice(data.intel.mstrPrice, 2) : "--", chg: data.intel.mstrChgPct },
            { label: "ZEC", val: data.zecQ ? fmtUsdPrice(data.zecQ.price, 2) : "--", chg: data.zecQ?.chgPct },
            { label: "DXY", val: Number.isFinite(data.intel.dxyPrice) ? data.intel.dxyPrice.toFixed(2) : "--", chg: data.intel.dxyChgPct },
            { label: "US10Y", val: Number.isFinite(data.intel.us10yYield) ? `${data.intel.us10yYield.toFixed(2)}%` : "--", chg: data.intel.us10yChgPct },
            { label: "VIX", val: data.vix !== null ? data.vix.toFixed(2) : "--", chg: data.vixChgPct },
            { label: "Brent 原油", val: data.brentPrice !== null ? fmtUsdPrice(data.brentPrice, 2) : "--", chg: data.brentChgPct }
        ];

        const cellW = CONTENT_W / 6;
        [stripRow1, stripRow2].forEach((row, rIdx) => {
            const ry = y + rIdx * 52;
            row.forEach((item, cIdx) => {
                const cx = PAD + cIdx * cellW;
                ctx.textAlign = "left";
                ctx.fillStyle = PALETTE.inkMuted;
                ctx.font = `500 10.5px ${SANS}`;
                ctx.fillText(item.label, cx, ry);

                ctx.fillStyle = PALETTE.ink;
                ctx.font = `700 14px ${SERIF}`;
                ctx.fillText(item.val, cx, ry + 19);

                if (Number.isFinite(item.chg)) {
                    ctx.fillStyle = item.chg >= 0 ? PALETTE.green : PALETTE.red;
                    ctx.font = `600 10.5px ${MONO}`;
                    ctx.fillText(fmtPct(item.chg, 2), cx, ry + 34);
                }
            });
        });

        y += 104;
        drawLine(ctx, PAD, y, W - PAD, y, PALETTE.rule, 1);

        // ==================== 6. 今日热点 (可选 0-3 条) ====================
        if (newsItems.length > 0) {
            y += 22;
            ctx.textAlign = "left";
            ctx.fillStyle = PALETTE.gold;
            ctx.font = `600 11px ${SANS}`;
            ctx.fillText("今日热点", PAD, y);
            y += 14;

            newsItems.forEach((item, idx) => {
                const numStr = String(idx + 1).padStart(2, "0");
                drawRoundedRect(ctx, PAD, y, 22, 18, 3);
                ctx.fillStyle = PALETTE.card;
                ctx.fill();
                ctx.textAlign = "center";
                ctx.fillStyle = PALETTE.gold;
                ctx.font = `600 10px ${MONO}`;
                ctx.fillText(numStr, PAD + 11, y + 12.5);

                ctx.textAlign = "left";
                ctx.fillStyle = PALETTE.inkMuted;
                ctx.font = `500 10.5px ${SANS}`;
                ctx.fillText(item.tag, PAD + 30, y + 12.5);

                ctx.fillStyle = PALETTE.ink;
                ctx.font = `600 13.5px ${SANS}`;
                ctx.fillText(fitText(ctx, item.text, CONTENT_W - 30), PAD + 30, y + 32);

                if (item.source) {
                    ctx.fillStyle = PALETTE.inkMuted;
                    ctx.font = `400 10.5px ${SANS}`;
                    ctx.fillText(item.source, PAD + 30, y + 47);
                }
                y += 54;
            });
            y += 4;
            drawLine(ctx, PAD, y, W - PAD, y, PALETTE.rule, 1);
        }

        // ==================== 7. 本周宏观关注 ====================
        y += 22;
        ctx.textAlign = "left";
        ctx.fillStyle = PALETTE.gold;
        ctx.font = `600 11px ${SANS}`;
        ctx.fillText("近期宏观日历", PAD, y);

        const weekDays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
        if (data.macroEvents.length > 0) {
            data.macroEvents.slice(0, 4).forEach((ev, idx) => {
                const ey = y + 22 + idx * 24;
                const d = new Date(ev.ts || ev.iso);
                const md = `${d.getMonth() + 1}/${d.getDate()} ${weekDays[d.getDay()]}`;
                const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
                ctx.fillStyle = PALETTE.inkMuted;
                ctx.font = `500 11.5px ${MONO}`;
                ctx.fillText(`${md} ${hm}`, PAD, ey);

                ctx.fillStyle = PALETTE.ink;
                ctx.font = `500 12px ${SANS}`;
                ctx.fillText(fitText(ctx, ev.title || "", CONTENT_W - 125), PAD + 118, ey);
            });
            y += 22 + Math.min(4, data.macroEvents.length) * 24 + 8;
        } else {
            ctx.fillStyle = PALETTE.inkMuted;
            ctx.font = `400 12px ${SANS}`;
            ctx.fillText("近期无高优先级宏观数据事件", PAD, y + 22);
            y += 46;
        }

        // ==================== 8. 底部签名与免责声明 ====================
        drawLine(ctx, PAD, y, W - PAD, y, PALETTE.ruleStrong, 1);
        const footY = y + 34;
        drawAvatar(ctx, PAD + 16, footY - 4, 16);

        ctx.textAlign = "left";
        ctx.fillStyle = PALETTE.ink;
        ctx.font = `600 13px ${SERIF}`;
        ctx.fillText("@轻装见天地", PAD + 42, footY - 5);
        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = `400 10px ${SANS}`;
        ctx.fillText("币安广场  ·  数据高于叙事", PAD + 42, footY + 11);

        ctx.textAlign = "right";
        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = `500 9.5px ${MONO}`;
        ctx.fillText("PUBLIC MARKET DATA · FARSIDE · MACRO", W - PAD, footY - 5);
        ctx.font = `400 10px ${SANS}`;
        ctx.fillText("客观数据记录 · 不构成任何投资建议", W - PAD, footY + 11);
    }

    function persistInputsAndRedraw() {
        const meta = loadMeta();
        meta.issueNo = Math.max(1, Number(document.getElementById("briefIssueNo")?.value) || 1);
        meta.line1 = document.getElementById("briefLine1")?.value || "";
        meta.line2 = document.getElementById("briefLine2")?.value || "";
        meta.lineDate = getTodayDateStr();
        saveMeta(meta);

        const news = [0, 1, 2].map(i => ({
            tag: document.getElementById(`briefNewsTag${i}`)?.value || ["美股", "宏观", "币圈"][i],
            text: document.getElementById(`briefNewsText${i}`)?.value || "",
            source: document.getElementById(`briefNewsSrc${i}`)?.value || ""
        }));
        saveNews(news);
        renderBriefCanvas();
    }

    function ensureModalDom() {
        if (briefModalBuilt || document.getElementById("dailyBriefModal")) return;
        briefModalBuilt = true;
        const overlay = document.createElement("div");
        overlay.id = "dailyBriefModal";
        overlay.className = "brief-modal-overlay";
        overlay.style.display = "none";
        overlay.onclick = (e) => { if (e.target === overlay) window.closeDailyBriefModal(); };

        overlay.innerHTML = `
            <div class="brief-modal-shell">
                <div class="brief-modal-head">
                    <div>
                        <span class="brief-modal-title">📰 轻装见天地 · 每日风控简报生成器</span>
                        <span class="brief-modal-sub">暖米白报刊编辑部版式 · 自动直读终端实时数据 · 导出 2x 高清 PNG</span>
                    </div>
                    <button type="button" class="brief-close-btn" onclick="closeDailyBriefModal()" title="关闭">✕</button>
                </div>
                <div class="brief-modal-body">
                    <div class="brief-editor-col">
                        <div class="brief-field-row">
                            <label>期号 (NO.)</label>
                            <input type="number" id="briefIssueNo" min="1" step="1" class="brief-input brief-input-sm" />
                            <button type="button" class="brief-btn-ghost" onclick="refreshDailyBriefData()">↻ 同步实时数据</button>
                        </div>
                        <div class="brief-field">
                            <label>TODAY 主标题 · 第一行</label>
                            <input type="text" id="briefLine1" class="brief-input" placeholder="留空则按多空比/涨跌幅自动生成" />
                        </div>
                        <div class="brief-field">
                            <label>TODAY 主标题 · 第二行</label>
                            <input type="text" id="briefLine2" class="brief-input" placeholder="留空则按 ETF 资金流自动生成" />
                        </div>
                        <div class="brief-field">
                            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                                <label style="margin:0;">今日热点（可选 0–3 条，留空自动隐藏）</label>
                                <button type="button" class="brief-btn-ghost" style="padding:2px 7px; font-size:11px;" onclick="fillBriefNewsFromRadar(false)">📡 同步雷达热点</button>
                            </div>
                            ${[0, 1, 2].map(i => `
                                <div class="brief-news-row">
                                    <input type="text" id="briefNewsTag${i}" class="brief-input brief-news-tag" value="${["美股", "宏观", "币圈"][i]}" />
                                    <input type="text" id="briefNewsText${i}" class="brief-input brief-news-text" placeholder="热点标题 ${i + 1}（可选）" />
                                    <input type="text" id="briefNewsSrc${i}" class="brief-input brief-news-src" placeholder="来源" />
                                </div>
                            `).join("")}
                        </div>
                        <div class="brief-field-row" style="margin-top:6px;">
                            <label class="brief-btn-ghost" style="cursor:pointer;">
                                🖼️ 上传/更换头像
                                <input type="file" id="briefAvatarInput" accept="image/*" style="display:none;" />
                            </label>
                            <button type="button" class="brief-btn-ghost" id="btnBriefResetAvatar">恢复「轻」字印章</button>
                        </div>
                        <div class="brief-actions">
                            <button type="button" class="brief-btn-primary" onclick="exportDailyBriefPng()">📥 导出高清长图 (PNG)</button>
                        </div>
                        <div class="brief-tip">手机端如未自动下载，导出后会直接弹出高清图片，长按即可保存到相册发币安广场 / X。</div>
                    </div>
                    <div class="brief-preview-col">
                        <canvas id="dailyBriefCanvas"></canvas>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        // 绑定实时输入重绘
        ["briefIssueNo", "briefLine1", "briefLine2",
         "briefNewsTag0", "briefNewsText0", "briefNewsSrc0",
         "briefNewsTag1", "briefNewsText1", "briefNewsSrc1",
         "briefNewsTag2", "briefNewsText2", "briefNewsSrc2"].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.addEventListener("input", persistInputsAndRedraw);
        });

        const avatarInput = document.getElementById("briefAvatarInput");
        if (avatarInput) {
            avatarInput.addEventListener("change", (e) => {
                const file = e.target.files && e.target.files[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                    try { localStorage.setItem(AVATAR_KEY, String(reader.result || "")); } catch (_) {}
                    preloadAvatar(renderBriefCanvas);
                };
                reader.readAsDataURL(file);
            });
        }

        const resetBtn = document.getElementById("btnBriefResetAvatar");
        if (resetBtn) {
            resetBtn.addEventListener("click", () => {
                try { localStorage.removeItem(AVATAR_KEY); } catch (_) {}
                avatarImgObj = null;
                renderBriefCanvas();
            });
        }
    }

    async function hydrateMissingBriefData(force = false) {
        const tasks = [];

        // 1. 批量拉取自选标的实时报价（ETH、ZEC、NVDA、QQQ、EWY、KORU、SOXX、SMH 等）
        if (typeof refreshWatchlistSidebarQuotes === "function") {
            tasks.push(
                refreshWatchlistSidebarQuotes(force).then(() => {
                    const modal = document.getElementById("dailyBriefModal");
                    if (modal && modal.style.display === "flex") renderBriefCanvas();
                }).catch(() => {})
            );
        }

        // 2. 拉取美股成交额 Top 3
        if (typeof window.ensureUsRankSnapshot === "function") {
            tasks.push(
                window.ensureUsRankSnapshot(force).then(() => {
                    const modal = document.getElementById("dailyBriefModal");
                    if (modal && modal.style.display === "flex") renderBriefCanvas();
                }).catch(() => {})
            );
        }

        // 3. 若 VIX 或原油尚未拉取或强制刷新，统一通过宏观情报通道补拉（与 DXY/US10Y 同源中继）
        const intelNow = typeof window.getMacroIntelSnapshot === "function" ? (window.getMacroIntelSnapshot() || {}) : {};
        const needMacroRefresh = force || !Number.isFinite(window.liveVixValue) || !Number.isFinite(Number(intelNow.vixPrice)) || !Number.isFinite(Number(intelNow.brentPrice));
        if (needMacroRefresh && typeof window.refreshAutomatedMacroIntel === "function") {
            tasks.push(
                window.refreshAutomatedMacroIntel(false).then(() => {
                    const modal = document.getElementById("dailyBriefModal");
                    if (modal && modal.style.display === "flex") renderBriefCanvas();
                }).catch(() => {})
            );
        }

        // 4. 同步衍生品微观结构（币本位OI / 大户持仓比 / 主动买卖 / 永续基差）
        if (typeof window.refreshDerivativesMicrostructure === "function") {
            tasks.push(
                window.refreshDerivativesMicrostructure(force).then(() => {
                    const modal = document.getElementById("dailyBriefModal");
                    if (modal && modal.style.display === "flex") renderBriefCanvas();
                }).catch(() => {})
            );
        }

        await Promise.allSettled(tasks);
    }

    window.openDailyBriefModal = async function () {
        ensureModalDom();
        const modal = document.getElementById("dailyBriefModal");
        if (!modal) return;

        const meta = loadMeta();
        const data = collectBriefData();
        const today = getTodayDateStr();

        const issueEl = document.getElementById("briefIssueNo");
        const l1El = document.getElementById("briefLine1");
        const l2El = document.getElementById("briefLine2");
        if (issueEl) issueEl.value = String(meta.issueNo);
        if (l1El) l1El.value = (meta.lineDate === today && meta.line1) ? meta.line1 : data.autoLine1;
        if (l2El) l2El.value = (meta.lineDate === today && meta.line2) ? meta.line2 : data.autoLine2;

        const news = loadNews();
        const allEmpty = [0, 1, 2].every(i => !(news[i] && news[i].text && news[i].text.trim()));
        [0, 1, 2].forEach(i => {
            const it = news[i] || { tag: ["美股", "宏观", "币圈"][i], text: "", source: "" };
            const tEl = document.getElementById(`briefNewsTag${i}`);
            const xEl = document.getElementById(`briefNewsText${i}`);
            const sEl = document.getElementById(`briefNewsSrc${i}`);
            if (tEl) tEl.value = it.tag || "";
            if (xEl) xEl.value = it.text || "";
            if (sEl) sEl.value = it.source || "";
        });
        if (allEmpty) {
            window.fillBriefNewsFromRadar(true);
        }

        modal.style.display = "flex";
        preloadAvatar(renderBriefCanvas);

        // 打开弹窗时自动并行补全所有缺失报价（ETH/美股/VIX/美股成交额Top3）
        hydrateMissingBriefData(false).then(() => {
            if (modal.style.display === "flex") renderBriefCanvas();
        });
    };

    window.fillBriefNewsFromRadar = function (silent = false) {
        const snap = typeof window.getCrossMarketNewsSnapshot === "function" ? window.getCrossMarketNewsSnapshot() : null;
        if (!snap || !Array.isArray(snap.items) || !snap.items.length) {
            if (!silent && typeof showToast === "function") showToast("⚠️ 新闻雷达暂无最新快讯可同步");
            return false;
        }
        const ranked = snap.items.slice().sort((a, b) => {
            const pa = (a.isVip ? 2 : 0) + (a.sentiment === "BEAR" ? 1 : 0);
            const pb = (b.isVip ? 2 : 0) + (b.sentiment === "BEAR" ? 1 : 0);
            if (pb !== pa) return pb - pa;
            return String(b.publishedAt || "").localeCompare(String(a.publishedAt || ""));
        }).slice(0, 3);
        ranked.forEach((it, i) => {
            const tag = it.track === "crypto" ? "币圈" : (it.isVip ? "重点" : (it.track === "cross_risk" ? "宏观" : "美股"));
            const title = (it.titleZh || it.title || "").slice(0, 48);
            const src = String(it.source || "").replace(/^Monid\s*·\s*/i, "").slice(0, 14);
            const tEl = document.getElementById(`briefNewsTag${i}`);
            const xEl = document.getElementById(`briefNewsText${i}`);
            const sEl = document.getElementById(`briefNewsSrc${i}`);
            if (tEl) tEl.value = tag;
            if (xEl) xEl.value = title;
            if (sEl) sEl.value = src;
        });
        persistInputsAndRedraw();
        if (!silent && typeof showToast === "function") showToast(`📡 已自动填入 ${ranked.length} 条雷达热点`);
        return true;
    };

    window.closeDailyBriefModal = function () {
        const modal = document.getElementById("dailyBriefModal");
        if (modal) modal.style.display = "none";
    };

    window.refreshDailyBriefData = async function () {
        if (typeof showToast === "function") showToast("⏳ 正在同步全市场实时行情与美股成交榜...");
        await hydrateMissingBriefData(true);
        const data = collectBriefData();
        const l1El = document.getElementById("briefLine1");
        const l2El = document.getElementById("briefLine2");
        if (l1El) l1El.value = data.autoLine1;
        if (l2El) l2El.value = data.autoLine2;
        persistInputsAndRedraw();
        if (typeof showToast === "function") showToast("✅ 简报全市场实时数据已补齐");
    };

    window.exportDailyBriefPng = function () {
        const canvas = document.getElementById("dailyBriefCanvas");
        if (!canvas) return;
        renderBriefCanvas();
        const issueNum = String(Math.max(1, Number(document.getElementById("briefIssueNo")?.value) || 1)).padStart(3, "0");
        const filename = `轻装见天地_DailyBrief_${getTodayDateStr().replace(/\./g, "")}_NO${issueNum}.png`;
        const dataUrl = canvas.toDataURL("image/png");

        try {
            const a = document.createElement("a");
            a.href = dataUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            if (typeof showToast === "function") showToast(`📥 已导出高清简报：${filename}`);
        } catch (_) {
            const win = window.open();
            if (win) win.document.write(`<img src="${dataUrl}" style="max-width:100%;height:auto;" />`);
        }
    };
})();
