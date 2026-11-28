"""Hydrological terrain engine: DEM despiking, distance-to-waterbody metrics, HAND flood modeling,
vector contour generation (contourpy), shaded-relief rendering, cross-sections, and parcel analytics.
"""

from __future__ import annotations

import io
import json
import math
import os
from functools import lru_cache
from pathlib import Path
from typing import Any

# Ensure matplotlib uses a writable temp cache directory on serverless runtimes
os.environ.setdefault("MPLCONFIGDIR", "/tmp/matplotlib")

import contourpy
import numpy as np
import matplotlib
matplotlib.use("Agg")
from matplotlib import cm
from matplotlib.colors import LightSource
from matplotlib.path import Path as MplPath
from PIL import Image
from scipy.ndimage import binary_dilation, distance_transform_edt, gaussian_filter, median_filter

from src.sites_config import BUFFER_NORMS, CLIENT_SITES

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
DEM_DIR = DATA_DIR / "dem"
HYDRO_DIR = DATA_DIR / "hydrology"

ORIG_RASTER_CACHE_DIR = DATA_DIR / "rasters"
is_serverless = bool(os.environ.get("VERCEL") or os.environ.get("AWS_LAMBDA_FUNCTION_NAME"))
if is_serverless:
    RASTER_CACHE_DIR = Path("/tmp") / "rasters"
else:
    RASTER_CACHE_DIR = ORIG_RASTER_CACHE_DIR

try:
    RASTER_CACHE_DIR.mkdir(parents=True, exist_ok=True)
except Exception:
    RASTER_CACHE_DIR = Path("/tmp") / "rasters"
    try:
        RASTER_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    except Exception:
        pass

SITE_MAP = {s["id"]: s for s in CLIENT_SITES}


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.asin(math.sqrt(min(1.0, a)))


def compass_bearing(lat1: float, lon1: float, lat2: float, lon2: float) -> tuple[float, str]:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    brng = (math.degrees(math.atan2(y, x)) + 360.0) % 360.0
    dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
    cardinal = dirs[int((brng + 22.5) // 45.0) % 8]
    return round(brng, 1), cardinal


def _point_to_segment_dist_m(
    px: float, py: float, ax: float, ay: float, bx: float, by: float
) -> tuple[float, float, float]:
    dx, dy = bx - ax, by - ay
    denom = dx * dx + dy * dy
    if denom <= 1e-12:
        return math.hypot(px - ax, py - ay), ax, ay
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / denom))
    cx, cy = ax + t * dx, ay + t * dy
    return math.hypot(px - cx, py - cy), cx, cy


def _latlon_to_local_m(lat: float, lon: float, ref_lat: float, ref_lon: float) -> tuple[float, float]:
    my = (lat - ref_lat) * 110574.0
    mx = (lon - ref_lon) * (111320.0 * math.cos(math.radians(ref_lat)))
    return mx, my


def _local_m_to_latlon(mx: float, my: float, ref_lat: float, ref_lon: float) -> tuple[float, float]:
    lat = ref_lat + my / 110574.0
    lon = ref_lon + mx / (111320.0 * math.cos(math.radians(ref_lat)))
    return lat, lon


def _point_in_ring(px: float, py: float, ring_xy: list[tuple[float, float]]) -> bool:
    inside = False
    n = len(ring_xy)
    j = n - 1
    for i in range(n):
        xi, yi = ring_xy[i]
        xj, yj = ring_xy[j]
        if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / ((yj - yi) + 1e-18) + xi):
            inside = not inside
        j = i
    return inside


def _polygon_area_m2(coords_lonlat: list[list[float]], ref_lat: float, ref_lon: float) -> float:
    pts = [_latlon_to_local_m(c[1], c[0], ref_lat, ref_lon) for c in coords_lonlat]
    if len(pts) < 3:
        return 0.0
    area = 0.0
    for i in range(len(pts) - 1):
        area += pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1]
    return abs(area) * 0.5


def _despike_dem(elev: np.ndarray) -> np.ndarray:
    """Repair isolated Terrarium/SRTM tile void spikes without smoothing valid terrain."""
    med_global = float(np.median(elev))
    local_med = median_filter(elev, size=7)
    bad = (
        (elev < med_global - 45.0)
        | (elev > med_global + 65.0)
        | (np.abs(elev - local_med) > 12.0)
    )
    cleaned = elev.copy()
    if np.any(bad):
        cleaned[bad] = local_med[bad]
    return cleaned


