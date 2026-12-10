"""TerraFlood GIS — Flask backend for real-estate flood contour mapping, hydrological analysis,
live Open-Meteo rainfall/flood tracking, and client handover deliverables.
"""

from __future__ import annotations

import csv
import io
import json
from pathlib import Path
from typing import Any

from flask import Flask, Response, jsonify, render_template, request, send_file, send_from_directory

from src.db import (
    add_inspection,
    default_parcel_polygon,
    get_alert_config,
    get_checklist,
    get_parcel,
    init_db,
    list_inspections,
    save_parcel,
    update_alert_config,
    update_checklist_item,
)
from src.hydro_engine import (
    analyze_parcel_geometry,
    analyze_waterbody_proximity,
    compute_cross_section,
    generate_elevation_contours,
    load_site_terrain,
    render_overlay_png,
    simulate_flood_contours,
)
from src.sites_config import BUFFER_NORMS, CLIENT_SITES, FLOOD_SCENARIOS
from src.weather_service import compute_site_telemetry_and_risk, refresh_sites_parallel

ROOT_DIR = Path(__file__).resolve().parent
DATA_DIR = ROOT_DIR / "data"
MAPS_DIR = ROOT_DIR / "handover_package" / "maps"
MANIFEST_PATH = DATA_DIR / "sites_manifest.json"
PORTFOLIO_CACHE_PATH = DATA_DIR / "portfolio_cache.json"
SITE_DETAILS_CACHE_PATH = DATA_DIR / "site_details_cache.json"

app = Flask(
    __name__,
    template_folder=str(ROOT_DIR / "templates"),
    static_folder=str(ROOT_DIR / "static"),
    static_url_path="/static",
)
app.config["TEMPLATES_AUTO_RELOAD"] = True

try:
    init_db()
except Exception as e:
    print(f"Warning: init_db deferred: {e}")


def _load_manifest() -> dict[str, Any]:
    if MANIFEST_PATH.exists():
        return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    return {"sites": {}}


def _get_site_or_404(site_id: str) -> dict[str, Any] | None:
    return next((s for s in CLIENT_SITES if s["id"] == site_id), None)


@app.get("/")
def index() -> str:
    return render_template("index.html")


@app.get("/data/<path:subpath>")
def serve_public_data(subpath: str):
    return send_from_directory(str(ROOT_DIR / "public" / "data"), subpath)


@app.get("/api/index")
def api_index_default():
    return list_sites()


@app.get("/api/ping")
def ping():
    return jsonify({"status": "ok", "service": "TerraFlood GIS", "serverless": True})


@app.get("/api/health")
def health() -> Response:
    return jsonify(
        {
            "status": "ok",
            "service": "TerraFlood GIS Flood Management System",
            "site_count": len(CLIENT_SITES),
            "buffer_norms": BUFFER_NORMS,
            "flood_scenarios": FLOOD_SCENARIOS,
        }
    )


@app.get("/api/sites")
def list_sites() -> Response:
    force_refresh = request.args.get("refresh") == "1"
    if not force_refresh and PORTFOLIO_CACHE_PATH.exists():
        try:
            cached_data = json.loads(PORTFOLIO_CACHE_PATH.read_text(encoding="utf-8"))
            return jsonify(cached_data)
        except Exception:
            pass

    manifest = _load_manifest().get("sites", {})
    portfolio = []

    for site in CLIENT_SITES:
        sid = site["id"]
        terrain = load_site_terrain(sid)
        parcel = get_parcel(sid)
        prox = analyze_waterbody_proximity(sid, parcel["geometry"])
        tel = compute_site_telemetry_and_risk(sid, parcel["geometry"], force_refresh=force_refresh)
        parcel_stats = analyze_parcel_geometry(sid, parcel["geometry"], surge_m=1.5)
        checklist = get_checklist(sid)
        done_cnt = sum(1 for c in checklist if c["completed"])
        m_entry = manifest.get(sid, {})

        lats, lons = terrain["lats"], terrain["lons"]
        overlay_bounds = [[float(lats[0]), float(lons[0])], [float(lats[-1]), float(lons[-1])]]

        portfolio.append(
            {
                **site,
                "locality_full": m_entry.get("nominatim", {}).get("display_name", site["name"]),
                "address": m_entry.get("nominatim", {}).get("address", {}),
                "dem": m_entry.get("dem", {}),
                "overlay_bounds": overlay_bounds,
                "site_elev_m": terrain["site_elev_m"],
                "copernicus_elev_m": tel.get("copernicus_elev_m"),
                "site_hand_m": terrain["site_hand_m"],
                "site_slope_pct": terrain["site_slope_pct"],
                "nearest_waterbody": prox["nearest_waterbody"],
                "nearest_major_lake": prox["nearest_major_lake"],
                "nearest_drain": prox["nearest_drain"],
                "buffer_compliance": prox["buffer_compliance"],
                "water_counts": prox["counts"],
                "parcel": parcel,
                "parcel_stats": parcel_stats,
                "telemetry": {
                    "source_mode": tel["source_mode"],
                    "fetched_at_utc": tel["fetched_at_utc"],
                    "current": tel["current"],
                    "hydro_metrics": tel["hydro_metrics"],
                    "risk": tel["risk"],
                },
                "checklist_progress": {"done": done_cnt, "total": len(checklist)},
            }
        )

    return jsonify(
        {
            "sites": portfolio,
            "buffer_norms": BUFFER_NORMS,
            "flood_scenarios": FLOOD_SCENARIOS,
        }
    )


