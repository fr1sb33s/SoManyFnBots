import { Fragment, useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  CircleAlert,
  CircleCheck,
  Clock,
  Crosshair,
  Info,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import { getSignedInUser, signOut } from '../lib/cognitoAuth';
import { getRuntimeConfig } from '../lib/runtimeConfig';
import { useMatches, type ImportStatus } from '../lib/MatchesContext';

function LogoMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 40 40" aria-hidden="true">
      <rect x="1" y="1" width="38" height="38" rx="11" fill="rgba(200,255,62,.07)" stroke="rgba(200,255,62,.32)" />
      <path d="M20 8.5V5.5" stroke="#c8ff3e" strokeWidth="2.1" strokeLinecap="round" />
      <circle cx="20" cy="4.3" r="1.7" fill="#c8ff3e" />
      <rect
        x="8.5"
        y="12"
        width="23"
        height="18"
        rx="5.5"
        fill="rgba(200,255,62,.06)"
        stroke="#c8ff3e"
        strokeWidth="2.3"
      />
      <path d="M5.5 18v4.5M34.5 18v4.5" stroke="#c8ff3e" strokeWidth="2.1" strokeLinecap="round" />
      <circle cx="15.1" cy="20" r="2.15" fill="#c8ff3e" />
      <circle cx="24.9" cy="20" r="2.15" fill="#c8ff3e" />
      <path d="M15.6 25.3h8.8" stroke="#c8ff3e" strokeWidth="2.1" strokeLinecap="round" />
    </svg>
  );
}

function ImportStatusIcon({ status }: { status: ImportStatus }) {
  switch (status) {
    case 'queued':
      return <Clock size={15} />;
    case 'uploading':
      return <LoaderCircle size={16} className="spin" />;
    case 'done':
      return <CircleCheck size={16} />;
    case 'duplicate':
      return <Info size={16} />;
    case 'error':
      return <CircleAlert size={16} />;
  }
}

function navClass({ isActive }: { isActive: boolean }): string {
  return `nav-item${isActive ? ' is-active' : ''}`;
}

