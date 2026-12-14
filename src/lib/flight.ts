/**
 * A sidebar row flying to where it's listed now: a copy of the row that's leaving starts where it
 * was and moves onto its new row (`data-pull="<to>"`), which fades in under it as it lands. Used
 * when a local pull request moves to GitHub and is listed with the GitHub ones from then on.
 */

/** How long the new row may take to show up (the lists are read again first). */
const WAIT_MS = 1500;
const FLIGHT_MS = 550;

export function flyRow(from: HTMLElement, to: string) {
  const start = from.getBoundingClientRect();
  if (!start.width || !start.height) return;
  const ghost = from.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("data-pull");
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, {
    position: "fixed",
    left: `${start.left}px`,
    top: `${start.top}px`,
    width: `${start.width}px`,
    height: `${start.height}px`,
    margin: "0",
    zIndex: "50",
    pointerEvents: "none",
    background: "var(--bg-raised)",
    boxShadow: "0 8px 24px rgb(0 0 0 / 0.35)",
    transformOrigin: "top left",
  });
  document.body.appendChild(ghost);

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const since = performance.now();
  const land = () => {
    const target = document.querySelector<HTMLElement>(`[data-pull="${CSS.escape(to)}"]`);
    if (!target) {
      if (performance.now() - since < WAIT_MS) return void requestAnimationFrame(land);
      return fadeAway(ghost);
    }
    if (reduced) {
      ghost.remove();
      return;
    }
    target.scrollIntoView({ block: "nearest" });
    const end = target.getBoundingClientRect();
    const [dx, dy] = [end.left - start.left, end.top - start.top];
    const scale = `scale(${end.width / start.width}, ${end.height / start.height})`;
    const flight = ghost.animate(
      [
        { transform: "translate(0, 0)", opacity: 1, offset: 0 },
        { transform: `translate(0, -4px) scale(1.02)`, opacity: 1, offset: 0.15 },
        { transform: `translate(${dx}px, ${dy}px) ${scale}`, opacity: 1, offset: 0.8 },
        { transform: `translate(${dx}px, ${dy}px) ${scale}`, opacity: 0, offset: 1 },
      ],
      { duration: FLIGHT_MS, easing: "cubic-bezier(0.3, 0, 0.2, 1)" },
    );
    target.animate([{ opacity: 0 }, { opacity: 0, offset: 0.7 }, { opacity: 1 }], { duration: FLIGHT_MS });
    const remove = () => ghost.remove();
    flight.finished.then(remove, remove);
  };
  requestAnimationFrame(land);
}

function fadeAway(ghost: HTMLElement) {
  const remove = () => ghost.remove();
  ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200 }).finished.then(remove, remove);
}
