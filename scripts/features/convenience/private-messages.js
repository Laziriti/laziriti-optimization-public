import { Feature } from "../../core/feature.js";
import { MODULE_ID } from "../../constants.js";
import { PRIVATE_FLAG } from "../../core/private-receiver.js";

const I18N = "LAZOPT.Features.privateMessages";

const MODES = ["hide", "silent"];

/**
 * Приватные сообщения (отправитель, только ГМ).
 *
 * Для ядра приватный бросок (whisper + rolls) виден всем: у игроков он рисуется карточкой-заглушкой «???»,
 * всплывает уведомлением и играет звук кубиков. Пока фича включена, мастер помечает такие свои броски
 * (режимы «Только ГМ», «Слепой», «Себе»), а приёмник (core/private-receiver.js) у остальных скрывает
 * помеченное: полностью («hide») или оставляя заглушку без звука и уведомлений («silent»).
 *
 * Сама фича ничего не скрывает: она только ставит метку. Выключена — броски ведут себя как в ядре.
 * Метка остаётся в сообщении, поэтому история чата тоже остаётся приватной.
 * Скрытие делает клиент игрока: у кого модуль не установлен или не загружен, ничего не скрывается.
 */
export class PrivateMessages extends Feature {
    static id = "privateMessages";
    static section = "chat";
    static gmOnly = true;
    static icon = "fa-solid fa-user-secret";
    static kind = "convenience";

    static defineSettings() {
        const { StringField } = foundry.data.fields;
        const choices = Object.fromEntries(MODES.map(id => [id, `${I18N}.Modes.${id}`]));

        return {
            mode: {
                type: new StringField({ required: true, blank: false, choices, initial: "hide" }),
                default: "hide"
            }
        };
    }

    onEnable(config) {
        this.hook("preCreateChatMessage", message => {
            if (!message.whisper.length || !message.rolls.length) return;
            message.updateSource({ [`flags.${MODULE_ID}.${PRIVATE_FLAG}`]: config.mode });
        });
    }
}
