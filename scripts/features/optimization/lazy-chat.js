import { Feature, requireMethod } from "../../core/feature.js";
import { log } from "../../core/logger.js";
import { wrapMethod } from "../../core/method-patch.js";

const TRIM_DELAY = 250;

/**
 * Lazy Chat — ограничение числа сообщений в DOM чата.
 *
 * Ядро подгружает историю пачками при прокрутке вверх, но обратно не выгружает:
 * за сессию в логе копятся сотни карточек, и каждая вставка становится дороже.
 * В DOM остаются последние N сообщений, более старые убираются, история
 * при прокрутке вверх не подгружается. С опцией loadOnScroll старые сообщения
 * убираются только когда лог прокручен вниз и они далеко за экраном,
 * а при прокрутке вверх рендерятся заново.
 *
 * Граница истории ядра (#lastId) приватна, поэтому самое старое загруженное
 * сообщение не удаляется, а скрывается (атрибут hidden — его сохраняет и
 * перерисовка сообщения ядром): это «якорь». Выгруженные сообщения лежат
 * между якорем и первым видимым; renderBatch сначала возвращает их,
 * и только потом отдаёт управление ядру.
 */
export class LazyChat extends Feature {
    static id = "lazyChat";
    static section = "chat";
    static icon = "fa-solid fa-comments";

    static defineSettings() {
        const { NumberField } = foundry.data.fields;
        return {
            keepMessages: {
                type: new NumberField({
                    required: true, nullable: false, integer: true,
                    min: 5, max: 500, step: 5, initial: 25
                }),
                default: 25
            },
            loadOnScroll: {
                type: new foundry.data.fields.BooleanField({ initial: false }),
                default: false
            }
        };
    }

    /** @type {Map<foundry.applications.sidebar.tabs.ChatLog, ChatState>} */
    #states = new Map();
    #restoring = new WeakMap();

