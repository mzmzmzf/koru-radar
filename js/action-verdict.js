// 🎯 首页「今日 3 行作战总评」合成引擎 (v113)
// 自动聚合四大实盘支柱：宏观情绪 + 闪崩接飞刀雷达 + 链上四象限资金流 + 重点监控风险新闻
(function () {
    function esc(s) {
        return String(s == null ? "" : s)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function isWeekendBjt() {
        const bjt = new Date(Date.now() + 8 * 3600 * 1000);
        const day = bjt.getUTCDay(); // 0=Sun, 6=Sat
        const hr = bjt.getUTCHours();
        if (day === 6 && hr >= 8) return true;
        if (day === 0 && hr < 20) return true;
        return false;
    }

    function gatherSignals() {
        const intel = typeof window.getMacroIntelSnapshot === "function" ? (window.getMacroIntelSnapshot() || {}) : {};
        const flash = typeof window.evaluateFlashCrashAndKnifeRadar === "function" ? window.evaluateFlashCrashAndKnifeRadar() : null;
        const onchain = typeof window.getOnChainCapitalSnapshot === "function" ? window.getOnChainCapitalSnapshot() : null;
        const news = typeof window.getCrossMarketNewsSnapshot === "function" ? window.getCrossMarketNewsSnapshot() : null;

        const longPct = (typeof latestBtcLongPct !== "undefined" && Number.isFinite(Number(latestBtcLongPct)) && Number(latestBtcLongPct) > 0)
            ? Number(latestBtcLongPct)
            : null;
        const vix = (typeof window.liveVixValue !== "undefined" && Number.isFinite(Number(window.liveVixValue)) && Number(window.liveVixValue) > 0)
            ? Number(window.liveVixValue)
            : (Number.isFinite(Number(intel.vixPrice)) && Number(intel.vixPrice) > 0 ? Number(intel.vixPrice) : null);
        const brent = Number.isFinite(Number(intel.brentPrice)) && Number(intel.brentPrice) > 0 ? Number(intel.brentPrice) : null;
        const brentChg = Number.isFinite(Number(intel.brentChgPct)) ? Number(intel.brentChgPct) : null;
        const wti = Number.isFinite(Number(intel.wtiPrice)) && Number(intel.wtiPrice) > 0 ? Number(intel.wtiPrice) : null;
        const wtiChg = Number.isFinite(Number(intel.wtiChgPct)) ? Number(intel.wtiChgPct) : null;
        const usdJpy = (typeof latestUsdJpy !== "undefined" && Number.isFinite(Number(latestUsdJpy)) && Number(latestUsdJpy) > 0) ? Number(latestUsdJpy) : null;
        const usdKrw = (typeof latestUsdKrw !== "undefined" && Number.isFinite(Number(latestUsdKrw)) && Number(latestUsdKrw) > 0) ? Number(latestUsdKrw) : null;
        const cbPrem = (typeof window.coinbasePremiumPct === "number" && Number.isFinite(window.coinbasePremiumPct))
            ? window.coinbasePremiumPct
            : (Number.isFinite(Number(intel.cbPremiumPct)) ? Number(intel.cbPremiumPct) : null);

        const lamps = (flash && Array.isArray(flash.lamps)) ? flash.lamps : [];
        const dangerLamps = lamps.filter(l => l.level === "danger");
        const warnLamps = lamps.filter(l => l.level === "warn");

        let score = 0; // 正=偏多顺风，负=高危逆风
        const risks = [];
        const tailwinds = [];

        // 1. 宏观与多头拥挤度
        if (longPct !== null) {
            if (longPct >= 68) {
                score -= 2;
                risks.push({ prio: 95, txt: `BTC 多头极度拥挤 (${longPct.toFixed(1)}%)，谨防连环清算插针` });
            } else if (longPct >= 63) {
                score -= 1;
                risks.push({ prio: 70, txt: `多头占比偏高 (${longPct.toFixed(1)}%)，忌追高` });
            } else {
                score += 1;
                tailwinds.push(`筹码健康 (${longPct.toFixed(1)}%)`);
            }
        }
        if (vix !== null) {
            if (vix >= 25) {
                score -= 2;
                risks.push({ prio: 90, txt: `VIX 恐慌飙升 (${vix.toFixed(1)})，美股加密同步承压` });
            } else if (vix >= 20) {
                score -= 1;
                risks.push({ prio: 65, txt: `VIX 偏高 (${vix.toFixed(1)})，波动放大` });
            } else {
                score += 1;
            }
        }
        const oilDanger = (brent !== null && brent >= 100) || (brentChg !== null && brentChg >= 6) || (wti !== null && wti >= 95) || (wtiChg !== null && wtiChg >= 6);
        const oilWarn = !oilDanger && ((brent !== null && brent >= 95) || (brentChg !== null && brentChg >= 4) || (wti !== null && wti >= 90) || (wtiChg !== null && wtiChg >= 4));
        if (oilDanger) {
            score -= 2;
            const oilDesc = brent !== null ? `布油 $${brent.toFixed(1)}${brentChg !== null ? ` (${brentChg >= 0 ? "+" : ""}${brentChg.toFixed(1)}%)` : ""}` : `WTI $${wti.toFixed(1)}`;
            risks.push({ prio: 91, txt: `原油地缘飙升红灯（${oilDesc}），通胀与能源冲击压制 KORU/美股，BTC 防插针` });
        } else if (oilWarn) {
            score -= 1;
            const oilDesc = brent !== null ? `布油 $${brent.toFixed(1)}${brentChg !== null ? ` (${brentChg >= 0 ? "+" : ""}${brentChg.toFixed(1)}%)` : ""}` : `WTI $${wti.toFixed(1)}`;
            risks.push({ prio: 66, txt: `原油异动预警（${oilDesc}），警惕二次通胀与韩元/KORU 逆风` });
        }
        if (usdJpy !== null && usdJpy >= 158) {
            score -= 1;
            risks.push({ prio: 60, txt: `USD/JPY 逼近警戒 (${usdJpy.toFixed(1)})，防套息盘异动` });
        }
        if (usdKrw !== null && usdKrw >= 1430) {
            risks.push({ prio: 50, txt: `韩元走弱 (${usdKrw.toFixed(0)})，对 KORU/韩指形成汇率逆风` });
        }

        // 1.5 BTC.D × USDT.D 双市占率水位与四象限联动
        const domQ = intel.domQuad || null;
        const usdtD = Number.isFinite(Number(intel.usdtDomPct)) ? Number(intel.usdtDomPct) : null;
        if (domQ && domQ.quadKey === "risk_off") {
            score -= 1;
            risks.push({ prio: 80, txt: `USDT.D↑ + BTC.D↑ 避险抛售（U占比 ${usdtD !== null ? usdtD.toFixed(1) + "%" : "--"}），严禁左侧接飞刀` });
        } else if (usdtD !== null && usdtD >= 8.5) {
            risks.push({ prio: 62, txt: `USDT.D 处于 ${usdtD.toFixed(1)}% 高避险水位，待 1H/4H 跌破支撑再确认真反转` });
        } else if (domQ && (domQ.quadKey === "btc_only" || domQ.quadKey === "risk_on")) {
            score += 1;
            tailwinds.push(domQ.quadKey === "btc_only" ? "USDT.D↓+BTC.D↑（大饼吸血）" : "USDT.D↓+BTC.D↓（风险回归）");
        }

        // 2. 闪崩与接飞刀雷达
        if (dangerLamps.length > 0) {
            score -= 2;
            risks.push({ prio: 92, txt: `闪崩雷达 ${dangerLamps.length} 项红灯（${dangerLamps.map(l => l.title || l.label || "高危").slice(0, 2).join(" / ")}）` });
        } else if (warnLamps.length >= 2) {
            score -= 1;
            risks.push({ prio: 68, txt: `微观结构 ${warnLamps.length}/4 项预警，严禁左侧硬接飞刀` });
        }

        if (isWeekendBjt()) {
            score -= 1;
            risks.push({ prio: 75, txt: "周末薄盘时段（订单簿偏薄，大单易上下扫损）" });
        }

        // 3. 链上四象限资金流
        let onchainPill = { txt: "链上：同步中", col: "var(--text-muted)" };
        if (onchain && onchain.quadKey) {
            onchainPill = { txt: `链上：${onchain.quadShort}`, col: onchain.quadCol || "var(--neon-amber)" };
            if (onchain.quadKey === "true_inflow") {
                score += 2;
                tailwinds.push("链上真进场（弹药变厚）");
            } else if (onchain.quadKey === "true_outflow") {
                score -= 2;
                risks.push({ prio: 88, txt: `链上现金真跑路（7D 交易所U ${onchain.stableNet7dB >= 0 ? "+" : ""}$${onchain.stableNet7dB.toFixed(2)}B），易阴跌` });
            } else if (onchain.quadKey === "onchain_idle") {
                risks.push({ prio: 45, txt: "链上稳定币空转，暂未转化为盘口买力" });
            }
            if (Number.isFinite(onchain.btcNet7d) && onchain.btcNet7d >= 4000) {
                score -= 1;
                risks.push({ prio: 82, txt: `四大所 7D 净充币 +${onchain.btcNet7d.toLocaleString()} BTC，防高位派发` });
            } else if (Number.isFinite(onchain.btcNet7d) && onchain.btcNet7d <= -2000) {
                score += 1;
                tailwinds.push(`7D 提币锁仓 ${Math.abs(onchain.btcNet7d).toLocaleString()} BTC`);
            }
        }

        // 4. 重点监控风险新闻
        let newsPill = { txt: "重点新闻：同步中", col: "var(--text-muted)" };
        let vipAlertHit = null;
        if (news) {
            const recentVip = news.recentVipRisks || [];
            const allVipRisk = news.allVipRisks || [];
            if (recentVip.length > 0) {
                vipAlertHit = recentVip[0];
                score -= 2;
                const tag = (vipAlertHit.vipTags && vipAlertHit.vipTags[0]) ? vipAlertHit.vipTags[0] : "重点人物";
                const hl = (vipAlertHit.titleZh || vipAlertHit.title || "").slice(0, 42);
                newsPill = { txt: `🔴 ${tag} 6H 风险 (${recentVip.length})`, col: "var(--neon-red)" };
                risks.push({ prio: 98, txt: `${tag} 突发风险：${hl}`, isNews: true });
            } else if (allVipRisk.length > 0) {
                const top = allVipRisk[0];
                const tag = (top.vipTags && top.vipTags[0]) ? top.vipTags[0] : "重点人物";
                newsPill = { txt: `🟡 重点风险 ${allVipRisk.length} 条`, col: "var(--neon-amber)" };
                risks.push({ prio: 55, txt: `${tag} 发酵中：${(top.titleZh || top.title || "").slice(0, 38)}`, isNews: true });
            } else {
                newsPill = { txt: `🟢 重点监控无红灯 (${news.stats?.vip || 0}条)`, col: "var(--neon-emerald)" };
            }
        }

        // 5. 生成 3 行作战结论
        let regime = { badge: "🟡 震荡观望 · 严守右侧", col: "var(--neon-amber)", line1: "", line2: "" };
        if (score <= -3) {
            regime = {
                badge: "🔴 高危防守 · 严禁追单/接飞刀",
                col: "var(--neon-red)",
                line1: `逆风叠加（风险项 ${risks.length} 条），优先保本金与利润，等待 4H 结构出清再看右侧`,
                line2: "总仓位上限 ≤ 10%~15%（或空仓观望）；无利润回撤立即全平，绝不左侧抄底"
            };
        } else if (score <= -1) {
            regime = {
                badge: "🟡 谨慎博弈 · 轻仓试探",
                col: "var(--neon-amber)",
                line1: `多空分歧偏脆弱${tailwinds.length ? `（亮点：${tailwinds.slice(0, 2).join("、")}）` : ""}，仅做关键位缩量回踩`,
                line2: isWeekendBjt()
                    ? "周末薄盘上限 ≤ 15% 轻仓试探；仅等高盈亏比右侧确认，不追大阳线"
                    : "仓位上限 ≤ 20%~30% 分批轻仓；仅浮盈才按步长加仓，亏损绝不补仓"
            };
        } else if (score >= 2) {
            regime = {
                badge: "🟢 顺风共振 · 顺势右侧推进",
                col: "var(--neon-emerald)",
                line1: `多维度顺风（${tailwinds.slice(0, 2).join(" + ") || "宏观平稳 + 筹码健康"}），回踩均线优先看承接`,
                line2: isWeekendBjt()
                    ? "顺风但逢周末薄盘，仓位控在 25%~30% 以内，防插针扫损"
                    : "常规右侧 30%~40% 起步，确认浮盈后可按金字塔滚仓至 50%+（触及阻力边界先止盈 70%）"
            };
        } else {
            regime = {
                badge: "🟡 中性均衡 · 结构优先",
                col: "var(--neon-cyan)",
                line1: `宏观与资金暂未现单边共振${cbPrem !== null ? `（CB 溢价 ${cbPrem >= 0 ? "+" : ""}${cbPrem.toFixed(3)}%）` : ""}，以 1H/4H 关键位为准`,
                line2: "仓位上限 ≤ 25%~30% 轻仓试探，严格满足 R:R > 1:2 且非追大阳线再出手"
            };
        }

        risks.sort((a, b) => b.prio - a.prio);
        const topRisk = risks[0] || { txt: "暂无显著宏观或链上红灯；严守“无利润回撤全平”与止损纪律", isNews: false };

        const macroParts = [];
        if (vix !== null) macroParts.push(`VIX ${vix.toFixed(1)}`);
        if (brent !== null) macroParts.push(`布油 $${brent.toFixed(1)}`);
        if (longPct !== null) macroParts.push(`多头 ${longPct.toFixed(0)}%`);
        const macroPill = macroParts.length
            ? { txt: macroParts.join(" · "), col: ((vix !== null && vix >= 22) || oilDanger || (longPct !== null && longPct >= 68)) ? "var(--neon-red)" : ((vix !== null && vix >= 18) || oilWarn || (longPct !== null && longPct >= 63) ? "var(--neon-amber)" : "var(--neon-emerald)") }
            : { txt: "宏观：同步中", col: "var(--text-muted)" };

        const flashPill = lamps.length
            ? { txt: dangerLamps.length > 0 ? `闪崩 ${dangerLamps.length} 红灯` : (warnLamps.length > 0 ? `微观 ${warnLamps.length}/4 预警` : "微观 0/4 正常"), col: dangerLamps.length > 0 ? "var(--neon-red)" : (warnLamps.length > 0 ? "var(--neon-amber)" : "var(--neon-emerald)") }
            : { txt: "微观：同步中", col: "var(--text-muted)" };

        return { regime, topRisk, pills: [macroPill, flashPill, onchainPill, newsPill], updatedBjt: fmtNowBjt() };
    }

    function fmtNowBjt() {
        const bjt = new Date(Date.now() + 8 * 3600 * 1000);
        const pad = n => String(n).padStart(2, "0");
        return `${pad(bjt.getUTCHours())}:${pad(bjt.getUTCMinutes())}`;
    }

    function renderActionVerdict() {
        const host = document.getElementById("dailyActionVerdictCard");
        if (!host) return;
        const v = gatherSignals();
        host.style.borderTop = `3px solid ${v.regime.col}`;

        const pillsHtml = v.pills.map(p =>
            `<span style="font-size:10.5px; font-weight:700; padding:2px 7px; border-radius:4px; border:1px solid var(--border-color); background:var(--bg-subtle); color:${p.col};">${esc(p.txt)}</span>`
        ).join("");

        const riskActionHtml = v.topRisk.isNews
            ? ` <button type="button" class="btn-sm" style="padding:1px 6px; font-size:10px; margin-left:4px; border-color:var(--neon-red); color:var(--neon-red);" onclick="jumpToVipNewsRadar()">查看快讯 →</button>`
            : "";

        host.innerHTML = `
            <div class="card-title" style="flex-wrap:wrap; gap:8px; margin-bottom:8px;">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <span>🎯 今日 3 行作战总评</span>
                    <span class="badge" style="color:${v.regime.col}; border-color:${v.regime.col}; font-weight:800;">${v.regime.badge}</span>
                </div>
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                    ${pillsHtml}
                    <button type="button" class="btn-sm" onclick="refreshDailyActionVerdict()" title="重算今日作战总评">🔄 ${v.updatedBjt} BJT</button>
                </div>
            </div>
            <div style="display:grid; grid-template-columns:1fr; gap:6px; font-size:12px; line-height:1.5;">
                <div style="padding:6px 10px; border-radius:6px; background:var(--bg-subtle); border-left:3px solid ${v.regime.col}; color:var(--text-main);">
                    <strong style="color:${v.regime.col};">1️⃣ 大势定调：</strong>${esc(v.regime.line1)}
                </div>
                <div style="padding:6px 10px; border-radius:6px; background:var(--bg-subtle); border-left:3px solid var(--neon-cyan); color:var(--text-main);">
                    <strong style="color:var(--neon-cyan);">2️⃣ 仓位上限：</strong>${esc(v.regime.line2)}
                </div>
                <div style="padding:6px 10px; border-radius:6px; background:var(--bg-subtle); border-left:3px solid var(--neon-red); color:var(--text-main);">
                    <strong style="color:var(--neon-red);">3️⃣ 当前最大雷点：</strong>${esc(v.topRisk.txt)}${riskActionHtml}
                </div>
            </div>
        `;
    }

    window.refreshDailyActionVerdict = renderActionVerdict;

    if (typeof document !== "undefined") {
        const boot = () => {
            renderActionVerdict();
            setTimeout(renderActionVerdict, 2500);
            setTimeout(renderActionVerdict, 6500);
        };
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", boot, { once: true });
        } else {
            boot();
        }
        window.addEventListener("cross-news-updated", renderActionVerdict);
        window.addEventListener("onchain-capital-updated", renderActionVerdict);
        window.addEventListener("macro-intel-updated", renderActionVerdict);
        setInterval(() => {
            const view = document.getElementById("view-macro");
            if (view && view.classList.contains("active")) {
                renderActionVerdict();
            }
        }, 15000);
    }
})();
