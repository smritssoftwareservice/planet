"""SQLite persistence layer for site parcels, alert thresholds, inspection logs, and client handover checklists."""

from __future__ import annotations

import json
import math
import os
import shutil
import sqlite3
from pathlib import Path
from typing import Any

from src.sites_config import CLIENT_SITES

ROOT_DIR = Path(__file__).resolve().parent.parent
ORIG_DB_PATH = ROOT_DIR / "data" / "terraflood.db"

is_serverless = bool(os.environ.get("VERCEL") or os.environ.get("AWS_LAMBDA_FUNCTION_NAME"))
if is_serverless:
    DB_PATH = Path("/tmp") / "terraflood.db"
    if not DB_PATH.exists() and ORIG_DB_PATH.exists():
        try:
            shutil.copy2(ORIG_DB_PATH, DB_PATH)
        except Exception:
            pass
else:
    DB_PATH = ORIG_DB_PATH

DEFAULT_HANDOVER_ITEMS = [
    ("topo_dem", "High-Resolution DEM & Contour Survey", "Verify terrain elevation grid (~4.7m z15 Terrarium + Copernicus GLO-90 cross-check) and 0.5m/1.0m contour accuracy."),
    ("waterbody_mapping", "Waterbody & Rajakaluve Proximity Mapping", "Confirm all adjacent lakes, ponds, tanks, and primary/secondary stormwater drains within 2.5 km."),
    ("buffer_compliance", "Statutory Lake & Drain Buffer Compliance", "Audit site boundary against BDA RMP 2015 (30m lake) and NGT (75m lake / 15-50m drain) setback norms."),
    ("plinth_certification", "Minimum Plinth & Finished Floor Level (FFL)", "Certify finished floor level >= Nearest Waterbody FTL + 100-Yr Flood Surge + 0.60m safety freeboard."),
    ("stormwater_design", "Site Stormwater Drainage & Recharge Pits", "Size internal perimeter storm drains, silt traps, and rainwater harvesting recharge wells for peak intensity."),
    ("live_monitoring", "Live Flood & Rainfall Telemetry Activation", "Verify automated Open-Meteo rainfall + GloFAS river discharge feed and alert escalation thresholds."),
]


def _connect() -> sqlite3.Connection:
    global DB_PATH
    try:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    except Exception:
        DB_PATH = Path("/tmp") / "terraflood.db"
        try:
            DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        except Exception:
            pass
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn


def default_parcel_polygon(lat: float, lon: float, radius_m: float = 90.0) -> dict[str, Any]:
    """Generate a clean default ~1.8-hectare survey boundary box around the site center (editable by user)."""
    dlat = radius_m / 110574.0
    dlon = radius_m / (111320.0 * math.cos(math.radians(lat)))
    coords = [
        [round(lon - dlon, 7), round(lat - dlat * 0.85, 7)],
        [round(lon + dlon, 7), round(lat - dlat * 0.85, 7)],
        [round(lon + dlon, 7), round(lat + dlat * 0.85, 7)],
        [round(lon - dlon, 7), round(lat + dlat * 0.85, 7)],
        [round(lon - dlon, 7), round(lat - dlat * 0.85, 7)],
    ]
    return {"type": "Polygon", "coordinates": [coords]}


