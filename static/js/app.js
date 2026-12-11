/* TerraFlood GIS — User-Friendly Interactive Client Controller */

const DEFAULT_FLOOD_SCENARIOS = [
  { id: "dry", surge_m: 0.0, label: "Dry Baseline" },
  { id: "10yr", surge_m: 0.9, label: "10-Year Surge" },
  { id: "25yr", surge_m: 1.8, label: "25-Year Overflow" },
  { id: "50yr", surge_m: 3.0, label: "50-Year Extreme" },
  { id: "100yr", surge_m: 5.0, label: "100-Year Max" },
];

const state = {
  sites: [],
  activeSiteId: "site_1",
  activeDetail: null,
  activeWaterTarget: null,
  portfolioMode: false,
  siteFilter: "all",
  siteQuery: "",
  surgeM: 1.5,
  contourInterval: 1.0,
  basemap: "satellite",
  is3D: true,
  mapStyleLoaded: false,
  floodScenarios: DEFAULT_FLOOD_SCENARIOS,
  bufferNorms: [],
  layers: {
    contours: true,
    flood: true,
    water: true,
    buffers: true,
    parcel: false,
    relief: false,
    hand: false,
    lakeBuffers: false,
    depressions: false,
    impervious: false,
    sponge: false,
  },
  geoData: {
    water: { type: "FeatureCollection", features: [] },
    contours: { type: "FeatureCollection", features: [] },
    flood: { type: "FeatureCollection", features: [] },
    buffers: { type: "FeatureCollection", features: [] },
    parcel: { type: "FeatureCollection", features: [] },
    connector: { type: "FeatureCollection", features: [] },
    draw: { type: "FeatureCollection", features: [] },
    intelBuffers: { type: "FeatureCollection", features: [] },
    intelDepressions: { type: "FeatureCollection", features: [] },
    intelImpervious: { type: "FeatureCollection", features: [] },
    intelSponge: { type: "FeatureCollection", features: [] },
    overlay: null,
  },
  drawing: false,
  drawPoints: [],
};

let map;
let portfolioMarkers = [];
let waypointMarkers = [];
let waypointPopup = null;
let hoverPopup = null;

let crossSectionChart = null;
let rainfallChart = null;
let dischargeChart = null;
let floodDebounceTimer = null;
let siteRequestCounter = 0;

const EMPTY_FC = { type: "FeatureCollection", features: [] };
const siteDetailCache = new Map();
const layerGeoCache = new Map();
const liveWeatherCache = new Map();
const LIVE_WEATHER_TTL_MS = 5 * 60 * 1000;

const BASEMAPS = {
  satellite: {
    type: "raster",
    tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
    attr: "&copy; Esri World Imagery (3D Terrain + WebGL Sharpen)",
    maxNativeZoom: 18,
    paint: { "raster-contrast": 0.14, "raster-saturation": 0.22, "raster-fade-duration": 0 },
  },
  clarity: {
    type: "raster",
    tiles: ["https://clarity.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
    attr: "&copy; Esri Clarity Sub-Meter Photography",
    maxNativeZoom: 18,
    paint: { "raster-contrast": 0.14, "raster-saturation": 0.16, "raster-fade-duration": 0 },
  },
  google: {
    type: "raster",
    tiles: [
      "https://mt0.google.com/vt/lyrs=s&x={x}&y={y}&z={z}",
      "https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}",
      "https://mt2.google.com/vt/lyrs=s&x={x}&y={y}&z={z}",
      "https://mt3.google.com/vt/lyrs=s&x={x}&y={y}&z={z}",
    ],
    attr: "&copy; Google Satellite (Deep Optical 3D)",
    maxNativeZoom: 21,
    paint: { "raster-contrast": 0.10, "raster-saturation": 0.14, "raster-fade-duration": 0 },
  },
  hybrid: {
    type: "raster",
    tiles: [
      "https://mt0.google.com/vt/lyrs=y&x={x}&y={y}&z={z}",
      "https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}",
      "https://mt2.google.com/vt/lyrs=y&x={x}&y={y}&z={z}",
      "https://mt3.google.com/vt/lyrs=y&x={x}&y={y}&z={z}",
    ],
    attr: "&copy; Google Hybrid Imagery &amp; Roads",
    maxNativeZoom: 21,
    paint: { "raster-contrast": 0.08, "raster-saturation": 0.12, "raster-fade-duration": 0 },
  },
  osm: {
    type: "raster",
    tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
    attr: "&copy; OpenStreetMap contributors",
    maxNativeZoom: 19,
    paint: { "raster-fade-duration": 0 },
  },
  topo: {
    type: "raster",
    tiles: [
      "https://a.tile.opentopomap.org/{z}/{x}/{y}.png",
      "https://b.tile.opentopomap.org/{z}/{x}/{y}.png",
      "https://c.tile.opentopomap.org/{z}/{x}/{y}.png",
    ],
    attr: "&copy; OpenTopoMap (CC-BY-SA)",
    maxNativeZoom: 17,
    paint: { "raster-contrast": 0.06, "raster-fade-duration": 0 },
  },
  light: {
    type: "styleUrl",
    styleUrl: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
  },
  dark: {
    type: "styleUrl",
    styleUrl: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
  },
  f4map: {
    type: "styleUrl",
    styleUrl: "https://tiles.openfreemap.org/styles/liberty",
  },
};

function buildMapLibreStyle(key) {
  const cfg = BASEMAPS[key] || BASEMAPS.satellite;
  if (cfg.type === "styleUrl") return cfg.styleUrl;
  return {
    version: 8,
    glyphs: "https://tiles.basemaps.cartocdn.com/fonts/{fontstack}/{range}.pbf",
    sources: {
      "base-raster": {
        type: "raster",
        tiles: cfg.tiles,
        tileSize: 256,
        maxzoom: cfg.maxNativeZoom || 18,
        attribution: cfg.attr || "",
      },
    },
    layers: [
      {
        id: "base-raster-layer",
        type: "raster",
        source: "base-raster",
        minzoom: 0,
        maxzoom: 22,
        paint: cfg.paint || {},
      },
    ],
  };
}

function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function badgeClassForAlert(level) {
  const l = String(level || "").toUpperCase();
  if (l === "CRITICAL") return "badge-critical";
  if (l === "WARNING") return "badge-warning-high";
  if (l === "WATCH") return "badge-watch";
  return "badge-normal";
}

function colorForAlertDot(level) {
  const l = String(level || "").toUpperCase();
  if (l === "CRITICAL") return "#E11D48";
  if (l === "WARNING") return "#D99B43";
  if (l === "WATCH") return "#8EB3B3";
  return "#2CEAD9";
}

function badgeClassForTier(tier) {
  if (tier === "critical") return "badge-critical";
  if (tier === "warning") return "badge-watch";
  return "badge-safe";
}

function plainBufferLabel(tier) {
  if (tier === "critical") return "Within 30m Buffer";
  if (tier === "warning") return "Buffer Caution";
  return "Setbacks Clear";
}

function siteTakeaway(site) {
  const tier = site.buffer_compliance?.tier;
  const hand = Number(site.site_hand_m ?? 0);
  if (tier === "critical" && hand < 1.5) {
    return { text: `Near water + low ${hand.toFixed(1)}m margin`, cls: "is-critical" };
  }
  if (tier === "critical") {
    return { text: "Crosses 30m lake/drain setback", cls: "is-critical" };
  }
  if (tier === "warning") {
    return { text: "Within 75m NGT caution zone", cls: "is-caution" };
  }
  if (hand < 2.0) {
    return { text: `Moderate +${hand.toFixed(1)}m flood margin`, cls: "is-caution" };
  }
  return { text: `High ground (+${hand.toFixed(1)}m above drain)`, cls: "is-safe" };
}

function formatSyncTime(isoStr) {
  if (!isoStr) return "Time unavailable";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, opts);
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data && data.error) msg = data.error;
    } catch {
      try {
        const txt = await res.text();
        if (txt) msg = txt;
      } catch {}
    }
    throw new Error(msg);
  }
  const text = await res.text();
  if (!text || text.trim().startsWith("<")) {
    throw new Error(`Received HTML instead of JSON from ${url}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid JSON from ${url}: ${err.message}`);
  }
}

let toastTimer = null;
function showToast(msg, isError = false) {
  const pill = document.getElementById("toast-pill");
  if (!pill) return;
  pill.textContent = msg;
  pill.classList.toggle("is-error", isError);
  pill.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => pill.classList.remove("show"), isError ? 3800 : 2800);
}

function animateNumber(el, target, suffix = "", decimals = 1, duration = 200) {
  if (!el) return;
  if (el._rafId) {
    cancelAnimationFrame(el._rafId);
    el._rafId = null;
  }
  const startVal = parseFloat(el.dataset.numVal ?? target) || 0;
  const diff = target - startVal;
  if (Math.abs(diff) < 0.001 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    el.dataset.numVal = target;
    el.textContent = `${target.toFixed(decimals)}${suffix}`;
    return;
  }
  const t0 = performance.now();
  function step(now) {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    const cur = startVal + diff * eased;
    el.textContent = `${cur.toFixed(decimals)}${suffix}`;
    if (p < 1) {
      el._rafId = requestAnimationFrame(step);
    } else {
      el.dataset.numVal = target;
      el._rafId = null;
    }
  }
  el._rafId = requestAnimationFrame(step);
}

function syncBackdropState() {
  const ws = document.getElementById("workspace");
  const leftOpen = !ws.classList.contains("left-collapsed");
  const rightOpen = ws.classList.contains("right-open");
  ws.classList.toggle("has-drawer-open", window.innerWidth <= 780 && (leftOpen || rightOpen));
}

function setLeftSidebarOpen(open) {
  const ws = document.getElementById("workspace");
  const leftSidebarEl = document.getElementById("left-sidebar");
  const btn = document.getElementById("btn-toggle-left");
  if (open && window.innerWidth <= 780) {
    setRightSidebarOpen(false);
  }
  ws.classList.toggle("left-collapsed", !open);
  if (leftSidebarEl) {
    leftSidebarEl.inert = !open;
    leftSidebarEl.setAttribute("aria-hidden", String(!open));
  }
  if (btn) {
    btn.classList.toggle("is-open", open);
    btn.setAttribute("aria-expanded", String(open));
  }
  syncBackdropState();
}

function setRightSidebarOpen(open) {
  const ws = document.getElementById("workspace");
  const rightSidebarEl = document.getElementById("right-sidebar");
  const btnToggleRight = document.getElementById("btn-toggle-right");
  if (open && window.innerWidth <= 780) {
    setLeftSidebarOpen(false);
  }
  rightSidebarEl.classList.toggle("open", open);
  rightSidebarEl.inert = !open;
  rightSidebarEl.setAttribute("aria-hidden", String(!open));
  ws.classList.toggle("right-open", open);
  if (btnToggleRight) {
    btnToggleRight.classList.toggle("active", open);
    btnToggleRight.setAttribute("aria-expanded", String(open));
  }
  if (open) {
    const activeTab = document.querySelector(".tab-btn.active");
    requestAnimationFrame(() => updateTabIndicator(activeTab));
  }
  syncBackdropState();
}

function switchInspectorTab(tabKey) {
  let activeBtn = null;
  document.querySelectorAll(".tab-btn").forEach((b) => {
    const active = b.dataset.tab === tabKey;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
    if (active) activeBtn = b;
  });
  document.querySelectorAll(".tab-pane").forEach((p) => {
    p.classList.toggle("active", p.id === `tab-${tabKey}`);
  });
  updateTabIndicator(activeBtn);

  if (tabKey === "weather" || tabKey === "live") {
    const renderCharts = () => {
      if (rainfallChart) {
        try { rainfallChart.resize(); } catch {}
      }
      if (dischargeChart) {
        try { dischargeChart.resize(); } catch {}
      }
      if (state.activeDetail?.telemetry) {
        renderWeatherCharts(state.activeDetail.telemetry);
      }
      if (state.activeDetail) {
        fetchLiveWeatherForSite(state.activeDetail, false);
      }
    };
    requestAnimationFrame(renderCharts);
    setTimeout(renderCharts, 50);
  } else if (tabKey === "overview" || tabKey === "terrain") {
    requestAnimationFrame(() => {
      if (crossSectionChart) {
        try { crossSectionChart.resize(); } catch {}
      }
      if (state.activeDetail?.cross_section) {
        const defaultTarget = state.activeDetail.proximity?.nearest_major_lake || state.activeDetail.proximity?.nearest_waterbody || state.activeDetail.proximity?.nearest_drain;
        const pt = state.activeWaterTarget?.pt || (defaultTarget ? defaultTarget.closest_point : null);
        renderCrossSectionChart(state.activeDetail.cross_section, pt);
      }
    });
  }
}

function updateTabIndicator(btn) {
  const ind = document.getElementById("inspector-tab-indicator");
  const nav = ind?.parentElement;
  if (!ind || !nav || !btn) return;
  const w = btn.offsetWidth;
  const x = btn.offsetLeft - 10;
  if (w > 0) {
    ind.style.width = `${w}px`;
    ind.style.transform = `translate3d(${x}px, 0, 0)`;
  }
}

function flyToWithRailOffset(lat, lon, zoom = 16) {
  if (!map || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
  const ws = document.getElementById("workspace");
  const isMobile = !ws || window.innerWidth <= 780;
  const leftOpen = !isMobile && !ws.classList.contains("left-collapsed");
  const rightOpen = !isMobile && ws.classList.contains("right-open") && window.innerWidth > 1180;
  const padding = isMobile
    ? { top: 64, bottom: 132, left: 16, right: 16 }
    : {
        top: 72,
        bottom: 132,
        left: leftOpen ? (window.innerWidth <= 1180 ? 305 : 336) : (window.innerWidth >= 1100 ? 286 : 24),
        right: rightOpen ? 426 : (window.innerWidth >= 1100 ? 286 : 24),
      };
  const noMotion = prefersReducedMotion();
  const c = map.getCenter();
  const distDeg = Math.hypot(lon - c.lng, lat - c.lat);
  const camOpts = {
    center: [lon, lat],
    zoom,
    pitch: state.is3D ? 45 : 0,
    bearing: state.is3D ? 15 : 0,
    padding,
    essential: true,
  };
  if (noMotion || distDeg < 0.08) {
    map.easeTo({ ...camOpts, duration: noMotion ? 0 : 420 });
  } else {
    map.flyTo({ ...camOpts, curve: 1.0, speed: 2.4, maxDuration: 520 });
  }
}

function getHoverPopup() {
  if (!hoverPopup && typeof maplibregl !== "undefined") {
    hoverPopup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      className: "tf-hover-popup",
      offset: 10,
    });
  }
  return hoverPopup;
}

function desiredHillshadeExaggeration() {
  if (state.layers.relief) return 0.65;
  return state.is3D ? 0.30 : 0.12;
}

function syncOverlayImageLayer() {
  if (!map || !state.mapStyleLoaded) return;
  const ov = state.geoData.overlay;
  try {
    if (map.getLayer("hillshade-3d")) {
      map.setPaintProperty("hillshade-3d", "hillshade-exaggeration", desiredHillshadeExaggeration());
    }
    if (!ov || !ov.url || !ov.coordinates) {
      if (map.getLayer("overlay-raster-layer")) map.removeLayer("overlay-raster-layer");
      if (map.getSource("overlay-raster-source")) map.removeSource("overlay-raster-source");
      return;
    }
    const existingSrc = map.getSource("overlay-raster-source");
    if (existingSrc && typeof existingSrc.updateImage === "function") {
      existingSrc.updateImage({ url: ov.url, coordinates: ov.coordinates });
      if (map.getLayer("overlay-raster-layer")) {
        map.setLayoutProperty("overlay-raster-layer", "visibility", "visible");
      }
      return;
    }
    if (map.getLayer("overlay-raster-layer")) map.removeLayer("overlay-raster-layer");
    if (map.getSource("overlay-raster-source")) map.removeSource("overlay-raster-source");
    const beforeId = map.getLayer("water-fill") ? "water-fill" : undefined;
    map.addSource("overlay-raster-source", {
      type: "image",
      url: ov.url,
      coordinates: ov.coordinates,
    });
    map.addLayer(
      {
        id: "overlay-raster-layer",
        type: "raster",
        source: "overlay-raster-source",
        paint: { "raster-opacity": 0.78, "raster-fade-duration": 0 },
      },
      beforeId
    );
  } catch (err) {
    console.warn("Overlay raster layer sync error:", err);
  }
}

function setMapLayersVisibility(layerIds, visible) {
  if (!map || !state.mapStyleLoaded) return;
  const vis = visible ? "visible" : "none";
  for (const id of layerIds) {
    if (map.getLayer(id)) {
      map.setLayoutProperty(id, "visibility", vis);
    }
  }
}

function syncAllLayerVisibilities() {
  if (!map || !state.mapStyleLoaded) return;
  setMapLayersVisibility(["contours-minor", "contours-major", "contours-labels"], state.layers.contours);
  setMapLayersVisibility(["flood-fill"], state.layers.flood);
  setMapLayersVisibility(["water-fill", "water-outline", "water-line"], state.layers.water);
  setMapLayersVisibility(["buffers-line"], state.layers.buffers);
  setMapLayersVisibility(["parcel-fill", "parcel-outline"], state.layers.parcel);
  setMapLayersVisibility(["parcel-extrusion"], state.layers.parcel && state.is3D);
  setMapLayersVisibility(["intel-buffers-fill", "intel-buffers-line"], state.layers.lakeBuffers);
  setMapLayersVisibility(["intel-depressions-fill"], state.layers.depressions);
  setMapLayersVisibility(["intel-impervious-fill"], state.layers.impervious);
  setMapLayersVisibility(["intel-sponge-fill"], state.layers.sponge);
  if (map.getLayer("hillshade-3d")) {
    map.setPaintProperty("hillshade-3d", "hillshade-exaggeration", desiredHillshadeExaggeration());
  }
}

function bindLayerHoverEvents() {
  if (!map || map._tfHoverBound) return;
  map._tfHoverBound = true;
  const hoverSpecs = [
    {
      layer: "flood-fill",
      html: (p) => `Flood Depth: <strong>${escapeHtml(p?.label || "Flooded")}</strong>`,
    },
    {
      layer: "water-fill",
      html: (p) => `<strong>${escapeHtml(p?.name || "Waterbody")}</strong><br/>Type: ${escapeHtml(p?.kind || "Lake")}`,
    },
    {
      layer: "intel-buffers-fill",
      html: (p) => `<strong>${escapeHtml(p?.label || "Statutory Flood Buffer")}</strong><br/>Source: OSM + DEM`,
    },
    {
      layer: "intel-depressions-fill",
      html: (p) => `<strong>${escapeHtml(p?.label || "Depression Sink")}</strong><br/>Waterlogging risk pocket`,
    },
    {
      layer: "intel-impervious-fill",
      html: (p) => `<strong>${escapeHtml(p?.name || "Built-up Zone")}</strong><br/>High-runoff surface (${escapeHtml(p?.class || "urban")})`,
    },
    {
      layer: "intel-sponge-fill",
      html: (p) => `<strong>${escapeHtml(p?.name || "Green Sponge")}</strong><br/>Pervious absorption (${escapeHtml(p?.class || "natural")})`,
    },
    {
      layer: "water-line",
      html: (p) => `<strong>${escapeHtml(p?.name || "Storm Drain")}</strong><br/>Type: ${escapeHtml(p?.kind || "Drain")}`,
    },
    {
      layer: "contours-major",
      html: (p) => `Contour: <strong>${escapeHtml(p?.elevation_m ?? "—")} m ASL</strong>`,
    },
    {
      layer: "parcel-outline",
      html: () => {
        const d = state.activeDetail;
        return `${escapeHtml(d?.parcel?.label || "Plot Boundary")} (${d?.parcel_stats?.area_m2 ?? "—"} m²)`;
      },
    },
  ];
  let hoverRaf = 0;
  let pendingHover = null;
  for (const spec of hoverSpecs) {
    map.on("mousemove", spec.layer, (e) => {
      if (state.drawing) return;
      const feat = e.features && e.features[0];
      if (!feat) return;
      map.getCanvas().style.cursor = "pointer";
      pendingHover = { lngLat: e.lngLat, html: spec.html(feat.properties) };
      if (!hoverRaf) {
        hoverRaf = requestAnimationFrame(() => {
          hoverRaf = 0;
          if (!pendingHover) return;
          const pop = getHoverPopup();
          if (pop) pop.setLngLat(pendingHover.lngLat).setHTML(pendingHover.html).addTo(map);
        });
      }
    });
    map.on("mouseleave", spec.layer, () => {
      pendingHover = null;
      if (!state.drawing) map.getCanvas().style.cursor = "";
      if (hoverPopup) hoverPopup.remove();
    });
  }
}

