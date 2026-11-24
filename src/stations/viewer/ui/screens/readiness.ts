// The readiness screen, opened with r.

import type React from "react";
import { h } from "../parts.ts";
import { readinessView, type ViewState } from "../../view.ts";
import { PanelScreen } from "./frame.ts";

export function ReadinessScreen({ state }: { state: ViewState }): React.ReactElement {
  return h(PanelScreen, { state, view: readinessView(state) });
}
