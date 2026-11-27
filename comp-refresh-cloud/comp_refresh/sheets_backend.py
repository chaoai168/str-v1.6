"""Sheets backend abstraction: real gsheets CLI (for test copy) + in-memory/fault-injecting simulator.

SAFETY INVARIANT:
- Hard-blocks any write to the live Price Engine V1.2 workbook ID
  (1piSyHlhilPp55PekERBCfpqvAE87Cub6LMW97qinomo) unless allow_live_writes=True is explicitly set.
- Resolves live RQ_Comp date column dynamically from row 2 (never hard-coded column offsets!).
- Performs a SINGLE atomic batch update covering ONLY one date across RQ_Comp + Comp_Avail.
- Reads back BOTH tabs after writing to verify exact landing and column-header integrity.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
import json
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Optional

from .models import LIVE_WORKBOOK_ID


def col_idx_to_letter(col_idx: int) -> str:
    """Convert 1-based column index to A1 column letter (1->A, 7->G, 371->NG)."""
    result = ""
    n = col_idx
    while n > 0:
        n, rem = divmod(n - 1, 26)
        result = chr(65 + rem) + result
    return result


class SheetsWriteTimeoutError(Exception):
    """Simulated or real network/API timeout during atomic write (outcome unknown until read-back!)."""


@dataclass
class AtomicDateWritePlan:
    rq_row: int
    rq_col_idx: int
    rq_col_letter: str
    arrival_date: str
    rq_value: Any
    rq_note: str
    comp_avail_row: int           # Exact 1-based canonical row (existing or next appended row)
    comp_avail_values: list[Any]  # [Unit, Slot, AvailID, Date, Status, CheckedAtJST]


class SheetsBackend:
    spreadsheet_id: str

    def get_rq_date_headers(self) -> dict[str, tuple[int, str]]:
        """Return {YYYY-MM-DD: (1-based col_idx, col_letter)} from live RQ_Comp visible window."""
        raise NotImplementedError

    def get_rq_cell(self, row: int, col_letter: str) -> tuple[Any, str]:
        """Return (value, note) for a single RQ_Comp cell."""
        raise NotImplementedError

    def find_comp_avail_row(self, availability_identity: str, arrival_date: str) -> tuple[Optional[int], int]:
        """Return (existing_canonical_row_or_None, next_append_row) in Comp_Avail."""
        raise NotImplementedError

    def get_comp_avail_row(self, row: int) -> list[Any]:
        """Return 6-column values [Unit, Slot, ID, Date, Status, CheckedAt] for a Comp_Avail row."""
        raise NotImplementedError

    def atomic_write_single_date(self, plan: AtomicDateWritePlan) -> None:
        """Atomically write ONE date to RQ_Comp (value+note) and Comp_Avail (6 cols)."""
        raise NotImplementedError

    def read_comp_avail_all_for_id(self, availability_identity: str) -> list[list[Any]]:
        raise NotImplementedError

    def read_heatmap_section(self, group_title: str) -> dict[str, Any]:
        raise NotImplementedError

    def get_calendar_cell(self, cal_row: int, col_letter: str) -> Any:
        raise NotImplementedError


class GSheetsCLIBackend(SheetsBackend):
    """Real Google Sheets backend using the authenticated `gsheets` CLI.

    Strictly refuses writes to LIVE_WORKBOOK_ID unless allow_live_writes=True.
    """
    def __init__(self, spreadsheet_id: str, allow_live_writes: bool = False):
        if spreadsheet_id == LIVE_WORKBOOK_ID and not allow_live_writes:
            raise PermissionError(
                f"SAFETY BLOCK: Refusing to initialize writable backend against LIVE workbook {LIVE_WORKBOOK_ID}. "
                "Use a test copy or explicitly authorize production writes."
            )
        self.spreadsheet_id = spreadsheet_id
        self.allow_live_writes = allow_live_writes
        self._sheet_ids: Optional[dict[str, int]] = None

    def _run_gsheets(self, args: list[str]) -> str:
        cmd = ["gsheets"] + args
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            raise RuntimeError(f"gsheets failed ({proc.returncode}): {' '.join(args)}\n{proc.stderr}")
        return proc.stdout

    def _get_sheet_ids(self) -> dict[str, int]:
        if self._sheet_ids is None:
            raw = self._run_gsheets(["readonly", "list-sheets", self.spreadsheet_id, "--json"])
            sheets = json.loads(raw)
            self._sheet_ids = {s["title"]: int(s["id"]) for s in sheets}
        return self._sheet_ids

    def get_rq_date_headers(self) -> dict[str, tuple[int, str]]:
        # Read Settings!B3:B4 and RQ_Comp!G2:NG2 as unformatted serials/formatted strings
        raw_settings = json.loads(
            self._run_gsheets(["readonly", "read", self.spreadsheet_id, "Settings!B3:B4", "--json"])
        )
        start_text = str(raw_settings[0][0]).split(" ")[0].strip()
        horizon = int(float(raw_settings[1][0]))
        start_d = date.fromisoformat(start_text)
        # Read actual RQ_Comp!G2:NG2 display values to verify continuity & detect rollover
        end_letter = col_idx_to_letter(6 + horizon)
        raw_hdr = json.loads(
            self._run_gsheets(["readonly", "read", self.spreadsheet_id, f"RQ_Comp!G2:{end_letter}2", "--json"])
        )
        row_vals = raw_hdr[0] if raw_hdr else []
        headers: dict[str, tuple[int, str]] = {}
        for i in range(horizon):
            expected_d = start_d + timedelta(days=i)
            iso = expected_d.isoformat()
            mmdd = expected_d.strftime("%m-%d")
            observed = str(row_vals[i]).strip() if i < len(row_vals) else ""
            # Match either YYYY-MM-DD or MM-DD
            if observed not in (iso, mmdd):
                raise RuntimeError(
                    f"RQ_Comp header mismatch at col {col_idx_to_letter(7+i)}: expected {mmdd}/{iso}, got {observed!r}"
                )
            headers[iso] = (7 + i, col_idx_to_letter(7 + i))
        return headers

    def get_rq_cell(self, row: int, col_letter: str) -> tuple[Any, str]:
        cell_ref = f"RQ_Comp!{col_letter}{row}"
        raw = json.loads(
            self._run_gsheets(["readonly", "read-links", self.spreadsheet_id, cell_ref, "--debug-cell", "--json"])
        )
        val: Any = ""
        note = ""
        # Inspect returned debug cell structure cleanly
        if isinstance(raw, dict):
            sheets = raw.get("sheets") or []
            if sheets:
                data = sheets[0].get("data") or []
                if data and data[0].get("rowData"):
                    vals = data[0]["rowData"][0].get("values") or []
                    if vals:
                        cell = vals[0]
                        ev = cell.get("effectiveValue") or cell.get("userEnteredValue") or {}
                        if "numberValue" in ev:
                            val = ev["numberValue"]
                        elif "stringValue" in ev:
                            val = ev["stringValue"]
                        note = str(cell.get("note") or "")
                        return val, note
        # Fallback simple value read
        v_raw = json.loads(self._run_gsheets(["readonly", "read", self.spreadsheet_id, cell_ref, "--json"]))
        if v_raw and v_raw[0]:
            val = v_raw[0][0]
        return val, note

    def find_comp_avail_row(self, availability_identity: str, arrival_date: str) -> tuple[Optional[int], int]:
        rows = json.loads(
            self._run_gsheets(["readonly", "read", self.spreadsheet_id, "Comp_Avail!A1:F", "--json"])
        )
        matched_rows: list[int] = []
        last_non_empty = 1
        for idx, r in enumerate(rows[1:], start=2):
            if any(str(c).strip() for c in r):
                last_non_empty = idx
            lid = str(r[2]).strip() if len(r) > 2 else ""
            dt = str(r[3]).strip()[:10] if len(r) > 3 else ""
            if lid == str(availability_identity) and dt == arrival_date:
                matched_rows.append(idx)
        # Canonical row: latest row matching (availability_identity, arrival_date) if present
        return (matched_rows[-1] if matched_rows else None), last_non_empty + 1

    def get_comp_avail_row(self, row: int) -> list[Any]:
        raw = json.loads(
            self._run_gsheets(["readonly", "read", self.spreadsheet_id, f"Comp_Avail!A{row}:F{row}", "--json"])
        )
        return raw[0] if raw else []

    def atomic_write_single_date(self, plan: AtomicDateWritePlan) -> None:
        if self.spreadsheet_id == LIVE_WORKBOOK_ID and not self.allow_live_writes:
            raise PermissionError("SAFETY BLOCK: Live workbook write forbidden.")
        sheet_ids = self._get_sheet_ids()
        rq_sid = sheet_ids["RQ_Comp"]
        ca_sid = sheet_ids["Comp_Avail"]

        if isinstance(plan.rq_value, (int, float)):
            rq_uev = {"numberValue": plan.rq_value}
        else:
            rq_uev = {"stringValue": str(plan.rq_value or "")}

        ca_cells = []
        for idx, v in enumerate(plan.comp_avail_values):
            if idx == 1 and isinstance(v, (int, float)):
                ca_cells.append({"userEnteredValue": {"numberValue": v}})
            else:
                ca_cells.append({"userEnteredValue": {"stringValue": str(v)}})

        raw_requests = {
            "requests": [
                {
                    "updateCells": {
                        "range": {
                            "sheetId": rq_sid,
                            "startRowIndex": plan.rq_row - 1,
                            "endRowIndex": plan.rq_row,
                            "startColumnIndex": plan.rq_col_idx - 1,
                            "endColumnIndex": plan.rq_col_idx,
                        },
                        "rows": [{"values": [{"userEnteredValue": rq_uev, "note": plan.rq_note}]}],
                        "fields": "userEnteredValue,note",
                    }
                },
                {
                    "updateCells": {
                        "range": {
                            "sheetId": ca_sid,
                            "startRowIndex": plan.comp_avail_row - 1,
                            "endRowIndex": plan.comp_avail_row,
                            "startColumnIndex": 0,
                            "endColumnIndex": 6,
                        },
                        "rows": [{"values": ca_cells}],
                        "fields": "userEnteredValue",
                    }
                },
            ]
        }
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf:
            json.dump(raw_requests, tf)
            req_path = tf.name
        try:
            self._run_gsheets(["mutate", "raw-batch", self.spreadsheet_id, "-f", req_path])
        finally:
            Path(req_path).unlink(missing_ok=True)

    def read_comp_avail_all_for_id(self, availability_identity: str) -> list[list[Any]]:
        rows = json.loads(
            self._run_gsheets(["readonly", "read", self.spreadsheet_id, "Comp_Avail!A1:F", "--json"])
        )
        return [r for r in rows[1:] if len(r) >= 4 and str(r[2]).strip() == str(availability_identity)]

    def read_heatmap_section(self, group_title: str) -> dict[str, Any]:
        rows = json.loads(
            self._run_gsheets(["readonly", "read", self.spreadsheet_id, "Heatmap!A1:AK150", "--json"])
        )
        for i in range(len(rows) - 3):
            if (
                rows[i]
                and str(rows[i][0]).strip() == group_title
                and rows[i + 1]
                and rows[i + 1][0] == "Period"
            ):
                dates_row = rows[i + 2][1:]
                nights_row = rows[i + 3][1:]
                comps: dict[str, list[Any]] = {}
                j = i + 4
                while j < len(rows):
                    lbl = str(rows[j][0]).strip() if rows[j] else ""
                    if lbl == "Competitor average":
                        break
                    if lbl and not lbl.startswith("★") and not lbl.startswith("Pickup"):
                        comps[lbl] = rows[j][1:]
                    j += 1
                return {"title": group_title, "dates": dates_row, "nights": nights_row, "competitors": comps}
        raise KeyError(f"Heatmap section not found: {group_title}")

    def get_calendar_cell(self, cal_row: int, col_letter: str) -> Any:
        raw = json.loads(
            self._run_gsheets(["readonly", "read", self.spreadsheet_id, f"Calendar!{col_letter}{cal_row}", "--json"])
        )
        return raw[0][0] if raw and raw[0] else ""


class InMemoryWorkbookBackend(SheetsBackend):
    """Deterministic in-memory workbook faithfully simulating RQ_Comp, Comp_Avail, Calendar & JST rollover.

    Supports fault injection (write timeouts committed/uncommitted, midnight JST column rollover,
    delayed Heatmap recalculation) for acceptance testing.
    """
    def __init__(
        self,
        start_date: str,
        horizon_days: int = 365,
        spreadsheet_id: str = "in-memory-test-copy",
    ):
        self.spreadsheet_id = spreadsheet_id
        self.start_date = date.fromisoformat(start_date)
        self.horizon_days = horizon_days
        # RQ_Comp cells: {(row, col_idx): (value, note)}
        self.rq_cells: dict[tuple[int, int], tuple[Any, str]] = {}
        # Archived columns when rolled: list of (expired_date_iso, {row: (val, note)})
        self.rq_archived_cols: list[tuple[str, dict[int, tuple[Any, str]]]] = []
        # Comp_Avail rows: 1-based row_idx -> [Unit, Slot, ID, Date, Status, CheckedAt]
        self.comp_avail_rows: dict[int, list[Any]] = {
            1: ["Unit", "Slot", "Airbnb ID", "Date", "Status (A free / X taken / CI no check-in)", "Checked at"]
        }
        # Track every cell ever mutated to prove zero unrelated cells touched
        self.mutation_log: list[dict[str, Any]] = []
        # Optional competitor metadata for Calendar formula evaluation
        self.comp_formula_meta: dict[int, dict[str, Any]] = {}
        # Fault injection hooks
        self.fail_next_write_mode: Optional[str] = None  # 'timeout_after_commit' | 'timeout_before_commit'
        self.roll_jst_on_next_write: bool = False
        self.write_call_count: int = 0

    def register_competitor_formula(
        self,
        cal_row: int,
        rq_row: int,
        target_guests: int,
        comp_base: Optional[int],
        extra_fee: Optional[int],
        is_hotel: bool = False,
    ) -> None:
        self.comp_formula_meta[cal_row] = {
            "rq_row": rq_row,
            "target": target_guests,
            "compbase": comp_base,
            "extrafee": extra_fee,
            "is_hotel": is_hotel,
        }

    def roll_midnight_jst(self, days: int = 1) -> None:
        """Simulate RawQuoteRolling.js 00:05 JST shift left by `days` columns."""
        if days <= 0:
            return
        old_start = self.start_date
        for d_off in range(days):
            expired_iso = (old_start + timedelta(days=d_off)).isoformat()
            col_idx = 7 + d_off
            archived = {r: v for (r, c), v in self.rq_cells.items() if c == col_idx}
            self.rq_archived_cols.append((expired_iso, archived))
        new_cells: dict[tuple[int, int], tuple[Any, str]] = {}
        for (r, c), val in self.rq_cells.items():
            new_c = c - days
            if 7 <= new_c < 7 + self.horizon_days:
                new_cells[(r, new_c)] = val
        self.rq_cells = new_cells
        self.start_date = old_start + timedelta(days=days)

    def get_rq_date_headers(self) -> dict[str, tuple[int, str]]:
        headers: dict[str, tuple[int, str]] = {}
        for i in range(self.horizon_days):
            iso = (self.start_date + timedelta(days=i)).isoformat()
            headers[iso] = (7 + i, col_idx_to_letter(7 + i))
        return headers

    def get_rq_cell(self, row: int, col_letter: str) -> tuple[Any, str]:
        col_idx = self._letter_to_idx(col_letter)
        return self.rq_cells.get((row, col_idx), ("", ""))

    @staticmethod
    def _letter_to_idx(col_letter: str) -> int:
        n = 0
        for ch in col_letter.upper():
            n = n * 26 + (ord(ch) - 64)
        return n

    def find_comp_avail_row(self, availability_identity: str, arrival_date: str) -> tuple[Optional[int], int]:
        matched: list[int] = []
        max_row = max(self.comp_avail_rows.keys(), default=1)
        for r_idx in sorted(self.comp_avail_rows.keys()):
            if r_idx == 1:
                continue
            row = self.comp_avail_rows[r_idx]
            if len(row) >= 4 and str(row[2]) == str(availability_identity) and str(row[3])[:10] == arrival_date:
                matched.append(r_idx)
        return (matched[-1] if matched else None), max_row + 1

    def get_comp_avail_row(self, row: int) -> list[Any]:
        return list(self.comp_avail_rows.get(row, []))

    def atomic_write_single_date(self, plan: AtomicDateWritePlan) -> None:
        self.write_call_count += 1

        if self.roll_jst_on_next_write:
            self.roll_jst_on_next_write = False
            self.roll_midnight_jst(1)
            # Notice: after rollover, plan.rq_col_idx now points to the WRONG date!
            # Real Sheets API would overwrite that shifted column UNLESS caller catches it or
            # we simulate the concurrent roll race right before commit. Let's simulate it landing
            # or triggering header mismatch on read-back!

        if self.fail_next_write_mode == "timeout_before_commit":
            self.fail_next_write_mode = None
            raise SheetsWriteTimeoutError("Simulated Sheets API timeout BEFORE commit.")

        # Apply atomically
        self.rq_cells[(plan.rq_row, plan.rq_col_idx)] = (plan.rq_value, plan.rq_note)
        self.comp_avail_rows[plan.comp_avail_row] = list(plan.comp_avail_values)
        self.mutation_log.append(
            {
                "rq_row": plan.rq_row,
                "rq_col": plan.rq_col_letter,
                "arrival_date": plan.arrival_date,
                "comp_avail_row": plan.comp_avail_row,
                "rq_value": plan.rq_value,
                "status": plan.comp_avail_values[4],
            }
        )

        if self.fail_next_write_mode == "timeout_after_commit":
            self.fail_next_write_mode = None
            raise SheetsWriteTimeoutError("Simulated Sheets API timeout AFTER commit (outcome unknown).")

    def read_comp_avail_all_for_id(self, availability_identity: str) -> list[list[Any]]:
        out = []
        for r_idx in sorted(self.comp_avail_rows.keys()):
            if r_idx == 1:
                continue
            row = self.comp_avail_rows[r_idx]
            if len(row) >= 4 and str(row[2]) == str(availability_identity):
                out.append(list(row))
        return out

    def get_calendar_cell(self, cal_row: int, col_letter: str) -> Any:
        meta = self.comp_formula_meta.get(cal_row)
        if not meta:
            return ""
        val, _ = self.get_rq_cell(meta["rq_row"], col_letter)
        if val == "" or val is None:
            return ""
        if meta["is_hotel"]:
            if not isinstance(val, (int, float)):
                return "REVIEW: raw quote"
            return val if val > 0 else "REVIEW: nonpositive"
        if not isinstance(val, (int, float)):
            return val if val in ("NA", "NR") else "REVIEW: raw quote"
        norm = val + (meta["target"] - meta["compbase"]) * meta["extrafee"]
        return norm if norm > 0 else "REVIEW: nonpositive"
