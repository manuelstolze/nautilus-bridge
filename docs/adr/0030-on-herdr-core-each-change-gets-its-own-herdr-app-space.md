---
status: accepted
---

# On herdr-core each change gets its own herdr-app space

When herdr-core starts an implementation or review terminal, the Bridge labels it `herdr.space=nautilus-<change-id>`. This stable ID keeps each change's terminals in one herdr-app space; the Bridge always adds it and does not call herdr-app, so the app stays optional and does not depend on the Bridge's own terminal. A shared Bridge space would mix changes, while per-terminal IDs would split them.
