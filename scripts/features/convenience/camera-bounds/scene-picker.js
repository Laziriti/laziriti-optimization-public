import { MODULE_ID } from "../../../constants.js";

/** Дерево не зависит от DOM; текущая просматриваемая сцена вынесена из папок. */
export function scenePickerTree(scenes, folders, currentId) {
    const idOf = value => typeof value === "string" ? value : value?.id;
    const folderMap = new Map(folders.filter(folder => folder.type === "Scene").map(folder => [folder.id, folder]));
    const current = scenes.find(scene => scene.id === currentId) ?? null;
    const path = folder => {
        const names = [], seen = new Set();
        while (folder && !seen.has(folder.id)) {
            seen.add(folder.id); names.unshift(folder.name);
            folder = folderMap.get(idOf(folder.folder));
        }
        return names.join(" / ");
    };
    const nodes = new Map([...folderMap.values()].map(folder => [folder.id, {
        id: folder.id, name: folder.name, color: String(folder.color ?? ""), sort: folder.sort ?? 0,
        sorting: folder.sorting, path: path(folder), folders: [], scenes: []
    }]));
    const root = { folders: [], scenes: [], sorting: "a" };
    for (const folder of folderMap.values()) {
        let parent = folderMap.get(idOf(folder.folder));
        const seen = new Set([folder.id]);
        while (parent && !seen.has(parent.id)) {
            seen.add(parent.id); parent = folderMap.get(idOf(parent.folder));
        }
        const target = parent ? root : (nodes.get(idOf(folder.folder)) ?? root);
        target.folders.push(nodes.get(folder.id));
    }
    for (const scene of scenes) {
        if (scene.id === currentId) continue;
        const folder = folderMap.get(idOf(scene.folder));
        (nodes.get(folder?.id) ?? root).scenes.push({ ...scene, path: path(folder) });
    }
    const tidy = node => {
        node.folders = node.folders.filter(folder => tidy(folder));
        const compare = (a, b) => (node.sorting === "a" ? 0 : (a.sort ?? 0) - (b.sort ?? 0))
            || a.name.localeCompare(b.name, game.i18n.lang, { numeric: true });
        node.folders.sort(compare); node.scenes.sort(compare);
        node.count = node.scenes.length + node.folders.reduce((sum, folder) => sum + folder.count, 0);
        return node.count > 0;
    };
    tidy(root);
    return { current: current ? { ...current, path: path(folderMap.get(idOf(current.folder))) } : null, root };
}

const t = key => game.i18n.localize(`LAZOPT.Features.cameraBounds.Picker.${key}`);
const element = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
};

