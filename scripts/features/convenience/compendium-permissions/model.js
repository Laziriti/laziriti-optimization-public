export const ROLES = ["PLAYER", "TRUSTED", "ASSISTANT"];
export const LEVELS = ["NONE", "LIMITED", "OBSERVER", "OWNER"];

export class CompendiumConfigurationChanged extends Error {}

export function canConfigureCompendium(pack, user = game.user) {
    return user.isGM && user.can("SETTINGS_MODIFY")
        && pack.getUserLevel(user) === CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER;
}

export function compendiumDrop(data, packs) {
    if (data?.type === "Compendium" && typeof data.collection === "string") {
        const pack = packs.get(data.collection);
        if (pack) return { kind: "pack", id: pack.collection, name: pack.title };
    }
    if (data?.type === "Folder" && typeof data.uuid === "string" && data.uuid.startsWith("Folder.")) {
        const folder = packs.folders.get(data.uuid.slice("Folder.".length));
        if (folder?.type === "Compendium") return { kind: "folder", id: folder.id, name: folder.name };
    }
    return null;
}

export function selectCompendiums(packs, type, sources) {
    const ids = new Set();
    const folders = new Set();
    for (const { kind, id } of sources) (kind === "folder" ? folders : ids).add(id);

    return Array.from(packs).filter(pack => {
        if (pack.documentName === type || ids.has(pack.collection)) return true;
        const folder = folders.size ? pack.folder : null;
        return folder && (folders.has(folder.id) || folder.ancestors.some(parent => folders.has(parent.id)));
    });
}

export function planOwnership(config, packs, changes, user = game.user) {
    const settings = { ...config };
    let changed = 0;
    let skipped = 0;
    for (const pack of packs) {
        if (!canConfigureCompendium(pack, user)) {
            skipped++;
            continue;
        }
        const ownership = { ...pack.ownership, GAMEMASTER: "OWNER" };
        let needsUpdate = false;
        for (const role of ROLES) {
            const level = changes[role];
            const allowed = LEVELS.includes(level) || (level === "INHERIT" && role !== "PLAYER");
            if (!allowed || (ownership[role] ?? "INHERIT") === level) continue;
            ownership[role] = level;
            needsUpdate = true;
        }
        if (!needsUpdate) continue;
        settings[pack.collection] = { ...config[pack.collection], ownership };
        changed++;
    }
    return { settings, changed, skipped };
}

export async function saveOwnership(packs, changes) {
    const { CONFIG_SETTING } = foundry.documents.collections.CompendiumCollection;
    const getSetting = () => game.settings.get("core", CONFIG_SETTING, { document: true });
    const original = getSetting();
    const { deepClone, equals, randomID } = foundry.utils;
    const before = deepClone(original.value);
    const plan = planOwnership(before, packs, changes);
    if (!plan.changed) return plan;

    const requestId = randomID();
    let stale = false;
    const check = (setting, options) => {
        if (setting.key !== `core.${CONFIG_SETTING}` || options.lazoptCompendiumWrite !== requestId) return;
        const latest = getSetting();
        if (latest.id === original.id && equals(latest.value, before)) return;
        stale = true;
        return false;
    };
    // Проверяем снимок в pre-хуке, после асинхронной подготовки штатного запроса Foundry.
    const creating = Hooks.on("preCreateSetting", (setting, _source, options) => check(setting, options));
    const updating = Hooks.on("preUpdateSetting", (setting, _source, options) => check(setting, options));
    try {
        const saved = await game.settings.set("core", CONFIG_SETTING, plan.settings, {
            document: true, lazoptCompendiumWrite: requestId
        });
        if (stale) throw new CompendiumConfigurationChanged();
        const config = game.settings.settings.get(`core.${CONFIG_SETTING}`);
        if (!saved || !equals(getSetting().value, config.type.clean(plan.settings))) {
            throw new Error("Compendium configuration did not match the saved plan");
        }
        return plan;
    } finally {
        Hooks.off("preCreateSetting", creating);
        Hooks.off("preUpdateSetting", updating);
    }
}
