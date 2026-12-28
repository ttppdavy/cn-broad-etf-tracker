#!/usr/bin/env python3
"""
China Broad-Based ETF Daily Shares, NAV & Net Inflow Tracker
Data sources:
  - SSE (上交所): query.sse.com.cn COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L
  - SZSE (深交所): fund.szse.cn ShowReport scsj_fund_jjgm (xlsx)
  - NAV (净值): fund.eastmoney.com/pingzhongdata/{code}.js

Pure Python standard library (zero external dependencies) for fast, reliable
execution locally and in GitHub Actions.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import datetime as dt
import io
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "config" / "etf_universe.json"
RAW_DIR = ROOT / "data" / "raw"
SHARES_CSV = RAW_DIR / "shares.csv"
NAVS_CSV = RAW_DIR / "navs.csv"
DOCS_DATA_DIR = ROOT / "docs" / "data"

TZ_CST = dt.timezone(dt.timedelta(hours=8))
START_DATE_DEFAULT = "2020-01-02"
BASELINE_START = "2019-12-25"  # Fetch a few days before 2020-01-02 so 2020-01-02 has prev-day shares


def build_opener(use_direct: bool = True) -> urllib.request.OpenerDirector:
    ctx = ssl.create_default_context()
    ctx.options |= getattr(ssl, "OP_LEGACY_SERVER_CONNECT", 0)
    https_handler = urllib.request.HTTPSHandler(context=ctx)
    if use_direct:
        return urllib.request.build_opener(urllib.request.ProxyHandler({}), https_handler)
    return urllib.request.build_opener(https_handler)


DIRECT_OPENER = build_opener(use_direct=True)
DEFAULT_OPENER = build_opener(use_direct=False)


def http_get(url: str, referer: str | None = None, timeout: int = 20, retries: int = 4) -> bytes:
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        ),
        "Accept": "*/*",
        "Connection": "close",
    }
    if referer:
        headers["Referer"] = referer

    last_err: Exception | None = None
    for attempt in range(retries):
        opener = DIRECT_OPENER if attempt < retries - 1 else DEFAULT_OPENER
        try:
            req = urllib.request.Request(url, headers=headers)
            with opener.open(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as exc:
            last_err = exc
            time.sleep(0.6 * (attempt + 1))
    raise RuntimeError(f"HTTP GET failed after {retries} attempts: {url} -> {last_err}")


def parse_xlsx_bytes(data: bytes) -> list[list[str]]:
    if not data or data[:2] != b"PK":
        return []
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in root.iter():
                if si.tag.endswith("}si"):
                    shared_strings.append(
                        "".join(t.text or "" for t in si.iter() if t.tag.endswith("}t"))
                    )
        sheet_names = sorted(n for n in zf.namelist() if n.startswith("xl/worksheets/sheet"))
        if not sheet_names:
            return []
        root = ET.fromstring(zf.read(sheet_names[0]))
        rows: list[list[str]] = []
        for row_el in root.iter():
            if row_el.tag.endswith("}row"):
                vals: list[str] = []
                for cell in row_el:
                    ctype = cell.attrib.get("t", "")
                    val = None
                    for child in cell:
                        if child.tag.endswith("}v"):
                            val = child.text
                        elif child.tag.endswith("}is"):
                            val = "".join(t.text or "" for t in child.iter() if t.tag.endswith("}t"))
                    if ctype == "s" and val is not None:
                        idx = int(val)
                        vals.append(shared_strings[idx] if idx < len(shared_strings) else "")
                    else:
                        vals.append(val if val is not None else "")
                rows.append(vals)
        return rows


def load_universe() -> list[dict[str, Any]]:
    with CONFIG_PATH.open("r", encoding="utf-8") as f:
        return json.load(f)


def load_shares_csv() -> dict[tuple[str, str], float]:
    data: dict[tuple[str, str], float] = {}
    if not SHARES_CSV.exists():
        return data
    with SHARES_CSV.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            try:
                data[(row["date"], row["code"])] = float(row["shares_wan"])
            except Exception:
                continue
    return data


def save_shares_csv(shares: dict[tuple[str, str], float]) -> None:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    tmp = SHARES_CSV.with_suffix(".tmp")
    with tmp.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["date", "code", "shares_wan"])
        for (d, code) in sorted(shares.keys()):
            w.writerow([d, code, f"{shares[(d, code)]:.4f}"])
    tmp.replace(SHARES_CSV)


def load_navs_csv() -> dict[tuple[str, str], tuple[float, float | None, str]]:
    data: dict[tuple[str, str], tuple[float, float | None, str]] = {}
    if not NAVS_CSV.exists():
        return data
    with NAVS_CSV.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            try:
                nav = float(row["nav"])
                ret = float(row["ret_pct"]) if row.get("ret_pct") not in (None, "") else None
                note = row.get("split_note", "") or ""
                data[(row["date"], row["code"])] = (nav, ret, note)
            except Exception:
                continue
    return data


def save_navs_csv(navs: dict[tuple[str, str], tuple[float, float | None, str]]) -> None:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    tmp = NAVS_CSV.with_suffix(".tmp")
    with tmp.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["date", "code", "nav", "ret_pct", "split_note"])
        for (d, code) in sorted(navs.keys()):
            nav, ret, note = navs[(d, code)]
            ret_s = "" if ret is None else f"{ret:.4f}"
            w.writerow([d, code, f"{nav:.6f}", ret_s, note])
    tmp.replace(NAVS_CSV)


def fetch_eastmoney_nav_one(code: str, start_date: str = BASELINE_START) -> tuple[str, str, list[tuple[str, float, float | None, str]]]:
    url = f"https://fund.eastmoney.com/pingzhongdata/{code}.js"
    raw = http_get(url, referer="https://fund.eastmoney.com/", timeout=20, retries=4).decode("utf-8", errors="ignore")
    name_m = re.search(r'var\s+fS_name\s*=\s*"([^"]+)"', raw)
    fund_name = name_m.group(1).strip() if name_m else ""
    trend_m = re.search(r"var\s+Data_netWorthTrend\s*=\s*(\[.*?\]);", raw)
    if not trend_m:
        return code, fund_name, []
    arr = json.loads(trend_m.group(1))
    out: list[tuple[str, float, float | None, str]] = []
    for item in arr:
        ts_ms = item.get("x")
        y = item.get("y")
        if ts_ms is None or y is None:
            continue
        d = dt.datetime.fromtimestamp(ts_ms / 1000.0, TZ_CST).strftime("%Y-%m-%d")
        if d < start_date:
            continue
        ret = item.get("equityReturn")
        ret_f = float(ret) if ret not in (None, "") else None
        note = str(item.get("unitMoney") or "").strip()
        out.append((d, float(y), ret_f, note))
    return code, fund_name, out


def fetch_all_navs(universe: list[dict[str, Any]], start_date: str = BASELINE_START) -> tuple[dict[tuple[str, str], tuple[float, float | None, str]], dict[str, str]]:
    print(f"[NAV] Fetching Eastmoney NAV history for {len(universe)} ETFs (since {start_date})...")
    navs: dict[tuple[str, str], tuple[float, float | None, str]] = {}
    official_names: dict[str, str] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        futs = {ex.submit(fetch_eastmoney_nav_one, etf["code"], start_date): etf["code"] for etf in universe}
        done = 0
        for fut in concurrent.futures.as_completed(futs):
            code = futs[fut]
            done += 1
            try:
                c, fname, rows = fut.result()
                if fname:
                    official_names[c] = fname
                for d, nav, ret, note in rows:
                    navs[(d, c)] = (nav, ret, note)
            except Exception as exc:
                print(f"  [WARN] NAV fetch failed for {code}: {exc}", file=sys.stderr)
            if done % 25 == 0 or done == len(universe):
                print(f"  [NAV] Progress: {done}/{len(universe)}")
    return navs, official_names


def fetch_sse_date(date_str: str | None, sse_codes: set[str]) -> tuple[str | None, list[tuple[str, str, float]]]:
    qs = "sqlId=COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L&isPagination=false"
    if date_str:
        qs += f"&STAT_DATE={date_str}"
    url = f"https://query.sse.com.cn/commonQuery.do?{qs}"
    raw = http_get(url, referer="https://www.sse.com.cn/", timeout=20, retries=5)
    payload = json.loads(raw.decode("utf-8"))
    results = payload.get("result") or []
    out: list[tuple[str, str, float]] = []
    actual_date: str | None = None
    for row in results:
        code = str(row.get("SEC_CODE") or "").strip()
        sdate = str(row.get("STAT_DATE") or "").strip()
        if sdate and not actual_date:
            actual_date = sdate
        if code in sse_codes:
            vol_str = str(row.get("TOT_VOL") or "").replace(",", "").strip()
            if vol_str:
                try:
                    out.append((sdate or date_str or "", code, float(vol_str)))
                except ValueError:
                    pass
    return actual_date, out


def fetch_szse_xlsx_chunk(code: str | None, start_date: str, end_date: str, szse_codes: set[str]) -> list[tuple[str, str, float]]:
    params = {
        "SHOWTYPE": "xlsx",
        "CATALOGID": "scsj_fund_jjgm",
        "TABKEY": "tab1",
        "txtStart": start_date,
        "txtEnd": end_date,
        "jjlb": "ETF",
    }
    if code:
        params["txtDm"] = code
    url = "https://fund.szse.cn/api/report/ShowReport?" + urllib.parse.urlencode(params)
    raw = http_get(url, referer="https://fund.szse.cn/", timeout=25, retries=5)
    rows = parse_xlsx_bytes(raw)
    if len(rows) <= 1:
        return []
    header = rows[0]
    # Header is typically: ['日期', '基金代码', '基金简称', '基金规模(份)']
    unit_div = 10000.0
    if len(header) >= 4 and "万份" in header[3]:
        unit_div = 1.0
    out: list[tuple[str, str, float]] = []
    for r in rows[1:]:
        if len(r) < 4:
            continue
        d = str(r[0]).strip()
        c = str(r[1]).strip()
        val_s = str(r[3]).replace(",", "").strip()
        if not d or not c or not val_s:
            continue
        if c not in szse_codes:
            continue
        try:
            out.append((d, c, float(val_s) / unit_div))
        except ValueError:
            continue
    return out


def date_chunks_5m(start_str: str, end_str: str) -> list[tuple[str, str]]:
    s = dt.date.fromisoformat(start_str)
    e = dt.date.fromisoformat(end_str)
    chunks: list[tuple[str, str]] = []
    cur = s
    while cur <= e:
        nxt = min(e, cur + dt.timedelta(days=145))
        chunks.append((cur.isoformat(), nxt.isoformat()))
        cur = nxt + dt.timedelta(days=1)
    return chunks


def backfill_sse(dates: list[str], sse_codes: set[str], shares: dict[tuple[str, str], float]) -> int:
    # Determine which dates still need SSE fetching (check if 510300 is present on that date)
    missing_dates = [d for d in dates if (d, "510300") not in shares]
    if not missing_dates:
        print("[SSE] All trading dates already present in shares.csv.")
        return 0
    print(f"[SSE] Fetching {len(missing_dates)} missing trading dates ({missing_dates[0]} .. {missing_dates[-1]})...")
    added = 0
    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        futs = {ex.submit(fetch_sse_date, d, sse_codes): d for d in missing_dates}
        for fut in concurrent.futures.as_completed(futs):
            d = futs[fut]
            done += 1
            try:
                _, rows = fut.result()
                for sd, code, val in rows:
                    if sd:
                        shares[(sd, code)] = val
                        added += 1
            except Exception as exc:
                print(f"  [WARN] SSE date {d} failed: {exc}", file=sys.stderr)
            if done % 150 == 0 or done == len(missing_dates):
                print(f"  [SSE] Progress: {done}/{len(missing_dates)} dates (added {added} rows)")
                save_shares_csv(shares)
    return added


def backfill_szse(
    universe: list[dict[str, Any]],
    navs: dict[tuple[str, str], tuple[float, float | None, str]],
    shares: dict[tuple[str, str], float],
    end_date: str,
) -> int:
    szse_etfs = [e for e in universe if e["exchange"] == "SZSE"]
    szse_codes = {e["code"] for e in szse_etfs}

    # Build tasks: for each SZSE ETF, start from its earliest NAV date (or BASELINE_START)
    tasks: list[tuple[str, str, str]] = []
    for etf in szse_etfs:
        code = etf["code"]
        etf_nav_dates = sorted(d for (d, c) in navs.keys() if c == code)
        if not etf_nav_dates:
            continue
        first_d = max(BASELINE_START, etf_nav_dates[0])
        existing_d = {d for (d, c) in shares.keys() if c == code}
        for cs, ce in date_chunks_5m(first_d, end_date):
            # Skip chunk if we already have >= 60% of NAV dates inside [cs, ce]
            chunk_nav_dates = [d for d in etf_nav_dates if cs <= d <= ce]
            if not chunk_nav_dates:
                continue
            have = sum(1 for d in chunk_nav_dates if d in existing_d)
            if have >= len(chunk_nav_dates):
                continue
            tasks.append((code, cs, ce))

    if not tasks:
        print("[SZSE] All historical chunks already present in shares.csv.")
        return 0

    print(f"[SZSE] Fetching {len(tasks)} historical 5-month chunks across {len(szse_etfs)} SZSE ETFs...")
    added = 0
    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        futs = {ex.submit(fetch_szse_xlsx_chunk, c, cs, ce, szse_codes): (c, cs, ce) for c, cs, ce in tasks}
        for fut in concurrent.futures.as_completed(futs):
            c, cs, ce = futs[fut]
            done += 1
            try:
                rows = fut.result()
                for sd, code, val in rows:
                    shares[(sd, code)] = val
                    added += 1
            except Exception as exc:
                print(f"  [WARN] SZSE {c} {cs}..{ce} failed: {exc}", file=sys.stderr)
            if done % 60 == 0 or done == len(tasks):
                print(f"  [SZSE] Progress: {done}/{len(tasks)} chunks (added {added} rows)")
                save_shares_csv(shares)
    return added


def daily_incremental_update(
    universe: list[dict[str, Any]],
    navs: dict[tuple[str, str], tuple[float, float | None, str]],
    shares: dict[tuple[str, str], float],
) -> int:
    sse_codes = {e["code"] for e in universe if e["exchange"] == "SSE"}
    szse_codes = {e["code"] for e in universe if e["exchange"] == "SZSE"}

    # 1. Discover latest published SSE date
    latest_sse_date, sse_latest_rows = fetch_sse_date(None, sse_codes)
    print(f"[DAILY] Latest SSE published date: {latest_sse_date} ({len(sse_latest_rows)} tracked ETFs)")
    added = 0
    for sd, code, val in sse_latest_rows:
        if sd:
            if shares.get((sd, code)) != val:
                added += 1
            shares[(sd, code)] = val

    # Fill any gap dates between last stored date and latest_sse_date (look back 15 calendar days)
    all_nav_dates = sorted({d for (d, c) in navs.keys() if c == "510300"})
    today_cst = dt.datetime.now(TZ_CST).date()
    recent_dates = [d for d in all_nav_dates if d >= (today_cst - dt.timedelta(days=20)).isoformat()]
    if latest_sse_date and latest_sse_date not in recent_dates:
        recent_dates.append(latest_sse_date)
    recent_dates = sorted(set(recent_dates))

    for d in recent_dates:
        if (d, "510300") not in shares:
            try:
                _, rows = fetch_sse_date(d, sse_codes)
                for sd, code, val in rows:
                    if sd:
                        shares[(sd, code)] = val
                        added += 1
            except Exception as exc:
                print(f"  [WARN] SSE daily gap {d} failed: {exc}", file=sys.stderr)

    # 2. Fetch SZSE daily shares for recent dates (1 request per missing date returns ALL SZSE ETFs!)
    for d in recent_dates:
        # Check if we already have core SZSE 159919 and 159915 on date d
        if (d, "159919") in shares and (d, "159915") in shares:
            continue
        try:
            rows = fetch_szse_xlsx_chunk(None, d, d, szse_codes)
            print(f"[DAILY] SZSE {d}: {len(rows)} tracked ETFs")
            for sd, code, val in rows:
                shares[(sd, code)] = val
                added += 1
        except Exception as exc:
            print(f"  [WARN] SZSE daily {d} failed: {exc}", file=sys.stderr)

    if added > 0:
        save_shares_csv(shares)
    return added


def build_site_data(
    universe: list[dict[str, Any]],
    shares: dict[tuple[str, str], float],
    navs: dict[tuple[str, str], tuple[float, float | None, str]],
    official_names: dict[str, str],
) -> None:
    print("[BUILD] Computing split-adjusted daily net inflows and exporting JSON datasets...")
    DOCS_DATA_DIR.mkdir(parents=True, exist_ok=True)
    (DOCS_DATA_DIR / "etf").mkdir(parents=True, exist_ok=True)
    (DOCS_DATA_DIR / "by_year").mkdir(parents=True, exist_ok=True)

    # Master trading calendar from 2020-01-02 onwards (from 510300 NAV + SSE shares intersection)
    cal_dates = sorted(
        d
        for (d, c) in navs.keys()
        if c == "510300" and d >= START_DATE_DEFAULT and (d, "510300") in shares
    )
    if not cal_dates:
        raise RuntimeError("No valid trading dates found for 510300!")
    latest_date = cal_dates[-1]
    print(f"[BUILD] Calendar: {cal_dates[0]} -> {latest_date} ({len(cal_dates)} trading days)")

    etf_meta_out: list[dict[str, Any]] = []
    latest_rows: list[dict[str, Any]] = []

    # Aggregators keyed by date
    agg_all_inflow: dict[str, float] = defaultdict(float)
    agg_all_aum: dict[str, float] = defaultdict(float)
    agg_core_inflow: dict[str, float] = defaultdict(float)
    agg_core_aum: dict[str, float] = defaultdict(float)

    index_families = []
    for e in universe:
        if e["index"] not in index_families:
            index_families.append(e["index"])

    agg_idx_inflow: dict[str, dict[str, float]] = {idx: defaultdict(float) for idx in index_families}
    agg_idx_aum: dict[str, dict[str, float]] = {idx: defaultdict(float) for idx in index_families}

    # Year buckets for cross-sectional historical date lookup
    by_year: dict[str, dict[str, list[Any]]] = defaultdict(lambda: defaultdict(list))

    split_events: list[str] = []

    for etf in universe:
        code = etf["code"]
        display_name = etf["name"]
        index_fam = etf["index"]
        is_core = bool(etf["core"])

        # Collect all dates >= BASELINE_START where this ETF has BOTH shares and NAV
        etf_dates = sorted(
            d
            for d in set(d for (d, c) in shares.keys() if c == code)
            if (d, code) in navs and d >= BASELINE_START and d <= latest_date
        )
        if not etf_dates:
            print(f"  [WARN] No matched shares+NAV data for {code} {display_name}")
            continue

        # Compute daily series with split detection
        d_list: list[str] = []
        s_list: list[float] = []
        sc_list: list[float] = []
        n_list: list[float] = []
        r_list: list[float | None] = []
        a_list: list[float] = []
        f_list: list[float] = []
        c_list: list[float] = []

        prev_s: float | None = None
        prev_n: float | None = None
        cum_inflow = 0.0

        for d in etf_dates:
            cur_s = shares[(d, code)]
            cur_n, ret_pct, split_note = navs[(d, code)]
            aum_yi = cur_s * cur_n / 10000.0

            if prev_s is None or prev_n is None or cur_n <= 0:
                share_chg = 0.0
                inflow_yi = 0.0
            else:
                # Detect fund share split / reverse split
                adj_prev_s = prev_s
                has_split_note = ("拆分" in split_note) or ("折算" in split_note)
                if ret_pct is not None and abs(ret_pct) < 25.0:
                    expected_nav = prev_n * (1.0 + ret_pct / 100.0)
                    nav_ratio = expected_nav / cur_n if cur_n > 0 else 1.0
                    share_ratio = cur_s / prev_s if prev_s > 0 else 1.0
                    if (
                        (has_split_note and abs(nav_ratio - 1.0) > 0.05)
                        or (abs(nav_ratio - 1.0) > 0.18 and abs(share_ratio / nav_ratio - 1.0) < 0.25)
                    ):
                        adj_prev_s = prev_s * nav_ratio
                        if d >= START_DATE_DEFAULT:
                            split_events.append(
                                f"{d} {code} {display_name}: nav {prev_n:.4f}->{cur_n:.4f} (ret={ret_pct:.2f}%), "
                                f"ratio={nav_ratio:.3f}, shares {prev_s:.1f}->{cur_s:.1f}"
                            )
                share_chg = cur_s - adj_prev_s
                inflow_yi = share_chg * cur_n / 10000.0

            prev_s = cur_s
            prev_n = cur_n

            if d < START_DATE_DEFAULT:
                continue

            cum_inflow += inflow_yi
            d_list.append(d)
            s_list.append(round(cur_s, 2))
            sc_list.append(round(share_chg, 2))
            n_list.append(round(cur_n, 4))
            r_list.append(None if ret_pct is None else round(ret_pct, 2))
            a_list.append(round(aum_yi, 2))
            f_list.append(round(inflow_yi, 3))
            c_list.append(round(cum_inflow, 2))

            agg_all_inflow[d] += inflow_yi
            agg_all_aum[d] += aum_yi
            if is_core:
                agg_core_inflow[d] += inflow_yi
                agg_core_aum[d] += aum_yi
            agg_idx_inflow[index_fam][d] += inflow_yi
            agg_idx_aum[index_fam][d] += aum_yi

            yr = d[:4]
            by_year[yr][d].append([
                code,
                round(cur_n, 4),
                None if ret_pct is None else round(ret_pct, 2),
                round(cur_s, 2),
                round(share_chg, 2),
                round(aum_yi, 2),
                round(inflow_yi, 3),
            ])

        if not d_list:
            continue

        # Write per-ETF compact JSON
        etf_payload = {
            "code": code,
            "name": display_name,
            "official_name": official_names.get(code, display_name),
            "exchange": etf["exchange"],
            "index": index_fam,
            "core": is_core,
            "d": d_list,
            "s": s_list,
            "sc": sc_list,
            "n": n_list,
            "r": r_list,
            "a": a_list,
            "f": f_list,
            "c": c_list,
        }
        with (DOCS_DATA_DIR / "etf" / f"{code}.json").open("w", encoding="utf-8") as fp:
            json.dump(etf_payload, fp, ensure_ascii=False, separators=(",", ":"))

        # Compute trailing window inflows relative to latest_date
        ytd_prefix = latest_date[:4] + "-"
        inflow_1d = f_list[-1] if d_list[-1] == latest_date else 0.0
        inflow_5d = round(sum(f_list[-5:]), 2)
        inflow_20d = round(sum(f_list[-20:]), 2)
        inflow_60d = round(sum(f_list[-60:]), 2)
        inflow_ytd = round(sum(f for dd, f in zip(d_list, f_list) if dd.startswith(ytd_prefix)), 2)
        inflow_2020 = round(c_list[-1], 2)

        etf_meta_out.append({
            "code": code,
            "name": display_name,
            "exchange": etf["exchange"],
            "index": index_fam,
            "core": is_core,
            "first_date": d_list[0],
            "latest_date": d_list[-1],
            "latest_aum": a_list[-1],
            "latest_shares": s_list[-1],
            "latest_nav": n_list[-1],
        })

        latest_rows.append({
            "code": code,
            "name": display_name,
            "exchange": etf["exchange"],
            "index": index_fam,
            "core": is_core,
            "date": d_list[-1],
            "nav": n_list[-1],
            "ret_pct": r_list[-1],
            "shares_wan": s_list[-1],
            "share_chg_wan": sc_list[-1] if d_list[-1] == latest_date else 0.0,
            "aum_yi": a_list[-1],
            "inflow_1d": round(inflow_1d, 2),
            "inflow_5d": inflow_5d,
            "inflow_20d": inflow_20d,
            "inflow_60d": inflow_60d,
            "inflow_ytd": inflow_ytd,
            "inflow_2020": inflow_2020,
        })

    if split_events:
        print(f"[BUILD] Detected & adjusted {len(split_events)} ETF split/consolidation events:")
        for ev in split_events[:15]:
            print("  *", ev)

    # Build daily_summary.json
    all_inflow_arr, all_cum_arr, all_aum_arr = [], [], []
    core_inflow_arr, core_cum_arr, core_aum_arr = [], [], []
    hs300_nav_arr = []
    by_index_out = {idx: {"inflow": [], "cum": [], "aum": []} for idx in index_families}

    c_all = 0.0
    c_core = 0.0
    c_idx = {idx: 0.0 for idx in index_families}

    for d in cal_dates:
        fi = agg_all_inflow[d]
        c_all += fi
        all_inflow_arr.append(round(fi, 2))
        all_cum_arr.append(round(c_all, 2))
        all_aum_arr.append(round(agg_all_aum[d], 2))

        fc = agg_core_inflow[d]
        c_core += fc
        core_inflow_arr.append(round(fc, 2))
        core_cum_arr.append(round(c_core, 2))
        core_aum_arr.append(round(agg_core_aum[d], 2))

        nav_510300 = navs.get((d, "510300"))
        hs300_nav_arr.append(round(nav_510300[0], 4) if nav_510300 else None)

        for idx in index_families:
            fx = agg_idx_inflow[idx][d]
            c_idx[idx] += fx
            by_index_out[idx]["inflow"].append(round(fx, 2))
            by_index_out[idx]["cum"].append(round(c_idx[idx], 2))
            by_index_out[idx]["aum"].append(round(agg_idx_aum[idx][d], 2))

    daily_summary = {
        "dates": cal_dates,
        "all_inflow": all_inflow_arr,
        "all_cum": all_cum_arr,
        "all_aum": all_aum_arr,
        "core_inflow": core_inflow_arr,
        "core_cum": core_cum_arr,
        "core_aum": core_aum_arr,
        "hs300_nav": hs300_nav_arr,
        "by_index": by_index_out,
    }
    with (DOCS_DATA_DIR / "daily_summary.json").open("w", encoding="utf-8") as fp:
        json.dump(daily_summary, fp, ensure_ascii=False, separators=(",", ":"))

    # Write yearly cross-sectional archives
    for yr, day_map in sorted(by_year.items()):
        with (DOCS_DATA_DIR / "by_year" / f"{yr}.json").open("w", encoding="utf-8") as fp:
            json.dump(day_map, fp, ensure_ascii=False, separators=(",", ":"))

    # Summary KPIs for latest.json
    ytd_prefix = latest_date[:4] + "-"
    ytd_indices = [i for i, d in enumerate(cal_dates) if d.startswith(ytd_prefix)]

    def calc_kpi(inflows: list[float], aums: list[float]) -> dict[str, float]:
        return {
            "inflow_1d": round(inflows[-1], 2),
            "inflow_5d": round(sum(inflows[-5:]), 2),
            "inflow_20d": round(sum(inflows[-20:]), 2),
            "inflow_60d": round(sum(inflows[-60:]), 2),
            "inflow_ytd": round(sum(inflows[i] for i in ytd_indices), 2),
            "inflow_2020": round(sum(inflows), 2),
            "aum_yi": round(aums[-1], 2),
        }

    index_kpis = [
        {"index": idx, **calc_kpi(by_index_out[idx]["inflow"], by_index_out[idx]["aum"])}
        for idx in index_families
    ]

    latest_rows.sort(key=lambda r: -r["aum_yi"])
    latest_payload = {
        "latest_date": latest_date,
        "prev_date": cal_dates[-2] if len(cal_dates) >= 2 else latest_date,
        "updated_at_cst": dt.datetime.now(TZ_CST).strftime("%Y-%m-%d %H:%M:%S CST"),
        "kpi_all": calc_kpi(all_inflow_arr, all_aum_arr),
        "kpi_core": calc_kpi(core_inflow_arr, core_aum_arr),
        "index_kpis": index_kpis,
        "rows": latest_rows,
    }
    with (DOCS_DATA_DIR / "latest.json").open("w", encoding="utf-8") as fp:
        json.dump(latest_payload, fp, ensure_ascii=False, separators=(",", ":"))

    meta_payload = {
        "updated_at_cst": latest_payload["updated_at_cst"],
        "first_date": cal_dates[0],
        "latest_date": latest_date,
        "total_trading_days": len(cal_dates),
        "etf_count": len(etf_meta_out),
        "core_count": sum(1 for e in etf_meta_out if e["core"]),
        "index_families": index_families,
        "years": sorted(by_year.keys(), reverse=True),
        "all_dates_desc": list(reversed(cal_dates)),
        "etfs": sorted(etf_meta_out, key=lambda x: -x["latest_aum"]),
    }
    with (DOCS_DATA_DIR / "meta.json").open("w", encoding="utf-8") as fp:
        json.dump(meta_payload, fp, ensure_ascii=False, separators=(",", ":"))

    print(
        f"[BUILD] Done! Latest={latest_date} | "
        f"All 1D={latest_payload['kpi_all']['inflow_1d']:+.2f}亿 | "
        f"Core 1D={latest_payload['kpi_core']['inflow_1d']:+.2f}亿 | "
        f"Total AUM={latest_payload['kpi_all']['aum_yi']:.1f}亿"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Update China Broad-Based ETF flow dataset")
    parser.add_argument("--mode", choices=["backfill", "daily", "build-only"], default="daily")
    args = parser.parse_args()

    universe = load_universe()
    shares = load_shares_csv()
    navs = load_navs_csv()
    official_names: dict[str, str] = {}

    if args.mode != "build-only":
        fresh_navs, official_names = fetch_all_navs(universe, start_date=BASELINE_START)
        navs.update(fresh_navs)
        save_navs_csv(navs)

        # Trading dates from 510300 NAV
        all_510300_dates = sorted(d for (d, c) in navs.keys() if c == "510300" and d >= BASELINE_START)
        if not all_510300_dates:
            raise RuntimeError("Failed to get trading calendar from 510300 NAV")
        latest_nav_date = all_510300_dates[-1]
        print(f"[CAL] 510300 NAV dates: {all_510300_dates[0]} -> {latest_nav_date} ({len(all_510300_dates)} days)")

        if args.mode == "backfill":
            sse_codes = {e["code"] for e in universe if e["exchange"] == "SSE"}
            backfill_sse(all_510300_dates, sse_codes, shares)
            save_shares_csv(shares)
            backfill_szse(universe, navs, shares, end_date=latest_nav_date)
            save_shares_csv(shares)
        else:
            daily_incremental_update(universe, navs, shares)

    build_site_data(universe, shares, navs, official_names)


if __name__ == "__main__":
    main()
