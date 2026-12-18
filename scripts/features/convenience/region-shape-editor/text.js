import { escapeHTML } from "../../../utils/html.js";

export const TOOL = "lazopt-region-shape-editor";
export const key = name => `LAZOPT.Features.regionShapeEditor.${name}`;
export const t = (name, data) => data ? game.i18n.format(key(name), data) : game.i18n.localize(key(name));
export const label = (name, data) => escapeHTML(t(name, data));
export const regionError = (name, data) => new Error(t(name, data));
