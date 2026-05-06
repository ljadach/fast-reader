# Third-party assets bundled with fast-reader

This project's own code is MIT-licensed (see `LICENSE`). It bundles the following
third-party files unmodified, under their original licenses.

## epub.js

- **File:** `lib/epub.min.js`
- **Project:** [epub.js](https://github.com/futurepress/epub.js)
- **Version:** v0.3.93
- **License:** BSD 2-Clause "Simplified" License
- **Copyright:** (c) Future Press

Used to parse `.epub` ebook files in the browser, walk the spine, and extract
chapter text.

## JSZip

- **File:** `lib/jszip.min.js`
- **Project:** [JSZip](https://stuk.github.io/jszip/)
- **Version:** v3.10.1
- **License:** MIT or GPL-3.0 (dual; we use under MIT)
- **Copyright:** (c) 2009-2016 Stuart Knightley

A required transitive dependency of epub.js (EPUB files are zipped HTML).

## OpenDyslexic font

- **Files:** `fonts/OpenDyslexic-Regular.woff2`, `fonts/OpenDyslexic-Bold.woff2`
- **Project:** [OpenDyslexic](https://opendyslexic.org/) ([repo](https://github.com/antijingoist/opendyslexic))
- **License:** SIL Open Font License 1.1 - full text in `fonts/OFL.txt`
- **Copyright:** Abelardo Gonzalez

The default reading font, designed to mitigate common reading errors caused
by dyslexia.

## Research / algorithm references

The ORP (Optimal Recognition Point) lookup table and word/sentence pause
multipliers come from US Patent Application **US 20140016867 A1**
("Serial text display for optimal recognition apparatus and method") by
Spritz Technology LLC, which itself extends:

> Marc Brysbaert, Tatjana Nazir.
> "Visual constraints in written word recognition: evidence from the
> optimal viewing-position effect."
> *Journal of Research in Reading*, 28(3), 216-228 (2005).

Algorithms reimplemented from public patent disclosure; no Spritz code is
included in this project.
