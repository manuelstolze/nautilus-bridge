// The split layout from 100 columns: the changes panel above the details
// panel in the left column, and the document panel on the right.

import type React from "react";
import { Box } from "ink";
import { h, Panel } from "../parts.ts";
import { splitView, type ViewState } from "../../view.ts";
import { ScreenFrame } from "./frame.ts";

export function SplitScreen({ state }: { state: ViewState }): React.ReactElement {
  const { sizes, changes, details, document, help } = splitView(state);
  const color = state.color;
  return h(
    ScreenFrame,
    { state, help },
    h(
      Box,
      { flexDirection: "row", height: sizes.area, flexShrink: 0 },
      h(
        Box,
        { flexDirection: "column", width: sizes.left, height: sizes.area, flexShrink: 0 },
        h(Panel, { ...changes, width: sizes.left, height: sizes.changes, color }),
        h(Panel, { ...details, width: sizes.left, height: sizes.details, color }),
      ),
      h(Panel, { ...document, width: sizes.right, height: sizes.area, color }),
    ),
  );
}