@lru_cache(maxsize=6)
def load_site_terrain(site_id: str) -> dict[str, Any]:
    """Load despiked DEM, hydrological features, HAND raster, slope, and distance grids for a site."""
    site = SITE_MAP[site_id]
    npz = np.load(DEM_DIR / f"{site_id}_dem.npz")
    raw_elev = npz["elev"].astype(np.float32)
    lats = npz["lats"].astype(np.float64)
    lons = npz["lons"].astype(np.float64)

    elev = _despike_dem(raw_elev)
    elev_smooth = gaussian_filter(elev, sigma=1.1).astype(np.float32)

    m_per_deg_lat = 110574.0
    m_per_deg_lon = 111320.0 * math.cos(math.radians(site["lat"]))
    dy_m = abs(float(lats[1] - lats[0])) * m_per_deg_lat
    dx_m = abs(float(lons[1] - lons[0])) * m_per_deg_lon

    # Terrain gradient & slope (%)
    gy, gx = np.gradient(elev_smooth, dy_m, dx_m)
    slope_pct = np.hypot(gx, gy) * 100.0
    slope_deg = np.degrees(np.arctan(np.hypot(gx, gy)))

    # Load OSM hydrology GeoJSON
    hydro_path = HYDRO_DIR / f"{site_id}_hydrology.geojson"
    hydro = json.loads(hydro_path.read_text(encoding="utf-8"))

    # Rasterize significant hydrological features (lakes/wetlands/ponds >= 0.20 ha or waterways) onto DEM grid for HAND
    ny, nx = elev.shape
    water_mask = np.zeros((ny, nx), dtype=bool)
    lake_mask = np.zeros((ny, nx), dtype=bool)
    water_datum_grid = elev.copy()
    lon_grid, lat_grid = np.meshgrid(lons, lats)

    def _latlon_to_rc(lat_v: float, lon_v: float) -> tuple[int, int]:
        r = int(np.clip(round(np.interp(lat_v, lats, np.arange(ny))), 0, ny - 1))
        c = int(np.clip(round(np.interp(lon_v, lons, np.arange(nx))), 0, nx - 1))
        return r, c

    def _is_significant_waterbody(feat: dict[str, Any], ring_coords: list[list[float]]) -> bool:
        props = feat.get("properties", {})
        kind = str(props.get("kind", "")).lower()
        name = str(props.get("name", ""))
        area_m2 = _polygon_area_m2(ring_coords, site["lat"], site["lon"])
        if kind in ("lake", "reservoir", "wetland", "river") or not name.startswith("Unnamed"):
            return area_m2 >= 1200.0
        return area_m2 >= 2000.0  # >= 0.20 ha excludes tiny residential pools / ornamental basins

    for feat in hydro.get("features", []):
        geom = feat.get("geometry", {})
        gtype = geom.get("type")
        cat = feat.get("properties", {}).get("category")

        if gtype == "Polygon":
            ring = geom["coordinates"][0]
            if len(ring) < 3 or not _is_significant_waterbody(feat, ring):
                continue
            rlons = [p[0] for p in ring]
            rlats = [p[1] for p in ring]
            c0 = max(0, int(np.searchsorted(lons, min(rlons))) - 1)
            c1 = min(nx, int(np.searchsorted(lons, max(rlons))) + 2)
            r0 = max(0, int(np.searchsorted(lats, min(rlats))) - 1)
            r1 = min(ny, int(np.searchsorted(lats, max(rlats))) + 2)
            if r1 > r0 and c1 > c0:
                sub_pts = np.column_stack(
                    [lon_grid[r0:r1, c0:c1].ravel(), lat_grid[r0:r1, c0:c1].ravel()]
                )
                path = MplPath(np.asarray(ring, dtype=np.float64))
                inside = path.contains_points(sub_pts).reshape((r1 - r0, c1 - c0))
                if np.any(inside):
                    water_mask[r0:r1, c0:c1] |= inside
                    if cat == "waterbody":
                        lake_mask[r0:r1, c0:c1] |= inside
                        wb_surface = float(np.percentile(elev[r0:r1, c0:c1][inside], 20))
                        sub_datum = water_datum_grid[r0:r1, c0:c1]
                        sub_datum[inside] = np.minimum(sub_datum[inside], wb_surface)
        elif gtype == "MultiPolygon":
            for poly in geom["coordinates"]:
                ring = poly[0]
                if len(ring) < 3 or not _is_significant_waterbody(feat, ring):
                    continue
                rlons = [p[0] for p in ring]
                rlats = [p[1] for p in ring]
                c0 = max(0, int(np.searchsorted(lons, min(rlons))) - 1)
                c1 = min(nx, int(np.searchsorted(lons, max(rlons))) + 2)
                r0 = max(0, int(np.searchsorted(lats, min(rlats))) - 1)
                r1 = min(ny, int(np.searchsorted(lats, max(rlats))) + 2)
                if r1 > r0 and c1 > c0:
                    sub_pts = np.column_stack(
                        [lon_grid[r0:r1, c0:c1].ravel(), lat_grid[r0:r1, c0:c1].ravel()]
                    )
                    path = MplPath(np.asarray(ring, dtype=np.float64))
                    inside = path.contains_points(sub_pts).reshape((r1 - r0, c1 - c0))
                    if np.any(inside):
                        water_mask[r0:r1, c0:c1] |= inside
                        if cat == "waterbody":
                            lake_mask[r0:r1, c0:c1] |= inside
                            wb_surface = float(np.percentile(elev[r0:r1, c0:c1][inside], 20))
                            sub_datum = water_datum_grid[r0:r1, c0:c1]
                            sub_datum[inside] = np.minimum(sub_datum[inside], wb_surface)
        elif gtype == "LineString":
            coords = geom["coordinates"]
            for idx in range(len(coords) - 1):
                lon_a, lat_a = coords[idx]
                lon_b, lat_b = coords[idx + 1]
                steps = max(2, int(math.ceil(haversine_m(lat_a, lon_a, lat_b, lon_b) / 4.0)))
                for s in range(steps + 1):
                    t = s / steps
                    la = lat_a + t * (lat_b - lat_a)
                    lo = lon_a + t * (lon_b - lon_a)
                    if lats[0] <= la <= lats[-1] and lons[0] <= lo <= lons[-1]:
                        rr, cc = _latlon_to_rc(la, lo)
                        water_mask[rr, cc] = True

    # Fallback if zero water pixels fell inside grid
    if not np.any(water_mask):
        low_thresh = float(np.percentile(elev, 10))
        water_mask = elev <= low_thresh

    # Dilate waterways slightly by 1 px (~4.6m) for channel connectivity
    drain_mask = binary_dilation(water_mask, iterations=1)
    local_low = median_filter(elev, size=5)
    water_datum_grid = np.where(drain_mask, np.minimum(water_datum_grid, local_low), elev)

    # Downslope-consistent HAND: a pixel drains only to waterbodies/streams at or below its own elevation (+0.3m tolerance)
    dist_px, _ = distance_transform_edt(~drain_mask, sampling=(dy_m, dx_m), return_indices=True)
    w_vals = water_datum_grid[drain_mask]
    w_min, w_max = float(np.min(w_vals)), float(np.max(w_vals))

    # Build 16 elevation strata across observed water elevations
    strata = np.linspace(w_min + 0.5, w_max + 0.5, 16)
    nearest_water_elev = np.full_like(elev, w_min, dtype=np.float32)
    assigned = np.zeros_like(elev, dtype=bool)

    for idx_s, z_cap in enumerate(strata):
        sub_mask = drain_mask & (water_datum_grid <= z_cap)
        if not np.any(sub_mask):
            continue
        _, n_rc = distance_transform_edt(~sub_mask, return_indices=True)
        # Pixels whose elevation is near or below this cap (and not yet assigned to a tighter cap)
        if idx_s == len(strata) - 1:
            band_px = ~assigned
        else:
            band_px = (~assigned) & (elev <= z_cap + 0.3)
        if np.any(band_px):
            nearest_water_elev[band_px] = water_datum_grid[n_rc[0][band_px], n_rc[1][band_px]]
            assigned |= band_px

    # Smooth nearest water datum gently across sub-catchment divides (~28m sigma)
    nearest_water_elev_smooth = gaussian_filter(nearest_water_elev, sigma=5.5).astype(np.float32)

    hand = np.maximum(0.0, elev - nearest_water_elev_smooth).astype(np.float32)
    hand_smooth = np.maximum(0.0, elev_smooth - nearest_water_elev_smooth).astype(np.float32)

    # Local depression sinks (where terrain sits lower than surrounding 180m neighborhood)
    neighborhood_elev = gaussian_filter(elev_smooth, sigma=18.0)
    depression_depth = np.maximum(0.0, neighborhood_elev - elev_smooth).astype(np.float32)

    # Topographic Wetness Proxy: low HAND + low slope + depression tendency
    tan_beta = np.maximum(0.008, np.hypot(gx, gy))
    twi_proxy = np.log1p((dist_px + 20.0) / 10.0) - np.log(tan_beta) + depression_depth * 0.35

    site_elev = interpolate_grid(elev, lats, lons, site["lat"], site["lon"])
    site_hand = interpolate_grid(hand_smooth, lats, lons, site["lat"], site["lon"])
    site_slope_pct = interpolate_grid(slope_pct, lats, lons, site["lat"], site["lon"])

    return {
        "site": site,
        "elev": elev,
        "elev_smooth": elev_smooth,
        "lats": lats,
        "lons": lons,
        "dy_m": dy_m,
        "dx_m": dx_m,
        "slope_pct": slope_pct,
        "slope_deg": slope_deg,
        "water_mask": water_mask,
        "lake_mask": lake_mask,
        "dist_to_drain_m": dist_px.astype(np.float32),
        "nearest_water_elev": nearest_water_elev_smooth,
        "hand": hand,
        "hand_smooth": hand_smooth,
        "depression_depth": depression_depth,
        "twi_proxy": twi_proxy.astype(np.float32),
        "hydro": hydro,
        "site_elev_m": round(site_elev, 2),
        "site_hand_m": round(site_hand, 2),
        "site_slope_pct": round(site_slope_pct, 2),
    }


