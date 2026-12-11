"""Build rich OpenStreetMap + DEM 3D City Explorer datasets for all 6 PLANET sites
(including Site 4 around 13.1113709, 77.6025738) into public/data/city/site_*_city.json.
Preserves verified OSM tags and distinguishes measured vs estimated heights.
"""

from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from src.hydro_engine import interpolate_grid, load_site_terrain
from src.sites_config import CLIENT_SITES

ROOT_DIR = Path(__file__).resolve().parent.parent
CITY_OUT_DIR = ROOT_DIR / "public" / "data" / "city"

OVERPASS_MIRRORS = [
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
]

ROAD_WIDTH_MAP = {
    "motorway": 12.0,
    "trunk": 10.5,
    "primary": 9.0,
    "secondary": 7.5,
    "tertiary": 6.0,
    "residential": 4.8,
    "unclassified": 4.5,
    "service": 3.4,
    "footway": 2.0,
    "path": 1.8,
    "pedestrian": 3.0,
    "cycleway": 2.2,
}


def _parse_float(val: Any) -> float | None:
    if val is None:
        return None
    try:
        s = str(val).lower().replace("m", "").replace("meters", "").strip()
        return float(s)
    except Exception:
        return None


def _parse_building_meta(tags: dict[str, Any]) -> dict[str, Any]:
    btype = str(tags.get("building") or "yes")
    raw_h = _parse_float(tags.get("height"))
    raw_lvl = _parse_float(tags.get("building:levels"))
    roof_shape = tags.get("roof:shape") or None
    roof_h = _parse_float(tags.get("roof:height")) or (2.2 if roof_shape in ("gabled", "hipped", "pitched", "pyramidal") else 0.0)
    roof_color = tags.get("roof:colour") or tags.get("roof:color") or None
    b_color = tags.get("building:colour") or tags.get("building:color") or None
    b_material = tags.get("building:material") or None

    if raw_h is not None and raw_h > 1.5:
        total_h = min(140.0, raw_h)
        h_source = "measured"
    elif raw_lvl is not None and raw_lvl >= 1:
        total_h = min(140.0, raw_lvl * 3.2)
        h_source = "estimated_levels"
    else:
        default_map = {
            "apartments": 14.5,
            "commercial": 13.0,
            "office": 15.0,
            "industrial": 10.0,
            "warehouse": 9.0,
            "retail": 7.5,
            "school": 10.0,
            "hospital": 16.0,
            "house": 6.5,
            "residential": 7.0,
            "villa": 6.8,
        }
        total_h = default_map.get(btype.lower(), 7.5)
        h_source = "estimated_default"

    wall_h = max(2.5, total_h - (roof_h if roof_shape else 0.0))
    return {
        "building": btype,
        "height": round(total_h, 2),
        "wall_height": round(wall_h, 2),
        "height_source": h_source,
        "levels": int(raw_lvl) if raw_lvl is not None else None,
        "roof_shape": roof_shape,
        "roof_height": round(roof_h, 2) if roof_shape else None,
        "roof_color": roof_color,
        "color": b_color,
        "material": b_material,
    }


