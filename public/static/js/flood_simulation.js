/* ==========================================================================
   PLANET — Dynamic 3D Flood Simulation & Visualization Engine
   Reference-matched 60 FPS channel/street flow, 3D buildings, and timeline HUD.
   ========================================================================== */
(function (global) {
  "use strict";

  const SIM_SCENARIOS = {
    light: { label: "Light Rainfall", rain: 28, duration: 3, surge: 0.35, terrainOffset: 0.0, drainage: 75 },
    moderate: { label: "Moderate Rainfall", rain: 62, duration: 4, surge: 0.95, terrainOffset: 0.0, drainage: 55 },
    heavy: { label: "Heavy Rainfall", rain: 108, duration: 6, surge: 1.85, terrainOffset: 0.0, drainage: 35 },
    extreme: { label: "Extreme Rainfall", rain: 158, duration: 8, surge: 3.10, terrainOffset: 0.0, drainage: 18 },
    custom: { label: "Custom Simulation", rain: 85, duration: 5, surge: 1.40, terrainOffset: 0.0, drainage: 45 },
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  /* ------------------------------------------------------------------------
     1. FloodLayerController — Manages MapLibre sources & layers safely
     ------------------------------------------------------------------------ */
  class FloodLayerController {
    constructor(map) {
      this.map = map;
      this.addedSources = new Set();
      this.addedLayers = new Set();
      this.savedVisibility = new Map();
    }

    ensureUrbanLayers(urbanGeo) {
      if (!this.map || !urbanGeo) return;
      const beforeId = this.map.getLayer("parcel-fill") ? "parcel-fill" : undefined;

      if (!this.map.getSource("sim-roads")) {
        this.map.addSource("sim-roads", { type: "geojson", data: urbanGeo.roads });
        this.addedSources.add("sim-roads");
      } else {
        this.map.getSource("sim-roads").setData(urbanGeo.roads);
      }

      if (!this.map.getLayer("sim-roads-line")) {
        this.map.addLayer(
          {
            id: "sim-roads-line",
            type: "line",
            source: "sim-roads",
            paint: {
              "line-color": "rgba(215, 226, 234, 0.42)",
              "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.7, 15, 1.8, 17, 3.2],
            },
          },
          beforeId
        );
        this.addedLayers.add("sim-roads-line");
      }

      if (!this.map.getSource("sim-buildings")) {
        this.map.addSource("sim-buildings", { type: "geojson", data: urbanGeo.buildings });
        this.addedSources.add("sim-buildings");
      } else {
        this.map.getSource("sim-buildings").setData(urbanGeo.buildings);
      }

      if (!this.map.getLayer("sim-buildings-3d")) {
        this.map.addLayer(
          {
            id: "sim-buildings-3d",
            type: "fill-extrusion",
            source: "sim-buildings",
            paint: {
              // Architectural off-white/stone blocks like the reference video
              "fill-extrusion-color": "#e5e8ec",
              "fill-extrusion-height": ["coalesce", ["get", "height"], 8],
              "fill-extrusion-base": 0,
              "fill-extrusion-opacity": 0.94,
              "fill-extrusion-vertical-gradient": true,
            },
          },
          beforeId
        );
        this.addedLayers.add("sim-buildings-3d");
      }
    }

    ensureCanvasLayers(waterDataUrl, emptyParticleFc, bounds) {
      if (!this.map || !bounds) return;
      const [w, s, e, n] = bounds;
      const coords = [
        [w, n],
        [e, n],
        [e, s],
        [w, s],
      ];
      const beforeId = this.map.getLayer("sim-buildings-3d")
        ? "sim-buildings-3d"
        : this.map.getLayer("water-line")
          ? "water-line"
          : undefined;

      if (!this.map.getSource("sim-water-image")) {
        this.map.addSource("sim-water-image", {
          type: "image",
          url: waterDataUrl,
          coordinates: coords,
        });
        this.addedSources.add("sim-water-image");
      } else {
        const src = this.map.getSource("sim-water-image");
        if (src && src.updateImage) src.updateImage({ url: waterDataUrl, coordinates: coords });
      }

      if (!this.map.getLayer("sim-water-layer")) {
        this.map.addLayer(
          {
            id: "sim-water-layer",
            type: "raster",
            source: "sim-water-image",
            paint: {
              "raster-opacity": 0.90,
              "raster-resampling": "linear",
              "raster-fade-duration": 0,
            },
          },
          beforeId
        );
        this.addedLayers.add("sim-water-layer");
      }

      if (!this.map.getSource("sim-particles-source")) {
        this.map.addSource("sim-particles-source", {
          type: "geojson",
          data: emptyParticleFc,
        });
        this.addedSources.add("sim-particles-source");
      } else {
        this.map.getSource("sim-particles-source").setData(emptyParticleFc);
      }

      if (!this.map.getLayer("sim-particle-layer")) {
        this.map.addLayer(
          {
            id: "sim-particle-layer",
            type: "line",
            source: "sim-particles-source",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": ["get", "color"],
              "line-width": ["interpolate", ["linear"], ["zoom"], 12, 1.4, 15, 2.4, 17, 3.6],
              "line-opacity": ["get", "alpha"],
            },
          },
          beforeId
        );
        this.addedLayers.add("sim-particle-layer");
      }
    }

    updateWaterImage(waterDataUrl, bounds) {
      if (!this.map || !bounds) return;
      const src = this.map.getSource("sim-water-image");
      if (!src || !src.updateImage) return;
      const [w, s, e, n] = bounds;
      src.updateImage({
        url: waterDataUrl,
        coordinates: [
          [w, n],
          [e, n],
          [e, s],
          [w, s],
        ],
      });
    }

    updateParticlesGeoJSON(fc) {
      const src = this.map && this.map.getSource("sim-particles-source");
      if (src) src.setData(fc);
    }

    setLayerVisible(layerId, visible) {
      if (!this.map || !this.map.getLayer(layerId)) return;
      this.map.setLayoutProperty(layerId, "visibility", visible ? "visible" : "none");
    }

    updateBuildingExposure(exposureEnabled, currentWaterStageM) {
      if (!this.map || !this.map.getLayer("sim-buildings-3d")) return;
      if (!exposureEnabled) {
        this.map.setPaintProperty("sim-buildings-3d", "fill-extrusion-color", "#e5e8ec");
        return;
      }
      this.map.setPaintProperty("sim-buildings-3d", "fill-extrusion-color", [
        "case",
        ["<=", ["coalesce", ["get", "hand_m"], 99], currentWaterStageM - 0.55],
        "#ff5a76",
        ["<=", ["coalesce", ["get", "hand_m"], 99], currentWaterStageM + 0.05],
        "#f7b955",
        "#e5e8ec",
      ]);
    }

    snapshotExistingVisibility(layerIds) {
      this.savedVisibility.clear();
      layerIds.forEach((id) => {
        if (this.map.getLayer(id)) {
          const vis = this.map.getLayoutProperty(id, "visibility") || "visible";
          this.savedVisibility.set(id, vis);
        }
      });
    }

    restoreVisibility() {
      this.savedVisibility.forEach((vis, id) => {
        if (this.map.getLayer(id)) {
          this.map.setLayoutProperty(id, "visibility", vis);
        }
      });
      this.savedVisibility.clear();
    }

    cleanup() {
      this.addedLayers.forEach((id) => {
        if (this.map.getLayer(id)) this.map.removeLayer(id);
      });
      this.addedSources.forEach((id) => {
        if (this.map.getSource(id)) this.map.removeSource(id);
      });
      this.addedLayers.clear();
      this.addedSources.clear();
      this.restoreVisibility();
    }
  }

  /* ------------------------------------------------------------------------
     2. FloodWaterRenderer — Channel-focused hydrological physics & 60 FPS canvas
     ------------------------------------------------------------------------ */
  class FloodWaterRenderer {
    constructor() {
      this.grid = null;
      this.canvas = document.createElement("canvas");
      this.canvas.width = 256;
      this.canvas.height = 256;
      this.ctx = this.canvas.getContext("2d");

      this.offscreen = document.createElement("canvas");
      this.offscreen.width = 128;
      this.offscreen.height = 128;
      this.offCtx = this.offscreen.getContext("2d");
      this.imgData = this.offCtx.createImageData(128, 128);

      this.currentDepth = new Float32Array(128 * 128);
      this.maxDepth = new Float32Array(128 * 128);
      this.currentSpeed = new Float32Array(128 * 128);
      this.roadMask = new Uint8Array(128 * 128);
      this.timelineSeries = [];
      this.currentStats = {
        timeMin: 0,
        totalMin: 360,
        rainRate: 0,
        maxDepthM: 0,
        floodedAreaHa: 0,
        waterVolumeM3: 0,
        waterLevelM: 0,
        meanSpeedMs: 0,
        stageHandM: 0,
      };
    }

    setGrid(simData, urbanData) {
      this.grid = simData;
      const n = simData.grid_size || 128;
      this.offscreen.width = n;
      this.offscreen.height = n;
      this.imgData = this.offCtx.createImageData(n, n);
      this.currentDepth = new Float32Array(n * n);
      this.maxDepth = new Float32Array(n * n);
      this.currentSpeed = new Float32Array(n * n);
      this._buildRoadMask(simData, urbanData);
    }

    _buildRoadMask(simData, urbanData) {
      const N = simData.grid_size || 128;
      this.roadMask = new Uint8Array(N * N);
      if (!urbanData || !urbanData.roads || !urbanData.roads.features) return;
      const [w, s, e, n] = simData.bounds;
      const c = document.createElement("canvas");
      c.width = N;
      c.height = N;
      const ctx = c.getContext("2d");
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      urbanData.roads.features.forEach((f) => {
        const coords = f.geometry && f.geometry.coordinates;
        if (!coords || coords.length < 2) return;
        coords.forEach((pt, idx) => {
          const x = ((pt[0] - w) / (e - w)) * N;
          const y = ((n - pt[1]) / (n - s)) * N;
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
      });
      ctx.stroke();
      const px = ctx.getImageData(0, 0, N, N).data;
      for (let i = 0; i < N * N; i++) {
        if (px[i * 4 + 3] > 60) this.roadMask[i] = 1;
      }
    }

    getTotalMinutes(params) {
      return Math.round(params.duration * 60 + 120);
    }

    _hyetograph(tNorm, params) {
      const stormFrac = (params.duration * 60) / this.getTotalMinutes(params);
      if (tNorm > stormFrac) return 0;
      const u = tNorm / Math.max(0.05, stormFrac);
      const bell = Math.pow(Math.sin(Math.PI * Math.pow(u, 0.85)), 1.6);
      return params.rain * bell;
    }

    _runoffNorm(tNorm, params) {
      const stormFrac = (params.duration * 60) / this.getTotalMinutes(params);
      const peakAt = stormFrac * 0.78;
      if (tNorm <= peakAt) {
        const u = tNorm / Math.max(0.05, peakAt);
        return Math.pow(Math.sin((Math.PI / 2) * u), 1.35);
      }
      const rec = (tNorm - peakAt) / Math.max(0.05, 1.0 - peakAt);
      const drainRate = 0.25 + (params.drainage / 100) * 0.55;
      return clamp(1.0 - rec * drainRate, 0.18, 1.0);
    }

    computeStep(tNorm, params, updateMaxOnly = false) {
      if (!this.grid) return this.currentStats;
      const g = this.grid;
      const N = g.grid_size;
      const len = N * N;

      const runoff = this._runoffNorm(tNorm, params);
      const rainRate = this._hyetograph(tNorm, params);
      const drainFactor = 1.0 - (params.drainage / 100) * 0.48;
      const surgeHead =
        Math.max(0.15, (params.rain / 44.0) * drainFactor + params.surge - params.terrainOffset * 0.3);
      const stageHandM = runoff * surgeHead;

      let maxD = 0;
      let floodedCells = 0;
      let depthVolumeSum = 0;
      let speedSum = 0;

      for (let i = 0; i < len; i++) {
        // Channel & road-corridor affinity so water visibly streams along rivers/streets/depressions
        const isRoad = this.roadMask[i] === 1 && g.hand[i] < 2.8;
        const arr = Math.max(0, g.arrival[i] - (isRoad ? 0.14 : 0));
        const wave = clamp((runoff * 1.12 - arr * 0.96) / 0.22, 0, 1);

        let d = 0;
        if (g.water[i] === 1) {
          d = 0.55 + runoff * surgeHead * 0.85;
        } else if (wave > 0) {
          const roadBoost = isRoad ? 0.28 : 0.0;
          const raw =
            wave * (surgeHead * (1.02 - arr * 0.95) + g.depression[i] * 0.42 + roadBoost) -
            g.hand[i] * 0.62;
          d = raw > 0.05 ? raw : 0;
        }

        if (updateMaxOnly) {
          if (d > this.maxDepth[i]) this.maxDepth[i] = d;
          continue;
        }

        this.currentDepth[i] = d;
        if (d > this.maxDepth[i]) this.maxDepth[i] = d;

        if (d > 0.05) {
          floodedCells++;
          depthVolumeSum += d;
          if (d > maxD) maxD = d;
          const spd =
            (0.42 + (isRoad ? 0.25 : 0)) *
            Math.sqrt(Math.max(0.05, d)) *
            (0.45 + Math.sqrt(g.slope[i]) * 0.32) *
            (0.55 + (params.rain / 160) * 0.75);
          this.currentSpeed[i] = spd;
          speedSum += spd;
        } else {
          this.currentSpeed[i] = 0;
        }
      }

      if (updateMaxOnly) return this.currentStats;

      const totalMin = this.getTotalMinutes(params);
      const cellArea = g.cell_area_m2 || 400;
      const areaHa = (floodedCells * cellArea) / 10000.0;
      const volumeM3 = Math.round(depthVolumeSum * cellArea);

      this.currentStats = {
        timeMin: Math.round(tNorm * totalMin),
        totalMin,
        rainRate: Number(rainRate.toFixed(1)),
        maxDepthM: Number(maxD.toFixed(2)),
        floodedAreaHa: Number(areaHa.toFixed(2)),
        waterVolumeM3: volumeM3,
        waterLevelM: Number(stageHandM.toFixed(2)),
        meanSpeedMs: floodedCells > 0 ? Number((speedSum / floodedCells).toFixed(2)) : 0,
        stageHandM,
      };
      return this.currentStats;
    }

    buildSeries(params) {
      if (!this.grid) return [];
      this.maxDepth.fill(0);
      const steps = 48;
      const series = [];
      const totalMin = this.getTotalMinutes(params);
      for (let s = 0; s <= steps; s++) {
        const tn = s / steps;
        const st = this.computeStep(tn, params, false);
        series.push({
          tNorm: tn,
          timeMin: Math.round(tn * totalMin),
          maxDepthM: st.maxDepthM,
          floodedAreaHa: st.floodedAreaHa,
          rainRate: st.rainRate,
          meanSpeedMs: st.meanSpeedMs,
        });
      }
      this.timelineSeries = series;
      return series;
    }

    renderFrame(phaseSec, vizMode, layersState) {
      if (!this.grid) return;
      const g = this.grid;
      const N = g.grid_size;
      const data = this.imgData.data;

      const showFlood =
        layersState.floodExtent ||
        layersState.waterDepth ||
        layersState.flowVelocity ||
        layersState.flowPaths;
      const elevSpan = Math.max(1.0, g.elev_max_m - g.elev_min_m);

      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const i = y * N + x;
          const p = i * 4;

          let r = 0,
            gr = 0,
            b = 0,
            a = 0;

          if (layersState.terrainElevation) {
            const en = clamp((g.elev[i] - g.elev_min_m) / elevSpan, 0, 1);
            r = Math.round(lerp(18, 220, en));
            gr = Math.round(lerp(95, 185, en));
            b = Math.round(lerp(110, 75, en));
            a = 110;
          } else if (layersState.terrainSlope) {
            const sn = clamp(g.slope[i] / 18.0, 0, 1);
            r = Math.round(lerp(20, 255, sn));
            gr = Math.round(lerp(170, 68, sn));
            b = Math.round(lerp(130, 82, sn));
            a = 115;
          } else if (layersState.lowElevationZones && g.hand[i] < 1.8) {
            const ln = 1.0 - g.hand[i] / 1.8;
            r = 255;
            gr = 158;
            b = 44;
            a = Math.round(50 + ln * 90);
          }

          const d = vizMode === "max_depth" ? this.maxDepth[i] : this.currentDepth[i];
          if (showFlood && d > 0.05) {
            const dn = clamp(d / 3.0, 0, 1);
            const wave =
              Math.sin(x * 0.42 + phaseSec * 2.8 + g.vx[i] * 2.5) *
              Math.cos(y * 0.38 - phaseSec * 2.2 + g.vy[i] * 2.5);
            const shimmer = clamp(wave * 0.5 + 0.5, 0, 1);

            if (vizMode === "flow_speed" || (layersState.flowVelocity && !layersState.waterDepth)) {
              const sp = clamp(this.currentSpeed[i] / 2.2, 0, 1);
              r = Math.round(lerp(16, 255, sp));
              gr = Math.round(lerp(195, 95, sp));
              b = Math.round(lerp(255, 65, sp));
              a = Math.round(145 + sp * 85);
            } else if (vizMode === "flood_extent") {
              r = 45;
              gr = Math.round(170 + shimmer * 35);
              b = 255;
              a = Math.round(125 + dn * 65);
            } else {
              // Reference-matched cobalt & electric-blue water with bright cyan caustics
              r = Math.round(lerp(42, 10, dn) + shimmer * 26);
              gr = Math.round(lerp(158, 72, dn) + shimmer * 34);
              b = Math.round(lerp(255, 228, dn) + shimmer * 12);
              a = Math.round(145 + dn * 88);
            }
          }

          if (layersState.rainfallIntensity && this.currentStats.rainRate > 3) {
            const rn = clamp(this.currentStats.rainRate / 160, 0, 1);
            const band = 0.5 + 0.5 * Math.sin(x * 0.14 - phaseSec * 1.4 + y * 0.11);
            const ra = Math.round(rn * band * 52);
            r = Math.min(255, Math.round(lerp(r, 75, ra / 255)));
            gr = Math.min(255, Math.round(lerp(gr, 185, ra / 255)));
            b = Math.min(255, Math.round(lerp(b, 255, ra / 255)));
            a = Math.max(a, ra);
          }

          data[p] = r;
          data[p + 1] = gr;
          data[p + 2] = b;
          data[p + 3] = a;
        }
      }

      this.offCtx.putImageData(this.imgData, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.imageSmoothingQuality = "high";
      this.ctx.drawImage(this.offscreen, 0, 0, this.canvas.width, this.canvas.height);
      return this.canvas.toDataURL("image/png");
    }

    sampleAtLatLon(lat, lon) {
      if (!this.grid) return null;
      const g = this.grid;
      const [w, s, e, n] = g.bounds;
      if (lon < w || lon > e || lat < s || lat > n) return null;
      const fx = ((lon - w) / (e - w)) * (g.grid_size - 1);
      const fy = ((n - lat) / (n - s)) * (g.grid_size - 1);
      const ix = clamp(Math.round(fx), 0, g.grid_size - 1);
      const iy = clamp(Math.round(fy), 0, g.grid_size - 1);
      const idx = iy * g.grid_size + ix;
      return {
        idx,
        elevM: g.elev[idx],
        handM: g.hand[idx],
        slopePct: g.slope[idx],
        drainDistM: g.drain_dist[idx],
        arrivalNorm: g.arrival[idx],
        currentDepthM: this.currentDepth[idx],
        maxDepthM: this.maxDepth[idx],
        velocityMs: this.currentSpeed[idx],
        isWaterbody: g.water[idx] === 1,
      };
    }
  }

  /* ------------------------------------------------------------------------
     3. FloodParticleSystem — Vector GeoJSON flowing streaks (impossible to turn black)
     ------------------------------------------------------------------------ */
  class FloodParticleSystem {
    constructor(count = 260) {
      this.count = count;
      this.particles = [];
      for (let i = 0; i < count; i++) {
        this.particles.push({
          x: Math.random(),
          y: Math.random(),
          px: 0,
          py: 0,
          life: Math.random(),
        });
      }
      this.emptyFC = { type: "FeatureCollection", features: [] };
    }

    clear() {
      this.particles.forEach((pt) => {
        pt.life = 0;
      });
    }

    updateGeoJSON(renderer, enabled, dtSec, flowSpeedScale = 1.0) {
      if (!enabled || !renderer.grid) return this.emptyFC;

      const g = renderer.grid;
      const N = g.grid_size;
      const [w, s, e, n] = g.bounds;
      const depthArr = renderer.currentDepth;
      const spdArr = renderer.currentSpeed;
      const features = [];

      for (let i = 0; i < this.count; i++) {
        const pt = this.particles[i];
        const gx = clamp(Math.floor(pt.x * (N - 1)), 0, N - 1);
        const gy = clamp(Math.floor(pt.y * (N - 1)), 0, N - 1);
        const idx = gy * N + gx;
        const d = depthArr[idx];

        if (d < 0.06 || pt.life <= 0) {
          pt.x = Math.random();
          pt.y = Math.random();
          pt.px = pt.x;
          pt.py = pt.y;
          pt.life = 0.35 + Math.random() * 0.85;
          continue;
        }

        const vx = g.vx[idx];
        const vy = g.vy[idx];
        const spd = (spdArr[idx] || 0.45) * flowSpeedScale;
        const step = (0.018 + spd * 0.026) * dtSec;

        pt.px = pt.x;
        pt.py = pt.y;
        pt.x += vx * step;
        pt.y += vy * step;
        pt.life -= dtSec * 0.52;

        if (pt.x < 0 || pt.x > 1 || pt.y < 0 || pt.y > 1) {
          pt.life = 0;
          continue;
        }

        // Extend tail slightly behind particle for a crisp streak
        const tx = clamp(pt.x - vx * (0.008 + spd * 0.009), 0, 1);
        const ty = clamp(pt.y - vy * (0.008 + spd * 0.009), 0, 1);
        const lon0 = w + tx * (e - w);
        const lat0 = n - ty * (n - s);
        const lon1 = w + pt.x * (e - w);
        const lat1 = n - pt.y * (n - s);

        const alpha = Number(clamp(Math.sin(pt.life * Math.PI) * 0.92, 0.22, 0.95).toFixed(2));
        features.push({
          type: "Feature",
          properties: {
            alpha,
            color: spd > 0.85 ? "#f0fcff" : "#80dbff",
          },
          geometry: {
            type: "LineString",
            coordinates: [
              [lon0, lat0],
              [lon1, lat1],
            ],
          },
        });
      }

      return { type: "FeatureCollection", features };
    }
  }

  /* ------------------------------------------------------------------------
     4. FloodCameraController — Smooth camera presets & non-intrusive auto-track
     ------------------------------------------------------------------------ */
  class FloodCameraController {
    constructor(map) {
      this.map = map;
      this.autoTrack = false;

      if (this.map) {
        const stopAuto = () => {
          if (this.autoTrack) {
            this.autoTrack = false;
            const btn = document.querySelector('.sim-cam-btn[data-preset="auto"]');
            if (btn) btn.classList.remove("active");
          }
        };
        this.map.on("dragstart", stopAuto);
        this.map.on("wheel", stopAuto);
        this.map.on("rotatestart", stopAuto);
      }
    }

    applyPreset(preset, grid) {
      if (!this.map || !grid) return;
      const [lon, lat] = grid.center;
      this.autoTrack = preset === "auto";

      if (preset === "city") {
        this.map.flyTo({ center: [lon, lat], zoom: 14.3, pitch: 52, bearing: -24, duration: 1100 });
      } else if (preset === "terrain") {
        this.map.flyTo({ center: [lon, lat], zoom: 13.7, pitch: 64, bearing: 36, duration: 1100 });
      } else if (preset === "closeup") {
        const target = this._findDeepestPocket(grid) || [lon, lat];
        this.map.flyTo({ center: target, zoom: 16.3, pitch: 58, bearing: -14, duration: 1100 });
      } else if (preset === "street") {
        const target = this._findDeepestPocket(grid) || [lon, lat];
        this.map.flyTo({ center: target, zoom: 17.4, pitch: 72, bearing: 20, duration: 1100 });
      } else if (preset === "auto") {
        this.map.flyTo({ center: [lon, lat], zoom: 15.1, pitch: 58, bearing: -18, duration: 900 });
      }
    }

    _findDeepestPocket(grid) {
      const N = grid.grid_size;
      let bestIdx = -1;
      let bestScore = -1;
      for (let i = 0; i < N * N; i++) {
        const score = 1.0 - grid.arrival[i] + grid.depression[i] * 0.5;
        if (grid.water[i] === 0 && score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) return null;
      const iy = Math.floor(bestIdx / N);
      const ix = bestIdx % N;
      const [w, s, e, n] = grid.bounds;
      return [w + (ix / (N - 1)) * (e - w), n - (iy / (N - 1)) * (n - s)];
    }

    tickAutoTrack(dtSec) {
      if (!this.autoTrack || !this.map) return;
      const b = this.map.getBearing();
      this.map.setBearing((b + dtSec * 4.5) % 360);
    }
  }

  /* ------------------------------------------------------------------------
     5. FloodAnalytics — Reference-style Hyetograph + 4 Synchronized Charts
     ------------------------------------------------------------------------ */
  class FloodAnalytics {
    constructor() {
      this.charts = {};
    }

    drawTimelineHyetograph(canvas, series, tNorm) {
      if (!canvas || !series || !series.length) return;
      const rect = canvas.getBoundingClientRect();
      const W = Math.max(240, Math.floor(rect.width || 420));
      const H = Math.max(64, Math.floor(rect.height || 76));
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, W, H);

      const maxRain = Math.max(30, ...series.map((d) => d.rainRate));
      const maxArea = Math.max(1, ...series.map((d) => d.floodedAreaHa));

      // Subtle baseline
      ctx.strokeStyle = "rgba(255,255,255,0.09)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, H - 4);
      ctx.lineTo(W, H - 4);
      ctx.stroke();

      // Top hanging blue rainfall bars (reference hyetograph style)
      const barW = Math.max(3, (W / series.length) - 2);
      series.forEach((d, idx) => {
        const x = (idx / (series.length - 1)) * (W - barW);
        const bh = (d.rainRate / maxRain) * (H * 0.38);
        if (bh > 1) {
          ctx.fillStyle = "rgba(62, 166, 255, 0.78)";
          ctx.fillRect(x, 2, barW, bh);
        }
      });

      // Bottom smooth blue flooded-area curve
      ctx.beginPath();
      series.forEach((d, idx) => {
        const x = (idx / (series.length - 1)) * W;
        const y = H - 4 - (d.floodedAreaHa / maxArea) * (H * 0.56);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = "#3aa8ff";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.lineTo(W, H - 4);
      ctx.lineTo(0, H - 4);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, H * 0.35, 0, H);
      grad.addColorStop(0, "rgba(37, 137, 255, 0.28)");
      grad.addColorStop(1, "rgba(37, 137, 255, 0.02)");
      ctx.fillStyle = grad;
      ctx.fill();

      // Vertical white needle + dot
      const nx = clamp(tNorm, 0, 1) * W;
      ctx.strokeStyle = "rgba(255,255,255,0.9)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(nx, 0);
      ctx.lineTo(nx, H);
      ctx.stroke();

      const activeIdx = clamp(Math.round(tNorm * (series.length - 1)), 0, series.length - 1);
      const ny = H - 4 - (series[activeIdx].floodedAreaHa / maxArea) * (H * 0.56);
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(nx, ny, 3.8, 0, Math.PI * 2);
      ctx.fill();
    }

    initOrUpdate(series, activeIdx = 0) {
      if (typeof global.Chart === "undefined" || !series || !series.length) return;
      const labels = series.map(
        (d) => `${Math.floor(d.timeMin / 60)}:${String(d.timeMin % 60).padStart(2, "0")}`
      );
      const configs = [
        { id: "sim-chart-area", key: "floodedAreaHa", label: "Flooded Area (ha)", color: "#2b8cff" },
        { id: "sim-chart-rain", key: "rainRate", label: "Rainfall (mm/hr)", color: "#19c3a5" },
        { id: "sim-chart-depth", key: "maxDepthM", label: "Water Depth (m)", color: "#38bdf8" },
        { id: "sim-chart-speed", key: "meanSpeedMs", label: "Velocity (m/s)", color: "#f7b955" },
      ];

      configs.forEach((cfg) => {
        const el = document.getElementById(cfg.id);
        if (!el) return;
        const vals = series.map((d) => d[cfg.key]);
        const pointRadii = series.map((_, idx) => (idx === activeIdx ? 4 : 0));

        if (this.charts[cfg.id]) {
          const ch = this.charts[cfg.id];
          ch.data.labels = labels;
          ch.data.datasets[0].data = vals;
          ch.data.datasets[0].pointRadius = pointRadii;
          ch.update("none");
          return;
        }

        this.charts[cfg.id] = new global.Chart(el.getContext("2d"), {
          type: "line",
          data: {
            labels,
            datasets: [
              {
                label: cfg.label,
                data: vals,
                borderColor: cfg.color,
                backgroundColor: cfg.color + "28",
                borderWidth: 2,
                fill: true,
                tension: 0.36,
                pointRadius: pointRadii,
                pointBackgroundColor: "#ffffff",
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            plugins: { legend: { display: false } },
            scales: {
              x: {
                ticks: { color: "#7f93a8", font: { size: 8.5 }, maxTicksLimit: 4 },
                grid: { color: "rgba(255,255,255,0.04)" },
              },
              y: {
                beginAtZero: true,
                ticks: { color: "#7f93a8", font: { size: 8.5 }, maxTicksLimit: 3 },
                grid: { color: "rgba(255,255,255,0.05)" },
              },
            },
          },
        });
      });
    }

    highlightTime(tNorm, series) {
      if (!series || !series.length) return;
      const idx = clamp(Math.round(tNorm * (series.length - 1)), 0, series.length - 1);
      Object.values(this.charts).forEach((ch) => {
        ch.data.datasets[0].pointRadius = series.map((_, i) => (i === idx ? 4 : 0));
        ch.update("none");
      });
    }
  }

  /* ------------------------------------------------------------------------
     6. FloodInspector — Map pin + floating inspection card with segmented bar
     ------------------------------------------------------------------------ */
  class FloodInspector {
    constructor(renderer, map) {
      this.renderer = renderer;
      this.map = map;
      this.selected = null;
      this.marker = null;
      this.el = document.getElementById("flood-sim-inspector");
      document.getElementById("btn-sim-inspector-close")?.addEventListener("click", () => this.hide());
    }

    inspect(lat, lon, label = "Selected Location", totalMin = 360) {
      const sample = this.renderer.sampleAtLatLon(lat, lon);
      if (!sample) return false;
      this.selected = { lat, lon, label };

      if (this.map && typeof global.maplibregl !== "undefined") {
        if (!this.marker) {
          const dot = document.createElement("div");
          dot.className = "sim-probe-pin";
          this.marker = new global.maplibregl.Marker({ element: dot }).setLngLat([lon, lat]).addTo(this.map);
        } else {
          this.marker.setLngLat([lon, lat]);
        }
      }

      this.update(totalMin);
      if (this.el) this.el.hidden = false;
      return true;
    }

    update(totalMin = 360) {
      if (!this.selected || !this.el) return;
      const sample = this.renderer.sampleAtLatLon(this.selected.lat, this.selected.lon);
      if (!sample) return;

      const arrivalMin = Math.round(sample.arrivalNorm * totalMin * 0.55);
      const durationMin =
        sample.maxDepthM > 0.05
          ? Math.max(25, Math.round((1.0 - sample.arrivalNorm * 0.65) * totalMin * 0.75))
          : 0;
      const intensity =
        sample.currentDepthM >= 1.5
          ? "Severe"
          : sample.currentDepthM >= 0.6
            ? "High"
            : sample.currentDepthM >= 0.15
              ? "Moderate"
              : sample.currentDepthM > 0.05
                ? "Shallow"
                : "Dry";

      const setTxt = (id, v) => {
        const node = document.getElementById(id);
        if (node) node.textContent = v;
      };
      setTxt("sim-insp-location", this.selected.label);
      setTxt("sim-insp-coords", `${this.selected.lat.toFixed(5)}, ${this.selected.lon.toFixed(5)}`);
      setTxt("sim-insp-elev", `${sample.elevM.toFixed(1)} m`);
      setTxt("sim-insp-depth", `${sample.currentDepthM.toFixed(2)} m`);
      setTxt("sim-insp-max-depth", `${sample.maxDepthM.toFixed(2)} m`);
      setTxt("sim-insp-vel", `${sample.velocityMs.toFixed(2)} m/s`);
      setTxt("sim-insp-arrival", durationMin > 0 ? `+${arrivalMin} min` : "Unflooded");
      setTxt("sim-insp-duration", durationMin > 0 ? `${durationMin} min` : "0 min");
      setTxt("sim-insp-intensity", intensity);

      const segs = document.querySelectorAll("#sim-insp-segments span");
      const activeCount = clamp(Math.round((sample.velocityMs / 2.2) * segs.length), 0, segs.length);
      segs.forEach((s, idx) => s.classList.toggle("on", idx < activeCount));
    }

    hide() {
      this.selected = null;
      if (this.el) this.el.hidden = true;
      if (this.marker) {
        this.marker.remove();
        this.marker = null;
      }
    }
  }

  /* ------------------------------------------------------------------------
     7. FloodSimulationManager — Main orchestrator hooked to PLANET UI
     ------------------------------------------------------------------------ */
  class FloodSimulationManager {
    constructor() {
      this.active = false;
      this.map = null;
      this.siteId = null;
      this.simCache = new Map();
      this.urbanCache = new Map();

      this.playing = false;
      this.tNorm = 0.28;
      this.speed = 1.0;
      this.flowSpeedScale = 1.0;
      this.scenario = "heavy";
      this.vizMode = "depth_time";
      this.params = { ...SIM_SCENARIOS.heavy };

      this.layersState = {
        floodExtent: true,
        waterDepth: true,
        flowDirection: true,
        flowVelocity: false,
        rainfallIntensity: false,
        drainageNetwork: true,
        terrainElevation: false,
        terrainSlope: false,
        lowElevationZones: false,
        buildingExposure: false,
        satellite: true,
        terrain: true,
        buildings: true,
        roads: true,
      };

      this.renderer = new FloodWaterRenderer();
      this.particles = new FloodParticleSystem(260);
      this.analytics = new FloodAnalytics();
      this.layerCtrl = null;
      this.cameraCtrl = null;
      this.inspector = null;
      this._rafId = null;
      this._lastTs = 0;
      this._lastWaterUpload = 0;
      this._lastParticleUpload = 0;
      this._forceWaterRefresh = true;
      this._phaseSec = 0;
      this._uiBound = false;
    }

    init(mapInstance, getActiveSiteIdFn) {
      this.map = mapInstance;
      this.getActiveSiteIdFn = getActiveSiteIdFn;
      this.layerCtrl = new FloodLayerController(this.map);
      this.cameraCtrl = new FloodCameraController(this.map);
      this.inspector = new FloodInspector(this.renderer, this.map);
      this._bindUI();
    }

    _bindUI() {
      if (this._uiBound) return;
      this._uiBound = true;

      document.getElementById("btn-flood-sim")?.addEventListener("click", () => this.toggle());
      document.getElementById("btn-sim-exit")?.addEventListener("click", () => this.exit());

      document.getElementById("btn-sim-play")?.addEventListener("click", () => this.setPlaying(!this.playing));
      document.getElementById("btn-sim-restart")?.addEventListener("click", () => {
        this.tNorm = 0;
        this.setPlaying(true);
      });

      // Interactive Hyetograph scrub canvas
      const hyCanvas = document.getElementById("sim-tl-hyetograph");
      if (hyCanvas) {
        let dragging = false;
        const scrubTo = (ev) => {
          const rect = hyCanvas.getBoundingClientRect();
          this.tNorm = clamp((ev.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
          this._syncSimulationAtTime();
        };
        hyCanvas.addEventListener("mousedown", (e) => {
          dragging = true;
          scrubTo(e);
        });
        window.addEventListener("mousemove", (e) => {
          if (dragging) scrubTo(e);
        });
        window.addEventListener("mouseup", () => {
          dragging = false;
        });
      }

      document.getElementById("sim-speed-select")?.addEventListener("change", (e) => {
        this.speed = parseFloat(e.target.value) || 1.0;
      });

      document.getElementById("sim-flow-speed")?.addEventListener("input", (e) => {
        this.flowSpeedScale = parseFloat(e.target.value) || 1.0;
        const lbl = document.getElementById("sim-val-flowspeed");
        if (lbl) lbl.textContent = `${this.flowSpeedScale.toFixed(1)}x`;
      });

      document.querySelectorAll(".sim-viz-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.vizMode = btn.dataset.viz;
          document.querySelectorAll(".sim-viz-btn").forEach((b) => b.classList.toggle("active", b === btn));
          if (this.vizMode === "flow_paths") {
            this.layersState.flowDirection = true;
            const cb = document.getElementById("sim-layer-flowDirection");
            if (cb) cb.checked = true;
          }
          this._syncLayerToggles();
        });
      });

      document.querySelectorAll(".sim-scenario-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const sc = btn.dataset.scenario;
          this.scenario = sc;
          document.querySelectorAll(".sim-scenario-btn").forEach((b) => b.classList.toggle("active", b === btn));
          if (sc !== "custom" && SIM_SCENARIOS[sc]) {
            this.params = { ...SIM_SCENARIOS[sc] };
            this._syncParamSlidersToUI();
            this._rebuildSeries();
          }
        });
      });

      const paramMap = [
        ["sim-param-rain", "rain", "sim-val-rain", (v) => `${v} mm/hr`],
        ["sim-param-duration", "duration", "sim-val-duration", (v) => `${v} hr`],
        ["sim-param-surge", "surge", "sim-val-surge", (v) => `+${Number(v).toFixed(1)} m`],
        ["sim-param-terrain", "terrainOffset", "sim-val-terrain", (v) => `${Number(v).toFixed(1)} m`],
        ["sim-param-drainage", "drainage", "sim-val-drainage", (v) => `${v}%`],
      ];
      paramMap.forEach(([elId, key, valId, fmt]) => {
        const el = document.getElementById(elId);
        if (!el) return;
        el.addEventListener("input", () => {
          this.params[key] = parseFloat(el.value);
          const lbl = document.getElementById(valId);
          if (lbl) lbl.textContent = fmt(this.params[key]);
          this.scenario = "custom";
          document.querySelectorAll(".sim-scenario-btn").forEach((b) =>
            b.classList.toggle("active", b.dataset.scenario === "custom")
          );
          this._rebuildSeries();
        });
      });

      document.querySelectorAll("[data-sim-layer]").forEach((cb) => {
        cb.addEventListener("change", () => {
          this.layersState[cb.dataset.simLayer] = cb.checked;
          this._syncLayerToggles();
        });
      });

      document.querySelectorAll(".sim-cam-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          document.querySelectorAll(".sim-cam-btn").forEach((b) => b.classList.toggle("active", b === btn));
          this.cameraCtrl?.applyPreset(btn.dataset.preset, this.renderer.grid);
        });
      });

      document.getElementById("btn-sim-extra-graphs")?.addEventListener("click", () => {
        const extra = document.getElementById("sim-extra-charts");
        if (extra) {
          extra.hidden = !extra.hidden;
          this.analytics.initOrUpdate(this.renderer.timelineSeries);
        }
      });

      document.getElementById("btn-sim-export-png")?.addEventListener("click", () => this.exportPNG());
      document.getElementById("btn-sim-export-geojson")?.addEventListener("click", () => this.exportGeoJSON());
      document.getElementById("btn-sim-export-csv")?.addEventListener("click", () => this.exportCSV());
      document.getElementById("btn-sim-export-video")?.addEventListener("click", () => this.exportVideo());

      if (this.map) {
        this.map.on("click", (e) => {
          if (!this.active) return;
          const totalMin = this.renderer.getTotalMinutes(this.params);
          this.inspector?.inspect(
            e.lngLat.lat,
            e.lngLat.lng,
            `${this.renderer.grid?.site_name || "Site"} Probe`,
            totalMin
          );
        });
      }
    }

    async toggle() {
      if (this.active) this.exit();
      else await this.enter();
    }

    async enter(siteIdOverride = null) {
      if (!this.map) return;
      const siteId = siteIdOverride || (this.getActiveSiteIdFn ? this.getActiveSiteIdFn() : "site_1") || "site_1";
      this.siteId = siteId;
      this.active = true;

      document.body.classList.add("flood-sim-active");
      document.getElementById("btn-flood-sim")?.classList.add("active");
      const panel = document.getElementById("flood-sim-panel");
      const timeline = document.getElementById("flood-sim-timeline");
      if (panel) panel.hidden = false;
      if (timeline) timeline.hidden = false;

      this.layerCtrl.snapshotExistingVisibility([
        "base-raster-layer",
        "hillshade-3d",
        "water-fill",
        "water-line",
        "flood-fill",
        "overlay-raster-layer",
      ]);

      await this.loadSite(siteId);
      this.setPlaying(true);
      this._startLoop();
    }

    async onSiteChanged(siteId) {
      if (!this.active) return;
      this.siteId = siteId;
      this.inspector?.hide();
      await this.loadSite(siteId);
    }

    async loadSite(siteId) {
      try {
        if (!this.simCache.has(siteId)) {
          const res = await fetch(`/data/sim/${siteId}_sim.json`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          this.simCache.set(siteId, await res.json());
        }
        if (!this.urbanCache.has(siteId)) {
          const resU = await fetch(`/data/layers/${siteId}_urban.json`);
          if (resU.ok) this.urbanCache.set(siteId, await resU.json());
        }

        const simData = this.simCache.get(siteId);
        const urbanData = this.urbanCache.get(siteId);

        this.renderer.setGrid(simData, urbanData);
        this.particles.clear();

        if (urbanData) {
          this.layerCtrl.ensureUrbanLayers(urbanData);
        }
        this._syncParamSlidersToUI();
        this._rebuildSeries();
        const initialUrl = this.renderer.renderFrame(0, this.vizMode, this.layersState);
        this.layerCtrl.ensureCanvasLayers(initialUrl, this.particles.emptyFC, simData.bounds);
        this._syncLayerToggles();
        this._forceWaterRefresh = true;
        this.cameraCtrl?.applyPreset("city", simData);
      } catch (err) {
        console.error("Flood simulation load error:", err);
      }
    }

    exit() {
      this.active = false;
      this.setPlaying(false);
      if (this._rafId) {
        cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
      document.body.classList.remove("flood-sim-active");
      document.getElementById("btn-flood-sim")?.classList.remove("active");
      const panel = document.getElementById("flood-sim-panel");
      const timeline = document.getElementById("flood-sim-timeline");
      if (panel) panel.hidden = true;
      if (timeline) timeline.hidden = true;
      this.inspector?.hide();
      this.layerCtrl?.cleanup();
    }

    setPlaying(flag) {
      this.playing = flag;
      const playBtn = document.getElementById("btn-sim-play");
      if (playBtn) {
        playBtn.textContent = flag ? "⏸" : "▶";
        playBtn.classList.toggle("playing", flag);
      }
    }

    _syncParamSlidersToUI() {
      const setPair = (id, val, lblId, text) => {
        const el = document.getElementById(id);
        if (el) el.value = val;
        const l = document.getElementById(lblId);
        if (l) l.textContent = text;
      };
      setPair("sim-param-rain", this.params.rain, "sim-val-rain", `${this.params.rain} mm/hr`);
      setPair("sim-param-duration", this.params.duration, "sim-val-duration", `${this.params.duration} hr`);
      setPair("sim-param-surge", this.params.surge, "sim-val-surge", `+${this.params.surge.toFixed(1)} m`);
      setPair("sim-param-terrain", this.params.terrainOffset, "sim-val-terrain", `${this.params.terrainOffset.toFixed(1)} m`);
      setPair("sim-param-drainage", this.params.drainage, "sim-val-drainage", `${this.params.drainage}%`);
    }

    _rebuildSeries() {
      const series = this.renderer.buildSeries(this.params);
      this._syncSimulationAtTime();
      this.analytics.initOrUpdate(series);
    }

    _syncSimulationAtTime() {
      const stats = this.renderer.computeStep(this.tNorm, this.params, false);
      const totalMin = stats.totalMin;
      const fmtTime = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
      const setTxt = (id, v) => {
        const n = document.getElementById(id);
        if (n) n.textContent = v;
      };
      setTxt("sim-time-current", fmtTime(stats.timeMin));
      setTxt("sim-time-total", `Total ${fmtTime(totalMin)}`);
      setTxt("sim-stat-area", `${stats.floodedAreaHa.toFixed(1)} ha`);
      setTxt("sim-stat-depth", `${stats.maxDepthM.toFixed(2)} m`);
      setTxt("sim-stat-vol", `${stats.waterVolumeM3.toLocaleString()} m³`);

      this.analytics.drawTimelineHyetograph(
        document.getElementById("sim-tl-hyetograph"),
        this.renderer.timelineSeries,
        this.tNorm
      );
      this.layerCtrl?.updateBuildingExposure(this.layersState.buildingExposure, stats.stageHandM);
      this.inspector?.update(totalMin);
      this.analytics.highlightTime(this.tNorm, this.renderer.timelineSeries);
      this._forceWaterRefresh = true;
    }

    _syncLayerToggles() {
      if (!this.layerCtrl) return;
      this.layerCtrl.setLayerVisible("base-raster-layer", this.layersState.satellite);
      this.layerCtrl.setLayerVisible("hillshade-3d", this.layersState.terrain);
      this.layerCtrl.setLayerVisible("sim-buildings-3d", this.layersState.buildings);
      this.layerCtrl.setLayerVisible("sim-roads-line", this.layersState.roads);
      this.layerCtrl.setLayerVisible("water-fill", this.layersState.drainageNetwork);
      this.layerCtrl.setLayerVisible("water-line", this.layersState.drainageNetwork);
      this.layerCtrl.setLayerVisible("sim-particle-layer", this.layersState.flowDirection);
      this.layerCtrl.updateBuildingExposure(
        this.layersState.buildingExposure,
        this.renderer.currentStats.stageHandM
      );
      this._forceWaterRefresh = true;
    }

    _startLoop() {
      if (this._rafId) cancelAnimationFrame(this._rafId);
      this._lastTs = performance.now();
      this._lastWaterUpload = 0;
      this._lastParticleUpload = 0;
      const tick = (now) => {
        if (!this.active) return;
        const dtSec = Math.min(0.08, (now - this._lastTs) / 1000);
        this._lastTs = now;
        this._phaseSec += dtSec;

        if (this.playing) {
          this.tNorm += dtSec * 0.045 * this.speed;
          if (this.tNorm > 1.0) this.tNorm = 0.0;
          this._syncSimulationAtTime();
        }

        if (this._forceWaterRefresh || now - this._lastWaterUpload >= 85) {
          this._forceWaterRefresh = false;
          this._lastWaterUpload = now;
          const dataUrl = this.renderer.renderFrame(this._phaseSec, this.vizMode, this.layersState);
          if (dataUrl && this.renderer.grid) {
            this.layerCtrl?.updateWaterImage(dataUrl, this.renderer.grid.bounds);
          }
        }

        if (now - this._lastParticleUpload >= 42) {
          this._lastParticleUpload = now;
          const fc = this.particles.updateGeoJSON(
            this.renderer,
            this.layersState.flowDirection,
            0.045,
            this.flowSpeedScale
          );
          this.layerCtrl?.updateParticlesGeoJSON(fc);
        }

        this.cameraCtrl?.tickAutoTrack(dtSec);
        this._rafId = requestAnimationFrame(tick);
      };
      this._rafId = requestAnimationFrame(tick);
    }

    /* ---------------- Exports ---------------- */
    exportPNG() {
      if (!this.map) return;
      this.map.once("render", () => {
        const url = this.map.getCanvas().toDataURL("image/png");
        const a = document.createElement("a");
        a.href = url;
        a.download = `planet-flood-${this.siteId || "sim"}.png`;
        a.click();
      });
      this.map.triggerRepaint();
    }

    exportGeoJSON() {
      const g = this.renderer.grid;
      if (!g) return;
      const N = g.grid_size;
      const [w, s, e, n] = g.bounds;
      const dx = (e - w) / N;
      const dy = (n - s) / N;
      const features = [];
      for (let iy = 0; iy < N; iy += 2) {
        for (let ix = 0; ix < N; ix += 2) {
          const idx = iy * N + ix;
          const d = this.renderer.currentDepth[idx];
          if (d < 0.08) continue;
          const x0 = w + ix * dx;
          const x1 = x0 + dx * 2;
          const y1 = n - iy * dy;
          const y0 = y1 - dy * 2;
          features.push({
            type: "Feature",
            properties: {
              depth_m: Number(d.toFixed(2)),
              velocity_ms: Number(this.renderer.currentSpeed[idx].toFixed(2)),
              elev_m: g.elev[idx],
            },
            geometry: {
              type: "Polygon",
              coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]],
            },
          });
        }
      }
      const blob = new Blob([JSON.stringify({ type: "FeatureCollection", features })], {
        type: "application/geo+json",
      });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `planet-flood-extent-${this.siteId}.geojson`;
      a.click();
    }

    exportCSV() {
      const rows = ["time_min,rainfall_mm_hr,max_depth_m,flooded_area_ha,flow_velocity_ms"];
      this.renderer.timelineSeries.forEach((r) => {
        rows.push(`${r.timeMin},${r.rainRate},${r.maxDepthM},${r.floodedAreaHa},${r.meanSpeedMs}`);
      });
      const blob = new Blob([rows.join("\n")], { type: "text/csv" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `planet-flood-timeseries-${this.siteId}.csv`;
      a.click();
    }

    exportVideo() {
      if (!this.map || typeof MediaRecorder === "undefined") return;
      const btn = document.getElementById("btn-sim-export-video");
      const canvas = this.map.getCanvas();
      const stream = canvas.captureStream(30);
      const mime = MediaRecorder.isTypeSupported("video/mp4")
        ? "video/mp4"
        : MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
          ? "video/webm;codecs=vp9"
          : "video/webm";
      const rec = new MediaRecorder(stream, { mimeType: mime });
      const chunks = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      rec.onstop = () => {
        const ext = mime.includes("mp4") ? "mp4" : "webm";
        const blob = new Blob(chunks, { type: mime });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `planet-flood-sim-${this.siteId}.${ext}`;
        a.click();
        if (btn) btn.textContent = "Video";
      };

      this.tNorm = 0;
      this.setPlaying(true);
      if (btn) btn.textContent = "Rec 6s...";
      rec.start();
      setTimeout(() => {
        if (rec.state === "recording") rec.stop();
      }, 6000);
    }
  }

  global.PlanetFloodSim = new FloodSimulationManager();
})(window);
