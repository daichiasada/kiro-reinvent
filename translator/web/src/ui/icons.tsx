/**
 * Single icon registry for the app UI chrome.
 *
 * Set: Lucide (ISC license), outline style, imported per icon so unused glyphs are tree-shaken.
 * It is also the set @astryxdesign/theme-neutral uses, so app icons match Astryx's own.
 * Rules: one stroke width (STROKE), sizes 16 / 20 / 24, color is currentColor (set by the
 * parent text color or the Astryx Icon `color` prop). Never use emoji for UI chrome.
 */
import { Icon } from '@astryxdesign/core/Icon';
import {
  AArrowDown, AArrowUp, ArrowLeft, BedDouble, Building2, ExternalLink, Image as ImageIcon, Undo2, Crop, VolumeOff, CalendarDays, Camera, Captions, Check, Copy, Download, Ellipsis, Eye, EyeOff, FileText,
  History, Info, Languages, Layers, Lock, LogOut, MapPin, MessageCircle, Mic, MicOff, Navigation,
  NotebookPen, Pencil, Play, Plus, RefreshCw, Route, Save, ScanText, Search, Send, Share2, Sparkles,
  Square, Star, Ticket, Trash2, TriangleAlert, Users, Volume2, X,
  ArrowRight, ChevronDown, ChevronUp, Clock, Database, Footprints, LogIn, Map as MapIcon, Medal, Pause, SlidersHorizontal, Headphones, Zap, Trophy, Upload, ZoomIn, ZoomOut, Lightbulb, Milestone, RotateCw, RotateCcw, Megaphone, Vibrate, Aperture, Link, Monitor, Maximize, Minimize,
  type LucideProps,
} from 'lucide-react';
import type { ComponentType, SVGProps } from 'react';

export const STROKE = 1.75;

const glyphs = {
  mic: Mic, micOff: MicOff, camera: Camera, aperture: Aperture, pin: MapPin, ticket: Ticket, calendar: CalendarDays,
  search: Search, notebook: NotebookPen, chat: MessageCircle, more: Ellipsis, signOut: LogOut,
  share: Share2, save: Save, copy: Copy, trash: Trash2, history: History, users: Users,
  building: Building2, layers: Layers, sparkles: Sparkles, lock: Lock, check: Check, plus: Plus,
  send: Send, play: Play, stop: Square, volume: Volume2, close: X, translate: Languages,
  captions: Captions, navigate: Navigation, star: Star, scan: ScanText, download: Download,
  edit: Pencil, info: Info, warning: TriangleAlert, route: Route, refresh: RefreshCw, file: FileText,
  eye: Eye, eyeOff: EyeOff, volumeOff: VolumeOff, textSmaller: AArrowDown, textLarger: AArrowUp, back: ArrowLeft,
  image: ImageIcon, undo: Undo2, crop: Crop, external: ExternalLink,
  arrowRight: ArrowRight, chevronDown: ChevronDown, chevronUp: ChevronUp, clock: Clock, walk: Footprints, enter: LogIn,
  map: MapIcon, medal: Medal, pause: Pause, settings: SlidersHorizontal, trophy: Trophy, upload: Upload, zoomIn: ZoomIn, zoomOut: ZoomOut,
  timeline: Milestone, hotel: BedDouble, idea: Lightbulb, database: Database, headphones: Headphones, zap: Zap, rotate: RotateCw, rotateLeft: RotateCcw, megaphone: Megaphone, vibrate: Vibrate, link: Link, monitor: Monitor, maximize: Maximize, minimize: Minimize,
} as const;

export type IconKey = keyof typeof glyphs;
export type IconPx = 16 | 20 | 24;

// Astryx Icon sizes: sm = 16px, md = 20px, lg = 24px (rem based, scale with root font size).
const SIZE = { 16: 'sm', 20: 'md', 24: 'lg' } as const;

// One module-level component per glyph so React keeps identity stable and stroke width is uniform.
const wrapped = Object.fromEntries(
  Object.entries(glyphs).map(([k, G]) => {
    const C = (p: SVGProps<SVGSVGElement>) => <G {...(p as LucideProps)} strokeWidth={STROKE} absoluteStrokeWidth={false} />;
    C.displayName = `AppIcon(${k})`;
    return [k, C];
  }),
) as Record<IconKey, ComponentType<SVGProps<SVGSVGElement>>>;

type Props = { name: IconKey; size?: IconPx; label?: string; color?: 'inherit' | 'primary' | 'secondary' | 'accent' | 'error' | 'success' | 'warning' };

/** Decorative by default (aria-hidden); pass `label` only for a meaningful standalone icon. */
export function AppIcon({ name, size = 20, label, color = 'inherit' }: Props) {
  return <Icon icon={wrapped[name]} size={SIZE[size]} color={color} label={label} />;
}

/** The raw Astryx-compatible component, for props that take an icon element (Button `icon`, Tab `icon`). */
export const iconComponent = (name: IconKey) => wrapped[name];

/** Icon element for props typed ReactNode (Button `icon`, ToggleButton `icon`, ListItem `startContent`). */
export const iconEl = (name: IconKey, size: IconPx = 20) => <AppIcon name={name} size={size} />;
