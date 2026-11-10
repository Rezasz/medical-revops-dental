import { useId } from 'react';

/**
 * The "MR" rounded square, blue to teal. Drawn as paths, not text, so it looks the same without a font;
 * web/public/icon.svg is the same drawing with literal colours.
 */
export function BrandMark({ size = 32 }: { size?: number }) {
  const gradient = useId();
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden focusable="false">
      <defs>
        <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="64" y2="64">
          <stop offset="0" stopColor="var(--accent)" />
          <stop offset="1" stopColor="var(--accent-2)" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill={`url(#${gradient})`} />
      <path
        d="M9.5 45V20l10 13 10-13v25M38.5 45V20h8.5a6.75 6.75 0 0 1 0 13.5h-8.5m7 0 7.5 11.5"
        fill="none"
        stroke="#fff"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
