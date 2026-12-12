const shapes = {
  ring: (
    <g transform="rotate(-24 12 12)">
      <ellipse cx="12" cy="12" rx="10.5" ry="5.3" />
      <ellipse cx="12" cy="12" rx="6.8" ry="2.35" />
    </g>
  ),
  orb: (
    <g transform="rotate(30 12 12)">
      <circle cx="12" cy="12" r="9" />
      <ellipse cx="12" cy="12" rx="4" ry="9" />
      <path d="M3 12h18" />
    </g>
  ),
  field: (
    <>
      <rect x="3.5" y="3.5" width="6.4" height="9.5" rx=".7" />
      <rect x="14" y="3.5" width="6.4" height="5.5" rx=".7" />
      <rect x="3.5" y="16.5" width="6.4" height="4" rx=".7" />
      <rect x="14" y="12.5" width="6.4" height="8" rx=".7" />
    </>
  ),
  index: <path d="M3 6h1m4 0h13M3 12h1m4 0h13M3 18h1m4 0h13" />,
  pause: <path strokeWidth="2.6" d="M8.5 6v12m7-12v12" />,
  play: <path fill="currentColor" d="m7.5 5.5 11 6.5-11 6.5z" />,
  expand: <path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6" />,
  shrink: <path d="M4 10h6V4m4 0v6h6m0 4h-6v6m-4 0v-6H4" />,
  close: <path d="m5 5 14 14M5 19 19 5" />,
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.75" />
      <path d="m16 16 5 5" />
    </>
  ),
  drag: <path d="M2 12h20M6 8l-4 4 4 4m12-8 4 4-4 4M12 2v20M9 5l3-3 3 3M9 19l3 3 3-3" />,
  scroll: (
    <>
      <rect x="5.5" y="2" width="13" height="20" rx="6.5" />
      <path d="M12 6.5V10" />
    </>
  ),
  pointer: <path d="M4 3.5 20 11l-7 2-2 7z" />,
  back: <path d="M20 12H4m7-7-7 7 7 7" />,
  forward: <path d="M4 12h16m-7-7 7 7-7 7" />,
  link: <path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1.5 1.5M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1.5-1.5" />,
  check: <path d="m4 12 5 5L20 6" />,
};

export function GalleryIcon({ name, size = 20 }: { name: keyof typeof shapes; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {shapes[name]}
    </svg>
  );
}
