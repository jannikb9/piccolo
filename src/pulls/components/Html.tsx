import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import {
  CircleCheck,
  CircleDot,
  CircleSlash,
  Maximize2,
} from "lucide-react";
import { Children, cloneElement, isValidElement, useMemo, useRef, useState, type ComponentType, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import rehypeParse from "rehype-parse";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { unified } from "unified";
import { openLink } from "../lib/api";
import { useReference } from "../lib/queries";
import { cn, repoName } from "../lib/utils";
import { useStore } from "../store";
import type { Reference } from "../types";
import { ChecksIcon } from "./Sidebar";
import { mediaOfLink, useMedia } from "./MediaViewer";
import { Tooltip } from "./ui";
import { PullClosed, PullDraft, PullMerged, PullOpen } from "../../components/PullIcons";

/**
 * GitHub's HTML, minus anything that could run or restyle the app, plus what GitHub's own
 * comments use: folded sections and videos.
 */
const schema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "details", "summary", "video", "source"],
  attributes: {
    ...defaultSchema.attributes,
    img: [...(defaultSchema.attributes?.img ?? []), "width", "height"],
    video: ["src", "poster", "width", "height"],
    source: ["src", "type"],
  },
  protocols: { ...defaultSchema.protocols, src: ["https"], poster: ["https"] },
};

const processor = unified().use(rehypeParse, { fragment: true }).use(rehypeSanitize, schema);

/** A link opens in the browser, or in Piccolo when it's to an image or a video (⌘-click: the browser). */
function Link({ href, children }: { href?: string; children?: ReactNode }) {
  const show = useMedia((s) => s.show);
  return (
    <a
      href={href}
      title={href}
      onClick={(e: MouseEvent) => {
        e.preventDefault();
        if (!href) return;
        const media = e.metaKey ? null : mediaOfLink(href);
        if (media) show(media);
        else openLink(href);
      }}
    >
      {children}
    </a>
  );
}

/** A link to a pull request or issue, without a page anchor (not a link to one of its comments). */
const REFERENCE_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/(\d+)\/?$/;

/** Text GitHub writes for a reference ("#12", "owner/repo#12"), as opposed to words someone chose. */
const REFERENCE_TEXT = /^(?:[\w.-]+\/[\w.-]+)?#\d+$/;

const STATES: Record<Reference["state"], { icon: ComponentType<{ size?: number; className?: string }>; color: string; label: string }> = {
  open: { icon: PullOpen, color: "text-add", label: "Open" },
  draft: { icon: PullDraft, color: "text-fg-subtle", label: "Draft" },
  merged: { icon: PullMerged, color: "text-merged", label: "Merged" },
  closed: { icon: PullClosed, color: "text-del", label: "Closed" },
  completed: { icon: CircleCheck, color: "text-merged", label: "Closed as completed" },
  not_planned: { icon: CircleSlash, color: "text-fg-subtle", label: "Closed as not planned" },
};

/**
 * A link to a pull request or issue, shown as GitHub does: its state and title. A pull request
 * opens in Piccolo (⌘-click: on GitHub); an issue on GitHub.
 */
function ReferenceLink({ href, repo, number, children }: { href: string; repo: string; number: number; children?: ReactNode }) {
  const key = `${repo}#${number}`;
  const reference = useReference(key);
  const follow = useStore((s) => s.follow);
  const ref = reference.data;
  // Still loading, or private or gone: the link as written.
  if (!ref) return <Link href={href}>{children}</Link>;
  const state = STATES[ref.state];
  const Icon = ref.kind === "issue" && ref.state === "open" ? CircleDot : state.icon;
  const inApp = ref.kind === "pull";
  return (
    <Tooltip label={`${state.label} ${ref.kind === "pull" ? "pull request" : "issue"}${inApp ? " · ⌘-click opens it on GitHub" : ""}`}>
      <a
        href={href}
        onClick={(e: MouseEvent) => {
          e.preventDefault();
          if (inApp && !e.metaKey) follow(key);
          else openLink(href);
        }}
        className="group/ref -mx-0.5 rounded px-0.5 hover:bg-bg-hover hover:no-underline!"
      >
        <Icon size={14} className={cn("mr-1 inline-block -translate-y-px align-middle", state.color)} />
        <span className="text-fg group-hover/ref:underline">{ref.title}</span>{" "}
        <span className="text-fg-subtle">{String(Children.toArray(children)[0]).startsWith("#") ? `#${number}` : `${repoName(repo)}#${number}`}</span>
        {ref.checks && (
          <span className="ml-1 inline-block -translate-y-px align-middle">
            <ChecksIcon state={ref.checks} />
          </span>
        )}
      </a>
    </Tooltip>
  );
}

/** The image a link holds and nothing else, as GitHub writes every image in a comment. */
function onlyImage(items: ReturnType<typeof Children.toArray>): ReactElement<ImageProps> | null {
  const content = items.filter((item) => typeof item !== "string" || item.trim());
  const [item] = content;
  return content.length === 1 && isValidElement<ImageProps>(item) && item.type === Image ? item : null;
}

