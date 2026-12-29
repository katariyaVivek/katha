export const parseViewport = str => {
    if (typeof str !== 'string') return
    const result = Object.create(null)
    const pairs = str
        .replace(/\s*=\s*/g, '=')
        .split(/[,;\s]+/) // NOTE: technically, only the comma is valid
        .filter(x => x)
        .map(x => x.split('=').map(part => part.trim()))
    for (const [rawKey, value] of pairs) {
        const key = rawKey?.toLowerCase()
        if (key && value !== undefined && value !== '' && !(key in result)) {
            result[key] = value
        }
    }
    return Object.keys(result).length ? result : undefined
}

const parseDimension = value => {
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase()
        if (normalized === 'device-width' || normalized === 'device-height') {
            return normalized
        }
    }
    return parseFloat(value)
}

export const getViewport = (doc, viewport) => {
    // use `viewBox` for SVG
    if (doc.documentElement.localName === 'svg') {
        const [, , width, height] = doc.documentElement
            .getAttribute('viewBox')?.split(/\s/) ?? []
        return { width, height }
    }

    // get `viewport` `meta` element
    const meta = parseViewport(doc.querySelector('meta[name="viewport"]')
        ?.getAttribute('content'))
    if (meta) return meta

    // fallback to book's viewport
    if (typeof viewport === 'string') {
        const parsed = parseViewport(viewport)
        if (parsed) return parsed
    }
    if (viewport?.width && viewport.height) return viewport

    // if no viewport (possibly with image directly in spine), get image size
    const img = doc.querySelector('img')
    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        return { width: img.naturalWidth, height: img.naturalHeight }
    }

    // just show *something*, i guess...
    console.warn(new Error('Missing viewport properties'))
    return { width: 1000, height: 2000 }
}

const DEFAULT_FRAME_TITLE = 'Book content'
const normalizeFrameTitle = title =>
    typeof title === 'string' && title.trim().length > 0
        ? title.trim()
        : DEFAULT_FRAME_TITLE

export class FixedLayout extends HTMLElement {
    static observedAttributes = ['zoom']
    #root = this.attachShadow({ mode: 'closed' })
    #observer = new ResizeObserver(() => this.#render())
    #spreads
    #index = -1
    #pendingSpreadIndex = -1
    #pendingSpreadPromise = null
    defaultViewport
    spread
    #portrait = false
    #left
    #right
    #center
    #side
    #zoom
    #frameTitle = DEFAULT_FRAME_TITLE
    constructor() {
        super()

        const sheet = new CSSStyleSheet()
        this.#root.adoptedStyleSheets = [sheet]
        sheet.replaceSync(`:host {
            width: 100%;
            height: 100%;
            display: flex;
            justify-content: center;
            align-items: center;
            overflow: auto;
        }`)

        this.#observer.observe(this)
    }
    attributeChangedCallback(name, _, value) {
        switch (name) {
            case 'zoom':
                this.#zoom = value !== 'fit-width' && value !== 'fit-page'
                    ? parseFloat(value) : value
                this.#render()
                break
        }
    }
    async #createFrame({ index, src: srcOption }) {
        const srcOptionIsString = typeof srcOption === 'string'
        const src = srcOptionIsString ? srcOption : srcOption?.src
        const onZoom = srcOptionIsString ? null : srcOption?.onZoom
        const element = document.createElement('div')
        element.setAttribute('dir', 'ltr')
        const iframe = document.createElement('iframe')
        element.append(iframe)
        Object.assign(iframe.style, {
            border: '0',
            display: 'none',
            overflow: 'hidden',
        })
        // `allow-scripts` is needed for events because of WebKit bug
        // https://bugs.webkit.org/show_bug.cgi?id=218086
        iframe.setAttribute('sandbox', 'allow-same-origin allow-scripts')
        iframe.setAttribute('scrolling', 'no')
        iframe.setAttribute('part', 'filter')
        iframe.setAttribute('title', this.#frameTitle)
        if (typeof index === 'number') {
            iframe.setAttribute('data-section-index', String(index))
        }
        this.#root.append(element)
        if (!src) return { index, blank: true, element, iframe }
        return new Promise(resolve => {
            iframe.addEventListener('load', async () => {
                const doc = iframe.contentDocument
                const img = doc?.querySelector('img')
                if (img && !img.complete) {
                    await new Promise(done => {
                        img.addEventListener('load', done, { once: true })
                        img.addEventListener('error', done, { once: true })
                    })
                }
                this.dispatchEvent(new CustomEvent('load', { detail: { doc, index } }))
                const { width, height } = getViewport(doc, this.defaultViewport)
                resolve({
                    index,
                    element, iframe,
                    width: parseDimension(width),
                    height: parseDimension(height),
                    onZoom,
                })
            }, { once: true })
            iframe.src = src
        })
    }
    #render(side = this.#side) {
        if (!side) return
        const resolvedSide = this.#center ? 'center'
            : this.#left?.blank ? 'right'
            : this.#right?.blank ? 'left'
            : side
        this.#side = resolvedSide
        const left = this.#left ?? {}
        const right = this.#center ?? this.#right ?? {}
        const target = resolvedSide === 'left' ? left : right
        const rect = this.getBoundingClientRect()
        const width = this.clientWidth > 0 ? this.clientWidth : rect.width
        const height = this.clientHeight > 0 ? this.clientHeight : rect.height
        const resolveDim = dim => {
            if (dim === 'device-width') return width
            if (dim === 'device-height') return height
            return dim
        }
        const leftWidth = resolveDim(left.width)
        const leftHeight = resolveDim(left.height)
        const rightWidth = resolveDim(right.width)
        const rightHeight = resolveDim(right.height)
        const targetWidth = resolveDim(target.width)
        const targetHeight = resolveDim(target.height)
        const portrait = this.spread !== 'both' && this.spread !== 'portrait'
            && height > width
        this.#portrait = portrait
        const blankWidth = leftWidth ?? rightWidth ?? 0
        const blankHeight = leftHeight ?? rightHeight ?? 0

