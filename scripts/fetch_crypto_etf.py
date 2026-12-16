#!/usr/bin/env python3
"""
Auto-fetch BTC & ETH Spot ETF daily net flows (Farside Investors + Jina Reader fallback)
and Stablecoin Total Market Cap (DeFiLlama) into data/crypto_etf_history.json.

Usage:
  python3 scripts/fetch_crypto_etf.py
  python3 scripts/fetch_crypto_etf.py --import-csv path/to/btc_etf.csv --asset btc
"""
import argparse
import csv
import datetime as dt
import json
import os
import re
import sys
import urllib.request
from html.parser import HTMLParser

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_PATH = os.path.join(ROOT_DIR, "data", "crypto_etf_history.json")

FARSIDE_URLS = {
    "btc": "https://farside.co.uk/bitcoin-etf-flow-all-data/",
    "eth": "https://farside.co.uk/ethereum-etf-flow-all-data/",
}
DEFILLAMA_STABLE_URL = "https://stablecoins.llama.fi/stablecoincharts/all"
DEFILLAMA_STABLE_LIST_URL = "https://stablecoins.llama.fi/stablecoins?includePrices=false"

MONTH_MAP = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}


def http_get_text(url: str, timeout: int = 20) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
            ),
            "Accept": "text/html,application/json,text/plain,*/*",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def parse_date_str(raw: str):
    s = (raw or "").strip().strip('"').strip("'")
    if not s:
        return None
    # YYYY-MM-DD or YYYY/MM/DD
    m = re.match(r"^(\d{4})[-/\.](\d{1,2})[-/\.](\d{1,2})$", s)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        try:
            return dt.date(y, mo, d).isoformat()
        except ValueError:
            return None
    # DD Mon YYYY (Farside style: "11 Jan 2024")
    m = re.match(r"^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$", s)
    if m:
        d = int(m.group(1))
        mo = MONTH_MAP.get(m.group(2)[:3].lower())
        y = int(m.group(3))
        if mo:
            try:
                return dt.date(y, mo, d).isoformat()
            except ValueError:
                return None
    # Mon DD, YYYY
    m = re.match(r"^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$", s)
    if m:
        mo = MONTH_MAP.get(m.group(1)[:3].lower())
        d = int(m.group(2))
        y = int(m.group(3))
        if mo:
            try:
                return dt.date(y, mo, d).isoformat()
            except ValueError:
                return None
    return None


def parse_flow_num(raw: str):
    s = (raw or "").strip()
    if not s or s in ("-", "--", "N/A", "n/a", "—", "–"):
        return None
    neg = False
    if s.startswith("(") and s.endswith(")"):
        neg = True
        s = s[1:-1].strip()
    s = s.replace(",", "").replace("$", "").replace("+", "").replace("M", "").replace("m", "").strip()
    # Handle Chinese units if imported from CN CSV (亿 = 100M, 万 = 0.01M)
    mult = 1.0
    if s.endswith("亿"):
        mult = 100.0
        s = s[:-1].strip()
    elif s.endswith("万"):
        mult = 0.01
        s = s[:-1].strip()
    elif s.endswith("B") or s.endswith("b"):
        mult = 1000.0
        s = s[:-1].strip()
    try:
        val = float(s) * mult
        return -abs(val) if neg else val
    except ValueError:
        return None


class TableParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_table = False
        self.in_row = False
        self.in_cell = False
        self.tables = []
        self.cur_table = []
        self.cur_row = []
        self.cur_cell = []

    def handle_starttag(self, tag, attrs):
        t = tag.lower()
        if t == "table":
            self.in_table = True
            self.cur_table = []
        elif t == "tr" and self.in_table:
            self.in_row = True
            self.cur_row = []
        elif t in ("td", "th") and self.in_row:
            self.in_cell = True
            self.cur_cell = []

    def handle_endtag(self, tag):
        t = tag.lower()
        if t in ("td", "th") and self.in_cell:
            self.in_cell = False
            self.cur_row.append(" ".join("".join(self.cur_cell).split()))
        elif t == "tr" and self.in_row:
            self.in_row = False
            if self.cur_row:
                self.cur_table.append(self.cur_row)
        elif t == "table" and self.in_table:
            self.in_table = False
            if self.cur_table:
                self.tables.append(self.cur_table)

    def handle_data(self, data):
        if self.in_cell:
            self.cur_cell.append(data)


