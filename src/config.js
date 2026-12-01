// %APPDATA%\Genshin Map Overlay\settings.json
const fs = require('fs');
const path = require('path');

const DEFAULT_PROFILE_PREFERENCES = Object.freeze({
  enabledTypes: Object.freeze(['o5', 'o6', 'o141', 'o194', 'o403', 'o508', 'o626', 'o694', 'o833']),
  hideFound: false,
});

const DEFAULTS = {
  hotkeys: {
    toggleOverlay: 'F7',
    togglePanel: 'F8',
    toggleFound: 'F9',
    cycleOpacity: 'F10',
    // nur aktiv, solange ein Marker in der Nähe angeboten wird
    markNearby: 'Alt+E',
  },
  hotkeysEnabled: true,
  active: true,
  // Beim Start fragen, mit welchem Profil (eigene Fundliste) gespielt wird
  askProfile: true,
  // null = Setup bzw. Windows-Sprache
  language: null,
  // Oculi. Teleporter/Statuen nicht, die zeigt die Ingame-Karte schon
  enabledTypes: [...DEFAULT_PROFILE_PREFERENCES.enabledTypes],
  hideFound: DEFAULT_PROFILE_PREFERENCES.hideFound,
  // false: Overlay fehlt in Aufnahmen, stört so auch den Tracker nicht
  showInCaptures: false,
  // Marker auf der Minimap (Weltansicht), aus: nur für 16:9 geprüft, an im Panel unter Einstellungen.
  // „In der Nähe“-Hinweis bis zu so vielen Kartenpixeln (z13)
  minimap: false,
  nearbyRadius: 7,
  opacity: 1,
  opacitySteps: [1, 0.75, 0.5],
  markerSize: 26,
  displayId: null,
  // 10 bis 13 Grobsuche, 14 für nah gezoomte Ansichten
  referenceLevels: [10, 11, 12, 13, 14],
  trackingFps: 15,
  searchIntervalMs: 500,
  // Leer = über HoYoPlay suchen
  genshinPath: '',
  // Eigener Datenserver (server/). Leer = direkt von der externen Quelle
  serverUrl: 'https://genshin-map-overlay.pages.dev',
};

function filePath() {
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'settings.json');
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function normalize(raw) {
  const cfg = { ...DEFAULTS, ...raw, hotkeys: { ...DEFAULTS.hotkeys, ...(raw && raw.hotkeys) } };
  cfg.opacity = clamp(cfg.opacity, 0.2, 1, DEFAULTS.opacity);
  if (!Array.isArray(cfg.opacitySteps) || !cfg.opacitySteps.length) cfg.opacitySteps = DEFAULTS.opacitySteps;
  cfg.opacitySteps = cfg.opacitySteps.map((v) => clamp(v, 0.2, 1, 1));
  cfg.markerSize = clamp(cfg.markerSize, 14, 48, DEFAULTS.markerSize);
  cfg.nearbyRadius = clamp(cfg.nearbyRadius, 1, 30, DEFAULTS.nearbyRadius);
  cfg.trackingFps = clamp(cfg.trackingFps, 1, 30, DEFAULTS.trackingFps);
  cfg.searchIntervalMs = clamp(cfg.searchIntervalMs, 100, 5000, DEFAULTS.searchIntervalMs);
  if (!Array.isArray(cfg.enabledTypes)) cfg.enabledTypes = DEFAULTS.enabledTypes;
  if (!Array.isArray(cfg.referenceLevels) || !cfg.referenceLevels.every((z) => z >= 10 && z <= 15)) {
    cfg.referenceLevels = DEFAULTS.referenceLevels;
  }
  return cfg;
}

function load({ preserveMalformed = false } = {}) {
  try {
    return normalize(JSON.parse(fs.readFileSync(filePath(), 'utf8')));
  } catch {
    // Fehlt oder kaputt → mit Standardwerten neu anlegen
    const cfg = normalize({});
    if (!preserveMalformed) save(cfg);
    return cfg;
  }
}

// Create on explicit open, after migration has had a chance to preserve legacy
// files. Exclusive creation keeps existing (including malformed) bytes intact.
function ensureFile() {
  const file = filePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, '{}', { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return file;
}

// Nur Abweichungen speichern, damit neue Standardwerte bei Updates greifen
function save(cfg) {
  const out = {};
  for (const [key, value] of Object.entries(cfg)) {
    if (key === 'hotkeys') {
      const changed = Object.entries(value).filter(([name, accelerator]) => DEFAULTS.hotkeys[name] !== accelerator);
      if (changed.length) out.hotkeys = Object.fromEntries(changed);
    } else if (JSON.stringify(value) !== JSON.stringify(DEFAULTS[key])) {
      out[key] = value;
    }
  }
  const file = filePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
}

module.exports = { load, save, filePath, ensureFile, DEFAULTS, DEFAULT_PROFILE_PREFERENCES };
