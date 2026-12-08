import diff, { DELETE, EQUAL, INSERT } from "fast-diff";
import { foldEffect, foldedRanges, unfoldEffect } from "@codemirror/language";
import type {
  ChangeSet,
  ChangeSpec,
  EditorState,
  StateEffect,
} from "@codemirror/state";

export function diffAndPrepareChanges(
  oldString: string,
  newString: string,
): ChangeSpec[] {
  const diffs = alignToLineStarts(diff(oldString, newString));

  let startIndex = 0;
  const changes: ChangeSpec[] = [];
  for (const part of diffs) {
    if (part[0] === INSERT) {
      changes.push({ from: startIndex, insert: part[1] });
    } else if (part[0] === EQUAL) {
      startIndex += part[1].length;
    } else if (part[0] === DELETE) {
      changes.push({ from: startIndex, to: startIndex + part[1].length });
      startIndex += part[1].length;
    }
  }
  return changes;
}

type Diff = [number, string];

/**
 * fast-diff places a pure insertion or deletion at an arbitrary one of its
 * equivalent positions, often splitting a whole-line edit across two lines
 * (`foo\n* [ ] ` instead of `* [ ] foo\n`). Slide each one to where it
 * starts and ends on line starts, the shape the line-based merge and the
 * external-presence hunks expect.
 */
function alignToLineStarts(raw: Diff[]): Diff[] {
  const diffs: Diff[] = [[EQUAL, ""], ...raw, [EQUAL, ""]];
  for (let i = 0; i < diffs.length; i++) {
    const [op, edit] = diffs[i];
    if (op === EQUAL) continue;
    const prev = diffs[i - 1];
    const next = diffs[i + 1];
    if (prev[0] !== EQUAL || next[0] !== EQUAL) continue;

    const left = prev[1];
    const text = left + edit + next[1];
    const len = edit.length;
    const score = (at: number) =>
      (at === 0 || text[at - 1] === "\n" ? 1 : 0) +
      (at + len === text.length || text[at + len - 1] === "\n" ? 1 : 0);

    let from = left.length;
    while (from > 0 && text[from - 1] === text[from + len - 1]) from--;
    let best = left.length;
    for (let at = from; ; at++) {
      if (score(at) > score(best)) best = at;
      if (at + len >= text.length || text[at] !== text[at + len]) break;
    }
    if (best === left.length) continue;

    prev[1] = text.slice(0, best);
    diffs[i] = [op, text.slice(best, best + len)];
    next[1] = text.slice(best + len);
  }
  return diffs.filter(([, text]) => text.length > 0);
}

/**
 * Effects to dispatch along with `changes`, a minimal-diff edit, so that
 * folds follow text the edit moved. A diff knows nothing about moves: when
 * an outline command swaps two items, a fold inside them either disappears
 * with the deleted lines or stays on lines that now hold the other item
 * (#1050). Each fold the edit touches is looked for again in the edited part
 * of the new text, as its header line plus folded content at a line start,
 * nearest to where the diff mapped it. A fold whose text isn't found is left
 * the way the editor mapped it.
 */
export function refoldMovedText(
  before: EditorState,
  changes: ChangeSet,
): StateEffect<unknown>[] {
  const folds = foldedRanges(before);
  if (folds.size === 0 || changes.empty) return [];
  let editFrom = Number.POSITIVE_INFINITY;
  let editTo = 0;
  changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    editFrom = Math.min(editFrom, fromB);
    editTo = Math.max(editTo, toB);
  });
  let doc: string | undefined;
  const unfold: FoldRange[] = [];
  const fold: FoldRange[] = [];
  folds.between(0, before.doc.length, (from, to) => {
    const lineStart = before.doc.lineAt(from).from;
    if (!changes.touchesRange(lineStart, to)) return;
    const text = before.sliceDoc(lineStart, to);
    const near = changes.mapPos(lineStart, 1);
    doc ??= changes.apply(before.doc).toString();
    let best = -1;
    for (
      let i = doc.indexOf(text, Math.max(0, editFrom - text.length + 1));
      i !== -1 && i <= editTo;
      i = doc.indexOf(text, i + 1)
    ) {
      if (i > 0 && doc[i - 1] !== "\n") continue;
      if (fold.some((f) => f.from === i + from - lineStart)) continue;
      if (best === -1 || Math.abs(i - near) < Math.abs(best - near)) best = i;
    }
    if (best === -1) return;
    const moved = { from: best + from - lineStart, to: best + text.length };
    // Where the editor maps this fold, if it survives the edit
    const mapped = {
      from: changes.mapPos(from, 1),
      to: changes.mapPos(to, -1),
    };
    if (moved.from === mapped.from && moved.to === mapped.to) return;
    unfold.push(mapped);
    fold.push(moved);
  });
  // Unfolds go first, so that a fold landing on a range another fold left
  // is kept. Folds in one transaction have to be in document order.
  fold.sort((a, b) => a.from - b.from);
  return [
    ...unfold.map((range) => unfoldEffect.of(range)),
    ...fold.map((range) => foldEffect.of(range)),
  ];
}

type FoldRange = { from: number; to: number };