def extract_farside_rows_from_grid(grid):
    header_idx = -1
    headers = []
    for i, row in enumerate(grid[:10]):
        joined = " ".join(row).upper()
        if "DATE" in joined and ("TOTAL" in joined or "IBIT" in joined or "ETHA" in joined):
            header_idx = i
            headers = [c.strip() for c in row]
            break
    if header_idx < 0:
        return [], []

    total_idx = len(headers) - 1
    for i, h in enumerate(headers):
        if h.strip().upper() == "TOTAL":
            total_idx = i
            break

    issuers = [h for i, h in enumerate(headers) if i not in (0, total_idx) and h]
    rows = []
    for row in grid[header_idx + 1:]:
        if len(row) < 2:
            continue
        iso = parse_date_str(row[0])
        if not iso:
            continue
        tot = parse_flow_num(row[total_idx]) if total_idx < len(row) else None
        by_issuer = {}
        issuer_sum = 0.0
        has_issuer = False
        for i, h in enumerate(headers):
            if i in (0, total_idx) or not h or i >= len(row):
                continue
            v = parse_flow_num(row[i])
            if v is not None:
                by_issuer[h] = round(v, 2)
                issuer_sum += v
                has_issuer = True
        if tot is None and not has_issuer:
            continue
        if tot is None:
            tot = round(issuer_sum, 2)
        rows.append({
            "date": iso,
            "total": round(tot, 2),
            "byIssuer": by_issuer,
        })
    return issuers, rows


def parse_farside_markdown(md_text: str):
    grid = []
    for line in md_text.splitlines():
        s = line.strip()
        if not s.startswith("|") or s.count("|") < 3:
            continue
        cells = [c.strip() for c in s.strip("|").split("|")]
        if all(re.match(r"^:?-{2,}:?$", c or "") for c in cells):
            continue
        grid.append(cells)
    return extract_farside_rows_from_grid(grid)


def fetch_farside_asset(asset: str):
    url = FARSIDE_URLS[asset]
    # 1. Direct HTML fetch
    try:
        html = http_get_text(url, timeout=20)
        parser = TableParser()
        parser.feed(html)
        best_issuers, best_rows = [], []
        for tbl in parser.tables:
            issuers, rows = extract_farside_rows_from_grid(tbl)
            if len(rows) > len(best_rows):
                best_issuers, best_rows = issuers, rows
        if best_rows:
            return best_issuers, best_rows, "farside-html"
    except Exception as e:
        print(f"[warn] direct HTML fetch failed for {asset}: {e}", file=sys.stderr)

    # 2. Jina Reader fallback (bypasses Cloudflare 403 cleanly)
    try:
        jina_url = "https://r.jina.ai/" + url
        md = http_get_text(jina_url, timeout=25)
        issuers, rows = parse_farside_markdown(md)
        if rows:
            return issuers, rows, "jina-markdown"
    except Exception as e:
        print(f"[warn] Jina fallback failed for {asset}: {e}", file=sys.stderr)

    return [], [], "failed"


def fetch_stablecoins():
    try:
        raw = http_get_text(DEFILLAMA_STABLE_URL, timeout=20)
        arr = json.loads(raw)
        rows = []
        for item in arr:
            ts = int(item.get("date", 0))
            if ts <= 0:
                continue
            d = dt.datetime.utcfromtimestamp(ts).strftime("%Y-%m-%d")
            usd_val = item.get("totalCirculatingUSD", {}).get("peggedUSD")
            if usd_val is None:
                usd_val = item.get("totalCirculating", {}).get("peggedUSD")
            if usd_val is None:
                continue
            rows.append({"date": d, "totalB": round(float(usd_val) / 1e9, 3)})
        # Keep from 2024-01-01 onwards to align with Spot ETF era and stay compact
        rows = [r for r in rows if r["date"] >= "2024-01-01"]
        return rows
    except Exception as e:
        print(f"[warn] DeFiLlama stablecoins fetch failed: {e}", file=sys.stderr)
        return []


