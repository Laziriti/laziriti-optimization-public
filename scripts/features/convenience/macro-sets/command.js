import { IMAGE, PREFIX, t } from "./model.js";

const messages = [
    "Launch", "Close", "Macro", "MissingMacro", "ForbiddenMacro", "RunError", "AlreadyRunning",
    "RunStopped", "RunComplete", "RunPartial", "EmptySet", "RunSelf"
];

export function buildCommand(config, fallbackKey = foundry.utils.randomID()) {
    const strings = Object.fromEntries(messages.map(key => [key, t(key)]));
    return `return (${runSet.toString()})(${JSON.stringify({ ...config, image: IMAGE }, null, 2)}, `
        + `${JSON.stringify({ prefix: PREFIX, strings })}, this?.uuid ?? ${JSON.stringify(fallbackKey)});`;
}

// Эта функция целиком записывается в команду макроса. Её зависимости передаются вместе с набором.
async function runSet(config, { prefix, strings }, key) {
    const t = (name, data = {}) => {
        const id = `${prefix}.${name}`;
        if (game.i18n.has(id)) return game.i18n.format(id, data);
        return strings[name].replace(/\{(\w+)\}/g, (match, field) => data[field] ?? match);
    };
    const resolve = async entry => {
        const macro = await foundry.utils.fromUuid(entry.uuid);
        return macro?.documentName === "Macro" && macro.visible ? macro : null;
    };
    const execute = async entry => {
        const target = await resolve(entry);
        if (!target) throw new Error(t("MissingMacro"));
        if (target.uuid === key) throw new Error(t("RunSelf"));
        if (!target.canExecute) throw new Error(t("ForbiddenMacro"));
        await target.execute();
    };
    const report = (entry, error) => {
        console.error("Laziriti Optimization | macroSets", entry.uuid, error);
        ui.notifications.error(t("RunError", { name: entry.name || t("Macro"), error: error?.message ?? String(error) }));
    };

    const { title, entries } = config;
    if (!entries.length) {
        ui.notifications.warn(t("EmptySet"));
        return;
    }

    if (config.mode === "sequence") {
        const runningKey = Symbol.for("laziriti-optimization.macroSets.running");
        const running = globalThis[runningKey] ??= new Set();
        if (running.has(key)) {
            ui.notifications.warn(t("AlreadyRunning", { title }));
            return;
        }
        running.add(key);
        let completed = 0;
        const summarize = message => t(message, { title, completed, total: entries.length, failed: entries.length - completed });
        try {
            for (const [index, entry] of entries.entries()) {
                try {
                    await execute(entry);
                    completed++;
                } catch (error) {
                    report(entry, error);
                    if (config.stopOnError) {
                        ui.notifications.warn(summarize("RunStopped"));
                        return;
                    }
                }
                const delay = entry.delayAfter ?? config.defaultDelay;
                if (index < entries.length - 1 && delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
            }
            if (completed < entries.length) ui.notifications.warn(summarize("RunPartial"));
            else ui.notifications.info(summarize("RunComplete"));
        } finally {
            running.delete(key);
        }
        return;
    }

    const dialog = new foundry.applications.api.DialogV2({
        window: { title, icon: "fa-solid fa-layer-group", resizable: true },
        position: { width: Math.min(config.compact ? 360 : 500, window.innerWidth - 16) },
        content: `<section class="lazopt-section" data-tone="automation">
            <h3 class="lazopt-heading"><i class="fa-solid fa-play" aria-hidden="true"></i>
                <span></span> <small class="lazopt-badge">${entries.length}</small>
            </h3>
            <div class="lazopt-macro-set-launcher"></div>
        </section>`,
        buttons: [{ action: "close", label: t("Close") }]
    });
    dialog.addEventListener("render", () => {
        const grid = dialog.element.querySelector(".lazopt-macro-set-launcher");
        if (grid.hasChildNodes()) return;

        const form = grid.closest(".dialog-form");
        form.classList.add("lazopt-form-layout", "lazopt-tool", "lazopt-launcher");
        form.dataset.density = "compact";
        form.querySelector(".dialog-content").classList.add("lazopt-form-scroll");
        form.querySelector(".form-footer").classList.add("lazopt-form-actions");
        form.querySelector(".lazopt-heading span").textContent = t("Launch");

        // В автономном макросе доступны стили Foundry. Раскладка списка задаётся здесь.
        Object.assign(grid.style, {
            display: "grid",
            gridTemplateColumns: config.compact ? "repeat(auto-fill, minmax(3rem, 1fr))" : "minmax(0, 1fr)",
            gap: "var(--lazopt-space-sm, 0.375rem)",
            maxHeight: "60vh",
            overflowY: "auto",
            padding: "var(--lazopt-space-md, 0.25rem)"
        });
        for (const entry of entries) {
            const button = grid.ownerDocument.createElement("button");
            const img = grid.ownerDocument.createElement("img");
            const label = grid.ownerDocument.createElement("span");
            button.type = "button";
            Object.assign(button.style, {
                height: "auto", minHeight: "3rem", padding: "0.25rem", justifyContent: config.compact ? "center" : "start"
            });
            Object.assign(img.style, { width: "2.25rem", height: "2.25rem", objectFit: "cover", flexShrink: "0" });
            Object.assign(label.style, { textAlign: "start", whiteSpace: "normal", overflowWrap: "anywhere" });
            img.alt = "";
            img.loading = "lazy";
            img.addEventListener("error", () => {
                if (img.getAttribute("src") !== config.image) img.src = config.image;
            });
            const describe = (name, missing) => {
                label.textContent = name;
                button.title = missing ? `${name} — ${t("MissingMacro")}` : name;
                button.setAttribute("aria-label", button.title);
                button.toggleAttribute("data-missing", missing);
                button.style.opacity = missing ? "0.7" : "";
            };
            const name = entry.name || t("Macro");
            describe(name, false);
            img.src = entry.img || config.image;
            button.append(img);
            if (!config.compact) button.append(label);
            grid.append(button);

            void resolve(entry).then(macro => {
                if (!macro) return describe(name, true);
                describe(macro.name || name, false);
                img.src = macro.img || entry.img || config.image;
            }).catch(() => describe(name, true));

            button.addEventListener("click", async () => {
                if (button.disabled) return;
                button.disabled = true;
                button.setAttribute("aria-busy", "true");
                try {
                    await execute(entry);
                } catch (error) {
                    report(entry, error);
                } finally {
                    button.disabled = false;
                    button.removeAttribute("aria-busy");
                }
            });
        }
    });
    await dialog.render({ force: true });
}
