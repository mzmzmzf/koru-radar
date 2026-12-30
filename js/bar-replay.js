// =========================================================================
// ⏪ P2 复盘进阶引擎：K线历史回放推演 (Bar Replay) + 仅隐藏手绘线 (Alt+D) — v141
// =========================================================================
(function () {
    const HIDE_DRAW_KEY = "quant_hide_user_drawings_only_v1";

    window.isBarReplayActive = false;
    window.hideUserDrawingsOnly = false;

    try {
        window.hideUserDrawingsOnly = localStorage.getItem(HIDE_DRAW_KEY) === "1";
    } catch (_) {}

    // ---------------- P2-2: 一键单独隐藏/显示手绘线（保留全部指标） ----------------
    function syncHideDrawingsUi() {
        const hide = !!window.hideUserDrawingsOnly;
        const btn = document.getElementById("btnToggleHideDrawings");
        if (btn) {
            btn.classList.toggle("active", hide);
            btn.textContent = hide ? "👁️‍🗨️ 画线:已隐" : "🖊️ 仅隐画线";
            btn.title = hide
                ? "当前已隐藏所有手绘线/多空尺/文字（保留指标），点击恢复显示 (Alt+D)"
                : "仅隐藏所有手绘线、多空盈亏尺与文字标注，保留全部 SMC/均线/副图指标 (Alt+D)";
        }
    }

    window.toggleHideUserDrawingsOnly = function (force) {
        window.hideUserDrawingsOnly = typeof force === "boolean" ? force : !window.hideUserDrawingsOnly;
        try {
            localStorage.setItem(HIDE_DRAW_KEY, window.hideUserDrawingsOnly ? "1" : "0");
        } catch (_) {}
        syncHideDrawingsUi();
        if (typeof renderAllLwPriceLines === "function") renderAllLwPriceLines();
        if (typeof renderDrawOverlayImmediate === "function") renderDrawOverlayImmediate();
        if (typeof showToast === "function") {
            showToast(window.hideUserDrawingsOnly
                ? "🙈 已仅隐藏手绘线与标注（所有技术指标保留，Alt+D 复原）"
                : "🖊️ 已恢复显示全部手绘线与标注");
        }
    };

    // ---------------- P2-1: K 线历史回放推演模式 (Bar Replay) ----------------
    let fullCandles = [];
    let curIndex = 0; // 当前展示到 fullCandles[0..curIndex]（含）
    let isPickingStart = false;
    let isPlaying = false;
    let speedMs = 800; // 1x = 800ms
    let playTimer = null;
    let clickSubscribed = false;

    function formatTs(sec) {
        if (!sec) return "--";
        const d = new Date(sec * 1000);
        const pad = n => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function ensureReplayBarDom() {
        let bar = document.getElementById("barReplayBar");
        if (bar) return bar;
        const shell = document.getElementById("tvChartShell") || document.body;
        bar = document.createElement("div");
        bar.id = "barReplayBar";
        bar.className = "bar-replay-dock";
        bar.style.display = "none";
        bar.innerHTML = `
            <span class="replay-badge" id="replayStatusBadge">⏪ 复盘回放</span>
            <button type="button" class="btn-sm" id="btnReplayPick" onclick="startBarReplayPickMode()" title="点击图上任意历史 K 线作为起点">✂️ 选起点</button>
            <button type="button" class="btn-sm" onclick="jumpBarReplayBack(60)" title="从倒数第 60 根开始回放">-60根</button>
            <span class="replay-divider"></span>
            <button type="button" class="btn-sm" onclick="stepBarReplay(-1)" title="后退一根 K 线 (←)">⏮️</button>
            <button type="button" class="btn-sm active" id="btnReplayPlayPause" onclick="toggleBarReplayPlay()" title="播放 / 暂停 (Space)">▶️ 播放</button>
            <button type="button" class="btn-sm" onclick="stepBarReplay(1)" title="推演下一根 K 线 (→)">⏭️</button>
            <span class="replay-divider"></span>
            <div class="btn-group">
                <button type="button" class="btn-sm replay-spd-btn" data-ms="1600" onclick="setBarReplaySpeed(1600)">0.5x</button>
                <button type="button" class="btn-sm replay-spd-btn active" data-ms="800" onclick="setBarReplaySpeed(800)">1x</button>
                <button type="button" class="btn-sm replay-spd-btn" data-ms="400" onclick="setBarReplaySpeed(400)">2x</button>
                <button type="button" class="btn-sm replay-spd-btn" data-ms="180" onclick="setBarReplaySpeed(180)">4x</button>
            </div>
            <span id="replayProgressText" class="replay-progress">--</span>
            <button type="button" class="btn-sm" onclick="exitBarReplayMode()" style="color:#f87171; border-color:rgba(248,113,113,0.45);" title="退出回放并恢复实时行情 (Esc)">⏹️ 退出</button>
        `;
        shell.appendChild(bar);
        return bar;
    }

    function stopPlayTimer() {
        isPlaying = false;
        if (playTimer) {
            clearInterval(playTimer);
            playTimer = null;
        }
        syncReplayUi();
    }

    function syncReplayUi() {
        const bar = document.getElementById("barReplayBar");
        if (bar) bar.style.display = window.isBarReplayActive ? "flex" : "none";

        const topBtn = document.getElementById("btnTvBarReplay");
        if (topBtn) topBtn.classList.toggle("active", window.isBarReplayActive);
        const drawerBtn = document.getElementById("btnDrawerBarReplay");
        if (drawerBtn) drawerBtn.classList.toggle("active", window.isBarReplayActive);

        const pickBtn = document.getElementById("btnReplayPick");
        if (pickBtn) pickBtn.classList.toggle("active", isPickingStart);

        const playBtn = document.getElementById("btnReplayPlayPause");
        if (playBtn) {
            playBtn.textContent = isPlaying ? "⏸️ 暂停" : "▶️ 播放";
            playBtn.classList.toggle("active", isPlaying);
        }

        const badge = document.getElementById("replayStatusBadge");
        if (badge) {
            badge.textContent = isPickingStart ? "✂️ 请点击 K 线选起点" : "⏪ 复盘回放";
        }

        const prog = document.getElementById("replayProgressText");
        if (prog && fullCandles.length) {
            const c = fullCandles[curIndex];
            prog.textContent = isPickingStart
                ? "点击图上任意历史 K 线截断"
                : `${formatTs(c && c.time)} · ${curIndex + 1}/${fullCandles.length}`;
        }

        document.querySelectorAll(".replay-spd-btn").forEach(b => {
            b.classList.toggle("active", Number(b.getAttribute("data-ms")) === speedMs);
        });
    }

    function renderCurrentReplayFrame() {
        if (!window.isBarReplayActive || !fullCandles.length) return;
        const safeIdx = Math.max(20, Math.min(fullCandles.length - 1, curIndex));
        curIndex = safeIdx;
        const slice = fullCandles.slice(0, curIndex + 1);
        if (typeof window.renderReplayCandleFrame === "function") {
            window.renderReplayCandleFrame(slice);
        }
        syncReplayUi();
    }

    function bindChartClickForReplay() {
        if (clickSubscribed || typeof lwChart === "undefined" || !lwChart) return;
        clickSubscribed = true;
        lwChart.subscribeClick((param) => {
            if (!window.isBarReplayActive || !isPickingStart || !param || !param.time) return;
            const idx = fullCandles.findIndex(c => c.time >= param.time);
            if (idx >= 20) {
                isPickingStart = false;
                curIndex = idx;
                renderCurrentReplayFrame();
                if (typeof showToast === "function") {
                    showToast(`✂️ 已截断至 ${formatTs(fullCandles[curIndex].time)}，按 → 或 Space 开始逐根推演`);
                }
            } else if (typeof showToast === "function") {
                showToast("请选择更靠右的历史 K 线（至少保留 20 根用于计算指标）");
            }
        });
    }

    window.startBarReplayPickMode = function () {
        if (!window.isBarReplayActive) return;
        stopPlayTimer();
        isPickingStart = true;
        // 切回完整历史方便选起点
        if (typeof window.renderReplayCandleFrame === "function" && fullCandles.length) {
            window.renderReplayCandleFrame(fullCandles);
        }
        syncReplayUi();
        if (typeof showToast === "function") showToast("✂️ 请直接点击图上任意一根历史 K 线作为回放起点");
    };

    window.jumpBarReplayBack = function (barsBack = 60) {
        if (!window.isBarReplayActive || fullCandles.length < 30) return;
        stopPlayTimer();
        isPickingStart = false;
        curIndex = Math.max(25, fullCandles.length - 1 - Number(barsBack || 60));
        renderCurrentReplayFrame();
    };

    window.stepBarReplay = function (delta = 1) {
        if (!window.isBarReplayActive || !fullCandles.length) return;
        if (isPickingStart) {
            isPickingStart = false;
            curIndex = Math.max(25, fullCandles.length - 61);
        } else {
            const next = curIndex + delta;
            if (next >= fullCandles.length) {
                stopPlayTimer();
                if (typeof showToast === "function") showToast("✅ 已推演至最新一根 K 线");
                return;
            }
            curIndex = Math.max(20, next);
        }
        renderCurrentReplayFrame();
    };

    window.toggleBarReplayPlay = function () {
        if (!window.isBarReplayActive) return;
        if (isPlaying) {
            stopPlayTimer();
            return;
        }
        if (isPickingStart) {
            isPickingStart = false;
            curIndex = Math.max(25, fullCandles.length - 61);
            renderCurrentReplayFrame();
        }
        isPlaying = true;
        syncReplayUi();
        playTimer = setInterval(() => {
            if (!window.isBarReplayActive || !isPlaying) {
                stopPlayTimer();
                return;
            }
            if (curIndex >= fullCandles.length - 1) {
                stopPlayTimer();
                if (typeof showToast === "function") showToast("✅ 回放推演完毕");
                return;
            }
            curIndex++;
            renderCurrentReplayFrame();
        }, speedMs);
    };

    window.setBarReplaySpeed = function (ms) {
        speedMs = Number(ms) || 800;
        if (isPlaying) {
            stopPlayTimer();
            window.toggleBarReplayPlay();
        } else {
            syncReplayUi();
        }
    };

    window.toggleBarReplayMode = function (force) {
        const next = typeof force === "boolean" ? force : !window.isBarReplayActive;
        if (!next) {
            window.exitBarReplayMode();
            return;
        }
        const base = typeof window.getFullReplayBaseCandles === "function" ? window.getFullReplayBaseCandles() : [];
        if (!Array.isArray(base) || base.length < 35) {
            if (typeof showToast === "function") showToast("当前 K 线数据不足，请等待行情加载完成后再开启回放");
            return;
        }
        fullCandles = base.slice();
        window.isBarReplayActive = true;
        isPickingStart = true;
        curIndex = Math.max(25, fullCandles.length - 61);
        ensureReplayBarDom();
        bindChartClickForReplay();
        syncReplayUi();
        if (typeof showToast === "function") {
            showToast("⏪ 已进入 K 线回放：点击任意历史 K 线截断，或点「-60根」直接开演");
        }
    };

    window.exitBarReplayMode = function () {
        if (!window.isBarReplayActive) return;
        stopPlayTimer();
        window.isBarReplayActive = false;
        isPickingStart = false;
        fullCandles = [];
        syncReplayUi();
        if (typeof fetchAndRenderStrategyChart === "function") {
            fetchAndRenderStrategyChart(false);
        }
        if (typeof showToast === "function") showToast("⏹️ 已退出回放，恢复实时行情");
    };

    // 键盘快捷键：Alt+P 回放开关，Alt+D 仅隐画线，回放时 ← / → 步进、Space 播放暂停、Esc 退出
    document.addEventListener("keydown", (e) => {
        const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : "";
        if (tag === "input" || tag === "textarea" || tag === "select") return;

        if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "p" || e.key === "P")) {
            e.preventDefault();
            window.toggleBarReplayMode();
            return;
        }
        if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "d" || e.key === "D")) {
            e.preventDefault();
            window.toggleHideUserDrawingsOnly();
            return;
        }

        if (!window.isBarReplayActive) return;
        if (e.key === "ArrowRight") {
            e.preventDefault();
            window.stepBarReplay(1);
        } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            window.stepBarReplay(-1);
        } else if (e.key === " " && !e.altKey && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            e.stopImmediatePropagation();
            window.toggleBarReplayPlay();
        } else if (e.key === "Escape") {
            e.preventDefault();
            window.exitBarReplayMode();
        }
    }, true);

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", syncHideDrawingsUi);
    } else {
        setTimeout(syncHideDrawingsUi, 200);
    }
})();
