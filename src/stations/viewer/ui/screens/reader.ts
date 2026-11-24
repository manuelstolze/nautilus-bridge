// The reader of the single layout, below 100 columns: the card above the
// document switcher and the document.

import type React from "react";
import { h } from "../parts.ts";
import { readerView, type ViewState } from "../../view.ts";
import { LayoutScreen } from "./layout.ts";

export function ReaderScreen({ state }: { state: ViewState }): React.ReactElement {
  return h(LayoutScreen, { state, view: readerView(state) });
}