@app.get("/api/sites/<site_id>")
def get_site_detail(site_id: str) -> tuple[Response, int] | Response:
    site = _get_site_or_404(site_id)
    if not site:
        return jsonify({"error": "Site not found"}), 404

    force_refresh = request.args.get("refresh") == "1"
    if not force_refresh and SITE_DETAILS_CACHE_PATH.exists():
        try:
            cached_all = json.loads(SITE_DETAILS_CACHE_PATH.read_text(encoding="utf-8"))
            if site_id in cached_all:
                return jsonify(cached_all[site_id])
        except Exception:
            pass

    manifest = _load_manifest().get("sites", {}).get(site_id, {})
    terrain = load_site_terrain(site_id)
    parcel = get_parcel(site_id)
    prox = analyze_waterbody_proximity(site_id, parcel["geometry"])
    tel = compute_site_telemetry_and_risk(site_id, parcel["geometry"], force_refresh=False)
    checklist = get_checklist(site_id)
    inspections = list_inspections(site_id)

    # Pre-compute scenario table across standard return periods for executive decisioning
    scenario_matrix = []
    for sc in FLOOD_SCENARIOS:
        sim = simulate_flood_contours(site_id, surge_m=sc["surge_m"], radius_m=900.0, parcel_geometry=parcel["geometry"])
        meta = sim["metadata"]
        pstats = meta.get("parcel_stats") or {}
        scenario_matrix.append(
            {
                **sc,
                "site_depth_m": meta["site_depth_m"],
                "freeboard_remaining_m": meta["freeboard_remaining_m"],
                "pct_inundated_250m": meta["pct_inundated_250m"],
                "pct_inundated_500m": meta["pct_inundated_500m"],
                "parcel_pct_inundated": pstats.get("pct_inundated_at_surge", 0.0),
            }
        )

    # Cross-section to nearest major lake (fallback to nearest waterbody)
    target_wb = prox["nearest_major_lake"] or prox["nearest_waterbody"] or prox["nearest_drain"]
    cross_section = (
        compute_cross_section(
            site_id,
            target_wb["closest_point"]["lat"],
            target_wb["closest_point"]["lon"],
            target_wb["name"],
        )
        if target_wb
        else None
    )

    lats, lons = terrain["lats"], terrain["lons"]
    overlay_bounds = [[float(lats[0]), float(lons[0])], [float(lats[-1]), float(lons[-1])]]

    return jsonify(
        {
            **site,
            "locality_full": manifest.get("nominatim", {}).get("display_name", site["name"]),
            "address": manifest.get("nominatim", {}).get("address", {}),
            "dem": manifest.get("dem", {}),
            "overlay_bounds": overlay_bounds,
            "site_elev_m": terrain["site_elev_m"],
            "copernicus_elev_m": tel.get("copernicus_elev_m"),
            "site_hand_m": terrain["site_hand_m"],
            "site_slope_pct": terrain["site_slope_pct"],
            "proximity": prox,
            "parcel": parcel,
            "parcel_stats": analyze_parcel_geometry(site_id, parcel["geometry"], surge_m=1.5),
            "scenario_matrix": scenario_matrix,
            "cross_section": cross_section,
            "telemetry": tel,
            "checklist": checklist,
            "inspections": inspections,
        }
    )


@app.get("/api/sites/<site_id>/contours")
def get_contours(site_id: str) -> tuple[Response, int] | Response:
    if not _get_site_or_404(site_id):
        return jsonify({"error": "Site not found"}), 404
    interval = max(0.25, min(5.0, float(request.args.get("interval", 1.0))))
    radius = max(300.0, min(1800.0, float(request.args.get("radius", 1300.0))))
    cached_file = DATA_DIR / "layers" / f"{site_id}_contours.json"
    if abs(interval - 1.0) < 0.01 and abs(radius - 1300.0) < 1.0 and cached_file.exists():
        return Response(cached_file.read_bytes(), mimetype="application/json")
    return jsonify(generate_elevation_contours(site_id, interval_m=interval, radius_m=radius))


