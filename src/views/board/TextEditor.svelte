<!-- Edits a task's text on its card. -->
<script lang="ts">
  import { t } from "../../lib/i18n";
  import { onMount, untrack } from "svelte";

  interface Props {
    value: string;
    /** Resolves to whether the text was written. */
    save: (text: string) => Promise<boolean>;
    /** `refocus` when it was closed by keyboard. */
    close: (refocus: boolean) => void;
  }
  const { value, save, close }: Props = $props();

  let area: HTMLTextAreaElement;
  const original = untrack(() => value);
  let text = $state(original);
  let saving = false;
  let closed = false;

  onMount(() => {
    area.focus();
    area.setSelectionRange(text.length, text.length);
    fit();
  });

  function fit(): void {
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight + area.offsetHeight - area.clientHeight}px`;
  }

  function finish(refocus: boolean): void {
    if (closed) return;
    closed = true;
    close(refocus);
  }

  async function submit(refocus: boolean): Promise<void> {
    if (saving || closed) return;
    const next = text.replace(/\s+/g, " ").trim();
    if (!next || next === original) return finish(refocus);
    saving = true;
    // When it can't be saved, what was typed stays here.
    const saved = await save(next).catch(() => false);
    saving = false;
    if (saved) finish(refocus);
  }

  function onKey(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === "Enter") void submit(true);
    else if (event.key === "Escape") finish(true);
    else return;
    event.preventDefault();
  }
</script>

<textarea
  bind:this={area}
  bind:value={text}
  rows="1"
  aria-label={t("Task text")}
  oninput={fit}
  onkeydown={onKey}
  onblur={() => void submit(false)}
></textarea>

<style>
  textarea {
    flex: 1;
    min-width: 0;
    margin: -3px;
    padding: 2px;
    border-radius: var(--radius-s);
    font: inherit;
    line-height: inherit;
    resize: none;
    overflow: hidden;
  }
</style>
