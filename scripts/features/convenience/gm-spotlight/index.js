import { Feature } from "../../../core/feature.js";
import { SpotlightApp } from "./app.js";
import { syncSpotlight } from "../../../core/spotlight.js";

/** Мировой переключатель и выдача прав; локальный приёмник работает у всех клиентов. */
export class GmSpotlight extends Feature {
    static id = "gmSpotlight";
    static kind = "convenience";
    static section = "canvas";
    static gmOnly = true;
    static enabledScope = "world";
    static icon = "fa-solid fa-lightbulb";

    #app = null;

    onEnable() {
        syncSpotlight();
        this.onCleanup(() => {
            void this.#app?.close();
            this.#app = null;
        });
    }

    open() {
        if (!this.active) return;
        this.#app ??= new SpotlightApp();
        return this.#app.render({ force: true });
    }
}
