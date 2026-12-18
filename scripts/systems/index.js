import { Dnd5eLazyTabs } from "./dnd5e/lazy-tabs.js";
import { Dnd5eLazySpells } from "./dnd5e/lazy-spells.js";
import { Dnd5eCompactLegendaryResistances } from "./dnd5e/compact-legendary-resistances.js";
import { Dnd5eMiddleClickEdit } from "./dnd5e/middle-click-edit.js";
import { Dnd5ePopupPosition } from "./dnd5e/popup-position.js";
import { Dnd5eRollShortcuts } from "./dnd5e/roll-shortcuts/index.js";
import { Dnd5eBlindSkills } from "./dnd5e/blind-skills.js";
import { Dnd5eActorHtmlExport } from "./dnd5e/actor-html-export/index.js";
import { Tidy5eMergeRenders } from "./dnd5e/tidy5e/merge-renders.js";
import { Tidy5eLightStyle } from "./dnd5e/tidy5e/light-style.js";
import { Tidy5eLazyItemTabs } from "./dnd5e/tidy5e/lazy-item-tabs.js";

/**
 * Оптимизации конкретных игровых систем.
 *
 * Каждая фича — наследник Feature со `static systems = ["<system-id>"]`;
 * на других системах она не регистрируется (и её настройки не видны).
 * Показываются они в отдельном окне «Системные оптимизации»: сверху выбор системы,
 * слева — оптимизации выбранной (подзаголовки задаёт `static section`).
 *
 * Пример: scripts/systems/dnd5e/some-fix.js
 *   export class SomeFix extends Feature {
 *       static id = "dnd5eSomeFix";
 *       static systems = ["dnd5e"];
 *       ...
 *   }
 * и добавить SomeFix в массив ниже.
 *
 * Оптимизации модулей поверх системы (например, Tidy 5e) наследуют общую основу, которая
 * заодно проверяет, что модуль включён: см. dnd5e/tidy5e/common.js.
 */
export const SYSTEM_FEATURES = [
    Dnd5eLazyTabs,
    Dnd5eLazySpells,
    Dnd5eCompactLegendaryResistances,
    Dnd5eMiddleClickEdit,
    Dnd5ePopupPosition,
    Dnd5eRollShortcuts,
    Dnd5eBlindSkills,
    Dnd5eActorHtmlExport,
    Tidy5eMergeRenders,
    Tidy5eLightStyle,
    Tidy5eLazyItemTabs
];

/** Иконки систем в окне настроек. Название — LAZOPT.Systems.<id>. */
export const SYSTEM_ICONS = {
    dnd5e: "fa-solid fa-dragon"
};

/** Id систем, для которых в модуле есть оптимизации (в порядке появления). */
export function knownSystems() {
    return [...new Set(SYSTEM_FEATURES.flatMap(FeatureClass => FeatureClass.systems ?? []))];
}
