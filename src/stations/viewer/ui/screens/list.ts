// The list of the single layout, below 100 columns.

import type React from "react";
import { h } from "../parts.ts";
import { listView, type ViewState } from "../../view.ts";
import { LayoutScreen } from "./layout.ts";

export function ListScreen({ state }: { state: ViewState }): React.ReactElement {
  return h(LayoutScreen, { state, view: listView(state) });
}
