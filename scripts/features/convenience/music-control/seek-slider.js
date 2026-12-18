import { playbackPosition, seekable } from "./seek.js";

export function musicTime(value) {
    const seconds = Math.max(0, Math.floor(value || 0));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Ползунок только в блоке «Сейчас играет»; обновление времени не мешает перетаскиванию. */
export function updateSeekSliders(root, { find, label, seek, error }) {
    for (const row of root.querySelectorAll(".sound[data-playlist-id][data-sound-id]")) {
        const document = find(row.dataset.playlistId, row.dataset.soundId);
        let control = row.querySelector(".lazopt-music-seek");
        if (!row.closest(".currently-playing") || !seekable(document)) { control?.remove(); continue; }
        if (!control) {
            control = window.document.createElement("label");
            control.className = "lazopt-music-seek";
            const slider = window.document.createElement("input");
            slider.type = "range";
            slider.min = "0";
            slider.step = ".1";
            slider.setAttribute("aria-label", label);
            const time = window.document.createElement("span");
            time.className = "lazopt-music-seek-time";
            control.append(slider, time);
            slider.addEventListener("pointerdown", () => { control.dataset.editing = "true"; });
            slider.addEventListener("input", () => {
                time.textContent = `${musicTime(Number(slider.value))} / ${musicTime(Number(slider.max))}`;
                slider.setAttribute("aria-valuetext", time.textContent);
            });
            const cancel = () => { delete control.dataset.editing; };
            slider.addEventListener("pointercancel", cancel);
            slider.addEventListener("blur", cancel);
            slider.addEventListener("pointerup", cancel);
            slider.addEventListener("change", () => {
                cancel();
                void Promise.resolve().then(() => seek(find(row.dataset.playlistId, row.dataset.soundId), Number(slider.value))).catch(error);
            });
            // Строки каталога могут быть draggable; ползунок не должен начинать перенос трека.
            control.addEventListener("dragstart", event => event.preventDefault());
            row.append(control);
        }
        if (control.dataset.editing) continue;
        const slider = control.querySelector("input");
        slider.max = String(document.sound.duration);
        slider.value = String(Math.min(document.sound.duration, Math.max(0, playbackPosition(document.sound) ?? 0)));
        const time = `${musicTime(Number(slider.value))} / ${musicTime(document.sound.duration)}`;
        control.querySelector("span").textContent = time;
        slider.setAttribute("aria-valuetext", time);
    }
}
