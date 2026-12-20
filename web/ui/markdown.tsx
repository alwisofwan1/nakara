import { Link } from "@tanstack/react-router";
import Markdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import {
  refPath,
  remarkConversationRefs,
  splitRefs,
} from "../lib/conversation-refs";

// `c#12` opens that Conversation (#184).
const plugins = [remarkGfm, remarkBreaks, remarkConversationRefs];

// A request's headings sit under the page's own title: h1 becomes h3.
const heading =
  (level: 3 | 4 | 5 | 6) =>
  ({ children }: { children?: React.ReactNode }) => {
    const Tag = `h${level}` as const;
    return <Tag className={`md-h${Math.min(level, 4)}`}>{children}</Tag>;
  };

const components: Components = {
  h1: heading(3),
  h2: heading(4),
  h3: heading(5),
  h4: heading(6),
  h5: heading(6),
  h6: heading(6),
  // Links leave Nakara in a new tab, with no opener and no referrer. One
  // whose URL was dropped as unsafe (javascript:, data:) stays text.
  a: ({ href, children }) =>
    // Nakara's own pages ("/items/12", from a command's answer, #181) open in
    // place, through the router, so a base path is kept.
    href && /^\/(?!\/)/.test(href) ? (
      <Link
        to={href as "/"}
        className="font-semibold text-accent hover:underline"
      >
        {children}
      </Link>
    ) : href ? (
      <a href={href} target="_blank" rel="noopener noreferrer nofollow">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  // Pictures are not fetched from a request: they show as links.
  img: ({ src, alt }) =>
    typeof src === "string" && src ? (
      <a href={src} target="_blank" rel="noopener noreferrer nofollow">
        {alt || src}
      </a>
    ) : (
      (alt ?? null)
    ),
  // Wide tables scroll inside themselves, not the page.
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
};

/**
 * Markdown as the Operator writes it in a request: headings, lists,
 * emphasis, code, links and tables. Raw HTML shows as text, never as
 * markup, and single line breaks stay, so plain text reads as typed.
 */
export function MarkdownText({ text }: { text: string }) {
  return (
    <div className="markdown">
      <Markdown remarkPlugins={plugins} components={components}>
        {text}
      </Markdown>
    </div>
  );
}

/** Plain text with each `c#12` a link to that Conversation (#184). */
export function RefText({ text }: { text: string }) {
  return (
    <>
      {splitRefs(text).map((part, index) =>
        "ref" in part ? (
          <Link
            // biome-ignore lint/suspicious/noArrayIndexKey: Static text segments.
            key={index}
            to={refPath(part.ref) as "/"}
            className="font-semibold text-accent hover:underline"
          >
            {part.text}
          </Link>
        ) : (
          part.text
        ),
      )}
    </>
  );
}
