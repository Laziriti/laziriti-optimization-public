export function decodePart(part) {
    try { return decodeURIComponent(part); }
    catch { return part; }
}

const pathParts = path => path.split("/").filter(Boolean);
const encodeParts = parts => parts.map(part => encodeURIComponent(part)).join("/");

export function pickerPath(path, source) {
    return (source === "s3" ? encodeParts(pathParts(path)) : path) || "/";
}

/** FilePicker возвращает закодированные пути Data/Public и исходные ключи папок S3. */
export async function scanMediaFolders(location, {
    browse, extensions, signal, onProgress
}) {
    const { source, bucket, path, recursive } = location;
    const base = pathParts(path).map(decodePart);
    const queue = [base];
    const visited = new Set();
    const entries = [];
    const failures = [];
    const options = { extensions: extensions.map(ext => `.${ext}`), ...(bucket ? { bucket } : {}) };
    if (source === "s3" && !bucket) throw new Error("Missing S3 bucket");

    let scanned = 0;
    while (queue.length) {
        signal.throwIfAborted();
        const parts = queue.pop();
        const target = encodeParts(parts);
        if (visited.has(target)) continue;
        visited.add(target);

        let result;
        try {
            result = await browse(source, target, options);
            const returned = pathParts(result.target);
            const actual = source === "s3" ? returned : returned.map(decodePart);
            if (encodeParts(actual) !== target) throw new Error("FilePicker returned a different directory");
        } catch (error) {
            signal.throwIfAborted();
            if (!scanned) throw error;
            failures.push({ path: parts.join("/"), error });
            continue;
        }
        signal.throwIfAborted();
        onProgress(++scanned);

        const paths = [...new Set(result.files)].filter(file => {
            const extension = file.split(/[?#]/, 1)[0].match(/\.([^./]+)$/)?.[1].toLowerCase();
            return extensions.includes(extension);
        });
        const relative = parts.slice(base.length);
        if (paths.length) entries.push({ relative, paths, selected: true });
        if (!recursive) continue;
        for (const dir of result.dirs) {
            const child = pathParts(dir);
            const childParts = source === "s3" ? child : child.map(decodePart);
            if (childParts.length === parts.length + 1 && parts.every((part, i) => childParts[i] === part)) {
                queue.push(childParts);
            }
        }
    }

    entries.sort((a, b) => a.relative.join("/").localeCompare(b.relative.join("/"), game.i18n.lang));
    return { entries, base, failures, source, bucket };
}

