import { MODULE_ID } from "../../../constants.js";
import { defineSocketHandler, getSocket } from "../../../core/socket.js";
import { pollInterval } from "./model.js";
import { MusicSession } from "./session.js";
import { createRecoverySound } from "./recovery.js";
import { escapeHTML } from "../../../utils/html.js";
import { MusicSeeker, requestMusicSeek } from "./seek.js";

export const MUSIC_HOOK = `${MODULE_ID}.musicControlChanged`;
export const t = key => game.i18n.localize(`LAZOPT.Features.musicControl.UI.${key}`);
export const tSeek = key => game.i18n.localize(`LAZOPT.Features.musicSeek.UI.${key}`);
const seekEnabled = () => game.settings.get(MODULE_ID, "musicSeek.enabled");
let session = null;
let timer = null;
let seeker = null;

function config() {
    const get = key => game.settings.get(MODULE_ID, `musicControl.${key}`);
    return { enabled: get("enabled"), monitor: get("monitor"), autoRecover: get("autoRecover"), interval: get("interval") };
}

defineSocketHandler("musicProbe", function (data) {
    session?.receive(this.socketdata?.userId, data);
});
defineSocketHandler("musicReport", function (data) {
    session?.accept(this.socketdata?.userId, data);
});

/** Регистрируется один раз, включая игроков: gmOnly скрывает лишь управляющую фичу. */
export function installMusicControl() {
    const onSetting = setting => {
        if (setting.key.startsWith(`${MODULE_ID}.musicControl.`)) syncMusicControl();
        if (setting.key === `${MODULE_ID}.musicSeek.enabled`) syncMusicSeek();
    };
    // Первое сохранение мировой настройки создаёт Setting; updateSetting тогда не вызывается.
    Hooks.on("createSetting", onSetting);
    Hooks.on("updateSetting", onSetting);
    Hooks.on("updatePlaylistSound", (document, changes, options, userId) => {
        if (["playing", "pausedTime", "path", "channel", "repeat"].some(key => key in changes)) {
            session?.invalidate(document);
            seeker?.invalidate(document);
        }
        void seeker?.apply(document, changes, options, userId);
    });
    Hooks.on("deletePlaylistSound", document => { session?.invalidate(document); seeker?.invalidate(document); });
    Hooks.on("deletePlaylist", playlist => {
        for (const document of playlist.sounds) { session?.invalidate(document); seeker?.invalidate(document); }
    });
    Hooks.on("userConnected", (user, connected) => {
        if (!connected) session?.removePeer(user.id);
        Hooks.callAll(MUSIC_HOOK);
    });
    Hooks.on("updatePlaylist", (playlist, changes, options) => {
        if (options?.forceSync || "channel" in changes || "mode" in changes) {
            for (const document of playlist.sounds) { session?.invalidate(document); seeker?.invalidate(document); }
        } else if (Array.isArray(changes.sounds)) {
            // Ядро запускает треки также через update родительского плейлиста.
            for (const change of changes.sounds) {
                if (!["playing", "pausedTime", "path", "channel", "repeat"].some(key => key in change)) continue;
                const document = playlist.sounds.get(change._id);
                if (document) { session?.invalidate(document); seeker?.invalidate(document); }
            }
        }
    });
    Hooks.on("socketlib.ready", () => session?.poll());
}

export function syncMusicControl() {
    if (!game.ready) return;
    session?.stop();
    session = null;
    clearInterval(timer);
    timer = null;
    const settings = config();
    if (settings.enabled && (settings.monitor || settings.autoRecover)) {
        session = new MusicSession({
            id: foundry.utils.randomID(), config,
            user: () => game.user, users: () => [...game.users], playlists: () => game.playlists,
            audio: () => game.audio, now: () => performance.now(), serverNow: () => game.time.serverTime,
            createSound: document => createRecoverySound(document, game.audio),
            isSeeking: document => seeker?.busy(document),
            send: (handler, userId, data) => {
                const socket = getSocket();
                if (!socket) return;
                return socket.executeForUsers(handler, [userId], data);
            },
            changed: () => Hooks.callAll(MUSIC_HOOK),
            warn: (user, problems) => ui.notifications.warn(game.i18n.format("LAZOPT.Features.musicControl.UI.Warning", {
                user: escapeHTML(user.name), status: escapeHTML([...new Set(problems.map(row => t(row.status)))].join(", ")),
                tracks: escapeHTML(problems.map(row => game.playlists.get(row.playlistId)?.sounds.get(row.soundId)?.name ?? "").filter(Boolean).join(", "))
            })),
            error: error => console.warn("Laziriti Optimization | Music control", error)
        });
        // Игрокам собственный таймер не нужен: замеры запускает запрос ГМа.
        if (game.user.isGM) {
            timer = setInterval(() => session?.poll(), pollInterval(settings));
            session.poll();
        }
    }
    Hooks.callAll(MUSIC_HOOK);
}

/** Независимый приёмник: контроль музыки не включает и не выключает перемотку. */
export function syncMusicSeek() {
    if (!game.ready) return;
    if (!seekEnabled()) {
        seeker?.stop();
        return;
    }
    seeker ??= new MusicSeeker({
        enabled: seekEnabled, users: () => [...game.users], audio: () => game.audio,
        exists: document => game.playlists.get(document.parent.id)?.sounds.get(document.id) === document,
        now: () => game.time.serverTime,
        changed: document => { session?.invalidate(document); Hooks.callAll(MUSIC_HOOK); },
        error: error => {
            console.warn("Laziriti Optimization | Music seek", error);
            if (game.user.isGM) ui.notifications.warn(tSeek("SeekFailed"));
        }
    });
    seeker.start();
}

export function musicView() { return session?.view() ?? []; }
export function musicPollInterval() { return pollInterval(config()); }
export function checkMusic() { session?.poll(); }
export function retryMusic(userId, key) { session?.poll(userId, key); }
export function seekMusic(document, position) {
    return requestMusicSeek(document, position, {
        enabled: seekEnabled, user: () => game.user, now: () => game.time.serverTime
    }).catch(error => {
        console.warn("Laziriti Optimization | Music seek", error);
        ui.notifications.warn(tSeek("SeekFailed"));
    });
}