def fetch_stablecoin_breakdown():
    """Fetch USDT / USDC / USDe / DAI 7D & 30D net changes and Ethereum/Tron/Solana chain shares from DeFiLlama."""
    try:
        raw = http_get_text(DEFILLAMA_STABLE_LIST_URL, timeout=20)
        payload = json.loads(raw)
        assets = payload.get("peggedAssets") if isinstance(payload, dict) else []
        if not assets:
            return None

        def peg_val(obj):
            if not isinstance(obj, dict):
                return 0.0
            v = obj.get("peggedUSD")
            try:
                return float(v) if v is not None else 0.0
            except (TypeError, ValueError):
                return 0.0

        target_syms = {"USDT", "USDC", "USDE", "DAI", "USDS"}
        coins = {}
        chain_totals = {"Ethereum": [0.0, 0.0], "Tron": [0.0, 0.0], "Solana": [0.0, 0.0]}
        total_all = 0.0

        for a in assets:
            sym_u = str(a.get("symbol") or "").strip().upper()
            cur = peg_val(a.get("circulating"))
            total_all += cur
            if sym_u in target_syms:
                d1 = peg_val(a.get("circulatingPrevDay"))
                d7 = peg_val(a.get("circulatingPrevWeek"))
                d30 = peg_val(a.get("circulatingPrevMonth"))
                key = "USDe" if sym_u == "USDE" else sym_u
                if key not in coins or cur > coins[key]["curUsd"]:
                    coins[key] = {
                        "symbol": key,
                        "curUsd": cur,
                        "totalB": round(cur / 1e9, 3),
                        "chg1dB": round((cur - d1) / 1e9, 3) if d1 > 0 else 0.0,
                        "chg7dB": round((cur - d7) / 1e9, 3) if d7 > 0 else 0.0,
                        "chg30dB": round((cur - d30) / 1e9, 3) if d30 > 0 else 0.0,
                    }
            chain_map = a.get("chainCirculating") or {}
            for cname in ("Ethereum", "Tron", "Solana"):
                cinfo = chain_map.get(cname)
                if isinstance(cinfo, dict):
                    c_cur = peg_val(cinfo.get("current"))
                    c_w = peg_val(cinfo.get("circulatingPrevWeek"))
                    chain_totals[cname][0] += c_cur
                    chain_totals[cname][1] += c_w

        coin_list = []
        for k in ("USDT", "USDC", "USDe", "DAI", "USDS"):
            if k in coins:
                item = dict(coins[k])
                item["sharePct"] = round((item["curUsd"] / total_all) * 100, 1) if total_all > 0 else 0.0
                item.pop("curUsd", None)
                coin_list.append(item)

        chain_list = []
        for cname in ("Ethereum", "Tron", "Solana"):
            c_cur, c_w = chain_totals[cname]
            chain_list.append({
                "chain": cname,
                "totalB": round(c_cur / 1e9, 2),
                "chg7dB": round((c_cur - c_w) / 1e9, 2) if c_w > 0 else 0.0,
                "sharePct": round((c_cur / total_all) * 100, 1) if total_all > 0 else 0.0,
            })

        return {
            "source": "DeFiLlama",
            "updatedAt": dt.datetime.utcnow().strftime("%Y-%m-%d"),
            "coins": coin_list,
            "chains": chain_list,
        }
    except Exception as e:
        print(f"[warn] DeFiLlama stablecoin breakdown fetch failed: {e}", file=sys.stderr)
        return None


