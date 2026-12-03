import { memo, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy } from 'lucide-react'
import { useT } from '../../lib/i18n'

// A model's answer, as Markdown. react-markdown builds React elements and
// never sets raw HTML, so nothing in an answer can inject markup. Links open in
// the browser: the window's open handler sends a target="_blank" link there
// and refuses anything that is not a web address.

function CodeBlock({ code, lang }: { code: string; lang: string | null }): React.JSX.Element {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const copy = (): void => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div className="chat-code">
      <div className="chat-code-head">
        <span>{lang ?? ''}</span>
        <button type="button" className="chat-icon-btn" onClick={copy} title={t('common.copy')} aria-label={t('common.copy')}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  )
}

const components: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ),
  // Fenced blocks get a header with a copy button; inline code stays inline.
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const text = String(children ?? '')
    const lang = /language-([\w-]+)/.exec(className ?? '')?.[1] ?? null
    if (lang || text.includes('\n')) return <CodeBlock code={text.replace(/\n$/, '')} lang={lang} />
    return <code className="chat-inline-code">{children}</code>
  },
  img: ({ alt }) => <span>{alt ?? ''}</span>
}

export const ChatMarkdown = memo(function ChatMarkdown({ text }: { text: string }): React.JSX.Element {
  return (
    <div className="chat-md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
