import { decodePart } from "../../../utils/file-picker-scan.js";

export function prettyCardName(raw, locale) {
    const name = raw.replace(/^\d+\s*[-_.)]+\s*/, "").replace(/[_\s]+/g, " ").trim();
    return name ? name.charAt(0).toLocaleUpperCase(locale) + name.slice(1) : raw;
}

function fileName(path) {
    return decodePart(path.split(/[?#]/, 1)[0].split("/").at(-1));
}

export function cardName(path, pretty, locale) {
    const file = fileName(path);
    const name = file.replace(/\.[^.]+$/, "").trim() || file;
    return pretty ? prettyCardName(name, locale) : name;
}

function imageKey(path, baseURI) {
    try {
        const url = new URL(path, baseURI);
        return url.origin + url.pathname.split("/").map(part => encodeURIComponent(decodePart(part))).join("/");
    } catch {
        return path;
    }
}

export function deckImages(entries, back, baseURI, locale) {
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
    const backKey = back ? imageKey(back, baseURI) : null;
    const images = new Map();
    for (const { relative, paths } of entries) {
        for (const path of paths) {
            const key = imageKey(path, baseURI);
            if (key !== backKey && !images.has(key)) {
                images.set(key, { path, label: [...relative, fileName(path)].join("/") });
            }
        }
    }
    return Array.from(images.values()).sort((a, b) => collator.compare(a.label, b.label)).map(image => image.path);
}

export function deckData(options, { locale, density, backName, random = Math.random }) {
    const { name, folderId, backImage, images, prettyNames, shuffle } = options;
    const order = [...images];
    // Задаём порядок перед записью, чтобы перемешивание не требовало второй операции с документами.
    if (shuffle) {
        for (let i = order.length - 1; i > 0; i--) {
            const j = Math.floor(random() * (i + 1));
            [order[i], order[j]] = [order[j], order[i]];
        }
    }
    const cards = order.map((img, index) => {
        const name = cardName(img, prettyNames, locale);
        return {
            name, type: "base", sort: (index + 1) * density, face: 0,
            faces: [{ name, img }], back: { name: backName, img: backImage }
        };
    });
    return { name, folder: folderId || null, img: backImage, type: "deck", cards };
}
