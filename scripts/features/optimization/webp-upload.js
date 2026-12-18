import { Feature } from "../../core/feature.js";
import { log } from "../../core/logger.js";

const I18N = "LAZOPT.Features.webpUpload";

/** Форматы, которые умеем конвертировать: id → MIME и расширения. */
const FORMATS = {
    png: { mime: "image/png", ext: ["png"] },
    jpeg: { mime: "image/jpeg", ext: ["jpg", "jpeg"] },
    bmp: { mime: "image/bmp", ext: ["bmp"] }
};

/**
 * WebP Upload — конвертация загружаемых картинок в WebP на лету.
 *
 * Все загрузки из интерфейса (файловый браузер, перетаскивание, вставка в редактор)
 * идут через FilePicker.upload — оборачиваем её на время работы фичи и подменяем
 * файл до отправки на сервер. Кодирует сам браузер (canvas), ffmpeg не нужен.
 *
 * Оригинал загружается как есть, если: формат не выбран в настройках, файл мал,
 * PNG анимированный (APNG), браузер не умеет кодировать WebP или результат не меньше.
 * Уже лежащие в Data файлы не затрагиваются.
 */
export class WebpUpload extends Feature {
    static id = "webpUpload";
    static section = "assets";
    static icon = "fa-solid fa-file-image";
    static gmOnly = true;

    static defineSettings() {
        const { NumberField, SetField, StringField } = foundry.data.fields;

        const choices = Object.fromEntries(Object.keys(FORMATS).map(id => [id, `${I18N}.Types.${id}`]));
        const number = (initial, min, max, step) => ({
            type: new NumberField({
                required: true, nullable: false, integer: true, min, max, step, initial
            }),
            default: initial
        });

        return {
            types: {
                type: new SetField(new StringField({ choices })),
                default: ["png", "jpeg"]
            },
            quality: number(90, 1, 100, 1),
            minSizeKb: number(100, 0, 10000, 10),
            maxDimension: number(0, 0, 16384, 256)
        };
    }

    onEnable() {
        const picker = CONFIG.ux.FilePicker;
        const original = picker.upload;
        const feature = this;

        const wrapped = async function(source, path, file, body, options) {
            if (!feature.active) return original.call(this, source, path, file, body, options);

            const converted = await feature.#convert(file);
            const response = await original.call(this, source, path, converted ?? file, body, options);

            if (converted && response?.path) feature.#notify(file, converted);
            return response;
        };

        const own = Object.hasOwn(picker, "upload");
        picker.upload = wrapped;
        this.onCleanup(() => {
            // Если поверх нас кто-то подменил метод — не трогаем, обёртка станет прозрачной.
            if (picker.upload !== wrapped) return;
            if (own) picker.upload = original;
            else delete picker.upload;
        });
    }

    /** @returns {Promise<File|null>} WebP-версия файла или null, если грузить оригинал. */
    async #convert(file) {
        try {
            if (!(file instanceof File)) return null;

            const config = this.config;
            const format = this.#format(file, config.types);
            if (!format) return null;
            if (file.size < config.minSizeKb * 1024) return null;
            if ((format === "png") && await isAnimatedPng(file)) return null;

            const blob = await encodeWebp(file, config);
            if (!blob || (blob.type !== "image/webp") || (blob.size >= file.size)) return null;

            const name = file.name.replace(/\.[^./\\]+$/, "") + ".webp";
            return new File([blob], name, { type: "image/webp", lastModified: file.lastModified });
        }
        catch (error) {
            log.warn(`"${this.id}": conversion failed, uploading original`, error);
            return null;
        }
    }

    #format(file, types) {
        const ext = file.name.split(".").pop().toLowerCase();
        for (const [id, format] of Object.entries(FORMATS)) {
            if (!types.has(id)) continue;
            if ((file.type === format.mime) || format.ext.includes(ext)) return id;
        }
        return null;
    }

    #notify(original, converted) {
        const size = bytes => foundry.utils.formatFileSize(bytes, { decimalPlaces: 1 });
        ui.notifications.info(game.i18n.format(`${I18N}.Converted`, {
            name: converted.name,
            from: size(original.size),
            to: size(converted.size)
        }));
    }
}

async function encodeWebp(file, { quality, maxDimension }) {
    const bitmap = await createImageBitmap(file);
    try {
        let { width, height } = bitmap;
        const longest = Math.max(width, height);
        if (maxDimension && (longest > maxDimension)) {
            const scale = maxDimension / longest;
            width = Math.max(1, Math.round(width * scale));
            height = Math.max(1, Math.round(height * scale));
        }

        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext("2d");
        context.imageSmoothingQuality = "high";
        context.drawImage(bitmap, 0, 0, width, height);

        // В Chromium качество 1 — WebP без потерь.
        return await canvas.convertToBlob({ type: "image/webp", quality: quality / 100 });
    }
    finally {
        bitmap.close();
    }
}

/** APNG определяется чанком acTL, который идёт раньше первого IDAT. */
async function isAnimatedPng(file) {
    const view = new DataView(await file.arrayBuffer());
    let offset = 8;

    while (offset + 8 <= view.byteLength) {
        const length = view.getUint32(offset);
        const type = String.fromCharCode(
            view.getUint8(offset + 4), view.getUint8(offset + 5),
            view.getUint8(offset + 6), view.getUint8(offset + 7)
        );
        if (type === "acTL") return true;
        if (type === "IDAT") return false;
        offset += 12 + length;
    }
    return false;
}
