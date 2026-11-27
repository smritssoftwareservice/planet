# Client Handover Report — Real Estate Flood Contour & Hydrological Management System

**Project:** TerraFlood GIS (6-Site Greater Bengaluru Portfolio)  
**Deliverable Scope:** High-Resolution Satellite & Topographic Contour Mapping, HAND Flood Inundation Simulation, Waterbody/Rajakaluve Buffer Audit, Live Weather & River Discharge Tracking, and Interactive GIS Web System  
**Primary Elevation Sources:** AWS Terrain-RGB Terrarium Zoom-15 (~4.65 m/px) cross-verified against Copernicus GLO-90 (`Open-Meteo Elevation API`)  
**Hydrology Vector Sources:** OpenStreetMap Waterbodies & Stormwater Drains (Lakes, Ponds, Wetlands, Streams, Rajakaluves)  
**Live Telemetry Sources:** Open-Meteo Weather Forecast API & GloFAS Global Flood Awareness System (`flood-api.open-meteo.com`)

---

## 1. Executive Portfolio Summary Matrix

| Site Code | Real Estate Location | GPS Coordinates | DEM Elev (`m ASL`) | Copernicus (`m ASL`) | HAND Freeboard | Nearest Major Waterbody | Distance (Center) | Nearest Drain / Stream | Buffer Audit Status | Rec. Min Plinth (`m ASL`) | Baseline Risk |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- | :---: | :--- | :--- | :---: | :--- |
| **SITE-01** | Embassy Riverine, Tharahunase | `13.185820, 77.595581` | `925.11` | `923.0` | `+1.68 m` | Tarahunase Lake (`11.12 ha`) | `119.1 m` (W) | Unnamed Stream (`188.2 m`) | **HIGH EXPOSURE · INSIDE PRIMARY BUFFER** | **`928.54`** | **WATCH (`46/100`)** |
| **SITE-02** | Narayanapura, Bettahalasuru | `13.166850, 77.589802` | `919.08` | `918.0` | `+1.95 m` | Thimmasandra Lake (`24.85 ha`) | `208.3 m` (W) | Unnamed Stream (`463.1 m`) | **COMPLIANT · OUTSIDE STATUTORY BUFFERS** | **`921.83`** | **WATCH (`34/100`)** |
| **SITE-03** | Bodana Hosahalli, Hosakote | `12.982240, 77.805136` | `872.23` | `871.0` | `+0.82 m` | Unnamed Lake (`7.38 ha`) | `39.2 m` (NW) | Unnamed Drain (`2,415 m`) | **HIGH EXPOSURE · INSIDE PRIMARY BUFFER** | **`876.09`** | **WARNING (`55/100`)** |
| **SITE-04** | Embassy Business Hub, Yelahanka | `13.111776, 77.600625` | `906.01` | `901.0` | `+4.20 m` | Yelahanka Lake (`96.8 ha`) | `68.2 m` (W) | Unnamed Stream (`104.9 m`) | **HIGH EXPOSURE · INSIDE PRIMARY BUFFER** | **`906.61`** | **WATCH (`32/100`)** |
| **SITE-05** | Embassy Springs, Nagamangala | `13.211510, 77.618335` | `929.57` | `929.0` | `+13.20 m` | Unnamed Lake (`4.29 ha` valley; `0.37 ha` ridge pond at `496.2 m`) | `634.5 m` (NW) | Unnamed Stream (`2,062 m`) | **COMPLIANT · OUTSIDE STATUTORY BUFFERS** | **`930.17`** | **NORMAL (`12/100`)** |
| **SITE-06** | Bandikodigehalli, SH-104 | `13.168496, 77.690543` | `896.57` | `896.0` | `+6.46 m` | Unnamed Wetland / Pond (`0.42 ha`) | `388.2 m` (NE) | Unnamed Drain (`581.4 m`) | **COMPLIANT · OUTSIDE STATUTORY BUFFERS** | **`897.17`** | **NORMAL (`11/100`)** |

> [!NOTE]
> Buffer audits above use the default ~`180 m × 150 m` survey envelope around each site coordinate. Use the **"Draw Plot Boundary"** tool or upload your exact surveyed parcel GeoJSON in the live TerraFlood GIS app to recompute exact boundary-to-waterbody setback distances and plot flood percentages.

