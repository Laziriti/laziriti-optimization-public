import { MODULE_ID } from "../../../constants.js";
import { log } from "../../../core/logger.js";

export const FLAG = "macroSet";
export const IMAGE = "icons/svg/dice-target.svg";
export const MAX_DELAY = 2147483647;
export const PREFIX = "LAZOPT.Features.macroSets.UI";
export const t = (key, data) => data ? game.i18n.format(`${PREFIX}.${key}`, data)
    : game.i18n.localize(`${PREFIX}.${key}`);

export function canBuild() {
    return game.user?.can("MACRO_SCRIPT") && CONFIG.Macro.documentClass.canUserCreate(game.user);
}

export function editableSet(macro) {
    if (macro?.type !== "script" || !macro.canUserModify(game.user, "update")) return null;
    const set = macro.getFlag(MODULE_ID, FLAG);
    return set?.version === 1 && Array.isArray(set.entries) ? set : null;
}

export function readMacroDrop(transfer) {
    for (const format of ["text/plain", "application/json"]) {
        const raw = transfer?.getData(format)?.trim();
        if (!raw) continue;
        let data;
        try { data = JSON.parse(raw); }
        catch { data = { uuid: raw }; }

        const uuid = data?.uuid;
        if (typeof uuid === "string" && /^(Macro|Folder|Compendium)\./.test(uuid)) return uuid;
    }
    return null;
}

function folderId(document) {
    return typeof document.folder === "string" ? document.folder : document.folder?.id;
}

function byFolder(documents) {
    const groups = new Map();
    for (const doc of documents) {
        const id = folderId(doc);
        const group = groups.get(id);
        if (group) group.push(doc);
        else groups.set(id, [doc]);
    }
    return groups;
}

function order(documents, alphabetical = false) {
    return [...(documents ?? [])].sort((a, b) => {
        const difference = alphabetical ? 0 : (a.sort ?? 0) - (b.sort ?? 0);
        return difference || (a.name ?? "").localeCompare(b.name ?? "", game.i18n.lang, { numeric: true });
    });
}

export async function droppedMacros(uuid, recursive, signal) {
    const parsed = foundry.utils.parseUuid(uuid);
    if (!["Macro", "Folder"].includes(parsed?.type)) throw new Error(t("DropInvalid"));
    const pack = uuid.startsWith("Compendium.") ? parsed.collection : null;
    if (uuid.startsWith("Compendium.") && (!pack?.visible || pack.documentName !== "Macro")) {
        throw new Error(t("DropInvalid"));
    }
    const doc = await foundry.utils.fromUuid(uuid);
    signal.throwIfAborted();
    if (doc?.documentName === "Macro") {
        return { macros: doc.visible ? [doc] : [], unavailable: doc.visible ? 0 : 1 };
    }
    if (doc?.documentName !== "Folder" || doc.type !== "Macro") throw new Error(t("DropInvalid"));

    const index = pack ? await pack.getIndex({ fields: ["folder", "sort"] }) : game.macros;
    signal.throwIfAborted();
    const entries = byFolder(index);
    const folders = recursive ? byFolder(pack?.folders ?? game.folders.filter(folder => folder.type === "Macro")) : new Map();
    const visited = new Set();
    const ordered = [];
    const visit = folder => {
        if (visited.has(folder.id)) return;
        visited.add(folder.id);
        const alphabetical = folder.sorting === "a";
        ordered.push(...order(entries.get(folder.id), alphabetical));
        for (const child of order(folders.get(folder.id), alphabetical)) visit(child);
    };
    visit(doc);

    if (!pack) return { macros: ordered.filter(macro => macro.visible), unavailable: 0 };

    const macros = [];
    let unavailable = 0;
    for (let offset = 0; offset < ordered.length; offset += 100) {
        const ids = ordered.slice(offset, offset + 100).map(entry => entry._id);
        try {
            const documents = await pack.getDocuments({ _id__in: ids });
            const visible = new Map(documents.filter(macro => macro.visible).map(macro => [macro.id, macro]));
            for (const id of ids) {
                if (visible.has(id)) macros.push(visible.get(id));
                else unavailable++;
            }
        } catch (error) {
            log.warn("macroSets", error);
            unavailable += ids.length;
        }
        signal.throwIfAborted();
    }
    return { macros, unavailable };
}

export function parseDelay(value, label) {
    const delay = Number(value);
    if (!String(value ?? "").trim() || !Number.isInteger(delay) || delay < 0 || delay > MAX_DELAY) {
        throw new Error(t("InvalidDelay", { label, max: MAX_DELAY }));
    }
    return delay;
}
