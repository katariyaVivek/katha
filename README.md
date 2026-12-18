# Katha

**An e-book reader for everyone.** It reads any EPUB correctly, works fully for blind and low-vision readers, and
keeps track of a story for you: tap any name to see who that character is so far, see who is speaking each line, and
watch a map of the characters grow as you read. Nothing from pages you have not reached is ever shown.

Katha is an experiment: it is built by autonomous coding agents, working from [`PRODUCT.md`](PRODUCT.md) and
[`ROADMAP.md`](ROADMAP.md), and measured by outside test suites ([`docs/TEST_SUITES.md`](docs/TEST_SUITES.md)). A
change reaches `main` only when CI passes and no score goes down.

## Develop

```sh
npm ci
npm run dev
npm run check
npm run e2e
```

## Credits

- The W3C EPUB 3 reading-system tests (github.com/w3c/epub-tests) and the DAISY Consortium's accessibility test books
  measure how well Katha reads books.
- The Project Dialogism Novel Corpus (Vishnubhotla, Hammond and Hirst, LREC 2022; CC BY 4.0) and LitBank (Bamman et
  al.; CC BY 4.0) measure how well it tells who is who and who is speaking.

## License

MIT
