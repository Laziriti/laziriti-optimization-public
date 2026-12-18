/** Общая разметка профилей и проверки изменений. Кнопки остаются под управлением DialogV2. */
export function setupSettingsDialog(dialog) {
    const form = dialog.element.querySelector(".dialog-form");
    form.classList.add("lazopt-form-layout", "lazopt-tool", "lazopt-settings-dialog");
    form.querySelector(".dialog-content").classList.add("lazopt-form-scroll");
    const footer = form.querySelector(".form-footer");
    footer.classList.add("lazopt-form-actions", "lazopt-stacked");
    footer.insertAdjacentHTML("afterbegin", '<div class="lazopt-form-status"></div>');
    return form;
}
