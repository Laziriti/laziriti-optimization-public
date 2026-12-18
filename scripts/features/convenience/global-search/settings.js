import { MODULE_ID } from "../../../constants.js";
import { registry } from "../../../core/registry.js";
import { canAccessSetting } from "../../../core/settings-utils.js";

function namespaceInfo(namespace) {
    if (namespace === "core") return { category: "core", name: game.i18n.localize("PACKAGECONFIG.TABS.core") };
    if (namespace === game.system.id) return { category: "system", name: game.system.title };
    const module = game.modules.get(namespace);
    return module ? { category: module.id, name: module.title }
        : { category: "unmapped", name: game.i18n.localize("PACKAGECONFIG.TABS.unmapped") };
}

export function findSettings(terms, normalize) {
    const results = [];
    const add = (id, kind, name, source, hint, extra = {}) => {
        if (!name) return;
        name = game.i18n.localize(name);
        const text = normalize([name, source, hint && game.i18n.localize(hint)].filter(Boolean).join(" "));
        if (terms.every(term => text.includes(term))) {
            results.push({ id, type: "Setting", kind, name, source, ...extra });
        }
    };

    for (const [id, menu] of game.settings.menus) {
        if (!canAccessSetting(id, menu.restricted)) continue;
        add(id, "menu", menu.name, namespaceInfo(menu.namespace).name, menu.hint);
    }
    for (const [id, setting] of game.settings.settings) {
        if (!setting.config || !canAccessSetting(id, setting.scope === "world")) continue;
        add(id, "field", setting.type?.label || setting.name, namespaceInfo(setting.namespace).name,
            setting.type?.hint || setting.hint);
    }
    for (const feature of registry.available()) {
        const i18n = feature.constructor.i18nKey;
        const featureName = game.i18n.localize(`${i18n}.Name`);
        add(feature.id, "feature", `${i18n}.Name`, namespaceInfo(MODULE_ID).name,
            `${i18n}.Hint`, { feature: feature.id });
        for (const id of registry.settingKeys(feature.id)) {
            const key = `${MODULE_ID}.${feature.id}.${id}`;
            const setting = game.settings.settings.get(key);
            if (!setting || setting.config || !canAccessSetting(key, setting.scope === "world")) continue;
            add(key, "feature", setting.name, featureName, setting.hint, { feature: feature.id });
        }
    }
    return results;
}

export async function openSetting(result, signal) {
    const { id, kind } = result;
    if (kind === "menu") {
        const menu = game.settings.menus.get(id);
        if (!menu || !canAccessSetting(id, menu.restricted)) return false;
        await new menu.type().render(true);
        return true;
    }

    const field = id !== result.feature ? game.settings.settings.get(id) : null;
    if (field && !canAccessSetting(id, field.scope === "world")) return false;
    if (kind === "field") {
        if (!field?.config) return false;
        const app = game.settings.sheet;
        await app.render(true);
        if (signal.aborted) return false;
        app.search("");
        app.changeTab(namespaceInfo(field.namespace).category, "categories");
        revealField(app, id);
        return true;
    }

    const feature = registry.features.get(result.feature);
    if (!feature?.constructor.isAvailable() || (id !== result.feature && !field)) return false;
    const featureId = result.feature;
    const Menu = feature.constructor.isSystemSpecific
        ? (await import("../../../core/system-settings-menu.js")).SystemSettingsMenu
        : (await import("../../../core/settings-menu.js")).SettingsMenu;
    if (signal.aborted) return false;
    const app = foundry.applications.instances.get(Menu.DEFAULT_OPTIONS.id) ?? new Menu();
    await app.openFeatureSettings(featureId);
    if (signal.aborted) return false;
    if (field) revealField(app, id);
    return true;
}

function revealField(app, id) {
    const input = app.element?.querySelector(`[name="${CSS.escape(id)}"]`);
    const group = input?.closest(".form-group") ?? input;
    group?.scrollIntoView({ block: "center" });
    group?.animate([{ backgroundColor: "rgb(255 160 42 / 35%)" }, { backgroundColor: "transparent" }],
        { duration: 1450 });
}
