import { memo, type ComponentProps } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

// Links open in the browser and show where they lead when the mouse is on them,
// since the text of a link an AI wrote may name another page. Pictures from the
// web are not loaded, they show as links.
const components: Components = {
  a: ({ href, children }: ComponentProps<'a'>) => (
    <a href={href} title={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
  img: ({ src, alt }: ComponentProps<'img'>) =>
    typeof src === 'string' && src ? (
      <a href={src} title={src} target="_blank" rel="noreferrer">
        {alt || src}
      </a>
    ) : null
}

const plugins = [remarkGfm]

// Turning Markdown into a page takes time: a text is turned again only when it changes.
export const MarkdownText = memo(function MarkdownText({ text, className }: { text: string; className?: string }) {
  return (
    <div className={`md ${className ?? ''}`}>
      <Markdown remarkPlugins={plugins} components={components}>
        {text}
      </Markdown>
    </div>
  )
})
