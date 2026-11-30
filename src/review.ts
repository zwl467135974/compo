/**
 * The review surface — what the owner's hand said, for the agent to read
 * before it applies any rule (the iteration list's 3.7). A correction
 * arrives as a named revision: the strokes as data, a note, the marks sent
 * with it, and an overlay picture of the strokes on the photo. A review
 * mark is a region and a sentence from either hand.
 *
 * Read-only. `compo_revisions` (MCP) and `compo revisions` (CLI) answer from
 * here; applyOps's guard asks the same document whether a revision is read.
 */
import { resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { loadProject } from './loader.js';
import { imageReply } from './image-reply.js';
import type { Revision, ReviewMark } from './types.js';
import { handSummary, type HandSummary, type RevisionStroke } from './paint/hand-strokes.js';

export interface RevisionListing {
  id: string;
  name: string;
  by: 'owner';
  /** epoch ms */
  at: number;
  note?: string;
  /** the layer that holds the correction */
  layer: string;
  /** how many strokes the revision carries (one written before 2026-11-30 carried the engine's alone) */
  strokes: number;
  /** revisions written before 2026-11-30: strokes that had no data form and are only in the picture */
  unrecorded?: number;
  /** what the strokes are and whether they can be made again; the records themselves are on the manifest, and come with `includeStrokes` */
  hand: HandSummary;
  /** the records, when asked for */
  records?: RevisionStroke[];
  /** the marks sent with it */
  marks: string[];
  /** the overlay picture, project-relative — the correction drawn on `over` */
  overlay: string;
  over?: string;
  /** absolute path of the overlay, for a client that reads files */
  overlayPath: string;
  read?: Revision['read'];
  unread: boolean;
  /** the overlay could not be read (it is named in the listing still) */
  overlayError?: string;
}

export interface ReviewListing {
  root: string;
  /** unread first, then newest first */
  revisions: RevisionListing[];
  /** open marks first, newest first */
  marks: ReviewMark[];
  unread: number;
  openMarks: number;
}

/** The revisions and marks of a project as the agent reads them. */
export function listReview(root: string, opts: { /** the records themselves, not only the summary */ includeStrokes?: boolean } = {}): ReviewListing {
  const project = loadProject(root);
  const m = project.manifest;
  const byTime = (a: { at: number }, b: { at: number }): number => b.at - a.at;
  // what waits comes first, the newest of it first — as the manual has always said
  const byUrgency = (a: Revision, b: Revision): number => Number(a.read !== undefined) - Number(b.read !== undefined) || byTime(a, b);
  const revisions = [...(m.revisions ?? [])].sort(byUrgency).map((r): RevisionListing => ({
    id: r.id, name: r.name, by: r.by, at: r.at, ...(r.note !== undefined ? { note: r.note } : {}),
    layer: r.layer, strokes: r.strokes.length, ...(r.unrecorded !== undefined ? { unrecorded: r.unrecorded } : {}),
    hand: handSummary(r.strokes), ...(opts.includeStrokes ? { records: structuredClone(r.strokes) } : {}),
    marks: r.marks, overlay: r.overlay, ...(r.over !== undefined ? { over: r.over } : {}),
    overlayPath: resolve(project.root, r.overlay),
    ...(r.read !== undefined ? { read: r.read } : {}),
    unread: r.read === undefined,
  }));
  const marks = [...(m.marks ?? [])].sort((a, b) => Number(!!a.resolved) - Number(!!b.resolved) || byTime(a, b));
  return {
    root: project.root,
    revisions,
    marks,
    unread: revisions.filter((r) => r.unread).length,
    openMarks: marks.filter((k) => !k.resolved).length,
  };
}

/** A revision's overlay at ≤ `maxSide` px a side — the picture the agent
 *  reads. Throws when the file is missing or unreadable. */
export async function overlayImage(root: string, id: string, maxSide = 1024): Promise<{ width: number; height: number; mimeType: string; data: string }> {
  const rev = listReview(root).revisions.find((r) => r.id === id);
  if (!rev) throw new Error(`no revision with id "${id}"`);
  const img = await loadImage(rev.overlayPath);
  const cv = createCanvas(img.width, img.height);
  cv.getContext('2d').drawImage(img, 0, 0);
  return imageReply(cv, maxSide);
}
