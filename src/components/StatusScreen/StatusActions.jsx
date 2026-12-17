"use client";

import Link from "next/link";

// The first action is the main way forward; the rest are quieter.
export default function StatusActions({ actions = [], onRetry }) {
  if (!actions.length) return null;
  return (
    <div className="status-actions">
      {actions.map((action, index) => {
        const className = index === 0 ? "btn-primary" : "btn-ghost";
        if (action.retry) {
          return (
            <button key="retry" type="button" className={className}
              onClick={() => (onRetry ? onRetry() : window.location.reload())}>
              {action.label}
            </button>
          );
        }
        return <Link key={action.href} href={action.href} className={className}>{action.label}</Link>;
      })}
    </div>
  );
}
