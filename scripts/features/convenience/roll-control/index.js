import { Feature } from "../../../core/feature.js";
import { defineSocketHandler, getSocket } from "../../../core/socket.js";
import { SidebarButton } from "../../../utils/sidebar-button.js";
import { setToolStatus } from "../../../utils/tool-status.js";
import { MODULE_ID } from "../../../constants.js";
import { DICE, dieIcon } from "../dice-tray.js";
import { ASSIGN, USED, valid } from "./receiver.js";

const t = (key, data = {}) => game.i18n.format(`LAZOPT.Features.rollControl.${key}`, data);
// Мастер может назначать и себе, другие мастера недоступны.
const players = () => [game.user, ...game.users.contents.filter(user => user.active && !user.isGM)];
let current;

defineSocketHandler(USED, function(id, remaining) {
    const entry = current?.pending.get(id);
    if (!entry || entry.player !== this.socketdata?.userId || !Number.isInteger(remaining)
        || remaining < 0 || remaining >= entry.count) return;
    if (remaining) entry.count = remaining;
    else current.pending.delete(id);
    current.refresh();
    ui.notifications.info(t("Used", { ...entry, name: game.users.get(entry.player)?.name, count: remaining }));
});

export class RollControl extends Feature {
    static id = "rollControl";
    static gmOnly = true;
    static kind = "convenience";
    static icon = "fa-solid fa-dice-d20";
    pending = new Map();
    #button = new SidebarButton();
    #app;

    onEnable() {
        current = this;
        const mount = root => this.#button.mountSettings(root, {
            className: "lazopt-roll-control-open", icon: RollControl.icon, label: t("Name"),
            onClick: () => this.open()
        });
        this.hook("renderSettings", app => mount(app.element));
        this.hook("changeSidebarTab", app => {
            if (app === ui.settings) mount(app.element);
        });
        mount(ui.settings?.element);
        mount(ui.settings?.popout?.element);
        // Foundry переносит панель между боковым чатом и отдельным окном.
        const chatButton = document.createElement("button");
        chatButton.type = "button";
        chatButton.className = `lazopt-roll-control-open ui-control icon ${RollControl.icon}`;
        chatButton.dataset.tooltip = "";
        chatButton.setAttribute("aria-label", t("Name"));
        this.listen(chatButton, "click", () => this.open());
        this.onCleanup(() => chatButton.remove());
        const mountChat = controls => {
            const group = controls?.querySelector(".control-buttons");
            if (group && chatButton.parentElement !== group) group.prepend(chatButton);
        };
        this.hook("renderChatInput", (_app, elements) => mountChat(elements["#chat-controls"]));
        mountChat(document.getElementById("chat-controls"));
        this.hook("userConnected", (user, connected) => {
            if (!connected) {
                for (const [id, entry] of this.pending) if (entry.player === user.id) this.pending.delete(id);
            }
            this.refresh();
        });
        const disconnect = () => {
            this.pending.clear();
            this.refresh();
        };
        game.socket.on("disconnect", disconnect);
        this.onCleanup(() => game.socket.off("disconnect", disconnect));
    }

    onDisable() {
        current = null;
        this.#button.clear();
        void this.#app?.close();
        this.#app = null;
        for (const entry of this.pending.values()) this.cancel(entry);
    }

    open() {
        if (!this.active) return;
        this.#app ??= new RollControlApp();
        if (this.#app.rendered) this.#app.bringToFront();
        else return this.#app.render({ force: true });
    }

    refresh() {
        if (this.#app?.rendered) this.#app.refresh();
    }

    cancel(entry) {
        this.pending.delete(entry.id);
        getSocket()?.executeForUsers(ASSIGN, [entry.player], { ...entry, cancel: true }).catch(console.error);
        this.refresh();
    }

    async assign(data) {
        const entry = { ...data, id: foundry.utils.randomID() };
        this.pending.set(entry.id, entry);
        this.refresh();
        let timer;
        try {
            const accepted = await Promise.race([
                getSocket().executeAsUser(ASSIGN, entry.player, entry),
                new Promise(resolve => { timer = setTimeout(() => resolve(false), 8000); })
            ]);
            if (!accepted) throw new Error(t("Failed"));
        } catch (error) {
            if (this.pending.has(entry.id)) {
                this.cancel(entry);
                ui.notifications.error(t("Failed"));
                console.error(error);
            }
        } finally {
            clearTimeout(timer);
        }
    }
}

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
class RollControlApp extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        id: "lazopt-roll-control", position: { width: 460, height: 610 },
        window: { title: "LAZOPT.Features.rollControl.Name", icon: RollControl.icon, resizable: true }
    };
    static PARTS = { body: { template: `modules/${MODULE_ID}/templates/roll-control.hbs` } };

    _onRender(context, options) {
        super._onRender(context, options);
        const form = this.element.querySelector("form");
        const picker = form.querySelector(".lazopt-dice-picker");
        picker.replaceChildren(...DICE.map(faces => {
            const label = document.createElement("label");
            label.className = "lazopt-choice";
            label.title = `d${faces}`;
            label.innerHTML = `<input type="radio" name="die" value="${faces}" aria-label="d${faces}">${dieIcon(faces)}`;
            return label;
        }));
        form.addEventListener("input", event => {
            if (event.target.name === "die") form.elements.faces.value = event.target.value;
            this.#syncDie(form);
            this.#summary(form);
        });
        form.addEventListener("submit", event => {
            event.preventDefault();
            const data = this.#summary(form);
            if (data) void current.assign(data);
        });
        this.#syncDie(form);
        this.refresh();
    }

    // Подсвечиваем кубик, если число граней совпадает с одним из стандартных.
    #syncDie(form) {
        for (const radio of form.querySelectorAll("[name=die]")) radio.checked = radio.value === form.elements.faces.value;
    }

    #summary(form) {
        const { player, faces, value, count } = form.elements;
        value.max = faces.value;
        const data = { player: player.value, faces: +faces.value, value: +value.value, count: +count.value };
        const taken = [...current.pending.values()].some(e => e.player === data.player && e.faces === data.faces);
        const reason = !player.value ? "NoPlayers" : !valid(data) ? "Invalid" : taken ? "Taken" : null;
        form.querySelector("[type=submit]").disabled = Boolean(reason);
        setToolStatus(form, reason ? t(reason) : t("Summary", { ...data, name: player.selectedOptions[0].text }));
        return reason ? null : data;
    }

    refresh() {
        const form = this.element.querySelector("form");
        const select = form.elements.player;
        const selected = select.value;
        select.replaceChildren(...players().map(u => new Option(
            u === game.user ? `${u.name} (${t("Self")})` : u.name, u.id, false, u.id === (selected || game.user.id)
        )));
        const list = form.querySelector(".lazopt-chips");
        list.replaceChildren();
        for (const entry of current.pending.values()) {
            const chip = document.createElement("div");
            chip.className = "lazopt-chip";
            const label = document.createElement("span");
            label.textContent = t("Summary", { ...entry, name: game.users.get(entry.player)?.name });
            const button = document.createElement("button");
            button.type = "button";
            button.className = "fa-solid fa-xmark";
            button.title = t("Cancel") + " — " + label.textContent;
            button.setAttribute("aria-label", button.title);
            button.addEventListener("click", () => current.cancel(entry));
            chip.append(label, button);
            list.append(chip);
        }
        form.querySelector(".lazopt-empty").hidden = current.pending.size > 0;
        this.#summary(form);
    }
}
