#!/usr/bin/env python3
"""
Auto-updater for KOSPI 200 history & money-flow fields (data/kospi_history.json).
Runs via GitHub Actions every Korea trading day after close (15:45 & 17:30 UTC+8)
or manually on macOS. Uses Python standard library only.

Live data pipeline (merges across sources until today's KST bar is captured):
1. Naver Mobile Stock API (m.stock.naver.com — KPI200 daily JSON with OHLCV + trading value)
2. Naver Finance XML Chart Feed (fchart.stock.naver.com — KPI200 daily OHLCV)
3. Naver Finance Classic Daily Table (finance.naver.com — KPI200 daily closes + value)
4. Daum Finance API (finance.daum.net — KPI200 daily JSON)
5. Yahoo Finance query2 (^KS200 daily chart)
Plus:
- Best-effort Naver Finance KOSPI investor net flow (foreign / institution / retail, 100M KRW)
- Automatic index-return cap propagation (prev_cap * close_today / prev_close)
"""

import csv
import datetime as dt
import glob
import json
import os
import re
import sys
import urllib.parse
import urllib.request

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT_DIR, "data", "kospi_history.json")
MAX_DAYS = 260
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"


def to_float(val):
    if val is None:
        return None
    s = str(val).replace(",", "").replace('"', "").replace("%", "").strip()
    if not s:
        return None
    try:
        v = float(s)
        return v if v == v else None
    except ValueError:
        return None


def normalize_cap_trillion(raw_cap):
    if raw_cap is None or raw_cap <= 0:
        return None
    if raw_cap > 1e11:
        return raw_cap / 1e12  # KRW won -> trillion KRW
    if raw_cap > 1e5:
        return raw_cap / 1e6   # KRW million -> trillion KRW
    if raw_cap > 1e2:
        return raw_cap         # already trillion KRW
    return None


def normalize_val_trillion(raw_val):
    """Normalize KRX trading value to trillion KRW (e.g. 1.2736702E7 million -> 12.74T KRW)."""
    if raw_val is None or raw_val <= 0:
        return None
    if raw_val > 1e11:
        return raw_val / 1e12  # KRW won -> trillion KRW
    if raw_val > 1e4:
        return raw_val / 1e6   # KRW million -> trillion KRW
    return raw_val


def http_get_text(host, path, params=None, headers=None, timeout=14, encoding="utf-8"):
    query = ("?" + urllib.parse.urlencode(params)) if params else ""
    url = "https://" + host + path + query
    req_headers = {
        "User-Agent": UA,
        "Accept": "*/*",
        "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
    }
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            return raw.decode("utf-8", errors="replace")


def load_existing_json():
    records = {}
    if not os.path.exists(OUT_PATH):
        return records
    try:
        with open(OUT_PATH, "r", encoding="utf-8") as f:
            arr = json.load(f)
        if not isinstance(arr, list):
            return records
        today_year = dt.date.today().year
        for item in arr:
            if not isinstance(item, dict):
                continue
            full_date = item.get("fullDate")
            if not full_date and item.get("date"):
                m = re.match(r"^(\d{2})/(\d{2})$", str(item["date"]))
                if m:
                    full_date = f"{today_year}-{m.group(1)}-{m.group(2)}"
            if not full_date:
                continue
            cap = to_float(item.get("cap"))
            pt = to_float(item.get("point"))
            if cap and cap > 100:
                rec = {
                    "fullDate": full_date,
                    "date": full_date[5:].replace("-", "/"),
                    "cap": round(cap, 2),
                    "point": round(pt, 2) if (pt and pt > 0) else None,
                    "capSource": item.get("capSource", "seed"),
                }
                for k in ("open", "high", "low", "vol", "val", "foreignNet", "instNet", "retailNet"):
                    v = to_float(item.get(k))
                    if v is not None:
                        rec[k] = round(v, 2)
                records[full_date] = rec
    except Exception as exc:
        print(f"[warn] failed reading existing json: {exc}", file=sys.stderr)
    return records


