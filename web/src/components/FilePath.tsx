import { Fragment, type ReactNode } from 'react';

interface FilePathProps {
  path: string;
  className?: string;
}

/**
 * Renders a filesystem path so long ones can wrap at separators ("\" or "/")
 * instead of splitting mid-word. The visible text is unchanged.
 */
export function FilePath({ path, className }: FilePathProps) {
  const parts = path.split(/([\\/])/);
  return (
    <code className={className}>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {part}
          {(part === '\\' || part === '/') && <wbr />}
        </Fragment>
      ))}
    </code>
  );
}

/** Plain-text variant for use inside sentences. */
export function pathWithBreaks(path: string): ReactNode[] {
  return path.split(/([\\/])/).map((part, index) => (
    <Fragment key={index}>
      {part}
      {(part === '\\' || part === '/') && <wbr />}
    </Fragment>
  ));
}
