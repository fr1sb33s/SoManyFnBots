import { CircleAlert, RefreshCw } from 'lucide-react';

export function PageSkeleton({ variant }: { variant: 'dashboard' | 'matches' | 'detail' }) {
  return (
    <div className="page page-skeleton" aria-busy="true" aria-label="Loading">
      <div className="skeleton sk-eyebrow" />
      <div className="skeleton sk-title" />
      <div className="skeleton sk-sub" />
      {variant === 'dashboard' && (
        <>
          <div className="sk-stats">
            <div className="skeleton sk-stat" />
            <div className="skeleton sk-stat" />
            <div className="skeleton sk-stat" />
            <div className="skeleton sk-stat" />
          </div>
          <div className="skeleton sk-row" />
          <div className="skeleton sk-row" />
          <div className="skeleton sk-row" />
        </>
      )}
      {variant === 'matches' && (
        <>
          <div className="skeleton sk-toolbar" />
          <div className="skeleton sk-row" />
          <div className="skeleton sk-row" />
          <div className="skeleton sk-row" />
        </>
      )}
      {variant === 'detail' && (
        <>
          <div className="skeleton sk-hero" />
          <div className="sk-detail-grid">
            <div className="skeleton sk-panel" />
            <div className="skeleton sk-panel" />
          </div>
          <div className="skeleton sk-row sk-row--tall" />
        </>
      )}
    </div>
  );
}

interface ErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}

export function ErrorState({ title = 'Could not load your library', message, onRetry, retryLabel = 'Try again' }: ErrorStateProps) {
  return (
    <div className="state-card" role="alert">
      <div className="state-icon" aria-hidden="true">
        <CircleAlert size={24} />
      </div>
      <h2>{title}</h2>
      <p>{message}</p>
      <p className="state-hint">Make sure the local So Many Fn Bots server is running (npm run dev), then try again.</p>
      {onRetry && (
        <button type="button" className="btn" onClick={onRetry}>
          <RefreshCw size={15} aria-hidden="true" />
          {retryLabel}
        </button>
      )}
    </div>
  );
}