/** Сохраняем настоящие checkbox и их обработчики Foundry внутри исходного multi-checkbox. */
export function decorateScenePicker(root, state, refresh) {
    const list = root.querySelector(`multi-checkbox[name="${MODULE_ID}.cameraBounds.scenes"]`);
    if (!list) return;
    list.dataset.lazoptCustomPicker = "scenes";
    list.classList.add("lazopt-scene-picker");
    const labels = new Map([...list.querySelectorAll('label')].flatMap(label => {
        const input = label.querySelector('input[type="checkbox"]');
        return input ? [[input.value, label]] : [];
    }));
    const controller = new AbortController();
    let entries = [], groups = [];
    const build = () => {
        entries = []; groups = [];
        const scenes = (game.scenes?.contents ?? []).filter(scene => labels.has(scene.id)).map(scene => ({
            id: scene.id, name: scene.name, folder: scene.folder, thumb: scene.thumb, sort: scene.sort
        }));
        const tree = scenePickerTree(scenes, game.folders?.contents ?? [], globalThis.canvas?.scene?.id ?? game.scenes?.viewed?.id);
        const row = (scene, pinned = false) => {
            const label = labels.get(scene.id), input = label.querySelector('input[type="checkbox"]');
            label.replaceChildren(input);
            label.className = `checkbox lazopt-scene-row${pinned ? " lazopt-scene-current-row" : ""}`;
            label.hidden = false;
            const image = element("span", "lazopt-scene-thumb");
            if (scene.thumb) {
                const img = document.createElement("img");
                img.src = scene.thumb; img.alt = ""; img.loading = "lazy";
                image.append(img);
            } else image.append(element("i", "fa-solid fa-image"));
            const text = element("span", "lazopt-scene-text");
            text.append(element("span", "lazopt-scene-name", scene.name));
            if (pinned) text.append(element("small", "lazopt-scene-path", scene.path || t("Unfiled")));
            label.title = [scene.path, scene.name].filter(Boolean).join(" / ");
            label.append(image, text);
            if (!pinned) entries.push({ label, text: `${scene.path} ${scene.name}`.toLocaleLowerCase() });
            return label;
        };
        const current = element("div", "lazopt-scene-current");
        current.append(element("div", "lazopt-scene-caption", t("Current")));
        current.append(tree.current ? row(tree.current, true) : element("p", "notes", t("NoCurrent")));
        const toolbar = element("div", "lazopt-scene-tools");
        const search = document.createElement("input");
        search.type = "search"; search.placeholder = t("Search"); search.setAttribute("aria-label", t("Search"));
        search.value = state.query; search.autocomplete = "off";
        toolbar.append(search);
        for (const [key, icon, collapse] of [["Expand", "fa-angles-down", false], ["Collapse", "fa-angles-up", true]]) {
            const button = element("button", "lazopt-scene-fold");
            button.type = "button"; button.title = t(key); button.setAttribute("aria-label", t(key));
            button.append(element("i", `fa-solid ${icon}`));
            button.addEventListener("click", () => {
                for (const { details, node } of groups) {
                    if (collapse) state.collapsed.add(node.id); else state.collapsed.delete(node.id);
                    details.open = !collapse;
                }
                filter();
            });
            toolbar.append(button);
        }
        const body = element("div", "lazopt-scene-tree");
        const folder = node => {
            const details = element("details", "lazopt-scene-folder");
            details.open = !state.collapsed.has(node.id);
            const summary = element("summary", "lazopt-scene-folder-heading");
            const icon = element("i", "fa-solid fa-folder");
            if (node.color) icon.style.color = node.color;
            const count = element("span", "lazopt-scene-count");
            summary.append(icon, element("span", "lazopt-scene-folder-name", node.name), count);
            const children = element("div", "lazopt-scene-folder-children");
            groups.push({ details, node, count });
            for (const child of node.folders) children.append(folder(child));
            for (const scene of node.scenes) children.append(row(scene));
            details.append(summary, children);
            details.addEventListener("toggle", () => {
                if (state.query.trim()) return;
                if (details.open) state.collapsed.delete(node.id); else state.collapsed.add(node.id);
            });
            return details;
        };
        for (const node of tree.root.folders) body.append(folder(node));
        if (tree.root.scenes.length) {
            body.append(element("div", "lazopt-scene-caption lazopt-scene-unfiled", t("Unfiled")));
            for (const scene of tree.root.scenes) body.append(row(scene));
        }
        const empty = element("p", "notes lazopt-scene-empty", t("Empty"));
        body.append(empty);
        function filter() {
            const terms = state.query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
            for (const entry of entries) entry.label.hidden = !terms.every(term => entry.text.includes(term));
            for (const { details, node } of groups) {
                details.hidden = ![...details.querySelectorAll(".lazopt-scene-row")].some(label => !label.hidden);
                details.open = terms.length ? !details.hidden : !state.collapsed.has(node.id);
            }
            const caption = body.querySelector(".lazopt-scene-unfiled");
            if (caption) caption.hidden = ![...body.children].some(child => child.matches(".lazopt-scene-row") && !child.hidden);
            empty.hidden = entries.some(entry => !entry.label.hidden);
        }
        search.addEventListener("input", () => { state.query = search.value; filter(); });
        search.addEventListener("change", event => event.stopPropagation());
        search.addEventListener("keydown", event => { if (event.key === "Enter") event.preventDefault(); });
        list.replaceChildren(current, toolbar, body);
        filter(); updateCounts();
    };
    const updateCounts = () => {
        for (const label of labels.values()) label.classList.toggle("lazopt-scene-selected", label.querySelector("input").checked);
        for (const { details, count } of groups) {
            const inputs = [...details.querySelectorAll('input[type="checkbox"]')];
            count.textContent = `${inputs.filter(input => input.checked).length} / ${inputs.length}`;
            count.title = t("Selected");
        }
    };
    list.addEventListener("change", updateCounts, { signal: controller.signal });
    const hooks = [["canvasReady", build]];
    for (const kind of ["Scene", "Folder"]) for (const action of ["create", "update", "delete"]) {
        hooks.push([`${action}${kind}`, document => {
            if (kind === "Scene" || document.type === "Scene") refresh();
        }]);
    }
    const ids = hooks.map(([name, handler]) => [name, Hooks.on(name, handler)]);
    build();
    return () => {
        controller.abort();
        for (const [name, id] of ids) Hooks.off(name, id);
    };
}
