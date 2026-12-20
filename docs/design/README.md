# PopcornSync design, version 1

The complete UI design for version 1 of PopcornSync, in the "Marquee ticket" direction, written to answer [the design brief](../ui-design-brief.md).

Start with the gallery: open [mockups/index.html](mockups/index.html) in Chrome straight from disk. No server is needed.

| File | What it is |
|---|---|
| [mockups/](mockups/index.html) | 52 mockups at 1440 × 900, on five pages, built from the real tokens and components. "Show subtitle zone" draws the area overlays must stay out of. "Actual size" shows frames at 100%. |
| [components.html](components.html) | Component inventory with every state, the colour contrast table (computed on the page), the type scale and the icons. |
| [tokens.css](tokens.css) | Design tokens as CSS custom properties: colour, type, spacing, radii, shadows, z-index layers, motion and timings. |
| [components.css](components.css) | Styles for every component, in plain CSS with flat class names that map onto React components. |
| [flows.md](flows.md) | The four user flows as Mermaid diagrams. |
| [screens.md](screens.md) | Screen inventory with every state and its frame, the layout rules, keyboard shortcuts, timings, simultaneous actions and motion. |
| [microcopy.md](microcopy.md) | Every string, with keys for a string table. |
| [rationale.md](rationale.md) | Why it looks and works this way, and the open questions. |
| [brand/](brand/) | The logo (for black and for burgundy backgrounds) and the tab icon, as SVG. |

## Using it in the app

- Import `tokens.css`, then `components.css`, once at the root.
- The player sets `--pic-top` and `--pic-h` on `.player` from the video's real aspect ratio; overlays, subtitles and the subtitle zone all follow from those two values.
- Timings in `tokens.css` (`--t-*`) are for JavaScript too: read them with `getComputedStyle(document.documentElement).getPropertyValue('--t-note')`, so there is one source.
- `mockups/kit.js` and `mockups/mockups.css` are only for the mockup pages and aren't part of the app.
- A single frame can be opened alone at 100% with `?solo=<frame id>`, for example `mockups/watching.html?solo=D8`, which is handy for screenshots and visual tests.
