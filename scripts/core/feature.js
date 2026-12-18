import { I18N, MODULE_ID } from "../constants.js";
import { log } from "./logger.js";
import { wrapMethod } from "./method-patch.js";

/** Типы фич для фильтра в окне настроек (порядок — порядок кнопок фильтра). */
export const FEATURE_KINDS = Object.freeze(["optimization", "convenience", "diagnostic"]);

/**
 * Базовый класс оптимизации.
 *
 * Наследник описывает:
 *   static id              — уникальный camelCase-идентификатор (часть ключа настроек);
 *   static systems         — null (любая система) или массив id систем, например ["dnd5e"];
 *   static defaultEnabled  — включена ли по умолчанию (по умолчанию нет: пользователь включает сам);
 *   static gmOnly          — только ГМ видит настройки; по умолчанию фича тоже запускается только у него;
 *   static lockable        — можно ли мастеру запретить фичу игрокам (по умолчанию да); у фич, которые должны работать у игроков всегда, ставить false;
 *   static icon            — иконка вкладки в окне настроек;
 *   static kind            — "optimization" (по умолчанию: ускоряет Foundry), "convenience" (удобство) или "diagnostic" (только меряет); влияет на фильтр в окне настроек;
     *   static section         — подзаголовок в списке фич общего или системного меню (LAZOPT.Sections.<section>), опционально;
 *   static defineSettings() — { key: { type: DataField, default, group? } } тонкие настройки
 *                            (group — раздел внутри вкладки, подпись LAZOPT.Features.<id>.Groups.<group>);
 *   onEnable(config) / onDisable() — применение и полный откат.
 *
 * Хуки, слушатели и прочие ресурсы, зарегистрированные через
 * hook() / listen() / onCleanup(), снимаются автоматически при выключении.
 */
export class Feature {
    static id = "";
    static systems = null;
    static defaultEnabled = false;

    /** Общий переключатель мира допускается для управляемых ГМом фич с приёмником у всех клиентов. */
    static enabledScope = "client";

    /** Даёт ГМу личное включение и независимое включение для всех через настройку мира. */
    static shared = false;

    /** Нужно ли запустить фичу в мире независимо от личного переключателя. */
    static isShared() {
        return this.shared && game.settings.get(MODULE_ID, `${this.id}.shared`);
    }

    /** Иконка вкладки в окне настроек (Font Awesome). */
    static icon = "fa-solid fa-bolt";

    /** Тип фичи: см. FEATURE_KINDS. Используется только для фильтра и группировки в окне настроек. */
    static kind = "optimization";

    /** Раздел в списке фич: фичи с одинаковым разделом идут подряд под общим заголовком. */
    static section = null;

    /** Фича привязана к игровой системе (живёт в окне «Системные оптимизации»). */
    static get isSystemSpecific() {
        return Array.isArray(this.systems);
    }

    /** Ключи локализации: LAZOPT.Features.<id>.Name / .Hint / .Settings.<key>.Name|Hint */
    static get i18nKey() {
        return `${I18N}.Features.${this.id}`;
    }

    /** @returns {Record<string, {type: foundry.data.fields.DataField, default?: any}>} */
    static defineSettings() {
        if (this.shared) {
            return {
                shared: { type: new foundry.data.fields.BooleanField(), scope: "world", default: false }
            };
        }
        return {};
    }

    static isSupported() {
        return !this.systems || this.systems.includes(game.system.id);
    }

    /** true — настройки видит только ГМ; запуск у игроков возможен через shared. */
    static gmOnly = false;

    /** true — мастер может запретить фичу игрокам (настройка мира «Запретить игрокам»). У ГМа запрет не действует. */
    static lockable = true;

    /** Доступна ли фича текущему пользователю (вызывать после init — тогда уже известен game.user). */
    static isAvailable() {
        return !this.gmOnly || Boolean(game.user?.isGM);
    }

    active = false;
    config = null;

    #cleanups = [];

    get id() {
        return this.constructor.id;
    }

    /* ---------------------------------------------------- */

    enable(config) {
        if (this.active) return;

        this.active = true;
        this.config = config;

        try {
            this.onEnable(config);
            log.debug(`"${this.id}" enabled`, config);
        } catch (error) {
            log.error(`"${this.id}" failed to enable, rolling back`, error);
            this.disable();
            throw error;
        }
    }

    disable() {
        if (!this.active) return;

        try {
            this.onDisable();
        } catch (error) {
            log.error(`"${this.id}" failed to disable cleanly`, error);
        } finally {
            for (const cleanup of this.#cleanups.splice(0).reverse()) {
                try {
                    cleanup();
                } catch (error) {
                    log.error(`"${this.id}" cleanup error`, error);
                }
            }

            this.active = false;
            this.config = null;
            log.debug(`"${this.id}" disabled`);
        }
    }

    restart(config) {
        this.disable();
        this.enable(config);
    }

    /* ---------------------------------------------------- */

    /** @abstract */
    onEnable(_config) {}

    /** @abstract */
    onDisable() {}

    /* ---------------------------------------------------- */

    hook(name, handler) {
        const id = Hooks.on(name, handler);
        this.onCleanup(() => Hooks.off(name, id));
        return id;
    }

    listen(target, type, handler, options) {
        target.addEventListener(type, handler, options);
        this.onCleanup(() => target.removeEventListener(type, handler, options));
    }

    /** При выключении снять обёртку или пропускать через неё вызовы, пока её удерживает другой патч. */
    patch(target, name, make) {
        requireMethod(target, name);
        this.onCleanup(wrapMethod(target, name, make));
    }

    onCleanup(fn) {
        this.#cleanups.push(fn);
    }
}

/** До подмены проверяем, что исходный метод по-прежнему существует. */
export function requireMethod(target, name) {
    if (typeof target?.[name] !== "function") {
        throw new Error(game.i18n.format("LAZOPT.Tools.MissingMethod", { name }));
    }
}
