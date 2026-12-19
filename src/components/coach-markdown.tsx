import { memo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import s from "./coach.module.css";

const plugins = [remarkGfm];
// Only the app can create links or load media. In particular an answer cannot
// cause a request to a third-party host when a Markdown image starts streaming.
const allowed = [
  "p",
  "strong",
  "em",
  "del",
  "ul",
  "ol",
  "li",
  "code",
  "pre",
  "br",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
];
export const CoachMarkdown = memo(function CoachMarkdown({ text }: { text: string }) {
  return (
    <div className={s.markdown}>
      <Markdown skipHtml unwrapDisallowed allowedElements={allowed} remarkPlugins={plugins}>
        {text}
      </Markdown>
    </div>
  );
});