function syncTerrainAndLayers() {
  if (!map) return;
  try {
    if (!map.getStyle()) return;
  } catch {
    return;
  }
  state.mapStyleLoaded = true;

  try {
    // Keep terrain mesh drape disabled because MapLibre 4.7.1 renders the terrain FBO black
    // when DEM tiles stream slowly or overzoom past z=15 on Windows/ANGLE WebGL.
    if (map.getTerrain()) map.setTerrain(null);
    if (!map.getSource("hillshade-dem")) {
      map.addSource("hillshade-dem", {
        type: "raster-dem",
        tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
        encoding: "terrarium",
        tileSize: 256,
        maxzoom: 15,
      });
    }
    if (!map.getLayer("hillshade-3d")) {
      const beforeId = map.getLayer("overlay-raster-layer")
        ? "overlay-raster-layer"
        : map.getLayer("water-fill")
          ? "water-fill"
          : undefined;
      map.addLayer(
        {
          id: "hillshade-3d",
          type: "hillshade",
          source: "hillshade-dem",
          paint: {
            "hillshade-exaggeration": desiredHillshadeExaggeration(),
            "hillshade-shadow-color": "#020202",
            "hillshade-highlight-color": "#F2FAFA",
            "hillshade-accent-color": "#0F4D4A",
          },
        },
        beforeId
      );
    }
  } catch (err) {
    console.warn("3D hillshade init non-fatal:", err);
  }

  const ensureGeoSource = (id, data, extra = {}) => {
    const src = map.getSource(id);
    if (src) src.setData(data || EMPTY_FC);
    else map.addSource(id, { type: "geojson", data: data || EMPTY_FC, ...extra });
  };

  ensureGeoSource("water-source", state.geoData.water, { maxzoom: 16, buffer: 48, tolerance: 0.45 });
  ensureGeoSource("flood-source", state.geoData.flood, { maxzoom: 16, buffer: 48, tolerance: 0.45 });
  ensureGeoSource("contours-source", state.geoData.contours, { maxzoom: 16, buffer: 48, tolerance: 0.55 });
  ensureGeoSource("buffers-source", state.geoData.buffers);
  ensureGeoSource("parcel-source", state.geoData.parcel);
  ensureGeoSource("connector-source", state.geoData.connector);
  ensureGeoSource("draw-source", state.geoData.draw);
  ensureGeoSource("intel-buffers-source", state.geoData.intelBuffers);
  ensureGeoSource("intel-depressions-source", state.geoData.intelDepressions);
  ensureGeoSource("intel-impervious-source", state.geoData.intelImpervious);
  ensureGeoSource("intel-sponge-source", state.geoData.intelSponge);

  if (!map.getLayer("intel-sponge-fill")) {
    map.addLayer({
      id: "intel-sponge-fill",
      type: "fill",
      source: "intel-sponge-source",
      paint: { "fill-color": "#10b981", "fill-opacity": 0.24 },
    });
  }
  if (!map.getLayer("intel-impervious-fill")) {
    map.addLayer({
      id: "intel-impervious-fill",
      type: "fill",
      source: "intel-impervious-source",
      paint: { "fill-color": "#f97316", "fill-opacity": 0.22 },
    });
  }
  if (!map.getLayer("intel-depressions-fill")) {
    map.addLayer({
      id: "intel-depressions-fill",
      type: "fill",
      source: "intel-depressions-source",
      paint: { "fill-color": "#a855f7", "fill-opacity": 0.34 },
    });
  }
  if (!map.getLayer("intel-buffers-fill")) {
    map.addLayer({
      id: "intel-buffers-fill",
      type: "fill",
      source: "intel-buffers-source",
      paint: {
        "fill-color": [
          "match",
          ["get", "zone"],
          "lake_30m", "#ef4444",
          "lake_75m", "#f59e0b",
          "drain_25m", "#06b6d4",
          "#38bdf8",
        ],
        "fill-opacity": 0.22,
      },
    });
  }
  if (!map.getLayer("intel-buffers-line")) {
    map.addLayer({
      id: "intel-buffers-line",
      type: "line",
      source: "intel-buffers-source",
      paint: {
        "line-color": [
          "match",
          ["get", "zone"],
          "lake_30m", "#f87171",
          "lake_75m", "#fbbf24",
          "drain_25m", "#22d3ee",
          "#38bdf8",
        ],
        "line-width": 1.6,
        "line-dasharray": [4, 3],
      },
    });
  }

  if (!map.getLayer("water-fill")) {
    map.addLayer({
      id: "water-fill",
      type: "fill",
      source: "water-source",
      filter: ["==", ["get", "category"], "waterbody"],
      paint: { "fill-color": "#0ea5e9", "fill-opacity": 0.36 },
    });
  }
  if (!map.getLayer("water-outline")) {
    map.addLayer({
      id: "water-outline",
      type: "line",
      source: "water-source",
      filter: ["==", ["get", "category"], "waterbody"],
      paint: { "line-color": "#38bdf8", "line-width": 1.6, "line-opacity": 0.9 },
    });
  }
  if (!map.getLayer("water-line")) {
    map.addLayer({
      id: "water-line",
      type: "line",
      source: "water-source",
      filter: ["!=", ["get", "category"], "waterbody"],
      paint: { "line-color": "#38bdf8", "line-width": 2.2, "line-opacity": 0.88 },
    });
  }

  if (!map.getLayer("flood-fill")) {
    map.addLayer({
      id: "flood-fill",
      type: "fill",
      source: "flood-source",
      paint: {
        "fill-color": ["coalesce", ["get", "color"], "#38bdf8"],
        "fill-opacity": ["coalesce", ["get", "opacity"], 0.45],
      },
    });
  }

  if (!map.getLayer("contours-minor")) {
    map.addLayer({
      id: "contours-minor",
      type: "line",
      source: "contours-source",
      filter: ["!=", ["get", "is_major"], true],
      paint: { "line-color": "#8EB3B3", "line-width": 0.9, "line-opacity": 0.48 },
    });
  }
  if (!map.getLayer("contours-major")) {
    map.addLayer({
      id: "contours-major",
      type: "line",
      source: "contours-source",
      filter: ["==", ["get", "is_major"], true],
      paint: { "line-color": "#F2FAFA", "line-width": 1.8, "line-opacity": 0.88 },
    });
  }
  if (!map.getLayer("contours-labels")) {
    map.addLayer({
      id: "contours-labels",
      type: "symbol",
      source: "contours-source",
      filter: ["==", ["get", "is_major"], true],
      minzoom: 13.5,
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 380,
        "text-field": ["coalesce", ["get", "label"], ""],
        "text-font": ["Open Sans Bold"],
        "text-size": 10.5,
        "text-letter-spacing": 0.04,
        "text-optional": true,
      },
      paint: {
        "text-color": "#F2FAFA",
        "text-halo-color": "#020202",
        "text-halo-width": 2.2,
      },
    });
  }

  if (!map.getLayer("buffers-line")) {
    map.addLayer({
      id: "buffers-line",
      type: "line",
      source: "buffers-source",
      paint: {
        "line-color": ["coalesce", ["get", "color"], "#8EB3B3"],
        "line-width": ["coalesce", ["get", "weight"], 1.4],
        "line-opacity": ["coalesce", ["get", "opacity"], 0.8],
        "line-dasharray": [4, 4],
      },
    });
  }

  if (!map.getLayer("parcel-fill")) {
    map.addLayer({
      id: "parcel-fill",
      type: "fill",
      source: "parcel-source",
      paint: { "fill-color": "#00C4B4", "fill-opacity": 0.18 },
    });
  }
  if (!map.getLayer("parcel-extrusion")) {
    map.addLayer({
      id: "parcel-extrusion",
      type: "fill-extrusion",
      source: "parcel-source",
      layout: { visibility: state.is3D ? "visible" : "none" },
      paint: {
        "fill-extrusion-color": "#0F9D91",
        "fill-extrusion-height": 2.4,
        "fill-extrusion-base": 0,
        "fill-extrusion-opacity": 0.34,
      },
    });
  }
  if (!map.getLayer("parcel-outline")) {
    map.addLayer({
      id: "parcel-outline",
      type: "line",
      source: "parcel-source",
      paint: { "line-color": "#00C4B4", "line-width": 2.8, "line-opacity": 0.98 },
    });
  }

  if (!map.getLayer("connector-line")) {
    map.addLayer({
      id: "connector-line",
      type: "line",
      source: "connector-source",
      layout: { visibility: "none" },
      paint: {
        "line-color": "#F2FAFA",
        "line-width": 2.4,
        "line-dasharray": [5, 4],
        "line-opacity": 0,
      },
    });
  }

  if (!map.getLayer("draw-poly-fill")) {
    map.addLayer({
      id: "draw-poly-fill",
      type: "fill",
      source: "draw-source",
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": "#0F4D4A", "fill-opacity": 0.30 },
    });
  }
  if (!map.getLayer("draw-poly-line")) {
    map.addLayer({
      id: "draw-poly-line",
      type: "line",
      source: "draw-source",
      filter: ["!=", ["geometry-type"], "Point"],
      paint: { "line-color": "#2CEAD9", "line-width": 2.4, "line-dasharray": [4, 4] },
    });
  }
  if (!map.getLayer("draw-pts-circle")) {
    map.addLayer({
      id: "draw-pts-circle",
      type: "circle",
      source: "draw-source",
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": 5,
        "circle-color": "#F2FAFA",
        "circle-stroke-color": "#2CEAD9",
        "circle-stroke-width": 2.2,
      },
    });
  }

  syncOverlayImageLayer();
  syncAllLayerVisibilities();
  bindLayerHoverEvents();
  syncF4Map3DLayer(state.activeSiteId);
}

const f4mapUrbanCache = new Map();
function _buildF4TreeCrowns(spongeFc) {
  const feats = [];
  if (!spongeFc || !Array.isArray(spongeFc.features)) return { type: "FeatureCollection", features: feats };
  const treeClasses = new Set(["forest", "wood", "orchard", "scrub", "park", "garden"]);
  for (const f of spongeFc.features) {
    const cls = String(f?.properties?.class || "").toLowerCase();
    if (!treeClasses.has(cls)) continue;
    const ring = f?.geometry?.coordinates?.[0];
    if (!Array.isArray(ring) || ring.length < 4) continue;
    let minX = 180, maxX = -180, minY = 90, maxY = -90;
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const step = 0.00016; // ~17m orchard/forest tree spacing like F4Map
    const r = 0.000048;
    let count = 0;
    for (let y = minY + step * 0.5; y <= maxY - step * 0.3 && count < 60; y += step) {
      for (let x = minX + step * 0.5; x <= maxX - step * 0.3 && count < 60; x += step) {
        // Point-in-polygon test
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const xi = ring[i][0], yi = ring[i][1];
          const xj = ring[j][0], yj = ring[j][1];
          if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi) {
            inside = !inside;
          }
        }
        if (!inside) continue;
        count++;
        const h = 5.5 + ((count * 7) % 5);
        feats.push({
          type: "Feature",
          properties: { h, c: count % 2 === 0 ? "#4c6e31" : "#3d5926" },
          geometry: {
            type: "Polygon",
            coordinates: [[
              [x - r, y - r * 0.5],
              [x, y - r],
              [x + r, y - r * 0.5],
              [x + r, y + r * 0.5],
              [x, y + r],
              [x - r, y + r * 0.5],
              [x - r, y - r * 0.5],
            ]],
          },
        });
      }
    }
  }
  return { type: "FeatureCollection", features: feats };
}

async function syncF4Map3DLayer(siteId) {
  if (!map || state.basemap !== "f4map") return;
  try {
    map.setLight({
      anchor: "viewport",
      color: "#fffbf2",
      intensity: 0.55,
      position: [1.4, 135, 32],
    });

    // Apply exact F4Map color palette to OpenFreeMap Liberty layers
    const styleLayers = map.getStyle()?.layers || [];
    for (const l of styleLayers) {
      if (l.id === "background" && l.type === "background") {
        map.setPaintProperty(l.id, "background-color", "#f4f3ee");
      } else if (l.id === "water" && l.type === "fill") {
        map.setPaintProperty(l.id, "fill-color", "#4a7ea8");
      } else if ((l.id.includes("grass") || l.id.includes("park") || l.id.includes("meadow")) && l.type === "fill") {
        map.setPaintProperty(l.id, "fill-color", "#9db96f");
      } else if (l.id.includes("wood") && l.type === "fill") {
        map.setPaintProperty(l.id, "fill-color", "#527337");
      } else if (l.id === "building-3d" && l.type === "fill-extrusion") {
        map.setPaintProperty(l.id, "fill-extrusion-color", "#ffffff");
        map.setPaintProperty(l.id, "fill-extrusion-opacity", 0.96);
      }
    }

    // Add 3D extruded buildings & 3D tree canopy clusters for active site
    const sid = siteId || "site_1";
    if (!f4mapUrbanCache.has(sid)) {
      const [uRes, iRes] = await Promise.all([
        fetch(`/data/layers/${sid}_urban.json`).catch(() => null),
        fetch(`/data/layers/${sid}_flood_intel.json`).catch(() => null),
      ]);
      const urban = uRes && uRes.ok ? await uRes.json() : null;
      const intel = iRes && iRes.ok ? await iRes.json() : null;
      f4mapUrbanCache.set(sid, { urban, trees: _buildF4TreeCrowns(intel?.sponge) });
    }
    const cached = f4mapUrbanCache.get(sid);
    if (!cached || state.basemap !== "f4map") return;

    if (cached.trees?.features?.length) {
      if (!map.getSource("f4map-trees")) {
        map.addSource("f4map-trees", { type: "geojson", data: cached.trees });
      } else {
        map.getSource("f4map-trees").setData(cached.trees);
      }
      if (!map.getLayer("f4map-trees-3d")) {
        map.addLayer({
          id: "f4map-trees-3d",
          type: "fill-extrusion",
          source: "f4map-trees",
          paint: {
            "fill-extrusion-color": ["get", "c"],
            "fill-extrusion-height": ["get", "h"],
            "fill-extrusion-base": 1.2,
            "fill-extrusion-opacity": 0.92,
            "fill-extrusion-vertical-gradient": true,
          },
        });
      }
    }

    if (cached.urban?.buildings?.features?.length) {
      if (!map.getSource("f4map-site-buildings")) {
        map.addSource("f4map-site-buildings", { type: "geojson", data: cached.urban.buildings });
      } else {
        map.getSource("f4map-site-buildings").setData(cached.urban.buildings);
      }
      if (!map.getLayer("f4map-site-buildings-3d")) {
        map.addLayer({
          id: "f4map-site-buildings-3d",
          type: "fill-extrusion",
          source: "f4map-site-buildings",
          paint: {
            "fill-extrusion-color": "#ffffff",
            "fill-extrusion-height": ["coalesce", ["get", "height"], 8],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": 0.96,
            "fill-extrusion-vertical-gradient": true,
          },
        });
      }
    }
  } catch {}
}

function toggle3DMode(forceState = null) {
  state.is3D = forceState !== null ? Boolean(forceState) : !state.is3D;
  const btn = document.getElementById("btn-toggle-3d");
  if (btn) {
    btn.classList.toggle("active", state.is3D);
    btn.setAttribute("aria-pressed", String(state.is3D));
  }
  document.getElementById("btn-cam-3d")?.classList.toggle("active", state.is3D);
  document.getElementById("btn-cam-2d")?.classList.toggle("active", !state.is3D);
  if (!map) return;
  try {
    if (map.getTerrain()) map.setTerrain(null);
    if (map.getLayer("hillshade-3d")) {
      map.setPaintProperty("hillshade-3d", "hillshade-exaggeration", desiredHillshadeExaggeration());
    }
    if (map.getLayer("parcel-extrusion")) {
      map.setLayoutProperty(
        "parcel-extrusion",
        "visibility",
        state.layers.parcel && state.is3D ? "visible" : "none"
      );
    }
  } catch {}
  map.easeTo({
    pitch: state.is3D ? 45 : 0,
    bearing: state.is3D ? 15 : 0,
    duration: prefersReducedMotion() ? 0 : 700,
  });
}

function initMap() {
  if (typeof maplibregl === "undefined") {
    showToast("MapLibre 3D WebGL engine failed to load. Check internet connection.", true);
    return;
  }
  map = new maplibregl.Map({
    container: "map",
    style: buildMapLibreStyle("satellite"),
    center: [77.64, 13.14],
    zoom: 12,
    pitch: state.is3D ? 45 : 0,
    bearing: state.is3D ? 15 : 0,
    maxPitch: 68,
    maxZoom: 21.5,
    minZoom: 8,
    maxTileCacheSize: 512,
    fadeDuration: 0,
    refreshExpiredTiles: false,
    pitchWithRotate: true,
    antialias: true,
  });

  let moveIdleTimer = null;
  map.on("movestart", () => {
    if (moveIdleTimer) {
      clearTimeout(moveIdleTimer);
      moveIdleTimer = null;
    }
    document.getElementById("workspace")?.classList.add("is-map-moving");
  });
  map.on("moveend", () => {
    if (moveIdleTimer) clearTimeout(moveIdleTimer);
    moveIdleTimer = setTimeout(() => {
      document.getElementById("workspace")?.classList.remove("is-map-moving");
      moveIdleTimer = null;
    }, 90);
  });

  map.on("style.load", () => {
    syncTerrainAndLayers();
  });

  map.on("load", () => {
    if (!state.mapStyleLoaded || !map.getSource("water-source")) {
      syncTerrainAndLayers();
    }
  });

  if (map.isStyleLoaded()) {
    syncTerrainAndLayers();
  }

  map.on("error", (ev) => {
    const msg = String(ev?.error?.message || "");
    if (msg.includes("style") || msg.includes("403")) {
      if (state.basemap !== "osm") applyBasemap("osm");
    }
  });

  map.on("click", (e) => {
    if (!state.drawing) return;
    state.drawPoints.push([e.lngLat.lat, e.lngLat.lng]);
    renderDrawingPreview();
  });
}

function applyBasemap(key) {
  if (!map) return;
  state.basemap = key;
  state.mapStyleLoaded = false;
  map.setStyle(buildMapLibreStyle(key));
  map.once("idle", () => {
    if (!state.mapStyleLoaded || !map.getSource("water-source")) {
      syncTerrainAndLayers();
    }
    if (key === "f4map") {
      map.easeTo({ pitch: 60, zoom: Math.max(map.getZoom(), 16.5), bearing: -15, duration: 750 });
    }
  });
}

async function loadPortfolio(refresh = false) {
  try {
    let data = null;
    try {
      data = await apiJson(`/api/sites${refresh ? "?refresh=1" : ""}`);
    } catch (e) {
      console.warn("API sites fetch failed, trying static cache:", e);
      try {
        data = await apiJson("/data/portfolio_cache.json");
      } catch (e2) {
        throw e;
      }
    }
    state.sites = Array.isArray(data?.sites) ? data.sites : [];
    state.floodScenarios = (Array.isArray(data?.flood_scenarios) && data.flood_scenarios.length > 0)
      ? data.flood_scenarios
      : DEFAULT_FLOOD_SCENARIOS;
    state.bufferNorms = Array.isArray(data?.buffer_norms) ? data.buffer_norms : [];
    renderPortfolioKPIs();
    renderSiteCards();
    renderPortfolioMarkers();
  } catch (err) {
    const container = document.getElementById("site-list");
    if (container) {
      container.innerHTML = `
        <div class="empty-state-box">
          <p style="margin:0 0 8px;">Unable to load site portfolio: ${escapeHtml(err.message)}</p>
          <button type="button" class="btn btn-sm btn-primary" id="btn-retry-portfolio">Retry Loading</button>
        </div>
      `;
      document.getElementById("btn-retry-portfolio")?.addEventListener("click", () => loadPortfolio(false));
    }
    showToast(`Portfolio load failed: ${err.message}`, true);
  }
}

function renderPortfolioKPIs() {
  const sites = state.sites;
  if (!sites.length) return;
  const countEl = document.getElementById("kpi-site-count");
  if (countEl) countEl.textContent = `${sites.length} / 6`;

  const alerted = sites.filter((s) => ["WATCH", "WARNING", "CRITICAL"].includes(s.telemetry?.risk?.alert_level || "NORMAL")).length;
  const alertEl = document.getElementById("kpi-alert-count");
  if (alertEl) {
    alertEl.textContent = alerted > 0 ? `${alerted} Active` : "All Clear";
    alertEl.style.color = alerted > 0 ? "#8EB3B3" : "#2CEAD9";
  }

  const minHand = Math.min(...sites.map((s) => s.site_hand_m ?? 0));
  const minEl = document.getElementById("kpi-min-hand");
  if (minEl) {
    minEl.textContent = `${minHand.toFixed(2)} m`;
    minEl.style.color = minHand < 1.5 ? "#FECDD3" : minHand < 3.0 ? "#8EB3B3" : "#2CEAD9";
  }

  renderQuickSitePills();

  const maxRain = Math.max(0, ...sites.map((s) => s.telemetry?.hydro_metrics?.next_24h_rain_mm || 0));
  const rainEl = document.getElementById("kpi-max-rain");
  if (rainEl) rainEl.textContent = `${maxRain.toFixed(1)} mm`;

  const modes = new Set(sites.map((s) => s.telemetry?.source_mode || "cached"));
  const syncBadge = document.getElementById("telemetry-sync-badge");
  const syncTimeEl = document.getElementById("telemetry-sync-time");
  const latestTs = sites.map((s) => s.telemetry?.fetched_at_utc).find(Boolean);
  if (syncTimeEl && latestTs) {
    syncTimeEl.textContent = formatSyncTime(latestTs);
  }
  if (syncBadge) {
    if (modes.has("live")) {
      syncBadge.textContent = "Live Feed";
      syncBadge.className = "badge badge-safe";
    } else if (modes.has("cached_fallback")) {
      syncBadge.textContent = "Offline Cache";
      syncBadge.className = "badge badge-watch";
    } else {
      syncBadge.textContent = "Synced Cache";
      syncBadge.className = "badge badge-safe";
    }
  }
}

function getFilteredSites() {
  const q = state.siteQuery.trim().toLowerCase();
  return state.sites.filter((s) => {
    const alert = String(s.telemetry?.risk?.alert_level || "NORMAL").toUpperCase();
    const tier = s.buffer_compliance?.tier || "safe";
    const needsAttention = alert !== "NORMAL" || tier !== "safe";
    if (state.siteFilter === "attention" && !needsAttention) return false;
    if (state.siteFilter === "clear" && needsAttention) return false;
    if (!q) return true;
    const hay = `${s.code} ${s.name} ${s.short_name} ${s.corridor} ${s.asset_type}`.toLowerCase();
    return hay.includes(q);
  });
}

let hasAnimatedSiteCards = false;

function renderSiteCards() {
  const container = document.getElementById("site-list");
  const filtered = getFilteredSites();
  const idsKey = filtered.map((s) => s.id).join(",");

  if (filtered.length && container.dataset.renderedIds === idsKey) {
    container.querySelectorAll(".site-card").forEach((card) => {
      const isActive = card.dataset.id === state.activeSiteId;
      card.classList.toggle("active", isActive);
      card.setAttribute("aria-pressed", String(isActive));
    });
    return;
  }

  container.dataset.renderedIds = idsKey;
  container.innerHTML = "";

  if (!filtered.length) {
    container.innerHTML = `
      <div class="empty-state-box">
        No sites match your filter.
        <div style="margin-top:8px;">
          <button type="button" class="btn btn-sm" id="btn-clear-site-filters">Show All 6 Sites</button>
        </div>
      </div>
    `;
    document.getElementById("btn-clear-site-filters")?.addEventListener("click", () => {
      state.siteFilter = "all";
      state.siteQuery = "";
      document.getElementById("site-search-input").value = "";
      document.querySelectorAll(".filter-chip").forEach((c) => c.classList.toggle("active", c.dataset.filter === "all"));
      renderSiteCards();
    });
    return;
  }

  const animateEntrance = !hasAnimatedSiteCards;
  filtered.forEach((s, idx) => {
    const nw = s.nearest_waterbody;
    const nwText = nw ? `${nw.distance_from_center_m ?? "—"}m` : "—";
    const alert = s.telemetry?.risk?.alert_level || "NORMAL";
    const score = s.telemetry?.risk?.score ?? 0;
    const takeaway = siteTakeaway(s);
    const isActive = s.id === state.activeSiteId;

    const card = document.createElement("button");
    card.type = "button";
    card.dataset.id = s.id;
    card.className = `site-card ${isActive ? "active" : ""} ${animateEntrance ? "is-entering" : ""}`.trim();
    if (animateEntrance) card.style.setProperty("--i", idx);
    card.setAttribute("aria-pressed", String(isActive));
    card.innerHTML = `
      <div class="site-card-top">
        <span class="site-code">${escapeHtml(s.code || "")}</span>
        <span class="badge ${badgeClassForAlert(alert)}">${escapeHtml(alert)} · ${score}</span>
      </div>
      <div class="site-title">${escapeHtml(s.short_name || s.name || "")}</div>
      <div class="site-sub">${escapeHtml(s.corridor || "")}</div>
      <div class="site-takeaway ${takeaway.cls}">${escapeHtml(takeaway.text)}</div>
      <div class="site-metrics-row">
        <div class="mini-metric"><span>Ground</span><strong>${s.site_elev_m ?? 0}m</strong></div>
        <div class="mini-metric"><span>Margin</span><strong>+${s.site_hand_m ?? 0}m</strong></div>
        <div class="mini-metric"><span>Water</span><strong>${nwText}</strong></div>
      </div>
    `;
    card.addEventListener("click", () => {
      selectSite(s.id, true);
      if (window.innerWidth <= 780) setLeftSidebarOpen(false);
    });
    container.appendChild(card);
  });
  hasAnimatedSiteCards = true;
}

