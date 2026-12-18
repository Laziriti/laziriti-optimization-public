const GROUP = "lazopt-sidebar-buttons";

/** Одна кнопка фичи на вкладку, включая её отдельные окна и выгруженный DOM. */
export class SidebarButton {
    #buttons = new Map();

    #mount(root, container, { className, icon, label, onClick, tooltip, before = null }) {
        if (!container) return;
        const key = root.id || root;
        const previous = this.#buttons.get(key);
        if (previous?.parentElement?.parentElement === container) return;
        this.#remove(previous);

        const doc = container.ownerDocument;
        let group = container.querySelector(`:scope > .${GROUP}`);
        if (!group) {
            group = doc.createElement("div");
            group.className = GROUP;
            container.insertBefore(group, before);
        }

        const button = doc.createElement("button");
        button.type = "button";
        button.className = className;
        if (tooltip) button.dataset.tooltip = tooltip;
        const glyph = doc.createElement("i");
        glyph.className = icon;
        glyph.setAttribute("aria-hidden", "true");
        const text = doc.createElement("span");
        text.className = "lazopt-sidebar-button-label";
        text.textContent = label;
        button.append(glyph, text);
        button.addEventListener("click", onClick);
        group.append(button);
        this.#buttons.set(key, button);
    }

    mountDirectory(root, options) {
        const header = root?.querySelector(".directory-header");
        if (!header) return;
        const actions = header.querySelector(":scope > .header-actions");
        this.#mount(root, header, { ...options, before: actions ? actions.nextSibling : header.firstChild });
    }

    mountSettings(root, options) {
        this.#mount(root, root?.querySelector("section.settings"), options);
    }

    watchPlaylistDirectory(feature, options) {
        const mount = root => this.mountDirectory(root, options);
        feature.onCleanup(() => this.clear());
        feature.hook("renderPlaylistDirectory", (app, element) => mount(element ?? app.element));
        feature.hook("changeSidebarTab", app => {
            if (app === ui.playlists) mount(app.element);
        });
        mount(ui.playlists?.element);
        mount(ui.playlists?.popout?.element);
    }

    clear() {
        for (const button of this.#buttons.values()) this.#remove(button);
        this.#buttons.clear();
    }

    #remove(button) {
        const group = button?.parentElement;
        button?.remove();
        if (group?.classList.contains(GROUP) && !group.hasChildNodes()) group.remove();
    }
}
