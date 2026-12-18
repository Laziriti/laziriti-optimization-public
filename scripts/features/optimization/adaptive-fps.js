import { Feature } from "../../core/feature.js";

const CHECK_INTERVAL = 1000;
const INPUT_EVENTS = ["pointermove", "pointerdown", "keydown", "wheel"];
// Округление временных меток rAF не должно срывать кадр вблизи границы.
const FRAME_TOLERANCE_MS = 0.25;

function preciseHighFps(ticker, update) {
    let limit = 0;
    let lastTime;
    let nextFrame;

    return function (now = performance.now()) {
        const fps = ticker.maxFPS;
        if (fps <= 60 || now <= ticker.lastTime) {
            limit = 0;
            return update.call(ticker, now);
        }

        const interval = 1000 / fps;
        if (limit !== fps || lastTime !== ticker.lastTime) {
            limit = fps;
            nextFrame = ticker.lastTime + interval;
        }
        const overdue = now + FRAME_TOLERANCE_MS - nextFrame;
        if (overdue < 0) return;
        nextFrame += (Math.floor(overdue / interval) + 1) * interval;

        // Pixi v7 проверяет интервал после округления вниз до целых миллисекунд.
        // Дробный график выше уже пропустил кадр, поэтому даём пройти проверке Pixi.
        if (((now - ticker._lastFrame) | 0) < interval) {
            ticker._lastFrame = now - Math.ceil(interval) - 1;
        }
        const result = update.call(ticker, now);
        lastTime = ticker.lastTime;
        return result;
    };
}

/**
 * Adaptive FPS — лимит и адаптивное снижение частоты кадров холста.
 *
 * Ядро умеет только постоянный лимит с шагом 10 в диапазоне 10–60 (настройка
 * «Max FPS»; в режиме «Max» значение 60 вообще снимает лимит). Здесь можно задать
 * произвольный лимит (maxFps), а также снижать частоту, когда кадры никто не видит
 * или в них ничего не происходит:
 *   — окно браузера не в фокусе (например, игра на втором мониторе);
 *   — нет ввода пользователя и анимаций холста дольше заданной задержки.
 * Любой ввод или анимация сразу возвращают полную частоту.
 *
 * Лимит ядра (canvas.performance.fps) остаётся верхней границей вместе с нашим:
 * фича только понижает частоту, никогда не повышает выше лимита ядра.
 */
export class AdaptiveFps extends Feature {
    static id = "adaptiveFps";
    static section = "canvas";
    static icon = "fa-solid fa-gauge-simple";

    static defineSettings() {
        const { NumberField } = foundry.data.fields;
        const fps = initial => ({
            type: new NumberField({
                required: true, nullable: false, integer: true,
                min: 0, max: 60, step: 1, initial
            }),
            default: initial
        });

        return {
            maxFps: {
                type: new NumberField({
                    required: true, nullable: false, integer: true,
                    min: 0, max: 240, step: 1, initial: 0
                }),
                default: 0
            },
            unfocusedFps: fps(10),
            idleFps: fps(15),
            idleDelay: {
                type: new NumberField({
                    required: true, nullable: false, integer: true,
                    min: 1, max: 120, step: 1, initial: 5
                }),
                default: 5
            }
        };
    }

    #focused = true;
    #lastActivity = 0;
    /** Сейчас частота понижена нами — ввод должен её вернуть. */
    #limited = false;
    #ticker;
    #detachTicker;
    #baseFps;

    onEnable() {
        this.#focused = document.hasFocus();
        this.#lastActivity = performance.now();

        for (const type of INPUT_EVENTS) {
            this.listen(window, type, this.#onInput, { passive: true, capture: true });
        }
        this.listen(window, "focus", this.#onFocus);
        this.listen(window, "blur", this.#onBlur);

        // Заодно возвращает наш лимит, если ядро перенастроило тикер (смена Max FPS, новая сцена).
        const timer = setInterval(() => this.#apply(), CHECK_INTERVAL);
        this.onCleanup(() => clearInterval(timer));
        this.onCleanup(() => this.#restore());

        this.hook("canvasReady", () => this.#apply());
        this.#apply();
    }

    #onInput = () => {
        this.#lastActivity = performance.now();
        if (this.#limited) this.#apply();
    };

    #onFocus = () => {
        this.#focused = true;
        this.#lastActivity = performance.now();
        this.#apply();
    };

    #onBlur = () => {
        this.#focused = false;
        this.#apply();
    };

    #onFrame() {
        // Для объекта без ключей цикл завершается сразу — проверка почти бесплатна.
        for (const _ in foundry.canvas.animation.CanvasAnimation.animations) {
            this.#lastActivity = performance.now();
            if (this.#limited) this.#apply();
            return;
        }
    }

    #apply() {
        const ticker = canvas.app?.ticker;
        const base = canvas.performance?.fps;
        if (!ticker || (base === undefined)) return;

        if (ticker !== this.#ticker) {
            this.#restore();
            this.#ticker = ticker;
            // Анимации холста считаются активностью даже без ввода.
            ticker.add(this.#onFrame, this, PIXI.UPDATE_PRIORITY.LOW);
            if (this.config.maxFps > 60
                && typeof ticker._lastFrame === "number" && typeof ticker._minElapsedMS === "number") {
                const original = ticker.update;
                const ownUpdate = Object.hasOwn(ticker, "update");
                const update = ticker.update = preciseHighFps(ticker, original);
                this.#detachTicker = () => {
                    if (ticker.update !== update) return;
                    if (ownUpdate) ticker.update = original;
                    else delete ticker.update;
                    ticker._lastFrame = ticker.lastTime;
                };
            }
        }
        this.#baseFps = base;

        const ceiling = this.#ceiling(base);
        const target = this.#targetFps(ceiling);
        this.#limited = target !== ceiling;
        if (ticker.maxFPS !== target) ticker.maxFPS = target;
    }

    /** Верхняя граница: меньшее из лимита ядра и нашего. 0 — без ограничения (как в PIXI). */
    #ceiling(base) {
        const { maxFps } = this.config;
        return (maxFps && base) ? Math.min(maxFps, base) : (maxFps || base);
    }

    /** @returns {number} лимит кадров с учётом фокуса и простоя. */
    #targetFps(ceiling) {
        const { unfocusedFps, idleFps, idleDelay } = this.config;
        const limits = [];

        if (!this.#focused && unfocusedFps) limits.push(unfocusedFps);
        if (idleFps && (performance.now() - this.#lastActivity > idleDelay * 1000)) limits.push(idleFps);
        if (ceiling) limits.push(ceiling);

        return limits.length ? Math.min(...limits) : ceiling;
    }

    #restore() {
        const ticker = this.#ticker;
        if (ticker) {
            ticker.remove(this.#onFrame, this);
            this.#detachTicker?.();
            const base = ticker === canvas.app?.ticker ? canvas.performance?.fps : this.#baseFps;
            ticker.maxFPS = base ?? this.#baseFps;
        }
        this.#ticker = null;
        this.#detachTicker = null;
        this.#limited = false;
    }
}
