// Встроенные стили автономного файла.
export const SHEET_CSS = `
:root {
    color-scheme: dark;
    --canvas: light-dark(#e9e9e0, #101412);
    --paper: light-dark(#fbf8f1, #181f1b);
    --surface: light-dark(#fffdf8, #202923);
    --ink: light-dark(#242c29, #f0f2e9);
    --muted: light-dark(#555f57, #b7c3b8);
    --line: light-dark(#d9d9cc, #414e46);
    --accent: light-dark(#255f53, #a2d6c1);
    --soft: light-dark(#edf0e8, #2b3b32);
    --focus: light-dark(#a06b21, #e8bb71);
    font: 16px/1.55 system-ui, sans-serif;
}
:root[data-theme="light"] { color-scheme: light; }
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: var(--canvas); color: var(--ink); overflow-wrap: anywhere; }
img { max-width: 100%; height: auto; vertical-align: middle; }
a { color: var(--accent); text-underline-offset: .16em; }
:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; }
h1, h2, h3 { font-family: Georgia, serif; line-height: 1.15; }
h2, h3, h4, h5, p { margin: 0; }
.lazopt-sheet {
    max-width: 68rem;
    margin: clamp(0px, 3vw, 2rem) auto;
    background: var(--paper);
    border: 1px solid var(--line);
    box-shadow: 0 20px 60px #0003;
}
.lazopt-hero {
    background: linear-gradient(125deg, #19372f 18%, #264c3e 70%, #325748);
    color: #fff8e7;
    padding: clamp(1rem, 4vw, 2.7rem);
}
.lazopt-intro { display: flex; align-items: center; gap: clamp(.8rem, 3vw, 1.6rem); }
.lazopt-portrait {
    width: clamp(4rem, 14vw, 7rem);
    aspect-ratio: 1;
    flex: 0 0 auto;
    position: relative;
    display: grid;
    place-items: center;
    overflow: hidden;
    border: 1px solid #d5ba7a;
    border-radius: .65rem;
    background: #38594b;
    color: #f0db9e;
    font: 700 clamp(1.4rem, 5vw, 2.3rem)/1 Georgia, serif;
}
.lazopt-portrait img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.lazopt-identity { font-size: .84rem; color: #f0db9e; }
.lazopt-identity:empty { display: none; }
.lazopt-hero h1 { font-size: clamp(1.75rem, 5.5vw, 3.4rem); margin: .15rem 0 .3rem; font-weight: 600; }
.lazopt-date { font-size: .8rem; color: #e0eadf; }
.lazopt-facts { margin: 0; }
.lazopt-facts > div { display: flex; gap: .8rem; justify-content: space-between; align-items: baseline; }
.lazopt-facts dt { color: var(--muted); }
.lazopt-facts dd { margin: 0; text-align: end; font-weight: 600; font-variant-numeric: tabular-nums; }
.lazopt-facts:not(.lazopt-tokens, .lazopt-stats) > div + div {
    border-top: 1px solid var(--line);
    margin-top: .33rem;
    padding-top: .33rem;
}
.lazopt-stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(7rem, 100%), 1fr));
    gap: .55rem;
    margin-top: 1.4rem;
}
.lazopt-stats > div, .lazopt-tokens > div { display: grid; gap: .12rem; align-content: start; }
.lazopt-stats > div { padding: .42rem .65rem; border: 1px solid #ffffff45; border-radius: .45rem; }
.lazopt-stats dt { color: #e0eadf; font-size: .8rem; }
.lazopt-stats dd { font-size: 1.18rem; }
.lazopt-stats dd, .lazopt-tokens dd { text-align: start; }
.lazopt-tokens { display: flex; flex-wrap: wrap; gap: .45rem; }
.lazopt-tokens > div { padding: .35rem .65rem; border-radius: .45rem; background: var(--soft); }
.lazopt-tokens dt { font-size: .8rem; }
.lazopt-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0 1rem;
    padding: 0 clamp(.8rem, 4vw, 2.7rem);
    background: var(--surface);
    border-bottom: 1px solid var(--line);
}
.lazopt-tabs { display: flex; flex-wrap: wrap; gap: .2rem .6rem; padding-top: .4rem; }
.lazopt-tabs a { padding: .56rem .55rem .45rem; color: var(--muted); text-decoration: none; border-bottom: .18rem solid transparent; }
.lazopt-tabs a:hover { color: var(--accent); }
.lazopt-tabs a[aria-selected="true"] { border-color: var(--accent); color: var(--accent); font-weight: 700; }
.lazopt-theme { display: inline-flex; align-items: center; gap: .45rem; margin: .4rem 0; color: var(--muted); font-size: .84rem; }
.lazopt-theme[hidden] { display: none; }
.lazopt-theme select { font: inherit; color: var(--ink); background: var(--paper); border: 1px solid var(--line); border-radius: .35rem; padding: .25rem .45rem; }
.lazopt-section { padding: clamp(1rem, 4vw, 2.7rem); }
.lazopt-section[hidden] { display: none; }
.lazopt-section > h2 { font-size: clamp(1.5rem, 4vw, 2rem); }
.lazopt-section > * + *, .lazopt-stack > * + * { margin-top: .85rem; }
.lazopt-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: .85rem; }
.lazopt-block { border: 1px solid var(--line); border-radius: .6rem; padding: .85rem; background: var(--surface); min-width: 0; }
.lazopt-block > h3 { margin-bottom: .6rem; font-size: 1.13rem; color: var(--accent); }
.lazopt-table, .lazopt-prose { overflow-x: auto; }
table { border-collapse: collapse; font-variant-numeric: tabular-nums; width: 100%; }
td, th { padding: .35em .45em; text-align: start; border-bottom: 1px solid var(--line); }
thead th { color: var(--muted); font-size: .79rem; }
tbody th { font-weight: 600; }
.lazopt-table tbody tr:last-child > * { border-bottom: 0; }
.lazopt-entry { border: 1px solid var(--line); background: var(--surface); border-radius: .5rem; scroll-margin: .75rem; }
.lazopt-entry:target { border-color: var(--accent); }
.lazopt-entry + .lazopt-entry { margin-top: .36rem; }
.lazopt-entry > summary, .lazopt-entry-label { padding: .48rem .7rem; }
.lazopt-entry > summary { cursor: pointer; }
.lazopt-entry > summary:hover { background: var(--soft); }
.lazopt-entry > summary::marker { color: var(--accent); }
.lazopt-entry > :first-child > span { font-weight: 650; }
.lazopt-entry small { color: var(--muted); margin-inline-start: .35rem; }
.lazopt-icon { width: 1.55rem; height: 1.55rem; object-fit: cover; border-radius: .24rem; margin-inline: .2rem .35rem; background: var(--soft); }
.lazopt-entry-body { padding: .65rem .8rem .8rem; border-top: 1px solid var(--line); }
.lazopt-entry-body > * + *, .lazopt-prose > * + * { margin-top: .6rem; }
.lazopt-prose { white-space: pre-line; }
.lazopt-prose pre { overflow: auto; white-space: pre; }
.lazopt-prose blockquote { border-inline-start: 3px solid var(--line); margin-inline: 0; padding-inline-start: .8rem; }
.lazopt-prose figure { margin-inline: 0; }
.lazopt-contents, .lazopt-activities { border-inline-start: 2px solid var(--line); padding-inline-start: .7rem; }
.lazopt-contents h4, .lazopt-activities h4 { margin-bottom: .35rem; color: var(--muted); font-size: .88rem; }
.lazopt-activities ul { list-style: none; margin: 0; padding: 0; }
.lazopt-activities li + li { margin-top: .5rem; padding-top: .5rem; border-top: 1px solid var(--line); }
.lazopt-activities h5 { margin-bottom: .2rem; font-size: .95rem; }
.lazopt-activities .lazopt-prose { margin-top: .3rem; }
.lazopt-empty { color: var(--muted); }
@media (max-width: 38rem) {
    .lazopt-columns { grid-template-columns: minmax(0, 1fr); }
}
@media print {
    :root { color-scheme: light; }
    body, .lazopt-sheet, .lazopt-hero { background: white; color: black; }
    .lazopt-identity, .lazopt-date, .lazopt-stats dt { color: black; }
    .lazopt-stats > div { border-color: var(--line); }
    .lazopt-sheet { border: 0; box-shadow: none; margin: 0; }
    .lazopt-toolbar { display: none; }
    .lazopt-section[hidden] { display: block; }
    details::details-content { content-visibility: visible; }
    .lazopt-block h3, .lazopt-section h2, summary { break-after: avoid; }
}
`;