def load_local_krx_csvs(records):
    csv_files = sorted(glob.glob(os.path.join(ROOT_DIR, "data_*.csv")))
    for path in csv_files:
        text = None
        for enc in ("utf-8-sig", "utf-8", "euc-kr", "cp949"):
            try:
                with open(path, "r", encoding=enc) as f:
                    text = f.read()
                break
            except UnicodeDecodeError:
                continue
        if not text:
            continue
        rows = list(csv.reader(text.splitlines()))
        if len(rows) < 2:
            continue
        headers = [h.strip().strip('"') for h in rows[0]]
        date_idx = next((i for i, h in enumerate(headers) if "일자" in h or "날짜" in h or "date" in h.lower()), -1)
        close_idx = next((i for i, h in enumerate(headers) if h == "종가" or "현재가" in h or "지수" in h or h.lower() == "close"), -1)
        open_idx = next((i for i, h in enumerate(headers) if "시가" in h and "총액" not in h or h.lower() == "open"), -1)
        high_idx = next((i for i, h in enumerate(headers) if "고가" in h or h.lower() == "high"), -1)
        low_idx = next((i for i, h in enumerate(headers) if "저가" in h or h.lower() == "low"), -1)
        vol_idx = next((i for i, h in enumerate(headers) if "거래량" in h or "volume" in h.lower()), -1)
        val_idx = next((i for i, h in enumerate(headers) if "거래대금" in h or "value" in h.lower()), -1)
        cap_idx = next((i for i, h in enumerate(headers) if "시가총액" in h or "cap" in h.lower()), -1)
        if date_idx == -1 or cap_idx == -1:
            continue

        added = 0
        for cols in rows[1:]:
            if len(cols) <= max(date_idx, cap_idx):
                continue
            m = re.search(r"(\d{4})[/-](\d{1,2})[/-](\d{1,2})", cols[date_idx])
            if not m:
                continue
            full_date = f"{m.group(1)}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
            cap = normalize_cap_trillion(to_float(cols[cap_idx]))
            pt = to_float(cols[close_idx]) if (close_idx != -1 and len(cols) > close_idx) else None
            if cap and cap > 100:
                existing = records.get(full_date, {})
                rec = {
                    **existing,
                    "fullDate": full_date,
                    "date": full_date[5:].replace("-", "/"),
                    "cap": round(cap, 2),
                    "point": round(pt, 2) if (pt and pt > 0) else existing.get("point"),
                    "capSource": "krx_csv",
                }
                if open_idx != -1 and len(cols) > open_idx:
                    v = to_float(cols[open_idx])
                    if v and v > 0:
                        rec["open"] = round(v, 2)
                if high_idx != -1 and len(cols) > high_idx:
                    v = to_float(cols[high_idx])
                    if v and v > 0:
                        rec["high"] = round(v, 2)
                if low_idx != -1 and len(cols) > low_idx:
                    v = to_float(cols[low_idx])
                    if v and v > 0:
                        rec["low"] = round(v, 2)
                if vol_idx != -1 and len(cols) > vol_idx:
                    v = to_float(cols[vol_idx])
                    if v and v > 0:
                        rec["vol"] = round(v, 2)
                if val_idx != -1 and len(cols) > val_idx:
                    v = normalize_val_trillion(to_float(cols[val_idx]))
                    if v and v > 0:
                        rec["val"] = round(v, 2)
                records[full_date] = rec
                added += 1
        print(f"[info] merged {added} rows from {os.path.basename(path)}")