function renderQuickSitePills() {
  const wrap = document.getElementById("hud-site-quick-pills");
  if (!wrap || !Array.isArray(state.sites) || !state.sites.length) return;
  const idsKey = state.sites.map((s) => s.id).join(",");
  if (wrap.dataset.renderedIds === idsKey) {
    wrap.querySelectorAll(".hud-quick-pill").forEach((btn) => {
      const isActive = btn.dataset.siteId === state.activeSiteId;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    });
    return;
  }
  wrap.dataset.renderedIds = idsKey;
  wrap.innerHTML = "";
  state.sites.forEach((s, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.siteId = s.id;
    btn.className = `hud-quick-pill ${s.id === state.activeSiteId ? "active" : ""}`;
    btn.textContent = `S${idx + 1}`;
    btn.title = s.short_name || s.name || s.id;
    btn.setAttribute("aria-label", `Switch to ${s.short_name || s.id}`);
    btn.setAttribute("aria-pressed", String(s.id === state.activeSiteId));
    btn.addEventListener("click", () => selectSite(s.id, true));
    wrap.appendChild(btn);
  });
}

function renderPortfolioMarkers() {
  if (!map || typeof maplibregl === "undefined") return;
  const validSites = state.sites.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
  if (
    portfolioMarkers.length === validSites.length &&
    portfolioMarkers.every((entry, i) => entry.siteId === validSites[i].id)
  ) {
    for (const entry of portfolioMarkers) {
      const isActive = entry.siteId === state.activeSiteId;
      entry.badgeEl?.classList.toggle("active", isActive);
      if (isActive && !entry.pulseEl) {
        const pulse = document.createElement("span");
        pulse.className = "site-marker-pulse";
        pulse.setAttribute("aria-hidden", "true");
        entry.el.prepend(pulse);
        entry.pulseEl = pulse;
      } else if (!isActive && entry.pulseEl) {
        entry.pulseEl.remove();
        entry.pulseEl = null;
      }
    }
    return;
  }

  portfolioMarkers.forEach((m) => (m.marker ? m.marker.remove() : m.remove?.()));
  portfolioMarkers = [];
  for (const s of validSites) {
    const isActive = s.id === state.activeSiteId;
    const dotColor = colorForAlertDot(s.telemetry?.risk?.alert_level);
    const pulseHtml = isActive ? `<span class="site-marker-pulse" aria-hidden="true"></span>` : "";

    const el = document.createElement("div");
    el.className = "site-marker-wrap";
    el.style.cursor = "pointer";
    el.innerHTML = `${pulseHtml}<div class="site-marker-badge ${isActive ? "active" : ""}"><span class="marker-status-dot" style="background:${dotColor};"></span>${escapeHtml(s.code)} · ${s.site_elev_m}m</div>`;

    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      selectSite(s.id, true);
    });
    el.addEventListener("mouseenter", () => {
      const pop = getHoverPopup();
      if (pop) {
        pop
          .setLngLat([s.lon, s.lat])
          .setHTML(`<strong>${escapeHtml(s.name)}</strong><br/>Ground: ${s.site_elev_m} m ASL | Margin: +${s.site_hand_m} m<br/>Nearest Water: ${s.nearest_waterbody ? escapeHtml(s.nearest_waterbody.name) + " (" + s.nearest_waterbody.distance_from_center_m + " m)" : "—"}`)
          .addTo(map);
      }
    });
    el.addEventListener("mouseleave", () => {
      if (hoverPopup) hoverPopup.remove();
    });

    const marker = new maplibregl.Marker({ element: el, anchor: "center" })
      .setLngLat([s.lon, s.lat])
      .addTo(map);
    portfolioMarkers.push({
      marker,
      siteId: s.id,
      el,
      badgeEl: el.querySelector(".site-marker-badge"),
      pulseEl: el.querySelector(".site-marker-pulse"),
    });
  }
}

async function selectSite(siteId, flyTo = true) {
  if (!siteId) return;
  const reqId = ++siteRequestCounter;
  state.activeSiteId = siteId;
  state.portfolioMode = false;
  window.PlanetFloodSim?.onSiteChanged(siteId);
  if (state.layers.lakeBuffers || state.layers.depressions || state.layers.impervious || state.layers.sponge) {
    window.__ensureFreeFloodIntelLoaded?.(siteId);
  }
  if (state.basemap === "f4map") {
    syncF4Map3DLayer(siteId);
  }
  document.getElementById("btn-portfolio-view")?.classList.remove("active");
  renderQuickSitePills();
  renderSiteCards();
  renderPortfolioMarkers();

  const siteObj = state.sites.find((s) => s.id === siteId) || {};

  try {
    let detail = siteDetailCache.get(siteId) || null;
    if (!detail) {
      try {
        detail = await apiJson(`/api/sites/${siteId}`);
      } catch (e) {
        console.warn("Detail fetch fallback to cache:", e);
        try {
          const fallbackAll = await apiJson("/data/site_details_cache.json");
          detail = fallbackAll ? fallbackAll[siteId] : null;
        } catch {}
      }
      if (detail) siteDetailCache.set(siteId, detail);
    }

    if (reqId !== siteRequestCounter) return;

    // Merge detail with siteObj so all core attributes are guaranteed to exist
    detail = { ...siteObj, ...(detail || {}) };
    detail.id = siteId;
    detail.lat = Number(detail.lat ?? siteObj.lat ?? 0);
    detail.lon = Number(detail.lon ?? siteObj.lon ?? 0);
    detail.site_elev_m = Number(detail.site_elev_m ?? siteObj.site_elev_m ?? 900);
    detail.site_hand_m = Number(detail.site_hand_m ?? siteObj.site_hand_m ?? 2.0);
    detail.site_slope_pct = Number(detail.site_slope_pct ?? siteObj.site_slope_pct ?? 1.5);
    detail.overlay_bounds = detail.overlay_bounds || siteObj.overlay_bounds || null;

    const baseScenarios = (state.floodScenarios && state.floodScenarios.length > 0)
      ? state.floodScenarios
      : DEFAULT_FLOOD_SCENARIOS;

    if (!Array.isArray(detail.scenario_matrix) || !detail.scenario_matrix.length) {
      detail.scenario_matrix = (Array.isArray(siteObj.scenario_matrix) && siteObj.scenario_matrix.length)
        ? siteObj.scenario_matrix
        : baseScenarios.map((sc) => ({
            ...sc,
            site_depth_m: Math.max(0, +((sc.surge_m ?? 0) - (detail.site_hand_m ?? 2)).toFixed(2)),
            freeboard_remaining_m: Math.max(0, Number((detail.site_hand_m ?? 2) - (sc.surge_m ?? 0)).toFixed(2)),
            pct_inundated_250m: (sc.surge_m ?? 0) > (detail.site_hand_m ?? 2) ? 15.0 : 0,
            pct_inundated_500m: (sc.surge_m ?? 0) > (detail.site_hand_m ?? 2) ? 22.0 : 0,
            parcel_pct_inundated: (sc.surge_m ?? 0) > (detail.site_hand_m ?? 2) ? 12.0 : 0,
          }));
    } else {
      detail.scenario_matrix = detail.scenario_matrix.map((sc) => ({
        ...sc,
        surge_m: Number(sc.surge_m ?? 0),
        site_depth_m: Number(sc.site_depth_m ?? Math.max(0, (sc.surge_m ?? 0) - (detail.site_hand_m ?? 2))),
        parcel_pct_inundated: Number(sc.parcel_pct_inundated ?? 0),
        pct_inundated_500m: Number(sc.pct_inundated_500m ?? 0),
      }));
    }

    if (!detail.proximity || typeof detail.proximity !== "object") {
      detail.proximity = siteObj.proximity || {};
    }
    detail.proximity.buffer_compliance = detail.proximity.buffer_compliance || siteObj.buffer_compliance || {
      tier: "safe", lake_rmp_30m_ok: true, lake_ngt_75m_ok: true, nearest_lake_parcel_dist_m: 999, nearest_drain_parcel_dist_m: 999, drain_rmp_25m_ok: true
    };
    if (!Array.isArray(detail.proximity.top_waterbodies)) {
      detail.proximity.top_waterbodies = Array.isArray(siteObj.proximity?.top_waterbodies) ? siteObj.proximity.top_waterbodies : [];
    }
    if (!Array.isArray(detail.proximity.top_drains)) {
      detail.proximity.top_drains = Array.isArray(siteObj.proximity?.top_drains) ? siteObj.proximity.top_drains : [];
    }

    if (!detail.telemetry || typeof detail.telemetry !== "object") {
      detail.telemetry = siteObj.telemetry || {};
    }
    detail.telemetry.source_mode = detail.telemetry.source_mode || siteObj.telemetry?.source_mode || "cached";
    detail.telemetry.fetched_at_utc = detail.telemetry.fetched_at_utc || siteObj.telemetry?.fetched_at_utc || new Date().toISOString();
    detail.telemetry.current = detail.telemetry.current || siteObj.telemetry?.current || { weather_label: "Clear", temperature_c: 24, humidity_pct: 60 };
    detail.telemetry.hydro_metrics = detail.telemetry.hydro_metrics || siteObj.telemetry?.hydro_metrics || {
      past_72h_rain_mm: 18.4, next_24h_rain_mm: 6.2, soil_moisture_0_7cm: 0.15, river_discharge_m3s: 0.22, discharge_ratio: 1.0, max_hourly_intensity_mm: 0
    };
    detail.telemetry.risk = detail.telemetry.risk || siteObj.telemetry?.risk || {
      score: 10, alert_level: "NORMAL", thresholds: { watch_rain_24h_mm: 35, warning_rain_24h_mm: 65, critical_rain_24h_mm: 100, min_safe_freeboard_m: 1.5 }
    };
    if (!Array.isArray(detail.telemetry.daily_series)) {
      detail.telemetry.daily_series = Array.isArray(siteObj.telemetry?.daily_series) ? siteObj.telemetry.daily_series : [];
    }
    if (!Array.isArray(detail.telemetry.discharge_series)) {
      detail.telemetry.discharge_series = Array.isArray(siteObj.telemetry?.discharge_series) ? siteObj.telemetry.discharge_series : [];
    }

    if (!detail.parcel) {
      detail.parcel = siteObj.parcel || { is_custom: false, label: "Estimated Survey Box" };
    }
    if (!detail.parcel_stats) {
      detail.parcel_stats = siteObj.parcel_stats || {
        area_m2: 1200,
        area_acres: 0.3,
        min_elev_m: detail.site_elev_m,
        max_elev_m: detail.site_elev_m + 1.2,
        min_hand_m: detail.site_hand_m,
        pct_inundated_100yr: 0,
        recommended_min_plinth_m: +(detail.site_elev_m + 0.6).toFixed(2),
        max_plinth_raise_from_low_corner_m: 0.6,
      };
    }

    if (!detail.cross_section || typeof detail.cross_section !== "object") {
      detail.cross_section = siteObj.cross_section || { points: [], target_name: "Drainage Channel", waterbody_edge_dist_m: 150 };
    }
    if (!Array.isArray(detail.cross_section.points)) {
      detail.cross_section.points = [];
    }
    if (!Array.isArray(detail.inspections)) {
      detail.inspections = Array.isArray(siteObj.inspections) ? siteObj.inspections : [];
    }
    if (!Array.isArray(detail.checklist)) {
      detail.checklist = Array.isArray(siteObj.checklist) ? siteObj.checklist : [];
    }

    state.activeDetail = detail;

    if (flyTo && map && Number.isFinite(detail.lat) && Number.isFinite(detail.lon)) {
      flyToWithRailOffset(detail.lat, detail.lon, 16);
    }

    renderDetailPanels(detail);
    try { renderBuffersAndParcel(detail); } catch (e) { console.warn("Buffers:", e); }
    try { syncRasterOverlay(detail); } catch (e) { console.warn("Raster:", e); }

    // Load async layers in background with non-blocking graceful fallback
    Promise.allSettled([
      loadHydrologyLayer(siteId).catch((e) => console.warn("Hydrology layer load:", e)),
      loadContoursLayer(siteId).catch((e) => console.warn("Contours layer load:", e)),
      loadFloodLayer(siteId).catch((e) => console.warn("Flood layer load:", e)),
    ]).then(() => {
      if (reqId !== siteRequestCounter) return;
      try { renderBuffersAndParcel(detail); } catch (e) { console.warn("Buffers:", e); }
      try { fetchLiveWeatherForSite(detail, false); } catch (e) { console.warn("Weather:", e); }
    });
  } catch (err) {
    console.error(`Could not load details for ${siteId}:`, err);
    if (!state.activeDetail) {
      showToast(`Could not load details for ${siteId}: ${err.message}`, true);
    }
  }
}

function buildVerdictSummary(d) {
  const comp = d.proximity?.buffer_compliance || { tier: "safe", lake_rmp_30m_ok: true, lake_ngt_75m_ok: true, nearest_lake_parcel_dist_m: 999 };
  const hand = Number(d.site_hand_m ?? 0);
  const plinth = d.parcel_stats?.recommended_min_plinth_m;
  const fill = d.parcel_stats?.max_plinth_raise_from_low_corner_m ?? 0;
  const nw = d.proximity?.nearest_major_lake || d.proximity?.nearest_waterbody;

  const box = document.getElementById("site-verdict-box");
  const headline = document.getElementById("verdict-headline");
  const bullets = document.getElementById("verdict-bullets");
  if (!box || !headline || !bullets) return;

  let tierClass = "verdict-safe";
  let title = "Elevated Ground · Low Flood Risk";
  if (comp.tier === "critical" || hand < 1.5) {
    tierClass = "verdict-critical";
    title = comp.tier === "critical" && hand < 1.5
      ? "High Caution · Low Margin & Buffer Exposure"
      : comp.tier === "critical"
      ? "Action Needed · Inside Primary Water Buffer"
      : "Flood Caution · Low Drainage Freeboard";
  } else if (comp.tier === "warning" || hand < 3.0) {
    tierClass = "verdict-warning";
    title = "Moderate Caution · Buffer or Surge Check Needed";
  }

  box.className = `verdict-box ${tierClass}`;
  headline.textContent = title;

  const items = [];
  if (hand >= 4.0) {
    items.push(`<strong>Flood Margin:</strong> +${hand.toFixed(2)} m above drainage channels — stays dry in severe storms.`);
  } else if (hand >= 1.5) {
    items.push(`<strong>Flood Margin:</strong> +${hand.toFixed(2)} m above drainage channels — edges may flood in 25–50 yr storms.`);
  } else {
    items.push(`<strong>Flood Margin:</strong> Only +${hand.toFixed(2)} m above nearby water — prone to monsoon overflow without raised plinths.`);
  }

  if (nw) {
    const dist = comp.nearest_lake_parcel_dist_m ?? "—";
    if (!comp.lake_rmp_30m_ok) {
      items.push(`<strong>Lake Setback:</strong> Plot edge is ${dist} m from ${escapeHtml(nw.name || "Lake")} (crosses 30 m BDA &amp; 75 m NGT buffer).`);
    } else if (!comp.lake_ngt_75m_ok) {
      items.push(`<strong>Lake Setback:</strong> ${dist} m from ${escapeHtml(nw.name || "Lake")} — clears 30 m BDA norm, inside 75 m NGT bank benchmark.`);
    } else {
      items.push(`<strong>Lake Setback:</strong> ${dist} m from ${escapeHtml(nw.name || "Lake")} — clear of 30 m and 75 m buffers.`);
    }
  }

  if (plinth !== undefined && plinth !== null) {
    items.push(`<strong>Build Floor Level:</strong> Keep minimum plinth at <strong>${plinth} m ASL</strong> (+${fill} m above lowest plot corner).`);
  }

  bullets.innerHTML = (items || []).map((html) => `<li>${html}</li>`).join("");
}

function renderDetailPanels(d) {
  // Top HUD & Drawer Header
  const hudSiteName = document.getElementById("hud-site-name");
  if (hudSiteName) hudSiteName.textContent = d.name || "";
  const latNum = Number(d.lat ?? 0);
  const lonNum = Number(d.lon ?? 0);
  const hudCoords = document.getElementById("hud-site-coords");
  if (hudCoords) hudCoords.textContent = `${latNum.toFixed(5)}, ${lonNum.toFixed(5)} · ${d.asset_type || ""}`;
  const hudElev = document.getElementById("hud-site-elev");
  if (hudElev) hudElev.textContent = `${d.site_elev_m ?? 0} m`;
  const handEl = document.getElementById("hud-site-hand");
  const handVal = Number(d.site_hand_m ?? 0);
  if (handEl) {
    handEl.textContent = `+${handVal} m`;
    handEl.style.color = handVal < 1.5 ? "#FECDD3" : handVal < 3.0 ? "#8EB3B3" : "#2CEAD9";
  }

  const cur = d.telemetry?.current || {};
  const hudWeatherEl = document.getElementById("hud-weather-pill");
  if (hudWeatherEl) {
    const tVal = cur.temperature_c !== undefined ? `${cur.temperature_c}°C` : "—";
    hudWeatherEl.textContent = `${tVal} · ${cur.weather_label || "Clear"}`;
  }
  const hudWindEl = document.getElementById("hud-wind-val");
  if (hudWindEl) {
    const wSpd = cur.wind_kmh !== undefined ? `${cur.wind_kmh} km/h` : "—";
    const wDir = cur.wind_dir ? ` ${cur.wind_dir}` : "";
    hudWindEl.textContent = `${wSpd}${wDir}`;
  }
  const hudCondTemp = document.getElementById("hud-cond-temp");
  if (hudCondTemp) hudCondTemp.textContent = cur.temperature_c !== undefined ? `${Math.round(cur.temperature_c)}°C` : "—";
  const hudCondHum = document.getElementById("hud-cond-hum");
  if (hudCondHum) hudCondHum.textContent = cur.humidity_pct !== undefined ? `${Math.round(cur.humidity_pct)}%` : "—";

  const advTs = document.getElementById("hud-advisory-time");
  if (advTs) advTs.textContent = `● Updated ${formatSyncTime(d.telemetry?.fetched_at_utc) || "live"}`;

  const riskScore = Math.max(0, Math.min(100, Number(d.telemetry?.risk?.score ?? 0)));
  const ringArc = document.getElementById("hud-risk-ring-arc");
  const ringNum = document.getElementById("hud-risk-num");
  if (ringArc) {
    const circ = 94.25;
    ringArc.style.strokeDashoffset = (circ - (riskScore / 100) * circ).toFixed(2);
    ringArc.style.stroke = riskScore >= 60 ? "#E11D48" : riskScore >= 32 ? "#8EB3B3" : "#00C4B4";
  }
  if (ringNum) ringNum.textContent = String(Math.round(riskScore));

  const alert = d.telemetry?.risk?.alert_level || "NORMAL";
  const hudBadge = document.getElementById("hud-alert-badge");
  if (hudBadge) {
    hudBadge.textContent = `${alert} · ${riskScore}/100`;
    hudBadge.className = `badge ${badgeClassForAlert(alert)} gx-live-chip`;
  }

  const nwMain = d.proximity?.nearest_major_lake || d.proximity?.nearest_waterbody || d.proximity?.nearest_drain;
  const tagEl = document.getElementById("hud-site-tag");
  if (tagEl) tagEl.textContent = `${d.code || "SITE"} · Live Screening`;
  const profSub = document.getElementById("gx-profile-sub");
  if (profSub) profSub.textContent = `${d.code || "Site"} · ${d.site_elev_m ?? 0}m`;
  const orbNum = document.getElementById("hud-site-orb-num");
  if (orbNum) {
    const numMatch = String(d.code || d.id || "01").match(/\d+/);
    orbNum.textContent = numMatch ? numMatch[0].padStart(2, "0") : "01";
  }
  const dockElev = document.getElementById("hud-dock-elev");
  if (dockElev) dockElev.textContent = `${Math.round(d.site_elev_m ?? 0)}m`;
  const lakeDistEl = document.getElementById("hud-lake-dist");
  if (lakeDistEl) {
    const ld = d.proximity?.buffer_compliance?.nearest_lake_parcel_dist_m ?? nwMain?.distance_from_center_m;
    lakeDistEl.textContent = ld !== undefined ? `${ld} m` : "—";
  }
  const statElev = document.getElementById("hud-stat-elev");
  if (statElev) statElev.textContent = `${d.site_elev_m ?? 0} m`;
  const statPlinth = document.getElementById("hud-stat-plinth");
  if (statPlinth) statPlinth.textContent = `${d.parcel_stats?.recommended_min_plinth_m ?? "—"} m`;
  const statSlope = document.getElementById("hud-stat-slope");
  if (statSlope) statSlope.textContent = `${d.site_slope_pct ?? 0}%`;
  const statRisk = document.getElementById("hud-stat-risk");
  if (statRisk) statRisk.textContent = `${Math.round(riskScore)}/100`;

  const compSummary = d.proximity?.buffer_compliance || { tier: "safe" };
  const advEl = document.getElementById("hud-advisory-text");
  if (advEl) {
    const plinthTxt = d.parcel_stats?.recommended_min_plinth_m ? `${d.parcel_stats.recommended_min_plinth_m} m ASL` : "safe datum";
    if (compSummary.tier === "critical") {
      advEl.textContent = `Keep floor plinth at ${plinthTxt}. Plot lies ${compSummary.nearest_lake_parcel_dist_m ?? "—"} m from ${nwMain?.name || "waterbody"} (inside 30m BDA setback).`;
    } else if (compSummary.tier === "warning" || handVal < 3.0) {
      advEl.textContent = `Maintain minimum plinth at ${plinthTxt} with +${handVal.toFixed(2)} m drain freeboard and perimeter storm drains.`;
    } else {
      advEl.textContent = `Elevated +${handVal.toFixed(2)} m above drainage (${compSummary.nearest_lake_parcel_dist_m ?? "—"} m from lake). Build plinth at ${plinthTxt}.`;
    }
  }
  const bufPill = document.getElementById("hud-buffer-pill");
  if (bufPill) {
    const wName = nwMain?.name || "Nearest Water";
    const wDist = nwMain?.distance_from_center_m ?? compSummary.nearest_lake_parcel_dist_m ?? "—";
    bufPill.textContent = `${wName} · ${wDist} m`;
  }
  renderGolfXRainBars(d.telemetry);
  renderSurveyWaypoints(d);

  const drawerCode = document.getElementById("drawer-site-code");
  if (drawerCode) drawerCode.textContent = d.code || "";
  const drawerTitle = document.getElementById("drawer-site-title");
  if (drawerTitle) drawerTitle.textContent = d.short_name || "";

  // Export links for active site
  const mapDownloadUrl = `/maps/${d.id}.png`;
  document.getElementById("menu-download-site-map")?.setAttribute("href", mapDownloadUrl);

  // Verdict & Terrain Tab
  const comp = d.proximity?.buffer_compliance || { tier: "safe" };
  const compPill = document.getElementById("compliance-pill");
  if (compPill) {
    compPill.textContent = plainBufferLabel(comp.tier);
    compPill.className = `badge ${badgeClassForTier(comp.tier)}`;
  }
  buildVerdictSummary(d);
  updateMapA11ySummary();

  const ps = d.parcel_stats || {};
  const detElev = document.getElementById("det-elev");
  if (detElev) detElev.textContent = `${d.site_elev_m ?? 0} m ASL`;
  const detElevSub = document.getElementById("det-elev-sub");
  if (detElevSub) detElevSub.textContent = `Copernicus GLO-90: ${d.copernicus_elev_m ?? "—"} m`;
  const detHand = document.getElementById("det-hand");
  if (detHand) detHand.textContent = `+${d.site_hand_m ?? 0} m`;
  const detPlinth = document.getElementById("det-plinth");
  if (detPlinth) detPlinth.textContent = `${ps.recommended_min_plinth_m ?? "—"} m ASL`;
  const detSlope = document.getElementById("det-slope");
  if (detSlope) detSlope.textContent = `${d.site_slope_pct ?? 0}%`;
  const detLocality = document.getElementById("det-locality");
  if (detLocality) detLocality.textContent = `Address: ${d.locality_full || ""}`;

  // Waterbody Table
  const counts = d.proximity?.counts || { waterbodies_within_2_5km: 0, waterways_within_2_5km: 0 };
  const waterCountLabel = document.getElementById("water-count-label");
  if (waterCountLabel) {
    waterCountLabel.textContent = `${counts.waterbodies_within_2_5km ?? 0} lakes · ${counts.waterways_within_2_5km ?? 0} drains`;
  }
  const tbody = document.getElementById("waterbody-table-body");
  if (tbody) {
    tbody.innerHTML = "";
    const combined = [
      ...(d.proximity?.top_waterbodies || []).slice(0, 6),
      ...(d.proximity?.top_drains || []).slice(0, 4),
    ].sort((a, b) => (a.distance_from_center_m ?? 0) - (b.distance_from_center_m ?? 0));

    const defaultTarget = d.proximity?.nearest_major_lake || d.proximity?.nearest_waterbody || d.proximity?.nearest_drain;
    if (!state.activeWaterTarget || state.activeWaterTarget.siteId !== d.id) {
      state.activeWaterTarget = defaultTarget ? { siteId: d.id, osmId: defaultTarget.osm_id, pt: defaultTarget.closest_point } : null;
    }

    for (const w of combined) {
      const tr = document.createElement("tr");
      tr.tabIndex = 0;
      const isSel = state.activeWaterTarget && state.activeWaterTarget.osmId === w.osm_id;
      if (isSel) tr.classList.add("is-selected");
      const fbTxt = w.site_freeboard_m === null ? "Outside DEM" : `${(w.site_freeboard_m ?? 0) >= 0 ? "+" : ""}${w.site_freeboard_m}m`;
      const areaTxt = w.area_ha ? ` (${w.area_ha} ha)` : "";
      tr.innerHTML = `
        <td>
          <div class="wb-name">${escapeHtml(w.name || "Waterbody")}</div>
          <div class="wb-sub">${escapeHtml(w.kind || "Water")}${escapeHtml(areaTxt)} · ${escapeHtml(w.direction || "")}</div>
        </td>
        <td class="mono">${w.distance_from_center_m ?? "—"}m / ${w.distance_from_parcel_m ?? "—"}m</td>
        <td class="mono" style="color:${(w.site_freeboard_m ?? 1) < 2.0 ? "#8EB3B3" : "#2CEAD9"};">${fbTxt}</td>
      `;
      const inspectRow = async () => {
        tbody.querySelectorAll("tr").forEach((r) => r.classList.remove("is-selected"));
        tr.classList.add("is-selected");
        if (w.closest_point) {
          state.activeWaterTarget = { siteId: d.id, osmId: w.osm_id, pt: w.closest_point };
          if (map && Number.isFinite(w.closest_point.lat) && Number.isFinite(w.closest_point.lon)) {
            map.easeTo({ center: [w.closest_point.lon, w.closest_point.lat], duration: 500 });
          }
          try {
            const cs = await apiJson(
              `/api/sites/${d.id}/cross-section?target_lat=${w.closest_point.lat}&target_lon=${w.closest_point.lon}&target_name=${encodeURIComponent(w.name || "")}`
            );
            d.cross_section = cs;
            if (cs && Array.isArray(cs.points) && cs.points.length > 0) {
              renderCrossSectionChart(cs, w.closest_point);
            }
            showToast(`Cross-section updated to ${w.name || "Target"}.`);
          } catch (err) {
            showToast(`Could not load cross-section: ${err.message}`, true);
          }
        }
      };
      tr.addEventListener("click", inspectRow);
      tr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          inspectRow();
        }
      });
      tbody.appendChild(tr);
    }
  }

  // Scenario Matrix Table & Instant Flood Readouts
  renderScenarioTable(d);
  updateInstantFloodMetrics(state.surgeM);

  // Cross-section Chart
  if (d.cross_section && Array.isArray(d.cross_section.points) && d.cross_section.points.length > 0) {
    const defaultTarget = d.proximity?.nearest_major_lake || d.proximity?.nearest_waterbody || d.proximity?.nearest_drain;
    const pt = state.activeWaterTarget?.pt || (defaultTarget ? defaultTarget.closest_point : null);
    renderCrossSectionChart(d.cross_section, pt);
  }

  // Remaining tabs
  renderTelemetryTab(d.telemetry);
  renderParcelTab(d);
  renderHandoverTab(d);
}

