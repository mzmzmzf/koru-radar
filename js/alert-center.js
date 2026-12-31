/* ============================================================================
   统一价格告警中心 (Alert Manager + 桌面系统通知 + 触发历史 · v154)
   - 与 v146 WebSocket 毫秒级实时跳价直接联动
   - 支持指定价位（上破/下破）、24h涨跌幅阈值、一键导入当前图上水平线
   - 触发时：浏览器原生 Notification 桌面通知 + 双音提示音 + 站内弹窗 + 历史日志
   ============================================================================ */
(function () {
    const STORAGE_KEY = "quant_alert_center_v1";
    let isOpen = false;
    let state = { alerts: [], logs: [] };

    function loadState() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && Array.isArray(parsed.alerts)) state.alerts = parsed.alerts;
                if (parsed && Array.isArray(parsed.logs)) state.logs = parsed.logs;
            }
        } catch (e) {}
    }

    function saveState() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                alerts: state.alerts.slice(0, 60),
                logs: state.logs.slice(0, 40)
            }));
        } catch (e) {}
        updateBadgeCount();
    }

    function esc(str) {
        return String(str || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function getActiveSymInfo() {
        const symObj = typeof getActiveSymbolObj === "function" ? getActiveSymbolObj() : null;
        const symKey = typeof getCurrentSymKey === "function" ? getCurrentSymKey() : (symObj ? symObj.id : "BTCUSDC");
        const label = symObj ? (symObj.label || symKey) : symKey;
        const price = (Array.isArray(window.lwLastDataCache) && window.lwLastDataCache.length)
            ? Number(window.lwLastDataCache[window.lwLastDataCache.length - 1].close)
            : 0;
        const dec = typeof getActiveSymbolDecimals === "function" ? getActiveSymbolDecimals(price || 100) : 2;
        return { symKey, label, price, dec };
    }

    function playAlertChime() {
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            const ctx = new AudioCtx();
            const now = ctx.currentTime;
            [880, 1174.66].forEach((freq, i) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = "sine";
                osc.frequency.setValueAtTime(freq, now + i * 0.12);
                gain.gain.setValueAtTime(0.001, now + i * 0.12);
                gain.gain.exponentialRampToValueAtTime(0.14, now + i * 0.12 + 0.02);
                gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.12 + 0.28);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now + i * 0.12);
                osc.stop(now + i * 0.12 + 0.3);
            });
        } catch (e) {}
    }

    function sendDesktopNotification(title, body) {
        try {
            if ("Notification" in window && Notification.permission === "granted") {
                new Notification(title, { body, tag: "quant-alert-" + Date.now() });
            }
        } catch (e) {}
    }

    function updateBadgeCount() {
        const activeCount = state.alerts.filter(a => a.enabled).length;
        const badge = document.getElementById("alertCenterCountBadge");
        if (badge) {
            badge.textContent = activeCount > 0 ? String(activeCount) : "";
            badge.style.display = activeCount > 0 ? "inline-flex" : "none";
        }
    }

    function ensureDom() {
        if (document.getElementById("alertCenterDrawer")) return;
        const card = document.getElementById("tvChartCard");
        const target = document.getElementById("omDrawerIndicators");
        if (!card) return;

        const el = document.createElement("div");
        el.id = "alertCenterDrawer";
        el.className = "alert-center-drawer";
        el.innerHTML = `
            <div class="ac-header">
                <div class="ac-title-wrap">
                    <span class="ac-title">🔔 统一告警中心</span>
                    <span class="ac-sym-tag" id="acActiveSymTag">--</span>
                    <button type="button" class="btn-sm" id="btnAcNotifPerm" onclick="requestAlertDesktopPerm()" style="font-size:10px; padding:1px 7px;">🖥️ 开启系统通知</button>
                </div>
                <div class="ac-header-right">
                    <button type="button" class="btn-sm" onclick="importChartHLinesToAlerts()" title="把当前图上已画的水平线一键导入告警中心" style="font-size:10.5px; color:var(--neon-cyan); border-color:rgba(56,189,248,0.4);">📥 导入图上水平线</button>
                    <button type="button" class="btn-sm" onclick="toggleAlertCenter(false)" title="关闭告警中心">✕</button>
                </div>
            </div>
            <div class="ac-form-row">
                <select id="acCondSelect" class="form-input ac-select">
                    <option value="above">价格上破 ≥</option>
                    <option value="below">价格下破 ≤</option>
                    <option value="chg_up">24h涨幅 ≥ +%</option>
                    <option value="chg_dn">24h跌幅 ≤ -%</option>
                </select>
                <input type="number" id="acValueInput" step="any" class="form-input ac-input" placeholder="目标价位 / 涨跌幅%">
                <input type="text" id="acNoteInput" class="form-input ac-note-input" placeholder="备注（如：前高突破 / 颈线止损）">
                <button type="button" class="btn-sm ac-add-btn" onclick="addAlertFromForm()">+ 添加警报</button>
            </div>
            <div class="ac-quick-presets" id="acQuickPresets"></div>
            <div class="ac-body-grid">
                <div class="ac-col">
                    <div class="ac-col-title">运行中的警报 (<span id="acActiveListCount">0</span>)</div>
                    <div id="acAlertList" class="ac-list"></div>
                </div>
                <div class="ac-col">
                    <div class="ac-col-title">
                        <span>历史触发日志</span>
                        <button type="button" class="btn-sm" onclick="clearAlertTriggerLogs()" style="font-size:9.5px; padding:0 5px; color:var(--text-muted);">清空</button>
                    </div>
                    <div id="acLogList" class="ac-list"></div>
                </div>
            </div>
        `;
        if (target && target.parentNode) {
            target.parentNode.insertBefore(el, target.nextSibling);
        } else {
            card.appendChild(el);
        }
    }

    function syncNotifButton() {
        const btn = document.getElementById("btnAcNotifPerm");
        if (!btn) return;
        if (!("Notification" in window)) {
            btn.textContent = "🖥️ 浏览器不支持通知";
            btn.disabled = true;
            return;
        }
        if (Notification.permission === "granted") {
            btn.textContent = "✅ 系统通知已开启";
            btn.style.color = "var(--neon-emerald)";
            btn.style.borderColor = "rgba(16,185,129,0.45)";
        } else if (Notification.permission === "denied") {
            btn.textContent = "🚫 系统通知被拦截";
            btn.style.color = "var(--neon-amber)";
        } else {
            btn.textContent = "🖥️ 开启系统通知";
            btn.style.color = "var(--neon-cyan)";
        }
    }

    function renderAlertCenter() {
        ensureDom();
        syncNotifButton();
        const info = getActiveSymInfo();
        const symTag = document.getElementById("acActiveSymTag");
        if (symTag) symTag.textContent = `${info.label} ${info.price > 0 ? info.price.toFixed(info.dec) : ""}`;

        const presetsEl = document.getElementById("acQuickPresets");
        if (presetsEl && info.price > 0) {
            const pUp1 = (info.price * 1.01).toFixed(info.dec);
            const pUp2 = (info.price * 1.02).toFixed(info.dec);
            const pDn1 = (info.price * 0.99).toFixed(info.dec);
            const pDn2 = (info.price * 0.98).toFixed(info.dec);
            presetsEl.innerHTML = `
                <span style="color:var(--text-muted); font-size:10.5px;">快捷预设:</span>
                <button type="button" class="btn-sm" onclick="quickAddPriceAlert('above', ${pUp1}, '+1%突破')">+1% (${pUp1})</button>
                <button type="button" class="btn-sm" onclick="quickAddPriceAlert('above', ${pUp2}, '+2%突破')">+2% (${pUp2})</button>
                <button type="button" class="btn-sm" onclick="quickAddPriceAlert('below', ${pDn1}, '-1%回踩')">-1% (${pDn1})</button>
                <button type="button" class="btn-sm" onclick="quickAddPriceAlert('below', ${pDn2}, '-2%防守')">-2% (${pDn2})</button>
            `;
        }

        const listEl = document.getElementById("acAlertList");
        const cntEl = document.getElementById("acActiveListCount");
        if (cntEl) cntEl.textContent = String(state.alerts.filter(a => a.enabled).length);
        if (listEl) {
            if (state.alerts.length === 0) {
                listEl.innerHTML = `<div class="ac-empty">暂无警报，可在上方输入目标价或点击“导入图上水平线”。</div>`;
            } else {
                const condLabel = { above: "≥", below: "≤", chg_up: "24h涨幅 ≥ +", chg_dn: "24h跌幅 ≤ -" };
                listEl.innerHTML = state.alerts.map(a => `
                    <div class="ac-item ${a.enabled ? "" : "is-paused"}">
                        <div class="ac-item-main">
                            <span class="ac-item-sym">${esc(a.label || a.symKey)}</span>
                            <span class="ac-item-cond">${condLabel[a.cond] || ""}${a.value}${a.cond.startsWith("chg_") ? "%" : ""}</span>
                            ${a.note ? `<span class="ac-item-note">${esc(a.note)}</span>` : ""}
                        </div>
                        <div class="ac-item-ops">
                            <button type="button" class="btn-sm" onclick="toggleAlertItem('${a.id}')" title="${a.enabled ? "暂停" : "重新启用"}">${a.enabled ? "⏸" : "▶"}</button>
                            <button type="button" class="btn-sm" onclick="deleteAlertItem('${a.id}')" style="color:var(--neon-red);" title="删除">✕</button>
                        </div>
                    </div>
                `).join("");
            }
        }

        const logEl = document.getElementById("acLogList");
        if (logEl) {
            if (state.logs.length === 0) {
                logEl.innerHTML = `<div class="ac-empty">尚无触发记录，WebSocket 实时跳价命中后会自动记录在此。</div>`;
            } else {
                logEl.innerHTML = state.logs.map(l => `
                    <div class="ac-log-item">
                        <span class="ac-log-time">${esc(l.time)}</span>
                        <span class="ac-log-msg">${esc(l.text)}</span>
                    </div>
                `).join("");
            }
        }
        updateBadgeCount();
    }

    window.requestAlertDesktopPerm = function () {
        if (!("Notification" in window)) return;
        Notification.requestPermission().then(() => {
            syncNotifButton();
            if (Notification.permission === "granted" && typeof showToast === "function") {
                showToast("✅ 已开启浏览器桌面通知，切到其他标签也能秒收触价警报");
            }
        });
    };

    window.quickAddPriceAlert = function (cond, value, note) {
        const info = getActiveSymInfo();
        const v = Number(value);
        if (!isFinite(v) || v <= 0) return;
        state.alerts.unshift({
            id: "ac_" + Date.now() + "_" + Math.random().toString(36).slice(2, 5),
            symKey: info.symKey,
            label: info.label,
            cond,
            value: v,
            note: note || "",
            enabled: true,
            createdAt: Date.now()
        });
        saveState();
        renderAlertCenter();
        if (typeof showToast === "function") showToast(`🔔 已添加 ${info.label} ${cond === "above" ? "上破" : "下破"} ${v} 提醒`);
    };

    window.addAlertFromForm = function () {
        const condEl = document.getElementById("acCondSelect");
        const valEl = document.getElementById("acValueInput");
        const noteEl = document.getElementById("acNoteInput");
        if (!condEl || !valEl) return;
        const val = parseFloat(valEl.value);
        if (!isFinite(val) || val <= 0) {
            if (typeof showToast === "function") showToast("请输入有效的目标数值");
            return;
        }
        const info = getActiveSymInfo();
        state.alerts.unshift({
            id: "ac_" + Date.now() + "_" + Math.random().toString(36).slice(2, 5),
            symKey: info.symKey,
            label: info.label,
            cond: condEl.value,
            value: val,
            note: noteEl ? noteEl.value.trim() : "",
            enabled: true,
            createdAt: Date.now()
        });
        valEl.value = "";
        if (noteEl) noteEl.value = "";
        saveState();
        renderAlertCenter();
        if (typeof showToast === "function") showToast(`🔔 已创建 ${info.label} 警报`);
    };

    window.importChartHLinesToAlerts = function () {
        const info = getActiveSymInfo();
        const hMap = window.customHorizontalLines || {};
        const list = Array.isArray(hMap[info.symKey]) ? hMap[info.symKey] : [];
        if (!list.length) {
            if (typeof showToast === "function") showToast("当前品种图上暂无自定义水平线可导入");
            return;
        }
        let added = 0;
        list.forEach(h => {
            const p = Number(h.price);
            if (!isFinite(p) || p <= 0) return;
            const cond = info.price > 0 ? (p >= info.price ? "above" : "below") : "above";
            const exists = state.alerts.some(a => a.symKey === info.symKey && a.enabled && Math.abs(a.value - p) < 1e-6);
            if (exists) return;
            state.alerts.unshift({
                id: "ac_" + Date.now() + "_" + Math.random().toString(36).slice(2, 5),
                symKey: info.symKey,
                label: info.label,
                cond,
                value: p,
                note: h.note || "图上水平线",
                enabled: true,
                createdAt: Date.now()
            });
            added++;
        });
        saveState();
        renderAlertCenter();
        if (typeof showToast === "function") showToast(added > 0 ? `📥 已导入 ${added} 条图上水平线到告警中心` : "图上水平线均已在告警列表中");
    };

    window.toggleAlertItem = function (id) {
        const a = state.alerts.find(x => x.id === id);
        if (!a) return;
        a.enabled = !a.enabled;
        saveState();
        renderAlertCenter();
    };

    window.deleteAlertItem = function (id) {
        state.alerts = state.alerts.filter(x => x.id !== id);
        saveState();
        renderAlertCenter();
    };

    window.clearAlertTriggerLogs = function () {
        state.logs = [];
        saveState();
        renderAlertCenter();
    };

    window.evaluateAlertCenterTick = function (symKey, price, chgPct) {
        if (!state.alerts.length) return;
        const p = Number(price);
        const chg = Number(chgPct);
        let changed = false;
        const nowStr = new Date().toLocaleTimeString("zh-CN", { hour12: false });

        for (const a of state.alerts) {
            if (!a.enabled) continue;
            if (a.symKey !== symKey) continue;
            let hit = false;
            if (a.cond === "above" && isFinite(p) && p >= a.value) hit = true;
            else if (a.cond === "below" && isFinite(p) && p <= a.value) hit = true;
            else if (a.cond === "chg_up" && isFinite(chg) && chg >= a.value) hit = true;
            else if (a.cond === "chg_dn" && isFinite(chg) && chg <= -Math.abs(a.value)) hit = true;

            if (hit) {
                a.enabled = false;
                a.triggeredAt = Date.now();
                changed = true;
                const condTxt = a.cond === "above" ? `上破 ${a.value}` : (a.cond === "below" ? `下破 ${a.value}` : (a.cond === "chg_up" ? `涨幅达 +${a.value}%` : `跌幅达 -${a.value}%`));
                const msg = `${a.label || a.symKey} ${condTxt}（现价 ${p}${a.note ? " · " + a.note : ""}）`;
                state.logs.unshift({ time: nowStr, text: msg });
                playAlertChime();
                sendDesktopNotification(`🔔 触价提醒 · ${a.label || a.symKey}`, msg);
                if (typeof showToast === "function") showToast(`🔔 告警触发：${msg}`);
            }
        }
        if (changed) {
            saveState();
            if (isOpen) renderAlertCenter();
        }
    };

    window.toggleAlertCenter = function (forceState) {
        ensureDom();
        const el = document.getElementById("alertCenterDrawer");
        const btn = document.getElementById("btnOmCircleAlerts");
        const indBtn = document.getElementById("btnIndAlertCenter");
        isOpen = typeof forceState === "boolean" ? forceState : !isOpen;
        if (isOpen) {
            if (typeof closeAllOmDrawers === "function") closeAllOmDrawers();
            if (typeof window.toggleMtfMatrix === "function") window.toggleMtfMatrix(false);
        }
        if (el) el.classList.toggle("open", isOpen);
        if (btn) btn.classList.toggle("active", isOpen);
        if (indBtn) indBtn.classList.toggle("active", isOpen);
        if (isOpen) renderAlertCenter();
    };

    loadState();
    document.addEventListener("DOMContentLoaded", updateBadgeCount);
})();
