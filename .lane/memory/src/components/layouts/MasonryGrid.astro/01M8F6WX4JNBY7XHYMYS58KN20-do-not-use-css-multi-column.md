---
id: 01M8F6WX4JNBY7XHYMYS58KN20
anchor: masonry-column
created: 2026-11-27T19:14:45Z
norm: '1'
---

Do not use CSS multi-column (column-count) for MasonryGrid: in Safari/WebKit, GPU-composited card transforms (will-change, scale3d hover, or WAAPI FLIP animations) inside CSS multi-column containers break clip rects for columns 2+, causing cards to vanish or flicker across columns. Keep real flex column containers (.masonry-column) and dispatch masonry:relayout when filtering items.
