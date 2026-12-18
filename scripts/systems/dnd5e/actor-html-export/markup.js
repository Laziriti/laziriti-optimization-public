const TAGS = new Set([
    "p", "div", "span", "section", "strong", "em", "b", "i", "u", "s", "small", "mark", "sub", "sup", "abbr",
    "br", "hr", "blockquote", "pre", "code", "kbd", "ul", "ol", "li", "dl", "dt", "dd",
    "h1", "h2", "h3", "h4", "h5", "h6", "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td",
    "figure", "figcaption", "details", "summary"
]);
const DROP = new Set(["script", "style", "template", "iframe", "object", "embed", "noscript", "textarea"]);
const IMAGE_TYPES = new Set(["png", "jpeg", "gif", "webp", "avif", "apng", "bmp", "x-icon", "vnd.microsoft.icon", "svg+xml"]);
const EXTENSIONS = { jpg: "jpeg", jpeg: "jpeg", svg: "svg+xml", ico: "x-icon" };
const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const REFERENCE = /(@(?:UUID|Embed|Compendium|Actor|Item|JournalEntry(?:Page)?|Scene|Macro|RollTable|Playlist|Cards)|&Reference)\[([^\]\r\n]+)\](?:\{([^}\r\n]*)\})?|\[\[([^\]\r\n]+)\]\](?:\{([^}\r\n]*)\})?/g;

export function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ENTITIES[char]);
}

export function referenceKey(uuid) {
    return uuid?.trim().split("#", 1)[0].replace(/^\.\.Item\./, ".Item.")
        .replace(/^(Compendium\.[^.]+\.[^.]+)\.Item\.([^.]+)$/, "$1.$2");
}

export function parseDescription(content, cache) {
    if (!content) return [];
    if (cache.has(content)) return cache.get(content);
    const template = document.createElement("template");
    template.innerHTML = String(content);
    const nodes = template.content.childNodes;
    cache.set(content, nodes);
    return nodes;
}

function referenceUuid(kind, ref) {
    switch (kind) {
        case "@Item": return `Item.${ref}`;
        case "@UUID": return ref;
        case "@Compendium": return `Compendium.${ref}`;
        case "@Embed": return /(?:^|\s)(?:uuid=)?((?:Compendium\.|Item\.|\.{1,2}Item\.)[^\s]+)/.exec(ref)?.[1];
    }
}

function anchorUuid({ uuid, pack, type, id }) {
    if (uuid) return uuid;
    if (id && pack) return `Compendium.${pack}.${id}`;
    if (type === "Item" && id) return `Item.${id}`;
}

function isVisibleElement(node) {
    return node.nodeType === 1 && node.namespaceURI === "http://www.w3.org/1999/xhtml"
        && !DROP.has(node.localName) && !(node.classList.contains("secret") && !node.classList.contains("revealed"));
}

export function* descriptionReferences(nodes) {
    for (const node of nodes) {
        if (node.nodeType === 3) {
            for (const [, kind, ref] of node.textContent.matchAll(REFERENCE)) {
                const uuid = referenceUuid(kind, ref);
                if (uuid) yield referenceKey(uuid);
            }
        } else if (isVisibleElement(node)) {
            if (node.localName === "a") {
                const uuid = anchorUuid(node.dataset);
                if (uuid) yield referenceKey(uuid);
            }
            yield* descriptionReferences(node.childNodes);
        }
    }
}

