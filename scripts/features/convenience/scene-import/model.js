import { decodePart } from "../../../utils/file-picker-scan.js";
import { t } from "./preferences.js";

export function imageFileName(path) {
    return decodePart(path.split(/[?#]/, 1)[0].split("/").at(-1));
}

export function imageName(path) {
    const file = imageFileName(path);
    return file.replace(/\.[^.]+$/, "").replaceAll("_", " ").replace(/\s+/g, " ").trim() || file;
}

export function sceneData(image, size, preset, { name, folder }) {
    const Scene = CONFIG.Scene.documentClass;
    const level = Scene.metadata.defaultLevelId;
    return {
        name, folder, ...size, active: false,
        padding: preset.padding,
        navigation: preset.navigation,
        tokenVision: preset.tokenVision,
        grid: { ...preset.grid },
        fog: { mode: preset.fogMode },
        environment: {
            darknessLevel: preset.darknessLevel,
            darknessLock: preset.darknessLock,
            globalLight: {
                enabled: preset.globalLight,
                darkness: { min: 0, max: preset.globalLightThreshold ?? 1 }
            }
        },
        initialLevel: level,
        levels: [{
            _id: level,
            name: game.i18n.localize(foundry.documents.Level.metadata.label),
            background: { src: image.path, color: preset.backgroundColor }
        }]
    };
}

function imageSize(path, signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const img = new Image();
        const finish = (error, size) => {
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
            img.onload = img.onerror = null;
            if (error) {
                img.removeAttribute("src");
                reject(error);
            } else resolve(size);
        };
        const abort = () => finish(signal.reason);
        const timer = setTimeout(() => finish(new Error(t("ImageTimeout"))), 15000);
        signal.addEventListener("abort", abort, { once: true });
        img.onload = () => {
            const width = img.naturalWidth;
            const height = img.naturalHeight;
            if (width && height) finish(null, { width, height });
            else finish(new Error(t("ImageDimensions")));
        };
        img.onerror = () => finish(new Error(t("ImageLoad")));
        img.src = path;
    });
}

function folderDepth(folder) {
    let depth = 0;
    for (; folder; folder = folder.folder) depth++;
    return depth;
}

async function destination(parts, parent, cache, signal, { create = false } = {}) {
    const available = CONST.FOLDER_MAX_DEPTH - folderDepth(parent);
    if (available <= 0) return parent?.id ?? null;
    for (let i = 0; i < Math.min(parts.length, available); i++) {
        signal.throwIfAborted();
        const name = i === available - 1 ? parts.slice(i).join(" / ") : parts[i];
        const id = parent?.id ?? null;
        const key = JSON.stringify([id, name]);
        let folder = cache.get(key);
        if (!folder) {
            folder = game.folders.find(f => f.type === "Scene" && f.name === name && (f.folder?.id ?? null) === id);
            if (!folder && !create) return undefined;
            folder ??= await CONFIG.Folder.documentClass.create({ name, type: "Scene", folder: id });
            if (!folder) throw new Error(t("FolderCancelled"));
            cache.set(key, folder);
        }
        parent = folder;
    }
    return parent?.id ?? null;
}

let writing = false;

export async function importImages(images, options, { signal, onProgress, measure = imageSize }) {
    if (writing) throw new Error(t("ConcurrentImport"));
    writing = true;
    const results = { created: 0, skipped: 0, failures: [] };
    try {
        const cache = new Map();
        const parent = options.folder ? game.folders.get(options.folder) : null;
        if (options.folder && parent?.type !== "Scene") throw new Error(t("MissingFolder"));
        const key = (folder, path) => JSON.stringify([folder ?? null, path]);
        const existing = new Set(game.scenes.contents.map(scene => key(scene.folder?.id, scene.initialLevel?.background?.src)));
        for (const [index, image] of images.entries()) {
            if (signal.aborted) break;
            try {
                const parts = options.root ? [options.root, ...image.relative] : image.relative;
                let folder = await destination(parts, parent, cache, signal);
                signal.throwIfAborted();
                if (folder !== undefined && existing.has(key(folder, image.path))) {
                    results.skipped++;
                } else {
                    const size = await measure(image.path, signal);
                    signal.throwIfAborted();
                    if (folder === undefined) folder = await destination(parts, parent, cache, signal, { create: true });
                    signal.throwIfAborted();
                    const scene = await CONFIG.Scene.documentClass.create(sceneData(image, size, options.preset, {
                        name: `${options.prefix}${image.name}${options.suffix}`.trim(), folder
                    }), { renderSheet: false });
                    if (!scene) throw new Error(t("SceneCancelled"));
                    existing.add(key(folder, image.path));
                    results.created++;
                }
            } catch (error) {
                if (signal.aborted) break;
                results.failures.push({ path: image.path, error });
            }
            onProgress(index + 1);
        }
        return results;
    } finally {
        writing = false;
    }
}

