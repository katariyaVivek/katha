# Katha

**An e-book reader for everyone.** It reads any EPUB correctly, works fully for blind and low-vision readers, and
keeps track of a story for you: tap any name to see who that character is so far, see who is speaking each line, and
watch a map of the characters grow as you read. Nothing from pages you have not reached is ever shown.

Katha is an experiment: it is built by autonomous coding agents, working from [`PRODUCT.md`](PRODUCT.md) and
[`ROADMAP.md`](ROADMAP.md), and measured by outside test suites ([`docs/TEST_SUITES.md`](docs/TEST_SUITES.md)). A
change reaches `main` only when CI passes and no score goes down.

## Live app (GitHub Pages)

Katha is published automatically from `main` to GitHub Pages at:

- **https://katariyavivek.github.io/katha/**

On every push to `main` (and on manual `workflow_dispatch`), [`.github/workflows/pages.yml`](.github/workflows/pages.yml)
waits for the commit's **CI passed** check to succeed, builds the app with Vite `base: '/katha/'` (`npm run build:pages`),
and deploys `dist/` to the `github-pages` environment.

## Develop

```sh
npm ci
npm run dev
npm run build:pages   # builds for https://katariyavivek.github.io/katha/ (base: /katha/)
npm run check
npm run e2e
npm run samples:fetch # downloads five public-domain Project Gutenberg EPUBs into .samples/
```

## Sample library

`npm run samples:fetch` downloads five public-domain Project Gutenberg EPUB 3 novels listed in `scripts/samples.json` into `.samples/` (git-ignored, never committed) for local testing and demos:

- *Frankenstein; Or, The Modern Prometheus* by Mary Wollstonecraft Shelley (Project Gutenberg #84)
- *Moby-Dick; or, The Whale* by Herman Melville (Project Gutenberg #2701)
- *Dracula* by Bram Stoker (Project Gutenberg #345)
- *The Strange Case of Dr. Jekyll and Mr. Hyde* by Robert Louis Stevenson (Project Gutenberg #43)
- *The Time Machine* by H. G. Wells (Project Gutenberg #35)

Pass `-- --force` to re-download existing files.

## Credits

- The W3C EPUB 3 reading-system tests (github.com/w3c/epub-tests) and the DAISY Consortium's accessibility test books
  measure how well Katha reads books.
- The Project Dialogism Novel Corpus (Vishnubhotla, Hammond and Hirst, LREC 2022; CC BY 4.0) and LitBank (Bamman et
  al.; CC BY 4.0) measure how well it tells who is who and who is speaking.
- Interface typography uses self-hosted subsets of [Instrument Serif](https://github.com/Instrument/instrument-serif)
  by Instrument ([SIL Open Font License 1.1](LICENSES/INSTRUMENT-SERIF-OFL.txt)), and
  [Geist](https://github.com/vercel/geist-font) and Geist Mono by Vercel
  ([SIL Open Font License 1.1](LICENSES/GEIST-FONTS-OFL.txt)).

## License

MIT
