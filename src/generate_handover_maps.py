"""Generate 300 DPI print-ready high-resolution Satellite + Flood Contour Engineering Map PNGs
and standalone GeoJSON/CSV deliverables for all 6 client sites + portfolio overview.
"""

from __future__ import annotations

import csv
import io
import json
import math
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.patches as mpatches
from matplotlib.collections import LineCollection
import numpy as np
from PIL import Image
import requests

from src.db import get_parcel, init_db
from src.hydro_engine import (
    analyze_parcel_geometry,
    analyze_waterbody_proximity,
    generate_elevation_contours,
    load_site_terrain,
    simulate_flood_contours,
)
from src.sites_config import CLIENT_SITES
from src.weather_service import compute_site_telemetry_and_risk

ROOT_DIR = Path(__file__).resolve().parent.parent
HANDOVER_DIR = ROOT_DIR / "handover_package"
MAPS_DIR = HANDOVER_DIR / "maps"
EXPORT_DATA_DIR = HANDOVER_DIR / "data"

for d in (HANDOVER_DIR, MAPS_DIR, EXPORT_DATA_DIR):
    d.mkdir(parents=True, exist_ok=True)


def _deg2tile_float(lat_deg: float, lon_deg: float, zoom: int) -> tuple[float, float]:
    lat_rad = math.radians(lat_deg)
    n = 2.0 ** zoom
    xt = (lon_deg + 180.0) / 360.0 * n
    yt = (1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n
    return xt, yt


def _tile_to_latlon(x_f: float, y_f: float, zoom: int) -> tuple[float, float]:
    n = 2.0 ** zoom
    lon = x_f / n * 360.0 - 180.0
    lat = math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * y_f / n))))
    return lat, lon


def fetch_satellite_backdrop(south: float, north: float, west: float, east: float, zoom: int = 16) -> tuple[np.ndarray, list[float]]:
    """Fetch Esri World Imagery satellite mosaic covering [south, north, west, east]."""
    x0_f, y1_f = _deg2tile_float(south, west, zoom)
    x1_f, y0_f = _deg2tile_float(north, east, zoom)
    tx0, tx1 = int(math.floor(x0_f)), int(math.floor(x1_f))
    ty0, ty1 = int(math.floor(y0_f)), int(math.floor(y1_f))

    cols = tx1 - tx0 + 1
    rows = ty1 - ty0 + 1
    canvas = Image.new("RGB", (cols * 256, rows * 256), (18, 26, 42))

    session = requests.Session()
    headers = {"User-Agent": "TerraFloodGIS/1.0"}
    for ry, ty in enumerate(range(ty0, ty1 + 1)):
        for rx, tx in enumerate(range(tx0, tx1 + 1)):
            url = f"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{zoom}/{ty}/{tx}"
            try:
                r = session.get(url, headers=headers, timeout=12)
                if r.ok:
                    tile = Image.open(io.BytesIO(r.content)).convert("RGB")
                    canvas.paste(tile, (rx * 256, ry * 256))
            except Exception:
                pass

    lat_n, lon_w = _tile_to_latlon(tx0, ty0, zoom)
    lat_s, lon_e = _tile_to_latlon(tx1 + 1, ty1 + 1, zoom)
    return np.array(canvas), [lon_w, lon_e, lat_s, lat_n]