/** Whether a link goes to the image it shows: GitHub links each image to itself, signed alike. */
function linksToItself(href: string, src: string | undefined) {
  const path = (url: string) => url.split(/[?#]/)[0];
  return !!src && (path(href) === path(src) || mediaOfLink(href)?.kind === "image");
}

/**
 * A link, or a reference to a pull request or issue when GitHub wrote it as one. An image that
 * links to itself opens in Piccolo; one that links elsewhere (a badge) follows the link.
 */
function Anchor({ href, children }: { href?: string; children?: ReactNode }) {
  const match = href ? REFERENCE_URL.exec(href) : null;
  const items = Children.toArray(children);
  const image = onlyImage(items);
  if (image && href) {
    if (linksToItself(href, image.props.src)) return cloneElement(image, { href });
    return <Link href={href}>{cloneElement(image, { linked: true })}</Link>;
  }
  const text = items.length === 1 && typeof items[0] === "string" ? items[0].trim() : null;
  if (match && text && (REFERENCE_TEXT.test(text) || text === href))
    return (
      <ReferenceLink href={href!} repo={match[1]} number={Number(match[3])}>
        {text}
      </ReferenceLink>
    );
  return <Link href={href}>{children}</Link>;
}

/**
 * The address each upload was first shown from. GitHub signs uploads' addresses anew each time the
 * pull request is fetched (every 30 seconds), and a new address would load the image again and
 * restart a playing video. A signed address lasts a few minutes: when the one kept has run out, the
 * newest replaces it.
 */
const firstSrc = new Map<string, string>();

function useStableSrc(src: string | undefined): [string | undefined, () => boolean] {
  const key = src?.split("?")[0];
  const [, rerender] = useState(0);
  if (!src || !key) return [src, () => false];
  if (!firstSrc.has(key)) firstSrc.set(key, src);
  const kept = firstSrc.get(key)!;
  // Whether a newer address was tried instead of the kept one, which failed.
  const renew = () => {
    if (kept === src) return false;
    firstSrc.set(key, src);
    rerender((n) => n + 1);
    return true;
  };
  return [kept, renew];
}

type ImageProps = {
  src?: string;
  alt?: string;
  width?: number | string;
  height?: number | string;
  /** What the browser opens from the viewer, when the image links to itself. */
  href?: string;
  /** Inside a link to somewhere else, which a click follows instead. */
  linked?: boolean;
};

/** An image in a comment, which a click opens in Piccolo; one that won't load becomes a link to it. */
function Image({ src: latest, alt, width, height, href, linked }: ImageProps) {
  const [failed, setFailed] = useState(false);
  const [src, renew] = useStableSrc(latest);
  const show = useMedia((s) => s.show);
  if (!src) return null;
  if (failed) return <Link href={latest}>{alt || "image"}</Link>;
  return (
    <img
      src={src}
      alt={alt ?? ""}
      width={width}
      height={height}
      loading="lazy"
      onError={() => renew() || setFailed(true)}
      onClick={linked ? undefined : () => show({ kind: "image", src, href: href ?? latest, alt })}
      className={cn("inline-block h-auto max-h-[480px] max-w-full rounded-md align-middle", !linked && "cursor-zoom-in")}
    />
  );
}

/** A video in a comment, which plays here or, expanded, over the whole window. */
function Video({ src: latest, poster }: { src?: string; poster?: string }) {
  const [src, renew] = useStableSrc(latest);
  const show = useMedia((s) => s.show);
  const video = useRef<HTMLVideoElement>(null);
  return (
    <span className="group/video relative inline-block max-w-full align-middle">
      <video
        ref={video}
        src={src}
        poster={poster}
        controls
        preload="metadata"
        playsInline
        onError={renew}
        className="block max-h-[480px] max-w-full rounded-md bg-bg-inset"
      />
      {src && (
        <Tooltip label="Expand">
          <button
            type="button"
            aria-label="Expand"
            onClick={() => {
              const el = video.current;
              const time = el?.currentTime;
              el?.pause();
              show({ kind: "video", src, href: latest, time });
            }}
            className="absolute top-2 right-2 inline-flex size-7 items-center justify-center rounded-md bg-black/60 text-white/80 opacity-0 transition-opacity group-hover/video:opacity-100 hover:text-white focus-visible:opacity-100"
          >
            <Maximize2 size={14} />
          </button>
        </Tooltip>
      )}
    </span>
  );
}

/** Comments are short: a heading is just a bold line. */
const Heading = ({ children }: { children?: ReactNode }) => (
  <p>
    <strong>{children}</strong>
  </p>
);

const components: Partial<Components> = {
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  h5: Heading,
  h6: Heading,
  // Links open in the browser; the app's window never navigates.
  a: ({ href, children }) => <Anchor href={href}>{children}</Anchor>,
  // `Image` itself, so a link around it can tell it's an image.
  img: Image,
  video: ({ src, poster }) => <Video src={src} poster={poster} />,
};

/**
 * A comment or description as GitHub renders it. GitHub's HTML carries what the Markdown can't
 * show here: uploaded images and videos, at addresses signed for the signed-in user (a private
 * repository's uploads load only that way), and links GitHub resolves.
 */
export function Html({ html, className }: { html: string; className?: string }) {
  const content = useMemo(() => {
    const tree = processor.runSync(processor.parse(html));
    return toJsxRuntime(tree, { Fragment, jsx, jsxs, components });
  }, [html]);
  return <div className={cn("markdown selectable", className)}>{content}</div>;
}