        const scale = typeof this.#zoom === 'number' && !isNaN(this.#zoom)
            ? this.#zoom
            : (this.#zoom === 'fit-width'
                ? (portrait || this.#center
                    ? width / (targetWidth ?? blankWidth)
                    : width / ((leftWidth ?? blankWidth) + (rightWidth ?? blankWidth)))
                : (portrait || this.#center
                    ? Math.min(
                        width / (targetWidth ?? blankWidth),
                        height / (targetHeight ?? blankHeight))
                    : Math.min(
                        width / ((leftWidth ?? blankWidth) + (rightWidth ?? blankWidth)),
                        height / Math.max(
                            leftHeight ?? blankHeight,
                            rightHeight ?? blankHeight)))
            ) || 1

        const transform = frame => {
            let { element, iframe, width, height, blank, onZoom } = frame
            if (!iframe) return
            width = resolveDim(width)
            height = resolveDim(height)
            if (onZoom) onZoom({ doc: frame.iframe.contentDocument, scale })
            const iframeScale = onZoom ? scale : 1
            Object.assign(iframe.style, {
                width: `${width * iframeScale}px`,
                height: `${height * iframeScale}px`,
                transform: onZoom ? 'none' : `scale(${scale})`,
                transformOrigin: 'top left',
                display: blank ? 'none' : 'block',
            })
            Object.assign(element.style, {
                width: `${(width ?? blankWidth) * scale}px`,
                height: `${(height ?? blankHeight) * scale}px`,
                overflow: 'hidden',
                display: 'block',
                flexShrink: '0',
                marginBlock: 'auto',
            })
            if (portrait && frame !== target) {
                element.style.display = 'none'
            }
        }
        if (this.#center) {
            transform(this.#center)
        } else {
            transform(left)
            transform(right)
        }
    }
    async #showSpread({ left, right, center, side }) {
        this.#root.replaceChildren()
        this.#left = null
        this.#right = null
        this.#center = null
        if (center) {
            this.#center = await this.#createFrame(center)
            this.#side = 'center'
            this.#render()
        } else {
            this.#left = await this.#createFrame(left)
            this.#right = await this.#createFrame(right)
            this.#side = this.#left.blank ? 'right'
                : this.#right.blank ? 'left' : side
            this.#render()
        }
    }
    #goLeft() {
        if (this.#center || this.#left?.blank) return
        if (this.#portrait && this.#left?.element?.style?.display === 'none') {
            this.#side = 'left'
            this.#render()
            this.#reportLocation('page')
            return true
        }
    }
    #goRight() {
        if (this.#center || this.#right?.blank) return
        if (this.#portrait && this.#right?.element?.style?.display === 'none') {
            this.#side = 'right'
            this.#render()
            this.#reportLocation('page')
            return true
        }
    }
    open(book) {
        this.book = book
        const { rendition } = book
        this.spread = rendition?.spread
        this.defaultViewport = rendition?.viewport

        const rtl = book.dir === 'rtl'
        const ltr = !rtl
        this.rtl = rtl

        const isFixedSection = section =>
            (section?.rendition?.layout ?? section?.renditionOverrides?.layout ?? rendition?.layout) === 'pre-paginated'
        const hasMixedLayout = book.sections.some(s => !isFixedSection(s))
            && book.sections.some(s => isFixedSection(s))

        if (!hasMixedLayout && rendition?.spread === 'none') {
            this.#spreads = book.sections.map(section => ({ center: section }))
            return
        }

        const spreads = []
        let needBreak = true
        for (let i = 0; i < book.sections.length; i++) {
            const section = book.sections[i]
            if (hasMixedLayout && !isFixedSection(section)) {
                needBreak = true
                continue
            }
            const sectionSpread = section?.rendition?.spread ?? section?.renditionOverrides?.spread ?? rendition?.spread
            const { pageSpread } = section
            const getLast = () => {
                if (needBreak || spreads.length === 0) {
                    const spread = {}
                    spreads.push(spread)
                    needBreak = false
                    return spread
                }
                return spreads[spreads.length - 1]
            }
            const newSpread = () => {
                const spread = {}
                spreads.push(spread)
                needBreak = false
                return spread
            }
            const last = getLast()
            const isEmpty = !last.left && !last.right && !last.center
            if (sectionSpread === 'none' || pageSpread === 'center') {
                const spread = isEmpty ? last : newSpread()
                spread.center = section
                needBreak = true
            }
            else if (pageSpread === 'left') {
                const spread = !isEmpty && (last.center || last.left || (ltr && i)) ? newSpread() : last
                spread.left = section
            }
            else if (pageSpread === 'right') {
                const spread = !isEmpty && (last.center || last.right || (rtl && i)) ? newSpread() : last
                spread.right = section
            }
            else if (ltr) {
                if (!isEmpty && (last.center || last.right)) newSpread().left = section
                else if (last.left || (!i && isEmpty)) last.right = section
                else last.left = section
            }
            else {
                if (!isEmpty && (last.center || last.left)) newSpread().right = section
                else if (last.right || (!i && isEmpty)) last.left = section
                else last.right = section
            }
        }
        this.#spreads = spreads.length ? spreads : [{}]
    }
    get index() {
        const spread = this.#spreads[this.#index]
        const section = spread?.center ?? (this.#side === 'left'
            ? spread.left ?? spread.right : spread.right ?? spread.left)
        return this.book.sections.indexOf(section)
    }
    #reportLocation(reason) {
        this.dispatchEvent(new CustomEvent('relocate', { detail:
            { reason, range: null, index: this.index, fraction: 0, size: 1 } }))
    }
    getSpreadOf(section) {
        const spreads = this.#spreads
        for (let index = 0; index < spreads.length; index++) {
            const { left, right, center } = spreads[index]
            if (left === section) return { index, side: 'left' }
            if (right === section) return { index, side: 'right' }
            if (center === section) return { index, side: 'center' }
        }
    }
    async goToSpread(index, side, reason) {
        if (index < 0 || index > this.#spreads.length - 1) return
        if (index === this.#index) {
            if (this.#pendingSpreadIndex === index && this.#pendingSpreadPromise) {
                await this.#pendingSpreadPromise
            }
            const prevSide = this.#side
            this.#render(side)
            if (this.#side !== prevSide) {
                this.#reportLocation(reason)
            }
            return
        }
        this.#index = index
        const spread = this.#spreads[index]
        const loadSpread = async () => {
            if (spread.center) {
                const sectionIdx = this.book.sections.indexOf(spread.center)
                const src = await spread.center?.load?.()
                await this.#showSpread({ center: { index: sectionIdx, src } })
            } else {
                const indexL = this.book.sections.indexOf(spread.left)
                const indexR = this.book.sections.indexOf(spread.right)
                const srcL = await spread.left?.load?.()
                const srcR = await spread.right?.load?.()
                const left = { index: indexL, src: srcL }
                const right = { index: indexR, src: srcR }
                await this.#showSpread({ left, right, side })
            }
        }
        const pending = loadSpread()
        this.#pendingSpreadIndex = index
        this.#pendingSpreadPromise = pending
        try {
            await pending
        } finally {
            if (this.#pendingSpreadPromise === pending) {
                this.#pendingSpreadPromise = null
                this.#pendingSpreadIndex = -1
            }
        }
        this.#reportLocation(reason)
    }
    async select(target) {
        await this.goTo(target)
        // TODO
    }
    async goTo(target) {
        const { book } = this
        const resolved = await target
        const section = book.sections[resolved.index]
        if (!section) return
        const found = this.getSpreadOf(section)
        if (!found) return
        await this.goToSpread(found.index, found.side)
    }
    canStepWithinSpread(dir) {
        if (!this.#portrait || this.#center) return false
        const goingLeft = (this.rtl && dir > 0) || (!this.rtl && dir < 0)
        if (goingLeft) {
            return Boolean(!this.#left?.blank && this.#left?.element?.style?.display === 'none')
        }
        return Boolean(!this.#right?.blank && this.#right?.element?.style?.display === 'none')
    }
    getCurrentSpreadSectionRange() {
        const spread = this.#spreads?.[this.#index]
        if (!spread) return null
        const indices = [spread.left, spread.right, spread.center]
            .filter(Boolean)
            .map(s => this.book.sections.indexOf(s))
            .filter(i => i >= 0)
        if (indices.length === 0) return null
        return {
            firstIndex: Math.min(...indices),
            lastIndex: Math.max(...indices),
        }
    }
    async next() {
        const s = this.rtl ? this.#goLeft() : this.#goRight()
        if (!s) return this.goToSpread(this.#index + 1, this.rtl ? 'right' : 'left', 'page')
    }
    async prev() {
        const s = this.rtl ? this.#goRight() : this.#goLeft()
        if (!s) return this.goToSpread(this.#index - 1, this.rtl ? 'left' : 'right', 'page')
    }
    setFrameTitle(title) {
        this.#frameTitle = normalizeFrameTitle(title)
        const frames = new Set([
            this.#left?.iframe,
            this.#right?.iframe,
            this.#center?.iframe,
            ...this.#root.querySelectorAll('iframe'),
        ])
        for (const iframe of frames) {
            iframe?.setAttribute('title', this.#frameTitle)
        }
    }
    scrollRangeIntoView(sectionIndex, range, { instant = false } = {}) {
        if (!range) return false
        const frames = [this.#left, this.#right, this.#center]
        const frame = frames.find(f => f && !f.blank && f.index === sectionIndex && f.iframe)
        if (!frame?.iframe) return false

        const rect = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null
        if (
            !rect ||
            !Number.isFinite(rect.top) ||
            !Number.isFinite(rect.left) ||
            !Number.isFinite(rect.width) ||
            !Number.isFinite(rect.height) ||
            (rect.width <= 0 && rect.height <= 0)
        ) return false

        const maxScrollY = Math.max(0, this.scrollHeight - this.clientHeight)
        const maxScrollX = Math.max(0, this.scrollWidth - this.clientWidth)
        if (maxScrollY <= 0 && maxScrollX <= 0) return false

        const hostRect = this.getBoundingClientRect()
        const iframeRect = frame.iframe.getBoundingClientRect()
        const scaleX = iframeRect.width / Math.max(1, frame.iframe.offsetWidth || 1)
        const scaleY = iframeRect.height / Math.max(1, frame.iframe.offsetHeight || 1)

        const top = this.scrollTop + (iframeRect.top - hostRect.top) + rect.top * scaleY
        const bottom = this.scrollTop + (iframeRect.top - hostRect.top) + rect.bottom * scaleY
        const left = this.scrollLeft + (iframeRect.left - hostRect.left) + rect.left * scaleX
        const right = this.scrollLeft + (iframeRect.left - hostRect.left) + rect.right * scaleX

        const padY = Math.min(32, Math.round(this.clientHeight * 0.1))
        const padX = Math.min(32, Math.round(this.clientWidth * 0.1))
        const inViewY = maxScrollY <= 0 || (top >= this.scrollTop + padY && bottom <= this.scrollTop + this.clientHeight - padY)
        const inViewX = maxScrollX <= 0 || (left >= this.scrollLeft + padX && right <= this.scrollLeft + this.clientWidth - padX)
        if (inViewY && inViewX) return false

        const nextTop = inViewY
            ? this.scrollTop
            : Math.max(0, Math.min(maxScrollY, top - Math.round(this.clientHeight * 0.25)))
        const nextLeft = inViewX
            ? this.scrollLeft
            : Math.max(0, Math.min(maxScrollX, left - Math.round(this.clientWidth * 0.25)))

        const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false
        const behavior = instant || reducedMotion ? 'instant' : 'smooth'
        if (typeof this.scrollTo === 'function') {
            this.scrollTo({ top: nextTop, left: nextLeft, behavior })
        } else {
            this.scrollTop = nextTop
            this.scrollLeft = nextLeft
        }
        return true
    }
    getContents() {
        const frames = [this.#left, this.#right, this.#center]
            .filter(f => f && !f.blank && f.iframe?.contentDocument)
        if (frames.length > 0) {
            return frames.map(f => ({
                index: f.index,
                doc: f.iframe.contentDocument,
            }))
        }
        return Array.from(this.#root.querySelectorAll('iframe'), frame => ({
            index: frame.dataset?.sectionIndex != null ? Number(frame.dataset.sectionIndex) : undefined,
            doc: frame.contentDocument,
        }))
    }
    destroy() {
        this.#observer.unobserve(this)
        const spread = this.#spreads?.[this.#index]
        if (spread) {
            spread.center?.unload?.()
            spread.left?.unload?.()
            spread.right?.unload?.()
        }
        this.#left = null
        this.#right = null
        this.#center = null
        this.#root.replaceChildren()
    }
}

customElements.define('foliate-fxl', FixedLayout)
