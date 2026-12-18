import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

/**
 * Perception Throttle — мерж обновлений зрения.
 *
 * Throttle с leading + trailing edge для canvas.perception.update:
 *   • первый вызов проходит мгновенно (отзывчивость);
 *   • промежуточные вызовы накапливают флаги;
 *   • по истечении интервала — один финальный вызов с объединёнными флагами.
 */
export class PerceptionThrottle extends Feature {
    static id = "perceptionThrottle";
    static section = "canvas";
    static icon = "fa-solid fa-eye";

    static defineSettings() {
        const { NumberField } = foundry.data.fields;
        return {
            interval: {
                type: new NumberField({
                    required: true, nullable: false, integer: true,
                    min: 5, max: 250, step: 5, initial: 20
                }),
                default: 20
            }
        };
    }

    #throttled = null;

    onEnable() {
        this.hook("canvasTearDown", () => this.#remove());
        this.hook("canvasReady", () => this.#apply());
        this.#apply();
    }

    onDisable() {
        this.#remove();
    }

    #apply() {
        const perception = canvas?.perception;
        if (!perception?.update) return;
        if (perception.update.__lazoptThrottle) return;

        this.#throttled = makeThrottle(perception, "update", this.config.interval);
        perception.update = this.#throttled;
        log.debug(`Perception throttle applied (${this.config.interval}ms)`);
    }

    #remove() {
        const throttled = this.#throttled;
        if (!throttled) return;

        throttled.dispose();

        // Не трогаем чужую обёртку, установленную поверх нашей.
        const perception = canvas?.perception;
        if (perception?.update === throttled) {
            if (throttled.hadOwn) perception.update = throttled.original;
            else delete perception.update;
        }

        this.#throttled = null;
    }
}

/* -------------------------------------------- */

/**
 * Аккумулирует флаги perception:
 *   • true — «липкий» (если хоть один вызов запросил refresh, он будет);
 *   • false — игнорируется (не сбрасывает ранее накопленный true);
 *   • остальное — побеждает последнее значение.
 */
function mergeFlags(accumulated, incoming) {
    if (!accumulated) return incoming ? { ...incoming } : {};
    if (!incoming) return accumulated;

    const result = { ...accumulated };

    for (const [key, value] of Object.entries(incoming)) {
        if (value === true) result[key] = true;
        else if (typeof value !== "boolean") result[key] = value;
    }

    return result;
}

function makeThrottle(target, methodName, wait) {
    // В v14 PerceptionManager#update(flags) принимает один аргумент.
    const original = target[methodName];
    const call = flags => original.call(target, flags);

    let timer = null;
    let pending = null;
    let disposed = false;

    function flush() {
        if (pending === null) return;
        const flags = pending;
        pending = null;
        call(flags);
    }

    function throttled(flags = {}) {
        if (disposed) return call(flags);

        if (timer === null) {
            // Leading edge — мгновенный вызов.
            call(flags);

            timer = setTimeout(() => {
                timer = null;
                // Trailing edge — финальный накопленный вызов.
                flush();
            }, wait);
        } else {
            pending = mergeFlags(pending, flags);
        }
    }

    throttled.dispose = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        // Накопленные флаги не теряем — отдаём оригиналу.
        flush();
        disposed = true;
    };

    throttled.original = original;
    throttled.hadOwn = Object.hasOwn(target, methodName);
    throttled.__lazoptThrottle = true;

    return throttled;
}
