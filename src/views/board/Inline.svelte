<!-- A task's text, with links and tags that work. -->
<script lang="ts">
  import { t } from "../../lib/i18n";
  import { type Token, tokenise } from "./inline";
  import type { BoardUi } from "./ui";

  const { text, path, ui }: { text: string; path: string; ui: BoardUi } = $props();
  const tokens = $derived(tokenise(text));

  function onNote(event: MouseEvent, target: string): void {
    // The right button also arrives here, but is for the card's menu.
    if (event.button > 1) return;
    event.preventDefault();
    event.stopPropagation();
    ui.openLink(event, target, path);
  }
</script>

{#snippet inline(list: Token[])}
  {#each list as token, i (i)}
    {#if token.kind === "text"}{token.text}
    {:else if token.kind === "code"}<code>{token.text}</code>
    {:else if token.kind === "tag"}<a
        href={token.text}
        class="tag"
        aria-label={t("Show only {tag}", { tag: token.text })}
        onclick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          ui.onlyTag(token.text);
        }}>{token.text}</a>
    {:else if token.kind === "note"}<a
        href={token.target}
        class="internal-link"
        data-href={token.target}
        onclick={(event) => onNote(event, token.target)}
        onauxclick={(event) => onNote(event, token.target)}
        onmouseover={(event) => ui.hoverLink(event, token.target, path)}
        onfocus={() => {}}>{token.label}</a>
    {:else if token.kind === "url"}<a
        href={token.url}
        class="external-link"
        target="_blank"
        rel="noopener nofollow"
        onclick={(event) => event.stopPropagation()}>{token.label}</a>
    {:else}<svelte:element this={token.kind}>{@render inline(token.children)}</svelte:element>{/if}
  {/each}
{/snippet}

{@render inline(tokens)}

<style>
  code {
    font-size: 0.9em;
  }
  .tag {
    font-size: 0.85em;
  }
</style>