---

## 2. Per-Site Engineering Assessments & Recommendations

### SITE-01 — Embassy Riverine (Tharahunase, Yelahanka Taluk)
- **Coordinates:** `13.185820, 77.595581` | **Ground Elevation:** `925.11 m ASL` | **Slope:** `4.64%`
- **Hydrological Context:** Sits `119.1 m` east of **Tarahunase Lake** (`11.12 ha`, surface datum `~920.63 m ASL`, lake freeboard `+4.48 m`) and `188.2 m` south of a mapped stormwater stream. Local HAND margin is `+1.68 m`.
- **Engineering Recommendations:**
  1. Set Finished Floor Level (FFL) / structural plinth at or above **`928.54 m ASL`** (`+3.43 m` above lowest corner / `100-Yr` surge margin).
  2. Demarcate the `30 m` (BDA RMP) and `75 m` (NGT) lake buffer boundaries along the western edge of the layout using revenue survey sketches (Dishaank / RTC verification).
  3. Install perimeter interceptor drains discharging westward via silt-trap chambers toward the existing stream corridor.

### SITE-02 — Narayanapura (Bettahalasuru, Yelahanka Taluk)
- **Coordinates:** `13.166850, 77.589802` | **Ground Elevation:** `919.08 m ASL` | **Slope:** `5.60%`
- **Hydrological Context:** Located `208.3 m` from **Thimmasandra Lake** (`24.85 ha`, surface `~913.98 m ASL`, freeboard `+5.10 m`). Adjacent minor residential ponds uphill do not govern regional flood drainage; regional HAND freeboard is `+1.95 m`.
- **Engineering Recommendations:**
  1. Set minimum structural plinth at **`921.83 m ASL`**.
  2. Maintain positive surface grading (`≥ 1.5%`) draining westward toward the Thimmasandra valley natural gradient and avoid obstructing upland runoff channels entering from the east.

### SITE-03 — Bodana Hosahalli (Hosakote Taluk, East Bengaluru)
- **Coordinates:** `12.982240, 77.805136` | **Ground Elevation:** `872.23 m ASL` | **Slope:** `5.39%`
- **Hydrological Context:** **Highest topological flood exposure in the portfolio.** Situated `39.2 m` southeast of an `Unnamed Lake` (`7.38 ha`, surface `~870.48 m ASL`, freeboard only `+1.75 m`, HAND `+0.82 m`).
- **Engineering Recommendations:**
  1. **Mandatory Plinth & Embankment:** Raise structural plinths to **`≥ 876.09 m ASL`** (`~3.86 m` above lake bed/margin) or restrict low-lying northwestern portions strictly to open landscaped/green setback buffers.
  2. **Statutory Buffer Verification:** Verify exact Full Tank Level (FTL) boundary with revenue village maps before any permanent structure placement within `30 m`–`75 m` of the lake edge.
  3. Construct a dedicated retention swale / flood-relief bund along the NW lake-facing boundary and install a site rain/water-level gauge under active `WARNING` telemetry rules.

### SITE-04 — Embassy Business Hub (Akash Ward, Yelahanka)
- **Coordinates:** `13.111776, 77.600625` | **Ground Elevation:** `906.01 m ASL` | **Slope:** `1.63%`
- **Hydrological Context:** Directly borders **Yelahanka Lake** (`96.8 ha`, `68.2 m` west, surface `~896.04 m ASL`) and sits adjacent to mapped BBMP stormwater drains (`Unnamed Stream 104.9 m`, `BP142A 146.6 m`). Site sits substantially elevated (`+9.97 m` above lake FTL, HAND `+4.20 m`), though gentle `1.63%` site slope requires internal stormwater capture.
- **Engineering Recommendations:**
  1. Set minimum plinth at **`906.61 m ASL`**; maintain basement waterproofing and elevated ramp crests (`+0.45 m` speed-hump threshold) against flash urban runoff along `BP142A` / NH-44 corridors.
  2. Confirm exact edge-of-rajakaluve setbacks (`15 m`–`50 m` depending on drain class and active court/gazette status) along the southern and western edges.

