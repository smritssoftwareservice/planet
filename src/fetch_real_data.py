"""Fetch high-resolution DEM terrain grids (AWS Terrarium z15 + Open-Meteo Copernicus check),
OSM waterbody/drain geometries, Nominatim locality metadata, and baseline weather/flood data
for all 6 client real-estate sites.
"""

from __future__ import annotations

import io
import json
import math
import time
from pathlib import Path
from typing import Any

import numpy as np
import requests
from PIL import Image

from src.sites_config import CLIENT_SITES

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
DEM_DIR = DATA_DIR / "dem"
HYDRO_DIR = DATA_DIR / "hydrology"
WEATHER_DIR = DATA_DIR / "weather"

for d in (DATA_DIR, DEM_DIR, HYDRO_DIR, WEATHER_DIR):
    d.mkdir(parents=True, exist_ok=True)

HEADERS_OSM = {
    "User-Agent": "TerraFloodGIS/1.0 (RealEstateClientHandover; contact@local)",
    "Accept": "application/json",
}

OVERPASS_ENDPOINTS = [
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]


def deg2tile_xy(lat_deg: float, lon_deg: float, zoom: int) -> tuple[int, int]:
    lat_rad = math.radians(lat_deg)
    n = 2.0 ** zoom
    xtile = int((lon_deg + 180.0) / 360.0 * n)
    ytile = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    return xtile, ytile


def tile_xy_to_latlon(x_float: float, y_float: float, zoom: int) -> tuple[float, float]:
    n = 2.0 ** zoom
    lon_deg = x_float / n * 360.0 - 180.0
    lat_rad = math.atan(math.sinh(math.pi * (1.0 - 2.0 * y_float / n)))
    lat_deg = math.degrees(lat_rad)
    return lat_deg, lon_deg


def fetch_dem_for_site(site: dict[str, Any], zoom: int = 15, radius_tiles: int = 1) -> dict[str, Any]:
    """Download a (2*radius_tiles+1)^2 mosaic of Terrarium z15 DEM tiles (~4.77 m/pixel).
    For radius_tiles=1 at z15, 3x3 tiles = 768x768 grid covering ~3.66 km x 3.66 km.
    """
    cx, cy = deg2tile_xy(site["lat"], site["lon"], zoom)
    grid_n = 2 * radius_tiles + 1
    tile_px = 256
    mosaic = np.zeros((grid_n * tile_px, grid_n * tile_px), dtype=np.float32)

    session = requests.Session()
    for dy_idx, ty in enumerate(range(cy - radius_tiles, cy + radius_tiles + 1)):
        for dx_idx, tx in enumerate(range(cx - radius_tiles, cx + radius_tiles + 1)):
            url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{zoom}/{tx}/{ty}.png"
            resp = session.get(url, timeout=20)
            resp.raise_for_status()
            rgb = np.array(Image.open(io.BytesIO(resp.content)).convert("RGB"), dtype=np.float32)
            elev = (rgb[:, :, 0] * 256.0 + rgb[:, :, 1] + rgb[:, :, 2] / 256.0) - 32768.0
            y0, y1 = dy_idx * tile_px, (dy_idx + 1) * tile_px
            x0, x1 = dx_idx * tile_px, (dx_idx + 1) * tile_px
            mosaic[y0:y1, x0:x1] = elev

    x_start = cx - radius_tiles
    y_start = cy - radius_tiles

    # Pixel center coordinates in geographic CRS (EPSG:4326)
    xs = x_start + (np.arange(grid_n * tile_px) + 0.5) / tile_px
    ys = y_start + (np.arange(grid_n * tile_px) + 0.5) / tile_px
    lons = xs / (2.0 ** zoom) * 360.0 - 180.0
    lats = np.degrees(np.arctan(np.sinh(math.pi * (1.0 - 2.0 * ys / (2.0 ** zoom)))))

    # Note: lats is descending (north to south) because tile y increases southward
    # Crop tightly to a symmetric +/- 0.0145 deg (~1.6 km radius = ~3.2 km x 3.2 km) box around site
    # Keep full mosaic if crop exceeds bounds
    lat_mask = (lats >= site["lat"] - 0.0155) & (lats <= site["lat"] + 0.0155)
    lon_mask = (lons >= site["lon"] - 0.0155) & (lons <= site["lon"] + 0.0155)
    if np.sum(lat_mask) >= 120 and np.sum(lon_mask) >= 120:
        mosaic = mosaic[np.ix_(lat_mask, lon_mask)]
        lats = lats[lat_mask]
        lons = lons[lon_mask]

    # Flip latitude axis so lats is ascending (south -> north) for clean ContourPy / GeoJSON mapping
    if lats[0] > lats[-1]:
        lats = lats[::-1].copy()
        mosaic = mosaic[::-1, :].copy()

    # Exact bilinear interpolation at site coordinate
    lat_idx = float(np.interp(site["lat"], lats, np.arange(len(lats))))
    lon_idx = float(np.interp(site["lon"], lons, np.arange(len(lons))))
    i0 = max(0, min(len(lats) - 2, int(math.floor(lat_idx))))
    j0 = max(0, min(len(lons) - 2, int(math.floor(lon_idx))))
    fy = lat_idx - i0
    fx = lon_idx - j0
    site_elev_dem = float(
        mosaic[i0, j0] * (1 - fy) * (1 - fx)
        + mosaic[i0, j0 + 1] * (1 - fy) * fx
        + mosaic[i0 + 1, j0] * fy * (1 - fx)
        + mosaic[i0 + 1, j0 + 1] * fy * fx
    )

    # Approximate pixel spacing in meters at site latitude
    m_per_deg_lat = 110574.0
    m_per_deg_lon = 111320.0 * math.cos(math.radians(site["lat"]))
    res_y_m = abs(float(lats[1] - lats[0])) * m_per_deg_lat
    res_x_m = abs(float(lons[1] - lons[0])) * m_per_deg_lon

    npz_path = DEM_DIR / f"{site['id']}_dem.npz"
    np.savez_compressed(
        npz_path,
        elev=mosaic,
        lats=lats.astype(np.float64),
        lons=lons.astype(np.float64),
    )

    meta = {
        "site_id": site["id"],
        "source": f"AWS Terrain-RGB Terrarium z{zoom} (SRTM/Copernicus fused)",
        "shape": [int(mosaic.shape[0]), int(mosaic.shape[1])],
        "resolution_m": {"x": round(res_x_m, 2), "y": round(res_y_m, 2)},
        "bounds": {
            "south": float(lats[0]),
            "north": float(lats[-1]),
            "west": float(lons[0]),
            "east": float(lons[-1]),
        },
        "site_elev_dem_m": round(site_elev_dem, 2),
        "min_elev_m": round(float(np.min(mosaic)), 2),
        "max_elev_m": round(float(np.max(mosaic)), 2),
        "mean_elev_m": round(float(np.mean(mosaic)), 2),
        "npz_file": str(npz_path.relative_to(ROOT_DIR)).replace("\\", "/"),
    }
    return meta


