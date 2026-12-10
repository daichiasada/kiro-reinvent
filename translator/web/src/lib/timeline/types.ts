import type { OpRecord } from '../oplog/types';

/**
 * Trip timeline model. Items are derived at read time from data that already
 * lives on the device (see TIMELINE_DESIGN.md); only location fixes and the
 * user's own edits are stored, in the separate IndexedDB `retranslate-timeline`.
 */
export const TIMELINE_SCHEMA_VERSION = 1;

export type TimelineKind = 'session' | 'photo' | 'memo' | 'move' | 'stay' | 'conv' | 'cam' | 'ask'
  | 'captions' | 'translate' | 'voice' | 'reco' | 'report' | 'announce';
/** Kinds that come from the operation log (what the user did with the app), as opposed to what they recorded. */
export const OP_ITEM_KINDS: readonly TimelineKind[] = ['captions', 'translate', 'voice', 'reco', 'report', 'announce'];
export const isOpKind = (k: TimelineKind) => OP_ITEM_KINDS.includes(k);
/** confirmed: stamped or recorded. planned: on the plan but no proof. inferred: guessed from other items. */
export type TimelineStatus = 'confirmed' | 'planned' | 'inferred';

export interface TimelineRef {
  type: 'event' | 'entry' | 'report' | 'cam' | 'conv' | 'ask' | 'fix' | 'manual' | 'op';
  id: string;
}

export interface SessionSummary {
  eventId: string;
  title: string;
  titleJa?: string;
  code?: string;
  /** Catalog session type as printed, else the app's type label. */
  typeLabel: string;
  /** 100 to 500, or 0 when unknown. */
  level: number;
  levelLabel?: string;
  trackId: string;
  trackJa: string;
  venueId?: string;
  room: string;
  /** Official catalog deep link (`?search=<code>`), null when the code is unusable. */
  link: string | null;
}

export interface TimelineItem {
  id: string;
  kind: TimelineKind;
  /** Epoch ms. */
  start: number;
  end: number;
  placeId?: string;
  placeName?: string;
  status: TimelineStatus;
  title: string;
  /** Short body (memo text, caption, question). */
  text?: string;
  refs: TimelineRef[];
  hidden?: boolean;
  /** Photos and other items attached to this item (ids of other TimelineItems). Sessions only. */
  attachments: string[];
  /** The session this item is attached to. */
  sessionId?: string;
  session?: SessionSummary;
  /** Why we believe this happened, e.g. 'stamp', 'stay', 'photo'. */
  evidence: string[];
  /** Planned session whose end has passed: ask "did you attend?". */
  needsConfirm?: boolean;
  /** True when the user edited the time. */
  edited?: boolean;
  /** Photo/camera items only: the user chose this one as the cover of its photo group (Override.cover). */
  cover?: boolean;
  /** Operation-log records behind this item (one, or the commands of a voice group). */
  ops?: OpRecord[];
  /** Captions only (Issue #38): the session the run belongs to. guess = chosen by nobody, shown as 「推定」. Absent when none. */
  linked?: { session: SessionSummary; guess: boolean };
  /** Other timeline items this one points to (e.g. the memo a voice command saved). */
  links?: string[];
}

/** A coarse location sample. Coordinates are rounded to 3 decimals (about 110 m). */
export interface Fix {
  ts: number;
  lat: number;
  lng: number;
  placeId?: string;
}

/** The user's own edits. id is the target item id, or `manual:<uuid>` for an "I was here" entry. */
export interface Override {
  id: string;
  hidden?: boolean;
  /** Excluded from a 共有リンク snapshot (lib/share.ts), independent of `hidden`: the item can still show on this
   * device while being left out of what a shared viewer sees. Has no effect once a snapshot is published; it only
   * decides what the NEXT publish includes. */
  shareHidden?: boolean;
  /** Photo/camera items only: this photo is the cover shown for its group (photos of one session, or a burst taken
   * at one place). Only one photo per group should carry it; setCover (actions.ts) clears the others. Absent = the
   * first photo by time. Stored in the existing overrides store, so no DB version change. */
  cover?: boolean;
  start?: number;
  end?: number;
  /** string: force-attach to that session item id. null: detach from any session. */
  attachTo?: string | null;
  /** Captions runs only (Issue #38): the catalog event id the owner chose for the run, null = "no session" (also stops the
   * guess). Absent = automatic. An id no longer in the catalog behaves as absent. Additive; old data and old app versions ignore it. */
  linkEvent?: string | null;
  manual?: { title: string; placeId?: string; text?: string; start: number; end: number };
}
