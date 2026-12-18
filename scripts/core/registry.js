import { MODULE_ID } from "../constants.js";
import { log } from "./logger.js";
import { canEditFeatureSetting } from "./settings-utils.js";

/** Hooks.callAll(STATE_HOOK, featureId, active) — после каждого применения настроек. */
export const STATE_HOOK = `${MODULE_ID}.stateChanged`;

/** Hooks.callAll(LOCK_HOOK) — мастер изменил список фич, запрещённых игрокам. */
export const LOCK_HOOK = `${MODULE_ID}.lockChanged`;

/** Ключ настройки мира со списком id фич, запрещённых игрокам. */
const LOCK_KEY = "lockedFeatures";

/**
 * Реестр оптимизаций: регистрирует настройки и синхронизирует
 * состояние каждой фичи со значениями этих настроек.
 *
 * Ключи настроек:
 *   <featureId>.enabled  — видна в стандартном окне настроек модуля;
 *   <featureId>.<param>  — тонкие настройки, редактируются в меню модуля.
 */
class FeatureRegistry {
    /** @type {Map<string, import("./feature.js").Feature>} */
    features = new Map();
    diagnostics = new Map();
    history = [];

    #started = false;
    #snapshots = new Map();
    #reconcilers = new Map();

    register(FeatureClass) {
        if (!FeatureClass.id) throw new Error("Feature without static id");
        if (this.features.has(FeatureClass.id)) {
            throw new Error(`Feature "${FeatureClass.id}" already registered`);
        }
        if (!FeatureClass.isSupported()) {
            log.debug(`"${FeatureClass.id}" skipped: system "${game.system.id}" not supported`);
            return;
        }

        this.features.set(FeatureClass.id, new FeatureClass());
    }

    /* ---------------------------------------------------- */
    /*  Settings                                            */
    /* ---------------------------------------------------- */

    registerSettings() {
        const { BooleanField, SetField, StringField } = foundry.data.fields;

        for (const feature of this.features.values()) {
            const FeatureClass = feature.constructor;
            const i18n = FeatureClass.i18nKey;
            const changed = key => () => {
                this.history.unshift({ time: Date.now(), key: `${feature.id}.${key}` });
                if (this.history.length > 100) this.history.pop();
                this.#queueReconcile(feature.id);
            };

            game.settings.register(MODULE_ID, `${feature.id}.enabled`, {
                name: `${i18n}.Name`,
                label: `${i18n}.Name`,
                hint: `${i18n}.Hint`,
                scope: FeatureClass.enabledScope,
                // Переключается в окне модуля — в стандартных настройках не показываем.
                config: false,
                type: new BooleanField(),
                default: FeatureClass.defaultEnabled,
                onChange: changed("enabled")
            });

            for (const [key, { group, ...data }] of Object.entries(FeatureClass.defineSettings())) {
                game.settings.register(MODULE_ID, `${feature.id}.${key}`, {
                    name: `${i18n}.Settings.${key}.Name`,
                    label: `${i18n}.Settings.${key}.Name`,
                    hint: `${i18n}.Settings.${key}.Hint`,
                    scope: "client",
                    config: false,
                    ...data,
                    onChange: changed(key)
                });
            }
        }

        // Запрет фич игрокам: настройка мира, меняет только мастер. Видна в стандартных «Настройках игры».
        const lockable = [...this.features.values()].filter(feature =>
            feature.constructor.lockable && !feature.constructor.gmOnly
        );
        if (lockable.length) {
            const choices = Object.fromEntries(
                lockable.map(feature => [feature.id, `${feature.constructor.i18nKey}.Name`])
            );

            game.settings.register(MODULE_ID, LOCK_KEY, {
                name: "LAZOPT.Settings.lockedFeatures.Name",
                hint: "LAZOPT.Settings.lockedFeatures.Hint",
                scope: "world",
                config: true,
                type: new SetField(new StringField({ choices })),
                default: [],
                onChange: () => this.#onLockChanged()
            });
        }
    }

    /**
     * Фичи, доступные текущему пользователю (без gmOnly для не-ГМов).
     * @param {"core"|"system"} [scope]  только общие или только системные
     */
    available(scope) {
        return [...this.features.values()].filter(feature => {
            const FeatureClass = feature.constructor;
            if (!FeatureClass.isAvailable()) return false;
            if (scope === "core") return !FeatureClass.isSystemSpecific;
            if (scope === "system") return FeatureClass.isSystemSpecific;
            return true;
        });
    }

    settingKeys(featureId) {
        const FeatureClass = this.features.get(featureId)?.constructor;
        if (!FeatureClass) return [];
        return Object.keys(FeatureClass.defineSettings());
    }