/** Очищает описание и преобразует ссылки на доступные карточки. */
export function offlineRichText(nodes, links, image, translate, processLinks) {
    return Array.from(nodes, render).join("");

    function link(uuid, label = "") {
        const key = referenceKey(uuid);
        const target = links.get(key);
        const text = target?.unidentified ? escapeHtml(target.name) : (target !== null && (label || escapeHtml(target?.name)))
            || escapeHtml(translate("LinkedDocument"));
        return target && processLinks ? `<a href="#${target.id}">${text}</a>` : text;
    }

    function renderText(value) {
        let output = "";
        let position = 0;
        for (const match of value.matchAll(REFERENCE)) {
            const [source, kind, ref, title, roll, rollTitle] = match;
            output += escapeHtml(value.slice(position, match.index));
            if (roll) output += escapeHtml(rollTitle || roll.replace(/^\/(?:gmr|br|pr|r|roll)\s+/i, ""));
            else if (kind === "&Reference") output += escapeHtml(title || ref.split(/[ =]/).filter(Boolean).at(-1));
            else output += link(referenceUuid(kind, ref), escapeHtml(title));
            position = match.index + source.length;
        }
        return output + escapeHtml(value.slice(position));
    }

    function render(node) {
        if (node.nodeType === 3) return renderText(node.textContent);
        if (!isVisibleElement(node)) return "";
        const tag = node.localName;
        if (tag === "img") return image(node.getAttribute("src"), node.getAttribute("alt") ?? "");
        const inner = [...node.childNodes].map(render).join("");
        if (tag === "a") {
            const uuid = anchorUuid(node.dataset);
            if (uuid) return link(uuid, inner.trim());
            const href = node.getAttribute("href");
            if (href && /^https?:\/\//i.test(href.trim())) {
                return `<a href="${escapeHtml(href.trim())}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
            }
            return inner;
        }
        if (!TAGS.has(tag)) return inner;
        if (tag === "br" || tag === "hr") return `<${tag}>`;
        const spans = (tag === "td" || tag === "th") ? ["colspan", "rowspan"].map(key => {
            const value = Number(node.getAttribute(key));
            return Number.isInteger(value) && value > 1 && value <= 100 ? ` ${key}="${value}"` : "";
        }).join("") : "";
        return `<${tag}${spans}>${inner}</${tag}>`;
    }
}

/** Загружаем каждый ресурс один раз, а в итоговый HTML передаём только изображения data:. */
export class EmbeddedImages {
    #entries = new Map();

    markup(src, alt = "", cssClass = "") {
        if (!src) return escapeHtml(alt);
        const entry = this.#entry(src);
        return `<img class="${escapeHtml(cssClass)}" alt="${escapeHtml(alt)}" data-lazopt-image="${entry.id}">`;
    }

    preload(sources, signal) {
        const entries = new Set(sources.filter(Boolean).map(src => this.#entry(src)));
        return this.#resolve([...entries], signal);
    }

    #entry(src) {
        const url = this.#url(src);
        const key = url?.href ?? "";
        let entry = this.#entries.get(key);
        if (!entry) {
            entry = { url, id: this.#entries.size };
            this.#entries.set(key, entry);
        }
        return entry;
    }

    async embed(fragment, signal) {
        const entries = [...this.#entries.values()];
        await this.#resolve(entries.filter(entry => entry.data === undefined), signal);
        signal.throwIfAborted();
        for (const img of fragment.querySelectorAll("img[data-lazopt-image]")) {
            const data = entries[Number(img.getAttribute("data-lazopt-image"))].data;
            if (data) img.setAttribute("src", data);
            else img.replaceWith(document.createTextNode(img.alt));
            img.removeAttribute("data-lazopt-image");
        }
        return entries.filter(entry => !entry.data).length;
    }

    async #resolve(entries, signal) {
        let current = 0;
        await Promise.all(Array.from({ length: Math.min(12, entries.length) }, async () => {
            while (current < entries.length) {
                signal.throwIfAborted();
                const entry = entries[current++];
                entry.data = await this.#load(entry.url, signal);
            }
        }));
    }

    #url(src) {
        try {
            const url = new URL(src, document.baseURI);
            if (!["http:", "https:", "data:"].includes(url.protocol) || url.username || url.password) return null;
            return url;
        } catch {
            return null;
        }
    }

    async #load(url, signal) {
        if (!url) return null;
        if (url.protocol === "data:") {
            const type = /^data:image\/([^;,]+);base64,[a-z\d+/]+=*$/i.exec(url.href)?.[1]?.toLowerCase();
            return IMAGE_TYPES.has(type) ? url.href : null;
        }
        try {
            const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
            const response = await fetch(url, { signal: requestSignal, credentials: "same-origin" });
            if (!response.ok) return null;
            const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
            let type = contentType?.startsWith("image/") ? contentType.slice(6) : "";
            if (!contentType || contentType === "application/octet-stream") {
                const ext = url.pathname.toLowerCase().split(".").at(-1);
                type = Object.hasOwn(EXTENSIONS, ext) ? EXTENSIONS[ext] : ext;
            }
            if (!IMAGE_TYPES.has(type)) return null;
            const data = await response.arrayBuffer();
            return readDataUrl(new Blob([data], { type: `image/${type}` }));
        } catch {
            return null;
        }
    }
}

function readDataUrl(blob) {
    return new Promise(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reader.onabort = () => resolve(null);
        reader.readAsDataURL(blob);
    });
}
