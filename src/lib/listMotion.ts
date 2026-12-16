import { useEffect, type RefObject } from "react";

/**
 * A list that moves as one. When its rows change (one leaves, arrives, or moves to another section),
 * everything slides from where it was to where it is now: the gap closes, the slot opens, and a row
 * that moved travels between them, raised over the others, and is tinted for a moment where it
 * lands. One that goes where it can't be seen (a collapsed section, or out of view) fades out where
 * it was, and the count of the section that took it pulses. A section opens and closes from its
 * header, the same way in both directions: its rows are wiped in or out as one, fading, at the pace
 * what's below it slides. Only what's in view moves: a section longer than the list opens over the
 * list's height, not its own, and what's below it leaves and comes back at the list's edge, so a long
 * section takes as long, and looks the same, as a short one. The list never scrolls for it.
 *
 * What moves is marked `data-motion="<key>"`, unique in the list: rows (`motionRow`), and what
 * stands between them, such as section headers. A header's count is marked `data-motion-count`, a
 * collapsed section `data-collapsed`, and what it hides then, right after its header,
 * `data-motion-body`. A change of `data-motion-view` on the list (another filter,
 * say) shows at once, as another list would.
 */
export function useListMotion(list: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    let places = measure(el);
    let scrolled = el.scrollTop;
    // With its scrollbar, which comes and goes as sections open and close.
    let width = el.offsetWidth;
    let view = el.dataset.motionView;
    // The scroll position before a change: the change itself may scroll the list, when it gets shorter.
    const onScroll = () => void (scrolled = el.scrollTop);
    const observer = new MutationObserver((records) => {
      const [before, from] = [places, scrolled];
      places = measure(el);
      scrolled = el.scrollTop;
      const same = width === el.offsetWidth && view === el.dataset.motionView;
      width = el.offsetWidth;
      view = el.dataset.motionView;
      if (!same || before.size === 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      move(el, before, places, from, scrolled, removedFrom(records), opened(records));
      unfold(el, records);
      fold(el, records);
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, [list]);
}

/** Marks a row of a moving list. */
export const motionRow = (key: string) => ({ "data-motion": key, "data-motion-row": "" });

/**
 * Rows that leave as another: the key each one becomes, such as a local pull request's GitHub one.
 * The new row then starts where the old one was. Written as the list renders.
 */
export const successors = new Map<string, string>();

const SLIDE_MS = 260;
const FADE_OUT_MS = 140;
const FADE_IN_MS = 180;
const TINT_MS = 900;
const EASING = "cubic-bezier(0.2, 0, 0, 1)";

/** Where something is in the list's content (so scrolling doesn't change it), without the slide it's in. */
type Place = { node: HTMLElement; top: number; left: number; width: number; height: number; shift: number; count: number | null };

/** The slide each element is in, or was in last: how far from its place it starts and ends. */
const slides = new WeakMap<Element, { animation: Animation; by: number; to: number }>();

/** How far from its place an element is right now, in its slide. Also for one taken out of the list since. */
function shiftOf(node: Element) {
  const slide = slides.get(node);
  const progress = slide?.animation.effect?.getComputedTiming().progress;
  return slide && progress != null ? slide.by + (slide.to - slide.by) * progress : 0;
}

function measure(list: HTMLElement) {
  const frame = list.getBoundingClientRect();
  const places = new Map<string, Place>();
  for (const node of list.querySelectorAll<HTMLElement>("[data-motion]")) {
    const rect = node.getBoundingClientRect();
    const shift = shiftOf(node);
    const count = node.querySelector("[data-motion-count]")?.textContent;
    places.set(node.dataset.motion!, {
      node,
      top: rect.top - frame.top + list.scrollTop - shift,
      left: rect.left - frame.left,
      width: rect.width,
      height: rect.height,
      shift,
      count: count == null ? null : Number(count),
    });
  }
  return places;
}

/** What each removed node was taken out of. */
function removedFrom(records: MutationRecord[]) {
  const parents = new Map<Node, Node>();
  for (const record of records) for (const node of record.removedNodes) parents.set(node, record.target);
  return parents;
}

/** The bodies of sections that were opened. */
function opened(records: MutationRecord[]) {
  return records.flatMap((record) => [...record.addedNodes].filter((node) => isBody(node) && node.isConnected));
}

function move(
  list: HTMLElement,
  before: Map<string, Place>,
  after: Map<string, Place>,
  from: number,
  to: number,
  removed: Map<Node, Node>,
  unfolded: Node[],
) {
  const height = list.clientHeight;
  const seen = (place: Place, scroll: number) => place.top + place.height > scroll && place.top < scroll + height;
  const predecessor = new Map([...successors].map(([was, is]) => [is, was]));
  const leaving: Place[] = [];
  const sliding: { place: Place; by: number; end: number; moved: boolean }[] = [];
  const entering: Place[] = [];
  const taken = new Set<string>();

  for (const [key, place] of after) {
    const was = before.has(key) ? key : predecessor.get(key);
    const old = was === undefined ? undefined : before.get(was);
    if (!old) {
      // The rows of a section that was opened come with it (`unfold`), not one by one.
      if (seen(place, to) && !unfolded.some((body) => body.contains(place.node))) entering.push(place);
      continue;
    }
    taken.add(was!);
    // Where it was on screen, less where it is now.
    const by = old.top - from - (place.top - to);
    if (old.node === place.node) {
      if (Math.abs(by) < 0.5) continue;
      // From and to the list's edge at most: beyond it nothing shows, and the way there would only
      // make what does show faster.
      const top = place.top - to;
      const within = (y: number) => Math.min(Math.max(y, -place.height), height) - top;
      const [start, end] = [within(top + by + place.shift), within(top)];
      if (Math.abs(start - end) >= 0.5) sliding.push({ place, by: start, end, moved: false });
    } else if (seen(old, from) && seen(place, to)) sliding.push({ place, by: by + shiftOf(old.node), end: 0, moved: true });
    else if (seen(place, to)) entering.push(place);
    else if (seen(old, from)) leaving.push(old);
  }
  for (const [key, old] of before) if (!taken.has(key) && !after.has(key) && seen(old, from)) leaving.push(old);

  const colors = getComputedStyle(list);
  const tint = colors.getPropertyValue("--accent-soft");
  let wait = 0;
  for (const old of leaving) if (fadeOut(list, old, removed)) wait = FADE_OUT_MS - 40;

  for (const { place, by, end, moved } of sliding) {
    const { node } = place;
    const duration = moved ? Math.min(460, Math.max(280, 200 + Math.abs(by) * 0.35)) : SLIDE_MS;
    slides.get(node)?.animation.cancel();
    const slide = node.animate([{ transform: `translateY(${by}px)` }, { transform: end ? `translateY(${end}px)` : "none" }], { duration, delay: wait, easing: EASING, fill: "backwards" });
    slides.set(node, { animation: slide, by, to: end });
    if (!moved) continue;
    // Raised over the rows it passes, then tinted where it lands.
    const surface = node.querySelector<HTMLElement>("[data-pull]") ?? node;
    const own = getComputedStyle(surface).backgroundColor;
    const background = /^rgba\(.*, 0\)$|^transparent$/.test(own) ? colors.getPropertyValue("--bg-hover") : own;
    const raised = { backgroundColor: background, boxShadow: `0 0 0 1px ${colors.getPropertyValue("--border")}` };
    node.style.zIndex = "2";
    surface.animate([raised, raised], { duration: duration + wait });
    const settle = () => void (node.style.zIndex = "");
    slide.finished.then(() => {
      settle();
      surface.animate([{ backgroundColor: tint, offset: 0 }], { duration: TINT_MS, easing: "ease-out" });
    }, settle);
  }

  for (const { node } of entering) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_IN_MS, delay: wait + 80, easing: "ease-out", fill: "backwards" });

  // A section that took a row nobody saw arrive says so with its count.
  const arrived = [...entering, ...sliding.filter((s) => s.moved).map((s) => s.place)].map((place) => place.node);
  for (const [key, place] of after) {
    const old = before.get(key);
    if (place.count == null || old?.count == null || place.count <= old.count) continue;
    const section = place.node.closest("section");
    if (section && arrived.some((node) => node !== place.node && section.contains(node))) continue;
    place.node
      .querySelector("[data-motion-count]")
      ?.animate([{ transform: "scale(1)" }, { transform: "scale(1.3)", backgroundColor: tint }, { transform: "scale(1)" }], { duration: 400, easing: "ease-out" });
  }
}