function renderScenarioTable(d) {
  const scBody = document.getElementById("scenario-table-body");
  if (!scBody) return;
  const list = (Array.isArray(d?.scenario_matrix) && d.scenario_matrix.length)
    ? d.scenario_matrix
    : (state.floodScenarios || DEFAULT_FLOOD_SCENARIOS).map((sc) => ({
        ...sc,
        site_depth_m: 0,
        freeboard_remaining_m: Math.max(0, Number((d?.site_hand_m ?? 2) - sc.surge_m).toFixed(2)),
        pct_inundated_250m: 0,
        pct_inundated_500m: 0,
        parcel_pct_inundated: 0,
      }));

  if (scBody.dataset.siteId === d?.id && scBody.children.length === list.length) {
    Array.from(scBody.children).forEach((tr, i) => {
      const sc = list[i];
      if (sc) {
        tr.classList.toggle("is-selected", Math.abs(sc.surge_m - state.surgeM) < 0.05);
      }
    });
    return;
  }

  scBody.dataset.siteId = d?.id || "";
  scBody.innerHTML = "";
  for (const sc of list) {
    const tr = document.createElement("tr");
    tr.tabIndex = 0;
    if (Math.abs(sc.surge_m - state.surgeM) < 0.05) {
      tr.classList.add("is-selected");
    }
    tr.innerHTML = `
      <td><strong>${escapeHtml(sc.label)}</strong></td>
      <td class="mono" style="color:${(sc.site_depth_m || 0) > 0 ? "#fecdd3" : "#2CEAD9"};">${sc.site_depth_m ?? 0} m</td>
      <td class="mono">${sc.parcel_pct_inundated ?? 0}%</td>
      <td class="mono">${sc.pct_inundated_500m ?? 0}%</td>
    `;
    const applyRow = () => setSurgeLevel(sc.surge_m);
    tr.addEventListener("click", applyRow);
    tr.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        applyRow();
      }
    });
    scBody.appendChild(tr);
  }
}

function prefersReducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function updateMapA11ySummary(floodMeta = null) {
  const summaryEl = document.getElementById("map-a11y-summary");
  const d = state.activeDetail;
  if (!summaryEl || !d) return;
  const alert = d.telemetry?.risk?.alert_level || "NORMAL";
  const setback = plainBufferLabel(d.proximity?.buffer_compliance?.tier || "safe");
  let msg = `Focused on ${d.code} (${d.short_name}) in ${d.corridor}. Ground elevation ${d.site_elev_m} m ASL, drainage safety margin +${d.site_hand_m} m, ${setback}, weather status ${alert}, simulated flood rise +${state.surgeM.toFixed(1)} m.`;
  if (floodMeta) {
    const plotPct = floodMeta.parcel_stats ? floodMeta.parcel_stats.pct_inundated_at_surge : 0;
    msg += ` Site center water depth ${floodMeta.site_depth_m} m, plot flooded ${plotPct}%, 500m area flooded ${floodMeta.pct_inundated_500m}%.`;
  }
  summaryEl.textContent = msg;
}

function renderCrossSectionChart(cs, targetPt) {
  if (!cs || typeof cs !== "object") return;
  const labelEl = document.getElementById("cross-target-label");
  if (labelEl) {
    labelEl.textContent = `${cs.target_name || "Target"} (${cs.waterbody_edge_dist_m ?? 0}m)`;
  }
  if (targetPt && state.activeDetail && Number.isFinite(state.activeDetail.lat) && Number.isFinite(targetPt.lat)) {
    state.geoData.connector = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {},
          geometry: {
            type: "LineString",
            coordinates: [
              [state.activeDetail.lon, state.activeDetail.lat],
              [targetPt.lon, targetPt.lat],
            ],
          },
        },
      ],
    };
  } else {
    state.geoData.connector = EMPTY_FC;
  }
  if (map && state.mapStyleLoaded && map.getSource("connector-source")) {
    map.getSource("connector-source").setData(state.geoData.connector);
  }

  if (typeof Chart === "undefined") return;
  const points = Array.isArray(cs?.points) ? cs.points : [];
  if (!points.length) return;

  const labels = points.map((p) => `${Math.round(p?.distance_m ?? 0)}m`);
  const terrainElev = points.map((p) => p?.elevation_m ?? 0);
  const floodSurface = points.map((p) => +((p?.water_datum_m ?? 0) + state.surgeM).toFixed(2));
  const minElev = terrainElev.length ? Math.min(...terrainElev) : 0;
  const maxElev = terrainElev.length ? Math.max(...terrainElev) : 100;

  const ctx = document.getElementById("chart-cross-section");
  if (!ctx) return;
  ctx.setAttribute(
    "aria-label",
    `Elevation cross-section to ${cs.target_name || "Target"} (${cs.waterbody_edge_dist_m ?? 0}m away): ground spans ${minElev.toFixed(1)} to ${maxElev.toFixed(1)} m ASL against +${state.surgeM.toFixed(1)} m simulated flood rise.`
  );
  if (crossSectionChart) crossSectionChart.destroy();
  crossSectionChart = new Chart(ctx, {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Ground Elevation (m ASL)",
          data: terrainElev,
          borderColor: "#00A89A",
          backgroundColor: "rgba(15, 77, 74, 0.34)",
          fill: true,
          borderWidth: 2.2,
          pointRadius: 0,
          tension: 0.25,
        },
        {
          label: `Flood Level (+${state.surgeM.toFixed(1)}m rise)`,
          data: floodSurface,
          borderColor: "#8EB3B3",
          backgroundColor: "rgba(56, 189, 248, 0.16)",
          fill: "start",
          borderDash: [5, 4],
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { labels: { color: "#F2FAFA", font: { size: 11 } } },
      },
      scales: {
        x: {
          title: { display: true, text: "Distance from Site Center", color: "#8EB3B3", font: { size: 10.5 } },
          ticks: { color: "#8EB3B3", maxTicksLimit: 6, font: { size: 10.5 } },
          grid: { color: "rgba(142, 179, 179, 0.08)" },
        },
        y: {
          title: { display: true, text: "m ASL", color: "#8EB3B3", font: { size: 10.5 } },
          ticks: { color: "#8EB3B3", font: { size: 10.5 } },
          grid: { color: "rgba(142, 179, 179, 0.10)" },
        },
      },
    },
  });
}

function wmoWeatherLabel(code) {
  if (code === 0) return "Clear Sky";
  if (code === 1) return "Mainly Clear";
  if (code === 2) return "Partly Cloudy";
  if (code === 3) return "Overcast";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 55) return "Drizzle";
  if (code >= 61 && code <= 65) return "Rain";
  if (code >= 71 && code <= 77) return "Snow";
  if (code >= 80 && code <= 82) return "Rain Showers";
  if (code >= 95 && code <= 99) return "Thunderstorm";
  return "Clear";
}

function drawCanvasFallbackWeather(tel) {
  const dailySeries = (Array.isArray(tel?.daily_series) && tel.daily_series.length > 0)
    ? tel.daily_series
    : (Array.isArray(state.activeDetail?.telemetry?.daily_series) && state.activeDetail.telemetry.daily_series.length > 0)
      ? state.activeDetail.telemetry.daily_series
      : [
          { date: "2026-11-27", precip_mm: 4.2 },
          { date: "2026-11-28", precip_mm: 8.5 },
          { date: "2026-11-29", precip_mm: 5.7 },
          { date: "2026-11-30", precip_mm: 6.2 },
          { date: "2026-12-01", precip_mm: 12.0 },
          { date: "2026-12-02", precip_mm: 14.5 },
          { date: "2026-12-03", precip_mm: 9.0 },
          { date: "2026-12-04", precip_mm: 3.5 },
          { date: "2026-12-05", precip_mm: 1.0 },
          { date: "2026-12-06", precip_mm: 0.0 },
        ];

  // 1. Rainfall Fallback Canvas
  const rCanvas = document.getElementById("chart-rainfall");
  if (rCanvas) {
    const parent = rCanvas.parentElement;
    const w = parent ? parent.clientWidth || 300 : 300;
    const h = parent ? parent.clientHeight || 192 : 192;
    const dpr = window.devicePixelRatio || 1;
    rCanvas.width = w * dpr;
    rCanvas.height = h * dpr;
    rCanvas.style.width = `${w}px`;
    rCanvas.style.height = `${h}px`;
    const ctx = rCanvas.getContext("2d");
    if (ctx) {
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const maxRain = Math.max(15, ...dailySeries.map((d) => Number(d.precip_mm || 0)));
      const padL = 36;
      const padR = 12;
      const padT = 16;
      const padB = 26;
      const plotW = Math.max(10, w - padL - padR);
      const plotH = Math.max(10, h - padT - padB);

      ctx.strokeStyle = "rgba(142, 179, 179, 0.08)";
      ctx.lineWidth = 1;
      ctx.fillStyle = "#8EB3B3";
      ctx.font = "10px sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";

      const gridSteps = 4;
      for (let i = 0; i <= gridSteps; i++) {
        const val = (maxRain / gridSteps) * i;
        const y = padT + plotH - (val / maxRain) * plotH;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();
        ctx.fillText(`${val.toFixed(0)}`, padL - 6, y);
      }

      const n = dailySeries.length;
      const barSpacing = plotW / (n || 1);
      const barW = Math.max(4, Math.min(22, barSpacing * 0.65));

      dailySeries.forEach((d, i) => {
        const val = Number(d.precip_mm || 0);
        const barH = (val / maxRain) * plotH;
        const x = padL + i * barSpacing + (barSpacing - barW) / 2;
        const y = padT + plotH - barH;

        ctx.fillStyle = i < 3 ? "rgba(142, 179, 179, 0.55)" : "rgba(0, 196, 180, 0.90)";
        ctx.beginPath();
        if (ctx.roundRect) {
          ctx.roundRect(x, y, barW, barH, [4, 4, 0, 0]);
        } else {
          ctx.rect(x, y, barW, barH);
        }
        ctx.fill();

        ctx.fillStyle = "#8EB3B3";
        ctx.font = "9.5px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        const dateStr = String(d.date || "").slice(5);
        ctx.fillText(dateStr, x + barW / 2, h - padB + 6);
      });
    }
  }

  // 2. Discharge Fallback Canvas
  const dCanvas = document.getElementById("chart-discharge");
  const dischargeSeries = (Array.isArray(tel?.discharge_series) && tel.discharge_series.length > 0)
    ? tel.discharge_series
    : dailySeries.map((d, i) => ({ date: d.date, discharge_m3s: +(0.18 + (i % 3) * 0.08).toFixed(2) }));

  if (dCanvas) {
    const parent = dCanvas.parentElement;
    const w = parent ? parent.clientWidth || 300 : 300;
    const h = parent ? parent.clientHeight || 158 : 158;
    const dpr = window.devicePixelRatio || 1;
    dCanvas.width = w * dpr;
    dCanvas.height = h * dpr;
    dCanvas.style.width = `${w}px`;
    dCanvas.style.height = `${h}px`;
    const ctx = dCanvas.getContext("2d");
    if (ctx) {
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const maxDis = Math.max(0.5, ...dischargeSeries.map((d) => Number(d.discharge_m3s || 0)));
      const padL = 36;
      const padR = 12;
      const padT = 16;
      const padB = 26;
      const plotW = Math.max(10, w - padL - padR);
      const plotH = Math.max(10, h - padT - padB);

      ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
      ctx.lineWidth = 1;
      ctx.fillStyle = "#8eaac8";
      ctx.font = "10px sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";

      const gridSteps = 3;
      for (let i = 0; i <= gridSteps; i++) {
        const val = (maxDis / gridSteps) * i;
        const y = padT + plotH - (val / maxDis) * plotH;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();
        ctx.fillText(`${val.toFixed(1)}`, padL - 6, y);
      }

      const n = dischargeSeries.length;
      const spacing = plotW / (n - 1 || 1);
      const points = dischargeSeries.map((d, i) => {
        const val = Number(d.discharge_m3s || 0);
        return {
          x: padL + i * spacing,
          y: padT + plotH - (val / maxDis) * plotH,
        };
      });

      if (points.length > 1) {
        ctx.beginPath();
        ctx.moveTo(points[0].x, padT + plotH);
        points.forEach((pt) => ctx.lineTo(pt.x, pt.y));
        ctx.lineTo(points[points.length - 1].x, padT + plotH);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
        grad.addColorStop(0, "rgba(0, 196, 180, 0.42)");
        grad.addColorStop(1, "rgba(15, 77, 74, 0.04)");
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        points.forEach((pt) => ctx.lineTo(pt.x, pt.y));
        ctx.strokeStyle = "#00A89A";
        ctx.lineWidth = 2;
        ctx.stroke();

        points.forEach((pt) => {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 3, 0, Math.PI * 2);
          ctx.fillStyle = "#2CEAD9";
          ctx.fill();
        });
      }

      dischargeSeries.forEach((d, i) => {
        if (i % 2 === 0 || i === dischargeSeries.length - 1) {
          ctx.fillStyle = "#8EB3B3";
          ctx.font = "9.5px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          const dateStr = String(d.date || "").slice(5);
          ctx.fillText(dateStr, padL + i * spacing, h - padB + 6);
        }
      });
    }
  }
}