### SITE-05 — Embassy Springs (Nagamangala, Devanahalli Taluk)
- **Coordinates:** `13.211510, 77.618335` | **Ground Elevation:** `929.57 m ASL` | **Slope:** `5.81%`
- **Hydrological Context:** **Lowest topological flood risk in the portfolio.** Positioned on an elevated upland ridge (`HAND +13.20 m`) well above regional valley lakes (`634.5 m`–`1,425 m` away, `+17 m` to `+30 m` below site).
- **Engineering Recommendations:**
  1. Standard minimum plinth **`930.17 m ASL`** (`+0.60 m` local freeboard above finished road grade).
  2. Focus civil drainage design on rainwater harvesting recharge pits and internal storm-drain sizing rather than external lake-overflow protection.

### SITE-06 — Bandikodigehalli (SH-104, Bagalur / Yelahanka Corridor)
- **Coordinates:** `13.168496, 77.690543` | **Ground Elevation:** `896.57 m ASL` | **Slope:** `11.89%`
- **Hydrological Context:** Well-elevated site (`HAND +6.46 m`), `388.2 m` from nearest pond (`+8.56 m` freeboard) and `581.4 m`–`832.1 m` from mapped `Rajakaluve` drains. Outside all statutory lake and drain buffers.
- **Engineering Recommendations:**
  1. Set minimum plinth at **`897.17 m ASL`**.
  2. Because local terrain slope is steeper (`11.89%`), incorporate stepped retaining walls, check-dams / energy dissipators in stormwater channels, and erosion protection along boundary slopes.

---

## 3. Delivered Handover Files & Assets

- **Interactive Web Platform:** `app.py` (launch via `start_app.bat` -> `http://127.0.0.1:5050`)
- **Portfolio Overview Map (220 DPI):** [portfolio_overview_map.png](file:///c:/Users/dell/site/handover_package/maps/portfolio_overview_map.png)
- **High-Resolution Individual Site Flood Contour Maps (240 DPI Satellite + Contours + Flood Zones):**
  - [site_1_flood_contour_map.png](file:///c:/Users/dell/site/handover_package/maps/site_1_flood_contour_map.png)
  - [site_2_flood_contour_map.png](file:///c:/Users/dell/site/handover_package/maps/site_2_flood_contour_map.png)
  - [site_3_flood_contour_map.png](file:///c:/Users/dell/site/handover_package/maps/site_3_flood_contour_map.png)
  - [site_4_flood_contour_map.png](file:///c:/Users/dell/site/handover_package/maps/site_4_flood_contour_map.png)
  - [site_5_flood_contour_map.png](file:///c:/Users/dell/site/handover_package/maps/site_5_flood_contour_map.png)
  - [site_6_flood_contour_map.png](file:///c:/Users/dell/site/handover_package/maps/site_6_flood_contour_map.png)
- **Standalone GIS Exports:**
  - Portfolio Matrix CSV: [portfolio_summary_matrix.csv](file:///c:/Users/dell/site/handover_package/data/portfolio_summary_matrix.csv)
  - Per-Site GeoJSONs (`site_1_contours_and_100yr_flood.geojson` .. `site_6_contours_and_100yr_flood.geojson`) in `handover_package/data/`

---

## 4. Client Operating & Regulatory Disclaimer

1. **Statutory Setback Verification:** OpenStreetMap waterbody boundaries and Terrarium/Copernicus DEMs provide rapid high-resolution engineering screening (`~4.7 m` spatial grid, `±1–3 m` vertical SRTM/Copernicus tolerance). Final RERA/BBMP/BDA building plan sanctions MUST overlay licensed DGPS/Total-Station contour surveys (`0.25 m` vertical tolerance) onto official Karnataka **Dishaank / Village Revenue Survey Maps** for exact Full Tank Level (FTL) and *Rajakaluve* buffer demarcation.
2. **Bengaluru Regulatory Context:** Commercial banks and technical evaluators frequently apply strict **NGT (`75 m` lake)** and **RMP (`30 m` lake / `25–50 m` drain)** benchmarks alongside ongoing High Court proceedings concerning the late-2025 Karnataka Gazette drain-buffer revision (`15 m / 10 m / 5 m`).
