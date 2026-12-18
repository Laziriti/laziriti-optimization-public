import { MODULE_ID } from "../constants.js";

/**
 * Приёмник приватных сообщений.
 *
 * Работает у всех пользователей всегда и настроек не имеет (как teaching-receiver): сам по себе ничего не меняет.
 * Реагирует только на сообщения с меткой `flags.laziriti-optimization.private`, которую ставит мастер
 * (features/convenience/private-messages.js) на свои приватные броски, пока фича у него включена. Нет метки — поведение ядра.
 *
 * Посторонний (не автор и не в `whisper`) для помеченного сообщения:
 *   - "hide"   — сообщение невидимо: нет карточки, уведомления, точки на вкладке и звука;
 *   - "silent" — карточка-заглушка остаётся, но без уведомления, точки и звука.
 */

export const PRIVATE_FLAG = "private";

const MODES = new Set(["hide", "silent"]);

/** Режим скрытия для этого сообщения у текущего пользователя или null, если трогать не нужно. */
function privacyOf(message) {
    const mode = message.flags?.[MODULE_ID]?.[PRIVATE_FLAG];
    if (!MODES.has(mode)) return null;
    if (!message.whisper?.length) return null;
    if (message.isAuthor || message.whisper.includes(game.user.id)) return null;
    return mode;
}

/** Подменить `visible` там, где геттер объявлен в цепочке прототипов класса документа. */
function patchVisible() {
    let owner = CONFIG.ChatMessage.documentClass.prototype;
    while (owner && !Object.hasOwn(owner, "visible")) owner = Object.getPrototypeOf(owner);

    const original = owner && Object.getOwnPropertyDescriptor(owner, "visible");
    if (!original?.get) return;

    Object.defineProperty(owner, "visible", {
        ...original,
        get() {
            return original.get.call(this) && (privacyOf(this) !== "hide");
        }
    });
}

function patchNotify() {
    const proto = CONFIG.ui.chat.prototype;
    const original = proto.notify;

    proto.notify = function(message, ...args) {
        if (privacyOf(message)) return;
        return original.call(this, message, ...args);
    };
}

/** Вызывать один раз на хуке `setup`: к этому моменту классы документа и чата окончательные, а чат ещё не нарисован. */
export function installPrivateReceiver() {
    patchVisible();
    patchNotify();
}
