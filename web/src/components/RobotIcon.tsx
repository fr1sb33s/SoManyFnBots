/** Reusable robot face SVG (used for bot/NPC indicators and the bots-only shame badge). */
export function RobotIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 7V4.5" />
      <circle cx="12" cy="3.2" r="1.1" fill="currentColor" stroke="none" />
      <rect x="4" y="7" width="16" height="12" rx="3" />
      <path d="M2 11.5v3.5M22 11.5v3.5" />
      <circle cx="9" cy="12.2" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12.2" r="1.25" fill="currentColor" stroke="none" />
      <path d="M9.2 16h5.6" />
    </svg>
  );
}
