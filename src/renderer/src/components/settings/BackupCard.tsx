import { Info } from 'lucide-react'

/**
 * One card on the Backup & Sync page: a title, the explanation behind an info
 * icon rather than a paragraph on the page, an optional action, then the body.
 */
export function BackupCard({
  title,
  info,
  action,
  tone,
  children
}: {
  title: string
  info?: string
  action?: React.ReactNode
  tone?: 'danger'
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <section className={tone === 'danger' ? 'bk-card danger' : 'bk-card'}>
      <header className="bk-card-head">
        <h3 className="bk-card-title">{title}</h3>
        {info && (
          <span className="field-info" title={info} aria-label={info}>
            <Info size={14} />
          </span>
        )}
        <span className="grow" />
        {action}
      </header>
      {children && <div className="bk-card-body">{children}</div>}
    </section>
  )
}
