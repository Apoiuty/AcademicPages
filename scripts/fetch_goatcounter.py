#!/usr/bin/env python3
"""
Fetch recent and total visitor statistics from GoatCounter JSON API
and generate _data/analytics.json for Jekyll static fallback & fast first paint.
"""

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CONFIG = os.path.join(BASE_DIR, "_config.yml")
DEFAULT_OUTPUT = os.path.join(BASE_DIR, "_data", "analytics.json")


def read_code_from_config(config_path: str) -> str:
    """Parse `analytics.goatcounter.code` from _config.yml without external YAML deps.

    Args:
        config_path (str): Path to Jekyll _config.yml file.

    Returns:
        str: Configured GoatCounter site code, or empty string if unset.
    """
    if not os.path.exists(config_path):
        return ""
    with open(config_path, "r", encoding="utf-8") as f:
        content = f.read()

    match = re.search(
        r"goatcounter:\s*\n(?:[ \t]+[^\n]*\n)*?[ \t]+code:\s*[\"']?([A-Za-z0-9_-]*)[\"']?",
        content,
    )
    return match.group(1).strip() if match else ""


def api_get(code: str, token: str, endpoint: str, params: Dict[str, str]) -> Dict[str, Any]:
    """Send an authenticated GET request to GoatCounter /api/v0.

    Args:
        code (str): GoatCounter site code.
        token (str): GoatCounter API token.
        endpoint (str): API path relative to /api/v0 (e.g. 'stats/total').
        params (Dict[str, str]): Query parameters.

    Returns:
        Dict[str, Any]: Parsed JSON response payload.
    """
    query = urllib.parse.urlencode(params)
    url = f"https://{code}.goatcounter.com/api/v0/{endpoint}?{query}"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "AcademicPages-Analytics-Sync/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def build_daily_series(
    stats: List[Dict[str, Any]], start_date: datetime, num_days: int
) -> List[Dict[str, Any]]:
    """Normalize GoatCounter stats array into a continuous daily series.

    Args:
        stats (List[Dict[str, Any]]): Raw `stats` items from /api/v0/stats/total.
        start_date (datetime): First UTC date in the series.
        num_days (int): Total number of consecutive days to emit.

    Returns:
        List[Dict[str, Any]]: Sorted list of daily view records.
    """
    by_day = {
        str(item.get("day", ""))[:10]: int(item.get("daily", 0) or 0)
        for item in stats
    }
    series: List[Dict[str, Any]] = []
    for i in range(num_days):
        day_dt = start_date + timedelta(days=i)
        ymd = day_dt.strftime("%Y-%m-%d")
        series.append(
            {
                "date": ymd,
                "short_date": day_dt.strftime("%m-%d"),
                "views": by_day.get(ymd, 0),
            }
        )
    return series


def fetch_analytics(code: str, token: str, history_days: int) -> Dict[str, Any]:
    """Query GoatCounter totals and recent daily statistics.

    Args:
        code (str): GoatCounter site code.
        token (str): GoatCounter API token.
        history_days (int): Number of daily bars to retain in output JSON.

    Returns:
        Dict[str, Any]: Aggregated analytics payload ready for Jekyll _data.
    """
    now_utc = datetime.now(timezone.utc)
    today_utc = now_utc.replace(hour=0, minute=0, second=0, microsecond=0)
    tomorrow_utc = today_utc + timedelta(days=1)
    start_30d = today_utc - timedelta(days=29)

    range_payload = api_get(
        code,
        token,
        "stats/total",
        {
            "start": start_30d.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "end": tomorrow_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "daily": "true",
        },
    )
    all_time_payload = api_get(
        code,
        token,
        "stats/total",
        {
            "start": "2020-01-01T00:00:00Z",
            "end": tomorrow_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        },
    )

    series_30d = build_daily_series(range_payload.get("stats", []), start_30d, 30)
    keep_days = max(7, min(30, history_days))

    return {
        "updated_at": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "today": series_30d[-1]["views"] if series_30d else 0,
        "last_7_days": sum(d["views"] for d in series_30d[-7:]),
        "last_30_days": sum(d["views"] for d in series_30d),
        "total": int(all_time_payload.get("total", 0) or 0),
        "daily": series_30d[-keep_days:],
    }


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    """Parse CLI arguments with default values for zero-arg execution."""
    parser = argparse.ArgumentParser(description="Sync GoatCounter analytics to _data/analytics.json")
    parser.add_argument("--code", default="", help="GoatCounter site code (defaults to env or _config.yml)")
    parser.add_argument("--token", default="", help="GoatCounter API token (defaults to GOATCOUNTER_API_TOKEN env)")
    parser.add_argument("--config", default=DEFAULT_CONFIG, help="Path to _config.yml")
    parser.add_argument("--output", default=DEFAULT_OUTPUT, help="Output JSON path")
    parser.add_argument("--days", type=int, default=14, help="Number of daily records to store (7-30)")
    parser.add_argument(
        "--allow-unconfigured",
        action="store_true",
        help="Exit 0 instead of 1 when code or token is not configured",
    )
    return parser.parse_args(argv)


def main() -> int:
    """Entry point for syncing GoatCounter statistics."""
    args = parse_args()
    code = args.code.strip() or os.environ.get("GOATCOUNTER_CODE", "").strip() or read_code_from_config(args.config)
    token = args.token.strip() or os.environ.get("GOATCOUNTER_API_TOKEN", "").strip()

    if not code or not token:
        msg = "GoatCounter sync skipped: set analytics.goatcounter.code and GOATCOUNTER_API_TOKEN."
        print(msg)
        return 0 if args.allow_unconfigured else 1

    try:
        data = fetch_analytics(code, token, args.days)
    except (urllib.error.URLError, urllib.error.HTTPError, ValueError) as exc:
        print(f"Error fetching GoatCounter stats: {exc}", file=sys.stderr)
        return 1

    os.makedirs(os.path.dirname(args.output), exist_ok=True)
    with open(args.output, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print(
        f"Synced GoatCounter stats: today={data['today']}, "
        f"7d={data['last_7_days']}, 30d={data['last_30_days']}, total={data['total']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