@app.get("/api/sites/<site_id>/flood")
def get_flood_simulation(site_id: str) -> tuple[Response, int] | Response:
    if not _get_site_or_404(site_id):
        return jsonify({"error": "Site not found"}), 404
    surge = max(0.0, min(8.0, float(request.args.get("surge", 1.5))))
    radius = max(300.0, min(1800.0, float(request.args.get("radius", 1300.0))))
    surge_str = f"{surge:.1f}".replace(".", "_")
    cached_file = DATA_DIR / "layers" / f"{site_id}_flood_{surge_str}m.json"
    if abs(radius - 1300.0) < 1.0 and cached_file.exists():
        return Response(cached_file.read_bytes(), mimetype="application/json")
    parcel = get_parcel(site_id)["geometry"]
    return jsonify(simulate_flood_contours(site_id, surge_m=surge, radius_m=radius, parcel_geometry=parcel))


@app.get("/api/sites/<site_id>/hydrology")
def get_hydrology(site_id: str) -> tuple[Response, int] | Response:
    if not _get_site_or_404(site_id):
        return jsonify({"error": "Site not found"}), 404
    cached_file = DATA_DIR / "layers" / f"{site_id}_hydrology.json"
    if cached_file.exists():
        return Response(cached_file.read_bytes(), mimetype="application/json")
    terrain = load_site_terrain(site_id)
    return jsonify(terrain["hydro"])


@app.get("/api/sites/<site_id>/overlay/<mode>.png")
def get_overlay_png(site_id: str, mode: str) -> tuple[Response, int] | Response:
    if not _get_site_or_404(site_id) or mode not in ("relief", "hand"):
        return jsonify({"error": "Invalid site or overlay mode"}), 404
    cached_png = DATA_DIR / "rasters" / f"{site_id}_{mode}.png"
    if cached_png.exists():
        return Response(cached_png.read_bytes(), mimetype="image/png")
    png_bytes, _ = render_overlay_png(site_id, mode=mode)
    return Response(png_bytes, mimetype="image/png")


@app.get("/api/sites/<site_id>/cross-section")
@app.get("/api/sites/<site_id>/cross_section")
def get_cross_section(site_id: str) -> tuple[Response, int] | Response:
    if not _get_site_or_404(site_id):
        return jsonify({"error": "Site not found"}), 404
    tlat = request.args.get("target_lat", type=float)
    tlon = request.args.get("target_lon", type=float)
    tname = request.args.get("target_name", default="Target Waterbody", type=str)
    if tlat is None or tlon is None:
        prox = analyze_waterbody_proximity(site_id, get_parcel(site_id)["geometry"])
        wb = prox["nearest_major_lake"] or prox["nearest_waterbody"] or prox["nearest_drain"]
        if not wb:
            return jsonify({"error": "No nearby water feature found"}), 404
        tlat = wb["closest_point"]["lat"]
        tlon = wb["closest_point"]["lon"]
        tname = wb["name"]
    return jsonify(compute_cross_section(site_id, tlat, tlon, tname))


@app.post("/api/sites/<site_id>/parcel")
def update_parcel(site_id: str) -> tuple[Response, int] | Response:
    if not _get_site_or_404(site_id):
        return jsonify({"error": "Site not found"}), 404
    data = request.get_json(silent=True) or {}
    geom = data.get("geometry")
    if not geom or geom.get("type") != "Polygon" or not geom.get("coordinates"):
        return jsonify({"error": "Payload must include a GeoJSON Polygon geometry"}), 400
    ring = geom["coordinates"][0]
    if len(ring) < 4:
        return jsonify({"error": "Polygon ring must have at least 4 coordinates"}), 400
    if ring[0] != ring[-1]:
        ring.append(ring[0])
    saved = save_parcel(site_id, geom, is_custom=True, label=data.get("label", "Client Survey Boundary"))
    prox = analyze_waterbody_proximity(site_id, saved["geometry"])
    stats = analyze_parcel_geometry(site_id, saved["geometry"], surge_m=float(data.get("surge_m", 1.5)))
    return jsonify({"parcel": saved, "parcel_stats": stats, "buffer_compliance": prox["buffer_compliance"]})


