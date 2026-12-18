import { escapeHTML as esc } from "../../../utils/html.js";
import { PAGES, slotLabel, t } from "./model.js";

function label(key, data) { return esc(t(key, data)); }

export function userLabel(user) {
    return t("UserLabel", { name: user.name, role: t(user.isGM ? "Gm" : "Player"),
        activity: t(user.active ? "Online" : "Offline") });
}

export function confirmContent(key, data) {
    return `<p class="lazopt-callout">${label(key, data)}</p>`;
}

export function copyDialog(users, source, page) {
    const rows = users.filter(user => page || user.id !== source.id).map(user => {
        const pages = PAGES.filter(number => user.id !== source.id || number !== page);
        const defaultPage = pages.includes(page) ? page : pages[0];
        return `<div class="lazopt-hm-recipient" data-user-id="${esc(user.id)}">
            <label class="lazopt-choice"><input type="checkbox"> <span>${esc(userLabel(user))}</span></label>
            ${page ? `<select aria-label="${label("TargetPage", { name: user.name })}">
                ${pages.map(number => `<option value="${number}" ${number === defaultPage ? "selected" : ""}>
                    ${label("Page", { page: number })}</option>`).join("")}
            </select>` : ""}
        </div>`;
    });

    return {
        window: { title: t(page ? "CopyPage" : "CopyAll") },
        html: `${confirmContent(page ? "CopyPageHelp" : "CopyAllHelp", { name: source.name, page })}
            <div class="lazopt-hm-recipients">${rows.join("")}</div>`,
        apply: "Copy",
        read: form => [...form.querySelectorAll(".lazopt-hm-recipient")]
            .filter(row => row.querySelector("input").checked)
            .map(row => ({ id: row.dataset.userId, page: page ? Number(row.querySelector("select").value) : null })),
        bind: dialog => {
            const form = dialog.element.querySelector("form");
            const apply = form.querySelector('[data-action="apply"]');
            apply.disabled = true;
            form.addEventListener("change", () => { apply.disabled = !form.querySelector("input:checked"); });
        }
    };
}

export function macroDialog(macros, slot, page, currentId) {
    const sorted = [...macros].sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
    return {
        window: { title: t("PickMacro", { page, slot: slotLabel(slot) }) },
        html: `<input type="search" aria-label="${label("Search")}" placeholder="${label("Search")}" autofocus>
            <select class="lazopt-hm-macro-list" name="macroId" size="8" aria-label="${label("Macros")}"></select>`,
        apply: "Assign",
        read: form => form.elements.macroId.value || null,
        bind: dialog => {
            const form = dialog.element.querySelector("form");
            const list = form.elements.macroId;
            const search = form.querySelector('input[type="search"]');
            const apply = form.querySelector('[data-action="apply"]');
            const sync = () => { apply.disabled = !list.value; };
            const filter = selected => {
                const query = search.value.trim().toLocaleLowerCase(game.i18n.lang);
                const matches = sorted.filter(macro => macro.name.toLocaleLowerCase(game.i18n.lang).includes(query));
                list.replaceChildren(...matches.map(macro => new Option(macro.name, macro.id)));
                list.value = matches.length === 1 ? matches[0].id : selected;
                sync();
            };
            search.addEventListener("input", () => filter(list.value));
            list.addEventListener("change", sync);
            filter(currentId ?? "");
        }
    };
}
