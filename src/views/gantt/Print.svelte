<!-- The sheets to print. Obsidian's own print styles hide everything on the page except what has the class "print". -->
<script lang="ts">
  import type { Drawing } from "./drawing";

  const { pages, title, font, background }: { pages: Drawing[]; title: string; font: string; background: string } = $props();
  const uid = $props.id();
  /** Room above the chart for the title. */
  const TOP = 28;
</script>

<div class="print markdown-project-planner-print" aria-hidden="true" style:font-family={font} style:background>
  {#each pages as { width, height, items }, page (page)}
    <section>
      <!-- One drawing per sheet, because Chromium starts a new page between a heading and an SVG here. -->
      <svg viewBox={`0 ${-TOP} ${width} ${height + TOP}`}>
        <text x="0" y={12 - TOP} font-size="13" font-weight="600">{title}</text>
        {#if pages.length > 1}<text x={width} y={12 - TOP} font-size="11" text-anchor="end">{page + 1} / {pages.length}</text>{/if}
        {#each items as item, i (i)}
          {#if item.kind === "text"}
            <text x={item.x} y={item.y} font-size={item.size} font-weight={item.bold ? 600 : 400} fill={item.fill}>{item.text}</text>
          {:else}
            {const id = $derived(`${uid}-${page}-${i}`)}
            {#if item.fade}
              <linearGradient {id} gradientUnits="userSpaceOnUse" x1={item.fade.from} x2={item.fade.to} y1="0" y2="0">
                <stop offset="0.35" stop-color={item.fill} />
                <stop offset="1" stop-color={item.fade.color} />
              </linearGradient>
            {/if}
            <path
              d={item.d}
              transform={`translate(0 ${item.y})`}
              fill={item.fade ? `url(#${id})` : (item.fill ?? "none")}
              stroke={item.fade ? "none" : (item.stroke ?? "none")}
              stroke-dasharray={item.dash}
              opacity={item.alpha}
            />
          {/if}
        {/each}
      </svg>
    </section>
  {/each}
</div>

<style>
  .markdown-project-planner-print {
    display: none;
  }
  @media print {
    /* The theme's background would show on the rest of the paper. */
    :global(html:has(> body > .markdown-project-planner-print)),
    :global(body:has(> .markdown-project-planner-print)) {
      background: white !important;
    }
    .markdown-project-planner-print {
      display: block;
      page: markdown-project-planner-gantt;
      color: #222;
      print-color-adjust: exact;
    }
    section {
      /* Instead of a page margin, which would show the colour of the window. */
      padding: 10mm;
      break-after: page;
      break-inside: avoid;
    }
    section:last-child {
      break-after: auto;
    }
    svg {
      display: block;
      width: 100%;
      height: auto;
      overflow: hidden;
    }
    @page markdown-project-planner-gantt {
      size: landscape;
      margin: 0;
    }
  }
</style>
