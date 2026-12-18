import { Feature } from "../../core/feature.js";

const BRIGHT_CLASS = "lazopt-gm-vision";
const BRIGHTNESS_PROPERTY = "--lazopt-gm-vision-brightness";
const DEFAULT_BRIGHTNESS = 200;

export class GmVision extends Feature {
    static id = "gmVision";
    static kind = "convenience";
    static section = "canvas";
    static gmOnly = true;
    static icon = "fa-solid fa-sun";

    static defineSettings() {
        return {
            brightness: {
                type: new foundry.data.fields.NumberField({
                    required: true, nullable: false, integer: true,
                    min: 100, max: 500, step: 10, initial: DEFAULT_BRIGHTNESS
                }),
                default: DEFAULT_BRIGHTNESS
            }
        };
    }

    onEnable() {
        this.hook("canvasTearDown", () => this.#reset());
    }

    onDisable() {
        this.#reset();
    }

    restart(config) {
        const wasBright = document.getElementById("board")?.classList.contains(BRIGHT_CLASS);
        super.restart(config);
        if (wasBright) this.toggle();
    }

    toggle() {
        if (!this.active || !globalThis.canvas?.ready) return false;
        const board = document.getElementById("board");
        if (!board) return false;
        if (board.classList.toggle(BRIGHT_CLASS)) {
            const brightness = this.config?.brightness ?? DEFAULT_BRIGHTNESS;
            board.style.setProperty(BRIGHTNESS_PROPERTY, `${brightness}%`);
        } else {
            board.style.removeProperty(BRIGHTNESS_PROPERTY);
        }
        return true;
    }

    #reset() {
        const board = document.getElementById("board");
        board?.classList.remove(BRIGHT_CLASS);
        board?.style.removeProperty(BRIGHTNESS_PROPERTY);
    }
}
