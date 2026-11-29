const fs = require('fs');
const path = require('path');

let configPath = null;
let config = null;

const DEFAULT_CONFIG = {
  libraryPath: null,
  salt: null,          // hex
  verifier: null,      // { iv, tag, data } hex
  settings: {
    slideshowInterval: 5,  // seconds
    slideshowTransition: 'cut', // 'cut' | 'fade'
    slideshowFilter: 'all',     // 'all' | 'image' | 'video'
    slideshowLoopMode: 'count', // 'count' | 'dynamic' | 'condition'
    slideshowLoopCount: 1,      // plays per video/GIF in 'count' mode
    slideshowLoopDuration: 30,  // seconds threshold in 'condition' mode
    similarThreshold: 5,
    moveOnImport: true,
    displayMode: 'contain', // 'contain' 原分辨率 | 'fit' 适应屏幕 | 'fill' 纵向填充
  },
};

function init(app) {
  const userData = app.getPath('userData');
  configPath = path.join(userData, 'config.json');
  if (fs.existsSync(configPath)) {
    try {
      config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    } catch {
      config = { ...DEFAULT_CONFIG };
    }
  } else {
    config = { ...DEFAULT_CONFIG };
  }
  // ensure settings defaults
  config.settings = { ...DEFAULT_CONFIG.settings, ...(config.settings || {}) };
  if (config.settings.displayMode === 'stretch') config.settings.displayMode = 'fill';
}

function get() {
  return config;
}

function save() {
  if (!configPath) return;
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
}

function isFirstRun() {
  return !config.salt || !config.verifier || !config.libraryPath;
}

function setSetup({ libraryPath, salt, verifier }) {
  config.libraryPath = libraryPath;
  config.salt = salt;
  config.verifier = verifier;
  save();
}

function updateSettings(settings) {
  config.settings = { ...config.settings, ...settings };
  save();
}

function getConfigPath() {
  return configPath;
}

module.exports = {
  init,
  get,
  save,
  isFirstRun,
  setSetup,
  updateSettings,
  getConfigPath,
  DEFAULT_CONFIG,
};
