/** Shared display helpers used by application views. */
export type ActionGlyph = "trash" | "dismiss" | "history" | "manage";

export function actionGlyph(kind: ActionGlyph): string {
  const shapes: Record<ActionGlyph, string> = {
    trash: '<path d="M3.75 5.75h12.5"/><path d="M7.25 5.75V4.5a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1v1.25"/><path d="m5.25 5.75.7 8.58a1.75 1.75 0 0 0 1.74 1.62h4.62a1.75 1.75 0 0 0 1.74-1.62l.7-8.58"/><path d="M8.25 8.75v3.75M11.75 8.75v3.75"/>',
    dismiss: '<circle cx="10" cy="10" r="6.5"/><path d="m7.75 7.75 4.5 4.5m0-4.5-4.5 4.5"/>',
    history: '<path d="M4.25 10a5.75 5.75 0 1 0 1.62-4L4.25 7.5"/><path d="M4.25 3.75V7.5h3.75"/><path d="M10 6.8v3.55l2.25 1.3"/>',
    manage: '<path d="M3.25 5.5h2l1.1 1.1 2.1-2.1M3.25 10h2l1.1 1.1 2.1-2.1M3.25 14.5h2l1.1 1.1 2.1-2.1"/><path d="M10.5 5.5h6.25M10.5 10h6.25M10.5 14.5h6.25"/>',
  };
  return `<svg class="btn-glyph" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shapes[kind]}</svg>`;
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function stamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fileStamp(now = Date.now()): string {
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function splitMetaList(value: string): string[] {
  return [...new Set(value.split(/[,，\s]+/).map((v) => v.trim()).filter(Boolean))];
}
