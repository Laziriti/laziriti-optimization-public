import { descriptionReferences, EmbeddedImages, escapeHtml as h, offlineRichText, parseDescription } from "./markup.js";
import { DEFAULT_LINK_OPTIONS, loadLinkedItems } from "./references.js";
import { actorSnapshot, present } from "./snapshot.js";
import { SHEET_CSS } from "./style.js";

export async function buildActorHtml(actor, date, signal, options) {
    const settings = { ...DEFAULT_LINK_OPTIONS, ...options };
    const snapshot = actorSnapshot(actor, date, {
        i18n: game.i18n, config: CONFIG.DND5E, statusEffects: CONFIG.statusEffects,
        keyLabel: globalThis.dnd5e?.documents?.Trait?.keyLabel
    });
    const descriptions = new Map();
    const nodes = content => parseDescription(content, descriptions);
    const scan = content => descriptionReferences(nodes(content));
    const images = new EmbeddedImages();
    const [{ records: references, timedOut: referencesTimedOut }] = await Promise.all([
        loadLinkedItems(snapshot, actor, signal, { game, parseUuid: foundry.utils.parseUuid, scan }, settings),
        images.preload([snapshot.img, ...snapshot.items.map(item => item.img), ...snapshot.effects.map(effect => effect.img)], signal)
    ]);
    const image = (...args) => images.markup(...args);
    const rich = text => offlineRichText(nodes(text), snapshot.links, image, snapshot.t, settings.processLinks);
    const template = document.createElement("template");
    template.innerHTML = renderBody(snapshot, image, rich, references);
    const missingImages = await images.embed(template.content, signal);
    const { name, lang } = snapshot;
    return {
        html: `<!doctype html>
<html lang="${h(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src '${NAVIGATION_HASH}'; base-uri 'none'; form-action 'none'">
<title>${h(name)}</title>
<style>${SHEET_CSS}</style>
</head>
<body>${template.innerHTML}<script>${NAVIGATION}</script></body>
</html>`,
        missingImages,
        referencesTimedOut
    };
}