def fetch_osm_hydrology_for_site(site: dict[str, Any], pad_deg: float = 0.025) -> dict[str, Any]:
    """Fetch lakes, ponds, reservoirs, wetlands, streams, canals, drains (~2.7 km radius bbox)."""
    s = site["lat"] - pad_deg
    w = site["lon"] - pad_deg
    n = site["lat"] + pad_deg
    e = site["lon"] + pad_deg
    bbox = f"{s:.6f},{w:.6f},{n:.6f},{e:.6f}"

    query = (
        f"[out:json][timeout:30];"
        f"("
        f'way["natural"="water"]({bbox});'
        f'relation["natural"="water"]({bbox});'
        f'way["natural"="wetland"]({bbox});'
        f'way["landuse"~"reservoir|basin"]({bbox});'
        f'way["waterway"~"river|stream|canal|drain|ditch"]({bbox});'
        f");"
        f"out body geom;"
    )

    data = None
    used_endpoint = None
    for ep in OVERPASS_ENDPOINTS:
        for attempt in range(2):
            try:
                resp = requests.post(ep, data={"data": query}, headers=HEADERS_OSM, timeout=30)
                if resp.status_code == 200:
                    data = resp.json()
                    used_endpoint = ep
                    break
            except Exception:
                pass
            time.sleep(1.2)
        if data is not None:
            break

    if data is None:
        raise RuntimeError(f"Failed to query Overpass API for {site['id']}")

    features: list[dict[str, Any]] = []
    for el in data.get("elements", []):
        tags = el.get("tags", {})
        el_type = el.get("type")
        el_id = el.get("id")

        if el_type == "way" and "geometry" in el:
            coords = [[pt["lon"], pt["lat"]] for pt in el["geometry"]]
            if len(coords) < 2:
                continue
            is_waterbody = (
                tags.get("natural") in ("water", "wetland")
                or tags.get("landuse") in ("reservoir", "basin")
            )
            is_closed = len(coords) >= 4 and coords[0] == coords[-1]
            if is_waterbody and not is_closed:
                coords.append(coords[0])
                is_closed = True

            geom_type = "Polygon" if (is_waterbody and is_closed) else "LineString"
            geometry = {
                "type": geom_type,
                "coordinates": [coords] if geom_type == "Polygon" else coords,
            }
            kind = (
                tags.get("water")
                or tags.get("natural")
                or tags.get("landuse")
                or tags.get("waterway")
                or "water_feature"
            )
            features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "osm_id": f"way/{el_id}",
                        "name": tags.get("name") or tags.get("name:en") or f"Unnamed {kind.title()}",
                        "category": "waterbody" if geom_type == "Polygon" else "waterway",
                        "kind": kind,
                        "tags": tags,
                    },
                    "geometry": geometry,
                }
            )
        elif el_type == "relation" and "members" in el:
            outers = []
            for m in el.get("members", []):
                if m.get("type") == "way" and m.get("role", "outer") in ("outer", "") and "geometry" in m:
                    ring = [[pt["lon"], pt["lat"]] for pt in m["geometry"]]
                    if len(ring) >= 3:
                        if ring[0] != ring[-1]:
                            ring.append(ring[0])
                        outers.append(ring)
            if outers:
                kind = tags.get("water") or tags.get("natural") or "lake"
                geometry = (
                    {"type": "Polygon", "coordinates": [outers[0]]}
                    if len(outers) == 1
                    else {"type": "MultiPolygon", "coordinates": [[r] for r in outers]}
                )
                features.append(
                    {
                        "type": "Feature",
                        "properties": {
                            "osm_id": f"relation/{el_id}",
                            "name": tags.get("name") or tags.get("name:en") or f"Unnamed {kind.title()}",
                            "category": "waterbody",
                            "kind": kind,
                            "tags": tags,
                        },
                        "geometry": geometry,
                    }
                )

    geojson = {
        "type": "FeatureCollection",
        "metadata": {
            "site_id": site["id"],
            "source": used_endpoint,
            "bbox": [s, w, n, e],
            "feature_count": len(features),
        },
        "features": features,
    }
    out_path = HYDRO_DIR / f"{site['id']}_hydrology.geojson"
    out_path.write_text(json.dumps(geojson, indent=2), encoding="utf-8")
    return geojson


