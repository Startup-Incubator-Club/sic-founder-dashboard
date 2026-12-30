/** The SIC light bulb: the same 12 by 14 pixel drawing as the club site and the browser tab icon. */
export function Bulb({ scale = 2 }: { scale?: number }) {
  return (
    <svg
      className="bulb"
      width={12 * scale}
      height={14 * scale}
      viewBox="2 1 12 14"
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      <path fill="#ff9a3c" d="M5 1h5v1h-5zM4 2h7v1h-7zM3 3h2v1h-2zM7 3h5v1h-5zM2 4h2v1h-2zM6 4h7v1h-7zM2 5h2v1h-2zM5 5h8v1h-8zM2 6h2v1h-2zM5 6h8v1h-8zM2 7h11v1h-11zM3 8h9v1h-9zM4 9h7v1h-7zM5 10h5v1h-5zM5 11h5v1h-5z"/>
      <path fill="#ffdea0" d="M5 3h2v1h-2zM4 4h2v1h-2zM4 5h1v1h-1zM4 6h1v1h-1z"/>
      <path fill="#d66014" d="M10 1h1v1h-1zM11 2h1v1h-1zM12 3h1v1h-1zM13 4h1v1h-1zM13 5h1v1h-1zM13 6h1v1h-1zM13 7h1v1h-1zM12 8h1v1h-1zM11 9h1v1h-1zM10 10h1v1h-1zM10 11h1v1h-1z"/>
      <path fill="#968c86" d="M5 12h6v1h-6zM6 14h4v1h-4z"/>
      <path fill="#605854" d="M5 13h6v1h-6z"/>
    </svg>
  );
}
