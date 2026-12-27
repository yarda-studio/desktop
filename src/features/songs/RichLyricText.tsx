import { Fragment } from "react";
import { parseRichText } from "./richText";

/**
 * Safely renders inline `<i>` (italic) and `<u>` (underline) song lyrics
 * without HTML injection.
 */
export default function RichLyricText({ text }: { text: string }) {
  const runs = parseRichText(text);
  return (
    <>
      {runs.map((run, i) => {
        if (!run.italic && !run.underline) {
          return <Fragment key={i}>{run.text}</Fragment>;
        }
        return (
          <span
            key={i}
            className={`${run.italic ? "italic" : ""} ${
              run.underline ? "underline underline-offset-[0.12em] decoration-[0.07em]" : ""
            }`.trim()}
          >
            {run.text}
          </span>
        );
      })}
    </>
  );
}
