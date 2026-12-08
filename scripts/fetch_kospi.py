#!/usr/bin/env python3
"""
Auto-updater for KOSPI 200 history (data/kospi_history.json).
Runs via GitHub Actions every Korea trading day after close (15:15 UTC+8)
or manually on macOS. Uses Python standard library only.

Live data pipeline (ordered by cloud-IP reliability):
1. Naver Finance XML Chart Feed (fchart.stock.naver.com — KPI200 daily OHLCV)
2. Naver Finance Classic Daily Table (finance.naver.com — KPI200 daily closes)
3. Daum Finance API (finance.daum.net — KPI200 daily JSON)
4. Yahoo Finance query2 (^KS200 daily chart)
Plus best-effort official KRX total market cap, with automatic index-return cap
propagation (prev_cap * close_today / prev_close) so daily updates never break.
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


def fetch_naver_fchart_kospi200(count=35):
    """Source 1: Naver Finance XML chart feed (no auth, cloud-IP friendly)."""
    out = {}
    try:
        xml_text = http_get_text(
            "fchart.stock.naver.com",
            "/sise.nhn",
            params={"symbol": "KPI200", "timeframe": "day", "count": str(count), "requestType": "0"},
            headers={"Referer": "https://finance.naver.com/"},
            encoding="euc-kr",
        )
        for m in re.finditer(r'data="(\d{8})\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|', xml_text):
            raw_d = m.group(1)
            close_v = to_float(m.group(5))
            if close_v and close_v > 50:
                full_d = f"{raw_d[0:4]}-{raw_d[4:6]}-{raw_d[6:8]}"
                out[full_d] = round(close_v, 2)
        print(f"[info] Naver fchart KPI200 fetched {len(out)} daily closes")
    except Exception as exc:
        print(f"[warn] Naver fchart KPI200 failed: {exc}", file=sys.stderr)
    return out


def fetch_naver_html_kospi200():
    """Source 2: Naver Finance classic daily HTML table (sise_index_day.naver)."""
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
            dates = re.findall(r'<td class="date">(\d{4}\.\d{2}\.\d{2})</td>', html)
            closes = re.findall(r'<td class="date">\d{4}\.\d{2}\.\d{2}</td>\s*<td class="number_1">([\d,\.]+)</td>', html)
            for raw_d, raw_c in zip(dates, closes):
                pt = to_float(raw_c)
                if pt and pt > 50:
                    out[raw_d.replace(".", "-")] = round(pt, 2)
        print(f"[info] Naver HTML KPI200 fetched {len(out)} daily closes")
    except Exception as exc:
        print(f"[warn] Naver HTML KPI200 failed: {exc}", file=sys.stderr)
    return out


def fetch_daum_kospi200():
    """Source 3: Daum Finance KOSPI 200 daily JSON."""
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
                out[d] = round(pt, 2)
        print(f"[info] Daum KPI200 fetched {len(out)} daily closes")
    except Exception as exc:
        print(f"[warn] Daum KPI200 failed: {exc}", file=sys.stderr)
    return out


def fetch_yahoo_kospi200():
    """Source 4: Yahoo Finance query2 ^KS200 daily chart."""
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
            closes = (((result[0].get("indicators") or {}).get("quote") or [{}])[0]).get("close") or []
            kst = dt.timezone(dt.timedelta(hours=9))
            for ts, c in zip(ts_list, closes):
                pt = to_float(c)
                if ts and pt and pt > 50:
                    d = dt.datetime.fromtimestamp(int(ts), tz=kst).strftime("%Y-%m-%d")
                    out[d] = round(pt, 2)
        print(f"[info] Yahoo query2 ^KS200 fetched {len(out)} daily closes")
    except Exception as exc:
        print(f"[warn] Yahoo query2 ^KS200 failed: {exc}", file=sys.stderr)
    return out


def main():
    require_live = "--require-live" in sys.argv
    records = load_existing_json()
    load_local_krx_csvs(records)

    live_closes = {}
    for fetcher in (
        fetch_naver_fchart_kospi200,
        fetch_naver_html_kospi200,
        fetch_daum_kospi200,
        fetch_yahoo_kospi200,
    ):
        live_closes = fetcher()
        if live_closes:
            break

    if require_live and not live_closes:
        print("[error] all live KOSPI 200 sources failed", file=sys.stderr)
        sys.exit(1)

    # Merge any newer dates using cap-weighted propagation from last known anchor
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
