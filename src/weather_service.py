"""Live rainfall, soil moisture, and GloFAS river discharge flood-risk tracking service."""

from __future__ import annotations

import json
import os
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import requests

from src.db import get_alert_config
from src.hydro_engine import analyze_waterbody_proximity, load_site_terrain
from src.sites_config import CLIENT_SITES

ROOT_DIR = Path(__file__).resolve().parent.parent
ORIG_WEATHER_DIR = ROOT_DIR / "data" / "weather"

is_serverless = bool(os.environ.get("VERCEL") or os.environ.get("AWS_LAMBDA_FUNCTION_NAME"))
if is_serverless:
    WEATHER_DIR = Path("/tmp") / "weather"
    try:
        WEATHER_DIR.mkdir(parents=True, exist_ok=True)
    except Exception:
        pass
    if ORIG_WEATHER_DIR.exists():
        for _f in ORIG_WEATHER_DIR.glob("*.json"):
            _target = WEATHER_DIR / _f.name
            if not _target.exists():
                try:
                    shutil.copy2(_f, _target)
                except Exception:
                    pass
else:
    WEATHER_DIR = ORIG_WEATHER_DIR
    try:
        WEATHER_DIR.mkdir(parents=True, exist_ok=True)
    except Exception:
        WEATHER_DIR = Path("/tmp") / "weather"
        try:
            WEATHER_DIR.mkdir(parents=True, exist_ok=True)
        except Exception:
            pass
CACHE_TTL_SEC = 1800  # 30-minute live cache
_BG_REFRESH_LOCK = threading.Lock()
_BG_REFRESHING: set[str] = set()

WMO_WEATHER_LABELS = {
    0: "Clear Sky",
    1: "Mainly Clear",
    2: "Partly Cloudy",
    3: "Overcast",
    45: "Fog",
    48: "Depositing Rime Fog",
    51: "Light Drizzle",
    53: "Moderate Drizzle",
    55: "Dense Drizzle",
    61: "Slight Rain",
    63: "Moderate Rain",
    65: "Heavy Rain",
    80: "Slight Rain Showers",
    81: "Moderate Rain Showers",
    82: "Violent Rain Showers",
    95: "Thunderstorm",
    96: "Thunderstorm w/ Hail",
    99: "Severe Thunderstorm",
}


