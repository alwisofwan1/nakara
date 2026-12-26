import { type RefObject, useLayoutEffect, useState } from "react";
import { composerTall } from "./composer-layout";

/**
 * Whether a phone's composer has its buttons under the text (#43), measured
 * after each change. A browser without `field-sizing` also gets its field's
 * height told to the CSS here, which caps it.
 */
export function useComposerTall(
  phone: boolean,
  text: string,
  input: RefObject<HTMLTextAreaElement | null>,
): boolean {
  const [wrapsFrom, setWrapsFrom] = useState<number | null>(null);
  const tall = phone && composerTall({ text, wrapsFrom });
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    if (!CSS.supports("field-sizing", "content")) {
      field.style.removeProperty("--field-height");
      if (phone && text)
        field.style.setProperty("--field-height", `${field.scrollHeight}px`);
    }
    if (!phone || tall) return;
    if (text === "") {
      setWrapsFrom(null);
      return;
    }
    const style = getComputedStyle(field);
    const lines =
      (field.scrollHeight -
        Number.parseFloat(style.paddingTop) -
        Number.parseFloat(style.paddingBottom)) /
      Number.parseFloat(style.lineHeight);
    if (lines > 1.5) setWrapsFrom(text.length);
  }, [phone, text, tall, input]);
  return tall;
}
