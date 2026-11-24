// The readiness screen, opened with r: the overview across the full width,
// the repository list below it, and the selected repository's detail on the
// right from 100 columns. Below 100 columns, Enter shows the detail alone.

import type React from "react";
import { Box } from "ink";
import { badgeText, h, Panel, selectedRowText, stackedBarText } from "../parts.ts";
import { readinessView, type ReadinessParts, type SizedPanel, type ViewState } from "../../view.ts";
import { ScreenFrame } from "./frame.ts";

const PARTS: ReadinessParts = { badge: badgeText, bar: stackedBarText, row: selectedRowText };

function SizedPanelBox({ sized, color }: { sized: SizedPanel; color: boolean }): React.ReactElement {
  return h(Panel, { ...sized.panel, width: sized.width, height: sized.height, color });
}

export function ReadinessScreen({ state }: { state: ViewState }): React.ReactElement {
  const view = readinessView(state, PARTS);
  const color = state.color;
  if (view.detailOpen) return h(ScreenFrame, { state, help: view.help }, h(SizedPanelBox, { sized: view.detail, color }));
  return h(
    ScreenFrame,
    { state, help: view.help },
    h(
      Box,
      { flexDirection: "column", height: view.overview.height + view.list.height, flexShrink: 0 },
      h(SizedPanelBox, { sized: view.overview, color }),
      h(
        Box,
        { flexDirection: "row", height: view.list.height, flexShrink: 0 },
        h(SizedPanelBox, { sized: view.list, color }),
        view.detail.width > 0 ? h(SizedPanelBox, { sized: view.detail, color }) : null,
      ),
    ),
  );
}
