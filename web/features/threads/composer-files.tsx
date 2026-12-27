// The composer's files (#182): paste, drop or pick images and text files;
// each uploads at once and shows as a chip until the message is sent.
import {
  type ClipboardEvent,
  type DragEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { ConversationFileDto } from "../../../src/web/api.ts";
import { conversationFileUrl, uploadConversationFile } from "../../lib/api";
import { usePhone } from "../../app/phone";
import { Icon } from "../../ui/icons";
import {
  type Attachment,
  canSendWith,
  fileSize,
  pastedName,
  readyIds,
  refusedBefore,
} from "./attachments";

let keys = 0;

type Setter = (next: (all: Attachment[]) => Attachment[]) => void;
/** Change one chip, by its key. */
const updateIn = (set: Setter, key: string, next: Partial<Attachment>) =>
  set((all) =>
    all.map((f) => (f.key === key ? ({ ...f, ...next } as Attachment) : f)),
  );

/** The files of one composer: what to spread on it, and what to send. */
export function useAttachments() {
  const [files, setFiles] = useState<Attachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const live = useRef(files);
  live.current = files;
  // A local preview is a blob URL: freed when its chip goes.
  useEffect(
    () => () => {
      for (const f of live.current)
        if (f.preview) URL.revokeObjectURL(f.preview);
    },
    [],
  );

  const add = useCallback((list: Iterable<File>, pasted = false) => {
    const at = new Date();
    let count = live.current.filter((f) => f.state !== "refused").length;
    const added: Attachment[] = [];
    for (const raw of list) {
      const name = pasted ? pastedName(raw, at) : raw.name;
      const file =
        name === raw.name ? raw : new File([raw], name, { type: raw.type });
      const key = `f${++keys}`;
      const refused = refusedBefore(file, count);
      const preview =
        !refused &&
        file.type.startsWith("image/") &&
        file.type !== "image/svg+xml"
          ? URL.createObjectURL(file)
          : null;
      if (refused) {
        added.push({
          key,
          name,
          bytes: file.size,
          preview,
          state: "refused",
          reason: refused,
        });
        continue;
      }
      count += 1;
      added.push({ key, name, bytes: file.size, preview, state: "uploading" });
      uploadConversationFile(file).then(
        (stored) =>
          updateIn(setFiles, key, {
            state: "ready",
            id: stored.id,
            name: stored.name,
          } as Partial<Attachment>),
        (error: Error) =>
          updateIn(setFiles, key, {
            state: "refused",
            reason: error.message,
          } as Partial<Attachment>),
      );
    }
    if (added.length) setFiles((all) => [...all, ...added]);
  }, []);

  const remove = (key: string) =>
    setFiles((all) => {
      const gone = all.find((f) => f.key === key);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      return all.filter((f) => f.key !== key);
    });

  const clear = () => {
    for (const f of live.current) if (f.preview) URL.revokeObjectURL(f.preview);
    setFiles([]);
  };

  /** Pasted files (a screenshot from the clipboard) attach; pasted text stays text. */
  const onPaste = (event: ClipboardEvent) => {
    const pasted = [...event.clipboardData.files];
    if (!pasted.length) return;
    event.preventDefault();
    add(pasted, true);
  };
  const hasFiles = (event: DragEvent) =>
    event.dataTransfer.types.includes("Files");
  const dropProps = {
    "data-dragging": dragging || undefined,
    onDragOver: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDragging(true);
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
        setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragging(false);
      add(event.dataTransfer.files);
    },
  };

  return {
    files,
    add,
    remove,
    clear,
    onPaste,
    dropProps,
    ids: readyIds(files),
    canSend: (text: string) => canSendWith(text, files),
    uploading: files.some((f) => f.state === "uploading"),
  };
}

export type Attachments = ReturnType<typeof useAttachments>;

