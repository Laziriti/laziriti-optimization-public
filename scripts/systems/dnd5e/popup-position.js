import { MODULE_ID } from "../../constants.js";
import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

const I18N = "LAZOPT.Features.dnd5ePopupPosition";

const MODES = ["center", "click", "remember"];

/** Ширина окон по умолчанию (px), если в настройках окна она не числом. */
const DEFAULT_WIDTH = { usage: 420, roll: 400 };

/** Отступ от краёв экрана и оценка высоты окна, пока оно не отрисовано (px). */
const MARGIN = 8;
const ESTIMATED_HEIGHT = 320;

/** dnd5e ставит окна броска атаки и урона на `window.innerWidth - 710` по горизонтали (у правой панели). */
const SYSTEM_RIGHT_OFFSET = 710;

/** Окно ставится так, чтобы курсор оказался на этом расстоянии от его верхнего края (px). */
const CURSOR_OFFSET_TOP = 60;

const storageKey = () => `${MODULE_ID}.popupPosition.${game.world.id}`;

const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

/**
 * Положение окон применения и броска (D&D 5e).
 *
 * По умолчанию dnd5e открывает окно применения заклинания/активности и окно настройки броска
 * по центру экрана. Если интерфейса много, до центра далеко тянуться от кнопки, по которой кликнули.
 * Для каждого из двух окон на выбор:
 *   - «по центру» — как в системе;
 *   - «у места клика» — под курсором, где только что кликнули (если клик был давно или окно
 *     открыто не мышью, остаётся центр);
 *   - «запомнить» — там, где игрок оставил это окно в прошлый раз: перетянул, закрыл — в следующий
 *     раз оно появится там же. Положение хранится в браузере (localStorage) отдельно для каждого мира.
 *
 * Положение подставляется в параметры окна до первой отрисовки (`_initializeApplicationOptions`),
 * поэтому окно сразу появляется в нужном месте, без прыжка из центра. Окно не выходит за края экрана.
 * Окна, которым вызывающий код сам задал положение, не трогаются.
 *
 * Окна броска (атака, урон, проверки, спасброски) — это `RollConfigurationDialog` и его наследники.
 * Классы берутся из `dnd5e.applications` (activity.ActivityUsageDialog и dice.RollConfigurationDialog).
 * Пути сверены по исходникам dnd5e 6.1.x на GitHub; на установленной версии (6.0.6) проверить в игре.
 */
export class Dnd5ePopupPosition extends Feature {
    static id = "dnd5ePopupPosition";
    static systems = ["dnd5e"];
    static icon = "fa-solid fa-window-restore";
    static kind = "convenience";
    static section = "dialogs";

    static defineSettings() {
        const { NumberField, StringField } = foundry.data.fields;

        const choices = Object.fromEntries(MODES.map(id => [id, `${I18N}.Modes.${id}`]));
        const mode = initial => ({
            type: new StringField({ required: true, blank: false, choices, initial }),
            default: initial,
            group: "modes"
        });

        return {
            usageMode: mode("click"),
            rollMode: mode("click"),
            maxAge: {
                type: new NumberField({
                    required: true, nullable: false, integer: true, min: 1, max: 30, step: 1, initial: 5
                }),
                default: 5,
                group: "modes"
            }
        };
    }

    /** Последний клик мышью: { x, y, time }. */
    #click = null;

