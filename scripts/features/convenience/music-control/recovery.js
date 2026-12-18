import { recoveryOffset } from "./model.js";

/** Локальное окончание восстановленного трека не должно переключать общий плейлист. */
export function createRecoverySound(document, audio) {
    const sound = audio.create({ src: document.path, context: document.context, singleton: false });
    sound.addEventListener("play", document._onStart.bind(document));
    sound.addEventListener("stop", document._onStop.bind(document));
    // End-обработчик ядра проверяет isOwner: игрок тоже может владеть плейлистом.
    // При отключении возвращаем этот обработчик и штатную оркестрацию ядра.
    const onEnd = document._onEnd.bind(document);
    return { sound, restore: () => sound.addEventListener("end", onEnd) };
}

/** Ограничиваем ожидание, не добавляя autoplay к незавершённой загрузке. */
export async function bounded(promise, milliseconds) {
    let timeout;
    try {
        return await Promise.race([promise, new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error("Audio operation timed out")), milliseconds);
        })]);
    } finally { clearTimeout(timeout); }
}

/** Перехватываем Promise только у этого media element, не патча браузерный прототип. */
export async function startSound(sound, options) {
    const element = sound.element;
    const original = element?.play;
    const own = element && Object.hasOwn(element, "play");
    let playback;
    const restore = () => {
        if (element?.play !== wrapped) return;
        if (own) element.play = original;
        else delete element.play;
    };
    function wrapped(...args) {
        restore();
        playback = original.apply(this, args);
        // Ядро не ждёт этот Promise; прикрепляем обработчик сразу.
        playback?.catch(() => {});
        return playback;
    }
    if (element) element.play = wrapped;
    try {
        await bounded(sound.play(options), 5000);
        if (playback) await bounded(playback, 5000);
        if (!sound.playing || element?.paused) throw new Error("Audio did not start");
    } finally { restore(); }
}

/** Все действия локальны. Никаких update(), playNext() или изменения громкости игрока. */
export async function recoverPlayback(track, document, { current, now, createSound = () => document._createSound() }) {
    if (!current() || !document.playing) return false;
    const previous = document.sound;
    const context = previous?.context ?? document.context;
    if (context?.state === "suspended" || context?.state === "interrupted") {
        await bounded(context.resume(), 5000);
        if (!current() || context.state !== "running") return false;
        // Приостановленный контекст мог быть единственной причиной тишины.
        if (previous?.playing && !previous.element?.paused && !previous.element?.error) return true;
    }
    if (!current() || context?.state !== "running") return false;
    // Не оставляем незавершённый штатный autoplay у выброшенного объекта.
    if (previous && !previous.failed && !previous.loaded) return false;
    if (previous && previous.constructor.STATES && previous._state === previous.constructor.STATES.STARTING) return false;

    document._cancelFadeOut();
    clearTimeout(document._preloadTimer);
    if (previous) await bounded(previous.stop({ fade: 0 }), 5000);
    if (!current() || document.sound !== previous) return false;

    // Новый объект нужен также для сброса ошибки HTMLMediaElement.
    const candidate = createSound();
    if (!candidate) return false;
    document.sound = candidate;
    const valid = () => current() && document.sound === candidate && document.playing;
    try {
        await bounded(candidate.load(), 15000);
        if (!valid() || candidate.failed || !candidate.loaded) return false;
        const offset = recoveryOffset(track, candidate, now());
        if (offset === null) return false;
        if (!valid()) return false;
        await startSound(candidate, { offset, loop: document.repeat, volume: document.volume, fade: 250 });
        return valid();
    } catch (error) {
        // Остановленный или сменившийся запуск принадлежит уже штатной логике ядра.
        if (valid()) await bounded(candidate.stop({ fade: 0 }), 5000).catch(() => {});
        throw error;
    }
}