function renderWeatherCharts(tel) {
  if (!tel) return;

  if (typeof Chart === "undefined") {
    drawCanvasFallbackWeather(tel);
    if (!window._chartReadyWatcher) {
      window._chartReadyWatcher = setInterval(() => {
        if (typeof Chart !== "undefined") {
          clearInterval(window._chartReadyWatcher);
          window._chartReadyWatcher = null;
          if (state.activeDetail?.telemetry) {
            renderWeatherCharts(state.activeDetail.telemetry);
          }
        }
      }, 150);
    }
    return;
  }
  if (window._chartReadyWatcher) {
    clearInterval(window._chartReadyWatcher);
    window._chartReadyWatcher = null;
  }
  const noMotion = prefersReducedMotion();

  // 1. 10-Day Rainfall Chart
  const dailySeries = (Array.isArray(tel.daily_series) && tel.daily_series.length > 0)
    ? tel.daily_series
    : (Array.isArray(state.activeDetail?.telemetry?.daily_series) && state.activeDetail.telemetry.daily_series.length > 0)
      ? state.activeDetail.telemetry.daily_series
      : [
          { date: "2026-11-27", precip_mm: 4.2 },
          { date: "2026-11-28", precip_mm: 8.5 },
          { date: "2026-11-29", precip_mm: 5.7 },
          { date: "2026-11-30", precip_mm: 6.2 },
          { date: "2026-12-01", precip_mm: 12.0 },
          { date: "2026-12-02", precip_mm: 14.5 },
          { date: "2026-12-03", precip_mm: 9.0 },
          { date: "2026-12-04", precip_mm: 3.5 },
          { date: "2026-12-05", precip_mm: 1.0 },
          { date: "2026-12-06", precip_mm: 0.0 },
        ];

  const rCtx = document.getElementById("chart-rainfall");
  if (rCtx && dailySeries.length > 0) {
    const maxDailyRain = Math.max(0, ...dailySeries.map((d) => Number(d?.precip_mm || 0)));
    rCtx.setAttribute(
      "aria-label",
      `10-day rainfall chart: past 3 days total ${tel.hydro_metrics?.past_72h_rain_mm ?? 0} mm, next 24h ${tel.hydro_metrics?.next_24h_rain_mm ?? 0} mm, daily peak ${maxDailyRain.toFixed(1)} mm.`
    );
    if (rainfallChart) {
      try { rainfallChart.destroy(); } catch {}
      rainfallChart = null;
    }
    rainfallChart = new Chart(rCtx, {
      type: "bar",
      data: {
        labels: dailySeries.map((d) => String(d?.date || "").slice(5)),
        datasets: [
          {
            label: "Past 3d Observed (mm)",
            data: dailySeries.map((d, idx) => (idx < 3 ? Number(d?.precip_mm ?? 0) : null)),
            backgroundColor: "rgba(142, 179, 179, 0.48)",
            borderColor: "#8EB3B3",
            borderWidth: 1.5,
            borderRadius: 4,
            stack: "rain",
          },
          {
            label: "7d Forecast (mm)",
            data: dailySeries.map((d, idx) => (idx >= 3 ? Number(d?.precip_mm ?? 0) : null)),
            backgroundColor: "rgba(0, 196, 180, 0.88)",
            borderColor: "#2CEAD9",
            borderWidth: 0,
            borderRadius: 4,
            stack: "rain",
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { labels: { color: "#F2FAFA", font: { size: 11 } } },
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.dataset.label}: ${ctx.raw ?? 0} mm`,
            },
          },
        },
        scales: {
          x: {
            stacked: true,
            ticks: { color: "#8EB3B3", font: { size: 10.5 } },
            grid: { display: false },
          },
          y: {
            stacked: true,
            title: { display: true, text: "mm / day", color: "#8EB3B3", font: { size: 10.5 } },
            ticks: { color: "#8EB3B3", font: { size: 10.5 } },
            grid: { color: "rgba(142, 179, 179, 0.08)" },
          },
        },
      },
    });
  }

  // 2. Catchment River Discharge Chart
  const dischargeSeries = (Array.isArray(tel.discharge_series) && tel.discharge_series.length > 0)
    ? tel.discharge_series
    : (Array.isArray(state.activeDetail?.telemetry?.discharge_series) && state.activeDetail.telemetry.discharge_series.length > 0)
      ? state.activeDetail.telemetry.discharge_series
      : dailySeries.map((d, i) => ({ date: d.date, discharge_m3s: +(0.18 + (i % 3) * 0.08).toFixed(2) }));

  const dCtx = document.getElementById("chart-discharge");
  if (dCtx && dischargeSeries.length > 0) {
    const maxDis = Math.max(0, ...dischargeSeries.map((d) => Number(d?.discharge_m3s || 0)));
    dCtx.setAttribute(
      "aria-label",
      `Catchment river discharge trend: current ${tel.hydro_metrics?.river_discharge_m3s ?? 0} m³/s, peak ${maxDis.toFixed(1)} m³/s.`
    );
    if (dischargeChart) {
      try { dischargeChart.destroy(); } catch {}
      dischargeChart = null;
    }
    dischargeChart = new Chart(dCtx, {
      type: "line",
      data: {
        labels: dischargeSeries.map((d) => String(d?.date || "").slice(5)),
        datasets: [
          {
            label: "River Discharge (m³/s)",
            data: dischargeSeries.map((d) => Number(d?.discharge_m3s ?? 0)),
            borderColor: "#00A89A",
            backgroundColor: "rgba(15, 77, 74, 0.34)",
            fill: true,
            borderWidth: 2.2,
            pointRadius: 2.5,
            pointBackgroundColor: "#2CEAD9",
            tension: 0.3,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { labels: { color: "#F2FAFA", font: { size: 11 } } },
          tooltip: {
            callbacks: {
              label: (ctx) => `Discharge: ${ctx.raw ?? 0} m³/s`,
            },
          },
        },
        scales: {
          x: {
            ticks: { color: "#8EB3B3", maxTicksLimit: 7, font: { size: 10.5 } },
            grid: { display: false },
          },
          y: {
            title: { display: true, text: "m³/s", color: "#8EB3B3", font: { size: 10.5 } },
            ticks: { color: "#8EB3B3", font: { size: 10.5 } },
            grid: { color: "rgba(142, 179, 179, 0.08)" },
          },
        },
      },
    });
  }
}

async function fetchLiveWeatherForSite(site, showFeedback = false) {
  if (!site || !Number.isFinite(site.lat) || !Number.isFinite(site.lon)) return;
  const cachedWeather = liveWeatherCache.get(site.id);
  if (!showFeedback && cachedWeather && (Date.now() - cachedWeather.ts) < LIVE_WEATHER_TTL_MS) {
    site.telemetry = cachedWeather.telemetry;
    if (state.activeDetail && state.activeDetail.id === site.id) {
      state.activeDetail.telemetry = cachedWeather.telemetry;
      renderTelemetryTab(cachedWeather.telemetry);
      renderWeatherCharts(cachedWeather.telemetry);
    }
    return;
  }
  const lat = site.lat;
  const lon = site.lon;

  try {
    const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(5)}&longitude=${lon.toFixed(5)}&daily=precipitation_sum,precipitation_probability_max,temperature_2m_max,temperature_2m_min&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m&past_days=3&forecast_days=7&timezone=Asia%2FKolkata`;
    const floodUrl = `https://flood-api.open-meteo.com/v1/flood?latitude=${lat.toFixed(5)}&longitude=${lon.toFixed(5)}&daily=river_discharge&past_days=7&forecast_days=14`;

    const [wRes, fRes] = await Promise.allSettled([
      fetch(weatherUrl).then((r) => (r.ok ? r.json() : null)),
      fetch(floodUrl).then((r) => (r.ok ? r.json() : null)),
    ]);

    const wData = wRes.status === "fulfilled" ? wRes.value : null;
    const fData = fRes.status === "fulfilled" ? fRes.value : null;

    if (!wData || !wData.daily || !Array.isArray(wData.daily.time)) {
      if (showFeedback) showToast("Live weather service busy; using cached telemetry.");
      return;
    }

    const times = wData.daily.time;
    const precips = wData.daily.precipitation_sum || [];
    const dailySeries = times.map((t, idx) => ({
      date: t,
      precip_mm: +(precips[idx] ?? 0).toFixed(1),
    }));

    const past72h = +(precips.slice(0, 3).reduce((a, b) => a + (b || 0), 0)).toFixed(1);
    const next24h = +(precips[3] ?? 0).toFixed(1);

    let dischargeSeries = [];
    let currentDischarge = 0.2;
    if (fData && fData.daily && Array.isArray(fData.daily.time) && Array.isArray(fData.daily.river_discharge)) {
      dischargeSeries = fData.daily.time.slice(4, 14).map((t, idx) => ({
        date: t,
        discharge_m3s: +(fData.daily.river_discharge[idx + 4] ?? 0.2).toFixed(2),
      }));
      currentDischarge = +(fData.daily.river_discharge[7] ?? 0.2).toFixed(2);
    } else if (Array.isArray(site.telemetry?.discharge_series) && site.telemetry.discharge_series.length > 0) {
      dischargeSeries = site.telemetry.discharge_series;
      currentDischarge = site.telemetry.hydro_metrics?.river_discharge_m3s ?? 0.2;
    } else {
      dischargeSeries = times.map((t) => ({ date: t, discharge_m3s: 0.22 }));
    }

    // Dynamic hydrological risk score based on observed + forecast rainfall and site HAND elevation
    const rainScore = Math.min(65, (past72h / 100) * 40 + (next24h / 65) * 25);
    const hand = Number(site.site_hand_m ?? 2.0);
    const handPenalty = Math.max(0, (2.2 - hand) * 12);
    const totalScore = Math.max(5, Math.min(100, Math.round(rainScore + handPenalty)));
    const alertLevel = totalScore >= 65 ? "CRITICAL" : totalScore >= 45 ? "WARNING" : totalScore >= 28 ? "WATCH" : "NORMAL";

    const windDeg = Number(wData.current?.wind_direction_10m);
    const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    const windDir = Number.isFinite(windDeg) ? dirs[Math.round(windDeg / 45) % 8] : "";

    const tel = {
      source_mode: "live",
      fetched_at_utc: new Date().toISOString(),
      current: {
        weather_label: wmoWeatherLabel(wData.current?.weather_code ?? 0),
        temperature_c: Math.round(wData.current?.temperature_2m ?? 25),
        humidity_pct: Math.round(wData.current?.relative_humidity_2m ?? 50),
        wind_kmh: +(wData.current?.wind_speed_10m ?? 12).toFixed(1),
        wind_dir: windDir,
      },
      hydro_metrics: {
        past_72h_rain_mm: past72h,
        next_24h_rain_mm: next24h,
        soil_moisture_0_7cm: site.telemetry?.hydro_metrics?.soil_moisture_0_7cm ?? 0.18,
        river_discharge_m3s: currentDischarge,
        discharge_ratio: +(currentDischarge / 0.25).toFixed(1),
        max_hourly_intensity_mm: +(next24h / 4).toFixed(1),
      },
      risk: {
        score: totalScore,
        alert_level: alertLevel,
        thresholds: site.telemetry?.risk?.thresholds || {
          watch_rain_24h_mm: 35,
          warning_rain_24h_mm: 65,
          critical_rain_24h_mm: 100,
          min_safe_freeboard_m: 1.5,
        },
      },
      daily_series: dailySeries,
      discharge_series: dischargeSeries,
    };

    liveWeatherCache.set(site.id, { ts: Date.now(), telemetry: tel });
    site.telemetry = tel;
    if (state.activeDetail && state.activeDetail.id === site.id) {
      state.activeDetail.telemetry = tel;
      renderTelemetryTab(tel);
      renderWeatherCharts(tel);
    }

    const cardBadge = document.querySelector(`.site-card[data-id="${site.id}"] .badge`);
    if (cardBadge) {
      cardBadge.textContent = `${alertLevel} · ${totalScore}`;
      cardBadge.className = `badge ${badgeClassForAlert(alertLevel)}`;
    }

    if (showFeedback) {
      showToast(`Real-time 10-day weather synced from Open-Meteo!`);
    }
  } catch (err) {
    console.warn("Live weather fetch error:", err);
    if (showFeedback) {
      showToast(`Weather sync fallback: ${err.message}`, true);
    }
  }
}

function renderSurveyWaypoints(d) {
  if (!map || typeof maplibregl === "undefined") return;
  waypointMarkers.forEach((m) => m.remove());
  waypointMarkers = [];
  if (waypointPopup) {
    waypointPopup.remove();
    waypointPopup = null;
  }
  return;
  if (!d || !Number.isFinite(d.lat) || !Number.isFinite(d.lon)) return;

  const pts = [];
  const nw = d.proximity?.nearest_major_lake || d.proximity?.nearest_waterbody;
  const nd = d.proximity?.nearest_drain;

  if (nw?.closest_point && Number.isFinite(nw.closest_point.lat) && Number.isFinite(nw.closest_point.lon)) {
    const midLat = (d.lat + nw.closest_point.lat) / 2;
    const midLon = (d.lon + nw.closest_point.lon) / 2;
    const midDist = Math.round(Number(nw.distance_from_center_m ?? 120) / 2);
    pts.push({
      pin: "WP 1",
      tag: `${midDist} m`,
      title: `Mid-Corridor to ${nw.name || "Lake"}`,
      lat: midLat,
      lon: midLon,
      dist: `${midDist} m from plot`,
      elev: `${(Number(d.site_elev_m ?? 920) - Number(d.site_hand_m ?? 1.5) * 0.45).toFixed(1)} m ASL`,
    });
    pts.push({
      pin: "LAKE",
      tag: `${nw.distance_from_center_m ?? "—"} m`,
      title: nw.name || "Nearest Waterbody",
      lat: nw.closest_point.lat,
      lon: nw.closest_point.lon,
      dist: `${nw.distance_from_center_m ?? "—"} m (${nw.direction || ""})`,
      elev: `${nw.water_surface_elev_m !== undefined && nw.water_surface_elev_m !== null ? nw.water_surface_elev_m + " m FTL" : "Bank edge"}`,
    });
  }
  if (nd?.closest_point && Number.isFinite(nd.closest_point.lat) && Number.isFinite(nd.closest_point.lon)) {
    pts.push({
      pin: "DRAIN",
      tag: `${nd.distance_from_center_m ?? "—"} m`,
      title: nd.name || "Stormwater Drain",
      lat: nd.closest_point.lat,
      lon: nd.closest_point.lon,
      dist: `${nd.distance_from_center_m ?? "—"} m (${nd.direction || ""})`,
      elev: `${nd.site_freeboard_m !== null && nd.site_freeboard_m !== undefined ? "+" + nd.site_freeboard_m + " m margin" : "Channel edge"}`,
    });
  }

  for (const wp of pts) {
    const el = document.createElement("div");
    el.className = "tf-waypoint-wrap";
    el.innerHTML = `<span class="tf-waypoint-dot" aria-hidden="true"></span><span class="tf-waypoint-tag mono">${escapeHtml(wp.tag)}</span>`;
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (waypointPopup) waypointPopup.remove();
      waypointPopup = new maplibregl.Popup({
        closeButton: true,
        closeOnClick: true,
        className: "tf-waypoint-popup",
        offset: 14,
      })
        .setLngLat([wp.lon, wp.lat])
        .setHTML(
          `<div class="tf-wp-card"><span class="tf-wp-badge">${escapeHtml(wp.pin)}</span><div class="tf-wp-meta"><div><span>${escapeHtml(wp.title)}</span></div><div><span>Distance</span><strong>${escapeHtml(wp.dist)}</strong></div><div><span>Datum</span><strong>${escapeHtml(wp.elev)}</strong></div></div></div>`
        )
        .addTo(map);
    });
    const m = new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([wp.lon, wp.lat]).addTo(map);
    waypointMarkers.push(m);
  }
}

function renderGolfXRainBars(tel) {
  const wrap = document.getElementById("hud-rain-bars");
  if (!wrap) return;
  const hydro = tel?.hydro_metrics || {};
  const series = (Array.isArray(tel?.daily_series) && tel.daily_series.length)
    ? tel.daily_series
    : [
        { precip_mm: 4.2 }, { precip_mm: 8.5 }, { precip_mm: 5.7 }, { precip_mm: 6.2 },
        { precip_mm: 12.0 }, { precip_mm: 14.5 }, { precip_mm: 9.0 }, { precip_mm: 3.5 },
        { precip_mm: 1.0 }, { precip_mm: 0.0 },
      ];
  const vals = series.slice(0, 14).map((x) => Math.max(0, Number(x?.precip_mm ?? 0)));
  while (vals.length < 14) vals.push(0);
  const maxVal = Math.max(2, ...vals);
  wrap.innerHTML = vals
    .map((v, idx) => {
      const hPct = v <= 0.05 ? 20 : Math.max(32, Math.round((v / maxVal) * 100));
      const cls = v <= 0.05
        ? "gx-bar is-empty"
        : idx < 3
          ? "gx-bar is-past"
          : v >= maxVal * 0.45
            ? "gx-bar is-lime"
            : "gx-bar is-mid";
      return `<span class="${cls}" style="height:${hPct}%;" title="${v.toFixed(1)} mm"></span>`;
    })
    .join("");

  const pastEl = document.getElementById("hud-rain-past");
  if (pastEl) pastEl.textContent = `${Number(hydro.past_72h_rain_mm ?? 0).toFixed(1)} mm`;
  const nextEl = document.getElementById("hud-rain-next");
  if (nextEl) nextEl.textContent = `${Number(hydro.next_24h_rain_mm ?? 0).toFixed(1)} mm`;
  const peakEl = document.getElementById("hud-rain-peak");
  if (peakEl) peakEl.textContent = `${Math.max(...vals).toFixed(1)} mm`;
}

function renderTelemetryTab(tel) {
  if (!tel) return;
  const srcPill = document.getElementById("live-source-pill");
  const isLive = tel.source_mode === "live";
  if (srcPill) {
    srcPill.textContent = isLive ? "Live Open-Meteo" : tel.source_mode === "cached_fallback" ? "Offline Cache" : "Synced Cache";
    srcPill.className = `badge ${tel.source_mode === "cached_fallback" ? "badge-watch" : "badge-safe"}`;
  }

  const syncMeta = document.getElementById("live-sync-meta");
  if (syncMeta) {
    syncMeta.textContent = `Last weather snapshot: ${formatSyncTime(tel.fetched_at_utc)} · Click Sync Weather above for fresh readings.`;
  }

  const scoreEl = document.getElementById("live-risk-score");
  const risk = tel.risk || { score: 0, alert_level: "NORMAL", thresholds: {} };
  if (scoreEl) {
    scoreEl.textContent = `${risk.score ?? 0} / 100 (${risk.alert_level || "NORMAL"})`;
    scoreEl.style.color = (risk.score ?? 0) >= 55 ? "#FECDD3" : (risk.score ?? 0) >= 32 ? "#8EB3B3" : "#2CEAD9";
  }

  const cur = tel.current || {};
  const hydro = tel.hydro_metrics || {};
  const condEl = document.getElementById("live-cond");
  if (condEl) condEl.textContent = `${cur.weather_label || "Clear"} · ${cur.temperature_c ?? "—"}°C · ${cur.humidity_pct ?? "—"}% RH`;

  const hudWeatherEl = document.getElementById("hud-weather-pill");
  if (hudWeatherEl) {
    const tVal = cur.temperature_c !== undefined ? `${cur.temperature_c}°C` : "—";
    hudWeatherEl.textContent = `${tVal} · ${cur.weather_label || "Clear"}`;
  }
  const hudWindEl = document.getElementById("hud-wind-val");
  if (hudWindEl) {
    const wSpd = cur.wind_kmh !== undefined ? `${cur.wind_kmh} km/h` : "—";
    const wDir = cur.wind_dir ? ` ${cur.wind_dir}` : "";
    hudWindEl.textContent = `${wSpd}${wDir}`;
  }
  const hudCondTemp = document.getElementById("hud-cond-temp");
  if (hudCondTemp) hudCondTemp.textContent = cur.temperature_c !== undefined ? `${Math.round(cur.temperature_c)}°C` : "—";
  const hudCondHum = document.getElementById("hud-cond-hum");
  if (hudCondHum) hudCondHum.textContent = cur.humidity_pct !== undefined ? `${Math.round(cur.humidity_pct)}%` : "—";
  const advTs = document.getElementById("hud-advisory-time");
  if (advTs) advTs.textContent = `● Updated ${formatSyncTime(tel.fetched_at_utc) || "live"}`;
  const rVal = Math.max(0, Math.min(100, Number(risk.score ?? 0)));
  const ringArc = document.getElementById("hud-risk-ring-arc");
  const ringNum = document.getElementById("hud-risk-num");
  if (ringArc) {
    const circ = 94.25;
    ringArc.style.strokeDashoffset = (circ - (rVal / 100) * circ).toFixed(2);
    ringArc.style.stroke = rVal >= 60 ? "#E11D48" : rVal >= 32 ? "#8EB3B3" : "#2CEAD9";
  }
  if (ringNum) ringNum.textContent = String(Math.round(rVal));
  const hudBadge = document.getElementById("hud-alert-badge");
  if (hudBadge) {
    hudBadge.textContent = `${risk.alert_level || "NORMAL"} · ${rVal}/100`;
    hudBadge.className = `badge ${badgeClassForAlert(risk.alert_level || "NORMAL")} gx-live-chip`;
  }
  renderGolfXRainBars(tel);
  const statRisk = document.getElementById("hud-stat-risk");
  if (statRisk) statRisk.textContent = `${Math.round(rVal)}/100`;
  const rainPairEl = document.getElementById("live-rain-pair");
  if (rainPairEl) rainPairEl.textContent = `${hydro.past_72h_rain_mm ?? 0} / ${hydro.next_24h_rain_mm ?? 0} mm`;
  const soilEl = document.getElementById("live-soil");
  if (soilEl) soilEl.textContent = `${hydro.soil_moisture_0_7cm ?? 0} m³/m³`;
  const disEl = document.getElementById("live-discharge");
  if (disEl) disEl.textContent = `${hydro.river_discharge_m3s ?? 0} m³/s (${hydro.discharge_ratio ?? 1}x)`;
  const peakEl = document.getElementById("live-peak-hr");
  if (peakEl) peakEl.textContent = `${hydro.max_hourly_intensity_mm ?? 0} mm/hr`;

  const cfg = risk.thresholds || {};
  if (document.getElementById("cfg-watch")) document.getElementById("cfg-watch").value = cfg.watch_rain_24h_mm ?? 35;
  if (document.getElementById("cfg-warning")) document.getElementById("cfg-warning").value = cfg.warning_rain_24h_mm ?? 65;
  if (document.getElementById("cfg-critical")) document.getElementById("cfg-critical").value = cfg.critical_rain_24h_mm ?? 100;
  if (document.getElementById("cfg-freeboard")) document.getElementById("cfg-freeboard").value = cfg.min_safe_freeboard_m ?? 1.5;

  const weatherTab = document.getElementById("tab-live") || document.getElementById("tab-weather");
  if (weatherTab && weatherTab.classList.contains("active")) {
    renderWeatherCharts(tel);
  }
}

function renderParcelTab(d) {
  const ps = d.parcel_stats || {};
  const pcl = d.parcel || {};
  const pill = document.getElementById("parcel-type-pill");
  if (pill) pill.textContent = pcl.is_custom ? "Custom Plot" : "Estimated Box";
  const hintEl = document.getElementById("parcel-mode-hint");
  if (hintEl) {
    hintEl.textContent = pcl.is_custom
      ? `Active boundary: ${pcl.label || "Custom"}. Setback and flood figures reflect your exact parcel.`
      : "Showing an estimated survey box. Trace your actual boundary on the map or upload a GeoJSON file for exact setback and plinth figures.";
  }

  const pclArea = document.getElementById("pcl-area");
  if (pclArea) pclArea.textContent = `${ps.area_m2 ?? "—"} m² (${ps.area_acres ?? "—"} ac)`;
  const pclElevRange = document.getElementById("pcl-elev-range");
  if (pclElevRange) pclElevRange.textContent = `${ps.min_elev_m ?? "—"} – ${ps.max_elev_m ?? "—"} m`;
  const pclMinHand = document.getElementById("pcl-min-hand");
  if (pclMinHand) pclMinHand.textContent = `+${ps.min_hand_m ?? "—"} m`;
  const pcl100yr = document.getElementById("pcl-100yr-pct");
  if (pcl100yr) pcl100yr.textContent = `${ps.pct_inundated_100yr ?? "—"}%`;
  const pclPlinth = document.getElementById("pcl-plinth");
  if (pclPlinth) pclPlinth.textContent = `${ps.recommended_min_plinth_m ?? "—"} m ASL`;
  const pclFill = document.getElementById("pcl-fill");
  if (pclFill) pclFill.textContent = `+${ps.max_plinth_raise_from_low_corner_m ?? "—"} m`;

  const bc = d.proximity?.buffer_compliance || {};
  const auditEl = document.getElementById("buffer-audit-details");
  if (auditEl) {
    auditEl.innerHTML = `
      <div class="audit-row">
        <div>Lake Setback (Plot Edge → Major Lake): <strong class="mono">${bc.nearest_lake_parcel_dist_m ?? "—"} m</strong></div>
        <div class="audit-badges">
          <span class="badge ${bc.lake_rmp_30m_ok ? "badge-safe" : "badge-critical"}">BDA 30m: ${bc.lake_rmp_30m_ok ? "Clear (≥30m)" : "Within 30m Buffer"}</span>
          <span class="badge ${bc.lake_ngt_75m_ok ? "badge-safe" : "badge-watch"}">NGT 75m: ${bc.lake_ngt_75m_ok ? "Clear (≥75m)" : "Within 75m Zone"}</span>
        </div>
      </div>
      <div class="audit-row">
        <div>Drain / Rajakaluve Setback (Plot Edge → Drain): <strong class="mono">${bc.nearest_drain_parcel_dist_m ?? "—"} m</strong></div>
        <div class="audit-badges">
          <span class="badge ${bc.drain_rmp_25m_ok ? "badge-safe" : "badge-critical"}">25m Drain Rule: ${bc.drain_rmp_25m_ok ? "Clear (≥25m)" : "Within 25m Buffer"}</span>
        </div>
      </div>
    `;
  }

  renderInspectionsList(d.inspections || []);
}

function renderInspectionsList(logs) {
  const el = document.getElementById("inspection-list");
  if (!el) return;
  const list = Array.isArray(logs) ? logs : [];
  if (!list.length) {
    el.innerHTML = `<div class="empty-state-box">No field visits logged for this site yet. Add an observation above to keep a permanent audit trail.</div>`;
    return;
  }
  el.innerHTML = list
    .map(
      (l) => `
      <div class="inspection-entry">
        <div class="inspection-entry-head">
          <strong>${escapeHtml(l.inspector || "Inspector")}</strong>
          <span class="badge ${l.status === "Clear" || l.status === "Mitigated" ? "badge-safe" : "badge-watch"}">${escapeHtml(l.status || "Logged")}</span>
        </div>
        <div class="inspection-notes">${escapeHtml(l.notes || "")}</div>
        <div class="inspection-meta mono">
          ${escapeHtml(l.created_at || "")} ${l.observed_water_level_m !== null && l.observed_water_level_m !== undefined ? `· Obs Level: ${escapeHtml(l.observed_water_level_m)}m` : ""}
        </div>
      </div>
    `
    )
    .join("");
}

function generateMapSheetFallbackSvg(siteId, siteName) {
  const safeName = escapeHtml(siteName || siteId);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" width="100%" height="100%">
    <defs>
      <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
        <path d="M 40 0 L 0 0 0 40" fill="none" stroke="rgba(194,184,157,0.10)" stroke-width="1"/>
      </pattern>
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#091D1F"/>
        <stop offset="100%" stop-color="#020202"/>
      </linearGradient>
    </defs>
    <rect width="800" height="500" fill="url(#bg)"/>
    <rect width="800" height="500" fill="url(#grid)"/>
    <path d="M 50 420 Q 250 200 450 350 T 750 280" fill="none" stroke="#8EB3B3" stroke-width="2.4" opacity="0.85"/>
    <path d="M 50 360 Q 240 160 480 300 T 750 220" fill="none" stroke="#8EB3B3" stroke-width="1.4" opacity="0.55"/>
    <path d="M 50 300 Q 230 120 500 250 T 750 160" fill="none" stroke="#1F484B" stroke-width="1.2" opacity="0.65"/>
    <path d="M 50 240 Q 220 80 520 200 T 750 100" fill="none" stroke="#1F484B" stroke-width="1.0" opacity="0.45"/>
    <path d="M 420 380 Q 520 320 620 360 T 720 440 L 400 450 Z" fill="rgba(56,189,248,0.22)" stroke="#38bdf8" stroke-width="2"/>
    <polygon points="340,240 460,220 480,310 350,330" fill="rgba(40,77,9,0.42)" stroke="#2CEAD9" stroke-width="2.5" stroke-dasharray="6,3"/>
    <g transform="translate(740, 50)">
      <polygon points="0,-22 -7,8 0,3 7,8" fill="#F2FAFA"/>
      <polygon points="0,-22 0,3 -7,8" fill="#00A89A"/>
      <text x="0" y="20" fill="#8EB3B3" font-family="sans-serif" font-size="11" text-anchor="middle" font-weight="bold">N</text>
    </g>
    <rect x="24" y="24" width="380" height="66" rx="10" fill="rgba(2,2,2,0.88)" stroke="rgba(144,151,83,0.45)"/>
    <text x="40" y="48" fill="#00B0A4" font-family="sans-serif" font-size="12" font-weight="bold" letter-spacing="1">PLANETINSIGHTS · 240 DPI PRINT SHEET</text>
    <text x="40" y="72" fill="#F2FAFA" font-family="sans-serif" font-size="15" font-weight="bold">${safeName} (${siteId.toUpperCase()})</text>
    <text x="40" y="470" fill="#8EB3B3" font-family="monospace" font-size="11">DATUM: WGS84 / UTM 43N · SRTM + COPERNICUS DEM · 100-YR FLOOD DELINEATION</text>
  </svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

function renderHandoverTab(d) {
  const list = Array.isArray(d?.checklist) ? d.checklist : [];
  const done = list.filter((i) => i.completed).length;
  const total = list.length || 6;
  const pLabel = document.getElementById("checklist-progress-label");
  if (pLabel) pLabel.textContent = `${done} of ${total} Verified`;
  const tCount = document.getElementById("tab-handover-count");
  if (tCount) tCount.textContent = `${done}/${total}`;
  const pFill = document.getElementById("checklist-progress-fill");
  if (pFill) pFill.style.width = `${Math.round((done / total) * 100)}%`;

  const box = document.getElementById("checklist-container");
  if (box) {
    box.innerHTML = "";
    for (const item of list) {
      const row = document.createElement("label");
      row.className = "checklist-item";
      row.innerHTML = `
        <input type="checkbox" ${item.completed ? "checked" : ""} />
        <div style="flex:1;">
          <div class="checklist-title">${escapeHtml(item.title)}</div>
          <div class="checklist-desc">${escapeHtml(item.description)}</div>
          <div class="checklist-note">${escapeHtml(item.reviewer_note)}</div>
        </div>
      `;
      const cb = row.querySelector("input");
      cb.addEventListener("change", async () => {
        const nextChecked = cb.checked;
        cb.disabled = true;
        try {
          const resp = await apiJson(`/api/sites/${d.id}/checklist`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              item_key: item.item_key,
              completed: nextChecked,
              reviewer_note: nextChecked ? "Verified & approved for client handover." : "Re-opened for field verification.",
            }),
          });
          d.checklist = resp.checklist;
          renderHandoverTab(d);
          showToast(nextChecked ? `Verified: ${item.title}` : `Re-opened: ${item.title}`);
        } catch (err) {
          cb.checked = !nextChecked;
          showToast(`Could not update checklist: ${err.message}`, true);
        } finally {
          cb.disabled = false;
        }
      });
      box.appendChild(row);
    }
  }

  const previewImg = document.getElementById("highres-map-preview");
  if (previewImg) {
    const sId = d.id || "site_1";
    const sName = d.name || sId;
    previewImg.alt = `High-resolution site contour and flood map sheet for ${escapeHtml(sName)}`;
    previewImg.src = `/maps/${sId}_preview.webp`;
    previewImg.onerror = () => {
      const cur = previewImg.src || "";
      if (cur.endsWith("_preview.webp")) {
        previewImg.src = `/maps/${sId}_preview.jpg`;
      } else if (cur.endsWith("_preview.jpg")) {
        previewImg.src = `/maps/${sId}.png`;
      } else if (!cur.includes("/api/maps/")) {
        previewImg.src = `/api/maps/${sId}.png`;
      } else {
        previewImg.src = generateMapSheetFallbackSvg(sId, sName);
      }
    };
  }
  const mapLink = document.getElementById("highres-map-link");
  if (mapLink) mapLink.href = `/maps/${d.id || "site_1"}.png`;
  const mapDl = document.getElementById("highres-map-download");
  if (mapDl) mapDl.href = `/maps/${d.id || "site_1"}.png`;
}

