#!/usr/bin/env python3
"""Precomputes static layers and overlays for all 6 sites to enable sub-20ms real-time GIS rendering on Vercel CDN."""

import json
import shutil
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

from src.hydro_engine import (
    generate_elevation_contours,
    load_site_terrain,
    simulate_flood_contours,
)
from src.sites_config import CLIENT_SITES

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
PUBLIC_DIR = ROOT_DIR / "public"
OVERLAYS_DIR = PUBLIC_DIR / "overlays"
LAYERS_DIR = PUBLIC_DIR / "data" / "layers"

def main():
    OVERLAYS_DIR.mkdir(parents=True, exist_ok=True)
    LAYERS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Copy pre-rendered rasters into public/overlays/
    raster_dir = DATA_DIR / "rasters"
    if raster_dir.exists():
        for f in raster_dir.glob("*.png"):
            dest = OVERLAYS_DIR / f.name
            shutil.copy2(f, dest)
            print(f"Copied overlay: {f.name} -> {dest}")

    # 2. Precompute layers for all sites
    sites = [s["id"] for s in CLIENT_SITES]
    for site_id in sites:
        print(f"Generating static layers for {site_id}...")

        # Hydrology (lakes & drains)
        terrain = load_site_terrain(site_id)
        hydro = terrain.get("hydro", {"type": "FeatureCollection", "features": []})
        hydro_file = LAYERS_DIR / f"{site_id}_hydrology.json"
        with open(hydro_file, "w", encoding="utf-8") as fp:
            json.dump(hydro, fp, separators=(",", ":"))
        print(f"  Saved {hydro_file.name} ({len(hydro.get('features', []))} features, {hydro_file.stat().st_size / 1024:.1f} KB)")

        # Contours (1.0m default interval)
        contours = generate_elevation_contours(site_id, interval_m=1.0, radius_m=1300)
        contour_file = LAYERS_DIR / f"{site_id}_contours.json"
        with open(contour_file, "w", encoding="utf-8") as fp:
            json.dump(contours, fp, separators=(",", ":"))
        print(f"  Saved {contour_file.name} ({len(contours.get('features', []))} features, {contour_file.stat().st_size / 1024:.1f} KB)")

        # Flood zones for common surge levels
        for surge in [0.0, 0.5, 1.0, 1.5, 2.5, 5.0]:
            flood = simulate_flood_contours(site_id, surge_m=surge, radius_m=1300)
            surge_str = f"{surge:.1f}".replace(".", "_")
            flood_file = LAYERS_DIR / f"{site_id}_flood_{surge_str}m.json"
            with open(flood_file, "w", encoding="utf-8") as fp:
                json.dump(flood, fp, separators=(",", ":"))
            if surge == 1.5:
                # Default flood file
                default_flood_file = LAYERS_DIR / f"{site_id}_flood.json"
                with open(default_flood_file, "w", encoding="utf-8") as fp:
                    json.dump(flood, fp, separators=(",", ":"))
        print(f"  Saved flood scenario layers for {site_id}")

    print("All static layers and overlays precomputed successfully!")

if __name__ == "__main__":
    main()
