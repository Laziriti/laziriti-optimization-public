export const MODES = {
    set: { min: 0, max: 100, initial: 50, presets: [10, 25, 40, 50, 75, 100] },
    relative: { min: -100, max: 200, initial: -50, presets: [-75, -50, -25, 25, 50, 100] },
    offset: { min: -100, max: 100, initial: -15, presets: [-30, -15, -5, 5, 15, 30] }
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function normalizeValue(mode, value) {
    const { min, max } = MODES[mode];
    return clamp(Math.round(value), min, max);
}

export function targetPercent(mode, value, current) {
    if (mode === "set") return normalizeValue(mode, value);
    const change = normalizeValue(mode, value);
    const target = mode === "relative" ? Math.round(current * (1 + change / 100)) : current + change;
    return clamp(target, 0, 100);
}

export function resolveAudioTarget(uuid) {
    // Вкладка музыки работает с документами мира.
    if (typeof uuid !== "string" || !/^(?:Folder\.[^.]+|Playlist\.[^.]+(?:\.PlaylistSound\.[^.]+)?)$/.test(uuid)) {
        return null;
    }
    const doc = foundry.utils.fromUuidSync(uuid);
    if (doc?.uuid !== uuid) return null;
    if (doc.documentName === "Folder" && doc.type === "Playlist") return doc;
    if (doc.documentName === "Playlist" || doc.documentName === "PlaylistSound") return doc;
    return null;
}

export function collectTargets({ playlists, documents, channels, onlyPlaying }) {
    const sounds = new Map();
    const visitedPlaylists = new Set();
    const visitedFolders = new Set();
    const addPlaylist = playlist => {
        if (visitedPlaylists.has(playlist.uuid)) return;
        visitedPlaylists.add(playlist.uuid);
        for (const sound of playlist.sounds) sounds.set(sound.uuid, sound);
    };
    const addFolder = folder => {
        if (visitedFolders.has(folder.uuid)) return;
        visitedFolders.add(folder.uuid);
        for (const playlist of folder.contents) addPlaylist(playlist);
        for (const child of folder.getSubfolders()) addFolder(child);
    };

    for (const playlist of playlists) addPlaylist(playlist);
    for (const doc of documents) {
        if (doc.documentName === "Folder") addFolder(doc);
        else if (doc.documentName === "Playlist") addPlaylist(doc);
        else sounds.set(doc.uuid, doc);
    }

    const counts = Object.fromEntries(Object.keys(CONST.AUDIO_CHANNELS).map(channel => [channel, 0]));
    const filtered = [];
    for (const sound of sounds.values()) {
        if (onlyPlaying && !sound.playing) continue;
        const channel = sound.channel || sound.parent.channel || "music";
        if (!Object.hasOwn(counts, channel)) continue;
        counts[channel]++;
        if (channels.has(channel)) filtered.push(sound);
    }
    return { sounds: filtered, counts };
}

export function planVolumeUpdates(sounds, mode, value) {
    const updates = new Map();
    let count = 0;
    if (!Number.isFinite(value) || (mode !== "set" && normalizeValue(mode, value) === 0)) {
        return { updates: [], count };
    }

    const { inputToVolume, volumeToInput } = foundry.audio.AudioHelper;
    for (const sound of sounds) {
        const current = mode === "set" ? 0 : Math.round(volumeToInput(sound.volume) * 100);
        const target = targetPercent(mode, value, current);
        // Сравниваем с тем значением, которое действительно запишет схема Foundry.
        const volume = sound.schema.getField("volume").clean(inputToVolume(target / 100));
        if (volume === sound.volume) continue;
        const playlistId = sound.parent.id;
        if (!updates.has(playlistId)) updates.set(playlistId, { _id: playlistId, sounds: [] });
        updates.get(playlistId).sounds.push({ _id: sound.id, volume });
        count++;
    }
    return { updates: Array.from(updates.values()), count };
}
