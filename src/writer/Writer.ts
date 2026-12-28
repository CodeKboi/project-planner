import { t } from "../lib/i18n";
import type { EditResult, Intent } from "../lib/types";
import { hash } from "../store/activity";
import { EditError, type WriteContext } from "./apply";
import { applyAcross, type FileChange, pathsOf } from "./transfer";

/** The file operations the writer needs. Obsidian's vault in the plugin. */
export interface NoteFiles {
  read(path: string): Promise<string>;
  /** Changes a note atomically. */
  process(path: string, change: (text: string) => string): Promise<void>;
  /** Fails if the note exists. */
  create(path: string, text: string): Promise<void>;
  trash(path: string): Promise<void>;
}

/** The lines an edit replaced, with the text around them to find them again. */
interface LineStep {
  path: string;
  start: number;
  before: string[];
  after: string[];
  /** The lines around it, see `around`. */
  near: (string | undefined)[];
  /** Of the whole note after the edit. While it is the same, the lines are where they were. */
  textAfter: string;
}
/** A note that was created or removed as a whole. */
interface FileStep {
  path: string;
  before: string | null;
  after: string | null;
}
type UndoStep = LineStep | FileStep;
const isLineStep = (step: UndoStep): step is LineStep => "start" in step;

const UNDO_LIMIT = 100;

/** Runs every edit of every view, one at a time, and remembers how to undo it. */
export class Writer {
  /** Each entry is undone as a whole. */
  private readonly history: UndoStep[][] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly files: NoteFiles,
    private readonly context: () => WriteContext,
    /** Told a note's full text after each write, before anyone else sees it. Null if the note is gone. */
    private readonly onWrite: (path: string, text: string | null) => void = () => {},
  ) {}

  /** With `join`, undo takes the edit back together with the one before. */
  dispatch(intent: Intent, { join = false } = {}): Promise<EditResult> {
    return this.enqueue(async () => {
      const changes = await this.apply(pathsOf(intent), (read) => applyAcross(intent, read, this.context()));
      const steps = changes.map(toStep);
      if (!steps.length) return { ok: true, changed: false };
      const last = this.history[this.history.length - 1];
      if (join && last) last.push(...steps);
      else this.history.push(steps);
      if (this.history.length > UNDO_LIMIT) this.history.shift();
      const shifted = changes.find((change) => change.shifted)?.shifted;
      return shifted ? { ok: true, changed: true, shifted } : { ok: true, changed: true };
    });
  }

  undo(): Promise<EditResult> {
    return this.enqueue(async () => {
      const entry = this.history.pop();
      if (!entry) return { ok: false, reason: t("There is nothing to undo.") };
      // Notes that were removed have nothing to read.
      const gone = new Set(entry.filter((step) => !isLineStep(step) && step.after === null).map((step) => step.path));
      const paths = [...new Set(entry.map((step) => step.path))].filter((path) => !gone.has(path));
      await this.apply(paths, (read) => revertAll(entry, read));
      return { ok: true, changed: true };
    });
  }

  /** Keeps undo working after a note is renamed. */
  renamed(oldPath: string, path: string): void {
    for (const step of this.history.flat()) if (step.path === oldPath) step.path = path;
  }

  /** Works out the changes, writes them and returns those that made a difference. With one note this is atomic; with more, a failure puts the others back. */
  private async apply(paths: string[], plan: (read: (path: string) => string) => FileChange[]): Promise<FileChange[]> {
    const [only] = paths;
    let changes: FileChange[] = [];
    if (paths.length === 1 && only !== undefined) {
      let extra = false;
      await this.process(only, (text) => {
        changes = plan(() => text);
        extra = changes.some((change) => change.path !== only || change.after === null);
        return extra ? text : (changes[0]?.after ?? text);
      });
      if (extra) await this.commit(changes);
    } else {
      const texts = new Map<string, string>();
      for (const path of paths) texts.set(path, await this.files.read(path));
      changes = plan((path) => {
        const text = texts.get(path);
        if (text === undefined) throw new Error(`${path} was not read`);
        return text;
      });
      await this.commit(changes);
    }
    return changes.filter((change) => change.before !== change.after);
  }

  private async commit(changes: FileChange[]): Promise<void> {
    const done: FileChange[] = [];
    try {
      for (const change of changes) {
        await this.write(change);
        done.push(change);
      }
    } catch (error) {
      for (const { path, before, after } of done.reverse()) await this.write({ path, before: after, after: before });
      throw error;
    }
  }

  private async write({ path, before, after }: FileChange): Promise<void> {
    if (before === after) return;
    if (before === null && after !== null) {
      await this.files.create(path, after);
      this.onWrite(path, after);
    } else if (after === null) {
      if ((await this.files.read(path)) !== before) throw new EditError(t("The note changed in the meantime, so nothing was written. Try again."));
      await this.files.trash(path);
      this.onWrite(path, null);
    } else {
      await this.process(path, (text) => {
        if (text !== before) throw new EditError(t("The note changed in the meantime, so nothing was written. Try again."));
        return after;
      });
    }
  }

  private async process(path: string, change: (text: string) => string): Promise<void> {
    // Obsidian may swallow or wrap what the callback throws, so carry it out by hand.
    let failure: unknown;
    await this.files.process(path, (text) => {
      try {
        const next = change(text);
        if (next !== text) this.onWrite(path, next);
        return next;
      } catch (error) {
        failure = error;
        return text;
      }
    });
    if (failure instanceof Error) throw failure;
  }

  private enqueue(run: () => Promise<EditResult>): Promise<EditResult> {
    const result = this.queue.then(run).catch((error: unknown): EditResult => {
      if (error instanceof EditError) return { ok: false, reason: error.message };
      console.error("Markdown Project Planner: edit failed", error);
      return { ok: false, reason: t("The note could not be written.") };
    });
    this.queue = result;
    return result;
  }
}

