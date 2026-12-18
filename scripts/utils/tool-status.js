const icons = {
    empty: "circle-info", loading: "hourglass-half", success: "circle-check",
    warning: "triangle-exclamation", error: "circle-exclamation"
};

/** Сводка остаётся в живой области, подробности и индикатор обновляются отдельно. */
export function setToolStatus(form, message, { state = "idle", done, total, details = [] } = {}) {
    const box = form.querySelector(".lazopt-form-status");
    const doc = box.ownerDocument;
    if (!box.querySelector("[data-status]")) {
        box.innerHTML = `<div class="lazopt-status-line">
            <i aria-hidden="true"></i><p data-status role="status"></p>
        </div><progress hidden></progress><details hidden><summary></summary><ul></ul></details>`;
    }
    const label = box.querySelector("[data-status]");
    const progress = box.querySelector("progress");
    const report = box.querySelector("details");
    box.dataset.state = state;
    const icon = box.querySelector("i");
    icon.hidden = !icons[state];
    icon.className = icons[state] ? "fa-solid fa-" + icons[state] : "";
    if (label.textContent !== message) label.textContent = message;
    progress.hidden = state !== "loading";
    if (!progress.hidden) {
        progress.setAttribute("aria-label", message);
        if (total > 0) {
            progress.max = total;
            progress.value = done ?? 0;
        } else progress.removeAttribute("value");
    }
    report.hidden = !details.length;
    report.open = false;
    if (details.length) {
        report.querySelector("summary").textContent = game.i18n.format("LAZOPT.ToolForms.Details", { count: details.length });
        report.querySelector("ul").replaceChildren(...details.map(text => {
            const item = doc.createElement("li");
            item.textContent = text;
            return item;
        }));
    } else if (report.querySelector("li")) report.querySelector("ul").replaceChildren();
}
