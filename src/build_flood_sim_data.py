"""Build compact 128x128 hydrological flood simulation grids and real OSM 3D urban layers
for all 6 PLANET client sites. Outputs to public/data/sim/ and public/data/layers/.
"""

from __future__ import annotations

import json
import math
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

import numpy as np
from scipy.ndimage import gaussian_filter

from src.hydro_engine import interpolate_grid, load_site_terrain
from src.sites_config import CLIENT_SITES

ROOT_DIR = Path(__file__).resolve().parent.parent
SIM_OUT_DIR = ROOT_DIR / "public" / "data" / "sim"
URBAN_OUT_DIR = ROOT_DIR / "public" / "data" / "layers"

GRID_SIZE = 128
OVERPASS_MIRRORS = [
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
]


def _resample_north_up(arr: np.ndarray, size: int = GRID_SIZE) -> np.ndarray:
    """Resample (ny, nx) array (where row 0 is South) to (size, size) where row 0 is North."""
    ny, nx = arr.shape
    yi = np.linspace(ny - 1, 0, size)
    xi = np.linspace(0, nx - 1, size)
    y0 = np.clip(np.floor(yi).astype(int), 0, ny - 2)
    x0 = np.clip(np.floor(xi).astype(int), 0, nx - 2)
    fy = (yi - y0)[:, None]
    fx = (xi - x0)[None, :]
    out = (
        arr[y0[:, None], x0[None, :]] * (1.0 - fy) * (1.0 - fx)
        + arr[y0[:, None], x0[None, :] + 1] * (1.0 - fy) * fx
        + arr[y0[:, None] + 1, x0[None, :]] * fy * (1.0 - fx)
        + arr[y0[:, None] + 1, x0[None, :] + 1] * fy * fx
    )
    return out.astype(np.float32)


def build_sim_grid(site_id: str) -> dict[str, Any]:
    t = load_site_terrain(site_id)
    site = t["site"]
    lats = t["lats"]
    lons = t["lons"]

    south, north = float(lats[0]), float(lats[-1])
    west, east = float(lons[0]), float(lons[-1])

    elev = _resample_north_up(t["elev"])
    elev_smooth = _resample_north_up(t["elev_smooth"])
    hand = _resample_north_up(t["hand_smooth"])
    slope_pct = _resample_north_up(t["slope_pct"])
    drain_dist = _resample_north_up(t["dist_to_drain_m"])
    depression = _resample_north_up(t["depression_depth"])
    water_mask = _resample_north_up(t["water_mask"].astype(np.float32)) > 0.35

    # Compute downhill flow vectors in canvas coordinates (+x = East, +y = South)
    smoothed_for_flow = gaussian_filter(elev_smooth, sigma=1.8)
    gy_south, gx_east = np.gradient(smoothed_for_flow, 1.0, 1.0)
    # Downhill is opposite of gradient
    vx = -gx_east
    vy = -gy_south

    # Gently steer flow toward nearest drainage channel where slope is very flat
    dist_smooth = gaussian_filter(drain_dist, sigma=1.5)
    dy_d, dx_d = np.gradient(dist_smooth, 1.0, 1.0)
    flat_weight = np.clip(1.0 - slope_pct / 6.0, 0.15, 0.85)
    vx = vx * (1.0 - 0.35 * flat_weight) - dx_d * 0.12 * flat_weight
    vy = vy * (1.0 - 0.35 * flat_weight) - dy_d * 0.12 * flat_weight

    mag = np.hypot(vx, vy)
    safe_mag = np.where(mag > 1e-6, mag, 1.0)
    vx_norm = np.where(mag > 1e-6, vx / safe_mag, 0.0)
    vy_norm = np.where(mag > 1e-6, vy / safe_mag, 0.0)

    # Arrival time index (0.0 = waterbody/channel, 1.0 = highest upland ridge)
    dist_norm = np.clip(drain_dist / max(float(np.percentile(drain_dist, 95)), 50.0), 0.0, 1.0)
    hand_norm = np.clip(hand / max(float(np.percentile(hand, 95)), 2.5), 0.0, 1.0)
    dep_bonus = np.clip(depression / 1.5, 0.0, 0.35)
    arrival = np.clip(0.58 * hand_norm + 0.42 * dist_norm - dep_bonus * 0.25, 0.0, 1.0)
    arrival = np.where(water_mask, 0.0, arrival)

    elev_min = float(np.min(elev))
    elev_max = float(np.max(elev))
    cell_w_m = abs(east - west) * 111320.0 * math.cos(math.radians(site["lat"])) / GRID_SIZE
    cell_h_m = abs(north - south) * 110574.0 / GRID_SIZE

    return {
        "site_id": site_id,
        "site_name": site["name"],
        "center": [site["lon"], site["lat"]],
        "bounds": [round(west, 6), round(south, 6), round(east, 6), round(north, 6)],
        "grid_size": GRID_SIZE,
        "cell_area_m2": round(cell_w_m * cell_h_m, 2),
        "elev_min_m": round(elev_min, 2),
        "elev_max_m": round(elev_max, 2),
        "site_elev_m": t["site_elev_m"],
        "elev": np.round(elev.ravel(), 2).tolist(),
        "hand": np.round(hand.ravel(), 2).tolist(),
        "slope": np.round(np.clip(slope_pct, 0.0, 60.0).ravel(), 1).tolist(),
        "drain_dist": np.round(drain_dist.ravel(), 1).tolist(),
        "depression": np.round(depression.ravel(), 2).tolist(),
        "arrival": np.round(arrival.ravel(), 3).tolist(),
        "vx": np.round(vx_norm.ravel(), 3).tolist(),
        "vy": np.round(vy_norm.ravel(), 3).tolist(),
        "water": [1 if v else 0 for v in water_mask.ravel()],
    }