    onEnable() {
        const apps = globalThis.dnd5e?.applications;
        const classes = {
            usage: apps?.activity?.ActivityUsageDialog,
            roll: apps?.dice?.RollConfigurationDialog
        };

        const found = Object.entries(classes).filter(([, DialogClass]) => typeof DialogClass === "function");
        if (!found.length) throw new Error("dnd5e dialog classes not found (dnd5e.applications)");
        for (const [kind, DialogClass] of Object.entries(classes)) {
            if (typeof DialogClass !== "function") {
                log.warn(`dnd5ePopupPosition: dialog class for "${kind}" not found, skipped`);
            }
        }

        this.listen(document, "pointerdown", event => {
            this.#click = { x: event.clientX, y: event.clientY, time: performance.now() };
        }, { capture: true, passive: true });
        this.onCleanup(() => { this.#click = null; });

        const feature = this;
        for (const [kind, DialogClass] of found) {
            this.patch(DialogClass.prototype, "_initializeApplicationOptions", original => function(...args) {
                const config = original.apply(this, args);
                try {
                    feature.#place(kind, config);
                } catch (error) {
                    log.error("dnd5ePopupPosition: failed to position dialog", error);
                }
                return config;
            });

            // Диагностика: где окно оказалось после первой отрисовки (видно, если его сдвинул кто-то ещё).
            this.patch(DialogClass.prototype, "_onRender", original => async function(context, options) {
                const result = await original.call(this, context, options);
                if (options?.isFirstRender) {
                    const { left, top } = this.position ?? {};
                    log.debug(`dnd5ePopupPosition: "${kind}" first render, class ${this.constructor.name}`,
                        { left, top, style: { left: this.element?.style.left, top: this.element?.style.top } });
                }
                return result;
            });

            this.patch(DialogClass.prototype, "close", original => function(...args) {
                try {
                    feature.#remember(kind, this);
                } catch (error) {
                    log.error("dnd5ePopupPosition: failed to remember position", error);
                }
                return original.apply(this, args);
            });
        }
    }

    /* ---------------------------------------------------- */

    #mode(kind) {
        return this.config[(kind === "usage") ? "usageMode" : "rollMode"];
    }

    #place(kind, config) {
        const mode = this.#mode(kind);
        log.debug(`dnd5ePopupPosition: dialog "${kind}" created, mode "${mode}"`);
        if (mode === "center") return;

        const position = config.position ??= {};

        // dnd5e сам ставит окна атаки и урона: по вертикали у клика, по горизонтали у правого края (у чата).
        // Это положение по умолчанию, а не решение вызывающего кода, поэтому его можно заменить.
        const systemDefault = (kind === "roll") && (position.left === (window.innerWidth - SYSTEM_RIGHT_OFFSET));

        // Вызывающий код сам задал положение — не вмешиваемся.
        if (!systemDefault && (Number.isFinite(position.left) || Number.isFinite(position.top))) {
            log.debug(`dnd5ePopupPosition: "${kind}" position already set by caller, skipped`, { ...position });
            return;
        }

        const width = Number.isFinite(position.width) ? position.width : DEFAULT_WIDTH[kind];

        let point = null;
        if (mode === "click") {
            const click = this.#click;
            const fresh = click && ((performance.now() - click.time) <= (this.config.maxAge * 1000));
            if (fresh) point = { left: click.x - (width / 2), top: click.y - CURSOR_OFFSET_TOP };
        } else if (mode === "remember") {
            point = this.#load()[kind] ?? null;
        }
        if (!point) return log.debug(`dnd5ePopupPosition: "${kind}" no point (no fresh click / nothing saved)`);

        position.left = clamp(point.left, MARGIN, window.innerWidth - width - MARGIN);
        position.top = clamp(point.top, MARGIN, window.innerHeight - ESTIMATED_HEIGHT - MARGIN);
        log.debug(`dnd5ePopupPosition: "${kind}" placed at`, position.left, position.top);
    }

    /** Запомнить положение закрываемого окна (только в режиме «запомнить»). */
    #remember(kind, app) {
        if (this.#mode(kind) !== "remember") return;

        const { left, top } = app.position ?? {};
        if (!Number.isFinite(left) || !Number.isFinite(top)) return;

        const saved = this.#load();
        saved[kind] = { left, top };
        try {
            localStorage.setItem(storageKey(), JSON.stringify(saved));
        } catch (error) {
            log.warn("dnd5ePopupPosition: cannot save position", error);
        }
    }

    #load() {
        try {
            const saved = JSON.parse(localStorage.getItem(storageKey()) ?? "{}");
            if (!saved || (typeof saved !== "object")) return {};

            for (const kind of Object.keys(saved)) {
                const { left, top } = saved[kind] ?? {};
                if (!Number.isFinite(left) || !Number.isFinite(top)) delete saved[kind];
            }
            return saved;
        } catch {
            return {};
        }
    }
}