    onEnable() {
        this.hook("renderChatLog", app => this.#attach(app));
        this.hook("closeChatLog", app => this.#detach(app, { restore: false }));
        for (const app of [ui.chat, ui.chat?.popout]) {
            if (app?.rendered) this.#attach(app);
        }
    }

    onDisable() {
        // Ядро не знает о выгруженных сообщениях — возвращаем их, иначе в истории останется дыра.
        for (const app of [...this.#states.keys()]) this.#detach(app, { restore: true });
    }

    #attach(app) {
        const scroller = app.element?.querySelector(".chat-scroll");
        if (!scroller || this.#restoring.get(app) === scroller) return;

        const existing = this.#states.get(app);
        if (existing?.scroller === scroller) return;
        if (existing) this.#detach(app, { restore: false });

        // Проверяем весь набор до первого слушателя или патча.
        for (const name of ["renderBatch", "postOne", "updateMessage", "deleteMessage"]) requireMethod(app, name);
        const state = new ChatState(app, scroller, () => this.config);
        this.#states.set(app, state);
        state.trimSoon();
    }

    #detach(app, { restore }) {
        const state = this.#states.get(app);
        if (!state) return;
        this.#states.delete(app);
        const restored = state.destroy({ restore });
        if (!restored) return;
        this.#restoring.set(app, state.scroller);
        void restored.catch(error => log.error("Lazy chat: failed to restore messages", error)).finally(() => {
            if (this.#restoring.get(app) !== state.scroller) return;
            this.#restoring.delete(app);
            if (this.active && app.rendered) this.#attach(app);
        });
    }
}

/** Состояние одного экземпляра ChatLog (основной лог и всплывающее окно чата). */
class ChatState {
    /** id выгруженных сообщений, в порядке game.messages (от старых к новым). */
    unloaded = [];

    /** id скрытого самого старого загруженного сообщения. */
    anchorId = null;

    #pending;
    #promotion;
    #destroyed = false;
    #restoreOnDestroy = false;
    #unpatch = [];

    constructor(app, scroller, getConfig) {
        this.app = app;
        this.scroller = scroller;
        this.log = scroller.querySelector(".chat-log");
        this.getConfig = getConfig;

        this.trimSoon = foundry.utils.debounce(() => this.trim(), TRIM_DELAY);
        this.onScroll = () => {
            if (this.app.isAtBottom) this.trimSoon();
        };
        scroller.addEventListener("scroll", this.onScroll, { passive: true });

        this.#patch();
    }

    destroy({ restore }) {
        this.#destroyed = true;
        this.#restoreOnDestroy = restore;
        this.trimSoon.cancel();
        this.scroller.removeEventListener("scroll", this.onScroll);
        for (const unwrap of this.#unpatch.splice(0).reverse()) unwrap();
        if (restore) return this.#restoreOnDisable();
    }

    /* ---------------------------------------------------- */

    #patch() {
        const app = this.app;
        const patch = (name, make) => this.#unpatch.push(wrapMethod(app, name, make));
        patch("renderBatch", original => async size => {
            const { keepMessages, loadOnScroll } = this.getConfig();
            if (loadOnScroll && this.unloaded.length) return this.restore(size);
            // Без подгрузки историю добираем, только если сообщений меньше лимита (например, после удалений).
            if (!loadOnScroll && (this.#loaded().length >= keepMessages)) return;
            return original.call(app, size);
        });

        patch("postOne", original => async (message, options) => {
            const result = await original.call(app, message, options);
            if (!this.#destroyed) this.trimSoon();
            return result;
        });

        patch("updateMessage", original => async (message, options) => {
            if (this.#isUnloaded(message)) {
                // Выгруженное сообщение перерисуется при возврате; ядро вставило бы его вниз лога.
                if (message.visible) this.#insertUnloaded(message.id);
                if (app.popout?.rendered) await app.popout.updateMessage(message, { notify: false });
                return;
            }
            return original.call(app, message, options);
        });

        patch("deleteMessage", original => async (messageId, options = {}) => {
            if (options.deleteAll) {
                this.unloaded = [];
                this.anchorId = null;
            }
            else if (this.#forget(messageId)) {
                // Ядро не найдёт элемент и не передаст удаление во всплывающий чат.
                app.popout?.deleteMessage(messageId, options);
                return;
            }
            else if ((messageId === this.anchorId) && this.unloaded.length) {
                this.#promotion ??= this.#promoteAnchor().finally(() => { this.#promotion = undefined; });
                await this.#promotion;
            }
            return original.call(app, messageId, options);
        });
    }

    /* ---------------------------------------------------- */

    /**
     * Выгрузить старые сообщения, оставив последние N.
     * С подгрузкой — только у прокрученного вниз лога и с экраном запаса над видимой областью.
     */
    trim() {
        if (this.#destroyed || this.#pending || this.#promotion || !this.app.rendered) return;
        const { keepMessages, loadOnScroll } = this.getConfig();
        if (loadOnScroll && !this.app.isAtBottom) return;

        const items = this.#items();
        if (!this.anchorId && items.length) this.anchorId = items[0].dataset.messageId;

        const loaded = this.#loaded(items);
        const excess = loaded.length - keepMessages;
        if (excess <= 0) return;

        // Все чтения раскладки — до первого удаления.
        let removed = loaded.slice(0, excess);
        if (loadOnScroll) {
            const edge = this.scroller.getBoundingClientRect().top - this.scroller.clientHeight;
            const visible = removed.findIndex(li => li.getBoundingClientRect().bottom >= edge);
            if (visible >= 0) removed = removed.slice(0, visible);
        }
        if (!removed.length) return;

        this.#keepScroll(loaded[removed.length], () => {
            for (const li of removed) {
                const message = game.messages.get(li.dataset.messageId);
                if (message) message.logged = false;
                this.unloaded.push(li.dataset.messageId);
                li.remove();
            }
            this.#anchor()?.toggleAttribute("hidden", true);
        });
        log.debug(`Lazy chat: unloaded ${removed.length}, kept ${loaded.length - removed.length}`);
    }

    /** Вернуть до `size` самых новых выгруженных сообщений (над первым видимым). */
    restore(size) {
        return this.#pending ??= this.#restore(size).finally(() => { this.#pending = undefined; });
    }

    async #restoreOnDisable() {
        try {
            await Promise.all([this.#pending, this.#promotion]);
        } finally {
            if (this.#canRestore()) await this.restore(Infinity);
        }
    }

    #canRestore() {
        return (!this.#destroyed || this.#restoreOnDestroy) && this.app.rendered
            && this.app.element?.querySelector(".chat-scroll") === this.scroller;
    }

    async #restore(size) {
        if (!this.unloaded.length || !this.#canRestore()) return;
        const ids = this.unloaded.splice(-Math.min(size, this.unloaded.length));
        const elements = await this.#render(ids);
        if (!this.#canRestore()) return;
        const anchor = this.#anchor();
        const first = anchor?.nextElementSibling ?? null;

        this.#keepScroll(first, () => {
            if (anchor) anchor.after(...elements);
            else this.log.prepend(...elements);
            for (const element of elements) {
                const message = game.messages.get(element.dataset.messageId);
                if (message) message.logged = true;
            }
            if (!this.unloaded.length) anchor?.removeAttribute("hidden");
        });
    }

    /* ---------------------------------------------------- */

    async #render(ids) {
        const elements = [];
        for (const id of ids) {
            const message = game.messages.get(id);
            if (!message?.visible) continue;
            try {
                elements.push(await this.app.constructor.renderMessage(message));
            } catch (error) {
                Hooks.onError("LazyChat#render", error, { msg: `Chat message ${id} failed to render`, log: "error" });
            }
        }
        // Пока рендерили, сообщение могли удалить или уже вставить.
        return elements.filter(li => {
            const id = li.dataset.messageId;
            return game.messages.get(id)?.visible && !this.log.querySelector(`[data-message-id="${id}"]`);
        });
    }

    /** Удалили якорь — следующий выгруженный становится новым якорем (ядро сдвинет #lastId на него). */
    async #promoteAnchor() {
        const [element] = await this.#render(this.unloaded.splice(0, 1));
        const anchor = this.#anchor();
        if (!element || !anchor || !this.#canRestore()) return;
        element.hidden = this.unloaded.length > 0;
        anchor.after(element);
        this.anchorId = element.dataset.messageId;
        const message = game.messages.get(this.anchorId);
        if (message) message.logged = true;
    }

    /** Старое сообщение стало видимым (раскрыли шёпот) и попадает в выгруженный диапазон. */
    #insertUnloaded(id) {
        if (this.unloaded.includes(id)) return;
        const order = id => game.messages.contents.findIndex(m => m.id === id);
        const index = order(id);
        const position = this.unloaded.findIndex(other => order(other) > index);
        this.unloaded.splice(position < 0 ? this.unloaded.length : position, 0, id);
    }

    /** Попадает ли сообщение в выгруженный диапазон (между якорем и первым видимым). */
    #isUnloaded(message) {
        if (this.unloaded.includes(message.id)) return true;
        if (!this.unloaded.length || this.log.querySelector(`[data-message-id="${message.id}"]`)) return false;
        const messages = game.messages.contents;
        const index = messages.indexOf(message);
        const first = messages.findIndex(m => m.id === this.unloaded[0]);
        const last = messages.findIndex(m => m.id === this.unloaded.at(-1));
        return (index > first) && (index < last);
    }

    #forget(id) {
        const index = this.unloaded.indexOf(id);
        if (index < 0) return false;
        this.unloaded.splice(index, 1);
        return true;
    }

    #items() {
        return [...this.log.children].filter(li => li.dataset.messageId);
    }

    /** Загруженные сообщения без якоря. */
    #loaded(items = this.#items()) {
        return items.filter(li => li.dataset.messageId !== this.anchorId);
    }

    #anchor() {
        return this.anchorId ? this.log.querySelector(`[data-message-id="${this.anchorId}"]`) : null;
    }

    /** Изменить DOM над элементом так, чтобы он остался на том же месте экрана. */
    #keepScroll(element, mutate) {
        const before = element?.getBoundingClientRect().top;
        mutate();
        if (element?.isConnected) this.scroller.scrollTop += element.getBoundingClientRect().top - before;
    }
}
