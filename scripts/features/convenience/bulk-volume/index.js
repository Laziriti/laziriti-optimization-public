import { Feature } from "../../../core/feature.js";
import { SidebarButton } from "../../../utils/sidebar-button.js";
import { BulkVolumeApp } from "./app.js";

export class BulkVolume extends Feature {
    static id = "bulkVolume";
    static kind = "convenience";
    static section = "music";
    static gmOnly = true;
    static icon = "fa-solid fa-sliders";

    #app = null;
    #button = new SidebarButton();

    onEnable() {
        this.#button.watchPlaylistDirectory(this, {
            className: "lazopt-bulk-volume-open",
            icon: this.constructor.icon,
            label: game.i18n.localize(`${this.constructor.i18nKey}.Name`),
            onClick: () => void this.open()
        });
        for (const type of ["Folder", "Playlist", "PlaylistSound"]) {
            for (const action of ["create", "update", "delete"]) {
                this.hook(`${action}${type}`, doc => {
                    if (!doc.pack && (type !== "Folder" || doc.type === "Playlist")) this.#app?.refresh();
                });
            }
        }
    }

    onDisable() {
        void this.#app?.close({ animate: false });
    }

    async open() {
        if (!this.active) return;
        if (this.#app) {
            if (this.#app.rendered) {
                this.#app.bringToFront();
                void this.#app.maximize();
            }
            return;
        }

        const app = new BulkVolumeApp();
        this.#app = app;
        const release = () => {
            if (this.#app === app) this.#app = null;
        };
        app.addEventListener("close", release, { once: true });
        try {
            await app.render({ force: true });
        } catch (error) {
            release();
            console.error("Laziriti Optimization | Bulk volume", error);
        }
    }
}
