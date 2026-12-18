import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

const I18N = "LAZOPT.Features.hotbarWheel";

/** Страниц в хотбаре Foundry. */
const PAGES = 5;

const MODIFIERS = ["none", "shift", "ctrl", "alt"];

/** Пикселей в одной «строке» и «странице» колеса, если браузер сообщает дельту не в пикселях (deltaMode 0/1/2). */
const DELTA_UNITS = [1, 40, 400];

/** Если колесо молчало дольше (мс), накопленная прокрутка сбрасывается. */
const IDLE_RESET = 250;

/**
 * Прокрутка страниц хотбара колесом мыши.
 *
 * Колесо над хотбаром листает его страницы (1–5). Чтобы пять страниц не пролетали за долю секунды:
 *   - между двумя сменами страницы есть пауза (`cooldown`); события колеса внутри паузы отбрасываются;
 *   - прокрутка копится до порога (`threshold`): тачпады и «свободные» колёса шлют десятки мелких
 *     событий на один жест, а обычное колесо — по ~100 пикселей на щелчок.
 *
 * Слушатель висит на document в фазе перехвата, но реагирует только на события над `#hotbar`.
 * Ctrl+колесо (масштаб страницы браузера) не перехватывается, если Ctrl не выбран как клавиша-модификатор.
 */
export class HotbarWheel extends Feature {
    static id = "hotbarWheel";
    static section = "interface";
    static icon = "fa-solid fa-arrows-up-down";
    static kind = "convenience";

    static defineSettings() {
        const { BooleanField, NumberField, StringField } = foundry.data.fields;

        const number = (initial, min, max, step, group) => ({
            type: new NumberField({
                required: true, nullable: false, integer: true, min, max, step, initial
            }),
            default: initial,
            group
        });
        const bool = (initial, group) => ({ type: new BooleanField({ initial }), default: initial, group });
        const choices = Object.fromEntries(MODIFIERS.map(id => [id, `${I18N}.Modifiers.${id}`]));

        return {
            cooldown: number(200, 50, 1000, 10, "speed"),
            threshold: number(50, 1, 400, 1, "speed"),
            invert: bool(false, "behavior"),
            wrap: bool(true, "behavior"),
            modifier: {
                type: new StringField({ required: true, blank: false, choices, initial: "none" }),
                default: "none",
                group: "behavior"
            }
        };
    }

    /** Накопленная прокрутка (px), время последнего события и последней смены страницы. */
    #accumulated = 0;
    #lastWheel = 0;
    #lastTurn = 0;

    onEnable() {
        this.listen(document, "wheel", this.#onWheel, { capture: true, passive: false });
        this.onCleanup(() => {
            this.#accumulated = 0;
            this.#lastWheel = 0;
            this.#lastTurn = 0;
        });
    }

    #hasModifier(event, modifier) {
        switch (modifier) {
            case "shift": return event.shiftKey;
            case "ctrl": return event.ctrlKey;
            case "alt": return event.altKey;
            default: return true;
        }
    }

    #onWheel = event => {
        if (!(event.target instanceof Element) || !event.target.closest("#hotbar")) return;

        const { modifier, cooldown, threshold, invert } = this.config;

        // Ctrl+колесо — масштаб страницы в браузере: не мешаем, если Ctrl не выбран клавишей-модификатором.
        if (event.ctrlKey && (modifier !== "ctrl")) return;

        if (modifier === "none") {
            // Чужие комбинации с Shift/Alt не трогаем.
            if (event.shiftKey || event.altKey) return;
        } else if (!this.#hasModifier(event, modifier)) {
            return;
        }

        // Над хотбаром колесо не нужно ни холсту (он слушает только свой <canvas>), ни странице.
        event.preventDefault();

        const hotbar = ui.hotbar;
        if (!hotbar?.rendered) return;

        const now = performance.now();
        if ((now - this.#lastWheel) > IDLE_RESET) this.#accumulated = 0;
        this.#lastWheel = now;

        // С зажатым Shift браузеры (Windows) переносят прокрутку в deltaX.
        const raw = event.deltaY || event.deltaX;
        const delta = raw * (DELTA_UNITS[event.deltaMode] ?? 1);
        if (!delta) return;

        if (Math.sign(delta) !== Math.sign(this.#accumulated)) this.#accumulated = 0;

        // В паузе после смены страницы прокрутка не копится: иначе хвост жеста сразу даст следующий шаг.
        if ((now - this.#lastTurn) < cooldown) return;

        this.#accumulated += delta;
        if (Math.abs(this.#accumulated) < threshold) return;

        const step = Math.sign(this.#accumulated) * (invert ? -1 : 1);
        this.#accumulated = 0;
        this.#lastTurn = now;
        this.#turn(hotbar, step);
    };

    #turn(hotbar, step) {
        const current = hotbar.page;
        let next = current + step;

        if (this.config.wrap) next = ((next - 1 + PAGES) % PAGES) + 1;
        else next = Math.min(Math.max(next, 1), PAGES);

        if (next === current) return;

        Promise.resolve()
            .then(() => hotbar.changePage(next))
            .catch(error => log.error("hotbarWheel: changePage failed", error));
    }
}
