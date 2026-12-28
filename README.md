# Markdown Project Planner

Markdown Project Planner turns the checkboxes in an Obsidian note into a project you can plan on a board, in a dependency graph and on a Gantt chart. The note holds the plan: every change you make in a view is written back to its Markdown.

It needs Obsidian 1.13.0 or later. It works without the Dataview and Tasks plugins, and reads the dates, priorities, IDs and dependencies they write. Recurring tasks (🔁) are not supported: that field stays in the text, and completing the task doesn't create the next one.

## Getting started

1. Run the command **New project** and give it a name. This creates a note with a project ID.
2. Write tasks as checkboxes in that note.
3. Open the board, graph or Gantt chart with its command or its icon in the ribbon.

## Project notes

One note is one project. A property at the top of the note, `project`, makes it one:

```markdown
---
project: garden-shed
project_color: "#4a9"
milestones:
  - name: Roof on
    date: 2026-03-20
---

## Design
- [x] Measure the site 📅 2026-02-20 ✅ 2026-02-19
- [/] Draw up the frame 🆔 frame 🛫 2026-03-02 🔚 2026-03-05 📅 2026-03-06 📊 40
    - [ ] Pick timber sizes
    - [ ] Draw joints
        Plain text under a task is its description.

## Build
- [ ] Order timber 🆔 timber 📅 2026-03-06
- [ ] Weld the frame ⛔ frame,timber 🛫 2026-03-09 🔚 2026-03-11 👤 Ravi
- [ ] Cut timber 🌳 frame 🛫 2026-03-04 ⏱️ 6h
```

| Property | Meaning |
| --- | --- |
| `project` | The project ID: lowercase letters, digits and hyphens. Each project needs its own; notes that share an ID are left out until one is changed |
| `project_name` | Optional. The name shown in the views, instead of the note's file name |
| `project_color` | Optional. A CSS colour. Put quotes around one that starts with `#` |
| `parent_project` | Optional. The ID of the project this is a sub-project of |
| `milestones` | Optional. A list with a `name` and a `date` for each, shown on the Gantt chart. Edit it in source mode |

- Every checkbox in the note is a task, except in code blocks, comments, quotes and callouts.
- A checkbox indented under another is its subtask.
- The heading above a task is its section.

Only the property makes a project. A `project:: my-project` line in the text, which earlier versions used, does not. The command **Convert old project notes** finds such notes and, after asking, moves the ID and other project fields to properties.

### Statuses

| Checkbox | Status |
| --- | --- |
| `- [ ]` | To do |
| `- [/]` | In progress |
| `- [x]` | Done |
| `- [-]` | Cancelled |

You can choose other characters in the settings. A character that isn't known counts as to do.

## Task fields

Fields go on the same line as the task, as emoji or as Dataview fields. You can mix the two.

| Field | Emoji | Dataview | Meaning |
| --- | --- | --- | --- |
| Start | `🛫 2026-03-02` | `[start:: 2026-03-02]` | First planned day |
| End | `🔚 2026-03-05` | `[end:: 2026-03-05]` | Last planned day |
| Due | `📅 2026-03-06` | `[due:: 2026-03-06]` | Deadline |
| Scheduled | `⏳ 2026-03-03` | `[scheduled:: 2026-03-03]` | Day you plan to work on it |
| ID | `🆔 frame` | `[id:: frame]` | Name that other tasks in the note refer to |
| Depends on | `⛔ frame,timber` | `[dependsOn:: frame, timber]` | IDs of the tasks this one waits on |
| Parent | `🌳 frame` | `[parent:: frame]` | ID of its parent, for a subtask that isn't indented under it |
| Priority | `🔺` `⏫` `🔼` `🔽` `⏬` | `[priority:: high]` | `highest`, `high`, `medium`, `low` or `lowest` |
| Progress | `📊 40` | `[progress:: 40]` | Percent, from 0 to 100. A plain `40%` at the end of the line works too |
| People | `👤 Ravi, Ana` | `[people:: Ravi, Ana]` | Who it is for |
| Hours | `⏱️ 12h` | `[hours:: 12]` | Effort |
| Hours per day | `🔋 6h` | `[hoursPerDay:: 6]` | Used with the hours to work out how long a task takes |
| Starred | `⭐` | `[starred:: true]` | For the filter on the board |
| Created | `➕ 2026-02-01` | `[created:: 2026-02-01]` | Day it was written down |
| Done | `✅ 2026-02-19` | `[completion:: 2026-02-19]` | Added when you complete a task |
| Cancelled | `❌ 2026-02-19` | `[cancelled:: 2026-02-19]` | Added when you cancel a task |

