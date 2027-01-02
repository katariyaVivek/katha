import * as CFI from './epubcfi.js'

const NS = {
    CONTAINER: 'urn:oasis:names:tc:opendocument:xmlns:container',
    XHTML: 'http://www.w3.org/1999/xhtml',
    OPF: 'http://www.idpf.org/2007/opf',
    EPUB: 'http://www.idpf.org/2007/ops',
    DC: 'http://purl.org/dc/elements/1.1/',
    DCTERMS: 'http://purl.org/dc/terms/',
    ENC: 'http://www.w3.org/2001/04/xmlenc#',
    NCX: 'http://www.daisy.org/z3986/2005/ncx/',
    XLINK: 'http://www.w3.org/1999/xlink',
    SMIL: 'http://www.w3.org/ns/SMIL',
}

const MIME = {
    XML: 'application/xml',
    NCX: 'application/x-dtbncx+xml',
    XHTML: 'application/xhtml+xml',
    HTML: 'text/html',
    CSS: 'text/css',
    SVG: 'image/svg+xml',
    JS: /\/(x-)?(javascript|ecmascript)/,
}

const RASTER_SPINE_MEDIA_TYPES = new Set([
    'image/png',
    'image/jpeg',
    'image/jpg',
    'image/gif',
    'image/webp',
    'image/avif',
    'image/jxl',
])

const SUPPORTED_SPINE_MEDIA_TYPES = new Set([
    MIME.XHTML,
    MIME.HTML,
    MIME.SVG,
    ...RASTER_SPINE_MEDIA_TYPES,
])

const SUPPORTED_RESOURCE_MEDIA_TYPES = new Set([
    MIME.XHTML,
    MIME.HTML,
    MIME.SVG,
    MIME.CSS,
    MIME.NCX,
    'application/smil+xml',
    'application/pls+xml',
    'image/png',
    'image/jpeg',
    'image/jpg',
    'image/gif',
    'image/webp',
    'image/avif',
    'image/jxl',
    'image/bmp',
    'image/x-icon',
    'image/vnd.microsoft.icon',
    'font/woff',
    'font/woff2',
    'font/ttf',
    'font/otf',
    'font/collection',
    'font/sfnt',
    'application/font-woff',
    'application/font-woff2',
    'application/font-sfnt',
    'application/vnd.ms-opentype',
    'application/x-font-ttf',
    'application/x-font-truetype',
    'application/x-font-opentype',
    'application/x-font-woff',
    'application/vnd.ms-fontobject',
    'audio/mpeg',
    'audio/mp3',
    'audio/mp4',
    'audio/ogg',
    'audio/wav',
    'audio/webm',
    'audio/aac',
    'audio/flac',
    'audio/opus',
    'video/mp4',
    'video/webm',
    'video/ogg',
    'text/plain',
    'text/vtt',
])

const normalizeMediaType = mediaType =>
    typeof mediaType === 'string' ? mediaType.split(';')[0].trim().toLowerCase() : ''

const isSupportedSpineMediaType = mediaType =>
    SUPPORTED_SPINE_MEDIA_TYPES.has(normalizeMediaType(mediaType))
const isSupportedResourceMediaType = mediaType => {
    const normalized = normalizeMediaType(mediaType)
    return SUPPORTED_RESOURCE_MEDIA_TYPES.has(normalized) || MIME.JS.test(normalized)
}

// https://www.w3.org/TR/epub-33/#sec-reserved-prefixes
const PREFIX = {
    a11y: 'http://www.idpf.org/epub/vocab/package/a11y/#',
    dcterms: 'http://purl.org/dc/terms/',
    marc: 'http://id.loc.gov/vocabulary/',
    media: 'http://www.idpf.org/epub/vocab/overlays/#',
    onix: 'http://www.editeur.org/ONIX/book/codelists/current.html#',
    rendition: 'http://www.idpf.org/vocab/rendition/#',
    schema: 'http://schema.org/',
    xsd: 'http://www.w3.org/2001/XMLSchema#',
    msv: 'http://www.idpf.org/epub/vocab/structure/magazine/#',
    prism: 'http://www.prismstandard.org/specifications/3.0/PRISM_CV_Spec_3.0.htm#',
}

const RELATORS = {
    art: 'artist',
    aut: 'author',
    clr: 'colorist',
    edt: 'editor',
    ill: 'illustrator',
    nrt: 'narrator',
    trl: 'translator',
    pbl: 'publisher',
}

const ONIX5 = {
    '02': 'isbn',
    '06': 'doi',
    '15': 'isbn',
    '26': 'doi',
    '34': 'issn',
}

// convert to camel case
const camel = x => x.toLowerCase().replace(/[-:](.)/g, (_, g) => g.toUpperCase())

// strip and collapse ASCII whitespace
// https://infra.spec.whatwg.org/#strip-and-collapse-ascii-whitespace
const normalizeWhitespace = str => str ? str
    .replace(/[\t\n\f\r ]+/g, ' ')
    .replace(/^[\t\n\f\r ]+/, '')
    .replace(/[\t\n\f\r ]+$/, '') : ''

const filterAttribute = (attr, value, isList) => isList
    ? el => el.getAttribute(attr)?.split(/\s/)?.includes(value)
    : typeof value === 'function'
        ? el => value(el.getAttribute(attr))
        : el => el.getAttribute(attr) === value

const getAttributes = (...xs) => el =>
    el ? Object.fromEntries(xs.map(x => [camel(x), el.getAttribute(x)])) : null

const getElementText = el => normalizeWhitespace(el?.textContent)

const childGetter = (doc, ns) => {
    // ignore the namespace if it doesn't appear in document at all
    const useNS = doc.lookupNamespaceURI(null) === ns || doc.lookupPrefix(ns)
    const f = useNS
        ? (el, name) => el => el.namespaceURI === ns && el.localName === name
        : (el, name) => el => el.localName === name
    return {
        $: (el, name) => [...el.children].find(f(el, name)),
        $$: (el, name) => [...el.children].filter(f(el, name)),
        $$$: useNS
            ? (el, name) => [...el.getElementsByTagNameNS(ns, name)]
            : (el, name) => [...el.getElementsByTagName(name)],
    }
}

const resolveURL = (url, relativeTo) => {
    try {
        if (relativeTo.includes(':')) return new URL(url, relativeTo)
        // the base needs to be a valid URL, so set a base URL and then remove it
        const root = 'https://invalid.invalid/'
        const obj = new URL(url, root + relativeTo)
        obj.search = ''
        return decodeURI(obj.href.replace(root, ''))
    } catch(e) {
        console.warn(e)
        return url
    }
}