/** The paperclip: opens the file picker. */
export function AttachButton({
  attachments,
  disabled,
}: {
  attachments: Attachments;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const phone = usePhone();
  const id = useId();
  return (
    <>
      <input
        ref={input}
        id={id}
        type="file"
        multiple
        hidden
        accept="image/png,image/jpeg,image/webp,image/gif,text/*,.log,.md,.json,.yaml,.yml,.toml,.csv,.tsv,.xml,.diff,.patch,.sql,.ts,.tsx,.js,.jsx,.py,.go,.rs,.rb,.java,.kt,.swift,.c,.h,.cpp,.cs,.php,.sh"
        onChange={(event) => {
          if (event.target.files) attachments.add(event.target.files);
          event.target.value = "";
        }}
      />
      <button
        type="button"
        className="thread-attach"
        aria-label="Attach images or files"
        title="Attach images or files"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <Icon
          name="paperclip"
          className={phone ? "size-avatar" : "size-icon"}
        />
      </button>
    </>
  );
}

/** A refusal names its file; the chip already does. */
const reasonOnly = (name: string, reason: string) => {
  const rest = reason.startsWith(`${name}: `)
    ? reason.slice(name.length + 2)
    : reason;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
};

/** The chips above the text: a thumbnail or icon, name, size, and remove. */
export function ComposerFiles({ attachments }: { attachments: Attachments }) {
  if (!attachments.files.length) return null;
  return (
    <ul className="composer-files" aria-label="Files to send">
      {attachments.files.map((f) => (
        <li
          key={f.key}
          className="composer-file"
          data-state={f.state}
          aria-busy={f.state === "uploading" || undefined}
        >
          {f.preview ? (
            <img src={f.preview} alt="" className="composer-file-thumb" />
          ) : (
            <span className="composer-file-icon">
              <Icon
                name={f.state === "refused" ? "circle-alert" : "file-text"}
                className="size-icon"
              />
            </span>
          )}
          <span className="composer-file-text">
            <span className="composer-file-name">{f.name}</span>
            <span className="composer-file-meta">
              {f.state === "refused"
                ? reasonOnly(f.name, f.reason)
                : f.state === "uploading"
                  ? "Uploading…"
                  : fileSize(f.bytes)}
            </span>
          </span>
          <button
            type="button"
            className="composer-file-remove"
            aria-label={`Remove ${f.name}`}
            title="Remove"
            onClick={() => attachments.remove(f.key)}
          >
            <Icon name="x" className="size-icon-sm" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A sent message's files: images as thumbnails, text files as chips; each opens in a new tab. */
export function MessageFiles({
  files,
  url = conversationFileUrl,
}: {
  files: readonly ConversationFileDto[];
  /** Where a file's bytes are served: a Conversation's, or a Work Item's copy. */
  url?: (id: number) => string;
}) {
  if (!files.length) return null;
  const images = files.filter((f) => f.kind === "image");
  const texts = files.filter((f) => f.kind === "text");
  return (
    <div className="message-files">
      {images.length > 0 && (
        <ul className="message-images" aria-label="Attached images">
          {images.map((f) => (
            <li key={f.id}>
              <a
                href={url(f.id)}
                target="_blank"
                rel="noreferrer"
                className="message-image"
                title={`${f.name} · ${fileSize(f.bytes)}`}
              >
                <img
                  src={url(f.id)}
                  alt={f.name}
                  loading="lazy"
                  decoding="async"
                />
              </a>
            </li>
          ))}
        </ul>
      )}
      {texts.length > 0 && (
        <ul className="message-docs" aria-label="Attached files">
          {texts.map((f) => (
            <li key={f.id}>
              <a
                href={url(f.id)}
                target="_blank"
                rel="noreferrer"
                className="composer-file message-doc"
              >
                <span className="composer-file-icon">
                  <Icon name="file-text" className="size-icon" />
                </span>
                <span className="composer-file-text">
                  <span className="composer-file-name">{f.name}</span>
                  <span className="composer-file-meta">
                    {fileSize(f.bytes)}
                  </span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
