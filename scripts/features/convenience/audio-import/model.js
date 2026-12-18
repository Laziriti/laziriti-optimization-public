import { MODULE_ID } from "../../../constants.js";
import { decodePart } from "../../../utils/file-picker-scan.js";

export { pickerPath, scanMediaFolders as scanAudioFolders } from "../../../utils/file-picker-scan.js";

const PATH_FLAG = "audioImportPath";
const SOUND_BATCH_SIZE = 100;

export function trackName(path, clean) {
    const file = path.split(/[?#]/, 1)[0].split("/").filter(Boolean).at(-1) ?? path;
    const original = decodePart(file).replace(/\.[^.]+$/, "") || decodePart(file);
    if (!clean) return original;
    return original.replace(/[_-]+/g, " ").trim().replace(/\s+/g, " ")
        .replace(/(^|\s)\S/g, letter => letter.toUpperCase()) || original;
}

function getPathKey(scan, relative) {
    return JSON.stringify([scan.source, scan.bucket, scan.base, relative]);
}

async function getFolder(name, key, parent, signal) {
    signal.throwIfAborted();
    const folders = game.folders.filter(folder => folder.type === "Playlist" && (folder.folder?.id ?? null) === parent);
    const exact = folders.find(folder => folder.getFlag(MODULE_ID, PATH_FLAG) === key);
    if (exact) return exact;
    const legacy = folders.find(folder => folder.name === name && !folder.getFlag(MODULE_ID, PATH_FLAG));
    return legacy ?? await CONFIG.Folder.documentClass.create({
        name, type: "Playlist", folder: parent,
        flags: { [MODULE_ID]: { [PATH_FLAG]: key } }
    });
}

async function resolveFolder(relative, scan, fallbackName, cache, signal) {
    let parent = null;
    const depth = Math.min(CONST.FOLDER_MAX_DEPTH, relative.length + 1);
    for (let level = 0; level < depth; level++) {
        const end = level === depth - 1 ? relative.length : level;
        const key = getPathKey(scan, relative.slice(0, end));
        let folder = cache.get(key);
        if (!folder) {
            const name = level === 0 ? `🎵 ${scan.base.at(-1) ?? scan.bucket ?? fallbackName}`
                : relative.slice(level - 1, end).join(" / ");
            folder = await getFolder(name, key, parent, signal);
            if (!folder) throw new Error("Folder creation was cancelled");
            cache.set(key, folder);
        }
        parent = folder.id;
    }
    return parent;
}

let importing = false;

export async function importAudioFolders(scan, settings, { signal, onProgress, onWritten, fallbackName }) {
    // Блокировка также действует, пока закрытое окно ждёт ответа на последнюю запись.
    if (importing) return null;
    importing = true;
    try {
        const volume = foundry.audio.AudioHelper.inputToVolume(settings.volume);
        const stats = { created: 0, updated: 0, added: 0, skipped: 0 };
        const cache = new Map();
        const selected = scan.entries.filter(entry => entry.selected);
        for (const [index, entry] of selected.entries()) {
            signal.throwIfAborted();
            const name = entry.relative.at(-1) ?? scan.base.at(-1) ?? scan.bucket ?? fallbackName;
            onProgress(name, index, selected.length);
            const key = getPathKey(scan, entry.relative);
            let playlist = game.playlists.find(list => list.getFlag(MODULE_ID, PATH_FLAG) === key);
            let folder;
            if (!playlist) {
                folder = await resolveFolder(entry.relative.slice(0, -1), scan, fallbackName, cache, signal);
                const paths = new Set(entry.paths);
                // Подхватываем импорт макроса по папке, имени и хотя бы одному совпавшему файлу.
                playlist = game.playlists.find(list => list.name === name && list.folder?.id === folder
                    && !list.getFlag(MODULE_ID, PATH_FLAG) && list.sounds.some(sound => paths.has(sound.path)));
            }
            const existing = new Set(playlist?.sounds.map(sound => sound.path));
            const pending = entry.paths.filter(path => !existing.has(path));
            stats.skipped += entry.paths.length - pending.length;
            if (!pending.length) continue;

            const isNew = !playlist;
            for (let offset = 0; offset < pending.length; offset += SOUND_BATCH_SIZE) {
                signal.throwIfAborted();
                const sounds = pending.slice(offset, offset + SOUND_BATCH_SIZE).map(path => ({
                    path, name: trackName(path, settings.cleanNames), channel: settings.channel,
                    volume, repeat: settings.repeat, fade: settings.fade
                }));
                if (!playlist) {
                    playlist = await CONFIG.Playlist.documentClass.create({
                        name, folder, sounds, mode: settings.mode, channel: settings.channel,
                        fade: settings.fade || null, flags: { [MODULE_ID]: { [PATH_FLAG]: key } }
                    });
                    if (playlist?.sounds.size !== sounds.length) throw new Error("Playlist creation was incomplete");
                } else {
                    const created = await playlist.createEmbeddedDocuments("PlaylistSound", sounds);
                    if (created.length !== sounds.length) throw new Error("Track creation was incomplete");
                }
                stats.added += sounds.length;
                onWritten?.(stats.added);
            }
            stats[isNew ? "created" : "updated"]++;
        }
        return stats;
    } finally {
        importing = false;
    }
}
