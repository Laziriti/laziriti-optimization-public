import { MODULE_ID } from "../../../constants.js";

export const I18N_KEY = "LAZOPT.Features.sceneImport";
export const t = (key, data) => data ? game.i18n.format(`${I18N_KEY}.UI.${key}`, data)
    : game.i18n.localize(`${I18N_KEY}.UI.${key}`);

const STORAGE = `${MODULE_ID}.sceneImport.preferences`;
const presetDefaults = {
    backgroundColor: "#222222", padding: 0.1, grid: { type: 1, size: 100 },
    tokenVision: true, fogMode: 1, navigation: true, globalLight: false,
    globalLightThreshold: null, darknessLevel: 0, darknessLock: false
};

export function builtins() {
    const entries = {
        backdrops: { backgroundColor: "#000000", padding: 0, grid: { type: 0, size: 100 },
            tokenVision: false, fogMode: 0, navigation: false },
        default: {},
        bright: { backgroundColor: "#ffffff", padding: 0.05, grid: { type: 0, size: 100 },
            tokenVision: false, fogMode: 0, globalLight: true, globalLightThreshold: 0.5 },
        dungeon: { backgroundColor: "#0a0a0a", grid: { type: 1, size: 70 }, darknessLevel: 0.75, darknessLock: true }
    };
    return Object.fromEntries(Object.entries(entries).map(([id, preset]) => [id, {
        ...presetDefaults, ...preset, label: t(`Presets.${id}.Name`), desc: t(`Presets.${id}.Hint`), builtin: true
    }]));
}

function read(key) {
    try { return JSON.parse(localStorage.getItem(key)); }
    catch { return null; }
}

export function normalizePreset(preset) {
    const fraction = (value, max, fallback) => Number.isFinite(value) ? Math.max(0, Math.min(max, value)) : fallback;
    const choice = (value, choices, fallback) => Object.values(choices).includes(value) ? value : fallback;
    const gridType = choice(preset.grid?.type, CONST.GRID_TYPES, 1);
    const size = preset.grid?.size;
    const fogMode = choice(preset.fogMode, CONST.FOG_EXPLORATION_MODES, preset.fogExploration === false ? 0 : 1);
    return {
        label: typeof preset.label === "string" ? preset.label.trim() : "",
        desc: typeof preset.desc === "string" ? preset.desc.trim() : "",
        backgroundColor: /^#[0-9a-f]{6}$/i.test(preset.backgroundColor) ? preset.backgroundColor : "#222222",
        padding: Math.round(fraction(preset.padding, 0.5, 0.1) * 20) / 20,
        grid: { type: gridType, size: Number.isSafeInteger(size) && size >= CONST.GRID_MIN_SIZE ? size : 100 },
        tokenVision: preset.tokenVision !== false, fogMode,
        navigation: preset.navigation !== false, globalLight: preset.globalLight === true,
        globalLightThreshold: fraction(preset.globalLightThreshold, 1, null),
        darknessLevel: fraction(preset.darknessLevel, 1, 0), darknessLock: preset.darknessLock === true
    };
}

export function loadPreferences() {
    const current = read(STORAGE);
    const saved = current ?? read("massImportScenes") ?? {};
    const rawPresets = current ? current.presets : read("massImportScenes_userPresets");
    const defaults = builtins();
    const presets = Object.fromEntries(Object.entries(rawPresets ?? {})
        .filter(([id, value]) => !Object.hasOwn(defaults, id) && value && typeof value === "object")
        .map(([id, value]) => [id, normalizePreset(value)]).filter(([, value]) => value.label));
    const preset = saved.preset ?? saved.selectedPreset;
    const sources = game.data.files.storages;
    const source = sources.includes(saved.source) ? saved.source : sources.includes("data") ? "data" : sources[0];
    return {
        source, bucket: source === "s3" && typeof saved.bucket === "string" ? saved.bucket : null,
        path: typeof (saved.path ?? saved.folderPath) === "string" ? saved.path ?? saved.folderPath : "",
        preset: Object.hasOwn(defaults, preset) || Object.hasOwn(presets, preset) ? preset : "backdrops",
        recursive: (saved.recursive ?? saved.recursiveImport) === true,
        prefix: typeof (saved.prefix ?? saved.namePrefix) === "string" ? saved.prefix ?? saved.namePrefix : "",
        suffix: typeof (saved.suffix ?? saved.nameSuffix) === "string" ? saved.suffix ?? saved.nameSuffix : "",
        presets
    };
}

export function savePreferences(prefs) {
    localStorage.setItem(STORAGE, JSON.stringify(prefs));
}