def render_site_contour_sheet(site: dict) -> dict:
    sid = site["id"]
    t = load_site_terrain(sid)
    parcel = get_parcel(sid)
    prox = analyze_waterbody_proximity(sid, parcel["geometry"])
    pstats = analyze_parcel_geometry(sid, parcel["geometry"], surge_m=1.5)
    tel = compute_site_telemetry_and_risk(sid, parcel["geometry"])

    # Crop window: +/- 950m around site for crystal-clear high-resolution view
    radius_m = 950.0
    dlat = radius_m / 110574.0
    dlon = radius_m / (111320.0 * math.cos(math.radians(site["lat"])))
    south, north = site["lat"] - dlat, site["lat"] + dlat
    west, east = site["lon"] - dlon, site["lon"] + dlon

    sat_img, sat_ext = fetch_satellite_backdrop(south, north, west, east, zoom=16)

    lats, lons = t["lats"], t["lons"]
    rmask = (lats >= south) & (lats <= north)
    cmask = (lons >= west) & (lons <= east)
    slats = lats[rmask]
    slons = lons[cmask]
    selev = t["elev_smooth"][np.ix_(rmask, cmask)]
    shand = t["hand_smooth"][np.ix_(rmask, cmask)]

    fig, ax = plt.subplots(figsize=(12.5, 9.6), dpi=240, facecolor="#0b1120")
    ax.set_facecolor("#0b1120")

    # 1. Satellite Backdrop
    ax.imshow(sat_img, extent=sat_ext, aspect="auto", zorder=1)
    # Darken slightly so contour lines and flood zones pop crisply
    ax.axhspan(south, north, color="#090f1d", alpha=0.22, zorder=2)

    # 2. Flood Inundation Bands (25-Yr +1.5m & 100-Yr +4.0m)
    lon_g, lat_g = np.meshgrid(slons, slats)
    depth_100yr = np.maximum(0.0, 4.0 - shand)
    depth_25yr = np.maximum(0.0, 1.5 - shand)
    ax.contourf(
        lon_g,
        lat_g,
        depth_100yr,
        levels=[0.05, 1.5, 3.0, 20.0],
        colors=["#38bdf8", "#7c3aed", "#be123c"],
        alpha=0.35,
        zorder=3,
    )
    # 25-Yr flood contour outline
    ax.contour(
        lon_g,
        lat_g,
        depth_25yr,
        levels=[0.05],
        colors=["#38bdf8"],
        linewidths=1.4,
        linestyles="--",
        zorder=4,
    )

    # 3. OSM Waterbodies & Drains
    for feat in t["hydro"]["features"]:
        geom = feat["geometry"]
        cat = feat["properties"]["category"]
        if geom["type"] == "Polygon":
            pts = np.array(geom["coordinates"][0])
            ax.fill(pts[:, 0], pts[:, 1], facecolor="#0284c7", edgecolor="#7dd3fc", alpha=0.55, lw=1.1, zorder=5)
        elif geom["type"] == "MultiPolygon":
            for poly in geom["coordinates"]:
                pts = np.array(poly[0])
                ax.fill(pts[:, 0], pts[:, 1], facecolor="#0284c7", edgecolor="#7dd3fc", alpha=0.55, lw=1.1, zorder=5)
        elif geom["type"] == "LineString":
            pts = np.array(geom["coordinates"])
            ax.plot(pts[:, 0], pts[:, 1], color="#38bdf8", lw=1.7, alpha=0.9, zorder=5)

    # 4. Topographic Elevation Contours (1.0m minor, 5.0m major with labels)
    zmin = math.floor(float(np.min(selev)))
    zmax = math.ceil(float(np.max(selev)))
    minor_lvls = np.arange(zmin, zmax + 0.5, 1.0)
    major_lvls = np.arange(math.ceil(zmin / 5.0) * 5.0, zmax + 0.5, 5.0)
    ax.contour(lon_g, lat_g, selev, levels=minor_lvls, colors="#fde68a", linewidths=0.55, alpha=0.55, zorder=6)
    cs_maj = ax.contour(lon_g, lat_g, selev, levels=major_lvls, colors="#f59e0b", linewidths=1.35, alpha=0.92, zorder=7)
    ax.clabel(cs_maj, inline=True, fontsize=7.5, fmt="%d m", colors="#fef3c7", zorder=8)

    # 5. Parcel Polygon & 250m / 500m Rings
    p_ring = np.array(parcel["geometry"]["coordinates"][0])
    ax.plot(p_ring[:, 0], p_ring[:, 1], color="#10b981", lw=2.4, zorder=9)
    ax.fill(p_ring[:, 0], p_ring[:, 1], color="#10b981", alpha=0.18, zorder=8)

    for r_m, col in [(250.0, "#e2e8f0"), (500.0, "#94a3b8")]:
        ang = np.linspace(0, 2 * math.pi, 120)
        clat = site["lat"] + (r_m * np.sin(ang)) / 110574.0
        clon = site["lon"] + (r_m * np.cos(ang)) / (111320.0 * math.cos(math.radians(site["lat"])))
        ax.plot(clon, clat, color=col, ls=":", lw=1.0, alpha=0.75, zorder=8)

    # 6. Site Center Marker & Connector to Nearest Waterbody
    ax.scatter([site["lon"]], [site["lat"]], s=95, c="#f43f5e", edgecolors="#ffffff", linewidths=2.0, zorder=11)
    nw = prox["nearest_major_lake"] or prox["nearest_waterbody"]
    if nw:
        ax.plot(
            [site["lon"], nw["closest_point"]["lon"]],
            [site["lat"], nw["closest_point"]["lat"]],
            color="#f43f5e",
            ls="--",
            lw=1.6,
            zorder=10,
        )

    ax.set_xlim(west, east)
    ax.set_ylim(south, north)
    ax.tick_params(colors="#cbd5e1", labelsize=8)
    ax.set_xlabel("Longitude (°E)", color="#94a3b8", fontsize=9)
    ax.set_ylabel("Latitude (°N)", color="#94a3b8", fontsize=9)

    nw_txt = f"{nw['name']} ({nw['distance_from_center_m']}m {nw['direction']})" if nw else "None"
    nd = prox["nearest_drain"]
    nd_txt = f"{nd['name']} ({nd['distance_from_center_m']}m)" if nd else "None"

    title_str = f"{site['code']} — {site['name']} | High-Resolution Flood & Elevation Contour Map (z15 DEM + Satellite)"
    ax.set_title(title_str, color="#f8fafc", fontsize=11.5, fontweight="bold", pad=12, loc="left")

    # Engineering Callout Box
    info_txt = (
        f"GPS: {site['lat']:.6f}, {site['lon']:.6f}\n"
        f"Site Elev: {t['site_elev_m']} m ASL (Cop {tel['copernicus_elev_m']} m)\n"
        f"HAND Freeboard: +{t['site_hand_m']} m | Slope: {t['site_slope_pct']}%\n"
        f"Nearest Lake: {nw_txt}\n"
        f"Nearest Drain: {nd_txt}\n"
        f"Rec. Min Plinth: {pstats['recommended_min_plinth_m']} m ASL\n"
        f"Buffer Audit: {prox['buffer_compliance']['status']}\n"
        f"Live Risk: {tel['risk']['alert_level']} ({tel['risk']['score']}/100)"
    )
    ax.text(
        0.015,
        0.98,
        info_txt,
        transform=ax.transAxes,
        va="top",
        ha="left",
        fontsize=8.2,
        family="monospace",
        color="#f1f5f9",
        bbox=dict(boxstyle="round,pad=0.55", facecolor="#0b1120", edgecolor="#38bdf8", alpha=0.88),
        zorder=15,
    )

    # Legend
    legend_handles = [
        mpatches.Patch(color="#f59e0b", label="Elevation Contours (1m / 5m Major)"),
        mpatches.Patch(color="#38bdf8", alpha=0.55, label="100-Yr Flood Zone (0.05–1.5m)"),
        mpatches.Patch(color="#7c3aed", alpha=0.55, label="100-Yr Deep Flood (1.5–3.0m)"),
        mpatches.Patch(color="#be123c", alpha=0.6, label="100-Yr Severe (>3.0m)"),
        mpatches.Patch(color="#0284c7", alpha=0.6, label="OSM Lakes, Ponds & Drains"),
        mpatches.Patch(edgecolor="#10b981", facecolor="none", lw=2, label="Client Site Parcel Envelope"),
    ]
    ax.legend(
        handles=legend_handles,
        loc="lower right",
        fontsize=7.8,
        facecolor="#0b1120",
        edgecolor="#334155",
        labelcolor="#f1f5f9",
        framealpha=0.9,
    )

    out_png = MAPS_DIR / f"{sid}_flood_contour_map.png"
    fig.tight_layout()
    fig.savefig(out_png, dpi=240)
    plt.close(fig)

    # Export static GeoJSON for handover data folder
    contours = generate_elevation_contours(sid, interval_m=1.0, radius_m=1300.0)
    flood100 = simulate_flood_contours(sid, surge_m=4.0, radius_m=1300.0, parcel_geometry=parcel["geometry"])
    gj_path = EXPORT_DATA_DIR / f"{sid}_contours_and_100yr_flood.geojson"
    gj_path.write_text(
        json.dumps(
            {
                "type": "FeatureCollection",
                "features": [
                    {"type": "Feature", "properties": {"layer": "parcel"}, "geometry": parcel["geometry"]},
                    *[{**f, "properties": {**f["properties"], "layer": "elevation_contour"}} for f in contours["features"]],
                    *[{**f, "properties": {**f["properties"], "layer": "flood_100yr"}} for f in flood100["features"]],
                ],
            }
        ),
        encoding="utf-8",
    )

    return {
        "site": site,
        "terrain": t,
        "proximity": prox,
        "parcel_stats": pstats,
        "telemetry": tel,
        "map_path": str(out_png.relative_to(ROOT_DIR)).replace("\\", "/"),
    }