    /**
     * Запрещена ли фича текущему пользователю мастером. У ГМа запрета нет.
     * Запрет не стирает личную настройку игрока: после снятия запрета фича вернётся в прежнее состояние.
     */
    isLocked(featureId) {
        if (game.user?.isGM) return false;

        const FeatureClass = this.features.get(featureId)?.constructor;
        if (!FeatureClass?.lockable) return false;
        if (!game.settings.settings.has(`${MODULE_ID}.${LOCK_KEY}`)) return false;

        return new Set(game.settings.get(MODULE_ID, LOCK_KEY)).has(featureId);
    }

    isEnabled(featureId) {
        return game.settings.get(MODULE_ID, `${featureId}.enabled`);
    }

    getConfig(featureId) {
        const config = {};
        for (const key of this.settingKeys(featureId)) {
            config[key] = game.settings.get(MODULE_ID, `${featureId}.${key}`);
        }
        return config;
    }

    /* ---------------------------------------------------- */
    /*  Lifecycle                                           */
    /* ---------------------------------------------------- */

    start() {
        this.#started = true;
        for (const id of this.features.keys()) this.reconcile(id);
    }

    /**
     * Привести фичу в соответствие с настройками:
     * включить, выключить или перезапустить при изменении параметров.
     */
    reconcile(featureId) {
        const feature = this.features.get(featureId);
        if (!feature || !this.#started) return;

        const status = { state: "off", ms: this.diagnostics.get(featureId)?.ms };
        this.diagnostics.set(featureId, status);
        try {
            this.#apply(feature, status);
        } catch (error) {
            this.#snapshots.delete(featureId);
            status.state = "error";
            status.error = error?.message ?? String(error);
            log.error(`"${featureId}" failed to reconcile`, error);
            ui.notifications.error(game.i18n.format("LAZOPT.Notifications.EnableFailed", {
                name: game.i18n.localize(`${feature.constructor.i18nKey}.Name`)
            }));
        } finally {
            Hooks.callAll(STATE_HOOK, featureId, feature.active);
        }
    }

    #apply(feature, status) {
        const featureId = feature.id;
        const FeatureClass = feature.constructor;
        const personal = FeatureClass.isAvailable() && this.isEnabled(featureId);
        const shared = FeatureClass.isShared();
        const locked = (personal || shared) && this.isLocked(featureId);
        const wanted = (personal || shared) && !locked;

        if (!wanted) {
            if (locked) status.state = "locked";
            feature.disable();
            this.#snapshots.delete(featureId);
            return;
        }

        const config = this.getConfig(featureId);
        if (FeatureClass.shared) delete config.shared;
        const snapshot = serialize(config);

        status.state = shared ? "shared" : "active";
        if (feature.active && this.#snapshots.get(featureId) === snapshot) return;

        const start = performance.now();
        try {
            if (feature.active) feature.restart(config);
            else feature.enable(config);
            this.#snapshots.set(featureId, snapshot);
        } finally {
            status.ms = performance.now() - start;
        }
    }

    /** Несколько настроек меняются подряд (меню) — применяем один раз. */
    #queueReconcile(featureId) {
        let fn = this.#reconcilers.get(featureId);
        if (!fn) {
            fn = foundry.utils.debounce(() => this.reconcile(featureId), 50);
            this.#reconcilers.set(featureId, fn);
        }
        fn();
    }

    /** Мастер изменил запреты: у игрока сразу применяем состояние всех фич и сообщаем окнам настроек. */
    #onLockChanged() {
        for (const id of this.features.keys()) this.reconcile(id);
        Hooks.callAll(LOCK_HOOK);
    }

    /* ---------------------------------------------------- */
    /*  API для макросов                                    */
    /* ---------------------------------------------------- */

    async setEnabled(featureId, value) {
        const feature = this.features.get(featureId);
        if (!feature) throw new Error(`Unknown feature "${featureId}"`);
        if (!feature.constructor.isAvailable()) return false;
        if (!canEditFeatureSetting(game.settings.settings.get(`${MODULE_ID}.${featureId}.enabled`))) return false;

        if (value && this.isLocked(featureId)) {
            ui.notifications.warn(game.i18n.format("LAZOPT.Notifications.Locked", {
                name: game.i18n.localize(`${feature.constructor.i18nKey}.Name`)
            }));
            return false;
        }

        await game.settings.set(MODULE_ID, `${featureId}.enabled`, Boolean(value));
        return true;
    }

    async toggle(featureId) {
        const value = !this.isEnabled(featureId);
        const done = await this.setEnabled(featureId, value);
        return done ? value : this.isEnabled(featureId);
    }
}

function serialize(config) {
    return JSON.stringify(config, (_key, value) =>
        value instanceof Set ? [...value].sort() : value
    );
}

export const registry = new FeatureRegistry();
