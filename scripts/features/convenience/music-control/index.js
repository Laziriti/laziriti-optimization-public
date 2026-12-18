import { Feature } from "../../../core/feature.js";
import { MODULE_ID } from "../../../constants.js";
import { SidebarButton } from "../../../utils/sidebar-button.js";
import { MusicControlApp } from "./app.js";
import { MUSIC_HOOK, musicView, t } from "./runtime.js";
import { clearMusicIndicators, updateMusicIndicators } from "./indicators.js";

export class MusicControl extends Feature {
    static id = "musicControl";
    static kind = "convenience";
    static section = "music";
    static gmOnly = true;
    static enabledScope = "world";
    static icon = "fa-solid fa-headphones";
    #app = null;
    #button = new SidebarButton();

    static defineSettings() {
        const field = () => ({ type: new foundry.data.fields.BooleanField(), scope: "world", default: true });
        return {
            monitor: field(), autoRecover: field(),
            interval: {
                type: new foundry.data.fields.NumberField({ required: true, nullable: false, integer: true,
                    min: 5, max: 120, step: 5, initial: 5 }),
                scope: "world", default: 5
            }
        };
    }

    onEnable() {
        this.hook("renderSettings", app => { this.#inject(app.element); this.#updateIndicators(); });
        this.hook("changeSidebarTab", app => {
            if (app !== ui.settings) return;
            this.#inject(app.element);
            this.#updateIndicators();
        });
        this.hook("renderPlayers", () => this.#updateIndicators());
        this.hook(MUSIC_HOOK, () => this.#updateIndicators());
        this.#inject(ui.settings?.element);
        this.#inject(ui.settings?.popout?.element);
        this.#updateIndicators();
        this.onCleanup(() => {
            void this.#app?.close();
            this.#app = null;
            this.#button.clear();
            clearMusicIndicators();
        });
    }

    open() {
        if (!this.active || !game.user.isGM) return;
        this.#app ??= new MusicControlApp();
        return this.#app.render({ force: true });
    }

    #updateIndicators() {
        const monitor = game.settings.get(MODULE_ID, "musicControl.monitor");
        updateMusicIndicators(monitor ? musicView() : [], {
            localize: t,
            format: (key, data) => game.i18n.format(`${this.constructor.i18nKey}.UI.${key}`, data),
            open: () => this.open()
        });
    }

    #inject(root) {
        this.#button.mountSettings(root, {
            className: "lazopt-music-open",
            icon: this.constructor.icon,
            label: game.i18n.localize(`${this.constructor.i18nKey}.Name`),
            onClick: () => this.open()
        });
    }
}