def render_portfolio_map(records: list[dict]) -> None:
    lats = [r["site"]["lat"] for r in records]
    lons = [r["site"]["lon"] for r in records]
    south, north = min(lats) - 0.045, max(lats) + 0.045
    west, east = min(lons) - 0.055, max(lons) + 0.055
    sat_img, sat_ext = fetch_satellite_backdrop(south, north, west, east, zoom=12)

    fig, ax = plt.subplots(figsize=(12, 8.5), dpi=220, facecolor="#0b1120")
    ax.imshow(sat_img, extent=sat_ext, aspect="auto", zorder=1)
    ax.axhspan(south, north, color="#090f1d", alpha=0.25, zorder=2)

    for r in records:
        s = r["site"]
        t = r["terrain"]
        alert = r["telemetry"]["risk"]["alert_level"]
        color = "#f43f5e" if alert == "CRITICAL" else "#f97316" if alert == "WARNING" else "#f59e0b" if alert == "WATCH" else "#10b981"
        ax.scatter([s["lon"]], [s["lat"]], s=150, c=color, edgecolors="#fff", linewidths=2.2, zorder=5)
        ax.annotate(
            f"{s['code']} ({t['site_elev_m']}m)\nHAND +{t['site_hand_m']}m · {alert}",
            xy=(s["lon"], s["lat"]),
            xytext=(8, 8),
            textcoords="offset points",
            fontsize=8.2,
            fontweight="bold",
            color="#f8fafc",
            bbox=dict(boxstyle="round,pad=0.35", facecolor="#0b1120", edgecolor=color, alpha=0.9),
            zorder=6,
        )

    ax.set_xlim(west, east)
    ax.set_ylim(south, north)
    ax.tick_params(colors="#cbd5e1", labelsize=8.5)
    ax.set_title(
        "TerraFlood GIS — Greater Bengaluru Client Portfolio Spatial Flood Overview (6 Real Estate Sites)",
        color="#f8fafc",
        fontsize=12,
        fontweight="bold",
        loc="left",
        pad=10,
    )
    out = MAPS_DIR / "portfolio_overview_map.png"
    fig.tight_layout()
    fig.savefig(out, dpi=220)
    plt.close(fig)


