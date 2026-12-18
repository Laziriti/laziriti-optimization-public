import { RenderProfiler } from "./render-profiler.js";
import { WorldAudit } from "./world-audit/index.js";

/**
 * Диагностические инструменты: ничего не оптимизируют, только меряют.
 * Фичи-профайлеры регистрируются как обычные фичи (их можно включить в настройках);
 * разовые тесты (style-probe, insert-probe, css-bisect) вызываются через API.
 */
export const DIAGNOSTIC_FEATURES = [
    RenderProfiler,
    WorldAudit
];
