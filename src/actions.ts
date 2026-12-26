import type { App } from "obsidian";
import type { Drop } from "./lib/boardTypes";
import type { Destination, NewTask, Status, TaskNode, TaskRef } from "./lib/types";
import type { Planner } from "./planner";

/**
 * What views do to tasks. Each asks the user first where the spec says so, makes one
 * undoable edit, and shows its own notice on failure. They resolve to whether anything was written.
 */
export class Actions {
  constructor(
    readonly app: App,
    readonly planner: Planner,
  ) {}

  /** The freshest reference to a task from the store. */
  ref(path: string, node: TaskNode): TaskRef {
    const { line, parsed } = node.task;
    return { path, line, raw: parsed.raw, id: parsed.fields.id };
  }
  /** Asks about open subtasks when completing a parent. */
  setStatus(_path: string, _node: TaskNode, _status: Status): Promise<boolean> {
    throw new Error("not implemented");
  }
  setText(_path: string, _node: TaskNode, _text: string): Promise<boolean> {
    throw new Error("not implemented");
  }
  /** Applies a drop. Asks about open subtasks, and lists the dependencies a move to another project cuts. */
  drop(_path: string, _node: TaskNode, _drop: Drop): Promise<boolean> {
    throw new Error("not implemented");
  }
  place(_path: string, _node: TaskNode, _beside: TaskNode, _position: "before" | "after"): Promise<boolean> {
    throw new Error("not implemented");
  }
  addTask(_to: Destination, _task: NewTask): Promise<boolean> {
    throw new Error("not implemented");
  }
  addSubtask(_path: string, _parent: TaskNode, _text: string): Promise<boolean> {
    throw new Error("not implemented");
  }
  undo(): Promise<boolean> {
    throw new Error("not implemented");
  }
  /** Opens the edit modal. */
  edit(_path: string, _node: TaskNode): void {
    throw new Error("not implemented");
  }
  /** Shows the task's line in the note. */
  async jump(_path: string, _node: TaskNode): Promise<void> {
    throw new Error("not implemented");
  }
}
