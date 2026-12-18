import { Tidy5eFeature, TIDY_MODULE_ID } from "./common.js";
import { LazyItemTabs } from "./lazy-item-tabs-runtime.js";
import { primeInitialSize } from "./initial-size.js";
import { LocalItemTheme } from "./local-theme.js";
import { log } from "../../../core/logger.js";

/** Откладывает только монтаж штатных скрытых Svelte-вкладок предмета. */
export class Tidy5eLazyItemTabs extends Tidy5eFeature {
    static id = "tidy5eLazyItemTabs";
    static icon = "fa-solid fa-hourglass-half";

    static defineSettings() {
        return {
            initialSize: {
                type: new foundry.data.fields.BooleanField({ initial: false }),
                default: false
            },
            localTheme: {
                type: new foundry.data.fields.BooleanField({ initial: false }),
                default: false
            }
        };
    }

    #sessions = new Set();
    #themes = new Map();

    onEnable(config) {
        const Sheet = CONFIG.TIDY5E?.applications?.item?.Tidy5eItemSheetQuadrone;
        if (!Sheet?.prototype?._prepareContext) {
            throw new Error("Tidy 5e: compatible item sheet required");
        }
        const feature = this;
        if (config.localTheme && typeof Sheet.prototype.applyTidyTheming === "function") {
            this.patch(Sheet.prototype, "applyTidyTheming", original => function(...args) {
                const element = args[0] ?? this.element;
                const stylesheet = element?.ownerDocument?.getElementById("tidy5e-sheets-quadrone-theme-settings")?.sheet;
                if (!feature.active || !stylesheet || !element?.id) return original.apply(this, args);
                let state = feature.#themes.get(this);
                if (!state) {
                    const theme = new LocalItemTheme(element);
                    const sheet = this;
                    const close = () => {
                        theme.restore();
                        sheet.removeEventListener("close", close);
                        feature.#themes.delete(sheet);
                    };
                    state = { theme, close, restoreNative: () => original.call(sheet, element) };
                    feature.#themes.set(sheet, state);
                    sheet.addEventListener("close", close, { once: true });
                }
                return state.theme.apply(stylesheet, () => original.apply(this, args));
            });
            if (typeof Sheet.prototype.onThemeConfigChanged === "function") {
                this.patch(Sheet.prototype, "onThemeConfigChanged", original => function(...args) {
                    const result = original.apply(this, args);
                    // Живой предпросмотр Tidy пишет CSS напрямую перед этим callback.
                    // Снимаем прежние inline-значения, чтобы новые штатные правила были видны.
                    feature.#themes.get(this)?.theme.restore();
                    return result;
                });
            }
            this.onCleanup(() => {
                for (const state of [...this.#themes.values()]) {
                    state.close();
                    try { state.restoreNative(); }
                    catch (error) { log.error("Tidy local theme: restore failed", error); }
                }
                this.#themes.clear();
            });
        }
        if (config.initialSize && typeof Sheet.prototype._renderFrame === "function") {
            this.patch(Sheet.prototype, "_renderFrame", original => async function(options = {}) {
                const element = await original.call(this, options);
                if (feature.active && feature.config?.initialSize && options.isFirstRender) {
                    primeInitialSize(element, options.position);
                }
                return element;
            });
        }
        this.patch(Sheet.prototype, "_prepareContext", original => async function(options = {}) {
            const context = await original.call(this, options);
            // Уже открытые окна не перемонтируем; они будут оптимизированы после повторного открытия.
            if (!feature.active || !options.isFirstRender || !Array.isArray(context?.tabs)) return context;
            // Класс зарегистрирован на init, а публичный API Tidy публикует в своём ready.
            // Наш ready может идти раньше: получаем runtime при открытии, а не при включении.
            const framework = game.modules.get(TIDY_MODULE_ID)?.api?.svelte?.framework;
            if (typeof framework?.mount !== "function" || typeof framework?.unmount !== "function") return context;
            const session = new LazyItemTabs(this, framework, () => feature.#sessions.delete(session));
            feature.#sessions.add(session);
            return { ...context, tabs: session.prepare(context.tabs, context.currentTabId) };
        });
        this.onCleanup(() => {
            for (const session of this.#sessions) session.revealAll();
            this.#sessions.clear();
        });
    }
}