def interpolate_grid(grid: np.ndarray, lats: np.ndarray, lons: np.ndarray, lat: float, lon: float) -> float:
    ny, nx = grid.shape
    yi = float(np.interp(lat, lats, np.arange(ny)))
    xi = float(np.interp(lon, lons, np.arange(nx)))
    i0 = max(0, min(ny - 2, int(math.floor(yi))))
    j0 = max(0, min(nx - 2, int(math.floor(xi))))
    fy = max(0.0, min(1.0, yi - i0))
    fx = max(0.0, min(1.0, xi - j0))
    return float(
        grid[i0, j0] * (1.0 - fy) * (1.0 - fx)
        + grid[i0, j0 + 1] * (1.0 - fy) * fx
        + grid[i0 + 1, j0] * fy * (1.0 - fx)
        + grid[i0 + 1, j0 + 1] * fy * fx
    )


def analyze_waterbody_proximity(site_id: str, parcel_geometry: dict[str, Any] | None = None) -> dict[str, Any]:
    """Compute exact minimum edge distances, bearings, water-surface elevations, and regulatory compliance
    for every waterbody & waterway near the site.
    """
    t = load_site_terrain(site_id)
    site = t["site"]
    ref_lat, ref_lon = site["lat"], site["lon"]
    elev, lats, lons = t["elev"], t["lats"], t["lons"]

    # Reference points for parcel-edge distance if custom/default parcel provided
    parcel_pts_xy: list[tuple[float, float]] = [(_latlon_to_local_m(ref_lat, ref_lon, ref_lat, ref_lon))]
    if parcel_geometry and parcel_geometry.get("coordinates"):
        ring = parcel_geometry["coordinates"][0]
        # Subsample perimeter every ~10m for accurate edge-to-edge minimum distance
        parcel_pts_xy = []
        for idx in range(len(ring) - 1):
            ax, ay = _latlon_to_local_m(ring[idx][1], ring[idx][0], ref_lat, ref_lon)
            bx, by = _latlon_to_local_m(ring[idx + 1][1], ring[idx + 1][0], ref_lat, ref_lon)
            seg_len = math.hypot(bx - ax, by - ay)
            n_sub = max(1, int(math.ceil(seg_len / 8.0)))
            for s in range(n_sub):
                u = s / n_sub
                parcel_pts_xy.append((ax + u * (bx - ax), ay + u * (by - ay)))

    features_summary: list[dict[str, Any]] = []
    for feat in t["hydro"].get("features", []):
        props = feat["properties"]
        geom = feat["geometry"]
        gtype = geom["type"]

        # Collect polyline segments in local meters
        rings_or_lines: list[list[list[float]]] = []
        if gtype == "Polygon":
            rings_or_lines.append(geom["coordinates"][0])
        elif gtype == "MultiPolygon":
            for poly in geom["coordinates"]:
                rings_or_lines.append(poly[0])
        elif gtype == "LineString":
            rings_or_lines.append(geom["coordinates"])

        best_center_dist = float("inf")
        best_center_pt_xy = (0.0, 0.0)
        best_parcel_dist = float("inf")

        sample_elevs: list[float] = []
        for seq in rings_or_lines:
            if len(seq) < 2:
                continue
            xy_seq = [_latlon_to_local_m(pt[1], pt[0], ref_lat, ref_lon) for pt in seq]
            # Check if site center lies inside polygon
            if gtype in ("Polygon", "MultiPolygon") and _point_in_ring(0.0, 0.0, xy_seq):
                best_center_dist = 0.0
                best_center_pt_xy = (0.0, 0.0)
            for k in range(len(xy_seq) - 1):
                ax, ay = xy_seq[k]
                bx, by = xy_seq[k + 1]
                d_c, cx, cy = _point_to_segment_dist_m(0.0, 0.0, ax, ay, bx, by)
                if d_c < best_center_dist:
                    best_center_dist = d_c
                    best_center_pt_xy = (cx, cy)
                for px, py in parcel_pts_xy:
                    d_p, _, _ = _point_to_segment_dist_m(px, py, ax, ay, bx, by)
                    if d_p < best_parcel_dist:
                        best_parcel_dist = d_p

            # Sample elevation along vertices within DEM bounds
            step = max(1, len(seq) // 25)
            for pt in seq[::step]:
                if lats[0] <= pt[1] <= lats[-1] and lons[0] <= pt[0] <= lons[-1]:
                    sample_elevs.append(interpolate_grid(elev, lats, lons, pt[1], pt[0]))

        if best_center_dist == float("inf"):
            continue

        clat, clon = _local_m_to_latlon(best_center_pt_xy[0], best_center_pt_xy[1], ref_lat, ref_lon)
        bearing_deg, cardinal = compass_bearing(ref_lat, ref_lon, clat, clon)
        water_elev = float(np.percentile(sample_elevs, 20)) if sample_elevs else None
        area_m2 = (
            _polygon_area_m2(rings_or_lines[0], ref_lat, ref_lon)
            if gtype in ("Polygon", "MultiPolygon")
            else 0.0
        )
        elev_diff = (t["site_elev_m"] - water_elev) if water_elev is not None else None
        is_significant = (
            props["category"] == "waterway"
            or area_m2 >= 2000.0
            or (area_m2 >= 1200.0 and (props["kind"] in ("lake", "reservoir", "wetland", "river") or not props["name"].startswith("Unnamed")))
        )

        features_summary.append(
            {
                "osm_id": props["osm_id"],
                "name": props["name"],
                "category": props["category"],
                "kind": props["kind"],
                "is_significant": is_significant,
                "distance_from_center_m": round(best_center_dist, 1),
                "distance_from_parcel_m": round(best_parcel_dist, 1),
                "closest_point": {"lat": round(clat, 7), "lon": round(clon, 7)},
                "bearing_deg": bearing_deg,
                "direction": cardinal,
                "water_surface_elev_m": round(water_elev, 2) if water_elev is not None else None,
                "site_freeboard_m": round(elev_diff, 2) if elev_diff is not None else None,
                "area_ha": round(area_m2 / 10000.0, 2) if area_m2 > 0 else None,
            }
        )

    features_summary.sort(key=lambda x: x["distance_from_center_m"])

    all_lakes = [f for f in features_summary if f["category"] == "waterbody"]
    sig_lakes = [f for f in all_lakes if f["is_significant"]]
    lakes = sig_lakes if sig_lakes else all_lakes
    named_lakes = [f for f in lakes if not f["name"].startswith("Unnamed")]
    major_lakes = [f for f in lakes if (f["area_ha"] or 0) >= 1.0 or not f["name"].startswith("Unnamed")]
    drains = [f for f in features_summary if f["category"] == "waterway"]

    nearest_waterbody = lakes[0] if lakes else None
    nearest_major_lake = major_lakes[0] if major_lakes else nearest_waterbody
    nearest_named_lake = named_lakes[0] if named_lakes else nearest_major_lake
    nearest_drain = drains[0] if drains else None

    # Regulatory Buffer Compliance Evaluation (against significant waterbodies & drains)
    lake_dist_parcel = nearest_waterbody["distance_from_parcel_m"] if nearest_waterbody else 9999.0
    major_lake_dist_parcel = nearest_major_lake["distance_from_parcel_m"] if nearest_major_lake else 9999.0
    drain_dist_parcel = nearest_drain["distance_from_parcel_m"] if nearest_drain else 9999.0

    lake_rmp_ok = major_lake_dist_parcel >= BUFFER_NORMS["lake_rmp_m"]
    lake_ngt_ok = major_lake_dist_parcel >= BUFFER_NORMS["lake_ngt_m"]
    drain_rmp_ok = drain_dist_parcel >= BUFFER_NORMS["drain_secondary_rmp_m"]

    if not lake_rmp_ok or drain_dist_parcel < 15.0:
        compliance_status = "HIGH EXPOSURE · INSIDE PRIMARY BUFFER"
        compliance_tier = "critical"
    elif not lake_ngt_ok or not drain_rmp_ok:
        compliance_status = "CAUTION · WITHIN NGT/SECONDARY BUFFER"
        compliance_tier = "warning"
    else:
        compliance_status = "COMPLIANT · OUTSIDE STATUTORY BUFFERS"
        compliance_tier = "safe"

    return {
        "nearest_waterbody": nearest_waterbody,
        "nearest_major_lake": nearest_major_lake,
        "nearest_named_lake": nearest_named_lake,
        "nearest_drain": nearest_drain,
        "top_waterbodies": lakes[:10],
        "top_drains": drains[:8],
        "counts": {
            "waterbodies_within_2_5km": len(lakes),
            "all_water_features_2_5km": len(all_lakes),
            "waterways_within_2_5km": len(drains),
            "within_500m": sum(1 for f in (lakes + drains) if f["distance_from_center_m"] <= 500.0),
            "within_250m": sum(1 for f in (lakes + drains) if f["distance_from_center_m"] <= 250.0),
        },
        "buffer_compliance": {
            "status": compliance_status,
            "tier": compliance_tier,
            "nearest_lake_parcel_dist_m": round(major_lake_dist_parcel, 1),
            "nearest_any_water_parcel_dist_m": round(lake_dist_parcel, 1),
            "nearest_drain_parcel_dist_m": round(drain_dist_parcel, 1),
            "lake_rmp_30m_ok": lake_rmp_ok,
            "lake_ngt_75m_ok": lake_ngt_ok,
            "drain_rmp_25m_ok": drain_rmp_ok,
        },
    }


def generate_elevation_contours(
    site_id: str, interval_m: float = 1.0, radius_m: float = 1350.0
) -> dict[str, Any]:
    """Generate clean GeoJSON topographic elevation contour lines around the site using ContourPy."""
    t = load_site_terrain(site_id)
    site = t["site"]
    lats, lons = t["lats"], t["lons"]
    elev = t["elev_smooth"]

    # Crop to requested radius around site for crisp performance
    dlat = radius_m / 110574.0
    dlon = radius_m / (111320.0 * math.cos(math.radians(site["lat"])))
    rmask = (lats >= site["lat"] - dlat) & (lats <= site["lat"] + dlat)
    cmask = (lons >= site["lon"] - dlon) & (lons <= site["lon"] + dlon)
    sub_lats = lats[rmask]
    sub_lons = lons[cmask]
    sub_elev = elev[np.ix_(rmask, cmask)]

    zmin = math.floor(float(np.min(sub_elev)) / interval_m) * interval_m
    zmax = math.ceil(float(np.max(sub_elev)) / interval_m) * interval_m
    levels = np.arange(zmin, zmax + interval_m * 0.5, interval_m)

    cg = contourpy.contour_generator(x=sub_lons, y=sub_lats, z=sub_elev, line_type=contourpy.LineType.Separate)
    major_step = max(2.0, interval_m * 5.0 if interval_m < 2.0 else interval_m * 2.0)

    features: list[dict[str, Any]] = []
    for lvl in levels:
        lvl_val = round(float(lvl), 2)
        lines = cg.lines(lvl_val)
        is_major = abs((lvl_val / major_step) - round(lvl_val / major_step)) < 1e-4
        for seg in lines:
            if len(seg) < 3:
                continue
            # Slight coordinate decimation for long lines to keep GeoJSON compact & snappy
            stride = 2 if len(seg) > 40 else 1
            pts = seg[::stride]
            if not np.array_equal(pts[-1], seg[-1]):
                pts = np.vstack([pts, seg[-1]])
            coords = [[round(float(x), 6), round(float(y), 6)] for x, y in pts]
            features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "elevation_m": lvl_val,
                        "is_major": is_major,
                        "label": f"{lvl_val:.1f}m" if interval_m < 1.0 else f"{int(round(lvl_val))}m",
                    },
                    "geometry": {"type": "LineString", "coordinates": coords},
                }
            )

    return {
        "type": "FeatureCollection",
        "metadata": {
            "site_id": site_id,
            "interval_m": interval_m,
            "radius_m": radius_m,
            "min_elev_m": round(float(np.min(sub_elev)), 2),
            "max_elev_m": round(float(np.max(sub_elev)), 2),
            "contour_count": len(features),
        },
        "features": features,
    }


