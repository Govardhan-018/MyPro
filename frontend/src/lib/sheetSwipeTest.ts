/** Dispatch a realistic pointer gesture at 390px (jsdom does not lay out boxes). */
export function sheetPointer(target: HTMLElement, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "touch" }, isPrimary: { value: true } });
  target.dispatchEvent(event);
}
export function setSheetTestWidth(viewport: HTMLElement) {
  Object.defineProperty(viewport, "clientWidth", { configurable: true, value: 390 });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
}
