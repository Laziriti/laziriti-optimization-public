import { Feature } from "../../../core/feature.js";
import { SidebarButton } from "../../../utils/sidebar-button.js";
import { AudioImportApp } from "./app.js";

export class AudioImport extends Feature {
    static id = "audioImport";
    static kind = "convenience";
    static section = "music";
    static gmOnly = true;
    static icon = "fa-solid fa-file-import";

    #app = null;
    #button = new SidebarButton();

    onEnable() {
        this.#button.watchPlaylistDirectory(this, {
            className: "lazopt-audio-import-open",
            icon: this.constructor.icon,
            label: game.i18n.localize(`${this.constructor.i18nKey}.Name`),
            onClick: () => void this.open()
        });
    }

    onDisable() {
        void this.#app?.close({ animate: false });
    }

    async open() {
        if (!this.active) return;
        try {
            if (this.#app) {
                if (this.#app.rendered) {
                    this.#app.bringToFront();
                    void this.#app.maximize();
                }
                return;
            }
            const app = new AudioImportApp();
            this.#app = app;
            app.addEventListener("close", () => {
                if (this.#app === app) this.#app = null;
            }, { once: true });
            await app.render({ force: true });
        } catch (error) {
            this.#app = null;
            console.error("Laziriti Optimization | Audio import", error);
        }
    }
}
