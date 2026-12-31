// =========================================================================
// ⚡ 专业看盘工作流套件 (P1-1 / P1-3 / P1-4) — v139
// 1. 视图预设模板 (15m滚仓 / 4H结构 / 极简复盘 / 自定义保存与一键还原)
// 2. 画线与配置 JSON 一键导出/导入备份（防清缓存丢失）
// 3. TV 同款快捷键体系 (Alt+H 速画水平线 / 1-5 切周期 / Space 切下个品种 / ? 速查表)
// =========================================================================
(function () {
    const CUSTOM_PRESET_KEY = "quant_user_layout_preset_v1";
    let lastHoverPrice = null;

    // 追踪鼠标在主图上的实时价格，供 Alt+H 秒画水平线使用
    function bindHoverPriceTracker() {
        const mainPane = document.getElementById("lwMainPane");
        const overlay = document.getElementById("lwDrawOverlay");
        if (!mainPane || mainPane.dataset.hoverTrackBound === "1") return;
        mainPane.dataset.hoverTrackBound = "1";
        mainPane.addEventListener("pointermove", (e) => {
            if (!overlay || typeof lwCandleSeries === "undefined" || !lwCandleSeries) return;
            const rect = overlay.getBoundingClientRect();
            const sy = e.clientY - rect.top;
            if (sy < 0 || sy > rect.height) return;
            try {
                const rawP = lwCandleSeries.coordinateToPrice(sy);
                if (rawP !== null && isFinite(rawP) && rawP > 0) {
                    const dec = typeof getActiveSymbolDecimals === "function" ? getActiveSymbolDecimals(rawP) : 2;
                    lastHoverPrice = parseFloat(rawP.toFixed(dec));
                }
            } catch (_) {}
        });
    }

    // =========================================================================
    // P1-1: 视图预设模板 (Layout Presets)
    // =========================================================================
    function setBoolToggle(currentVal, targetVal, toggleFn) {
        if (Boolean(currentVal) !== Boolean(targetVal) && typeof toggleFn === "function") {
            toggleFn();
        }
    }

    function captureCurrentLayoutPreset() {
        return {
            tf: typeof tvInterval !== "undefined" ? tvInterval : "60",
            smc: typeof showSmcBlocks !== "undefined" ? !!showSmcBlocks : true,
            fvg: typeof showFvgZones !== "undefined" ? !!showFvgZones : false,
            liq: typeof showLiquidityLines !== "undefined" ? !!showLiquidityLines : false,
            pyr: typeof showPyramidPositionLines !== "undefined" ? !!showPyramidPositionLines : true,
            nav15: typeof showRollingNav15m !== "undefined" ? !!showRollingNav15m : false,
            stage3: typeof showThreeStagePullback !== "undefined" ? !!showThreeStagePullback : false,
            rev123: typeof isReversal123Enabled === "function" ? !!isReversal123Enabled() : false,
            wyckoff: typeof isWyckoffStagesEnabled === "function" ? !!isWyckoffStagesEnabled() : false,
            cvdSub: typeof showCvdSubchart !== "undefined" ? !!showCvdSubchart : false,
            netposSub: typeof showNetposSubchart !== "undefined" ? !!showNetposSubchart : false,
            macdSub: typeof showMacdSubchart !== "undefined" ? !!showMacdSubchart : false,
            obvCvdSub: typeof showObvCvdSubchart !== "undefined" ? !!showObvCvdSubchart : false,
            oiSub: typeof showOiHistSubchart !== "undefined" ? !!showOiHistSubchart : false,
            vwap: typeof window.isVwapEnabled === "function" ? !!window.isVwapEnabled() : false,
            boll: typeof window.isBollEnabled === "function" ? !!window.isBollEnabled() : false,
            rsiSub: typeof window.isRsiSubchartEnabled === "function" ? !!window.isRsiSubchartEnabled() : false
        };
    }

    function applyLayoutPresetObj(cfg, label) {
        if (!cfg) return;
        if (window.isCleanChartView && typeof window.toggleCleanChartView === "function") {
            window.toggleCleanChartView("off");
        }
        setBoolToggle(typeof showSmcBlocks !== "undefined" ? showSmcBlocks : false, cfg.smc, typeof toggleSmcBlocks === "function" ? toggleSmcBlocks : null);
        setBoolToggle(typeof showFvgZones !== "undefined" ? showFvgZones : false, cfg.fvg, typeof toggleFvgZones === "function" ? toggleFvgZones : null);
        setBoolToggle(typeof showLiquidityLines !== "undefined" ? showLiquidityLines : false, cfg.liq, typeof toggleLiquidityLines === "function" ? toggleLiquidityLines : null);
        setBoolToggle(typeof showPyramidPositionLines !== "undefined" ? showPyramidPositionLines : false, cfg.pyr, typeof togglePyramidPositionLines === "function" ? togglePyramidPositionLines : null);
        setBoolToggle(typeof showRollingNav15m !== "undefined" ? showRollingNav15m : false, cfg.nav15, typeof toggleRollingNav15m === "function" ? toggleRollingNav15m : null);
        setBoolToggle(typeof showThreeStagePullback !== "undefined" ? showThreeStagePullback : false, cfg.stage3, typeof toggleThreeStagePullback === "function" ? toggleThreeStagePullback : null);
        if (typeof window.toggleReversal123Engine === "function" && typeof window.isReversal123Enabled === "function") {
            setBoolToggle(window.isReversal123Enabled(), cfg.rev123, window.toggleReversal123Engine);
        }
        if (typeof window.toggleWyckoffStagesEngine === "function" && typeof window.isWyckoffStagesEnabled === "function") {
            setBoolToggle(window.isWyckoffStagesEnabled(), cfg.wyckoff, window.toggleWyckoffStagesEngine);
        }
        setBoolToggle(typeof showCvdSubchart !== "undefined" ? showCvdSubchart : false, cfg.cvdSub, typeof toggleCvdSubchart === "function" ? toggleCvdSubchart : null);
        setBoolToggle(typeof showNetposSubchart !== "undefined" ? showNetposSubchart : false, cfg.netposSub, typeof toggleNetposSubchart === "function" ? toggleNetposSubchart : null);
        setBoolToggle(typeof showMacdSubchart !== "undefined" ? showMacdSubchart : false, cfg.macdSub, typeof toggleMacdSubchart === "function" ? toggleMacdSubchart : null);
        setBoolToggle(typeof showObvCvdSubchart !== "undefined" ? showObvCvdSubchart : false, cfg.obvCvdSub, typeof toggleObvCvdSubchart === "function" ? toggleObvCvdSubchart : null);
        setBoolToggle(typeof showOiHistSubchart !== "undefined" ? showOiHistSubchart : false, cfg.oiSub, typeof toggleOiHistSubchart === "function" ? toggleOiHistSubchart : null);
        if (typeof window.toggleVwapIndicator === "function") window.toggleVwapIndicator(!!cfg.vwap);
        if (typeof window.toggleBollIndicator === "function") window.toggleBollIndicator(!!cfg.boll);
        if (typeof window.toggleRsiSubchart === "function") window.toggleRsiSubchart(!!cfg.rsiSub);

        if (cfg.tf && typeof switchTvInterval === "function" && (typeof tvInterval === "undefined" || String(tvInterval) !== String(cfg.tf))) {
            const btn = document.querySelector(`.om-tf-pill[data-tf="${cfg.tf}"]`);
            switchTvInterval(String(cfg.tf), btn || null);
        }
        if (typeof showToast === "function") showToast(`✅ 已切换至【${label}】模板`);
    }

    window.applyChartLayoutPreset = function (key) {
        if (key === "roll15m") {
            applyLayoutPresetObj({
                tf: "15", smc: true, fvg: false, liq: true, pyr: true,
                nav15: true, stage3: false, rev123: false, wyckoff: false,
                cvdSub: false, netposSub: true, macdSub: false, obvCvdSub: true, oiSub: false,
                vwap: true, boll: false, rsiSub: false
            }, "15m 滚仓实战");
        } else if (key === "struct4h") {
            applyLayoutPresetObj({
                tf: "240", smc: true, fvg: true, liq: true, pyr: true,
                nav15: false, stage3: false, rev123: true, wyckoff: true,
                cvdSub: false, netposSub: false, macdSub: false, obvCvdSub: false, oiSub: true,
                vwap: false, boll: false, rsiSub: true
            }, "4H 大周期结构");
        } else if (key === "cleanReview") {
            applyLayoutPresetObj({
                tf: "60", smc: true, fvg: false, liq: false, pyr: false,
                nav15: false, stage3: false, rev123: false, wyckoff: false,
                cvdSub: false, netposSub: false, macdSub: false, obvCvdSub: false, oiSub: false,
                vwap: false, boll: false, rsiSub: false
            }, "极简复盘");
        } else if (key === "custom") {
            try {
                const saved = JSON.parse(localStorage.getItem(CUSTOM_PRESET_KEY) || "null");
                if (!saved) {
                    if (typeof showToast === "function") showToast("你还没有保存自定义模板，先点「💾 存为我的模版」");
                    return;
                }
                applyLayoutPresetObj(saved, "我的自定义");
            } catch (_) {}
        }
    };

    window.saveCurrentAsCustomPreset = function () {
        const snap = captureCurrentLayoutPreset();
        try {
            localStorage.setItem(CUSTOM_PRESET_KEY, JSON.stringify(snap));
            if (typeof showToast === "function") showToast("⭐ 已把当前指标与周期组合存为「我的模版」");
        } catch (_) {}
    };

    // =========================================================================
    // P1-3: 画线与配置 JSON 一键导出 / 导入备份（防丢）
    // =========================================================================
    window.exportTerminalDrawingsBackup = function () {
        try {
            const payload = {
                version: "v139",
                exportedAt: new Date().toISOString(),
                customHorizontalLines: typeof customHorizontalLines !== "undefined" ? customHorizontalLines : {},
                customShapeDrawings: typeof customShapeDrawings !== "undefined" ? customShapeDrawings : {},
                userWatchlist: typeof userWatchlist !== "undefined" ? userWatchlist : [],
                customMaConfig: typeof window.getCustomMaConfig === "function" ? window.getCustomMaConfig() : null,
                customPreset: JSON.parse(localStorage.getItem(CUSTOM_PRESET_KEY) || "null")
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            const d = new Date();
            const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
            a.href = url;
            a.download = `koru-radar-backup-${stamp}.json`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1500);
            if (typeof showToast === "function") showToast(`📤 已导出画线与自选备份 (koru-radar-backup-${stamp}.json)`);
        } catch (err) {
            if (typeof showToast === "function") showToast("导出失败：" + (err && err.message ? err.message : "未知错误"));
        }
    };

    window.triggerImportTerminalDrawingsBackup = function () {
        let inp = document.getElementById("koruBackupImportInput");
        if (!inp) {
            inp = document.createElement("input");
            inp.type = "file";
            inp.id = "koruBackupImportInput";
            inp.accept = ".json,application/json";
            inp.style.display = "none";
            document.body.appendChild(inp);
        }
        inp.value = "";
        inp.onchange = (ev) => {
            const file = ev.target.files && ev.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const data = JSON.parse(String(reader.result || "{}"));
                    if (!data || (typeof data.customHorizontalLines !== "object" && typeof data.customShapeDrawings !== "object")) {
                        if (typeof showToast === "function") showToast("文件格式不对，请选择本终端导出的 JSON 备份");
                        return;
                    }
                    if (typeof window.recordDrawingUndoSnapshot === "function") window.recordDrawingUndoSnapshot();
                    if (data.customHorizontalLines && typeof customHorizontalLines !== "undefined") {
                        Object.keys(customHorizontalLines).forEach(k => delete customHorizontalLines[k]);
                        Object.assign(customHorizontalLines, data.customHorizontalLines);
                        if (typeof saveCustomHLinesToStorage === "function") saveCustomHLinesToStorage();
                    }
                    if (data.customShapeDrawings && typeof customShapeDrawings !== "undefined") {
                        Object.keys(customShapeDrawings).forEach(k => delete customShapeDrawings[k]);
                        Object.assign(customShapeDrawings, data.customShapeDrawings);
                        if (typeof saveCustomShapesToStorage === "function") saveCustomShapesToStorage();
                    }
                    if (Array.isArray(data.customMaConfig) && typeof window.setCustomMaConfig === "function") {
                        window.setCustomMaConfig(data.customMaConfig);
                    }
                    if (data.customPreset) {
                        try { localStorage.setItem(CUSTOM_PRESET_KEY, JSON.stringify(data.customPreset)); } catch (_) {}
                    }
                    if (typeof renderAllLwPriceLines === "function") renderAllLwPriceLines();
                    if (typeof renderDrawingToolbarState === "function") renderDrawingToolbarState();
                    if (typeof renderDrawOverlay === "function") renderDrawOverlay();
                    if (typeof showToast === "function") showToast("📥 画线与配置备份已恢复成功！");
                } catch (_) {
                    if (typeof showToast === "function") showToast("导入失败：JSON 解析错误");
                }
            };
            reader.readAsText(file);
        };
        inp.click();
    };

    // =========================================================================
    // P1-4: 键盘快捷键体系 + ? 速查表浮层
    // =========================================================================
    let modalEl = null;

    window.toggleShortcutCheatsheetModal = function (forceOpen) {
        if (!modalEl) {
            modalEl = document.createElement("div");
            modalEl.id = "shortcutCheatsheetOverlay";
            modalEl.className = "shortcut-modal-overlay";
            modalEl.style.display = "none";
            modalEl.innerHTML = `
                <div class="shortcut-modal-card" onclick="event.stopPropagation()">
                    <div class="shortcut-modal-header">
                        <span>⌨️ 主力看盘快捷键速查表</span>
                        <button type="button" class="btn-sm" onclick="toggleShortcutCheatsheetModal(false)">✕</button>
                    </div>
                    <div class="shortcut-grid">
                        <div class="sc-row"><kbd>1</kbd> ~ <kbd>5</kbd><span>秒切周期：5m / 15m / 1h / 4h / 1d</span></div>
                        <div class="sc-row"><kbd>Space</kbd><span>切换到自选列表下一个品种</span></div>
                        <div class="sc-row"><kbd>Alt</kbd> + <kbd>H</kbd><span>在当前光标价位秒画水平线</span></div>
                        <div class="sc-row"><kbd>Alt</kbd> + <kbd>C</kbd><span>三档纯净看盘（保留3均线 / 纯裸K / 复原）</span></div>
                        <div class="sc-row"><kbd>Alt</kbd> + <kbd>2</kbd><span>开启 / 关闭双图分屏联动</span></div>
                        <div class="sc-row"><kbd>Alt</kbd> + <kbd>M</kbd><span>开关画线磁铁吸附 OHLC</span></div>
                        <div class="sc-row"><kbd>Cmd/Ctrl</kbd> + <kbd>Z</kbd><span>撤销上一步画线（+Shift 重做）</span></div>
                        <div class="sc-row"><kbd>Delete</kbd><span>删除当前选中的画线图形</span></div>
                        <div class="sc-row"><kbd>右键 K 线</kbd><span>快捷菜单（水平线/提醒/多空盈亏尺/文字/复制）</span></div>
                        <div class="sc-row"><kbd>Alt</kbd> + <kbd>P</kbd><span>K 线历史回放推演（回放时 ←/→ 步进，Space 播放）</span></div>
                        <div class="sc-row"><kbd>Alt</kbd> + <kbd>D</kbd><span>仅隐藏 / 显示手绘线（保留所有指标与副图）</span></div>
                        <div class="sc-row"><kbd>Alt</kbd> + <kbd>L</kbd><span>一键隐藏 / 恢复盘面信号胶囊标签</span></div>
                        <div class="sc-row"><kbd>Alt</kbd> + <kbd>G</kbd><span>展开 / 收起多周期共振扫描矩阵</span></div>
                        <div class="sc-row"><kbd>Alt</kbd> + <kbd>A</kbd><span>展开 / 收起统一告警中心</span></div>
                        <div class="sc-row"><kbd>Alt</kbd> + <kbd>R</kbd><span>展开 / 收起战备纪律与复盘抽屉</span></div>
                        <div class="sc-row"><kbd>?</kbd><span>打开 / 关闭本快捷键速查表</span></div>
                    </div>
                </div>
            `;
            modalEl.onclick = () => { modalEl.style.display = "none"; };
            document.body.appendChild(modalEl);
        }
        const open = typeof forceOpen === "boolean" ? forceOpen : (modalEl.style.display === "none");
        modalEl.style.display = open ? "flex" : "none";
    };

    function bindProWorkspaceShortcuts() {
        bindHoverPriceTracker();
        if (window.__proP1KeysBound) return;
        window.__proP1KeysBound = true;

        const tfMap = { "1": "5", "2": "15", "3": "60", "4": "240", "5": "D" };

        document.addEventListener("keydown", (e) => {
            const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : "";
            if (tag === "input" || tag === "textarea" || tag === "select" || (e.target && e.target.isContentEditable)) return;

            const vc = document.getElementById("view-chart");
            const inChartView = vc && vc.classList.contains("active");
            const mod = e.metaKey || e.ctrlKey;

            // ? 打开快捷键速查表
            if (e.key === "?" && !mod && !e.altKey) {
                e.preventDefault();
                window.toggleShortcutCheatsheetModal();
                return;
            }
            if (e.key === "Escape" && modalEl && modalEl.style.display !== "none") {
                modalEl.style.display = "none";
                return;
            }
            if (!inChartView) return;

            // Alt + H：当前光标价位秒画水平线
            if (e.altKey && !mod && (e.key === "h" || e.key === "H")) {
                e.preventDefault();
                const targetP = lastHoverPrice || (typeof lwLastDataCache !== "undefined" && lwLastDataCache.length ? lwLastDataCache[lwLastDataCache.length - 1].close : null);
                if (targetP && typeof addCustomHLineValue === "function") {
                    if (typeof window.recordDrawingUndoSnapshot === "function") window.recordDrawingUndoSnapshot();
                    addCustomHLineValue(targetP, true);
                    if (typeof showToast === "function") showToast(`📏 Alt+H 已在 ${targetP} 画水平线`);
                }
                return;
            }

            // v158: Alt + G 多周期共振矩阵 / Alt + A 告警中心 / Alt + L 一键隐藏盘面标签
            if (e.altKey && !mod && (e.key === "g" || e.key === "G")) {
                e.preventDefault();
                if (typeof window.toggleMtfMatrix === "function") window.toggleMtfMatrix();
                return;
            }
            if (e.altKey && !mod && (e.key === "a" || e.key === "A")) {
                e.preventDefault();
                if (typeof window.toggleAlertCenter === "function") window.toggleAlertCenter();
                return;
            }
            if (e.altKey && !mod && (e.key === "l" || e.key === "L")) {
                e.preventDefault();
                if (typeof window.toggleHideAllSignalLabels === "function") window.toggleHideAllSignalLabels();
                return;
            }

            // 1~5 秒切周期
            if (!mod && !e.altKey && !e.shiftKey && tfMap[e.key]) {
                e.preventDefault();
                const tf = tfMap[e.key];
                const btn = document.querySelector(`.om-tf-pill[data-tf="${tf}"]`);
                if (typeof switchTvInterval === "function") switchTvInterval(tf, btn || null);
                return;
            }

            // Space 切自选下一个品种
            if (!mod && !e.altKey && !e.shiftKey && e.code === "Space") {
                if (typeof userWatchlist !== "undefined" && Array.isArray(userWatchlist) && userWatchlist.length > 1 && typeof selectWatchlistSymbol === "function") {
                    e.preventDefault();
                    const curIdx = userWatchlist.findIndex(x => x.id === activeWatchlistId);
                    const next = userWatchlist[(curIdx + 1) % userWatchlist.length];
                    if (next) {
                        selectWatchlistSymbol(next.id);
                        if (typeof showToast === "function") showToast(`⏭️ 已切换至 ${next.label || next.ticker}`);
                    }
                }
            }
        });
    }

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", bindProWorkspaceShortcuts, { once: true });
        } else {
            bindProWorkspaceShortcuts();
        }
    }
})();
