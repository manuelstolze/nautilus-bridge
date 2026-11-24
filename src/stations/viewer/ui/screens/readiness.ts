// The readiness screen, opened with r: the overview across the full width,
// the repository list below it, and the selected repository's detail on the
// right from 100 columns. Below 100 columns, Enter shows the detail alone.

import type React from "react";
import { h } from "../parts.ts";
import { readinessView, type ViewState } from "../../view.ts";
import { LayoutScreen } from "./layout.ts";

export function ReadinessScreen({ state }: { state: ViewState }): React.ReactElement {
  return h(LayoutScreen, { state, view: readinessView(state) });
}