def fetch_btc_onchain_network():
    """Fetch free BTC on-chain activity & fee metrics (mempool.space + blockchain.info charts)."""
    mempool_base = "https://mempool.space"
    bc_base = "https://api.blockchain.info"
    out = {"source": "mempool.space + blockchain.info", "updatedAt": dt.datetime.utcnow().strftime("%Y-%m-%d")}
    got_any = False
    try:
        fees = json.loads(http_get_text(mempool_base + "/api/v1/fees/recommended", timeout=12))
        if isinstance(fees, dict) and fees.get("fastestFee") is not None:
            out["fastestFee"] = int(fees["fastestFee"])
            out["halfHourFee"] = int(fees.get("halfHourFee", fees["fastestFee"]))
            got_any = True
    except Exception as e:
        print(f"[warn] mempool fees fetch failed: {e}", file=sys.stderr)
    try:
        mp = json.loads(http_get_text(mempool_base + "/api/mempool", timeout=12))
        if isinstance(mp, dict) and mp.get("count") is not None:
            out["mempoolTxCount"] = int(mp["count"])
            got_any = True
    except Exception as e:
        print(f"[warn] mempool stats fetch failed: {e}", file=sys.stderr)
    # 全网算力优先使用 mempool.space 实时 3D 算力接口 (单位 H/s -> EH/s)
    try:
        hr = json.loads(http_get_text(mempool_base + "/api/v1/mining/hashrate/3d", timeout=15))
        if isinstance(hr, dict):
            cur_hr = hr.get("currentHashrate")
            if not cur_hr and isinstance(hr.get("hashrates"), list) and hr["hashrates"]:
                cur_hr = hr["hashrates"][-1].get("avgHashrate")
            if cur_hr:
                ehs = round(float(cur_hr) / 1e18, 1)
                if ehs >= 100.0:
                    out["hashRateEhs"] = ehs
                    got_any = True
    except Exception as e:
        print(f"[warn] mempool hashrate fetch failed: {e}", file=sys.stderr)
    # 24H 链上真实转移量 (剔除找零) 优先使用 blockchain.info charts API (单位直接为 BTC)
    try:
        tv_url = bc_base + "/charts/estimated-transaction-volume?timespan=5days&format=json"
        tv = json.loads(http_get_text(tv_url, timeout=15))
        vals = tv.get("values") if isinstance(tv, dict) else None
        if isinstance(vals, list) and vals:
            for item in reversed(vals):
                y = float(item.get("y") or 0)
                if y >= 5000.0:
                    out["estBtcSent24h"] = round(y)
                    got_any = True
                    break
    except Exception as e:
        print(f"[warn] blockchain.info tx-volume chart fetch failed: {e}", file=sys.stderr)
    # 矿工 24H 收入 (USD) 使用 blockchain.info charts API
    try:
        mr_url = bc_base + "/charts/miners-revenue?timespan=5days&format=json"
        mr = json.loads(http_get_text(mr_url, timeout=15))
        vals = mr.get("values") if isinstance(mr, dict) else None
        if isinstance(vals, list) and vals:
            for item in reversed(vals):
                y = float(item.get("y") or 0)
                if y >= 1e6:
                    out["minersRevUsdM"] = round(y / 1e6, 2)
                    got_any = True
                    break
    except Exception as e:
        print(f"[warn] blockchain.info miners-revenue chart fetch failed: {e}", file=sys.stderr)
    # 兜底：若上述任一字段缺失，尝试 blockchain.info/stats 并严格校验合理阈值防止半窗脏数据
    if "hashRateEhs" not in out or "estBtcSent24h" not in out or "minersRevUsdM" not in out:
        try:
            st = json.loads(http_get_text(bc_base + "/stats", timeout=15))
            if isinstance(st, dict):
                if "hashRateEhs" not in out and st.get("hash_rate"):
                    ehs = round(float(st["hash_rate"]) / 1e9, 1)
                    if ehs >= 100.0:
                        out["hashRateEhs"] = ehs
                        got_any = True
                if "estBtcSent24h" not in out and st.get("estimated_btc_sent"):
                    btc_sent = round(float(st["estimated_btc_sent"]) / 1e8)
                    if btc_sent >= 5000:
                        out["estBtcSent24h"] = btc_sent
                        got_any = True
                if "minersRevUsdM" not in out and st.get("miners_revenue_usd"):
                    rev_m = round(float(st["miners_revenue_usd"]) / 1e6, 2)
                    if rev_m >= 1.0:
                        out["minersRevUsdM"] = rev_m
                        got_any = True
        except Exception as e:
            print(f"[warn] blockchain.info stats fallback failed: {e}", file=sys.stderr)
    return out if got_any else None


