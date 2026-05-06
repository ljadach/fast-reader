# fast-reader

A small, self-contained RSVP/Spritz-style speed reader. One HTML file, no build
step, no server, no tracking. Open it in a browser, paste text or load a file,
hold Space, read.

> Inspired by an Instagram reel from
> [@saskiamjohnson](https://www.instagram.com/saskiamjohnson/) ("Can you read at
> 900 words per minute?"). The visual style and the idea to wire this up came
> from her post; the placement formulas are reimplemented from public research
> (see "ORP positioning" below).

## Run locally

Clone or download this repo, then open `index.html` in any modern browser
(Chrome, Firefox, Edge). No installation, no dependencies to fetch.

```
git clone https://github.com/<you>/fast-reader.git
xdg-open fast-reader/index.html        # Linux
open    fast-reader/index.html         # macOS
start   fast-reader\index.html         # Windows
```

You can also host it as a static site - GitHub Pages, Netlify, etc. - and use
it from anywhere.

## Controls

| Key                              | Action                                        |
|----------------------------------|-----------------------------------------------|
| Hold `Space`                     | Read (release to pause)                       |
| `←` / `→`                        | Jump back / forward 5 words                   |
| `↑` / `↓`                        | WPM ±25                                       |
| Click on `WPM` number            | Type a custom WPM value (Enter / Esc)         |
| `+` / `-` / `0`                  | Bigger / smaller / reset font size            |
| `F`                              | Cycle font: OpenDyslexic → Georgia → mono     |
| `R`                              | Restart from word 0                           |
| `C`                              | Toggle chapter sidebar (EPUB only)            |
| `Esc`                            | Close any panel                               |

Buttons in the bottom bar load `.txt` / `.md` / `.epub` files, paste raw text,
or fetch a URL.

## Kindle books

Modern Kindle files (`.azw3`, `.kfx`) ship with DRM. Convert first:

1. Install [Calibre](https://calibre-ebook.com/) and the [DeDRM plugin](https://github.com/noDRM/DeDRM_tools).
2. Import the book in Calibre, then "Convert books" → output **EPUB**.
3. Load the resulting `.epub` here.

## State

Position, font and WPM are saved per file in `localStorage`. Closing the tab and reopening resumes the last file at the last word.

## Stack

- Vanilla HTML/CSS/JS, no framework, no bundler.
- [epub.js](https://github.com/futurepress/epub.js) (vendored under `lib/`) for EPUB parsing.
- [OpenDyslexic](https://opendyslexic.org/) (SIL-OFL, vendored under `fonts/`) as default font.

## ORP positioning (the red letter)

The red Optimal Recognition Point letter is placed using **Spritz Technology TABLE I** from US patent application US 20140016867 A1 ("Serial text display for optimal recognition apparatus and method"). That table itself extends the older Brysbaert & Nazir paper "Visual constraints in written word recognition: evidence from the optimal viewing-position effect" (which only covered 3, 5, 7, 9-letter words) by interpolating to keep the position ratio `(orp - 1) / L` between 0.20 and 0.33, then empirically validated with 20 test readers.

```
length 1     → ORP at character 1   (0-indexed: 0)
length 2     → ORP at character 2   (0-indexed: 1)
length 3-5   → ORP at character 2   (0-indexed: 1)
length 6-9   → ORP at character 3   (0-indexed: 2)
length 10-13 → ORP at character 4   (0-indexed: 3)
length 14+   → ORP at character 5   (0-indexed: 4)
```

The anchor's horizontal screen position (the fixed point your eye locks to) is `42%` of viewport width, matching the position used in the Instagram reels reference (~41.8% measured by pixel analysis).

## Word timing

Per-word display time and pauses follow the Spritz patent (US 20140016867 A1).
Both are expressed as multipliers of the base period `60000 / WPM` ms, so they
scale automatically when you change WPM with `↑/↓`.

**Word display multiplier** (alpha-character count, punctuation excluded):

| Length    | × base |
|-----------|--------|
| < 8       | 1.0    |
| 8-13      | 1.3    |
| > 13      | 1.6    |

**Inter-sentence pause** (length of the sentence just ended, counted in words):

| Sentence words | × base |
|----------------|--------|
| ≤ 7            | 1.0    |
| 8-22           | 2.2    |
| ≥ 23           | 3.3    |

The patent does not define a separate comma/semicolon pause. Following common
practice in pasky/speedread and tspreed (well-known Spritz-alikes), `,;:` get
a modest `0.5x` soft-break multiplier so prose breathes naturally. Paragraph
breaks (blank line in source) add at least `2.5x` after the last word.

Worked example at WPM = 350 (base = 171 ms):

| Token         | dur×       | pause× | total ms |
|---------------|------------|--------|----------|
| `Hello`       | 1.0        | 0      | 171      |
| `Hello,`      | 1.0        | 0.5    | 257      |
| `world.` (end of 5-word sentence) | 1.0 | 1.0 | 343 |
| `sentence.` (end of 12-word sentence) | 1.3 | 2.2 | 599 |
| `antidisestablishmentarianism` | 1.6 | 0 | 274 |

## Tick guides

Two short horizontal tick marks sit directly above and below the red ORP letter (centered on the anchor X). This follows the documented Spritz UI from the patent (FIG. 2 / FIG. 5) and helps the eye lock onto the focal point between word changes. The vertical lines in the Instagram reels reference are not part of the Spritz design - column-by-column pixel analysis confirms they're Instagram's video-frame artifacts, not deliberate guides.
