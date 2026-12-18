import { Feature } from "../../core/feature.js";

const I18N = "LAZOPT.Features.diceTray";
export const DICE = [4, 6, 8, 10, 12, 20, 100];

/** Иконка кубика; d100 рисуем двумя d10. */
export function dieIcon(faces) {
    return faces === 100
        ? '<span class="lazopt-die-percent" aria-hidden="true"><i class="fa-solid fa-dice-d10"></i><i class="fa-solid fa-dice-d10"></i></span>'
        : `<i class="fa-solid fa-dice-d${faces} lazopt-die-icon" aria-hidden="true"></i>`;
}

/** Сохраняем команду приватности, модификаторы и подпись; обычный текст дополняем inline-броском. */
export function editDiceMessage(message, faces, delta = 1, mode = "normal") {
    const command = message.match(/^(\s*\/(?:r|roll|gmr|gmroll|br|broll|blindroll|sr|sroll|selfroll|pr|proll|publicroll)\s+)([^#]*)([\s\S]*)$/i);
    const inline = [...message.matchAll(/\[\[(\/r\s+)?([^\]]+)\]\]/g)].at(-1);
    let formula = command?.[2]?.trim() ?? inline?.[2]?.trim() ?? "";
    if (faces) {
        const die = new RegExp(`(^|\\s*\\+\\s*)(\\d*)d${faces}(kh|kl)?(?=\\s*(?:[+\\-#]|$))`, "i");
        const match = formula.match(die);
        if (match) {
            const count = Number(match[2] || 1);
            const next = Math.max(0, Math.min(100, count + delta));
            formula = formula.replace(die, next ? `${match[1]}${next}d${faces}${match[3] ?? ""}` : "");
            formula = formula.replace(/^\s*\+\s*/, "");
        } else if (delta > 0) formula += `${formula ? " + " : ""}1d${faces}`;
    }
    formula = formula.replace(/\b(\d*)d(\d+)(kh|kl)?\b/gi, (_term, n, sides) => {
        const keep = mode === "normal" ? "" : mode === "advantage" ? "kh" : "kl";
        return `${n || 1}d${sides}${keep}`;
    });
    if (command) return formula ? `${command[1]}${formula}${command[3] ? ` ${command[3].trimStart()}` : ""}` : command[3].replace(/^\s*#\s*/, "");
    if (inline) return message.slice(0, inline.index) + (formula ? `[[${inline[1] ?? "/r "}${formula}]]` : "") + message.slice(inline.index + inline[0].length);
    if (!formula) return message;
    return message.trim() ? `${message} [[/r ${formula}]]` : `/r ${formula}`;
}

export class DiceTray extends Feature {
    static id = "diceTray";
    static section = "chat";
    static icon = "fa-solid fa-dice";
    static kind = "convenience";

    #tray = null;
    #input = null;
    #mode = "normal";

    onEnable() {
        const label = key => game.i18n.localize(`${I18N}.${key}`);
        const tray = this.#tray = document.createElement("section");
        tray.className = "lazopt-dice-tray";
        tray.setAttribute("aria-label", label("Name"));
        tray.innerHTML = DICE.map(faces => `
            <button type="button" data-die="${faces}" title="d${faces} · ${label("DieHint")}" aria-label="d${faces}">
                ${dieIcon(faces)}
            </button>`).join("") + `
            <button type="button" class="lazopt-dice-mode" data-mode="advantage" aria-pressed="false" title="${label("Advantage")} · ${label("ModeHint")}" aria-label="${label("Advantage")}"><i class="fa-solid fa-angle-up" aria-hidden="true"></i></button>
            <button type="button" class="lazopt-dice-mode" data-mode="disadvantage" aria-pressed="false" title="${label("Disadvantage")} · ${label("ModeHint")}" aria-label="${label("Disadvantage")}"><i class="fa-solid fa-angle-down" aria-hidden="true"></i></button>
            <button type="button" data-tray-action="roll" title="${label("Roll")}" aria-label="${label("Roll")}"><i class="fa-solid fa-paper-plane" aria-hidden="true"></i></button>`;
        this.listen(tray, "click", this.#onClick);
        this.listen(tray, "contextmenu", event => {
            const button = event.target.closest("[data-die]");
            if (!button) return;
            event.preventDefault();
            this.#edit(Number(button.dataset.die), -1);
        });
        this.listen(tray, "mousedown", event => event.preventDefault());
        // В v14 ядро переносит поле между уведомлениями, сайдбаром и popout.
        this.hook("renderChatInput", (_app, elements) => this.#attach(elements["#chat-message"]));
        this.#attach(document.getElementById("chat-message"));
    }

    onDisable() {
        this.#tray?.remove();
        this.#tray = this.#input = null;
        this.#mode = "normal";
    }

    #attach(input) {
        if (!input) return;
        this.#input = input;
        input.after(this.#tray);
    }

    #editable() {
        return this.#input?.querySelector('[contenteditable="true"]');
    }

    #edit(faces, delta = 1) {
        const editable = this.#editable();
        if (!editable) return;
        const text = editable.innerText;
        const next = editDiceMessage(text, faces, delta, this.#mode);
        if (next === text) return;
        editable.focus();
        const doc = editable.ownerDocument;
        const selection = doc.getSelection();
        const range = doc.createRange();
        range.selectNodeContents(editable);
        selection.removeAllRanges();
        selection.addRange(range);
        // Нативное редактирование проходит через ProseMirror и сохраняет undo.
        doc.execCommand("insertText", false, next);
    }

    #onClick = event => {
        const button = event.target.closest("button");
        if (!button) return;
        if (button.dataset.die) this.#edit(Number(button.dataset.die));
        else if (button.dataset.mode) {
            this.#mode = this.#mode === button.dataset.mode ? "normal" : button.dataset.mode;
            for (const control of this.#tray.querySelectorAll("[data-mode]")) {
                control.setAttribute("aria-pressed", String(control.dataset.mode === this.#mode));
            }
            this.#edit(null);
        } else if (button.dataset.trayAction === "roll") {
            const editable = this.#editable();
            if (!editable?.textContent.trim()) return;
            editable.focus();
            // Ядро отвечает за приватность, хуки, историю и очистку после отправки.
            const KeyboardEvent = editable.ownerDocument.defaultView.KeyboardEvent;
            editable.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
        }
    };
}