def init_db() -> None:
    with _connect() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS site_parcels (
                site_id TEXT PRIMARY KEY,
                geometry_json TEXT NOT NULL,
                is_custom INTEGER NOT NULL DEFAULT 0,
                label TEXT NOT NULL DEFAULT 'Estimated Plot Footprint',
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS alert_configs (
                site_id TEXT PRIMARY KEY,
                watch_rain_24h_mm REAL NOT NULL DEFAULT 35.0,
                warning_rain_24h_mm REAL NOT NULL DEFAULT 65.0,
                critical_rain_24h_mm REAL NOT NULL DEFAULT 115.0,
                min_safe_freeboard_m REAL NOT NULL DEFAULT 1.5,
                lake_buffer_m REAL NOT NULL DEFAULT 75.0,
                drain_buffer_m REAL NOT NULL DEFAULT 25.0,
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS inspection_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                site_id TEXT NOT NULL,
                inspector TEXT NOT NULL,
                status TEXT NOT NULL,
                observed_water_level_m REAL,
                notes TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS handover_checklist (
                site_id TEXT NOT NULL,
                item_key TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT NOT NULL,
                completed INTEGER NOT NULL DEFAULT 0,
                reviewer_note TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                PRIMARY KEY (site_id, item_key)
            );
            """
        )

        for site in CLIENT_SITES:
            sid = site["id"]
            existing_parcel = conn.execute(
                "SELECT site_id FROM site_parcels WHERE site_id = ?", (sid,)
            ).fetchone()
            if not existing_parcel:
                geom = default_parcel_polygon(site["lat"], site["lon"], site.get("default_parcel_radius_m", 90))
                conn.execute(
                    "INSERT INTO site_parcels (site_id, geometry_json, is_custom, label) VALUES (?, ?, 0, ?)",
                    (sid, json.dumps(geom), "Default Survey Envelope (Editable)"),
                )

            existing_cfg = conn.execute(
                "SELECT site_id FROM alert_configs WHERE site_id = ?", (sid,)
            ).fetchone()
            if not existing_cfg:
                conn.execute("INSERT INTO alert_configs (site_id) VALUES (?)", (sid,))

            for key, title, desc in DEFAULT_HANDOVER_ITEMS:
                existing_item = conn.execute(
                    "SELECT item_key FROM handover_checklist WHERE site_id = ? AND item_key = ?",
                    (sid, key),
                ).fetchone()
                if not existing_item:
                    # Mark initial automated data items ready for verification
                    completed = 1 if key in ("topo_dem", "waterbody_mapping", "live_monitoring") else 0
                    note = "Automated baseline computed and active." if completed else "Pending site engineer physical sign-off."
                    conn.execute(
                        """
                        INSERT INTO handover_checklist (site_id, item_key, title, description, completed, reviewer_note)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (sid, key, title, desc, completed, note),
                    )
        conn.commit()


def get_parcel(site_id: str) -> dict[str, Any]:
    with _connect() as conn:
        row = conn.execute("SELECT * FROM site_parcels WHERE site_id = ?", (site_id,)).fetchone()
        if not row:
            raise KeyError(f"Unknown site_id: {site_id}")
        return {
            "site_id": row["site_id"],
            "geometry": json.loads(row["geometry_json"]),
            "is_custom": bool(row["is_custom"]),
            "label": row["label"],
            "updated_at": row["updated_at"],
        }


def save_parcel(site_id: str, geometry: dict[str, Any], is_custom: bool = True, label: str = "Client Survey Boundary") -> dict[str, Any]:
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO site_parcels (site_id, geometry_json, is_custom, label, updated_at)
            VALUES (?, ?, ?, ?, datetime('now'))
            ON CONFLICT(site_id) DO UPDATE SET
                geometry_json = excluded.geometry_json,
                is_custom = excluded.is_custom,
                label = excluded.label,
                updated_at = datetime('now')
            """,
            (site_id, json.dumps(geometry), int(is_custom), label),
        )
        conn.commit()
    return get_parcel(site_id)


def get_alert_config(site_id: str) -> dict[str, Any]:
    with _connect() as conn:
        row = conn.execute("SELECT * FROM alert_configs WHERE site_id = ?", (site_id,)).fetchone()
        if not row:
            raise KeyError(f"Unknown site_id: {site_id}")
        return dict(row)


def update_alert_config(site_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    current = get_alert_config(site_id)
    fields = (
        "watch_rain_24h_mm",
        "warning_rain_24h_mm",
        "critical_rain_24h_mm",
        "min_safe_freeboard_m",
        "lake_buffer_m",
        "drain_buffer_m",
    )
    vals = {f: float(payload.get(f, current[f])) for f in fields}
    with _connect() as conn:
        conn.execute(
            """
            UPDATE alert_configs SET
                watch_rain_24h_mm = ?,
                warning_rain_24h_mm = ?,
                critical_rain_24h_mm = ?,
                min_safe_freeboard_m = ?,
                lake_buffer_m = ?,
                drain_buffer_m = ?,
                updated_at = datetime('now')
            WHERE site_id = ?
            """,
            (
                vals["watch_rain_24h_mm"],
                vals["warning_rain_24h_mm"],
                vals["critical_rain_24h_mm"],
                vals["min_safe_freeboard_m"],
                vals["lake_buffer_m"],
                vals["drain_buffer_m"],
                site_id,
            ),
        )
        conn.commit()
    return get_alert_config(site_id)


def list_inspections(site_id: str | None = None) -> list[dict[str, Any]]:
    with _connect() as conn:
        if site_id:
            rows = conn.execute(
                "SELECT * FROM inspection_logs WHERE site_id = ? ORDER BY id DESC LIMIT 50",
                (site_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM inspection_logs ORDER BY id DESC LIMIT 100"
            ).fetchall()
        return [dict(r) for r in rows]


def add_inspection(
    site_id: str,
    inspector: str,
    status: str,
    notes: str,
    observed_water_level_m: float | None = None,
) -> dict[str, Any]:
    with _connect() as conn:
        cur = conn.execute(
            """
            INSERT INTO inspection_logs (site_id, inspector, status, observed_water_level_m, notes)
            VALUES (?, ?, ?, ?, ?)
            """,
            (site_id, inspector.strip() or "Site Engineer", status, observed_water_level_m, notes.strip()),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM inspection_logs WHERE id = ?", (cur.lastrowid,)).fetchone()
        return dict(row)


def get_checklist(site_id: str) -> list[dict[str, Any]]:
    with _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM handover_checklist WHERE site_id = ? ORDER BY rowid ASC",
            (site_id,),
        ).fetchall()
        return [
            {
                **dict(r),
                "completed": bool(r["completed"]),
            }
            for r in rows
        ]


def update_checklist_item(
    site_id: str, item_key: str, completed: bool, reviewer_note: str | None = None
) -> list[dict[str, Any]]:
    with _connect() as conn:
        if reviewer_note is None:
            conn.execute(
                """
                UPDATE handover_checklist
                SET completed = ?, updated_at = datetime('now')
                WHERE site_id = ? AND item_key = ?
                """,
                (int(completed), site_id, item_key),
            )
        else:
            conn.execute(
                """
                UPDATE handover_checklist
                SET completed = ?, reviewer_note = ?, updated_at = datetime('now')
                WHERE site_id = ? AND item_key = ?
                """,
                (int(completed), reviewer_note, site_id, item_key),
            )
        conn.commit()
    return get_checklist(site_id)
