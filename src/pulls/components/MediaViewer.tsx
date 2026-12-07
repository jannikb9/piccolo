import { ExternalLink, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { openLink } from "../lib/api";
import { IconButton } from "./ui";

export type Media = {
  kind: "image" | "video";
  src: string;
  /** What the browser opens: the address as GitHub last signed it. */
  href?: string;
  alt?: string;
  /** Where a video playing in the comment was, to carry on from there. */
  time?: number;
};

export const useMedia = create<{ media: Media | null; show: (media: Media) => void; close: () => void }>()((set) => ({
  media: null,
  show: (media) => set({ media }),
  close: () => set({ media: null }),
}));

/** Images and videos as files: a link to one opens it in Piccolo rather than the browser. */
const MEDIA_FILE = /\.(?:(png|jpe?g|gif|webp|avif|svg)|(mp4|m4v|mov|webm))$/i;

export function mediaOfLink(href: string): Media | null {
  let path: string;
  try {
    path = new URL(href).pathname;
  } catch {
    return null;
  }
  const match = MEDIA_FILE.exec(path);
  if (!match) return null;
  return { kind: match[1] ? "image" : "video", src: href };
}

/** An image or video over the whole window. Escape, or a click beside it, closes it. */
export function MediaViewer() {
  const media = useMedia((s) => s.media);
  const close = useMedia((s) => s.close);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!media) return;
    // First in line, so the app's own shortcuts (J/K, O…) wait until it's closed.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (!(e.target instanceof Node && root.current?.contains(e.target))) {
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [media, close]);

  if (!media) return null;
  return createPortal(
    <div ref={root} role="dialog" aria-modal="true" onClick={close} className="fixed inset-0 z-40 flex items-center justify-center bg-black/85 p-12">
      <div className="absolute top-2 right-2 flex gap-1" onClick={(e) => e.stopPropagation()}>
        <IconButton label="Open in the browser" onClick={() => openLink(media.href ?? media.src)} className="text-white/70 hover:bg-white/10 hover:text-white">
          <ExternalLink size={15} />
        </IconButton>
        <IconButton label="Close · Esc" onClick={close} className="text-white/70 hover:bg-white/10 hover:text-white">
          <X size={16} />
        </IconButton>
      </div>
      {media.kind === "image" ? (
        <img src={media.src} alt={media.alt ?? ""} onClick={(e) => e.stopPropagation()} className="max-h-full max-w-full rounded-md object-contain shadow-2xl" />
      ) : (
        <video
          src={media.src}
          controls
          autoPlay
          playsInline
          onLoadedMetadata={(e) => {
            if (media.time) e.currentTarget.currentTime = media.time;
          }}
          onClick={(e) => e.stopPropagation()}
          className="max-h-full max-w-full rounded-md bg-black shadow-2xl"
        />
      )}
    </div>,
    document.body,
  );
}
