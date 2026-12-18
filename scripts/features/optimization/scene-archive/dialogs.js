import { setToolStatus } from "../../../utils/tool-status.js";
import { esc, exportText as t, formatDuration } from "./util.js";

const DialogV2 = () => foundry.applications.api.DialogV2;

export function setupArchiveDialog(dialog, action) {
    const form = dialog.element.querySelector(".dialog-form");
    form.classList.add("lazopt-form-layout", "lazopt-tool", "lazopt-archive-export");
    form.dataset.density = "compact";
    // DialogV2 пропускает блок содержимого, если достаточно одной сводки.
    form.querySelector(".dialog-content")?.classList.add("lazopt-form-scroll");
    const footer = form.querySelector(".form-footer");
    footer.classList.add("lazopt-form-actions", "lazopt-stacked");
    if (!footer.querySelector(".lazopt-form-status")) {
        footer.insertAdjacentHTML("afterbegin", '<div class="lazopt-form-status"></div>');
    }
    if (action) {
        const primary = footer.querySelector(`[data-action="${action}"]`);
        primary.classList.add("lazopt-primary-action");
        footer.append(primary);
    }
    return form;
}

export function showMessage({ title, icon = "fas fa-circle-info", content = "", width = 520, summary, state, details }) {
    const dialog = new (DialogV2())({
        window: { title, icon },
        position: { width },
        content,
        buttons: [{ action: "close", label: "APPLICATION.ACTIONS.Close", icon: "fas fa-check", default: true }]
    });
    dialog.addEventListener("render", () => {
        const form = setupArchiveDialog(dialog, "close");
        setToolStatus(form, summary, { state, details });
    });
    dialog.render({ force: true });
    return dialog;
}

/** До публикации meta.json закрытие окна равносильно остановке. */
export function createProgress(moduleTitle) {
    const { promise: stopped, resolve: stop } = Promise.withResolvers();
    const state = { cancelled: false, finished: false, stopped };
    let publishing = false;
    const cancel = () => {
        if (state.finished || publishing) return;
        state.cancelled = true;
        stop();
    };
    const dialog = new (DialogV2())({
        window: { title: t("Progress"), icon: "fas fa-box-archive" },
        position: { width: 540 },
        content: `<section class="lazopt-section" data-tone="media">
            <h3 class="lazopt-heading"><i class="fas fa-boxes-stacked" aria-hidden="true"></i>
                <span>${esc(moduleTitle)}</span></h3>
            <div class="lazopt-panel-body"><div data-current></div>
                <div class="lazopt-export-stats" data-metrics></div></div>
            </section><div class="lazopt-callout" data-stop-hint>${esc(t("StopHint"))}</div>`,
        buttons: [{ action: "cancel", label: t("Stop"), icon: "fas fa-stop", callback: cancel }]
    });
    state.dialog = dialog;
    dialog.addEventListener("close", cancel);

    let form;
    let startedAt;
    let lastUpdate = 0;
    let current = { done: 0, total: 0, message: t("Preparing") };
    function draw() {
        if (!form || state.cancelled || state.finished) return;
        const { done, total, message } = current;
        const elapsed = Date.now() - startedAt;
        const metrics = [];
        if (done && elapsed > 0) {
            metrics.push(t("Rate", { rate: (done * 1000 / elapsed).toFixed(1) }));
            if (done < total) metrics.push("≈ " + formatDuration((total - done) * elapsed / done));
        }
        form.querySelector("[data-metrics]").textContent = metrics.join(" · ");
        form.querySelector("[data-current]").textContent = total && done < total ? message : "";
        form.querySelector("[data-stop-hint]").hidden = publishing;
        form.querySelector('[data-action="cancel"]').disabled = publishing;
        const status = total && done < total ? `${done} / ${total} · ${(100 * done / total).toFixed(1)}%` : message;
        setToolStatus(form, status, { state: "loading", done, total });
    }
    dialog.addEventListener("render", () => {
        form = setupArchiveDialog(dialog);
        draw();
    });
    state.update = (done, total, message, force) => {
        const now = Date.now();
        if (total && !startedAt) startedAt = now;
        if (!force && now - lastUpdate < 90) return;
        lastUpdate = now;
        current = { done, total, message };
        draw();
    };
    state.publish = () => {
        publishing = true;
        state.update(current.done, current.total, t("Publishing"), true);
    };
    state.finish = async () => {
        state.finished = true;
        try {
            await dialog.close();
        } catch { /* окно уже закрыто */ }
    };
    dialog.render({ force: true });
    return state;
}

/**
 * Окно выбора из нескольких кнопок.
 * @returns {Promise<string|null>} action выбранной кнопки; null — отмена или закрытие окна
 */
export function askChoice({ title, icon, width = 500, content, summary, choices }) {
    return new Promise(resolve => {
        let answered = false;

        const buttons = choices.map(choice => ({
            action: choice.action ?? "cancel",
            label: choice.label,
            icon: choice.icon,
            default: Boolean(choice.default),
            type: choice.default ? "submit" : "button",
            callback: () => {
                answered = true;
                resolve(choice.action);
            }
        }));

        const dialog = new (DialogV2())({ window: { title, icon }, position: { width }, content, buttons });
        dialog.addEventListener("render", () => {
            const form = setupArchiveDialog(dialog, choices.find(choice => choice.default)?.action);
            setToolStatus(form, summary, { state: "warning" });
        });
        dialog.addEventListener("close", () => {
            if (!answered) resolve(null);
        });
        dialog.render({ force: true });
    });
}