def _rings_to_geojson_polygons(filled_result: Any, depth_band: dict[str, Any]) -> list[dict[str, Any]]:
    """Convert ContourPy FillType.OuterOffset output into valid GeoJSON Polygon features."""
    points_list, offsets_list = filled_result
    feats: list[dict[str, Any]] = []
    for poly_pts, poly_offsets in zip(points_list, offsets_list):
        if len(poly_offsets) < 2:
            continue
        rings: list[list[list[float]]] = []
        for idx in range(len(poly_offsets) - 1):
            start, end = int(poly_offsets[idx]), int(poly_offsets[idx + 1])
            ring = poly_pts[start:end]
            if len(ring) < 3:
                continue
            stride = 2 if len(ring) > 60 else 1
            sub = ring[::stride]
            if not np.array_equal(sub[-1], ring[-1]):
                sub = np.vstack([sub, ring[-1]])
            coords = [[round(float(x), 6), round(float(y), 6)] for x, y in sub]
            if coords[0] != coords[-1]:
                coords.append(coords[0])
            if len(coords) >= 4:
                rings.append(coords)
        if rings:
            feats.append(
                {
                    "type": "Feature",
                    "properties": depth_band,
                    "geometry": {"type": "Polygon", "coordinates": rings},
                }
            )
    return feats


