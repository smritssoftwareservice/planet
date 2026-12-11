/* ==========================================================================
   PLANET — 3D CITY EXPLORER MAP LAYER
   F4Map-inspired 3D architectural city visualization powered by OpenStreetMap,
   OpenFreeMap Liberty 3D vector tiles, and Terrarium DEM elevation.
   ========================================================================== */
(function (global) {
  "use strict";

  const LIGHTING_PRESETS = {
    daylight: {
      label: "Daylight",
      light: { anchor: "viewport", color: "#fffbf2", intensity: 0.56, position: [1.4, 135, 32] },
      bg: "#f4f3ee",
      building: "#ffffff",
      water: "#4a7ea8",
      park: "#9db96f",
      road: "#7b8189",
    },
    golden: {
      label: "Golden Hour",
      light: { anchor: "viewport", color: "#ffd28e", intensity: 0.68, position: [1.6, 225, 22] },
      bg: "#efe6d5",
      building: "#fff4e0",
      water: "#457499",
      park: "#8fa85e",
      road: "#7a756f",
    },
    sunset: {
      label: "Sunset",
      light: { anchor: "viewport", color: "#ff9b6a", intensity: 0.62, position: [1.7, 255, 16] },
      bg: "#dcd4df",
      building: "#f3e1d8",
      water: "#3b5f85",
      park: "#6e8a5e",
      road: "#68626e",
    },
    night: {
      label: "Night Mode",
      light: { anchor: "viewport", color: "#8cb4ff", intensity: 0.36, position: [1.3, 160, 45] },
      bg: "#0e1726",
      building: "#263752",
      water: "#142c4c",
      park: "#17332b",
      road: "#334766",
    },
  };

  function _makeCirclePoly(cx, cy, r, sides = 12) {
    const ring = [];
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      ring.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    ring.push(ring[0]);
    return [ring];
  }

  function buildTreeCrownsFromParks(parksFc) {
    const trunks = [];
    const crowns = [];
    const tops = [];
    if (!parksFc || !Array.isArray(parksFc.features)) {
      return { trunks, crowns, tops };
    }
    const treeClasses = new Set(["forest", "wood", "orchard", "scrub", "park", "garden"]);
    for (const f of parksFc.features) {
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
      const step = 0.00018;
      let count = 0;
      for (let y = minY + step * 0.5; y <= maxY - step * 0.3 && count < 55; y += step) {
        for (let x = minX + step * 0.5; x <= maxX - step * 0.3 && count < 55; x += step) {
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
          const jx = x + (((count * 37) % 11) - 5) * 0.000006;
          const jy = y + (((count * 53) % 11) - 5) * 0.000006;
          const h = 6.2 + ((count * 7) % 4);
          trunks.push({
            type: "Feature",
            properties: { h: 2.3, b: 0, c: "#6b4c35" },
            geometry: { type: "Polygon", coordinates: _makeCirclePoly(jx, jy, 0.000011, 8) },
          });
          crowns.push({
            type: "Feature",
            properties: { h: h * 0.78, b: 2.1, c: count % 2 === 0 ? "#3f6e29" : "#4b7d31" },
            geometry: { type: "Polygon", coordinates: _makeCirclePoly(jx, jy, 0.000044, 12) },
          });
          tops.push({
            type: "Feature",
            properties: { h, b: h * 0.68, c: count % 2 === 0 ? "#5c9438" : "#67a340" },
            geometry: { type: "Polygon", coordinates: _makeCirclePoly(jx, jy, 0.000028, 12) },
          });
        }
      }
    }
    return { trunks, crowns, tops };
  }

  class CityExplorerManager {
    constructor() {
      this.active = false;
      this.map = null;
      this.siteId = "site_1";
      this.lighting = "daylight";
      this.orbiting = false;
      this._orbitRaf = null;
      this._lastOrbitTs = 0;
      this.bundleCache = new Map();
      this._uiBound = false;

      this.layers = {
        buildings3d: true,
        buildingHeights: false,
        buildingFootprints: true,
        rooftops: true,
        roads: true,
        bridges: true,
        railway: true,
        trees: true,
        parks: true,
        waterBodies: true,
        terrain: true,
        elevation: false,
        slope: false,
        contours: false,
        landuse: true,
      };
    }

    init(mapInstance, getActiveSiteIdFn, setBasemapFn) {
      this.map = mapInstance;
      this.getActiveSiteIdFn = getActiveSiteIdFn;
      this.setBasemapFn = setBasemapFn;
      this._bindUI();
    }

    _bindUI() {
      if (this._uiBound) return;
      this._uiBound = true;

      document.getElementById("btn-city-exit")?.addEventListener("click", () => {
        this.exit(true);
      });
      document.getElementById("btn-city-collapse")?.addEventListener("click", (e) => {
        const panel = document.getElementById("city-explorer-panel");
        if (!panel) return;
        const collapsed = panel.classList.toggle("is-collapsed");
        e.currentTarget.textContent = collapsed ? "+" : "−";
      });

      document.getElementById("btn-city-test-loc")?.addEventListener("click", () => {
        if (!this.map) return;
        this.stopOrbit();
        this.map.flyTo({
          center: [77.6025738, 13.1113709],
          zoom: 17,
          pitch: 60,
          bearing: -15,
          duration: 1200,
        });
        this.loadSite("site_4");
      });

      document.querySelectorAll(".city-light-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.lighting = btn.dataset.light || "daylight";
          document.querySelectorAll(".city-light-btn").forEach((b) => b.classList.toggle("active", b === btn));
          this.applyLighting();
        });
      });

      document.querySelectorAll(".city-cam-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          document.querySelectorAll(".city-cam-btn").forEach((b) => b.classList.toggle("active", b === btn));
          this.applyCamera(btn.dataset.cam);
        });
      });

      document.querySelectorAll("[data-city-layer]").forEach((cb) => {
        cb.addEventListener("change", () => {
          this.layers[cb.dataset.cityLayer] = cb.checked;
          this.syncLayerVisibilities();
        });
      });

      document.getElementById("btn-bldg-insp-close")?.addEventListener("click", () => {
        const card = document.getElementById("city-building-inspector");
        if (card) card.hidden = true;
      });

      if (this.map) {
        const stop = () => this.stopOrbit();
        this.map.on("dragstart", stop);
        this.map.on("wheel", stop);
        this.map.on("rotatestart", stop);

        this.map.on("click", (e) => {
          if (!this.active) return;
          const queryLayers = ["city-buildings-3d", "building-3d"].filter((id) => this.map.getLayer(id));
          if (!queryLayers.length) return;
          const hits = this.map.queryRenderedFeatures(e.point, { layers: queryLayers });
          if (hits && hits.length) {
            this.showBuildingInspector(hits[0], e.lngLat);
          }
        });
      }
    }

    async enter(siteIdOverride = null) {
      this.active = true;
      this.siteId = siteIdOverride || (this.getActiveSiteIdFn ? this.getActiveSiteIdFn() : "site_1") || "site_1";
      const panel = document.getElementById("city-explorer-panel");
      if (panel) panel.hidden = true;
      await this.loadSite(this.siteId);
    }

    exit(restoreSatellite = false) {
      this.active = false;
      this.stopOrbit();
      document.body.classList.remove("city-explorer-active");
      const panel = document.getElementById("city-explorer-panel");
      if (panel) panel.hidden = true;
      const card = document.getElementById("city-building-inspector");
      if (card) card.hidden = true;
      if (restoreSatellite && this.setBasemapFn) {
        const sel = document.getElementById("basemap-select");
        if (sel) sel.value = "satellite";
        const chk = document.getElementById("lyr-3d-map");
        if (chk) chk.checked = false;
        this.setBasemapFn("satellite");
      }
    }

    async onSiteChanged(siteId) {
      if (!this.active) return;
      this.siteId = siteId;
      await this.loadSite(siteId);
    }

    async loadSite(siteId) {
      if (!this.map || !this.active) return;
      const sid = siteId || "site_1";
      try {
        if (!this.bundleCache.has(sid)) {
          const res = await fetch(`/data/city/${sid}_city.json`);
          if (res.ok) {
            const b = await res.json();
            const { trunks, crowns, tops } = buildTreeCrownsFromParks(b.parks);
            b._mergedTrunks = { type: "FeatureCollection", features: trunks };
            b._mergedTrees = {
              type: "FeatureCollection",
              features: [...(b.trees?.features || []), ...crowns],
            };
            b._mergedTreeTops = { type: "FeatureCollection", features: tops };
            this.bundleCache.set(sid, b);
          }
        }
        const bundle = this.bundleCache.get(sid);
        if (!bundle || !this.active) return;
        this._ensureLayers(bundle);
        this.applyLighting();
        this.syncLayerVisibilities();
      } catch (err) {
        console.warn("3D City Explorer load error:", err);
      }
    }

    _ensureLayers(bundle) {
      if (!this.map) return;
      const ensureSrc = (id, data) => {
        const s = this.map.getSource(id);
        if (s) s.setData(data);
        else this.map.addSource(id, { type: "geojson", data });
      };

      ensureSrc("city-landuse-src", bundle.landuse);
      ensureSrc("city-parks-src", bundle.parks);
      ensureSrc("city-water-src", bundle.water);
      ensureSrc("city-roads-src", bundle.roads);
      ensureSrc("city-bridges-src", bundle.bridges);
      ensureSrc("city-rail-src", bundle.railways);
      ensureSrc("city-buildings-src", bundle.buildings);
      ensureSrc("city-rooftops-src", bundle.rooftops);
      ensureSrc("city-tree-trunks-src", bundle._mergedTrunks || { type: "FeatureCollection", features: [] });
      ensureSrc("city-trees-src", bundle._mergedTrees || bundle.trees);
      ensureSrc("city-tree-tops-src", bundle._mergedTreeTops || { type: "FeatureCollection", features: [] });

      if (!this.map.getLayer("city-landuse-fill")) {
        this.map.addLayer({
          id: "city-landuse-fill",
          type: "fill",
          source: "city-landuse-src",
          paint: {
            "fill-color": [
              "match",
              ["get", "landuse"],
              "residential", "#ece6da",
              "commercial", "#e6dce0",
              "industrial", "#dfe2e6",
              "#eae6dc",
            ],
            "fill-opacity": 0.45,
          },
        });
      }
      if (!this.map.getLayer("city-parks-fill")) {
        this.map.addLayer({
          id: "city-parks-fill",
          type: "fill",
          source: "city-parks-src",
          paint: { "fill-color": "#9db96f", "fill-opacity": 0.72 },
        });
      }
      if (!this.map.getLayer("city-water-fill")) {
        this.map.addLayer({
          id: "city-water-fill",
          type: "fill",
          source: "city-water-src",
          paint: { "fill-color": "#4a7ea8", "fill-opacity": 0.88 },
        });
      }
      if (!this.map.getLayer("city-roads-line")) {
        this.map.addLayer({
          id: "city-roads-line",
          type: "line",
          source: "city-roads-src",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#7b8189",
            "line-width": ["interpolate", ["linear"], ["zoom"], 13, 1.0, 16, ["*", ["coalesce", ["get", "width"], 4.5], 0.85], 18, ["*", ["coalesce", ["get", "width"], 4.5], 1.6]],
            "line-opacity": 0.9,
          },
        });
      }
      if (!this.map.getLayer("city-bridges-line")) {
        this.map.addLayer({
          id: "city-bridges-line",
          type: "line",
          source: "city-bridges-src",
          paint: {
            "line-color": "#cbd5e1",
            "line-width": ["interpolate", ["linear"], ["zoom"], 13, 2.0, 16, 7.5],
          },
        });
      }
      if (!this.map.getLayer("city-railway-line")) {
        this.map.addLayer({
          id: "city-railway-line",
          type: "line",
          source: "city-rail-src",
          paint: {
            "line-color": "#475569",
            "line-width": 2.4,
            "line-dasharray": [4, 3],
          },
        });
      }
      if (!this.map.getLayer("city-footprints-line")) {
        this.map.addLayer({
          id: "city-footprints-line",
          type: "line",
          source: "city-buildings-src",
          paint: { "line-color": "rgba(71, 85, 105, 0.45)", "line-width": 1.0 },
        });
      }
      if (!this.map.getLayer("city-buildings-3d")) {
        this.map.addLayer({
          id: "city-buildings-3d",
          type: "fill-extrusion",
          source: "city-buildings-src",
          paint: {
            "fill-extrusion-color": ["coalesce", ["get", "color"], "#ffffff"],
            "fill-extrusion-height": ["coalesce", ["get", "wall_height"], ["get", "height"], 8],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": 0.96,
            "fill-extrusion-vertical-gradient": true,
          },
        });
      }
      if (!this.map.getLayer("city-rooftops-3d")) {
        this.map.addLayer({
          id: "city-rooftops-3d",
          type: "fill-extrusion",
          source: "city-rooftops-src",
          paint: {
            "fill-extrusion-color": ["coalesce", ["get", "roof_color"], "#d9cbb8"],
            "fill-extrusion-height": ["coalesce", ["get", "height"], 10],
            "fill-extrusion-base": ["coalesce", ["get", "wall_height"], 8],
            "fill-extrusion-opacity": 0.96,
            "fill-extrusion-vertical-gradient": true,
          },
        });
      }
      if (!this.map.getLayer("city-tree-trunks-3d")) {
        this.map.addLayer({
          id: "city-tree-trunks-3d",
          type: "fill-extrusion",
          source: "city-tree-trunks-src",
          minzoom: 14,
          paint: {
            "fill-extrusion-color": "#6b4c35",
            "fill-extrusion-height": ["coalesce", ["get", "h"], 2.3],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": 0.95,
          },
        });
      }
      if (!this.map.getLayer("city-trees-3d")) {
        this.map.addLayer({
          id: "city-trees-3d",
          type: "fill-extrusion",
          source: "city-trees-src",
          minzoom: 14,
          paint: {
            "fill-extrusion-color": ["coalesce", ["get", "c"], "#3f6e29"],
            "fill-extrusion-height": ["coalesce", ["get", "h"], 6.0],
            "fill-extrusion-base": ["coalesce", ["get", "b"], 2.0],
            "fill-extrusion-opacity": 0.94,
            "fill-extrusion-vertical-gradient": true,
          },
        });
      }
      if (!this.map.getLayer("city-tree-tops-3d")) {
        this.map.addLayer({
          id: "city-tree-tops-3d",
          type: "fill-extrusion",
          source: "city-tree-tops-src",
          minzoom: 14,
          paint: {
            "fill-extrusion-color": ["coalesce", ["get", "c"], "#5c9438"],
            "fill-extrusion-height": ["coalesce", ["get", "h"], 8.0],
            "fill-extrusion-base": ["coalesce", ["get", "b"], 5.0],
            "fill-extrusion-opacity": 0.95,
            "fill-extrusion-vertical-gradient": true,
          },
        });
      }
    }

    applyLighting() {
      if (!this.map || !this.active) return;
      const preset = LIGHTING_PRESETS[this.lighting] || LIGHTING_PRESETS.daylight;
      try {
        this.map.setLight(preset.light);
        const layers = this.map.getStyle()?.layers || [];
        for (const l of layers) {
          if (l.id === "background" && l.type === "background") {
            this.map.setPaintProperty(l.id, "background-color", preset.bg);
          } else if (l.id === "water" && l.type === "fill") {
            this.map.setPaintProperty(l.id, "fill-color", preset.water);
          } else if ((l.id.includes("grass") || l.id.includes("park") || l.id.includes("meadow")) && l.type === "fill") {
            this.map.setPaintProperty(l.id, "fill-color", preset.park);
          } else if (l.id === "building-3d" && l.type === "fill-extrusion") {
            this.map.setPaintProperty(l.id, "fill-extrusion-color", preset.building);
          }
        }
        if (this.map.getLayer("city-water-fill")) {
          this.map.setPaintProperty("city-water-fill", "fill-color", preset.water);
        }
        if (this.map.getLayer("city-parks-fill")) {
          this.map.setPaintProperty("city-parks-fill", "fill-color", preset.park);
        }
        if (this.map.getLayer("city-roads-line")) {
          this.map.setPaintProperty("city-roads-line", "line-color", preset.road);
        }
        this._syncBuildingColorMode(preset.building);
      } catch {}
    }

    _syncBuildingColorMode(defaultColor = "#ffffff") {
      if (!this.map || !this.map.getLayer("city-buildings-3d")) return;
      if (this.layers.buildingHeights) {
        this.map.setPaintProperty("city-buildings-3d", "fill-extrusion-color", [
          "step",
          ["coalesce", ["get", "height"], 8],
          "#e2e8f0",
          10, "#93c5fd",
          18, "#3b82f6",
          30, "#1d4ed8",
        ]);
      } else {
        this.map.setPaintProperty("city-buildings-3d", "fill-extrusion-color", [
          "coalesce",
          ["get", "color"],
          defaultColor,
        ]);
      }
    }

    syncLayerVisibilities() {
      if (!this.map) return;
      const setVis = (id, vis) => {
        if (this.map.getLayer(id)) {
          this.map.setLayoutProperty(id, "visibility", vis ? "visible" : "none");
        }
      };
      setVis("city-buildings-3d", this.layers.buildings3d);
      setVis("building-3d", this.layers.buildings3d);
      setVis("city-footprints-line", this.layers.buildingFootprints);
      setVis("city-rooftops-3d", this.layers.rooftops && this.layers.buildings3d);
      setVis("city-roads-line", this.layers.roads);
      setVis("city-bridges-line", this.layers.bridges);
      setVis("city-railway-line", this.layers.railway);
      setVis("city-tree-trunks-3d", this.layers.trees);
      setVis("city-trees-3d", this.layers.trees);
      setVis("city-tree-tops-3d", this.layers.trees);
      setVis("city-parks-fill", this.layers.parks);
      setVis("city-water-fill", this.layers.waterBodies);
      setVis("water-fill", this.layers.waterBodies);
      setVis("city-landuse-fill", this.layers.landuse);
      setVis("contours-minor", this.layers.contours);
      setVis("contours-major", this.layers.contours);
      setVis("contours-labels", this.layers.contours);
      if (this.map.getLayer("hillshade-3d")) {
        this.map.setPaintProperty("hillshade-3d", "hillshade-exaggeration", this.layers.terrain ? 0.55 : 0);
      }
      const preset = LIGHTING_PRESETS[this.lighting] || LIGHTING_PRESETS.daylight;
      this._syncBuildingColorMode(preset.building);
    }

    applyCamera(preset) {
      if (!this.map) return;
      this.stopOrbit();
      if (preset === "topdown") {
        this.map.easeTo({ pitch: 0, bearing: 0, duration: 750 });
      } else if (preset === "isometric") {
        this.map.easeTo({ pitch: 60, bearing: -15, zoom: Math.max(this.map.getZoom(), 16.5), duration: 850 });
      } else if (preset === "street") {
        this.map.easeTo({ pitch: 74, bearing: 18, zoom: Math.max(this.map.getZoom(), 18.0), duration: 900 });
      } else if (preset === "building") {
        this.map.easeTo({ pitch: 64, bearing: -32, zoom: Math.max(this.map.getZoom(), 18.6), duration: 900 });
      } else if (preset === "orbit") {
        this.startOrbit();
      }
    }

    startOrbit() {
      if (this.orbiting || !this.map) return;
      this.orbiting = true;
      this._lastOrbitTs = performance.now();
      const step = (now) => {
        if (!this.orbiting || !this.active || !this.map) return;
        const dt = Math.min(0.05, (now - this._lastOrbitTs) / 1000);
        this._lastOrbitTs = now;
        this.map.setBearing((this.map.getBearing() + dt * 6.0) % 360);
        this._orbitRaf = requestAnimationFrame(step);
      };
      this._orbitRaf = requestAnimationFrame(step);
    }

    stopOrbit() {
      this.orbiting = false;
      if (this._orbitRaf) {
        cancelAnimationFrame(this._orbitRaf);
        this._orbitRaf = null;
      }
      const orbitBtn = document.querySelector('.city-cam-btn[data-cam="orbit"]');
      if (orbitBtn) orbitBtn.classList.remove("active");
    }

    showBuildingInspector(feat, lngLat) {
      const card = document.getElementById("city-building-inspector");
      if (!card) return;
      const p = feat.properties || {};
      const setTxt = (id, v) => {
        const el = document.getElementById(id);
        if (el) el.textContent = v;
      };

      const hSrc =
        p.height_source === "measured"
          ? " (Measured)"
          : p.height_source === "estimated_levels"
            ? " (Est. from floors)"
            : p.height_source === "estimated_default"
              ? " (Est. default)"
              : "";
      const hVal = p.height ? `${Number(p.height).toFixed(1)} m${hSrc}` : p.render_height ? `${Number(p.render_height).toFixed(1)} m` : "Not specified";

      setTxt("city-bldg-name", p.name || "Mapped Structure");
      setTxt("city-bldg-type", p.building || p.class || "Building");
      setTxt("city-bldg-height", hVal);
      setTxt("city-bldg-floors", p.levels ? `${p.levels} floors` : "Not specified");
      setTxt("city-bldg-roof", p.roof_shape || "Flat / Unspecified");
      setTxt("city-bldg-mat", p.material || "Not specified");
      setTxt("city-bldg-elev", p.ground_elev ? `${p.ground_elev} m ASL` : "—");
      setTxt(
        "city-bldg-coords",
        `${Number(p.lat || lngLat.lat).toFixed(5)}, ${Number(p.lon || lngLat.lng).toFixed(5)}`
      );

      const osmLink = document.getElementById("city-bldg-osm-link");
      if (osmLink) {
        if (p.id) {
          osmLink.href = `https://www.openstreetmap.org/way/${p.id}`;
          osmLink.hidden = false;
        } else {
          osmLink.hidden = true;
        }
      }
      card.hidden = false;
    }
  }

  global.PlanetCityExplorer = new CityExplorerManager();
})(window);