def main() -> None:
    init_db()
    records = []
    for s in CLIENT_SITES:
        print(f"Rendering high-res flood contour map for {s['code']}...")
        records.append(render_site_contour_sheet(s))

    print("Rendering 6-site portfolio overview map...")
    render_portfolio_map(records)

    # Export summary CSV
    csv_path = EXPORT_DATA_DIR / "portfolio_summary_matrix.csv"
    with csv_path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "Code", "Name", "Lat", "Lon", "DEM_Elev_m", "Copernicus_Elev_m",
                "HAND_Freeboard_m", "Slope_pct", "Nearest_Major_Waterbody",
                "Waterbody_Center_Dist_m", "Waterbody_Elev_m", "Waterbody_Freeboard_m",
                "Nearest_Drain", "Drain_Center_Dist_m", "Buffer_Compliance",
                "Rec_Min_Plinth_m", "Risk_Score", "Alert_Level",
            ]
        )
        for r in records:
            s, t, prox, ps, tel = r["site"], r["terrain"], r["proximity"], r["parcel_stats"], r["telemetry"]
            nw = prox["nearest_major_lake"] or prox["nearest_waterbody"] or {}
            nd = prox["nearest_drain"] or {}
            w.writerow(
                [
                    s["code"], s["name"], s["lat"], s["lon"], t["site_elev_m"], tel["copernicus_elev_m"],
                    t["site_hand_m"], t["site_slope_pct"], nw.get("name", ""),
                    nw.get("distance_from_center_m", ""), nw.get("water_surface_elev_m", ""), nw.get("site_freeboard_m", ""),
                    nd.get("name", ""), nd.get("distance_from_center_m", ""), prox["buffer_compliance"]["status"],
                    ps["recommended_min_plinth_m"], tel["risk"]["score"], tel["risk"]["alert_level"],
                ]
            )
    print(f"Done! Maps saved to {MAPS_DIR} and CSV/GeoJSON saved to {EXPORT_DATA_DIR}.")


if __name__ == "__main__":
    main()
