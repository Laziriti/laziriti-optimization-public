import { itemSourceKeys } from "./references.js";

const I18N = "LAZOPT.Features.dnd5eActorHtmlExport.Sheet";
const INVENTORY_ORDER = ["weapon", "equipment", "consumable", "tool", "container", "loot"];
const BIO_FIELDS = {
    alignment: "Alignment", gender: "Gender", age: "Age", height: "Height", weight: "Weight",
    eyes: "Eyes", skin: "Skin", hair: "Hair", faith: "Faith"
};
const BIO_TEXT = { trait: "PersonalityTraits", ideal: "Ideals", bond: "Bonds", flaw: "Flaws", appearance: "Appearance" };

export function actorSnapshot(actor, date, { i18n, config, statusEffects, keyLabel }) {
    const t = (key, data) => data ? i18n.format(`${I18N}.${key}`, data) : i18n.localize(`${I18N}.${key}`);
    const l = (key, fallback = key) => {
        if (typeof key !== "string" || !key) return fallback;
        const value = i18n.localize(key);
        return value === key && key.startsWith("DND5E.") ? fallback : value;
    };
    const d = (key, fallback) => l(`DND5E.${key}`, fallback ?? key);
    const label = (catalog, key) => l(config[catalog]?.[key]?.label ?? config[catalog]?.[key], key);
    const unit = (catalog, key) => l(config[catalog]?.[key]?.abbreviation, key);
    const formatNumber = new Intl.NumberFormat(i18n.lang);
    const signedNumber = new Intl.NumberFormat(i18n.lang, { signDisplay: "always" });
    const number = value => typeof value === "number" && Number.isFinite(value) ? formatNumber.format(value) : value;
    const signed = value => typeof value === "number" && Number.isFinite(value) ? signedNumber.format(value) : value;
    const uses = value => value?.max ? pair(value.value ?? 0, value.max) : "";
    const traitLabel = (key, trait) => (key && l(keyLabel?.(key, { trait }), key)) || key;
    const system = actor.system;
    const { attributes = {}, details = {}, traits = {} } = system;
    const { hp, death, hd, movement, senses, spell } = attributes;
    const visibleItems = new Map();
    for (const item of list(actor.items)) {
        const origin = item.dependentOrigin;
        if (actor.hiddenItems?.has(item.id) || (origin?.active === false && origin.parent !== item)) continue;
        visibleItems.set(item.id, item);
    }
    function canShowItem(item) {
        const visited = new Set([item.id]);
        for (let parentId = item.system.container; actor.items.has(parentId) && !visited.has(parentId);) {
            const parent = visibleItems.get(parentId);
            if (!parent || (isUnidentified(parent) && parent.system.properties?.has("unidentifiedContents"))) return false;
            visited.add(parentId);
            parentId = parent.system.container;
        }
        return true;
    }

    // Исключаем содержимое скрытого контейнера и скрытые копии заклинаний, созданные предметом.
    const items = [...visibleItems.values()].filter(item => {
        if (item.type === "spell" && item.getFlag?.("dnd5e", "cachedFor")) {
            const activity = item.system.linkedActivity;
            if (!activity?.displayInSpellbook || !visibleItems.has(activity.item?.id)
                || isUnidentified(activity.item) || !canShowItem(activity.item)) return false;
        }
        return canShowItem(item);
    }).sort((a, b) => a.sort - b.sort);
    const exportedItems = new Set(items.map(item => item.id));
    const links = new Map();
    const records = items.map((item, i) => makeItem(item, `lazopt-item-${i + 1}`));
    for (const [i, item] of items.entries()) {
        const { id, name, unidentified } = records[i];
        const target = { id, name, unidentified };
        for (const key of [item.uuid, `.Item.${item.id}`, `Item.${item.id}`]) {
            if (key) links.set(key, target);
        }
    }
    for (const [i, item] of items.entries()) {
        const target = links.get(item.uuid) ?? links.get(`.Item.${item.id}`);
        for (const key of itemSourceKeys(item)) {
            if (!links.has(key)) links.set(key, target);
            else if (target.unidentified && !links.get(key)?.unidentified) links.set(key, target);
        }
    }
    // Источник скрытой записи нельзя повторно подтянуть из компендиума при обработке ссылки.
    for (const item of list(actor.items)) {
        if (exportedItems.has(item.id)) continue;
        for (const key of [item.uuid, `.Item.${item.id}`, `Item.${item.id}`, ...itemSourceKeys(item)]) {
            if (key && !links.has(key)) links.set(key, null);
        }
    }

    function makeItem(item, id) {
        const data = item.system;
        const unidentified = isUnidentified(item);
        const name = unidentified ? data.unidentified?.name || t("UnidentifiedItem") : item.name;
        const isSpell = item.type === "spell";
        const inventoryType = item.type === "backpack" ? "container" : item.type;
        const section = data.constructor.inventorySection;
        const isInventory = Boolean(section || data.isPhysical || INVENTORY_ORDER.includes(inventoryType));
        const origin = unidentified ? null : data.advancementRootItem;
        const description = data.description?.value;
        const publicDescription = data.unidentified?.description ?? data.description?.unidentified;
        const record = {
            id, itemId: item.id, name, unidentified, img: unidentified ? "icons/svg/item-bag.svg" : item.img,
            group: isSpell ? "spells" : isInventory ? "inventory" : "features",
            parentId: data.container, type: item.type, level: data.level ?? 0,
            inventorySection: isInventory ? {
                id: section?.id ?? inventoryType,
                order: section?.order ?? ((INVENTORY_ORDER.indexOf(inventoryType) + 1) * 100 || 900),
                label: l(section?.label ?? `TYPES.Item.${inventoryType}Pl`, t("Other"))
            } : null,
            featureOrigin: featureOrigin(item, origin, exportedItems),
            classLevel: data.levels,
            subtitle: unidentified ? "" : l(data.type?.label) || typeLabel(item.type, config, l),
            description: unidentified ? (publicDescription?.trim() === description?.trim() ? "" : publicDescription) : description,
            facts: [], activities: []
        };
        if (isInventory) record.facts.push([t("Quantity"), number(data.quantity)]);
        if (unidentified) {
            record.facts.push([t("Identification"), t("UnidentifiedItem")]);
            return record;
        }
        const labels = item.labels ?? {};
        record.facts.push(
            [t("Level"), item.type === "class" ? number(data.levels) : null],
            [t("Uses"), uses(data.uses)],
            [t("Weight"), measure(number(round(data.totalWeight ?? data.weight?.value)), unit("weightUnits", data.weight?.units))],
            [t("Price"), measure(number(data.price?.value), unit("currencies", data.price?.denomination))],
            [t("Equipment"), typeof data.equipped === "boolean" ? t(data.equipped ? "Equipped" : "Unequipped") : null],
            [t("Attunement"), data.attunement ? t(data.attuned ? "Attuned" : "Unattuned") : null],
            [t("Rarity"), label("itemRarity", data.rarity)],
            [t("Properties"), list(data.properties).map(key => label("itemProperties", key)).join(", ")],
            [t("Currency"), Object.entries(data.currency ?? {}).filter(([, value]) => value)
                .map(([key, value]) => measure(number(value), unit("currencies", key))).join(", ")],
            ...usageFacts(labels, t, l)
        );
        if (isSpell) record.facts.push(
            [t("SpellSchool"), l(labels.school) || label("spellSchools", data.school)],
            [t("SpellMethod"), l(config.spellcasting?.[data.method]?.label, data.method)],
            [t("Preparation"), spellPreparation(data, config, l, t)],
            [t("Components"), labelList(labels.components?.all, l)],
            [t("Materials"), data.materials?.value]
        );
        record.activities = list(data.activities).filter(activity => !activity.isHidden).map(activity => ({
            name: activity.name || l(activity.constructor.metadata?.title, activity.type),
            description: activity.description?.value,
            facts: [
                ...usageFacts(activity.labels ?? {}, t, l),
                [t("SavingThrow"), [...list(activity.save?.ability).map(key => label("abilities", key)),
                    displayLabel(activity.labels?.save, l) || number(activity.save?.dc?.value)].filter(present).join(" · ")],
                [t("Uses"), uses(activity.uses)]
            ]
        }));
        return record;
    }

    const effects = [...new Set([...list(actor.effects), ...list(actor.allApplicableEffects?.())])]
        .filter(effect => {
            const item = effect.item ?? (effect.parent?.documentName === "Item" ? effect.parent : null);
            return !effect.isConcealed && (!item || (exportedItems.has(item.id) && !isUnidentified(item)));
        }).map(effect => {
            effect.updateDuration?.();
            return {
                name: effect.name, img: effect.img, description: effect.description,
                subtitle: t(effect.isSuppressed ? "Suppressed" : effect.disabled || effect.duration?.expired ? "Inactive" : "Active"),
                facts: [
                    [t("Duration"), effect.duration?.label],
                    [t("Conditions"), list(effect.statuses).map(key => l(statusEffects?.[key]?.name, key)).join(", ")]
                ],
                activities: []
            };
        });

    const spellSlots = slotInfo(system.spells, config.spellcasting, t, l, number);
    const allowedDocumentName = item => item?.documentName === "Item" && exportedItems.has(item.id)
        ? (isUnidentified(item) ? item.system.unidentified?.name : item.name) : "";
    const classes = records.filter(item => item.type === "class").map(item => item.name);
    const stats = [
        [t("HitPoints"), pair(hp?.value, hp?.max)],
        [t("ArmorClass"), number(attributes.ac?.value)],
        [t("Initiative"), signed(attributes.init?.total)],
        [t("Proficiency"), signed(attributes.prof)],
        [t("Speed"), measure(number(movement?.walk), unit("movementUnits", movement?.units))]
    ];
    const overview = [
        [t("TemporaryHP"), number(hp?.temp)],
        [t("HitDice"), pair(hd?.value, hd?.max)],
        [t("DeathSaves"), death ? t("DeathSaveCount", { success: death.success ?? 0, failure: death.failure ?? 0 }) : null],
        [t("Exhaustion"), number(attributes.exhaustion)],
        [t("Inspiration"), typeof attributes.inspiration === "boolean" ? t(attributes.inspiration ? "Yes" : "No") : null],
        [t("Attunement"), pair(attributes.attunement?.value, attributes.attunement?.max)],
        [t("Experience"), pair(details.xp?.value, details.xp?.max)],
        [d("PIETY.FIELDS.value.label", "Piety"), number(attributes.piety?.value)]
    ];
    const resources = Object.entries(system.resources ?? {}).filter(([, value]) => value.label || value.max)
        .map(([key, value]) => [value.label || key, pair(value.value ?? 0, value.max)]);
    const speeds = Object.keys(config.movementTypes ?? {}).filter(key => movement?.[key])
        .map(key => [label("movementTypes", key), measure(number(movement[key]), unit("movementUnits", movement.units))]);
    const sensesList = Object.keys(config.senses ?? {}).filter(key => senses?.[key])
        .map(key => [label("senses", key), measure(number(senses[key]), unit("movementUnits", senses.units))]);
    if (senses?.special) sensesList.push([t("Other"), senses.special]);
    const traitRows = Object.entries(config.traits ?? {}).flatMap(([key, entry]) => {
        const field = entry.actorKeyPath?.split(".").reduce((data, part) => data?.[part], actor) ?? traits[key];
        if (!field) return [];
        const values = list(field.value).map(value => traitLabel(value, key));
        if (typeof field.value === "string") values.push(traitLabel(field.value, key));
        if (field.custom) values.push(field.custom);
        for (const [type, distance] of Object.entries(field.communication ?? {})) {
            if (distance.value) values.push(`${label("communicationTypes", type)} ${measure(number(distance.value), unit("movementUnits", distance.units))}`);
        }
        for (const [type, formula] of Object.entries(field.amount ?? {})) {
            if (present(formula) && Number(formula) !== 0) values.push(`${traitLabel(type, key)} ${formula}`);
        }
        for (const type of list(field.mastery?.value)) {
            values.push(`${traitLabel(type, key)} (${d("WEAPON.Mastery.Label", "Mastery")})`);
        }
        if (field.bypasses?.size) values.push(t("Bypasses", {
            properties: list(field.bypasses).map(value => label("itemProperties", value)).join(", ")
        }));
        return values.length ? [[l(entry.labels?.title, key), values.join(", ")]] : [];
    });

    return {
        name: actor.name, img: actor.img, lang: i18n.lang,
        date: date.toISOString(), dateLabel: new Intl.DateTimeFormat(i18n.lang, { dateStyle: "medium", timeStyle: "short" }).format(date),
        t, links, makeItem, stats, overview, resources, items: records, effects, speeds, senses: sensesList, traits: traitRows,
        identity: [present(details.level) ? t("LevelNumber", { level: details.level }) : "",
            classes.join(" / "), allowedDocumentName(details.race), allowedDocumentName(details.background)].filter(present),
        abilities: Object.entries(system.abilities ?? {}).map(([key, value]) =>
            [label("abilities", key), number(value.value), signed(value.mod), signed(value.save?.value ?? value.save)]),
        skills: Object.entries(system.skills ?? {}).map(([key, value]) =>
            [label("skills", key), signed(value.total), number(value.passive)]),
        tools: Object.entries(system.tools ?? {}).map(([key, value]) =>
            [traitLabel(key, "tool"), signed(value.total)]),
        currency: Object.entries(system.currency ?? {}).map(([key, value]) => [label("currencies", key), number(value)]),
        inventory: [[t("CarriedWeight"), pair(round(attributes.encumbrance?.value), round(attributes.encumbrance?.max))]],
        casting: [
            [t("CastingAbility"), attributes.spellcasting ? label("abilities", attributes.spellcasting) : null],
            [t("SpellAttack"), signed(spell?.attack)], [t("SaveDC"), number(spell?.dc)]
        ],
        spellSlots,
        characteristics: [
            [t("Size"), label("actorSizes", traits.size)],
            [t("CreatureType"), details.type?.value === "custom" ? details.type.custom
                : label("creatureTypes", details.type?.value)],
            ...Object.entries(BIO_FIELDS).map(([key, term]) => [d(term), details[key]])
        ],
        biography: [[t("Biography"), details.biography?.value], ...Object.entries(BIO_TEXT).map(([key, term]) => [d(term), details[key]])],
        bastion: [system.bastion?.name, system.bastion?.description]
    };

    function pair(value, max) {
        return [value, max].filter(present).map(number).join(" / ");
    }
}

