import { Feature } from "../../../core/feature.js";
import { SidebarButton } from "../../../utils/sidebar-button.js";
import { WindowLayoutsApp } from "./app.js";
import { startupWindows } from "./model.js";
import { loadStore, restore, screenDetails, t } from "./runtime.js";
import { bypassStartup, forgetSession, WindowSession } from "./session.js";

export class WindowLayouts extends Feature {
    static id = "windowLayouts";
    static section = "windows";
    static kind = "convenience";
    static icon = "fa-solid fa-window-restore";

    static defineSettings() {
        const flag = () => ({ type: new foundry.data.fields.BooleanField({ initial: false }), default: false, group: "session" });
        return { restoreSession: flag(), rememberExternal: flag(), confirmSession: flag() };
    }

    #app = null;
    #button = new SidebarButton();
    #startup = null;
    #session = null;
    #forgotten = false;

    onEnable(config) {
        if (config.restoreSession && !bypassStartup() && !this.#forgotten) {
            this.#session = new WindowSession(this, config.rememberExternal);
        }
        this.hook("renderSettings", app => this.#inject(app.element));
        this.hook("changeSidebarTab", app => {
            if (app === ui.settings) this.#inject(app.element);
        });
        this.#inject(ui.settings?.element);
        this.#inject(ui.settings?.popout?.element);
        this.onCleanup(() => {
            this.#startup?.abort();
            this.#startup = null;
            this.#session = null;
            this.#app?.cancel();
            void this.#app?.close();
            this.#app = null;
            this.#button.clear();
        });
    }

    open() {
        if (!this.active) return;
        try {
            this.#app ??= new WindowLayoutsApp(() => Boolean(this.#startup), this.config.restoreSession, () => {
                forgetSession();
                this.#session?.pause();
                this.#forgotten = true;
            });
            if (this.#app.rendered) this.#app.bringToFront();
            else return this.#app.render({ force: true });
        } catch (error) {
            console.error("Laziriti Optimization | Window layouts", error);
        }
    }

    async restoreAtStartup() {
        if (!this.active || this.#startup || bypassStartup()) return;
        const controller = new AbortController();
        this.#startup = controller;
        const session = this.#session;
        try {
            const windows = this.config.restoreSession ? session?.read() : startupWindows(loadStore());
            if (!windows?.length) {
                if (windows) session?.finish();
                return;
            }
            const external = windows.filter(record => record.external).length;
            const details = external ? await (session?.screens ?? screenDetails()) : null;
            if (controller.signal.aborted) return;
            if (session && this.config.confirmSession) {
                const confirmed = await confirmSession(windows.length, external, controller.signal);
                if (controller.signal.aborted) return;
                if (!confirmed) return session.finish();
            }
            // Сначала выносим окна, пока у браузера ещё действует активация от клика.
            if (session && external) windows.sort((a, b) => Number(b.external) - Number(a.external));
            session?.begin(windows);
            const result = await restore({ windows }, details, controller.signal, undefined, session?.rememberFailed);
            if (!controller.signal.aborted) session?.finish();
            if (!controller.signal.aborted && session?.hasFailedExternal) {
                ui.notifications.warn(t("ExternalFailed"));
            } else if (!controller.signal.aborted && (result.failed || result.inaccurate)) {
                ui.notifications.warn(t("StartupResult", result));
            }
        } catch (error) {
            if (!controller.signal.aborted) {
                console.error("Laziriti Optimization | Window layouts", error);
                ui.notifications.error(t("Error", { message: error?.message ?? String(error) }));
            }
        } finally {
            if (this.#startup === controller) this.#startup = null;
        }
    }

    #inject(root) {
        this.#button.mountSettings(root, {
            className: "lazopt-wl-open",
            icon: this.constructor.icon,
            label: game.i18n.localize(`${this.constructor.i18nKey}.Name`),
            onClick: () => this.open()
        });
    }
}

async function confirmSession(count, external, signal) {
    let dialog;
    const close = () => void dialog?.close();
    signal.addEventListener("abort", close, { once: true });
    try {
        return await foundry.applications.api.DialogV2.confirm({
            window: { title: t("SessionTitle") },
            content: `<p>${t("SessionQuestion", { count, external })}</p>${external ? `<p>${t("PopupHint")}</p>` : ""}`,
            yes: { label: t("SessionYes") }, no: { label: t("SessionNo") }, rejectClose: false,
            render: (_event, app) => {
                dialog = app;
                if (signal.aborted) close();
            }
        });
    } finally { signal.removeEventListener("abort", close); }
}