@app.delete("/api/sites/<site_id>/parcel")
def reset_parcel(site_id: str) -> tuple[Response, int] | Response:
    site = _get_site_or_404(site_id)
    if not site:
        return jsonify({"error": "Site not found"}), 404
    geom = default_parcel_polygon(site["lat"], site["lon"], site.get("default_parcel_radius_m", 90))
    saved = save_parcel(site_id, geom, is_custom=False, label="Default Survey Envelope (Editable)")
    prox = analyze_waterbody_proximity(site_id, saved["geometry"])
    stats = analyze_parcel_geometry(site_id, saved["geometry"], surge_m=1.5)
    return jsonify({"parcel": saved, "parcel_stats": stats, "buffer_compliance": prox["buffer_compliance"]})


@app.post("/api/sites/<site_id>/thresholds")
def save_thresholds(site_id: str) -> tuple[Response, int] | Response:
    if not _get_site_or_404(site_id):
        return jsonify({"error": "Site not found"}), 404
    payload = request.get_json(silent=True) or {}
    cfg = update_alert_config(site_id, payload)
    tel = compute_site_telemetry_and_risk(site_id, get_parcel(site_id)["geometry"], force_refresh=False)
    return jsonify({"thresholds": cfg, "risk": tel["risk"]})


@app.route("/api/sites/<site_id>/inspections", methods=["GET", "POST"])
def create_inspection(site_id: str) -> tuple[Response, int] | Response:
    if not _get_site_or_404(site_id):
        return jsonify({"error": "Site not found"}), 404
    if request.method == "GET":
        return jsonify({"inspections": list_inspections(site_id)})
    data = request.get_json(silent=True) or {}
    notes = str(data.get("notes", "")).strip()
    if not notes:
        return jsonify({"error": "Inspection notes are required"}), 400
    obs = data.get("observed_water_level_m")
    obs_val = float(obs) if obs not in (None, "") else None
    row = add_inspection(
        site_id=site_id,
        inspector=str(data.get("inspector", "Field Hydrologist")),
        status=str(data.get("status", "Clear")),
        notes=notes,
        observed_water_level_m=obs_val,
    )
    return jsonify({"inspection": row, "inspections": list_inspections(site_id)}), 201


@app.route("/api/sites/<site_id>/checklist", methods=["GET", "POST"])
def toggle_checklist(site_id: str) -> tuple[Response, int] | Response:
    if not _get_site_or_404(site_id):
        return jsonify({"error": "Site not found"}), 404
    if request.method == "GET":
        return jsonify({"checklist": get_checklist(site_id)})
    data = request.get_json(silent=True) or {}
    key = data.get("item_key")
    if not key:
        return jsonify({"error": "item_key is required"}), 400
    items = update_checklist_item(
        site_id=site_id,
        item_key=key,
        completed=bool(data.get("completed", False)),
        reviewer_note=data.get("reviewer_note"),
    )
    return jsonify({"checklist": items})


@app.post("/api/weather/refresh")
def refresh_weather() -> Response:
    data = request.get_json(silent=True) or {}
    target_id = data.get("site_id")
    targets = [s for s in CLIENT_SITES if s["id"] == target_id] if target_id else CLIENT_SITES
    refresh_sites_parallel([s["id"] for s in targets])
    results = {}
    for s in targets:
        sid = s["id"]
        parcel = get_parcel(sid)["geometry"]
        results[sid] = compute_site_telemetry_and_risk(sid, parcel, force_refresh=False)
    return jsonify({"refreshed": list(results.keys()), "telemetry": results})


@app.get("/api/export/portfolio.csv")
def export_portfolio_csv() -> Response:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "Site Code",
            "Site Name",
            "Latitude",
            "Longitude",
            "DEM Elevation (m ASL)",
            "Copernicus Elevation (m ASL)",
            "HAND Freeboard (m)",
            "Terrain Slope (%)",
            "Nearest Waterbody",
            "Waterbody Dist From Center (m)",
            "Waterbody Dist From Parcel (m)",
            "Nearest Drain/Stream",
            "Drain Dist From Parcel (m)",
            "Buffer Compliance",
            "Recommended Min Plinth (m ASL)",
            "24h Forecast Rain (mm)",
            "Risk Score (/100)",
            "Alert Level",
        ]
    )
    for s in CLIENT_SITES:
        sid = s["id"]
        t = load_site_terrain(sid)
        parcel = get_parcel(sid)["geometry"]
        prox = analyze_waterbody_proximity(sid, parcel)
        pstats = analyze_parcel_geometry(sid, parcel, surge_m=1.5)
        tel = compute_site_telemetry_and_risk(sid, parcel)
        nw = prox["nearest_major_lake"] or prox["nearest_waterbody"] or {}
        nd = prox["nearest_drain"] or {}
        writer.writerow(
            [
                s["code"],
                s["name"],
                s["lat"],
                s["lon"],
                t["site_elev_m"],
                tel.get("copernicus_elev_m"),
                t["site_hand_m"],
                t["site_slope_pct"],
                nw.get("name", "N/A"),
                nw.get("distance_from_center_m", ""),
                nw.get("distance_from_parcel_m", ""),
                nd.get("name", "N/A"),
                nd.get("distance_from_parcel_m", ""),
                prox["buffer_compliance"]["status"],
                pstats.get("recommended_min_plinth_m", ""),
                tel["hydro_metrics"]["next_24h_rain_mm"],
                tel["risk"]["score"],
                tel["risk"]["alert_level"],
            ]
        )
    return Response(
        buf.getvalue(),
        mimetype="text/csv",
        headers={"Content-Disposition": "attachment; filename=terraflood_6sites_handover_matrix.csv"},
    )