def fetch_cex_reserves():
    """Fetch free CEX on-chain BTC & Stablecoin reserves (Binance, OKX, Bybit, Bitfinex) via DeFiLlama public API."""
    exchanges = [
        ("Binance", "binance-cex"),
        ("OKX", "okx"),
        ("Bybit", "bybit"),
        ("Bitfinex", "bitfinex"),
    ]
    btc_syms = {"BTC", "WBTC", "BTCB", "CBBTC"}
    stable_syms = {"USDT", "USDC", "FDUSD", "TUSD", "DAI", "USDS", "USDE", "PYUSD"}

    per_ex_daily = {}
    all_dates = set()

    for name, slug in exchanges:
        try:
            raw = http_get_text(f"https://api.llama.fi/protocol/{slug}", timeout=25)
            data = json.loads(raw)
            if not isinstance(data, dict):
                continue

            # Prefer top-level aggregated tokens list; fallback to summing chainTvls[*].tokens
            daily_map = {}
            top_tokens = data.get("tokens")
            if isinstance(top_tokens, list) and top_tokens:
                for snap in top_tokens[-45:]:
                    ts = int(snap.get("date", 0) or 0)
                    toks = snap.get("tokens")
                    if ts <= 0 or not isinstance(toks, dict):
                        continue
                    d = dt.datetime.utcfromtimestamp(ts).strftime("%Y-%m-%d")
                    btc_qty = 0.0
                    st_usd = 0.0
                    for sym, val in toks.items():
                        su = str(sym).upper()
                        try:
                            fv = float(val)
                        except (TypeError, ValueError):
                            continue
                        if su in btc_syms:
                            btc_qty += fv
                        elif su in stable_syms:
                            st_usd += fv
                    daily_map[d] = (btc_qty, st_usd)
            else:
                chain_tvls = data.get("chainTvls") or {}
                for cname, cdata in chain_tvls.items():
                    if not isinstance(cdata, dict) or "-" in str(cname):
                        continue
                    for snap in (cdata.get("tokens") or [])[-45:]:
                        ts = int(snap.get("date", 0) or 0)
                        toks = snap.get("tokens")
                        if ts <= 0 or not isinstance(toks, dict):
                            continue
                        d = dt.datetime.utcfromtimestamp(ts).strftime("%Y-%m-%d")
                        prev_b, prev_s = daily_map.get(d, (0.0, 0.0))
                        for sym, val in toks.items():
                            su = str(sym).upper()
                            try:
                                fv = float(val)
                            except (TypeError, ValueError):
                                continue
                            if su in btc_syms:
                                prev_b += fv
                            elif su in stable_syms:
                                prev_s += fv
                        daily_map[d] = (prev_b, prev_s)

            if daily_map:
                per_ex_daily[name] = daily_map
                all_dates.update(daily_map.keys())
        except Exception as e:
            print(f"[warn] DeFiLlama CEX reserves fetch failed for {name}: {e}", file=sys.stderr)

    if not per_ex_daily or not all_dates:
        return None

    sorted_dates = sorted(all_dates)[-32:]
    if len(sorted_dates) < 2:
        return None

    # Forward-fill each exchange across sorted_dates to prevent 1-day lag dips
    filled = {}
    for name, dmap in per_ex_daily.items():
        arr = []
        last_val = None
        for d in sorted_dates:
            if d in dmap:
                last_val = dmap[d]
            arr.append(last_val if last_val is not None else (0.0, 0.0))
        filled[name] = arr

    history = []
    for idx, d in enumerate(sorted_dates):
        tot_btc = sum(filled[n][idx][0] for n in filled)
        tot_st_b = sum(filled[n][idx][1] for n in filled) / 1e9
        history.append({
            "date": d,
            "btc": round(tot_btc, 1),
            "stableB": round(tot_st_b, 3),
        })

    n_pts = len(history)
    i_last = n_pts - 1
    i_1d = max(0, n_pts - 2)
    i_7d = max(0, n_pts - 8)

    by_exchange = []
    for name, _ in exchanges:
        if name not in filled:
            continue
        arr = filled[name]
        b_now, s_now = arr[i_last]
        b_1d, _ = arr[i_1d]
        b_7d, s_7d = arr[i_7d]
        by_exchange.append({
            "name": name,
            "btc": round(b_now, 1),
            "btcNet1d": round(b_now - b_1d, 1),
            "btcNet7d": round(b_now - b_7d, 1),
            "stableB": round(s_now / 1e9, 2),
            "stableNet7dB": round((s_now - s_7d) / 1e9, 2),
        })

    return {
        "source": "DeFiLlama CEX Reserves (免Key)",
        "updatedAt": history[i_last]["date"],
        "btcTotal": history[i_last]["btc"],
        "btcNet1d": round(history[i_last]["btc"] - history[i_1d]["btc"], 1),
        "btcNet7d": round(history[i_last]["btc"] - history[i_7d]["btc"], 1),
        "stableTotalB": history[i_last]["stableB"],
        "stableNet1dB": round(history[i_last]["stableB"] - history[i_1d]["stableB"], 3),
        "stableNet7dB": round(history[i_last]["stableB"] - history[i_7d]["stableB"], 3),
        "byExchange": by_exchange,
        "history": history[-30:],
    }


