import { bounded, startSound } from "./recovery.js";

export const SEEK_OPTION = "lazoptMusicSeek";
export const playbackPosition = sound => sound?.element ? sound.element.currentTime : sound?.currentTime;
export const seekable = document => Boolean(document?.playing && document.sound?.loaded && !document.sound.failed
    && Number.isFinite(document.sound.duration) && document.sound.duration > 0);

export function seekOffset(position, duration, elapsed = 0, repeat = false) {
    if (!Number.isFinite(position) || position < 0 || !Number.isFinite(duration) || duration <= 0) return null;
    const offset = position + Math.max(0, elapsed) / 1000;
    return repeat ? offset % duration : Math.min(offset, Math.max(0, duration - .05));
}

/** Одинаковая позиция распространяется штатным обновлением документа, включая другие окна ГМа. */
export async function requestMusicSeek(document, position, { enabled, user, now }) {
    if (!enabled() || !user().isGM || !seekable(document)) return false;
    const offset = seekOffset(position, document.sound.duration);
    if (offset === null) return false;
    await document.update({ pausedTime: offset }, { diff: false, [SEEK_OPTION]: { at: now() } });
    return true;
}

/** Перезапускает тот же Sound: сохраняет обработчики окончания и не меняет громкость канала. */
export async function seekPlayback(document, command, { current, now, audio, interruption = { track: null } }) {
    const sound = document.sound;
    if (!current() || !sound || sound.failed || audio().locked) return false;
    if (!sound.loaded) await bounded(sound.load(), 15000);
    if (!current() || !sound.loaded || sound.failed || document.sound !== sound) return false;
    if (sound.context?.state !== "running") return false;
    document._cancelFadeOut();
    clearTimeout(document._preloadTimer);
    interruption.track = { sound, path: document.path, channel: document.channel };
    await bounded(sound.stop({ fade: 0 }), 5000);
    if (!current() || document.sound !== sound) return false;
    // stop() ядра выгружает HTMLMediaElement потока; буфер остаётся загруженным.
    if (!sound.loaded) await bounded(sound.load(), 15000);
    if (!current() || document.sound !== sound || !sound.loaded || sound.failed) return false;
    const offset = seekOffset(command.position, sound.duration, now() - command.at, document.repeat);
    if (offset === null) return false;
    await startSound(sound, { offset, loop: document.repeat, volume: document.volume, fade: 0 });
    interruption.track = null;
    // _onStart ядра повторно запускает fade-in; при перемотке он не нужен.
    if (current()) await sound.fade?.(document.volume, { duration: 0 });
    return current();
}

/** Последняя команда побеждает; пауза, смена трека и отключение отменяют незавершённую работу. */
export class MusicSeeker {
    states = new Map();
    alive = true;
    constructor(env) { this.env = env; }

    start() { this.alive = true; }

    invalidate(document) {
        const state = this.states.get(document);
        if (state) state.cancelled = true;
    }

    busy(document) { return Boolean(this.states.get(document)?.busy); }

    apply(document, changes, options, senderId) {
        const data = options?.[SEEK_OPTION];
        if (!this.alive || !this.env.enabled() || !this.env.users().some(user => user.id === senderId && user.isGM)
            || !document.playing || !Number.isFinite(changes.pausedTime) || changes.pausedTime < 0
            || !data || !Number.isFinite(data.at) || Math.abs(this.env.now() - data.at) > 30000) return;
        const previous = this.states.get(document);
        if (previous) previous.cancelled = true;
        const interruption = previous?.interruption ?? { track: null };
        const state = { busy: true, cancelled: false, interruption };
        this.states.set(document, state);
        const path = document.path, channel = document.channel;
        const current = () => this.alive && this.env.enabled() && !state.cancelled && document.playing
            && document.path === path && document.channel === channel && this.env.exists?.(document) !== false;
        state.promise = Promise.resolve(previous?.promise).then(() => seekPlayback(document,
            { position: changes.pausedTime, at: data.at }, { ...this.env, current, interruption }))
            .catch(error => this.env.error(error))
            .finally(() => {
                state.busy = false;
                if (this.states.get(document) !== state) return;
                this.states.delete(document);
                const track = interruption.track;
                if (track && document.playing && document.sound === track.sound
                    && document.path === track.path && document.channel === track.channel
                    && this.env.exists?.(document) !== false && (!track.sound.playing || track.sound.element?.paused)) {
                    // При отмене после нашей остановки возвращаем воспроизведение под управление ядра.
                    try { document.sync(); }
                    catch (error) { this.env.error(error); }
                }
                if (current()) this.env.changed(document);
            });
        return state.promise;
    }

    stop() {
        this.alive = false;
        for (const state of this.states.values()) state.cancelled = true;
    }
}