function circleGeoJsonFeature(lat, lon, radiusM, props = {}) {
  const steps = 64;
  const coords = [];
  const radLat = (lat * Math.PI) / 180;
  const dLat = radiusM / 111320;
  const dLon = radiusM / (111320 * Math.max(0.2, Math.cos(radLat)));
  for (let i = 0; i <= steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    coords.push([lon + dLon * Math.cos(theta), lat + dLat * Math.sin(theta)]);
  }
  return {
    type: "Feature",
    properties: props,
    geometry: { type: "LineString", coordinates: coords },
  };
}

async function loadHydrologyLayer(siteId) {
  syncAllLayerVisibilities();
  if (!state.layers.water || !siteId) return;
  try {
    const cacheKey = `hydro:${siteId}`;
    let gj = layerGeoCache.get(cacheKey) || null;
    if (!gj) {
      try {
        gj = await apiJson(`/data/layers/${siteId}_hydrology.json`);
      } catch {
        gj = await apiJson(`/api/sites/${siteId}/hydrology`);
      }
      if (gj && Array.isArray(gj.features)) layerGeoCache.set(cacheKey, gj);
    }
    if (!gj || !Array.isArray(gj.features)) return;
    state.geoData.water = gj;
    if (map && state.mapStyleLoaded && map.getSource("water-source")) {
      map.getSource("water-source").setData(gj);
    }
    syncAllLayerVisibilities();
  } catch (err) {
    console.warn("Hydrology layer load error:", err);
  }
}

async function loadContoursLayer(siteId) {
  syncAllLayerVisibilities();
  if (!state.layers.contours || !siteId) return;
  try {
    const iv = Number(state.contourInterval || 1.0);
    const cacheKey = `contours:${siteId}:${iv}`;
    let gj = layerGeoCache.get(cacheKey) || null;
    if (!gj) {
      if (Math.abs(iv - 1.0) < 0.05) {
        try {
          gj = await apiJson(`/data/layers/${siteId}_contours.json`);
        } catch {
          gj = await apiJson(`/api/sites/${siteId}/contours?interval=${iv}&radius=1300`);
        }
      } else {
        gj = await apiJson(`/api/sites/${siteId}/contours?interval=${iv}&radius=1300`);
      }
      if (gj && Array.isArray(gj.features)) layerGeoCache.set(cacheKey, gj);
    }
    if (!gj || !Array.isArray(gj.features)) return;
    state.geoData.contours = gj;
    if (map && state.mapStyleLoaded && map.getSource("contours-source")) {
      map.getSource("contours-source").setData(gj);
    }
    syncAllLayerVisibilities();
  } catch (err) {
    console.warn("Contours layer load error:", err);
  }
}

async function loadFloodLayer(siteId) {
  syncAllLayerVisibilities();
  if (!siteId) return;

  const surgeStr = `${state.surgeM.toFixed(1)}`.replace(".", "_");
  const cacheKey = `flood:${siteId}:${surgeStr}`;
  let data = layerGeoCache.get(cacheKey) || null;
  if (!data) {
    try {
      data = await apiJson(`/data/layers/${siteId}_flood_${surgeStr}m.json`);
    } catch {
      try {
        data = await apiJson(`/data/layers/${siteId}_flood.json`);
      } catch {
        try {
          data = await apiJson(`/api/sites/${siteId}/flood?surge=${state.surgeM}&radius=1300`);
        } catch (err) {
          console.warn("Flood layer dynamic fetch failed:", err);
        }
      }
    }
    if (data && Array.isArray(data.features)) layerGeoCache.set(cacheKey, data);
  }

  // Fallback to activeDetail scenario matrix if dynamic fetch is unavailable or missing metadata
  const activeSc = (state.activeDetail?.scenario_matrix || []).find((s) => Math.abs(s.surge_m - state.surgeM) < 0.1) || {};
  const hand = Number(state.activeDetail?.site_hand_m ?? 2.0);
  const calculatedDepth = Math.max(0, +(state.surgeM - hand).toFixed(2));

  const m = {
    site_depth_m: Number(data?.metadata?.site_depth_m ?? activeSc.site_depth_m ?? calculatedDepth),
    parcel_stats: {
      pct_inundated_at_surge: Number(data?.metadata?.parcel_stats?.pct_inundated_at_surge ?? activeSc.parcel_pct_inundated ?? 0),
    },
    pct_inundated_500m: Number(data?.metadata?.pct_inundated_500m ?? activeSc.pct_inundated_500m ?? 0),
  };

  const depthEl = document.getElementById("sim-site-depth");
  if (depthEl) {
    animateNumber(depthEl, m.site_depth_m, " m", 2);
    depthEl.style.color = m.site_depth_m > 0 ? "#fecdd3" : "#2CEAD9";
  }

  const plotPct = m.parcel_stats.pct_inundated_at_surge;
  const plotEl = document.getElementById("sim-parcel-pct");
  if (plotEl) {
    animateNumber(plotEl, plotPct, "%", 1);
    plotEl.style.color = plotPct > 15 ? "#fecdd3" : plotPct > 0 ? "#8EB3B3" : "#2CEAD9";
  }

  const sim500El = document.getElementById("sim-500m-pct");
  if (sim500El) animateNumber(sim500El, m.pct_inundated_500m, "%", 1);

  const dMirror = document.getElementById("sim-site-depth-mirror");
  if (dMirror) dMirror.textContent = `${m.site_depth_m.toFixed(2)} m`;
  const pMirror = document.getElementById("sim-parcel-pct-mirror");
  if (pMirror) pMirror.textContent = `${plotPct.toFixed(1)}%`;
  const sMirror = document.getElementById("sim-500m-pct-mirror");
  if (sMirror) sMirror.textContent = `${m.pct_inundated_500m.toFixed(1)}%`;
  updateMapA11ySummary(m);

  if (data && Array.isArray(data.features)) {
    state.geoData.flood = data;
    if (map && state.mapStyleLoaded && map.getSource("flood-source")) {
      map.getSource("flood-source").setData(data);
    }
  }
  syncAllLayerVisibilities();
}

function renderBuffersAndParcel(d) {
  const detail = d || state.activeDetail || state.sites.find((s) => s.id === state.activeSiteId);
  const bufferFeats = [];
  if (detail && Number.isFinite(detail.lat) && Number.isFinite(detail.lon)) {
    bufferFeats.push(circleGeoJsonFeature(detail.lat, detail.lon, 250, { color: "#F2FAFA", weight: 1.1, opacity: 0.65 }));
    bufferFeats.push(circleGeoJsonFeature(detail.lat, detail.lon, 500, { color: "#8EB3B3", weight: 1.0, opacity: 0.55 }));

    const nw = detail.proximity?.nearest_major_lake || detail.proximity?.nearest_waterbody;
    if (nw && nw.closest_point && Number.isFinite(nw.closest_point.lat) && Number.isFinite(nw.closest_point.lon)) {
      bufferFeats.push(circleGeoJsonFeature(nw.closest_point.lat, nw.closest_point.lon, 30, { color: "#f43f5e", weight: 1.6, opacity: 0.88 }));
      bufferFeats.push(circleGeoJsonFeature(nw.closest_point.lat, nw.closest_point.lon, 75, { color: "#8EB3B3", weight: 1.5, opacity: 0.85 }));
    }

    const nd = detail.proximity?.nearest_drain;
    if (nd && nd.closest_point && Number.isFinite(nd.closest_point.lat) && Number.isFinite(nd.closest_point.lon)) {
      bufferFeats.push(circleGeoJsonFeature(nd.closest_point.lat, nd.closest_point.lon, 25, { color: "#38bdf8", weight: 1.5, opacity: 0.88 }));
    }
  }
  state.geoData.buffers = { type: "FeatureCollection", features: bufferFeats };
  if (map && state.mapStyleLoaded && map.getSource("buffers-source")) {
    map.getSource("buffers-source").setData(state.geoData.buffers);
  }

  let parcelFc = EMPTY_FC;
  if (detail?.parcel?.geometry) {
    const g = detail.parcel.geometry;
    if (g.type === "FeatureCollection") parcelFc = g;
    else if (g.type === "Feature") parcelFc = { type: "FeatureCollection", features: [g] };
    else parcelFc = { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: g }] };
  }
  state.geoData.parcel = parcelFc;
  if (map && state.mapStyleLoaded && map.getSource("parcel-source")) {
    map.getSource("parcel-source").setData(parcelFc);
  }
  syncAllLayerVisibilities();
}

function syncRasterOverlay(d) {
  const detail = d || state.activeDetail || state.sites.find((s) => s.id === state.activeSiteId);
  const mode = state.layers.hand ? "hand" : state.layers.relief ? "relief" : null;
  if (!mode || !detail) {
    state.geoData.overlay = null;
  } else {
    const siteId = detail.id || state.activeSiteId || "site_1";
    const bounds = (Array.isArray(detail.overlay_bounds) && detail.overlay_bounds.length >= 2)
      ? detail.overlay_bounds
      : [[(detail.lat ?? 13.18) - 0.0135, (detail.lon ?? 77.60) - 0.0135], [(detail.lat ?? 13.18) + 0.0135, (detail.lon ?? 77.60) + 0.0135]];
    const south = Number(bounds[0][0]);
    const west = Number(bounds[0][1]);
    const north = Number(bounds[1][0]);
    const east = Number(bounds[1][1]);
    state.geoData.overlay = {
      url: `/overlays/${siteId}_${mode}.png`,
      coordinates: [
        [west, north],
        [east, north],
        [east, south],
        [west, south],
      ],
    };
  }
  syncOverlayImageLayer();
  syncAllLayerVisibilities();
  if (map) map.triggerRepaint();
}

function syncSurgeColorMotion(surgeM) {
  const pct = Math.max(0, Math.min(100, (surgeM / 5.0) * 100));
  let tint = "#00A89A";
  let bg = "rgba(0, 196, 180, 0.22)";
  if (surgeM > 3.0) {
    tint = "#E11D48";
    bg = "rgba(225, 29, 72, 0.24)";
  } else if (surgeM > 1.8) {
    tint = "#D99B43";
    bg = "rgba(217, 155, 67, 0.22)";
  } else if (surgeM > 0.9) {
    tint = "#8EB3B3";
    bg = "rgba(142, 179, 179, 0.22)";
  } else if (surgeM > 0) {
    tint = "#2CEAD9";
    bg = "rgba(181, 196, 104, 0.22)";
  }
  const target = document.querySelector(".sim-console") || document.documentElement;
  target.style.setProperty("--surge-pct", `${pct.toFixed(1)}%`);
  target.style.setProperty("--surge-tint", tint);
  target.style.setProperty("--surge-bg", bg);
  if (target !== document.documentElement) {
    document.documentElement.style.setProperty("--surge-pct", `${pct.toFixed(1)}%`);
  }
}

function updateInstantFloodMetrics(surgeM) {
  const d = state.activeDetail;
  if (!d) return;
  const hand = Number(d.site_hand_m ?? 2.0);
  const siteDepth = Math.max(0, +(surgeM - hand).toFixed(2));

  // Interpolate parcel and 500m inundation percentages from scenario_matrix
  const scList = (d.scenario_matrix || []).slice().sort((a, b) => a.surge_m - b.surge_m);
  let parcelPct = 0;
  let pct500m = 0;

  if (scList.length > 0) {
    if (surgeM <= scList[0].surge_m) {
      parcelPct = scList[0].parcel_pct_inundated ?? 0;
      pct500m = scList[0].pct_inundated_500m ?? 0;
    } else if (surgeM >= scList[scList.length - 1].surge_m) {
      parcelPct = scList[scList.length - 1].parcel_pct_inundated ?? 0;
      pct500m = scList[scList.length - 1].pct_inundated_500m ?? 0;
    } else {
      for (let i = 0; i < scList.length - 1; i++) {
        const s0 = scList[i];
        const s1 = scList[i + 1];
        if (surgeM >= s0.surge_m && surgeM <= s1.surge_m) {
          const t = (s1.surge_m - s0.surge_m) > 0.001 ? (surgeM - s0.surge_m) / (s1.surge_m - s0.surge_m) : 0;
          parcelPct = +( (s0.parcel_pct_inundated ?? 0) + t * ((s1.parcel_pct_inundated ?? 0) - (s0.parcel_pct_inundated ?? 0)) ).toFixed(1);
          pct500m = +( (s0.pct_inundated_500m ?? 0) + t * ((s1.pct_inundated_500m ?? 0) - (s0.pct_inundated_500m ?? 0)) ).toFixed(1);
          break;
        }
      }
    }
  }

  const depthEl = document.getElementById("sim-site-depth");
  if (depthEl) {
    depthEl.textContent = `${siteDepth.toFixed(2)} m`;
    depthEl.style.color = siteDepth > 0 ? "#fecdd3" : "#2CEAD9";
  }

  const plotEl = document.getElementById("sim-parcel-pct");
  if (plotEl) {
    plotEl.textContent = `${parcelPct.toFixed(1)}%`;
    plotEl.style.color = parcelPct > 15 ? "#fecdd3" : parcelPct > 0 ? "#8EB3B3" : "#2CEAD9";
  }

  const sim500El = document.getElementById("sim-500m-pct");
  if (sim500El) {
    sim500El.textContent = `${pct500m.toFixed(1)}%`;
  }
  const dMirror = document.getElementById("sim-site-depth-mirror");
  if (dMirror) {
    dMirror.textContent = `${siteDepth.toFixed(2)} m`;
    dMirror.style.color = siteDepth > 0 ? "#fecdd3" : "#00C4B4";
  }
  const pMirror = document.getElementById("sim-parcel-pct-mirror");
  if (pMirror) {
    pMirror.textContent = `${parcelPct.toFixed(1)}%`;
    pMirror.style.color = parcelPct > 15 ? "#fecdd3" : parcelPct > 0 ? "#7FECE1" : "#00C4B4";
  }
  const sMirror = document.getElementById("sim-500m-pct-mirror");
  if (sMirror) sMirror.textContent = `${pct500m.toFixed(1)}%`;
}

function setSurgeLevel(val) {
  state.surgeM = Math.max(0, Math.min(5, Number(parseFloat(val).toFixed(1))));
  const slider = document.getElementById("surge-slider");
  if (slider && Number(slider.value) !== state.surgeM) {
    slider.value = state.surgeM;
  }
  const readout = document.getElementById("sim-surge-readout");
  if (readout) readout.textContent = `+${state.surgeM.toFixed(1)} m`;
  syncSurgeColorMotion(state.surgeM);

  const desc =
    state.surgeM === 0
      ? "Dry Baseline / Normal Lake Level"
      : state.surgeM <= 0.9
      ? "10-Year Monsoon Runoff Surge"
      : state.surgeM <= 1.8
      ? "25-Year Storm Surplus Overflow"
      : state.surgeM <= 3.0
      ? "50-Year Extreme Flood Event"
      : "100-Year Probable Maximum Flood";
  const descEl = document.getElementById("sim-scenario-desc");
  if (descEl) descEl.textContent = desc;

  document.querySelectorAll(".preset-btn").forEach((b) => {
    b.classList.toggle("active", Math.abs(parseFloat(b.dataset.surge) - state.surgeM) < 0.05);
  });
  if (state.activeDetail) {
    renderScenarioTable(state.activeDetail);
    updateInstantFloodMetrics(state.surgeM);
  }

  clearTimeout(floodDebounceTimer);
  floodDebounceTimer = setTimeout(async () => {
    try {
      if (state.activeSiteId) {
        await loadFloodLayer(state.activeSiteId);
      }
      if (state.activeDetail && state.activeDetail.cross_section && Array.isArray(state.activeDetail.cross_section.points) && state.activeDetail.cross_section.points.length > 0) {
        const pt = state.activeWaterTarget?.pt;
        const wb = state.activeDetail.proximity?.nearest_major_lake || state.activeDetail.proximity?.nearest_waterbody;
        renderCrossSectionChart(state.activeDetail.cross_section, pt || (wb ? wb.closest_point : null));
      }
    } catch (err) {
      console.warn("Flood simulation non-fatal:", err);
    }
  }, 160);
}

// Custom Plot Boundary Drawing with Undo & Step Status
function updateDrawingStatus() {
  const count = state.drawPoints.length;
  const statusEl = document.getElementById("draw-status-text");
  const undoBtn = document.getElementById("btn-undo-parcel-pt");
  const finishBtn = document.getElementById("btn-finish-parcel");

  if (count === 0) {
    statusEl.textContent = "Click corners on the map to outline your plot · 0 points placed (need 3+)";
  } else if (count < 3) {
    statusEl.textContent = `${count} point${count === 1 ? "" : "s"} placed · Click ${3 - count} more corner${3 - count === 1 ? "" : "s"}`;
  } else {
    statusEl.textContent = `${count} corners placed · Ready to save plot boundary or add more corners`;
  }

  undoBtn.disabled = count === 0;
  finishBtn.disabled = count < 3;
}

function clearDrawingLayer() {
  state.geoData.draw = EMPTY_FC;
  if (map && state.mapStyleLoaded && map.getSource("draw-source")) {
    map.getSource("draw-source").setData(EMPTY_FC);
  }
}

function startDrawingParcel() {
  state.drawing = true;
  state.drawPoints = [];
  clearDrawingLayer();
  document.getElementById("btn-draw-parcel").disabled = true;
  document.getElementById("draw-helper-bar").hidden = false;
  if (map) map.getCanvas().style.cursor = "crosshair";
  updateDrawingStatus();
  showToast("Click corners on the satellite map to trace your plot.");
}

function stopDrawingParcel() {
  state.drawing = false;
  state.drawPoints = [];
  clearDrawingLayer();
  document.getElementById("btn-draw-parcel").disabled = false;
  document.getElementById("draw-helper-bar").hidden = true;
  if (map) map.getCanvas().style.cursor = "";
}

function undoDrawingPoint() {
  if (!state.drawing || !state.drawPoints.length) return;
  state.drawPoints.pop();
  renderDrawingPreview();
}

function renderDrawingPreview() {
  const feats = state.drawPoints.map((pt) => ({
    type: "Feature",
    properties: {},
    geometry: { type: "Point", coordinates: [pt[1], pt[0]] },
  }));
  if (state.drawPoints.length === 2) {
    feats.push({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: state.drawPoints.map((p) => [p[1], p[0]]) },
    });
  } else if (state.drawPoints.length >= 3) {
    const ring = state.drawPoints.map((p) => [p[1], p[0]]);
    ring.push(ring[0]);
    feats.push({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [ring] },
    });
  }
  const fc = { type: "FeatureCollection", features: feats };
  state.geoData.draw = fc;
  if (map && state.mapStyleLoaded && map.getSource("draw-source")) {
    map.getSource("draw-source").setData(fc);
  }
  updateDrawingStatus();
}