function isUnidentified(item) {
    return item.system.identified === false || item._source?.system?.identified === false;
}

function featureOrigin(item, origin, exportedItems) {
    if (item.type === "class") return "classes";
    if (item.type === "race" || origin?.type === "race") return "species";
    if (item.type === "background" || origin?.type === "background") return "background";
    const cls = origin?.type === "class" ? origin : origin?.class ?? (item.type === "subclass" ? item.class : null);
    if (cls && exportedItems.has(cls.id) && !isUnidentified(cls)) return `class-${cls.id}`;
    return "other";
}

export function present(value) {
    return typeof value === "number" ? Number.isFinite(value) : typeof value === "string" && value.trim() !== "";
}

function list(collection) {
    return typeof collection?.[Symbol.iterator] === "function" && typeof collection !== "string" ? [...collection] : [];
}

function round(value) {
    return typeof value === "number" ? Math.round(value * 10) / 10 : value;
}

function measure(value, unit) {
    return present(value) ? [value, unit].filter(present).join(" ") : "";
}

function typeLabel(type, config, l) {
    return l(config?.[type]?.label ?? config?.[type]?.title, l(`TYPES.Item.${type}`, type));
}

function displayLabel(value, l = s => s) {
    return l(typeof value === "string" || typeof value === "number" ? String(value) : value?.label ?? value?.abbr);
}