function toStep({ path, before, after }: FileChange): UndoStep {
  return before === null || after === null ? { path, before, after } : diff(path, before, after);
}

function revertAll(steps: UndoStep[], read: (path: string) => string): FileChange[] {
  const now = new Map<string, string | null>();
  const original = new Map<string, string | null>();
  for (const step of [...steps].reverse()) {
    if (!now.has(step.path)) {
      const text = !isLineStep(step) && step.after === null ? null : read(step.path);
      original.set(step.path, text);
      now.set(step.path, text);
    }
    const text = now.get(step.path) ?? null;
    if (isLineStep(step)) now.set(step.path, revert(text ?? "", step));
    else if (text === step.after) now.set(step.path, step.before);
    else throw new EditError(t("The note has changed since that edit, so it can't be undone."));
  }
  return [...now].map(([path, after]) => ({ path, before: original.get(path) ?? null, after }));
}

/** The lines directly above and below a range, and the nearest ones with text. Undefined at the edge of the note. */
function around(lines: string[], from: number, to: number): (string | undefined)[] {
  const hasText = (line: string) => line.trim() !== "";
  return [lines[from - 1], lines[to], lines.slice(0, from).reverse().find(hasText), lines.slice(to).find(hasText)];
}

function diff(path: string, before: string, after: string): LineStep {
  const [a, b] = [before.split("\n"), after.split("\n")];
  const shortest = Math.min(a.length, b.length);
  let start = 0;
  while (start < shortest && a[start] === b[start]) start++;
  let tail = 0;
  while (tail < shortest - start && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return {
    path, textAfter: hash(after), start, before: a.slice(start, a.length - tail), after: b.slice(start, b.length - tail),
    near: around(b, start, b.length - tail),
  };
}

function revert(text: string, step: LineStep): string {
  const lines = text.split("\n");
  let at = step.start;
  if (hash(text) !== step.textAfter) {
    // The note was changed elsewhere since. Only an unmistakable place will do.
    const places = [...lines.keys(), lines.length].filter((at) => step.after.every((line, i) => lines[at + i] === line));
    const likeness = (at: number) => around(lines, at, at + step.after.length).filter((line, i) => line === step.near[i]).length;
    const hasText = step.after.some((line) => line.trim());
    const likely = places.filter((at) => (hasText ? places.length === 1 || likeness(at) > 0 : likeness(at) === 4));
    at = likely.length === 1 ? (likely[0] ?? -1) : -1;
  }
  if (at < 0) throw new EditError(t("The note has changed since that edit, so it can't be undone."));
  lines.splice(at, step.after.length, ...step.before);
  return lines.join("\n");
}