def fetch_nominatim_info(site: dict[str, Any]) -> dict[str, Any]:
    url = f"https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat={site['lat']}&lon={site['lon']}"
    resp = requests.get(url, headers=HEADERS_OSM, timeout=15)
    if resp.ok:
        d = resp.json()
        return {
            "display_name": d.get("display_name"),
            "address": d.get("address", {}),
        }
    return {"display_name": site["name"], "address": {}}


def fetch_open_meteo_snapshot(site: dict[str, Any]) -> dict[str, Any]:
    lat, lon = site["lat"], site["lon"]
    elev_r = requests.get(
        f"https://api.open-meteo.com/v1/elevation?latitude={lat}&longitude={lon}",
        timeout=15,
    )
    copernicus_elev = elev_r.json()["elevation"][0] if elev_r.ok else None

    fc_url = (
        f"https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}"
        "&current=temperature_2m,relative_humidity_2m,precipitation,rain,weather_code,wind_speed_10m"
        "&hourly=precipitation,rain,precipitation_probability,soil_moisture_0_to_7cm,soil_moisture_7_to_28cm"
        "&daily=precipitation_sum,rain_sum,precipitation_hours,precipitation_probability_max"
        "&past_days=3&forecast_days=7&timezone=Asia/Kolkata"
    )
    fc_r = requests.get(fc_url, timeout=20)
    forecast = fc_r.json() if fc_r.ok else {}

    fl_url = (
        f"https://flood-api.open-meteo.com/v1/flood?latitude={lat}&longitude={lon}"
        "&daily=river_discharge,river_discharge_mean,river_discharge_max"
        "&past_days=7&forecast_days=14"
    )
    fl_r = requests.get(fl_url, timeout=20)
    flood = fl_r.json() if fl_r.ok else {}

    snapshot = {
        "site_id": site["id"],
        "fetched_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "copernicus_elev_m": copernicus_elev,
        "forecast": forecast,
        "flood": flood,
    }
    (WEATHER_DIR / f"{site['id']}_weather.json").write_text(
        json.dumps(snapshot, indent=2), encoding="utf-8"
    )
    return snapshot


def main() -> None:
    manifest: dict[str, Any] = {"sites": {}}
    for idx, site in enumerate(CLIENT_SITES, start=1):
        print(f"[{idx}/6] Fetching real DEM, hydrology, geocode, and weather for {site['id']} ({site['lat']}, {site['lon']})...")
        dem_meta = fetch_dem_for_site(site, zoom=15, radius_tiles=1)
        hydro = fetch_osm_hydrology_for_site(site, pad_deg=0.025)
        geo = fetch_nominatim_info(site)
        weather = fetch_open_meteo_snapshot(site)

        manifest["sites"][site["id"]] = {
            **site,
            "dem": dem_meta,
            "hydrology_count": len(hydro["features"]),
            "nominatim": geo,
            "copernicus_elev_m": weather.get("copernicus_elev_m"),
        }
        print(
            f"   -> DEM {dem_meta['shape']} ({dem_meta['resolution_m']['x']}m x {dem_meta['resolution_m']['y']}m), "
            f"Site elev={dem_meta['site_elev_dem_m']}m (Copernicus={weather.get('copernicus_elev_m')}m), "
            f"Hydro features={len(hydro['features'])}, "
            f"Place={geo.get('display_name', '')[:70]}"
        )
        time.sleep(1.1)  # polite rate-limiting for Nominatim/Overpass

    (DATA_DIR / "sites_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print("Saved complete baseline manifest to data/sites_manifest.json")


if __name__ == "__main__":
    main()