export function Layout() {
  const {
    matches,
    loadError,
    imports,
    pickFiles,
    dismissImport,
    importFiles,
    autoRefresh,
    autoRefreshRemaining,
    toggleAutoRefresh,
  } = useMatches();
  const location = useLocation();
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const cloudAuth = getRuntimeConfig().authMode === 'cognito';
  const signedInEmail = cloudAuth ? getSignedInUser()?.email : null;

  // Whole-window drag and drop: drop .replay files anywhere to import them.
  useEffect(() => {
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');

    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      dragDepth.current += 1;
      setDragging(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length > 0) importFiles(files);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [importFiles]);

  const crumbs = location.pathname.startsWith('/matches/')
    ? ['Workspace', 'Matches', 'Match report']
    : location.pathname.startsWith('/matches')
      ? ['Workspace', 'Matches']
      : ['Workspace', 'Dashboard'];

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <NavLink to="/" className="brand" aria-label="So Many Fn Bots dashboard">
          <LogoMark />
          <span className="brand-word">
            So Many <span className="brand-accent">Fn Bots</span>
          </span>
        </NavLink>

        <nav className="nav" aria-label="Main navigation">
          <div className="nav-label">Workspace</div>
          <NavLink to="/" end className={navClass}>
            <LayoutDashboard size={18} aria-hidden="true" />
            <span className="nav-text">Dashboard</span>
          </NavLink>
          <NavLink to="/matches" className={navClass}>
            <Crosshair size={18} aria-hidden="true" />
            <span className="nav-text">Matches</span>
            {matches !== null && matches.length > 0 && <span className="nav-count">{matches.length}</span>}
          </NavLink>
        </nav>

        <button
          type="button"
          className="btn btn-primary sidebar-import"
          onClick={pickFiles}
          aria-label="Import replays"
        >
          <Upload size={17} aria-hidden="true" />
          <span className="sidebar-import-text">Import replays</span>
        </button>
        {cloudAuth && (
          <button
            type="button"
            className="mobile-signout"
            onClick={() => signOut()}
            aria-label={signedInEmail ? `Sign out ${signedInEmail}` : 'Sign out'}
            title={signedInEmail ? `Sign out ${signedInEmail}` : 'Sign out'}
          >
            <LogOut size={16} aria-hidden="true" />
          </button>
        )}

        <div className="sidebar-spacer" />

        <div className="engine-card">
          <div className="engine-status">
            <span className={`status-dot${loadError ? ' is-offline' : ''}`} aria-hidden="true" />
            {loadError ? 'API offline' : cloudAuth ? 'Cloud · Google' : 'Local engine'}
          </div>
          <p>
            {loadError
              ? cloudAuth
                ? 'Could not reach the cloud API. Check your connection or sign out and back in.'
                : 'Could not reach the local So Many Fn Bots server. Start it with npm run dev.'
              : cloudAuth
                ? `Signed in${signedInEmail ? ` as ${signedInEmail}` : ''}. Replays are decoded on AWS.`
                : 'Replays are decoded on this machine and never leave it.'}
          </p>
          {cloudAuth && (
            <button type="button" className="auth-signout" onClick={() => signOut()}>
              Sign out
            </button>
          )}
        </div>
        <div className="sidebar-foot">v0.1.0 · {cloudAuth ? 'aws' : 'local-first'}</div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar-crumbs">
            {crumbs.map((crumb, index) => (
              <Fragment key={crumb}>
                {index > 0 && (
                  <span className="crumb-sep" aria-hidden="true">
                    /
                  </span>
                )}
                <span className={index === crumbs.length - 1 ? 'crumb-current' : undefined}>{crumb}</span>
              </Fragment>
            ))}
          </div>
          <div className="topbar-right">
            <button
              type="button"
              className={`auto-refresh-btn${autoRefresh ? ' is-active' : ''}`}
              aria-pressed={autoRefresh}
              onClick={toggleAutoRefresh}
              title={
                autoRefresh
                  ? `Auto-refresh is on: next refresh in ${autoRefreshRemaining}s. Click to turn it off.`
                  : 'Auto-refresh is off. Click to refresh data every minute.'
              }
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Auto-refresh</span>
              <span className="auto-refresh-status">{autoRefresh ? `On · ${autoRefreshRemaining}s` : 'Off'}</span>
            </button>
            <span className="topbar-chip">
              <ShieldCheck size={14} aria-hidden="true" />
              {cloudAuth ? 'Cloud · Google' : 'Local only'}
            </span>
            {cloudAuth && (
              <button
                type="button"
                className="topbar-signout"
                onClick={() => signOut()}
                title={signedInEmail ? `Signed in as ${signedInEmail} — sign out` : 'Sign out'}
              >
                <LogOut size={14} aria-hidden="true" />
                <span>Sign out</span>
              </button>
            )}
          </div>
        </header>

        <main className="main-inner">
          <Outlet />
        </main>
      </div>

      {dragging && (
        <div className="drag-overlay" aria-hidden="true">
          <div className="drag-card">
            <Upload size={46} />
            <strong>Drop to decode</strong>
            <span>Release your .replay files anywhere</span>
          </div>
        </div>
      )}

      {imports.length > 0 && (
        <div className="import-tray" role="status" aria-live="polite">
          {imports.map((item) => (
            <div key={item.id} className={`import-item import-item--${item.status}`}>
              <span className="import-icon" aria-hidden="true">
                <ImportStatusIcon status={item.status} />
              </span>
              <div className="import-text">
                <strong title={item.fileName}>{item.fileName}</strong>
                <span>{item.message}</span>
              </div>
              {item.status !== 'uploading' && item.status !== 'queued' && (
                <button
                  type="button"
                  className="import-close"
                  aria-label={`Dismiss ${item.fileName}`}
                  onClick={() => dismissImport(item.id)}
                >
                  <X size={14} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