def _fetch_live_open_meteo(lat: float, lon: float, site_id: str) -> dict[str, Any]:
    fc_url = (
        f"https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}"
        "&current=temperature_2m,relative_humidity_2m,precipitation,rain,weather_code,wind_speed_10m"
        "&hourly=precipitation,rain,precipitation_probability,soil_moisture_0_to_7cm,soil_moisture_7_to_28cm"
        "&daily=precipitation_sum,rain_sum,precipitation_hours,precipitation_probability_max"
        "&past_days=3&forecast_days=7&timezone=Asia/Kolkata"
    )
    fl_url = (
        f"https://flood-api.open-meteo.com/v1/flood?latitude={lat}&longitude={lon}"
        "&daily=river_discharge,river_discharge_mean,river_discharge_max"
        "&past_days=7&forecast_days=14"
    )
    fc = requests.get(fc_url, timeout=15).json()
    fl = requests.get(fl_url, timeout=15).json()
    elev_r = requests.get(f"https://api.open-meteo.com/v1/elevation?latitude={lat}&longitude={lon}", timeout=10)
    cop_elev = elev_r.json()["elevation"][0] if elev_r.ok else None

    payload = {
        "site_id": site_id,
        "fetched_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "copernicus_elev_m": cop_elev,
        "forecast": fc,
        "flood": fl,
    }
    try:
        (WEATHER_DIR / f"{site_id}_weather.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    except Exception:
        pass
    return payload


def _background_refresh(site_id: str, lat: float, lon: float) -> None:
    with _BG_REFRESH_LOCK:
        if site_id in _BG_REFRESHING:
            return
        _BG_REFRESHING.add(site_id)

    def _run() -> None:
        try:
            _fetch_live_open_meteo(lat, lon, site_id)
        except Exception:
            pass
        finally:
            with _BG_REFRESH_LOCK:
                _BG_REFRESHING.discard(site_id)

    threading.Thread(target=_run, daemon=True).start()


def get_weather_snapshot(site_id: str, force_refresh: bool = False) -> tuple[dict[str, Any], str]:
    path = WEATHER_DIR / f"{site_id}_weather.json"
    site = next(s for s in CLIENT_SITES if s["id"] == site_id)

    is_stale = True
    cached: dict[str, Any] | None = None
    if path.exists():
        age = time.time() - path.stat().st_mtime
        cached = json.loads(path.read_text(encoding="utf-8"))
        if age < CACHE_TTL_SEC:
            is_stale = False

    if force_refresh or cached is None:
        try:
            fresh = _fetch_live_open_meteo(site["lat"], site["lon"], site_id)
            return fresh, "live"
        except Exception:
            if cached is not None:
                return cached, "cached_fallback"
            raise

    if is_stale:
        # Return fast baseline immediately and refresh asynchronously in the background
        _background_refresh(site_id, site["lat"], site["lon"])
        return cached, "cached_refreshing"

    return cached, "cached_fresh"


def refresh_sites_parallel(site_ids: list[str] | None = None) -> dict[str, str]:
    targets = [s for s in CLIENT_SITES if site_ids is None or s["id"] in site_ids]

    def _job(s: dict[str, Any]) -> tuple[str, str]:
        try:
            _fetch_live_open_meteo(s["lat"], s["lon"], s["id"])
            return s["id"], "live"
        except Exception:
            return s["id"], "cached_fallback"

    with ThreadPoolExecutor(max_workers=min(6, max(1, len(targets)))) as pool:
        return dict(pool.map(_job, targets))


def compute_site_telemetry_and_risk(
    site_id: str, parcel_geometry: dict[str, Any] | None = None, force_refresh: bool = False
) -> dict[str, Any]:
    """Combine live rainfall, antecedent soil saturation, GloFAS river discharge, and topographic HAND/proximity
    to score real-time flood risk and trigger advisory/warning alerts.
    """
    snap, source_mode = get_weather_snapshot(site_id, force_refresh=force_refresh)
    terrain = load_site_terrain(site_id)
    prox = analyze_waterbody_proximity(site_id, parcel_geometry)
    cfg = get_alert_config(site_id)

    fc = snap.get("forecast", {})
    curr = fc.get("current", {})
    daily = fc.get("daily", {})
    hourly = fc.get("hourly", {})
    fl_daily = snap.get("flood", {}).get("daily", {})

    # Extract 3 past days + today + 6 forecast days
    d_times = daily.get("time", [])
    d_precip = [float(x or 0.0) for x in daily.get("precipitation_sum", [])]
    d_prob = [int(x or 0) for x in daily.get("precipitation_probability_max", [])]

    # With past_days=3, index 0..2 are past 3 days, index 3 is today, index 4..9 are forecast
    past_72h_rain = round(sum(d_precip[:3]), 1) if len(d_precip) >= 3 else 0.0
    today_rain = round(d_precip[3], 1) if len(d_precip) > 3 else 0.0
    next_24h_rain = round(d_precip[4], 1) if len(d_precip) > 4 else today_rain
    next_72h_rain = round(sum(d_precip[3:6]), 1) if len(d_precip) >= 6 else round(sum(d_precip[3:]), 1)
    peak_daily_forecast = round(max(d_precip[3:], default=0.0), 1)

    # Hourly metrics & soil moisture
    h_times = hourly.get("time", [])
    h_precip = [float(x or 0.0) for x in hourly.get("precipitation", [])]
    h_sm_top = [float(x or 0.0) for x in hourly.get("soil_moisture_0_to_7cm", [])]
    h_sm_deep = [float(x or 0.0) for x in hourly.get("soil_moisture_7_to_28cm", [])]

    # Approximate current hour index around index 72 (3 past days * 24h)
    cur_idx = min(len(h_sm_top) - 1, 72 + 12) if h_sm_top else 0
    soil_top = round(h_sm_top[cur_idx], 3) if h_sm_top else 0.25
    soil_deep = round(h_sm_deep[cur_idx], 3) if h_sm_deep else 0.25
    max_hourly_intensity = round(max(h_precip[72:144], default=0.0), 1) if len(h_precip) > 72 else round(max(h_precip, default=0.0), 1)

    # GloFAS river discharge
    dis_series = [float(x or 0.0) for x in fl_daily.get("river_discharge", [])]
    dis_mean = [float(x or 0.0) for x in fl_daily.get("river_discharge_mean", [])]
    dis_times = fl_daily.get("time", [])
    cur_dis = round(dis_series[7], 3) if len(dis_series) > 7 else (round(dis_series[0], 3) if dis_series else 0.0)
    peak_dis = round(max(dis_series[7:], default=cur_dis), 3) if len(dis_series) > 7 else cur_dis
    avg_dis = round(sum(dis_mean) / len(dis_mean), 3) if dis_mean else 0.1
    discharge_ratio = round(peak_dis / max(0.05, avg_dis), 2)

    # Composite Flood Risk Score (0 - 100): Topographic Hazard (up to 45) + Hydro-Met Stress (up to 55)
    site_hand = terrain["site_hand_m"]
    nearest_dist = prox["buffer_compliance"]["nearest_any_water_parcel_dist_m"]
    # Static topographic vulnerability (0..45)
    hand_vuln = max(0.0, min(28.0, (4.5 - site_hand) / 4.5 * 28.0))
    prox_vuln = max(0.0, min(17.0, (180.0 - min(180.0, nearest_dist)) / 180.0 * 17.0))
    topo_score = hand_vuln + prox_vuln

    # Dynamic hydro-meteorological stress (0..55)
    rain_24h_ref = max(today_rain, next_24h_rain)
    rain_score = min(28.0, (rain_24h_ref / max(20.0, cfg["warning_rain_24h_mm"])) * 22.0 + (past_72h_rain / 120.0) * 6.0)
    soil_score = max(0.0, min(12.0, (soil_top - 0.18) / 0.25 * 12.0))
    dis_score = max(0.0, min(15.0, (discharge_ratio - 1.0) * 5.0))
    hydro_score = rain_score + soil_score + dis_score

    risk_score = int(round(max(4.0, min(99.0, topo_score + hydro_score))))

    # Alert Level determination (combines configurable thresholds + HAND freeboard)
    if rain_24h_ref >= cfg["critical_rain_24h_mm"] or (site_hand < 1.0 and rain_24h_ref >= cfg["warning_rain_24h_mm"]) or risk_score >= 78:
        alert_level = "CRITICAL"
    elif rain_24h_ref >= cfg["warning_rain_24h_mm"] or (site_hand < cfg["min_safe_freeboard_m"] and rain_24h_ref >= cfg["watch_rain_24h_mm"]) or risk_score >= 55:
        alert_level = "WARNING"
    elif rain_24h_ref >= cfg["watch_rain_24h_mm"] or site_hand < cfg["min_safe_freeboard_m"] or risk_score >= 32:
        alert_level = "WATCH"
    else:
        alert_level = "NORMAL"

    wmo_code = int(curr.get("weather_code", 0) or 0)

    return {
        "site_id": site_id,
        "source_mode": source_mode,
        "fetched_at_utc": snap.get("fetched_at_utc"),
        "copernicus_elev_m": snap.get("copernicus_elev_m"),
        "current": {
            "time": curr.get("time"),
            "temperature_c": curr.get("temperature_2m"),
            "humidity_pct": curr.get("relative_humidity_2m"),
            "precipitation_mm": curr.get("precipitation", 0.0),
            "rain_mm": curr.get("rain", 0.0),
            "wind_kmh": curr.get("wind_speed_10m"),
            "weather_code": wmo_code,
            "weather_label": WMO_WEATHER_LABELS.get(wmo_code, "Variable"),
        },
        "hydro_metrics": {
            "past_72h_rain_mm": past_72h_rain,
            "today_rain_mm": today_rain,
            "next_24h_rain_mm": next_24h_rain,
            "next_72h_rain_mm": next_72h_rain,
            "peak_daily_forecast_mm": peak_daily_forecast,
            "max_hourly_intensity_mm": max_hourly_intensity,
            "soil_moisture_0_7cm": soil_top,
            "soil_moisture_7_28cm": soil_deep,
            "river_discharge_m3s": cur_dis,
            "peak_forecast_discharge_m3s": peak_dis,
            "discharge_ratio": discharge_ratio,
        },
        "risk": {
            "score": risk_score,
            "topo_component": round(topo_score, 1),
            "weather_component": round(hydro_score, 1),
            "alert_level": alert_level,
            "thresholds": cfg,
        },
        "daily_series": [
            {
                "date": d_times[i],
                "precip_mm": round(d_precip[i], 1),
                "prob_pct": d_prob[i] if i < len(d_prob) else 0,
            }
            for i in range(len(d_times))
        ],
        "hourly_next_48h": [
            {
                "time": h_times[i],
                "precip_mm": round(h_precip[i], 2),
                "soil_moisture": round(h_sm_top[i], 3) if i < len(h_sm_top) else None,
            }
            for i in range(max(0, 72), min(len(h_times), 72 + 48))
        ],
        "discharge_series": [
            {
                "date": dis_times[i],
                "discharge_m3s": round(dis_series[i], 3) if i < len(dis_series) else 0.0,
            }
            for i in range(len(dis_times))
        ],
    }