function renderBody(data, image, rich, references) {
    const { t, items } = data;
    const biography = data.biography.map(([label, value]) => {
        const content = rich(value);
        return content ? block(label, `<div class="lazopt-prose">${content}</div>`) : "";
    }).join("");
    const [bastionName, bastionDescription] = data.bastion;
    const bastionText = rich(bastionDescription);
    const features = items.filter(item => item.group === "features");
    const tabs = [
        ["overview", t("Overview"),
            `<div class="lazopt-columns">
                ${block(t("Abilities"), table([t("Ability"), t("Score"), t("Modifier"), t("SavingThrow")], data.abilities))}
                ${block(t("Status"), facts(data.overview))}
                ${block(t("Skills"), table([t("Skill"), t("Modifier"), t("Passive")], data.skills))}
                <div class="lazopt-stack">
                    ${block(t("Resources"), facts(data.resources))}
                    ${block(t("Speed"), facts(data.speeds))}
                    ${block(t("Senses"), facts(data.senses))}
                    ${block(t("Proficiencies"), facts(data.traits))}
                    ${block(t("Tools"), table([t("Tool"), t("Modifier")], data.tools))}
                </div>
            </div>`],
        ["inventory", t("Inventory"),
            block(t("Currency"), facts(data.currency, "lazopt-tokens"))
            + facts(data.inventory) + inventory(items.filter(item => item.group === "inventory"))],
        ["features", t("Features"), featureSections(features)
            + (bastionName || bastionText ? block(t("Bastion"), `<div class="lazopt-prose">
                ${bastionName ? `<h3>${h(bastionName)}</h3>` : ""}${bastionText}</div>`) : "")],
        ["spells", t("Spells"), facts(data.casting, "lazopt-tokens")
            + block(t("SpellSlots"), facts(data.spellSlots, "lazopt-tokens"))
            + spellbook(items.filter(item => item.group === "spells"))],
        ["effects", t("Effects"), data.effects.map(effect => card(effect)).join("")],
        ["biography", t("Biography"), block(t("Characteristics"), facts(data.characteristics, "lazopt-tokens")) + biography]
    ];
    if (references.length) tabs.push(["references", t("References"), references.map(item => card(item)).join("")]);
    const initials = data.name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0] ?? "").join("");
    return `<main class="lazopt-sheet">
        <header class="lazopt-hero">
            <div class="lazopt-intro">
                <div class="lazopt-portrait"><span aria-hidden="true">${h(initials)}</span>${image(data.img)}</div>
                <div>
                    <p class="lazopt-identity">${h(data.identity.join(" · "))}</p>
                    <h1>${h(data.name)}</h1>
                    <p class="lazopt-date">${h(t("Exported"))} <time datetime="${h(data.date)}">${h(data.dateLabel)}</time></p>
                </div>
            </div>
            ${facts(data.stats, "lazopt-stats")}
        </header>
        <div class="lazopt-toolbar">
            <nav class="lazopt-tabs" aria-label="${h(t("Sections"))}">
                ${tabs.map(([id, name]) => `<a href="#lazopt-${id}">${h(name)}</a>`).join("")}
            </nav>
            <label class="lazopt-theme" hidden>
                ${h(t("Theme"))}
                <select><option value="dark">${h(t("Dark"))}</option><option value="light">${h(t("Light"))}</option></select>
            </label>
        </div>
        ${tabs.map(([id, name, content]) => `<section class="lazopt-section" id="lazopt-${id}" aria-labelledby="lazopt-title-${id}">
            <h2 id="lazopt-title-${id}">${h(name)}</h2>
            ${content || `<p class="lazopt-empty">${h(t("Empty"))}</p>`}
        </section>`).join("")}
    </main>`;

    function card(item, children = "") {
        const details = rich(item.description);
        const activities = item.activities.map(activity => {
            const description = rich(activity.description);
            return `<li><h5>${h(activity.name)}</h5>${facts(activity.facts, "lazopt-tokens")}
                ${description ? `<div class="lazopt-prose">${description}</div>` : ""}</li>`;
        }).join("");
        const body = facts(item.facts, "lazopt-tokens") + (details ? `<div class="lazopt-prose">${details}</div>` : "")
            + (activities ? `<div class="lazopt-activities"><h4>${h(t("Activities"))}</h4><ul>${activities}</ul></div>` : "")
            + (children ? `<div class="lazopt-contents"><h4>${h(t("Contents"))}</h4>${children}</div>` : "");
        const heading = `${image(item.img, "", "lazopt-icon")}<span>${h(item.name)}</span>
            ${item.subtitle ? `<small>${h(item.subtitle)}</small>` : ""}`;
        const id = item.id ? ` id="${item.id}"` : "";
        return body ? `<details class="lazopt-entry"${id}><summary>${heading}</summary>
            <div class="lazopt-entry-body">${body}</div></details>`
            : `<div class="lazopt-entry"${id}><div class="lazopt-entry-label">${heading}</div></div>`;
    }

    function inventory(entries) {
        const byId = new Set(entries.map(item => item.itemId));
        const children = new Map();
        for (const item of entries) {
            if (!children.has(item.parentId)) children.set(item.parentId, []);
            children.get(item.parentId).push(item);
        }
        const rendered = new Set();
        const sections = new Map();
        // Сначала корневые предметы, затем записи с циклическими или повреждёнными ссылками.
        const roots = entries.filter(item => !byId.has(item.parentId));
        for (const item of [...roots, ...entries]) {
            if (rendered.has(item.itemId)) continue;
            const section = item.inventorySection;
            if (!sections.has(section.id)) sections.set(section.id, { ...section, cards: [] });
            sections.get(section.id).cards.push(render(item));
        }
        return [...sections.values()].sort((a, b) => a.order - b.order)
            .map(section => block(section.label, section.cards.join(""))).join("");

        function render(item) {
            if (rendered.has(item.itemId)) return "";
            rendered.add(item.itemId);
            return card(item, (children.get(item.itemId) ?? []).map(render).join(""));
        }
    }

    function featureSections(entries) {
        const classes = entries.filter(item => item.type === "class").sort((a, b) => b.classLevel - a.classLevel);
        const headings = [
            ["classes", t("Classes")],
            ...classes.map(item => [`class-${item.itemId}`, t("ClassFeatures", { class: item.name })]),
            ["species", t("SpeciesFeatures")],
            ["background", t("BackgroundFeatures")],
            ["other", t("OtherFeatures")]
        ];
        return headings.map(([id, label]) =>
            block(label, entries.filter(item => item.featureOrigin === id).map(item => card(item)).join(""))
        ).join("");
    }

    function spellbook(spells) {
        const levels = new Map();
        for (const spell of spells.toSorted((a, b) => a.level - b.level)) {
            if (!levels.has(spell.level)) levels.set(spell.level, []);
            levels.get(spell.level).push(spell);
        }
        return [...levels].map(([level, entries]) => block(
            level === 0 ? t("Cantrips") : t("LevelNumber", { level }), entries.map(item => card(item)).join("")
        )).join("");
    }
}