def fetch_naver_mobile_kospi200(pages=2):
    """Source 1: Naver Mobile Stock JSON API (OHLCV + trading value, cloud-friendly)."""
    out = {}
    try:
        for page in range(1, pages + 1):
            txt = http_get_text(
                "m.stock.naver.com",
                "/api/index/KPI200/price",
                params={"pageSize": "25", "page": str(page)},
                headers={"Referer": "https://m.stock.naver.com/domestic/index/KPI200/total"},
            )
            rows = json.loads(txt)
            if not isinstance(rows, list):
                continue
            for row in rows:
                raw_d = str(row.get("localTradedAt") or "").strip()[:10]
                if not re.match(r"^\d{4}-\d{2}-\d{2}$", raw_d):
                    continue
                close_v = to_float(row.get("closePrice"))
                if not close_v or close_v <= 50:
                    continue
                bar = {"close": round(close_v, 2)}
                for src_k, dst_k in (("openPrice", "open"), ("highPrice", "high"), ("lowPrice", "low")):
                    v = to_float(row.get(src_k))
                    if v and v > 50:
                        bar[dst_k] = round(v, 2)
                vol_v = to_float(row.get("accumulatedTradingVolume"))
                if vol_v and vol_v > 0:
                    bar["vol"] = round(vol_v, 2)
                val_v = normalize_val_trillion(to_float(row.get("accumulatedTradingValue")))
                if val_v and val_v > 0:
                    bar["val"] = round(val_v, 2)
                out[raw_d] = bar
        print(f"[info] Naver mobile KPI200 fetched {len(out)} daily bars (latest={max(out.keys()) if out else 'none'})")
    except Exception as exc:
        print(f"[warn] Naver mobile KPI200 failed: {exc}", file=sys.stderr)
    return out


def fetch_naver_fchart_kospi200(count=140):
    """Source 2: Naver Finance XML chart feed (full daily OHLCV, no auth)."""
    out = {}
    try:
        xml_text = http_get_text(
            "fchart.stock.naver.com",
            "/sise.nhn",
            params={"symbol": "KPI200", "timeframe": "day", "count": str(count), "requestType": "0"},
            headers={"Referer": "https://finance.naver.com/"},
            encoding="euc-kr",
        )
        for m in re.finditer(r'data="(\d{8})\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|([^"]*)"', xml_text):
            raw_d = m.group(1)
            open_v = to_float(m.group(2))
            high_v = to_float(m.group(3))
            low_v = to_float(m.group(4))
            close_v = to_float(m.group(5))
            vol_v = to_float(m.group(6))
            if close_v and close_v > 50:
                full_d = f"{raw_d[0:4]}-{raw_d[4:6]}-{raw_d[6:8]}"
                bar = {"close": round(close_v, 2)}
                if open_v and open_v > 50:
                    bar["open"] = round(open_v, 2)
                if high_v and high_v > 50:
                    bar["high"] = round(high_v, 2)
                if low_v and low_v > 50:
                    bar["low"] = round(low_v, 2)
                if vol_v and vol_v > 0:
                    bar["vol"] = round(vol_v, 2)
                out[full_d] = bar
        print(f"[info] Naver fchart KPI200 fetched {len(out)} daily OHLCV bars (latest={max(out.keys()) if out else 'none'})")
    except Exception as exc:
        print(f"[warn] Naver fchart KPI200 failed: {exc}", file=sys.stderr)
    return out


def fetch_naver_html_kospi200():
    """Source 3: Naver Finance classic daily HTML table (sise_index_day.naver)."""
    out = {}
    try:
        for page in (1, 2):
            html = http_get_text(
                "finance.naver.com",
                "/sise/sise_index_day.naver",
                params={"code": "KPI200", "page": str(page)},
                headers={"Referer": "https://finance.naver.com/sise/sise_index.naver?code=KPI200"},
                encoding="euc-kr",
            )
            for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, flags=re.S):
                dm = re.search(r'<td class="date">(\d{4}\.\d{2}\.\d{2})</td>', tr)
                if not dm:
                    continue
                nums = re.findall(r'<td class="number_1"[^>]*>\s*([\d,\.]+)\s*</td>', tr)
                pt = to_float(nums[0]) if nums else None
                if pt and pt > 50:
                    bar = {"close": round(pt, 2)}
                    # Columns in sise_index_day: close, change_pct, vol(천주), val(백만)
                    if len(nums) >= 3:
                        vol_v = to_float(nums[1])
                        val_v = normalize_val_trillion(to_float(nums[2]))
                        if vol_v and vol_v > 0:
                            bar["vol"] = round(vol_v, 2)
                        if val_v and val_v > 0:
                            bar["val"] = round(val_v, 2)
                    out[dm.group(1).replace(".", "-")] = bar
        print(f"[info] Naver HTML KPI200 fetched {len(out)} daily bars (latest={max(out.keys()) if out else 'none'})")
    except Exception as exc:
        print(f"[warn] Naver HTML KPI200 failed: {exc}", file=sys.stderr)
    return out


