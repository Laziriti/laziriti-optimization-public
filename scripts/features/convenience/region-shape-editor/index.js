import { Feature } from "../../../core/feature.js";
import { log } from "../../../core/logger.js";
import { RegionHistory } from "./documents.js";
import { RegionEditor } from "./editor.js";
import { key, t, TOOL } from "./text.js";

export class RegionShapeEditor extends Feature {
    static id = "regionShapeEditor";
    static icon = "fa-solid fa-draw-polygon";
    static kind = "convenience";
    static section = "canvas";
    static gmOnly = true;

    #editor;
    #history = new RegionHistory();

    onEnable() {
        const refresh = () => {
            if (ui.controls?.rendered) ui.controls.render({ reset: true }).catch(error => log.error(this.id, error));
        };
        this.onCleanup(refresh);
        this.hook("getSceneControlButtons", controls => {
            const tools = controls.regions?.tools;
            if (!tools) return;
            tools[TOOL] = {
                name: TOOL, title: key("Name"), icon: this.constructor.icon, button: true,
                order: Math.max(0, ...Object.values(tools).map(tool => tool.order ?? 0)) + 1,
                onChange: (_event, active) => { if (active) void this.#open(); }
            };
        });
        refresh();
    }

    onDisable() {
        this.#editor?.close();
    }

    async #open() {
        if (!this.active || !canvas.ready || !canvas.scene) return;
        if (this.#editor && !this.#editor.closed) {
            const { app, busy } = this.#editor;
            if (app.minimized && !busy) await app.maximize();
            return app.bringToFront();
        }
        if (this.#editor?.busy) return ui.notifications.warn(t("Busy"));
        if (!globalThis.ClipperLib?.Clipper) return ui.notifications.error(t("ClipperMissing"));
        const editor = this.#editor = new RegionEditor(canvas.scene, this.#history);
        try {
            await editor.open();
        } catch (error) {
            editor.close();
            log.error(this.id, error);
            ui.notifications.error(t("OpenFailed"));
        }
    }
}
