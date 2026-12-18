import { ensureDataDirectory } from "../../utils/files.js";
import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

const I18N = "LAZOPT.Features.chatImagePaste";

const IMAGE_CLASS = "lazopt-chat-image";

/** MIME → расширение для картинок из буфера (имя файла в буфере обычно просто «image.png»). */
const EXTENSIONS = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif",
    "image/bmp": "bmp"
};

/**
 * Поле ввода чата в v14 — элемент `<prose-mirror id="chat-message" class="chat-input">`
 * (templates/sidebar/tabs/chat/notifications.hbs); вставка приходит в его редактируемую область.
 */
const CHAT_INPUT = "prose-mirror.chat-input, #chat-message";

/**
 * Вставка картинок из буфера обмена в чат.
 *
 * Ctrl+V с картинкой в поле ввода чата: файл загружается в Data
 * (`<папка>/<id мира>/paste-<время>.<расширение>`), а в поле ввода вставляется тег <img>.
 * Поле ввода — редактор ProseMirror, поэтому тег подаётся ему как обычная вставка HTML
 * (синтетическое событие paste), а не записью в value.
 * Можно дописать текст и отправить как обычно. С настройкой «Отправлять сразу» сообщение
 * с картинкой уходит без промежуточного шага. Клик по такой картинке в чате открывает её
 * в окне просмотра.
 *
 * Если в буфере нет картинки (обычный текст, ссылка), вставка работает как раньше.
 * Загрузка идёт через FilePicker.upload, поэтому включённая «Конвертация загрузок в WebP»
 * сожмёт и эти файлы. Нужно право «Загружать файлы» (FILES_UPLOAD).
 *
 * Загруженные файлы модуль не удаляет.
 */
export class ChatImagePaste extends Feature {
    static id = "chatImagePaste";
    static section = "chat";
    static icon = "fa-solid fa-paste";
    static kind = "convenience";

    static defineSettings() {
        const { BooleanField, StringField } = foundry.data.fields;

        return {
            sendImmediately: {
                type: new BooleanField({ initial: false }),
                default: false
            },
            folder: {
                type: new StringField({ required: true, blank: false, nullable: false, initial: "lazopt-chat" }),
                default: "lazopt-chat"
            },
            worldSubfolder: {
                type: new BooleanField({ initial: true }),
                default: true
            }
        };
    }

    /** Загрузка идёт: повторную вставку не принимаем, пока не закончится. */
    #busy = false;

    onEnable() {
        this.listen(document, "paste", this.#onPaste, true);
        this.listen(document, "click", this.#onClick);
    }

    /* ---------------------------------------------------- */

    #onPaste = event => {
        const target = event.target;
        const input = (target instanceof Element) ? target.closest(CHAT_INPUT) : null;
        if (!input) return;

        const file = this.#imageFrom(event.clipboardData);
        if (!file) return;

        // Картинка из буфера: стандартную вставку (имя файла и т. п.) отменяем.
        event.preventDefault();
        event.stopPropagation();

        if (!game.user.can("FILES_UPLOAD")) {
            ui.notifications.warn(game.i18n.localize(`${I18N}.NoPermission`));
            return;
        }
        if (this.#busy) return;

        this.#upload(file, input).catch(error => {
            log.error("chatImagePaste: upload failed", error);
            ui.notifications.error(game.i18n.localize(`${I18N}.Failed`));
        });
    };

    #imageFrom(clipboard) {
        for (const item of clipboard?.items ?? []) {
            if ((item.kind === "file") && (item.type in EXTENSIONS)) {
                const file = item.getAsFile();
                if (file) return file;
            }
        }
        return null;
    }

    async #upload(file, input) {
        this.#busy = true;
        try {
            const picker = CONFIG.ux.FilePicker;
            const directory = this.#directory();
            await ensureDataDirectory(picker, directory, {
                createOptions: { notify: false },
                onCreateError: (error, path) => log.debug(`chatImagePaste: createDirectory "${path}" skipped`, error)
            });

            const name = `paste-${Date.now()}.${EXTENSIONS[file.type]}`;
            const upload = new File([file], name, { type: file.type, lastModified: Date.now() });

            // Сверить с исходниками v14: сигнатура FilePicker.upload(source, path, file, body, options).
            const response = await picker.upload("data", directory, upload, {}, { notify: false });
            if (!response?.path) throw new Error("Upload returned no path");

            const tag = `<img class="${IMAGE_CLASS}" src="${encodeURI(response.path)}" alt="${name}">`;

            if (this.config.sendImmediately) {
                await ChatMessage.implementation.create({
                    content: tag,
                    speaker: ChatMessage.implementation.getSpeaker()
                });
            } else {
                this.#insert(input, tag);
            }
        } finally {
            this.#busy = false;
        }
    }

    /** Папка загрузки: настройка без «..» и лишних слэшей, плюс подпапка мира. */
    #directory() {
        const root = String(this.config.folder)
            .split(/[\\/]+/)
            .filter(part => part && (part !== ".") && (part !== ".."))
            .join("/") || "lazopt-chat";

        return this.config.worldSubfolder ? `${root}/${game.world.id}` : root;
    }

    /** Вставить HTML в редактор чата в позицию курсора, как будто он вставлен из буфера. */
    #insert(input, html) {
        // Чат могли перерисовать, пока шла загрузка: берём актуальное поле.
        const host = input.isConnected ? input : document.querySelector("prose-mirror.chat-input");
        const editable = host?.querySelector("[contenteditable='true']");
        if (!editable) {
            ui.notifications.warn(game.i18n.localize(`${I18N}.Failed`));
            return;
        }
        editable.focus();

        const data = new DataTransfer();
        data.setData("text/html", html);
        data.setData("text/plain", "");
        const paste = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
        editable.dispatchEvent(paste);

        // ProseMirror не взял вставку — пробуем браузерную.
        if (!paste.defaultPrevented) document.execCommand("insertHTML", false, html);
    }

    /* ---------------------------------------------------- */

    #onClick = event => {
        if (event.button !== 0) return;

        const image = event.target;
        if (!(image instanceof HTMLImageElement)) return;
        // Редактор чата может не сохранить класс, поэтому узнаём свои картинки ещё и по имени (alt).
        if (!image.classList.contains(IMAGE_CLASS) && !/^paste-\d+\./.test(image.alt)) return;
        if (!image.closest(".chat-message, li.message, .message-content")) return;

        event.preventDefault();
        event.stopPropagation();

        // Сверить с исходниками v14: foundry.applications.apps.ImagePopout.
        const ImagePopout = foundry.applications.apps?.ImagePopout ?? globalThis.ImagePopout;
        if (!ImagePopout) return;

        new ImagePopout({
            src: image.getAttribute("src"),
            window: { title: image.getAttribute("alt") || game.i18n.localize(`${I18N}.Title`) }
        }).render({ force: true });
    };
}