def fetch_daum_kospi200():
    """Source 4: Daum Finance KOSPI 200 daily JSON."""
    out = {}
    try:
        txt = http_get_text(
            "finance.daum.net",
            "/api/charts/indices/D0011002/days",
            params={"limit": "30", "adjusted": "true"},
            headers={"Referer": "https://finance.daum.net/domestic/all_stocks"},
        )
        obj = json.loads(txt)
        for row in (obj.get("data") or []):
            d = str(row.get("date") or "").strip()[:10]
            pt = to_float(row.get("tradePrice"))
            if re.match(r"^\d{4}-\d{2}-\d{2}$", d) and pt and pt > 50:
                bar = {"close": round(pt, 2)}
                for src_k, dst_k in (("openingPrice", "open"), ("highPrice", "high"), ("lowPrice", "low")):
                    v = to_float(row.get(src_k))
                    if v and v > 50:
                        bar[dst_k] = round(v, 2)
                out[d] = bar
        print(f"[info] Daum KPI200 fetched {len(out)} daily bars (latest={max(out.keys()) if out else 'none'})")
    except Exception as exc:
        print(f"[warn] Daum KPI200 failed: {exc}", file=sys.stderr)
    return out


def fetch_yahoo_kospi200():
    """Source 5: Yahoo Finance query2 ^KS200 daily chart."""
    out = {}
    try:
        txt = http_get_text(
            "query2.finance.yahoo.com",
            "/v8/finance/chart/%5EKS200",
            params={"range": "1mo", "interval": "1d"},
        )
        data = json.loads(txt)
        result = (data.get("chart") or {}).get("result") or []
        if result:
            ts_list = result[0].get("timestamp") or []
            q = ((result[0].get("indicators") or {}).get("quote") or [{}])[0]
            opens = q.get("open") or []
            highs = q.get("high") or []
            lows = q.get("low") or []
            closes = q.get("close") or []
            vols = q.get("volume") or []
            kst = dt.timezone(dt.timedelta(hours=9))
            for i, ts in enumerate(ts_list):
                c = to_float(closes[i]) if i < len(closes) else None
                if ts and c and c > 50:
                    d = dt.datetime.fromtimestamp(int(ts), tz=kst).strftime("%Y-%m-%d")
                    bar = {"close": round(c, 2)}
                    o = to_float(opens[i]) if i < len(opens) else None
                    h = to_float(highs[i]) if i < len(highs) else None
                    l = to_float(lows[i]) if i < len(lows) else None
                    v = to_float(vols[i]) if i < len(vols) else None
                    if o and o > 50:
                        bar["open"] = round(o, 2)
                    if h and h > 50:
                        bar["high"] = round(h, 2)
                    if l and l > 50:
                        bar["low"] = round(l, 2)
                    if v and v > 0:
                        bar["vol"] = round(v, 2)
                    out[d] = bar
        print(f"[info] Yahoo query2 ^KS200 fetched {len(out)} daily bars (latest={max(out.keys()) if out else 'none'})")
    except Exception as exc:
        print(f"[warn] Yahoo query2 ^KS200 failed: {exc}", file=sys.stderr)
    return out


def _normalize_flow_date(raw_date):
    s = str(raw_date or "").strip()
    m1 = re.match(r"^(\d{4})[-/\.](\d{1,2})[-/\.](\d{1,2})", s)
    if m1:
        return f"{m1.group(1)}-{int(m1.group(2)):02d}-{int(m1.group(3)):02d}"
    m2 = re.match(r"^(\d{4})(\d{2})(\d{2})$", s)
    if m2:
        return f"{m2.group(1)}-{m2.group(2)}-{m2.group(3)}"
    return None