@app.get("/api/export/sites/<site_id>/contours.geojson")
def export_site_contours_geojson(site_id: str) -> tuple[Response, int] | Response:
    if not _get_site_or_404(site_id):
        return jsonify({"error": "Site not found"}), 404
    interval = max(0.25, min(5.0, float(request.args.get("interval", 1.0))))
    surge = max(0.0, min(8.0, float(request.args.get("surge", 1.5))))
    parcel = get_parcel(site_id)
    contours = generate_elevation_contours(site_id, interval_m=interval, radius_m=1350.0)
    flood = simulate_flood_contours(site_id, surge_m=surge, radius_m=1350.0, parcel_geometry=parcel["geometry"])
    combined = {
        "type": "FeatureCollection",
        "name": f"{site_id}_contours_and_flood_{surge}m",
        "features": [
            {
                "type": "Feature",
                "properties": {"layer": "site_parcel", "label": parcel["label"]},
                "geometry": parcel["geometry"],
            },
            *[{**f, "properties": {**f["properties"], "layer": "elevation_contour"}} for f in contours["features"]],
            *[{**f, "properties": {**f["properties"], "layer": "flood_inundation"}} for f in flood["features"]],
        ],
    }
    return Response(
        json.dumps(combined, indent=2),
        mimetype="application/geo+json",
        headers={"Content-Disposition": f"attachment; filename={site_id}_flood_contours.geojson"},
    )


@app.get("/api/maps/<site_id>.png")
def download_highres_map(site_id: str) -> tuple[Response, int] | Response:
    fname = "portfolio_overview_map.png" if site_id == "portfolio" else f"{site_id}_flood_contour_map.png"
    fpath = MAPS_DIR / fname
    if not fpath.exists():
        fpath = ROOT_DIR / "public" / "maps" / f"{site_id}.png"
    if not fpath.exists():
        fpath = ROOT_DIR / "public" / "maps" / fname
    if not fpath.exists():
        return jsonify({"error": "Generated high-res map not found"}), 404
    return send_file(str(fpath), mimetype="image/png", as_attachment=request.args.get("download") == "1")


@app.get("/maps/<path:filename>")
def serve_maps(filename: str) -> tuple[Response, int] | Response:
    pub_path = ROOT_DIR / "public" / "maps" / filename
    if pub_path.exists():
        return send_file(str(pub_path))
    h_path = ROOT_DIR / "handover_package" / "maps" / filename
    if h_path.exists():
        return send_file(str(h_path))
    if filename.endswith(".png"):
        stem = filename[:-4]
        alt = MAPS_DIR / ("portfolio_overview_map.png" if stem == "portfolio" else f"{stem}_flood_contour_map.png")
        if alt.exists():
            return send_file(str(alt))
    return jsonify({"error": "Map not found"}), 404


@app.get("/overlays/<path:filename>")
def serve_overlays(filename: str) -> tuple[Response, int] | Response:
    pub_path = ROOT_DIR / "public" / "overlays" / filename
    if pub_path.exists():
        return send_file(str(pub_path))
    return jsonify({"error": "Overlay not found"}), 404


@app.get("/data/<path:filename>")
def serve_data(filename: str) -> tuple[Response, int] | Response:
    pub_path = ROOT_DIR / "public" / "data" / filename
    if pub_path.exists():
        return send_file(str(pub_path))
    d_path = ROOT_DIR / "data" / filename
    if d_path.exists():
        return send_file(str(d_path))
    return jsonify({"error": "Data file not found"}), 404


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5050, debug=False)