const isExternal = uri => typeof uri === 'string' && /^(?!blob:)(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(uri.trim())

// like `path.relative()` in Node.js
const pathRelative = (from, to) => {
    if (!from) return to
    const as = from.replace(/\/$/, '').split('/')
    const bs = to.replace(/\/$/, '').split('/')
    const i = (as.length > bs.length ? as : bs).findIndex((_, i) => as[i] !== bs[i])
    return i < 0 ? '' : Array(as.length - i).fill('..').concat(bs.slice(i)).join('/')
}

const pathDirname = str => str.slice(0, str.lastIndexOf('/') + 1)

// replace asynchronously and sequentially in a single regex pass
const replaceSeries = async (str, regex, f) => {
    const matches = []
    str.replace(regex, (...args) => {
        const last = args[args.length - 1]
        const offset = typeof last === 'object' && last !== null
            ? args[args.length - 3]
            : args[args.length - 2]
        matches.push({ args, start: offset, end: offset + args[0].length })
        return ''
    })
    if (!matches.length) return str
    let out = ''
    let lastIndex = 0
    for (const { args, start, end } of matches) {
        out += str.slice(lastIndex, start) + String(await f(...args))
        lastIndex = end
    }
    return out + str.slice(lastIndex)
}

const isCssIdentChar = code =>
    (code >= 0x61 && code <= 0x7a)
    || (code >= 0x41 && code <= 0x5a)
    || (code >= 0x30 && code <= 0x39)
    || code === 0x5f
    || code === 0x2d
    || code === 0x5c
    || code >= 0x80

const isHexDigit = code =>
    (code >= 0x30 && code <= 0x39)
    || (code >= 0x41 && code <= 0x46)
    || (code >= 0x61 && code <= 0x66)

const consumeCssEscape = (str, j, len) => {
    const start = j + 1
    if (start >= len) return ['\uFFFD', len]
    if (isHexDigit(str.charCodeAt(start))) {
        let end = start + 1
        const maxEnd = Math.min(len, start + 6)
        while (end < maxEnd && isHexDigit(str.charCodeAt(end))) end++
        const codePoint = parseInt(str.slice(start, end), 16)
        if (end < len && isAsciiWhitespace(str.charCodeAt(end))) {
            if (str.charCodeAt(end) === 0x0d && end + 1 < len && str.charCodeAt(end + 1) === 0x0a)
                end += 2
            else end += 1
        }
        const ch = (codePoint === 0 || codePoint > 0x10ffff
            || (codePoint >= 0xd800 && codePoint <= 0xdfff))
            ? '\uFFFD'
            : String.fromCodePoint(codePoint)
        return [ch, end]
    }
    return [str[start], start + 1]
}

const formatCssUrl = url => {
    const escaped = String(url).replace(/["\\\n\r\f]/g, ch => {
        if (ch === '\n') return '\\a '
        if (ch === '\r') return '\\d '
        if (ch === '\f') return '\\c '
        return `\\${ch}`
    })
    return `url("${escaped}")`
}

// Strict O(N) CSS url() scanner that skips comments and quoted strings outside url()
const scanCssUrls = str => {
    const matches = []
    const len = str.length
    let i = 0
    while (i < len) {
        const code = str.charCodeAt(i)
        // Skip CSS comments: /* ... */
        if (code === 0x2f && i + 1 < len && str.charCodeAt(i + 1) === 0x2a) {
            const end = str.indexOf('*/', i + 2)
            i = end === -1 ? len : end + 2
            continue
        }
        // Skip backslash-escaped char outside strings so \" cannot open a fake string
        if (code === 0x5c) {
            if (i + 1 < len && str.charCodeAt(i + 1) === 0x0d
                && i + 2 < len && str.charCodeAt(i + 2) === 0x0a) i += 3
            else i = Math.min(len, i + 2)
            continue
        }
        // Skip quoted strings outside url()
        if (code === 0x22 || code === 0x27) {
            const quote = code
            i++
            while (i < len) {
                const c = str.charCodeAt(i)
                if (c === 0x5c) {
                    if (i + 1 < len && str.charCodeAt(i + 1) === 0x0d
                        && i + 2 < len && str.charCodeAt(i + 2) === 0x0a) i += 3
                    else i = Math.min(len, i + 2)
                    continue
                }
                if (c === quote) {
                    i++
                    break
                }
                if (c === 0x0a || c === 0x0d || c === 0x0c) break
                i++
            }
            continue
        }
        // Match case-insensitive `url(` at an identifier boundary
        if ((code === 0x75 || code === 0x55)
            && i + 3 < len
            && (str.charCodeAt(i + 1) === 0x72 || str.charCodeAt(i + 1) === 0x52)
            && (str.charCodeAt(i + 2) === 0x6c || str.charCodeAt(i + 2) === 0x4c)
            && str.charCodeAt(i + 3) === 0x28
            && (i === 0 || !isCssIdentChar(str.charCodeAt(i - 1)))) {
            const tokenStart = i
            let j = i + 4
            while (j < len && isAsciiWhitespace(str.charCodeAt(j))) j++
            if (j >= len) {
                i = len
                break
            }
            const first = str.charCodeAt(j)
            if (first === 0x22 || first === 0x27) {
                const quote = first
                j++
                let url = ''
                let closed = false
                while (j < len) {
                    const c = str.charCodeAt(j)
                    if (c === 0x5c) {
                        if (j + 1 >= len) {
                            j = len
                            break
                        }
                        const next = str.charCodeAt(j + 1)
                        if (next === 0x0d && j + 2 < len && str.charCodeAt(j + 2) === 0x0a) {
                            j += 3
                            continue
                        }
                        if (next === 0x0a || next === 0x0d || next === 0x0c) {
                            j += 2
                            continue
                        }
                        const [decoded, nextIdx] = consumeCssEscape(str, j, len)
                        url += decoded
                        j = nextIdx
                        continue
                    }
                    if (c === quote) {
                        j++
                        closed = true
                        break
                    }
                    if (c === 0x0a || c === 0x0d || c === 0x0c) break
                    url += str[j]
                    j++
                }
                if (closed) {
                    while (j < len && isAsciiWhitespace(str.charCodeAt(j))) j++
                    if (j < len && str.charCodeAt(j) === 0x29) {
                        matches.push({ start: tokenStart, end: j + 1, url })
                        i = j + 1
                        continue
                    }
                }
                i = j
                continue
            }
            // Unquoted url(...)
            let url = ''
            let matched = false
            let invalid = false
            while (j < len) {
                const c = str.charCodeAt(j)
                if (c === 0x29) {
                    matches.push({ start: tokenStart, end: j + 1, url })
                    i = j + 1
                    matched = true
                    break
                }
                if (isAsciiWhitespace(c)) {
                    while (j < len && isAsciiWhitespace(str.charCodeAt(j))) j++
                    if (j < len && str.charCodeAt(j) === 0x29) {
                        matches.push({ start: tokenStart, end: j + 1, url })
                        i = j + 1
                        matched = true
                        break
                    }
                    invalid = true
                    break
                }
                if (c === 0x22 || c === 0x27 || c === 0x28 || c <= 0x1f || c === 0x7f) {
                    invalid = true
                    break
                }
                if (c === 0x5c) {
                    if (j + 1 >= len) {
                        j = len
                        invalid = true
                        break
                    }
                    const next = str.charCodeAt(j + 1)
                    if (next === 0x0a || next === 0x0d || next === 0x0c) {
                        invalid = true
                        break
                    }
                    const [decoded, nextIdx] = consumeCssEscape(str, j, len)
                    url += decoded
                    j = nextIdx
                    continue
                }
                url += str[j]
                j++
            }
            if (!matched) {
                if (invalid) {
                    // Consume bad-url remnants up to ')' or a block/statement boundary in O(N)
                    while (j < len) {
                        const c = str.charCodeAt(j)
                        if (c === 0x5c) {
                            j = Math.min(len, j + 2)
                            continue
                        }
                        if (c === 0x29) {
                            j++
                            break
                        }
                        if (c === 0x3b || c === 0x7b || c === 0x7d
                            || c === 0x0a || c === 0x0d || c === 0x0c) break
                        j++
                    }
                }
                i = j
            }
            continue
        }
        i++
    }
    return matches
}

// Strict O(N) XML processing instruction pseudo-attribute scanner for standalone `href`
const scanXmlPiHrefs = str => {
    const matches = []
    const len = str.length
    let i = 0
    while (i < len) {
        while (i < len && isAsciiWhitespace(str.charCodeAt(i))) i++
        if (i >= len) break

        const nameStart = i
        const atBoundary = nameStart === 0 || isAsciiWhitespace(str.charCodeAt(nameStart - 1))
        while (i < len) {
            const c = str.charCodeAt(i)
            if (isAsciiWhitespace(c) || c === 0x3d || c === 0x22 || c === 0x27) break
            i++
        }
        const nameEnd = i

        if (nameEnd === nameStart) {
            const c = str.charCodeAt(i)
            if (c === 0x22 || c === 0x27) {
                const close = str.indexOf(c === 0x22 ? '"' : "'", i + 1)
                if (close === -1) break
                i = close + 1
            } else {
                i++
            }
            continue
        }

        while (i < len && isAsciiWhitespace(str.charCodeAt(i))) i++
        if (i >= len) break

        if (str.charCodeAt(i) !== 0x3d) continue
        i++ // consume '='

        while (i < len && isAsciiWhitespace(str.charCodeAt(i))) i++
        if (i >= len) break

        const quoteCode = str.charCodeAt(i)
        if (quoteCode !== 0x22 && quoteCode !== 0x27) {
            while (i < len && !isAsciiWhitespace(str.charCodeAt(i))) i++
            continue
        }

        const quoteChar = quoteCode === 0x22 ? '"' : "'"
        const valueStart = i + 1
        const valueEnd = str.indexOf(quoteChar, valueStart)
        if (valueEnd === -1) break

        if (atBoundary && nameEnd - nameStart === 4 && str.slice(nameStart, nameEnd) === 'href') {
            matches.push({
                start: valueStart,
                end: valueEnd,
                url: str.slice(valueStart, valueEnd),
            })
        }

        i = valueEnd + 1
    }
    return matches
}

const replaceXmlPiHrefs = async (str, resolveHref) => {
    if (!str) return str
    const matches = scanXmlPiHrefs(str)
    if (!matches.length) return str
    let out = ''
    let lastIndex = 0
    for (const { start, end, url } of matches) {
        const resolved = await resolveHref(url)
        out += str.slice(lastIndex, start) + String(resolved)
        lastIndex = end
    }
    return out + str.slice(lastIndex)
}

// Strict O(N) WHATWG HTML 4.8.4.2.1 srcset candidate URL scanner
const scanSrcsetUrls = str => {
    const matches = []
    const len = str.length
    let pos = 0

    while (pos < len) {
        // Splitting loop: skip leading ASCII whitespace and commas
        while (pos < len && (str.charCodeAt(pos) === 0x2c || isAsciiWhitespace(str.charCodeAt(pos)))) {
            pos++
        }
        if (pos >= len) break

        // Collect URL as a sequence of non-ASCII-whitespace code points
        const urlStart = pos
        while (pos < len && !isAsciiWhitespace(str.charCodeAt(pos))) {
            pos++
        }
        let urlEnd = pos

        // If URL ends with U+002C COMMA, strip all trailing commas and end candidate with no descriptors
        if (urlEnd > urlStart && str.charCodeAt(urlEnd - 1) === 0x2c) {
            while (urlEnd > urlStart && str.charCodeAt(urlEnd - 1) === 0x2c) {
                urlEnd--
            }
        } else {
            // Descriptor tokenizer (WHATWG HTML 4.8.4.2.1):
            // 0 = in-descriptor, 1 = in-parens, 2 = after-descriptor
            while (pos < len && isAsciiWhitespace(str.charCodeAt(pos))) {
                pos++
            }
            let state = 0
            while (pos < len) {
                const code = str.charCodeAt(pos)
                if (state === 0) {
                    if (isAsciiWhitespace(code)) {
                        state = 2
                    } else if (code === 0x2c) {
                        pos++
                        break
                    } else if (code === 0x28) {
                        state = 1
                    }
                } else if (state === 1) {
                    if (code === 0x29) {
                        state = 0
                    }
                } else {
                    if (!isAsciiWhitespace(code)) {
                        state = 0
                        continue
                    }
                }
                pos++
            }
        }

        if (urlEnd > urlStart) {
            matches.push({
                start: urlStart,
                end: urlEnd,
                url: str.slice(urlStart, urlEnd),
            })
        }
    }

    return matches
}

const replaceSrcsetUrls = async (str, resolveHref) => {
    if (!str) return str ?? ''
    const matches = scanSrcsetUrls(str)
    if (!matches.length) return str
    let out = ''
    let lastIndex = 0
    for (const { start, end, url } of matches) {
        const resolved = await resolveHref(url)
        out += str.slice(lastIndex, start) + String(resolved)
        lastIndex = end
    }
    return out + str.slice(lastIndex)
}

const regexEscape = str => str.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')

const tidy = obj => {
    for (const [key, val] of Object.entries(obj))
        if (val == null) delete obj[key]
        else if (Array.isArray(val)) {
            obj[key] = val.filter(x => x).map(x =>
                typeof x === 'object' && !Array.isArray(x) ? tidy(x) : x)
            if (!obj[key].length) delete obj[key]
            else if (obj[key].length === 1) obj[key] = obj[key][0]
        }
        else if (typeof val === 'object') {
            obj[key] = tidy(val)
            if (!Object.keys(val).length) delete obj[key]
        }
    const keys = Object.keys(obj)
    if (keys.length === 1 && keys[0] === 'name') return obj[keys[0]]
    return obj
}

const MAX_PREFIX_ENTRIES = 256
const MAX_REFINES_DEPTH = 16
const MAX_REFINES_NODES = 2048

const isAsciiWhitespace = code =>
    code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c

// https://www.w3.org/TR/epub/#sec-prefix-attr
const getPrefixes = doc => {
    const map = new Map(Object.entries(PREFIX))
    const value = doc.documentElement.getAttributeNS(NS.EPUB, 'prefix')
        || doc.documentElement.getAttribute('prefix')
    if (!value) return map
    const len = value.length
    let i = 0
    let count = 0
    const nextToken = () => {
        while (i < len && isAsciiWhitespace(value.charCodeAt(i))) i++
        if (i >= len) return null
        const start = i
        while (i < len && !isAsciiWhitespace(value.charCodeAt(i))) i++
        return value.slice(start, i)
    }
    let token = nextToken()
    while (token !== null && count < MAX_PREFIX_ENTRIES) {
        if (token.length > 1 && token.endsWith(':') && token.indexOf(':') === token.length - 1) {
            const url = nextToken()
            if (url === null) break
            map.set(token.slice(0, -1), url)
            count++
        }
        token = nextToken()
    }
    return map
}

// https://www.w3.org/TR/epub-rs/#sec-property-values
// but ignoring the case where the prefix is omitted
const getPropertyURL = (value, prefixes) => {
    if (!value) return null
    const [a, b] = value.split(':')
    const prefix = b ? a : null
    const reference = b ? b : a
    const baseURL = prefixes.get(prefix)
    return baseURL ? baseURL + reference : null
}

const normalizeDir = value => {
    if (typeof value !== 'string') return null
    const lower = value.trim().toLowerCase()
    return lower === 'ltr' || lower === 'rtl' || lower === 'auto' ? lower : null
}

const RTL_LANGS = new Set(['ar', 'he', 'fa', 'ur', 'yi', 'ps', 'sd', 'ug', 'dv'])
const isRTLLang = lang => {
    if (typeof lang !== 'string') return false
    const primary = lang.trim().toLowerCase().split(/[-_]/)[0]
    return RTL_LANGS.has(primary)
}

const getMetadata = opf => {
    const { $ } = childGetter(opf, NS.OPF)
    const $metadata = $(opf.documentElement, 'metadata')

    // first pass: convert to JS objects
    const els = Object.groupBy($metadata.children, el =>
        el.namespaceURI === NS.DC ? 'dc'
        : el.namespaceURI === NS.OPF && el.localName === 'meta' ?
            (el.hasAttribute('name') ? 'legacyMeta' : 'meta') : '')
    const baseLang = $metadata.getAttribute('xml:lang')
        ?? opf.documentElement.getAttribute('xml:lang') ?? 'und'
    const baseDir = normalizeDir($metadata.getAttribute('dir'))
        ?? normalizeDir(opf.documentElement.getAttribute('dir'))
    const prefixes = getPrefixes(opf)
    const refines = Map.groupBy(els.meta ?? [], el => el.getAttribute('refines'))
    const active = new Set()
    const cache = new Map()
    let refinedCount = 0
    const parse = (el, depth = 0) => {
        if (active.has(el)) return null
        if (cache.has(el)) return cache.get(el)
        if (depth > 0 && (depth > MAX_REFINES_DEPTH || refinedCount >= MAX_REFINES_NODES))
            return null
        if (depth > 0) refinedCount++
        active.add(el)
        const property = el.getAttribute('property')
        const scheme = el.getAttribute('scheme')
        const props = depth < MAX_REFINES_DEPTH && refinedCount < MAX_REFINES_NODES
            ? getProperties(el, depth + 1) : null
        active.delete(el)
        const parsed = {
            property: getPropertyURL(property, prefixes) ?? property,
            scheme: getPropertyURL(scheme, prefixes) ?? scheme,
            lang: el.getAttribute('xml:lang'),
            dir: normalizeDir(el.getAttribute('dir')) ?? baseDir,
            value: getElementText(el),
            props,
            // `opf:` attributes from EPUB 2 & EPUB 3.1 (removed in EPUB 3.2)
            attrs: Object.fromEntries(Array.from(el.attributes)
                .filter(attr => attr.namespaceURI === NS.OPF)
                .map(attr => [attr.localName, attr.value])),
        }
        cache.set(el, parsed)
        return parsed
    }
    const getProperties = (el, depth = 0) => {
        let key = null
        if (el) {
            const id = el.getAttribute('id')
            if (!id) return null
            key = '#' + id
        }
        const list = refines.get(key)
        if (!list) return null
        const parsed = []
        for (const child of list) {
            if (depth > 0 && refinedCount >= MAX_REFINES_NODES) break
            const item = parse(child, depth)
            if (item) parsed.push(item)
        }
        if (!parsed.length) return null
        return Object.groupBy(parsed, x => x.property)
    }
    const dc = Object.fromEntries(Object.entries(Object.groupBy(els.dc ?? [], el => el.localName))
        .map(([name, list]) => [name, list.map(el => parse(el, 0))]))
    const properties = getProperties() ?? {}
    const legacyMeta = Object.fromEntries(els.legacyMeta?.map(el =>
        [el.getAttribute('name'), el.getAttribute('content')]) ?? [])

    // second pass: map to webpub
    const one = x => x?.[0]?.value
    const prop = (x, p) => one(x?.props?.[p])
    const makeLanguageMap = x => {
        if (!x) return null
        const alts = x.props?.['alternate-script'] ?? []
        const altRep = x.attrs['alt-rep']
        if (!alts.length && (!x.lang || x.lang === baseLang) && !altRep) return x.value
        const map = { [x.lang ?? baseLang]: x.value }
        if (altRep) map[x.attrs['alt-rep-lang']] = altRep
        for (const y of alts) map[y.lang] ??= y.value
        return map
    }
    const makeContributor = x => x ? ({
        name: makeLanguageMap(x),
        dir: x.dir,
        sortAs: makeLanguageMap(x.props?.['file-as']?.[0]) ?? x.attrs['file-as'],
        role: x.props?.role?.filter(x => x.scheme === PREFIX.marc + 'relators')
            ?.map(x => x.value) ?? [x.attrs.role],
        code: prop(x, 'term') ?? x.attrs.term,
        scheme: prop(x, 'authority') ?? x.attrs.authority,
    }) : null
    const makeCollection = x => ({
        name: makeLanguageMap(x),
        // NOTE: webpub requires number but EPUB allows values like "2.2.1"
        position: one(x.props?.['group-position']),
    })
    const makeAltIdentifier = x => {
        const { value } = x
        if (/^urn:/i.test(value)) return value
        if (/^doi:/i.test(value)) return `urn:${value}`
        const type = x.props?.['identifier-type']
        if (!type) {
            const scheme = x.attrs.scheme
            if (!scheme) return value
            // https://idpf.github.io/epub-registries/identifiers/
            // but no "jdcn", which isn't a registered URN namespace
            if (/^(doi|isbn|uuid)$/i.test(scheme)) return `urn:${scheme}:${value}`
            // NOTE: webpub requires scheme to be a URI; EPUB allows anything
            return { scheme, value }
        }
        if (type.scheme === PREFIX.onix + 'codelist5') {
            const nid = ONIX5[type.value]
            if (nid) return `urn:${nid}:${value}`
        }
        return value
    }
    const belongsTo = Object.groupBy(properties['belongs-to-collection'] ?? [],
        x => prop(x, 'collection-type') === 'series' ? 'series' : 'collection')
    const mainTitle = dc.title?.find(x => prop(x, 'title-type') === 'main') ?? dc.title?.[0]
    const metadata = {
        identifier: getIdentifier(opf),
        title: makeLanguageMap(mainTitle),
        titleDir: mainTitle?.dir,
        sortAs: makeLanguageMap(mainTitle?.props?.['file-as']?.[0])
            ?? mainTitle?.attrs?.['file-as']
            ?? legacyMeta?.['calibre:title_sort'],
        subtitle: dc.title?.find(x => prop(x, 'title-type') === 'subtitle')?.value,
        language: dc.language?.map(x => x.value),
        description: one(dc.description),
        publisher: dc.publisher?.map(makeContributor),
        published: dc.date?.find(x => x.attrs.event === 'publication')?.value
            ?? one(dc.date),
        modified: one(properties[PREFIX.dcterms + 'modified'])
            ?? dc.date?.find(x => x.attrs.event === 'modification')?.value,
        subject: dc.subject?.map(makeContributor),
        belongsTo: {
            collection: belongsTo.collection?.map(makeCollection),
            series: belongsTo.series?.map(makeCollection)
            ?? legacyMeta?.['calibre:series'] ? {
                name: legacyMeta?.['calibre:series'],
                position: parseFloat(legacyMeta?.['calibre:series_index']),
            } : null,
        },
        altIdentifier: dc.identifier?.map(makeAltIdentifier),
        source: dc.source?.map(makeAltIdentifier), // NOTE: not in webpub schema
        rights: one(dc.rights), // NOTE: not in webpub schema
        pageBreakSource: one(properties['pageBreakSource']), // NOTE: not in webpub schema
    }
    const remapContributor = defaultKey => x => {
        const keys = new Set(x.role?.map(role => RELATORS[role] ?? defaultKey))
        return [keys.size ? keys : [defaultKey], x]
    }
    for (const [keys, val] of [].concat(
        dc.creator?.map(makeContributor)?.map(remapContributor('author')) ?? [],
        dc.contributor?.map(makeContributor)?.map(remapContributor('contributor')) ?? []))
        for (const key of keys)
            if (metadata[key]) metadata[key].push(val)
            else metadata[key] = [val]
    tidy(metadata)
    if (metadata.altIdentifier === metadata.identifier)
        delete metadata.altIdentifier

    const rendition = {}
    const media = {}
    for (const [key, val] of Object.entries(properties)) {
        if (key.startsWith(PREFIX.rendition))
            rendition[camel(key.replace(PREFIX.rendition, ''))] = one(val)
        else if (key.startsWith(PREFIX.media))
            media[camel(key.replace(PREFIX.media, ''))] = one(val)
    }
    if (media.duration) media.duration = parseClock(media.duration)
    return { metadata, rendition, media }
}

const NAV_LIMITS = {
    maxNodes: 2_000,
    maxDepth: 16,
}

const hasNavMediaDescendant = (el, maxDepth = NAV_LIMITS.maxDepth, maxNodes = NAV_LIMITS.maxNodes) => {
    if (!el?.children) return false
    const stack = [{ node: el, depth: 0 }]
    let visited = 0
    while (stack.length > 0 && visited < maxNodes) {
        const { node, depth } = stack.pop()
        const children = node?.children
        if (!children || children.length === 0 || depth >= maxDepth) continue
        for (let i = children.length - 1; i >= 0; i--) {
            visited += 1
            if (visited > maxNodes) return false
            const child = children[i]
            const tag = (child.localName ?? child.tagName ?? '').toLowerCase()
            if (tag === 'img' || tag === 'svg') return true
            if (depth + 1 < maxDepth) {
                stack.push({ node: child, depth: depth + 1 })
            }
        }
    }
    return false
}

const getSvgAccessibleLabel = svg => {
    const directTitle = [...(svg.children ?? [])]
        .find(child => (child.localName ?? child.tagName ?? '').toLowerCase() === 'title')
    const titleEl = directTitle ?? svg.getElementsByTagName?.('title')?.[0]
    return normalizeWhitespace(titleEl?.textContent)
        || normalizeWhitespace(svg.getAttribute?.('aria-label'))
        || getElementText(svg)
}

const collectNavNodeText = (root, parts, maxDepth = NAV_LIMITS.maxDepth, maxNodes = NAV_LIMITS.maxNodes) => {
    const stack = [{ node: root, depth: 0 }]
    let visited = 0
    while (stack.length > 0 && visited < maxNodes) {
        const { node, depth } = stack.pop()
        if (depth > 0) {
            if (node.nodeType === 3) {
                visited += 1
                parts.push(node.nodeValue ?? node.textContent ?? '')
                continue
            }
            if (node.nodeType !== 1) continue
            visited += 1
            const tag = (node.localName ?? node.tagName ?? '').toLowerCase()
            if (tag === 'img') {
                const imgLabel = normalizeWhitespace(node.getAttribute('alt'))
                    || normalizeWhitespace(node.getAttribute('title'))
                if (imgLabel) parts.push(' ', imgLabel, ' ')
                continue
            }
            if (tag === 'svg') {
                const svgLabel = getSvgAccessibleLabel(node)
                if (svgLabel) parts.push(' ', svgLabel, ' ')
                continue
            }
        }
        const children = node.childNodes
        if (!children || children.length === 0) {
            if (node.textContent) parts.push(node.textContent)
            continue
        }
        if (depth >= maxDepth) continue
        for (let i = children.length - 1; i >= 0; i--) {
            stack.push({ node: children[i], depth: depth + 1 })
        }
    }
}

const getNavLabel = ($a, maxDepth = NAV_LIMITS.maxDepth, maxNodes = NAV_LIMITS.maxNodes) => {
    if (!$a) return ''
    if (!hasNavMediaDescendant($a, maxDepth, maxNodes)) {
        return getElementText($a) || normalizeWhitespace($a.getAttribute('title'))
    }
    const parts = []
    collectNavNodeText($a, parts, maxDepth, maxNodes)
    return normalizeWhitespace(parts.join('')) || normalizeWhitespace($a.getAttribute('title'))
}

export const parseNav = (doc, resolve = f => f, limits = NAV_LIMITS) => {
    const { $, $$, $$$ } = childGetter(doc, NS.XHTML)
    const resolveHref = href => href ? decodeURI(resolve(href)) : null
    const maxNodes = limits?.maxNodes ?? NAV_LIMITS.maxNodes
    const maxDepth = limits?.maxDepth ?? NAV_LIMITS.maxDepth
    const parseOL = ($ol, getType, depth, state) => {
        if (!$ol || depth > maxDepth || state.count >= maxNodes) return null
        const items = []
        for (const $li of $$($ol, 'li')) {
            if (state.count >= maxNodes) break
            state.count += 1
            const $a = $($li, 'a') ?? $($li, 'span')
            const $olChild = $($li, 'ol')
            const href = resolveHref($a?.getAttribute('href'))
            const label = getNavLabel($a, maxDepth, maxNodes)
            const subitems = depth < maxDepth && state.count < maxNodes
                ? parseOL($olChild, false, depth + 1, state)
                : null
            const result = { label, href, subitems }
            if (getType) result.type = $a?.getAttributeNS(NS.EPUB, 'type')?.split(/\s/)
            items.push(result)
        }
        return items
    }
    const parseNavElement = ($nav, getType, state = { count: 0 }) =>
        parseOL($($nav, 'ol'), getType, 1, state)

    const $$nav = $$$(doc, 'nav')
    let toc = null, pageList = null, landmarks = null
    const others = []
    const othersState = { count: 0 }
    for (const $nav of $$nav) {
        const type = $nav.getAttributeNS(NS.EPUB, 'type')?.split(/\s/) ?? []
        if (type.includes('toc')) toc ??= parseNavElement($nav)
        else if (type.includes('page-list')) pageList ??= parseNavElement($nav)
        else if (type.includes('landmarks')) landmarks ??= parseNavElement($nav, true)
        else if (othersState.count < maxNodes) {
            others.push({
                label: getElementText($nav.firstElementChild), type,
                list: parseNavElement($nav, false, othersState),
            })
        }
    }
    return { toc, pageList, landmarks, others }
}

export const parseNCX = (doc, resolve = f => f, limits = NAV_LIMITS) => {
    const { $, $$ } = childGetter(doc, NS.NCX)
    const resolveHref = href => href ? decodeURI(resolve(href)) : null
    const maxNodes = limits?.maxNodes ?? NAV_LIMITS.maxNodes
    const maxDepth = limits?.maxDepth ?? NAV_LIMITS.maxDepth
    const parseItems = (container, itemName, depth, state) => {
        if (depth > maxDepth || state.count >= maxNodes) return []
        const items = []
        for (const el of $$(container, itemName)) {
            if (state.count >= maxNodes) break
            state.count += 1
            const $label = $(el, 'navLabel')
            const $content = $(el, 'content')
            const label = getElementText($label)
            const href = resolveHref($content?.getAttribute('src'))
            if (el.localName === 'navPoint') {
                const subitems = depth < maxDepth && state.count < maxNodes
                    ? parseItems(el, 'navPoint', depth + 1, state)
                    : []
                items.push({ label, href, subitems: subitems.length ? subitems : null })
            } else {
                items.push({ label, href })
            }
        }
        return items
    }
    const getSingle = (container, itemName) => {
        const $container = $(doc.documentElement, container)
        return $container ? parseItems($container, itemName, 1, { count: 0 }) : null
    }
    const othersState = { count: 0 }
    const others = []
    for (const el of $$(doc.documentElement, 'navList')) {
        if (othersState.count >= maxNodes) break
        others.push({
            label: getElementText($(el, 'navLabel')),
            list: parseItems(el, 'navTarget', 1, othersState),
        })
    }
    return {
        toc: getSingle('navMap', 'navPoint'),
        pageList: getSingle('pageList', 'pageTarget'),
        others,
    }
}

const parseClock = str => {
    if (!str) return
    const parts = str.split(':').map(x => parseFloat(x))
    if (parts.length === 3) {
        const [h, m, s] = parts
        return h * 60 * 60 + m * 60 + s
    }
    if (parts.length === 2) {
        const [m, s] = parts
        return m * 60 + s
    }
    const [x, unit] = str.split(/(?=[^\d.])/)
    const n = parseFloat(x)
    const f = unit === 'h' ? 60 * 60
        : unit === 'min' ? 60
        : unit === 'ms' ? .001
        : 1
    return n * f
}

export const SMIL_LIMITS = {
    maxNodes: 10_000,
    maxDepth: 32,
}

class MediaOverlay extends EventTarget {
    #entries
    #lastMediaOverlayItem
    #sectionIndex
    #audioIndex
    #itemIndex
    #audio
    #ttsHandler = null
    #ttsSession = null
    #playToken = 0
    #volume = 1
    #rate = 1
    #state
    constructor(book, loadXML) {
        super()
        this.book = book
        this.loadXML = loadXML
    }
    setTTSHandler(handler) {
        this.#ttsHandler = typeof handler === 'function' ? handler : null
    }
    async #loadSMIL(item) {
        if (this.#lastMediaOverlayItem === item) return
        const doc = await this.loadXML(item.href)
        this.#audioIndex = -1
        this.#itemIndex = -1
        if (!doc) {
            this.#entries = []
            this.#lastMediaOverlayItem = item
            return
        }
        const resolve = href => href ? resolveURL(href, item.href) : null
        const { $ } = childGetter(doc, NS.SMIL)
        const useNS = doc.lookupNamespaceURI(null) === NS.SMIL || doc.lookupPrefix(NS.SMIL)
        const isPar = useNS
            ? el => el.namespaceURI === NS.SMIL && el.localName === 'par'
            : el => el.localName === 'par'
        const entries = []
        let parCount = 0
        const visit = (el, depth) => {
            if (!el || depth > SMIL_LIMITS.maxDepth || parCount >= SMIL_LIMITS.maxNodes) return
            if (isPar(el)) {
                parCount += 1
                const text = resolve($(el, 'text')?.getAttribute('src'))
                if (!text) return
                const $audio = $(el, 'audio')
                const src = $audio ? resolve($audio.getAttribute('src')) : null
                if (!src) {
                    entries.push({ src: null, items: [{ text, audio: null }] })
                    return
                }
                const begin = parseClock($audio.getAttribute('clipBegin')) ?? 0
                const end = parseClock($audio.getAttribute('clipEnd'))
                const last = entries.at(-1)
                if (last?.src === src) last.items.push({ text, begin, end })
                else entries.push({ src, items: [{ text, begin, end }] })
                return
            }
            if (depth >= SMIL_LIMITS.maxDepth || !el.children) return
            for (const child of el.children) {
                if (parCount >= SMIL_LIMITS.maxNodes) break
                visit(child, depth + 1)
            }
        }
        visit(doc.documentElement ?? doc, 0)
        this.#entries = entries
        this.#lastMediaOverlayItem = item
    }
    get #activeAudio() {
        return this.#entries[this.#audioIndex]
    }
    get #activeItem() {
        return this.#activeAudio?.items?.[this.#itemIndex]
    }
    #error(e) {
        console.error(e)
        this.dispatchEvent(new CustomEvent('error', { detail: e }))
    }
    #highlight() {
        this.dispatchEvent(new CustomEvent('highlight', { detail: this.#activeItem }))
    }
    #unhighlight() {
        this.dispatchEvent(new CustomEvent('unhighlight', { detail: this.#activeItem }))
    }
    async #play(audioIndex, itemIndex) {
        this.#stop()
        const token = ++this.#playToken
        this.#audioIndex = audioIndex
        this.#itemIndex = itemIndex
        const activeAudio = this.#activeAudio
        const activeItem = this.#activeItem
        if (!activeAudio || !activeItem) return this.start(this.#sectionIndex + 1)

        const { src } = activeAudio
        if (!src) {
            if (typeof this.#ttsHandler !== 'function') {
                return this.start(this.#sectionIndex + 1)
            }
            const isPaused = this.#state === 'paused'
            if (!isPaused) this.#state = 'playing'
            this.#highlight()
            const handleEnd = () => {
                if (token !== this.#playToken) return
                this.#ttsSession = null
                this.#unhighlight()
                this.#play(audioIndex + 1, 0).catch(e => this.#error(e))
            }
            const handleError = e => {
                if (token !== this.#playToken) return
                this.#playToken++
                this.#ttsSession = null
                this.#unhighlight()
                this.#error(e)
            }
            try {
                const session = await this.#ttsHandler(activeItem, {
                    rate: this.#rate,
                    paused: isPaused,
                    onEnd: handleEnd,
                    onError: handleError,
                })
                if (token !== this.#playToken) {
                    session?.stop?.()
                    return
                }
                this.#ttsSession = session ?? null
            } catch (e) {
                handleError(e)
            }
            return
        }

        const blob = await this.book.loadBlob(src)
        if (token !== this.#playToken) return
        const url = URL.createObjectURL(blob)
        const audio = new Audio(url)
        this.#audio = audio
        audio.volume = this.#volume
        audio.playbackRate = this.#rate
        audio.addEventListener('timeupdate', () => {
            if (audio.paused || token !== this.#playToken) return
            const t = audio.currentTime
            const { items } = this.#activeAudio
            if (t > this.#activeItem?.end) {
                this.#unhighlight()
                if (this.#itemIndex === items.length - 1) {
                    this.#play(this.#audioIndex + 1, 0).catch(e => this.#error(e))
                    return
                }
            }
            const oldIndex = this.#itemIndex
            while (items[this.#itemIndex + 1]?.begin <= t) this.#itemIndex++
            if (this.#itemIndex !== oldIndex) this.#highlight()
        })
        audio.addEventListener('error', () => {
            if (token !== this.#playToken) return
            this.#error(new Error(`Failed to load ${src}`))
        })
        audio.addEventListener('playing', () => {
            if (token !== this.#playToken) return
            this.#highlight()
        })
        audio.addEventListener('ended', () => {
            if (token !== this.#playToken) return
            this.#unhighlight()
            URL.revokeObjectURL(url)
            this.#audio = null
            this.#play(audioIndex + 1, 0).catch(e => this.#error(e))
        })
        if (this.#state === 'paused') {
            this.#highlight()
            audio.currentTime = this.#activeItem.begin ?? 0
        }
        else audio.addEventListener('canplaythrough', () => {
            if (token !== this.#playToken) return
            // for some reason need to seek in `canplaythrough`
            // or it won't play when skipping in WebKit
            audio.currentTime = this.#activeItem.begin ?? 0
            this.#state = 'playing'
            audio.play().catch(e => this.#error(e))
        }, { once: true })
    }
    async start(sectionIndex, filter = () => true) {
        this.#stop()
        const section = this.book.sections[sectionIndex]
        const href = section?.id
        if (!href) {
            this.#stop()
            this.#state = 'stopped'
            this.dispatchEvent(new CustomEvent('end'))
            return
        }

        const { mediaOverlay } = section
        if (!mediaOverlay) return this.start(sectionIndex + 1)
        this.#sectionIndex = sectionIndex
        await this.#loadSMIL(mediaOverlay)
        if (!this.#entries.length) return this.start(sectionIndex + 1)

        for (let i = 0; i < this.#entries.length; i++) {
            const { items } = this.#entries[i]
            for (let j = 0; j < items.length; j++) {
                if (items[j].text.split('#')[0] === href && filter(items[j], j, items))
                    return this.#play(i, j).catch(e => this.#error(e))
            }
        }
    }
    pause() {
        this.#state = 'paused'
        this.#audio?.pause()
        this.#ttsSession?.pause?.()
    }
    resume() {
        this.#state = 'playing'
        this.#audio?.play().catch(e => this.#error(e))
        this.#ttsSession?.resume?.()
    }
    #stop() {
        this.#playToken++
        if (this.#audio) {
            this.#audio.pause()
            URL.revokeObjectURL(this.#audio.src)
            this.#audio = null
            this.#unhighlight()
        }
        if (this.#ttsSession) {
            const session = this.#ttsSession
            this.#ttsSession = null
            session.stop?.()
            this.#unhighlight()
        }
    }
    stop() {
        this.#state = 'stopped'
        this.#stop()
    }
    prev() {
        if (this.#itemIndex > 0) this.#play(this.#audioIndex, this.#itemIndex - 1)
        else if (this.#audioIndex > 0) this.#play(this.#audioIndex - 1,
            this.#entries[this.#audioIndex - 1].items.length - 1)
        else if (this.#sectionIndex > 0)
            this.start(this.#sectionIndex - 1, (_, i, items) => i === items.length - 1)
    }
    next() {
        const items = this.#activeAudio?.items
        if (items && this.#itemIndex + 1 < items.length)
            this.#play(this.#audioIndex, this.#itemIndex + 1).catch(e => this.#error(e))
        else if (this.#entries && this.#audioIndex + 1 < this.#entries.length)
            this.#play(this.#audioIndex + 1, 0).catch(e => this.#error(e))
        else this.start(this.#sectionIndex + 1)
    }
    setVolume(volume) {
        this.#volume = volume
        if (this.#audio) this.#audio.volume = volume
    }
    setRate(rate) {
        this.#rate = rate
        if (this.#audio) this.#audio.playbackRate = rate
        this.#ttsSession?.setRate?.(rate)
    }
}

const isUUID = /([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})/

const getUUID = opf => {
    for (const el of opf.getElementsByTagNameNS(NS.DC, 'identifier')) {
        const [id] = getElementText(el).split(':').slice(-1)
        if (isUUID.test(id)) return id
    }
    return ''
}

const getIdentifier = opf => getElementText(
    opf.getElementById(opf.documentElement.getAttribute('unique-identifier'))
    ?? opf.getElementsByTagNameNS(NS.DC, 'identifier')[0])

// https://www.w3.org/publishing/epub32/epub-ocf.html#sec-resource-obfuscation
const deobfuscate = async (key, length, blob) => {
    const array = new Uint8Array(await blob.slice(0, length).arrayBuffer())
    length = Math.min(length, array.length)
    for (var i = 0; i < length; i++) array[i] = array[i] ^ key[i % key.length]
    return new Blob([array, blob.slice(length)], { type: blob.type })
}

const WebCryptoSHA1 = async str => {
    const data = new TextEncoder().encode(str)
    const buffer = await globalThis.crypto.subtle.digest('SHA-1', data)
    return new Uint8Array(buffer)
}

const deobfuscators = (sha1 = WebCryptoSHA1) => ({
    'http://www.idpf.org/2008/embedding': {
        key: opf => sha1(getIdentifier(opf)
            // eslint-disable-next-line no-control-regex
            .replaceAll(/[\u0020\u0009\u000d\u000a]/g, '')),
        decode: (key, blob) => deobfuscate(key, 1040, blob),
    },
    'http://ns.adobe.com/pdf/enc#RC': {
        key: opf => {
            const uuid = getUUID(opf).replaceAll('-', '')
            return Uint8Array.from({ length: 16 }, (_, i) =>
                parseInt(uuid.slice(i * 2, i * 2 + 2), 16))
        },
        decode: (key, blob) => deobfuscate(key, 1024, blob),
    },
})

class Encryption {
    #uris = new Map()
    #decoders = new Map()
    #algorithms
    constructor(algorithms) {
        this.#algorithms = algorithms
    }
    async init(encryption, opf) {
        if (!encryption) return
        const data = Array.from(
            encryption.getElementsByTagNameNS(NS.ENC, 'EncryptedData'), el => ({
                algorithm: el.getElementsByTagNameNS(NS.ENC, 'EncryptionMethod')[0]
                    ?.getAttribute('Algorithm'),
                uri: el.getElementsByTagNameNS(NS.ENC, 'CipherReference')[0]
                    ?.getAttribute('URI'),
            }))
        for (const { algorithm, uri } of data) {
            if (!this.#decoders.has(algorithm)) {
                const algo = this.#algorithms[algorithm]
                if (!algo) {
                    console.warn('Unknown encryption algorithm')
                    continue
                }
                const key = await algo.key(opf)
                this.#decoders.set(algorithm, blob => algo.decode(key, blob))
            }
            this.#uris.set(uri, algorithm)
        }
    }
    getDecoder(uri) {
        return this.#decoders.get(this.#uris.get(uri)) ?? (x => x)
    }
}

class Resources {
    constructor({ opf, resolveHref }) {
        this.opf = opf
        const { $, $$, $$$ } = childGetter(opf, NS.OPF)

        const $manifest = $(opf.documentElement, 'manifest')
        const $spine = $(opf.documentElement, 'spine')
        const $$itemref = $$($spine, 'itemref')
        this.itemrefs = $$itemref

        this.manifest = $$($manifest, 'item')
            .map(getAttributes('href', 'id', 'media-type', 'properties', 'media-overlay', 'fallback'))
            .map(item => {
                item.href = resolveHref(item.href)
                item.mediaType = item.mediaType?.split(';')[0]?.trim().toLowerCase() ?? ''
                item.properties = item.properties?.split(/\s/)
                return item
            })
        this.manifestById = new Map(this.manifest.map(item => [item.id, item]))
        this.manifestByHref = new Map()
        for (const item of this.manifest) {
            if (!this.manifestByHref.has(item.href)) {
                this.manifestByHref.set(item.href, item)
            }
        }
        this.spine = $$itemref
            .map(getAttributes('idref', 'id', 'linear', 'properties'))
            .map(item => (item.properties = item.properties?.split(/\s/), item))
        this.pageProgressionDirection = $spine
            .getAttribute('page-progression-direction')

        this.navPath = this.getItemByProperty('nav')?.href
        this.ncxPath = (this.getItemByID($spine.getAttribute('toc'))
            ?? this.manifest.find(item => item.mediaType === MIME.NCX))?.href

        const $guide = $(opf.documentElement, 'guide')
        if ($guide) this.guide = $$($guide, 'reference')
            .map(getAttributes('type', 'title', 'href'))
            .map(({ type, title, href }) => ({
                label: title,
                type: type.split(/\s/),
                href: resolveHref(href),
            }))

        this.cover = this.getItemByProperty('cover-image')
            // EPUB 2 compat
            ?? this.getItemByID($$$(opf, 'meta')
                .find(filterAttribute('name', 'cover'))
                ?.getAttribute('content'))
            ?? this.getItemByHref(this.guide
                ?.find(ref => ref.type.includes('cover'))?.href)

        this.cfis = CFI.fromElements($$itemref)
    }
    getItemByID(id) {
        return this.manifestById.get(id)
    }
    getItemByHref(href) {
        return this.manifestByHref.get(href)
    }
    getItemByProperty(prop) {
        return this.manifest.find(item => item.properties?.includes(prop))
    }
    resolveFallback(item, isSupported) {
        if (!item) return null
        const visited = new Set()
        let current = item
        while (current) {
            if (isSupported(current)) return current
            if (!current.fallback || visited.has(current)) return item
            visited.add(current)
            current = this.getItemByID(current.fallback)
        }
        return item
    }
    resolveCFI(cfi) {
        const parts = CFI.parse(cfi)
        const top = (parts.parent ?? parts).shift()
        let $itemref = CFI.toElement(this.opf, top)
        // make sure it's an itemref; if not, try again without the ID assertion
        // mainly because Epub.js used to generate wrong ID assertions
        // https://github.com/futurepress/epub.js/issues/1236
        if ($itemref && ($itemref.localName ?? $itemref.nodeName) !== 'itemref') {
            const last = top?.at(-1)
            if (last) last.id = null
            $itemref = CFI.toElement(this.opf, top)
        }
        let index = $itemref ? this.itemrefs.indexOf($itemref) : -1
        if (index === -1) {
            const idref = $itemref?.getAttribute('idref')
            if (idref) index = this.spine.findIndex(item => item.idref === idref)
        }
        const anchor = doc => CFI.toRange(doc, parts)
        return { index, anchor }
    }
}

export class Loader {
    #cache = new Map()
    #children = new Map()
    #refCount = new Map()
    #pending = new Map()
    eventTarget = new EventTarget()
    constructor({ loadText, loadBlob, resources }) {
        this.loadText = loadText
        this.loadBlob = loadBlob
        this.resources = resources
        this.manifest = resources.manifest
        this.assets = resources.manifest
        // needed only when replacing in (X)HTML w/o parsing (see below)
        //.filter(({ mediaType }) => ![MIME.XHTML, MIME.HTML].includes(mediaType))
    }
    async createURL(href, data, type, parent) {
        if (!data) return ''
        const detail = { data, type }
        Object.defineProperty(detail, 'name', { value: href }) // readonly
        Object.defineProperty(detail, 'isTopLevel', { value: parent === undefined }) // readonly
        const event = new CustomEvent('data', { detail })
        this.eventTarget.dispatchEvent(event)
        const newData = await event.detail.data
        const newType = await event.detail.type
        const url = URL.createObjectURL(new Blob([newData], { type: newType }))
        this.#cache.set(href, url)
        this.#refCount.set(href, 1)
        if (parent) {
            const childList = this.#children.get(parent)
            if (childList) childList.push(href)
            else this.#children.set(parent, [href])
        }
        return url
    }
    ref(href, parent) {
        if (parent === undefined) {
            this.#refCount.set(href, this.#refCount.get(href) + 1)
            return this.#cache.get(href)
        }
        const childList = this.#children.get(parent)
        if (!childList?.includes(href)) {
            this.#refCount.set(href, this.#refCount.get(href) + 1)
            //console.log(`referencing ${href}, now ${this.#refCount.get(href)}`)
            if (childList) childList.push(href)
            else this.#children.set(parent, [href])
        }
        return this.#cache.get(href)
    }
    unref(href) {
        if (!this.#refCount.has(href)) return
        const count = this.#refCount.get(href) - 1
        //console.log(`unreferencing ${href}, now ${count}`)
        if (count < 1) {
            //console.log(`unloading ${href}`)
            URL.revokeObjectURL(this.#cache.get(href))
            this.#cache.delete(href)
            this.#refCount.delete(href)
            // unref children
            const childList = this.#children.get(href)
            if (childList) while (childList.length) this.unref(childList.pop())
            this.#children.delete(href)
        } else this.#refCount.set(href, count)
    }
    // load manifest item, recursively loading all resources as needed
    async loadItem(item, parents = []) {
        if (!item) return null
        if (parents.length > 0) {
            item = this.resources?.resolveFallback(
                item,
                candidate => isSupportedResourceMediaType(candidate.mediaType),
            ) ?? item
        }
        const { href, mediaType } = item
        const normalizedMediaType = normalizeMediaType(mediaType)

        const isScript = MIME.JS.test(normalizedMediaType)
        const detail = { type: mediaType, isScript, allow: true}
        const event = new CustomEvent('load', { detail })
        this.eventTarget.dispatchEvent(event)
        const allow = await event.detail.allow
        if (!allow) return null

        const parent = parents.at(-1)
        const isCircular = parents.includes(href)
        if (this.#cache.has(href)) return this.ref(href, parent)

        while (!isCircular && this.#pending.has(href)) {
            const result = await this.#pending.get(href)
            if (this.#cache.has(href)) return this.ref(href, parent)
            if (!result) return result
        }

        const shouldReplace =
            (isScript || [MIME.XHTML, MIME.HTML, MIME.CSS, MIME.SVG].includes(normalizedMediaType))
            // prevent circular references
            && !isCircular
        const promise = shouldReplace
            ? this.loadReplaced(item, parents)
            // NOTE: this can be replaced with `Promise.try()`
            : this.createURL(
                href,
                Promise.resolve().then(() => this.loadBlob(href)),
                normalizedMediaType || mediaType,
                parent,
            )

        if (isCircular) return promise

        this.#pending.set(href, promise)
        try {
            return await promise
        } finally {
            if (this.#pending.get(href) === promise) this.#pending.delete(href)
        }
    }
    async loadHref(href, base, parents = []) {
        if (isExternal(href)) return href
        const path = resolveURL(href, base)
        const item = typeof this.resources?.getItemByHref === 'function'
            ? this.resources.getItemByHref(path)
            : this.manifest.find(item => item.href === path)
        if (!item) return href
        return this.loadItem(item, parents.concat(base))
    }
    async loadReplaced(item, parents = []) {
        const { href, mediaType } = item
        const normalizedMediaType = normalizeMediaType(mediaType)
        const effectiveMediaType = normalizedMediaType || mediaType
        const parent = parents.at(-1)
        let str = ''
        try {
            str = await this.loadText(href)
        } catch (e) {
            return this.createURL(href, Promise.reject(e), effectiveMediaType, parent)
        }
        if (!str) return null

        // note that one can also just use `replaceString` for everything:
        // ```
        // const replaced = await this.replaceString(str, href, parents)
        // return this.createURL(href, replaced, mediaType, parent)
        // ```
        // which is basically what Epub.js does, which is simpler, but will
        // break things like iframes (because you don't want to replace links)
        // or text that just happen to be paths

        // parse and replace in HTML
        if ([MIME.XHTML, MIME.HTML, MIME.SVG].includes(normalizedMediaType)) {
            let parsedMediaType = normalizedMediaType
            let doc = new DOMParser().parseFromString(str, parsedMediaType)
            if (parsedMediaType === MIME.XHTML) {
                const parserError = doc.querySelector('parsererror')
                if (parserError) {
                    const detail = (parserError.innerText ?? parserError.textContent ?? '').trim()
                    const err = new Error(detail ? `Malformed XHTML in ${href}: ${detail}` : `Malformed XHTML in ${href}`)
                    err.name = 'MalformedXhtmlError'
                    throw err
                }
                if (!doc.documentElement?.namespaceURI) {
                    item.mediaType = MIME.HTML
                    parsedMediaType = MIME.HTML
                    doc = new DOMParser().parseFromString(str, parsedMediaType)
                }
            }
            // replace hrefs in XML processing instructions
            // this is mainly for SVGs that use xml-stylesheet
            if ([MIME.XHTML, MIME.SVG].includes(parsedMediaType)) {
                let child = doc.firstChild
                while (child instanceof ProcessingInstruction) {
                    const next = child.nextSibling
                    if (child.data) {
                        const replacedData = await replaceXmlPiHrefs(
                            child.data,
                            url => this.loadHref(url, href, parents))
                        if (replacedData !== child.data) {
                            child.replaceWith(doc.createProcessingInstruction(
                                child.target, replacedData))
                        }
                    }
                    child = next
                }
            }
            // replace hrefs (excluding anchors)
            const replace = async (el, attr) => el.setAttribute(attr,
                await this.loadHref(el.getAttribute(attr), href, parents))
            for (const el of doc.querySelectorAll('link[href]')) await replace(el, 'href')
            for (const el of doc.querySelectorAll('[src]')) await replace(el, 'src')
            for (const el of doc.querySelectorAll('[poster]')) await replace(el, 'poster')
            for (const el of doc.querySelectorAll('object[data]')) await replace(el, 'data')
            for (const el of doc.querySelectorAll('[*|href]:not([href])'))
                el.setAttributeNS(NS.XLINK, 'href', await this.loadHref(
                    el.getAttributeNS(NS.XLINK, 'href'), href, parents))
            for (const el of doc.querySelectorAll('[srcset]'))
                el.setAttribute('srcset', await replaceSrcsetUrls(
                    el.getAttribute('srcset'),
                    url => this.loadHref(url, href, parents)))
            // replace inline styles
            for (const el of doc.querySelectorAll('style'))
                if (el.textContent) el.textContent =
                    await this.replaceCSS(el.textContent, href, parents)
            for (const el of doc.querySelectorAll('[style]'))
                el.setAttribute('style',
                    await this.replaceCSS(el.getAttribute('style'), href, parents))
            // TODO: replace inline scripts? probably not worth the trouble
            const result = new XMLSerializer().serializeToString(doc)
            return this.createURL(href, result, parsedMediaType, parent)
        }

        const result = normalizedMediaType === MIME.CSS
            ? await this.replaceCSS(str, href, parents)
            : await this.replaceString(str, href, parents)
        return this.createURL(href, result, effectiveMediaType, parent)
    }
    async replaceCSS(str, href, parents = []) {
        const urlMatches = scanCssUrls(str)
        let replacedUrls = str
        if (urlMatches.length) {
            let out = ''
            let lastIndex = 0
            for (const { start, end, url } of urlMatches) {
                const resolved = await this.loadHref(url, href, parents)
                out += str.slice(lastIndex, start) + formatCssUrl(resolved)
                lastIndex = end
            }
            replacedUrls = out + str.slice(lastIndex)
        }
        // apart from `url()`, strings can be used for `@import` (but why?!)
        return replaceSeries(replacedUrls,
            /@import\s*["']([^"'\n]*?)["']/gi,
            (_, url) => this.loadHref(url, href, parents)
                .then(url => `@import "${url}"`))
    }
    // find & replace all possible relative paths for all assets without parsing
    replaceString(str, href, parents = []) {
        const assetMap = new Map()
        const urls = this.assets.map(asset => {
            // do not replace references to the file itself
            if (asset.href === href) return
            // href was decoded and resolved when parsing the manifest
            const relative = pathRelative(pathDirname(href), asset.href)
            const relativeEnc = encodeURI(relative)
            const rootRelative = '/' + asset.href
            const rootRelativeEnc = encodeURI(rootRelative)
            const set = new Set([relative, relativeEnc, rootRelative, rootRelativeEnc])
            for (const url of set) assetMap.set(url, asset)
            return Array.from(set)
        }).flat().filter(x => x)
        if (!urls.length) return str
        const regex = new RegExp(urls.map(regexEscape).join('|'), 'g')
        return replaceSeries(str, regex, async match =>
            this.loadItem(assetMap.get(match.replace(/^\//, '')),
                parents.concat(href)))
    }
    unloadItem(item) {
        this.unref(item?.href)
    }
    destroy() {
        for (const url of this.#cache.values()) URL.revokeObjectURL(url)
        this.#cache.clear()
        this.#children.clear()
        this.#refCount.clear()
        this.#pending.clear()
    }
}

const getHTMLFragment = (doc, id) => doc.getElementById(id)
    ?? doc.querySelector(`[name="${CSS.escape(id)}"]`)

const getPageSpread = properties => {
    for (const p of properties) {
        if (p === 'page-spread-left' || p === 'rendition:page-spread-left')
            return 'left'
        if (p === 'page-spread-right' || p === 'rendition:page-spread-right')
            return 'right'
        if (p === 'rendition:page-spread-center') return 'center'
    }
}

const RENDITION_LAYOUT_VALUES = new Set(['pre-paginated', 'reflowable'])
const RENDITION_SPREAD_VALUES = new Set(['none', 'landscape', 'portrait', 'both', 'auto'])
const RENDITION_FLOW_VALUES = new Set(['paginated', 'scrolled-doc', 'scrolled-continuous', 'auto'])

const getSpineRenditionOverrides = properties => {
    const overrides = {}
    for (const p of properties) {
        if (p.startsWith('rendition:layout-')) {
            const val = p.slice('rendition:layout-'.length)
            if (RENDITION_LAYOUT_VALUES.has(val) && overrides.layout === undefined)
                overrides.layout = val
        } else if (p.startsWith('rendition:spread-')) {
            const val = p.slice('rendition:spread-'.length)
            if (RENDITION_SPREAD_VALUES.has(val) && overrides.spread === undefined)
                overrides.spread = val
        } else if (p.startsWith('rendition:flow-')) {
            const val = p.slice('rendition:flow-'.length)
            if (RENDITION_FLOW_VALUES.has(val) && overrides.flow === undefined)
                overrides.flow = val
        }
    }
    return overrides
}

const hasAlignXCenter = properties =>
    properties.includes('rendition:align-x-center')
    || properties.includes('align-x-center')

const getDisplayOptions = doc => {
    if (!doc) return null
    return {
        fixedLayout: getElementText(doc.querySelector('option[name="fixed-layout"]')),
        openToSpread: getElementText(doc.querySelector('option[name="open-to-spread"]')),
    }
}

const DEFAULT_MAX_CONTROL_XML_BYTES = 2 * 1024 * 1024
const xmlTextEncoder = new TextEncoder()

const createControlXmlSizeError = (uri, byteLength, limit) => {
    const err = new Error(`Control XML entry "${uri}" (${byteLength} bytes) exceeds limit (${limit} bytes).`)
    err.code = 'MAX_CONTROL_XML_BYTES_EXCEEDED'
    return err
}

export class EPUB {
    parser = new DOMParser()
    #loader
    #encryption
    #maxControlXmlBytes
    constructor({ loadText, loadBlob, getSize, sha1, maxControlXmlBytes = DEFAULT_MAX_CONTROL_XML_BYTES }) {
        this.loadText = loadText
        this.loadBlob = loadBlob
        this.getSize = getSize
        this.#encryption = new Encryption(deobfuscators(sha1))
        this.#maxControlXmlBytes = maxControlXmlBytes
    }
    async #loadXML(uri) {
        if (typeof this.getSize === 'function') {
            const declaredSize = this.getSize(uri)
            if (typeof declaredSize === 'number' && declaredSize > this.#maxControlXmlBytes) {
                throw createControlXmlSizeError(uri, declaredSize, this.#maxControlXmlBytes)
            }
        }
        const str = await this.loadText(uri)
        if (!str) return null
        if (str.length > this.#maxControlXmlBytes) {
            throw createControlXmlSizeError(uri, str.length, this.#maxControlXmlBytes)
        }
        if (str.length * 3 > this.#maxControlXmlBytes) {
            const byteLength = xmlTextEncoder.encode(str).byteLength
            if (byteLength > this.#maxControlXmlBytes) {
                throw createControlXmlSizeError(uri, byteLength, this.#maxControlXmlBytes)
            }
        }
        const doc = this.parser.parseFromString(str, MIME.XML)
        if (doc.querySelector('parsererror'))
            throw new Error(`XML parsing error: ${uri}
${doc.querySelector('parsererror').innerText}`)
        return doc
    }
    async init() {
        const $container = await this.#loadXML('META-INF/container.xml')
        if (!$container) throw new Error('Failed to load container file')

        const opfs = Array.from(
            $container.getElementsByTagNameNS(NS.CONTAINER, 'rootfile'),
            getAttributes('full-path', 'media-type'))
            .filter(file => file.mediaType === 'application/oebps-package+xml')

        if (!opfs.length) throw new Error('No package document defined in container')
        const opfPath = opfs[0].fullPath
        const opf = await this.#loadXML(opfPath)
        if (!opf) throw new Error('Failed to load package document')

        const $encryption = await this.#loadXML('META-INF/encryption.xml')
        await this.#encryption.init($encryption, opf)

        this.resources = new Resources({
            opf,
            resolveHref: url => resolveURL(url, opfPath),
        })
        this.#loader = new Loader({
            loadText: this.loadText,
            loadBlob: uri => Promise.resolve(this.loadBlob(uri))
                .then(this.#encryption.getDecoder(uri)),
            resources: this.resources,
        })
        this.transformTarget = this.#loader.eventTarget
        this.sections = this.resources.spine.map((spineItem, index) => {
            const { idref, linear, properties = [] } = spineItem
            const rawItem = this.resources.getItemByID(idref)
            if (!rawItem) {
                console.warn(`Could not find item with ID "${idref}" in manifest`)
                return null
            }
            let item = this.resources.resolveFallback(
                rawItem,
                candidate => isSupportedSpineMediaType(candidate.mediaType)
                    && !candidate.properties?.includes('scripted'),
            ) ?? rawItem
            if (!isSupportedSpineMediaType(item.mediaType)) {
                item = this.resources.resolveFallback(
                    rawItem,
                    candidate => isSupportedSpineMediaType(candidate.mediaType),
                ) ?? item
            }
            return {
                id: item.href,
                load: () => this.#loader.loadItem(item),
                unload: () => this.#loader.unloadItem(item),
                createDocument: () => this.loadDocument(item),
                size: this.getSize(item.href),
                cfi: this.resources.cfis[index],
                linear,
                pageSpread: getPageSpread(properties),
                renditionOverrides: getSpineRenditionOverrides(properties),
                alignXCenter: hasAlignXCenter(properties),
                resolveHref: href => resolveURL(href, item.href),
                mediaOverlay: item.mediaOverlay
                    ? this.resources.getItemByID(item.mediaOverlay) : null,
            }
        }).filter(s => s)

        const { navPath, ncxPath } = this.resources
        if (navPath) try {
            const resolve = url => resolveURL(url, navPath)
            const nav = parseNav(await this.#loadXML(navPath), resolve)
            this.toc = nav.toc
            this.pageList = nav.pageList
            this.landmarks = nav.landmarks
        } catch(e) {
            if (e?.code === 'MAX_CONTROL_XML_BYTES_EXCEEDED') throw e
            console.warn(e)
        }
        if (!this.toc && ncxPath) try {
            const resolve = url => resolveURL(url, ncxPath)
            const ncx = parseNCX(await this.#loadXML(ncxPath), resolve)
            this.toc = ncx.toc
            this.pageList = ncx.pageList
        } catch(e) {
            if (e?.code === 'MAX_CONTROL_XML_BYTES_EXCEEDED') throw e
            console.warn(e)
        }
        this.landmarks ??= this.resources.guide

        const { metadata, rendition, media } = getMetadata(opf)
        this.metadata = metadata
        this.rendition = rendition
        this.media = media
        const rawPpd = this.resources.pageProgressionDirection?.trim().toLowerCase()
        if (rawPpd === 'rtl' || rawPpd === 'ltr') {
            this.dir = rawPpd
        } else {
            const primaryLang = Array.isArray(this.metadata?.language)
                ? this.metadata.language[0]
                : this.metadata?.language
            this.dir = isRTLLang(primaryLang) ? 'rtl' : 'ltr'
        }
        const displayOptions = getDisplayOptions(
            await this.#loadXML('META-INF/com.apple.ibooks.display-options.xml')
            ?? await this.#loadXML('META-INF/com.kobobooks.display-options.xml'))
        if (displayOptions) {
            if (displayOptions.fixedLayout === 'true')
                this.rendition.layout ??= 'pre-paginated'
            if (displayOptions.openToSpread === 'false') this.sections
                .find(section => section.linear !== 'no').pageSpread ??=
                    this.dir === 'rtl' ? 'left' : 'right'
        }
        const bookRendition = this.rendition ?? {}
        for (const section of this.sections) {
            const overrides = section.renditionOverrides ?? {}
            const effectiveLayout = overrides.layout ?? bookRendition.layout
            const effectiveSpread = overrides.spread ?? bookRendition.spread
            const effectiveFlow = effectiveLayout === 'pre-paginated'
                ? undefined
                : (overrides.flow ?? bookRendition.flow)
            const effective = { ...bookRendition }
            if (effectiveLayout !== undefined) effective.layout = effectiveLayout
            if (effectiveSpread !== undefined) effective.spread = effectiveSpread
            if (effectiveFlow !== undefined) effective.flow = effectiveFlow
            else delete effective.flow
            section.rendition = effective
        }
        return this
    }
    async loadDocument(item) {
        const mime = (item?.mediaType ?? '').split(';')[0].trim().toLowerCase()
        if (RASTER_SPINE_MEDIA_TYPES.has(mime)) {
            return this.parser.parseFromString(
                `<html xmlns="${NS.XHTML}"><head></head><body></body></html>`,
                MIME.XHTML,
            )
        }
        const str = await this.loadText(item.href)
        return this.parser.parseFromString(str, item.mediaType)
    }
    getMediaOverlay() {
        return new MediaOverlay(this, this.#loadXML.bind(this))
    }
    resolveCFI(cfi) {
        return this.resources.resolveCFI(cfi)
    }
    resolveHref(href) {
        const [path, hash] = href.split('#')
        const item = this.resources.getItemByHref(decodeURI(path))
        if (!item) return null
        const index = this.resources.spine.findIndex(({ idref }) => idref === item.id)
        const anchor = hash ? doc => getHTMLFragment(doc, hash) : () => 0
        return { index, anchor }
    }
    splitTOCHref(href) {
        return href?.split('#') ?? []
    }
    getTOCFragment(doc, id) {
        return doc.getElementById(id)
            ?? doc.querySelector(`[name="${CSS.escape(id)}"]`)
    }
    isExternal(uri) {
        return isExternal(uri)
    }
    async getCover() {
        const cover = this.resources?.cover
        return cover?.href
            ? new Blob([await this.loadBlob(cover.href)], { type: cover.mediaType })
            : null
    }
    async getCalibreBookmarks() {
        const txt = await this.loadText('META-INF/calibre_bookmarks.txt')
        const magic = 'encoding=json+base64:'
        if (txt?.startsWith(magic)) {
            const json = atob(txt.slice(magic.length))
            return JSON.parse(json)
        }
    }
    destroy() {
        this.#loader?.destroy()
    }
}