def merge_etf_rows(existing_rows, new_rows):
    by_date = {}
    for r in existing_rows or []:
        if r.get("date"):
            by_date[r["date"]] = dict(r)
    for r in new_rows or []:
        if not r.get("date"):
            continue
        prev = by_date.get(r["date"], {})
        merged_issuers = dict(prev.get("byIssuer") or {})
        merged_issuers.update(r.get("byIssuer") or {})
        by_date[r["date"]] = {
            "date": r["date"],
            "total": round(float(r["total"]), 2),
            "byIssuer": merged_issuers,
        }
    ordered = [by_date[k] for k in sorted(by_date.keys())]
    cum = 0.0
    for r in ordered:
        cum += float(r["total"])
        r["cum"] = round(cum, 2)
    return ordered


def import_csv_file(csv_path: str):
    rows = []
    issuers = []
    with open(csv_path, "r", encoding="utf-8-sig", errors="replace") as f:
        reader = list(csv.reader(f))
    if len(reader) < 2:
        return [], []
    headers = [h.strip() for h in reader[0]]
    date_idx = 0
    total_idx = -1
    known_issuers = {"IBIT", "FBTC", "BITB", "ARKB", "BTCO", "EZBC", "BRRR", "HODL", "BTCW", "GBTC", "BTC", "ETHA", "FETH", "ETHW", "CETH", "ETHV", "QETH", "EZET", "ETHE", "ETH"}
    for i, h in enumerate(headers):
        hu = h.upper()
        if any(k in hu for k in ("DATE", "日期", "时间")):
            date_idx = i
        if any(k in hu for k in ("TOTAL", "净流入", "总净流", "NET FLOW", "NETFLOW")) and "累计" not in h and "CUM" not in hu:
            total_idx = i
    issuer_cols = []
    for i, h in enumerate(headers):
        hu = h.upper().split()[0] if h else ""
        if hu in known_issuers:
            issuer_cols.append((i, hu))
            issuers.append(hu)
    if total_idx < 0:
        total_idx = 1 if len(headers) > 1 else 0

    for line in reader[1:]:
        if len(line) <= date_idx:
            continue
        iso = parse_date_str(line[date_idx])
        if not iso:
            continue
        tot = parse_flow_num(line[total_idx]) if total_idx < len(line) else None
        by_issuer = {}
        for idx, code in issuer_cols:
            if idx < len(line):
                v = parse_flow_num(line[idx])
                if v is not None:
                    by_issuer[code] = round(v, 2)
        if tot is None and by_issuer:
            tot = round(sum(by_issuer.values()), 2)
        if tot is None:
            continue
        rows.append({"date": iso, "total": round(tot, 2), "byIssuer": by_issuer})
    return issuers, rows


