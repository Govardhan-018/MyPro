import { Component, createRef, type ReactNode } from "react";
import { motionTiming } from "../../lib/motion";
import { prefersReducedMotion } from "../ui";

type Positions = Map<string, number>;

/** Snapshot live positions before React commits. After a delete or reorder,
 * invert the displacement and animate back to the natural layout. Grid-row
 * expansion itself uses CSS, so neighbouring cards already move together. */
export class ScheduleMotionList extends Component<{ children: ReactNode }> {
  private root = createRef<HTMLDivElement>();
  private animations = new Map<HTMLElement, Animation>();

  private canAnimate() {
    return typeof this.root.current?.animate === "function" && !prefersReducedMotion();
  }

  private elements() {
    return Array.from(
      this.root.current?.querySelectorAll<HTMLElement>("[data-sched-motion-id]") ?? [],
    );
  }

  private positions(): Positions {
    const root = this.root.current;
    if (!root) return new Map();
    const top = root.getBoundingClientRect().top;
    return new Map(
      this.elements().map((el) => [
        el.dataset.schedMotionId!,
        el.getBoundingClientRect().top - top,
      ]),
    );
  }

  private cancel() {
    this.animations.forEach((animation) => animation.cancel());
    this.animations.clear();
  }

  private animate(
    el: HTMLElement,
    frames: Keyframe[],
    timing: ReturnType<typeof motionTiming>,
    delay = 0,
  ) {
    if (typeof el.animate !== "function") return;
    const animation = el.animate(frames, { ...timing, delay, fill: "backwards" });
    this.animations.set(el, animation);
    animation.onfinish = () => {
      if (this.animations.get(el) === animation) this.animations.delete(el);
    };
  }

  componentDidMount() {
    if (!this.canAnimate()) return;
    const timing = motionTiming(this.root.current!);
    const stagger =
      parseFloat(getComputedStyle(this.root.current!).getPropertyValue("--motion-stagger")) || 35;
    this.elements()
      .filter((el) => el.matches(".sched-row"))
      .slice(0, 5)
      .forEach((el, i) => {
        this.animate(
          el,
          [
            { opacity: 0, transform: "translateY(6px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          timing,
          i * stagger,
        );
      });
  }

  shouldComponentUpdate(next: { children: ReactNode }) {
    return next.children !== this.props.children;
  }

  getSnapshotBeforeUpdate() {
    return this.canAnimate() ? this.positions() : new Map<string, number>();
  }

  componentDidUpdate(_props: { children: ReactNode }, _state: unknown, before: Positions) {
    // Snapshot was captured while the previous animation was still running:
    // rapid interactions begin at the current visual location, not its target.
    this.cancel();
    if (!this.canAnimate()) return;
    const after = this.positions();
    const timing = motionTiming(this.root.current!);
    const moves = this.elements().map((el) => {
      const id = el.dataset.schedMotionId!;
      return { el, delta: before.has(id) ? before.get(id)! - after.get(id)! : 0 };
    });
    moves.forEach(({ el, delta }) => {
      if (!before.has(el.dataset.schedMotionId!)) this.animate(el,[{opacity:0,transform:"translateY(6px)"},{opacity:1,transform:"none"}],timing);
      else if (Math.abs(delta) >= 1)
        this.animate(
          el,
          [{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }],
          timing,
        );
    });
  }

  componentWillUnmount() {
    this.cancel();
  }

  render() {
    return <div ref={this.root}>{this.props.children}</div>;
  }
}
