import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

const I18N = "LAZOPT.Features.dnd5eCompactLegendaryResistances";
const COUNTER = "lazopt-legres-overflow";

/** Окно вокруг границы расхода: оставляем доступными расход и возврат одного сопротивления. */
export function compactResistancePips(pips, spent, limit = 3) {
    const count = Math.min(pips.length, Math.max(2, Math.trunc(limit) || 3));
    if (pips.length <= count) return { pips, hidden: 0 };
    spent = Math.max(0, Math.min(pips.length, Math.trunc(spent) || 0));
    // У штатных значков n идёт от max-1 до 0; n=spent расходует ещё одну единицу.
    const highest = Math.min(pips.length - 1, Math.max(count - 1, spent + count - 2));
    const start = pips.length - 1 - highest;
    return { pips: pips.slice(start, start + count), hidden: pips.length - count };
}

/** Ограничивает число щитов в нативном листе NPC, не меняя ресурс актёра и обработчики кликов. */
export class Dnd5eCompactLegendaryResistances extends Feature {
    static id = "dnd5eCompactLegendaryResistances";
    static systems = ["dnd5e"];
    static section = "native";
    static icon = "fa-solid fa-shield-halved";

    static defineSettings() {
        return {
            limit: {
                type: new foundry.data.fields.NumberField({
                    required: true, nullable: false, integer: true, min: 2, max: 10, step: 1, initial: 3
                }),
                default: 3
            }
        };
    }

    #states = new WeakMap();

    onEnable() {
        const NPC = dnd5e.applications.actor.NPCActorSheet;
        if (typeof NPC?.prototype._prepareHeaderContext !== "function") {
            throw new Error("Compact legendary resistances: unsupported dnd5e NPC sheet API");
        }
        // Сначала снимаются хук и патч, затем штатно восстанавливаются открытые листы.
        this.onCleanup(() => {
            this.#states = new WeakMap();
            for (const sheet of foundry.applications.instances.values()) {
                if (!(sheet instanceof NPC)) continue;
                this.#removeCounter(sheet);
            }
            this.#refresh(NPC);
        });

        const feature = this;
        this.patch(NPC.prototype, "_prepareHeaderContext", original => async function(...args) {
            const context = await original.apply(this, args);
            feature.#states.delete(this);
            if (!feature.active || this.actor.limited || !Array.isArray(context.legres)) return context;
            const resource = context.source.resources.legres;
            const spent = resource.spent ?? (context.legres.length - resource.value);
            const compact = compactResistancePips(context.legres, spent, feature.config.limit);
            if (compact.hidden) {
                const max = context.legres.length;
                context.legres = compact.pips;
                feature.#states.set(this, {
                    hidden: compact.hidden, max,
                    remaining: Math.max(0, Math.min(max, max - spent))
                });
            }
            return context;
        });
        this.hook("renderNPCActorSheet", sheet => this.#decorate(sheet));
        this.#refresh(NPC);
    }

    #removeCounter(sheet) {
        for (const counter of sheet.element?.querySelectorAll(`.${COUNTER}`) ?? []) counter.remove();
    }

    #decorate(sheet) {
        this.#removeCounter(sheet);
        const state = this.#states.get(sheet);
        const container = sheet.element?.querySelector('.legres .pips[data-prop="system.resources.legres.spent"]');
        if (!state || !container) return;
        const counter = document.createElement("span");
        counter.className = COUNTER;
        counter.textContent = `+${state.hidden}`;
        counter.title = game.i18n.format(`${I18N}.CounterHint`, state);
        counter.setAttribute("aria-label", counter.title);
        container.append(counter);
    }

    #refresh(NPC) {
        for (const sheet of foundry.applications.instances.values()) {
            if (!(sheet instanceof NPC) || !sheet.rendered) continue;
            Promise.resolve(sheet.render({ parts: ["header"] }))
                .catch(error => log.error("Compact legendary resistances: failed to refresh sheet", error));
        }
    }
}
