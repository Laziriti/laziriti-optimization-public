import { Feature } from "../../../core/feature.js";
import { log } from "../../../core/logger.js";
import { HotbarManagerApp } from "./app.js";
import { t } from "./model.js";

const BUTTON = "lazopt-hm-open";

export class HotbarManager extends Feature {
    static id = "hotbarManager";
    static kind = "convenience";
    static section = "interface";
    static gmOnly = true;
    static lockable = false;
    static icon = "fa-solid fa-table-cells";

    static defineSettings() {
        return { hotbarButton: { type: new foundry.data.fields.BooleanField({ initial: true }), default: true } };
    }

    #app = null;
    #closing = null;

    onEnable(config) {
        if (config.hotbarButton) {
            this.hook("renderHotbar", app => this.#addButton(app.element));
            this.#addButton(ui.hotbar?.element);
        }
        for (const hook of ["createUser", "updateUser", "deleteUser", "userConnected", "createMacro", "updateMacro", "deleteMacro"]) {
            this.hook(hook, () => this.#app?.refresh());
        }
    }

    onDisable() {
        document.querySelectorAll(`.${BUTTON}`).forEach(button => button.remove());
        if (!this.#app) return;
        this.#closing = this.#app.dispose().catch(error => log.error("hotbarManager: close", error));
        this.#app = null;
    }

    async open() {
        if (!this.active) return;
        await this.#closing;
        if (!this.active) return;
        this.#closing = null;
        try {
            const app = this.#app ??= new HotbarManagerApp();
            if (!app.rendered) return await app.render({ force: true });
            if (app.minimized) await app.maximize();
            if (this.#app === app) app.bringToFront();
        } catch (error) {
            log.error("hotbarManager: open", error);
        }
    }

    #addButton(root) {
        const controls = root?.querySelector("#hotbar-controls-left");
        if (!controls || controls.querySelector(`.${BUTTON}`)) return;
        const button = document.createElement("button");
        button.type = "button";
        button.className = `${BUTTON} ui-control icon ${this.constructor.icon}`;
        button.setAttribute("aria-label", t("Name"));
        button.setAttribute("data-tooltip", "");
        button.dataset.tooltipDirection = "UP";
        button.addEventListener("click", () => void this.open());
        controls.append(button);
    }
}