/** The bodies of closed sections that are still closing, by section. */
const folding = new WeakMap<Element, HTMLElement>();

const isBody = (node: Node): node is HTMLElement => node instanceof HTMLElement && node.hasAttribute("data-motion-body");

/** How much of the list shows below a section's header: what its body opens into, or closes from. */
function roomBelow(list: HTMLElement, header: Element) {
  return list.getBoundingClientRect().top + list.clientHeight - header.getBoundingClientRect().bottom;
}

/** Reveals the body of a section that was opened, down from its header, as far as it shows. */
function unfold(list: HTMLElement, records: MutationRecord[]) {
  for (const { target, addedNodes } of records)
    for (const body of addedNodes) {
      if (!isBody(body) || !body.isConnected) continue;
      folding.get(target as Element)?.remove();
      const header = (target as Element).firstElementChild;
      const height = body.offsetHeight;
      const shown = Math.min(height, header ? roomBelow(list, header) : height);
      if (shown <= 0) continue;
      const opening = [
        { clipPath: `inset(0 0 ${height}px 0)`, opacity: 0 },
        { clipPath: `inset(0 0 ${height - shown}px 0)`, opacity: 1 },
      ];
      body.animate(opening, { duration: SLIDE_MS, easing: EASING });
    }
}

/**
 * Closes the body of a section that was collapsed up to its header, as it opened: with the node
 * itself, which nothing else holds any more, cut off at the end of what's in view, not to keep the
 * list longer.
 */