def _estimate_building_height(tags: dict[str, Any]) -> float:
    raw_h = tags.get("height")
    if raw_h:
        try:
            return max(3.5, min(65.0, float(str(raw_h).replace("m", "").strip())))
        except Exception:
            pass
    raw_lvl = tags.get("building:levels")
    if raw_lvl:
        try:
            return max(3.5, min(65.0, float(raw_lvl) * 3.2))
        except Exception:
            pass
    btype = str(tags.get("building", "yes")).lower()
    if btype in ("apartments", "commercial", "office", "hotel", "industrial"):
        return 14.0
    if btype in ("warehouse", "retail", "school", "hospital"):
        return 9.5
    if btype in ("house", "residential", "villa", "detached"):
        return 6.8
    return 7.5


def fetch_osm_urban(site_id: str, bounds: list[float]) -> dict[str, Any]:
    t = load_site_terrain(site_id)
    elev, hand, lats, lons = t["elev"], t["hand_smooth"], t["lats"], t["lons"]
    west, south, east, north = bounds

    query = (
        f"[out:json][timeout:35];("
        f'way["building"]({south},{west},{north},{east});'
        f'way["highway"~"motorway|trunk|primary|secondary|tertiary|residential|unclassified|service"]({south},{west},{north},{east});'
        f");out body;>;out skel qt;"
    )
    payload = None
    for mirror in OVERPASS_MIRRORS:
        try:
            data = urllib.parse.urlencode({"data": query}).encode("utf-8")
            req = urllib.request.Request(
                mirror,
                data=data,
                headers={"User-Agent": "PLANET-FloodSim/1.0"},
            )
            with urllib.request.urlopen(req, timeout=40) as resp:
                if resp.status == 200:
                    payload = json.loads(resp.read().decode("utf-8"))
                    break
        except Exception as exc:
            print(f"[{site_id}] Overpass mirror {mirror} failed: {exc}")
            time.sleep(1.0)

    buildings_features: list[dict[str, Any]] = []
    roads_features: list[dict[str, Any]] = []

    if payload and "elements" in payload:
        nodes: dict[int, tuple[float, float]] = {}
        for el in payload["elements"]:
            if el.get("type") == "node":
                nodes[el["id"]] = (round(el["lon"], 6), round(el["lat"], 6))

        for el in payload["elements"]:
            if el.get("type") != "way":
                continue
            tags = el.get("tags") or {}
            nds = el.get("nodes") or []
            coords = [list(nodes[nid]) for nid in nds if nid in nodes]
            if len(coords) < 2:
                continue

            if "building" in tags and len(coords) >= 4:
                if coords[0] != coords[-1]:
                    coords.append(coords[0])
                cx = sum(c[0] for c in coords[:-1]) / max(1, len(coords) - 1)
                cy = sum(c[1] for c in coords[:-1]) / max(1, len(coords) - 1)
                g_elev = interpolate_grid(elev, lats, lons, cy, cx)
                g_hand = interpolate_grid(hand, lats, lons, cy, cx)
                h = _estimate_building_height(tags)
                buildings_features.append(
                    {
                        "type": "Feature",
                        "properties": {
                            "id": el["id"],
                            "name": tags.get("name") or tags.get("building") or "Structure",
                            "height": round(h, 1),
                            "ground_elev": round(g_elev, 2),
                            "hand_m": round(g_hand, 2),
                        },
                        "geometry": {"type": "Polygon", "coordinates": [coords]},
                    }
                )
            elif "highway" in tags:
                roads_features.append(
                    {
                        "type": "Feature",
                        "properties": {
                            "id": el["id"],
                            "name": tags.get("name") or tags.get("highway") or "Road",
                            "highway": tags.get("highway"),
                        },
                        "geometry": {"type": "LineString", "coordinates": coords},
                    }
                )

    return {
        "site_id": site_id,
        "buildings": {"type": "FeatureCollection", "features": buildings_features},
        "roads": {"type": "FeatureCollection", "features": roads_features},
    }


def main() -> None:
    SIM_OUT_DIR.mkdir(parents=True, exist_ok=True)
    URBAN_OUT_DIR.mkdir(parents=True, exist_ok=True)

    for site in CLIENT_SITES:
        sid = site["id"]
        print(f"Building flood sim grid for {sid} ({site['name']})...")
        sim_data = build_sim_grid(sid)
        sim_path = SIM_OUT_DIR / f"{sid}_sim.json"
        sim_path.write_text(json.dumps(sim_data, separators=(",", ":")), encoding="utf-8")

        urban_path = URBAN_OUT_DIR / f"{sid}_urban.json"
        urban_data = fetch_osm_urban(sid, sim_data["bounds"])
        urban_path.write_text(json.dumps(urban_data, separators=(",", ":")), encoding="utf-8")
        print(
            f"  Saved {sim_path.name} ({sim_path.stat().st_size // 1024} KB) | "
            f"{urban_path.name}: {len(urban_data['buildings']['features'])} buildings, "
            f"{len(urban_data['roads']['features'])} roads"
        )


if __name__ == "__main__":
    main()
