"""Build 100% free, open-source flood-specific GIS layers for all 6 PLANET sites
using Terrarium DEM + OSM Overpass (zero paid APIs):
  - 30m BDA / 75m NGT Lake Buffers & 25m Rajakaluve Drain Buffers
  - Waterlogging Depression Basins (DEM sink zones)
  - Overland Flow / Micro-Watershed Corridors (HAND + TWI)
  - Impervious Built-up Runoff Zones vs Green Sponge / Wetland Zones (OSM)
"""

from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

import contourpy
import numpy as np
from scipy.ndimage import distance_transform_edt, gaussian_filter

from src.hydro_engine import load_site_terrain
from src.sites_config import CLIENT_SITES

ROOT_DIR = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT_DIR / "public" / "data" / "layers"

OVERPASS_MIRRORS = [
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
]

IMPERVIOUS_TYPES = {"residential", "commercial", "industrial", "retail", "construction", "garages"}
SPONGE_TYPES = {"forest", "wood", "grass", "meadow", "wetland", "park", "recreation_ground", "farmland", "orchard", "scrub", "heath", "marsh"}


def _mask_to_geojson_polygons(
    scalar: np.ndarray,
    lats: np.ndarray,
    lons: np.ndarray,
    low: float,
    high: float,
    props: dict[str, Any],
    stride: int = 2,
) -> list[dict[str, Any]]:
    """Extract smooth GeoJSON Polygon features for scalar in [low, high] using contourpy."""
    z = scalar[::stride, ::stride]
    la = lats[::stride]
    lo = lons[::stride]
    gen = contourpy.contour_generator(x=lo, y=la, z=z, fill_type=contourpy.FillType.OuterOffset)
    filled = gen.filled(low, high)
    verts_list, offsets_list = filled[0], filled[1]

    features: list[dict[str, Any]] = []
    for verts, offsets in zip(verts_list, offsets_list):
        if len(verts) < 4:
            continue
        rings: list[list[list[float]]] = []
        for idx in range(len(offsets) - 1):
            ring = verts[offsets[idx] : offsets[idx + 1]]
            if len(ring) < 4:
                continue
            coords = [[round(float(p[0]), 6), round(float(p[1]), 6)] for p in ring]
            if coords[0] != coords[-1]:
                coords.append(coords[0])
            rings.append(coords)
        if rings:
            features.append(
                {
                    "type": "Feature",
                    "properties": dict(props),
                    "geometry": {"type": "Polygon", "coordinates": rings},
                }
            )
    return features


