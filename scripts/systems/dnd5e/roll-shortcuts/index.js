import { Feature } from "../../../core/feature.js";
import { syncRollShortcuts } from "./runtime.js";

/** ГМ управляет общим списком, приёмник кнопок работает у всех. */
export class Dnd5eRollShortcuts extends Feature {
    static id = "dnd5eRollShortcuts";
    static systems = ["dnd5e"];
    static kind = "convenience";
    static section = "dialogs";
    static gmOnly = true;
    static enabledScope = "world";
    static icon = "fa-solid fa-plus-minus";
    #app = null;

    onEnable() {
        syncRollShortcuts();
        this.onCleanup(() => {
            void this.#app?.close();
            this.#app = null;
        });
    }

    async open() {
        if (!this.active || !game.user.isGM) return;
        const { RollShortcutsApp } = await import("./app.js");
        if (!this.active) return;
        this.#app ??= new RollShortcutsApp();
        return this.#app.render({ force: true });
    }
}
