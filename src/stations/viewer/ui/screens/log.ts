// The watcher log screen, opened with l.

import type React from "react";
import { h } from "../parts.ts";
import { logView, type ViewState } from "../../view.ts";
import { PanelScreen } from "./frame.ts";

export function LogScreen({ state }: { state: ViewState }): React.ReactElement {
  return h(PanelScreen, { state, view: logView(state) });
}
