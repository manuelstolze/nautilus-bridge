// The reader of the single layout, below 100 columns.

import type React from "react";
import { h } from "../parts.ts";
import { readerView, type ViewState } from "../../view.ts";
import { PanelScreen } from "./frame.ts";

export function ReaderScreen({ state }: { state: ViewState }): React.ReactElement {
  return h(PanelScreen, { state, view: readerView(state) });
}
