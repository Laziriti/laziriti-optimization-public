import { Feature } from "../../../core/feature.js";

export const TIDY_MODULE_ID = "tidy5e-sheet";

/** Основа оптимизаций Tidy 5e: работают, только если в мире на dnd5e включён модуль Tidy 5e Sheets. */
export class Tidy5eFeature extends Feature {
    static systems = ["dnd5e"];
    static section = "tidy5e";

    static isSupported() {
        return super.isSupported() && Boolean(game.modules.get(TIDY_MODULE_ID)?.active);
    }
}