- Dates are written as `YYYY-MM-DD`.
- Tags such as `#urgent` are ordinary Obsidian tags.
- New fields are written as emoji, also on lines that have Dataview fields, unless you choose Dataview as the default style. Fields that are already there keep their form. **Write fields in this note as emoji** changes them.
- People as emoji have no closing mark, so put `👤` last or before another field. Words behind it would count as part of the name.
- Dependencies stay within one note. A task can wait on several others, but not in a circle.
- Setting the progress to 100 completes the task. Completing a task sets its progress to 100 if it has that field.
- Completing the last open subtask completes the parent, and reopening one opens it again. Completing a parent with open subtasks asks what to do with them.

## Autocomplete

In a project note, suggestions open as you type a task: first the fields, then the values of the one you pick. Type a keyword and a space to go straight to its values: `due`, `start`, `end`, `sched`, `after`, `parent`, `id`, `prio`, `prog`, `who`, `hours` or `star`.

- Dates can be typed as `fri`, `in 3d`, `5 mar` or `end of week`.
- `after` lists the other tasks in the note. A task you pick gets an ID if it has none. Use it again to add another dependency.
- `id` offers a random ID and one made from the task's text. You can also type your own after 🆔.
- Escape closes the suggestions for the line you are on.

## Views

Edits in every view go to the note straight away. The undo button, or the command **Undo last planner edit**, takes back the last one.

### Board

Shows tasks from one or more projects as cards, grouped by status, due date, project, section, priority, person or tag. Drag a card to another column to change the task. For example, dropping it under a person assigns it to them.

- Add a second grouping as swimlanes, sort the cards, and filter by text, tag or star. Save a combination as a preset.
- Subtasks are a checklist on their parent's card, or cards of their own.
- Double-click a card to edit it. Right-click it for more.

### Graph

Shows one project, with arrows from each task to the ones that wait on it. The colours and markers tell you which tasks are done, which can start next and which have to wait.

- Click a task to open its details, where you can edit it. Click its marker to complete it.
- Parents open to show their subtasks.
- Search highlights matching tasks.

### Gantt

Shows tasks on a timeline, grouped by project and section, or by status, tag or person.

- Drag a bar to move it, or its edges to change the start or end. Drag from the dot behind a bar to a task that has to wait on it.
- When the end of a task moves, the tasks that wait on it move by the same number of days.
- Tasks without dates get a suggestion, which you can accept one by one or all at once.
- Rows have buttons to add a subtask, to wait on another task, and to make the task a subtask of another or take it out of its parent. They show when you point at or select a row, and are also in its right-click menu.
- A warning marks tasks that are overdue, late, stalled, dated the wrong way round, or planned before something they wait on.
- Export the chart as a PNG image, or print it on desktop.

### Graph in a note

A code block with a project ID shows that project's graph in any note, in reading view and live preview. It can't be edited there. The command **Insert project graph** writes the block for you.

````markdown
```markdown-project-planner
garden-shed
```
````

## Sub-projects

A task can stand for a whole project of its own. Its line links to the other project note, and that note names this project as its parent:

```markdown
- [ ] Roof [[Shed roof]]
```

```markdown
---
project: shed-roof
parent_project: garden-shed
---

- [ ] Choose the tiles
```

The task then takes its progress and dates from the sub-project, and is completed when all tasks there are done.

**Promote to sub-project** moves the subtasks of a task to a new project note. **Merge sub-project back** does the reverse and moves the sub-project's note to the trash. It first lists any text that wouldn't come along.

## Companion notes

**Create or open companion note** makes a note for a longer description of a task and links it from the task's line. If there is one already, it opens that. The settings have a folder and a template for these notes. A template can use `{{title}}`, `{{project}}` and `{{date}}`.

## Commands

| Command | What it does |
| --- | --- |
| New project | Creates a project note |
| Open board, Open graph, Open Gantt | Opens a view in a new tab |
| Add task to project | Adds a task without opening the note |
| Undo last planner edit | Takes back the last change the plugin made |
| Refresh | Reads all project notes again |
| Insert project graph | Writes a graph block at the cursor |
| Write fields in this note as emoji | Changes the Dataview fields of a project note |
| Convert old project notes | Turns `project::` lines into properties |

These work on the task the cursor is on:

