import { MODULE_ID } from "../../../constants.js";
import { normalizeRecords, recordKey } from "./model.js";
import { applications, collect, ownerWindow, screenDetails, t } from "./runtime.js";

export const bypassStartup = () => new URLSearchParams(window.location?.search).get("lazoptNoRestore") === "1";
const sessionKey = () => `${MODULE_ID}.windowSession.${game.world.id}.${game.user.id}`;

export function forgetSession() {
    localStorage.removeItem(sessionKey());
}

export class WindowSession {
    #key = sessionKey();
    #external;
    #details;
    #timer;
    #poll;
    #paused = false;
    #last;
    #geometry;
    #leaving = false;
    #failedExternal = new Map();
    screens;

    constructor(feature, external) {
        this.#external = external;
        feature.onCleanup(() => this.pause());
        feature.hook("renderApplicationV2", this.schedule);
        feature.hook("closeApplicationV2", app => {
            for (const [key, failed] of this.#failedExternal) {
                if (failed.app === app) this.#failedExternal.delete(key);
            }
            this.schedule();
        });
        feature.hook("openDetachedWindow", this.schedule);
        // Chrome может вызвать обработчик ядра первым даже при capture. К этому моменту win.closed уже true.
        feature.listen(window, "beforeunload", () => {
            this.#leaving = true;
            this.#save();
            this.pause();
        }, { capture: true });
        feature.listen(window, "pagehide", () => { this.#leaving = true; this.pause(); });
        if (external) {
            this.screens = screenDetails();
            void this.screens.then(details => { this.#details = details; this.schedule(); });
        }
        // При включении на лету сохраняем открытые окна. На старте ready сначала вызовет begin().
        this.#resume();
    }

    read() {
        this.pause();
        const raw = localStorage.getItem(this.#key);
        let data;
        try { data = raw === null ? { windows: [] } : JSON.parse(raw); }
        catch { throw new Error(t("InvalidSession")); }
        if (!Array.isArray(data?.windows)) throw new Error(t("InvalidSession"));
        if (data.restoring) {
            localStorage.setItem(this.#key, JSON.stringify({ windows: data.windows }));
            ui.notifications.warn(t("Interrupted"));
            return null;
        }
        return normalizeRecords(data.windows).filter(record => this.#external || !record.external);
    }

    begin(windows) {
        localStorage.setItem(this.#key, JSON.stringify({ windows, restoring: true }));
    }

    get hasFailedExternal() { return this.#failedExternal.size > 0; }

    rememberFailed = (record, app) => {
        this.#failedExternal.set(recordKey(record), { record, app });
    };

    pause() {
        this.#paused = true;
        clearTimeout(this.#timer);
        this.#timer = null;
        clearInterval(this.#poll);
    }

    finish() {
        if (this.#leaving) return;
        this.#resume();
        this.#save();
    }

    #resume() {
        this.#paused = false;
        this.schedule();
        // У перемещения окна браузера нет события. Сравниваем только координаты, без замеров DOM.
        this.#poll = setInterval(() => {
            try {
                const geometry = JSON.stringify(applications().filter(app => app.options.window?.positioned).map(app => {
                    const win = ownerWindow(app);
                    return win && win !== window ? [app.id, win.screenX, win.screenY, win.outerWidth, win.outerHeight]
                        : [app.id, app.position.left, app.position.top, app.position.width, app.position.height];
                }));
                if (geometry !== this.#geometry) {
                    this.#geometry = geometry;
                    this.schedule();
                }
            } catch (error) { this.#fail(error); }
        }, 2000);
    }

    schedule = () => {
        if (this.#paused) return;
        if (this.#timer == null) this.#timer = setTimeout(() => this.#save(), 300);
    };

    #save() {
        clearTimeout(this.#timer);
        this.#timer = null;
        if (this.#paused) return;
        try {
            const { records } = collect({ internal: true, external: this.#external, unloading: this.#leaving }, this.#details);
            // При блокировке всплывающего окна ядро оставляет лист внутри. Сохраняем исходную геометрию.
            for (const [key, failed] of this.#failedExternal) {
                const index = records.findIndex(record => recordKey(record) === key);
                if (index < 0 || records[index].external) this.#failedExternal.delete(key);
                else records[index] = failed.record;
            }
            const json = JSON.stringify({ windows: records });
            if (json !== this.#last) localStorage.setItem(this.#key, json);
            this.#last = json;
        } catch (error) { this.#fail(error); }
    }

    #fail(error) {
        this.pause();
        console.error("Laziriti Optimization | Window session", error);
        ui.notifications.warn(t("SessionFailed"));
    }
}
