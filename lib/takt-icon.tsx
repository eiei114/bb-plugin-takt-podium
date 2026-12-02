// The plugin's icon: a conductor on the podium, baton raised — directing the
// agents of a TAKT workflow. Same artwork as assets/icon.svg (the manifest's
// branding icon); this copy is registered so the sidebar and header draw it
// inline in the current text colour.
export const TAKT_ICON = "takt-podium";

export function TaktIcon({ className }: { className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle cx="13" cy="5.5" r="2.65" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 3 6 8 7.5 11 11 12H15L19 9M11 12 10 17.5M15 12 16 17.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 17.5H21V21.5H5Z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
