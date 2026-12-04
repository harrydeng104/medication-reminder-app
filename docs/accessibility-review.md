# Accessibility review

Scope: preliminary review against WCAG 2.2 Level A/AA, December 4, 2026.
Reviewed the current React markup, CSS, voice timing, and configured colors.
Browser automation was unavailable, so this is not a conformance assessment.
No screen-reader, keyboard, zoom, or device tests were completed in this review.

## Findings

| Area | Finding | Suggested next step |
| --- | --- | --- |
| Use of color, 1.4.1 (A) | Listening now has a visible Mandarin/English label as well as the green background. The existing screen-reader status remains; the visible duplicate is hidden from assistive technology. | The identified color-only cue is addressed in code. Confirm the label's appearance on the target devices. |
| Timing adjustable, 2.2.1 (A) | Listening has fixed initial-silence, silence-after-speech, and overall limits. There is no user adjustment or extension. This is a likely gap; no applicable exception or equivalent untimed response workflow has been established. | Review the time limits and available alternatives. Show answer helps users bypass speech but does not establish that timed recall meets this criterion. Voice changes remain deferred. |
| Focus order, 2.4.3 (A) | Start and Show answer are conditionally removed during transitions, without explicit focus transfer. Removal can lose keyboard focus; actual browser behavior has not been checked. | Test Start -> listening -> completion, errors, and removing a saved reminder with a keyboard before deciding the smallest fix. |
| Status messages, 4.1.3 (AA) | Status/alert roles and screen-reader-only listening text exist, but announcement order and dynamically inserted messages have not been tested. | Check Mandarin and English announcements with VoiceOver and a desktop screen reader. |
| Reflow/resize/text spacing, 1.4.4/1.4.10/1.4.12 (AA) | Relative font sizes, wrapping, and constrained input widths are present. The circular button, grid, dialog, and settings menu still need narrow-screen and enlarged-text checks. | Test 200% text enlargement, 320-CSS-pixel width, increased text spacing, and portrait/landscape. |
| Keyboard/dialog/focus visibility, 2.1.1/2.1.2 (A), 2.4.7/2.4.11 (AA) | Native buttons, inputs, details, and dialog are used. The menu supports Escape; view switches move focus; buttons have a visible focus outline. Runtime behavior and focus obstruction remain unverified. | Check tab order, dialog trapping/return, Escape, and all settings actions without a pointer. |
| Target size, 2.5.8 (AA) | The ellipsis is at least 44 x 44 CSS pixels; main elder controls are larger. Settings buttons have inherited text and padding, but rendered sizes/spacing were not measured. | Check smaller controls against the 24 x 24 CSS-pixel minimum or spacing exceptions; 48 pixels is not a universal AA requirement. |

## Positive code findings

- Page title and language are declared; bilingual interface spans identify
  Mandarin and English. Dynamic content and diagnostics still need spoken-language checks.
- Inputs have wrapping labels and required attributes; actions use native buttons.
- Hidden views use the HTML hidden attribute; the elder heading remains available
  to screen readers.
- Prompts and answers have visible equivalents; Show answer provides a non-voice
  route during a started reminder.
- There is no flashing animation or drag-only control in the reviewed interface.

These are useful foundations, not proof that every associated criterion passes.

## Calculated contrast

Calculated WCAG relative-luminance ratios from the CSS colors, not screenshots:

| Foreground/background | Ratio |
| --- | ---: |
| White/red primary button (#b4232c) | 6.53:1 |
| White/hover red (#961c24) | 8.44:1 |
| Dark text (#222)/pale red | 11.91:1 |
| Dark text/pale yellow | 14.36:1 |
| Dark text/pale green | 13.42:1 |
| Secondary English (#595959)/pale red | 5.24:1 |
| Secondary English/pale yellow | 6.32:1 |
| Secondary English/pale green | 5.91:1 |

These text combinations exceed the 4.5:1 normal-text threshold. Disabled controls
are exempt from that threshold. Native form-control appearance, forced colors,
and all runtime states were not evaluated.

## Remaining evaluation

- Perform the runtime checks above and record devices, browsers, and results.
- Have the intended elder try the main flow; record assistance needed separately
  from technical WCAG findings.
- Assess remaining applicable A/AA criteria before claiming conformance. This
  preliminary review neither clears all criteria nor lowers the accessibility target.

Sources: [WCAG 2.2 quick reference](https://www.w3.org/WAI/WCAG22/quickref/),
[use of color](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html),
[timing](https://www.w3.org/WAI/WCAG22/Understanding/timing-adjustable.html),
[focus order](https://www.w3.org/WAI/WCAG22/Understanding/focus-order.html),
[target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html).
