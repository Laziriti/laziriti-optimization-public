import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

/** Строка предмета (и рюкзака) в нативных листах dnd5e. */
const ROW = "[data-item-id][data-uuid]";

/** Элементы со своим поведением: на них средняя кнопка не должна открывать предмет. */
const IGNORED = "a, input, select, textarea, button, [contenteditable]";

/**
 * Предмет по клику колесом (dnd5e).
 *
 * Средняя кнопка мыши на строке предмета нативного листа открывает его окно в выбранном режиме:
 * редактирование (по умолчанию) или обычный игровой режим. Окно открывается
 * штатным путём системы (`_openDocumentSheet`), поэтому оно позиционируется
 * как дочернее и закрывается вместе с листом. Работает на листах актёров и контейнеров;
 * листы Tidy 5e не затрагиваются (у них свои строки и свои способы открытия).
 *
 * На mousedown гасится автопрокрутка браузера, открытие — на auxclick.
 */
export class Dnd5eMiddleClickEdit extends Feature {
    static id = "dnd5eMiddleClickEdit";
    static systems = ["dnd5e"];
    static icon = "fa-solid fa-computer-mouse";
    static kind = "convenience";
    static section = "native";

    static defineSettings() {
        const choices = {
            edit: "LAZOPT.Features.dnd5eMiddleClickEdit.Actions.edit",
            open: "LAZOPT.Features.dnd5eMiddleClickEdit.Actions.open"
        };
        return {
            action: {
                type: new foundry.data.fields.StringField({
                    required: true, blank: false, choices, initial: "edit"
                }),
                default: "edit"
            }
        };
    }

    onEnable() {
        this.listen(document, "mousedown", event => {
            if (this.#find(event)) event.preventDefault();
        }, { capture: true });

        this.listen(document, "auxclick", event => this.#open(event), { capture: true });
    }

    /** Лист и uuid предмета под курсором, если это нативный лист dnd5e и строка предмета. */
    #find(event) {
        if (event.button !== 1) return null;

        const target = event.target;
        if (!(target instanceof Element) || target.closest(IGNORED)) return null;

        const row = target.closest(ROW);
        const frame = row?.closest(".application");
        const sheet = frame && foundry.applications.instances.get(frame.id);
        if ((typeof sheet?._openDocumentSheet !== "function") || !sheet.constructor.MODES) return null;

        return { sheet, uuid: row.dataset.uuid };
    }

    #open(event) {
        const found = this.#find(event);
        if (!found) return;

        event.preventDefault();
        event.stopPropagation();

        const { sheet, uuid } = found;
        fromUuid(uuid)
            .then(item => {
                if (item?.documentName !== "Item") return;
                const modes = sheet.constructor.MODES;
                sheet._openDocumentSheet(item, { mode: this.config.action === "open" ? modes.PLAY : modes.EDIT });
            })
            .catch(error => log.error("Middle click: failed to open item", error));
    }
}
