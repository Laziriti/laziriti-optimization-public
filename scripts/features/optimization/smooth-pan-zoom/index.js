import { Feature } from "../../../core/feature.js";
import { TokenDecorations } from "./decorations.js";

/** Облегчает движение камеры; настоящие события указателя проходят без изменений. */
export class SmoothPanZoom extends Feature {
    static id = "smoothPanZoom";
    static section = "canvas";
    static icon = "fa-solid fa-arrows-up-down-left-right";

    static defineSettings() {
        const { BooleanField, NumberField } = foundry.data.fields;
        return {
            deferHover: { type: new BooleanField({ initial: true }), default: true },
            hideDecorations: { type: new BooleanField({ initial: false }), default: false },
            restoreDelay: {
                type: new NumberField({ required: true, nullable: false, integer: true,
                    min: 50, max: 1000, step: 10, initial: 150 }),
                default: 150
            }
        };
    }

    #moving = false;
    #leftDown = false;
    #timer = null;
    #ticker = null;
    #view = null;
    #manager = null;
    #decorations = new TokenDecorations();

    onEnable() {
        this.#manager = foundry.canvas.interaction.MouseInteractionManager;
        const feature = this;
        // Ядро вызывает этот метод при pan(), а также при изменении геометрии сцены.
        // Откладываем только синтетические события на время движения камеры.
        this.patch(this.#manager, "emulateMoveEvent", original => function(...args) {
            if (feature.active && feature.#moving && feature.config.deferHover && !feature.#leftDown) return;
            return original.apply(this, args);
        });
        this.hook("canvasPan", () => this.#onPan());
        this.hook("canvasTearDown", () => this.#finish(false));
        this.listen(window, "pointerdown", event => {
            if (event.button === 0) this.#leftDown = true;
            // Перед новым действием возвращаем оформление и актуализируем наведение.
            this.#finish();
        }, { capture: true, passive: true });
        this.listen(window, "pointerup", event => {
            if (event.button === 0) this.#leftDown = false;
        }, { capture: true, passive: true });
        this.listen(window, "pointercancel", () => {
            this.#leftDown = false;
            this.#finish();
        }, { capture: true, passive: true });
        this.listen(window, "blur", () => {
            this.#leftDown = false;
            this.#finish();
        });
        this.onCleanup(() => {
            this.#finish();
            this.#leftDown = false;
            this.#manager = null;
        });
    }

    #onPan() {
        if (!canvas.ready || this.#leftDown || (!this.config.deferHover && !this.config.hideDecorations)) return;
        if (!this.#moving) {
            this.#moving = true;
            this.#view = canvas.app?.view;
            if (this.config.hideDecorations) {
                this.#ticker = canvas.app?.ticker;
                // После обновлений ядра: оно может заново создать значки или сами токены.
                this.#ticker?.add(this.#hide, this, PIXI.UPDATE_PRIORITY.LOW + 1);
                this.#hide();
            }
        }
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.#finish(), this.config.restoreDelay);
    }

    #hide() {
        this.#decorations.hide(canvas.tokens?.placeables ?? []);
    }

    #finish(refreshHover = true) {
        clearTimeout(this.#timer);
        this.#timer = null;
        const wasMoving = this.#moving;
        const view = this.#view;
        this.#moving = false;
        this.#view = null;
        this.#ticker?.remove(this.#hide, this);
        this.#ticker = null;
        this.#decorations.restore();
        // Не отправляем отложенное событие в уже уничтоженный или заменённый холст.
        if (wasMoving && refreshHover && canvas.ready && canvas.app?.view === view) {
            this.#manager?.emulateMoveEvent();
        }
    }
}
