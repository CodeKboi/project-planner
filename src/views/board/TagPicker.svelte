<script lang="ts">
  import { t } from "../../lib/i18n";
  import { icon } from "./ui";

  interface Props {
    label: string;
    empty: string;
    value: string[];
    options: string[];
    onchange: (tags: string[]) => void;
  }
  const { label, empty, value, options, onchange }: Props = $props();
  const id = $props.id();
  const left = $derived(options.filter((tag) => !value.includes(tag)));
</script>

<div class="field">
  <label for={id}>{label}</label>
  {#if value.length}
    <div class="tags">
      {#each value as tag (tag)}
        <button
          type="button"
          class="tag"
          aria-label={t("Remove {tag}", { tag })}
          onclick={() => onchange(value.filter((other) => other !== tag))}
        >
          {tag}<span {@attach icon("x")}></span>
        </button>
      {/each}
    </div>
  {/if}
  <select
    {id}
    class="dropdown"
    disabled={!left.length}
    onchange={(event) => {
      const tag = event.currentTarget.value;
      event.currentTarget.value = "";
      if (tag) onchange([...value, tag]);
    }}
  >
    <option value="">{options.length ? (value.length ? t("Add a tag") : empty) : t("No tags in use")}</option>
    {#each left as tag (tag)}<option value={tag}>{tag}</option>{/each}
  </select>
</div>

<style>
  .field {
    margin-bottom: var(--size-4-3);
  }
  label {
    display: block;
    margin-bottom: var(--size-4-1);
    color: var(--text-muted);
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: var(--size-4-1);
    margin-bottom: var(--size-4-1);
  }
  .tag {
    gap: var(--size-2-1);
    height: auto;
    border: none;
    box-shadow: none;
    --icon-size: 12px;
  }
  .tag span {
    display: flex;
  }
  select {
    width: 100%;
    font-size: inherit;
  }
</style>
