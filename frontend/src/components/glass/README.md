# Glass controls

The optics engine is vendored from [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass), the implementation behind [the requested reference](https://liquidglass.onemorethink.dev/). MIT licence: `vendor/LICENSE`.

Source files retrieved 2 December 2026:

- `engine.ts`: Git blob `8c79f36fd42d8b535dcfd710dd33636d0d53227a`, unchanged.
- `paint-navigation.ts`: adapted from `glass-lens.tsx`, blob `cbf1a28a855e665c22313a52a948dd262e2f4c9f`. It paints only the dock's four static icons in their existing colours. Labels, badges and the flower stay in the DOM above the glass so small text remains sharp.
- `ControlGlass.tsx`: Florrie's adapter for native navigation buttons and confirmed tool preferences. It uses the reference's springs and optics with a gentler bend for the small navigation icons, without changing native activation or adding a second source of saved state.

No runtime package dependencies, remote assets, telemetry or page snapshots. The renderer sees only static navigation icons or a generated switch track. It does not traverse the page, forms or client records. The dock canvas is removed when privacy mode is on. Reduced motion/transparency, increased contrast, forced colours, missing WebGL2 and context loss retain the CSS controls. Backgrounding removes views and textures. One shared WebGL2 context serves the visible 2D canvases; its loop sleeps once movement finishes. The MIT notice also ships in `public/third-party-licenses/liquid-glass.txt`.

No font files, families, sizes or weights are changed by this feature. The flower retains tap-to-open and hold-to-talk. Switch position changes only after the preference write is confirmed.