def simulate_flood_contours(
    site_id: str,
    surge_m: float = 1.5,
    radius_m: float = 1350.0,
    parcel_geometry: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compute HAND-based multi-band flood inundation contour polygons and parcel impact analytics."""
    t = load_site_terrain(site_id)
    site = t["site"]
    lats, lons = t["lats"], t["lons"]
    hand = t["hand_smooth"]
    elev = t["elev"]

    dlat = radius_m / 110574.0
    dlon = radius_m / (111320.0 * math.cos(math.radians(site["lat"])))
    rmask = (lats >= site["lat"] - dlat) & (lats <= site["lat"] + dlat)
    cmask = (lons >= site["lon"] - dlon) & (lons <= site["lon"] + dlon)
    sub_lats = lats[rmask]
    sub_lons = lons[cmask]
    sub_hand = hand[np.ix_(rmask, cmask)]

    surge = max(0.0, min(8.0, float(surge_m)))
    # Flood depth above local terrain at each grid pixel
    depth = np.maximum(0.0, surge - sub_hand)

    bands = [
        {"band": "shallow", "label": "0.05 – 0.50 m (Shallow Nuisance)", "low": 0.05, "high": 0.50, "color": "#38bdf8", "opacity": 0.42},
        {"band": "moderate", "label": "0.50 – 1.50 m (Moderate Hazard)", "low": 0.50, "high": 1.50, "color": "#2563eb", "opacity": 0.55},
        {"band": "deep", "label": "1.50 – 3.00 m (Deep Flood)", "low": 1.50, "high": 3.00, "color": "#7c3aed", "opacity": 0.65},
        {"band": "severe", "label": "> 3.00 m (Extreme Inundation)", "low": 3.00, "high": 50.0, "color": "#be123c", "opacity": 0.72},
    ]

    features: list[dict[str, Any]] = []
    if surge >= 0.05 and float(np.max(depth)) >= 0.05:
        cg = contourpy.contour_generator(
            x=sub_lons,
            y=sub_lats,
            z=depth,
            fill_type=contourpy.FillType.OuterOffset,
        )
        for b in bands:
            if surge < b["low"]:
                continue
            filled = cg.filled(b["low"], b["high"])
            features.extend(
                _rings_to_geojson_polygons(
                    filled,
                    {
                        "band": b["band"],
                        "label": b["label"],
                        "color": b["color"],
                        "opacity": b["opacity"],
                        "min_depth_m": b["low"],
                        "max_depth_m": b["high"] if b["high"] < 50 else None,
                    },
                )
            )

    # Compute local neighborhood flood statistics (within 250m and 500m of site center)
    lon_g, lat_g = np.meshgrid(sub_lons, sub_lats)
    dy_g = (lat_g - site["lat"]) * 110574.0
    dx_g = (lon_g - site["lon"]) * (111320.0 * math.cos(math.radians(site["lat"])))
    r_g = np.hypot(dx_g, dy_g)

    m250 = r_g <= 250.0
    m500 = r_g <= 500.0
    pct_inundated_250m = round(float(np.mean(depth[m250] >= 0.05) * 100.0), 1) if np.any(m250) else 0.0
    pct_inundated_500m = round(float(np.mean(depth[m500] >= 0.05) * 100.0), 1) if np.any(m500) else 0.0

    site_depth_m = max(0.0, surge - t["site_hand_m"])
    freeboard_remaining_m = t["site_hand_m"] - surge

    # Parcel-level analytics if polygon supplied
    parcel_stats = analyze_parcel_geometry(site_id, parcel_geometry, surge_m=surge) if parcel_geometry else None

    return {
        "type": "FeatureCollection",
        "metadata": {
            "site_id": site_id,
            "surge_m": round(surge, 2),
            "site_hand_m": t["site_hand_m"],
            "site_depth_m": round(site_depth_m, 2),
            "freeboard_remaining_m": round(freeboard_remaining_m, 2),
            "pct_inundated_250m": pct_inundated_250m,
            "pct_inundated_500m": pct_inundated_500m,
            "polygon_count": len(features),
            "parcel_stats": parcel_stats,
        },
        "features": features,
    }


def analyze_parcel_geometry(
    site_id: str, parcel_geometry: dict[str, Any] | None, surge_m: float = 1.5
) -> dict[str, Any]:
    """Evaluate elevation, slope, flood inundation %, and recommended plinth elevation inside a real estate parcel."""
    t = load_site_terrain(site_id)
    site = t["site"]
    lats, lons = t["lats"], t["lons"]
    elev, hand, slope_pct = t["elev"], t["hand_smooth"], t["slope_pct"]
    nearest_w = t["nearest_water_elev"]

    if not parcel_geometry or not parcel_geometry.get("coordinates"):
        return {}

    ring = parcel_geometry["coordinates"][0]
    area_m2 = _polygon_area_m2(ring, site["lat"], site["lon"])
    rlons = [p[0] for p in ring]
    rlats = [p[1] for p in ring]
    c0 = max(0, int(np.searchsorted(lons, min(rlons))) - 1)
    c1 = min(len(lons), int(np.searchsorted(lons, max(rlons))) + 2)
    r0 = max(0, int(np.searchsorted(lats, min(rlats))) - 1)
    r1 = min(len(lats), int(np.searchsorted(lats, max(rlats))) + 2)

    lon_sub, lat_sub = np.meshgrid(lons[c0:c1], lats[r0:r1])
    pts = np.column_stack([lon_sub.ravel(), lat_sub.ravel()])
    inside = MplPath(np.asarray(ring, dtype=np.float64)).contains_points(pts).reshape(lon_sub.shape)

    if np.any(inside):
        p_elev = elev[r0:r1, c0:c1][inside]
        p_hand = hand[r0:r1, c0:c1][inside]
        p_slope = slope_pct[r0:r1, c0:c1][inside]
        p_w = nearest_w[r0:r1, c0:c1][inside]
    else:
        # Fallback if parcel is very small (< 5m)
        cx = float(np.mean(rlons))
        cy = float(np.mean(rlats))
        p_elev = np.array([interpolate_grid(elev, lats, lons, cy, cx)])
        p_hand = np.array([interpolate_grid(hand, lats, lons, cy, cx)])
        p_slope = np.array([interpolate_grid(slope_pct, lats, lons, cy, cx)])
        p_w = np.array([interpolate_grid(nearest_w, lats, lons, cy, cx)])

    min_e = float(np.min(p_elev))
    max_e = float(np.max(p_elev))
    mean_e = float(np.mean(p_elev))
    min_hand = float(np.min(p_hand))
    mean_hand = float(np.mean(p_hand))
    pct_inundated = float(np.mean((surge_m - p_hand) >= 0.05) * 100.0)
    pct_100yr_inundated = float(np.mean((4.0 - p_hand) >= 0.05) * 100.0)

    # Civil engineering plinth guideline: Local Drainage Datum + 100-Yr Design Surge (4.0m) + 0.60m safety freeboard,
    # and at least 0.60m above site reference elevation / 0.75m above lowest parcel corner.
    datum_base = float(np.mean(p_w))
    rec_plinth_m = max(datum_base + 4.0 + 0.60, min_e + 0.75, t["site_elev_m"] + 0.60)
    fill_needed_m = max(0.0, rec_plinth_m - min_e)

    return {
        "area_m2": round(area_m2, 1),
        "area_acres": round(area_m2 / 4046.856, 2),
        "area_sqft": round(area_m2 * 10.7639, 0),
        "min_elev_m": round(min_e, 2),
        "max_elev_m": round(max_e, 2),
        "mean_elev_m": round(mean_e, 2),
        "relief_m": round(max_e - min_e, 2),
        "mean_slope_pct": round(float(np.mean(p_slope)), 2),
        "min_hand_m": round(min_hand, 2),
        "mean_hand_m": round(mean_hand, 2),
        "pct_inundated_at_surge": round(pct_inundated, 1),
        "pct_inundated_100yr": round(pct_100yr_inundated, 1),
        "recommended_min_plinth_m": round(rec_plinth_m, 2),
        "max_plinth_raise_from_low_corner_m": round(fill_needed_m, 2),
    }


def compute_cross_section(
    site_id: str, target_lat: float, target_lon: float, target_name: str = "Nearest Waterbody", n_points: int = 80
) -> dict[str, Any]:
    """Sample elevation and drainage datum along transect from Site Center to Target Waterbody."""
    t = load_site_terrain(site_id)
    site = t["site"]
    total_dist = haversine_m(site["lat"], site["lon"], target_lat, target_lon)
    # Extend 15% beyond target to show waterbody basin clearly
    ext_factor = 1.15 if total_dist > 20.0 else 1.0
    end_lat = site["lat"] + (target_lat - site["lat"]) * ext_factor
    end_lon = site["lon"] + (target_lon - site["lon"]) * ext_factor

    lats_p = np.linspace(site["lat"], end_lat, n_points)
    lons_p = np.linspace(site["lon"], end_lon, n_points)
    dists_p = np.linspace(0.0, total_dist * ext_factor, n_points)

    profile = []
    for d_m, la, lo in zip(dists_p, lats_p, lons_p):
        if t["lats"][0] <= la <= t["lats"][-1] and t["lons"][0] <= lo <= t["lons"][-1]:
            e = interpolate_grid(t["elev"], t["lats"], t["lons"], float(la), float(lo))
            w = interpolate_grid(t["nearest_water_elev"], t["lats"], t["lons"], float(la), float(lo))
        else:
            e = t["site_elev_m"]
            w = t["site_elev_m"] - t["site_hand_m"]
        profile.append(
            {
                "distance_m": round(float(d_m), 1),
                "elevation_m": round(e, 2),
                "water_datum_m": round(w, 2),
            }
        )

    return {
        "site_id": site_id,
        "target_name": target_name,
        "waterbody_edge_dist_m": round(total_dist, 1),
        "site_elev_m": t["site_elev_m"],
        "points": profile,
    }


def render_overlay_png(site_id: str, mode: str = "relief") -> tuple[bytes, list[list[float]]]:
    """Generate and cache a crisp geo-referenced RGBA PNG overlay ('relief' or 'hand') for Leaflet ImageOverlay."""
    orig_file = ORIG_RASTER_CACHE_DIR / f"{site_id}_{mode}.png"
    cache_file = RASTER_CACHE_DIR / f"{site_id}_{mode}.png"
    t = load_site_terrain(site_id)
    lats, lons = t["lats"], t["lons"]
    bounds = [[float(lats[0]), float(lons[0])], [float(lats[-1]), float(lons[-1])]]

    if orig_file.exists():
        try:
            return orig_file.read_bytes(), bounds
        except Exception:
            pass

    if cache_file.exists():
        try:
            return cache_file.read_bytes(), bounds
        except Exception:
            pass

    elev = t["elev_smooth"]
    # Flip vertically because image row 0 corresponds to North (max lat)
    elev_img = elev[::-1, :]
    hand_img = t["hand_smooth"][::-1, :]

    if mode == "relief":
        ls = LightSource(azdeg=315, altdeg=42)
        vmin = float(np.percentile(elev_img, 2))
        vmax = float(np.percentile(elev_img, 98))
        norm = np.clip((elev_img - vmin) / max(1.0, vmax - vmin), 0.0, 1.0)
        cmap = cm.get_cmap("terrain")
        rgba_float = cmap(norm)
        shaded = ls.shade_rgb(rgba_float[:, :, :3], elev_img, vert_exag=2.5, blend_mode="soft")
        rgba = np.zeros((elev_img.shape[0], elev_img.shape[1], 4), dtype=np.uint8)
        rgba[:, :, :3] = np.clip(shaded * 255.0, 0, 255).astype(np.uint8)
        rgba[:, :, 3] = 135  # balanced translucency over satellite imagery
    else:
        # Flood susceptibility / HAND risk gradient: low HAND = red/amber, safe high ground = transparent/emerald
        rgba = np.zeros((hand_img.shape[0], hand_img.shape[1], 4), dtype=np.uint8)
        # Normalize 0m (critical) -> 6m (low risk)
        risk = 1.0 - np.clip(hand_img / 6.0, 0.0, 1.0)
        cmap = cm.get_cmap("turbo")
        mapped = cmap(0.15 + 0.80 * risk)
        rgba[:, :, :3] = np.clip(mapped[:, :, :3] * 255.0, 0, 255).astype(np.uint8)
        # Make very safe upland (>6m HAND) subtle and low-lying valleys vivid
        alpha = np.where(hand_img < 6.0, 55 + 145 * (risk ** 1.3), 25)
        rgba[:, :, 3] = np.clip(alpha, 0, 210).astype(np.uint8)

    buf = io.BytesIO()
    Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG", optimize=True)
    png_bytes = buf.getvalue()
    try:
        cache_file.write_bytes(png_bytes)
    except Exception:
        pass
    return png_bytes, bounds