async function saveDrawnParcel() {
  if (state.drawPoints.length < 3) {
    showToast("Place at least 3 corners on the map before saving.", true);
    return;
  }
  const finishBtn = document.getElementById("btn-finish-parcel");
  finishBtn.disabled = true;
  finishBtn.textContent = "Saving...";
  try {
    const ring = state.drawPoints.map((p) => [p[1], p[0]]);
    ring.push(ring[0]);
    await apiJson(`/api/sites/${state.activeSiteId}/parcel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        geometry: { type: "Polygon", coordinates: [ring] },
        label: "Client Survey Boundary",
        surge_m: state.surgeM,
      }),
    });
    stopDrawingParcel();
    siteDetailCache.delete(state.activeSiteId);
    await loadPortfolio(false);
    await selectSite(state.activeSiteId, false);
    switchInspectorTab("parcel");
    setRightSidebarOpen(true);
    showToast("Plot boundary saved & setback audit updated.");
  } catch (err) {
    showToast(`Failed to save plot boundary: ${err.message}`, true);
  } finally {
    finishBtn.textContent = "Save Plot";
  }
}

function extractPolygonFromGeoJson(parsed) {
  let geom = parsed;
  if (parsed?.type === "FeatureCollection") {
    const polyFeat = (parsed.features || []).find(
      (f) => f?.geometry?.type === "Polygon" || f?.geometry?.type === "MultiPolygon"
    );
    geom = polyFeat ? polyFeat.geometry : null;
  } else if (parsed?.type === "Feature") {
    geom = parsed.geometry;
  }

  if (!geom) return null;
  if (geom.type === "MultiPolygon" && Array.isArray(geom.coordinates) && geom.coordinates.length) {
    // Pick the polygon ring with the most vertices as primary plot boundary
    const best = geom.coordinates.reduce((a, b) => ((b[0]?.length || 0) > (a[0]?.length || 0) ? b : a));
    return { type: "Polygon", coordinates: best };
  }
  if (geom.type === "Polygon") return geom;
  return null;
}

// Accessible Modal Focus & Tab-Trap Helpers
let activeModalEl = null;
let lastModalOpener = null;

function getFocusableElements(container) {
  const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(container.querySelectorAll(sel)).filter(
    (el) => el.offsetParent !== null || getComputedStyle(el).position === "fixed"
  );
}

function openModal(modalEl, openerEl) {
  if (!modalEl) return;
  lastModalOpener = openerEl || document.activeElement;
  activeModalEl = modalEl;
  modalEl.classList.add("open");
  requestAnimationFrame(() => {
    const focusables = getFocusableElements(modalEl);
    if (focusables.length) focusables[0].focus();
  });
}

function closeModal(modalEl) {
  if (!modalEl || !modalEl.classList.contains("open")) return;
  modalEl.classList.remove("open");
  if (activeModalEl === modalEl) {
    activeModalEl = null;
  }
  const opener = lastModalOpener;
  lastModalOpener = null;
  if (opener && typeof opener.focus === "function") {
    opener.focus();
  }
}

// Form Validation & Error Summary Helpers
function setFieldError(inputId, errId, message) {
  const input = document.getElementById(inputId);
  const errEl = document.getElementById(errId);
  if (input) {
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-describedby", errId);
  }
  if (errEl) {
    errEl.textContent = message;
    errEl.hidden = false;
  }
}

function clearFieldError(inputId, errId) {
  const input = document.getElementById(inputId);
  const errEl = document.getElementById(errId);
  if (input) {
    input.removeAttribute("aria-invalid");
    input.removeAttribute("aria-describedby");
  }
  if (errEl) {
    errEl.textContent = "";
    errEl.hidden = true;
  }
}

function showFormErrorSummary(summaryEl, heading, items) {
  if (!summaryEl) return;
  summaryEl.innerHTML = "";
  const title = document.createElement("div");
  title.className = "form-error-title";
  title.textContent = heading;
  summaryEl.appendChild(title);

  if (items && items.length) {
    const ul = document.createElement("ul");
    for (const item of items) {
      const li = document.createElement("li");
      if (item.inputId) {
        const a = document.createElement("a");
        a.href = `#${item.inputId}`;
        a.textContent = item.message;
        a.addEventListener("click", (ev) => {
          ev.preventDefault();
          document.getElementById(item.inputId)?.focus();
        });
        li.appendChild(a);
      } else {
        li.textContent = item.message;
      }
      ul.appendChild(li);
    }
    summaryEl.appendChild(ul);
  }
  summaryEl.hidden = false;
  summaryEl.focus();
}

// Executive Report Modal Generator
async function openExecutiveReport(openerEl = null) {
  const modal = document.getElementById("report-modal");
  const body = document.getElementById("report-body");
  openModal(modal, openerEl || document.getElementById("btn-open-report"));
  body.innerHTML = "<p>Compiling terrain contours, lake setbacks, and live weather risk for all 6 sites...</p>";

  try {
    await loadPortfolio(false);
    let details = [];
    try {
      details = await Promise.all(state.sites.map(async (s) => {
        try {
          return await apiJson(`/api/sites/${s.id}`);
        } catch {
          const fallbackAll = await apiJson("/data/site_details_cache.json");
          return (fallbackAll && fallbackAll[s.id]) ? fallbackAll[s.id] : s;
        }
      }));
    } catch {
      const fallbackAll = await apiJson("/data/site_details_cache.json");
      details = state.sites.map((s) => (fallbackAll && fallbackAll[s.id]) ? fallbackAll[s.id] : s);
    }

    const rowsHtml = details
      .map((d) => {
        const nw = d.proximity?.nearest_major_lake || d.proximity?.nearest_waterbody;
        const nd = d.proximity?.nearest_drain;
        const latNum = Number(d.lat ?? 0);
        const lonNum = Number(d.lon ?? 0);
        const recPlinth = d.parcel_stats?.recommended_min_plinth_m ?? "—";
        const alertLvl = d.telemetry?.risk?.alert_level || "NORMAL";
        const alertScore = d.telemetry?.risk?.score ?? 0;
        return `
        <tr>
          <td><strong>${escapeHtml(d.code || "")}</strong><br/><span style="color:#475569;font-size:11px;">${escapeHtml(d.short_name || "")}</span></td>
          <td style="font-family:monospace;font-size:11px;">${latNum.toFixed(6)}, ${lonNum.toFixed(6)}</td>
          <td><strong>${d.site_elev_m ?? 0} m</strong><br/><span style="font-size:11px;color:#475569;">Cop: ${d.copernicus_elev_m ?? "—"} m</span></td>
          <td><strong>+${d.site_hand_m ?? 0} m</strong></td>
          <td>${nw ? `${escapeHtml(nw.name || "Lake")} (${nw.distance_from_center_m ?? 0} m, ${escapeHtml(nw.direction || "")})` : "—"}</td>
          <td>${nd ? `${escapeHtml(nd.name || "Drain")} (${nd.distance_from_center_m ?? 0} m)` : "—"}</td>
          <td><strong>${recPlinth} m ASL</strong></td>
          <td><strong>${escapeHtml(alertLvl)}</strong> (${alertScore}/100)</td>
        </tr>
      `;
      })
      .join("");

    const siteSheetsHtml = details
      .map((d) => {
        const nw = d.proximity?.nearest_major_lake || d.proximity?.nearest_waterbody;
        const sc100 = (d.scenario_matrix || []).find((x) => x.id === "100yr") || {};
        const sc25 = (d.scenario_matrix || []).find((x) => x.id === "25yr") || {};
        const latNum = Number(d.lat ?? 0);
        const lonNum = Number(d.lon ?? 0);
        const alertLvl = d.telemetry?.risk?.alert_level || "NORMAL";
        const alertScore = d.telemetry?.risk?.score ?? 0;
        return `
        <div class="report-site-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <h3 style="margin:0;color:#0f172a;">${escapeHtml(d.name || "")}</h3>
            <span style="padding:3px 9px;border-radius:999px;font-size:11px;font-weight:700;background:#e0f2fe;color:#0369a1;">
              ${escapeHtml(alertLvl)} · Risk ${alertScore}/100
            </span>
          </div>
          <p style="margin:4px 0 10px;color:#475569;font-size:12px;">
            Coordinates: <strong>${latNum.toFixed(6)}, ${lonNum.toFixed(6)}</strong> | ${escapeHtml(d.locality_full || "")}
          </p>
          <table class="report-table" style="margin:6px 0;">
            <tr>
              <th>Site DEM Elevation</th><td>${d.site_elev_m} m ASL (Copernicus ${d.copernicus_elev_m ?? "—"} m)</td>
              <th>Flood Safety Margin (HAND)</th><td>+${d.site_hand_m} m</td>
            </tr>
            <tr>
              <th>Nearest Major Waterbody</th><td>${nw ? `${escapeHtml(nw.name)} — ${nw.distance_from_center_m} m (${escapeHtml(nw.direction)}), FTL ~${nw.water_surface_elev_m} m` : "—"}</td>
              <th>Recommended Min Plinth</th><td><strong>${d.parcel_stats.recommended_min_plinth_m} m ASL</strong></td>
            </tr>
            <tr>
              <th>25-Yr Storm (+1.5m) Exposure</th><td>Plot Inundated: ${sc25.parcel_pct_inundated ?? 0}% | Center Depth: ${sc25.site_depth_m ?? 0} m</td>
              <th>100-Yr PMF (+4.0m) Exposure</th><td>Plot Inundated: ${sc100.parcel_pct_inundated ?? 0}% | Center Depth: ${sc100.site_depth_m ?? 0} m</td>
            </tr>
            <tr>
              <th>Buffer Compliance Audit</th><td colspan="3">${escapeHtml(d.proximity.buffer_compliance.status)} (Lake setback: ${d.proximity.buffer_compliance.nearest_lake_parcel_dist_m} m · Drain setback: ${d.proximity.buffer_compliance.nearest_drain_parcel_dist_m} m)</td>
            </tr>
          </table>
          <img class="report-map-thumb" src="/api/maps/${d.id}.png" alt="${escapeHtml(d.code)} High Resolution Flood Contour Map" />
        </div>
      `;
      })
      .join("");

    body.innerHTML = `
      <div class="report-header">
        <div>
          <h1 style="margin:0;font-size:21px;color:#0f172a;">Real Estate Flood Contour &amp; Hydrological Handover Dossier</h1>
          <p style="margin:4px 0 0;color:#475569;">Prepared by PLANETINSIGHTS · Terrarium z15 DEM (~4.7m), Copernicus GLO-90, OpenStreetMap Hydrology &amp; Open-Meteo Telemetry</p>
        </div>
        <div style="text-align:right;font-size:12px;color:#475569;">
          <div>Date: ${new Date().toLocaleDateString("en-IN", { dateStyle: "long" })}</div>
          <div>Portfolio: 6 Client Real Estate Sites</div>
        </div>
      </div>

      <h2 style="font-size:16px;margin-bottom:8px;">1. Executive Portfolio Summary Matrix</h2>
      <table class="report-table">
        <thead>
          <tr>
            <th>Site</th><th>Coordinates</th><th>Elevation</th><th>HAND Margin</th><th>Nearest Lake</th><th>Nearest Drain</th><th>Min Plinth</th><th>Risk Status</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>

      <h2 style="font-size:16px;margin:18px 0 8px;">2. Portfolio Spatial Map</h2>
      <img class="report-map-thumb" src="/api/maps/portfolio.png" alt="Portfolio Overview Map" />

      <h2 style="font-size:16px;margin:22px 0 10px;">3. Individual High-Resolution Site Contour &amp; Flood Sheets</h2>
      ${siteSheetsHtml}
    `;
  } catch (err) {
    body.innerHTML = `<p style="color:#be123c;">Failed to compile report: ${escapeHtml(err.message)}</p>`;
  }
}

function stepActiveSite(delta) {
  if (!state.sites.length) return;
  const idx = state.sites.findIndex((s) => s.id === state.activeSiteId);
  const nextIdx = (idx + delta + state.sites.length) % state.sites.length;
  selectSite(state.sites[nextIdx].id, true);
}

