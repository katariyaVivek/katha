export interface OverlayerDrawOptions {
  readonly color?: string;
  readonly width?: number;
  readonly radius?: number;
  readonly writingMode?: string;
}

export type OverlayerDrawFn = (
  rects: DOMRectList | readonly DOMRect[],
  options?: OverlayerDrawOptions,
) => SVGElement;

export class Overlayer {
  readonly element: SVGSVGElement;
  add(
    key: string,
    range: Range | ((root: Node) => Range),
    draw: OverlayerDrawFn,
    options?: OverlayerDrawOptions,
  ): void;
  remove(key: string): void;
  redraw(): void;
  static highlight(
    rects: DOMRectList | readonly DOMRect[],
    options?: OverlayerDrawOptions,
  ): SVGGElement;
  static underline(
    rects: DOMRectList | readonly DOMRect[],
    options?: OverlayerDrawOptions,
  ): SVGGElement;
  static outline(
    rects: DOMRectList | readonly DOMRect[],
    options?: OverlayerDrawOptions,
  ): SVGGElement;
}
