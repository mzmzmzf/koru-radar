// =========================================================================
// ⚡ 毫秒级公共 WebSocket 实时行情流引擎 (Binance USD-M Futures /market + OKX v5 /business) — v146
// 采用 2026 官方端点：Binance /market/ws 与 OKX 443 端口 /ws/v5/business
// =========================================================================
(function () {
    const BN_WS_MARKET_BASE = "wss://fstream.binance.com/market";
    const OKX_WS_HOSTS = ["ws.okx.com", "wsaws.okx.com"];
    const OKX_WS_BIZ_PATH = "/ws/v5/business";
    let okxWsHostIdx = 0;

    const BN_INT_MAP = {
        "1": "1m", "5": "5m", "15": "15m", "60": "1h",
        "240": "4h", "D": "1d", "3D": "3d", "W": "1w", "M": "1M"
    };
    const OKX_BAR_MAP = {
        "1": "1m", "5": "5m", "15": "15m", "60": "1H",
        "240": "4H", "D": "1Dutc", "3D": "3Dutc", "W": "1Wutc", "M": "1Mutc"
    };

    const WS_STALE_TIMEOUT_MS = 45000;
    const WS_OKX_PONG_TIMEOUT_MS = 10000;
    const WS_WATCHDOG_INTERVAL_MS = 10000;

    let ws = null;
    let activeKey = "";
    let activeSym = null;
    let activeInterval = "";
    let activeProvider = "";
    let pingTimer = null;
    let watchdogTimer = null;
    let reconnectTimer = null;
    let reconnectAttempt = 0;
    let lastTickTs = 0;
    let lastActivityTs = 0;
    let okxPingSentTs = 0;
    let tickCount = 0;
    let manualClosed = false;

    function setWsBadge(state, detail = "") {
        const el = document.getElementById("wsLiveStatusDot");
        if (!el) return;
        el.classList.remove("ws-live", "ws-reconnecting", "ws-poll");
        if (state === "live") {
            el.classList.add("ws-live");
            el.title = `WebSocket 毫秒级直连中 (${detail}) · 点击手动重连`;
        } else if (state === "connecting") {
            el.classList.add("ws-reconnecting");
            el.title = `正在连接实时 WebSocket (${detail})...`;
        } else {
            el.classList.add("ws-poll");
            el.title = detail ? `当前使用轮询模式 (${detail})` : "当前使用轮询模式";
        }
    }

    function clearTimers() {
        if (pingTimer) {
            clearInterval(pingTimer);
            pingTimer = null;
        }
        if (watchdogTimer) {
            clearInterval(watchdogTimer);
            watchdogTimer = null;
        }
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        okxPingSentTs = 0;
    }

    function startWatchdog(sock, isOkx) {
        if (watchdogTimer) {
            clearInterval(watchdogTimer);
            watchdogTimer = null;
        }
        lastActivityTs = Date.now();
        okxPingSentTs = 0;
        watchdogTimer = setInterval(() => {
            if (ws !== sock || manualClosed || document.hidden) return;
            if (sock.readyState !== WebSocket.OPEN) return;
            const now = Date.now();
            const pongTimedOut = isOkx && okxPingSentTs > 0 && (now - okxPingSentTs) > WS_OKX_PONG_TIMEOUT_MS;
            const dataStale = lastActivityTs > 0 && (now - lastActivityTs) > WS_STALE_TIMEOUT_MS;
            if (pongTimedOut || dataStale) {
                if (isOkx && OKX_WS_HOSTS.length >= 2) {
                    okxWsHostIdx = (okxWsHostIdx + 1) % OKX_WS_HOSTS.length;
                }
                setWsBadge("connecting", `${activeProvider} ${pongTimedOut ? "心跳超时" : "静默超时"}·自愈重连`);
                closeSocketQuietly();
                scheduleReconnect();
            }
        }, WS_WATCHDOG_INTERVAL_MS);
    }

    function closeSocketQuietly() {
        clearTimers();
        if (ws) {
            const old = ws;
            ws = null;
            try {
                old.onopen = null;
                old.onmessage = null;
                old.onerror = null;
                old.onclose = null;
                if (old.readyState === WebSocket.OPEN || old.readyState === WebSocket.CONNECTING) {
                    old.close();
                }
            } catch (_) {}
        }
    }

    function scheduleReconnect() {
        if (manualClosed || !activeSym || !activeInterval) return;
        if (document.hidden) return;
        clearTimeout(reconnectTimer);
        const delay = Math.min(15000, 1500 * Math.pow(1.7, Math.min(reconnectAttempt, 5)));
        reconnectAttempt++;
        setWsBadge("connecting", `${activeProvider} 重连中(${Math.round(delay / 1000)}s)`);
        reconnectTimer = setTimeout(() => {
            connectCurrentStream(true);
        }, delay);
    }

    function handleIncomingTick(bar, isClosed) {
        if (!bar || !isFinite(bar.time) || !isFinite(bar.close) || bar.close <= 0) return;
        lastTickTs = Date.now();
        tickCount++;

        if (window.isBarReplayActive) return;

        if (typeof window.applyLiveWsCandleTick === "function") {
            window.applyLiveWsCandleTick(bar, !!isClosed, activeSym, activeInterval);
        }
        if (typeof window.applyLiveWsTickToDualChart === "function" && activeSym) {
            window.applyLiveWsTickToDualChart(activeSym.id, bar);
        }
        if (typeof window.evaluateAlertCenterTick === "function") {
            const symKey = typeof window.getCurrentSymKey === "function" ? window.getCurrentSymKey() : (activeSym ? activeSym.id : "");
            if (symKey) {
                const chgEl = document.getElementById("omHeaderLiveChg");
                const chgNum = chgEl ? parseFloat(String(chgEl.textContent || "").replace(/[^0-9.+-]/g, "")) : NaN;
                window.evaluateAlertCenterTick(symKey, bar.close, chgNum);
            }
        }
    }

    function connectBinanceWs(symObj, interval) {
        const bnInt = BN_INT_MAP[interval] || "15m";
        const symbol = String(symObj?.bnSymbol || symObj?.ticker || "BTCUSDC").toUpperCase().replace(/[^A-Z0-9]/g, "");
        const streamName = `${symbol.toLowerCase()}@kline_${bnInt}`;
        const url = `${BN_WS_MARKET_BASE}/ws/${streamName}`;
        activeProvider = `Binance ${symbol} ${bnInt}`;
        setWsBadge("connecting", activeProvider);

        try {
            const sock = new WebSocket(url);
            ws = sock;
            sock.onopen = () => {
                if (ws !== sock) return;
                reconnectAttempt = 0;
                setWsBadge("live", activeProvider);
                startWatchdog(sock, false);
            };
            sock.onmessage = (evt) => {
                if (ws !== sock) return;
                lastActivityTs = Date.now();
                try {
                    const msg = JSON.parse(evt.data);
                    const k = msg && msg.k;
                    if (!k) return;
                    const bar = {
                        time: Math.floor(Number(k.t) / 1000),
                        open: parseFloat(k.o),
                        high: parseFloat(k.h),
                        low: parseFloat(k.l),
                        close: parseFloat(k.c),
                        vol: parseFloat(k.v) || 0
                    };
                    handleIncomingTick(bar, Boolean(k.x));
                } catch (_) {}
            };
            sock.onerror = () => {
                if (ws !== sock) return;
                setWsBadge("connecting", `${activeProvider} 通道波动`);
            };
            sock.onclose = () => {
                if (ws !== sock) return;
                ws = null;
                scheduleReconnect();
            };
        } catch (_) {
            scheduleReconnect();
        }
    }

    function connectOkxWs(symObj, interval) {
        const barCode = OKX_BAR_MAP[interval] || "15m";
        const tk = String(symObj?.ticker || "BTC").toUpperCase();
        const instId = symObj?._resolvedOkxInstId || symObj?.okxInstId || `${tk}-USDT-SWAP`;
        const channel = `candle${barCode}`;
        const host = OKX_WS_HOSTS[okxWsHostIdx % OKX_WS_HOSTS.length];
        const hostTag = host.startsWith("wsaws") ? "AWS备用" : "主节点";
        const url = "wss://" + host + OKX_WS_BIZ_PATH;
        activeProvider = `OKX·${hostTag} ${instId} ${barCode}`;
        setWsBadge("connecting", activeProvider);

        let opened = false;
        let hostRotated = false;
        const rotateHostIfNeeded = () => {
            if (hostRotated || OKX_WS_HOSTS.length < 2) return;
            if (!opened || reconnectAttempt >= 1) {
                hostRotated = true;
                okxWsHostIdx = (okxWsHostIdx + 1) % OKX_WS_HOSTS.length;
            }
        };

        try {
            const sock = new WebSocket(url);
            ws = sock;
            sock.onopen = () => {
                if (ws !== sock) return;
                opened = true;
                reconnectAttempt = 0;
                try {
                    sock.send(JSON.stringify({
                        op: "subscribe",
                        args: [{ channel, instId }]
                    }));
                } catch (_) {}
                setWsBadge("live", activeProvider);
                startWatchdog(sock, true);
                pingTimer = setInterval(() => {
                    if (ws === sock && sock.readyState === WebSocket.OPEN) {
                        try {
                            okxPingSentTs = Date.now();
                            sock.send("ping");
                        } catch (_) {}
                    }
                }, 22000);
            };
            sock.onmessage = (evt) => {
                if (ws !== sock) return;
                lastActivityTs = Date.now();
                okxPingSentTs = 0;
                if (evt.data === "pong") return;
                try {
                    const msg = JSON.parse(evt.data);
                    if (!msg || !Array.isArray(msg.data) || !msg.data.length) return;
                    const r = msg.data[0];
                    if (!Array.isArray(r) || r.length < 6) return;
                    const bar = {
                        time: Math.floor(Number(r[0]) / 1000),
                        open: parseFloat(r[1]),
                        high: parseFloat(r[2]),
                        low: parseFloat(r[3]),
                        close: parseFloat(r[4]),
                        vol: parseFloat(r[5]) || 0
                    };
                    const isClosed = String(r[8] || "0") === "1";
                    handleIncomingTick(bar, isClosed);
                } catch (_) {}
            };
            sock.onerror = () => {
                if (ws !== sock) return;
                setWsBadge("connecting", `${activeProvider} 通道波动`);
            };
            sock.onclose = () => {
                if (ws !== sock) return;
                ws = null;
                clearTimers();
                rotateHostIfNeeded();
                scheduleReconnect();
            };
        } catch (_) {
            rotateHostIfNeeded();
            scheduleReconnect();
        }
    }

    function connectCurrentStream(force = false) {
        if (!activeSym || !activeInterval) return;
        if (typeof chartEngineMode !== "undefined" && chartEngineMode !== "STRAT") {
            closeSocketQuietly();
            setWsBadge("poll", "TV原版引擎");
            return;
        }
        if (activeSym.market === "US") {
            closeSocketQuietly();
            setWsBadge("poll", "美股定时轮询");
            return;
        }
        const key = `${activeSym.market}:${activeSym.id}:${activeSym._resolvedOkxInstId || activeSym.okxInstId || activeSym.bnSymbol || activeSym.ticker}:${activeInterval}`;
        if (!force && key === activeKey && ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
            return;
        }
        activeKey = key;
        manualClosed = false;
        closeSocketQuietly();

        if (activeSym.market === "BN") {
            connectBinanceWs(activeSym, activeInterval);
        } else {
            connectOkxWs(activeSym, activeInterval);
        }
    }

    window.syncLiveWsStream = function (symObj, interval) {
        if (!symObj || !interval) return;
        activeSym = symObj;
        activeInterval = String(interval);
        connectCurrentStream(false);
    };

    window.reconnectLiveWsStream = function () {
        reconnectAttempt = 0;
        if (!activeSym && typeof getActiveSymbolObj === "function") {
            activeSym = getActiveSymbolObj();
        }
        if (!activeInterval && typeof tvInterval !== "undefined") {
            activeInterval = String(tvInterval);
        }
        connectCurrentStream(true);
        if (typeof showToast === "function") {
            showToast(`⚡ 已重新建立实时行情 WebSocket (${activeProvider || "自动"})`);
        }
    };

    window.getLiveWsStatus = function () {
        return {
            connected: !!(ws && ws.readyState === WebSocket.OPEN),
            provider: activeProvider,
            lastTickTs,
            tickCount
        };
    };

    document.addEventListener("visibilitychange", () => {
        if (!document.hidden && activeSym && activeInterval) {
            const isStale = lastActivityTs > 0 && (Date.now() - lastActivityTs) > WS_STALE_TIMEOUT_MS;
            if (!ws || ws.readyState !== WebSocket.OPEN || isStale) {
                reconnectAttempt = 0;
                connectCurrentStream(true);
            }
        }
    });

    window.addEventListener("online", () => {
        if (activeSym && activeInterval) {
            reconnectAttempt = 0;
            connectCurrentStream(true);
        }
    });
})();
