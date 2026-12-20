/**
 * Centralized UI icon components for crisp vector glyphs where font ligature sizing
 * or custom geometry needs finer control than `.material-symbols-outlined`.
 */

interface IconProps {
  className?: string;
  size?: number;
}

export function ChevronDownIcon({ className = "", size = 14 }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

export function SubPartBranchIcon({ className = "", size = 14 }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M4 3v5a2.5 2.5 0 0 0 2.5 2.5H12.5" />
      <path d="M10 8l2.5 2.5L10 13" />
    </svg>
  );
}