def fetch_city_bundle(site_id: str) -> dict[str, Any]:
    t = load_site_terrain(site_id)
    elev, lats, lons = t["elev"], t["lats"], t["lons"]
    west, south, east, north = float(lons[0]), float(lats[0]), float(lons[-1]), float(lats[-1])

    query = (
        f"[out:json][timeout:45];("
        f'way["building"]({south},{west},{north},{east});'
        f'way["highway"]({south},{west},{north},{east});'
        f'way["railway"]({south},{west},{north},{east});'
        f'node["natural"="tree"]({south},{west},{north},{east});'
        f'way["leisure"~"park|garden|pitch"]({south},{west},{north},{east});'
        f'way["landuse"~"residential|commercial|industrial|forest|grass|meadow|orchard|farmland"]({south},{west},{north},{east});'
        f'way["natural"~"wood|water|wetland"]({south},{west},{north},{east});'
        f");out body;>;out skel qt;"
    )

    payload = None
    for mirror in OVERPASS_MIRRORS:
        try:
            data = urllib.parse.urlencode({"data": query}).encode("utf-8")
            req = urllib.request.Request(mirror, data=data, headers={"User-Agent": "PLANET-3DCityExplorer/1.0"})
            with urllib.request.urlopen(req, timeout=45) as resp:
                if resp.status == 200:
                    payload = json.loads(resp.read().decode("utf-8"))
                    break
        except Exception as exc:
            print(f"[{site_id}] Overpass {mirror} error: {exc}")
            time.sleep(1.0)

    buildings: list[dict[str, Any]] = []
    rooftops: list[dict[str, Any]] = []
    roads: list[dict[str, Any]] = []
    bridges: list[dict[str, Any]] = []
    railways: list[dict[str, Any]] = []
    trees: list[dict[str, Any]] = []
    parks: list[dict[str, Any]] = []
    landuse: list[dict[str, Any]] = []
    water: list[dict[str, Any]] = []

    if payload and "elements" in payload:
        nodes: dict[int, tuple[float, float]] = {}
        for el in payload["elements"]:
            if el.get("type") == "node":
                lon_n, lat_n = round(el["lon"], 6), round(el["lat"], 6)
                nodes[el["id"]] = (lon_n, lat_n)
                tags = el.get("tags") or {}
                if tags.get("natural") == "tree":
                    r = 0.000032
                    trees.append({
                        "type": "Feature",
                        "properties": {"id": el["id"], "h": 6.5, "c": "#4d6e32"},
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": [[
                                [lon_n - r, lat_n - r * 0.5],
                                [lon_n, lat_n - r],
                                [lon_n + r, lat_n - r * 0.5],
                                [lon_n + r, lat_n + r * 0.5],
                                [lon_n, lat_n + r],
                                [lon_n - r, lat_n + r * 0.5],
                                [lon_n - r, lat_n - r * 0.5],
                            ]],
                        },
                    })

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
                meta = _parse_building_meta(tags)
                props = {
                    "id": el["id"],
                    "name": tags.get("name") or None,
                    "ground_elev": round(g_elev, 2),
                    "lon": round(cx, 6),
                    "lat": round(cy, 6),
                    **meta,
                }
                buildings.append({
                    "type": "Feature",
                    "properties": props,
                    "geometry": {"type": "Polygon", "coordinates": [coords]},
                })
                if meta["roof_shape"]:
                    rooftops.append({
                        "type": "Feature",
                        "properties": {
                            "id": el["id"],
                            "wall_height": meta["wall_height"],
                            "height": meta["height"],
                            "roof_shape": meta["roof_shape"],
                            "roof_color": meta["roof_color"] or "#d9cbb8",
                        },
                        "geometry": {"type": "Polygon", "coordinates": [coords]},
                    })
            elif "highway" in tags:
                hw = str(tags.get("highway"))
                feat = {
                    "type": "Feature",
                    "properties": {
                        "id": el["id"],
                        "name": tags.get("name") or None,
                        "highway": hw,
                        "width": ROAD_WIDTH_MAP.get(hw, 4.5),
                        "tunnel": tags.get("tunnel") == "yes",
                    },
                    "geometry": {"type": "LineString", "coordinates": coords},
                }
                if tags.get("bridge") == "yes":
                    bridges.append(feat)
                else:
                    roads.append(feat)
            elif "railway" in tags:
                railways.append({
                    "type": "Feature",
                    "properties": {"id": el["id"], "railway": tags.get("railway")},
                    "geometry": {"type": "LineString", "coordinates": coords},
                })
            elif len(coords) >= 4:
                if coords[0] != coords[-1]:
                    coords.append(coords[0])
                if tags.get("natural") == "water":
                    water.append({
                        "type": "Feature",
                        "properties": {"id": el["id"], "name": tags.get("name") or "Waterbody"},
                        "geometry": {"type": "Polygon", "coordinates": [coords]},
                    })
                elif tags.get("leisure") in ("park", "garden", "pitch") or tags.get("natural") in ("wood", "wetland") or tags.get("landuse") in ("forest", "grass", "meadow", "orchard"):
                    parks.append({
                        "type": "Feature",
                        "properties": {"id": el["id"], "name": tags.get("name") or None, "class": tags.get("landuse") or tags.get("natural") or tags.get("leisure")},
                        "geometry": {"type": "Polygon", "coordinates": [coords]},
                    })
                elif "landuse" in tags:
                    landuse.append({
                        "type": "Feature",
                        "properties": {"id": el["id"], "landuse": tags.get("landuse")},
                        "geometry": {"type": "Polygon", "coordinates": [coords]},
                    })

    return {
        "site_id": site_id,
        "source": "OpenStreetMap (ODbL) + Terrarium DEM",
        "buildings": {"type": "FeatureCollection", "features": buildings},
        "rooftops": {"type": "FeatureCollection", "features": rooftops},
        "roads": {"type": "FeatureCollection", "features": roads},
        "bridges": {"type": "FeatureCollection", "features": bridges},
        "railways": {"type": "FeatureCollection", "features": railways},
        "trees": {"type": "FeatureCollection", "features": trees},
        "parks": {"type": "FeatureCollection", "features": parks},
        "landuse": {"type": "FeatureCollection", "features": landuse},
        "water": {"type": "FeatureCollection", "features": water},
    }


def main() -> None:
    CITY_OUT_DIR.mkdir(parents=True, exist_ok=True)
    for site in CLIENT_SITES:
        sid = site["id"]
        print(f"Building 3D City Explorer bundle for {sid}...")
        bundle = fetch_city_bundle(sid)
        out_path = CITY_OUT_DIR / f"{sid}_city.json"
        out_path.write_text(json.dumps(bundle, separators=(",", ":")), encoding="utf-8")
        print(
            f"  {out_path.name}: buildings={len(bundle['buildings']['features'])}, "
            f"rooftops={len(bundle['rooftops']['features'])}, roads={len(bundle['roads']['features'])}, "
            f"bridges={len(bundle['bridges']['features'])}, railways={len(bundle['railways']['features'])}, "
            f"parks={len(bundle['parks']['features'])}, trees={len(bundle['trees']['features'])}"
        )


if __name__ == "__main__":
    main()
