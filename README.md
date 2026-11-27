# TerraFlood GIS — Real Estate Flood Contour & Hydrological Monitoring System

A complete **Client Handover Flood Management & High-Resolution Contour Mapping System** engineered for six real estate development sites situated near lakes, wetlands, and stormwater drains (rajakaluves) across North & East Bengaluru.

## 1. Covered Real Estate Sites

| Code | Site Name | Latitude | Longitude | Corridor |
| :--- | :--- | :--- | :--- | :--- |
| **SITE-01** | Site 1 — Embassy Riverine (Tharahunase) | `13.185820` | `77.595581` | North Bengaluru · Yelahanka Taluk |
| **SITE-02** | Site 2 — Narayanapura (Bettahalasuru) | `13.166850` | `77.589802` | North Bengaluru · Bettahalasuru / NH-44 |
| **SITE-03** | Site 3 — Bodana Hosahalli (Hosakote) | `12.982240` | `77.805136` | East Bengaluru · Hosakote / Whitefield Ext. |
| **SITE-04** | Site 4 — Embassy Business Hub (Yelahanka) | `13.111776` | `77.600625` | North Bengaluru · Yelahanka / Akash Ward |
| **SITE-05** | Site 5 — Embassy Springs (Nagamangala) | `13.211510` | `77.618335` | North Bengaluru · Devanahalli / Airport Corridor |
| **SITE-06** | Site 6 — Bandikodigehalli (SH-104) | `13.168496` | `77.690543` | North-East Bengaluru · Bagalur / SH-104 |

## 2. Core System Capabilities

1. **High-Resolution Satellite & Terrain Mapping**:
   - Interactive Leaflet GIS workspace with Esri World Imagery (up to zoom 19/20), Hybrid Satellite + Roads, OpenTopoMap, CartoDB Positron Light, and CartoDB DarkMatter base maps.
   - Pre-cached **AWS Terrain-RGB Terrarium z15 DEM** (~4.65 m/pixel spatial grid) cross-checked against **Copernicus GLO-90** (`Open-Meteo Elevation API`).
2. **Vector Elevation & Dynamic Flood Contours (`contourpy`)**:
   - On-the-fly topographic contour lines at `0.5 m`, `1.0 m`, and `2.0 m` intervals with labeled major contours.
   - **Stratified Downslope HAND (Height Above Nearest Drainage)** flood simulation model relative to actual nearby OpenStreetMap lakes, ponds, wetlands, streams, and rajakaluves.
   - Interactive **Flood Surge Slider (`0.0 m` to `+5.0 m`)** and engineering presets (`Dry FTL`, `10-Yr +0.8m`, `25-Yr +1.5m`, `50-Yr +2.5m`, `100-Yr PMF +4.0m`) rendering multi-band depth contours (`0.05–0.5m`, `0.5–1.5m`, `1.5–3.0m`, `>3.0m`).
3. **Waterbody Proximity, Cross-Sections & Regulatory Buffer Audit**:
   - Exact minimum distances from both site center and parcel perimeter to nearby waterbodies and stormwater drains.
   - Interactive **Site → Waterbody Cross-Section Elevation Profile** with dynamic flood-stage overlay.
   - Setback screening against Bengaluru **BDA RMP 2015** (`30 m` lake / `25 m` secondary drain) and **NGT** (`75 m` lake) benchmarks, plus site-specific **Recommended Minimum Plinth Level (m ASL)**.
4. **Live Flood & Weather Tracking**:
   - Live Open-Meteo Forecast (past 72h + 7-day forecast rainfall, hourly rain intensity, `0–7 cm` & `7–28 cm` soil saturation) and **GloFAS River Discharge** (`flood-api.open-meteo.com`).
   - Composite `0–100` Flood Risk Score and configurable alert rules (`NORMAL`, `WATCH`, `WARNING`, `CRITICAL`).
5. **Real Estate Plot Boundary Tool & Handover Operations**:
   - Click directly on satellite imagery to trace exact plot polygons (or upload `.geojson`), persisting to SQLite (`data/terraflood.db`) and recalculating plot elevation range, flood %, cut/fill plinth raise, and buffer compliance.
   - Persistent field inspection logbook, 6-point handover verification checklist, printable Executive Handover Dossier modal (`Print / Save as PDF`), CSV/GeoJSON exports, and 300/240 DPI map sheets.

## 3. Quick Start (Client Launch)

### Option A: One-Click Windows Launch
Double-click `start_app.bat` in `c:\Users\dell\site\`. It launches the server on `http://127.0.0.1:5050` and opens your browser automatically.

### Option B: Manual Command Line
```powershell
cd c:\Users\dell\site
pip install -r requirements.txt
python app.py
```
Then open `http://127.0.0.1:5050`.

### Refreshing Baseline DEM / Hydrology / Print Maps
```powershell
python -m src.fetch_real_data
python -m src.generate_handover_maps
```

## 4. Project Structure

```text
c:\Users\dell\site\
├── app.py                          # Flask REST API & web server (port 5050)
├── start_app.bat                   # One-click Windows client launcher
├── requirements.txt                # Python dependencies
├── README.md                       # System guide & architecture overview
├── src/
│   ├── sites_config.py             # 6 client coordinates, buffer norms & storm scenarios
│   ├── fetch_real_data.py          # Terrarium z15 DEM, OSM Overpass hydrology & Open-Meteo fetcher
│   ├── hydro_engine.py             # DEM despiking, downslope HAND, ContourPy contours & cross-sections
│   ├── weather_service.py          # Live Open-Meteo forecast/GloFAS flood tracker & risk scorer
│   ├── db.py                       # SQLite persistence (parcels, alert thresholds, logs, checklist)
│   └── generate_handover_maps.py   # High-res satellite + contour print map & GeoJSON/CSV exporter
├── templates/
│   └── index.html                  # Main GIS Flood Command Center dashboard
├── static/
│   ├── css/styles.css              # Responsive dark GIS & print-ready report styling
│   └── js/app.js                   # Leaflet GIS layers, flood simulator, Chart.js & parcel drawer
├── data/
│   ├── sites_manifest.json         # Site metadata & DEM summary
│   ├── terraflood.db               # SQLite database (auto-initialized)
│   ├── dem/                        # Compressed z15 DEM grids (.npz)
│   ├── hydrology/                  # Extracted OSM waterbodies & drains (.geojson)
│   ├── weather/                    # Cached Open-Meteo weather & GloFAS snapshots (.json)
│   └── rasters/                    # Cached terrain hillshade & HAND PNG overlays
└── handover_package/
    ├── CLIENT_HANDOVER_REPORT.md   # Formal executive engineering handover dossier
    ├── maps/                       # High-res satellite + flood contour map sheets (.png)
    └── data/                       # Standalone CSV matrix & 100-Yr contour GeoJSON exports
```
