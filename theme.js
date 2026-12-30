/* ============================================================================
 * Chroma — theme.js
 *
 * Modules:
 *  1. Persistent Settings Store (`chroma_settings` in localStorage)
 *  2. Color Extraction (Spicetify.colorExtractor + anti-muddy <canvas> fallback
 *     + pearl-white luminance detection + race-condition guards)
 *  3. Dual-Mode Background Controller (Orbiting Cover Shader / Liquid Mesh)
 *  4. Full Optimization Engine (Manual, Background/Blur 3s debounce,
 *     lightweight FPS drop safeguard, and Windows Watcher HTTP polling)
 *  5. Native-Feeling Settings Section injected into Spotify `/preferences`
 *  6. Lightweight Debounced Podcast & Audiobook Removal Observer
 * ============================================================================ */

(function ChromaTheme() {
  "use strict";

  const STORAGE_KEY = "chroma_theme_settings_v1";
  const WATCHER_BASE_URL = "http://127.0.0.1:49173";

  const MODE_COVER = "cover";
  const MODE_GRADIENT = "gradient";

  const DEFAULT_SETTINGS = {
    bgMode: MODE_COVER,
    bgAnimation: "fluid", // "off" | "subtle" | "fluid"
    colorIntensity: "balanced", // "sober" | "balanced" | "vivid"
    panelOpacity: 32, // 18..65 (%)
    canvasBlending: true,
    hidePodcasts: true,
    dynamicAccents: true,
    optManual: false,
    optAutoBackground: true,
    optAutoWatcher: true,
    optDetectFullscreen: true,
    customProcesses: [
      "rocketleague.exe",
      "valorant.exe",
      "cs2.exe",
      "fortniteclient-win64-shipping.exe",
      "cyberpunk2077.exe",
      "eldenring.exe",
      "gta5.exe",
      "blender.exe",
      "adobe premiere pro.exe",
      "resolve.exe",
      "obs64.exe",
    ],
  };

  const DEFAULT_PALETTE = {
    primary: "#232a3a",
    primaryRgb: "35, 42, 58",
    secondary: "#19202e",
    secondarySoft: "rgba(25, 32, 46, 0.72)",
    centerBridge: "rgba(35, 42, 58, 0.34)",
    centerBridgeSoft: "rgba(25, 32, 46, 0.28)",
    base: "#0e1015",
    baseGlow: "rgba(35, 42, 58, 0.28)",
    accent: "#d4d4dc",
    accentRgb: "212, 212, 220",
    whiteStrength: 0,
    lightTint: "rgb(238, 240, 245)",
  };

  // Localized Italian + English keywords for podcast / audiobook UI elements
  const PODCAST_CHIP_REGEX =
    /^(podcast|podcasts|podcast\s*e\s*show|podcasts\s*&\s*shows|audiolibri|audiobooks|episodi|episodes|programmi)$/i;

  const PODCAST_SHELF_REGEX =
    /\b(podcast|podcasts|episodi|episodes|audiolibri|audiobooks|i tuoi programmi|your shows|programmi da provare|shows to try|episodi per te|episodes for you|podcast in classifica|top podcasts)\b/i;

  const PODCAST_HREF_REGEX =
    /^\/(show|episode|audiobook|collection\/episodes)\b|\/genre\/(podcasts|audiobooks|0JQ5DArNBzkmxXHCqFLx2J|0JQ5DAqbMKFziKOoyZO0Q1)/i;

  const state = {
    settings: {
      ...DEFAULT_SETTINGS,
      customProcesses: [...DEFAULT_SETTINGS.customProcesses],
    },
    activeCoverSlot: 0,
    activeGradientSlot: 0,
    coverDormantTimer: null,
    gradDormantTimer: null,
    lastTrackKey: null,
    lastCoverImg: null,
    lastCoverUrl: null,
    syncToken: 0,
    currentPalette: { ...DEFAULT_PALETTE },
    topbarBtn: null,
    menuBgItem: null,
    menuOptItem: null,
    coverSlots: [],
    gradientSlots: [],
    // Optimization runtime state
    opt: {
      active: false,
      reason: null,
      app: null,
      isBackgrounded: false,
      bgTimer: null,
      isFrameDrop: false,
      lowFpsStreak: 0,
      watcherConnected: false,
      watcherOptimize: false,
      watcherReason: null,
      watcherApp: null,
    },
  };

  /* --------------------------------------------------------------------------
   * 1. Unified Settings Persistence (`Spicetify.LocalStorage` + `localStorage` fallback)
   *    Single STORAGE_KEY across the entire theme. Never overwrites storage on read.
   * -------------------------------------------------------------------------- */
  function storageGet(key) {
    try {
      if (typeof Spicetify !== "undefined" && Spicetify.LocalStorage?.get) {
        const val = Spicetify.LocalStorage.get(key);
        if (val !== null && val !== undefined && val !== "") return val;
      }
    } catch (_) {
      // Fall through to window.localStorage
    }
    try {
      return window.localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      if (typeof Spicetify !== "undefined" && Spicetify.LocalStorage?.set) {
        Spicetify.LocalStorage.set(key, value);
      }
    } catch (_) {
      // Ignore Spicetify.LocalStorage write error
    }
    try {
      window.localStorage.setItem(key, value);
    } catch (_) {
      // Ignore window.localStorage write error
    }
  }

  function loadSettings() {
    try {
      const raw = storageGet(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          return {
            ...DEFAULT_SETTINGS,
            ...parsed,
            panelOpacity: clamp(
              Number(parsed.panelOpacity ?? DEFAULT_SETTINGS.panelOpacity),
              18,
              65
            ),
            customProcesses: Array.isArray(parsed.customProcesses)
              ? parsed.customProcesses.filter((p) => typeof p === "string" && p.trim() !== "")
              : [...DEFAULT_SETTINGS.customProcesses],
          };
        }
      }
    } catch (_) {
      // Return defaults in memory without overwriting storage
    }
    return {
      ...DEFAULT_SETTINGS,
      customProcesses: [...DEFAULT_SETTINGS.customProcesses],
    };
  }

  function saveSettings(settingsObj = state.settings) {
    try {
      storageSet(STORAGE_KEY, JSON.stringify(settingsObj));
    } catch (_) {
      // Ignore serialization/storage errors
    }
  }

  function updateSetting(key, value, options = {}) {
    state.settings[key] = value;
    saveSettings();
    applySettingsToDOM();

    if (key === "colorIntensity" && state.lastCoverImg) {
      refreshActiveCoverTextures();
    }

    if (key === "hidePodcasts") {
      if (value) {
        cleanPodcastElements();
      } else {
        restoreHiddenPodcastElements();
      }
    }

    if (
      key === "optManual" ||
      key === "optAutoBackground" ||
      key === "optAutoWatcher"
    ) {
      recomputeOptimizationState();
    }

    if (key === "customProcesses" || key === "optDetectFullscreen") {
      pushConfigToWatcher();
    }

    if (!options.skipUISync) {
      syncExternalToggleUI();
      updateSettingsUILiveValues();
    }
  }

  function resetAllSettings() {
    state.settings = {
      ...DEFAULT_SETTINGS,
      customProcesses: [...DEFAULT_SETTINGS.customProcesses],
    };
    saveSettings();
    applySettingsToDOM();
    if (state.settings.hidePodcasts) {
      cleanPodcastElements();
    } else {
      restoreHiddenPodcastElements();
    }
    recomputeOptimizationState();
    pushConfigToWatcher();
    syncExternalToggleUI();
    rerenderSettingsSection();

    if (typeof Spicetify.showNotification === "function") {
      Spicetify.showNotification("Chroma: settings reset to defaults", false, 2200);
    }
  }

  function applySettingsToDOM() {
    const s = state.settings;
    const html = document.documentElement;
    const alpha = clamp(Number(s.panelOpacity) || 32, 18, 65) / 100;

    document.body.setAttribute("data-Chroma-bg", s.bgMode);
    html.setAttribute("data-Chroma-anim", s.bgAnimation);
    html.setAttribute("data-Chroma-intensity", s.colorIntensity);
    html.setAttribute("data-Chroma-canvas-blend", s.canvasBlending ? "on" : "off");
    html.setAttribute("data-Chroma-hide-podcasts", s.hidePodcasts ? "on" : "off");
    html.setAttribute("data-Chroma-accents", s.dynamicAccents ? "on" : "off");

    html.style.setProperty("--Chroma-panel-alpha", alpha.toFixed(2));
    html.style.setProperty("--Chroma-surface-panel", `rgba(14, 14, 18, ${alpha.toFixed(2)})`);
    html.style.setProperty("--Chroma-surface-sidebar", `rgba(14, 14, 18, ${alpha.toFixed(2)})`);
    html.style.setProperty("--Chroma-surface-right", `rgba(14, 14, 18, ${alpha.toFixed(2)})`);
    html.style.setProperty("--Chroma-surface-bar", `rgba(14, 14, 18, ${alpha.toFixed(2)})`);
  }

  /* --------------------------------------------------------------------------
   * 2. Color Space, Spicetify.colorExtractor & Anti-Muddy Canvas Analyzer
   * -------------------------------------------------------------------------- */
  function rgbToHsl(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h = 0;
    let s = 0;
    const l = (max + min) / 2;

    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r:
          h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
          break;
        case g:
          h = ((b - r) / d + 2) / 6;
          break;
        case b:
          h = ((r - g) / d + 4) / 6;
          break;
      }
    }
    return [h * 360, s * 100, l * 100];
  }

  function hslToRgb(h, s, l) {
    h = (((h % 360) + 360) % 360) / 360;
    s = clamp(s, 0, 100) / 100;
    l = clamp(l, 0, 100) / 100;

    if (s === 0) {
      const v = Math.round(l * 255);
      return [v, v, v];
    }

    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue2rgb = (t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };

    return [
      Math.round(hue2rgb(h + 1 / 3) * 255),
      Math.round(hue2rgb(h) * 255),
      Math.round(hue2rgb(h - 1 / 3) * 255),
    ];
  }

  function rgbToHex(r, g, b) {
    return (
      "#" +
      [r, g, b]
        .map((n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0"))
        .join("")
    );
  }

  function hexToRgb(hex) {
    if (!hex || typeof hex !== "string") return null;
    const clean = hex.trim().replace(/^#/, "");
    if (clean.length === 3) {
      const r = parseInt(clean[0] + clean[0], 16);
      const g = parseInt(clean[1] + clean[1], 16);
      const b = parseInt(clean[2] + clean[2], 16);
      return Number.isNaN(r) ? null : [r, g, b];
    }
    if (clean.length >= 6) {
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      return Number.isNaN(r) ? null : [r, g, b];
    }
    return null;
  }

  function hexToHsl(hex) {
    const rgb = hexToRgb(hex);
    return rgb ? rgbToHsl(rgb[0], rgb[1], rgb[2]) : null;
  }

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function hueDistance(h1, h2) {
    const d = Math.abs(h1 - h2) % 360;
    return d > 180 ? 360 - d : d;
  }

  function isMuddyOlive(hsl, hasRealGreen) {
    if (!hsl) return false;
    const [h, s] = hsl;
    if (h >= 52 && h <= 115) {
      return !hasRealGreen || s < 44;
    }
    return false;
  }

  function safeSecondaryHue(primaryHue, hasRealGreen) {
    if (primaryHue >= 18 && primaryHue <= 68) {
      return (primaryHue - 14 + 360) % 360;
    }
    const candidate = (primaryHue + 16) % 360;
    if (!hasRealGreen && candidate >= 52 && candidate <= 115) {
      return (primaryHue - 16 + 360) % 360;
    }
    return candidate;
  }

  function buildLightTint(primaryHex) {
    const rgb = hexToRgb(primaryHex) || [220, 224, 234];
    const r = Math.round(255 * 0.9 + rgb[0] * 0.1);
    const g = Math.round(255 * 0.9 + rgb[1] * 0.1);
    const b = Math.round(255 * 0.9 + rgb[2] * 0.1);
    return `rgb(${r}, ${g}, ${b})`;
  }

  function buildPaletteFromHslPair(primary, secondary, hasRealGreen = false) {
    const SLATE_NEUTRAL = {
      primary: "#212634",
      primaryRgb: "33, 38, 52",
      secondary: "#171b26",
      secondarySoft: "rgba(23, 27, 38, 0.74)",
      centerBridge: "rgba(33, 38, 52, 0.34)",
      centerBridgeSoft: "rgba(23, 27, 38, 0.28)",
      base: "#0c0f15",
      baseGlow: "rgba(33, 38, 52, 0.26)",
      accent: "#d6dce8",
      accentRgb: "214, 220, 232",
    };

    if (!primary || primary[1] < 20 || isMuddyOlive(primary, hasRealGreen)) {
      return SLATE_NEUTRAL;
    }

    const useSecondary =
      secondary &&
      secondary[1] >= 20 &&
      !isMuddyOlive(secondary, hasRealGreen) &&
      hueDistance(primary[0], secondary[0]) <= 28;

    const sec = useSecondary
      ? secondary
      : [
          safeSecondaryHue(primary[0], hasRealGreen),
          clamp(primary[1] * 0.86, 16, 54),
          clamp(primary[2] * 0.82, 15, 42),
        ];

    const primaryRgb = hslToRgb(
      primary[0],
      clamp(primary[1] * 0.88, 16, 58),
      clamp(primary[2] * 0.56, 20, 30)
    );
    const secondaryRgb = hslToRgb(
      sec[0],
      clamp(sec[1] * 0.84, 14, 52),
      clamp(sec[2] * 0.46, 16, 25)
    );
    const baseRgb = hslToRgb(primary[0], clamp(primary[1] * 0.2, 4, 12), 7.5);
    const accentRgbArr = hslToRgb(primary[0], clamp(primary[1] * 0.84, 26, 62), 72);

    return {
      primary: rgbToHex(primaryRgb[0], primaryRgb[1], primaryRgb[2]),
      primaryRgb: `${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}`,
      secondary: rgbToHex(secondaryRgb[0], secondaryRgb[1], secondaryRgb[2]),
      secondarySoft: `rgba(${secondaryRgb[0]}, ${secondaryRgb[1]}, ${secondaryRgb[2]}, 0.74)`,
      centerBridge: `rgba(${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}, 0.36)`,
      centerBridgeSoft: `rgba(${secondaryRgb[0]}, ${secondaryRgb[1]}, ${secondaryRgb[2]}, 0.3)`,
      base: rgbToHex(baseRgb[0], baseRgb[1], baseRgb[2]),
      baseGlow: `rgba(${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}, 0.28)`,
      accent: rgbToHex(accentRgbArr[0], accentRgbArr[1], accentRgbArr[2]),
      accentRgb: `${accentRgbArr[0]}, ${accentRgbArr[1]}, ${accentRgbArr[2]}`,
    };
  }

  async function extractPaletteFromSpicetify(uri, hasRealGreen = false) {
    if (!uri || typeof Spicetify.colorExtractor !== "function") return null;

    try {
      const colors = await Spicetify.colorExtractor(uri);
      if (!colors || typeof colors !== "object") return null;

      const candidates = [
        colors.VIBRANT,
        colors.VIBRANT_NON_ALARMING,
        colors.DARK_VIBRANT,
        colors.PROMINENT,
        colors.LIGHT_VIBRANT,
        colors.DESATURATED,
      ]
        .map(hexToHsl)
        .filter(Boolean);

      if (candidates.length === 0) return null;

      const primary =
        candidates.find((c) => c[1] >= 20 && !isMuddyOlive(c, hasRealGreen)) ||
        candidates.find((c) => c[1] >= 20) ||
        candidates[0];

      const secondary = candidates.find(
        (c) =>
          c !== primary &&
          c[1] >= 20 &&
          !isMuddyOlive(c, hasRealGreen) &&
          hueDistance(primary[0], c[0]) >= 6 &&
          hueDistance(primary[0], c[0]) <= 28
      );

      return buildPaletteFromHslPair(primary, secondary || null, hasRealGreen);
    } catch (_) {
      return null;
    }
  }

  function resolveCoverUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return null;
    if (rawUrl.startsWith("https://") || rawUrl.startsWith("http://")) return rawUrl;
    if (rawUrl.startsWith("spotify:image:")) {
      const id = rawUrl.slice("spotify:image:".length);
      return id ? `https://i.scdn.co/image/${id}` : null;
    }
    if (rawUrl.startsWith("spotify:mosaic:")) {
      const ids = rawUrl.slice("spotify:mosaic:".length).replace(/:/g, "");
      return ids ? `https://mosaic.scdn.co/640/${ids}` : null;
    }
    return null;
  }

  function analyzeCoverCanvas(url) {
    return new Promise((resolve) => {
      if (!url) {
        resolve({ whiteStrength: 0, hasRealGreen: false, fallbackPalette: null });
        return;
      }

      const img = new Image();
      img.crossOrigin = "anonymous";

      img.onload = () => {
        try {
          const size = 48;
          const canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (!ctx) {
            resolve({ whiteStrength: 0, hasRealGreen: false, fallbackPalette: null });
            return;
          }

          ctx.drawImage(img, 0, 0, size, size);
          const data = ctx.getImageData(0, 0, size, size).data;

          const binCount = 24;
          const bins = Array.from({ length: binCount }, () => ({
            weight: 0,
            sinSum: 0,
            cosSum: 0,
            sSum: 0,
            lSum: 0,
            count: 0,
          }));

          let opaquePixels = 0;
          let whitePixels = 0;
          let realGreenPixels = 0;

          for (let i = 0; i < data.length; i += 4) {
            const a = data[i + 3];
            if (a < 180) continue;
            opaquePixels += 1;

            const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
            if (l > 78 && s < 20) whitePixels += 1;
            if (h >= 82 && h <= 165 && s >= 38 && l >= 18 && l <= 78) realGreenPixels += 1;

            if (l < 8 || l > 92 || s < 22) continue;
            if (s < 36 && h >= 22 && h <= 78) continue;

            const idx = Math.floor(h / 15) % binCount;
            const rad = (h * Math.PI) / 180;
            const midToneScore = 1 - Math.abs(l - 48) / 52;
            const weight = (s / 100) * (s / 100) * Math.max(0.25, midToneScore);

            const b = bins[idx];
            b.weight += weight;
            b.sinSum += Math.sin(rad) * weight;
            b.cosSum += Math.cos(rad) * weight;
            b.sSum += s * weight;
            b.lSum += l * weight;
            b.count += 1;
          }

          const whiteRatio = opaquePixels > 0 ? whitePixels / opaquePixels : 0;
          const whiteStrength =
            whiteRatio < 0.12 ? 0 : clamp((whiteRatio - 0.12) / 0.38, 0, 1);
          const hasRealGreen =
            opaquePixels > 0 && realGreenPixels / opaquePixels >= 0.06;

          const ranked = bins
            .filter((b) => b.count >= 8 && b.weight > 0)
            .sort((a, b) => b.weight - a.weight)
            .map((b) => {
              let meanHue = (Math.atan2(b.sinSum, b.cosSum) * 180) / Math.PI;
              if (meanHue < 0) meanHue += 360;
              return [meanHue, b.sSum / b.weight, b.lSum / b.weight];
            });

          let fallbackPalette;
          if (ranked.length === 0) {
            fallbackPalette = buildPaletteFromHslPair([220, 6, 30], null, false);
          } else {
            const primary = ranked.find((c) => !isMuddyOlive(c, hasRealGreen)) || ranked[0];
            const secondary = ranked.find(
              (c) =>
                c !== primary &&
                !isMuddyOlive(c, hasRealGreen) &&
                hueDistance(primary[0], c[0]) >= 8 &&
                hueDistance(primary[0], c[0]) <= 28
            );
            fallbackPalette = buildPaletteFromHslPair(primary, secondary || null, hasRealGreen);
          }

          resolve({ whiteStrength, hasRealGreen, fallbackPalette, img });
        } catch (_) {
          resolve({ whiteStrength: 0, hasRealGreen: false, fallbackPalette: null, img: null });
        }
      };

      img.onerror = () =>
        resolve({ whiteStrength: 0, hasRealGreen: false, fallbackPalette: null, img: null });
      img.src = url;
    });
  }

  /* --------------------------------------------------------------------------
   * 2b. Offscreen Pre-Blurred Cover Texture Generator (Zero Live GPU Blur)
   *     Renders a 160x160 pre-blurred & color-graded JPEG dataURL once per track
   *     so the GPU only performs cheap bilinear-upscaled transforms at 60fps.
   * -------------------------------------------------------------------------- */
  const COVER_BLUR_PRESETS = {
    sober: {
      main: "blur(7.5px) saturate(1.15) contrast(1.04) brightness(0.6)",
      orbit: "blur(6px) saturate(1.25) contrast(1.05) brightness(0.66)",
    },
    balanced: {
      main: "blur(7px) saturate(1.65) contrast(1.14) brightness(0.76)",
      orbit: "blur(5.5px) saturate(1.8) contrast(1.16) brightness(0.84)",
    },
    vivid: {
      main: "blur(6.5px) saturate(1.95) contrast(1.18) brightness(0.84)",
      orbit: "blur(5px) saturate(2.1) contrast(1.2) brightness(0.92)",
    },
  };

  let _blurCanvas = null;
  let _blurCtx = null;

  function renderPreBlurredTexture(img, filterStr) {
    if (!img) return null;
    try {
      const size = 160;
      const bleed = 22;
      if (!_blurCanvas) {
        _blurCanvas = document.createElement("canvas");
        _blurCanvas.width = size;
        _blurCanvas.height = size;
        _blurCtx = _blurCanvas.getContext("2d", { alpha: false });
      }
      if (!_blurCtx) return null;

      _blurCtx.save();
      _blurCtx.filter = filterStr;
      _blurCtx.drawImage(img, -bleed, -bleed, size + bleed * 2, size + bleed * 2);
      _blurCtx.restore();

      return _blurCanvas.toDataURL("image/jpeg", 0.88);
    } catch (_) {
      return null;
    }
  }

  function generatePreBlurredCoverPair(img) {
    if (!img) return null;
    const preset =
      COVER_BLUR_PRESETS[state.settings.colorIntensity] || COVER_BLUR_PRESETS.balanced;
    const mainDataUrl = renderPreBlurredTexture(img, preset.main);
    const orbitDataUrl = renderPreBlurredTexture(img, preset.orbit);
    if (!mainDataUrl || !orbitDataUrl) return null;
    return { main: mainDataUrl, orbit: orbitDataUrl };
  }

  function refreshActiveCoverTextures() {
    if (!state.lastCoverImg || state.coverSlots.length !== 2) return;
    const pair = generatePreBlurredCoverPair(state.lastCoverImg);
    if (!pair) return;
    const activeSlot = state.coverSlots[state.activeCoverSlot];
    if (!activeSlot) return;
    const mainEl = activeSlot.querySelector(".Chroma-cover-main");
    const orbitEl = activeSlot.querySelector(".Chroma-cover-orbit");
    if (mainEl) mainEl.style.backgroundImage = `url("${pair.main}")`;
    if (orbitEl) orbitEl.style.backgroundImage = `url("${pair.orbit}")`;
    activeSlot.classList.remove("is-fallback-blur");
  }

  /* --------------------------------------------------------------------------
   * 3. Background DOM Layer & Crossfade Controller
   * -------------------------------------------------------------------------- */
  function createCoverSlot(isActive) {
    const slot = document.createElement("div");
    slot.className = isActive ? "Chroma-cover-slot is-active" : "Chroma-cover-slot is-dormant";

    const main = document.createElement("div");
    main.className = "Chroma-cover-main";

    const orbit = document.createElement("div");
    orbit.className = "Chroma-cover-orbit";

    slot.append(main, orbit);
    return slot;
  }

  function mountBackgroundLayer() {
    if (document.getElementById("Chroma-bg-root")) return;

    const root = document.createElement("div");
    root.id = "Chroma-bg-root";
    root.setAttribute("aria-hidden", "true");

    // Mode A: Dual-slot crossfading multi-layer orbiting cover art
    const coverLayer = document.createElement("div");
    coverLayer.className = "Chroma-bg-cover-layer";

    const coverA = createCoverSlot(true);
    const coverB = createCoverSlot(false);
    const scrim = document.createElement("div");
    scrim.className = "Chroma-cover-scrim";

    coverLayer.append(coverA, coverB, scrim);

    // Mode B: Dual-slot crossfading soft ambient gradient + liquid mesh waves
    const gradLayer = document.createElement("div");
    gradLayer.className = "Chroma-bg-gradient-layer";

    const gradA = document.createElement("div");
    gradA.className = "Chroma-gradient-slot is-active";
    const gradB = document.createElement("div");
    gradB.className = "Chroma-gradient-slot is-dormant";

    const sheen = document.createElement("div");
    sheen.className = "Chroma-ambient-sheen";
    const wave = document.createElement("div");
    wave.className = "Chroma-ambient-wave";
    const light = document.createElement("div");
    light.className = "Chroma-ambient-light";

    gradLayer.append(gradA, gradB, sheen, wave, light);

    root.append(coverLayer, gradLayer);
    document.body.prepend(root);

    state.coverSlots = [coverA, coverB];
    state.gradientSlots = [gradA, gradB];

    applySettingsToDOM();
    applyPalette(DEFAULT_PALETTE, null);
  }

  function composeAmbientGradient(palette) {
    const secSoft = palette.secondarySoft || palette.secondary;
    const bridge = palette.centerBridge || palette.baseGlow;
    return [
      `radial-gradient(ellipse 84% 86% at 82% 38%, ${palette.primary} 0%, transparent 78%)`,
      `radial-gradient(ellipse 64% 90% at 14% 64%, ${palette.secondary} 0%, transparent 76%)`,
      `radial-gradient(ellipse 58% 72% at 22% 24%, ${secSoft} 0%, transparent 76%)`,
      `radial-gradient(ellipse 84% 46% at 48% 94%, ${palette.secondary} 0%, transparent 76%)`,
      `radial-gradient(ellipse 86% 78% at 52% 48%, ${bridge} 0%, transparent 80%)`,
      `linear-gradient(135deg, ${palette.base} 0%, #090a0d 100%)`,
    ].join(", ");
  }

  function applyPalette(palette, coverUrl, coverImg = null) {
    state.currentPalette = palette;
    state.lastCoverUrl = coverUrl || null;
    state.lastCoverImg = coverImg || null;

    const rootStyle = document.documentElement.style;
    const primaryRgbStr =
      palette.primaryRgb || (hexToRgb(palette.primary) || [35, 42, 58]).join(", ");
    rootStyle.setProperty("--Chroma-primary", palette.primary);
    rootStyle.setProperty("--Chroma-primary-rgb", primaryRgbStr);
    rootStyle.setProperty("--Chroma-secondary", palette.secondary);
    rootStyle.setProperty("--Chroma-secondary-soft", palette.secondarySoft || palette.secondary);
    rootStyle.setProperty("--Chroma-center-bridge", palette.centerBridge || palette.baseGlow);
    rootStyle.setProperty("--Chroma-center-bridge-soft", palette.centerBridgeSoft || palette.baseGlow);
    rootStyle.setProperty("--Chroma-base", palette.base);
    rootStyle.setProperty("--Chroma-accent", palette.accent);
    rootStyle.setProperty("--Chroma-accent-rgb", palette.accentRgb);
    rootStyle.setProperty("--Chroma-accent-soft", `rgba(${palette.accentRgb}, 0.16)`);
    rootStyle.setProperty("--Chroma-white-strength", String((palette.whiteStrength || 0).toFixed(3)));
    rootStyle.setProperty("--Chroma-light-tint", palette.lightTint || buildLightTint(palette.primary));

    if (state.gradientSlots.length === 2) {
      const nextIdx = state.activeGradientSlot === 0 ? 1 : 0;
      const prevSlot = state.gradientSlots[state.activeGradientSlot];
      const nextSlot = state.gradientSlots[nextIdx];

      nextSlot.classList.remove("is-dormant");
      nextSlot.style.backgroundImage = composeAmbientGradient(palette);
      nextSlot.classList.add("is-active");
      prevSlot.classList.remove("is-active");
      state.activeGradientSlot = nextIdx;

      if (state.gradDormantTimer) window.clearTimeout(state.gradDormantTimer);
      state.gradDormantTimer = window.setTimeout(() => {
        if (!prevSlot.classList.contains("is-active")) {
          prevSlot.classList.add("is-dormant");
        }
      }, 960);
    }

    if (state.coverSlots.length === 2) {
      const nextIdx = state.activeCoverSlot === 0 ? 1 : 0;
      const prevSlot = state.coverSlots[state.activeCoverSlot];
      const nextSlot = state.coverSlots[nextIdx];

      const preBlurred = generatePreBlurredCoverPair(coverImg);
      const mainEl = nextSlot.querySelector(".Chroma-cover-main");
      const orbitEl = nextSlot.querySelector(".Chroma-cover-orbit");

      if (preBlurred) {
        nextSlot.classList.remove("is-fallback-blur");
        if (mainEl) mainEl.style.backgroundImage = `url("${preBlurred.main}")`;
        if (orbitEl) orbitEl.style.backgroundImage = `url("${preBlurred.orbit}")`;
      } else {
        const bgValue = coverUrl
          ? `url("${coverUrl}")`
          : composeAmbientGradient(palette);
        nextSlot.classList.toggle("is-fallback-blur", Boolean(coverUrl));
        if (mainEl) mainEl.style.backgroundImage = bgValue;
        if (orbitEl) orbitEl.style.backgroundImage = bgValue;
      }

      nextSlot.classList.remove("is-dormant");
      nextSlot.classList.add("is-active");
      prevSlot.classList.remove("is-active");
      state.activeCoverSlot = nextIdx;

      if (state.coverDormantTimer) window.clearTimeout(state.coverDormantTimer);
      state.coverDormantTimer = window.setTimeout(() => {
        if (!prevSlot.classList.contains("is-active")) {
          prevSlot.classList.add("is-dormant");
          const prevMain = prevSlot.querySelector(".Chroma-cover-main");
          const prevOrbit = prevSlot.querySelector(".Chroma-cover-orbit");
          if (prevMain) prevMain.style.backgroundImage = "none";
          if (prevOrbit) prevOrbit.style.backgroundImage = "none";
        }
      }, 960);
    }
  }

  /* --------------------------------------------------------------------------
   * 4. Track Change & Startup Hydration Handler (Zero Race Conditions)
   * -------------------------------------------------------------------------- */
  function getCurrentTrackInfo() {
    const data = Spicetify.Player?.data;
    const item = data?.item || data?.track;
    const uri = item?.uri || Spicetify.Queue?.track?.contextTrack?.uri || null;
    const meta = item?.metadata || Spicetify.Queue?.track?.contextTrack?.metadata;

    let coverUrl = null;
    if (meta) {
      const raw =
        meta.image_xlarge_url ||
        meta.image_large_url ||
        meta.image_url ||
        meta.image_small_url;
      coverUrl = resolveCoverUrl(raw);
    }

    if (!coverUrl) {
      const domImg = document.querySelector(
        '.main-nowPlayingWidget-coverArt img, [data-testid="cover-art-image"]'
      );
      if (domImg && domImg.src) {
        coverUrl = resolveCoverUrl(domImg.src);
      }
    }

    return { uri, coverUrl };
  }

  async function syncWithCurrentTrack() {
    try {
      const { uri, coverUrl } = getCurrentTrackInfo();
      const trackKey = uri || coverUrl;
      if (!trackKey) return false;
      if (trackKey === state.lastTrackKey) return true;

      state.lastTrackKey = trackKey;
      const token = ++state.syncToken;
      const requestedUri = uri;

      const canvasAnalysis = await analyzeCoverCanvas(coverUrl);

      if (token !== state.syncToken) return true;
      if (requestedUri) {
        const latestUri = getCurrentTrackInfo().uri;
        if (latestUri && latestUri !== requestedUri) return true;
      }

      const officialPalette = requestedUri
        ? await extractPaletteFromSpicetify(requestedUri, canvasAnalysis.hasRealGreen)
        : null;

      if (token !== state.syncToken) return true;
      if (requestedUri) {
        const latestUri = getCurrentTrackInfo().uri;
        if (latestUri && latestUri !== requestedUri) return true;
      }

      const basePalette =
        officialPalette || canvasAnalysis.fallbackPalette || { ...DEFAULT_PALETTE };
      const finalPalette = {
        ...basePalette,
        whiteStrength: canvasAnalysis.whiteStrength || 0,
        lightTint: buildLightTint(basePalette.primary),
      };

      applyPalette(finalPalette, coverUrl, canvasAnalysis.img || null);
      return true;
    } catch (_) {
      return false;
    }
  }

  function hydrateInitialTrack() {
    const retryDelays = [0, 300, 800, 1500, 2800, 4500, 7000];
    let idx = 0;

    const attempt = async () => {
      const synced = await syncWithCurrentTrack();
      if (synced) return;
      idx += 1;
      if (idx < retryDelays.length) {
        window.setTimeout(attempt, retryDelays[idx]);
      }
    };

    attempt();
  }

  /* --------------------------------------------------------------------------
   * 5. Full Optimization Engine (Manual, Background 3s, FPS Drop & Windows Watcher)
   * -------------------------------------------------------------------------- */
  function recomputeOptimizationState() {
    const s = state.settings;
    const o = state.opt;

    let shouldOptimize = false;
    let reason = null;
    let app = null;

    if (s.optManual) {
      shouldOptimize = true;
      reason = "manual";
    } else if (s.optAutoWatcher && o.watcherConnected && o.watcherOptimize) {
      shouldOptimize = true;
      reason = o.watcherReason || "process";
      app = o.watcherApp || null;
    } else if (s.optAutoBackground && o.isBackgrounded) {
      shouldOptimize = true;
      reason = "background";
    } else if (s.optAutoBackground && o.isFrameDrop) {
      shouldOptimize = true;
      reason = "framedrop";
    }

    const changed = o.active !== shouldOptimize || o.reason !== reason || o.app !== app;
    o.active = shouldOptimize;
    o.reason = reason;
    o.app = app;

    document.documentElement.classList.toggle("Chroma-optimized", shouldOptimize);

    if (changed) {
      syncExternalToggleUI();
      updateSettingsOptimizationStatus();
    }
  }

  function startBackgroundAndBlurDetector() {
    const scheduleBackground = () => {
      if (state.opt.bgTimer) window.clearTimeout(state.opt.bgTimer);
      state.opt.bgTimer = window.setTimeout(() => {
        state.opt.isBackgrounded = true;
        recomputeOptimizationState();
      }, 3000);
    };

    const clearBackground = () => {
      if (state.opt.bgTimer) {
        window.clearTimeout(state.opt.bgTimer);
        state.opt.bgTimer = null;
      }
      if (state.opt.isBackgrounded || state.opt.isFrameDrop) {
        state.opt.isBackgrounded = false;
        state.opt.isFrameDrop = false;
        state.opt.lowFpsStreak = 0;
        recomputeOptimizationState();
      }
    };

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) scheduleBackground();
      else clearBackground();
    });

    window.addEventListener("blur", scheduleBackground);
    window.addEventListener("focus", clearBackground);
  }

  /**
   * Lightweight periodic FPS check (runs 10 rAF ticks once every 5s only when
   * Spotify is visible and auto-optimization is enabled). Triggers Optimization
   * Mode if UI frame rate stays below 22fps for 2 consecutive samples.
   */
  function startLightweightFpsSafeguard() {
    window.setInterval(() => {
      if (
        !state.settings.optAutoBackground ||
        state.opt.active ||
        document.hidden
      ) {
        return;
      }

      let frames = 0;
      const start = performance.now();
      const sample = () => {
        frames += 1;
        if (frames < 10) {
          window.requestAnimationFrame(sample);
          return;
        }
        const elapsed = performance.now() - start;
        const fps = elapsed > 0 ? (frames * 1000) / elapsed : 60;
        if (fps < 22) {
          state.opt.lowFpsStreak += 1;
          if (state.opt.lowFpsStreak >= 2) {
            state.opt.isFrameDrop = true;
            recomputeOptimizationState();
          }
        } else {
          state.opt.lowFpsStreak = 0;
        }
      };
      window.requestAnimationFrame(sample);
    }, 5000);
  }

  async function pollWatcherStatus() {
    if (!state.settings.optAutoWatcher) {
      if (state.opt.watcherConnected || state.opt.watcherOptimize) {
        state.opt.watcherConnected = false;
        state.opt.watcherOptimize = false;
        state.opt.watcherReason = null;
        state.opt.watcherApp = null;
        recomputeOptimizationState();
      }
      return;
    }

    try {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 1400);
      const res = await fetch(`${WATCHER_BASE_URL}/status`, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });
      window.clearTimeout(timeout);

      if (!res.ok) throw new Error("Watcher HTTP error");
      const data = await res.json();

      const wasConnected = state.opt.watcherConnected;
      state.opt.watcherConnected = true;
      state.opt.watcherOptimize = Boolean(data.optimize);
      state.opt.watcherReason = data.reason || null;
      state.opt.watcherApp = data.app || null;

      if (!wasConnected) {
        pushConfigToWatcher();
      }
      recomputeOptimizationState();
      updateSettingsOptimizationStatus();
    } catch (_) {
      const wasConnected = state.opt.watcherConnected;
      state.opt.watcherConnected = false;
      state.opt.watcherOptimize = false;
      state.opt.watcherReason = null;
      state.opt.watcherApp = null;
      if (wasConnected) {
        recomputeOptimizationState();
        updateSettingsOptimizationStatus();
      }
    }
  }

  async function pushConfigToWatcher() {
    if (!state.opt.watcherConnected) return;
    try {
      await fetch(`${WATCHER_BASE_URL}/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          detectFullscreen: Boolean(state.settings.optDetectFullscreen),
          processes: state.settings.customProcesses,
        }),
      });
    } catch (_) {
      // Watcher offline or busy
    }
  }

  function startWatcherPolling() {
    const loop = async () => {
      await pollWatcherStatus();
      // Poll every 4s when connected, back off to 20s when offline to avoid idle wake-ups
      const nextDelay = state.opt.watcherConnected ? 4000 : 20000;
      window.setTimeout(loop, nextDelay);
    };
    loop();
  }

  /* --------------------------------------------------------------------------
   * 6. Topbar & Profile Menu Quick Controls (Synced with Settings)
   * -------------------------------------------------------------------------- */
  const ICON_COVER = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M2.5 2A1.5 1.5 0 0 0 1 3.5v9A1.5 1.5 0 0 0 2.5 14h11a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 13.5 2h-11zm0 1.25h11a.25.25 0 0 1 .25.25v5.69l-2.3-2.3a.75.75 0 0 0-1.06 0L7.5 9.78 5.81 8.1a.75.75 0 0 0-1.06 0L2.25 10.6V3.5a.25.25 0 0 1 .25-.25zm3 1.75a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5z"/></svg>`;
  const ICON_GRADIENT = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM2.75 8a5.25 5.25 0 0 1 5.25-5.25v10.5A5.25 5.25 0 0 1 2.75 8z"/></svg>`;

  function getToggleLabel(mode) {
    return mode === MODE_COVER
      ? "Chroma Background: Blurred Cover (click for Gradient)"
      : "Chroma Background: Ambient Gradient (click for Cover)";
  }

  function syncExternalToggleUI() {
    const isCover = state.settings.bgMode === MODE_COVER;

    if (state.topbarBtn) {
      state.topbarBtn.label = getToggleLabel(state.settings.bgMode);
      state.topbarBtn.icon = isCover ? ICON_COVER : ICON_GRADIENT;
    }

    if (state.menuBgItem) {
      state.menuBgItem.setState(isCover);
      state.menuBgItem.setName(
        isCover ? "Chroma: Blurred Cover" : "Chroma: Ambient Gradient"
      );
    }

    if (state.menuOptItem) {
      state.menuOptItem.setState(state.opt.active);
      state.menuOptItem.setName(
        state.opt.active
          ? "Chroma: Optimization Mode (Active)"
          : "Chroma: Full Optimization Mode"
      );
    }
  }

  function toggleBackgroundMode() {
    const next = state.settings.bgMode === MODE_COVER ? MODE_GRADIENT : MODE_COVER;
    updateSetting("bgMode", next);

    if (typeof Spicetify.showNotification === "function") {
      const msg =
        next === MODE_COVER
          ? "Chroma: Blurred Cover mode"
          : "Chroma: Ambient Gradient mode";
      Spicetify.showNotification(msg, false, 1800);
    }
  }

  function toggleManualOptimization() {
    const next = !state.settings.optManual;
    updateSetting("optManual", next);

    if (typeof Spicetify.showNotification === "function") {
      Spicetify.showNotification(
        next ? "Chroma: Full Optimization Mode enabled" : "Chroma: Full Optimization Mode disabled",
        false,
        1800
      );
    }
  }

  function registerToggleControls() {
    try {
      if (Spicetify.Topbar?.Button) {
        const btn = new Spicetify.Topbar.Button(
          getToggleLabel(state.settings.bgMode),
          state.settings.bgMode === MODE_COVER ? ICON_COVER : ICON_GRADIENT,
          toggleBackgroundMode,
          false,
          true
        );
        if (btn.element) btn.element.classList.add("Chroma-bg-toggle-btn");
        state.topbarBtn = btn;
      }
    } catch (_) {
      // Optional
    }
  }

  /* --------------------------------------------------------------------------
   * 7. Native-Feeling Settings Section inside Spotify `/preferences`
   * -------------------------------------------------------------------------- */
  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function createToggleControl(settingKey, checked) {
    const label = createEl("label", "Chroma-switch");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(checked);
    input.setAttribute("data-Chroma-setting", settingKey);

    const slider = createEl("span", "Chroma-switch-track");
    input.addEventListener("change", () => {
      updateSetting(settingKey, input.checked);
    });

    label.append(input, slider);
    return label;
  }

  function createSegmentedControl(settingKey, options, currentVal) {
    const wrap = createEl("div", "Chroma-segmented");
    wrap.setAttribute("data-Chroma-setting", settingKey);

    options.forEach((opt) => {
      const btn = createEl(
        "button",
        opt.value === currentVal ? "Chroma-seg-btn is-active" : "Chroma-seg-btn",
        opt.label
      );
      btn.type = "button";
      btn.setAttribute("data-value", opt.value);
      btn.addEventListener("click", () => {
        wrap.querySelectorAll(".Chroma-seg-btn").forEach((b) =>
          b.classList.toggle("is-active", b === btn)
        );
        updateSetting(settingKey, opt.value);
      });
      wrap.appendChild(btn);
    });

    return wrap;
  }

  function createSliderControl(settingKey, min, max, currentVal, suffix) {
    const wrap = createEl("div", "Chroma-slider-wrap");
    const input = document.createElement("input");
    input.type = "range";
    input.className = "Chroma-slider";
    input.min = String(min);
    input.max = String(max);
    input.value = String(currentVal);
    input.setAttribute("data-Chroma-setting", settingKey);

    const valueLabel = createEl("span", "Chroma-slider-val", `${currentVal}${suffix}`);

    const onSliderChange = () => {
      const v = Number(input.value);
      valueLabel.textContent = `${v}${suffix}`;
      updateSetting(settingKey, v, { skipUISync: true });
    };

    input.addEventListener("input", onSliderChange);
    input.addEventListener("change", onSliderChange);

    wrap.append(input, valueLabel);
    return wrap;
  }

  function createSettingRow(title, description, controlEl) {
    const row = createEl("div", "Chroma-set-row");
    const info = createEl("div", "Chroma-set-info");
    info.appendChild(createEl("div", "Chroma-set-label", title));
    if (description) {
      info.appendChild(createEl("div", "Chroma-set-desc", description));
    }
    const action = createEl("div", "Chroma-set-action");
    action.appendChild(controlEl);
    row.append(info, action);
    return row;
  }

  function buildProcessTagManager() {
    const container = createEl("div", "Chroma-proc-manager");

    const tagsWrap = createEl("div", "Chroma-proc-tags");
    const renderTags = () => {
      tagsWrap.innerHTML = "";
      state.settings.customProcesses.forEach((proc) => {
        const tag = createEl("span", "Chroma-proc-tag");
        tag.appendChild(createEl("span", "", proc));
        const rm = createEl("button", "Chroma-proc-remove", "×");
        rm.type = "button";
        rm.title = `Remove ${proc}`;
        rm.addEventListener("click", () => {
          const next = state.settings.customProcesses.filter((p) => p !== proc);
          updateSetting("customProcesses", next, { skipUISync: true });
          renderTags();
        });
        tag.appendChild(rm);
        tagsWrap.appendChild(tag);
      });
    };
    renderTags();

    const addRow = createEl("div", "Chroma-proc-add");
    const input = document.createElement("input");
    input.type = "text";
    input.className = "Chroma-proc-input";
    input.placeholder = "Add process (e.g. leagueclient.exe)";

    const addBtn = createEl("button", "Chroma-btn-pill", "Add");
    addBtn.type = "button";

    const commitAdd = () => {
      let val = (input.value || "").trim().toLowerCase();
      if (!val) return;
      if (!val.endsWith(".exe")) val += ".exe";
      if (!state.settings.customProcesses.includes(val)) {
        updateSetting("customProcesses", [...state.settings.customProcesses, val], {
          skipUISync: true,
        });
        renderTags();
      }
      input.value = "";
    };

    addBtn.addEventListener("click", commitAdd);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitAdd();
      }
    });

    addRow.append(input, addBtn);
    container.append(tagsWrap, addRow);
    return container;
  }

  function buildChromaSettingsSection() {
    const s = state.settings;
    const section = createEl("section", "Chroma-settings-section");
    section.id = "Chroma-settings-root";

    // Header
    const header = createEl("div", "Chroma-settings-header");
    const titleWrap = createEl("div");
    titleWrap.appendChild(createEl("h2", "Chroma-settings-title", "Chroma"));
    titleWrap.appendChild(
      createEl(
        "p",
        "Chroma-settings-subtitle",
        "Theme customization, dynamic background effects, and performance optimization."
      )
    );
    const optPill = createEl("button", "Chroma-status-badge Chroma-status-toggle", "");
    optPill.type = "button";
    optPill.id = "Chroma-opt-active-badge";
    optPill.title = "Click to toggle Full Optimization Mode";
    optPill.addEventListener("click", toggleManualOptimization);
    header.append(titleWrap, optPill);
    section.appendChild(header);

    // Group 1: Appearance & Background
    const g1 = createEl("div", "Chroma-set-group");
    g1.appendChild(createEl("h3", "Chroma-set-group-title", "Appearance & Background"));
    g1.appendChild(
      createSettingRow(
        "Background mode",
        "Choose between an orbiting blurred cover shader or a soft ambient gradient.",
        createSegmentedControl(
          "bgMode",
          [
            { value: MODE_COVER, label: "Blurred Cover" },
            { value: MODE_GRADIENT, label: "Ambient Gradient" },
          ],
          s.bgMode
        )
      )
    );
    g1.appendChild(
      createSettingRow(
        "Background animation",
        "Control background motion smoothness (GPU-accelerated).",
        createSegmentedControl(
          "bgAnimation",
          [
            { value: "off", label: "Off" },
            { value: "subtle", label: "Subtle" },
            { value: "fluid", label: "Fluid" },
          ],
          s.bgAnimation
        )
      )
    );
    g1.appendChild(
      createSettingRow(
        "Background color intensity",
        "Adjust the chromatic presence of colors extracted from the album cover.",
        createSegmentedControl(
          "colorIntensity",
          [
            { value: "sober", label: "Sober" },
            { value: "balanced", label: "Balanced" },
            { value: "vivid", label: "Vivid" },
          ],
          s.colorIntensity
        )
      )
    );
    g1.appendChild(
      createSettingRow(
        "Panel opacity",
        "Lower values let more of the synced background shine through sidebar, Home, and player.",
        createSliderControl("panelOpacity", 18, 65, s.panelOpacity, "%")
      )
    );
    g1.appendChild(
      createSettingRow(
        "Canvas blending (Now Playing)",
        "Softly feather Canvas video edges in the right panel into the ambient background.",
        createToggleControl("canvasBlending", s.canvasBlending)
      )
    );
    section.appendChild(g1);

    // Group 2: Interface & Cleanup
    const g2 = createEl("div", "Chroma-set-group");
    g2.appendChild(createEl("h3", "Chroma-set-group-title", "Interface & Cleanup"));
    g2.appendChild(
      createSettingRow(
        "Hide Podcasts & Audiobooks",
        "Removes podcast shelves, filters, and categories from Home, Search, and Library.",
        createToggleControl("hidePodcasts", s.hidePodcasts)
      )
    );
    g2.appendChild(
      createSettingRow(
        "Dynamic control accents",
        "Apply the active track color to the progress bar, active states, and toggles.",
        createToggleControl("dynamicAccents", s.dynamicAccents)
      )
    );
    const resetBtn = createEl("button", "Chroma-btn-pill", "Reset defaults");
    resetBtn.type = "button";
    resetBtn.addEventListener("click", resetAllSettings);
    g2.appendChild(
      createSettingRow(
        "Reset Chroma settings",
        "Restore all theme options to their defaults without affecting Spotify settings.",
        resetBtn
      )
    );
    section.appendChild(g2);

    // Group 3: Performance & Full Optimization Mode
    const g3 = createEl("div", "Chroma-set-group");
    g3.appendChild(
      createEl("h3", "Chroma-set-group-title", "Performance & Full Optimization Mode")
    );
    g3.appendChild(
      createSettingRow(
        "Full Optimization Mode (Manual)",
        "Disables animations, blur, and backdrop-filter to minimize GPU/CPU usage.",
        createToggleControl("optManual", s.optManual)
      )
    );
    g3.appendChild(
      createSettingRow(
        "Auto-Optimize when minimized / unfocused",
        "Automatically activates after 3s when Spotify loses focus or UI frame rate drops.",
        createToggleControl("optAutoBackground", s.optAutoBackground)
      )
    );

    const watcherAction = createEl("div", "Chroma-watcher-action");
    const watcherBadge = createEl("span", "Chroma-status-badge", "Inactive");
    watcherBadge.id = "Chroma-watcher-status-badge";
    watcherAction.append(watcherBadge, createToggleControl("optAutoWatcher", s.optAutoWatcher));
    g3.appendChild(
      createSettingRow(
        "Auto-Optimize for games & heavy apps (Windows Watcher)",
        "Connects to the local micro-watcher on 127.0.0.1:49173 to detect games and heavy apps.",
        watcherAction
      )
    );

    g3.appendChild(
      createSettingRow(
        "Auto-detect Fullscreen / Gaming apps",
        "Automatically enables optimization whenever a fullscreen game or app is active on Windows.",
        createToggleControl("optDetectFullscreen", s.optDetectFullscreen)
      )
    );

    const procRow = createEl("div", "Chroma-set-row Chroma-set-row-stacked");
    procRow.appendChild(createEl("div", "Chroma-set-label", "Custom process list (.exe)"));
    procRow.appendChild(
      createEl(
        "div",
        "Chroma-set-desc",
        "Whenever any of these executables is running, the Windows Watcher enables Full Optimization Mode."
      )
    );
    procRow.appendChild(buildProcessTagManager());
    g3.appendChild(procRow);

    section.appendChild(g3);
    return section;
  }

  function updateSettingsOptimizationStatus() {
    const optBadge = document.getElementById("Chroma-opt-active-badge");
    if (optBadge) {
      if (state.opt.active) {
        let label = "Optimization Active";
        if (state.opt.app) label = `Optimized (${state.opt.app})`;
        else if (state.opt.reason === "fullscreen") label = "Optimized (Fullscreen)";
        else if (state.opt.reason === "background") label = "Optimized (Background)";
        else if (state.opt.reason === "framedrop") label = "Optimized (Auto FPS)";
        else if (state.opt.reason === "manual") label = "Optimized (Manual)";
        optBadge.textContent = label;
        optBadge.className = "Chroma-status-badge Chroma-status-toggle is-active";
      } else {
        optBadge.textContent = "Full Visual Mode";
        optBadge.className = "Chroma-status-badge Chroma-status-toggle";
      }
    }

    const wBadge = document.getElementById("Chroma-watcher-status-badge");
    if (wBadge) {
      if (!state.settings.optAutoWatcher) {
        wBadge.textContent = "Disabled";
        wBadge.className = "Chroma-status-badge";
      } else if (state.opt.watcherConnected) {
        wBadge.textContent = state.opt.watcherApp
          ? `Connected • ${state.opt.watcherApp}`
          : state.opt.watcherOptimize
          ? "Connected • Fullscreen"
          : "Connected";
        wBadge.className = state.opt.watcherOptimize
          ? "Chroma-status-badge is-active"
          : "Chroma-status-badge is-connected";
      } else {
        wBadge.textContent = "Inactive";
        wBadge.className = "Chroma-status-badge";
      }
    }
  }

  function updateSettingsUILiveValues() {
    const root = document.getElementById("Chroma-settings-root");
    if (!root) return;

    root.querySelectorAll('input[type="checkbox"][data-Chroma-setting]').forEach((el) => {
      const k = el.getAttribute("data-Chroma-setting");
      if (k in state.settings) el.checked = Boolean(state.settings[k]);
    });

    root.querySelectorAll(".Chroma-segmented[data-Chroma-setting]").forEach((wrap) => {
      const k = wrap.getAttribute("data-Chroma-setting");
      const val = state.settings[k];
      wrap.querySelectorAll(".Chroma-seg-btn").forEach((btn) => {
        btn.classList.toggle("is-active", btn.getAttribute("data-value") === val);
      });
    });

    updateSettingsOptimizationStatus();
  }

  function rerenderSettingsSection() {
    const existing = document.getElementById("Chroma-settings-root");
    if (existing) existing.remove();
    injectSettingsSectionIfNeeded();
  }

  function injectSettingsSectionIfNeeded() {
    const pathname = Spicetify.Platform?.History?.location?.pathname || "";
    const existing = document.getElementById("Chroma-settings-root");

    if (pathname !== "/preferences") {
      if (existing) existing.remove();
      return;
    }

    if (existing) return;

    // Locate Spotify's native Settings container
    const firstSettingsRow = document.querySelector(".x-settings-row");
    const settingsContainer =
      document.querySelector(".x-settings-container") ||
      (firstSettingsRow ? firstSettingsRow.closest("div[class]")?.parentElement : null) ||
      document.querySelector('.Root__main-view main .contentSpacing, .Root__main-view main');

    if (!settingsContainer) return;

    const section = buildChromaSettingsSection();
    // Insert cleanly right after the top Settings header (if present) or at top
    const titleEl = settingsContainer.querySelector("h1");
    if (titleEl && titleEl.parentElement && titleEl.parentElement.parentElement === settingsContainer) {
      titleEl.parentElement.insertAdjacentElement("afterend", section);
    } else if (titleEl && titleEl.parentElement === settingsContainer) {
      titleEl.insertAdjacentElement("afterend", section);
    } else {
      settingsContainer.prepend(section);
    }

    updateSettingsOptimizationStatus();
  }

  /* --------------------------------------------------------------------------
   * 8. Complete Podcast & Audiobook Removal (Lightweight Debounced Observer)
   * -------------------------------------------------------------------------- */
  function hideElement(el) {
    if (el && el.getAttribute("data-Chroma-hidden") !== "true") {
      el.setAttribute("data-Chroma-hidden", "true");
    }
  }

  function restoreHiddenPodcastElements() {
    document.querySelectorAll('[data-Chroma-hidden="true"]').forEach((el) => {
      el.removeAttribute("data-Chroma-hidden");
    });
  }

  function hideShelfAndEmptyWrappers(shelf) {
    hideElement(shelf);

    let parent = shelf.parentElement;
    for (let depth = 0; depth < 2 && parent; depth++) {
      if (
        parent.matches(
          'main, [data-testid="home-page"], [data-testid="grid-search-results"], .main-home-content, .contentSpacing, [data-overlayscrollbars-viewport]'
        )
      ) {
        break;
      }

      const children = parent.children;
      let hasVisibleSibling = false;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (
          child.getAttribute("data-Chroma-hidden") !== "true" &&
          !child.hidden &&
          child.style.display !== "none"
        ) {
          hasVisibleSibling = true;
          break;
        }
      }

      if (!hasVisibleSibling) {
        hideElement(parent);
        parent = parent.parentElement;
      } else {
        break;
      }
    }
  }

  function isMarketplaceRoute() {
    const pathname = Spicetify.Platform?.History?.location?.pathname || "";
    return pathname.startsWith("/marketplace");
  }

  function cleanPodcastElements() {
    if (!state.settings.hidePodcasts || isMarketplaceRoute()) return;

    const mainView = document.querySelector(".Root__main-view") || document;

    const chips = mainView.querySelectorAll(
      '[data-encore-id="chip"], button[role="checkbox"], button[role="tab"], [data-testid="home-filters"] button, [data-testid="search-category-card"]'
    );
    for (let i = 0; i < chips.length; i++) {
      const chip = chips[i];
      if (chip.getAttribute("data-Chroma-hidden") === "true") continue;
      const text = (chip.textContent || "").trim();
      if (PODCAST_CHIP_REGEX.test(text)) {
        hideElement(chip.closest("a") || chip);
      }
    }

    const shelves = mainView.querySelectorAll(
      'section[data-testid="component-shelf"], section.main-shelf-shelf, [data-testid="grid-search-results"] section'
    );
    for (let i = 0; i < shelves.length; i++) {
      const shelf = shelves[i];
      if (shelf.getAttribute("data-Chroma-hidden") === "true") continue;

      const heading = shelf.querySelector("h2, h3, [data-encore-id='type']");
      const titleText = (heading?.textContent || "").trim();
      if (titleText && PODCAST_SHELF_REGEX.test(titleText)) {
        hideShelfAndEmptyWrappers(shelf);
        continue;
      }

      const links = shelf.querySelectorAll("a[href]");
      if (links.length > 0) {
        let podcastLinkCount = 0;
        let musicLinkCount = 0;
        for (let j = 0; j < links.length; j++) {
          const href = links[j].getAttribute("href") || "";
          if (PODCAST_HREF_REGEX.test(href)) {
            podcastLinkCount++;
          } else if (/^\/(album|playlist|artist|track|collection\/tracks)\b/i.test(href)) {
            musicLinkCount++;
          }
        }
        if (podcastLinkCount > 0 && musicLinkCount === 0) {
          hideShelfAndEmptyWrappers(shelf);
          continue;
        }
      }

      const cards = shelf.querySelectorAll('[data-testid="card"], .main-card-card');
      if (cards.length > 0) {
        let visibleCards = 0;
        for (let j = 0; j < cards.length; j++) {
          const card = cards[j];
          if (
            card.getAttribute("data-Chroma-hidden") !== "true" &&
            !card.hidden &&
            card.style.display !== "none"
          ) {
            visibleCards++;
            break;
          }
        }
        if (visibleCards === 0) {
          hideShelfAndEmptyWrappers(shelf);
        }
      }
    }

    const podcastLinks = mainView.querySelectorAll(
      'a[href^="/show/"], a[href^="/episode/"], a[href^="/audiobook/"], a[href="/collection/episodes"]'
    );
    for (let i = 0; i < podcastLinks.length; i++) {
      const link = podcastLinks[i];
      if (link.closest("#marketplace-readme, .marketplace-grid")) continue;

      const container =
        link.closest('[data-testid="card"]') ||
        link.closest(".main-card-card") ||
        link.closest('[role="listitem"]') ||
        link.closest('[data-testid="herocard-click-handler"]')?.parentElement;

      if (container) hideElement(container);
    }

    const banners = mainView.querySelectorAll(
      '[data-testid="billboard"], [data-testid="home-banner"], [data-testid="promo-banner"]'
    );
    for (let i = 0; i < banners.length; i++) {
      const banner = banners[i];
      if (banner.getAttribute("data-Chroma-hidden") === "true") continue;
      const hasPodcastLink = banner.querySelector(
        'a[href^="/show/"], a[href^="/episode/"], a[href^="/audiobook/"]'
      );
      if (hasPodcastLink || PODCAST_SHELF_REGEX.test(banner.textContent || "")) {
        hideElement(banner);
      }
    }
  }

  function startDOMObserver() {
    let scheduled = false;
    let timerId = null;

    const schedulePass = () => {
      if (scheduled) return;
      scheduled = true;
      // Lightweight debounce to avoid layout thrashing during fast scroll
      const delay = state.opt.active ? 750 : 350;
      timerId = window.setTimeout(() => {
        scheduled = false;
        window.requestAnimationFrame(() => {
          cleanPodcastElements();
          injectSettingsSectionIfNeeded();
        });
      }, delay);
    };

    const observer = new MutationObserver((mutations) => {
      for (let i = 0; i < mutations.length; i++) {
        const added = mutations[i].addedNodes;
        for (let j = 0; j < added.length; j++) {
          if (added[j].nodeType === 1) {
            schedulePass();
            return;
          }
        }
      }
    });

    // Observe only main view (excludes now-playing timer ticks, canvas video, and tooltips)
    const mainTarget = document.querySelector(".Root__main-view") || document.querySelector(".Root__top-container") || document.body;
    observer.observe(mainTarget, { childList: true, subtree: true });

    if (Spicetify.Platform?.History?.listen) {
      Spicetify.Platform.History.listen(() => {
        injectSettingsSectionIfNeeded();
        schedulePass();
        window.setTimeout(injectSettingsSectionIfNeeded, 220);
      });
    }

    cleanPodcastElements();
    injectSettingsSectionIfNeeded();

    return () => {
      if (timerId) window.clearTimeout(timerId);
      observer.disconnect();
    };
  }

  /* --------------------------------------------------------------------------
   * 9. Bootstrap
   * -------------------------------------------------------------------------- */
  function init() {
    if (
      typeof Spicetify === "undefined" ||
      !Spicetify.Player ||
      !Spicetify.Platform ||
      (!Spicetify.LocalStorage && typeof window.localStorage === "undefined") ||
      !document.querySelector(".Root__top-container")
    ) {
      window.setTimeout(init, 250);
      return;
    }

    // Load persisted user settings FIRST before mounting UI or observers
    state.settings = loadSettings();
    applySettingsToDOM();

    mountBackgroundLayer();
    registerToggleControls();
    startDOMObserver();
    startBackgroundAndBlurDetector();
    startLightweightFpsSafeguard();
    startWatcherPolling();
    recomputeOptimizationState();

    hydrateInitialTrack();
    Spicetify.Player.addEventListener("songchange", syncWithCurrentTrack);
    Spicetify.Player.addEventListener("onplaypause", syncWithCurrentTrack);
    if (Spicetify.Platform?.PlayerAPI?._events?.addListener) {
      try {
        Spicetify.Platform.PlayerAPI._events.addListener("update", syncWithCurrentTrack);
      } catch (_) {
        // Optional
      }
    }
  }

  init();
})();
