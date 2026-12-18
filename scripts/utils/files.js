/**
 * Создать папку Data по сегментам: FilePicker не создаёт всю цепочку за раз.
 * При ошибке по умолчанию проверяем доступность уже существующей папки.
 * onCreateError позволяет вызывающему коду сохранить собственную обработку ошибок.
 */
export async function ensureDataDirectory(picker, directory, { createOptions, onCreateError } = {}) {
    const parts = String(directory).replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
    let path = "";
    for (const part of parts) {
        path = path ? `${path}/${part}` : part;
        try {
            await picker.createDirectory("data", path, createOptions);
        } catch (error) {
            if (onCreateError) await onCreateError(error, path);
            else await picker.browse("data", path);
        }
    }
}
