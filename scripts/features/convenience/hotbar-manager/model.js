export const I18N = "LAZOPT.Features.hotbarManager";
export const PAGES = [1, 2, 3, 4, 5];
export const PAGE_SIZE = 10;
export const PERMISSIONS = ["none", "LIMITED", "OBSERVER", "OWNER"];

export function t(key, data) {
    return data ? game.i18n.format(`${I18N}.${key}`, data) : game.i18n.localize(`${I18N}.${key}`);
}

export function slotNumbers(page) {
    const first = page ? (page - 1) * PAGE_SIZE + 1 : 1;
    return Array.from({ length: page ? PAGE_SIZE : PAGES.length * PAGE_SIZE }, (_, index) => first + index);
}

export function slotLabel(slot) {
    return String(slot % PAGE_SIZE);
}

function getUser(id) {
    const user = game.users.get(id);
    if (!user) throw new Error(t("MissingUser"));
    return user;
}

export function needsPermission(macro, user, level) {
    return !macro.testUserPermission(user, level === "none" ? "LIMITED" : level);
}

export async function grantPermissions(user, ids, level, signal) {
    if (level === "none" || user.isGM) return 0;
    const required = CONST.DOCUMENT_OWNERSHIP_LEVELS[level];
    const macros = [...new Set(ids)].map(id => game.macros.get(id)).filter(macro => macro && needsPermission(macro, user, level));
    if (!macros.length) return 0;

    signal.throwIfAborted();
    const changes = macros.map(macro => ({ _id: macro.id, ownership: { [user.id]: required } }));
    await CONFIG.Macro.documentClass.updateDocuments(changes);
    if (macros.some(macro => {
        const current = game.macros.get(macro.id);
        return current && needsPermission(current, user, level);
    })) throw new Error(t("PermissionFailed"));
    return macros.length;
}

function readSlots(user, slots) {
    return Object.fromEntries(slots.map(slot => [slot, user.hotbar[slot] ?? null]));
}

function verifySlots(user, expected) {
    if (Object.entries(expected).some(([slot, id]) => (user.hotbar[slot] ?? null) !== id)) {
        throw new Error(t("SlotsChanged"));
    }
}

async function writeSlots(userId, expected, desired, signal) {
    signal.throwIfAborted();
    const user = getUser(userId);
    verifySlots(user, expected);
    const { ForcedDeletion } = foundry.data.operators;
    // Точечный diff сохраняет параллельные изменения в остальных слотах.
    const changes = Object.fromEntries(Object.entries(desired)
        .filter(([slot, id]) => expected[slot] !== id)
        .map(([slot, id]) => [slot, id ?? new ForcedDeletion()]));
    if (!Object.keys(changes).length) return;

    await user.update({ hotbar: changes });
    const current = getUser(userId);
    if (Object.keys(changes).some(slot => (current.hotbar[slot] ?? null) !== desired[slot])) {
        throw new Error(t("HotbarUpdateFailed"));
    }
}

export async function assignSlot(userId, slot, previous, macroId, level, signal) {
    const user = getUser(userId);
    const expected = { [slot]: previous };
    verifySlots(user, expected);
    if (!game.macros.has(macroId)) throw new Error(t("MissingMacro"));
    await grantPermissions(user, [macroId], level, signal);
    if (!game.macros.has(macroId)) throw new Error(t("MissingMacro"));
    await writeSlots(userId, expected, { [slot]: macroId }, signal);
}

export function clearSlots(userId, expected, signal) {
    const desired = Object.fromEntries(Object.keys(expected).map(slot => [slot, null]));
    return writeSlots(userId, expected, desired, signal);
}

export async function transferSlot(userId, source, target, copy, level, signal) {
    if (source.slot === target.slot) return;
    const user = getUser(userId);
    const expected = { [source.slot]: source.id, [target.slot]: target.id };
    verifySlots(user, expected);
    if (copy) {
        if (!game.macros.has(source.id)) throw new Error(t("MissingMacro"));
        await grantPermissions(user, [source.id], level, signal);
        if (!game.macros.has(source.id)) throw new Error(t("MissingMacro"));
    }
    const desired = copy ? { [target.slot]: source.id } : { [source.slot]: target.id, [target.slot]: source.id };
    await writeSlots(userId, expected, desired, signal);
}

export function snapshot(user, page) {
    return readSlots(user, slotNumbers(page));
}

export function copySource(userId, page) {
    let broken = 0;
    const ids = Object.values(snapshot(getUser(userId), page)).map(id => {
        if (!id || game.macros.has(id)) return id;
        broken++;
        return null;
    });
    return { ids, broken };
}

export async function copyTo(userId, page, source, level, signal) {
    const user = getUser(userId);
    const slots = slotNumbers(page);
    const expected = readSlots(user, slots);
    const ids = source.filter(Boolean);
    await grantPermissions(user, ids, level, signal);
    if (ids.some(id => !game.macros.has(id))) throw new Error(t("MissingMacro"));
    const desired = Object.fromEntries(slots.map((slot, index) => [slot, source[index]]));
    await writeSlots(userId, expected, desired, signal);
}
