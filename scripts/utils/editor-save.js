import { setToolStatus } from "./tool-status.js";

/** Во время записи сводка остаётся доступной для программ экранного доступа. */
export async function saveEditor(app, write, savedKey) {
    const content = app.element.querySelector(".window-content");
    const body = content.querySelector(".lazopt-form-scroll");
    if (body.inert) return;
    const controls = [body, ...content.querySelectorAll(".lazopt-form-actions button")];
    for (const control of controls) control.inert = true;
    setToolStatus(content, game.i18n.localize("LAZOPT.ToolForms.Saving"), { state: "loading" });
    try {
        await write();
    } catch (error) {
        setToolStatus(content, game.i18n.localize("LAZOPT.ToolForms.SaveError"),
            { state: "error", details: [String(error)] });
        return;
    } finally {
        for (const control of controls) control.inert = false;
    }
    await app.render();
    setToolStatus(content, game.i18n.localize(savedKey), { state: "success" });
}
