/**
 * The 13 looks of the 3D office. A style changes colours, floors and decoration only: it never moves a desk or a room.
 * Import-free: Settings and the style menu read it without pulling in Three.js.
 */
export const OFFICE_STYLE_IDS = [
  'studio', 'japan', 'china', 'aotearoa', 'morocco', 'greece', 'mexico',
  'lunar', 'eid', 'diwali', 'midautumn', 'halloween', 'christmas',
] as const;
export type OfficeStyleId = (typeof OFFICE_STYLE_IDS)[number];

export const DEFAULT_OFFICE_STYLE: OfficeStyleId = 'studio';

export function isOfficeStyleId(value: unknown): value is OfficeStyleId {
  return (OFFICE_STYLE_IDS as readonly unknown[]).includes(value);
}

/** The small picture of a style in the menu (static/office-styles, drawn from the finished styles). */
export const officeStylePicture = (id: OfficeStyleId): string => `/office-styles/${id}.webp`;
