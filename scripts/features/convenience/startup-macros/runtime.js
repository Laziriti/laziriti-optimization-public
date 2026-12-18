import { MODULE_ID } from "../../../constants.js";
import { log } from "../../../core/logger.js";

export const FEATURE_ID = "startupMacros";
export const ENABLED_KEY = `${FEATURE_ID}.enabled`;
export const ENTRIES_KEY = `${FEATURE_ID}.entries`;
export const AUDIENCES = ["gm", "all", "selected"];
export const PHASES = ["ready", "setup"];

const attempted = new Set();

export function registerStartupMacroSettings() {
    const { ArrayField, DocumentIdField, SchemaField, StringField } = foundry.data.fields;
    const choice = choices => new StringField({ required: true, nullable: false, choices, initial: choices[0] });
    game.settings.register(MODULE_ID, ENTRIES_KEY, {
        name: "LAZOPT.Features.startupMacros.Settings.entries.Name",
        hint: "LAZOPT.Features.startupMacros.Settings.entries.Hint",
        scope: "world",
        config: false,
        type: new ArrayField(new SchemaField({
            macroId: new DocumentIdField({ required: true, nullable: false }),
            revision: new StringField({ required: true, nullable: false, blank: false }),
            audience: choice(AUDIENCES),
            phase: choice(PHASES),
            users: new ArrayField(new DocumentIdField({ nullable: false }))
        })),
        default: []
    });
}

export function startupMacroConfig() {
    const setting = game.settings.get(MODULE_ID, ENTRIES_KEY, { document: true });
    // SETTINGS_MODIFY можно выдать игроку. Для автозапуска нужен сохранённый ГМом список.
    const trusted = !setting.id || Boolean(game.users.get(setting._stats?.lastModifiedBy)?.isGM);
    return { trusted, entries: trusted && Array.isArray(setting.value) ? setting.value : [] };
}

export function macroRevision(macro) {
    const stats = macro?._stats;
    if (macro?.type !== "script" || !Number.isFinite(stats?.modifiedTime) || !stats.lastModifiedBy) return null;
    // Foundry заполняет эти поля на сервере. Любое сохранение документа требует переподтверждения.
    return JSON.stringify([stats.createdTime, stats.modifiedTime, stats.lastModifiedBy]);
}

export function runStartupMacros(phase) {
    if (!game.settings.get(MODULE_ID, ENABLED_KEY)) return;
    const { trusted, entries } = startupMacroConfig();
    if (!trusted) {
        log.warn("Startup macros: the world list must be saved by a GM.");
        return;
    }

    const user = game.user;
    for (const entry of entries) {
        if (entry.phase !== phase || attempted.has(entry.macroId)) continue;
        const matches = entry.audience === "all" || (entry.audience === "gm" && user.isGM)
            || (entry.audience === "selected" && entry.users.includes(user.id));
        if (!matches) continue;

        const macro = game.macros.get(entry.macroId);
        const revision = macroRevision(macro);
        if (!revision || revision !== entry.revision || !macro.canExecute) {
            log.warn(`Startup macro ${entry.macroId}: unavailable, changed, or permission denied.`);
            continue;
        }

        attempted.add(entry.macroId);
        // В setup вызов синхронный, чтобы макрос успел подписаться на первый canvasReady.
        // Промисы отдельных макросов не задерживают ни Foundry, ни соседние записи.
        const onError = error => log.error(`Startup macro "${macro.name}" (${macro.id}) failed`, error);
        try {
            Promise.resolve(macro.execute()).catch(onError);
        } catch (error) {
            onError(error);
        }
    }
}