def _parse_mobile_flow_row(row, fallback_date=None):
    if not isinstance(row, dict):
        return None, None
    full_d = (
        _normalize_flow_date(row.get("bizdate"))
        or _normalize_flow_date(row.get("localTradedAt"))
        or _normalize_flow_date(row.get("tradeDate"))
        or fallback_date
    )
    if not full_d:
        return None, None
    foreign = to_float(row.get("foreignValue"))
    inst = to_float(row.get("institutionalValue"))
    retail = to_float(row.get("personalValue"))
    if foreign is None and inst is None:
        return None, None
    entry = {}
    if retail is not None:
        entry["retailNet"] = round(retail, 2)
    if foreign is not None:
        entry["foreignNet"] = round(foreign, 2)
    if inst is not None:
        entry["instNet"] = round(inst, 2)
    return full_d, entry


def fetch_naver_investor_flow(pages=2):
    """Best-effort KOSPI daily net buy by investor type (100M KRW / 亿韩元).
    Source 1: Naver Mobile Stock API (/api/index/KOSPI/trend)
    Source 2: Naver Mobile Stock Integration API (/api/index/KOSPI/integration)
    """
    out = {}
    today_kst = dt.datetime.now(dt.timezone(dt.timedelta(hours=9))).strftime("%Y-%m-%d")

    # 1. Primary: Naver Mobile Stock Trend JSON API (cloud-friendly, multi-day history)
    try:
        for page in range(1, pages + 1):
            txt = http_get_text(
                "m.stock.naver.com",
                "/api/index/KOSPI/trend",
                params={"pageSize": "20", "page": str(page)},
                headers={"Referer": "https://m.stock.naver.com/domestic/index/KOSPI/total"},
            )
            payload = json.loads(txt)
            rows = []
            if isinstance(payload, list):
                rows = payload
            elif isinstance(payload, dict):
                for key in ("dealTrendInfos", "trends", "data", "items"):
                    if isinstance(payload.get(key), list):
                        rows = payload[key]
                        break
                if not rows and ("foreignValue" in payload or "institutionalValue" in payload):
                    rows = [payload]
            if not rows:
                break
            for row in rows:
                full_d, entry = _parse_mobile_flow_row(row, fallback_date=today_kst if len(rows) == 1 else None)
                if full_d and entry:
                    out[full_d] = entry
            if isinstance(payload, dict) and len(rows) <= 1:
                break
        if out:
            print(f"[info] Naver mobile KOSPI investor flow fetched {len(out)} trading days (latest={max(out.keys())})")
            return out
    except Exception as exc:
        print(f"[warn] Naver mobile KOSPI/trend failed: {exc}", file=sys.stderr)

    # 2. Secondary: Naver Mobile Stock Integration JSON API (today + recent dealTrendInfos)
    try:
        txt = http_get_text(
            "m.stock.naver.com",
            "/api/index/KOSPI/integration",
            headers={"Referer": "https://m.stock.naver.com/domestic/index/KOSPI/total"},
        )
        payload = json.loads(txt)
        if isinstance(payload, dict):
            list_candidates = []
            for key in ("dealTrendInfos", "trend", "investorTrend"):
                val = payload.get(key)
                if isinstance(val, list):
                    list_candidates.extend(val)
                elif isinstance(val, dict):
                    list_candidates.append(val)
            for row in list_candidates:
                full_d, entry = _parse_mobile_flow_row(row, fallback_date=today_kst)
                if full_d and entry:
                    out[full_d] = entry
            if not out and ("foreignValue" in payload or "institutionalValue" in payload):
                full_d, entry = _parse_mobile_flow_row(payload, fallback_date=today_kst)
                if full_d and entry:
                    out[full_d] = entry
        if out:
            print(f"[info] Naver mobile KOSPI integration investor flow fetched {len(out)} trading days (latest={max(out.keys())})")
            return out
    except Exception as exc:
        print(f"[warn] Naver mobile KOSPI/integration failed: {exc}", file=sys.stderr)

    return out


