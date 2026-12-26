import type { EditResult, Intent } from "../lib/types";
import { applyIntent, EditError, type WriteContext } from "./apply";

/** The one file operation the writer needs. Obsidian's `vault.process` in the plugin. */
export interface NoteFiles {
  process(path: string, change: (text: string) => string): Promise<void>;
}

/** The lines an edit replaced, with the text around them to find them again. */
interface UndoStep {
  path: string;
  start: number;
  before: string[];
  after: string[];
  /** Neighbouring lines; undefined at the edge of the note. */
  above: string | undefined;
  below: string | undefined;
}

const UNDO_LIMIT = 100;

/** Runs every edit of every view, one at a time, and remembers how to undo it. */
export class Writer {
  private readonly steps: UndoStep[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly files: NoteFiles,
    private readonly context: () => WriteContext,
    /** Told the note's full text after each write, before anyone else sees it. */
    private readonly onWrite: (path: string, text: string) => void = () => {},
  ) {}

  dispatch(intent: Intent): Promise<EditResult> {
    const path = intentPath(intent);
    return this.enqueue(async () => {
      let step: UndoStep | null = null;
      await this.write(path, (text) => {
        const next = applyIntent(text, intent, this.context());
        step = next === text ? null : diff(path, text, next);
        return next;
      });
      if (!step) return { ok: true, changed: false };
      this.steps.push(step);
      if (this.steps.length > UNDO_LIMIT) this.steps.shift();
      return { ok: true, changed: true };
    });
  }

  undo(): Promise<EditResult> {
    return this.enqueue(async () => {
      const step = this.steps.pop();
      if (!step) return { ok: false, reason: "There is nothing to undo." };
      await this.write(step.path, (text) => revert(text, step));
      return { ok: true, changed: true };
    });
  }

  /** Keeps undo working after a note is renamed. */
  renamed(oldPath: string, path: string): void {
    for (const step of this.steps) if (step.path === oldPath) step.path = path;
  }

  private async write(path: string, change: (text: string) => string): Promise<void> {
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
      console.error("Project Planner: edit failed", error);
      return { ok: false, reason: "The note could not be written." };
    });
    this.queue = result;
    return result;
  }
}

function intentPath(intent: Intent): string {
  if ("path" in intent) return intent.path;
  return intent.type === "addSubtask" ? intent.parent.path : intent.task.path;
}

function diff(path: string, before: string, after: string): UndoStep {
  const [a, b] = [before.split("\n"), after.split("\n")];
  const shortest = Math.min(a.length, b.length);
  let start = 0;
  while (start < shortest && a[start] === b[start]) start++;
  let tail = 0;
  while (tail < shortest - start && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return {
    path, start, before: a.slice(start, a.length - tail), after: b.slice(start, b.length - tail),
    above: a[start - 1], below: tail ? a[a.length - tail] : undefined,
  };
}

function revert(text: string, step: UndoStep): string {
  const lines = text.split("\n");
  const matches = (at: number) => step.after.every((line, i) => lines[at + i] === line);
  const surrounded = (at: number) => lines[at - 1] === step.above && lines[at + step.after.length] === step.below;

  let at = -1;
  if (matches(step.start) && (step.after.length > 0 || surrounded(step.start))) at = step.start;
  else {
    // The note has shifted. Only an unmistakable match will do.
    const found = lines.map((_, i) => i).filter((i) => matches(i) && (step.after.length ? step.after.some((l) => l.trim()) : surrounded(i)));
    if (found.length === 1) at = found[0] ?? -1;
  }
  if (at < 0) throw new EditError("The note has changed since that edit, so it can't be undone.");
  lines.splice(at, step.after.length, ...step.before);
  return lines.join("\n");
}
