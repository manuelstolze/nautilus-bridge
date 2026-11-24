// The split layout from 100 columns: the changes list on the left, and the
// selected change's card, the document switcher, and the document on the
// right.

import type React from "react";
import { h } from "../parts.ts";
import { splitView, type ViewState } from "../../view.ts";
import { LayoutScreen } from "./layout.ts";

export function SplitScreen({ state }: { state: ViewState }): React.ReactElement {
  return h(LayoutScreen, { state, view: splitView(state) });
}
