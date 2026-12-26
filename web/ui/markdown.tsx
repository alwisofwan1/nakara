import { Link } from "@tanstack/react-router";
import { isValidElement, memo, type ReactNode, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import {
  refPath,
  remarkConversationRefs,
  splitRefs,
} from "../lib/conversation-refs";
import {
  type GithubRef,
  githubRef,
  markdownBlocks,
} from "../lib/markdown-text";
import { Icon, type IconName } from "./icons";

// `c#12` opens that Conversation (#184).
const plugins = [remarkGfm, remarkBreaks, remarkConversationRefs];

// A request's headings sit under the page's own title: h1 becomes h3.
const heading =
  (level: 3 | 4 | 5 | 6) =>
  ({ children }: { children?: React.ReactNode }) => {
    const Tag = `h${level}` as const;
    return <Tag className={`md-h${Math.min(level, 4)}`}>{children}</Tag>;
  };

const REF_ICON: Record<GithubRef["kind"], IconName> = {
  pull: "git-pull-request",
  issue: "github",
  commit: "commit",
};

/** A link out of Nakara; one to GitHub work shows what it is, and a bare URL its short name. */
function OutLink({ href, children }: { href: string; children?: ReactNode }) {
  const ref = githubRef(href);
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className={ref ? "md-ref" : undefined}
      title={ref ? href : undefined}
    >
      {ref && <Icon name={REF_ICON[ref.kind]} className="size-icon-sm" />}
      {ref && children === href ? ref.label : children}
    </a>
  );
}

/** A code block with its language and a button that copies it. */
function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const code = isValidElement<{ className?: string; children?: ReactNode }>(
    children,
  )
    ? children.props
    : null;
  const language = /language-(\S+)/.exec(code?.className ?? "")?.[1];
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(
        String(code?.children ?? "").replace(/\n$/, ""),
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard here (plain HTTP): the text can still be selected.
    }
  };
  return (
    <div className="md-code">
      <div className="md-code-head">
        <span>{language ?? "text"}</span>
        <button type="button" onClick={() => void copy()}>
          <Icon name={copied ? "check" : "copy"} className="size-icon-sm" />
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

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
      <OutLink href={href}>{children}</OutLink>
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
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  // Wide tables scroll inside themselves, not the page.
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
};

/** Parsed again only when its text changes, not each time its thread renders. */
const Block = memo(function Block({ text }: { text: string }) {
  return (
    <Markdown remarkPlugins={plugins} components={components}>
      {text}
    </Markdown>
  );
});

/**
 * Markdown as people and agents write it: headings, lists, emphasis, code,
 * links and tables. Raw HTML shows as text, never as markup, and single line
 * breaks stay, so plain text reads as typed. Text that still `streaming`s is
 * cut into blocks, so each new word parses only the last one.
 */
export function MarkdownText({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  return (
    <div className="markdown">
      {streaming ? (
        markdownBlocks(text).map((block, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: Blocks only grow at the end.
          <Block key={index} text={block} />
        ))
      ) : (
        <Block text={text} />
      )}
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