def merge_bar(dst, src):
    """Fill missing fields in dst bar from src bar without clobbering richer primary values."""
    if not dst:
        return dict(src)
    merged = dict(dst)
    for k, v in src.items():
        if v is not None and merged.get(k) is None:
            merged[k] = v
    return merged


def main():
    require_live = "--require-live" in sys.argv
    records = load_existing_json()
    load_local_krx_csvs(records)

    today_kst = dt.datetime.now(dt.timezone(dt.timedelta(hours=9))).strftime("%Y-%m-%d")
    live_bars = {}
    for fetcher in (
        fetch_naver_mobile_kospi200,
        fetch_naver_fchart_kospi200,
        fetch_naver_html_kospi200,
        fetch_daum_kospi200,
        fetch_yahoo_kospi200,
    ):
        bars = fetcher()
        for d, bar in bars.items():
            live_bars[d] = merge_bar(live_bars.get(d), bar)
        # Only stop early once we actually have today's KST bar with OHLCV + val (or close)
        today_bar = live_bars.get(today_kst)
        if today_bar and today_bar.get("open") is not None and today_bar.get("val") is not None:
            break

    if require_live and not live_bars:
        print("[error] all live KOSPI 200 sources failed", file=sys.stderr)
        sys.exit(1)

    investor_flows = fetch_naver_investor_flow(pages=3) if live_bars else {}

    # Merge any newer dates using cap-weighted propagation from last known anchor
    all_dates = sorted(set(records.keys()) | set(live_bars.keys()))
    last_cap = None
    last_pt = None
    for d in all_dates:
        rec = records.get(d)
        bar = live_bars.get(d)
        live_pt = bar.get("close") if bar else None
        if rec and rec.get("cap"):
            is_estimated = rec.get("capSource") == "index_ratio"
            if live_pt and (not rec.get("point") or is_estimated):
                rec["point"] = live_pt
                if is_estimated and last_cap and last_pt:
                    rec["cap"] = round(last_cap * (live_pt / last_pt), 2)
            if bar:
                for k in ("open", "high", "low", "vol", "val"):
                    if bar.get(k) is not None and (rec.get(k) is None or is_estimated):
                        rec[k] = bar[k]
            last_cap = rec["cap"]
            if rec.get("point"):
                last_pt = rec["point"]
        elif live_pt and last_cap and last_pt:
            est_cap = round(last_cap * (live_pt / last_pt), 2)
            rec = {
                "fullDate": d,
                "date": d[5:].replace("-", "/"),
                "cap": est_cap,
                "point": live_pt,
                "capSource": "index_ratio",
            }
            for k in ("open", "high", "low", "vol", "val"):
                if bar.get(k) is not None:
                    rec[k] = bar[k]
            records[d] = rec
            last_cap = est_cap
            last_pt = live_pt

        if d in records and d in investor_flows:
            flow = investor_flows[d]
            for fk in ("foreignNet", "instNet", "retailNet"):
                if flow.get(fk) is not None:
                    records[d][fk] = flow[fk]

    final_dates = sorted(records.keys())[-MAX_DAYS:]
    output = []
    for d in final_dates:
        r = records[d]
        entry = {"date": r["date"], "fullDate": r["fullDate"], "cap": r["cap"]}
        for k in ("point", "open", "high", "low", "vol", "val", "foreignNet", "instNet", "retailNet"):
            if r.get(k) is not None:
                entry[k] = r[k]
        output.append(entry)

    if not output:
        print("[error] no KOSPI history records available to write", file=sys.stderr)
        sys.exit(1)

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)
        f.write("\n")

    latest = output[-1]
    print(f"[ok] wrote {len(output)} records to data/kospi_history.json (latest: {latest['fullDate']} pt={latest.get('point')} val={latest.get('val')}T cap={latest['cap']}T)")


if __name__ == "__main__":
    main()
