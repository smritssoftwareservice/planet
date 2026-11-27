"""Canonical site definitions and regulatory buffer constants for the 6 client real-estate sites."""

CLIENT_SITES = [
    {
        "id": "site_1",
        "code": "SITE-01",
        "name": "Site 1 — Embassy Riverine (Tharahunase)",
        "short_name": "Site 1 · Tharahunase",
        "lat": 13.185819982286683,
        "lon": 77.59558141688481,
        "corridor": "North Bengaluru · Yelahanka Taluk",
        "asset_type": "Residential / Villa Enclave",
        "default_parcel_radius_m": 90,
    },
    {
        "id": "site_2",
        "code": "SITE-02",
        "name": "Site 2 — Narayanapura (Bettahalasuru)",
        "short_name": "Site 2 · Bettahalasuru",
        "lat": 13.166850,
        "lon": 77.589802,
        "corridor": "North Bengaluru · Bettahalasuru / NH-44",
        "asset_type": "Residential / Mixed-Use Plot",
        "default_parcel_radius_m": 90,
    },
    {
        "id": "site_3",
        "code": "SITE-03",
        "name": "Site 3 — Bodana Hosahalli (Hosakote)",
        "short_name": "Site 3 · Bodana Hosahalli",
        "lat": 12.982240479958419,
        "lon": 77.8051357465488,
        "corridor": "East Bengaluru · Hosakote / Whitefield Ext.",
        "asset_type": "Plotted Development / Township",
        "default_parcel_radius_m": 100,
    },
    {
        "id": "site_4",
        "code": "SITE-04",
        "name": "Site 4 — Embassy Business Hub (Yelahanka)",
        "short_name": "Site 4 · Yelahanka Hub",
        "lat": 13.111776,
        "lon": 77.600625,
        "corridor": "North Bengaluru · Yelahanka / Akash Ward",
        "asset_type": "Commercial / Mixed Real Estate",
        "default_parcel_radius_m": 95,
    },
    {
        "id": "site_5",
        "code": "SITE-05",
        "name": "Site 5 — Embassy Springs (Nagamangala)",
        "short_name": "Site 5 · Nagamangala",
        "lat": 13.211509971313811,
        "lon": 77.61833500695299,
        "corridor": "North Bengaluru · Devanahalli / Airport Corridor",
        "asset_type": "Integrated Township / Residential",
        "default_parcel_radius_m": 110,
    },
    {
        "id": "site_6",
        "code": "SITE-06",
        "name": "Site 6 — Bandikodigehalli (SH-104)",
        "short_name": "Site 6 · Bandikodigehalli",
        "lat": 13.168496,
        "lon": 77.690543,
        "corridor": "North-East Bengaluru · Bagalur / SH-104",
        "asset_type": "Residential / Commercial Land Parcel",
        "default_parcel_radius_m": 95,
    },
]

# Regulatory reference buffer thresholds (Bengaluru Real Estate Due Diligence)
BUFFER_NORMS = {
    "lake_rmp_m": 30.0,        # BDA RMP 2015 Full Tank Level buffer
    "lake_ngt_m": 75.0,        # NGT strict wetland/lake benchmark used by banks
    "drain_primary_rmp_m": 50.0,
    "drain_secondary_rmp_m": 25.0,
    "drain_tertiary_rmp_m": 15.0,
    "drain_gazette_2025_primary_m": 15.0,
    "drain_gazette_2025_secondary_m": 10.0,
    "drain_gazette_2025_tertiary_m": 5.0,
}

# Standard hydrological storm/flood surge presets (meters above local waterbody level)
FLOOD_SCENARIOS = [
    {"id": "baseline", "label": "Dry / Normal FTL", "surge_m": 0.0, "return_period": "Baseline", "description": "Normal Full Tank Level / baseline channel stage"},
    {"id": "10yr", "label": "10-Yr Monsoon (+0.8m)", "surge_m": 0.8, "return_period": "10-Year", "description": "Heavy seasonal monsoon runoff surge"},
    {"id": "25yr", "label": "25-Yr Storm (+1.5m)", "surge_m": 1.5, "return_period": "25-Year", "description": "Severe urban storm & lake surplus overflow"},
    {"id": "50yr", "label": "50-Yr Flood (+2.5m)", "surge_m": 2.5, "return_period": "50-Year", "description": "Extreme cloudburst / multi-lake cascade surge"},
    {"id": "100yr", "label": "100-Yr PMF (+4.0m)", "surge_m": 4.0, "return_period": "100-Year", "description": "Probable maximum design flood benchmark"},
]
