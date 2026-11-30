/** Lucide (ISC), outline, one stroke width, per-icon imports. Never emoji. */
import { Icon } from '@astryxdesign/core/Icon';
import {
  CalendarDays, Check, ChevronRight, Clock, Download, FileSpreadsheet, Footprints, Info, Link2, MapPin, Printer, Sparkles, TriangleAlert, Coffee, Lock, ExternalLink, Copy, Upload, Send, RotateCcw, SlidersHorizontal, User, Bot, ThumbsUp, ThumbsDown, Square, ArrowDown, X, MessageSquare, PanelRightClose, RefreshCw, ChevronDown,
  type LucideProps,
} from 'lucide-react';
import type { ComponentType, SVGProps } from 'react';

export const STROKE = 1.75;
const glyphs = {
  calendar: CalendarDays, check: Check, next: ChevronRight, clock: Clock, download: Download, sheet: FileSpreadsheet, walk: Footprints,
  info: Info, link: Link2, pin: MapPin, print: Printer, sparkles: Sparkles, warning: TriangleAlert, rest: Coffee, lock: Lock, external: ExternalLink, copy: Copy, upload: Upload, send: Send, reset: RotateCcw, sliders: SlidersHorizontal, user: User, bot: Bot, thumbUp: ThumbsUp, thumbDown: ThumbsDown, stop: Square, down: ArrowDown, x: X, message: MessageSquare, panelClose: PanelRightClose, refresh: RefreshCw, chevron: ChevronDown,
} as const;
export type IconKey = keyof typeof glyphs;

const wrapped = Object.fromEntries(
  Object.entries(glyphs).map(([k, G]) => {
    const C = (p: SVGProps<SVGSVGElement>) => <G {...(p as LucideProps)} strokeWidth={STROKE} absoluteStrokeWidth={false} />;
    C.displayName = `AppIcon(${k})`;
    return [k, C];
  }),
) as Record<IconKey, ComponentType<SVGProps<SVGSVGElement>>>;

const SIZE = { 16: 'sm', 20: 'md', 24: 'lg' } as const;
export function AppIcon({ name, size = 16, color = 'inherit' }: { name: IconKey; size?: 16 | 20 | 24; color?: 'inherit' | 'secondary' | 'accent' | 'primary' }) {
  return <Icon icon={wrapped[name]} size={SIZE[size]} color={color} />;
}
export const iconEl = (name: IconKey, size: 16 | 20 | 24 = 16) => <AppIcon name={name} size={size} />;