function fold(list: HTMLElement, records: MutationRecord[]) {
  for (const { target: section, removedNodes } of records)
    for (const body of removedNodes) {
      if (!isBody(body) || body.isConnected || !(section instanceof HTMLElement) || !section.isConnected || !section.hasAttribute("data-collapsed")) continue;
      const header = section.firstElementChild;
      if (!header) continue;
      // The header slides too when the list, now shorter, had to scroll: the body stays with it.
      const by = shiftOf(header);
      const frame = list.getBoundingClientRect();
      const rect = header.getBoundingClientRect();
      const left = rect.left - frame.left;
      const top = rect.bottom - frame.top + list.scrollTop - by;
      const room = roomBelow(list, header);
      if (room <= 0) continue;
      retire(body);
      Object.assign(body.style, { position: "absolute", top: `${top}px`, left: `${left}px`, width: `${rect.width}px`, maxHeight: `${room}px`, overflow: "hidden", pointerEvents: "none" });
      list.appendChild(body);
      folding.set(section, body);
      const remove = () => body.remove();
      const closing = [
        { height: `${Math.min(body.scrollHeight, room)}px`, opacity: 1, transform: `translateY(${by}px)` },
        { height: "0px", opacity: 0, transform: "none" },
      ];
      body.animate(closing, { duration: SLIDE_MS, easing: EASING, fill: "forwards" }).finished.then(remove, remove);
    }
}

/** Makes a node that left the list, shown a moment longer, nothing to find or use in it. */
function retire(node: HTMLElement) {
  for (const el of [node, ...node.querySelectorAll("[data-motion], [data-pull]")]) {
    el.removeAttribute("data-motion");
    el.removeAttribute("data-motion-body");
    el.removeAttribute("data-pull");
  }
  node.setAttribute("aria-hidden", "true");
  node.inert = true;
}

/**
 * Fades a row that left out where it was, with the node itself, which nothing else holds any more.
 * Not one whose section was collapsed (`fold` closes over them), nor one past the list's new
 * end, which would keep the list longer for a moment. Says whether it does.
 */
function fadeOut(list: HTMLElement, old: Place, removed: Map<Node, Node>) {
  const { node } = old;
  if (!node.hasAttribute("data-motion-row") || node.isConnected) return false;
  let top: Node = node;
  while (!removed.has(top) && top.parentNode) top = top.parentNode;
  const parent = removed.get(top);
  if (!(parent instanceof Element) || parent.closest("[data-collapsed]")) return false;
  if (old.top + old.height > list.scrollHeight) return false;
  retire(node);
  Object.assign(node.style, { position: "absolute", top: `${old.top}px`, left: `${old.left}px`, width: `${old.width}px`, margin: "0", pointerEvents: "none" });
  list.appendChild(node);
  const remove = () => node.remove();
  node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_OUT_MS, fill: "forwards" }).finished.then(remove, remove);
  return true;
}
