import { log } from "./logger.js";

/**
 * Выключение ручных макросов-предшественников, если они уже запущены
 * (например, из стартового макроса), чтобы не получить двойные патчи.
 */
export function disableLegacyMacros() {
    const disabled = [];

    // opt-script.js — Perception Throttle
    const perception = window.__PerceptionThrottle;
    if (perception?.active) {
        try {
            perception.throttled?.dispose();
            if (canvas?.perception && canvas.perception.update === perception.throttled) {
                canvas.perception.update = perception.throttled.original;
            }
            Hooks.off("canvasTearDown", perception.hookTearDown);
            Hooks.off("canvasReady", perception.hookReady);
            disabled.push("Perception Throttle");
        } catch (error) {
            log.warn("Legacy Perception Throttle:", error);
        }
        delete window.__PerceptionThrottle;
    }

    // opt-script2.js — Unified Lazy Sidebar (+ его собственные предшественники)
    for (const [key, method] of [
        ["__unifiedLazySidebarV14", "destroy"],
        ["_lazySidebar", "destroy"],
        ["__fvttSidebarDOMOptimizerV14", "disable"]
    ]) {
        const old = globalThis[key];
        if (typeof old?.[method] !== "function") continue;

        try {
            old[method]({ silent: true });
            disabled.push(key);
        } catch (error) {
            log.warn(`Legacy ${key}:`, error);
        }
        delete globalThis[key];
    }

    // opt-script3.js — Drag & Resize
    if (window._dragResizeFixActive) {
        document.getElementById("drag-resize-fix")?.remove();
        window._dragResizeCleanup?.();
        delete window._dragResizeCleanup;
        window._dragResizeFixActive = false;
        disabled.push("Drag/Resize fix");
    }

    if (disabled.length) {
        log.info("Disabled legacy macros:", disabled.join(", "));
        ui.notifications.info(
            game.i18n.format("LAZOPT.Notifications.LegacyDisabled", { list: disabled.join(", ") })
        );
    }
}
