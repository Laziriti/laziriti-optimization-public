import { setToolStatus } from "./tool-status.js";

// DialogV2 создаёт форму и кнопки заново при каждом рендере.
export function setupWallDialog(root, primary) {
    const form = root.querySelector(".dialog-form");
    form.classList.add("lazopt-form-layout", "lazopt-tool", "lazopt-wall-dialog");
    root.querySelector(".dialog-content").classList.add("lazopt-form-scroll");
    const footer = root.querySelector(".form-footer");
    footer.classList.add("lazopt-form-actions", "lazopt-stacked");
    const action = root.querySelector(primary);
    if (action) {
        action.classList.add("lazopt-primary-action");
        footer.append(action);
    }
    if (!root.querySelector("[data-wall-undo]")) return;
    footer.insertAdjacentHTML("afterbegin", '<div class="lazopt-form-status" tabindex="-1"></div>');
    for (const button of root.querySelectorAll("[data-wall-undo], [data-wall-gap-apply]")) {
        button.classList.add("lazopt-primary-action");
        footer.append(button);
    }
}

export function showWallResult(root, message) {
    root.querySelector("[data-wall-options]").hidden = true;
    root.querySelector('button[data-action="preview"]').hidden = true;
    root.querySelector("[data-wall-result]").hidden = false;
    root.querySelector("[data-wall-undo]").hidden = false;
    setToolStatus(root, message, { state: "success" });
}
