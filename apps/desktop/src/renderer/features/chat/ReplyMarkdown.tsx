import { memo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { PlaybookLink, urlTransform } from '../playbooks/MarkdownPreview';
import '../playbooks/markdown.css';

const remarkPlugins = [remarkGfm];

// Module-level so streamed updates don't remount every element.
const components: Components = {
  p: ({ children }) => <div className="markdown-paragraph">{children}</div>,
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table>{children}</table>
    </div>
  ),
  // Model output never loads images: no remote fetches from a reply.
  img: ({ alt }) =>
    alt ? <span className="text-ink-3">[Image: {alt}]</span> : null,
  a: PlaybookLink,
};

// An assistant reply as GitHub-flavored Markdown. Raw HTML is dropped and
// links open only for http(s).
export const ReplyMarkdown = memo(function ReplyMarkdown({
  text,
}: {
  text: string;
}) {
  return (
    <div className="playbook-markdown chat-markdown">
      <Markdown
        remarkPlugins={remarkPlugins}
        skipHtml
        urlTransform={urlTransform}
        components={components}
      >
        {text}
      </Markdown>
    </div>
  );
});