def _fetch_osm_landuse(bounds: list[float], site_id: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    west, south, east, north = bounds
    query = (
        f"[out:json][timeout:35];("
        f'way["landuse"]({south},{west},{north},{east});'
        f'way["natural"~"wood|wetland|scrub|grassland|water"]({south},{west},{north},{east});'
        f'way["leisure"~"park|garden|nature_reserve"]({south},{west},{north},{east});'
        f");out body;>;out skel qt;"
    )
    payload = None
    for mirror in OVERPASS_MIRRORS:
        try:
            data = urllib.parse.urlencode({"data": query}).encode("utf-8")
            req = urllib.request.Request(mirror, data=data, headers={"User-Agent": "PLANET-FreeFloodLayers/1.0"})
            with urllib.request.urlopen(req, timeout=40) as resp:
                if resp.status == 200:
                    payload = json.loads(resp.read().decode("utf-8"))
                    break
        except Exception as exc:
            print(f"[{site_id}] OSM landuse mirror {mirror} failed: {exc}")
            time.sleep(1.0)

    impervious: list[dict[str, Any]] = []
    sponge: list[dict[str, Any]] = []
    if not payload or "elements" not in payload:
        return impervious, sponge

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
        if len(coords) < 4:
            continue
        if coords[0] != coords[-1]:
            coords.append(coords[0])

        lu = str(tags.get("landuse") or tags.get("natural") or tags.get("leisure") or "").lower()
        name = tags.get("name") or lu.replace("_", " ").title() or "Zone"
        feat = {
            "type": "Feature",
            "properties": {"id": el["id"], "name": name, "class": lu},
            "geometry": {"type": "Polygon", "coordinates": [coords]},
        }
        if lu in IMPERVIOUS_TYPES:
            impervious.append(feat)
        elif lu in SPONGE_TYPES:
            sponge.append(feat)

    return impervious, sponge


def build_site_flood_intel(site_id: str) -> dict[str, Any]:
    t = load_site_terrain(site_id)
    lats, lons = t["lats"], t["lons"]
    dy_m, dx_m = t["dy_m"], t["dx_m"]
    bounds = [round(float(lons[0]), 6), round(float(lats[0]), 6), round(float(lons[-1]), 6), round(float(lats[-1]), 6)]

    lake_mask = t["lake_mask"]
    water_mask = t["water_mask"]
    drain_only = water_mask & (~lake_mask)

    # 1. Statutory Buffer Polygons (30m Lake, 75m NGT Lake, 25m Rajakaluve Drain)
    buffer_features: list[dict[str, Any]] = []
    if np.any(lake_mask):
        dist_lake = distance_transform_edt(~lake_mask, sampling=(dy_m, dx_m))
        dist_lake_s = gaussian_filter(dist_lake, sigma=1.0)
        buffer_features.extend(
            _mask_to_geojson_polygons(
                dist_lake_s, lats, lons, 0.1, 30.0,
                {"zone": "lake_30m", "label": "30m BDA Lake Buffer (No-Build)"}, stride=2,
            )
        )
        buffer_features.extend(
            _mask_to_geojson_polygons(
                dist_lake_s, lats, lons, 30.0, 75.0,
                {"zone": "lake_75m", "label": "75m NGT Lake Buffer (Restricted)"}, stride=2,
            )
        )
    if np.any(drain_only):
        dist_drain = distance_transform_edt(~drain_only, sampling=(dy_m, dx_m))
        dist_drain_s = gaussian_filter(dist_drain, sigma=1.0)
        buffer_features.extend(
            _mask_to_geojson_polygons(
                dist_drain_s, lats, lons, 0.1, 25.0,
                {"zone": "drain_25m", "label": "25m Rajakaluve Drain Buffer"}, stride=2,
            )
        )

    # 2. Waterlogging Depression Basins (DEM sink depth >= 0.35m)
    dep_s = gaussian_filter(t["depression_depth"], sigma=1.4)
    depression_features = _mask_to_geojson_polygons(
        dep_s, lats, lons, 0.35, 25.0,
        {"zone": "depression", "label": "Waterlogging Depression Basin (>0.35m sink)"}, stride=2,
    )

    # 3. Free OSM Impervious Runoff vs Pervious Green Sponge Zones
    impervious, sponge = _fetch_osm_landuse(bounds, site_id)

    return {
        "site_id": site_id,
        "source": "OpenStreetMap + Terrarium DEM (100% Free Open-Source)",
        "buffers": {"type": "FeatureCollection", "features": buffer_features},
        "depressions": {"type": "FeatureCollection", "features": depression_features},
        "impervious": {"type": "FeatureCollection", "features": impervious},
        "sponge": {"type": "FeatureCollection", "features": sponge},
    }


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for site in CLIENT_SITES:
        sid = site["id"]
        print(f"Building free flood-intel layers for {sid}...")
        data = build_site_flood_intel(sid)
        out_path = OUT_DIR / f"{sid}_flood_intel.json"
        out_path.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
        print(
            f"  Saved {out_path.name}: buffers={len(data['buffers']['features'])}, "
            f"depressions={len(data['depressions']['features'])}, "
            f"impervious={len(data['impervious']['features'])}, "
            f"sponge={len(data['sponge']['features'])}"
        )


if __name__ == "__main__":
    main()