function block(label, body) {
    return body ? `<article class="lazopt-block"><h3>${h(label)}</h3>${body}</article>` : "";
}

function facts(rows, className = "") {
    const parts = rows.filter(([, value]) => present(value))
        .map(([label, value]) => `<div><dt>${h(label)}</dt><dd>${h(value)}</dd></div>`);
    return parts.length ? `<dl class="lazopt-facts ${className}">${parts.join("")}</dl>` : "";
}

function table(headers, rows) {
    if (!rows.length) return "";
    return `<div class="lazopt-table"><table><thead><tr>${headers.map(label => `<th scope="col">${h(label)}</th>`).join("")}
        </tr></thead><tbody>${rows.map(([label, ...cells]) => `<tr><th scope="row">${h(label)}</th>
        ${cells.map(value => `<td>${present(value) ? h(value) : "—"}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

function offlineNavigation() {
    const theme = document.querySelector(".lazopt-theme");
    const picker = theme.querySelector("select");
    const applyTheme = () => document.documentElement.dataset.theme = picker.value === "light" ? "light" : "dark";
    picker.value = "dark";
    picker.addEventListener("change", applyTheme);
    applyTheme();
    theme.hidden = false;

    const nav = document.querySelector(".lazopt-tabs");
    const tabs = [...nav.querySelectorAll("a")];
    const panels = tabs.map(tab => document.querySelector(tab.hash));
    nav.setAttribute("role", "tablist");
    tabs.forEach((tab, index) => {
        tab.id = `lazopt-tab-${index}`;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-controls", panels[index].id);
        panels[index].setAttribute("role", "tabpanel");
    });

    function select(panel) {
        tabs.forEach((tab, index) => {
            const selected = panels[index] === panel;
            tab.setAttribute("aria-selected", String(selected));
            tab.tabIndex = selected ? 0 : -1;
            panels[index].hidden = !selected;
        });
    }

    function reveal(hash) {
        const target = document.getElementById(hash.slice(1));
        const panel = target?.closest(".lazopt-section");
        select(panels.includes(panel) ? panel : panels[0]);
        for (let details = target?.closest("details"); details; details = details.parentElement.closest("details")) {
            details.open = true;
        }
        return target;
    }

    nav.addEventListener("click", event => {
        const tab = event.target.closest("a");
        if (!tab) return;
        event.preventDefault();
        select(panels[tabs.indexOf(tab)]);
    });
    nav.addEventListener("keydown", event => {
        const index = tabs.indexOf(document.activeElement);
        if (index < 0) return;
        const next = {
            ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
            Home: 0, End: tabs.length - 1
        }[event.key];
        if (typeof next !== "number") return;
        event.preventDefault();
        select(panels[next]);
        tabs[next].focus();
    });
    document.addEventListener("click", event => {
        const link = event.target.closest('a[href^="#lazopt-item-"]');
        if (link) reveal(link.hash);
    });
    window.addEventListener("hashchange", () => reveal(location.hash));
    const target = reveal(location.hash);
    if (target) target.scrollIntoView();
}

export const NAVIGATION = `(${offlineNavigation.toString().replace(/\r\n?/g, "\n")})();`;
// Хеш вычислен по NAVIGATION в UTF-8 и разрешает только встроенную навигацию.
export const NAVIGATION_HASH = "sha256-PA/aPtz62IqtztIF5nFgyGwzN39ok7r7a1agTaKtiiM=";