def load_existing():
    if os.path.exists(DATA_PATH):
        try:
            with open(DATA_PATH, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {
        "updatedAt": None,
        "btc": {"source": "Farside Investors", "issuers": [], "rows": []},
        "eth": {"source": "Farside Investors", "issuers": [], "rows": []},
        "stablecoins": {"source": "DeFiLlama", "rows": []},
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--import-csv", default="", help="Optional local CSV path to merge")
    ap.add_argument("--asset", default="btc", choices=["btc", "eth"], help="Asset for --import-csv")
    args = ap.parse_args()

    doc = load_existing()

    if args.import_csv:
        issuers, rows = import_csv_file(args.import_csv)
        if rows:
            sec = doc.setdefault(args.asset, {"source": "CSV Import", "issuers": [], "rows": []})
            if issuers:
                sec["issuers"] = issuers
            sec["rows"] = merge_etf_rows(sec.get("rows"), rows)
            print(f"Imported {len(rows)} rows into {args.asset} (total {len(sec['rows'])})")
    else:
        for asset in ("btc", "eth"):
            issuers, rows, via = fetch_farside_asset(asset)
            if rows:
                sec = doc.setdefault(asset, {"source": "Farside Investors", "issuers": [], "rows": []})
                sec["source"] = f"Farside Investors ({via})"
                if issuers:
                    sec["issuers"] = issuers
                sec["rows"] = merge_etf_rows(sec.get("rows"), rows)
                print(f"[{asset}] synced {len(rows)} rows via {via} -> total {len(sec['rows'])} rows")
            else:
                print(f"[{asset}] skipped (no live rows returned, existing {len(doc.get(asset, {}).get('rows', []))} preserved)")

        stables = fetch_stablecoins()
        if stables:
            doc["stablecoins"] = {"source": "DeFiLlama", "rows": stables}
            print(f"[stablecoins] synced {len(stables)} daily points (latest {stables[-1]['date']}: ${stables[-1]['totalB']}B)")

        breakdown = fetch_stablecoin_breakdown()
        if breakdown:
            doc["stablecoinBreakdown"] = breakdown
            print(f"[stablecoinBreakdown] synced {len(breakdown.get('coins', []))} coins & {len(breakdown.get('chains', []))} chains")

        onchain = fetch_btc_onchain_network()
        if onchain:
            prev_oc = doc.get("onchain") if isinstance(doc.get("onchain"), dict) else {}
            prev_oc.update(onchain)
            doc["onchain"] = prev_oc
            print(f"[onchain] synced network metrics: {onchain}")

        cex = fetch_cex_reserves()
        if cex:
            doc["cexReserves"] = cex
            print(f"[cexReserves] synced {len(cex.get('byExchange', []))} exchanges (BTC {cex['btcTotal']} | 7D {cex['btcNet7d']:+.1f}, Stable ${cex['stableTotalB']}B)")

    doc["updatedAt"] = dt.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")
    os.makedirs(os.path.dirname(DATA_PATH), exist_ok=True)
    with open(DATA_PATH, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    print(f"Saved {DATA_PATH}")


if __name__ == "__main__":
    main()
