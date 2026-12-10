/* ==========================================================================
   PLANET — Dynamic 3D Flood Simulation & Visualization Engine
   Modular 60 FPS extension layered cleanly onto the existing MapLibre GL map.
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

    ensureUrbanLayers(urbanGeo, bounds) {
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
              "line-color": "rgba(180, 225, 240, 0.55)",
              "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.8, 15, 2.0, 17, 3.6],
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
              "fill-extrusion-color": "#d6e4ec",
              "fill-extrusion-height": ["coalesce", ["get", "height"], 8],
              "fill-extrusion-base": 0,
              "fill-extrusion-opacity": 0.88,
            },
          },
          beforeId
        );
        this.addedLayers.add("sim-buildings-3d");
      }
    }

    ensureCanvasLayers(waterCanvas, particleCanvas, bounds) {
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

      if (!this.map.getSource("sim-water-canvas")) {
        this.map.addSource("sim-water-canvas", {
          type: "canvas",
          canvas: waterCanvas,
          coordinates: coords,
          animate: true,
        });
        this.addedSources.add("sim-water-canvas");
      } else {
        const src = this.map.getSource("sim-water-canvas");
        if (src && src.setCoordinates) src.setCoordinates(coords);
      }

      if (!this.map.getLayer("sim-water-layer")) {
        this.map.addLayer(
          {
            id: "sim-water-layer",
            type: "raster",
            source: "sim-water-canvas",
            paint: { "raster-opacity": 0.92, "raster-resampling": "linear" },
          },
          beforeId
        );
        this.addedLayers.add("sim-water-layer");
      }

      if (!this.map.getSource("sim-particle-canvas")) {
        this.map.addSource("sim-particle-canvas", {
          type: "canvas",
          canvas: particleCanvas,
          coordinates: coords,
          animate: true,
        });
        this.addedSources.add("sim-particle-canvas");
      } else {
        const src = this.map.getSource("sim-particle-canvas");
        if (src && src.setCoordinates) src.setCoordinates(coords);
      }

      if (!this.map.getLayer("sim-particle-layer")) {
        this.map.addLayer(
          {
            id: "sim-particle-layer",
            type: "raster",
            source: "sim-particle-canvas",
            paint: { "raster-opacity": 0.95, "raster-resampling": "linear" },
          },
          beforeId
        );
        this.addedLayers.add("sim-particle-layer");
      }
    }

    setLayerVisible(layerId, visible) {
      if (!this.map || !this.map.getLayer(layerId)) return;
      this.map.setLayoutProperty(layerId, "visibility", visible ? "visible" : "none");
    }

    updateBuildingExposure(exposureEnabled, currentWaterStageM) {
      if (!this.map || !this.map.getLayer("sim-buildings-3d")) return;
      if (!exposureEnabled) {
        this.map.setPaintProperty("sim-buildings-3d", "fill-extrusion-color", "#d8e6ef");
        return;
      }
      this.map.setPaintProperty("sim-buildings-3d", "fill-extrusion-color", [
        "case",
        ["<=", ["coalesce", ["get", "hand_m"], 99], currentWaterStageM - 0.45],
        "#ff4d6d",
        ["<=", ["coalesce", ["get", "hand_m"], 99], currentWaterStageM + 0.15],
        "#ffb703",
        "#d8e6ef",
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
     2. FloodWaterRenderer — Hydrological physics + 60 FPS animated water canvas
     ------------------------------------------------------------------------ */
  class FloodWaterRenderer {
    constructor() {
      this.grid = null;
      this.canvas = document.createElement("canvas");
      this.canvas.width = 512;
      this.canvas.height = 512;
      this.ctx = this.canvas.getContext("2d");

      this.offscreen = document.createElement("canvas");
      this.offscreen.width = 128;
      this.offscreen.height = 128;
      this.offCtx = this.offscreen.getContext("2d");
      this.imgData = this.offCtx.createImageData(128, 128);

      this.currentDepth = new Float32Array(128 * 128);
      this.maxDepth = new Float32Array(128 * 128);
      this.currentSpeed = new Float32Array(128 * 128);
      this.timelineSeries = [];
      this.currentStats = {
        timeMin: 0,
        totalMin: 360,
        rainRate: 0,
        maxDepthM: 0,
        floodedAreaHa: 0,
        waterLevelM: 0,
        meanSpeedMs: 0,
        stageHandM: 0,
      };
    }

    setGrid(simData) {
      this.grid = simData;
      const n = simData.grid_size || 128;
      this.offscreen.width = n;
      this.offscreen.height = n;
      this.imgData = this.offCtx.createImageData(n, n);
      this.currentDepth = new Float32Array(n * n);
      this.maxDepth = new Float32Array(n * n);
      this.currentSpeed = new Float32Array(n * n);
    }

    getTotalMinutes(params) {
      return Math.round(params.duration * 60 + 120);
    }

    _hyetograph(tNorm, params) {
      // Smooth storm rainfall curve peaking at 42% of storm duration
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
      const drainFactor = 1.0 - (params.drainage / 100) * 0.45;
      const surgeHead =
        Math.max(0.15, (params.rain / 42.0) * drainFactor + params.surge - params.terrainOffset * 0.3);
      const stageHandM = runoff * surgeHead;

      let maxD = 0;
      let floodedCells = 0;
      let speedSum = 0;

      for (let i = 0; i < len; i++) {
        const arr = g.arrival[i];
        const wave = clamp((runoff * 1.15 - arr * 0.82) / 0.26, 0, 1);
        let d = 0;
        if (g.water[i] === 1) {
          d = 0.45 + runoff * surgeHead * 0.75;
        } else if (wave > 0) {
          const raw =
            wave * (surgeHead * (1.06 - arr * 0.84) + g.depression[i] * 0.36) -
            g.hand[i] * 0.44;
          d = raw > 0.03 ? raw : 0;
        }

        if (updateMaxOnly) {
          if (d > this.maxDepth[i]) this.maxDepth[i] = d;
          continue;
        }

        this.currentDepth[i] = d;
        if (d > this.maxDepth[i]) this.maxDepth[i] = d;

        if (d > 0.04) {
          floodedCells++;
          if (d > maxD) maxD = d;
          const spd =
            0.38 *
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
      const areaHa = (floodedCells * (g.cell_area_m2 || 400)) / 10000.0;
      this.currentStats = {
        timeMin: Math.round(tNorm * totalMin),
        totalMin,
        rainRate: Number(rainRate.toFixed(1)),
        maxDepthM: Number(maxD.toFixed(2)),
        floodedAreaHa: Number(areaHa.toFixed(2)),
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

    renderFrame(phaseSec, vizMode, layersState, params) {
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

          // Optional terrain / slope / low-elevation underlays
          if (layersState.terrainElevation) {
            const en = clamp((g.elev[i] - g.elev_min_m) / elevSpan, 0, 1);
            r = Math.round(lerp(18, 220, en));
            gr = Math.round(lerp(95, 185, en));
            b = Math.round(lerp(110, 75, en));
            a = 115;
          } else if (layersState.terrainSlope) {
            const sn = clamp(g.slope[i] / 18.0, 0, 1);
            r = Math.round(lerp(20, 255, sn));
            gr = Math.round(lerp(170, 68, sn));
            b = Math.round(lerp(130, 82, sn));
            a = 125;
          } else if (layersState.lowElevationZones && g.hand[i] < 1.8) {
            const ln = 1.0 - g.hand[i] / 1.8;
            r = 255;
            gr = 158;
            b = 44;
            a = Math.round(55 + ln * 95);
          }

          // Animated water surface
          const d = vizMode === "max_depth" ? this.maxDepth[i] : this.currentDepth[i];
          if (showFlood && d > 0.04) {
            const dn = clamp(d / 3.2, 0, 1);
            const wave =
              Math.sin(x * 0.34 + phaseSec * 2.4 + g.vx[i] * 2.0) *
              Math.cos(y * 0.31 - phaseSec * 1.9 + g.vy[i] * 2.0);
            const shimmer = clamp(wave * 0.5 + 0.5, 0, 1);

            if (vizMode === "flow_speed" || (layersState.flowVelocity && !layersState.waterDepth)) {
              const sp = clamp(this.currentSpeed[i] / 2.4, 0, 1);
              r = Math.round(lerp(0, 255, sp));
              gr = Math.round(lerp(225, 110, sp));
              b = Math.round(lerp(255, 65, sp));
              a = Math.round(135 + sp * 90);
            } else if (vizMode === "flood_extent") {
              r = 0;
              gr = Math.round(195 + shimmer * 35);
              b = 255;
              a = Math.round(115 + dn * 65);
            } else {
              // Rich electric-blue to deep-blue water with wave caustics
              r = Math.round(lerp(18, 0, dn) + shimmer * 22);
              gr = Math.round(lerp(195, 72, dn) + shimmer * 28);
              b = Math.round(lerp(255, 185, dn) + shimmer * 15);
              a = Math.round(132 + dn * 96);
            }
          }

          // Optional rainfall intensity radar wash
          if (layersState.rainfallIntensity && this.currentStats.rainRate > 2) {
            const rn = clamp(this.currentStats.rainRate / 160, 0, 1);
            const band = 0.5 + 0.5 * Math.sin(x * 0.14 - phaseSec * 1.4 + y * 0.11);
            const ra = Math.round(rn * band * 70);
            r = Math.min(255, Math.round(lerp(r, 85, ra / 255)));
            gr = Math.min(255, Math.round(lerp(gr, 210, ra / 255)));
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
     3. FloodParticleSystem — 60 FPS white & light-blue flow particles
     ------------------------------------------------------------------------ */
  class FloodParticleSystem {
    constructor(count = 650) {
      this.count = count;
      this.canvas = document.createElement("canvas");
      this.canvas.width = 512;
      this.canvas.height = 512;
      this.ctx = this.canvas.getContext("2d");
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
    }

    clear() {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }

    updateAndDraw(renderer, enabled, dtSec) {
      const ctx = this.ctx;
      const W = this.canvas.width;
      const H = this.canvas.height;

      if (!enabled || !renderer.grid) {
        this.clear();
        return;
      }

      // Fade previous trails smoothly
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = "rgba(0, 0, 0, 0.16)";
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = "source-over";

      const g = renderer.grid;
      const N = g.grid_size;
      const depthArr = renderer.currentDepth;
      const spdArr = renderer.currentSpeed;

      ctx.lineCap = "round";

      for (let i = 0; i < this.count; i++) {
        const pt = this.particles[i];
        const gx = clamp(Math.floor(pt.x * (N - 1)), 0, N - 1);
        const gy = clamp(Math.floor(pt.y * (N - 1)), 0, N - 1);
        const idx = gy * N + gx;
        const d = depthArr[idx];

        if (d < 0.06 || pt.life <= 0) {
          // Respawn into a flooded or drainage cell
          pt.x = Math.random();
          pt.y = Math.random();
          pt.px = pt.x;
          pt.py = pt.y;
          pt.life = 0.4 + Math.random() * 0.8;
          continue;
        }

        pt.px = pt.x;
        pt.py = pt.y;

        const vx = g.vx[idx];
        const vy = g.vy[idx];
        const spd = spdArr[idx] || 0.4;
        const step = (0.018 + spd * 0.022) * dtSec;

        pt.x += vx * step + (Math.random() - 0.5) * 0.0012;
        pt.y += vy * step + (Math.random() - 0.5) * 0.0012;
        pt.life -= dtSec * 0.45;

        if (pt.x < 0 || pt.x > 1 || pt.y < 0 || pt.y > 1) {
          pt.life = 0;
          continue;
        }

        const alpha = clamp(Math.sin(pt.life * Math.PI) * 0.92, 0.15, 0.95);
        ctx.strokeStyle =
          spd > 1.0 ? `rgba(235, 252, 255, ${alpha})` : `rgba(128, 224, 255, ${alpha})`;
        ctx.lineWidth = spd > 1.0 ? 2.1 : 1.5;
        ctx.beginPath();
        ctx.moveTo(pt.px * W, pt.py * H);
        ctx.lineTo(pt.x * W, pt.y * H);
        ctx.stroke();
      }
    }
  }

  /* ------------------------------------------------------------------------
     4. FloodCameraController — Smooth camera presets & non-intrusive auto-track
     ------------------------------------------------------------------------ */
  class FloodCameraController {
    constructor(map) {
      this.map = map;
      this.autoTrack = false;
      this._userInteracting = false;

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
        const score = (1.0 - grid.arrival[i]) + grid.depression[i] * 0.5;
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
     5. FloodAnalytics — 4 Synchronized Chart.js time-series graphs
     ------------------------------------------------------------------------ */
  class FloodAnalytics {
    constructor() {
      this.charts = {};
    }

    initOrUpdate(series, activeIdx = 0) {
      if (typeof global.Chart === "undefined" || !series || !series.length) return;
      const labels = series.map((d) => `${Math.floor(d.timeMin / 60)}h${String(d.timeMin % 60).padStart(2, "0")}`);
      const configs = [
        { id: "sim-chart-depth", key: "maxDepthM", label: "Max Depth (m)", color: "#00c4ff" },
        { id: "sim-chart-area", key: "floodedAreaHa", label: "Flooded Area (ha)", color: "#00e5c8" },
        { id: "sim-chart-rain", key: "rainRate", label: "Rainfall (mm/hr)", color: "#7cc6ff" },
        { id: "sim-chart-speed", key: "meanSpeedMs", label: "Velocity (m/s)", color: "#ffb703" },
      ];

      configs.forEach((cfg) => {
        const el = document.getElementById(cfg.id);
        if (!el) return;
        const vals = series.map((d) => d[cfg.key]);
        const pointRadii = series.map((_, idx) => (idx === activeIdx ? 4.5 : 0));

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
                backgroundColor: cfg.color + "26",
                borderWidth: 2,
                fill: true,
                tension: 0.35,
                pointRadius: pointRadii,
                pointBackgroundColor: "#ffffff",
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            plugins: {
              legend: { display: false },
              tooltip: { mode: "index", intersect: false },
            },
            scales: {
              x: {
                ticks: { color: "#8ba6aa", font: { size: 9 }, maxTicksLimit: 5 },
                grid: { color: "rgba(255,255,255,0.05)" },
              },
              y: {
                beginAtZero: true,
                ticks: { color: "#8ba6aa", font: { size: 9 }, maxTicksLimit: 4 },
                grid: { color: "rgba(255,255,255,0.06)" },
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
        ch.data.datasets[0].pointRadius = series.map((_, i) => (i === idx ? 4.5 : 0));
        ch.update("none");
      });
    }
  }

  /* ------------------------------------------------------------------------
     6. FloodInspector — Interactive click probe synchronized with timeline
     ------------------------------------------------------------------------ */
  class FloodInspector {
    constructor(renderer) {
      this.renderer = renderer;
      this.selected = null; // { lat, lon, label }
      this.el = document.getElementById("flood-sim-inspector");
      const closeBtn = document.getElementById("btn-sim-inspector-close");
      if (closeBtn) {
        closeBtn.addEventListener("click", () => this.hide());
      }
    }

    inspect(lat, lon, label = "Selected Flood Point", totalMin = 360) {
      const sample = this.renderer.sampleAtLatLon(lat, lon);
      if (!sample) return false;
      this.selected = { lat, lon, label };
      this.update(totalMin);
      if (this.el) this.el.hidden = false;
      return true;
    }

    update(totalMin = 360) {
      if (!this.selected || !this.el) return;
      const sample = this.renderer.sampleAtLatLon(this.selected.lat, this.selected.lon);
      if (!sample) return;

      const arrivalMin = Math.round(sample.arrivalNorm * totalMin * 0.55);
      const durationMin = sample.maxDepthM > 0.04 ? Math.max(25, Math.round((1.0 - sample.arrivalNorm * 0.65) * totalMin * 0.75)) : 0;
      const intensity =
        sample.currentDepthM >= 1.5
          ? "Severe"
          : sample.currentDepthM >= 0.6
            ? "High"
            : sample.currentDepthM >= 0.15
              ? "Moderate"
              : sample.currentDepthM > 0.04
                ? "Shallow"
                : "Dry";

      const setTxt = (id, v) => {
        const node = document.getElementById(id);
        if (node) node.textContent = v;
      };
      setTxt("sim-insp-location", this.selected.label);
      setTxt("sim-insp-coords", `${this.selected.lat.toFixed(5)}, ${this.selected.lon.toFixed(5)}`);
      setTxt("sim-insp-elev", `${sample.elevM.toFixed(2)} m`);
      setTxt("sim-insp-depth", `${sample.currentDepthM.toFixed(2)} m`);
      setTxt("sim-insp-max-depth", `${sample.maxDepthM.toFixed(2)} m`);
      setTxt("sim-insp-vel", `${sample.velocityMs.toFixed(2)} m/s`);
      setTxt("sim-insp-arrival", durationMin > 0 ? `+${arrivalMin} min` : "Unflooded");
      setTxt("sim-insp-duration", durationMin > 0 ? `${durationMin} min` : "0 min");
      setTxt("sim-insp-intensity", intensity);

      const gauge = document.getElementById("sim-insp-gauge-fill");
      if (gauge) {
        const pct = clamp((sample.currentDepthM / 3.0) * 100, 0, 100);
        gauge.style.height = `${pct}%`;
      }
    }

    hide() {
      this.selected = null;
      if (this.el) this.el.hidden = true;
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
      this.tNorm = 0.25;
      this.speed = 1.0;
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
        buildingExposure: true,
        satellite: true,
        terrain: true,
        buildings: true,
        roads: true,
      };

      this.renderer = new FloodWaterRenderer();
      this.particles = new FloodParticleSystem(650);
      this.analytics = new FloodAnalytics();
      this.layerCtrl = null;
      this.cameraCtrl = null;
      this.inspector = null;
      this._rafId = null;
      this._lastTs = 0;
      this._phaseSec = 0;
      this._uiBound = false;
    }

    init(mapInstance, getActiveSiteIdFn) {
      this.map = mapInstance;
      this.getActiveSiteIdFn = getActiveSiteIdFn;
      this.layerCtrl = new FloodLayerController(this.map);
      this.cameraCtrl = new FloodCameraController(this.map);
      this.inspector = new FloodInspector(this.renderer);
      this._bindUI();
    }

    _bindUI() {
      if (this._uiBound) return;
      this._uiBound = true;

      const entryBtn = document.getElementById("btn-flood-sim");
      if (entryBtn) {
        entryBtn.addEventListener("click", () => this.toggle());
      }
      const closeBtn = document.getElementById("btn-sim-exit");
      if (closeBtn) {
        closeBtn.addEventListener("click", () => this.exit());
      }

      // Play / Pause / Restart / Speed / Slider
      document.getElementById("btn-sim-play")?.addEventListener("click", () => this.setPlaying(!this.playing));
      document.getElementById("btn-sim-restart")?.addEventListener("click", () => {
        this.tNorm = 0;
        this.setPlaying(true);
      });
      document.getElementById("sim-timeline-slider")?.addEventListener("input", (e) => {
        this.tNorm = clamp(parseFloat(e.target.value) / 1000, 0, 1);
        this._syncSimulationAtTime();
      });
      document.querySelectorAll(".sim-speed-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.speed = parseFloat(btn.dataset.speed) || 1.0;
          document.querySelectorAll(".sim-speed-btn").forEach((b) => b.classList.toggle("active", b === btn));
        });
      });

      // Visualization mode buttons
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

      // Scenarios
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

      // Flood parameter sliders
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
          document.querySelectorAll(".sim-scenario-btn").forEach((b) => b.classList.toggle("active", b.dataset.scenario === "custom"));
          this._rebuildSeries();
        });
      });

      // Layer checkboxes
      document.querySelectorAll("[data-sim-layer]").forEach((cb) => {
        cb.addEventListener("change", () => {
          this.layersState[cb.dataset.simLayer] = cb.checked;
          this._syncLayerToggles();
        });
      });

      // Camera presets
      document.querySelectorAll(".sim-cam-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          document.querySelectorAll(".sim-cam-btn").forEach((b) => b.classList.toggle("active", b === btn));
          this.cameraCtrl?.applyPreset(btn.dataset.preset, this.renderer.grid);
        });
      });

      // Toggle 4 Graphs drawer
      document.getElementById("btn-sim-graphs-toggle")?.addEventListener("click", () => {
        const drawer = document.getElementById("sim-graphs-drawer");
        if (drawer) {
          drawer.hidden = !drawer.hidden;
          if (!drawer.hidden) {
            this.analytics.initOrUpdate(this.renderer.timelineSeries);
          }
        }
      });

      // Exports
      document.getElementById("btn-sim-export-png")?.addEventListener("click", () => this.exportPNG());
      document.getElementById("btn-sim-export-geojson")?.addEventListener("click", () => this.exportGeoJSON());
      document.getElementById("btn-sim-export-csv")?.addEventListener("click", () => this.exportCSV());
      document.getElementById("btn-sim-export-video")?.addEventListener("click", () => this.exportVideo());

      // Map click inspection
      if (this.map) {
        this.map.on("click", (e) => {
          if (!this.active) return;
          const totalMin = this.renderer.getTotalMinutes(this.params);
          this.inspector?.inspect(e.lngLat.lat, e.lngLat.lng, `${this.renderer.grid?.site_name || "Site"} Probe`, totalMin);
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

      // Save existing PLANET visibility so Exit restores cleanly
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

        this.renderer.setGrid(simData);
        this.particles.clear();

        if (urbanData) {
          this.layerCtrl.ensureUrbanLayers(urbanData, simData.bounds);
        }
        this.layerCtrl.ensureCanvasLayers(this.renderer.canvas, this.particles.canvas, simData.bounds);

        this._syncParamSlidersToUI();
        this._rebuildSeries();
        this._syncLayerToggles();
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
        playBtn.textContent = flag ? "⏸ Pause" : "▶ Play";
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
      const slider = document.getElementById("sim-timeline-slider");
      if (slider) slider.value = Math.round(this.tNorm * 1000);

      const fmtTime = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      const setTxt = (id, v) => {
        const n = document.getElementById(id);
        if (n) n.textContent = v;
      };
      setTxt("sim-time-current", fmtTime(stats.timeMin));
      setTxt("sim-time-total", fmtTime(totalMin));
      setTxt("sim-stat-area", `${stats.floodedAreaHa.toFixed(1)} ha`);
      setTxt("sim-stat-depth", `${stats.maxDepthM.toFixed(2)} m`);
      setTxt("sim-stat-rain", `${stats.rainRate.toFixed(0)} mm/h`);
      setTxt("sim-stat-level", `+${stats.waterLevelM.toFixed(2)} m`);

      this.layerCtrl?.updateBuildingExposure(this.layersState.buildingExposure, stats.stageHandM);
      this.inspector?.update(totalMin);
      this.analytics.highlightTime(this.tNorm, this.renderer.timelineSeries);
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
    }

    _startLoop() {
      if (this._rafId) cancelAnimationFrame(this._rafId);
      this._lastTs = performance.now();
      const tick = (now) => {
        if (!this.active) return;
        const dtSec = Math.min(0.08, (now - this._lastTs) / 1000);
        this._lastTs = now;
        this._phaseSec += dtSec;

        if (this.playing) {
          this.tNorm += (dtSec * 0.045) * this.speed;
          if (this.tNorm > 1.0) this.tNorm = 0.0;
          this._syncSimulationAtTime();
        }

        this.renderer.renderFrame(this._phaseSec, this.vizMode, this.layersState, this.params);
        this.particles.updateAndDraw(this.renderer, this.layersState.flowDirection, dtSec);
        this.cameraCtrl?.tickAutoTrack(dtSec);
        this.map?.triggerRepaint();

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
