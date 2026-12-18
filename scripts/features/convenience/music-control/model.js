export const POLL_MS = 5000;
/** Интервал настройки в секундах; защита также для старых импортов и модельного окружения. */
export function pollInterval(config) {
    const seconds = Number.isFinite(config.interval) ? Math.round(config.interval) : POLL_MS / 1000;
    return Math.min(120, Math.max(5, seconds)) * 1000;
}
export const GRACE_MS = 15000;
export const RETRY_MS = 20000;
export const MAX_ATTEMPTS = 2;
export const STATUSES = Object.freeze([
    "checking", "playing", "locked", "muted", "suspended", "failed", "mediaError",
    "loading", "loadStalled", "stalled", "stopped", "missing", "ending", "recovering", "noResponse", "error"
]);
export const PROBLEMS = new Set(["locked", "muted", "suspended", "failed", "mediaError", "loadStalled", "stalled", "stopped", "missing", "noResponse", "error"]);
export const REPAIRABLE = new Set(["suspended", "failed", "mediaError", "stalled", "stopped"]);
export const trackKey = track => `${track.playlistId}/${track.soundId}`;

/** Замеры привязаны к конкретному запуску, а не только к id трека. */
export class PlaybackProbe {
    states = new Map();
    constructor(now = () => performance.now()) { this.now = now; }

    state(track, now) {
        const key = trackKey(track);
        let state = this.states.get(key);
        if (!state || state.revision !== track.revision) {
            state?.cleanup?.();
            state = { revision: track.revision, since: now, moved: now, attempts: 0, lastAttempt: -Infinity };
            this.states.set(key, state);
        }
        return state;
    }

    prune(tracks) {
        const keys = new Set(tracks.map(trackKey));
        for (const [key, state] of this.states) if (!keys.has(key)) {
            state.cleanup?.();
            this.states.delete(key);
        }
    }

    clear() {
        for (const state of this.states.values()) state.cleanup?.();
        this.states.clear();
    }

    watch(state, element) {
        if (state.element === element) return;
        state.cleanup?.();
        state.element = element;
        state.eventPosition = element?.currentTime;
        state.eventMoved = false;
        const moved = () => {
            const position = element.currentTime;
            if (!element.paused && Number.isFinite(position) && Number.isFinite(state.eventPosition)
                && Math.abs(position - state.eventPosition) > 0.02) {
                state.moved = this.now();
                state.eventMoved = true;
            }
            state.eventPosition = position;
        };
        element?.addEventListener?.("timeupdate", moved);
        state.cleanup = () => element?.removeEventListener?.("timeupdate", moved);
    }

    sample(track, document, audio, now) {
        const state = this.state(track, now);
        const sound = document?.sound;
        // Короткий loop может возвращаться ровно к той же позиции между двумя опросами.
        this.watch(state, sound?.element);
        let status;
        if (audio.locked) status = "locked";
        else if (!document?.playing) status = "missing";
        else if (state.busy) status = "recovering";
        else if (document.volume === 0 || (sound?.context ?? document.context)?.gainNode?.gain?.value === 0) status = "muted";
        else if ((sound?.context ?? document.context)?.state !== "running") status = "suspended";
        else if (sound?.failed) status = "failed";
        else if (sound?.element?.error) status = "mediaError";
        else {
            // Таймер Sound может двигаться при остановленном HTMLAudioElement.
            const position = sound?.element ? sound.element.currentTime : sound?.currentTime;
            const clock = sound?.context?.currentTime;
            const clockMoved = Number.isFinite(clock) && Number.isFinite(state.clock) && Math.abs(clock - state.clock) > 0.02;
            const positionMoved = Number.isFinite(position) && Number.isFinite(state.position) && Math.abs(position - state.position) > 0.02;
            const changed = clockMoved && (sound?.element ? positionMoved || state.eventMoved : Number.isFinite(position));
            state.eventMoved = false;
            if (changed) state.moved = now;
            state.position = position;
            state.clock = clock;
            const grace = Math.max(GRACE_MS, (document.fadeDuration ?? 0) + POLL_MS);
            const fresh = now - state.since < grace;
            // Долгая загрузка не пересоздаётся: у ядра ещё может оставаться autoplay.
            const starting = sound?.constructor.STATES && sound._state === sound.constructor.STATES.STARTING;
            if (sound && (!sound.loaded || starting)) status = fresh ? "loading" : "loadStalled";
            else if (!sound?.playing) status = fresh ? "checking" : "stopped";
            else if (sound.element?.ended && !document.repeat) status = "ending";
            else if (sound.element?.paused) status = fresh ? "checking" : "stalled";
            else if (changed) status = "playing";
            else if (now - state.moved >= grace) status = "stalled";
            else status = "checking";
        }
        return { ...track, status, attempts: state.attempts };
    }

    canRepair(track, status, now, manual = false) {
        const state = this.state(track, now);
        return REPAIRABLE.has(status) && !state.busy && now - state.lastAttempt >= RETRY_MS
            && (manual || state.attempts < MAX_ATTEMPTS);
    }
}

/** Позиция ГМа плюс небольшая задержка доставки; конец трека не запускаем заново. */
export function recoveryOffset(track, sound, now) {
    const duration = sound.duration;
    let offset = Math.max(0, (Number.isFinite(track.position) ? track.position : 0)
        + Math.min(10, Math.max(0, (now - track.sampledAt) / 1000)));
    if (Number.isFinite(duration) && duration > 0) {
        if (track.repeat) offset %= duration;
        else if (offset >= duration - 2) return null;
    }
    return offset;
}
