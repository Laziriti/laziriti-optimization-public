const MIB = 1024 ** 2;

function decodePath(path) {
    return path.split("/").map(segment => {
        // Закодированные разделители оставляем внутри сегмента.
        if (/%2f|%5c/i.test(segment)) return segment;
        try { return decodeURIComponent(segment); }
        catch { return segment; }
    }).join("/");
}

export function assetReference(path, base) {
    if (typeof path !== "string") return null;
    const value = path.trim();
    if (!value || value.startsWith("#")) return null;
    let url;
    try { url = new URL(value, base); }
    catch { return null; }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    const external = url.origin !== base.origin;
    const root = new URL(".", base).pathname;
    const pathname = decodePath(!external && url.pathname.startsWith(root)
        ? url.pathname.slice(root.length) : url.pathname).replace(/^\/+|\/+$/g, "");
    const extension = pathname.split("/").at(-1).match(/\.([^.]+)$/)?.[1]?.toLowerCase();
    // Выражения для случайных токенов указывают на набор файлов.
    const wildcard = /\*|\{[^{}]*,[^{}]*\}/.test(pathname);
    url.hash = "";
    return { url: url.href, pathname, extension, external, wildcard };
}

function within(path, folder) {
    return path === folder || path.startsWith(`${folder}/`);
}

export function pathPolicy(settings, base) {
    const local = value => {
        const reference = assetReference(value, base);
        return reference && !reference.external && !reference.wildcard ? reference.pathname : "";
    };
    const list = (value = "", normalize) => value.split(",").map(part => normalize(part.trim())).filter(Boolean);
    const folder = settings.checkModulePath ? local(settings.modulePath) : "";
    const contains = list(settings.excludePathsContains, decodePath);
    const starts = list(settings.excludePathsStarts, local);
    return {
        invalidFolder: settings.checkModulePath && !folder,
        outside: path => Boolean(folder && !within(path, folder) &&
            !contains.some(fragment => path.includes(fragment)) &&
            !starts.some(prefix => within(path, prefix)))
    };
}

function contentSize(length) {
    return length && /^\d+$/.test(length) ? Number(length) / MIB : undefined;
}

async function metadata(url, method, signal) {
    const request = new AbortController();
    const timed = AbortSignal.timeout(5000);
    try {
        const response = await fetch(url, {
            method,
            headers: method === "GET" ? { Range: "bytes=0-0" } : undefined,
            signal: AbortSignal.any([signal, timed, request.signal])
        });
        if (response.status === 404 || response.status === 410) return { missing: true };
        const range = response.headers.get("content-range");
        // Для пустого файла диапазон 0–0 не существует, но сервер может вернуть его полный размер.
        if (method === "GET" && response.status === 416 && range === "bytes */0") return { size: 0 };
        if (!response.ok) return { status: response.status, unavailable: true };
        if (response.headers.get("content-type")?.toLowerCase().startsWith("text/html")) {
            return { unavailable: true, reason: "HTML" };
        }
        const length = response.status === 206 ? /^bytes\s+\d+-\d+\/(\d+)$/i.exec(range)?.[1]
            : response.headers.get("content-length");
        return { size: contentSize(length) };
    } catch {
        signal.throwIfAborted();
        return { unavailable: true, reason: timed.aborted ? "Timeout" : "Network" };
    } finally {
        // Останавливаем загрузку сразу после заголовков, даже если сервер проигнорировал Range.
        request.abort();
    }
}

function dimensions(reference, signal) {
    const video = Object.hasOwn(CONST.VIDEO_FILE_EXTENSIONS, reference.extension);
    const media = video ? document.createElement("video") : new Image();
    const timed = AbortSignal.any([signal, AbortSignal.timeout(8000)]);

    return new Promise(resolve => {
        const finish = result => {
            timed.removeEventListener("abort", failed);
            media.onload = media.onloadedmetadata = media.onerror = null;
            media.removeAttribute("src");
            if (video) media.load();
            resolve(result);
        };
        const failed = () => finish(null);
        if (timed.aborted) return failed();
        timed.addEventListener("abort", failed, { once: true });
        media.onerror = failed;
        if (video) {
            media.preload = "metadata";
            media.onloadedmetadata = () => finish([media.videoWidth, media.videoHeight]);
        } else media.onload = () => finish([media.naturalWidth, media.naturalHeight]);
        media.src = reference.url;
    });
}

export async function probeAsset(reference, { needsHead, needsSize, needsDimensions }, signal) {
    signal.throwIfAborted();
    let result = needsHead ? await metadata(reference.url, "HEAD", signal) : {};
    const headSucceeded = needsHead && !result.missing && !result.unavailable;
    if (!reference.external && ([405, 501].includes(result.status) ||
        (needsSize && headSucceeded && result.size === undefined))) {
        const fallback = await metadata(reference.url, "GET", signal);
        // Успешный HEAD подтверждает наличие файла, даже если второй запрос не дал его размер.
        result = headSucceeded && fallback.unavailable ? { ...fallback, unavailable: false } : fallback;
    }
    signal.throwIfAborted();
    if (needsDimensions && !result.missing) {
        result.dimensions = await dimensions(reference, signal);
        signal.throwIfAborted();
    }
    return result;
}
