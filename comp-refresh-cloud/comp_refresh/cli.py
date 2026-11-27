"""CLI entrypoint for Cloud Run Job execution, cost estimation, and instant JST day lookup."""
from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

from .catalog import tokinoma_competitors
from .engine import CompetitorSyncEngine
from .lookup import lookup_day
from .scheduler import estimate_volume_and_cost
from .sheets_backend import GSheetsCLIBackend
from .sources import ManualIntakeAdapter
from .store import DurableStore


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description="Price Engine V1.2 Competitor Refresh Cloud Job")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("estimate", help="Print 365-day run volume, Sheets quota, and GCP cost estimate")

    p_lookup = sub.add_parser("lookup", help="Instant JST day lookup from durable observation store")
    p_lookup.add_argument("--db", required=True, help="Path to SQLite state DB")
    p_lookup.add_argument("--group", default="TOKINOMA", help="Property group (default: TOKINOMA)")
    p_lookup.add_argument("--date", required=True, help="Arrival date YYYY-MM-DD (JST)")

    p_replay = sub.add_parser("replay-copy", help="Replay fixture quotes onto a test copy spreadsheet")
    p_replay.add_argument("--spreadsheet-id", required=True, help="Test copy spreadsheet ID (live ID blocked)")
    p_replay.add_argument("--db", required=True, help="Path to SQLite checkpoint/history DB")
    p_replay.add_argument("--intake-json", required=True, help="JSON file of RawQuoteObservation records")
    p_replay.add_argument("--competitor-slot", type=int, default=1, help="Tokinoma slot (1=Eclat)")
    p_replay.add_argument("--dates", required=True, help="Comma-separated YYYY-MM-DD arrival dates")

    args = parser.parse_args(argv)

    if args.cmd == "estimate":
        print(json.dumps(estimate_volume_and_cost(), indent=2))
        return 0

    if args.cmd == "lookup":
        store = DurableStore(args.db)
        try:
            specs = tokinoma_competitors() if args.group.upper() == "TOKINOMA" else []
            res = lookup_day(store, args.group.upper(), args.date, specs)
            print(json.dumps(res, indent=2, ensure_ascii=False))
        finally:
            store.close()
        return 0

    if args.cmd == "replay-copy":
        store = DurableStore(args.db)
        try:
            backend = GSheetsCLIBackend(args.spreadsheet_id, allow_live_writes=False)
            adapter = ManualIntakeAdapter.from_json_file(args.intake_json)
            engine = CompetitorSyncEngine(store=store, backend=backend, sources={"manual_intake": adapter})
            specs = tokinoma_competitors()
            spec = specs[args.competitor_slot - 1]
            next_name = specs[args.competitor_slot].name if args.competitor_slot < len(specs) else "LAVENDER: Nakajima"
            dates = [d.strip() for d in args.dates.split(",") if d.strip()]
            summary = engine.sync_competitor(spec, dates, next_competitor=next_name, force_refresh=True)
            print(json.dumps(summary.to_report_dict(), indent=2, ensure_ascii=False))
        finally:
            store.close()
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