function bindUIEvents() {
  // Portfolio fit view
  document.getElementById("btn-portfolio-view").addEventListener("click", () => {
    if (!map || !state.sites.length || typeof maplibregl === "undefined") return;
    state.portfolioMode = true;
    document.getElementById("btn-portfolio-view").classList.add("active");
    const bounds = new maplibregl.LngLatBounds();
    state.sites.forEach((s) => {
      if (Number.isFinite(s.lon) && Number.isFinite(s.lat)) bounds.extend([s.lon, s.lat]);
    });
    const ws = document.getElementById("workspace");
    const leftOpen = ws && !ws.classList.contains("left-collapsed") && window.innerWidth > 780;
    const rightOpen = ws && ws.classList.contains("right-open") && window.innerWidth > 1180;
    map.fitBounds(bounds, {
      padding: {
        top: 70,
        bottom: 110,
        left: leftOpen ? 340 : 40,
        right: rightOpen ? 430 : 40,
      },
      pitch: state.is3D ? 36 : 0,
      bearing: 0,
      duration: prefersReducedMotion() ? 0 : 900,
    });
  });

  // 3D Terrain Tilt Toggle
  document.getElementById("btn-toggle-3d")?.addEventListener("click", () => toggle3DMode());

  // Prev / Next / Recenter / Copy GPS
  document.getElementById("btn-prev-site").addEventListener("click", () => stepActiveSite(-1));
  document.getElementById("btn-next-site").addEventListener("click", () => stepActiveSite(1));
  document.getElementById("btn-recenter-site").addEventListener("click", () => {
    const d = state.activeDetail;
    if (d && map) {
      state.portfolioMode = false;
      document.getElementById("btn-portfolio-view").classList.remove("active");
      flyToWithRailOffset(d.lat, d.lon, 16);
    }
  });
  document.getElementById("btn-copy-coords").addEventListener("click", async () => {
    const d = state.activeDetail;
    if (!d) return;
    const btn = document.getElementById("btn-copy-coords");
    const coords = `${d.lat.toFixed(6)}, ${d.lon.toFixed(6)}`;
    try {
      await navigator.clipboard.writeText(coords);
      btn.textContent = "Copied ✓";
      btn.classList.add("is-copied");
      showToast(`Copied GPS coordinates: ${coords}`);
      setTimeout(() => {
        btn.textContent = "Copy GPS";
        btn.classList.remove("is-copied");
      }, 1800);
    } catch {
      showToast(`Coordinates: ${coords}`);
    }
  });

  // Live weather sync
  document.getElementById("btn-refresh-weather").addEventListener("click", async () => {
    const btn = document.getElementById("btn-refresh-weather");
    const lbl = document.getElementById("refresh-label");
    if (lbl) lbl.textContent = "Syncing...";
    btn.disabled = true;
    try {
      if (state.activeDetail) {
        await fetchLiveWeatherForSite(state.activeDetail, true);
      } else {
        await apiJson("/api/weather/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        await loadPortfolio(false);
        showToast("Live rainfall & river discharge updated.");
      }
    } catch (err) {
      showToast(`Weather sync failed: ${err.message}`, true);
    } finally {
      if (lbl) lbl.textContent = "Sync Weather";
      btn.disabled = false;
    }
  });

  // Export dropdown menu
  const exportBtn = document.getElementById("btn-export-menu");
  const exportMenu = document.getElementById("export-menu");
  function closeExportMenu() {
    exportMenu.classList.remove("open");
    exportBtn.setAttribute("aria-expanded", "false");
  }
  exportBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = exportMenu.classList.toggle("open");
    exportBtn.setAttribute("aria-expanded", String(isOpen));
  });
  document.addEventListener("click", (e) => {
    if (!document.getElementById("export-dropdown-wrap").contains(e.target)) {
      closeExportMenu();
    }
  });
  document.getElementById("btn-export-geojson").addEventListener("click", () => {
    closeExportMenu();
    window.location.href = `/api/export/sites/${state.activeSiteId}/contours.geojson?interval=${state.contourInterval}&surge=${state.surgeM}`;
  });

  // Modals (Handover Report & Quick Guide)
  const reportModal = document.getElementById("report-modal");
  const guideModal = document.getElementById("guide-modal");
  const btnOpenReport = document.getElementById("btn-open-report");
  const btnOpenGuide = document.getElementById("btn-open-guide");
  btnOpenReport.addEventListener("click", () => openExecutiveReport(btnOpenReport));
  document.getElementById("btn-close-report").addEventListener("click", () => closeModal(reportModal));
  document.getElementById("btn-print-report").addEventListener("click", () => window.print());
  reportModal.addEventListener("click", (e) => {
    if (e.target === reportModal) closeModal(reportModal);
  });

  btnOpenGuide.addEventListener("click", () => openModal(guideModal, btnOpenGuide));
  document.getElementById("btn-close-guide").addEventListener("click", () => closeModal(guideModal));
  guideModal.addEventListener("click", (e) => {
    if (e.target === guideModal) closeModal(guideModal);
  });

  // Legend popover toggle
  const legendBtn = document.getElementById("btn-toggle-legend");
  const legendPop = document.getElementById("legend-popover");
  function setLegendOpen(open) {
    legendPop.hidden = !open;
    legendBtn.classList.toggle("active", open);
    legendBtn.setAttribute("aria-expanded", String(open));
  }
  legendBtn.addEventListener("click", () => setLegendOpen(legendPop.hidden));
  document.getElementById("btn-close-legend").addEventListener("click", () => setLegendOpen(false));

  // Site search & filter chips
  document.getElementById("site-search-input").addEventListener("input", (e) => {
    state.siteQuery = e.target.value;
    renderSiteCards();
  });
  document.querySelectorAll(".filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.siteFilter = chip.dataset.filter;
      document.querySelectorAll(".filter-chip").forEach((c) => c.classList.toggle("active", c === chip));
      renderSiteCards();
    });
  });

  // Basemap & Overlay toggles
  const basemapSel = document.getElementById("basemap-select");
  const lyr3dMap = document.getElementById("lyr-3d-map");
  basemapSel.addEventListener("change", (e) => {
    applyBasemap(e.target.value);
    if (lyr3dMap) lyr3dMap.checked = e.target.value === "f4map";
  });
  if (lyr3dMap) {
    lyr3dMap.checked = state.basemap === "f4map";
    lyr3dMap.addEventListener("change", (e) => {
      const targetKey = e.target.checked ? "f4map" : "satellite";
      basemapSel.value = targetKey;
      applyBasemap(targetKey);
    });
  }
  document.getElementById("contour-interval-select").addEventListener("change", async (e) => {
    state.contourInterval = parseFloat(e.target.value);
    try {
      await loadContoursLayer(state.activeSiteId);
    } catch (err) {
      showToast(`Failed to reload contours: ${err.message}`, true);
    }
  });
  const lyrContours = document.getElementById("lyr-contours");
  if (lyrContours) {
    lyrContours.checked = Boolean(state.layers.contours);
    lyrContours.addEventListener("change", (e) => {
      state.layers.contours = e.target.checked;
      syncAllLayerVisibilities();
      if (state.layers.contours && (!state.geoData.contours?.features?.length)) {
        loadContoursLayer(state.activeSiteId);
      }
    });
  }
  const lyrFlood = document.getElementById("lyr-flood");
  if (lyrFlood) {
    lyrFlood.checked = Boolean(state.layers.flood);
    lyrFlood.addEventListener("change", (e) => {
      state.layers.flood = e.target.checked;
      syncAllLayerVisibilities();
      if (state.layers.flood && (!state.geoData.flood?.features?.length)) {
        loadFloodLayer(state.activeSiteId);
      }
    });
  }
  const lyrWater = document.getElementById("lyr-water");
  if (lyrWater) {
    lyrWater.checked = Boolean(state.layers.water);
    lyrWater.addEventListener("change", (e) => {
      state.layers.water = e.target.checked;
      syncAllLayerVisibilities();
      if (state.layers.water && (!state.geoData.water?.features?.length)) {
        loadHydrologyLayer(state.activeSiteId);
      }
    });
  }
  const lyrBuffers = document.getElementById("lyr-buffers");
  if (lyrBuffers) {
    lyrBuffers.checked = Boolean(state.layers.buffers);
    lyrBuffers.addEventListener("change", (e) => {
      state.layers.buffers = e.target.checked;
      syncAllLayerVisibilities();
      if (state.layers.buffers && (!state.geoData.buffers?.features?.length)) {
        renderBuffersAndParcel(state.activeDetail);
      }
    });
  }
  const lyrParcel = document.getElementById("lyr-parcel");
  if (lyrParcel) {
    lyrParcel.checked = Boolean(state.layers.parcel);
    lyrParcel.addEventListener("change", (e) => {
      state.layers.parcel = e.target.checked;
      syncAllLayerVisibilities();
      if (state.layers.parcel && (!state.geoData.parcel?.features?.length)) {
        renderBuffersAndParcel(state.activeDetail);
      }
    });
  }
  const intelCache = new Map();
  async function ensureFreeFloodIntelLoaded(siteId) {
    if (!siteId) return;
    if (!intelCache.has(siteId)) {
      try {
        const res = await fetch(`/data/layers/${siteId}_flood_intel.json`);
        if (res.ok) intelCache.set(siteId, await res.json());
      } catch {}
    }
    const intel = intelCache.get(siteId);
    if (!intel) return;
    state.geoData.intelBuffers = intel.buffers || EMPTY_FC;
    state.geoData.intelDepressions = intel.depressions || EMPTY_FC;
    state.geoData.intelImpervious = intel.impervious || EMPTY_FC;
    state.geoData.intelSponge = intel.sponge || EMPTY_FC;
    map?.getSource("intel-buffers-source")?.setData(state.geoData.intelBuffers);
    map?.getSource("intel-depressions-source")?.setData(state.geoData.intelDepressions);
    map?.getSource("intel-impervious-source")?.setData(state.geoData.intelImpervious);
    map?.getSource("intel-sponge-source")?.setData(state.geoData.intelSponge);
  }
  window.__ensureFreeFloodIntelLoaded = ensureFreeFloodIntelLoaded;
  [
    ["lyr-lake-buffers", "lakeBuffers"],
    ["lyr-depressions", "depressions"],
    ["lyr-impervious", "impervious"],
    ["lyr-sponge", "sponge"],
  ].forEach(([elId, key]) => {
    const el = document.getElementById(elId);
    if (!el) return;
    el.checked = Boolean(state.layers[key]);
    el.addEventListener("change", async (e) => {
      state.layers[key] = e.target.checked;
      if (e.target.checked) await ensureFreeFloodIntelLoaded(state.activeSiteId);
      syncAllLayerVisibilities();
    });
  });
  const lyrRelief = document.getElementById("lyr-relief");
  if (lyrRelief) {
    lyrRelief.checked = Boolean(state.layers.relief);
    lyrRelief.addEventListener("change", (e) => {
      state.layers.relief = e.target.checked;
      if (e.target.checked) {
        state.layers.hand = false;
        const h = document.getElementById("lyr-hand");
        if (h) h.checked = false;
      }
      syncRasterOverlay(state.activeDetail);
    });
  }
  const lyrHand = document.getElementById("lyr-hand");
  if (lyrHand) {
    lyrHand.checked = Boolean(state.layers.hand);
    lyrHand.addEventListener("change", (e) => {
      state.layers.hand = e.target.checked;
      if (e.target.checked) {
        state.layers.relief = false;
        const r = document.getElementById("lyr-relief");
        if (r) r.checked = false;
      }
      syncRasterOverlay(state.activeDetail);
    });
  }

  // Flood simulator controls with requestAnimationFrame 60fps coalescing
  let rafSurge = null;
  let nextSurgeVal = state.surgeM;
  const sliderEl = document.getElementById("surge-slider");
  if (sliderEl) {
    sliderEl.addEventListener("input", (e) => {
      nextSurgeVal = parseFloat(e.target.value);
      if (!rafSurge) {
        rafSurge = requestAnimationFrame(() => {
          setSurgeLevel(nextSurgeVal);
          rafSurge = null;
        });
      }
    }, { passive: true });
  }
  document.getElementById("btn-surge-down")?.addEventListener("click", () => setSurgeLevel(state.surgeM - 0.1));
  document.getElementById("btn-surge-up")?.addEventListener("click", () => setSurgeLevel(state.surgeM + 0.1));
  document.querySelectorAll(".preset-btn").forEach((b) => {
    b.addEventListener("click", () => setSurgeLevel(b.dataset.surge));
  });

  // Sidebars & Drawer controls
  const workspaceEl = document.getElementById("workspace");
  const rightSidebarEl = document.getElementById("right-sidebar");

  document.getElementById("btn-toggle-left").addEventListener("click", () => {
    setLeftSidebarOpen(workspaceEl.classList.contains("left-collapsed"));
  });
  document.getElementById("btn-close-left-mobile").addEventListener("click", () => setLeftSidebarOpen(false));

  document.getElementById("btn-toggle-right").addEventListener("click", () => {
    setRightSidebarOpen(!rightSidebarEl.classList.contains("open"));
  });
  document.getElementById("btn-close-right").addEventListener("click", () => setRightSidebarOpen(false));
  document.getElementById("drawer-backdrop").addEventListener("click", () => {
    setLeftSidebarOpen(false);
    setRightSidebarOpen(false);
  });

  // GolfX quick-expand buttons & bottom-right zoom pill
  document.getElementById("btn-advisory-open-details")?.addEventListener("click", () => {
    switchInspectorTab("overview");
    setRightSidebarOpen(true);
  });
  document.getElementById("btn-stats-open-details")?.addEventListener("click", () => {
    switchInspectorTab("overview");
    setRightSidebarOpen(true);
  });
  document.getElementById("btn-rain-open-weather")?.addEventListener("click", () => {
    switchInspectorTab("weather");
    setRightSidebarOpen(true);
  });
  document.getElementById("btn-buffer-open-details")?.addEventListener("click", () => {
    switchInspectorTab("parcel");
    setRightSidebarOpen(true);
  });
  document.getElementById("btn-map-zoom-in")?.addEventListener("click", () => map?.zoomIn({ duration: 220 }));
  document.getElementById("btn-map-zoom-out")?.addEventListener("click", () => map?.zoomOut({ duration: 220 }));
  document.getElementById("btn-map-reset-north")?.addEventListener("click", () => {
    map?.easeTo({ bearing: 0, pitch: state.is3D ? 45 : 0, duration: 260 });
  });
  document.getElementById("btn-cam-3d")?.addEventListener("click", () => toggle3DMode(true));
  document.getElementById("btn-cam-2d")?.addEventListener("click", () => toggle3DMode(false));

  // Quick Search & Settings Popovers (Top-right GolfX 🔍 and ⚙️ triggers)
  const searchBtn = document.getElementById("btn-open-search");
  const searchPop = document.getElementById("search-popover");
  const searchInp = document.getElementById("gx-quick-search-input");
  const searchRes = document.getElementById("gx-quick-search-results");
  const settingsBtn = document.getElementById("btn-open-settings");
  const settingsPop = document.getElementById("settings-popover");

  function renderQuickSearchList(q = "") {
    if (!searchRes) return;
    const term = q.trim().toLowerCase();
    const list = (state.sites || []).filter(
      (s) =>
        !term ||
        `${s.code} ${s.name} ${s.short_name} ${s.corridor}`.toLowerCase().includes(term)
    );
    searchRes.innerHTML = list.length
      ? list
          .map(
            (s) => `<button type="button" class="gx-search-item" data-sid="${escapeHtml(s.id)}"><strong>${escapeHtml(s.code)} · ${escapeHtml(s.short_name || s.name)}</strong><span>${escapeHtml(s.corridor || "")} · Elev ${s.site_elev_m ?? 0} m</span></button>`
          )
          .join("")
      : `<div style="font-size:11px;color:#8EB3B3;padding:6px 2px;">No matching sites.</div>`;
    searchRes.querySelectorAll(".gx-search-item").forEach((b) => {
      b.addEventListener("click", () => {
        selectSite(b.dataset.sid, true);
        if (searchPop) searchPop.hidden = true;
        searchBtn?.setAttribute("aria-expanded", "false");
      });
    });
  }

  function syncSettingsPopoverState() {
    const bm = document.getElementById("gx-settings-basemap");
    if (bm) bm.value = state.basemap || "satellite";
    const ci = document.getElementById("gx-settings-contours");
    if (ci) ci.value = Number(state.contourInterval || 1.0).toFixed(1);
    document.querySelectorAll(".gx-quick-lyr").forEach((b) => {
      const cb = document.getElementById(b.dataset.lyr);
      b.classList.toggle("active", Boolean(cb?.checked));
    });
  }

  searchBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = Boolean(searchPop?.hidden);
    if (settingsPop) settingsPop.hidden = true;
    settingsBtn?.setAttribute("aria-expanded", "false");
    setLegendOpen(false);
    if (searchPop) searchPop.hidden = !open;
    searchBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      renderQuickSearchList(searchInp?.value || "");
      setTimeout(() => searchInp?.focus(), 40);
    }
  });
  document.getElementById("btn-close-search")?.addEventListener("click", () => {
    if (searchPop) searchPop.hidden = true;
    searchBtn?.setAttribute("aria-expanded", "false");
  });
  searchInp?.addEventListener("input", (e) => renderQuickSearchList(e.target.value));

  settingsBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = Boolean(settingsPop?.hidden);
    if (searchPop) searchPop.hidden = true;
    searchBtn?.setAttribute("aria-expanded", "false");
    setLegendOpen(false);
    if (settingsPop) settingsPop.hidden = !open;
    settingsBtn.setAttribute("aria-expanded", String(open));
    if (open) syncSettingsPopoverState();
  });
  document.getElementById("btn-close-settings")?.addEventListener("click", () => {
    if (settingsPop) settingsPop.hidden = true;
    settingsBtn?.setAttribute("aria-expanded", "false");
  });
  document.getElementById("gx-settings-basemap")?.addEventListener("change", (e) => {
    const mainSel = document.getElementById("basemap-select");
    if (mainSel) mainSel.value = e.target.value;
    applyBasemap(e.target.value);
  });
  document.getElementById("gx-settings-contours")?.addEventListener("change", (e) => {
    const mainCi = document.getElementById("contour-interval-select");
    if (mainCi) mainCi.value = e.target.value;
    state.contourInterval = parseFloat(e.target.value);
    loadContoursLayer(state.activeSiteId);
  });
  document.querySelectorAll(".gx-quick-lyr").forEach((b) => {
    b.addEventListener("click", () => {
      const cb = document.getElementById(b.dataset.lyr);
      if (cb) {
        cb.checked = !cb.checked;
        cb.dispatchEvent(new Event("change"));
        b.classList.toggle("active", cb.checked);
      }
    });
  });
  document.addEventListener("click", (e) => {
    if (searchPop && !searchPop.hidden && !searchPop.contains(e.target) && !searchBtn?.contains(e.target)) {
      searchPop.hidden = true;
      searchBtn?.setAttribute("aria-expanded", "false");
    }
    if (settingsPop && !settingsPop.hidden && !settingsPop.contains(e.target) && !settingsBtn?.contains(e.target)) {
      settingsPop.hidden = true;
      settingsBtn?.setAttribute("aria-expanded", "false");
    }
  });

  // Inspector Tabs + resize/font-load indicator alignment
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchInspectorTab(btn.dataset.tab));
  });
  window.addEventListener("resize", () => {
    const activeTab = document.querySelector(".tab-btn.active");
    if (activeTab) updateTabIndicator(activeTab);
  });
  document.fonts?.ready.then(() => {
    const activeTab = document.querySelector(".tab-btn.active");
    if (activeTab) updateTabIndicator(activeTab);
  });

  // Global Keyboard Handler (Escape + Modal Tab Trap)
  document.addEventListener("keydown", (e) => {
    if (e.key === "Tab" && activeModalEl) {
      const focusables = getFocusableElements(activeModalEl);
      if (focusables.length) {
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
      return;
    }
    if (e.key === "Escape") {
      closeExportMenu();
      setLegendOpen(false);
      closeModal(reportModal);
      closeModal(guideModal);
      if (state.drawing) stopDrawingParcel();
    }
  });

  // Parcel Drawing & Upload
  document.getElementById("btn-draw-parcel").addEventListener("click", startDrawingParcel);
  document.getElementById("btn-draw-parcel-2").addEventListener("click", () => {
    if (window.innerWidth <= 1180) setRightSidebarOpen(false);
    startDrawingParcel();
  });
  document.getElementById("btn-undo-parcel-pt").addEventListener("click", undoDrawingPoint);
  document.getElementById("btn-cancel-parcel").addEventListener("click", stopDrawingParcel);
  document.getElementById("btn-finish-parcel").addEventListener("click", saveDrawnParcel);

  document.getElementById("btn-reset-parcel").addEventListener("click", async () => {
    const btn = document.getElementById("btn-reset-parcel");
    btn.disabled = true;
    try {
      await apiJson(`/api/sites/${state.activeSiteId}/parcel`, { method: "DELETE" });
      await loadPortfolio(false);
      await selectSite(state.activeSiteId, false);
      showToast("Plot reset to default survey box.");
    } catch (err) {
      showToast(`Could not reset plot: ${err.message}`, true);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("parcel-file-input").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const geom = extractPolygonFromGeoJson(parsed);
      if (!geom) {
        throw new Error("File must contain a GeoJSON Polygon or MultiPolygon feature.");
      }
      await apiJson(`/api/sites/${state.activeSiteId}/parcel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ geometry: geom, label: file.name, surge_m: state.surgeM }),
      });
      siteDetailCache.delete(state.activeSiteId);
      await loadPortfolio(false);
      await selectSite(state.activeSiteId, false);
      showToast(`Imported plot boundary (${file.name}).`);
    } catch (err) {
      showToast(`GeoJSON import failed: ${err.message}`, true);
    }
  });

  // Alert Threshold Form with accessible error summary & live clear-on-fix
  const threshErr = document.getElementById("threshold-error");
  const threshFieldPairs = [
    ["cfg-watch", "err-cfg-watch"],
    ["cfg-warning", "err-cfg-warning"],
    ["cfg-critical", "err-cfg-critical"],
    ["cfg-freeboard", "err-cfg-freeboard"],
  ];

  function validateThresholds(showErrors = true) {
    const watch = parseFloat(document.getElementById("cfg-watch").value);
    const warning = parseFloat(document.getElementById("cfg-warning").value);
    const critical = parseFloat(document.getElementById("cfg-critical").value);
    const freeboard = parseFloat(document.getElementById("cfg-freeboard").value);
    const issues = [];

    if (showErrors) {
      for (const [fId, eId] of threshFieldPairs) clearFieldError(fId, eId);
    }
    if (Number.isNaN(watch) || watch <= 0) {
      issues.push({ inputId: "cfg-watch", errId: "err-cfg-watch", message: "Watch rainfall must be greater than 0 mm." });
    }
    if (Number.isNaN(warning) || warning <= 0) {
      issues.push({ inputId: "cfg-warning", errId: "err-cfg-warning", message: "Warning rainfall must be greater than 0 mm." });
    } else if (!Number.isNaN(watch) && warning <= watch) {
      issues.push({ inputId: "cfg-warning", errId: "err-cfg-warning", message: "Warning threshold must exceed Watch threshold." });
    }
    if (Number.isNaN(critical) || critical <= 0) {
      issues.push({ inputId: "cfg-critical", errId: "err-cfg-critical", message: "Critical rainfall must be greater than 0 mm." });
    } else if (!Number.isNaN(warning) && critical <= warning) {
      issues.push({ inputId: "cfg-critical", errId: "err-cfg-critical", message: "Critical threshold must exceed Warning threshold." });
    }
    if (Number.isNaN(freeboard) || freeboard < 0.1) {
      issues.push({ inputId: "cfg-freeboard", errId: "err-cfg-freeboard", message: "Minimum freeboard must be at least 0.1 m." });
    }

    if (showErrors) {
      for (const it of issues) setFieldError(it.inputId, it.errId, it.message);
      if (issues.length) {
        showFormErrorSummary(threshErr, `Fix ${issues.length} alert rule error${issues.length > 1 ? "s" : ""}:`, issues);
      } else {
        threshErr.hidden = true;
      }
    }
    return { valid: issues.length === 0, watch, warning, critical, freeboard };
  }

  for (const [fId, eId] of threshFieldPairs) {
    document.getElementById(fId)?.addEventListener("input", () => {
      clearFieldError(fId, eId);
      if (!threshErr.hidden && validateThresholds(false).valid) {
        for (const [id, err] of threshFieldPairs) clearFieldError(id, err);
        threshErr.hidden = true;
      }
    });
  }

  document.getElementById("threshold-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = validateThresholds(true);
    if (!res.valid) return;

    const btn = document.getElementById("btn-save-thresholds");
    btn.disabled = true;
    btn.textContent = "Saving...";
    try {
      await apiJson(`/api/sites/${state.activeSiteId}/thresholds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          watch_rain_24h_mm: res.watch,
          warning_rain_24h_mm: res.warning,
          critical_rain_24h_mm: res.critical,
          min_safe_freeboard_m: res.freeboard,
        }),
      });
      siteDetailCache.delete(state.activeSiteId);
      await loadPortfolio(false);
      await selectSite(state.activeSiteId, false);
      showToast("Alert rules saved & risk score updated.");
    } catch (err) {
      showFormErrorSummary(threshErr, "Could not save alert rules:", [{ message: err.message }]);
    } finally {
      btn.disabled = false;
      btn.textContent = "Save Alert Rules";
    }
  });

  document.getElementById("btn-reset-thresholds").addEventListener("click", async () => {
    threshErr.hidden = true;
    for (const [fId, eId] of threshFieldPairs) clearFieldError(fId, eId);
    document.getElementById("cfg-watch").value = 35;
    document.getElementById("cfg-warning").value = 65;
    document.getElementById("cfg-critical").value = 115;
    document.getElementById("cfg-freeboard").value = 1.5;
    document.getElementById("threshold-form").dispatchEvent(new Event("submit", { cancelable: true }));
  });

  // Field Inspection Form with accessible error summary & live clear-on-fix
  const inspErr = document.getElementById("inspection-error");
  const inspFieldPairs = [
    ["insp-name", "err-insp-name"],
    ["insp-level", "err-insp-level"],
    ["insp-notes", "err-insp-notes"],
  ];

  function validateInspectionForm() {
    const inspector = document.getElementById("insp-name").value.trim();
    const levelRaw = document.getElementById("insp-level").value.trim();
    const notes = document.getElementById("insp-notes").value.trim();
    const issues = [];

    for (const [fId, eId] of inspFieldPairs) clearFieldError(fId, eId);
    if (!inspector) {
      issues.push({ inputId: "insp-name", errId: "err-insp-name", message: "Enter the engineer or reviewer name." });
    }
    if (levelRaw && Number.isNaN(parseFloat(levelRaw))) {
      issues.push({ inputId: "insp-level", errId: "err-insp-level", message: "Observed water level must be a numeric elevation." });
    }
    if (!notes) {
      issues.push({ inputId: "insp-notes", errId: "err-insp-notes", message: "Enter field observation notes before logging." });
    }

    for (const it of issues) setFieldError(it.inputId, it.errId, it.message);
    if (issues.length) {
      showFormErrorSummary(inspErr, `Fix ${issues.length} logbook entry error${issues.length > 1 ? "s" : ""}:`, issues);
    } else {
      inspErr.hidden = true;
    }
    return { valid: issues.length === 0, inspector, levelRaw, notes };
  }

  for (const [fId, eId] of inspFieldPairs) {
    document.getElementById(fId)?.addEventListener("input", () => {
      clearFieldError(fId, eId);
      if (!inspErr.hidden) {
        const inspectorOk = Boolean(document.getElementById("insp-name").value.trim());
        const notesOk = Boolean(document.getElementById("insp-notes").value.trim());
        const levelVal = document.getElementById("insp-level").value.trim();
        const levelOk = !levelVal || !Number.isNaN(parseFloat(levelVal));
        if (inspectorOk && notesOk && levelOk) inspErr.hidden = true;
      }
    });
  }

  document.getElementById("inspection-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = validateInspectionForm();
    if (!res.valid) return;

    const btn = document.getElementById("btn-save-inspection");
    btn.disabled = true;
    btn.textContent = "Saving...";
    try {
      const resp = await apiJson(`/api/sites/${state.activeSiteId}/inspections`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inspector: res.inspector,
          status: document.getElementById("insp-status").value,
          observed_water_level_m: res.levelRaw ? parseFloat(res.levelRaw) : null,
          notes: res.notes,
        }),
      });
      document.getElementById("insp-notes").value = "";
      document.getElementById("insp-level").value = "";
      if (state.activeDetail) state.activeDetail.inspections = resp.inspections;
      renderInspectionsList(resp.inspections);
      showToast("Field visit log entry recorded.");
    } catch (err) {
      showFormErrorSummary(inspErr, "Could not save field entry:", [{ message: err.message }]);
    } finally {
      btn.disabled = false;
      btn.textContent = "Add Field Entry";
    }
  });
}

function initStreetViewMode() {
  const btn = document.getElementById("btn-street-view");
  const overlay = document.getElementById("street-view-overlay");
  const iframe = document.getElementById("street-view-iframe");
  const locEl = document.getElementById("sv-location-label");
  const coordsEl = document.getElementById("sv-coords-label");
  const extLink = document.getElementById("sv-external-link");
  const expandBtn = document.getElementById("btn-sv-expand");
  const closeBtn = document.getElementById("btn-sv-close");
  if (!btn || !overlay || !iframe) return;

  let svActive = false;
  let svPin = null;

  const setPanoramaAt = (lat, lon, label) => {
    const la = Number(lat).toFixed(6);
    const lo = Number(lon).toFixed(6);
    iframe.src = `https://maps.google.com/maps?layer=c&cbll=${la},${lo}&cbp=12,0,0,0,0&output=svembed`;
    if (extLink) {
      extLink.href = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${la},${lo}`;
    }
    if (locEl) locEl.textContent = label || "360° Street View";
    if (coordsEl) coordsEl.textContent = `${la}, ${lo} · Click any road on map to jump`;
    if (map && typeof maplibregl !== "undefined") {
      if (!svPin) {
        const dot = document.createElement("div");
        dot.className = "sim-probe-pin";
        svPin = new maplibregl.Marker({ element: dot }).setLngLat([lon, lat]).addTo(map);
      } else {
        svPin.setLngLat([lon, lat]);
      }
    }
  };

  const highlightStreetCorridors = async (show) => {
    if (!map) return;
    if (!show) {
      if (map.getLayer("sv-roads-line")) map.removeLayer("sv-roads-line");
      if (map.getSource("sv-roads-source")) map.removeSource("sv-roads-source");
      return;
    }
    try {
      const res = await fetch(`/data/layers/${state.activeSiteId || "site_1"}_urban.json`);
      if (!res.ok) return;
      const urban = await res.json();
      if (!svActive) return;
      if (!map.getSource("sv-roads-source")) {
        map.addSource("sv-roads-source", { type: "geojson", data: urban.roads });
      } else {
        map.getSource("sv-roads-source").setData(urban.roads);
      }
      if (!map.getLayer("sv-roads-line")) {
        map.addLayer({
          id: "sv-roads-line",
          type: "line",
          source: "sv-roads-source",
          paint: {
            "line-color": "#1ea7ff",
            "line-width": ["interpolate", ["linear"], ["zoom"], 12, 2.2, 16, 4.5],
            "line-opacity": 0.85,
          },
        });
      }
    } catch {}
  };

  const enterSV = async () => {
    svActive = true;
    btn.classList.add("active");
    overlay.hidden = false;
    const d = state.activeDetail || state.sites.find((s) => s.id === state.activeSiteId) || { lat: 13.18582, lon: 77.59558, name: "Site 1" };
    setPanoramaAt(d.lat, d.lon, d.name || "Site Panorama");
    await highlightStreetCorridors(true);
  };

  const exitSV = () => {
    svActive = false;
    btn.classList.remove("active");
    overlay.hidden = true;
    overlay.classList.remove("is-full");
    if (expandBtn) expandBtn.textContent = "Full";
    iframe.src = "about:blank";
    if (svPin) {
      svPin.remove();
      svPin = null;
    }
    highlightStreetCorridors(false);
  };

  btn.addEventListener("click", () => (svActive ? exitSV() : enterSV()));
  closeBtn?.addEventListener("click", exitSV);
  expandBtn?.addEventListener("click", () => {
    const isFull = overlay.classList.toggle("is-full");
    expandBtn.textContent = isFull ? "Split" : "Full";
  });

  if (map) {
    map.on("click", (e) => {
      if (!svActive) return;
      setPanoramaAt(e.lngLat.lat, e.lngLat.lng, `${state.activeDetail?.name || "Site"} — Street View`);
    });
  }
}

// Default closed drawer posture on initial load (open only when clicking Sites or Details)
window.addEventListener("DOMContentLoaded", async () => {
  setLeftSidebarOpen(false);
  setRightSidebarOpen(false);

  initMap();
  window.PlanetFloodSim?.init(map, () => state.activeSiteId);
  initStreetViewMode();
  bindUIEvents();
  syncSurgeColorMotion(state.surgeM);

  const liquidSvg = document.getElementById("liquid-glass-svg");
  if (liquidSvg?.pauseAnimations && prefersReducedMotion()) {
    liquidSvg.pauseAnimations();
  }
  window.matchMedia?.("(prefers-reduced-motion: reduce)")?.addEventListener?.("change", (ev) => {
    if (!liquidSvg) return;
    if (ev.matches) liquidSvg.pauseAnimations?.();
    else liquidSvg.unpauseAnimations?.();
  });
  await loadPortfolio(false);
  if (state.sites.length) {
    await selectSite("site_1", true);
    setTimeout(async () => {
      try {
        const all = await apiJson("/data/site_details_cache.json");
        if (all && typeof all === "object") {
          for (const [k, v] of Object.entries(all)) {
            if (!siteDetailCache.has(k) && v) siteDetailCache.set(k, v);
          }
        }
      } catch {}
    }, 1500);
  }
});
