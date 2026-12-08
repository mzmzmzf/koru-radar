#!/usr/bin/env python3
"""
Auto-updater for KOSPI 200 history (data/kospi_history.json).
Runs via GitHub Actions every Korea trading day after close (15:15 UTC+8)
or manually on macOS. Uses Python standard library only.

Data priority:
1. Seed / merge from existing data/kospi_history.json and any data_*.csv in repo root.
2. Fetch latest KOSPI 200 daily closes from Naver Finance (primary) + Yahoo Finance (fallback).
3. Attempt official KRX total market cap; if KRX blocks cloud IP, auto-propagate cap via
   index return ratio (prev_cap * close_today / prev_close) so updates never break.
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


def http_get_json(host, path, params=None, headers=None, timeout=12):
    query = ("?" + urllib.parse.urlencode(params)) if params else ""
    url = "https://" + host + path + query
    req_headers = {"User-Agent": UA, "Accept": "application/json, text/plain, */*"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw)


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
                records[full_date] = {
                    "fullDate": full_date,
                    "date": full_date[5:].replace("-", "/"),
                    "cap": round(cap, 2),
                    "point": round(pt, 2) if (pt and pt > 0) else None,
                    "capSource": item.get("capSource", "seed"),
                }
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
        close_idx = next((i for i, h in enumerate(headers) if h == "종가" or "현재가" in h or "지수" in h or "close" in h.lower()), -1)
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
                records[full_date] = {
                    "fullDate": full_date,
                    "date": full_date[5:].replace("-", "/"),
                    "cap": round(cap, 2),
                    "point": round(pt, 2) if (pt and pt > 0) else None,
                    "capSource": "krx_csv",
                }
                added += 1
        print(f"[info] merged {added} rows from {os.path.basename(path)}")


def fetch_naver_kospi200(page_size=25):
    """Primary source: Naver Finance public JSON API for KOSPI 200 (KPI200)."""
    out = {}
    try:
        data = http_get_json(
            "api.stock.naver.com",
            "/index/KPI200/price",
            params={"pageSize": str(page_size), "page": "1"},
            headers={"Referer": "https://m.stock.naver.com/"},
        )
        if isinstance(data, list):
            for row in data:
                d = str(row.get("localTradedAt") or "").strip()[:10]
                pt = to_float(row.get("closePrice"))
                if re.match(r"^\d{4}-\d{2}-\d{2}$", d) and pt and pt > 50:
                    out[d] = round(pt, 2)
        print(f"[info] Naver KPI200 fetched {len(out)} daily closes")
    except Exception as exc:
        print(f"[warn] Naver KPI200 fetch failed: {exc}", file=sys.stderr)
    return out


def fetch_yahoo_kospi200():
    """Secondary fallback: Yahoo Finance ^KS200 daily chart."""
    out = {}
    try:
        data = http_get_json(
            "query1.finance.yahoo.com",
            "/v8/finance/chart/%5EKS200",
            params={"range": "1mo", "interval": "1d"},
        )
        result = (data.get("chart") or {}).get("result") or []
        if result:
            ts_list = result[0].get("timestamp") or []
            closes = (((result[0].get("indicators") or {}).get("quote") or [{}])[0]).get("close") or []
            kst = dt.timezone(dt.timedelta(hours=9))
            for ts, c in zip(ts_list, closes):
                pt = to_float(c)
                if ts and pt and pt > 50:
                    d = dt.datetime.fromtimestamp(int(ts), tz=kst).strftime("%Y-%m-%d")
                    out[d] = round(pt, 2)
        print(f"[info] Yahoo ^KS200 fetched {len(out)} daily closes")
    except Exception as exc:
        print(f"[warn] Yahoo ^KS200 fetch failed: {exc}", file=sys.stderr)
    return out


def fetch_krx_official_caps(days_back=21):
    """Best-effort official KRX KOSPI 200 market cap fetch (may be blocked on cloud IPs)."""
    out = {}
    try:
        kst = dt.timezone(dt.timedelta(hours=9))
        end_d = dt.datetime.now(tz=kst).date()
        start_d = end_d - dt.timedelta(days=days_back)
        payload = urllib.parse.urlencode({
            "bld": "dbms/MDC/STAT/standard/MDCSTAT00301",
            "locale": "en",
            "tboxindIdx_finder_equidx0_0": "KOSPI 200",
            "indIdx": "1",
            "indIdx2": "028",
            "codeNmindIdx_finder_equidx0_0": "KOSPI 200",
            "strtDd": start_d.strftime("%Y%m%d"),
            "endDd": end_d.strftime("%Y%m%d"),
            "share": "1",
            "money": "1",
            "csvxls_isNo": "false",
        }).encode("utf-8")
        req = urllib.request.Request(
            "https://data.krx.co.kr/comm/bldAttendant/getJsonData.cmd",
            data=payload,
            headers={
                "User-Agent": UA,
                "Referer": "https://data.krx.co.kr/contents/MDC/MDI/mdiLoader/index.cmd?menuId=MDC0201010103",
                "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                "X-Requested-With": "XMLHttpRequest",
            },
        )
        with urllib.request.urlopen(req, timeout=12) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            obj = json.loads(raw)
        rows = obj.get("output") or []
        for r in rows:
            m = re.search(r"(\d{4})[/-](\d{1,2})[/-](\d{1,2})", str(r.get("TRD_DD") or ""))
            if not m:
                continue
            d = f"{m.group(1)}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
            cap = normalize_cap_trillion(to_float(r.get("MKTCAP")))
            pt = to_float(r.get("CLSPRC_IDX"))
            if cap and cap > 100:
                out[d] = (round(cap, 2), round(pt, 2) if (pt and pt > 50) else None)
        print(f"[info] KRX official fetched {len(out)} cap rows")
    except Exception as exc:
        print(f"[info] KRX official unavailable (expected on some cloud IPs): {exc}")
    return out


def main():
    records = load_existing_json()
    load_local_krx_csvs(records)

    # Fetch live closes (Naver primary, Yahoo fallback)
    live_closes = fetch_naver_kospi200(page_size=25)
    if not live_closes:
        live_closes = fetch_yahoo_kospi200()

    # Best-effort official KRX cap
    krx_caps = fetch_krx_official_caps(days_back=21)
    for d, (cap, pt) in krx_caps.items():
        prev = records.get(d, {})
        records[d] = {
            "fullDate": d,
            "date": d[5:].replace("-", "/"),
            "cap": cap,
            "point": pt or live_closes.get(d) or prev.get("point"),
            "capSource": "krx_api",
        }

    # Merge any newer dates from Naver/Yahoo using cap-weighted propagation from last known anchor
    all_dates = sorted(set(records.keys()) | set(live_closes.keys()))
    last_cap = None
    last_pt = None
    for d in all_dates:
        rec = records.get(d)
        live_pt = live_closes.get(d)
        if rec and rec.get("cap"):
            if live_pt and not rec.get("point"):
                rec["point"] = live_pt
            last_cap = rec["cap"]
            if rec.get("point"):
                last_pt = rec["point"]
        elif live_pt and last_cap and last_pt:
            est_cap = round(last_cap * (live_pt / last_pt), 2)
            records[d] = {
                "fullDate": d,
                "date": d[5:].replace("-", "/"),
                "cap": est_cap,
                "point": live_pt,
                "capSource": "index_ratio",
            }
            last_cap = est_cap
            last_pt = live_pt

    final_dates = sorted(records.keys())[-MAX_DAYS:]
    output = []
    for d in final_dates:
        r = records[d]
        entry = {"date": r["date"], "fullDate": r["fullDate"], "cap": r["cap"]}
        if r.get("point"):
            entry["point"] = r["point"]
        output.append(entry)

    if not output:
        print("[error] no KOSPI history records available to write", file=sys.stderr)
        sys.exit(1)

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)
        f.write("\n")

    latest = output[-1]
    print(f"[ok] wrote {len(output)} records to data/kospi_history.json (latest: {latest['fullDate']} pt={latest.get('point')} cap={latest['cap']}T)")


if __name__ == "__main__":
    main()