| Command | What it does |
| --- | --- |
| Edit task under cursor | Opens a window with all fields and subtasks |
| Add subtask | Asks for its text and adds it below the task |
| Indent task, Outdent task | Makes it a subtask of the task above, or moves it up a level |
| Set status, Set progress | Asks for the new value |
| Set due date, Set start date, Set end date | Asks for the date |
| Reschedule dependents | After you change an end date by hand, moves the tasks that wait on this one |
| Create or open companion note | See [Companion notes](#companion-notes) |
| Promote to sub-project, Merge sub-project back | See [Sub-projects](#sub-projects) |

The commands have no hotkeys of their own. You can set them in Obsidian under **Settings > Hotkeys**.

## Keyboard shortcuts in the views

Tab moves to the cards, the graph or the rows first.

| View | Key | Action |
| --- | --- | --- |
| Board | Enter | Edit the card |
| Board | Ctrl/Cmd+Enter | Show the task in its note |
| Board | Space | Pick up the card, or drop it |
| Board | Arrow keys | Move a picked-up card: up and down in its column, left and right to another |
| Board | Escape | Put a picked-up card back |
| Graph | Arrow keys | Go along the dependencies |
| Graph | Space | Show or hide subtasks |
| Graph | X | Complete or reopen the task |
| Graph | Enter, Escape | Open or close the details |
| Graph | +, -, 0 | Zoom in, zoom out, fit |
| Gantt | Up, Down | Go to another row |
| Gantt | Page Up, Page Down, Home, End | Go further through the rows |
| Gantt | Right, Left | Open or close a row, or go to its bar and back |
| Gantt | Shift+Left, Shift+Right | Move the selected bar or milestone by a day |
| Gantt | Space | Open or close a row |
| Gantt | X | Complete or reopen the task |
| Gantt | Enter | Edit the task |

In the list of subtasks in the edit window, Tab and Shift+Tab indent and outdent, Alt+Up and Alt+Down reorder, and Space completes.

## Settings

- **New projects:** folder and template.
- **Task syntax:** emoji or Dataview for new fields, how several dependencies are written, and whether to add done and cancelled dates.
- **Status characters:** the character in the checkbox for each status.
- **Autocomplete:** automatic, only after typing `@`, or off, and how much text a task needs first.
- **Subtasks:** how many levels to show, and whether to write the progress and dates of parents to the note. That is off by default, because it replaces dates you set on a parent yourself.
- **Board:** default grouping, first day of the week, and what cards show.
- **Graph:** direction, and whether to show done tasks.
- **Gantt:** count only working days, default zoom, and when a task counts as stalled.
- **Companion notes:** folder and template.
- **Advanced:** debug logging.

## Your notes stay yours

- Everything about your tasks is plain Markdown in your own notes. Without the plugin they stay readable, and you can keep editing them.
- The plugin makes no network requests. It has no account and collects no usage data.
- An edit changes only the lines it is about. If a task changed in the meantime and can't be found, nothing is written.
- The plugin's `data.json` holds your settings and board presets. For the stalled warning it also keeps the paths of project notes, with a hash and a date for each task in progress, but not the text of tasks.

## Manual installation

1. In your vault, create the folder `.obsidian/plugins/markdown-project-planner`.
2. Put `main.js` and `manifest.json` from a release in it. There is no `styles.css`, because the styles are part of `main.js`.
3. Restart Obsidian, or reload the list under **Settings > Community plugins**, and turn on Markdown Project Planner.

To update, replace both files and restart Obsidian.

## Development

You need Node.js 24 or 26.

| Command | What it does |
| --- | --- |
| `npm ci` | Installs the dependencies |
| `npm run dev` | Builds `main.js` and rebuilds it when a file changes |
| `npm run build` | Checks the types and builds `main.js` for a release |
| `npm run check` | Checks the types |
| `npm run lint` | Runs ESLint |
| `npm test` | Runs the tests |
| `npm run messages <file>` | Writes every text of the interface to a file, as the start of a translation |

Both `dev` and `build` write `main.js` in this folder. If the folder is in a vault, that is the copy Obsidian uses. Set `OUTFILE` to write it somewhere else.

## Making a release

1. Set the new version in `manifest.json` and `package.json`. `npm version 1.0.0 --no-git-tag-version` does the second, and `package-lock.json` with it.
2. In `versions.json`, add the version with the `minAppVersion` from `manifest.json`.
3. Commit, then tag the commit with exactly the version, without a "v", and push both:

   ```sh
   git tag 1.0.0
   git push origin main 1.0.0
   ```

4. The release workflow on GitHub checks, tests and builds the plugin, and makes a draft release with `main.js` and `manifest.json`. It stops if the tag isn't the version in `manifest.json`.
5. Open the draft, write what changed, and publish it.

## Licence

[MIT](LICENSE). The plugin includes Cytoscape.js, dagre, Svelte and svelte-dnd-action, which have the MIT licence too.
