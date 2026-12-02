// Adapted from bilalgursen/liquid-glass, MIT. See vendor/LICENSE and README.md.
// Only the four static navigation icons are painted. Labels, badges and the
// flower stay in the DOM above the lens, so small text is never distorted.
const svgCache = new WeakMap<Element, Map<string, HTMLImageElement>>()

function drawSvg(ctx: CanvasRenderingContext2D, el: SVGSVGElement, color: string, x: number, y: number, w: number, h: number, redraw: () => void) {
  let byColor = svgCache.get(el)
  if (!byColor) svgCache.set(el, (byColor = new Map()))
  let img = byColor.get(color)
  if (!img) {
    const clone = el.cloneNode(true) as SVGSVGElement
    clone.removeAttribute('class')
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', String(w))
    clone.setAttribute('height', String(h))
    clone.style.color = color
    img = new Image()
    img.onload = redraw
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`
    byColor.set(color, img)
  }
  if (img.complete && img.naturalWidth) ctx.drawImage(img, x, y, w, h)
}

export function paintOptions(
  back: CanvasRenderingContext2D,
  front: CanvasRenderingContext2D,
  root: HTMLElement,
  redraw: () => void,
) {
  const origin = root.getBoundingClientRect();
  for (const icon of root.querySelectorAll<SVGSVGElement>(':scope > .fl-dock-item svg')) {
    const rect = icon.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    const color = getComputedStyle(icon).color;
    for (const ctx of [back, front]) {
      drawSvg(ctx, icon, color, rect.left - origin.left, rect.top - origin.top, rect.width, rect.height, redraw);
    }
  }
}