function labelList(values, l) {
    return list(values).map(value => displayLabel(value, l)).filter(present).join(", ");
}

function usageFacts(labels, t, l) {
    const { activation, range, target, duration, modifier, damage, formula, healing } = labels;
    return [
        [t("Activation"), displayLabel(activation, l)], [t("Range"), displayLabel(range, l)],
        [t("Target"), displayLabel(target, l)], [t("Duration"), displayLabel(duration, l)],
        [t("Attack"), displayLabel(modifier, l)],
        [t("Damage"), displayLabel(damage, l) || list(damage).map(part => {
            const label = displayLabel(part, l);
            return part.formula && !label?.startsWith(part.formula) ? [part.formula, label].filter(present).join(" ") : label;
        }).filter(present).join(" + ")],
        [t("Healing"), displayLabel(healing, l) || labelList(healing, l)], [t("Formula"), displayLabel(formula, l)]
    ];
}

function spellPreparation(data, config, l, t) {
    if (config.spellcasting?.[data.method]?.prepares === false) return "";
    const value = data.prepared ?? data.preparation?.prepared;
    if (typeof value === "number" || typeof value === "boolean") {
        const key = value === 2 ? "always" : value ? "prepared" : "unprepared";
        return l(config.spellPreparationStates?.[key]?.label,
            t(value === 2 ? "AlwaysPrepared" : value ? "Prepared" : "Unprepared"));
    }
    return "";
}

function slotInfo(spells = {}, methods = {}, t, l, number) {
    const labels = new Map();
    for (const method of Object.values(methods)) {
        if (!method.slots || typeof method.getSpellSlotKey !== "function") continue;
        if (method.isSingleLevel) labels.set(method.getSpellSlotKey(), method.getLabel());
        else for (let level = 1; level <= 9; level += 1) {
            labels.set(method.getSpellSlotKey(level), method.getLabel({ level }));
        }
    }
    return Object.entries(spells).flatMap(([key, slot]) => {
        const max = slot?.override ?? slot?.max ?? 0;
        if (!max && !slot?.value) return [];
        const level = /^spell([1-9])$/.exec(key)?.[1];
        const fallback = level ? t("LevelNumber", { level }) : key === "pact" ? t("PactSlots") : key;
        return [[l(labels.get(key), fallback), `${number(slot.value ?? 0)} / ${number(max)}`]];
    });
}
