import { useId, useState, type ReactNode } from 'react'
import { ChevronDown, type LucideIcon } from 'lucide-react'

type Props = {
  icon: LucideIcon
  title: string
  summary: ReactNode
  status: string
  tone?: 'good' | 'warn' | 'quiet' | 'busy'
  color?: string
  expanded?: boolean
  onToggle?: (open: boolean) => void
  children: ReactNode
}

// Mount the body only while open. Some controls fetch plans, individual jobs or cache stats.
export function Disclosure({
  icon: Icon,
  title,
  summary,
  status,
  tone = 'quiet',
  color = 'blue',
  expanded,
  onToggle,
  children,
}: Props) {
  const [local, setLocal] = useState(false)
  const open = expanded ?? local
  const id = useId()
  return (
    <section className="fold">
      <button
        type="button"
        className="foldHead"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => (onToggle ?? setLocal)(!open)}
      >
        <span className={'symbol ' + color}>
          <Icon size={18} />
        </span>
        <strong>{title}</strong>
        <span className="foldSummary">{summary}</span>
        <span className={'badge ' + tone}>{status}</span>
        <ChevronDown className="foldArrow" size={17} />
      </button>
      <div className="foldBody" id={id} hidden={!open}>
        {open && children}
      </div>
    </section>
  )
}
