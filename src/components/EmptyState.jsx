import Link from "next/link";
import { Music } from "lucide-react";

/* The phones' NoMusic view: a lagoon symbol, a print title and one primary action. */
export default function EmptyState({
  eyebrow,
  icon = <Music size={31} aria-hidden="true" />,
  title,
  message,
  actionLabel,
  onAction,
  actionDisabled = false,
  href,
  secondaryHref,
  secondaryLabel = "Back to Home",
}) {
  return (
    <div className="glass-panel no-music rounded-2xl px-5 py-10 text-center text-white sm:px-8">
      {eyebrow ? <p className="sr-only">{eyebrow}</p> : null}
      {icon ? <span className="no-music-icon" aria-hidden="true">{icon}</span> : null}
      <h2 className="no-music-title">{title}</h2>
      {message ? <p className="mx-auto mt-2 max-w-lg text-[15px] leading-6 text-[var(--muted)]">{message}</p> : null}
      {(onAction || href || secondaryHref) ? (
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          {onAction ? (
            <button type="button" onClick={onAction} aria-disabled={actionDisabled || undefined} className="btn-primary">
              {actionLabel || "Try again"}
            </button>
          ) : null}
          {href ? (
            <Link href={href} className="btn-primary">
              {actionLabel || "Continue"}
            </Link>
          ) : null}
          {secondaryHref ? (
            <Link href={secondaryHref} className="btn-ghost">
              {secondaryLabel}
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
